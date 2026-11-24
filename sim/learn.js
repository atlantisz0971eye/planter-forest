// Vendored copy of Yasmine's mind from Night, 8looming Jasmine (ANTs/web/learn.js, copied 2026-11-23).
// Keep it identical to the original apart from this header, so results stay comparable; change behaviour through Mind params.
// Yasmine's small learning mind. Pure code, no network, no DOM, CPU only: it runs in the page, in node, or on any server.
//
// What it does, in the order it happens to a moment of her walk:
//   1. a Predictor guesses the next sensory features from the last ones; how wrong it was is her SURPRISE
//   2. a Growing Neural Gas (Fritzke, 1995) sorts the moment, together with the facts she knows about the place, into
//      concepts it grows itself: nodes are things she has come to think of, edges are the associations between them
//   3. a Knowledge store counts the facts she has been told, so she can be hungry for more
//   4. Dynamics turns how the learning is going into affect: valence is learning progress (the error is falling),
//      arousal is how big the surprise is, dominance is how well she is predicting; hunger is a stalled intake of facts
//   5. dream() makes things up from what she has learned (between two connected concepts), and learns a little from them
// The graph in (2) is also what the canvas draws, so the picture is the process, not a decoration about it.
// Valence as the rate of change of error follows the intrinsic-motivation literature (Schmidhuber's learning progress,
// Oudeyer and Kaplan; Joffily and Coricelli on valence and free energy). That is from memory: check before citing.

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- text -> vector, with no model: hashed words and letter triples, so similar texts land near each other ----------
// Latin letters go the way they always went (so that every English number is the same as in the runs that were made). Any other script adds its own features:
// scripts written without spaces (Han, kana, Thai, Khmer, Lao, Myanmar) and Korean by letter pairs, the rest (Cyrillic, Greek, Arabic, Hebrew, Devanagari...) by word and letter triples.
// There is no model and no word list, so nothing here knows a language; a text in one script lands near texts that share its letters, and not near a text in another (no cross-lingual alignment).
function fnv(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
export function normText(s) { return String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim(); }
const NONLATIN = /[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u;
const BIGRAM_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Khmer}\p{Script=Lao}\p{Script=Myanmar}]/u;
// the runs of letters that are not Latin, lower-cased and composed: [] for any text in Latin letters
export function otherScript(text) {
  const out = []; for (const w of String(text).normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []) if (NONLATIN.test(w)) out.push(w);
  return out;
}
// what two facts must differ in to be two facts (the first 160 letters), whatever the script
export function dedupeKey(text) { const k = normText(text), o = otherScript(text); return (o.length ? k + '~' + o.join(' ') : k).slice(0, 160); }
export function hashVector(text, dim = 32) {
  const v = new Float64Array(dim), t = normText(text);
  for (const w of t ? t.split(' ') : []) {
    if (w.length < 3) continue;
    v[fnv('w' + w) % dim] += 1;
    for (let i = 0; i + 3 <= w.length; i++) v[fnv('t' + w.slice(i, i + 3)) % dim] += 0.35;
  }
  for (const w of otherScript(text)) {
    const chars = Array.from(w);
    if (BIGRAM_SCRIPT.test(w)) {
      if (chars.length === 1) v[fnv('u' + w) % dim] += 0.5;
      for (let i = 0; i + 2 <= chars.length; i++) v[fnv('b' + chars[i] + chars[i + 1]) % dim] += 1;
    } else if (chars.length >= 2) {
      v[fnv('w' + w) % dim] += 1;
      for (let i = 0; i + 3 <= chars.length; i++) v[fnv('t' + chars[i] + chars[i + 1] + chars[i + 2]) % dim] += 0.35;
    }
  }
  let n = 0; for (let i = 0; i < dim; i++) n += v[i] * v[i];
  if (!n) return v;
  n = Math.sqrt(n); for (let i = 0; i < dim; i++) v[i] /= n;
  return v;
}

// ---------- 1. prediction ----------
// A linear guess of the next features from the current ones, learned online (normalised least mean squares).
export class Predictor {
  constructor(dim, mu = 0.3) {
    this.dim = dim; this.mu = mu;
    this.W = Array.from({ length: dim }, () => new Float64Array(dim + 1)); // each row: weights and a bias
    this.last = null;
  }

  predict(x) { return this.W.map((row) => { let s = row[this.dim]; for (let i = 0; i < this.dim; i++) s += row[i] * x[i]; return s; }); }

  // call with each new moment: returns the error of the guess made from the previous moment (null the first time)
  observe(x) {
    let err = null;
    if (this.last) {
      const yhat = this.predict(this.last), e = x.map((v, i) => v - yhat[i]);
      let n2 = 1e-6; for (const v of this.last) n2 += v * v; n2 += 1;
      for (let r = 0; r < this.dim; r++) {
        const g = (this.mu * e[r]) / n2;
        for (let i = 0; i < this.dim; i++) this.W[r][i] += g * this.last[i];
        this.W[r][this.dim] += g;
      }
      err = Math.sqrt(e.reduce((s, v) => s + v * v, 0) / this.dim);
    }
    this.last = Float64Array.from(x);
    return err;
  }
}

