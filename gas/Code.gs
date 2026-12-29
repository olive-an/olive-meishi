/*** 名刺アプリ用 受け口（文字読み取り＋名刺データの共有）／おりーぶ庵 AI-OS ***
 *
 * 自分のGoogleアカウントに置いて使う、小さな受け口です。
 *  1. 名刺の写真を、Googleドライブの文字認識で文字にして返す（ocr）
 *  2. 名刺のデータをスプレッドシートに保存し、みんなで共有する（list / save / delete）
 *  3. 名刺の写真をドライブのフォルダに保存し、必要なときに返す（image）
 *  4. 職員ごとの合言葉と権限（閲覧のみ／登録／編集／管理者）を管理し、操作履歴を残す（2026-12-26）
 *     ・設置者（管理者）の合言葉は、コードを書きかえなくても決まります。デプロイしたあと、名刺アプリで最初に
 *       「接続テスト」を押した人の合言葉が、設置者の合言葉として（ハッシュで）登録されます（2026-12-29）。
 *       決め直すときは「プロジェクトの設定」→「スクリプト プロパティ」の OWNER_HASH を消して、もう一度「接続テスト」。
 *       下の TOKEN に合言葉を書いてもかまいません（書いた場合は、それも設置者の合言葉として使えます）。
 *     ・職員の合言葉は、名刺アプリの「設定」→「職員と権限」で発行します。
 *     ・職員の合言葉はこのスクリプトの中に「ハッシュ（元にもどせない形）」でだけ保存します。
 *     ・操作履歴は、名刺データのスプレッドシートの「操作履歴」シートに残ります。
 *
 * 設置手順は同じフォルダの README.md を見てください。
 ***/

// ふつうは書きかえなくてよい（上の説明のとおり、最初の「接続テスト」で設置者の合言葉が決まります）
var TOKEN = 'ここを自分だけの合言葉に書き換える';
var TOKEN_UNSET = 'ここを自分だけの' + '合言葉に書き換える';

// 保存先（AI-OS2026フォルダがあればその中、なければマイドライブ直下）
var ROOT_FOLDER = 'AI-OS2026';
var IMG_FOLDER = '名刺画像';
var SHEET_FILE = '名刺データ（おりーぶ庵）';

// スプレッドシートの列（左から順）。名刺アプリ側の項目名と同じ並びです。
var HEADERS = ['CardID', 'Company', 'Department', 'Title', 'Name', 'Kana', 'Postal', 'Address', 'Tel', 'Fax', 'Mobile',
  'Email', 'Url', 'Memo', 'Category', 'Registrant', 'ImageFileId', 'Thumb', 'CreatedAt', 'UpdatedAt',
  'Qr', 'ImageBackFileId', 'OrigFileId', 'CreatedBy', 'UpdatedBy'];
var KEYS = ['id', 'company', 'department', 'title', 'name', 'kana', 'postal', 'address', 'tel', 'fax', 'mobile',
  'email', 'url', 'memo', 'category', 'registrant', 'imageFileId', 'thumb', 'created', 'updated',
  'qr', 'imageBackFileId', 'origFileId', 'createdBy', 'updatedBy'];
// 写真のIDと登録者は、ブラウザから書きかえさせない
var SERVER_KEYS = ['imageFileId', 'imageBackFileId', 'origFileId', 'createdBy', 'updatedBy', 'created', 'updated'];

/* ---------- 権限 ----------
   viewer  ：閲覧のみ（一覧・写真を見る）
   register：閲覧＋新しく登録（自分が登録した名刺だけ直せる）
   editor  ：閲覧＋登録＋すべての名刺を直せる
   admin   ：上のすべて＋削除・職員と権限の管理・操作履歴を見る */
var ROLE_LV = { viewer: 1, register: 2, editor: 3, admin: 4 };
var ROLE_JA = { viewer: '閲覧のみ', register: '登録', editor: '編集', admin: '管理者' };
var NEED = { ping: 1, whoami: 1, list: 1, image: 1, ocr: 2, save: 2, 'delete': 4,
  users: 4, userAdd: 4, userSet: 4, userReset: 4, log: 4 };

