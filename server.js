'use strict';
const express = require('express');
const http = require('http');
const crypto = require('crypto');
const path = require('path');
const { Server } = require('socket.io');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
// The owner is bound to a single account id, never to an email address.
const OWNER_USER_ID = Number(process.env.OWNER_USER_ID || 0) || null;
const SESSION_SECRET = process.env.SESSION_SECRET || 'world-one-dev-secret-change-me';
const DATABASE_URL = process.env.DATABASE_URL || '';
const COOKIE = 'wo_session';
const DAY_MS = 12 * 60 * 1000; // full day/night cycle

if (!DATABASE_URL) {
  console.warn('[world-one] DATABASE_URL is not set');
}

const needsSsl = DATABASE_URL && !/localhost|127\.0\.0\.1/.test(DATABASE_URL);
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
  max: 6,
  idleTimeoutMillis: 20000
});
pool.on('error', (e) => console.error('[db] pool error', e.message));

/* ---------------- schema ---------------- */
async function initDb() {
  const sql = `
  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    display_name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#38bdf8',
    outfit TEXT NOT NULL DEFAULT 'explorer',
    role TEXT NOT NULL DEFAULT 'player',
    status TEXT NOT NULL DEFAULT 'active',
    coins INTEGER NOT NULL DEFAULT 0,
    x REAL NOT NULL DEFAULT 0,
    y REAL NOT NULL DEFAULT 0,
    z REAL NOT NULL DEFAULT 0,
    ry REAL NOT NULL DEFAULT 0,
    quests JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS messages (
    id SERIAL PRIMARY KEY,
    user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    display_name TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS announcements (
    id SERIAL PRIMARY KEY,
    body TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE TABLE IF NOT EXISTS mod_log (
    id SERIAL PRIMARY KEY,
    actor_id INTEGER,
    action TEXT NOT NULL,
    target_id INTEGER,
    detail TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS messages_created_idx ON messages (created_at DESC);
  `;
  for (let attempt = 1; attempt <= 6; attempt++) {
    try {
      await pool.query(sql);
      console.log('[db] schema ready');
      return;
    } catch (e) {
      console.error('[db] init attempt ' + attempt + ' failed: ' + e.message);
      await new Promise((r) => setTimeout(r, 1500 * attempt));
    }
  }
  throw new Error('database init failed');
}

/* ---------------- auth helpers ---------------- */
function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = crypto.scryptSync(pw, salt, 64).toString('hex');
  return 'scrypt$' + salt + '$' + key;
}
function verifyPassword(pw, stored) {
  try {
    const parts = String(stored).split('$');
    if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
    const cand = crypto.scryptSync(pw, parts[1], 64);
    const known = Buffer.from(parts[2], 'hex');
    return cand.length === known.length && crypto.timingSafeEqual(cand, known);
  } catch (e) {
    return false;
  }
}
function signSession(userId) {
  const exp = Date.now() + 1000 * 60 * 60 * 24 * 30;
  const payload = userId + '.' + exp;
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  return payload + '.' + sig;
}
function readSession(token) {
  if (!token) return null;
  const parts = String(token).split('.');
  if (parts.length !== 3) return null;
  const payload = parts[0] + '.' + parts[1];
  const sig = crypto.createHmac('sha256', SESSION_SECRET).update(payload).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(parts[2]);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  const exp = Number(parts[1]);
  if (!exp || exp < Date.now()) return null;
  const id = Number(parts[0]);
  return Number.isInteger(id) && id > 0 ? id : null;
}
function parseCookies(header) {
  const out = {};
  if (!header) return out;
  header.split(';').forEach((pair) => {
    const i = pair.indexOf('=');
    if (i < 0) return;
    const k = pair.slice(0, i).trim();
    const v = pair.slice(i + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  });
  return out;
}
function cookieHeader(token, maxAgeSec) {
  return COOKIE + '=' + encodeURIComponent(token) + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAgeSec + (process.env.NODE_ENV === 'production' ? '; Secure' : '');
}

/* ---------------- rate limits ---------------- */
const buckets = new Map();
function limited(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now > b.reset) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.n++;
  if (buckets.size > 5000) buckets.clear();
  return b.n > max;
}