// ---------- 2. concepts: a Growing Neural Gas ----------
const d2 = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) { const d = a[i] - b[i]; s += d * d; } return s; };

export class GNG {
  constructor(dim, o = {}) {
    this.dim = dim;
    this.o = { maxNodes: 160, epsB: 0.08, epsN: 0.01, maxAge: 40, lambda: 15, alpha: 0.5, beta: 0.995, ...o };
    this.nodes = []; this.edges = new Map(); this.count = 0; this.nextId = 1; this.random = rng(o.seed ?? 1);
  }

  static key(a, b) { return a < b ? a + '|' + b : b + '|' + a; }
  node(id) { return this.nodes.find((n) => n.id === id); }
  neighbours(id) { const out = []; for (const e of this.edges.values()) if (e.a === id) out.push(e.b); else if (e.b === id) out.push(e.a); return out; }

  add(w, pos) {
    const n = { id: this.nextId++, w: Float64Array.from(w), err: 0, hits: 0, born: this.count, pos: pos || { x: (this.random() - 0.5) * 20, y: (this.random() - 0.5) * 20 }, v: { x: 0, y: 0 }, S: 0.5, heat: 0, tag: 0, reinf: 0, recalls: 0, lastHit: null };
    this.nodes.push(n); return n;
  }

  // forget a concept: it and its associations are gone
  remove(id) {
    this.nodes = this.nodes.filter((n) => n.id !== id);
    for (const [k, e] of this.edges) if (e.a === id || e.b === id) this.edges.delete(k);
  }

  connect(a, b) { this.edges.set(GNG.key(a, b), { a: Math.min(a, b), b: Math.max(a, b), age: 0 }); }

  // one input. Returns { winner, quant (distance to the winner before it moved), inserted (node id or null), added }
  learn(x, rate = 1) {
    this.count++;
    if (this.nodes.length < 2) { const n = this.add(x); return { winner: n.id, quant: 0, inserted: n.id }; }
    let s1 = null, s2 = null, a = Infinity, b = Infinity;
    for (const n of this.nodes) { const d = d2(n.w, x); if (d < a) { b = a; s2 = s1; a = d; s1 = n; } else if (d < b) { b = d; s2 = n; } }
    const o = this.o;
    s1.err += a; s1.hits++;
    for (let i = 0; i < this.dim; i++) s1.w[i] += o.epsB * rate * (x[i] - s1.w[i]);
    for (const [k, e] of this.edges) {
      if (e.a === s1.id || e.b === s1.id) {
        e.age++;
        const other = this.node(e.a === s1.id ? e.b : e.a);
        if (other) for (let i = 0; i < this.dim; i++) other.w[i] += o.epsN * rate * (x[i] - other.w[i]);
      }
    }
    this.connect(s1.id, s2.id);
    for (const [k, e] of this.edges) if (e.age > o.maxAge) this.edges.delete(k);
    if (this.nodes.length > 2) {
      const linked = new Set(); for (const e of this.edges.values()) { linked.add(e.a); linked.add(e.b); }
      this.nodes = this.nodes.filter((n) => linked.has(n.id)); // a concept with no association left is forgotten
      if (this.nodes.length < 2) this.nodes = [s1, s2];
    }
    let inserted = null;
    if (this.count % o.lambda === 0 && this.nodes.length < o.maxNodes) {
      let q = this.nodes[0]; for (const n of this.nodes) if (n.err > q.err) q = n;
      let f = null; for (const id of this.neighbours(q.id)) { const n = this.node(id); if (n && (!f || n.err > f.err)) f = n; }
      if (f) {
        const r = this.add(q.w.map((v, i) => (v + f.w[i]) / 2), { x: (q.pos.x + f.pos.x) / 2 + (this.random() - 0.5), y: (q.pos.y + f.pos.y) / 2 + (this.random() - 0.5) });
        this.edges.delete(GNG.key(q.id, f.id)); this.connect(q.id, r.id); this.connect(r.id, f.id);
        q.err *= o.alpha; f.err *= o.alpha; r.err = q.err; inserted = r.id;
      }
    }
    for (const n of this.nodes) n.err *= o.beta;
    return { winner: s1.id, quant: Math.sqrt(a), inserted };
  }

  // the nearest node and its distance
  nearest(x) { let best = null, bd = Infinity; for (const n of this.nodes) { const d = d2(n.w, x); if (d < bd) { bd = d; best = n; } } return best ? { node: best, dist: Math.sqrt(bd) } : null; }

