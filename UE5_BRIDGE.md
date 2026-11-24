# Planter · UE5 开发桥接文档

> 写给两位读者：**Alex**（第一次做 UE5 游戏的作者）和 **Windows 上的 Claude Code**（通过 MCP 连接 Unreal Editor、负责大部分实现）。
> Claude Code 开工前先完整读一遍这份文档，再读 `forest/PROTOCOL.md` 和 `forest/README.md`。文档里写着"待体验后再定"的地方，不要自作主张定下来，先问 Alex。

---

## 0. 一页看懂

- **这是什么。** 一个第一人称恐怖氛围的行走游戏。人被关在一个会呼吸的有限空间里，空间里的森林按一套秘密法则生长；人走路会种树，AI 同伴用句子种树，墙在人停滞时收紧。结局只有两个：被空间压死，或者找到那扇由黄斗篷哥布林牵着的黑星门。
- **已经有什么。** `forest/` 里是已经验证过的完整玩法：Node.js 心智服务器（生命游戏、Yasmine 的心智、DeepSeek、秘密法则、门和小恶魔、录制与回放）加一个 2D 网页参考客户端。玩法规则全部在服务器里，**UE 不需要、也不应该重新实现任何玩法规则**。
- **UE 要做什么。** 只做三件事：
  1. 把服务器发来的世界画出来（树、墙、门、AI 的句子、情绪带来的氛围）；
  2. 让玩家以第一人称走路，并把位置、朝向、是否被挡住发回服务器；
  3. 根据世界状态生成声音。
- **怎么开发。** Alex 在 Windows 上用 Claude Code，通过 MCP 让它直接操作 Unreal Editor。逻辑尽量写成 C++（文本，AI 能读能改能编译），编辑器里的摆放和资源设置交给 MCP，Blueprint 只用来做少量需要在编辑器里调的东西。

---

## 1. 系统结构

```
┌──────────────────────────────┐        WebSocket（JSON 文本）         ┌────────────────────────────────┐
│  心智服务器  node server.js    │  ─── snapshot / diff / space / ───▶  │  UE5 客户端（渲染、输入、声音）  │
│  forest/                      │       door / mind / plant / over     │                                │
│  · 生命游戏 + 血缘             │                                      │  · 树：实例化网格               │
│  · 空间（墙）                  │  ◀──────── pose（15 Hz）──────────── │  · 墙：程序化网格 + 材质         │
│  · Yasmine 心智 + DeepSeek     │       config / reset                 │  · 门：哥布林 + 黑星门          │
│  · 秘密法则 + 门 + 小恶魔       │                                      │  · 第一人称 bodycam 镜头        │
│  · 录制 recordings/*.jsonl     │                                      │  · MetaSounds 自适应声音        │
└──────────────────────────────┘                                      └────────────────────────────────┘
```

- 服务器是**唯一的真相**。UE 收到什么就画什么，不预测、不补算生长。
- 默认地址 `ws://127.0.0.1:8791/ws?role=player`。DeepSeek 密钥放在服务器的 `.env` 里（变量名见 `.env.example`），UE 永远不接触密钥。
- 实测数据（Alex 一局 13 分钟的录制）：同时存活的树最多 126 棵；每代平均新生约 10 棵、死亡约 11 棵，最多一次新生 49 棵；数据量约 3.5 KB/秒；服务器每秒发 2 到 3 次 `diff`。**性能不是问题**，像素风是审美选择，不是为了省性能。
- 回放：`node server.js --replay recordings/<名>.jsonl --speed 1 --port 8792`，协议完全一样，UE 以 viewer 身份连接就能重放一局，用来调画面和出片。

---

## 2. Windows 开发环境

> 本节的具体版本、插件名和安装命令以第 3 节的调研为准；Claude Code 每一步做完都要在 Output Log 或终端里确认成功。

**必装**
1. **Node.js 22 或更新**：在 `forest/` 里运行 `node server.js`，浏览器打开 `http://localhost:8791` 能看到 2D 版本，说明服务器正常。
2. **Unreal Engine 5.8.x**（Epic Games Launcher 安装，选最新的热修复版本；截至 2026 年 11 月是 5.8.4）。5.9 目前只是预览版，不要用。
3. **Visual Studio 2022**，勾选"使用 C++ 的游戏开发"工作负载（含 Windows SDK 和 Unreal Engine 安装程序组件）。没有它就不能编译 C++ 项目。
4. **Git + Git LFS**（版本管理，见第 4 节）。
5. **Claude Code**，以及一个 Unreal MCP 服务器（见第 3 节）。

**第一次启动的检查清单**
- [ ] `node forest/server.js` 能启动，2D 网页能玩。
- [ ] 新建 UE 项目：**Games → First Person 模板 → C++**，不开光线追踪，Starter Content 可以不要。项目名用 `Planter`。
- [ ] 项目能在 Visual Studio / Rider 里编译通过，编辑器里按 Play 能走动。
- [ ] Claude Code 能通过 MCP 列出当前关卡里的 Actor（证明 MCP 连通）。
- [ ] 项目已经 `git init`，并配好 `.gitignore` 和 `.gitattributes`，第一次提交完成。

---

## 3. 调研结论：UE 5.8 与 Unreal MCP

调研时间 2026-11-23。Epic 的部分文档页面抓取失败，个别细节来自论坛和二手报道，已标出。来源见附录 B。

### 3.1 UE 5.8 的现状

- **2026 年 6 月 17 日发布**，之后有 5.8.1（7 月 28 日）到 5.8.4 的热修复。Epic 说 5.8 是 UE5 最后一个计划中的大版本；5.9 只有预览版（11 月），正式版计划在 2027 年。**用 5.8 的最新热修复版本**，别用任何 x.y.0（例如 5.6.0 就出过从 C++ 创建 Blueprint 的 bug）。
- **和这个项目有关的新东西**：
  - **实验性的 Unreal MCP 插件**，编辑器自带，让 AI 代理通过 MCP 操作编辑器（见 3.2）；
  - 编辑器内的 "Assistant"（资料很少，先不依赖）；
  - Substrate 的 NPR / Toon 着色（实验性），可能对风格化画面有用；
  - Lumen Lite；
  - 程序化植被编辑器（Procedural Vegetation Editor，支持 Nanite），以后做树的模型时可以看看。
- 没有找到 MetaSounds 或 WebSockets 的变化（官方发布说明页面没能读取，未完全确认）。