function doGet() {
  return out_({ ok: true, message: '名刺アプリ 稼働中' });
}

// 名刺アプリからの呼び出しを受ける入口
//  ・通常の通信（fetch）：本文にJSONが入っている
//  ・隠しフレーム経由（iPhoneのSafariなどでfetchが止められるとき）：フォームの payload 欄にJSONが入っている
function doPost(e) {
  var bridge = !!(e && e.parameter && e.parameter.payload);
  var req = null;
  var result;
  try {
    req = JSON.parse(bridge ? e.parameter.payload : e.postData.contents);
    result = handle_(req);
  } catch (err) {
    result = { ok: false, error: String(err && err.message ? err.message : err) };
  }
  return bridge ? bridgeOut_(req && req.rid, result) : out_(result);
}

function handle_(req) {
  var me = auth_(req.token);
  var need = NEED[req.action];
  if (!need) throw new Error('不明な操作です');
  if (ROLE_LV[me.role] < need) {
    log_(me, '拒否', req.id || '', req.action);
    throw new Error('この操作の権限がありません（あなたの権限：' + ROLE_JA[me.role] + '）');
  }
  switch (req.action) {
    case 'ping': log_(me, '接続', '', ''); return { ok: true, me: pub_(me) };
    case 'whoami': return { ok: true, me: pub_(me) };
    case 'ocr': log_(me, '文字の読み取り', '', 'Googleの文字認識'); return ocr_(req);
    case 'list': log_(me, '一覧を見た', '', ''); return { ok: true, cards: list_(), me: pub_(me) };
    case 'save': return withLock_(function () { return save_(req, me); });
    case 'delete': return withLock_(function () { return delete_(req, me); });
    case 'image': log_(me, '写真を見た', req.cardId || '', req.side || ''); return image_(req);
    case 'users': return { ok: true, users: usersPub_() };
    case 'userAdd': return withLock_(function () { return userAdd_(req, me); });
    case 'userSet': return withLock_(function () { return userSet_(req, me); });
    case 'userReset': return withLock_(function () { return userReset_(req, me); });
    case 'log': return { ok: true, log: logList_(req.limit) };
  }
  throw new Error('不明な操作です');
}

