/**
 * 삼성천 화장실 지도 - 구글 시트 저장용 Apps Script
 * 사용법: 구글 시트 > 확장 프로그램 > Apps Script 에 이 코드 전체를 붙여넣고
 *        배포 > 새 배포 > 웹 앱 (실행: 나 / 액세스: 모든 사용자)
 *        (코드를 고친 뒤에는 배포 관리 > 수정 > 버전: 새 버전 > 배포)
 * 시트에 "toilets", "votes" 탭이 자동으로 생깁니다.
 * 장난 제보는 시트에서 해당 행을 지우면 지도에서도 사라집니다.
 *
 * 열은 1행의 제목(id, name, ...)으로 찾습니다. 열 순서를 바꾸거나 열을 더 붙여도 되고,
 * 코드에 새 열이 생기면 기존 데이터는 그대로 두고 맨 오른쪽에 제목만 자동으로 추가합니다.
 */

// 등록을 허용할 지역 범위 (세종 집현동·반곡동·소담동 일대보다 넉넉하게)
const AREA = { minLat: 36.42, maxLat: 36.58, minLng: 127.22, maxLng: 127.42 };
const T_HEAD = ['id', 'name', 'lat', 'lng', 'hours', 'memo', 'who', 'createdAt', 'device'];
const V_HEAD = ['toiletId', 'type', 'device', 'who', 'at'];
const VOTE_TYPES = ['open', 'closed', 'gone']; // 열림 확인, 닫힘, 폐쇄
const DUP_MS = 60 * 60 * 1000;      // 같은 폰이 같은 버튼을 1시간 안에 또 누르면 무시, 1시간 안에는 취소 가능
const DEL_MS = 24 * 60 * 60 * 1000; // 등록한 폰에서 24시간 안에만 삭제 가능

function doGet(e) {
  const device = clean_(e && e.parameter && e.parameter.device, 40);
  return json_(list_(device, false));
}

function doPost(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (_) { return json_({ ok: false, error: '잘못된 요청' }); }
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return json_({ ok: false, error: '사용자가 많아요. 잠시 후 다시 눌러주세요' });
  try {
    const device = clean_(b.device, 40);
    if (b.action === 'add') return json_(add_(b, device));
    if (b.action === 'vote') return json_(vote_(b, device));
    if (b.action === 'unvote') return json_(unvote_(b, device));
    if (b.action === 'delete') return json_(remove_(b, device));
    return json_({ ok: false, error: '알 수 없는 요청' });
  } finally {
    lock.releaseLock();
  }
}

function add_(b, device) {
  const name = clean_(b.name, 60);
  const lat = Number(b.lat), lng = Number(b.lng);
  if (!name) return { ok: false, error: '이름을 적어주세요' };
  if (!(lat >= AREA.minLat && lat <= AREA.maxLat && lng >= AREA.minLng && lng <= AREA.maxLng)) {
    return { ok: false, error: '우리 동네 범위 밖의 위치예요' };
  }
  // 'w'로 시작하게 해서 시트가 id를 숫자로 바꿔버리는 일을 막음
  const id = 'w' + Utilities.getUuid().replace(/-/g, '').slice(0, 7);
  table_('toilets', T_HEAD, true).append({
    id: id, name: safe_(name), lat: lat, lng: lng,
    hours: safe_(clean_(b.hours, 30)), memo: safe_(clean_(b.memo, 120)),
    who: safe_(clean_(b.who, 20)), createdAt: new Date(), device: safe_(device)
  });
  return list_(device, true);
}

function vote_(b, device) {
  const id = clean_(b.id, 20), type = String(b.type);
  if (VOTE_TYPES.indexOf(type) < 0) return { ok: false, error: '잘못된 버튼' };
  const T = table_('toilets', T_HEAD, true);
  if (!T.rows.some(x => str_(T.get(x, 'id')) === id)) return { ok: false, error: '없는 화장실이에요' };
  const V = table_('votes', V_HEAD, true);
  const now = Date.now();
  const dup = V.rows.slice(-500).some(x =>
    str_(V.get(x, 'toiletId')) === id && str_(V.get(x, 'type')) === type &&
    unq_(V.get(x, 'device')) === device && now - ms_(V.get(x, 'at')) < DUP_MS);
  if (!dup) V.append({ toiletId: id, type: type, device: safe_(device), who: safe_(clean_(b.who, 20)), at: new Date(now) });
  const out = list_(device, true);
  out.dup = dup;
  return out;
}

// 방금 누른 버튼 취소: 같은 기기가 1시간 안에 같은 화장실·같은 버튼으로 남긴 가장 최근 기록 1건을 지움
function unvote_(b, device) {
  const id = clean_(b.id, 20), type = String(b.type);
  if (!device) return { ok: false, error: '기기 정보가 없어 취소할 수 없어요' };
  if (VOTE_TYPES.indexOf(type) < 0) return { ok: false, error: '잘못된 버튼' };
  const V = table_('votes', V_HEAD, true);
  const now = Date.now();
  for (let i = V.rows.length - 1; i >= 0; i--) {
    const x = V.rows[i];
    if (str_(V.get(x, 'toiletId')) === id && str_(V.get(x, 'type')) === type &&
        unq_(V.get(x, 'device')) === device && now - ms_(V.get(x, 'at')) < DUP_MS) {
      V.sh.deleteRow(x.n);
      const out = list_(device, true);
      out.undone = true;
      return out;
    }
  }
  return { ok: false, error: '취소할 기록이 없어요 (1시간이 지나면 취소할 수 없어요)' };
}