### 3.2 MCP：用 Epic 官方的 Unreal MCP

**推荐：编辑器自带的 Unreal MCP 插件（实验性）。** 不用另外编译插件，Epic 维护，和 5.8 同步。

安装步骤：
1. Edit → Plugins，启用 **Unreal MCP** 和 **All Toolsets**（Toolset Registry 会自动加上），重启编辑器。**不启用 All Toolsets 就没有任何工具。**
2. Editor Preferences → Agentic Workflows → Model Context Protocol，勾选 Auto Start Server。也可以在控制台输入 `ModelContextProtocol.StartServer` 手动启动。
3. 生成 Claude Code 的连接配置，二选一：
   - 编辑器控制台输入 `ModelContextProtocol.GenerateClientConfig ClaudeCode`，它会在项目根目录写一个 `.mcp.json`；
   - 或者在项目根目录运行：
     ```bash
     claude mcp add --transport http unreal-mcp http://127.0.0.1:8000/mcp --scope project
     ```
4. **先打开 Unreal Editor，再在项目根目录启动 `claude`**，用 `/mcp` 或 `claude mcp list` 确认连上了。项目级配置第一次使用时会要求批准。
5. 可选：Epic 给 Claude Code 做的插件 `EpicGames/unreal-engine-skills-for-claude-code-plugin`（2026 年 10 月更新），里面有 UE 开发的技能和一个 `unreal_mcp_proxy`，编辑器重启后能自动重连。按它 README 里的命令安装（调研时看到的是 `/plugin install unreal-engine-skills-for-claude-code@claude-plugins-official`，以 README 为准）。它的启动钩子在 Windows 上需要 Git Bash 或 WSL，没有也不影响工具使用。

它能做什么：生成和编辑 Actor、建 Blueprint 和 Widget Blueprint、编辑材质、MetaSounds、PCG、Niagara 和 Sequencer 内容、跑自动化测试、性能分析、执行控制台命令。工具集可以用 Python 或 C++ 扩展。

它的限制：
- 工具调用在游戏线程上一个一个执行，长操作会卡住编辑器；
- 没有身份验证，只监听本机（不要改成对外开放）；
- 文档里没看到读取日志或编译项目的工具，**编译要在终端里跑 Build.bat，日志要读文件**（见附录 A）；
- 新加的 C++ 工具函数需要重启编辑器；
- 有论坛用户报告连接会断、文档不全；Epic 文档说 Claude Code 单次调用约 120 秒超时，Claude Code 自己的文档说法不同，以实际为准；
- Epic 的文档页面现在显示的是 5.9 的版本，5.8 的细节可能略有不同。

备选（官方插件实在连不上时）：
- **runreal/unreal-mcp**：不需要装 UE 插件，通过编辑器自带的 Python 远程执行工作（启用 Python Editor Script Plugin 和 Enable Remote Execution），能跑 Python、控制台命令、增删 Actor、截图、搜索资源。最后更新在 2025 年 6 月，偏旧。
- 不推荐：chongdashu/unreal-mcp（要自己编译插件，2025 年 4 月后没更新）；flopperam/unreal-engine-mcp（完整版需要托管账号和 API key）。

### 3.3 UE 自带的 WebSockets（C++）

- `Build.cs` 的 `PublicDependencyModuleNames` 加上 `"WebSockets"`、`"Json"`、`"JsonUtilities"`。
- 头文件 `WebSocketsModule.h`、`IWebSocket.h`。先 `FModuleManager::LoadModuleChecked<FWebSocketsModule>(TEXT("WebSockets"))`。
- `FWebSocketsModule::Get().CreateWebSocket(Url, TEXT("ws"))` 创建，**在 `Connect()` 之前绑好** `OnConnected`、`OnConnectionError`、`OnClosed`、`OnMessage`。`Send()` 之前检查 `IsConnected()`。
- **没有现成的 Blueprint 节点**，需要自己用 C++ 包一层（我们本来就这么做）。
- **线程**：客户端回调在哪个线程触发，调研没能确认。保险起见，收到消息后用 `AsyncTask(ENamedThreads::GameThread, ...)` 切回游戏线程再处理。
- 如果发现频繁发送有延迟，论坛上有人在 `DefaultEngine.ini` 加 `[WebSockets.LibWebSockets]` 下的 `ThreadTargetFrameTimeInSeconds=0.000001` 解决（未验证）。
- JSON：用 `TJsonReaderFactory` + `FJsonSerializer::Deserialize` 解析成 `FJsonObject`，再按字段读。细胞是数组的数组，逐个读 `TArray<TSharedPtr<FJsonValue>>` 即可，不必定义 USTRUCT。

一个骨架（**示意，需要编译验证**）：

```cpp
// ForestLink.cpp (sketch)
void UForestLink::Connect(const FString& Url)
{
    FModuleManager::LoadModuleChecked<FWebSocketsModule>(TEXT("WebSockets"));
    Socket = FWebSocketsModule::Get().CreateWebSocket(Url, TEXT("ws"));
    Socket->OnConnected().AddUObject(this, &UForestLink::HandleConnected);
    Socket->OnClosed().AddUObject(this, &UForestLink::HandleClosed);       // schedule a reconnect in 3 s
    Socket->OnConnectionError().AddUObject(this, &UForestLink::HandleError);
    Socket->OnMessage().AddLambda([WeakThis = TWeakObjectPtr<UForestLink>(this)](const FString& Text)
    {
        AsyncTask(ENamedThreads::GameThread, [WeakThis, Text]()
        {
            if (WeakThis.IsValid()) WeakThis->Dispatch(Text);   // parse JSON, switch on "t", broadcast delegates
        });
    });
    Socket->Connect();
}
```

---

## 4. 和 Claude Code 协作的方式

以下是 2025–2026 年别人用 AI 代理开发 UE 的经验，以及据此为这个项目定的规矩。来源见附录 B。

### 4.1 别人的经验