/* ---------- 合言葉と職員 ---------- */
function props_() { return PropertiesService.getScriptProperties(); }
function salt_() {
  var p = props_(), s = p.getProperty('SALT');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); p.setProperty('SALT', s); }
  return s;
}
function hash_(t) {
  var b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt_() + '|' + t, Utilities.Charset.UTF_8);
  return b.map(function (x) { return ('0' + (x & 255).toString(16)).slice(-2); }).join('');
}
function users_() { try { return JSON.parse(props_().getProperty('USERS') || '{}'); } catch (e) { return {}; } }
function saveUsers_(u) { props_().setProperty('USERS', JSON.stringify(u)); }
function newToken_() { return (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').slice(0, 32); }
function pub_(me) { return { id: me.id, name: me.name, role: me.role, roleJa: ROLE_JA[me.role] }; }
function auth_(token) {
  token = String(token || '');
  if (!token) throw new Error('合言葉が入っていません');
  var owner = { id: 'owner', name: '設置者', role: 'admin' };
  if (TOKEN !== TOKEN_UNSET && token === TOKEN) return owner;
  var h = hash_(token), oh = props_().getProperty('OWNER_HASH');
  if (oh && oh === h) return owner;
  var u = users_();
  for (var id in u) {
    if (u[id].hash === h) {
      if (u[id].off) throw new Error('この合言葉は止められています。管理者に連絡してください');
      return { id: id, name: u[id].name, role: ROLE_LV[u[id].role] ? u[id].role : 'viewer' };
    }
  }
  if (!oh && TOKEN === TOKEN_UNSET) {
    // まだ設置者の合言葉が決まっていない：この合言葉を設置者として登録する（最初の1回だけ）
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      if (!props_().getProperty('OWNER_HASH')) {
        if (token.length < 4) throw new Error('合言葉が短すぎます（4文字以上にしてください）');
        props_().setProperty('OWNER_HASH', h);
        log_(owner, '設置者の合言葉を登録', '', token.length + '文字');
        return owner;
      }
    } finally { lock.releaseLock(); }
    if (props_().getProperty('OWNER_HASH') === h) return owner;
  }
  throw new Error('合言葉が違います');
}
function usersPub_() {
  var u = users_();
  return Object.keys(u).map(function (id) {
    return { id: id, name: u[id].name, role: u[id].role, roleJa: ROLE_JA[u[id].role], off: !!u[id].off, created: u[id].created || '' };
  }).sort(function (a, b) { return String(a.created).localeCompare(String(b.created)); });
}
function cleanName_(s) { return String(s || '').replace(/[\r\n\t]/g, ' ').trim().slice(0, 40); }
function userAdd_(req, me) {
  var name = cleanName_(req.name), role = ROLE_LV[req.role] ? req.role : 'viewer';
  if (!name) throw new Error('名前を入れてください');
  var u = users_(), id = 'u' + Utilities.getUuid().replace(/-/g, '').slice(0, 10), tok = newToken_();
  while (u[id]) id = 'u' + Utilities.getUuid().replace(/-/g, '').slice(0, 10);
  u[id] = { name: name, role: role, hash: hash_(tok), created: String(Date.now()) };
  saveUsers_(u);
  log_(me, '職員を追加', '', name + '（' + ROLE_JA[role] + '）');
  return { ok: true, user: { id: id, name: name, role: role, roleJa: ROLE_JA[role] }, token: tok };
}
function userSet_(req, me) {
  var u = users_(), x = u[req.id];
  if (!x) throw new Error('その職員は見つかりません');
  var ch = [];
  if (req.role && ROLE_LV[req.role] && req.role !== x.role) { ch.push('権限 ' + ROLE_JA[x.role] + '→' + ROLE_JA[req.role]); x.role = req.role; }
  if (req.off !== undefined && !!req.off !== !!x.off) { x.off = !!req.off; ch.push(x.off ? '停止' : '再開'); }
  if (req.name && cleanName_(req.name) !== x.name) { ch.push('名前 ' + x.name + '→' + cleanName_(req.name)); x.name = cleanName_(req.name); }
  saveUsers_(u);
  if (ch.length) log_(me, '職員の設定を変更', '', x.name + '：' + ch.join('、'));
  return { ok: true };
}
function userReset_(req, me) {
  var u = users_(), x = u[req.id];
  if (!x) throw new Error('その職員は見つかりません');
  var tok = newToken_(); x.hash = hash_(tok); x.off = false; saveUsers_(u);
  log_(me, '合言葉を再発行', '', x.name);
  return { ok: true, token: tok };
}

/* ---------- 操作履歴（名刺データのスプレッドシートの「操作履歴」シート） ---------- */
var LOG_HEADERS = ['日時', '名前', '権限', '操作', '名刺ID', '内容'];
function logSheet_() {
  var s = ss_(), sh = s.getSheetByName('操作履歴');
  if (!sh) { sh = s.insertSheet('操作履歴'); sh.getRange(1, 1, 1, LOG_HEADERS.length).setValues([LOG_HEADERS]); sh.setFrozenRows(1); }
  return sh;
}
function log_(me, what, id, detail) {
  try {
    logSheet_().appendRow([Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy/MM/dd HH:mm:ss'),
      me ? me.name : '', me ? ROLE_JA[me.role] : '', what, String(id || ''), String(detail || '').slice(0, 200)]);
  } catch (e) {}
}
function logList_(limit) {
  var sh = logSheet_(), last = sh.getLastRow(), n = Math.min(Math.max(1, Number(limit) || 100), 500);
  if (last < 2) return [];
  var from = Math.max(2, last - n + 1);
  return sh.getRange(from, 1, last - from + 1, LOG_HEADERS.length).getDisplayValues().reverse();
}

// 隠しフレームの中に結果を書き、親の画面（名刺アプリ）へ postMessage で渡す
function bridgeOut_(rid, result) {
  var json = JSON.stringify({ gasrid: rid || '', result: result })
    .replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return HtmlService
    .createHtmlOutput('<!doctype html><meta charset="utf-8"><script>window.top.postMessage(' + json + ',"*");</script>')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function out_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function withLock_(fn) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return fn(); } finally { lock.releaseLock(); }
}

