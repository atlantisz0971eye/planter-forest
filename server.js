#!/usr/bin/env node
// The forest's mind server. It owns the simulation (Game of Life, the human's body, the kin's mind and its
// language model) and streams every change over WebSocket at /ws. Renderers only draw and send the player's pose:
// the 2D page in web/ is the reference client; an Unreal client speaks the same protocol (see PROTOCOL.md).
//
//   node server.js                         live forest on http://localhost:8791
//   node server.js --replay recordings/x.jsonl [--speed 2]   play a recorded walk to every client that connects
//   --port 8792                            listen on another port (or set FOREST_PORT)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { attachWebSocket } from './ws.js';
import { World, RULES } from './sim/life.js';
import { Body } from './sim/body.js';
import { Kin } from './sim/kin.js';
import { Space } from './sim/space.js';
import { Law } from './sim/law.js';
import { epilogue } from './sim/llm.js';
import { Recorder, replay } from './recorder.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const WEB = path.join(ROOT, 'web');
const PROTOCOL = 1;
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// KEY=VALUE lines; values already in the environment win. Values are never printed.
function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (let line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    line = line.trim(); if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const i = line.indexOf('='), k = line.slice(0, i).trim(), v = line.slice(i + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!(k in process.env)) process.env[k] = v;
  }
}
loadEnv(path.join(ROOT, '.env'));
loadEnv(path.join(ROOT, '..', '.env'));

const argv = process.argv.slice(2), arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const REPLAY = arg('--replay'), SPEED = Number(arg('--speed') || 1);
const PORT = Number(arg('--port') || process.env.FOREST_PORT || 8791);
// 127.0.0.1 by default; set FOREST_HOST=0.0.0.0 to let a renderer on another machine connect.
const HOST = process.env.FOREST_HOST || '127.0.0.1';
// Generations are this many ticks apart (FOREST_LIFE_EVERY=1 restores the 2D pace of one per tick).
const LIFE_EVERY = Math.max(1, Math.round(Number(process.env.FOREST_LIFE_EVERY) || 2));
const API_KEY = process.env.DEEPSEEK_API_KEY || '';
const MODEL = process.env.DEEPSEEK_MODEL === 'deepseek-reasoner' ? 'deepseek-reasoner' : 'deepseek-chat';

// block: trees stand in the way. The human cannot walk through a live cell, so the kin's seeds can close the path.
// rule 'secret': the forest and the wall follow the secret law (sim/law.js), which nobody in the game is told about
const config = { rule: 'secret', tickMs: 500, block: true, lang: 'zh', llm: Boolean(API_KEY) };
const clients = new Set(); // { conn, role }
let sim = null;

function broadcast(msg, except = null) {
  const text = JSON.stringify(msg);
  for (const c of clients) if (c.conn !== except) c.conn.send(text);
  if (sim) sim.recorder.write(msg);
}

function newSim(seed) {
  if (sim) sim.recorder.close();
  const space = new Space();
  const world = new World({ seed, rule: config.rule, genRadius: space.p.r0 + 2 });
  // The old forest grows only inside the starting wall; beyond it there is nothing, and ground the wall is
  // later pushed out over is bare.
  world.space = space;
  const law = new Law({ seed }); world.law = law;
  world.ensureChunks(space.cx, space.cy); world.prune(); world.flush();
  const body = new Body(seed);
  const kin = new Kin(world, { seed, lang: config.lang, llm: { apiKey: API_KEY, model: MODEL, enabled: config.llm }, emit: (m) => broadcast(m) });
  const s = { seed, world, body, kin, space: world.space, law, over: null, lastTick: null, played: 0, doorShown: false };
  s.recorder = new Recorder(path.join(ROOT, 'recordings'), () => [
    { t: 'meta', protocol: PROTOCOL, seed, model: config.llm ? MODEL : 'mock', started: new Date().toISOString() },
    snapshot(s),
  ]);
  sim = s;
  return s;
}

function snapshot(s = sim) {
  return {
    t: 'snapshot', protocol: PROTOCOL, mode: 'live', seed: s.seed, gen: s.world.gen, config, hasKey: Boolean(API_KEY),
    rules: Object.fromEntries(Object.entries(RULES).map(([k, r]) => [k, r.label])),
    player: { x: s.body.x, y: s.body.y, h: s.body.h }, space: s.space.wire(), over: s.over, door: s.law.wireDoor(),
    cells: s.world.snapshotCells(), seeds: [...s.world.seeds.values()], species: [...s.kin.species.values()], mind: s.kin.report(),
  };
}

