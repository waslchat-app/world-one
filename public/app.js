import * as THREE from './vendor/three.module.min.js';

const $ = (s) => document.querySelector(s);
const el = (id) => document.getElementById(id);

const S = {
  me: null,
  quests: {},
  questsDone: {},
  socket: null,
  players: new Map(),
  running: false,
  t: 0.5,
  online: 0,
  keys: Object.create(null),
  yaw: Math.PI,
  pitch: 0.12,
  pos: new THREE.Vector3(0, 0, 8),
  vel: new THREE.Vector3(),
  vy: 0,
  onGround: true,
  speed: 7,
  sprint: 11,
  moving: false,
  lastMoveSent: 0,
  isTouch: window.matchMedia('(hover: none)').matches || 'ontouchstart' in window,
  adminOpen: false,
  adminData: null
};

/* ============ AUTH UI ============ */
const authErr = (which, msg) => { el('err-' + which).textContent = msg || ''; };

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    tab.classList.add('active');
    const isLogin = tab.dataset.tab === 'login';
    el('form-login').classList.toggle('hidden', !isLogin);
    el('form-signup').classList.toggle('hidden', isLogin);
  });
});

let chosenColor = '#38bdf8';
let chosenOutfit = 'explorer';
el('colors').addEventListener('click', (e) => {
  const b = e.target.closest('.swatch');
  if (!b) return;
  document.querySelectorAll('.swatch').forEach((s) => s.classList.remove('active'));
  b.classList.add('active');
  chosenColor = b.dataset.color;
});
el('outfits').addEventListener('click', (e) => {
  const b = e.target.closest('.outfit');
  if (!b) return;
  document.querySelectorAll('.outfit').forEach((s) => s.classList.remove('active'));
  b.classList.add('active');
  chosenOutfit = b.dataset.outfit;
});

async function post(url, body) {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
  let data = {};
  try { data = await r.json(); } catch (e) { /* ignore */ }
  return { ok: r.ok, status: r.status, data };
}

el('form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  authErr('login', '...');
  const r = await post('/api/login', { email: f.get('email'), password: f.get('password') });
  if (!r.ok) return authErr('login', r.data.message || 'مش عارف أدخلك، جرب تاني');
  authErr('login', '');
  startGame(r.data);
});

el('form-signup').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  authErr('signup', '...');
  const r = await post('/api/signup', {
    email: f.get('email'), password: f.get('password'), name: f.get('name'),
    color: chosenColor, outfit: chosenOutfit
  });
  if (!r.ok) return authErr('signup', r.data.message || 'مش عارف أعمل الحساب، جرب تاني');
  authErr('signup', '');
  startGame(r.data);
});

/* ============ THREE SETUP ============ */
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(62, innerWidth / innerHeight, 0.1, 1400);
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
el('scene').appendChild(renderer.domElement);

const hemi = new THREE.HemisphereLight(0xbfd8ff, 0x30402f, 0.7);
scene.add(hemi);
const ambient = new THREE.AmbientLight(0xffffff, 0.25);
scene.add(ambient);
const sun = new THREE.DirectionalLight(0xfff2d0, 1.1);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
sun.shadow.camera.left = -90; sun.shadow.camera.right = 90;
sun.shadow.camera.top = 90; sun.shadow.camera.bottom = -90;
sun.shadow.camera.far = 300;
scene.add(sun);
scene.add(sun.target);
const sunDisc = new THREE.Mesh(new THREE.SphereGeometry(14, 16, 12), new THREE.MeshBasicMaterial({ color: 0xfff0c0 }));
scene.add(sunDisc);
const moonDisc = new THREE.Mesh(new THREE.SphereGeometry(9, 16, 12), new THREE.MeshBasicMaterial({ color: 0xdfe7ff }));
scene.add(moonDisc);

const colliders = []; // {x,z,hw,hd}
const zoneMeshes = [];
const mat = (color, opts) => new THREE.MeshLambertMaterial(Object.assign({ color }, opts || {}));

function box(w, h, d, color, x, y, z, opts) {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color, opts));
  m.position.set(x, y, z);
  m.castShadow = true; m.receiveShadow = true;
  scene.add(m);
  return m;
}
function flat(w, d, color, x, z, y) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, d), mat(color));
  m.rotation.x = -Math.PI / 2;
  m.position.set(x, y || 0.02, z);
  m.receiveShadow = true;
  scene.add(m);
  return m;
}
const rand = (a, b) => a + Math.random() * (b - a);

/* ---- base ground ---- */
const ground = new THREE.Mesh(new THREE.PlaneGeometry(620, 620, 1, 1), mat(0x3f6b46));
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