  // mean distance from the inputs to their nearest node: how well the concepts cover what she has met
  quantisation(samples) { if (!this.nodes.length || !samples.length) return 0; return samples.reduce((s, x) => s + this.nearest(x).dist, 0) / samples.length; }

  // Spring layout on the canvas, so the picture settles into a map of the graph: edges pull, nodes push apart.
  layout(iterations = 3, { rest = 9, push = 60, damp = 0.6 } = {}) {
    for (let it = 0; it < iterations; it++) {
      for (const n of this.nodes) { n.f = { x: 0, y: 0 }; }
      for (let i = 0; i < this.nodes.length; i++) for (let j = i + 1; j < this.nodes.length; j++) {
        const A = this.nodes[i], B = this.nodes[j];
        let dx = A.pos.x - B.pos.x, dy = A.pos.y - B.pos.y, r2 = dx * dx + dy * dy;
        if (r2 < 1e-6) { dx = this.random() - 0.5; dy = this.random() - 0.5; r2 = dx * dx + dy * dy + 1e-3; }
        if (r2 > 900) continue;
        const f = push / r2, r = Math.sqrt(r2);
        A.f.x += (dx / r) * f; A.f.y += (dy / r) * f; B.f.x -= (dx / r) * f; B.f.y -= (dy / r) * f;
      }
      for (const e of this.edges.values()) {
        const A = this.node(e.a), B = this.node(e.b); if (!A || !B) continue;
        const dx = B.pos.x - A.pos.x, dy = B.pos.y - A.pos.y, r = Math.hypot(dx, dy) || 1e-3, f = 0.15 * (r - rest);
        A.f.x += (dx / r) * f; A.f.y += (dy / r) * f; B.f.x -= (dx / r) * f; B.f.y -= (dy / r) * f;
      }
      for (const n of this.nodes) {
        n.v.x = (n.v.x + n.f.x) * damp; n.v.y = (n.v.y + n.f.y) * damp;
        n.pos.x += clamp(n.v.x, -3, 3); n.pos.y += clamp(n.v.y, -3, 3);
      }
    }
  }

  // imagine from one concept: between it and one of its neighbours
  imagineFrom(id, random = this.random) {
    const A = this.node(id); if (!A) return null;
    const ns = this.neighbours(id).map((i) => this.node(i)).filter(Boolean); if (!ns.length) return null;
    const B = ns[Math.floor(random() * ns.length)], t = 0.25 + 0.5 * random();
    return { vec: A.w.map((v, i) => v + (B.w[i] - v) * t), pos: { x: A.pos.x + (B.pos.x - A.pos.x) * t, y: A.pos.y + (B.pos.y - A.pos.y) * t }, from: [A.id, B.id], t, provenance: 'inferred' };
  }

  // Something she makes up: a point between two concepts that are linked, as she might imagine a place she has not
  // seen from two she knows. Returns the vector, where it sits on the canvas, and what it was made from.
  imagine(random = this.random) {
    const es = [...this.edges.values()].filter((e) => e.age < this.o.maxAge);
    if (!es.length) return null;
    const e = es[Math.floor(random() * es.length)], A = this.node(e.a), B = this.node(e.b);
    if (!A || !B) return null;
    const t = 0.25 + 0.5 * random();
    return { vec: A.w.map((v, i) => v + (B.w[i] - v) * t), pos: { x: A.pos.x + (B.pos.x - A.pos.x) * t, y: A.pos.y + (B.pos.y - A.pos.y) * t }, from: [A.id, B.id], t, provenance: 'inferred' };
  }
}

// ---------- 3. what she has been told ----------
export class Knowledge {
  constructor() { this.items = []; this.seen = new Set(); this.byPlace = new Map(); }

  // facts: array of strings. Returns the weighted number of new ones (what she gained) and which were new.
  add(place, facts, t = 0, source = 'told') {
    let gain = 0; const fresh = [];
    for (const f of facts || []) {
      const key = dedupeKey(f); if (key.length < 12 || this.seen.has(key)) continue;
      this.seen.add(key);
      const item = { id: this.items.length + 1, place, text: f, t, source, vec: hashVector(f) };
      this.items.push(item); fresh.push(item);
      if (!this.byPlace.has(place)) this.byPlace.set(place, []);
      this.byPlace.get(place).push(item);
      gain += Math.log1p(Math.min(f.length, 600) / 80); // a longer fact is worth more, with diminishing returns
    }
    return { gain, fresh };
  }

  // how much she knows about a place, 0 to 1, with diminishing returns
  depth(place) { const n = (this.byPlace.get(place) || []).length; return clamp(Math.log1p(n) / Math.log1p(8), 0, 1); }
  total() { return this.items.length; }
}

// ---------- 4. how the learning is going, as affect ----------
export class Dynamics {
  constructor(p = {}) {
    this.p = { fast: 0.2, slow: 0.03, mood: 0.01, gainTarget: 0.05, gainAlpha: 0.02, ...p };
    this.fast = null; this.slow = null; this.mean = null; this.var = 0.01; this.gain = 0.05; this.n = 0; this.m = { P: 0, A: 0, D: 0 };
  }

