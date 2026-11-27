'use strict';
// FTAP Pro Check - tiny dependency-free server (Node 18+).
// The admin password is NEVER sent to the browser: only a salted scrypt hash lives here,
// and the check happens on the server.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_FILE = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const USERS_API = process.env.USERS_API || 'https://users.roblox.com';
const THUMBS_API = process.env.THUMBS_API || 'https://thumbnails.roblox.com';

// Salted scrypt hash of the admin password. Change it with: node set-password.js
const ADMIN_SALT = process.env.ADMIN_SALT || '404c69b275a28f4770b6ad109aeafb86';
const ADMIN_HASH = process.env.ADMIN_HASH || '0ed052337a878f798f3aa4093ca6c30fe3cbf4a674550885927f1964a2f83a70';

const NAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const DEFAULT_COLOR = '#ffb400';
const SESSION_MS = 8 * 60 * 60 * 1000;

/* ---------- storage ---------- */
let db = { pros: {}, requests: [] };
try { db = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); } catch { /* first run */ }
db.pros = db.pros || {};
db.requests = db.requests || [];
function save() {
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

/* ---------- small helpers ---------- */
const hits = new Map();
function recent(key, win) {
  const now = Date.now();
  const a = (hits.get(key) || []).filter(t => now - t < win);
  hits.set(key, a);
  return a;
}
function hit(key) {
  const a = hits.get(key) || [];
  a.push(Date.now());
  hits.set(key, a);
}
setInterval(() => { for (const k of hits.keys()) if (!recent(k, 3600000).length) hits.delete(k); }, 600000).unref();

const sessions = new Map();
function isAdmin(req) {
  const h = req.headers.authorization || '';
  const t = h.startsWith('Bearer ') ? h.slice(7) : '';
  const exp = sessions.get(t);
  if (!exp) return false;
  if (exp < Date.now()) { sessions.delete(t); return false; }
  return true;
}
function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length === 0 || pw.length > 200) return false;
  const got = crypto.scryptSync(pw, ADMIN_SALT, 32);
  return crypto.timingSafeEqual(got, Buffer.from(ADMIN_HASH, 'hex'));
}

const SEC_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy':
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'"
};
function send(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...SEC_HEADERS });
  res.end(JSON.stringify(obj));
}
function readJson(req, limit = 10000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('Request too large')); req.destroy(); }
      else chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString() || '{}')); }
      catch { reject(new Error('Bad JSON')); }
    });
    req.on('error', reject);
  });
}

/* ---------- Roblox ---------- */
const lookupCache = new Map();
async function robloxLookup(name) {
  const key = name.toLowerCase();
  const c = lookupCache.get(key);
  if (c && Date.now() - c.t < 300000) return c.v;
  const r = await fetch(`${USERS_API}/v1/usernames/users`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ usernames: [name], excludeBannedUsers: false }),
    signal: AbortSignal.timeout(8000)
  });
  if (!r.ok) throw new Error('roblox users ' + r.status);
  const j = await r.json();
  const u = j.data && j.data[0];
  const v = u ? { id: String(u.id), name: u.name, displayName: u.displayName || u.name } : null;
  lookupCache.set(key, { t: Date.now(), v });
  if (lookupCache.size > 500) lookupCache.delete(lookupCache.keys().next().value);
  return v;
}