/* ---------------- world rules ---------------- */
const WORLD = { half: 285 };
const SPAWN = { x: 0, y: 0, z: 10 };
const QUESTS = {
  island:  { title: 'استكشف الجزيرة', reward: 25, x: 0, z: 232, r: 42 },
  desert:  { title: 'اعبر الصحراء', reward: 20, x: 205, z: 10, r: 48 },
  peaks:   { title: 'اوصل لقمة الجبال', reward: 30, x: -200, z: -45, r: 45 },
  city:    { title: 'اوصل لباب المدينة الشمالي', reward: 10, x: 0, z: -58, r: 20 }
};
function clampWorld(v) { return Math.max(-WORLD.half, Math.min(WORLD.half, Number(v) || 0)); }
function questDoneHere(quest, x, z) {
  const dx = x - quest.x, dz = z - quest.z;
  return Math.sqrt(dx * dx + dz * dz) <= quest.r;
}
function dayFraction() {
  // in-game clock follows real Cairo time (UTC+2), so day and night match the players' day
  const now = new Date();
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes() + 120;
  return ((minutes % 1440) / 1440);
}

/* ---------------- app ---------------- */
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(express.json({ limit: '32kb' }));
app.use(express.static(path.join(__dirname, 'public'), {
  index: 'index.html',
  etag: true,
  setHeaders(res, filePath) {
    // HTML must never be cached so a deploy is picked up; assets revalidate every load
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
    else res.setHeader('Cache-Control', 'no-cache');
  }
}));

function currentUser(req) {
  const id = readSession(parseCookies(req.headers.cookie)[COOKIE]);
  if (!id) return null;
  return id;
}

app.get('/health', async (req, res) => {
  try {
    const r = await pool.query('SELECT count(*)::int AS users FROM users');
    res.json({ ok: true, users: r.rows[0].users, online: players.size, uptime: Math.round(process.uptime()) });
  } catch (e) {
    res.status(500).json({ ok: false, error: e.message });
  }
});