  // err: how wrong she was (any positive number); gain: facts learned this moment
  update(err, gain = 0) {
    const { fast, slow, gainAlpha } = this.p;
    if (this.fast === null) { this.fast = this.slow = this.mean = err; }
    const d = err - this.mean; this.mean += 0.02 * d; this.var = 0.98 * (this.var + 0.02 * d * d);
    const z = (err - this.mean) / (Math.sqrt(this.var) + 1e-3);
    this.fast += fast * (err - this.fast); this.slow += slow * (err - this.slow);
    this.gain += gainAlpha * (gain - this.gain); this.n++;
    const progress = (this.slow - this.fast) / (this.slow + 1e-6);          // positive while the error is falling
    const r3 = (x) => Math.round(x * 1000) / 1000;
    const P = Math.tanh(3 * progress), A = Math.tanh(z / 2), D = Math.tanh(1 - this.fast / (this.mean + 1e-6));
    // the feeling follows each moment; the mood is the same thing averaged over about a hundred windows
    const k = this.p.mood; this.m.P += k * (P - this.m.P); this.m.A += k * (A - this.m.A); this.m.D += k * (D - this.m.D);
    return { P: r3(P), A: r3(A), D: r3(D), mood: { P: r3(this.m.P), A: r3(this.m.A), D: r3(this.m.D) }, hunger: r3(clamp(1 - this.gain / this.p.gainTarget, 0, 1)), surprise: err, progress };
  }
}

// ---------- the whole mind ----------
// Learning, forgetting and recall as one loop. Every concept has a strength S. Meeting it strengthens it, by less when it is
// met again and again in a short time (heat: habituation) and by more when the meetings are spaced out. Time weakens
// it, more slowly the more it has been reinforced, and a concept that falls below a threshold is forgotten. Recall is
// attention: a cue is matched against all concepts (nearness, emotional weight, heat), a few are chosen by softmax,
// and what is recalled is strengthened again and drifts a little towards the cue (it is rebuilt, not replayed). Recall
// and dreaming cost energy; energy comes from learning facts and is spent by living; hunger is low energy.
// the most a concept's reinforcement can count for (forgetting then takes tau0 x (1 + reinfGain x 50) windows: in practice never)
const REINF_MAX = 50;
export const MIND_PARAMS = {
  tau0: 500, reinfGain: 0.8, pruneBelow: 0.04, spacingG: 30, habit: 0.25, heatDecay: 0.92, gainS: 0.35,
  recallGain: 0.25, reconsolidate: 0.02, recallTemp: 0.15, recallTop: 12,
  eFact: 0.04, eProg: 0.01, eBase: 0.004, eRecall: 0.01, eMin: 0.05, eStart: 0.6, eHungry: 0.6,
  // What hunger does to her mind. Not dials for the supervisor: laws of the mind, each switched off by 0 (all seven at 0 is the first mind; hedonic and curiosity are 0 in the new mind too: tried, see README, they changed nothing that could be measured).
  //   foodAffect: her feelings come from what she expected to be fed and what she was fed (the old sense of learning progress is kept as P_old, A_old, D_old, only recorded)
  //   entropyRecall: the hungrier, the more her recalling scatters (a higher temperature, a muddled cue), the faster it goes, and it no longer stops when she is empty
  //   buff: being fed when she expected nothing and was hungry is joy, and for a while she learns and recalls better
  //   frustration: searching builds a frustration (Amsel): each window hungry and not fed adds to it, expecting food and finding none adds more, being fed eases it.
  //     It hurts (a level of pain that grows with the length of the search), it wakes her (arousal, and she hurries), and the more of it there was, the greater the joy when food comes.
  //   arousalMemory: what was felt strongly (the emotional tag) is forgotten more slowly (McGaugh: arousal strengthens consolidation)
  //   hedonic: adaptation (Helson's adaptation level; Solomon & Corbit's opponent process; Frederick & Loewenstein 1999). What she feels is the pleasure of the moment against the level she has grown used to
  //     (a slow average of it, over about forty minutes of her time, taken in part: hedGain). A long famine stops feeling like the whole world, a feast after it is a great joy, and a meal missed after a long plenty is a real loss.
  //     The raw pleasure, before this, is kept as P_raw.
  //   curiosity: the pleasure of learning itself (Oudeyer & Kaplan: learning progress as intrinsic reward; Berlyne: boredom when nothing is new). The old sense of learning progress, which the first mind
  //     lived on, is let into what she feels, at curGain: a time of learning fast is a high even when she is fed, a plateau is boredom, a time of going backwards is a low. It is what keeps a well-fed mind from being flat.
  //   ambient: the light of the room she is in, against what has been usual, lifts or lowers her pleasure (a chosen law, for a room with an audience; off by default: no experiment uses it)
  foodAffect: 1, entropyRecall: 1, buff: 1, frustration: 1, arousalMemory: 1, hedonic: 0, hedTau: 0.004, hedGain: 0.7, curiosity: 0, curGain: 0.5, ambient: 0, ambientGain: 0.25,
  recallSpread: 3, recallNoise: 0.3, entropyForget: 0.5, joyGain: 0.25, buffGain: 0.5, buffDecay: 0.97,
  fSearch: 0.004, fJump: 0.15, fRelief: 0.8, fPain: 0.5, fDrive: 0.3, fEcstasy: 0.4, tagSlow: 0.5,
  // the training signal, were she ever to learn what to do: not what she feels but how much her need (hunger and frustration) has eased since the window before,
  // R = rewardScale x (Phi' - Phi) with Phi = -(hunger + frustration): a difference of potentials (Ng, Harada, Russell 1999), so that over any stretch it sums to
  // rewardScale x (the change in her need) and nothing is to be gained by being hungry. Nothing reads it yet; it is recorded.
  rewardScale: 3,
};