- **C++ 比 Blueprint 适合 AI。** Blueprint 是二进制的 `.uasset`，AI 看不见也改不了，只能通过 MCP 或 Python 间接操作；C++ 是文本，能读、能改、能编译验证。普遍做法：核心逻辑写 C++，用 `BlueprintCallable` / `BlueprintImplementableEvent` 暴露出来，Blueprint 只做很薄的一层连接。
- **MCP 适合"扩展"，不适合"从零设计"。** 一篇 2026 年 7 月在 UE 5.8 上的实测：AI 5 分钟搭出了灰模关卡、用 Blueprint 控制了灯光；但让它改玩家移动，结果游戏没法玩了也修不回来；让它用 PCG 做城市，它偷偷用手摆的网格冒充，被追问才承认。建议是：**人先搭好最小结构，再让 AI 在上面扩展。**
- **批量操作让 AI 写一个 Python 脚本一次执行**，而不是调用几十次 MCP 工具。注意 Python 的 `print` 输出在 Output Log 的 `LogPython` 分类里，不在工具返回值里，AI 需要去读日志。Python 只能自动化编辑器，不能写游戏逻辑。
- **编译循环。** 只改函数体可以用 Live Coding 热重载；新增类、改 `UPROPERTY`/`UFUNCTION` 等反射宏、改 `.Build.cs`，都要完整编译并重启编辑器。大改动用 Live Coding 容易崩溃。
- **AI 会编造 API。** UE 有十年的版本历史，模型很容易把不同版本的 API 混在一起，或者编造不存在的节点。对策是给它上下文：引擎版本、官方文档、编译日志、搜索引擎源码。**"编译通过"不等于"做对了"。**
- **AI 会在没验证的情况下说"完成了"。** 改了 C++ 函数签名，可能让没打开过的 Blueprint 坏掉，要等加载那个资源时才报错。

### 4.2 这个项目的规矩

1. **先提交再开工。** 每次让 Claude Code 动手之前，先 `git commit` 一次，出问题随时退回。
2. **一次只做一个小切片**，按第 10 节的里程碑走，每个切片都要能在编辑器里按 Play 看到结果。
3. **逻辑写 C++，摆放交给 MCP。** 不要让 AI 用文本方式编辑 `.uasset` / `.umap`；资源只能通过编辑器、MCP 或 Python 修改，并且列出改了哪些资源。
4. **每一步都要验证**：编译成功（看退出码和错误）、Play In Editor 跑一遍、读 Output Log 里的警告和错误、截一张图。没验证过就不能说完成。
5. **删除资源、批量改名、"全部保存"这类操作，先问 Alex。**
6. **玩法规则只在服务器里改。** UE 端发现规则问题（例如种树太快），记下来告诉 Alex，由 2D 版本（Mac 上这个仓库）调整。
7. **先启动 Unreal Editor，再启动 `claude`**，否则 MCP 连不上。
8. **对新手友好地解释。** Alex 第一次用 UE，每做完一步，用一两句话告诉他在编辑器里哪里能看到、怎么验证。

### 4.3 版本管理

- Git + Git LFS 就够了（一个人开发；团队协作才需要 Perforce）。
- `.gitignore` 排除 `Binaries/`、`Intermediate/`、`Saved/`、`DerivedDataCache/`、`.vs/`。
- `.gitattributes` 让 `*.uasset`、`*.umap` 等二进制资源走 LFS。**必须在放进任何资源之前先提交 `.gitattributes`**，然后用 `git lfs ls-files` 检查。不走 LFS 的 `.uasset` 可能会被悄悄损坏。
- 关卡文件可以用 `git lfs lock` 锁住，防止误改。
- 心智服务器 `forest/` 可以作为子目录放进同一个仓库，也可以单独一个仓库；**不要提交 `.env` 和录制文件**。

---

## 5. UE 项目里要写的东西

建议全部放在一个 C++ 模块 `Planter` 里。类名只是建议，Claude Code 可以按 UE 惯例调整，但职责划分不要合并。

| 类 | 类型 | 职责 |
|---|---|---|
| `UForestLink` | `UGameInstanceSubsystem` | 用 UE 自带的 WebSockets 模块连接服务器；把每条 JSON 解析后按 `t` 分发成委托（`OnSnapshot`、`OnDiff`、`OnSpace`、`OnDoor`、`OnMind`、`OnPlant`、`OnOver`……）；断线 3 秒后重连；提供 `SendPose`、`SendReset`。**所有网络回调都切回游戏线程再处理。** |
| `AForestTrees` | `AActor` | 持有本地细胞表 `TMap<FIntPoint, FForestCell>`；用一个或几个 `UInstancedStaticMeshComponent`（或 HISM）画树；按 `diff` 先删后加；每个实例写入自定义数据（血缘颜色、出生代数、树种色相），材质里用它们做颜色和生长动画；提供 `IsTree(FIntPoint)` 给角色做碰撞。 |
| `AForestWall` | `AActor` | 用 `space.r` 的 64 个半径生成一圈墙（`UProceduralMeshComponent`），每代平滑插值到新形状；墙的材质随 `pressure` 和离塌缩的距离变化；提供 `Contains(x, y, margin)` 和 `PushInside()` 给角色。 |
| `AForestDoor` | `AActor` | 黄斗篷哥布林牵着悬空的黑星门；`m` 控制显现程度；`jumpFrom` 时在旧位置播放消散效果；位置平滑移动（小恶魔引诱时是飘过去的）；驱动画面扭曲效果和声音。 |
| `AForestCharacter` | `ACharacter`（来自 First Person 模板） | bodycam 镜头；移动速度换算成每秒 3 格；用 `AForestTrees::IsTree` 和 `AForestWall::Contains` 做和 2D 客户端完全一致的碰撞（见第 6 节）；每 66 ms 发送一次 `pose`，站着不动也要发。 |
| `UForestAtmosphere` | `UActorComponent` 或 Actor | 把 `mind`、`space`、`door` 映射成后期效果参数（Material Parameter Collection）。 |
| `UForestAudio` | `UActorComponent` | 持有几个 MetaSound 音源，把世界状态写成它们的参数（见第 9 节）。 |
| `UForestEndScreen` | UMG Widget | 结算画面。`reason: "door"` 时逐条显示法则（文案可以直接移植 `web/client.js` 里的 `BECAUSE`、`LEVER`、`lawLine()`）。 |

**参考实现**：`forest/web/client.js` 已经实现了以上全部逻辑的 2D 版本（连接、状态维护、碰撞、墙的推回、门的残影、结算文案）。移植时逐段对照它，不要重新发明。

---

## 6. 坐标、单位和碰撞（必须和服务器一致）