function flushDiff(cause) {
  const d = sim.world.flush();
  if (d.births.length || d.deaths.length) broadcast({ t: 'diff', gen: sim.world.gen, cause, deaths: d.deaths, births: d.births });
}

const hasPlayer = () => [...clients].some((c) => c.role === 'player');
// The walker can ask everything to wait (while they read what the game has to tell them before it starts).
const held = () => [...clients].some((c) => c.role === 'player' && c.hold);
const seconds = () => performance.now() / 1000;

function tick() {
  if (!REPLAY && sim && !sim.over && hasPlayer() && !held()) {
    const { world, body, kin, space, law } = sim, now = seconds(), secret = config.rule === 'secret';
    const dt = sim.lastTick === null ? 0 : Math.min(1, now - sim.lastTick); sim.lastTick = now; sim.played += dt;
    // the wall's laws are the secret law's to bend
    space.mods = secret ? law.spaceMods() : { shrink: 1, spreadK: 1, edge: 1, area: 1 };
    // the space closes in while the human keeps to one patch; trees it passes over are pressed inward
    const oldR = space.update(dt, body, now);
    world.compress(oldR); flushDiff('space');
    const mind = kin.moment(body, now); flushDiff('kin');
    if (secret) for (const [x, y] of law.doorCells()) world.kill(x, y); // no tree grows where the door stands
    // The forest grows only every LIFE_EVERY ticks: walls, the kin and the door keep their half-second pace, but
    // trees come and go slowly enough to be watched from among them (first person).
    sim.ticks = (sim.ticks || 0) + 1;
    if (sim.ticks % LIFE_EVERY === 0) {
      if (secret) law.regulate(world.cells.size / Math.max(1, space.area()));
      world.step(body.x, body.y);
    }
    flushDiff('tick');
    broadcast({ t: 'space', gen: world.gen, ...space.wire() });
    broadcast({ t: 'mind', gen: world.gen, ...mind });
    let entered = null;
    if (secret) {
      for (const e of law.observe({ gen: world.gen, now, body, space, kin })) sim.recorder.secret({ t: 'law', ...e });
      entered = law.tickDoor(dt, body, space, now);
      for (const e of law.takeEvents()) sim.recorder.secret({ ...e, gen: world.gen });
      const door = law.wireDoor();
      if (door.m > 0 || sim.doorShown) broadcast({ t: 'door', gen: world.gen, ...door });
      sim.doorShown = door.m > 0;
      sendDebug();
    }
    if (entered) endWalk('door');
    else if (space.collapsed()) endWalk('collapsed');
  } else if (sim && (!hasPlayer() || held())) sim.lastTick = null; // nobody walking: the space waits too
  // the forest's clock follows the kin's arousal: stirred, it runs faster
  const A = sim?.kin.state?.A ?? 0;
  setTimeout(tick, config.tickMs * clamp(2 ** (-0.6 * A), 0.5, 2));
}

// The space closed: this walk is lost. Everything stops; the recording ends here.
function endWalk(reason) {
  const { world, body, kin, space } = sim, r = kin.report();
  const planted = { human: 0, ai: 0 };
  for (const s of world.seeds.values()) planted[s.who] = (planted[s.who] || 0) + 1;
  sim.over = {
    reason, gen: world.gen, seconds: Math.round(sim.played), distance: Math.round(body.totals.dist),
    peak: Math.round(space.peak * 10) / 10, planted, rescue: r.rescue, pushes: body.totals.pushes,
    blocked: Math.round(body.totals.blocked), mind: { P: r.P, A: r.A, D: r.D, hunger: r.hunger, frus: r.frus },
    calls: { met: r.calls.met, missed: r.calls.missed },
  };
  // only the one who reaches the door is shown the law
  if (reason === 'door') { sim.over.law = sim.law.reveal(); sim.recorder.secret({ t: 'revealed', ...sim.over.law }); }
  broadcast({ t: 'over', ...sim.over });
  // beyond the door Yasmine speaks once more; the recording stays open until she has
  if (reason === 'door') farewell(sim); else sim.recorder.close();
}

// What Yasmine says in the room beyond the door: her answer to the whole walk (sim/llm.js, epilogue). Sent as its own
// message a few seconds after 'over', and kept on the walk so that anyone who joins late is told it too.
async function farewell(s) {
  const said = [...s.world.seeds.values()].filter((d) => d.who === 'ai' && d.text).slice(-6).map((d) => d.text);
  const ctx = { lang: config.lang, over: s.over, said, fled: s.over.law?.impJumps ?? 0, close: s.space.rEq() };
  const r = await epilogue(ctx, config.llm ? { apiKey: API_KEY, model: MODEL } : {});
  if (r.error) console.error('epilogue failed, used the stand-in:', r.error);
  s.over.epilogue = r.lines;
  if (sim === s) broadcast({ t: 'epilogue', lines: r.lines, mock: r.mock });
  s.recorder.close();
}

