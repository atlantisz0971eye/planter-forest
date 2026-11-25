# 森林协议 v1（给渲染端，包括 UE）

心智服务器（`server.js`）负责全部模拟：生命游戏、人的身体、Kin 的心智和语言模型。渲染端只做两件事：**画出服务器发来的状态**，**发送玩家的位置**。2D 网页（`web/client.js`）是参考实现，UE 客户端照着它做就行。

## 连接

- WebSocket：`ws://<主机>:8791/ws?role=player` 或 `?role=viewer`
- 只有一个 `player`。已经有玩家时，新连接自动变成 `viewer`（只看不走）。
- 服务器默认只监听 `127.0.0.1`。UE 和服务器不在同一台机器时，用 `FOREST_HOST=0.0.0.0` 启动服务器。
- 所有消息都是 UTF-8 的 JSON 文本，每条都有字段 `t` 表示类型。

## 坐标和单位

- 世界是整数网格，但只有空间的墙以内存在（见 `space`）。一个细胞 `(x, y)` 占据 `[x, x+1) × [y, y+1)`，中心在 `(x+0.5, y+0.5)`。
- **y 轴向下**（和屏幕一致）。到 UE 里通常要换算，例如 `UE.X = x * 格宽`、`UE.Y = y * 格宽`，并注意左右手系。
- 朝向 `h` 是弧度，`atan2(dy, dx)`，0 指向 +x，π/2 指向 +y（向下）。
- 时间以**代**（generation，`gen`）计。树龄 = 当前 `gen` − 细胞的 `born`。`born` 可能是负数：那是生成区块时预先演化出的老林子。

## 细胞格式

细胞总是 8 个数的数组：

```
[x, y, born, h, a, w, species, seed]
```

| 字段 | 含义 |
|---|---|
| `x, y` | 网格坐标 |
| `born` | 出生的代数 |
| `h, a, w` | 血缘：来自人、来自 AI、野生的比例，三者相加为 1。新细胞取其父细胞的平均值 |
| `species` | 树种 id（Kin 心智里的一个概念），0 表示没有 |
| `seed` | 它祖上最初来自哪一次种植（见 `plant`），0 表示野生 |

建议的视觉映射：树的大小随树龄增长；颜色或材质按 `h/a/w` 混合；有树种的树用该树种的 `params` 决定形态。

## 服务器 → 渲染端