const avatarCache = new Map();
async function getAvatar(id) {
  const c = avatarCache.get(id);
  if (c && Date.now() - c.t < 600000) return c.v;
  let v = null;
  try {
    const r = await fetch(`${THUMBS_API}/v1/users/avatar-headshot?userIds=${id}&size=420x420&format=Png&isCircular=false`, { signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      const j = await r.json();
      const d = j.data && j.data[0];
      if (d && d.state === 'Completed' && d.imageUrl) {
        const host = new URL(d.imageUrl).hostname;
        if (/(^|\.)rbxcdn\.com$/.test(host) || process.env.ALLOW_ANY_IMG === '1') {
          const ir = await fetch(d.imageUrl, { signal: AbortSignal.timeout(8000) });
          const type = ir.headers.get('content-type') || '';
          if (ir.ok && type.startsWith('image/')) v = { type, buf: Buffer.from(await ir.arrayBuffer()) };
        }
      }
    }
  } catch { v = null; }
  if (v) {
    avatarCache.set(id, { t: Date.now(), v });
    if (avatarCache.size > 200) avatarCache.delete(avatarCache.keys().next().value);
  }
  return v;
}

/* ---------- API ---------- */
const publicPro = p => ({ userId: p.userId, name: p.name, displayName: p.displayName, color: p.color, approvedAt: p.approvedAt });
const ipOf = req => req.socket.remoteAddress || 'x';

async function api(req, res, url, p) {
  const m = req.method;
  const ip = ipOf(req);

  if (m === 'GET' && p === '/api/player') {
    const name = (url.searchParams.get('name') || '').trim();
    if (!NAME_RE.test(name)) return send(res, 400, { error: 'Roblox usernames are 3-20 letters, numbers or underscores.' });
    if (recent('p:' + ip, 60000).length >= 30) return send(res, 429, { error: 'Slow down a little and try again.' });
    hit('p:' + ip);
    let u;
    try { u = await robloxLookup(name); }
    catch { return send(res, 502, { error: 'Could not reach Roblox right now. Try again in a minute.' }); }
    if (!u) return send(res, 404, { error: 'No Roblox player with that name.' });
    const pro = db.pros[u.id];
    if (pro && (pro.name !== u.name || pro.displayName !== u.displayName)) {
      pro.name = u.name; pro.displayName = u.displayName; save();
    }
    return send(res, 200, { id: u.id, name: u.name, displayName: u.displayName, isPro: !!pro, color: pro ? pro.color : null, approvedAt: pro ? pro.approvedAt : null });
  }

  if (m === 'GET' && p.startsWith('/api/avatar/')) {
    const id = p.slice('/api/avatar/'.length);
    if (!/^\d{1,15}$/.test(id)) return send(res, 400, { error: 'Bad id' });
    const img = await getAvatar(id);
    if (!img) return send(res, 404, { error: 'No avatar' });
    res.writeHead(200, { 'content-type': img.type, 'cache-control': 'public, max-age=600', ...SEC_HEADERS });
    return res.end(img.buf);
  }

  if (m === 'GET' && p === '/api/pros') {
    const list = Object.values(db.pros).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return send(res, 200, list.map(publicPro));
  }

  if (m === 'POST' && p === '/api/tryout') {
    const body = await readJson(req);
    const robloxName = String(body.robloxName || '').trim();
    const note = String(body.note || '').trim().slice(0, 300);
    if (!NAME_RE.test(robloxName)) return send(res, 400, { error: 'Enter a valid Roblox username.' });
    if (recent('t:' + ip, 3600000).length >= 3) return send(res, 429, { error: 'Too many requests from you. Please call instead.' });
    if (db.requests.length >= 500) return send(res, 503, { error: 'The tryout list is full right now. Please call instead.' });
    hit('t:' + ip);
    db.requests.push({ id: crypto.randomBytes(6).toString('hex'), robloxName, note, createdAt: new Date().toISOString(), status: 'new' });
    save();
    return send(res, 200, { ok: true });
  }

  if (m === 'POST' && p === '/api/admin/login') {
    if (recent('l:' + ip, 600000).length >= 5) return send(res, 429, { error: 'Too many wrong tries. Wait 10 minutes.' });
    const body = await readJson(req, 1000);
    if (!checkPassword(body.password)) { hit('l:' + ip); return send(res, 401, { error: 'Wrong password.' }); }
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, Date.now() + SESSION_MS);
    return send(res, 200, { token });
  }

  // everything below needs an admin session
  if (p.startsWith('/api/admin/')) {
    if (!isAdmin(req)) return send(res, 401, { error: 'Admin login expired. Log in again.' });

    if (m === 'GET' && p === '/api/admin/me') return send(res, 200, { ok: true });

    if (m === 'POST' && p === '/api/admin/logout') {
      sessions.delete((req.headers.authorization || '').slice(7));
      return send(res, 200, { ok: true });
    }

    if (m === 'POST' && p === '/api/admin/pro') {
      const b = await readJson(req);
      const userId = String(b.userId || '');
      if (!/^\d{1,15}$/.test(userId)) return send(res, 400, { error: 'Bad user id.' });
      if (b.isPro === false) {
        delete db.pros[userId];
        save();
        return send(res, 200, { isPro: false });
      }
      const existing = db.pros[userId];
      const name = String(b.name || (existing && existing.name) || '');
      if (!NAME_RE.test(name)) return send(res, 400, { error: 'Bad username.' });
      const color = COLOR_RE.test(b.color || '') ? b.color.toLowerCase() : (existing ? existing.color : DEFAULT_COLOR);
      db.pros[userId] = {
        userId,
        name,
        displayName: String(b.displayName || (existing && existing.displayName) || name).slice(0, 40),
        color,
        approvedAt: existing ? existing.approvedAt : new Date().toISOString()
      };
      save();
      return send(res, 200, { isPro: true, color, approvedAt: db.pros[userId].approvedAt });
    }

    if (m === 'GET' && p === '/api/admin/requests') {
      return send(res, 200, db.requests.slice().reverse());
    }

    if (m === 'POST' && p === '/api/admin/request') {
      const b = await readJson(req);
      const i = db.requests.findIndex(r => r.id === b.id);
      if (i < 0) return send(res, 404, { error: 'Request not found.' });
      if (b.action === 'delete') db.requests.splice(i, 1);
      else if (b.action === 'done') db.requests[i].status = 'done';
      else if (b.action === 'reopen') db.requests[i].status = 'new';
      else return send(res, 400, { error: 'Bad action.' });
      save();
      return send(res, 200, { ok: true });
    }
  }

  return send(res, 404, { error: 'Not found' });
}

/* ---------- static files ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };
function serveStatic(req, res, p) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed' });
  let rel = decodeURIComponent(p);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep) || path.basename(file).startsWith('.')) return send(res, 404, { error: 'Not found' });
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache', ...SEC_HEADERS });
    res.end(req.method === 'HEAD' ? undefined : buf);
  });
}

http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) await api(req, res, url, url.pathname);
    else serveStatic(req, res, url.pathname);
  } catch (e) {
    if (!res.headersSent) send(res, e && /Bad JSON|too large/.test(e.message) ? 400 : 500, { error: e && /Bad JSON|too large/.test(e.message) ? e.message : 'Server error' });
    else res.end();
  }
}).listen(PORT, () => console.log(`FTAP Pro Check running at http://localhost:${PORT}`));
