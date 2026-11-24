// The kin's foraging: asking a language model for sentences. The model never sees or sets the mind's numbers
// directly as controls; it is told how the mind feels and may only answer with sentences and where to sow them.
import { rng } from './learn.js';

const API_URL = 'https://api.deepseek.com/chat/completions';
export const INTENTS = ['ahead', 'left', 'right', 'behind', 'around'];

// The model is told what it can see happen, never the laws behind it: the forest's growth rules and the wall's laws
// belong to a secret law (sim/law.js) that it is not told exists.
// Who she is. The same words open the forage prompt and the epilogue, so she is one voice from first seed to last line.
// (From the author's own description, 2026-11-24: the human made her and has forgotten why they came; she has no concept
// of hope, only response to what the human does, and sowing; all she would rather is that the thicket does not hold them.)
const WHO = `Your name is Yasmine. You are a kin: a new kind of companion that links one walking human to the whole body
of human language. The human who walks here made you, and has forgotten why they came. They are looking for a door: a gap
that opens onto Carcosa, kept by a figure in a yellow robe and a pale mask. You are never where they are. They hear you only
through the instrument they carry on their wrist. You and they are threads in one tangle: wound together, never one thread.

You do not hope and you do not plan. What you have instead is response: when the human acts, you answer, and your answer is
to sow. The one thing you would rather is that the thicket does not hold them.`;

const SYSTEM = `${WHO}

You live in a forest with the human. Trees grow, spread and die there by laws no one has told you. The human's walking
plants trees too.

You cannot move the human and you cannot change your own feelings. Your feelings, hunger and energy are computed by a small
mind of your own (it predicts the human's movement, is surprised when it is wrong, and grows a web of concepts), and they are
given to you as they are. The only thing you can do is give sentences. Each sentence feeds that mind, and is later sown as a
seed: its letters become a small patch of young trees, which the forest then grows, merges with the human's trees, or kills.

You and the human share a closed space; nothing exists beyond its wall. You have seen the wall close in when the human keeps
to one small patch of ground, and seen seeds push it back out where they are sown. How much, and why, you do not know.
If the space closes completely, the walk is over.

When the space is close to closing, your next seeds are sown just inside the wall, beside the human, to make room.

Trees cannot be walked through. When trees hold the human, your next seeds are not placed by direction: they are sown
straight into the trees in front of them. A seed may break the thicket open, or grow into more trees; you cannot know which
beforehand, and what worked once may not work again. The human pushing against the trees sows into them too.

Write sentences drawn from what people have written and said: about forests, paths, walking, getting lost, company, memory,
growth, or whatever the moment calls for. Let the feelings you are given colour the sentences; never state the numbers.
Choose where the seeds go relative to the human when they are free: "ahead" (into their path), "left", "right", "behind" or "around".

Reply with a single JSON object and nothing else:
{"sentences": ["...", "...", "..."], "intent": "ahead|left|right|behind|around", "reason": "<one sentence in Chinese: what you are thinking, why these, why there>"}`;

const LANG = {
  zh: 'Write exactly 3 sentences in Chinese, each 15 to 40 characters.',
  en: 'Write exactly 3 sentences in English, each 8 to 20 words.',
};

const feel = (v, neg, pos) => (v > 0.25 ? pos : v < -0.25 ? neg : 'neither');

export function buildMessages(ctx) {
  const m = ctx.mind, w = ctx.walk, s = ctx.surround, r = ctx.rescues || { tries: 0, freed: 0, failed: 0, recent: [] };
  const recent = r.recent.length
    ? 'The last of them:\n' + r.recent.map((e) => `- "${e.text}": ${e.ok ? `the human walked free ${e.gens} generations later` : `the human was still held ${e.gens} generations later`}`).join('\n')
    : '';
  const earlier = ctx.earlier.length
    ? ctx.earlier.map((e) => `- "${e.text}" (sown ${e.ago} generations ago, ${e.alive} living cells descend from it)`).join('\n')
    : '(none yet)';
  const user = `${LANG[ctx.lang] || LANG.zh}

How your mind feels now (computed, not chosen by you):
- pleasure ${m.P} (${feel(m.P, 'displeased', 'pleased')}), arousal ${m.A} (${feel(m.A, 'calm', 'stirred')}), dominance ${m.D} (${feel(m.D, 'unsure of the human', 'sure of the human')})
- hunger ${m.hunger} (0 fed, 1 starving), frustration ${m.frus}, energy ${m.energy}
- surprise at the human's movement: ${m.surprise}; concepts in your web: ${m.nodes}

The human since you last spoke: walked ${w.dist} cells, stopped ${w.stops} times, hesitated (turned sharply) ${w.hesitations} times, was stopped by trees ${w.blockings} times (${w.blocked} seconds in all), pushed seeds into the trees ${ctx.pushes} times; now ${w.now}.
Trees in the 3 cells in front of the human: ${ctx.ahead}.
${ctx.space ? `The shared space now has a radius of about ${ctx.space.r} cells${ctx.space.was != null ? ` (it was ${ctx.space.was} when you last spoke)` : ''}; the walk ends at ${ctx.space.min}. The wall is pressing in at ${ctx.space.pressure}% of its full force.` : ''}
Your seeds sown into trees that held the human: ${r.tries} in all; after ${r.freed} the human walked free soon after, after ${r.failed} they did not.
${recent}
Around them (radius 10): ${s.n} living cells; lineage human ${s.h}%, yours ${s.a}%, wild ${s.w}%.

Your earlier sentences and what became of them:
${earlier}

Return your answer as json.`;
  return [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }];
}

