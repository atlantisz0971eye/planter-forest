// 2D reference client for the forest. It holds no simulation: it draws what the server streams and, as the
// player, sends its pose. An Unreal client does the same over the same protocol (PROTOCOL.md).
const $ = (id) => document.getElementById(id);
const canvas = $('view'), ctx = canvas.getContext('2d');
const COLORS = { h: [232, 160, 74], a: [122, 156, 255], w: [79, 154, 90] };
const MODES = { idle: '静候', foraging: '觅食', sowing: '播种', rescuing: '解救', breathing: '撑开空间' };
const SPEED = 3; // cells per second while walking

const S = {
  cells: new Map(), seeds: new Map(), species: new Map(), forgotten: new Set(),
  gen: 0, mind: null, config: {}, rules: {}, hasKey: false, role: 'viewer', mode: 'live', ended: false,
  player: { x: 0.5, y: 0.5, h: 0 }, target: null, trail: [], ghosts: [], labels: [], rings: [],
  zoom: 14, showSpecies: false, mouse: null, keys: new Set(), lastPose: 0, lastTrail: 0,
  hist: [], marks: [], // per generation: trees near the human, held or not, pleasure; and rescue outcomes
  space: null, over: null, door: null, law: null, doorGhosts: [],
};
const TAU = Math.PI * 2;
// ?debug=1: the designer's view of the secret law. Players never see it.
const DEBUG = new URLSearchParams(location.search).get('debug') === '1';
function wallAt(theta) {
  const r = S.space.r, n = r.length, u = (((theta / TAU) % 1) + 1) % 1 * n, i = Math.floor(u) % n, f = u - Math.floor(u);
  return r[i] * (1 - f) + r[(i + 1) % n] * f;
}
const inSpace = (x, y, margin = 0) => {
  if (!S.space) return true;
  const dx = x - S.space.cx, dy = y - S.space.cy;
  return Math.hypot(dx, dy) <= wallAt(Math.atan2(dy, dx)) - margin;
};
const ck = (x, y) => x + ',' + y;
const cellOf = (w) => ({ x: w[0], y: w[1], born: w[2], h: w[3], a: w[4], w: w[5], sp: w[6], sd: w[7] });