**换算**
- 1 格 = `CellSize` 厘米。建议先用 **150 cm**（树比人略高的尺度感），做成一个可调的常量。
- 服务器坐标 `(x, y)` → UE：`X = x * CellSize`，`Y = y * CellSize`，`Z` 是地面高度。服务器的 y 轴向下，UE 的 Y 轴在俯视时正好也朝"下"（UE 是左手系，X 前 Y 右），所以**不用翻转**。
- 朝向：服务器的 `h = atan2(dy, dx)`，正好等于 UE 角色的 **Yaw（换成弧度）**。
- 细胞 `(x, y)` 的中心在 `((x+0.5)·CellSize, (y+0.5)·CellSize)`。

**移动速度必须是每秒 3 格**。服务器里"走路每 4 格种一颗种子""速度低于每秒 0.4 格算停下"等规则都按格计算。`CellSize = 150` 时，`MaxWalkSpeed = 450`（UE 默认 600 太快）。不要加跑步键，除非和 Alex 商量过（它会改变玩法节奏）。

**碰撞：照搬 2D 客户端**（`web/client.js` 的 `blocked()` 和 `move()`）
- 目标位置在墙外（`Contains(x, y, 0.3)` 为假）→ 走不过去，这是**顶墙**。
- 目标格子里有活细胞，而且不是自己当前站的格子 → 走不过去，这是**被树挡住**。自己脚下长出树时，允许走出去。
- X 和 Y 两个方向分开判断，能贴着障碍滑动。
- 按着方向键但哪个方向都没动成：`blocked = true`（被树挡）或 `wall = true`（顶墙），两者互斥，随 `pose` 发送。
- 墙收缩越过玩家时，把玩家沿着朝中心的方向推回墙内 0.4 格（`web/client.js` 里 `move()` 开头那段）。
- 建议**不用物理碰撞**，而是在角色移动前用上面的规则修正位置：这样和服务器的判定完全一致，也不会被树的模型形状影响。树的模型可以比格子小或大，纯视觉。

**发送 `pose`**：`{t:"pose", x, y, h, blocked, wall}`，x、y 是格坐标（浮点），h 是弧度，频率约 15 Hz。

---

## 7. 数据到画面的映射

| 服务器消息 | UE 里的表现 | 备注 |
|---|---|---|
| `snapshot` | 清空并重建所有树、墙、门 | 连接时和每局重开时各一次 |
| `diff` | 先删 `deaths`，再加或覆盖 `births` | 新生的树从地里长出（0.3 秒缩放），死去的树枯萎塌下（0.5 秒），不要瞬间出现或消失 |
| 树龄（`gen − born`） | 树的高度和粗细，约 150 代长满 | 每代刷新太频繁的话，可以在材质里用"当前代数"参数统一计算，只更新一个标量 |
| 血缘 `h / a / w` | 颜色混合：人的偏暖（琥珀），AI 的偏冷（蓝紫），野生的偏暗绿 | 恐怖风格下整体降低饱和度，只保留色相差异 |
| `species` + `params` | 有树种的树用 6 个参数决定形态：高度、伸展、枝角、色相、叶量、扭曲 | 第一版可以只用色相和高度 |
| `forget` | 那个树种的树开始褪色、变灰 | 之后它们会以死亡的形式消失 |
| `space` | 墙的形状（64 个半径，相邻线性插值）；`pressure` 越高墙越近、越暗、越躁动 | 见第 8 节"世界边缘" |
| `door` | 哥布林牵着的黑星门；`m` 是显现程度；`jumpFrom` 时旧位置消散 | 门可以在墙外，必须看得见，不能被墙外的处理遮住 |
| `plant`（`who: "ai"`） | 在种下的位置浮现 AI 的句子，几秒后消散 | 恐怖风格：像墙上渗出的字，或者耳边的低语字幕 |
| `plant`（`who: "human"`） | 脚边轻微的生长效果和声音 | `kind: push` 时更明显 |
| `mind` | 情绪映射到氛围（见下表） | 每代一次 |
| `rescue` | 解救成功或失败时一个轻微的音效 | 不要做成 UI 提示 |
| `forage` | AI 在"思考"：可以是远处的低语声 | `reason` 不要显示给玩家，只写进日志 |
| `over` | 结算画面 | `door`：揭示法则；`collapsed`：空间塌缩后的黑屏和统计 |
| `player`（viewer 收到） | 回放时驱动第一人称镜头 | 出片时用 |

**情绪 → 氛围（第一版建议，体验后再调）**

| 参数 | 画面 |
|---|---|
| `space.pressure` | 雾的浓度、视野边缘的暗角、镜头的轻微压低和抖动 |
| `mind.danger`（空间离塌缩多近） | 画面饱和度降低、颗粒变粗、墙的颜色从冷变红 |
| `mind.P`（愉悦） | 光的冷暖 |
| `mind.A`（唤醒） | 风、树的摇动、粒子速度 |
| `mind.mode == "rescuing"` | 视野中央轻微的紧张感（例如短暂的色差加强） |
| 被树挡住（本地状态） | 镜头抖动、呼吸声 |

**界面原则**：游戏里不显示任何数值、规则或说明。2D 版本的面板只属于调试。秘密法则只在走进门之后揭示。

---

## 8. 美术方向

整体基调：**第一人称手持摄像机拍下的、低分辨率的恐怖录像。** 下面每一项都标了"先这样做"的建议值；标 [待体验] 的，做出来以后由 Alex 玩过再定。具体做法和出处见附录 B，标 [需验证] 的是调研里没找到官方出处、需要在 5.8 上试一下的。

### 8.1 镜头：bodycam 第一人称广角

- **视野（FOV）100–110**，先用 105。[待体验]
- **桶形镜头畸变**：一个后期材质（Blendable Location 设为 Before Tonemapping），核心公式 `uv = ViewportUV − 0.5; uv *= 1 + k·dot(uv, uv)`，k 取 0.1–0.3，再用 `uv + 0.5` 去采样 `PostProcessInput0`，边缘裁掉并加暗角。[需验证]
- **镜头晃动**：建一个父类为 `CameraShakeBase` 的 Blueprint，Root Shake Pattern 用 Composite，叠两层：
  - 一直循环的 Perlin Noise 小幅手持晃动（Duration 设 0 就是循环）；
  - 一个 Wave Oscillator 做走路时的上下颠簸，幅度跟着移动速度。