| `t` | 字段 | 说明 |
|---|---|---|
| `hello` | `protocol, mode, role, file?` | 连接后第一条。`mode` 是 `live`（实时）或 `replay`（回放） |
| `snapshot` | `gen, seed, config, rules, hasKey, player, space, door, over, cells, seeds, species, mind` | 整个世界的当前状态。连接时收到一次；按"新森林"重置后再收到一次。收到时**清空本地状态**再载入 |
| `diff` | `gen, cause, deaths, births` | 增量。**先删 `deaths`（`[[x,y],…]`），再加 `births`（细胞数组）**。`births` 里的坐标若已存在，直接覆盖。`cause`：`space` 空间收缩时树被挤向内侧，`kin` Kin 的种植或枯萎，`plant` 人的种植，`tick` 一代演化 |
| `plant` | `seed: {id, gen, x, y, who, …}, cells` | 一次种植。`who` 为 `human`（另有 `kind`: `walk`/`hesitate`/`push` 和 `label`）、`ai`（另有 `text` 句子、`intent` 方向、`species`；种进困住人的树里时 `rescue: true`、`intent: "rescue"`；空间快塌时种在墙边撑开空间，`intent: "breath"`）。对应的细胞随后在 `diff` 里到达 |
| `space` | `gen, cx, cy, r, rEq, min, max, pressure, spread` | 每代一次的空间形状。`pressure`（0–1）是墙此刻收缩的力度，`spread` 是玩家最近 10 秒走动范围的回转半径（格）。中心 `(cx, cy)`，`r` 是 64 个半径，第 i 个对应角度 `i × 2π / 64`（角度按 `atan2(dy, dx)` 计算，0 指向 +x，y 轴向下）（单位：格），相邻样本之间线性插值。`rEq` 是同面积圆的半径，`rEq ≤ min` 时行走失败 |
| `door` | `gen, x, y, m, jumpFrom?` | 门。门会移动：它会慢慢飘向玩家附近的墙，也会瞬移。瞬移的那一代会附带 `jumpFrom: {x, y}`，表示它从哪里消失，可以在那里做一个消散的效果。`(x, y)` 是门脚下的位置（连续坐标，门移动时会变化）；门占 `(floor(x), floor(y))` 这一格和它上方一格（宽 1 格、高 2 格），这两格不会长树。玩家走到离 `(x, y)` 0.9 格以内、且 `m ≥ 0.5` 时就算走进门。`m`（0–1）是显现程度，0 表示门消失了。门显现时每代发一次，消失时再发一次 `m: 0`。门可以在墙外，渲染时不要被墙外的黑暗遮住 |
| `over` | `reason, gen, seconds, distance, peak, planted, rescue, pushes, blocked, mind, law?` | 这次行走结束。`reason: "collapsed"`：空间塌缩，失败；`reason: "door"`：玩家走进了门，这时附带 `law`（`history` 每次调整 `{gen, lever, from, to, because}`、`lever` 最终杠杆、`pBirth`/`pSurvive` 按邻居数 0–8 的出生和存活概率），用于揭示秘密法则。服务器停止演化、忽略 `pose`、结束录制。发 `reset` 开始新的一局 |
| `epilogue` | `lines, mock` | 只在 `over` 的 `reason` 是 `door` 之后发一次（几秒后，等语言模型答完）：Yasmine 在门后对整场行走说的话，`lines` 是 5–7 句短句。`mock: true` 表示没有用模型（没配密钥或模型没答上来），是按统计数字拼的几句。之后加入的客户端在 `snapshot.over.epilogue` 里拿到同样的句子 |
| `rescue` | `gen, seed, ok, gens` | 一颗解救种子的结果。`ok: true`：种下后 `gens` 代内人走出来了（不一定是这颗种子的功劳）；`ok: false`：窗口结束时人仍被困 |
| `forage` | `gen, ok, sentences, intent, reason, mock, took` 或 `ok:false, error, took` | Kin 向语言模型"觅食"的结果 |
| `species` | `id, params, born` | 新树种。`params` 是 6 个 0–1 的数：`height, spread, angle, hue, leaf, twist`。相近的概念给出相近的树 |
| `forget` | `id, gen` | 一个树种被遗忘了。它的树会在之后几代里逐渐枯萎（以 `diff` 的死亡形式到达）。渲染端可以先让它们褪色 |
| `mind` | `gen, P, A, D, mood, energy, hunger, frus, surprise, nodes, winner, rumination, urge, queue, mode, known, blocked, near, rescue, pushes, danger` | 每代一次的心智状态。P/A/D 在 −1 到 1 之间，其余大多在 0 到 1 之间。`mode`：`idle`、`foraging`、`sowing`、`rescuing`、`breathing`（空间快塌，正在撑开空间）。`danger`（0–1）是空间离塌缩有多近。`near`：人周围 10 格内的活细胞数；`rescue`：`{tries, freed, failed, pending}`；`pushes`：人推树的累计次数 |
| `player` | `x, y, h, blocked, wall` | 玩家位置和是否被挡住，转发给 viewer（以及回放） |
| `config` | `config` | 设置被修改了 |
| `answer` | `gen, seed, ok, after` | AI 的每次播种（解救除外）是一次“呼唤”：玩家在 20 秒内走到离那片树中心 3.5 格以内，`ok: true`，那句话这时才喂给心智；否则 `ok: false`，是一次落空。`seed` 是那颗种子的 id，`after` 是过了几秒。`mind.calls` 是累计的 `{met, missed, pending}`，`over.calls` 是整局的 `{met, missed}` |
| `llm` | `provider, name, kind, baseUrl, model, hasKey, keyless, wanted, on, providers, test?, models?, listError?` | 只发给发来 `llm` 的那个 player，不广播、不录制。当前用哪个语言模型：`provider` 是 `providers` 里某一项的 `id`（`providers` 是 `[{id, name, keyless}]`，见 `sim/llm.js` 的 `PROVIDERS`）；`kind` 是 `openai`（chat completions 格式）或 `anthropic`（Claude 原生）；`hasKey` 只说有没有密钥，**密钥本身永远不会发回来**；`on` 是现在是否真的在用模型（有密钥或不需要密钥、有模型名、没被关掉）。请求里带 `test: true` 时稍后再来一条带 `test: {ok, ms, error?}`；带 `list: true` 时再来一条带 `models: [名字…]`（失败时带 `listError`） |
| `end` | | 回放结束 |