// ---------- connection ----------
let ws = null;
function connect() {
  const role = new URLSearchParams(location.search).get('role') || 'player';
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?role=${role}${DEBUG ? '&debug=1' : ''}`);
  ws.onmessage = (e) => handle(JSON.parse(e.data));
  ws.onopen = () => status('');
  ws.onclose = () => { if (!S.ended) { status('与服务器的连接断开，3 秒后重连…'); setTimeout(connect, 3000); } };
}
const send = (m) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(m)); };
const status = (t) => { $('status').textContent = t; };

function handle(m) {
  switch (m.t) {
    case 'hello':
      S.role = m.role; S.mode = m.mode;
      $('mode').textContent = m.mode === 'replay' ? `回放 ${m.file || ''}` : m.role === 'player' ? '行走中' : '观看';
      if (m.mode === 'replay') for (const el of $('controls').querySelectorAll('select,input:not(#species),button')) el.disabled = true;
      break;
    case 'snapshot':
      S.cells.clear(); S.seeds.clear(); S.species.clear(); S.forgotten.clear(); S.ghosts = []; S.labels = []; S.rings = []; S.trail = [];
      for (const w of m.cells) { const c = cellOf(w); S.cells.set(ck(c.x, c.y), c); }
      for (const s of m.seeds) S.seeds.set(s.id, s);
      for (const s of m.species) S.species.set(s.id, s);
      S.gen = m.gen; S.mind = m.mind; S.config = m.config; S.rules = m.rules; S.hasKey = m.hasKey;
      S.player = { ...m.player }; S.target = null; S.hist = []; S.marks = [];
      S.space = m.space || null; S.door = m.door && m.door.m > 0 ? m.door : null; showOver(m.over || null);
      $('log').innerHTML = '';
      syncControls();
      break;
    case 'diff': {
      const now = performance.now();
      for (const [x, y] of m.deaths) {
        const c = S.cells.get(ck(x, y));
        if (c) { S.cells.delete(ck(x, y)); if (S.ghosts.length < 4000) S.ghosts.push({ x, y, t: now, c: colorOf(c) }); }
      }
      for (const w of m.births) { const c = cellOf(w); S.cells.set(ck(c.x, c.y), c); }
      S.gen = m.gen;
      break;
    }
    case 'mind':
      S.mind = m; S.gen = m.gen;
      S.hist.push({ gen: m.gen, near: m.near ?? 0, held: (m.blocked ?? 0) > 0, P: m.P, frus: m.frus, room: S.space ? S.space.rEq : 0 });
      if (S.hist.length > 360) S.hist.shift();
      break;
    case 'rescue': {
      S.marks.push({ gen: m.gen, ok: m.ok }); if (S.marks.length > 200) S.marks.shift();
      const s = S.seeds.get(m.seed);
      log(m.ok ? 'freed' : 'err', s ? `「${s.text}」` : '', m.ok ? `人走出来了 · 这颗解救种子种下 ${m.gens} 代后（也可能是人自己推开的，或森林自己变了）` : `没能解救 · 种下 ${m.gens} 代后人仍被困`);
      break;
    }
    case 'plant': {
      const s = m.seed; S.seeds.set(s.id, s);
      if (s.who === 'human') S.rings.push({ x: s.x + 0.5, y: s.y + 0.5, t: performance.now(), label: s.label });
      else {
        S.labels.push({ x: s.x + 0.5, y: s.y + 0.5, text: s.text, who: s.rescue ? 'rescue' : s.who, t: performance.now() });
        log(s.rescue ? 'rescue' : s.who, s.text,
          s.rescue ? `解救 · 种进挡路的树里 · 第 ${s.gen} 代` : s.intent === 'breath' ? `撑开空间 · 种在墙边 · 第 ${s.gen} 代` : `播种 · ${dirName(s.intent)} · 树种 #${s.species} · 第 ${s.gen} 代`);
      }
      break;
    }
    case 'forage':
      if (m.ok) log('forage', m.reason || '', `觅食${m.mock ? '（模拟）' : ''} · ${m.sentences.length} 句 · 朝${dirName(m.intent)} · ${(m.took / 1000).toFixed(1)} 秒`);
      else log('err', m.error, '觅食失败');
      break;
    case 'species': S.species.set(m.id, m); break;
    case 'forget': S.forgotten.add(m.id); break;
    case 'player': S.target = m; break;
    case 'config': S.config = m.config; syncControls(); break;
    case 'space': S.space = m; break;
    case 'door':
      if (m.jumpFrom && S.door) S.doorGhosts.push({ x: m.jumpFrom.x, y: m.jumpFrom.y, m: S.door.m, t: performance.now() });
      S.door = m.m > 0 ? m : null; break;
    case 'law': S.law = m; debugPanel(); break;
    case 'over': showOver(m); break;
    case 'end': S.ended = true; status('回放结束'); break;
  }
}

function showOver(o) {
  S.over = o; $('over').hidden = !o; if (!o) return;
  S.keys.clear();
  const p = o.planted || {}, r = o.rescue || {};
  const rows = [
    ['走了', `${Math.floor(o.seconds / 60)} 分 ${o.seconds % 60} 秒 · ${o.gen} 代`], ['路程', `${o.distance} 格`],
    ['空间最大', `半径 ${o.peak} 格`], ['种子', `人 ${p.human || 0} · AI ${p.ai || 0}`],
    ['被困', `${o.blocked} 秒 · 推树 ${o.pushes} 次`], ['AI 解救', `${r.tries || 0} 次，之后走出 ${r.freed || 0}，失败 ${r.failed || 0}`],
    ['最后的情绪', `愉悦 ${o.mind.P} · 唤醒 ${o.mind.A} · 支配 ${o.mind.D} · 挫败 ${o.mind.frus}`],
  ];
  $('overstats').innerHTML = '';
  for (const [k, v] of rows) { const b = document.createElement('b'); b.textContent = k; const s = document.createElement('span'); s.textContent = v; $('overstats').append(b, s); }
  const door = o.reason === 'door';
  $('overtitle').textContent = door ? '你找到了门' : '空间塌缩了';
  $('oversub').textContent = door ? '你走进了门，触碰到了这片森林背后的法则。这次行走结束。' : '这次行走结束。录制已经保存，可以回放。';
  $('over').querySelector('.card').classList.toggle('door', door);
  $('lawreveal').hidden = !(door && o.law);
  if (door && o.law) revealLaw(o.law);
  $('again').hidden = S.mode === 'replay';
}