/* ---- zones ---- */
flat(150, 150, 0x6f7684, 0, 0, 0.03);                 // city plaza
flat(240, 210, 0x2f5c37, 0, -190, 0.035);             // forest
flat(230, 230, 0xd7ae6b, 205, 10, 0.03);              // desert
flat(230, 230, 0x6d6c66, -205, -45, 0.03);            // mountains
/* water + island */
const water = new THREE.Mesh(new THREE.PlaneGeometry(620, 190), new THREE.MeshLambertMaterial({ color: 0x1e6f96, transparent: true, opacity: 0.88 }));
water.rotation.x = -Math.PI / 2;
water.position.set(0, 0.05, 215);
scene.add(water);
const island = new THREE.Mesh(new THREE.CircleGeometry(56, 48), mat(0xe6cf9a));
island.rotation.x = -Math.PI / 2;
island.position.set(0, 0.6, 240);
island.receiveShadow = true;
scene.add(island);
/* bridge to the island */
flat(9, 100, 0x8a5a33, 0, 150, 0.55);

/* ---- city buildings ---- */
const bColors = [0x9aa3b2, 0x7d8798, 0xb3bccb, 0x6b7484, 0xc3c9d4];
for (let gx = -2; gx <= 2; gx++) {
  for (let gz = -2; gz <= 2; gz++) {
    if (gx === 0 || gz === 0) continue; // roads
    const x = gx * 26 + rand(-3, 3), z = gz * 26 + rand(-3, 3);
    const w = rand(9, 14), d = rand(9, 14), h = rand(8, 30);
    box(w, h, d, bColors[Math.floor(rand(0, bColors.length))], x, h / 2, z);
    colliders.push({ x, z, hw: w / 2 + 0.9, hd: d / 2 + 0.9 });
    if (Math.random() > 0.55) {
      const rh = rand(2, 5);
      box(w * 0.5, rh, d * 0.5, 0x555f6d, x, h + rh / 2, z);
    }
  }
}
/* fountain */
const fountain = new THREE.Mesh(new THREE.CylinderGeometry(6, 6.6, 1.2, 24), mat(0x8f97a6));
fountain.position.set(0, 0.6, 0); scene.add(fountain);
const fWater = new THREE.Mesh(new THREE.CylinderGeometry(5.2, 5.2, 0.5, 24), mat(0x2f9fd0));
fWater.position.set(0, 1.1, 0); scene.add(fWater);
colliders.push({ x: 0, z: 0, hw: 6.6, hd: 6.6 });
/* street lamps */
for (let i = -2; i <= 2; i++) {
  for (const p of [-1, 1]) {
    box(0.35, 7, 0.35, 0x3a4250, i * 26 + p * 12, 3.5, p * 12);
    box(0.35, 7, 0.35, 0x3a4250, p * 12, 3.5, i * 26 + p * 12);
  }
}

/* ---- forest trees ---- */
const trunkGeo = new THREE.CylinderGeometry(0.5, 0.7, 4, 6);
const leafGeo = new THREE.ConeGeometry(3.2, 8, 7);
const trunkMat = mat(0x5b3d24);
const leafMats = [mat(0x2f7a45), mat(0x276b3d), mat(0x3a8a4f)];
for (let i = 0; i < 130; i++) {
  const x = rand(-115, 115), z = rand(-290, -105);
  const g = new THREE.Group();
  const t = new THREE.Mesh(trunkGeo, trunkMat); t.position.y = 2; t.castShadow = true;
  const l = new THREE.Mesh(leafGeo, leafMats[i % 3]); l.position.y = 6.5; l.castShadow = true;
  g.add(t, l); g.position.set(x, 0, z); g.scale.setScalar(rand(0.7, 1.4));
  scene.add(g);
  colliders.push({ x, z, hw: 1.1, hd: 1.1 });
}

/* ---- desert ---- */
for (let i = 0; i < 26; i++) {
  const x = rand(120, 300), z = rand(-95, 115);
  const dune = new THREE.Mesh(new THREE.SphereGeometry(rand(6, 16), 12, 8), mat(0xe0be82));
  dune.scale.y = 0.32; dune.position.set(x, 0, z); dune.receiveShadow = true; scene.add(dune);
}
for (let i = 0; i < 22; i++) {
  const x = rand(120, 300), z = rand(-95, 115);
  const r = rand(1, 2.6);
  const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(r), mat(0x9c8a6a));
  rock.position.set(x, r * 0.5, z); rock.castShadow = true; scene.add(rock);
  colliders.push({ x, z, hw: r, hd: r });
}
/* cactus */
for (let i = 0; i < 18; i++) {
  const x = rand(120, 300), z = rand(-95, 115);
  box(1, 6, 1, 0x4f7a3a, x, 3, z);
  box(3, 0.9, 0.9, 0x4f7a3a, x + 1.4, 4.2, z);
  colliders.push({ x, z, hw: 1, hd: 1 });
}