app.get('/api/me', async (req, res) => {
  const id = currentUser(req);
  if (!id) return res.status(401).json({ error: 'unauthorized' });
  try {
    const r = await pool.query('SELECT id,email,display_name,color,outfit,role,status,coins,quests,x,z FROM users WHERE id=$1', [id]);
    if (!r.rowCount) return res.status(401).json({ error: 'unauthorized' });
    const u = r.rows[0];
    if (u.status === 'banned') return res.status(403).json({ error: 'banned' });
    res.json({ user: publicUser(u), quests: QUESTS });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

/* the bound owner account always carries the owner role, and nobody else can */
async function assertOwner(u) {
  if (!OWNER_USER_ID || !u || u.id !== OWNER_USER_ID) return u;
  if (u.role !== 'owner') {
    try {
      await pool.query("UPDATE users SET role='owner' WHERE id=$1", [u.id]);
      u.role = 'owner';
    } catch (e) { console.error('[owner]', e.message); }
  }
  return u;
}

function publicUser(u) {
  return {
    id: u.id, email: u.email, name: u.display_name, color: u.color, outfit: u.outfit,
    role: u.role, status: u.status, coins: u.coins, quests: u.quests || {},
    x: u.x, z: u.z
  };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const COLORS = ['#38bdf8', '#f472b6', '#facc15', '#4ade80', '#a78bfa', '#fb923c', '#f87171', '#e5e7eb'];
const OUTFITS = ['explorer', 'trader', 'ranger', 'royal'];

app.post('/api/signup', async (req, res) => {
  const ip = req.ip || 'x';
  if (limited('signup:' + ip, 12, 10 * 60 * 1000)) return res.status(429).json({ error: 'too_many' });
  const body = req.body || {};
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  const name = String(body.name || '').trim().replace(/\s+/g, ' ').slice(0, 20);
  const color = COLORS.includes(body.color) ? body.color : COLORS[0];
  const outfit = OUTFITS.includes(body.outfit) ? body.outfit : OUTFITS[0];
  if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'email', message: 'الإيميل مش صح' });
  if (password.length < 6) return res.status(400).json({ error: 'password', message: 'الباسورد لازم 6 حروف على الأقل' });
  if (name.length < 2) return res.status(400).json({ error: 'name', message: 'اكتب اسم من حرفين على الأقل' });
  try {
    const role = 'player'; // owner is granted only by scripts/grant-owner.js + OWNER_USER_ID
    const r = await pool.query(
      `INSERT INTO users (email, password_hash, display_name, color, outfit, role, x, y, z)
       VALUES ($1,$2,$3,$4,$5,$6,$7,0,$8)
       ON CONFLICT (email) DO NOTHING
       RETURNING id,email,display_name,color,outfit,role,status,coins,quests,x,z`,
      [email, hashPassword(password), name, color, outfit, role, SPAWN.x + (Math.random() * 8 - 4), SPAWN.z + (Math.random() * 8 - 4)]
    );
    if (!r.rowCount) return res.status(409).json({ error: 'exists', message: 'الإيميل ده متسجل قبل كده' });
    const u = r.rows[0];
    res.setHeader('Set-Cookie', cookieHeader(signSession(u.id), 60 * 60 * 24 * 30));
    res.json({ user: publicUser(u), quests: QUESTS });
  } catch (e) {
    console.error('[signup]', e.message);
    res.status(500).json({ error: 'server', message: 'حصلت مشكلة، جرب تاني' });
  }
});

app.post('/api/login', async (req, res) => {
  const ip = req.ip || 'x';
  if (limited('login:' + ip, 20, 10 * 60 * 1000)) return res.status(429).json({ error: 'too_many', message: 'محاولات كتير، استنى شوية' });
  const email = String((req.body || {}).email || '').trim().toLowerCase();
  const password = String((req.body || {}).password || '');
  try {
    const r = await pool.query('SELECT * FROM users WHERE email=$1', [email]);
    if (!r.rowCount || !verifyPassword(password, r.rows[0].password_hash)) {
      return res.status(401).json({ error: 'bad', message: 'الإيميل أو الباسورد غلط' });
    }
    const u = r.rows[0];
    if (u.status === 'banned') return res.status(403).json({ error: 'banned', message: 'الحساب ده محظور' });
    await assertOwner(u);
    res.setHeader('Set-Cookie', cookieHeader(signSession(u.id), 60 * 60 * 24 * 30));
    res.json({ user: publicUser(u), quests: QUESTS });
  } catch (e) {
    console.error('[login]', e.message);
    res.status(500).json({ error: 'server', message: 'حصلت مشكلة، جرب تاني' });
  }
});

app.post('/api/logout', (req, res) => {
  res.setHeader('Set-Cookie', COOKIE + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/chat', async (req, res) => {
  try {
    const r = await pool.query('SELECT id, display_name AS name, body, created_at FROM messages ORDER BY id DESC LIMIT 60');
    res.json({ messages: r.rows.reverse() });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/leaderboard', async (req, res) => {
  try {
    const r = await pool.query('SELECT display_name AS name, coins FROM users WHERE status=$1 ORDER BY coins DESC, id ASC LIMIT 10', ['active']);
    res.json({ players: r.rows });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/admin/players', async (req, res) => {
  const id = currentUser(req);
  if (!id) return res.status(401).json({ error: 'unauthorized' });
  try {
    const me = await pool.query('SELECT role FROM users WHERE id=$1', [id]);
    if (!me.rowCount || me.rowCount.role !== 'owner') { /* noop */ }
    if (!me.rowCount || me.rows[0].role !== 'owner') return res.status(403).json({ error: 'forbidden' });
    const r = await pool.query(`SELECT id, email, display_name AS name, role, status, coins, last_seen
                                FROM users ORDER BY last_seen DESC LIMIT 100`);
    res.json({ players: r.rows, online: Array.from(players.values()).map(p => ({ id: p.userId, name: p.name })) });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

/* ---------------- socket server ---------------- */
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false }, maxHttpBufferSize: 1e5, pingInterval: 20000, pingTimeout: 25000 });

const players = new Map(); // socket.id -> player state

io.use(async (socket, next) => {
  try {
    const cookies = parseCookies(socket.request.headers.cookie);
    const id = readSession(cookies[COOKIE]);
    if (!id) return next(new Error('unauthorized'));
    const r = await pool.query('SELECT * FROM users WHERE id=$1', [id]);
    if (!r.rowCount) return next(new Error('unauthorized'));
    const u = r.rows[0];
    if (u.status === 'banned') return next(new Error('banned'));
    await assertOwner(u);
    socket.data.user = u;
    next();
  } catch (e) {
    next(new Error('unauthorized'));
  }
});

io.on('connection', async (socket) => {
  const u = socket.data.user;
  const state = {
    socketId: socket.id,
    userId: u.id,
    name: u.display_name,
    color: u.color,
    outfit: u.outfit,
    role: u.role,
    coins: u.coins,
    x: clampWorld(u.x || SPAWN.x),
    y: 0,
    z: clampWorld(u.z || SPAWN.z),
    ry: Number(u.ry) || 0,
    moving: false,
    quests: u.quests || {},
    joinedAt: Date.now()
  };
  players.set(socket.id, state);
  console.log('[join]', u.email, socket.id, 'online=' + players.size);

  socket.emit('welcome', {
    me: { id: u.id, name: state.name, color: state.color, outfit: state.outfit, role: state.role, coins: state.coins, x: state.x, z: state.z },
    quests: QUESTS,
    questsDone: state.quests,
    t: dayFraction(),
    online: players.size
  });
  socket.broadcast.emit('playerJoined', snap(state));
  io.emit('online', players.size);

  let lastChat = 0;
  socket.on('move', (p) => {
    if (!p) return;
    state.x = clampWorld(p.x);
    state.y = Math.max(0, Math.min(30, Number(p.y) || 0));
    state.z = clampWorld(p.z);
    state.ry = Number(p.ry) || 0;
    state.moving = !!p.moving;
    checkQuests(state, socket);
  });

  socket.on('chat', async (msg) => {
    const now = Date.now();
    if (now - lastChat < 1200) return;
    const body = String((msg && msg.body) || '').replace(/\s+/g, ' ').trim().slice(0, 240);
    if (!body) return;
    lastChat = now;
    try {
      const r = await pool.query('INSERT INTO messages (user_id, display_name, body) VALUES ($1,$2,$3) RETURNING id, created_at', [state.userId, state.name, body]);
      io.emit('chat', { id: r.rows[0].id, name: state.name, body, at: r.rows[0].created_at, userId: state.userId });
    } catch (e) {
      console.error('[chat]', e.message);
    }
  });

  /* admin actions */
  function requireOwner() {
    return state.role === 'owner';
  }
  socket.on('admin:kick', async (data) => {
    if (!requireOwner()) return;
    const targetId = Number(data && data.userId);
    let kicked = 0;
    for (const [sid, p] of players) {
      if (p.userId === targetId) {
        const s = io.sockets.sockets.get(sid);
        if (s) { s.emit('kicked', { reason: 'تم طردك بواسطة المالك' }); s.disconnect(true); kicked++; }
      }
    }
    await logMod(state.userId, 'kick', targetId, null);
    socket.emit('admin:result', { ok: true, message: 'تم الطرد (' + kicked + ')' });
  });
  socket.on('admin:ban', async (data) => {
    if (!requireOwner()) return;
    const targetId = Number(data && data.userId);
    const reason = String((data && data.reason) || 'مخالفة القواعد').slice(0, 200);
    try {
      await pool.query('UPDATE users SET status=$1 WHERE id=$2 AND role<>$3', ['banned', targetId, 'owner']);
      for (const [sid, p] of players) {
        if (p.userId === targetId) {
          const s = io.sockets.sockets.get(sid);
          if (s) { s.emit('kicked', { reason: 'تم حظرك: ' + reason }); s.disconnect(true); }
        }
      }
      await logMod(state.userId, 'ban', targetId, reason);
      socket.emit('admin:result', { ok: true, message: 'تم الحظر' });
    } catch (e) { socket.emit('admin:result', { ok: false, message: e.message }); }
  });
  socket.on('admin:unban', async (data) => {
    if (!requireOwner()) return;
    const targetId = Number(data && data.userId);
    await pool.query('UPDATE users SET status=$1 WHERE id=$2', ['active', targetId]);
    await logMod(state.userId, 'unban', targetId, null);
    socket.emit('admin:result', { ok: true, message: 'تم فك الحظر' });
  });
  socket.on('admin:teleport', (data) => {
    if (!requireOwner()) return;
    const targetId = Number(data && data.userId);
    const x = clampWorld(data && data.x), z = clampWorld(data && data.z);
    let moved = 0;
    for (const [sid, p] of players) {
      if (p.userId === targetId) {
        const s = io.sockets.sockets.get(sid);
        if (s) { s.emit('teleport', { x, z }); moved++; }
      }
    }
    logMod(state.userId, 'teleport', targetId, x + ',' + z);
    socket.emit('admin:result', { ok: true, message: 'تم النقل (' + moved + ')' });
  });
  socket.on('admin:announce', async (data) => {
    if (!requireOwner()) return;
    const body = String((data && data.body) || '').trim().slice(0, 200);
    if (!body) return;
    try {
      await pool.query('INSERT INTO announcements (body) VALUES ($1)', [body]);
      io.emit('announce', { body, at: new Date().toISOString() });
      await logMod(state.userId, 'announce', null, body);
      socket.emit('admin:result', { ok: true, message: 'تم الإرسال' });
    } catch (e) { socket.emit('admin:result', { ok: false, message: e.message }); }
  });

  socket.on('disconnect', async () => {
    players.delete(socket.id);
    io.emit('playerLeft', { id: state.userId, socketId: socket.id });
    io.emit('online', players.size);
    try {
      await pool.query('UPDATE users SET x=$1, z=$2, ry=$3, coins=$4, quests=$5, last_seen=now() WHERE id=$6',
        [state.x, state.z, state.ry, state.coins, JSON.stringify(state.quests), state.userId]);
    } catch (e) { /* ignore */ }
  });
});

function snap(p) {
  return { socketId: p.socketId, id: p.userId, name: p.name, color: p.color, outfit: p.outfit, role: p.role, x: p.x, y: p.y, z: p.z, ry: p.ry, moving: p.moving };
}

async function checkQuests(state, socket) {
  for (const key of Object.keys(QUESTS)) {
    if (state.quests[key]) continue;
    if (!questDoneHere(QUESTS[key], state.x, state.z)) continue;
    state.quests = Object.assign({}, state.quests, { [key]: new Date().toISOString() });
    state.coins += QUESTS[key].reward;
    try {
      await pool.query('UPDATE users SET coins=$1, quests=$2 WHERE id=$3', [state.coins, JSON.stringify(state.quests), state.userId]);
    } catch (e) { console.error('[quest]', e.message); }
    socket.emit('questDone', { key, title: QUESTS[key].title, reward: QUESTS[key].reward, coins: state.coins, quests: state.quests });
  }
}

async function logMod(actorId, action, targetId, detail) {
  try { await pool.query('INSERT INTO mod_log (actor_id, action, target_id, detail) VALUES ($1,$2,$3,$4)', [actorId, action, targetId || null, detail]); }
  catch (e) { /* ignore */ }
}

/* broadcast loop */
setInterval(() => {
  if (!players.size) return;
  const list = Array.from(players.values()).map(snap);
  io.emit('world', { players: list, t: dayFraction() });
}, 100);

/* keep last_seen fresh */
setInterval(() => {
  const ids = Array.from(new Set(Array.from(players.values()).map((p) => p.userId)));
  if (!ids.length) return;
  pool.query('UPDATE users SET last_seen=now() WHERE id = ANY($1::int[])', [ids]).catch(() => {});
}, 60000);

initDb().then(() => {
  server.listen(PORT, () => console.log('[world-one] listening on ' + PORT));
}).catch((e) => {
  console.error('[world-one] fatal', e.message);
  process.exit(1);
});
