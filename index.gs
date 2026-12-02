/**
 * 삼성천 화장실 지도 - 구글 시트 저장용 Apps Script
 * 사용법: 구글 시트 > 확장 프로그램 > Apps Script 에 이 코드 전체를 붙여넣고
 *        배포 > 새 배포 > 웹 앱 (실행: 나 / 액세스: 모든 사용자)
 * 시트에 "toilets", "votes" 탭이 자동으로 생깁니다.
 * 장난 제보는 시트에서 해당 행을 지우면 지도에서도 사라집니다.
 */

// 등록을 허용할 지역 범위 (세종 집현동·반곡동·소담동 일대보다 넉넉하게)
const AREA = { minLat: 36.42, maxLat: 36.58, minLng: 127.22, maxLng: 127.42 };
const T_HEAD = ['id', 'name', 'lat', 'lng', 'hours', 'memo', 'who', 'createdAt'];
const V_HEAD = ['toiletId', 'type', 'device', 'who', 'at'];
const VOTE_TYPES = ['open', 'closed', 'gone']; // 열림 확인, 닫힘, 폐쇄
const DUP_MS = 60 * 60 * 1000; // 같은 폰이 같은 버튼을 1시간 안에 또 누르면 무시

function doGet() {
  return json_(list_());
}

function doPost(e) {
  let b;
  try { b = JSON.parse(e.postData.contents); } catch (_) { return json_({ ok: false, error: '잘못된 요청' }); }
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (b.action === 'add') return json_(add_(b));
    if (b.action === 'vote') return json_(vote_(b));
    return json_({ ok: false, error: '알 수 없는 요청' });
  } finally {
    lock.releaseLock();
  }
}

function add_(b) {
  const name = clean_(b.name, 60);
  const lat = Number(b.lat), lng = Number(b.lng);
  if (!name) return { ok: false, error: '이름을 적어주세요' };
  if (!(lat >= AREA.minLat && lat <= AREA.maxLat && lng >= AREA.minLng && lng <= AREA.maxLng)) {
    return { ok: false, error: '우리 동네 범위 밖의 위치예요' };
  }
  const id = Utilities.getUuid().slice(0, 8);
  sheet_('toilets', T_HEAD).appendRow([
    id, safe_(name), lat, lng, safe_(clean_(b.hours, 30)), safe_(clean_(b.memo, 120)),
    safe_(clean_(b.who, 20)), new Date().toISOString()
  ]);
  return list_();
}

function vote_(b) {
  const id = clean_(b.id, 20), type = String(b.type), device = clean_(b.device, 40);
  if (VOTE_TYPES.indexOf(type) < 0) return { ok: false, error: '잘못된 버튼' };
  const ids = sheet_('toilets', T_HEAD).getDataRange().getValues().slice(1).map(r => String(r[0]));
  if (ids.indexOf(id) < 0) return { ok: false, error: '없는 화장실이에요' };
  const vs = sheet_('votes', V_HEAD);
  const now = Date.now();
  const rows = vs.getDataRange().getValues().slice(1).slice(-500);
  const dup = rows.some(r => String(r[0]) === id && r[1] === type && String(r[2]) === device && now - new Date(r[4]).getTime() < DUP_MS);
  if (!dup) vs.appendRow([id, type, safe_(device), safe_(clean_(b.who, 20)), new Date(now).toISOString()]);
  const out = list_();
  out.dup = dup;
  return out;
}

function list_() {
  const t = sheet_('toilets', T_HEAD).getDataRange().getValues().slice(1);
  const v = sheet_('votes', V_HEAD).getDataRange().getValues().slice(1);
  const agg = {};
  v.forEach(r => {
    const id = String(r[0]), type = r[1], at = new Date(r[4]).getTime();
    if (!agg[id]) agg[id] = {};
    if (!agg[id][type]) agg[id][type] = { n: 0, last: 0 };
    agg[id][type].n++;
    if (at > agg[id][type].last) agg[id][type].last = at;
  });
  const toilets = t.filter(r => r[0] !== '' && r[2] !== '' && r[3] !== '').map(r => ({
    id: String(r[0]), name: String(r[1]), lat: Number(r[2]), lng: Number(r[3]),
    hours: String(r[4]), memo: String(r[5]), who: String(r[6]),
    createdAt: r[7] instanceof Date ? r[7].toISOString() : String(r[7]),
    votes: agg[String(r[0])] || {}
  }));
  return { ok: true, toilets: toilets, now: Date.now() };
}

function sheet_(name, header) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) { sh = ss.insertSheet(name); sh.appendRow(header); sh.setFrozenRows(1); }
  return sh;
}
function clean_(s, n) { return String(s == null ? '' : s).replace(/[\r\n\t]+/g, ' ').trim().slice(0, n); }
function safe_(s) { return /^[=+\-@]/.test(s) ? "'" + s : s; } // 수식 실행 방지
function json_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