/* ---- mountains ---- */
for (let i = 0; i < 16; i++) {
  const x = rand(-300, -115), z = rand(-160, 70);
  const h = rand(24, 62), r = rand(12, 26);
  const m = new THREE.Mesh(new THREE.ConeGeometry(r, h, 8), mat(0x7c7a72));
  m.position.set(x, h / 2, z); m.castShadow = true; m.receiveShadow = true; scene.add(m);
  const cap = new THREE.Mesh(new THREE.ConeGeometry(r * 0.42, h * 0.3, 8), mat(0xf3f6fb));
  cap.position.set(x, h - h * 0.15, z); scene.add(cap);
  colliders.push({ x, z, hw: r * 0.6, hd: r * 0.6 });
}

/* ---- island palms + hut ---- */
for (let i = 0; i < 12; i++) {
  const a = rand(0, Math.PI * 2), rad = rand(12, 46);
  const x = Math.cos(a) * rad, z = 240 + Math.sin(a) * rad;
  const g = new THREE.Group();
  const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.65, 8, 6), mat(0x7a5230));
  tr.position.y = 4; tr.castShadow = true;
  const lf = new THREE.Mesh(new THREE.ConeGeometry(4, 3.4, 6), mat(0x2f8a4f));
  lf.position.y = 8.6; lf.castShadow = true;
  g.add(tr, lf); g.position.set(x, 0.6, z); scene.add(g);
  colliders.push({ x, z, hw: 0.9, hd: 0.9 });
}
box(10, 6, 10, 0x8a6a45, 0, 3.6, 262);
box(12, 1.2, 12, 0x6d4f30, 0, 7, 262);
colliders.push({ x: 0, z: 262, hw: 6, hd: 6 });

/* zone signposts (labels) */
function signpost(text, x, z, color) {
  const cv = document.createElement('canvas');
  cv.width = 512; cv.height = 128;
  const c = cv.getContext('2d');
  c.fillStyle = 'rgba(8,14,24,0.82)'; c.fillRect(0, 0, 512, 128);
  c.strokeStyle = color; c.lineWidth = 6; c.strokeRect(4, 4, 504, 120);
  c.fillStyle = '#eaf2ff'; c.font = 'bold 60px Tahoma, Arial'; c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillText(text, 256, 68);
  const tex = new THREE.CanvasTexture(cv);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  sp.position.set(x, 9, z); sp.scale.set(16, 4, 1);
  scene.add(sp);
}
signpost('المدينة', 0, 62, '#9aa3b2');
signpost('الغابة', 0, -108, '#4ade80');
signpost('الصحراء', 116, 10, '#f6b73c');
signpost('الجبال', -112, -45, '#cbd5e1');
signpost('الجزيرة', 0, 190, '#38bdf8');

/* zone bands for minimap */
const ZONES = [
  { key: 'city', x: 0, z: 0, w: 150, d: 150, color: '#8b93a3' },
  { key: 'forest', x: 0, z: -190, w: 240, d: 210, color: '#2f7a45' },
  { key: 'desert', x: 205, z: 10, w: 230, d: 230, color: '#d9b06a' },
  { key: 'peaks', x: -205, z: -45, w: 230, d: 230, color: '#9aa1a8' },
  { key: 'island', x: 0, z: 240, w: 112, d: 112, color: '#f2d9a0' }
];

/* ============ AVATARS ============ */
function nameSprite(name, color) {
  const cv = document.createElement('canvas');
  cv.width = 512; cv.height = 128;
  const c = cv.getContext('2d');
  c.fillStyle = 'rgba(6,11,20,0.72)';
  const w = Math.min(480, 40 + name.length * 26);
  c.beginPath();
  if (c.roundRect) c.roundRect(256 - w / 2, 22, w, 84, 26); else c.rect(256 - w / 2, 22, w, 84);
  c.fill();
  c.fillStyle = color || '#8ef0e2';
  c.font = 'bold 54px Tahoma, Arial';
  c.textAlign = 'center'; c.textBaseline = 'middle';
  c.fillText(name, 256, 66);
  const tex = new THREE.CanvasTexture(cv);
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sp.scale.set(3.1, 0.78, 1);
  return sp;
}