建议把心智接到环境上（这只是起点，可以改）：P → 光的冷暖和色调、开花；A → 风、粒子、雾的流动（服务器已经让演化速度随 A 变快）；D → 可以影响 AI 树离玩家路径的远近感；hunger → 画面的饱和度降低；`rescuing` → 紧张感的后期效果；`space.pressure` → 墙的颜色、雾的浓度、镜头的压低程度。

## 渲染端 → 服务器

| `t` | 字段 | 说明 |
|---|---|---|
| `pose` | `x, y, h, blocked, wall` | 只有 player 发送。建议 10–20 Hz，**站着不动也要持续发送**：服务器靠它判断停留了多久。`blocked` 为 true 表示玩家正在按方向键想走，但每个方向都被树挡住了。被困时空间照样收缩。`wall` 为 true 表示玩家正顶着空间的墙推（不是被树挡住）：照样会把推墙的种子种在墙边，但不算被困 |
| `config` | `rule?, tickMs?, block?, lang?, llm?` | 修改设置 |
| `llm` | `provider?, baseUrl?, model?, apiKey?, on?, test?, list?` | 只有 player 发送：玩家自己的模型和密钥。都可省略，什么都不带就是问现在的状态。`baseUrl` 只对 `custom` 和 `local` 有效，必须是 https（本机和局域网可以是 http）。**密钥只放在服务器内存里**；请求发往的地址一变（换 `provider` 或 `baseUrl`），旧密钥就被忘掉，除非同一条消息里带了新的 `apiKey`。`on: false` 关掉模型（她从固定的句子表里说话）。服务器回一条 `llm` |
| `reset` | `seed?` | 生成一片新森林（同时开始一份新的录制） |
| `hold` | `on` | 只有 player 发送。`on: true`：一切等着（不演化、空间不动、`pose` 被忽略），用于开局让玩家先读完引导。`on: false`：放开；如果这一局还没真正开始过（`played < 1` 秒），服务器用同一个种子重开并重发 `snapshot`（森林一样，所有计时归零），否则只清掉“站着不动”的计时。发 `hold` 的连接断开后自动失效 |

**空间的墙由渲染端负责碰撞**：空间的中心固定在出发点，不跟着玩家移动。玩家不能走出墙外；墙收缩越过玩家时，渲染端要把玩家沿着朝向中心的方向推回墙内。墙外没有任何细胞，什么都不存在。

`block` 默认为 true：树挡路。碰撞由**渲染端**负责：玩家不能走进有活细胞的格子（任何活细胞都算树，包括刚出生的），但可以离开自己所在的格子。渲染端要如实报告 `blocked`，服务器会把"人被挡住了多久"告诉 AI 的语言模型，并写进 `mind.blocked`（秒）和 `player.blocked`。

## 秘密法则不在协议里

秘密法则（`sim/law.js`）的状态不会发给任何渲染端。默认规则 `config.rule` 是 `"secret"`，渲染端不应该显示具体的生长规则。只有以 `?debug=1` 连接的客户端会额外收到 `{t: "law", ...}` 调试消息，这不属于协议，渲染端可以忽略。法则的每次调整写在录制旁边的 `<录制名>.law.jsonl` 里。

## 录制和回放

- 每次实时运行都会录制到 `recordings/forest-<时间>.jsonl`，一行一条消息，加了 `ms` 字段（相对录制开始的毫秒数）。第一行是 `meta`，第二行是 `snapshot`，之后就是上表里的消息，以及玩家的每一个 `pose`（以 `player` 消息的形式）。
- `node server.js --replay recordings/xxx.jsonl --speed 1` 会把录制按原来的节奏发给每一个连接上来的客户端，协议完全一样，`hello.mode` 为 `replay`。
- 出片的思路：UE 以 viewer 身份连接回放服务器，或者直接读 `.jsonl` 文件，在 Sequencer 里按 `ms` 把事件排到时间轴上，再用 Movie Render Queue 离线渲染。

## 版本

协议有不兼容的改动时，`protocol` 号会加 1。