// What the secret law did, in words: only for the one who reaches the door.
const BECAUSE = {
  push: '你推树推开了路', rescue: 'AI 的解救奏效了', roam: '你走得太开阔，墙几乎压不住你', edge: '你们在墙边播种来撑开空间',
  grow: '空间在变大', sparse: '林子太稀，你走得太自在', mercy: '你快撑不住了，它松了手',
};
const LEVER = {
  crowd: ['拥挤的树更难死去', '拥挤的树又容易死了'], fertility: ['更多的树出生', '出生的树变少'], spread: ['要走得更远，墙才肯松', '墙更容易松'],
  edge: ['墙边播种撑开的空间变少', '墙边播种又能撑开空间'], area: ['每颗种子撑开的空间变少', '种子撑开的空间恢复'], shrink: ['墙收得更快', '墙收得慢了'],
};
const LEVER_UP = { crowd: true, fertility: true, spread: true, shrink: true, edge: false, area: false }; // which direction works against you
function lawLine(e) {
  const against = (e.to > e.from) === LEVER_UP[e.lever], words = LEVER[e.lever] ? LEVER[e.lever][against ? 0 : 1] : e.lever;
  return `第 ${e.gen} 代 · ${BECAUSE[e.because] || e.because} → ${words}（${e.from} → ${e.to}）`;
}
function revealLaw(law) {
  const box = $('lawreveal'); box.innerHTML = '';
  const h = document.createElement('h3'); h.textContent = `它一直在对抗你们：这一局里它调整了 ${law.history.length} 次${law.impJumps ? `，门从你面前逃走了 ${law.impJumps} 次` : ''}`; box.append(h);
  const ol = document.createElement('ol');
  for (const e of law.history) { const li = document.createElement('li'); li.textContent = lawLine(e); ol.append(li); }
  if (!law.history.length) { const li = document.createElement('li'); li.textContent = '它还没来得及改变什么。'; ol.append(li); }
  box.append(ol);
  const pct = (v) => `${Math.round(v * 100)}%`, fmt = (arr) => arr.map((v, n) => (v > 0 ? `${n} 个邻居 ${pct(v)}` : null)).filter(Boolean).join('，');
  const r = document.createElement('div'); r.className = 'rules';
  r.textContent = `最后的法则 · 出生：${fmt(law.pBirth) || '无'}；存活：${fmt(law.pSurvive) || '无'}`;
  box.append(r);
}

function debugPanel() {
  const L = S.law, el = $('debug'); if (!DEBUG || !L) return;
  el.hidden = false; el.innerHTML = '';
  const pct = (v) => `${Math.round(v * 100)}%`;
  const rows = [
    ['规则', L.rule === 'secret' ? '秘密法则生效中' : `秘密法则未生效（当前 ${L.rule}）`],
    ['不可预测度', `${L.U}（门在 0.55 以上靠近；已观察 ${L.seen} 次）`],
    ['门', L.door.m > 0 ? `显现 ${pct(L.door.m)}，位置 ${L.door.x}, ${L.door.y}` : '未显现'],
    ['小恶魔', L.imp ? `已逃走 ${L.imp.jumps} 次 · 下次来不及逃的概率 ${pct(L.imp.pLate)}${L.imp.pending ? (L.imp.pending === 'late' ? ' · 正要逃，但慢了' : ' · 正要逃') : ''}${L.imp.luring ? ' · 正在引你过去' : ''}` : '-'],
    ['杠杆', Object.entries(L.lever).map(([k, v]) => `${k} ${v}`).join(' · ')],
    ['出生', L.pBirth.map((v, n) => (v > 0 ? `${n}:${pct(v)}` : null)).filter(Boolean).join(' ')],
    ['存活', L.pSurvive.map((v, n) => (v > 0 ? `${n}:${pct(v)}` : null)).filter(Boolean).join(' ')],
  ];
  const h = document.createElement('h2'); h.textContent = '秘密法则（调试视图）'; el.append(h);
  const grid = document.createElement('div'); grid.className = 'row';
  for (const [k, v] of rows) { const b = document.createElement('b'); b.textContent = k; const sp = document.createElement('span'); sp.textContent = v; grid.append(b, sp); }
  el.append(grid);
  const ol = document.createElement('ol');
  for (const e of L.history.slice(-6).reverse()) { const li = document.createElement('li'); li.textContent = lawLine(e); ol.append(li); }
  el.append(ol);
}
$('again').onclick = () => send({ t: 'reset' });

const dirName = (d) => ({ ahead: '前方', behind: '身后', left: '左侧', right: '右侧', around: '四周' })[d] || d || '';

function log(kind, text, meta) {
  const li = document.createElement('li'); li.className = kind;
  const t = document.createElement('div'); t.textContent = text;
  const mm = document.createElement('div'); mm.className = 'meta'; mm.textContent = meta;
  li.append(mm, t); $('log').prepend(li);
  while ($('log').children.length > 80) $('log').lastChild.remove();
}

