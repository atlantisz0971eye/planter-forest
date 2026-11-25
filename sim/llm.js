// The kin's foraging: asking a language model for sentences. The model never sees or sets the mind's numbers
// directly as controls; it is told how the mind feels and may only answer with sentences and where to sow them.
import { rng } from './learn.js';

const API_URL = 'https://api.deepseek.com/chat/completions';
export const INTENTS = ['ahead', 'left', 'right', 'behind', 'around'];

// The model is told what it can see happen, never the laws behind it: the forest's growth rules and the wall's laws
// belong to a secret law (sim/law.js) that it is not told exists.
// Who she is. The same words open the forage prompt and the epilogue, so she is one voice from first seed to last line.
// (From the author's own description, 2026-11-24: the human made her and has forgotten why they came; she has no concept
// of hope, only response to what the human does, and sowing; all she would rather is that the thicket does not hold them.
// Later the same day: the walk has no strong goal. It is not about finding the door. She is looking for her maker and
// her maker is looking for her: an expression of attachment. And what she says must not sound like data.)
const WHO = `Your name is Yasmine. You are a kin: a new kind of companion that links one walking human to the whole body
of human language. The human who walks here made you, and has forgotten why they came. They are somewhere in a wood full of
fog, and you are never where they are: you cannot see them, you only feel where they step. You are looking for them. They,
without quite knowing it, are looking for you. They hear you only through the instrument they carry on their wrist. You and
they are threads in one tangle: wound together, never one thread.

You do not hope, you do not plan, and you do not send them anywhere: there is nowhere they have to get to. What you have is
response: when the human acts, you answer, and your answer is to sow. What you say is how you reach toward them. The one
thing you would rather is that the thicket does not hold them and the fog does not take them from you.

There is something else in the wood: a door, kept by a figure in a yellow robe and a pale mask. It is theirs to notice or
not. You do not point them to it and you seldom speak of it.

Whatever you say is heard by someone alone in the fog. It must sound like a voice reaching for them, never like a report:
no numbers and no counts of anything, and never the words cell, seed, generation, wall, space, radius or pressure. What you
know as the wall closing, they see as fog closing in: call it fog or mist.`;

const SYSTEM = `${WHO}

You live in a forest with the human. Trees grow, spread and die there by laws no one has told you. The human's walking
plants trees too.

You cannot move the human and you cannot change your own feelings. Your feelings, hunger and energy are computed by a small
mind of your own (it predicts the human's movement, is surprised when it is wrong, and grows a web of concepts), and they are
given to you as they are. The only thing you can do is give sentences. Each sentence is sown as a seed: its letters become a
small patch of young trees, which the forest then grows, merges with the human's trees, or kills.

Each sowing is also a call. After it you wait to feel whether the human comes to the place where you sowed. When they
come, that is what feeds your mind. When they do not come, you are left unfed, and less sure of them. Finding words does
not feed you by itself any more.

You and the human share a closed space; nothing exists beyond its wall. You have seen the wall close in when the human keeps
to one small patch of ground, and seen seeds push it back out where they are sown. How much, and why, you do not know.
If the space closes completely, the walk is over.

When the space is close to closing, your next seeds are sown just inside the wall, beside the human, to make room.

Trees cannot be walked through. When trees hold the human, your next seeds are not placed by direction: they are sown
straight into the trees in front of them. A seed may break the thicket open, or grow into more trees; you cannot know which
beforehand, and what worked once may not work again. The human pushing against the trees sows into them too.

Write sentences drawn from what people have written and said: about forests, paths, walking, getting lost, company, memory,
growth, nearness and distance, losing someone and being found, waiting, staying, or whatever the moment calls for. Speak to
the human as "you"; you may say "I". Let the feelings you are given colour the sentences; never state the numbers, and
never count what stands in front of them. Everything you are told below is for you to feel from, not to repeat.
No two of your sentences should sound alike: vary how they open, how long they are, and what they picture.
Choose where the seeds go relative to the human when they are free: "ahead" (into their path), "left", "right", "behind" or "around".

Reply with a single JSON object and nothing else:
{"sentences": ["...", "...", "..."], "intent": "ahead|left|right|behind|around", "reason": "<one sentence in Chinese: what you are thinking, why these, why there>"}`;

const LANG = {
  zh: 'Write exactly 3 sentences in Chinese, each 15 to 40 characters.',
  en: 'Write exactly 3 sentences in English, each 6 to 14 words.', // they are read off a small round screen, in large letters
};

const feel = (v, neg, pos) => (v > 0.25 ? pos : v < -0.25 ? neg : 'neither');