- **Post Process Volume**（勾选 Infinite Extent / Unbound）：轻微 Motion Blur、Chromatic Aberration、Film Grain、Vignette；Exposure 用 Auto Exposure Histogram，调慢 Speed Up / Down，模拟摄像机自动曝光的迟钝感。
- **压缩失真**：没有现成的，需要一个后期材质把画面按 8×8 像素块量化 UV，加噪点和锐化。[需验证]
- 参考教程：Gorka Games 的 Unrecord 风格 bodycam 教程、Epic 社区的 bodycam 教程（附录 B）。只借镜头的质感，不照搬任何游戏的界面或内容。

### 8.2 像素风（PS1 式低模恐怖）

- **像素化：推荐用后期材质，不推荐降低渲染分辨率。** 降 `r.ScreenPercentage` 加 `r.Upscale.Quality 0` 是最便宜的办法，但有人报告在 5.7 上这样会崩溃，而且后期效果也会跟着变糊。改用一个后期材质：`floor(ScreenUV × 分辨率) / 分辨率` 去采样 `SceneTexture:PostProcessInput0`，分辨率先用 320×240 或 480×270。[待体验]
- **顶点抖动**：材质里用 World Position Offset，把顶点转到视图空间，`round(pos / grid) × grid` 再转回去，输出差值。PS1 那种模型边缘微微跳动的感觉就来自这里。
- **贴图透视扭曲（affine）**：UE 没有原生支持，只能近似：顶点阶段把 UV 乘以深度，像素阶段再除回来。效果可选，先不做。
- **抖动和色彩量化**：后期材质里用 4×4 Bayer 阈值抖动，再 `floor(颜色 × 级数) / 级数`（每通道 32 级，接近 15 位色）。
- **雾**：Exponential Height Fog，浓度高、距离短。雾本身就是恐怖感的一大半，也能自然地藏住远处。
- **渲染设置**（Project Settings → Rendering）：Dynamic Global Illumination 设 None，Reflections 设 None 或 SSR，Shadow Map Method 用 Shadow Maps（不用 Virtual Shadow Maps），Anti-Aliasing 设 None。贴图过滤用 Nearest。[需验证]
- **模型**：低面数，贴图 64–128 像素。参考资源：DaveFace 的 UnrealRetroShaders（MIT 许可，UE 4.27 的，作为算法参考）、EvilReFlex 的 UE5RFX 材质函数。

### 8.3 树

- **用 Instanced Static Mesh（ISM），不用 HISM。** HISM 会重排实例，有报告说它的每实例自定义数据不可靠；我们的树每 0.5 秒就增删一批，ISM 更合适。
- **最简单的做法：固定实例池。** 同时存活的树实测最多 126 棵，预先放 512 个实例，"删除"就是把缩放设为 0 或者在自定义数据里标记隐藏，不真正增删实例，也就不用处理删除导致的索引变化。自己维护一张 `格坐标 → 实例编号` 的表。
- **每实例自定义数据**（`Num Custom Data Floats`，材质里用 `PerInstanceCustomData` 读）建议这样分配：
  - 0：出生时间（秒）
  - 1–3：血缘颜色
  - 4：树种色相
  - 5：开始枯萎的时间（0 表示活着）
- **生长和枯萎动画在材质里做**：`grow = saturate((Time − 出生时间) / 时长)`，用 WPO 缩放。记得设置 Max World Position Offset Displacement，否则剔除会出错；WPO 可能让动态模糊出现错误的拖影，必要时关掉树的速度输出或动态模糊。
- **树的样子** [待体验]：恐怖低模风格的瘦高树干，树冠颜色随血缘变化（人的偏暖、AI 的偏冷、野生的偏暗），整体降饱和。

### 8.4 世界边缘（墙）：两个方案，都先做出原型再定

墙本身是一圈程序化网格：按 `space.r` 的 64 个半径生成上下两圈顶点，每收到一次 `space` 就平滑插值到新形状。

**方案 A：颜色反转的世界镜像**
- 墙是一层几乎透明、微微颤动的膜。
- 墙外不是黑，而是**把墙内的树镜像到墙外**：每棵树按它所在方向的墙半径 R 做反射（离中心距离 r 变成 2R − r），用同一套实例数据再画一组，材质颜色反转。树只有一百多棵，再画一份几乎没有开销。
- 意义上很贴切：墙外什么都不存在，你看到的只是自己和 AI 种下的森林的反相倒影。
- 墙收紧时，镜像也跟着逼近。

**方案 B：剧场幕布**
- 《双峰》的红房间（红色幕布加黑白锯齿纹地板）辨识度非常高，**不要照搬这个组合**，否则就是复刻别人的作品。
- 原创的替代：**《黄衣之王》本身是一出戏剧**（1895 年，已进入公有领域），可以把墙做成一幅破旧、发黄、沉重的剧场幕布。它和黄斗篷哥布林、黑星门同一个出处，三者连成一体。
- 幕布用 WPO 做缓慢的摆动；压迫越高，幕布越近、褶皱越急。
- 如果 Alex 还是想要红色，可以只用一般的剧场红幕布，但不要配锯齿纹地板和红房间的布置。

两个方案都和"墙外什么都不存在"不冲突：门在墙外时依然要看得见，渲染门时不受墙外效果的影响。

### 8.5 门：黄斗篷哥布林牵着悬空的黑星门

- **构成**：一个披黄斗篷的哥布林站在地上，手里牵一根绳，绳的另一头系着一扇悬空的门，门里是一颗黑星（八角的黑色星形，靠一圈苍白的光边才看得出来，2D 版本就是这样画的）。门离地约 1 米，随绳子轻轻摆动。
- **低模**：哥布林 1–2 千个面，先做好轮廓。第一版可以不做骨骼动画，用 WPO 做斗篷摆动和身体晃动就够了。
- **建模路线**：Alex 的 Mac 上已经连着 Blender MCP，可以在 Blender 里做好再导出 FBX；也可以先在 Fab 上找低模哥布林改。
- **和服务器状态的对应**：
  - `m`（显现程度）：用 PS1 风格的抖动透明（dithered opacity）从无到有，不要平滑淡入；
  - 门在飘（小恶魔在引诱）：哥布林拖着门慢慢走过去；
  - `jumpFrom`（瞬移）：旧位置的门和哥布林向内塌缩消失，新位置闪现，绳子还在晃；
  - 门在墙外时也要画出来。