// ---------- controls ----------
function syncControls() {
  const rule = $('rule');
  if (!rule.options.length) for (const [k, label] of Object.entries(S.rules)) rule.add(new Option(label, k));
  rule.value = S.config.rule; rule.parentElement.hidden = S.config.rule === 'secret' && !DEBUG;
  $('tick').value = S.config.tickMs; $('tickv').textContent = `${S.config.tickMs} ms`;
  $('block').checked = S.config.block; $('lang').value = S.config.lang; $('llm').checked = S.config.llm;
  $('llm').disabled = !S.hasKey || S.mode === 'replay';
  $('llm').parentElement.lastChild.textContent = S.hasKey ? ' 使用 DeepSeek' : ' 使用 DeepSeek（未配置密钥，当前为模拟模式）';
}
$('rule').onchange = (e) => send({ t: 'config', rule: e.target.value });
$('tick').oninput = (e) => { $('tickv').textContent = `${e.target.value} ms`; };
$('tick').onchange = (e) => send({ t: 'config', tickMs: Number(e.target.value) });
$('block').onchange = (e) => send({ t: 'config', block: e.target.checked });
$('lang').onchange = (e) => send({ t: 'config', lang: e.target.value });
$('llm').onchange = (e) => send({ t: 'config', llm: e.target.checked });
$('species').onchange = (e) => { S.showSpecies = e.target.checked; };
$('reset').onclick = () => send({ t: 'reset' });

// ---------- input ----------
const KEYS = { KeyW: [0, -1], ArrowUp: [0, -1], KeyS: [0, 1], ArrowDown: [0, 1], KeyA: [-1, 0], ArrowLeft: [-1, 0], KeyD: [1, 0], ArrowRight: [1, 0] };
addEventListener('keydown', (e) => {
  if (e.code === 'KeyH' && e.target.tagName !== 'SELECT') { document.body.classList.toggle('bare'); return; }
  if (KEYS[e.code] && e.target.tagName !== 'SELECT') { S.keys.add(e.code); e.preventDefault(); }
});
addEventListener('keyup', (e) => S.keys.delete(e.code));
addEventListener('blur', () => S.keys.clear());
canvas.addEventListener('wheel', (e) => { S.zoom = Math.min(48, Math.max(4, S.zoom * Math.exp(-e.deltaY * 0.0015))); e.preventDefault(); }, { passive: false });
canvas.addEventListener('mousemove', (e) => { S.mouse = [e.clientX, e.clientY]; });
canvas.addEventListener('mouseleave', () => { S.mouse = null; $('tip').hidden = true; });

const blocked = (x, y) => {
  // the wall: you cannot step out of the space
  if (S.space && !inSpace(x, y, 0.3)) return true;
  if (!S.config.block) return false;
  const cx = Math.floor(x), cy = Math.floor(y);
  if (cx === Math.floor(S.player.x) && cy === Math.floor(S.player.y)) return false; // you can always leave the cell you are in
  return S.cells.has(ck(cx, cy));
};

function move(dt, now) {
  if (S.over) { S.stuck = false; return; }
  if (S.role !== 'player' || S.mode !== 'live') {
    if (S.target) { const k = Math.min(1, dt * 10); S.player.x += (S.target.x - S.player.x) * k; S.player.y += (S.target.y - S.player.y) * k; S.player.h = S.target.h; S.stuck = Boolean(S.target.blocked || S.target.wall); }
    return;
  }
  // the space does not move with you: when its wall closes past you, it pushes you back inside
  if (S.space && !inSpace(S.player.x, S.player.y, 0.3)) {
    const ex = S.player.x - S.space.cx, ey = S.player.y - S.space.cy, th = Math.atan2(ey, ex), r = Math.max(0, wallAt(th) - 0.4);
    S.player.x = S.space.cx + Math.cos(th) * r; S.player.y = S.space.cy + Math.sin(th) * r;
  }
  let dx = 0, dy = 0; for (const c of S.keys) { dx += KEYS[c][0]; dy += KEYS[c][1]; }
  const len = Math.hypot(dx, dy);
  S.stuck = false;
  if (len) {
    dx /= len; dy /= len; S.player.h = Math.atan2(dy, dx);
    const nx = S.player.x + dx * SPEED * dt, ny = S.player.y + dy * SPEED * dt;
    let moved = false;
    if (dx && !blocked(nx, S.player.y)) { S.player.x = nx; moved = true; }
    if (dy && !blocked(S.player.x, ny)) { S.player.y = ny; moved = true; }
    S.stuck = !moved; // trying to walk, and something stands in every direction pushed
    S.atWall = S.stuck && !!S.space && !inSpace(nx, ny, 0.3); // it is the wall, not trees
  } else S.atWall = false;
  if (now - S.lastPose > 66) { S.lastPose = now; send({ t: 'pose', x: S.player.x, y: S.player.y, h: S.player.h, blocked: S.stuck && !S.atWall, wall: S.atWall }); }
}