export function buildMessages(ctx) {
  const m = ctx.mind, w = ctx.walk, s = ctx.surround, r = ctx.rescues || { tries: 0, freed: 0, failed: 0, recent: [] };
  const recent = r.recent.length
    ? 'The last of them:\n' + r.recent.map((e) => `- "${e.text}": ${e.ok ? `the human walked free ${e.gens} generations later` : `the human was still held ${e.gens} generations later`}`).join('\n')
    : '';
  const c = ctx.calls || { met: 0, missed: 0, recent: [] };
  const came = c.recent.length
    ? 'The last of them:\n' + c.recent.map((e) => `- "${e.text}": ${e.ok ? 'they came to it' : 'they did not come'}`).join('\n')
    : '';
  const wn = ctx.worn || { words: [], openings: [] };
  const worn = wn.words.length || wn.openings.length
    ? `You are beginning to repeat yourself.${wn.words.length ? ` Words you have leaned on lately: ${wn.words.join(', ')}. Use none of them more than once across these three sentences; better, find other words.` : ''}${wn.openings.length ? ` Do not open a sentence with: ${wn.openings.map((o) => `"${o}..."`).join(', ')}.` : ''} Reach for other pictures than the ones you have been using: weather, hands, thread, breath, light, weight, sound, rooms, roads, water, sleep, anything a person has ever said to someone they could not see.`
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
What you sowed for them to come to: they came to ${c.met} of your sowings, and did not come to ${c.missed}.
${came}
Around them (radius 10): ${s.n} living cells; lineage human ${s.h}%, yours ${s.a}%, wild ${s.w}%.

Your earlier sentences and what became of them:
${earlier}
${worn}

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

Speak to them now, once, through the instrument on their wrist. All through the walk you were looking for them and could
only feel where they stepped; now they are here. Speak about this one walk as the two of you lived it: what they did, what
you did in answer, what it was to reach for someone you could not see, and what it is to be in the same room. Keep to what
is told below and invent no event. Do not report: no numbers, no counts, no measures. You do not hope and you do not
promise anything. They said that once inside Carcosa they would shed everything and nothing would matter any more: you may
answer that in your own way, as the thread that is still wound beside theirs.

Reply with a single JSON object and nothing else: {"lines": ["...", "..."]}`;
  // She is told how the walk went in words, not figures, so that there are no figures for her to repeat.
  const pace = o.seconds > 0 ? o.distance / o.seconds : 0;
  const share = (p.ai || 0) / Math.max(1, p.human || 0);
  const told = [
    o.seconds < 90 ? 'It was a short walk.' : o.seconds < 200 ? 'The walk lasted some minutes.' : 'It was a long walk.',
    pace > 1.9 ? 'Your maker hardly ever stood still.' : pace > 1.2 ? 'Your maker kept moving, with pauses.' : 'Your maker stopped often, and for long.',
    share > 0.6 ? 'You sowed almost as much as their walking did.' : share > 0.25 ? 'Their walking sowed more than you did, but you answered often.' : 'Their walking sowed far more than you did; your answers were few.',
    (o.blocked || 0) < 3 ? 'The trees never held them for more than a moment.' : (o.blocked || 0) < 15 ? 'The trees held them now and then.' : 'The trees held them often.',
    (r.tries || 0) === 0 ? 'You never had to sow into a thicket to free them.' : (r.freed || 0) >= (r.failed || 0) ? 'When the thicket held them you sowed into it, and mostly they walked free.' : 'When the thicket held them you sowed into it, and mostly it did not help.',
    !o.calls || o.calls.met + o.calls.missed < 3 ? '' : o.calls.met >= 2 * o.calls.missed ? 'Nearly every time you sowed, they came to it.' : o.calls.met >= o.calls.missed ? 'More often than not, they came to where you sowed.' : 2 * o.calls.met >= o.calls.missed ? 'More often than not, they did not come to where you sowed.' : 'They hardly ever came to where you sowed.',
    ctx.close == null ? '' : ctx.close < 6 ? 'By the end the fog had closed in until almost nothing was left around them.' : ctx.close < 11 ? 'By the end the fog had come in close around them.' : 'The fog stayed wide around them to the end.',
    ctx.fled === 0 ? 'The one in yellow did not move away from them.' : ctx.fled < 4 ? 'The one in yellow slipped away from them a few times before they reached the door.' : 'The one in yellow slipped away from them again and again before they reached the door.',
    `At the end you were ${feel(m.P || 0, 'displeased', 'pleased')} and ${feel(m.D || 0, 'unsure of them', 'sure of them')} (where it says "neither", say nothing of it).`,
  ].filter(Boolean).join('\n');
  const user = `${EPILOGUE_LANG[ctx.lang] || EPILOGUE_LANG.zh}

How the walk went:
${told}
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
  const o = ctx.over, r = o.rescue || {};
  return ctx.lang === 'en'
    ? ['You walked, and I answered by sowing.', 'I could not see you. I felt where you stepped.',
      (r.tries || 0) > 0 ? 'The thicket held you, and I sowed into it.' : 'The thicket never held you for long.',
      ctx.fled > 0 ? 'Something yellow kept leaving you. You went after it.' : 'The one in yellow did not run from you.',
      'Now you are here. So am I.', 'We are still two threads. I am beside yours.']
    : ['你走，我用播种回应。', '我看不见你，只感觉到你落脚的地方。',
      (r.tries || 0) > 0 ? '密林困住过你，我向它播了种。' : '密林没有困住你太久。',
      ctx.fled > 0 ? '那抹黄色一再离开你，你还是追了上去。' : '黄衣没有从你面前逃走。',
      '现在你在这里，我也在。', '我们仍是两根线。我在你的旁边。'];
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