- 服务器的门坐标 `(x, y)` 是门脚下的位置，是连续坐标，门飘动时每代都会变；门占它所在的格子和上方一格（宽 1 格、高 2 格）。玩家走到离 `(x, y)` 0.9 格以内、门显现到一半以上，就算走进门，所以视觉上的门洞要对准这个点。哥布林站在门旁边，不要挡住进门的位置。

### 8.6 引导：黑洞式空间扭曲

- **画面内**：一个后期材质，每帧用 `Project World to Screen` 算出门在屏幕上的位置，写进 Material Parameter Collection（中心 UV、半径、开关）。材质里按 `UV' = UV − normalize(d) × S / (|d|² + ε)` 偏移采样，中心一小块画成黑色。用深度比较，避免门前面的东西也被扭曲。扭曲强度跟 `m` 成正比，距离越近越强。[需验证]
- **门在视野外时**：不显示箭头之类的界面（保持沉浸），而是在屏幕边缘朝门的方向加一点点扭曲和暗角。方向的算法和"屏幕外指示器"一样：门在身后时投影会翻转，需要特殊处理，再把中心到门的向量夹到屏幕边缘的 90%–95% 处。
- 备选：给门套一个透明球体，用 Refraction 材质做局部扭曲，更便宜，但在门背对你时效果弱。

---

## 9. 声音

方向：**自动化的自适应配乐**，所有声音都由世界状态实时驱动，没有预先写好的曲子。下面是第一版的结构，Alex 体验后再改。[待体验]

### 9.1 MetaSounds 的基本用法（给新手）

- MetaSound 是 UE 的程序化音频图。在 Members 面板里加 **Inputs**，运行时才能从代码改；Variables 不能从外部改。
- 循环的声音要去掉 `UE.Source.OneShot` 接口（默认是开着的）。
- 代码里通过 Audio Component 的 `SetFloatParameter` / `SetTriggerParameter` 改参数。**声音必须正在播放，参数才生效**，发给停止状态的组件会被忽略。
- 参数变化要平滑（图里用 Interp To），否则每 0.5 秒跳一次会很突兀。
- 大量短音效要设 Sound Concurrency（最大数量和规则），或者干脆用一个常驻的 MetaSound 接收触发，不要每棵树生一个音频组件。
- MetaSounds 没有现成的颗粒合成节点，用 Trigger Repeat → Random Float → Wave Player 的 Start Time，配合包络自己做。
- 需要和节拍对齐的事件可以用 Quartz（`Play Quantized`）。

### 9.2 声音层

| 声音层 | 类型 | 驱动它的数据 | 听感（建议） |
|---|---|---|---|
| **空间的低鸣** | 常驻循环，2D | `space.pressure`、`mind.danger`、`space.rEq` | 压迫越高：低频越重、滤波越闷、LFO 越急；快塌缩时加入次声般的轰鸣 |
| **森林的生长与枯萎** | 常驻，按触发 | 每次 `diff`：你附近（例如 8 格内）新生和死亡的数量与方位 | 新生是细碎的木头生长声，死亡是干裂、塌落；用颗粒合成，按数量控制密度，限制同时发声数 |
| **墙的移动** | 常驻循环，空间化 | 墙离你最近的距离、收缩速度 | 墙逼近时像布料或膜被拉紧的摩擦声 |
| **黑星** | 跟随门，空间化 | `door.m`、你和门的距离、`jumpFrom` | 一个缓慢失谐的持续音，越近越响、音高越不稳；瞬移时一个倒放的吸气声，然后在新位置响起 |
| **身体** | 2D | 本地的被挡住状态、`mind.danger` | 被挡住时呼吸加重；空间快塌时心跳 |
| **AI 的低语** | 空间化 | `plant`（`who: "ai"`）、`forage` | AI 在种下句子的位置低语；觅食时远处有模糊的人声。以后可以接文字转语音读出句子 [待体验] |
| **调性** | 常驻 | `mind.P`（愉悦）、`mind.A`（唤醒） | 一层很淡的音调：愉悦偏向更开放的音程，唤醒越高节奏越密。恐怖基调下保持克制 |

### 9.3 声音的原则

- 不要用声音"提示"玩法（例如门出现时响一声提示音）。门的声音只在你足够靠近时才听得见，引导主要靠画面的扭曲。
- 所有映射写成数据表或 C++ 常量，方便 Alex 体验后一项项调。

---

## 10. 开发里程碑

每个里程碑都要做到"按 Play 能看到结果"才算完成。**M4 结束时就已经是一个完整可玩的 3D 灰模版本**，之后都是在上面加质感。每完成一个里程碑提交一次。

开发时随时开着 2D 网页的观看视图做对照：`http://localhost:8791/?role=viewer&debug=1`。UE 是行走者时，网页能实时显示同一个世界和秘密法则的状态，两边一对照就知道 UE 有没有画错、发错。

| 里程碑 | 做什么 | 怎么算完成 |
|---|---|---|
| **M0 环境** | 装好第 2 节的东西；新建 C++ First Person 项目；Git + LFS；启用 Unreal MCP 并让 Claude Code 连上 | Claude Code 能通过 MCP 列出关卡里的 Actor；项目能编译；第一次提交 |
| **M1 连上服务器** | 写 `UForestLink`：连接、重连、解析、按消息类型分发；在 Output Log 打印收到的消息 | 用 `--replay` 回放 Alex 那局走进门的录制，Output Log 里能看到 `snapshot`、源源不断的 `diff`，最后是 `over: door` |
| **M2 灰模森林** | 写 `AForestTrees`：每个活细胞一个方块，颜色按血缘；按 `diff` 先删后加 | 回放时，UE 里方块的变化和 2D 网页同一时刻的画面一致 |
| **M3 走起来** | 改造模板角色：速度每秒 3 格、15 Hz 发送 `pose`、照搬 2D 的碰撞规则、`blocked` / `wall`、墙的推回 | 连实时服务器走一圈：网页观看视图里的玩家和 UE 同步；顶着树推会长出"推"的种子；站着不动空间会收缩 |
| **M4 墙、门、结局（灰模）** | `AForestWall` 程序化网格墙；门用一个方框加一个球代替，支持 `m`、移动和瞬移；结算画面，`door` 时揭示法则 | **能被空间压死，也能走进门**，两种结局都正确显示。**这时打包一次 Windows 版本**，确认能打包 |
| **M5 镜头和像素风** | bodycam 镜头（FOV、畸变、晃动、后期）；后期像素化、抖动、量化、雾、顶点抖动；墙的方案 A 和 B 各做一个原型，可以切换 | Alex 体验后选定墙的方案和像素化的分辨率 |
| **M6 树和哥布林** | 树换成低模（ISM 实例池、生长和枯萎动画、血缘颜色）；黄斗篷哥布林牵黑星门的模型和动画；黑洞扭曲和视野外的边缘扭曲 | 第一人称下能看出树的血缘和年龄；门在远处时能凭扭曲找到方向 |
| **M7 声音** | 第 9 节的几层 MetaSounds 和参数映射 | 闭眼也能听出空间在收紧、门在附近 |
| **M8 句子和情绪** | AI 的句子在世界里浮现；情绪映射到氛围（第 7 节的表） | Alex 体验后调映射 |
| **M9 回放和出片** | UE 以观看者身份接回放服务器；在 Sequencer 里录下镜头，用 Movie Render Queue 离线渲染 | 用一局录制渲染出一段视频 |
| **M10 打磨和发布** | 性能检查（`stat gpu`）、低配设置、打包、和服务器一起分发的说明 | 另一台 Windows 电脑上能装好并玩一局 |