// ---------- drawing ----------
function mix(c) { const r = c.h * COLORS.h[0] + c.a * COLORS.a[0] + c.w * COLORS.w[0], g = c.h * COLORS.h[1] + c.a * COLORS.a[1] + c.w * COLORS.w[1], b = c.h * COLORS.h[2] + c.a * COLORS.a[2] + c.w * COLORS.w[2]; return [r | 0, g | 0, b | 0]; }
function colorOf(c) {
  const sp = c.sp && S.species.get(c.sp);
  if (S.showSpecies && sp) { const [r, g, b] = hsl(sp.params.hue, 0.55, S.forgotten.has(c.sp) ? 0.32 : 0.58); return [r, g, b]; }
  return mix(c);
}
function hsl(h, s, l) {
  const f = (n) => { const k = (n + h * 12) % 12, a = s * Math.min(l, 1 - l); return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))); };
  return [f(0), f(8), f(4)];
}

function resize() {
  const d = devicePixelRatio || 1;
  canvas.width = innerWidth * d; canvas.height = innerHeight * d; ctx.setTransform(d, 0, 0, d, 0, 0);
}
addEventListener('resize', resize); resize();

let lastFrame = performance.now(), lastHud = 0;
function frame(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000); lastFrame = now;
  move(dt, now);
  const W = innerWidth, H = innerHeight, cs = S.zoom, P = S.player;
  const sx = (x) => (x - P.x) * cs + W / 2, sy = (y) => (y - P.y) * cs + H / 2;
  ctx.fillStyle = '#0b0f0c'; ctx.fillRect(0, 0, W, H);

  if (now - S.lastTrail > 200) { S.lastTrail = now; const l = S.trail[S.trail.length - 1]; if (!l || Math.hypot(l[0] - P.x, l[1] - P.y) > 0.3) { S.trail.push([P.x, P.y]); if (S.trail.length > 1500) S.trail.shift(); } }
  if (S.trail.length > 1) {
    ctx.strokeStyle = 'rgba(255,255,255,0.10)'; ctx.lineWidth = Math.max(1, cs * 0.12); ctx.beginPath();
    S.trail.forEach(([x, y], i) => (i ? ctx.lineTo(sx(x), sy(y)) : ctx.moveTo(sx(x), sy(y)))); ctx.lineTo(sx(P.x), sy(P.y)); ctx.stroke();
  }

  const x0 = P.x - W / 2 / cs - 2, x1 = P.x + W / 2 / cs + 2, y0 = P.y - H / 2 / cs - 2, y1 = P.y + H / 2 / cs + 2;
  const vis = [];
  for (const c of S.cells.values()) if (c.x >= x0 && c.x <= x1 && c.y >= y0 && c.y <= y1) vis.push(c);
  const sizes = vis.map((c) => Math.min(1, Math.log1p(Math.max(0, S.gen - c.born)) / Math.log1p(150)));
  // canopies of old trees, then the trees
  vis.forEach((c, i) => {
    if (sizes[i] < 0.6) return; const [r, g, b] = colorOf(c);
    ctx.fillStyle = `rgba(${r},${g},${b},0.10)`; ctx.beginPath(); ctx.arc(sx(c.x + 0.5), sy(c.y + 0.5), cs * (0.5 + 0.5 * sizes[i]), 0, 7); ctx.fill();
  });
  vis.forEach((c, i) => {
    const [r, g, b] = colorOf(c), s = sizes[i];
    ctx.fillStyle = `rgba(${r},${g},${b},${0.55 + 0.45 * s})`; ctx.beginPath(); ctx.arc(sx(c.x + 0.5), sy(c.y + 0.5), cs * (0.14 + 0.32 * s), 0, 7); ctx.fill();
  });
  S.ghosts = S.ghosts.filter((g) => now - g.t < 700);
  for (const g of S.ghosts) { const k = 1 - (now - g.t) / 700; ctx.fillStyle = `rgba(${g.c[0]},${g.c[1]},${g.c[2]},${0.35 * k})`; ctx.beginPath(); ctx.arc(sx(g.x + 0.5), sy(g.y + 0.5), cs * 0.25 * k, 0, 7); ctx.fill(); }

  // the wall of the space: beyond it there is nothing
  if (S.space) {
    const pts = [];
    for (let i = 0; i < 128; i++) { const th = (i / 128) * TAU, r = wallAt(th); pts.push([sx(S.space.cx + Math.cos(th) * r), sy(S.space.cy + Math.sin(th) * r)]); }
    ctx.beginPath(); ctx.rect(0, 0, W, H);
    pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
    ctx.fillStyle = '#040605'; ctx.fill('evenodd');
    const tight = Math.max(0, Math.min(1, (S.space.rEq - S.space.min) / 10)); // red as it nears collapse
    const col = `${Math.round(120 + 104 * (1 - tight))},${Math.round(220 - 124 * (1 - tight))},${Math.round(230 - 150 * (1 - tight))}`;
    ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
    ctx.strokeStyle = `rgba(${col},0.18)`; ctx.lineWidth = 8; ctx.stroke();
    ctx.strokeStyle = `rgba(${col},0.75)`; ctx.lineWidth = 1.5; ctx.stroke();
  }

  S.rings = S.rings.filter((r) => now - r.t < 1500);
  for (const r of S.rings) {
    const k = (now - r.t) / 1500; ctx.strokeStyle = `rgba(232,160,74,${0.7 * (1 - k)})`; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(sx(r.x), sy(r.y), cs * (0.5 + 2.5 * k), 0, 7); ctx.stroke();
    ctx.fillStyle = `rgba(232,160,74,${0.8 * (1 - k)})`; ctx.font = '11px sans-serif'; ctx.fillText(r.label, sx(r.x) + cs, sy(r.y) - cs);
  }
  S.labels = S.labels.filter((l) => now - l.t < 12000);
  const fs = Math.round(Math.max(11, Math.min(15, cs * 0.9))), lh = fs + 5, placed = [];
  ctx.font = `${fs}px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif`;
  for (const l of S.labels) {
    const k = (now - l.t) / 12000, a = k < 0.05 ? k / 0.05 : 1 - Math.max(0, (k - 0.6) / 0.4);
    const col = l.who === 'rescue' ? '120,220,230' : '160,184,255';
    const px = sx(l.x), py = sy(l.y), tw = ctx.measureText(l.text).width;
    // older labels keep their place; a newer one that would cover them moves down a line
    let tx = px + 8, ty = py - 8;
    for (let tries = 0; tries < 12 && placed.some((r) => tx < r[0] + r[2] && tx + tw > r[0] && ty - fs < r[1] && ty > r[1] - lh); tries++) ty += lh;
    placed.push([tx, ty, tw]);
    ctx.fillStyle = `rgba(${col},${a})`; ctx.beginPath(); ctx.arc(px, py, 3, 0, 7); ctx.fill();
    if (ty !== py - 8) { ctx.strokeStyle = `rgba(${col},${0.3 * a})`; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(tx - 2, ty - fs / 2); ctx.stroke(); }
    ctx.fillStyle = `rgba(${col},${0.92 * a})`; ctx.fillText(l.text, tx, ty);
  }

  // the door: it belongs to the law, not to the forest, so it can be seen even beyond the wall
  S.doorGhosts = S.doorGhosts.filter((g) => now - g.t < 900);
  for (const g of S.doorGhosts) drawDoor({ ...g, m: g.m * (1 - (now - g.t) / 900) }, sx, sy, cs, now); // where it vanished from
  if (S.door) drawDoor(S.door, sx, sy, cs, now);

  // the human; a red ring while trees hold them back
  if (S.stuck) {
    const pulse = 0.5 + 0.5 * Math.sin(now / 160);
    ctx.strokeStyle = `rgba(224,96,80,${0.5 + 0.4 * pulse})`; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(sx(P.x), sy(P.y), Math.max(8, cs * (0.7 + 0.15 * pulse)), 0, 7); ctx.stroke();
  }
  ctx.fillStyle = '#f4f1e8'; ctx.beginPath(); ctx.arc(sx(P.x), sy(P.y), Math.max(4, cs * 0.34), 0, 7); ctx.fill();
  ctx.strokeStyle = '#f4f1e8'; ctx.lineWidth = 2; ctx.beginPath(); ctx.moveTo(sx(P.x), sy(P.y));
  ctx.lineTo(sx(P.x + Math.cos(P.h) * 0.9), sy(P.y + Math.sin(P.h) * 0.9)); ctx.stroke();

  tooltip(P, cs, W, H);
  if (now - lastHud > 200) { lastHud = now; hud(); }
  requestAnimationFrame(frame);
}