// 내가 등록한 화장실 삭제: 등록한 기기에서 24시간 안에만. 그 화장실의 버튼 기록도 함께 지움
function remove_(b, device) {
  const id = clean_(b.id, 20);
  if (!device) return { ok: false, error: '기기 정보가 없어 삭제할 수 없어요' };
  const T = table_('toilets', T_HEAD, true);
  const x = T.rows.find(r => str_(T.get(r, 'id')) === id);
  if (!x) return { ok: false, error: '이미 지워졌거나 없는 화장실이에요' };
  if (unq_(T.get(x, 'device')) !== device) return { ok: false, error: '이 기기에서 등록한 화장실만 지울 수 있어요' };
  if (!(Date.now() - ms_(T.get(x, 'createdAt')) < DEL_MS)) {
    return { ok: false, error: '등록 후 24시간이 지나서 지울 수 없어요. 운영진에게 알려주세요' };
  }
  T.sh.deleteRow(x.n);
  const V = table_('votes', V_HEAD, true);
  delRows_(V.sh, V.rows.filter(r => str_(V.get(r, 'toiletId')) === id).map(r => r.n));
  const out = list_(device, true);
  out.removed = id;
  return out;
}

// device: 요청한 기기. 응답에는 기기값을 넣지 않고, 지울 수 있는지(canDelete)만 알려줌
function list_(device, fix) {
  const T = table_('toilets', T_HEAD, fix), V = table_('votes', V_HEAD, fix);
  const agg = {};
  V.rows.forEach(x => {
    const id = str_(V.get(x, 'toiletId')), type = str_(V.get(x, 'type')), at = ms_(V.get(x, 'at'));
    if (!id || !type) return;
    if (!agg[id]) agg[id] = {};
    if (!agg[id][type]) agg[id][type] = { n: 0, last: 0 };
    agg[id][type].n++;
    if (at > agg[id][type].last) agg[id][type].last = at;
  });
  const now = Date.now();
  const toilets = T.rows
    .filter(x => str_(T.get(x, 'id')) !== '' && T.get(x, 'lat') !== '' && T.get(x, 'lng') !== '')
    .map(x => {
      const id = str_(T.get(x, 'id')), created = T.get(x, 'createdAt');
      return {
        id: id, name: String(T.get(x, 'name')), lat: Number(T.get(x, 'lat')), lng: Number(T.get(x, 'lng')),
        hours: String(T.get(x, 'hours')), memo: String(T.get(x, 'memo')), who: String(T.get(x, 'who')),
        createdAt: created instanceof Date ? created.toISOString() : String(created),
        votes: agg[id] || {},
        canDelete: !!device && unq_(T.get(x, 'device')) === device && now - ms_(created) < DEL_MS
      };
    });
  return { ok: true, toilets: toilets, now: now };
}

/**
 * 시트를 1행 제목 기준으로 읽음.
 * fix=true(잠금 안에서만)면 없는 탭/제목을 만들고, 빠진 열 제목은 맨 오른쪽에 붙임.
 * fix=false(GET)면 시트를 건드리지 않고 빠진 열은 빈 값으로 취급.
 */
function table_(name, head, fix) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh && fix) { sh = ss.insertSheet(name); sh.appendRow(head); sh.setFrozenRows(1); }
  let hdr = head.slice(), data = [];
  if (sh && sh.getLastRow() === 0) {
    if (fix) { sh.appendRow(head); sh.setFrozenRows(1); }
  } else if (sh) {
    const all = sh.getDataRange().getValues();
    const first = all[0].map(h => String(h).trim());
    if (head.some(h => first.indexOf(h) >= 0)) {
      hdr = first; data = all.slice(1);
    } else {
      // 1행에 제목이 없는 경우: 예전 열 순서(head 순서)대로 보고 제목 줄을 끼워 넣음
      if (fix) { sh.insertRowBefore(1); sh.getRange(1, 1, 1, head.length).setValues([head]); sh.setFrozenRows(1); }
      data = all;
    }
    const missing = head.filter(h => hdr.indexOf(h) < 0);
    if (missing.length && fix) sh.getRange(1, hdr.length + 1, 1, missing.length).setValues([missing]);
    hdr = hdr.concat(missing);
  }
  const col = {};
  hdr.forEach((h, i) => { if (h && !(h in col)) col[h] = i; });
  return {
    sh: sh,
    rows: data.map((r, i) => ({ n: i + 2, r: r })), // n: 시트 행 번호
    get: (x, k) => (col[k] == null || col[k] >= x.r.length) ? '' : x.r[col[k]],
    append: o => sh.appendRow(hdr.map(h => (h && o[h] !== undefined) ? o[h] : ''))
  };
}

// 행 번호들을 아래쪽부터, 붙어 있는 것끼리 묶어서 삭제
function delRows_(sh, nums) {
  nums.sort((a, b) => b - a);
  for (let i = 0; i < nums.length;) {
    let j = i;
    while (j + 1 < nums.length && nums[j + 1] === nums[j] - 1) j++;
    sh.deleteRows(nums[j], j - i + 1);
    i = j + 1;
  }
}

function clean_(s, n) { return String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').trim().slice(0, n); }
function safe_(s) { return /^[=+\-@]/.test(s) ? "'" + s : s; } // 수식 실행 방지
function unq_(s) { return String(s).replace(/^'(?=[=+\-@])/, ''); } // safe_로 붙인 ' 를 떼고 비교
function str_(v) { return String(v).trim(); }
function ms_(v) { return v instanceof Date ? v.getTime() : (v === '' || v == null) ? NaN : new Date(v).getTime(); }
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
