# dsh-skydive · 鲸鱼娘领航

> 把 ChatGPT **Skydive** 式的实时桌面协作体验，做成 DeepSeek Harness 的开源副驾插件：看着屏幕、听得懂话、能动手干活、随叫随停。

[![GitHub release](https://img.shields.io/github/v/release/Verisw/dsh-skydive?style=flat-square&label=release)](https://github.com/Verisw/dsh-skydive/releases/latest)
[![License](https://img.shields.io/github/license/Verisw/dsh-skydive?style=flat-square)](LICENSE)
[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-%3E%3D0.3.0--rc.2-4f7cff?style=flat-square)](https://github.com/Verisw/dsh-skydive)
[![Platform](https://img.shields.io/badge/platform-macOS%2014%2B-2b2f44?style=flat-square)](#兼容性与限制)
[![Tests](https://img.shields.io/badge/tests-70%20unit%20%2B%2032%20UI-brightgreen?style=flat-square)](docs/TESTING.md)

**[English](README.en.md) · [最新版本](https://github.com/Verisw/dsh-skydive/releases/latest) · [测试记录](docs/TESTING.md) · [素材说明](docs/ASSETS.md)**

![dsh-skydive 鲸鱼娘领航 HUD](docs/screenshot.png)

*图为本仓库无头 Chrome UI 夹具渲染的合成演示（非真实会话）。头像为原创 Q 版角色「小澜 · 鲸鱼领航员」，来源与提示词见 [docs/ASSETS.md](docs/ASSETS.md)。*

---

## 这是什么

**dsh-skydive** 不是只会待在角落卖萌的挂件，而是长在 DeepSeek Harness 里的实时桌面副驾：

- 在 DSH 顶栏放一只可爱的鲸鱼娘领航员，点开就能看到当前屏幕预览；
- 直接打字、点一下麦克风说话，或者开启**持续跟航**后像对讲机一样随时发令；
- 指令会写进你**当前选中的 DSH 会话**，由该会话已有的 Agent 和 Computer Use 能力真正去操作 Mac；
- 任务进行中再插一句，会自动变成 **steer 转舵**，不用等整轮结束；
- 她会用 `skydive_say` 冒个泡汇报进度，用 `skydive_annotate` 在预览画面上圈重点；
- 看腻了可以随时点预览、点「接管」、按双 Esc 或红色停止键叫停。

一句话：**别人给 DSH 加了宠物/记账/语音/电脑操作，我们把它们串成了一个“能干活的实时副驾”。**

## 为什么值得装

| | 你能得到什么 |
|---|---|
| 👀 **实时看屏** | 约 1 fps（可调）预览，自动跟随当前工作屏幕（前台非 DSH 窗口 → 光标所在屏 → 主屏）；ScreenCaptureKit 抓帧只在本机内存中转，不落盘、不上传第三方 |
| 🎙️ **能听会说** | 单次语音或**持续跟航**：自动分段收音 → 调用 DSH 官方语音输入转写 → 自动发令/转舵 → 继续听下一句 |
| 🧭 **边做边改** | 运行中补充会走 `steer`，鲸鱼娘立刻改方向；空闲时作为新任务 `followup` |
| ✍️ **在预览上指指点点** | 圈、框、箭头、点、带字气泡标注，最多 16 条；悬停可单独移除某条，也可一键清空 |
| 👋 **随时接管** | 点预览 / 点「接管」/ 红色停止键 / 连按两次 Esc，立刻取消当前回合 |
| ⌨️ **快捷键自己定** | 默认 `⌃⌥Space` 持续跟航、`⌃⌥M` 单次说话、`⇧⌘.` 停止当前任务；设置里点录制，按你喜欢的组合键，保存即生效 |
| 🛡️ **隐私模式** | 一键停看屏、清预览、停收音并释放麦克风，锁定相关按钮；退出后保持关闭，需手动恢复 |
| 🐳 **原创角色** | 蓝发水手领航员「小澜」，内置在插件包中，状态会有光晕、浮动、环绕、跳起撒星等动画 |
| 🧩 **可少装一个是一个** | 不需要另装桌宠或自建 Agent；装上本插件 + 启用 DSH 官方 Computer Use 即可 |

## 与 DSH 已有插件 / 能力是什么关系

DSH 已经有不少优秀能力，本插件**不重复造轮子，也不替换它们**，而是把它们组织成完整的实时桌面协作工作流：

| DSH 已有能力 / 插件 | 它本身提供什么 | dsh-skydive 在此基础上增加什么 |
|---|---|---|
| **Computer Use（`ui-cua`）** | 看窗口、点按输入、启动/操作 App、逐 App 授权 | 提供实时看屏预览、可语音下指令的交互层；实际桌面操作仍由当前会话的 Agent 调用 `cua_run_code` / `cua` 完成，权限边界完全复用 DSH |
| **语音输入（Voice input）** | DeepSeek 云端识别或本地 SenseVoice，把语音转文字 | 浏览器端单次录音，以及持续跟航的 VAD 自动分段、自动发令/转舵、全局快捷键与后台唤起 |
| **DSH 会话与 Agent** | 多会话、上下文、模型、工具调用、`followup` / `steer` / `cancel` | 把 HUD 绑定到当前选中会话；运行中自动转舵，停止/接管走 DSH 自己的会话控制 |
| **`dsh-whale-widget`（小鲸鱼记账挂件）** | 右下角桌宠、API 余额/今日消耗记账、自定义气泡/音效/角色、拖动吸附 | 可与其同时使用、互不冲突：它负责记账卖萌，**dsh-skydive 负责实时桌面干活**；本插件角色为原创立绘，不复制挂件素材 |
| **其他 DSH 插件**（subagent、terminal、worktree、timeline 等） | 各自领域的扩展能力 | 不需要卸载；鲸鱼娘只是把指令写进当前会话，当前会话原有的模型、插件与工具照常可用 |

**本插件自己的增量能力**：

- 实时预览 + 标注层 + 接管/停舵交互；
- 持续跟航（连续语音分句、自动队列/转舵）；
- 可录制、可热更新的系统级全局快捷键（Carbon 助手）；
- 后台 SSE 唤醒，DSH 失焦或最小化时照样可用；
- 隐私模式、原创 Q 版立绘、MIT 开源源码与可复现测试夹具。

## 功能一览

### 实时桌面协作

- **看屏预览**：ScreenCaptureKit 单帧助手，约 1 fps 可调；自动选择当前工作屏幕（优先前台非 DSH 窗口所在屏，其次光标所在屏，最后主屏），预览仅在 owner 同源浏览器中显示。
- **文字 / 语音发令**：输入框直接打字；麦克风走 DSH 官方语音输入，可设为转写完自动发令，或先放入输入框修改。
- **自动转舵**：当前会话运行中再补充，自动以 `steer` 插入；HUD 底部按钮从「发令」变「转舵」。
- **标注工具**：`skydive_annotate`（circle / rectangle / arrow / note / dot）、`skydive_clear`，坐标采用 0..1 归一化（兼容 0..100 百分比）；在预览上悬停任一标注会出现 ×，可只移除那一条，其余标注和播报保持不动。
- **最近发令**：HUD 顶栏历史按钮打开「最近发令」，按时间列出最近 40 条本机指令（用户原文、发令/转舵、时间与取消状态）；点一条把它放回输入框再编辑或重发，支持一键清除。只记录用户文本，不保存完整系统提示词、截图或音频；记录保存在本机 `~/.dsh/skydive/history.json`（权限 0600）。
- **电脑操作提速（默认开启）**：默认鼠标速度为「快」；HUD 首次挂载时也会自动通过 DSH 官方 `configForms` 把 `ui-cua.blockAnimations` 设为 `true`（关闭操作动画，保留静态窗口边框与虚拟指针，减少动画等待与冷却），并用本机标记记住已应用。设置抽屉里的开关仍可手动关闭，关闭后会记住选择，不会在下次挂载时被重新打开。「快」提示词要求模型在一次观察后对已确认且连续可预测的简单动作批量执行、优先键盘快捷键等低往返方式、避免为确认同一状态重复截图；关键危险动作仍须确认并核对结果。该模式是模型行为优化，不改变 DSH CUA 引擎的底层时序。
- **本机秒办通道（macOS，不经过模型/CUA）**：`打开计算器`、`打开 Safari 浏览器`、`打开 orca` 等常见 App、`打开 GitHub` 等网站直达、`搜索 xxx`（Bing）/`百度一下 xxx`/`谷歌一下 xxx`、`打开下载文件夹`/`打开桌面`、`打开 https://…`、`静音`/`取消静音`、`音量 30%`/`音量调高`/`小点声`、`现在几点`/`今天几号`/`今天星期几` 等严格匹配的小指令，由 Host 直接调用 macOS 系统 `open` / `osascript` 完成（参数数组、不用 shell），不唤醒模型、不经过 DSH Computer Use，适合真正的即时响应；最近发令里会标记为「秒办」。本地秒办失败或任何复杂/模糊任务都会自动回退到普通 Agent + CUA 流程。「快」模式还要求模型在同一轮 `cua_run_code` 里批量执行连续可预测动作，并减少播报/标注回合。
- **本机按键秒办**：`复制`/`拷贝`/`粘贴`/`剪切`/`撤销`/`重做`/`全选`/`保存`/`回车`/`删除`/`最小化窗口`/`关闭窗口` 等明确短语，通过 `osascript` 调用 macOS System Events 发送固定白名单快捷键，不经模型与 DSH CUA，零 token。
- **DeepSeek 流式快答（L2 核心，支持看屏）**：HUD 顶栏星形按钮打开「DeepSeek 快答 · 流式」，Host 直接调用 DSH 官方 `ctx.llm.stream`（`deepseek-official` / `deepseek-flash`，默认 `reasoningEffort: low`、512 输出 token 上限、紧凑 system），逐 token 通过 NDJSON 返回并在面板实时显示首字/完成耗时与输出 token；默认勾选「看屏截图」时，Host 通过 DSH 抓屏 + `ctx.attachments.saveImage` 生成持久图片附件并以 `{type:'image', attachment}` 放进 DeepSeek 请求，让模型结合当前画面回答；不经过 DSH Agent 回合，也不会伪造桌面操作。`GET /api/skydive/pilot/stream` 报告 LLM/看屏可用性，`POST` 流式调用；未提供 LLM 服务时返回 503 并由 HUD 显示错误。
- **DeepSeek 看屏多轮动作循环（L2/L0 原生）**：快答面板「执行」按钮发送 `mode:'act'`，向 DeepSeek 暴露 `skydive_local_action(utterances)` 与 `skydive_desktop_action(press/click/move/drag/scroll/key/type)` 两个工具。每轮动作输出上限 1024 tokens（避免 low reasoning 在 320 tokens 时耗尽预算导致空响应），模型可返回多个工具调用或 1–4 个有序本机短语，宿主先整批校验、对同轮完全重复的桌面动作去重后顺序执行；执行后重新抓屏并继续下一轮决策（默认最多 6 轮、上限 8 轮、每轮最多 8 个动作、整次最多 16 个动作），press/click 支持 count 1–3，无工具调用时流式输出最终汇报。NDJSON 逐个发 `action`/`desktop-action` 事件；桌面动作坐标使用最新截图实际像素，按键只开放回车/Tab/空格/删除/Esc/方向键（可带 shift），付款/删除文件/发消息/改权限/输入密码等敏感操作要求先确认并交回 DSH 桌面领航；原生键鼠需辅助功能权限，否则返回结构化错误。整个过程不经过 DSH Agent 回合。
- **macOS 原生输入/状态助手（L0/L1 基础）**：新增 `native/skydive-input.swift`（lazily 编译到 `~/.dsh/skydive/bin/skydive-input`）与 `lib/native-input.js`：支持前台状态（NSWorkspace + AX 有权限时读取窗口/AX 焦点）、运行中应用列表、移动鼠标、左/右/多击点击、拖拽（40–5000ms）、滚动、文本输入（≤1000 字符；优先 AX 焦点控件插入并回读校验，失败回退剪贴板粘贴并恢复原剪贴板；修复 CGEvent Unicode/Cmd+V 在 AppKit 文本框的兼容问题）、修饰键快捷键；所有参数在 JS 与 Swift 双侧校验、参数数组调用、无 shell。无辅助功能权限时 helper 返回结构化 `accessibility-required`，不会崩溃或假装成功。新增 Owner-only `GET /api/skydive/screen-state` 返回前台/窗口/已运行应用紧凑状态卡，供本地感知与降级使用。可选 `npm run test:native-live` 会依次启动自动关闭的独立探针窗口：AppKit 探针真机验证左击/右击/双击、拖拽、滚动、中文文本输入与剪贴板恢复；WKWebView 探针验证网页按钮点击（JS 计数 1）与 `<textarea>` 中文输入（JS 读回）及剪贴板恢复。
- **权限引导与本地状态卡**：快答面板打开时读取 `/api/skydive/screen-state`，显示当前前台应用与辅助功能授权状态（`原生键鼠已授权` / `原生键鼠未授权（辅助功能）`）；未授权时提供「打开辅助功能设置」按钮，通过本机秒办 `打开辅助功能设置`（`x-apple.systempreferences:...Privacy_Accessibility`）直达 macOS 授权面板。DeepSeek 动作循环开始时会把前台应用/bundleId/窗口/焦点状态卡作为紧凑文本附到请求，减少对纯截图的依赖。
- **DeepSeek TTS 流式朗读**：快答面板「朗读」按钮把当前回答（最多 500 字符）发送到 Owner-only `POST /api/skydive/pilot/speak`；Host 使用 DSH 官方 `ctx.textToSpeech`（需启用 DeepSeek TTS / 朗读 Bundle）`resolve` + `synthesize` 流式获取 16-bit 单声道 PCM，以 NDJSON `tts-start/audio/tts-done`（偶数对齐 PCM 分块）返回；HUD 用 Web Audio 边收边排队播放并支持停止/关闭中止，TTS 不可用或失败时显示明确提示，不会假装朗读。
- **本地 Vision OCR 状态卡（L1）**：新增 `native/skydive-ocr.swift` + `lib/ocr.js`（懒编译到 `~/.dsh/skydive/bin/skydive-ocr`）：对当前屏幕截图在本机用 macOS Vision（`zh-Hans` + `en-US`）识别文字，返回最多 80 行文字及归一化/像素边界框；Host 在动作循环每次抓屏时生成最多 24 行/1400 字符的紧凑 OCR 卡（`(x,y,w×h) 文本`）随请求附给 DeepSeek，帮助模型理解屏幕文本并以更少视觉 token 定位控件；OCR 失败不影响截图与动作，临时图片用后即删。
- **CUA 对齐的原生动作层**：参考 DSH CUA 接口（`getCapabilities/listApps/getApp/getAccessibilityTree/listActions/invoke/performAction/setValue/selectText/typeText/paste/pressKey/show/activate/getWindows/getScreenshot/mouseMove/toggleMouse/click/scroll/drag`）的「优先 AX 语义动作、坐标 fallback」原则：`skydive_desktop_action` 新增 `press`（按唯一 title/role/identifier 匹配前台 AX 控件并执行 AXPress/AXConfirm/AXOpen，后台不移动鼠标，匹配不唯一/不支持时报结构化错误）；`scroll` 支持可选 x/y 定位且 helper 显式设置事件 location；`type` 优先 AX 选区插入+回读，点击/拖拽/按键使用 hidSystemState 与合理间隔。CUA `cua` 对象本身绑定在 Agent 的 `cua_run_code` 运行时中，Host 插件无法直接调用；需要 DSH 完整 CUA 授权链路/复杂应用操作时仍通过复杂请求 handoff 交回 DSH Agent。
- **AX 辅助功能控件树状态卡（L1）**：辅助功能已授权时，`skydive-input ax` 读取前台应用 AX 树（最多 120 节点/深度 5，跳过文本值以防读取敏感输入，仅保留 role/title/description/identifier/像素框/enabled/focused）；DeepSeek 动作循环开始前把优先的 Button/TextField/TextArea/Link/CheckBox/Tab 等控件压缩为最多 14 条 `Button「标题」@(x,y,w×h)` 状态卡随请求发送，和 OCR/截图互补；未授权时自动降级为 NSWorkspace 前台信息。
- **语音直连快引擎 + 自动朗读（默认开启）**：实时交互是默认行为：单次按麦克风说话与全局持续跟航（VAD 自动分段 + DSH 语音转写）识别出的每句话都直接调用 DeepSeek `mode:'act'` 动作循环（不再发成 DSH 会话 prompt，不产生 Agent 回合）；动作/回答完成后自动通过 DeepSeek TTS 流式朗读结果。快答面板的「语音直连快引擎」开关默认勾选，手动关闭时回退原 DSH 草稿/queue/steer 行为。
- **复杂任务自动升级到 DSH Agent**：快引擎不是复杂任务的终点。动作循环达到 token 预算（`budgetExceeded:true`）、达到轮次上限、遇到 `max-tokens`/不支持的桌面动作/AX 失败，或模型明确表示需要完整桌面领航时，`act` 返回 `handoff:true` + `handoffReason` 并保留 `executed` 已完成步骤；面板显示「交给 DSH 执行」，单次语音与连续跟航模式则**自动**把「原始任务 + 快引擎已尝试/已完成的步骤 + 完整领航提示词」发回当前 DSH 会话继续（运行中 `steer`、空闲 `queue`），避免重复操作与上下文丢失。
- **L3 预算保护、遥测与一键交接**：快引擎累计调用次数/成功/错误/输入输出与缓存 token/推理字符/平均首字延迟（GET `/api/skydive/pilot/stream` 的 `last.stats` 与 `pilot.telemetry()`）；打开快答面板即可在 HUD 看到「累计 N 次 · 成功 N · 错误 N · 平均首字 Xms · 输入/输出 tokens · 截图缓存 hit/total」，每次快答结束后自动刷新；动作循环默认单任务 token 预算 32000，达到预算立即停止下一次模型调用并汇总已执行步骤（`budgetExceeded:true`）；当模型回复需要完整 DSH 桌面领航/用户确认时标记 `handoff:true`，HUD 显示「交给 DSH 执行」按钮，一键把原始请求交给原 DSH Agent queue。
- **快引擎对话记忆**：Host 内存保留最近 8 轮（最多 16 条、每条 1200 字符）用户/助手文本，单次语音、连续跟航与面板快问共享同一份上下文；每次请求把最近对话附在当前请求前，支持「把它关掉」等跨轮指代；`act` 一次多轮工具调用只记录一轮最终结果；HUD 显示「记忆 N 条」并提供「清空上下文」按钮（`DELETE /api/skydive/pilot/history`，Owner-only）。
- **流式边生成边朗读**：语音自动朗读按 NDJSON `delta` 实时切句（。！？!?；; 与英文句末标点/换行），每个 ≤160 字符的句子立即进入 TTS 队列，不等整段回答结束；共享一个 AudioContext 连续调度 PCM 片段，手动朗读与语音模式共用队列；开始录音/新请求/停止热键立即中止当前请求、清空队列并释放音频上下文。
- **质量优先的视觉策略**：默认动作循环每一轮都附完整截图，确保模型始终看到完整布局；帧缓存只避免重复保存同一附件/重复 OCR，不省略图片。可选 `omitUnchangedScreenshot: true` 仅在帧字节完全相同且本地文本上下文丰富（AX 交互控件≥3 或 OCR≥6 行）时省略重复图片并提示屏幕未变化，纯画布/游戏场景仍保留截图；`telemetry().imageOmittedRounds` 记录省略次数（默认 0）。
- **屏幕帧缓存与语音打断**：同一截图像节（SHA-256）连续出现时复用上一次附件引用、截图元数据与 OCR 状态卡，不重复 `saveImage`/OCR，本地统计 `capture: {captures, cacheHits, ocrRuns}`；开始录音、切换持续跟航、发起新请求前立即停掉正在播放的 TTS 并释放 AudioContext，避免边听边说时旧朗读串音。
- **接管与停止**：点预览、点「接管」、红色停止键或 1 秒内连按两次 `Esc`；停止由 DSH 会话取消接口处理。

### 语音与持续跟航

- **单次说话**：点麦克风开始/结束，16 kHz 单声道 WAV → DSH 官方 `remote.speech.transcribe`。
- **持续跟航**：一次开启后保持麦克风，320 ms 预录 + 能量 VAD，停顿约 0.9 秒自动切句；每句依次转写，空闲时 `queue` 发令，运行中 `steer` 转舵，然后继续听。**每次开启持续跟航后，仅第一句附带完整领航提示词，之后只发送识别出的原文**（运行中仍以 `steer` 投递），避免每句重复消耗系统提示词；重新开启或切换会话后再开启，首句会再次带上完整提示词。手动打字发令保持原样。
- **低抖动音频采集**：持续跟航优先使用独立音频渲染线程的 `AudioWorklet`（每 1024 采样批量送入 VAD），不支持或加载失败时自动回退 `ScriptProcessor`，主线程渲染不拖慢语音分段。
- **全局快捷键**：macOS 系统级 Carbon 热键；默认 `⌃⌥Space`（持续跟航开/停）、`⌃⌥M`（单次说话开/停）、`⇧⌘.`（`Shift+Command+Period`，停止当前任务）。设置里可录制新组合键（支持 Control/Option/Shift/Command + 字母/数字/Space/Period/F1–F12，至少含 Control/Option/Command 之一，三个快捷键互不相同）。全局停止键在 DSH 失焦/最小化时也生效：会停掉持续跟航/单次录音、释放麦克风并取消当前任务（接管停舵）；没有任务时只提示待命。
- **后台运行**：宿主热键助手通过 SSE 唤醒 HUD；DSH 窗口失焦或被其他 App 盖住时仍可开关持续跟航（**DSH 应用需保持运行**，退出应用后 Agent 与语音都会停止）。
- **会话感知**：持续跟航会跟随当前选中会话；切换会话自动停止并释放麦克风，避免误发到别的会话。

### 隐私与安全

- **隐私模式**：HUD 底部一键开启或设置里勾选。立即停止看屏并清空预览、停止持续跟航/单次录音、中止转写并释放麦克风；看屏/麦克风/持续跟航按钮锁定，全局语音热键也会被拦截。关闭隐私模式后看屏与麦克风保持关闭，需手动恢复。
- **权限复用**：不注入键鼠、不绕过 DSH Computer Use 的逐 App 授权、审批与审计；真实操作由 DSH 已有 CUA 完成。
- **数据边界**：预览帧只在本机内存与临时文件短暂中转，读取后立即删除；不把截图写入日志或上传第三方。语音只在明确开启录音时占用麦克风，不写音频文件；配置保存在本机；最近发令仅在本机保存用户文本、模式、时间与状态，不保存截图或音频，可随时清除。
- **模型提示词守则**：发令时要求 Agent 只依据最新截图行动、不猜坐标、不重复过期点击；船长接管或输入时立即停下，若键鼠可能仍处于按下状态先释放再观察。发送消息/邮件、删除文件、付款、提交表单、安装软件、修改账号权限前先暂停向船长确认；密码、验证码、支付信息只由你本人输入。

### 角色与界面

- 原创 Q 版鲸鱼领航员「小澜」：蓝莓渐变长发、水手贝雷帽、海军白披肩、海玻璃蝴蝶结；构建时内嵌 `assets/whale-navigator.jpg`（data URL），加载失败回退到内置矢量水手导航员 SVG。
- 顶栏胶囊 + 可展开面板，可拖动，位置和展开状态保存在浏览器 `localStorage`。
- 状态动画：待命轻浮动、倾听光环脉冲、领航环绕轨道、完成跳起撒星、停舵柔化、报错轻抖。
- 可调偏好：鼠标速度（慢/标准/快）、看屏刷新间隔、自定义规则（≤600 字）、语音语言（普通话/English/日本語）、语音自动发令、隐私模式、自定义全局快捷键。

## 安装

### 环境要求

- **DeepSeek Harness** `>= 0.3.0-rc.2`（DSH Desktop 已实测 `0.3.0-rc.2`）
- **macOS 14+**（当前实时预览与系统级全局热键仅实现 macOS；其余 HUD/语音/命令逻辑跨平台）
- 启用 DSH 的 **自动电脑操作（Computer Use / `ui-cua`）**，并按官方引导开启 macOS 辅助功能与屏幕录制权限
- 使用语音时，在 DSH 中启用官方 **语音输入**（DeepSeek 云端识别或本地 SenseVoice），并授予 DSH 麦克风权限
- 全局热键首次会调用系统自带 `/usr/bin/swiftc` 延迟编译助手（约数秒），缓存到 `~/.dsh/skydive/bin/skydive-hotkey`；没有 Swift 工具链时仍可用面板按钮手动操作

### 从 GitHub 安装

在 DSH Desktop 的 **插件 → 添加插件** 中粘贴：

```text
github:Verisw/dsh-skydive
```

非 Desktop profile 可用 CLI：

```bash
dsh plugin --profile web add github:Verisw/dsh-skydive
```

安装后在插件页确认 `dsh-skydive` 已启用，并开启 **自动电脑操作**。首次抓屏时 macOS 可能要求给 DSH 及其辅助程序屏幕录制权限。

### 本地开发安装

```bash
git clone https://github.com/Verisw/dsh-skydive.git
cd dsh-skydive
npm install
npm run build
```

然后在 DSH 插件页添加本地目录，或把该目录链接进 `~/.dsh/profiles/<profile>/package.json` 的 `dependencies` 与 `dsh.profile.bundles`，执行 `pnpm install --ignore-scripts` 并重载。

## 快速上手

1. 安装后，DSH 窗口顶部中间出现胶囊「鲸鱼娘领航 · Skydive」。
2. 点胶囊，或按 `Ctrl+Space` / `Cmd+Shift+Space` 展开面板；点击齿轮可调整偏好。
3. 在输入框输入指令并回车，例如：
   - 「把访达切到列表视图，并按修改时间排序」
   - 「打开系统设置，指出哪里能开深色模式，先别替我点」
   - 「给当前备忘录加一行：周五下午三点复盘」
4. 干活过程中再补一句，会自动转舵；想查看预览上的标注或直接接管，点画面或「接管」即可。
5. 想连续语音指挥：按 `⌃⌥Space` 或点「持续跟航」；想安静地只打字：点「隐私模式」。
6. 如需改快捷键：设置 → 领航偏好 → 点录制按钮 → 按下新组合键 → 保存偏好。

### 快捷键速查

| 操作 | 默认快捷键 | 生效范围 |
|---|---|---|
| 开合 HUD | `Ctrl+Space`；被 macOS 输入法占用时 `Cmd+Shift+Space` | DSH 窗口聚焦时 |
| 持续跟航 开/停 | `⌃⌥Space`（可在设置中改） | 系统全局（macOS，DSH 运行中） |
| 单次说话 开/停 | `⌃⌥M`（可在设置中改） | 系统全局（macOS，DSH 运行中） |
| 停止当前任务（接管） | `⇧⌘.`（`Shift+Command+Period`，可在设置中改） | 系统全局（macOS，DSH 运行中） |
| 停舵 / 接管 | 1 秒内连按两次 `Esc`，或点「接管」/红色停止键/预览画面 | HUD 展开时 |

### 关于 App 授权

每次打开新 App 出现的授权框来自 **DSH 官方 Computer Use**，按 App 单独保存。在授权卡或「插件 → 自动电脑操作 → 已保存的应用权限」点一次 **「始终允许」**，该 App 之后跨会话不再重复询问。HUD 设置里有「打开 DSH App 授权页」直达按钮。

> DSH 官方目前没有“所有 App 一键永久放行”的总开关；插件不绕过其授权层。DSH 输入框的「完全权限」与官方「自动授权审查」属于工具调用授权，与逐 App 的 Computer Use 授权是两层。

## 隐私模式与权限边界

| 场景 | 鲸鱼娘 HUD | DSH Agent（Computer Use） |
|---|---|---|
| 正常模式 | 可按设置抓主屏预览；语音仅在录音/持续跟航时启用 | 按当前会话提示词与 DSH 授权访问 App |
| 隐私模式开启 | 立刻停看屏、清空预览、停录音/持续跟航、中止转写、释放麦克风；相关按钮与全局语音热键被拦截；发令告知 Agent HUD 不看屏不收音 | 仍执行你发出的文字任务，App 访问继续受 DSH 自身授权约束 |
| 隐私模式关闭 | 看屏与麦克风保持关闭，需手动重新开启 | 不变 |

- 数据存储：偏好写入 `~/.dsh/skydive/settings.json`；抓屏帧临时目录读取后即删；语音 PCM 只在内存中转，不写音频文件；`/api/skydive/*`（除静态头像外）仅允许 DSH owner 访问。
- 隐私模式不是 DSH Agent 的“禁止截屏”强制沙箱；它约束的是本插件自己的预览与麦克风，以及通过提示词告知 Agent 的 HUD 边界。

## 工作原理

```mermaid
flowchart LR
    U[船长] -->|打字 / 语音 / 全局热键| H[鲸鱼娘 HUD<br/>浏览器 Overlay]
    H -->|语音转写| V[DSH 官方语音输入<br/>DeepSeek ASR / SenseVoice]
    H -->|/api/skydive/command| R[插件 Host<br/>会话路由 / 配置 / 状态]
    R -->|followup / steer / cancel| A[当前会话 Agent<br/>DSH 模型 + Computer Use]
    A -->|cua_run_code / cua| D[macOS 桌面 / App]
    A -->|skydive_say / annotate / clear| S[共享展示状态]
    S --> H
    K[macOS 全局热键助手<br/>Carbon] -->|事件日志 + SSE| H
    C[ScreenCaptureKit 抓帧助手] -->|/api/skydive/frame| H
```

- **Client（`src/client.jsx` → `client.js`）**：`shell.overlay` HUD、语音录音/VAD、SSE/热键、设置面板、状态机与原创角色。
- **Host（`index.js` / `lib/*`）**：注册 3 个展示型工具、owner-only 状态/配置/抓帧/命令/取消/热键路由、全局 Carbon 助手生命周期、ScreenCaptureKit 抓屏助手。
- **不新开 Agent**：HUD 只把完整 `[Skydive 实时桌面协作 · 鲸鱼娘领航]` 提示词写进当前会话的 `followup` / `steer`；模型、工具、审批与工作区都是 DSH 自己的。

## 配置项

配置文件位于 `~/.dsh/skydive/settings.json`（或 `$DSH_HOME/skydive/settings.json`），也可在 HUD 设置面板修改。

| 字段 | 默认值 | 说明 |
|---|---|---|
| `captureEnabled` | `true` | 是否允许预览抓帧（自动跟踪当前工作屏幕）；隐私模式下自动置为 `false` |
| `frameIntervalMs` | `900` | 抓帧间隔，500–5000 ms |
| `mouseSpeed` | `normal` | 鼠标速度偏好：`slow` / `normal` / `fast` |
| `customInstructions` | `""` | 自定义规则，最多 600 字符，每轮发令都会附带 |
| `voiceAutoSend` | `false` | 单次语音转写完成后是否自动发令；关闭时先放进输入框 |
| `voiceLang` | `zh-CN` | 识别语言提示：`zh-CN` / `en-US` / `ja-JP` 等 BCP-47 |
| `privacyMode` | `false` | 隐私模式；开启时强制 `captureEnabled=false` 并拦截 HUD 麦克风 |
| `hotkeyContinuous` | `Control+Option+Space` | 持续跟航全局快捷键（可由设置录制更新） |
| `hotkeySingle` | `Control+Option+M` | 单次说话全局快捷键 |
| `hotkeyStop` | `Shift+Command+Period` | 全局停止当前任务/停止录音并释放麦克风（三个热键互不相同） |

HUD 展开状态与拖动位置存储在 DSH 窗口的 `localStorage`（`dsh.skydive.expanded`、`dsh.skydive.position`）。

## 工具与 HTTP 接口

### 模型工具

| 工具 | 作用 |
|---|---|
| `skydive_say` | 更新鲸鱼娘气泡与状态（`idle`/`listening`/`working`/`thinking`/`done`/`paused`/`error`），播报截断保护 |
| `skydive_annotate` | 在预览上标注：`circle` / `rectangle` / `arrow` / `note` / `dot`，坐标 0..1（兼容 0..100），颜色 `cyan`/`amber`/`pink`/`green`/`violet` |
| `skydive_clear` | 清除标注或所有临时状态；传 `id` 只移除指定标注 |

### 同源接口

| 方法与路径 | 权限 | 用途 |
|---|---|---|
| `GET /api/skydive/state` | owner | 读取设置、标注、鲸鱼娘播报与抓屏状态 |
| `POST /api/skydive/config` | owner | 更新偏好；修改热键时热重载 Carbon 助手 |
| `GET /api/skydive/frame` | owner | 获取当前工作屏幕 JPEG 预览帧 |
| `POST /api/skydive/clear` | owner | 清空全部/临时状态；传 `annotationId` 只移除一条标注 |
| `GET\|POST /api/skydive/history` | owner | 读取最近发令记录（GET）或清除全部本地记录（POST） |
| `GET\|POST /api/skydive/pilot/stream` | owner | DeepSeek 流式快答状态（GET）与 NDJSON 增量回答（POST） |
| `GET|HEAD /api/skydive/avatar` | 同源公开 | 返回内置原创立绘 JPEG（静态资源镜像） |
| `GET /api/skydive/hotkey` | owner | 热键助手状态、当前组合与事件版本 |
| `GET /api/skydive/hotkey/events` | owner | SSE：hello 快照与实时热键事件 |
| `POST /api/skydive/command` | owner | 把指令投递到当前会话（`queue` 或 `steer`） |
| `POST /api/skydive/cancel` | owner | 取消当前会话回合（接管/停舵） |

## 与 ChatGPT Skydive 的设计定位对照

dsh-skydive 在交互设计上参考 ChatGPT Skydive 公开介绍中的产品思路，再基于 DSH 的插件能力独立实现；代码、界面和角色均为本项目原创。

| 维度 | ChatGPT Skydive（公开描述） | dsh-skydive |
|---|---|---|
| 形态 | ChatGPT macOS 独立客户端界面与系统级叠加层 | DSH Web 插件，`shell.overlay` 浮在 DSH 窗口之上 |
| 感知通道 | 官方称向模型连续流式发送桌面视频和语音 token | 浏览器约 1 fps 抓屏预览；模型通过 DSH CUA 按需截图观察 |
| 语音 | 流式语音进入模型 | 本机录音 → DSH 官方语音输入整段转写；支持单次与持续跟航分句 |
| 操作 | OpenAI 自研实时 computer-use 栈与 GPT 系列 | DSH 当前会话的模型 + `cua_run_code` / `cua` |
| 原生指针与窗口高亮 | 自绘桌面叠加层 | 复用 DSH 自带的「自动电脑操作动画」（独立原生 animator 绘制窗口高亮与虚拟反馈指针，可在 DSH 偏好设置 →「显示操作动画」控制），不重复造轮子 |
| 屏幕绘制 | 可直接叠加在 macOS 桌面上 | 标注画在 HUD 实时预览上，不覆盖其他 App 原生窗口 |
| 全局热键 | 有全局快捷键 | Carbon 系统级热键，可自定义，支持 DSH 失焦/最小化 |
| 平台 | macOS 26+ | 当前 macOS 14+（预览与全局热键） |

## 兼容性与限制

- **macOS 限定部分**：实时预览使用 ScreenCaptureKit 助手（或 `screencapture` 回退）；系统级全局热键使用 Carbon，两者当前仅实现 macOS。
- **DSH 必须运行**：把 DSH 窗口切到后台或最小化，Agent 和持续跟航仍可工作；退出 DSH 应用后都会停止。
- **App 授权由 DSH 管理**：逐 App「始终允许」一次后免重复询问；没有全局通配放行开关。系统级辅助功能/屏幕录制/麦克风权限由 macOS 设置管理。
- **说话字准依赖 DSH 语音提供方**：当前环境已验证静音回执与假麦克风完整链路，真人长时间口音识别、连续跟航中多句延迟仍建议按你的环境实测。
- **物理全局按键未自动化注入**：Carbon 助手已通过注册与事件管线验证，实际按键手感请在本机确认；面板按钮始终可用。
- **单实例 HUD，跟随当前会话**：不是每个 DSH 会话各有一只独立鲸鱼娘；切换会话会停止持续跟航并重置 HUD 的临时任务状态。各会话自己的聊天/任务上下文仍保留在 DSH 会话中。
- **原生桌面墨迹未启用**：标注绘制在 HUD 预览内，不覆盖其他 App 窗口；桌面覆盖层需额外处理输入安全与权限隔离，确认稳定前不会默认开启。
- **实时语音/视频流式模型边界**：DSH `0.3.0-rc.2` 内置官方语音输入（整段语音转文字）与 Computer Use（按需截图/操作），本插件沿用其离散 Agent 回合与持续语音分句架构，没有使用 WebRTC 全双工音视频模型。原生 companion + 可选实时模型适配器属于后续独立架构阶段，当前不会用浏览器预览来冒充。
- **隐私模式作用域**：管 HUD 自己的屏幕预览与麦克风，不越权改动 DSH Computer Use 的 App 授权。

## 开发与测试

```bash
npm install
npm run build       # esbuild 打包 src/client.jsx → client.js（ModuleLoader bundle，内嵌原创头像）
npm test            # node:test 单元 / 契约测试（默认跳过需真实抓屏的一项）
SKYDIVE_LIVE_CAPTURE=1 npm test   # 连同真实 ScreenCaptureKit 抓屏一起跑
npm run test:ui     # 无头 Chrome UI 夹具检查（真实 React + 真实 client.jsx）
SKYDIVE_UPDATE_SCREENSHOT=1 npm run test:ui   # 更新 docs/screenshot.png
npm run verify      # build + unit + package hygiene + UI fixture
```

当前验证基线（v0.4.0）：

- **70 项单元 / 契约测试**：状态/配置/标注/发令历史持久化、抓帧助手、工具与路由（含 screen-state、TTS 流式）、本机秒办指令解析/执行与回退（含 System Events 白名单按键）、macOS 原生输入助手与 Vision OCR 助手（参数校验/结果解析/临时文件清理/真实编译与截图 OCR；授权后读取窗口状态）、DeepSeek 流式服务（增量/错误/中止/懒查服务/推理强度/看屏附件/OCR 状态卡/截图内容去重复用/tool-call 组装/单动作与批量本机动作/原生桌面动作多轮闭环/禁用桌面动作整轮预拒绝/超量与非法参数拒绝/遥测聚合/token 预算/交接判定）、提示词、快捷键规范化与热键服务、语音 WAV/字典/错误映射、VAD 分段、包卫生；
- **32 项无头 UI 检查**：真实 React + `src/client.jsx` 挂载、预览/标注/发令/转舵/接管、假麦克风单次与持续跟航、单次语音默认直连快引擎并自动朗读、自定义热键录制/冲突拒绝、隐私模式锁定与恢复、最近发令回填与清除、本机秒办即时气泡、DeepSeek 快答 NDJSON 流式面板与耗时指标、快答面板「执行」动作模式结果流、流式 TTS 朗读与完成提示、语音直连快引擎自动执行并朗读（不产生 DSH prompt）、复杂请求「交给 DSH 执行」交接、快速上手指引、头像加载与回退、无第三方图片请求；
- **真实 DeepSeek 端到端任务验收（v0.5.32）**：通过临时本机调试入口调用真实 `ctx.llm.stream`：快答 1.55s；真实 `mode:'act'` 在受控探针 App 上自主完成「AXPress 任务按钮 ×2 → 点击输入框 → 输入 `完成-42`」，耗时 12.2s，探针状态 `clicks: 2`、`fieldValue: "完成-42"`、`budgetExceeded: false`。修复动作轮 maxOutputTokens 320→1024、max-tokens 错误映射、默认 6 轮/32000 token 预算、同轮重复动作去重、press count。
- **实机验证**：在 macOS 26.6.2 + DSH Desktop `0.3.0-rc.2` 中完成发令、转舵、`skydive_say/annotate/clear`、预览开关、接管/双 Esc/停止、语音往返、持续跟航后台热键唤醒、原创头像显示。详细记录见 [docs/TESTING.md](docs/TESTING.md)。

## 项目结构

```text
dsh-skydive/
├── index.js                     Host 入口：注册工具、路由、全局热键服务
├── client.js                    构建产物：DSH Web 客户端 ModuleLoader bundle
├── src/client.jsx               HUD、角色 SVG、语音/VAD、设置面板、状态机
├── lib/
│   ├── host.js                  owner 路由、静态头像镜像、工具注册
│   ├── state.js                 设置/标注/播报状态与校验
│   ├── prompt.js                领航 / 转舵提示词构造（含隐私模式说明）
│   ├── capture.js               ScreenCaptureKit 抓帧助手 + 回退
│   ├── hotkey.js                Carbon 助手生命周期、动态组合、SSE 事件
│   ├── hotkey-keys.js           快捷键规范/别名/录制与显示格式
│   ├── voice-audio.js           WAV 编码、base64、语音目录与错误映射
│   └── voice-vad.js             持续跟航的能量 VAD 分段器
├── native/
│   ├── skydive-capture.swift    macOS 单帧抓屏助手源码（自动编译缓存）
│   └── skydive-hotkey.swift     可配置 Carbon 全局热键助手源码
├── assets/
│   ├── icon.svg                 插件图标
│   └── whale-navigator.jpg      原创 Q 版鲸鱼领航员立绘
├── test/
│   ├── *.test.mjs               node:test 单元/契约测试
│   └── ui/                      无头 Chrome 夹具与交互测试
├── docs/
│   ├── screenshot.png           合成 HUD 截图（README 头图）
│   ├── TESTING.md               测试与实机验收记录
│   └── ASSETS.md                原创立绘生成记录与提示词
├── scripts/                     构建与包卫生检查脚本
├── cordis.patch.yml             DSH bundle patch
├── package.json
└── LICENSE                      MIT
```

## FAQ

**Q：为什么打开新 App 还会弹授权？怎么不再弹？**
这是 DSH 官方 Computer Use 的逐 App 授权，不是 HUD 弹的。第一次打开某 App 时选择「始终允许」，或在「插件 → 自动电脑操作 → 已保存的应用权限」里把该 App 加入允许列表，之后该 App 跨会话不再问。HUD 设置里有「打开 DSH App 授权页」直达。DSH 目前没有所有 App 一键永久放行的总开关。

**Q：DSH 窗口最小化或被其他 App 盖住，鲸鱼娘还能听吗？**
可以，只要 DSH 应用仍在运行。全局热键由宿主进程监听，通过 SSE 唤醒 HUD；退出 DSH 应用后 Agent 和语音都会停止。

**Q：快捷键冲突或想换一个？**
打开 HUD 设置 → 领航偏好 → 点对应热键的录制按钮，按下新组合键并保存。新的 Carbon 助手会自动重载并持久化。默认是 `⌃⌥Space` 与 `⌃⌥M`。

**Q：为什么叫鲸鱼娘但和右下角小鲸鱼长得不一样？**
本插件角色「小澜 · 鲸鱼领航员」为项目原创立绘，和 `dsh-whale-widget` 的小鲸鱼是两个独立作品；两个插件可以同时安装使用，互不冲突。生成来源见 [docs/ASSETS.md](docs/ASSETS.md)。

**Q：预览抓不到屏幕？**
检查 macOS「系统设置 → 隐私与安全性 → 屏幕录制」是否授予 DSH 及其辅助程序；若显示器休眠或锁屏，预览会显示错误提示，唤醒后重新打开「看屏」即可。

**Q：语音没反应 / 识别不到？**
先到 DSH 插件页启用并准备官方「语音输入」（登录 DeepSeek 云端或下载本地 SenseVoice 模型），再授予麦克风权限。持续跟航需要清晰停顿；如果开启了隐私模式，麦克风与全局语音热键会被拦截。

**Q：会保存我的屏幕、录音或密钥吗？**
预览帧临时读取后即删除，语音 PCM 只在内存中转交官方语音服务，不写音频文件；设置存本机 `~/.dsh/skydive/settings.json`。本插件不提供任何云服务，也不收集遥测。

## 贡献与反馈

- 问题与功能建议：[GitHub Issues](https://github.com/Verisw/dsh-skydive/issues)
- 发布记录：[GitHub Releases](https://github.com/Verisw/dsh-skydive/releases)
- 欢迎提交 PR：先跑 `npm run verify`，保持 `client.js` 可构建、测试通过、无机器相关路径/凭据。
- 测试环境与实机记录见 [docs/TESTING.md](docs/TESTING.md)。

## License

[MIT](LICENSE) © Verisw。内置角色与素材来源见 [docs/ASSETS.md](docs/ASSETS.md)；不包含第三方挂件的美术素材。