const num0 = (v) => (Number.isFinite(v) ? v : 0);
export class Mind {
  constructor({ featureDim = 10, factDim = 32, factWeight = 0.6, seed = 1, gng = {}, params = {} } = {}) {
    this.fd = featureDim; this.kd = factDim; this.factWeight = factWeight; this.seed = seed;
    this.p = { ...MIND_PARAMS, ...params };
    this.predictor = new Predictor(featureDim);
    this.gng = new GNG(featureDim + factDim, { seed, maxNodes: 300, ...gng });
    this.knowledge = new Knowledge();
    this.dynamics = new Dynamics();
    this.placeVec = new Float64Array(factDim); this.recent = []; this.t = 0; this.count = 0;
    this.err = 0.1; this.state = { P: 0, A: 0, D: 0, hunger: 0, mood: { P: 0, A: 0, D: 0 } };
    this.energy = this.p.eStart; this.recallLog = []; this.recallTotal = 0; this.forgotTotal = 0;
    this.aff = { mood: { P: 0, A: 0, D: 0 }, acc: 0.5, buff: 0, frus: 0, base: 0, phi: -clamp(1 - this.energy / this.p.eHungry, 0, 1) }; this.lastGot = 0; this.rt = 0;   // the feelings about food: mood, how well she predicts being fed, the joy that lingers
  }

  // how hungry she is now, 0 (fed) to 1 (empty): the same number as the hunger in her state
  hungerNow() { return clamp(1 - this.energy / this.p.eHungry, 0, 1); }

  // What she feels about food, as pleasure, arousal and dominance. She expects to be fed or not, and is or is not:
  //   expected, fed: content (more so the hungrier she was)       expected, not fed: disappointment, the sharpest feeling
  //   not expected, fed: delight, and joy beyond measure if she was hungry (a buff)    not expected, not fed: dull, and sore if she is hungry
  // Arousal is the surprise of it (and a restlessness when hungry), dominance how well she has been predicting the food.
  // A little pleasure comes from recalling widely while hungry, and a little pain from going round the same few memories.
  appraise(gain, expectGiven, h, ambient = 0, progressP = 0) {
    const p = this.p, a = this.aff, got = gain > 0 ? 1 : 0, e = expectGiven === undefined || expectGiven === null ? this.lastGot : (expectGiven ? 1 : 0);
    this.lastGot = got;
    // frustration: what has built up in the search so far (before this window eases it), then this window's addition or relief
    const fBefore = a.frus;
    if (p.frustration) a.frus = got ? a.frus * p.fRelief : Math.min(1, a.frus + p.fSearch * h + (e ? p.fJump : 0));
    const f = a.frus;
    let P = got ? (e ? 0.3 + 0.4 * h : 0.5 + 0.5 * h) : (e ? -(0.4 + 0.4 * h) : -0.35 * h);
    P -= p.fPain * f;
    if (p.ambient) P += p.ambientGain * clamp(num0(ambient) / 2, -1, 1);   // z of the room's brightness, from -3 to 3
    const rpe = got - e, surprise = Math.abs(rpe);
    let A = -0.3 + 0.9 * surprise + 0.4 * h + p.fDrive * f;
    if (got || e) a.acc += 0.05 * ((got === e ? 1 : 0) - a.acc);
    let D = 2 * a.acc - 1 - 0.5 * h - 0.3 * f;
    const rec = this.recallTotal - this.rt; this.rt = this.recallTotal;
    if (rec > 0 && p.entropyRecall) { const rum = this.rumination(); P += p.joyGain * h * (1 - rum) - 0.2 * Math.max(0, rum - 0.6); }
    if (p.curiosity) P += p.curGain * num0(progressP);
    P = clamp(P, -1, 1); A = clamp(A, -1, 1); D = clamp(D, -1, 1);
    const pRaw = P;
    if (p.hedonic) { P = clamp(P - p.hedGain * a.base, -1, 1); a.base += p.hedTau * (pRaw - a.base); }
    a.buff *= p.buffDecay; let ecstasy = 0;
    if (p.buff && got && !e && h >= 0.3) { ecstasy = 0.6 * h + p.fEcstasy * fBefore; a.buff = Math.min(1, a.buff + ecstasy); }
    const k = this.dynamics.p.mood, m = a.mood; m.P += k * (P - m.P); m.A += k * (A - m.A); m.D += k * (D - m.D);
    const r3 = (x) => Math.round(x * 1000) / 1000;
    return { P: r3(P), P_raw: r3(pRaw), A: r3(A), D: r3(D), mood: { P: r3(m.P), A: r3(m.A), D: r3(m.D) }, expect: e, rpe, ecstasy };
  }

