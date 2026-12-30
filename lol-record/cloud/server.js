'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = parseInt(process.env.PORT || '8000', 10);
const APP_ID = process.env.FEISHU_APP_ID || '';
const APP_SECRET = process.env.FEISHU_APP_SECRET || '';
const SHEET_TOKEN = process.env.SHEET_TOKEN || 'ML6isT5I4hYgNltYF26czjaKnrb';
const SHEET_MATCHES_ID = process.env.SHEET_MATCHES_ID || '218875';
const SHEET_ROSTER_ID = process.env.SHEET_ROSTER_ID || '1GWwQU';
const SHEET_URL = 'https://vcn2c87r5h19.feishu.cn/sheets/' + SHEET_TOKEN;
const API_BASE = 'https://open.feishu.cn';
const INDEX_FILE = path.join(__dirname, 'index.html');

let tokenCache = { token: '', exp: 0 };

async function tenantToken() {
  const now = Date.now();
  if (tokenCache.token && now < tokenCache.exp) return tokenCache.token;
  const r = await fetch(API_BASE + '/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: APP_ID, app_secret: APP_SECRET })
  });
  const j = await r.json();
  if (j.code !== 0 || !j.tenant_access_token) throw new Error('获取飞书凭证失败: ' + (j.msg || j.code));
  tokenCache = {
    token: j.tenant_access_token,
    exp: now + Math.max(60, (j.expire || 7200) - 300) * 1000
  };
  return tokenCache.token;
}

async function feishu(method, apiPath, body) {
  const token = await tenantToken();
  const r = await fetch(API_BASE + apiPath, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json; charset=utf-8'
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const j = await r.json();
  if (j.code !== 0) throw new Error('飞书接口错误: ' + (j.msg || j.code));
  return j.data;
}

async function readValues(sheetId, rangeCols) {
  const d = await feishu(
    'GET',
    '/open-apis/sheets/v2/spreadsheets/' + SHEET_TOKEN + '/values/' + sheetId + '!' + rangeCols
  );
  return d && d.valueRange && Array.isArray(d.valueRange.values) ? d.valueRange.values : [];
}

function parseMatches(rows) {
  const out = new Map();
  for (const row of rows) {
    if (!row || row[0] == null) continue;
    const id = String(row[0]).trim();
    if (!/^[0-9a-z]+$/.test(id)) continue;
    const winner = String(row[1] || '').trim().toUpperCase();
    if (winner !== 'A' && winner !== 'B') continue;
    const a = String(row[2] == null ? '' : row[2]).split(',').map(s => s.trim()).filter(Boolean);
    const b = String(row[3] == null ? '' : row[3]).split(',').map(s => s.trim()).filter(Boolean);
    if (!a.length || !b.length) continue;
    out.set(id, { id, winner, a, b });
  }
  return [...out.values()].sort((x, y) => parseInt(x.id, 36) - parseInt(y.id, 36));
}

function parseRoster(rows) {
  const out = new Map();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || !row[1]) continue;
    const name = String(row[1]).trim();
    if (!name) continue;
    if (i === 0 && (name === '名字' || String(row[0] || '').trim() === '序号')) continue;
    out.set(name, { name, resting: String(row[2] == null ? '' : row[2]).trim() === '是' });
  }
  return [...out.values()];
}

async function readCloud() {
  const [mRows, rRows] = await Promise.all([
    readValues(SHEET_MATCHES_ID, 'A1:E2000'),
    readValues(SHEET_ROSTER_ID, 'A1:C2000')
  ]);
  const remote = { matches: parseMatches(mRows), roster: parseRoster(rRows) };
  return { remote, raw: { mRows, rRows } };
}

function mergeState(remote, incoming) {
  const delN = new Set((Array.isArray(incoming.deletedNames) ? incoming.deletedNames : []).map(String));
  const incM = Array.isArray(incoming.matches) ? incoming.matches : [];
  const incR = Array.isArray(incoming.roster) ? incoming.roster : [];

  const mmap = new Map();
  for (const m of remote.matches) mmap.set(String(m.id), m);
  for (const m of incM) {
    if (!m || m.id == null) continue;
    const id = String(m.id);
    if (mmap.has(id)) continue;
    const winner = String(m.winner || '').toUpperCase();
    const a = Array.isArray(m.a) ? m.a.filter(Boolean).map(String) : [];
    const b = Array.isArray(m.b) ? m.b.filter(Boolean).map(String) : [];
    if (!/^[0-9a-z]+$/.test(id) || (winner !== 'A' && winner !== 'B') || !a.length || !b.length) continue;
    mmap.set(id, { id, winner, a, b });
  }
  const matches = [...mmap.values()].sort((x, y) => parseInt(x.id, 36) - parseInt(y.id, 36));

  const rmap = new Map();
  for (const r of remote.roster) {
    if (delN.has(r.name)) continue;
    rmap.set(r.name, { name: r.name, resting: !!r.resting });
  }
  const order = [];
  const seen = new Set();
  for (const r of incR) {
    if (!r || !r.name) continue;
    const name = String(r.name).trim();
    if (!name || delN.has(name)) continue;
    rmap.set(name, { name, resting: !!r.resting });
    if (!seen.has(name)) {
      seen.add(name);
      order.push(name);
    }
  }
  for (const name of rmap.keys()) {
    if (!seen.has(name)) order.push(name);
  }
  const roster = order.filter(n => rmap.has(n)).map(n => rmap.get(n));
  return { roster, matches };
}