function makeAvatar(opts) {
  const g = new THREE.Group();
  const skin = 0xf0c9a0;
  const base = new THREE.Color(opts.color || '#38bdf8');
  const outfit = opts.outfit || 'explorer';
  const torsoColor = outfit === 'royal' ? 0x8b5cf6 : outfit === 'ranger' ? 0x2f7a45 : outfit === 'trader' ? 0xf6b73c : base.getHex();
  const legsColor = 0x26303f;

  const legs = new THREE.Mesh(new THREE.BoxGeometry(1.3, 1.5, 0.8), mat(legsColor));
  legs.position.y = 0.75; legs.castShadow = true; g.add(legs);

  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.62, 0.85, 4, 10), mat(torsoColor));
  torso.position.y = 2.15; torso.castShadow = true; g.add(torso);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.52, 14, 12), mat(skin));
  head.position.y = 3.25; head.castShadow = true; g.add(head);

  const armGeo = new THREE.BoxGeometry(0.32, 1.15, 0.32);
  const armMat = mat(torsoColor);
  const armL = new THREE.Mesh(armGeo, armMat); armL.position.set(-0.82, 2.2, 0); armL.castShadow = true;
  const armR = new THREE.Mesh(armGeo, armMat); armR.position.set(0.82, 2.2, 0); armR.castShadow = true;
  g.add(armL, armR);

  if (outfit === 'royal') {
    const crown = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.28, 8), mat(0xf6b73c));
    crown.position.y = 3.78; g.add(crown);
  } else if (outfit === 'ranger') {
    const hood = new THREE.Mesh(new THREE.ConeGeometry(0.62, 0.7, 10), mat(0x275c36));
    hood.position.y = 3.72; g.add(hood);
  } else if (outfit === 'trader') {
    const hat = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 0.12, 12), mat(0x5b3d24));
    hat.position.y = 3.7; g.add(hat);
  }

  const label = nameSprite(opts.name || '', opts.color || '#8ef0e2');
  label.position.y = 4.35; g.add(label);
  g.userData = { armL, armR, torso, legs, label };
  return g;
}

/* ============ GAME START ============ */
function startGame(payload) {
  S.me = payload.user;
  S.quests = payload.quests || {};
  S.questsDone = payload.questsDone || {};
  el('auth').classList.add('hidden');
  el('game').classList.remove('hidden');
  el('coins').textContent = S.me.coins || 0;
  if (S.me.role === 'owner') el('btn-admin').hidden = false;
  if (S.isTouch) el('touch-ui').classList.remove('hidden');
  S.pos.set(S.me.x || 0, 0, S.me.z || 8);
  renderQuests();
  connectSocket();
  if (!S.running) { S.running = true; requestAnimationFrame(loop); }
  setTimeout(() => el('loading').classList.add('hidden'), 900);
}

el('btn-logout').addEventListener('click', async () => {
  await post('/api/logout', {});
  location.reload();
});

/* ============ LOCAL PLAYER ============ */
let localAvatar = null;
function ensureLocalAvatar() {
  if (localAvatar || !S.me) return;
  localAvatar = makeAvatar({ color: S.me.color, outfit: S.me.outfit, name: S.me.name });
  localAvatar.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  localAvatar.userData.label.visible = false;
  scene.add(localAvatar);
}

/* ============ SOCKET ============ */
function connectSocket() {
  const s = io();
  S.socket = s;

  s.on('connect', () => { toast('متصل بالعالم'); });
  s.on('disconnect', () => { toast('الاتصال اتقطع، بنحاول تاني...'); });
  s.on('connect_error', (e) => {
    toast(e.message === 'banned' ? 'الحساب محظور' : 'مش قادر أدخل، جرب تحدّث الصفحة');
  });

  s.on('welcome', (w) => {
    S.t = w.t || 0.5;
    S.online = w.online || 1;
    el('online').textContent = S.online;
    S.questsDone = w.questsDone || S.questsDone;
    renderQuests();
    S.me.coins = w.me.coins;
    el('coins').textContent = S.me.coins;
    S.pos.set(w.me.x, 0, w.me.z);
    addSystemMessage('أهلاً بيك في WORLD ONE. امشي بالـ WASD واتكلم في الشات.');
  });

  s.on('world', (w) => {
    S.t = w.t;
    const seen = new Set();
    for (const p of w.players) {
      if (p.id === S.me.id && !S.remoteSelf) continue;
      if (p.id === S.me.id) continue;
      seen.add(p.id);
      let rp = S.players.get(p.id);
      if (!rp) {
        const g = makeAvatar({ color: p.color, outfit: p.outfit, name: p.name });
        scene.add(g);
        rp = { group: g, target: new THREE.Vector3(p.x, p.y, p.z), ry: p.ry, moving: p.moving, name: p.name, color: p.color };
        S.players.set(p.id, rp);
      }
      rp.target.set(p.x, p.y, p.z);
      rp.ry = p.ry;
      rp.moving = p.moving;
    }
    for (const [id, rp] of S.players) {
      if (!seen.has(id)) { scene.remove(rp.group); S.players.delete(id); }
    }
    el('online').textContent = Math.max(1, w.players.length);
  });

  s.on('online', (n) => { el('online').textContent = n; });

  s.on('chat', (m) => addChatMessage(m));
  s.on('announce', (a) => showAnnounce(a.body));
  s.on('questDone', (q) => {
    S.questsDone = q.quests;
    S.me.coins = q.coins;
    el('coins').textContent = q.coins;
    renderQuests();
    toast('خلصت: ' + q.title + ' (+' + q.reward + ' عملة)');
    addSystemMessage('خلصت مهمة "' + q.title + '" وكسبت ' + q.reward + ' عملة.');
  });
  s.on('teleport', (p) => {
    S.pos.set(p.x, 0, p.z);
    toast('تم نقلك بواسطة المالك');
  });
  s.on('kicked', (k) => {
    showAnnounce(k.reason || 'تم طردك');
    setTimeout(() => location.reload(), 2500);
  });
  s.on('admin:result', (r) => { el('admin-msg').textContent = r.message || ''; if (r.ok) loadAdmin(); });

  loadChatHistory();
}