  // One moment. features: array in 0..1 (length featureDim). place: { name, facts: [string] } (facts she can be told here).
  // opts.expect: whether she expected to be fed this moment (1 or 0); when it is not given she expects what she was given a moment ago
  perceive(features, place = {}, t = this.t + 10, opts = {}) {
    this.t = t; this.count++;
    const p = this.p;
    let gain = 0, fresh = [];
    if (place.clear) this.placeVec = new Float64Array(this.kd); // nowhere she has been told about
    if (place.name && place.facts) {
      const r = this.knowledge.add(place.name, place.facts, t); gain = r.gain; fresh = r.fresh;
      const all = this.knowledge.byPlace.get(place.name) || [];
      if (all.length) { const v = new Float64Array(this.kd); for (const it of all) for (let i = 0; i < this.kd; i++) v[i] += it.vec[i]; let n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1; for (let i = 0; i < this.kd; i++) v[i] /= n; this.placeVec = v; }
    }
    const predErr = this.predictor.observe(features);
    const x = [...features, ...Array.from(this.placeVec, (v) => v * this.factWeight)];
    // how hot is the concept this moment resembles? a thing met again and again teaches less
    for (const n of this.gng.nodes) n.heat *= p.heatDecay;
    const near = this.gng.nearest(x);
    const hab = 1 / (1 + p.habit * (near ? near.node.heat : 0));
    const l = this.gng.learn(x, hab);
    if (l.inserted) { const nn = this.gng.node(l.inserted); if (nn) nn.lastHit = this.count; }
    this.recent.push(x); if (this.recent.length > 300) this.recent.shift();
    // the winner is strengthened: more when the meetings are spaced, less when they are massed; it keeps an emotional weight
    const w = this.gng.node(l.winner);
    if (w) {
      // the gap is measured on the mind's own clock; it can never be negative (that once made strength explode)
      const gap = Math.max(0, this.count - (w.lastHit ?? this.count - 1000)), spacing = clamp(1 - Math.exp(-gap / p.spacingG), 0, 1);
      w.S = clamp(w.S + p.gainS * (1 + p.buffGain * this.aff.buff) * (1 - w.S) * (0.2 + 0.8 * spacing) * hab, 0, 1);
      w.reinf = Math.min(REINF_MAX, w.reinf + spacing); w.heat = Math.min(50, w.heat + 1); w.lastHit = this.count;
      w.tag = 0.9 * w.tag + 0.1 * (Math.abs(this.state.P) + Math.abs(this.state.A));
    }
    const forgot = this.forget(l.winner);
    this.gng.layout(2);
    // surprise: the prediction miss and the distance from anything she already has a concept for
    const err = predErr === null ? this.err : Math.sqrt((predErr * predErr + l.quant * l.quant) / 2);
    this.err = err;
    const dyn = this.dynamics.update(err, gain);
    // what she felt about being fed: judged against the hunger she had when it happened, before it was eased
    const af = p.foodAffect ? this.appraise(gain, opts.expect, this.hungerNow(), opts.ambient, dyn.P) : null;
    // energy: facts bring it (and, in the first mind, learning progress), living spends it; hunger is not having enough
    this.energy = clamp(this.energy + p.eFact * gain + (p.foodAffect ? 0 : p.eProg * Math.max(0, dyn.progress)) - p.eBase, 0, 1);
    const old = { P_old: dyn.P, A_old: dyn.A, D_old: dyn.D, mood_old: dyn.mood };
    this.state = { ...dyn, ...(af ? { P: af.P, A: af.A, D: af.D, mood: af.mood } : {}), ...old, hunger: Math.round(clamp(1 - this.energy / p.eHungry, 0, 1) * 1000) / 1000, intakeHunger: dyn.hunger };
    const phi = -(this.hungerNow() + this.aff.frus), reward = p.rewardScale * (phi - this.aff.phi); this.aff.phi = phi;
    return { ...this.state, energy: Math.round(this.energy * 1000) / 1000, predErr, quant: l.quant, inserted: l.inserted, winner: l.winner, gain, fresh, forgot, nodes: this.gng.nodes.length, edges: this.gng.edges.size, known: this.knowledge.total(),
      expect: af ? af.expect : null, P_raw: af ? af.P_raw : this.state.P, rpe: af ? af.rpe : 0, buff: Math.round(this.aff.buff * 1000) / 1000, ecstasy: af ? af.ecstasy : 0, frus: Math.round(this.aff.frus * 1000) / 1000, reward: Math.round(reward * 10000) / 10000 };
  }