// The designer can watch the law with ?debug=1. Sent only to those connections, never recorded or broadcast.
function sendDebug(client = null) {
  if (!sim) return;
  const text = JSON.stringify({ t: 'law', rule: config.rule, ...sim.law.state() });
  for (const c of client ? [client] : clients) if (c.debug) c.conn.send(text);
}

function onMessage(client, text) {
  let m; try { m = JSON.parse(text); } catch { return; }
  if (m.t === 'hold' && client.role === 'player') {
    const on = m.on === true;
    if (client.hold && !on && !sim.over) {
      // Let go. A walk that had not begun begins now, from the same forest with every clock at zero (the kin,
      // the law and the body all keep time, and none of them should count the wait). One already under way
      // goes on; only the standing-still is forgotten.
      if (sim.played < 1) {
        client.hold = false;
        newSim(sim.seed);
        const snap = JSON.stringify(snapshot());
        for (const c of clients) c.conn.send(snap);
      } else { sim.lastTick = null; sim.body.stillSince = null; sim.body.lastT = null; }
    }
    client.hold = on;
  } else if (m.t === 'pose' && client.role === 'player' && !sim.over && !client.hold) {
    const x = Number(m.x), y = Number(m.y), h = Number(m.h) || 0;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const blocked = m.blocked === true, wall = !blocked && m.wall === true;
    const seeds = sim.body.update(x, y, h, seconds(), blocked, wall);
    for (const s of seeds) sim.kin.plantHuman(s, sim.body);
    if (seeds.length) flushDiff('plant');
    broadcast({ t: 'player', x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000, h: Math.round(h * 1000) / 1000, blocked, wall }, client.conn);
  } else if (m.t === 'config') {
    if (m.rule in RULES) { config.rule = m.rule; sim.world.setRule(m.rule); }
    if (Number.isFinite(m.tickMs)) config.tickMs = clamp(Math.round(m.tickMs), 100, 3000);
    if (typeof m.block === 'boolean') config.block = m.block;
    if (m.lang === 'zh' || m.lang === 'en') { config.lang = m.lang; sim.kin.lang = m.lang; }
    if (typeof m.llm === 'boolean') { config.llm = m.llm && Boolean(API_KEY); sim.kin.llm.enabled = config.llm; }
    broadcast({ t: 'config', config });
  } else if (m.t === 'reset') {
    newSim(Number.isInteger(m.seed) ? m.seed >>> 0 : (Math.random() * 2 ** 32) >>> 0);
    const snap = JSON.stringify(snapshot());
    for (const c of clients) c.conn.send(snap);
  }
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, '');
  const file = path.resolve(WEB, rel);
  if (!file.startsWith(WEB + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(file).pipe(res);
});

attachWebSocket(server, '/ws', (conn, url) => {
  if (REPLAY) {
    conn.send(JSON.stringify({ t: 'hello', protocol: PROTOCOL, mode: 'replay', role: 'viewer', file: path.basename(REPLAY) }));
    replay(REPLAY, conn, SPEED).catch((e) => console.error('replay failed:', e.message));
    return;
  }
  const want = url.searchParams.get('role') === 'viewer' ? 'viewer' : 'player';
  const role = want === 'player' && !hasPlayer() ? 'player' : 'viewer';
  const client = { conn, role, debug: url.searchParams.get('debug') === '1' };
  clients.add(client);
  conn.send(JSON.stringify({ t: 'hello', protocol: PROTOCOL, mode: 'live', role }));
  conn.send(JSON.stringify(snapshot()));
  if (client.debug) sendDebug(client);
  conn.on('message', (t) => onMessage(client, t));
  conn.on('close', () => clients.delete(client));
});

if (REPLAY && !fs.existsSync(REPLAY)) { console.error(`no such recording: ${REPLAY}`); process.exit(1); }
if (!REPLAY) newSim((Math.random() * 2 ** 32) >>> 0);
server.listen(PORT, HOST, () => {
  console.log(`forest ${REPLAY ? `replaying ${path.basename(REPLAY)} at ${SPEED}x` : 'live'} on http://localhost:${PORT}`);
  if (!REPLAY) console.log(API_KEY ? `language model: ${MODEL}` : 'no DEEPSEEK_API_KEY: the kin forages from a local list (mock mode)');
  tick();
});