// A door frame standing alone, opening onto a black star (Carcosa's). Faint while it is only drawing near.
function drawDoor(d, sx, sy, cs, now) {
  const a = d.m * (0.82 + 0.18 * Math.sin(now / 340) * Math.sin(now / 910));
  const x0 = sx(d.x - 0.5), y0 = sy(d.y - 1.5), w = cs, h = cs * 2, cx = x0 + w / 2, cy = y0 + h * 0.45;
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, cs * 3);
  glow.addColorStop(0, `rgba(232,226,208,${0.16 * a})`); glow.addColorStop(1, 'rgba(232,226,208,0)');
  ctx.fillStyle = glow; ctx.fillRect(cx - cs * 3, cy - cs * 3, cs * 6, cs * 6);
  ctx.fillStyle = `rgba(0,0,0,${Math.min(1, a * 1.4)})`; ctx.fillRect(x0, y0, w, h);
  ctx.strokeStyle = `rgba(232,226,208,${a})`; ctx.lineWidth = Math.max(1.5, cs * 0.1); ctx.strokeRect(x0, y0, w, h);
  // the black star: dark rays, visible only by the pale ring around them
  const R = cs * 0.38;
  ctx.strokeStyle = `rgba(232,226,208,${0.55 * a})`; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(cx, cy, R * 1.25, 0, TAU); ctx.stroke();
  ctx.fillStyle = `rgba(10,10,12,${a})`; ctx.beginPath();
  for (let i = 0; i < 16; i++) { const t = (i / 16) * TAU - Math.PI / 2, r = i % 2 ? R * 0.35 : R; ctx[i ? 'lineTo' : 'moveTo'](cx + Math.cos(t) * r, cy + Math.sin(t) * r); }
  ctx.closePath(); ctx.fill(); ctx.strokeStyle = `rgba(232,226,208,${0.25 * a})`; ctx.stroke();
}