async function loadChatHistory() {
  try {
    const r = await fetch('/api/chat');
    const d = await r.json();
    el('chat-body').innerHTML = '';
    (d.messages || []).slice(-40).forEach((m) => addChatMessage({ name: m.name, body: m.body, userId: null, id: m.id }, true));
  } catch (e) { /* ignore */ }
}

/* ============ CHAT UI ============ */
function addChatMessage(m, silent) {
  const body = el('chat-body');
  const div = document.createElement('div');
  div.className = 'm' + (m.userId && S.me && m.userId === S.me.id ? ' own' : '');
  const b = document.createElement('b');
  b.textContent = (m.name || 'لاعب') + ': ';
  div.appendChild(b);
  div.appendChild(document.createTextNode(m.body));
  body.appendChild(div);
  while (body.children.length > 120) body.removeChild(body.firstChild);
  body.scrollTop = body.scrollHeight;
  if (!silent && document.hidden) { /* no-op */ }
}
function addSystemMessage(text) {
  const body = el('chat-body');
  const div = document.createElement('div');
  div.className = 'm sys';
  div.textContent = text;
  body.appendChild(div);
  body.scrollTop = body.scrollHeight;
}

el('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const input = el('chat-input');
  const body = input.value.trim();
  if (!body || !S.socket) return;
  S.socket.emit('chat', { body });
  input.value = '';
});
el('chat-toggle').addEventListener('click', () => el('chat').classList.toggle('collapsed'));

/* ============ QUESTS UI ============ */
function renderQuests() {
  const ul = el('quests-list');
  ul.innerHTML = '';
  const order = ['city', 'desert', 'peaks', 'island'];
  for (const key of order) {
    const q = S.quests[key];
    if (!q) continue;
    const li = document.createElement('li');
    const done = !!S.questsDone[key];
    if (done) li.classList.add('done');
    const tick = document.createElement('span');
    tick.className = 'tick';
    tick.textContent = done ? '✓' : '';
    const txt = document.createElement('span');
    txt.innerHTML = q.title + ' <span class="rw">+' + q.reward + '</span>';
    li.appendChild(tick); li.appendChild(txt);
    ul.appendChild(li);
  }
}

/* ============ TOAST / ANNOUNCE ============ */
let toastTimer = null;
function toast(text) {
  const t = el('toast');
  t.textContent = text;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 3200);
}
let annTimer = null;
function showAnnounce(text) {
  const a = el('announce');
  a.textContent = text;
  a.classList.remove('hidden');
  clearTimeout(annTimer);
  annTimer = setTimeout(() => a.classList.add('hidden'), 9000);
  addSystemMessage('إعلان: ' + text);
}

/* ============ INPUT ============ */
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

addEventListener('keydown', (e) => {
  if (document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)) return;
  S.keys[e.code] = true;
  if (e.code === 'Space') e.preventDefault();
});
addEventListener('keyup', (e) => { S.keys[e.code] = false; });

const canvas = renderer.domElement;
canvas.addEventListener('click', () => {
  if (!S.isTouch && document.pointerLockElement !== canvas && S.running) canvas.requestPointerLock();
});
document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === canvas;
  el('lock-hint').classList.toggle('hidden', locked);
});
document.addEventListener('mousemove', (e) => {
  if (document.pointerLockElement !== canvas) return;
  S.yaw -= e.movementX * 0.0026;
  S.pitch = Math.max(-0.35, Math.min(0.9, S.pitch + e.movementY * 0.0018));
});

