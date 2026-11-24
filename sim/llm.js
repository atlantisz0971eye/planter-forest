// The kin's foraging: asking a language model for sentences. The model never sees or sets the mind's numbers
// directly as controls; it is told how the mind feels and may only answer with sentences and where to sow them.
import { rng } from './learn.js';

const API_URL = 'https://api.deepseek.com/chat/completions';
export const INTENTS = ['ahead', 'left', 'right', 'behind', 'around'];

// The model is told what it can see happen, never the laws behind it: the forest's growth rules and the wall's laws
// belong to a secret law (sim/law.js) that it is not told exists.
const SYSTEM = `You are a kin: a new kind of companion that links one walking human to the whole body of human language.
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