function tooltip(P, cs, W, H) {
  const tip = $('tip');
  if (!S.mouse) return;
  const x = Math.floor((S.mouse[0] - W / 2) / cs + P.x), y = Math.floor((S.mouse[1] - H / 2) / cs + P.y), c = S.cells.get(ck(x, y));
  if (!c) { tip.hidden = true; return; }
  const seed = c.sd && S.seeds.get(c.sd);
  const from = !seed ? '野生的老林子' : seed.who === 'human' ? `人的${seed.label}（第 ${seed.gen} 代）` : `AI 播下的句子（第 ${seed.gen} 代）：「${seed.text}」`;
  tip.innerHTML = '';
  const lines = [
    `树龄 ${Math.max(0, S.gen - c.born)} 代`,
    `血缘：人 ${Math.round(c.h * 100)}% · AI ${Math.round(c.a * 100)}% · 野生 ${Math.round(c.w * 100)}%`,
    c.sp ? `树种 #${c.sp}${S.forgotten.has(c.sp) ? '（已被遗忘，正在枯萎）' : ''}` : null,
    `来自：${from}`,
  ].filter(Boolean);
  for (const l of lines) { const d = document.createElement('div'); d.textContent = l; tip.append(d); }
  tip.hidden = false;
  tip.style.left = Math.min(W - 290, S.mouse[0] + 14) + 'px'; tip.style.top = Math.min(H - 110, S.mouse[1] + 14) + 'px';
}

function meter(label, v, bipolar, color) {
  const pct = bipolar ? (Math.max(-1, Math.min(1, v)) + 1) / 2 : Math.max(0, Math.min(1, v));
  const left = bipolar ? Math.min(pct, 0.5) : 0, width = bipolar ? Math.abs(pct - 0.5) : pct;
  return `<div class="meter"><span>${label}</span><div class="track">${bipolar ? '<div class="mid"></div>' : ''}<div class="fill" style="left:${left * 100}%;width:${width * 100}%;background:${color}"></div></div><span>${v.toFixed(2)}</span></div>`;
}