  // time weakens every concept, more slowly the more it has been reinforced; the weakest fall away
  forget(keepId = null) {
    const p = this.p, gone = [], rate = 1 + (p.entropyRecall ? p.entropyForget * this.hungerNow() : 0);   // scattered, hungry recalling wears memories faster
    for (const n of this.gng.nodes) { const slow = p.arousalMemory ? 1 + p.tagSlow * Math.min(1, Math.max(0, n.tag)) : 1;   // what was felt strongly lasts longer
      n.S = clamp(n.S * Math.exp(-rate / (Math.max(1, p.tau0 * (1 + p.reinfGain * Math.max(0, n.reinf))) * slow)), 0, 1); if (n.S < p.pruneBelow && n.id !== keepId) gone.push(n.id); }
    if (this.gng.nodes.length - gone.length < 3) return 0;
    for (const id of gone) this.gng.remove(id);
    this.forgotTotal += gone.length;
    return gone.length;
  }

  // Attention recall: match a cue against all concepts, choose k by softmax, strengthen and rebuild what is chosen.
  recall(cue, { k = 3, random = Math.random } = {}) {
    const p = this.p;
    if (this.energy < p.eMin && !p.entropyRecall) return { items: [], tired: true };   // in the first mind she cannot recall when empty; now she can, and it is wild
    const nodes = this.gng.nodes; if (!nodes.length) return { items: [], tired: false };
    const ent = p.entropyRecall ? this.hungerNow() : 0, temp = p.recallTemp * (1 + p.recallSpread * ent);
    const q = ent > 0 ? cue.map((v) => v + (random() - 0.5) * p.recallNoise * ent) : cue;   // the cue is muddled
    const scored = nodes.map((n) => {
      const sim = 1 / (1 + Math.sqrt(d2(n.w, q)) * 4);
      const rescue = 1 + Math.max(0, 0.5 - n.S);               // what is fading is easier to catch
      return { n, score: sim * sim * (0.5 + n.tag) * (0.5 + Math.min(1, n.heat / 3)) * rescue };
    }).sort((a, b) => b.score - a.score).slice(0, p.recallTop);
    const mx = scored[0].score || 1;
    const w = scored.map((s) => Math.exp((s.score / mx - 1) / temp));
    const items = [];
    for (let i = 0; i < Math.min(k, scored.length); i++) {
      let tot = w.reduce((a, b) => a + b, 0), r = random() * tot, j = 0;
      for (; j < w.length - 1; j++) { r -= w[j]; if (r <= 0) break; }
      const n = scored[j].n; w[j] = 0;
      n.S = clamp(n.S + p.recallGain * (1 + p.buffGain * this.aff.buff) * (1 - n.S), 0, 1); n.reinf = Math.min(REINF_MAX, n.reinf + 0.5); n.heat = Math.min(50, n.heat + 0.5); n.recalls++;
      for (let q = 0; q < n.w.length; q++) n.w[q] += p.reconsolidate * (cue[q] - n.w[q]);   // rebuilt towards the present
      items.push({ id: n.id, score: scored[j].score, S: n.S });
      this.recallLog.push(n.id); this.recallTotal++;
    }
    if (this.recallLog.length > 100) this.recallLog.splice(0, this.recallLog.length - 100);
    this.energy = clamp(this.energy - p.eRecall * items.length * (1 - ent), 0, 1);   // the hungrier, the cheaper: a last flash of memory must not be what finishes her off
    return { items, tired: false };
  }

  // rumination: how much of the recent recalling went to the same few concepts (0 = spread out, 1 = the same three)
  rumination() {
    const log = this.recallLog.slice(-50); if (log.length < 10) return 0;
    const c = new Map(); for (const id of log) c.set(id, (c.get(id) || 0) + 1);
    const top = [...c.values()].sort((a, b) => b - a).slice(0, 3).reduce((a, b) => a + b, 0);
    return Math.round((top / log.length) * 1000) / 1000;
  }

