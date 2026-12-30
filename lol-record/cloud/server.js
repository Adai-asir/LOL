'use strict';
/*
 * 战绩榜网页 + 飞书表格总库代理（FunctionWeb / Node.js 20，无第三方依赖）。
 * 环境变量：FEISHU_APP_ID / FEISHU_APP_SECRET（必填）
 *          SHEET_TOKEN / SHEET_MATCHES_ID / SHEET_ROSTER_ID（可选，默认值见下）
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 8000);
const APP_ID = process.env.FEISHU_APP_ID || '';
const APP_SECRET = process.env.FEISHU_APP_SECRET || '';
const SHEET_TOKEN = process.env.SHEET_TOKEN || 'ML6isT5I4hYgNltYF26czjaKnrb';
const SID_MATCHES = process.env.SHEET_MATCHES_ID || '218875';
const SID_ROSTER = process.env.SHEET_ROSTER_ID || '1GWwQU';
const SHEET_URL = 'https://vcn2c87r5h19.feishu.cn/sheets/' + SHEET_TOKEN;
const FEISHU = 'https://open.feishu.cn';
const INDEX_FILE = path.join(__dirname, 'index.html');

let tokenCache = { token: '', exp: 0 };

async function tenantToken() {
  if (tokenCache.token && Date.now() < tokenCache.exp) return tokenCache.token;
  const r = await fetch(FEISHU + '/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ app_id: APP_ID, app_secret: APP_SECRET }),
  });
  const j = await r.json();
  if (j.code !== 0) throw new Error('feishu auth failed: ' + j.code + ' ' + j.msg);
  const ttl = Math.max(60, Number(j.expire || 7200) - 300);
  tokenCache = { token: j.tenant_access_token, exp: Date.now() + ttl * 1000 };
  return tokenCache.token;
}

async function feishu(method, apiPath, body) {
  const token = await tenantToken();
  const r = await fetch(FEISHU + apiPath, {
    method,
    headers: { 'Content-Type': 'application/json; charset=utf-8', Authorization: 'Bearer ' + token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const j = await r.json();
  if (j.code !== 0) throw new Error('feishu api failed: ' + j.code + ' ' + j.msg);
  return j;
}

async function readValues(sheetId, range) {
  const j = await feishu(
    'GET',
    `/open-apis/sheets/v2/spreadsheets/${SHEET_TOKEN}/values/${sheetId}!${range}`
  );
  const values = j.data && j.data.valueRange && j.data.valueRange.values;
  return Array.isArray(values) ? values : [];
}

function splitNames(v) {
  return String(v == null ? '' : v)
    .split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function fmtTime(id) {
  const sec = parseInt(id, 36);
  if (!Number.isFinite(sec)) return '';
  // 北京时间 = UTC+8
  const d = new Date(sec * 1000 + 8 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return (
    d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
    ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes())
  );
}

function parseMatches(rows) {
  const out = [];
  for (const row of rows) {
    if (!row || !row[0]) continue;
    const id = String(row[0]).trim();
    const winner = String(row[1] == null ? '' : row[1]).trim().toUpperCase();
    if (!/^[0-9a-z]+$/.test(id) || (winner !== 'A' && winner !== 'B')) continue;
    const a = splitNames(row[2]);
    const b = splitNames(row[3]);
    if (!a.length || !b.length) continue;
    out.push({ id, winner, a, b });
  }
  return out;
}

function parseRoster(rows) {
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (!row || !row[1]) continue;
    const name = String(row[1]).trim();
    if (!name) continue;
    if (i === 0 && (name === '名字' || String(row[0] || '').trim() === '序号')) continue;
    out.push({ name, resting: String(row[2] == null ? '' : row[2]).trim() === '是' });
  }
  return out;
}

async function readCloud() {
  const [mRows, rRows] = await Promise.all([
    readValues(SID_MATCHES, 'A1:E1000'),
    readValues(SID_ROSTER, 'A1:C500'),
  ]);
  return {
    matches: parseMatches(mRows),
    roster: parseRoster(rRows),
    raw: { mRows, rRows },
  };
}

function mergeState(remote, incoming) {
  const delM = new Set((Array.isArray(incoming.deleted) ? incoming.deleted : []).map(String));
  const delN = new Set((Array.isArray(incoming.deletedNames) ? incoming.deletedNames : []).map(String));
  const incM = Array.isArray(incoming.matches) ? incoming.matches : [];
  const incR = Array.isArray(incoming.roster) ? incoming.roster : [];

  const mmap = new Map();
  for (const m of remote.matches) {
    if (delM.has(String(m.id))) continue;
    mmap.set(String(m.id), m);
  }
  for (const m of incM) {
    if (!m || m.id == null) continue;
    const id = String(m.id);
    if (delM.has(id) || mmap.has(id)) continue;
    const winner = String(m.winner || '').toUpperCase();
    const a = Array.isArray(m.a) ? m.a.filter(Boolean) : [];
    const b = Array.isArray(m.b) ? m.b.filter(Boolean) : [];
    if (!/^[0-9a-z]+$/.test(id) || (winner !== 'A' && winner !== 'B') || !a.length || !b.length) continue;
    mmap.set(id, { id, winner, a, b });
  }
  const matches = [...mmap.values()].sort((x, y) => parseInt(x.id, 36) - parseInt(y.id, 36));

  const rmap = new Map();
  for (const r of remote.roster) {
    if (delN.has(r.name)) continue;
    rmap.set(r.name, { name: r.name, resting: !!r.resting });
  }
  for (const r of incR) {
    if (!r || !r.name) continue;
    const name = String(r.name).trim();
    if (!name || delN.has(name)) continue;
    rmap.set(name, { name, resting: !!r.resting });
  }
  const order = [];
  const seen = new Set();
  for (const r of incR) {
    if (r && r.name && rmap.has(r.name) && !seen.has(r.name)) {
      seen.add(r.name);
      order.push(r.name);
    }
  }
  for (const r of remote.roster) {
    if (rmap.has(r.name) && !seen.has(r.name)) {
      seen.add(r.name);
      order.push(r.name);
    }
  }
  const roster = order.map((n) => rmap.get(n));
  return { roster, matches };
}

function matchRows(matches) {
  const rows = [['场次ID', '胜方', 'A队', 'B队', '记录时间']];
  for (const m of matches) rows.push([m.id, m.winner, m.a.join(','), m.b.join(','), fmtTime(m.id)]);
  return rows;
}

function rosterRows(roster) {
  const rows = [['序号', '名字', '休息']];
  roster.forEach((r, i) => rows.push([i + 1, r.name, r.resting ? '是' : '否']));
  return rows;
}

function normRows(rows) {
  const out = [];
  for (const row of rows || []) {
    const cells = (row || []).map((c) => (c == null ? '' : String(c).trim()));
    while (cells.length && cells[cells.length - 1] === '') cells.pop();
    if (cells.length) out.push(cells);
  }
  return out;
}

function padRows(rows, width, minRows) {
  const out = rows.map((r) => r.slice());
  while (out.length < minRows) {
    const blank = [];
    for (let i = 0; i < width; i++) blank.push('');
    out.push(blank);
  }
  return out;
}

async function writeCloud(merged, remoteRaw) {
  const mNew = matchRows(merged.matches);
  const rNew = rosterRows(merged.roster);
  const mOld = normRows(remoteRaw.mRows);
  const rOld = normRows(remoteRaw.rRows);
  const mChanged = JSON.stringify(mOld) !== JSON.stringify(normRows(mNew));
  const rChanged = JSON.stringify(rOld) !== JSON.stringify(normRows(rNew));
  if (!mChanged && !rChanged) return { written: false };

  const ranges = [];
  if (mChanged) {
    const rows = padRows(mNew, 5, mOld.length + 1);
    ranges.push({ range: `${SID_MATCHES}!A1:E${rows.length}`, values: rows });
  }
  if (rChanged) {
    const rows = padRows(rNew, 3, rOld.length + 1);
    ranges.push({ range: `${SID_ROSTER}!A1:C${rows.length}`, values: rows });
  }
  await feishu('POST', `/open-apis/sheets/v2/spreadsheets/${SHEET_TOKEN}/values_batch_update`, {
    valueRanges: ranges,
  });
  return { written: true };
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text ? JSON.parse(text) : {});
      } catch (e) {
        reject(new Error('invalid json'));
      }
    });
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const pathname = url.pathname;

  try {
    if (pathname === '/api/health') {
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/state' && req.method === 'GET') {
      const cloud = await readCloud();
      return sendJson(res, 200, {
        ok: true,
        data: { roster: cloud.roster, matches: cloud.matches, sheetUrl: SHEET_URL },
      });
    }

    if (pathname === '/api/sync' && req.method === 'POST') {
      const body = await readBody(req);
      const cloud = await readCloud();
      const merged = mergeState(cloud, body || {});
      const w = await writeCloud(merged, cloud.raw);
      return sendJson(res, 200, {
        ok: true,
        data: {
          roster: merged.roster,
          matches: merged.matches,
          written: w.written,
          sheetUrl: SHEET_URL,
        },
      });
    }

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      const html = fs.readFileSync(INDEX_FILE);
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      });
      return res.end(html);
    }

    if (pathname === '/favicon.ico') {
      res.writeHead(204);
      return res.end();
    }

    return sendJson(res, 404, { ok: false, error: 'not found' });
  } catch (e) {
    return sendJson(res, 500, { ok: false, error: (e && e.message) || String(e) });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('listening on 0.0.0.0:' + PORT);
});