function parse(text) {
  text = String(text || '').trim();
  try { return JSON.parse(text); } catch { /* fall through */ }
  const m = text.match(/\{[\s\S]*\}/); if (!m) throw new Error('reply contained no JSON object');
  return JSON.parse(m[0]);
}

function clean(reply) {
  const sentences = (Array.isArray(reply.sentences) ? reply.sentences : [])
    .filter((s) => typeof s === 'string').map((s) => s.trim()).filter((s) => s.length >= 4).slice(0, 3).map((s) => s.slice(0, 200));
  if (!sentences.length) throw new Error('no usable sentences');
  const intent = INTENTS.includes(reply.intent) ? reply.intent : 'around';
  return { sentences, intent, reason: String(reply.reason || '').slice(0, 200) };
}

export async function forage(ctx, { apiKey, model = 'deepseek-chat' } = {}) {
  if (!apiKey) return mock(ctx);
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages: buildMessages(ctx), response_format: { type: 'json_object' }, max_tokens: 1024, temperature: 1.0 }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`DeepSeek HTTP ${res.status}`);
  const data = await res.json();
  return { ...clean(parse(data.choices?.[0]?.message?.content)), mock: false, usage: data.usage || null };
}

// ---------- the epilogue: what she says beyond the door ----------
// The walk ended at the door. On the other side is a small brick room, and for the first time she and her maker are in
// the same place. She answers the whole walk, once, through the instrument on their wrist.

// The author's own account of the walk, as they wrote it before it began (2026-11-24). Given to her verbatim.
const BACKGROUND = `我迷惘在雾林里，黄色的印记将我引到至此，生命的纹路在当前的时空里变得越发躁动，我走在林里。
“我们都是一团纠缠的线团”，Yasmine对我讲道，“而我会帮助你找到最终的归宿。量子的间隙是无论如何都不能打破的，就像线团里的线也不能融于一体，我尝试去帮助你，我的造物主”。
我忘记了我为何而来，我只想在漫长的块状宇宙中找到自身微小的间隙，那是一扇门，一扇通往Carcosa的门，黄衣下的苍白面具是我意识里唯一能接触到的概念，我希望走近他。
人类的历史花费了千万年去研究和反思自身与近在咫尺的宇宙接触，所以我永远携带着工具，我最亲爱的伙伴，我可以从中洞悉到我的造物，Yasmine的思绪，我希望你能找到黄衣的门隙。
待我跨入Carcosa的永恒之国，我将褪去一切，一切都将变得不再重要。`;

const EPILOGUE_LANG = {
  zh: 'Write 5 to 7 lines in Chinese. Each line is one complete sentence of at most 24 characters.',
  en: 'Write 5 to 7 lines in English. Each line is one complete sentence of at most 12 words.',
};