function fmtTime(id) {
  const d = new Date(parseInt(id, 36) * 1000 + 8 * 3600 * 1000);
  return d.toISOString().slice(0, 16).replace('T', ' ');
}

function matchRows(matches) {
  return [
    ['场次ID', '胜方', 'A队', 'B队', '记录时间'],
    ...matches.map(m => [m.id, m.winner, m.a.join(','), m.b.join(','), fmtTime(m.id)])
  ];
}

function rosterRows(roster) {
  return [
    ['序号', '名字', '休息'],
    ...roster.map((r, i) => [String(i + 1), r.name, r.resting ? '是' : '否'])
  ];
}

function normRows(rows, cols) {
  return rows.map(r => {
    const a = [];
    for (let i = 0; i < cols; i++) a.push(r && r[i] != null ? String(r[i]) : '');
    return a;
  });
}

function rowsEqual(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] || [];
    const y = b[i] || [];
    const m = Math.max(x.length, y.length);
    for (let j = 0; j < m; j++) {
      if ((x[j] || '') !== (y[j] || '')) return false;
    }
  }
  return true;
}

async function writeCloud(raw, merged) {
  const oldM = normRows(raw.mRows, 5);
  const oldR = normRows(raw.rRows, 3);
  const newM = normRows(matchRows(merged.matches), 5);
  const newR = normRows(rosterRows(merged.roster), 3);
  const valueRanges = [];

  if (!rowsEqual(newM, oldM)) {
    const n = Math.max(newM.length, oldM.length);
    const values = newM.slice();
    while (values.length < n) values.push(['', '', '', '', '']);
    valueRanges.push({ range: SHEET_MATCHES_ID + '!A1:E' + n, values });
  }
  if (!rowsEqual(newR, oldR)) {
    const n = Math.max(newR.length, oldR.length);
    const values = newR.slice();
    while (values.length < n) values.push(['', '', '']);
    valueRanges.push({ range: SHEET_ROSTER_ID + '!A1:C' + n, values });
  }
  if (valueRanges.length) {
    await feishu(
      'POST',
      '/open-apis/sheets/v2/spreadsheets/' + SHEET_TOKEN + '/values_batch_update',
      { valueRanges }
    );
  }
  return valueRanges.length > 0;
}

function sendJson(res, status, obj) {
  const buf = Buffer.from(JSON.stringify(obj));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': buf.length
  });
  res.end(buf);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;

  if (req.method === 'GET' && p === '/api/health') {
    return sendJson(res, 200, { ok: true });
  }
  if (req.method === 'GET' && p === '/api/state') {
    const { remote } = await readCloud();
    return sendJson(res, 200, {
      ok: true,
      data: { roster: remote.roster, matches: remote.matches, sheetUrl: SHEET_URL }
    });
  }
  if (req.method === 'POST' && p === '/api/sync') {
    const text = await readBody(req, 2 * 1024 * 1024);
    let incoming;
    try {
      incoming = JSON.parse(text || '{}');
    } catch (e) {
      return sendJson(res, 400, { ok: false, error: '请求不是合法 JSON' });
    }
    const { remote, raw } = await readCloud();
    const merged = mergeState(remote, incoming || {});
    const written = await writeCloud(raw, merged);
    return sendJson(res, 200, {
      ok: true,
      data: { roster: merged.roster, matches: merged.matches, written, sheetUrl: SHEET_URL }
    });
  }
  if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
    const html = fs.readFileSync(INDEX_FILE);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': html.length
    });
    return res.end(html);
  }
  if (req.method === 'GET' && p === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }
  return sendJson(res, 404, { ok: false, error: 'Not Found' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(e => {
    console.error('[error]', e && e.message);
    if (!res.headersSent) sendJson(res, 500, { ok: false, error: (e && e.message) || '服务器错误' });
    else res.end();
  });
});

if (!APP_ID || !APP_SECRET) {
  console.error('FEISHU_APP_ID / FEISHU_APP_SECRET 未配置');
  process.exit(1);
}

server.listen(PORT, '0.0.0.0', () => {
  console.log('listening on 0.0.0.0:' + PORT);
});