  // Dreaming is recall with a purpose: she recalls from what she is thinking of, imagines between each recalled concept and
  // one it is linked to, and learns a little from what she made up (replay).
  dream(n = 3, random = Math.random) {
    const cue = this.recent.length ? this.recent[this.recent.length - 1] : new Array(this.fd + this.kd).fill(0);
    const rec = this.recall(cue, { k: n, random });
    const out = [];
    for (const it of rec.items) {
      const im = this.gng.imagineFrom(it.id, random); if (!im) continue;
      const lr = this.gng.learn(im.vec, 0.3);
      if (lr.inserted) { const nn = this.gng.node(lr.inserted); if (nn) nn.lastHit = this.count; }
      const near = this.gng.nearest(im.vec);
      out.push({ ...im, nearest: near ? near.node.id : null, recalled: it.id });
    }
    out.tired = rec.tired;
    return out;
  }

  stats() {
    const ns = this.gng.nodes, m = (f) => (ns.length ? ns.reduce((s, n) => s + f(n), 0) / ns.length : 0);
    return { nodes: ns.length, meanS: Math.round(m((n) => n.S) * 1000) / 1000, meanHeat: Math.round(m((n) => n.heat) * 100) / 100, recalls: this.recallTotal, forgot: this.forgotTotal, rumination: this.rumination(), energy: Math.round(this.energy * 1000) / 1000 };
  }

  // save and load: everything that makes her who she is now (the knowledge keeps its text; its vectors are rebuilt)
  toJSON() {
    const g = this.gng;
    return {
      v: 1, fd: this.fd, kd: this.kd, factWeight: this.factWeight, seed: this.seed, t: this.t, count: this.count, energy: this.energy, err: this.err, state: this.state,
      recallLog: this.recallLog, recallTotal: this.recallTotal, forgotTotal: this.forgotTotal, aff: this.aff, lastGot: this.lastGot, rt: this.rt, placeVec: Array.from(this.placeVec),
      predictor: { dim: this.predictor.dim, mu: this.predictor.mu, W: this.predictor.W.map((r) => Array.from(r)), last: this.predictor.last ? Array.from(this.predictor.last) : null },
      gng: { dim: g.dim, o: g.o, count: g.count, nextId: g.nextId, nodes: g.nodes.map((n) => ({ ...n, w: Array.from(n.w), f: undefined })), edges: [...g.edges.values()] },
      knowledge: this.knowledge.items.map((i) => ({ id: i.id, place: i.place, text: i.text, t: i.t, source: i.source })),
      dynamics: { fast: this.dynamics.fast, slow: this.dynamics.slow, mean: this.dynamics.mean, var: this.dynamics.var, gain: this.dynamics.gain, n: this.dynamics.n, m: this.dynamics.m },
    };
  }

  static fromJSON(j, opts = {}) {
    const m = new Mind({ featureDim: j.fd, factDim: j.kd, factWeight: j.factWeight, seed: j.seed, ...opts });
    m.t = j.t; m.count = j.count; m.energy = j.energy; m.err = j.err; m.state = j.state; m.recallLog = j.recallLog || []; m.recallTotal = j.recallTotal || 0; m.forgotTotal = j.forgotTotal || 0;
    if (j.aff) { m.aff = { mood: { ...j.aff.mood }, acc: j.aff.acc, buff: j.aff.buff, frus: Number.isFinite(j.aff.frus) ? j.aff.frus : 0, base: Number.isFinite(j.aff.base) ? j.aff.base : 0, phi: Number.isFinite(j.aff.phi) ? j.aff.phi : -clamp(1 - j.energy / m.p.eHungry, 0, 1) }; m.lastGot = j.lastGot || 0; m.rt = j.rt || 0; }
    m.placeVec = Float64Array.from(j.placeVec);
    m.predictor.W = j.predictor.W.map((r) => Float64Array.from(r)); m.predictor.last = j.predictor.last ? Float64Array.from(j.predictor.last) : null;
    const g = m.gng; g.o = j.gng.o; g.count = j.gng.count; g.nextId = j.gng.nextId; g.random = rng((j.seed ?? 1) + j.gng.count);
    // an old save may hold values from before the clock fix: bring every concept back into range
    const fin = (v, d) => (Number.isFinite(v) ? v : d);
    g.nodes = j.gng.nodes.map((n) => ({ ...n, w: Float64Array.from(n.w), v: n.v || { x: 0, y: 0 }, S: clamp(fin(n.S, 0.5), 0, 1), reinf: Math.max(0, Math.min(50, fin(n.reinf, 0))), heat: Math.max(0, Math.min(50, fin(n.heat, 0))), tag: clamp(fin(n.tag, 0), 0, 2), lastHit: j.count }));
    g.edges = new Map(j.gng.edges.map((e) => [GNG.key(e.a, e.b), e]));
    for (const it of j.knowledge) { m.knowledge.seen.add(dedupeKey(it.text)); const item = { ...it, vec: hashVector(it.text) }; m.knowledge.items.push(item); if (!m.knowledge.byPlace.has(it.place)) m.knowledge.byPlace.set(it.place, []); m.knowledge.byPlace.get(it.place).push(item); }
    Object.assign(m.dynamics, j.dynamics);
    return m;
  }
}