function hud() {
  let h = 0, a = 0, w = 0, n = 0;
  const P = S.player;
  for (const c of S.cells.values()) if (Math.abs(c.x - P.x) <= 20 && Math.abs(c.y - P.y) <= 20) { h += c.h; a += c.a; w += c.w; n++; }
  const living = [...S.species.keys()].filter((id) => !S.forgotten.has(id)).length;
  const room = S.space ? `<b>空间</b><span class="${S.space.rEq - S.space.min < 4 ? 'warn' : ''}">半径 ${S.space.rEq.toFixed(1)} 格（缩到 ${S.space.min} 即失败）</span><b>压迫</b><span class="${(S.space.pressure || 0) > 0.6 ? 'warn' : ''}">${Math.round((S.space.pressure || 0) * 100)}% · 最近 10 秒走动范围 ${(S.space.spread || 0).toFixed(1)} 格</span>` : '';
  const held = S.mind && S.mind.blocked > 0 ? `<b>受阻</b><span class="warn">被树挡住 ${S.mind.blocked.toFixed(1)} 秒</span>` : '';
  $('stats').innerHTML = `<b>代数</b><span>${S.gen}</span><b>活细胞</b><span>${S.cells.size}</span><b>种子</b><span>${S.seeds.size}</span><b>树种</b><span>${living}</span><b>位置</b><span>${P.x.toFixed(0)}, ${P.y.toFixed(0)}</span>${room}${held}`;
  const bar = $('lineage'); n = n || 1;
  bar.innerHTML = `<div style="width:${(h / n) * 100}%;background:var(--human)"></div><div style="width:${(a / n) * 100}%;background:var(--ai)"></div><div style="width:${(w / n) * 100}%;background:var(--wild)"></div>`;
  bar.title = `你周围 20 格内：人 ${Math.round((h / n) * 100)}%，AI ${Math.round((a / n) * 100)}%，野生 ${Math.round((w / n) * 100)}%`;
  const m = S.mind; if (!m) return;
  $('kinmode').textContent = MODES[m.mode] || m.mode;
  $('mind').innerHTML = meter('愉悦 P', m.P, true, '#e3c46a') + meter('唤醒 A', m.A, true, '#e07a5f') + meter('支配 D', m.D, true, '#7a9cff')
    + meter('能量', m.energy, false, '#6fbf8a') + meter('饥饿', m.hunger, false, '#c9785f') + meter('挫败', m.frus, false, '#a0616a')
    + meter('播种冲动', Math.min(1, m.urge), false, '#9aa7ff') + meter('惊讶', Math.min(1, m.surprise), false, '#d9a0ff');
  $('mindinfo').textContent = `概念 ${m.nodes} 个 · 吃过 ${m.known} 句 · 待播 ${m.queue} 句 · 反刍 ${m.rumination}`;
  const r = m.rescue || { tries: 0, freed: 0, failed: 0 };
  $('tangle').textContent = `AI 解救 ${r.tries} 次：之后走出 ${r.freed}，失败 ${r.failed} · 你推树 ${m.pushes ?? 0} 次 · 周围的树 ${m.near ?? 0}`;
  spark();
}

// Trees around the human over time, with the kin's pleasure, the times the human was held, and rescue outcomes:
// to see whether the forest closes in or opens up, and how the kin's feelings move with it.
function spark() {
  const c = $('spark'), d = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (c.width !== w * d) { c.width = w * d; c.height = h * d; }
  const g = c.getContext('2d'); g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, w, h);
  const H = S.hist; if (H.length < 2) return;
  const g0 = H[0].gen, g1 = H[H.length - 1].gen, span = Math.max(1, g1 - g0), X = (gen) => ((gen - g0) / span) * w;
  g.fillStyle = 'rgba(224,96,80,0.28)';
  for (let i = 1; i < H.length; i++) if (H[i].held) g.fillRect(X(H[i - 1].gen), 0, Math.max(1, X(H[i].gen) - X(H[i - 1].gen)), h);
  const max = Math.max(10, ...H.map((p) => p.near));
  g.lineWidth = 1.5; g.strokeStyle = '#d9e4dc'; g.beginPath();
  H.forEach((p, i) => { const y = h - 4 - (p.near / max) * (h - 8); i ? g.lineTo(X(p.gen), y) : g.moveTo(X(p.gen), y); }); g.stroke();
  const rmax = Math.max(S.space ? S.space.rEq * 1.2 : 10, ...H.map((p) => p.room || 0));
  g.lineWidth = 1.5; g.strokeStyle = '#78dce6'; g.beginPath();
  H.forEach((p, i) => { const y = h - 4 - ((p.room || 0) / rmax) * (h - 8); i ? g.lineTo(X(p.gen), y) : g.moveTo(X(p.gen), y); }); g.stroke();
  g.lineWidth = 1; g.strokeStyle = '#e3c46a'; g.beginPath();
  H.forEach((p, i) => { const y = h / 2 - p.P * (h / 2 - 4); i ? g.lineTo(X(p.gen), y) : g.moveTo(X(p.gen), y); }); g.stroke();
  for (const mk of S.marks) {
    if (mk.gen < g0) continue; const x = X(mk.gen);
    g.fillStyle = mk.ok ? '#6fd0a0' : '#e06050'; g.beginPath();
    if (mk.ok) { g.moveTo(x, 2); g.lineTo(x - 3, 8); g.lineTo(x + 3, 8); } else { g.moveTo(x, h - 2); g.lineTo(x - 3, h - 8); g.lineTo(x + 3, h - 8); }
    g.fill();
  }
}

connect();
requestAnimationFrame(frame);