/* touch look: drag on the right 60% of the screen */
let lookTouch = null;
canvas.addEventListener('touchstart', (e) => {
  for (const t of e.changedTouches) {
    if (t.clientX < innerWidth * 0.45 && t.clientY > innerHeight - 200) continue; // joystick area
    if (!lookTouch) { lookTouch = { id: t.identifier, x: t.clientX, y: t.clientY }; }
  }
}, { passive: true });
canvas.addEventListener('touchmove', (e) => {
  for (const t of e.changedTouches) {
    if (lookTouch && t.identifier === lookTouch.id) {
      S.yaw -= (t.clientX - lookTouch.x) * 0.006;
      S.pitch = Math.max(-0.3, Math.min(0.85, S.pitch + (t.clientY - lookTouch.y) * 0.004));
      lookTouch.x = t.clientX; lookTouch.y = t.clientY;
    }
  }
}, { passive: true });
canvas.addEventListener('touchend', (e) => {
  for (const t of e.changedTouches) if (lookTouch && t.identifier === lookTouch.id) lookTouch = null;
}, { passive: true });

/* joystick */
const stick = el('stick'), knob = el('stick-knob');
let stickId = null, stickVec = { x: 0, y: 0 };
if (stick) {
  const center = () => {
    const r = stick.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, r: r.width / 2 };
  };
  stick.addEventListener('touchstart', (e) => {
    const t = e.changedTouches[0]; stickId = t.identifier;
    stickMove(t);
  }, { passive: true });
  stick.addEventListener('touchmove', (e) => {
    for (const t of e.changedTouches) if (t.identifier === stickId) stickMove(t);
  }, { passive: true });
  stick.addEventListener('touchend', (e) => {
    for (const t of e.changedTouches) if (t.identifier === stickId) {
      stickId = null; stickVec = { x: 0, y: 0 };
      knob.style.left = '33px'; knob.style.top = '33px';
    }
  }, { passive: true });
  function stickMove(t) {
    const c = center();
    let dx = t.clientX - c.x, dy = t.clientY - c.y;
    const len = Math.hypot(dx, dy) || 1;
    const max = c.r - 26;
    if (len > max) { dx = dx / len * max; dy = dy / len * max; }
    knob.style.left = (33 + dx) + 'px';
    knob.style.top = (33 + dy) + 'px';
    stickVec = { x: dx / max, y: dy / max };
  }
}
el('btn-jump').addEventListener('click', () => { if (S.onGround) { S.vy = 9; S.onGround = false; } });

/* ============ MOVEMENT / PHYSICS ============ */
function groundHeight(x, z) {
  const di = Math.hypot(x, z - 240);
  if (di < 56) return 0.6;
  if (Math.abs(x) < 5 && z > 100 && z < 200) return 0.55;
  return 0;
}

function blocked(x, z) {
  for (const c of colliders) {
    if (Math.abs(x - c.x) < c.hw && Math.abs(z - c.z) < c.hd) return true;
  }
  return false;
}

function updateLocal(dt) {
  let fx = 0, fz = 0;
  if (S.keys.KeyW || S.keys.ArrowUp) fz -= 1;
  if (S.keys.KeyS || S.keys.ArrowDown) fz += 1;
  if (S.keys.KeyA || S.keys.ArrowLeft) fx -= 1;
  if (S.keys.KeyD || S.keys.ArrowRight) fx += 1;
  if (stickVec.x || stickVec.y) { fx = stickVec.x; fz = stickVec.y; }
  const len = Math.hypot(fx, fz);
  S.moving = len > 0.05;
  if (S.moving) {
    fx /= len; fz /= len;
    const speed = (S.keys.ShiftLeft || S.keys.ShiftRight) ? S.sprint : S.speed;
    const sin = Math.sin(S.yaw), cos = Math.cos(S.yaw);
    const dx = (fx * cos - fz * sin) * speed * dt;
    const dz = (fx * sin + fz * cos) * speed * dt;
    const nx = S.pos.x + dx, nz = S.pos.z + dz;
    if (!blocked(nx, S.pos.z)) S.pos.x = nx;
    if (!blocked(S.pos.x, nz)) S.pos.z = nz;
    S.pos.x = Math.max(-285, Math.min(285, S.pos.x));
    S.pos.z = Math.max(-285, Math.min(285, S.pos.z));
  }
  // jump / gravity
  const gh = groundHeight(S.pos.x, S.pos.z);
  S.vy -= 26 * dt;
  S.pos.y += S.vy * dt;
  if (S.pos.y <= gh) { S.pos.y = gh; S.vy = 0; S.onGround = true; }
  if (S.onGround && (S.keys.Space)) { S.vy = 9; S.onGround = false; }

  const now = performance.now();
  if (S.socket && now - S.lastMoveSent > 80) {
    S.lastMoveSent = now;
    S.socket.emit('move', { x: S.pos.x, y: S.pos.y, z: S.pos.z, ry: S.yaw, moving: S.moving });
  }
}