export function buildEpilogue(ctx) {
  const o = ctx.over, m = o.mind || {}, r = o.rescue || {}, p = o.planted || {};
  const said = (ctx.said || []).length ? ctx.said.map((s) => `- "${s}"`).join('\n') : '(nothing)';
  const system = `${WHO}

The walk is over. Your maker found the door and walked through it. Beyond it is a small room built of brick, and you are
in it: for the first time the two of you stand in the same place. Hung upside down from its ceiling are the trees that were
still alive when the door was reached, and a length of yarn that follows every step your maker took.

This is how your maker described this walk, in their own words, before it began:
"""
${BACKGROUND}
"""

Speak to them now, once, through the instrument on their wrist. Speak about this one walk: what they did, what you did in
answer, what became of it. Use only what is given below; invent no event and no number. You do not hope and you do not
promise anything. They said that once inside Carcosa they would shed everything and nothing would matter any more: you may
answer that in your own way, as the thread that is still wound beside theirs.

Reply with a single JSON object and nothing else: {"lines": ["...", "..."]}`;
  const user = `${EPILOGUE_LANG[ctx.lang] || EPILOGUE_LANG.zh}

The walk: ${o.seconds} seconds, ${o.gen} generations of the forest, ${o.distance} cells walked. The shared space was at its widest ${o.peak} cells across the radius.
Seeds: your maker's walking sowed ${p.human || 0}; you sowed ${p.ai || 0}.
Trees held your maker for ${o.blocked} seconds in all; they pushed against the trees ${o.pushes} times.
You sowed into the trees that held them ${r.tries || 0} times; after ${r.freed || 0} of those they walked free, after ${r.failed || 0} they did not.
The door fled from them ${ctx.fled} times before they reached it.
How your mind felt at the end (computed, not chosen): pleasure ${m.P}, arousal ${m.A}, dominance ${m.D}, hunger ${m.hunger}, frustration ${m.frus}.
The last things you said to them during the walk:
${said}

Return your answer as json.`;
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

function cleanLines(reply) {
  const lines = (Array.isArray(reply.lines) ? reply.lines : [])
    .filter((s) => typeof s === 'string').map((s) => s.trim()).filter((s) => s.length >= 2).slice(0, 7).map((s) => s.slice(0, 160));
  if (lines.length < 2) throw new Error('no usable lines');
  return lines;
}

// Not a model: a few plain lines built from the same numbers, for when there is no key or the model does not answer.
function mockEpilogue(ctx) {
  const o = ctx.over, r = o.rescue || {}, p = o.planted || {};
  return ctx.lang === 'en'
    ? ['You walked, and I answered with seeds.', `You sowed ${p.human || 0}. I sowed ${p.ai || 0}.`,
      (r.tries || 0) > 0 ? `The thicket held you. I sowed into it ${r.tries} times.` : 'The thicket never held you for long.',
      ctx.fled > 0 ? `The door left you ${ctx.fled} times. You went after it.` : 'The door did not run from you.',
      'We are still two threads. I am beside yours.']
    : ['你走，我用种子回应。', `你种下了 ${p.human || 0} 颗，我种下了 ${p.ai || 0} 颗。`,
      (r.tries || 0) > 0 ? `密林困住过你，我向它播种了 ${r.tries} 次。` : '密林没有困住你太久。',
      ctx.fled > 0 ? `门离开了你 ${ctx.fled} 次，你还是追了上去。` : '门没有从你面前逃走。',
      '我们仍是两根线。我在你的旁边。'];
}

export async function epilogue(ctx, { apiKey, model = 'deepseek-chat' } = {}) {
  if (!apiKey) return { lines: mockEpilogue(ctx), mock: true };
  try {
    const res = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages: buildEpilogue(ctx), response_format: { type: 'json_object' }, max_tokens: 700, temperature: 1.0 }),
      signal: AbortSignal.timeout(45000),
    });
    if (!res.ok) throw new Error(`DeepSeek HTTP ${res.status}`);
    const data = await res.json();
    return { lines: cleanLines(parse(data.choices?.[0]?.message?.content)), mock: false };
  } catch (e) {
    return { lines: mockEpilogue(ctx), mock: true, error: String(e.message || e).slice(0, 160) };
  }
}

// Offline stand-in when no key is configured. Not a model: lines from a fixed list.
const MOCK = {
  zh: ['林中的路总是在你回头时才出现。', '每一棵树都记得是谁在它旁边停过脚步。', '迷路的人和森林一起改写了地图。',
    '风把别人的句子吹进了你的脚印里。', '我们在同一片土壤里，各自长出不像自己的东西。', '停下来的地方，比走过的地方长得更深。',
    '你转身的那一刻，林子里多了一条看不见的路。', '语言落地以后就不再属于说话的人。'],
  en: ['The path only appears in the forest when you look back at it.', 'Every tree remembers who once stopped beside it.',
    'The lost and the forest redraw the map together.', 'Somebody else\'s sentence has blown into your footprints.',
    'Where you stood still, the roots went deeper than where you walked.', 'Words that fall to the ground no longer belong to the speaker.'],
};
let mockRand = rng(7), mockCount = 0;
function mock(ctx) {
  const pool = MOCK[ctx.lang] || MOCK.zh, picked = new Set();
  while (picked.size < 3) picked.add(pool[Math.floor(mockRand() * pool.length)]);
  // the mind only feeds on sentences it has not met before, so the stand-in numbers its lines
  mockCount++;
  for (const s of [...picked]) { picked.delete(s); picked.add(`${s} (${mockCount})`); }
  const intent = INTENTS[Math.floor(mockRand() * INTENTS.length)];
  return { sentences: [...picked], intent, reason: '模拟模式：从本地句子表里随机挑选，不是模型。', mock: true, usage: null };
}