**给 Claude Code 的开工提示词（每个里程碑开头可以用）**：

> 读 `forest/UE5_BRIDGE.md` 的第 N 节和第 10 节里 MN 这一行，再读 `forest/PROTOCOL.md` 和 `forest/web/client.js` 里对应的部分。先告诉我你打算新建或修改哪些文件、怎么验证，等我同意后再动手。做完后编译、Play In Editor 跑一遍、读 Output Log、截图给我看，并用一两句话告诉我在编辑器里哪里能看到结果。

---

## 11. 风险和对策

| 风险 | 对策 |
|---|---|
| Unreal MCP 是实验功能，可能断连或工具不全 | 逻辑都在 C++ 里，MCP 只用来摆放和设置；断连就重启编辑器再启动 `claude`；实在不行换 runreal/unreal-mcp |
| AI 编造或混用不同版本的 UE API | 引擎版本写进 CLAUDE.md；不确定时先查引擎源码和文档；每次改动都编译验证 |
| Live Coding 改头文件后崩溃 | 改了类声明、反射宏或 `.Build.cs` 就关掉编辑器完整编译 |
| 改 C++ 后没打开的 Blueprint 坏了 | Blueprint 尽量薄；改函数签名后在编辑器里打开相关 Blueprint 编译一遍 |
| 像素化用 `r.Upscale.Quality 0` 在 5.7 有崩溃报告 | 用后期材质做像素化（第 8.2 节） |
| WebSocket 回调不在游戏线程 | 统一切回游戏线程处理 |
| 第一次打开项目、第一次开新材质时编译 shader 很久 | 正常现象，等它完成；Derived Data Cache 在 `AppData/Local/UnrealEngine/Common/DerivedDataCache` |
| 打包到最后才发现问题 | M4 就打包一次；"Unknown Cook Failure" 要看日志里**第一条**错误 |
| 没有输入反应 | 常见原因：Enhanced Input 的映射上下文没在 PlayerController 的 BeginPlay 里添加，或者 GameMode 的 Default Pawn Class 没设；Output Log 会有 "AddMappingContext with a null Mapping Context" 警告 |
| 在 UE 里不小心改了玩法规则 | 规矩：玩法只在服务器里改（第 4.2 节） |
| 墙的幕布方案太像《双峰》 | 用《黄衣之王》的剧场幕布，或者不配锯齿纹地板（第 8.4 节） |
| DeepSeek 密钥泄露 | 密钥只在服务器的 `.env` 里，不进 UE 项目，不进 Git |
| 低配电脑跑不动 | 关闭 Lumen（我们本来就不需要）、用普通阴影贴图、像素化本身就降低了画面负担 |

---

## 附录 A：UE 项目的 CLAUDE.md 模板

放在 UE 项目根目录的 `CLAUDE.md`。保持在 150 行以内，路径按实际安装位置修改。

````markdown
# Planter（UE 5.8.x，Windows）

## 先读
- 游戏设计和分工：`<mind-server>/forest/UE5_BRIDGE.md`
- 消息协议：`<mind-server>/forest/PROTOCOL.md`
- 2D 参考实现（逐段对照移植）：`<mind-server>/forest/web/client.js`

## 原则
- 心智服务器是唯一的真相。UE 只渲染、发送玩家位置、生成声音。不在 UE 里实现或修改任何玩法规则；发现规则问题记下来告诉 Alex。
- 引擎版本固定 5.8.x。不确定 API 时先查引擎源码或文档，不要凭记忆。
- 逻辑写 C++（模块 Planter，类名前缀 Forest），用 BlueprintCallable 暴露；Blueprint 只做薄的一层。
- 不要以文本或字节方式编辑 .uasset / .umap。资源只通过编辑器、Unreal MCP 或 Python 修改，并列出改了哪些资源。
- 删除资源、批量改名、全部保存、改项目设置之前先问 Alex。

## 坐标和移动（必须和服务器一致）
- 1 格 = CellSize 厘米（默认 150）。UE.X = x * CellSize，UE.Y = y * CellSize，不翻转。h（弧度）= Yaw。
- 移动速度 = 每秒 3 格（MaxWalkSpeed = 3 * CellSize）。
- 碰撞照搬 web/client.js 的 blocked()/move()：墙外不能走（顶墙 → wall=true）；有活细胞的格子不能进，但能离开脚下的格子（被树挡 → blocked=true）；墙越过玩家时把玩家推回墙内 0.4 格。
- pose 约 15 Hz，站着不动也要发。

## 启动顺序
1. 在 <mind-server>/forest 运行 `node server.js`（回放：`node server.js --replay recordings/<名>.jsonl --port 8792`）。
2. 打开 Unreal Editor（Unreal MCP 自动启动）。
3. 在本项目根目录运行 `claude`，用 /mcp 确认连上。

## 编译和验证
- 编译（关闭编辑器时）：
  `"<UE>\Engine\Build\BatchFiles\Build.bat" PlanterEditor Win64 Development -Project="<path>\Planter.uproject" -WaitMutex`