function updateCamera() {
  const baseDist = 7.5;
  const height = 3.6 + S.pitch * 4;
  const dirX = Math.sin(S.yaw) * Math.cos(S.pitch);
  const dirZ = Math.cos(S.yaw) * Math.cos(S.pitch);
  let dist = baseDist;
  for (let d = 1.5; d <= baseDist; d += 0.5) {
    const px = S.pos.x + dirX * d, pz = S.pos.z + dirZ * d;
    const hit = colliders.some((c) => c.hw >= 4 && Math.abs(px - c.x) < c.hw && Math.abs(pz - c.z) < c.hd);
    if (hit) { dist = Math.max(2.2, d - 0.8); break; }
  }
  const camX = S.pos.x + dirX * dist;
  const camZ = S.pos.z + dirZ * dist;
  camera.position.set(camX, S.pos.y + height * (dist / baseDist) + 1.2, camZ);
  camera.lookAt(S.pos.x, S.pos.y + 2.6, S.pos.z);
  if (localAvatar) {
    localAvatar.position.copy(S.pos);
    localAvatar.rotation.y = S.yaw + Math.PI;
  }
}

/* ============ DAY / NIGHT ============ */
const dayColor = new THREE.Color(0x8ec5f0);
const duskColor = new THREE.Color(0xd97a4a);
const nightColor = new THREE.Color(0x070d1a);
const tmpColor = new THREE.Color();
function updateSky() {
  const ang = (S.t - 0.25) * Math.PI * 2;
  const elev = Math.sin(ang);
  const day = Math.max(0, Math.min(1, elev * 1.6 + 0.25));
  sun.intensity = 0.15 + day * 1.05;
  hemi.intensity = 0.18 + day * 0.65;
  ambient.intensity = 0.1 + day * 0.22;
  const sky = tmpColor.copy(nightColor).lerp(dayColor, day);
  if (day > 0.05 && day < 0.45) sky.lerp(duskColor, 0.35 * (1 - Math.abs(day - 0.25) / 0.25));
  scene.background = sky.clone();
  scene.fog = new THREE.Fog(scene.background.getHex(), 160, 520);
  const r = 300;
  sun.position.set(Math.cos(ang) * r, elev * r, Math.sin(ang) * r * 0.5);
  sun.target.position.set(S.pos.x, 0, S.pos.z);
  sun.position.add(new THREE.Vector3(S.pos.x, 0, S.pos.z));
  sunDisc.position.copy(sun.position).multiplyScalar(0.9);
  sunDisc.material.color.setHex(day > 0.2 ? 0xfff0c0 : 0xffb37a);
  sunDisc.visible = elev > -0.15;
  moonDisc.position.set(-Math.cos(ang) * r * 0.9, -elev * r * 0.9, -Math.sin(ang) * r * 0.4);
  moonDisc.visible = elev < 0.1;
  const hh = Math.floor((S.t % 1) * 24);
  const mm = Math.floor((((S.t % 1) * 24) % 1) * 60);
  el('clock').textContent = String(hh).padStart(2, '0') + ':' + String(mm).padStart(2, '0');
}

/* ============ MINIMAP ============ */
const mini = el('minimap');
const mctx = mini.getContext('2d');
function drawMinimap() {
  const W = mini.width, H = mini.height;
  const scale = W / 620;
  const toX = (x) => W / 2 + x * scale;
  const toY = (z) => H / 2 + z * scale;
  mctx.clearRect(0, 0, W, H);
  mctx.fillStyle = '#12202f'; mctx.fillRect(0, 0, W, H);
  mctx.fillStyle = '#1e6f96'; mctx.fillRect(0, toY(140), W, H - toY(140));
  for (const z of ZONES) {
    mctx.fillStyle = z.color;
    mctx.globalAlpha = 0.85;
    mctx.fillRect(toX(z.x - z.w / 2), toY(z.z - z.d / 2), z.w * scale, z.d * scale);
    mctx.globalAlpha = 1;
  }
  for (const [id, rp] of S.players) {
    mctx.fillStyle = '#f87171';
    mctx.beginPath(); mctx.arc(toX(rp.target.x), toY(rp.target.z), 3, 0, 7); mctx.fill();
  }
  if (S.me) {
    mctx.fillStyle = '#35d6c4';
    mctx.beginPath(); mctx.arc(toX(S.pos.x), toY(S.pos.z), 4.2, 0, 7); mctx.fill();
    mctx.strokeStyle = '#eaf6ff'; mctx.lineWidth = 1.2; mctx.stroke();
  }
}