/* ---------- 保存先 ---------- */
function rootFolder_() {
  var it = DriveApp.getFoldersByName(ROOT_FOLDER);
  return it.hasNext() ? it.next() : DriveApp.getRootFolder();
}

function imgFolder_() {
  var parent = rootFolder_();
  var it = parent.getFoldersByName(IMG_FOLDER);
  return it.hasNext() ? it.next() : parent.createFolder(IMG_FOLDER);
}

function ss_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty('SSID');
  var s = null;
  if (id) { try { s = SpreadsheetApp.openById(id); } catch (e) { s = null; } }
  if (!s) {
    s = SpreadsheetApp.create(SHEET_FILE);
    props.setProperty('SSID', s.getId());
    try { DriveApp.getFileById(s.getId()).moveTo(rootFolder_()); } catch (e) {}
  }
  return s;
}

function cardSheet_() {
  var s = ss_();
  var sh = s.getSheetByName('Cards');
  if (!sh) { sh = s.getSheets()[0]; sh.setName('Cards'); }
  // 電話番号や郵便番号の先頭の0が消えないよう、全列を文字列にする
  if (sh.getMaxColumns() < HEADERS.length) sh.insertColumnsAfter(sh.getMaxColumns(), HEADERS.length - sh.getMaxColumns());
  sh.getRange(1, 1, sh.getMaxRows(), HEADERS.length).setNumberFormat('@');
  if (sh.getRange(1, 1).getValue() !== HEADERS[0] || sh.getRange(1, HEADERS.length).getValue() !== HEADERS[HEADERS.length - 1]) {
    sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    sh.setFrozenRows(1);
  }
  return sh;
}

/* ---------- 行と名刺の変換 ---------- */
function fromRow_(row) {
  var o = {};
  KEYS.forEach(function (k, i) { o[k] = row[i] === undefined || row[i] === null ? '' : String(row[i]); });
  return o;
}

function toRow_(card) {
  return KEYS.map(function (k) { return card[k] === undefined || card[k] === null ? '' : String(card[k]); });
}

function findRow_(sh, id) {
  var last = sh.getLastRow();
  if (last < 2) return 0;
  var ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) if (String(ids[i][0]) === String(id)) return i + 2;
  return 0;
}

/* ---------- 一覧・保存・削除 ---------- */
function list_() {
  var sh = cardSheet_();
  var last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, HEADERS.length).getValues()
    .filter(function (r) { return String(r[0]) !== ''; })
    .map(fromRow_);
}