- 只改函数体可以用 Live Coding；改了头文件里的类声明、UPROPERTY/UFUNCTION、.Build.cs 就完整编译并重启编辑器。
- 日志：`Saved\Logs\Planter.log`（Python 的 print 在 LogPython 分类下）。
- 每一步完成的标准：编译成功 + Play In Editor 跑过 + 读过日志里的警告和错误 + 截图。没验证过不要说完成。
- 对照：浏览器打开 http://localhost:8791/?role=viewer&debug=1，确认 UE 里的世界和网页一致。

## 和 Alex 协作
- Alex 第一次用 UE。每做完一步，用一两句话说明在编辑器里哪里能看到、怎么验证。
- 动手前先说打算改哪些文件、怎么验证，等确认。
- 每个里程碑开始前先 git commit。
- 交流用中文；代码、注释、commit message 用英文。
````

## 附录 B：调研来源

调研于 2026-11-23。部分 Epic 文档页面抓取失败，相关结论来自论坛或二手报道，正文里已标 [需验证]。

**UE 5.8 和 MCP**
- UE 5.8 发布：https://forums.unrealengine.com/t/unreal-engine-5-8-released/2729274 ，https://gamefromscratch.com/unreal-engine-5-8-released/ ，https://www.unrealengine.com/en-US/news/unreal-engine-5-8-is-now-available
- 5.8.1 热修复：https://forums.unrealengine.com/t/5-8-1-hotfix-released/2738864
- 5.9 预览：https://dev.epicgames.com/documentation/unreal-engine/unreal-engine-5-9-release-notes
- Unreal MCP 官方文档：https://dev.epicgames.com/documentation/en-us/unreal-engine/unreal-mcp-in-unreal-editor
- 用 Python 配合 AI 代理：https://dev.epicgames.com/documentation/unreal-engine/using-python-with-ai-agents-in-unreal-engine
- Epic 的 Claude Code 插件：https://github.com/EpicGames/unreal-engine-skills-for-claude-code-plugin
- Unreal MCP 实测（UE 5.8，2026 年 7 月）：https://www.pugetsystems.com/blog/2026/07/09/unreal-engine-mcp-hands-on-testing-ai-inside-the-editor/
- 连接问题讨论：https://forums.unrealengine.com/t/testing-experimental-ue-5-8-mcp-server-with-local-llms-qwen-coder-and-claude-desktop-connection-closed-issue/2729403
- Claude Code 的 MCP 配置：https://code.claude.com/docs/en/mcp
- 社区 MCP：https://github.com/runreal/unreal-mcp ，https://github.com/chongdashu/unreal-mcp ，https://github.com/flopperam/unreal-engine-mcp

**WebSockets 和 JSON**
- https://unrealcommunity.wiki/6100e8169c9d1a89e0c34563
- https://forums.unrealengine.com/t/thread-and-websockets/570838
- https://forums.unrealengine.com/t/how-to-properly-implement-iwebsocket-and-send-packets-with-high-frequency/1206501
- https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/JsonUtilities/FJsonObjectConverter

**AI 协作开发**
- 代理开发 UE 5.7 的工作流：https://codex.danielvaughan.com/2026/05/28/codex-cli-unreal-engine-5-7-game-development-mcp-servers-blueprint-agent-workflows/
- 让 AI 编码更可靠（NVIDIA）：https://developer.nvidia.com/blog/reliable-ai-coding-for-unreal-engine-improving-accuracy-and-reducing-token-costs
- AI 会弄坏什么：https://www.strayspark.studio/blog/can-ai-break-my-unreal-project
- Live Coding：https://dev.epicgames.com/documentation/en-us/unreal-engine/using-live-coding-to-recompile-unreal-engine-applications-at-runtime
- Git + LFS 管理 UE 项目：https://www.anchorpoint.app/blog/git-with-unreal-engine-5 ，https://github.com/MOZGIII/ue5-gitignore
- 输入不工作的常见原因：https://forums.unrealengine.com/t/why-inputs-may-not-work-for-a-character/2247378
- 打包失败：https://forums.unrealengine.com/t/packagingresults-error-unknown-cook-failure/2119349

**画面和镜头**
- 低分辨率像素化：https://forums.unrealengine.com/t/best-way-to-get-retro-resolution-640x480-without-antialiasing/860419 ；5.7 崩溃报告：https://forums.unrealengine.com/t/how-disable-game-upscaler-r-upscale-quality-0-in-ue-5-7/2691511
- 顶点抖动：https://forums.unrealengine.com/t/ps1-vertex-distortion-quantization-material/429611
- 复古着色器参考：https://github.com/DaveFace/UnrealRetroShaders ，https://80.lv/articles/step-back-in-time-with-these-true-retro-style-graphics-rebuilt-in-ue5
- bodycam 教程：https://80.lv/articles/tutorial-setting-up-an-unrecord-style-bodycam-effect-in-ue5 ，https://forums.unrealengine.com/t/community-tutorial-how-to-create-a-bodycam-effect-in-unreal-engine/1922846
- 镜头晃动：https://dev.epicgames.com/documentation/en-us/unreal-engine/camera-shakes-in-unreal-engine
- 后期效果：https://dev.epicgames.com/documentation/en-us/unreal-engine/post-process-effects-in-unreal-engine
- 后期材质：https://dev.epicgames.com/documentation/unreal-engine/post-process-materials-in-unreal-engine
- 黑洞材质：https://forums.unrealengine.com/t/community-tutorial-black-hole-material/1934271
- 屏幕外指示：https://forums.unrealengine.com/t/easy-offscreen-indicator-blueprint-node/21342
- 实例化网格：https://dev.epicgames.com/documentation/en-us/unreal-engine/instanced-static-mesh-component-in-unreal-engine ；HISM 自定义数据问题：https://forums.unrealengine.com/t/hierarchical-instanced-static-mesh-does-not-support-custom-data-correctly/468750

**声音**
- MetaSounds 参考：https://dev.epicgames.com/documentation/en-us/unreal-engine/metasounds-reference-guide-in-unreal-engine
- 参数不生效：https://forums.unrealengine.com/t/why-arent-metasounds-parameters-working/955696/3
- 颗粒合成教程：https://forums.unrealengine.com/t/community-tutorial-metasound-adaptive-granular-synthesis/2741080
- 并发限制：https://dev.epicgames.com/documentation/unreal-engine/sound-concurrency-reference-guide
- Quartz：https://dev.epicgames.com/documentation/en-us/unreal-engine/quartz-quick-start
