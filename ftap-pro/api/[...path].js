'use strict';
const crypto = require('node:crypto');
const { neon } = require('@neondatabase/serverless');

const NAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const DEFAULT_COLOR = '#ffb400';
const SESSION_MS = 8 * 60 * 60 * 1000;
const ADMIN_SALT = process.env.ADMIN_SALT || '404c69b275a28f4770b6ad109aeafb86';
const ADMIN_HASH = process.env.ADMIN_HASH || '0ed052337a878f798f3aa4093ca6c30fe3cbf4a674550885927f1964a2f83a70';
const TOKEN_SECRET = process.env.ADMIN_TOKEN_SECRET || (ADMIN_SALT + ADMIN_HASH);
const USERS_API = 'https://users.roblox.com';
const THUMBS_API = 'https://thumbnails.roblox.com';
const sql = process.env.DATABASE_URL ? neon(process.env.DATABASE_URL) : null;
let schemaReady;

const headers = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store'
};
function json(res, status, data) {
  res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(data));
}
function fail(res, status, message) { return json(res, status, { error: message }); }
async function body(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  let raw = '';
  for await (const chunk of req) { raw += chunk; if (raw.length > 12000) throw new Error('Request too large'); }
  try { return JSON.parse(raw || '{}'); } catch { throw new Error('Bad JSON'); }
}
async function db() {
  if (!sql) throw new Error('Database is not configured. Add DATABASE_URL in Vercel Environment Variables.');
  if (!schemaReady) schemaReady = (async () => {
    await sql`CREATE TABLE IF NOT EXISTS ftap_pros (
      user_id TEXT PRIMARY KEY, name TEXT NOT NULL, display_name TEXT NOT NULL,
      color TEXT NOT NULL DEFAULT '#ffb400', approved_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`;
    await sql`CREATE TABLE IF NOT EXISTS ftap_requests (
      id TEXT PRIMARY KEY, roblox_name TEXT NOT NULL, note TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), status TEXT NOT NULL DEFAULT 'new'
    )`;
  })().catch(err => { schemaReady = null; throw err; });
  await schemaReady;
  return sql;
}
function checkPassword(pw) {
  if (typeof pw !== 'string' || !pw || pw.length > 200) return false;
  try {
    const got = crypto.scryptSync(pw, ADMIN_SALT, 32);
    const expected = Buffer.from(ADMIN_HASH, 'hex');
    return expected.length === 32 && crypto.timingSafeEqual(got, expected);
  } catch { return false; }
}
function makeToken() {
  const payload = Buffer.from(JSON.stringify({ exp: Date.now() + SESSION_MS })).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function isAdmin(req) {
  const auth = req.headers.authorization || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return false;
  const expected = crypto.createHmac('sha256', TOKEN_SECRET).update(payload).digest();
  let actual;
  try { actual = Buffer.from(sig, 'base64url'); } catch { return false; }
  if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return false;
  try { return JSON.parse(Buffer.from(payload, 'base64url').toString()).exp > Date.now(); } catch { return false; }
}
async function robloxLookup(name) {
  const r = await fetch(`${USERS_API}/v1/usernames/users`, {
    method:'POST', headers:{'content-type':'application/json'},
    body:JSON.stringify({ usernames:[name], excludeBannedUsers:false }),
    signal:AbortSignal.timeout(9000)
  });
  if (!r.ok) throw new Error('Roblox lookup failed');
  const j = await r.json(), u = j.data && j.data[0];
  return u ? { id:String(u.id), name:u.name, displayName:u.displayName || u.name } : null;
}
async function avatar(res, id) {
  if (!/^\d{1,15}$/.test(id)) return fail(res,400,'Bad id');
  try {
    const r = await fetch(`${THUMBS_API}/v1/users/avatar-headshot?userIds=${id}&size=420x420&format=Png&isCircular=false`, {signal:AbortSignal.timeout(9000)});
    if (!r.ok) return fail(res,404,'No avatar');
    const j = await r.json(), item = j.data && j.data[0];
    if (!item || item.state !== 'Completed' || !item.imageUrl) return fail(res,404,'No avatar');
    const host = new URL(item.imageUrl).hostname;
    if (!/(^|\.)rbxcdn\.com$/.test(host)) return fail(res,502,'Unexpected avatar host');
    const img = await fetch(item.imageUrl,{signal:AbortSignal.timeout(9000)});
    const type = img.headers.get('content-type') || '';
    if (!img.ok || !type.startsWith('image/')) return fail(res,404,'No avatar');
    res.writeHead(200,{'Content-Type':type,'Cache-Control':'public, max-age=600','X-Content-Type-Options':'nosniff'});
    res.end(Buffer.from(await img.arrayBuffer()));
  } catch { return fail(res,502,'Could not load Roblox avatar right now.'); }
}
function publicPro(p) { return { userId:p.user_id, name:p.name, displayName:p.display_name, color:p.color, approvedAt:new Date(p.approved_at).toISOString() }; }

module.exports = async function handler(req, res) {
  try {
    const url = new URL(req.url, 'https://ftap-pro.vercel.app');
    const p = url.pathname;
    const method = req.method;
    if (method === 'OPTIONS') { res.writeHead(204, {'Access-Control-Allow-Origin':'*','Access-Control-Allow-Methods':'GET,POST,OPTIONS','Access-Control-Allow-Headers':'Content-Type,Authorization'}); return res.end(); }
    if (method === 'GET' && p === '/api/health') return json(res,200,{ok:true,service:'FTAP Pro'});
    if (method === 'GET' && p.startsWith('/api/avatar/')) return avatar(res,p.slice('/api/avatar/'.length));

    if (method === 'GET' && p === '/api/player') {
      const name = (url.searchParams.get('name') || '').trim();
      if (!NAME_RE.test(name)) return fail(res,400,'Roblox usernames are 3-20 letters, numbers or underscores.');
      let user;
      try { user = await robloxLookup(name); } catch { return fail(res,502,'Could not reach Roblox right now. Try again in a minute.'); }
      if (!user) return fail(res,404,'No Roblox player with that name.');
      const rows = await (await db())`SELECT * FROM ftap_pros WHERE user_id=${user.id} LIMIT 1`;
      const pro = rows[0];
      if (pro && (pro.name !== user.name || pro.display_name !== user.displayName)) {
        await sql`UPDATE ftap_pros SET name=${user.name}, display_name=${user.displayName} WHERE user_id=${user.id}`;
      }
      return json(res,200,{id:user.id,name:user.name,displayName:user.displayName,isPro:!!pro,color:pro?.color || null,approvedAt:pro ? new Date(pro.approved_at).toISOString() : null});
    }
    if (method === 'GET' && p === '/api/pros') {
      const rows = await (await db())`SELECT * FROM ftap_pros ORDER BY name ASC`;
      return json(res,200,rows.map(publicPro));
    }
    if (method === 'POST' && p === '/api/tryout') {
      const b = await body(req), robloxName = String(b.robloxName || '').trim(), note = String(b.note || '').trim().slice(0,300);
      if (!NAME_RE.test(robloxName)) return fail(res,400,'Enter a valid Roblox username.');
      const database = await db();
      const count = await database`SELECT COUNT(*)::int AS count FROM ftap_requests`;
      if (count[0].count >= 500) return fail(res,503,'The tryout list is full right now. Please call instead.');
      await database`INSERT INTO ftap_requests (id,roblox_name,note,status) VALUES (${crypto.randomBytes(6).toString('hex')},${robloxName},${note},'new')`;
      return json(res,200,{ok:true});
    }
    if (method === 'POST' && p === '/api/admin/login') {
      const b = await body(req);
      if (!checkPassword(b.password)) return fail(res,401,'Wrong password.');
      return json(res,200,{token:makeToken()});
    }
    if (p.startsWith('/api/admin/')) {
      if (!isAdmin(req)) return fail(res,401,'Admin login expired. Log in again.');
      const database = await db();
      if (method === 'GET' && p === '/api/admin/me') return json(res,200,{ok:true});
      if (method === 'POST' && p === '/api/admin/logout') return json(res,200,{ok:true});
      if (method === 'POST' && p === '/api/admin/pro') {
        const b = await body(req), userId = String(b.userId || '');
        if (!/^\d{1,15}$/.test(userId)) return fail(res,400,'Bad user id.');
        if (b.isPro === false) { await database`DELETE FROM ftap_pros WHERE user_id=${userId}`; return json(res,200,{isPro:false}); }
        const old = await database`SELECT * FROM ftap_pros WHERE user_id=${userId} LIMIT 1`;
        const existing = old[0], name = String(b.name || existing?.name || '');
        if (!NAME_RE.test(name)) return fail(res,400,'Bad username.');
        const color = COLOR_RE.test(b.color || '') ? b.color.toLowerCase() : (existing?.color || DEFAULT_COLOR);
        const displayName = String(b.displayName || existing?.display_name || name).slice(0,40);
        await database`INSERT INTO ftap_pros (user_id,name,display_name,color) VALUES (${userId},${name},${displayName},${color}) ON CONFLICT (user_id) DO UPDATE SET name=EXCLUDED.name,display_name=EXCLUDED.display_name,color=EXCLUDED.color`;
        const saved = await database`SELECT * FROM ftap_pros WHERE user_id=${userId} LIMIT 1`;
        return json(res,200,{isPro:true,color,approvedAt:new Date(saved[0].approved_at).toISOString()});
      }
      if (method === 'GET' && p === '/api/admin/requests') {
        const rows = await database`SELECT id,roblox_name AS "robloxName",note,created_at AS "createdAt",status FROM ftap_requests ORDER BY created_at DESC`;
        return json(res,200,rows);
      }
      if (method === 'POST' && p === '/api/admin/request') {
        const b = await body(req), rows = await database`SELECT id FROM ftap_requests WHERE id=${String(b.id || '')} LIMIT 1`;
        if (!rows.length) return fail(res,404,'Request not found.');
        if (b.action === 'delete') await database`DELETE FROM ftap_requests WHERE id=${b.id}`;
        else if (b.action === 'done') await database`UPDATE ftap_requests SET status='done' WHERE id=${b.id}`;
        else if (b.action === 'reopen') await database`UPDATE ftap_requests SET status='new' WHERE id=${b.id}`;
        else return fail(res,400,'Bad action.');
        return json(res,200,{ok:true});
      }
    }
    return fail(res,404,'Not found');
  } catch (e) {
    console.error('FTAP API error:',e);
    return fail(res,500,e.message && e.message.startsWith('Database is not configured') ? e.message : 'Server error. Check the Vercel function logs.');
  }
};