function putImage_(b64, name, oldId) {
  var blob = Utilities.newBlob(Utilities.base64Decode(b64), 'image/jpeg', name);
  var file = imgFolder_().createFile(blob);
  if (oldId) { try { DriveApp.getFileById(oldId).setTrashed(true); } catch (e) {} }
  return file.getId();
}
function trash_(id) { if (id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) {} } }
function save_(req, me) {
  var card = req.card || {};
  if (!card.id) throw new Error('名刺のIDがありません');
  var sh = cardSheet_();
  var row = findRow_(sh, card.id);
  var cur = row ? fromRow_(sh.getRange(row, 1, 1, HEADERS.length).getValues()[0]) : {};
  // 「登録」の権限の人は、自分が登録した名刺だけ直せる（前からある名刺で登録者が空のものは、編集以上の人だけ）
  if (row && me.role === 'register' && cur.createdBy !== me.id) {
    log_(me, '拒否', card.id, '他の人の名刺の編集');
    throw new Error('この名刺を直す権限がありません（自分が登録した名刺だけ直せます）');
  }

  var merged = {};
  KEYS.forEach(function (k) {
    if (SERVER_KEYS.indexOf(k) >= 0) { merged[k] = cur[k] || ''; return; }
    merged[k] = card[k] !== undefined && card[k] !== null ? card[k] : (cur[k] !== undefined ? cur[k] : '');
  });
  if (!card.thumb) merged.thumb = cur.thumb || '';
  if (req.image) merged.imageFileId = putImage_(req.image, 'meishi_' + card.id + '.jpg', cur.imageFileId);
  if (req.imageBack) merged.imageBackFileId = putImage_(req.imageBack, 'meishi_' + card.id + '_back.jpg', cur.imageBackFileId);
  if (req.removeBack) { trash_(cur.imageBackFileId); merged.imageBackFileId = ''; }
  if (req.orig) merged.origFileId = putImage_(req.orig, 'meishi_' + card.id + '_orig.jpg', cur.origFileId);
  if (!merged.created) merged.created = String(card.created || Date.now());
  if (!merged.createdBy) merged.createdBy = row ? '' : me.id;
  merged.updatedBy = me.id;
  merged.updated = String(Date.now());

  if (row) sh.getRange(row, 1, 1, HEADERS.length).setValues([toRow_(merged)]);
  else sh.appendRow(toRow_(merged));
  log_(me, row ? '名刺を直した' : '名刺を登録', merged.id, [merged.company, merged.name].filter(String).join(' '));
  return { ok: true, card: { id: merged.id, imageFileId: merged.imageFileId, imageBackFileId: merged.imageBackFileId,
    origFileId: merged.origFileId, createdBy: merged.createdBy, created: merged.created, updated: merged.updated } };
}

function delete_(req, me) {
  var sh = cardSheet_();
  var row = findRow_(sh, req.id);
  if (!row) return { ok: true };
  var cur = fromRow_(sh.getRange(row, 1, 1, HEADERS.length).getValues()[0]);
  trash_(cur.imageFileId); trash_(cur.imageBackFileId); trash_(cur.origFileId);
  sh.deleteRow(row);
  log_(me, '名刺を削除', req.id, [cur.company, cur.name].filter(String).join(' '));
  return { ok: true };
}

/* ---------- 写真を返す（名刺画像フォルダの中のファイルだけ） ---------- */
function image_(req) {
  if (!req.fileId) throw new Error('写真のIDがありません');
  var folder = imgFolder_();
  var file = DriveApp.getFileById(req.fileId);
  var inside = false, parents = file.getParents();
  while (parents.hasNext()) { if (parents.next().getId() === folder.getId()) { inside = true; break; } }
  if (!inside) throw new Error('名刺画像フォルダの外のファイルは返せません');
  var blob = file.getBlob();
  return { ok: true, image: 'data:' + (blob.getContentType() || 'image/jpeg') + ';base64,' + Utilities.base64Encode(blob.getBytes()) };
}

/* ---------- 文字読み取り ---------- */
function ocr_(req) {
  if (!req.image) throw new Error('画像がありません');
  var blob = Utilities.newBlob(Utilities.base64Decode(req.image), req.mime || 'image/jpeg', req.filename || ('card_' + Date.now() + '.jpg'));
  return { ok: true, text: ocrText_(blob) };
}

// 画像をGoogleドキュメントに変換（このとき文字認識が行われる）→ 文字を取り出す → 一時ファイルを削除
function ocrText_(blob) {
  var name = 'ocr_temp_' + Date.now();
  var id = '';
  try {
    if (typeof Drive === 'undefined' || !Drive.Files) {
      throw new Error('Drive API（サービス）が追加されていません。README の手順3を行ってください');
    }
    if (Drive.Files.insert) {
      // Drive API v2
      id = Drive.Files.insert(
        { title: name, mimeType: 'application/vnd.google-apps.document' },
        blob,
        { ocr: true, ocrLanguage: 'ja', convert: true }
      ).id;
    } else {
      // Drive API v3
      id = Drive.Files.create(
        { name: name, mimeType: 'application/vnd.google-apps.document' },
        blob,
        { ocrLanguage: 'ja' }
      ).id;
    }
    return DocumentApp.openById(id).getBody().getText();
  } finally {
    if (id) {
      try { DriveApp.getFileById(id).setTrashed(true); } catch (e) {}
    }
  }
}