/* ============ LOOP ============ */
let last = performance.now();
let miniTick = 0;
function loop(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (S.me) {
    ensureLocalAvatar();
    updateLocal(dt);
    updateCamera();
    for (const [, rp] of S.players) {
      rp.group.position.lerp(rp.target, Math.min(1, dt * 9));
      rp.group.rotation.y = rp.ry + Math.PI;
      const t = performance.now() / 1000;
      const sw = rp.moving ? Math.sin(t * 9) * 0.55 : 0;
      rp.group.userData.armL.rotation.x = sw;
      rp.group.userData.armR.rotation.x = -sw;
      rp.group.userData.torso.position.y = 2.15 + (rp.moving ? Math.abs(Math.sin(t * 9)) * 0.07 : 0);
    }
    if (localAvatar) {
      const t = performance.now() / 1000;
      const sw = S.moving ? Math.sin(t * 9) * 0.55 : 0;
      localAvatar.userData.armL.rotation.x = sw;
      localAvatar.userData.armR.rotation.x = -sw;
      localAvatar.position.y = S.pos.y;
    }
    updateSky();
    if (++miniTick % 4 === 0) drawMinimap();
  }
  renderer.render(scene, camera);
  requestAnimationFrame(loop);
}

/* ============ ADMIN PANEL ============ */
el('btn-admin').addEventListener('click', () => {
  S.adminOpen = !S.adminOpen;
  el('admin').classList.toggle('hidden', !S.adminOpen);
  if (S.adminOpen) loadAdmin();
});
el('admin-close').addEventListener('click', () => { S.adminOpen = false; el('admin').classList.add('hidden'); });

async function loadAdmin() {
  try {
    const r = await fetch('/api/admin/players');
    if (!r.ok) { el('admin-msg').textContent = 'مش مسموح'; return; }
    const d = await r.json();
    S.adminData = d;
    const onlineIds = new Set((d.online || []).map((o) => o.id));
    const list = el('admin-list');
    list.innerHTML = '';
    for (const p of d.players) {
      const row = document.createElement('div');
      row.className = 'arow';
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = p.name;
      const em = document.createElement('span'); em.className = 'em'; em.textContent = p.email;
      const st = document.createElement('span');
      st.className = 'badge' + (p.status === 'banned' ? ' banned' : '');
      st.textContent = p.status === 'banned' ? 'محظور' : (p.role === 'owner' ? 'المالك' : 'لاعب');
      row.append(nm, em, st);
      if (onlineIds.has(p.id)) {
        const on = document.createElement('span'); on.className = 'badge online'; on.textContent = 'متصل'; row.append(on);
      }
      const acts = document.createElement('span'); acts.className = 'acts';
      if (onlineIds.has(p.id) && p.role !== 'owner') {
        acts.appendChild(actBtn('نقله ليّا', () => S.socket.emit('admin:teleport', { userId: p.id, x: S.pos.x + 3, z: S.pos.z + 3 })));
        acts.appendChild(actBtn('طرد', () => S.socket.emit('admin:kick', { userId: p.id })));
      }
      if (p.role !== 'owner') {
        if (p.status === 'banned') acts.appendChild(actBtn('فك الحظر', () => S.socket.emit('admin:unban', { userId: p.id })));
        else acts.appendChild(actBtn('حظر', () => S.socket.emit('admin:ban', { userId: p.id, reason: 'مخالفة قواعد العالم' })));
      }
      row.appendChild(acts);
      list.appendChild(row);
    }
    el('admin-msg').textContent = 'متصل الآن: ' + (d.online || []).length;
  } catch (e) { el('admin-msg').textContent = 'خطأ في التحميل'; }
}
function actBtn(label, fn) {
  const b = document.createElement('button');
  b.textContent = label;
  b.addEventListener('click', fn);
  return b;
}
el('announce-send').addEventListener('click', () => {
  const v = el('announce-input').value.trim();
  if (!v || !S.socket) return;
  S.socket.emit('admin:announce', { body: v });
  el('announce-input').value = '';
});

/* ============ BOOT ============ */
(async function boot() {
  try {
    const r = await fetch('/api/me');
    if (r.ok) {
      const d = await r.json();
      startGame(d);
      return;
    }
  } catch (e) { /* ignore */ }
  el('loading').classList.add('hidden');
})();
