# 测试与验收记录

环境：macOS 26.6.2（arm64），Node v23.11.0，DSH Desktop `0.3.0-rc.2`，profile `desktop`。

## 一、单元 / 契约测试

```bash
npm test
SKYDIVE_LIVE_CAPTURE=1 npm test
npm run verify
```

当前 `node:test` 覆盖 91 项：

- `state.test.mjs`：默认设置、边界、持久化与损坏文件恢复；自定义热键规范化/去重/持久化；隐私模式强制关闭看屏并持久化；百分比/归一化标注、类型与错误输入；16 条上限与选择性清除；快照隔离；鲸鱼娘播报（截断、mood 校验、清空）；最近发令历史（空白归一化、仅记录用户原文、取消最近一条、40 条上限、0600 持久化与重启恢复）。
- `capture.test.mjs`：JPEG SOF 尺寸解析；临时目录清理；跨平台错误；带 `SIGKILL` 的失败路径；缓存 age；`SKYDIVE_LIVE_CAPTURE=1` 时的真实 ScreenCaptureKit 助手编译+抓屏。
- `host.test.mjs`：状态/配置/抓帧/清理/最近发令/DeepSeek 快答状态与流式/看屏/TTS 等 Owner-only 路由、非 Owner 403、方法 405、截图失败 503；`/api/skydive/clear` 支持 `annotationId` 只删除指定标注且保留其它标注与播报；`/api/skydive/history` 读取/清除本地历史并拒绝非 Owner；命令成功后记录用户展示原文（不记录完整系统提示词）、取消时把该会话最近一条已发令标为已取消；本机秒办路由（命中「打开计算器」时不调用 agent/CUA、返回 quick 气泡消息并记入历史；本地秒办失败时自动回退到 followup 完整提示词）；`/api/skydive/pilot/stream` 状态/NDJSON 流（start/delta/done、耗时与 usage）、Owner-only、空输入 400、LLM 缺失 503；`/api/skydive/pilot/speak` 模拟 `textToSpeech.resolve/synthesize` 流式 NDJSON（tts-start 含 provider/voice/16000Hz PCM 元数据、audio base64 字节完整、tts-done）、Owner-only/405/空文本/超长 400、服务缺失 503；同源静态头像路由 `/api/skydive/avatar`（`auth: anonymous`）返回仓库内置 JPEG 字节、`private` 缓存头与 `nosniff`；全局热键状态与 SSE 路由（Owner-only、hello/热键事件、断开退订）；非 macOS 热键服务状态；`updateHotkeys` 规范化更新三个组合并拒绝任意重复；命令/取消路由对 `followup/steer/cancel` 的调用、空文本与未知会话校验；3 个工具注册、JSON Schema、执行结果及与共享 store 的一致性。
- `hotkey-keys.test.mjs`：快捷键别名规范化（ctrl/alt/cmd、字母/数字/Space/Period/F1–F12、修饰键顺序）、非法/不安全组合拒绝（仅 Shift+字母、Enter、未知修饰键）、键盘事件到规范组合的映射与显示格式（⌃⌥Space、⇧⌘.）。
- `quick-actions.test.mjs`：严格整句解析本机秒办指令（中文/英文 App 别名、网站直达、Bing/百度/Google 搜索、下载/桌面/文稿文件夹、URL、静音/取消静音、音量 0–100 与相对音量步进、时间/日期/星期、macOS System Events 白名单快捷键如复制/重做/回车/最小化窗口、`打开辅助功能设置` 直达 macOS 隐私授权面板）；模糊/含注入/超长/非 http(s) 输入返回 null 交给 Agent；执行器只用参数数组调用 macOS `/usr/bin/open` 与 `/usr/bin/osascript`，相对音量先读取当前值并夹取到 0–100，按键动作验证固定 key/mods 后生成 AppleScript，非法 key/mods 返回 null，失败返回 `ok:false` 供宿主回退。
- `native-input.test.mjs`：macOS 原生输入包装器的坐标/按钮/次数/拖拽时长/滚动整数/keyCode/修饰键/文本长度与 NUL 校验（非法参数在 helper 调用前拒绝）；move/click/drag/scroll/key/type/state/windows argv 与 executeDesktopAction 分发；helper 结构化错误与 malformed/throw 解析；真实编译 Swift helper 并运行只读 `state`/`windows` 冒烟，断言可信状态与已运行 DeepSeek Harness。
- `AX 控件树状态卡`：`native-input.test.mjs` 覆盖 `accessibilityTree({maxNodes,maxDepth})` 参数校验与 argv、真实编译后读取 AX 树（可信时返回 elements/count，未授权返回 accessibility-required）；`deepseek-stream.test.mjs` 注入带 `axElements` 的 stateReader，断言提示词只包含优先交互控件（`可交互控件：Button「Send」@(10,20,80×30)`）并过滤菜单栏项。
- `ocr.test.mjs`：macOS Vision OCR 包装器解析 helper 结果/错误/坏 JSON、`formatOcrCard` 行数与字符边界、`recognizeImageBuffer` 临时文件存在后清理、真实编译 Swift OCR 助手并识别 `docs/screenshot.png`（2160×1350、>5 行、像素坐标、包含 deepseek/skydive）。
- `deepseek-stream.test.mjs`：`ctx.llm.stream` 请求形状（`deepseek-official`/`deepseek-flash`/默认 low reasoning/512 输出上限/紧凑 system/用户消息）、text-delta 增量与首字/完成耗时、usage 透传、终止错误/中止/抛出 TRANSPORT、缺失服务/空输入/空响应、懒查 LLM 服务与推理强度覆盖；看屏流式：真实抓屏返回的 JPEG buffer 经 `attachments.saveImage` 保存为附件、用户消息含 `{type:'image', attachment}`、结果带截图尺寸，缺失看屏服务/capture 失败返回结构化错误；tool schema 透传与 `tool-call-delta` 组装；动作循环：暴露 `skydive_local_action` 与 `skydive_desktop_action` → 白名单 quickRunner 或注入 desktopRunner 执行 → `action`/`desktop-action` 事件 → 重新抓屏并继续多轮决策；最多 4 个有序短语整批预校验后按序执行、原生动作多轮（click → 重新抓屏 → type → 重新抓屏 → 文本汇报）、maxRounds 截断后的结果汇总；禁用桌面 keyCode/修饰键与同一轮中任一非法动作都会在整轮执行前拒绝；注入 stateReader 时提示词带本地状态卡（前台应用/bundleId/窗口）；注入 OCR 时提示词带本地 OCR 状态卡（(x,y,w×h) 文本）与 `result.ocr`；无工具调用直接回复、未知动作 unsupported-action、非法 JSON invalid-action-arguments、超过数量 too-many-actions 均在执行前拒绝。
- `DeepSeek 遥测/预算/交接`（同在 `deepseek-stream.test.mjs`）：多次 `stream` 后 `telemetry()` / `snapshot().stats` 聚合 calls/ok/errors、input/output/total/cache tokens、平均首字延迟与 lastError；`act` 超过 `maxTotalTokens`（测试 100）后不再发起下一次模型请求，返回 `budgetExceeded:true`、已执行步骤与 usage；模型回复完整桌面领航/交给 DSH/确认时返回 `handoff:true`、`handoffReason:'dsh-agent'`。
- `屏幕帧缓存与语音打断`（同在 `deepseek-stream.test.mjs` / `src/client.jsx`）：`streamWithScreen` 对相同截图字节（SHA-256）连续调用时复用附件引用与 OCR 结果，`capture` 统计 captures/cacheHits/ocrRuns 正确；截图字节变化后重新 saveImage/OCR；客户端开始录音、切换持续跟航、发起新请求前调用 `pilotStopSpeechRef` 停止 TTS。
- `视觉质量优先与可选省略`（同在 `deepseek-stream.test.mjs`）：默认未变化富文本场景第 2 轮仍保留 image block、提示词写「最新屏幕截图已附上」、`imageOmittedRounds=0`（帧缓存仍避免重复 OCR）；显式 `omitUnchangedScreenshot:true` 且 AX 交互控件≥3/OCR≥6 行时第 2 轮只有 text block、提示词注明未重复附截图、`imageOmittedRounds=1`；文本稀疏画布场景即使显式开启也仍附 image。
- `快引擎对话记忆`（同在 `deepseek-stream.test.mjs` 与 `host.test.mjs`）：跨 `stream` 请求携带最近用户/助手对话；显式 `history:[]` 不读写已存记忆；10 轮后历史裁剪为 16 条（起点 q2、末尾回复13）；`clearHistory()` 清空；`act` 两轮工具调用只记录 1 轮用户/最终助手（historyLength=2）；host `/api/skydive/pilot/history` GET/DELETE Owner-only 与 `/pilot/stream` GET status.historyLength 断言；UI 面板显示记忆条数并能点击「清空上下文」触发 DELETE 并把记忆更新为 0 条。
- `CUA 对齐的 AXPress/定位滚动`（`native-input.test.mjs` + `deepseek-stream.test.mjs`）：`pressElement({title,role,identifier})` argv 与参数校验；`scrollPointer({x,y})` 同时提供校验与 argv；`skydive_desktop_action` 新增 press 工具枚举/schema/description/校验/描述（`AX 触发 Button「发送」`），located scroll x/y 校验；测试覆盖两个工具调用（press + scroll x/y）成功执行及缺 title/identifier 的 press 整轮预拒绝；真机 native 探针通过 helper `press "Probe Click" "AXButton"` 触发 NSButton AXPress（clicks=2）并用 `scroll 120 0 cx cy` 定位滚动（lastScrollY=120）。
- `真实任务效果修复`（`deepseek-stream.test.mjs`）：动作轮 `maxOutputTokens` 1024、`maxRounds` 默认 6/上限 8、`maxTotalTokens` 默认 32000；推理耗尽时 finish `max-tokens` 返回明确 `code:'max-tokens'`（不再误报 empty-response）；同轮重复桌面动作去重（两个相同 type 调用只执行 1 次）；press 支持 count 1..3 并做 1..3 校验；对应真实 DeepSeek E2E 验收见下方记录。
- `复杂任务自动交接`（`deepseek-stream.test.mjs`、`host.test.mjs`、无头 UI）：`act` 预算耗尽返回 `handoff:true/handoffReason:'budget-exceeded'/handoffRecommended:true` 且保留已执行步骤和 `budgetExceeded:true`；轮次耗尽返回 `handoffReason:'rounds-exhausted'` 并保留步骤；已执行部分步骤后模型说需要完整桌面领航也会触发 handoff；host `/pilot/stream` 的 `done` 带 `handoffRecommended`，`error`（如 max-tokens、桌面动作失败）带 `executed` 与 `handoff:true`；单次语音「复杂交接」自动发送 prompt，包含原任务、已执行步骤（AX 触发任务按钮 ×2 / 输入文字「完成-42」）及完整领航提示词；手动面板交接同样带已执行步骤上下文。
- `精确标签直通、语义目标、预热与阶段计时`（`deepseek-stream.test.mjs`、`host.test.mjs`、无头 UI）：`parseExactLabelCommand` 覆盖「请帮我点击「任务按钮」两次」「点一下计算器」、拒绝风险词发送/删除与无效「点一下」；唯一 AX 标签走 AXPress（count=2）零模型调用、零 token、返回 `fastPath:'exact-label'` 并记 `fastPathHits=1`；AX 同名歧义与风险标签回退模型；OCR 唯一文本坐标点击中心；`prewarm({withScreen:true})` 预抓帧/OCR 后正式请求命中缓存；模型传入 `targetId:E1/E2` 时分别解析为 AXPress 与控件中心坐标点击、每轮动作后刷新状态卡并要求 `E#` 来自最新观察，未知 E9 返回 invalid-desktop-action；host `/pilot/prewarm` Owner-only POST 与 done 事件透传 `fastPath`/`timings`；UI 语音测试确认转写前触发 `pilot-prewarm`。
- `Gemini Live 全双工适配与工具执行`（`gemini-live.test.mjs`、`host.test.mjs`、无头 UI）：setup 声明 native audio、输入/输出转写、4 个实时工具；setupComplete 前音频排队、之后以 `realtimeInput.audio`(16 kHz PCM) 发送、`realtimeInput.video`(JPEG) 推送画面、`clientContent` 文本输入；解析 input/output transcription、24k PCM audio、interrupted、turnComplete、usage、sessionResumption；toolCall 顺序执行 `skydive_desktop_action` / `skydive_local_action` / `skydive_annotate` / `dsh_computer_use` 并回传匹配 id 的 functionResponses，非法参数与未知工具返回结构化错误；上游 close 收敛状态并广播 stopped/error；`createDshDelegate` 对当前会话 `followup/steer` 派发含 DSH 官方 Computer Use 指令的委托并记录 taskId；host 7 条 `/api/skydive/realtime/*` 路由 Owner-only、方法/状态码/NDJSON snapshot+stopped/音频与配置；UI 验证真实音频采集上传、全双工字幕渲染与停止清理。
- `结构化观察、确定性排序、批量动作与 DSH 结果回注`（`desktop-observer.test.mjs`、`gemini-live.test.mjs`、`host.test.mjs`）：observer 返回前台 app/window、AX `E#` 与 OCR `O#` 像素坐标并处理 OCR 失败回退；`parseHumanNumber` 覆盖 657.2万/735.4万/1.2亿/12.3k/1,234/4.5M 与非法文本；`rankValueItems` 降序/升序 winner 与 invalid 列表；Gemini toolCall 依次调用 `skydive_observe` / `skydive_rank_items` / `skydive_desktop_batch`，校验所有动作后再执行、任何一步失败立即停止后续，成功/失败均回传对应 id；`notifyDshReport` 把 taskId+结果文本通过 clientContent 注入实时会话；`skydive_report` 工具调用 runtime.onTaskReport 并处理无活跃会话。
- `prompt.test.mjs`：完整领航与 `steer` 转舵指令、速度/自定义规则注入（「快」模式包含同一轮 `cua_run_code` 批量执行/优先键盘快捷键/避免同状态重复截图/减少播报与标注回合，同时保留敏感动作确认）、隐私模式说明注入（完整/转舵）、敏感操作确认、只依据最新截图/不猜坐标/不重复过期点击、船长接管与键鼠释放规则、空输入与长度上限。
- `package.test.mjs`：在 mock `window.__ModuleLoader__` 中加载构建后的 `client.js`，验证模块 id 与 `apply/inject` 导出；manifest 与 bundle patch 接口。
- `voice.test.mjs`：16 kHz 单声道 16-bit PCM WAV 头与采样/削波、长录音 base64 规范化、云端/本地 provider 语言提示选择、所有准备阶段（ready/standby/unavailable/unprepared/failed/downloading/loading）、已知语音错误码的中文可操作提示。
- `voice-vad.test.mjs`：能量 RMS；320 ms 预录保留；两帧起点与尾部静音切句；过短噪声丢弃；超长独白自动切段；重置后可继续下一句。

已记录结果（v1.1.0）：

- 标准验证：单元/契约 90 pass / 0 fail / 1 skipped（实时抓屏默认跳过），无头 UI **10 项全过**，包卫生检查通过。
- 真实快引擎提速与语义目标验收（v0.5.34）：受控 SkydiveTaskProbe App 前台，真实 `pilot.act`：①「点击「任务按钮」两次」命中 AX 唯一标签直通：`fastPath:'exact-label'`、`modelMs:0`、usage 0 tokens、总耗时 1.17s（captureMs 918 / stateMs 103 / actionMs 145），探针 `clicks:2`；②原始完整多步任务（真实 DeepSeek 视觉循环，状态卡 E# 引用 + 每轮刷新）完成：13.08s，`clicks:2`、`fieldValue:'完成-42'`、`budgetExceeded:false`，stage timing capture 2326 / state 399 / model 9733 / action 620 ms。临时调试入口与探针已移除。
- 真实 Gemini Live 全双工协议验收（v0.6.0，真实 key，`gemini-3.8-live`）：①WebSocket setupComplete；②真实 16 kHz 语音分片触发 `voiceActivity`、输入转写、24 kHz 音频回包（约 316 KB）和输出转写；③真实 JPEG 帧 + 语音询问画面颜色，模型回答「红色」；④强制 function call 返回 `skydive_test_tool{"text":"你好"}`，toolResponse 被接受；⑤完整 `createGeminiLiveService` 端到端（合成 JPEG 画面 + 真实 Gemini API + 真实音频）：10.27s 内 `ready`、发送 9 帧、识别语音并调用 `skydive_desktop_action`（`count:2`, `role:AXButton`, `title:"任务"`），工具结果 `ok:true`、tokens 5137；真实原生执行器沿用 v0.5.34 已通过的 SkydiveTaskProbe 真机验收。
- 真实 Gemini 结构化观察 + 确定性排序验收（v0.6.1，真实 key，`gemini-3.8-live`）：音频指令后模型依次调用 `skydive_observe`（返回 6 条排行榜 OCR 行 + AX 控件）与 `skydive_rank_items`（传入 6 条 `{id,label,valueText}`），宿主 parse 中文单位并排序，winner 为 `O2`「雨爱，但是冻雨」`735.4万`（7,354,000），response 中 `invalid=[]`；模型开始播报最高播放量结果。该次探针耗时 16.14s 包含完整 14.6s 语音/静音发送，不作为端到端延迟基准。
- 带真实抓屏验证：桌面解锁后 `SKYDIVE_LIVE_CAPTURE=1 npm test` 91 项全部通过；真实 ScreenCaptureKit 抓屏临时文件读取后删除。
- Carbon 热键助手修复版持续编译/ready 冒烟；真实物理按键由用户在 DSH 中确认。
- 包卫生检查 `scripts/check-package.mjs` 扫描代码/文档中的本机绝对路径与常见凭据模式，并用 `vm.Script` 校验 client bundle 可解析。

## 二、无头 Chrome UI 夹具

```bash
npm run test:ui
# 或连同单元测试与包检查：
npm run verify
```

`test/ui/fixture-entry.jsx` 使用真实 React 19 + 真实 `src/client.jsx`，模拟 DSH 的 slot 注册、当前会话 observable、`/api/skydive/*`（含 `command`/`cancel`/quick 响应、`history`、`screen-state`、`pilot/stream` NDJSON 含 answer/act 模式、`pilot/speak` PCM 分块流、`hotkey`、`config`）以及 DSH 语音 Remote（`remote.speech.catalog/transcribe`）；角色素材由 esbuild 的 `dataurl` loader 在构建时打进测试包。`pluginNavigation` 夹具记录 `openItem('ui-cua')` 调用；`configForms` 夹具提供 `ui-cua` 的 `blockAnimations` 偏好。屏幕预览是浏览器 Canvas 合成的演示桌面，不读取真实屏幕。无头 Chrome 以 `--use-fake-device-for-media-stream` 与 `--use-file-for-fake-audio-capture` 提供确定性假麦克风：假音频含 1.0/0.8/0.9 s 的 330 Hz 音段与 >0.9 s 的静音间隔；单次录音走 `getUserMedia → MediaRecorder → AudioContext.decodeAudioData → OfflineAudioContext → encodeWave`，持续跟航走常驻 Web Audio PCM/VAD → `encodeWave`。夹具还用假 `EventSource` 模拟宿主热键 SSE。角色主图使用仓库内置原创 Q 版立绘，加载失败回退到内置矢量 SVG；不模拟或请求第三方挂件角色图片。测试运行 **31 项检查**：

1. React + client.jsx 夹具可启动，没有 boot error。
2. 折叠态鲸鱼娘胶囊可见，含「鲸鱼娘领航」「Skydive」。
3. 胶囊与展开 HUD 的 `<img>` 都使用仓库内置 `assets/whale-navigator.jpg` 打包出的 `data:image/jpeg;base64,...` 并加载成功（`naturalWidth > 0`，alt 为「小澜 · 鲸鱼领航员」）；展开卡片的宽度/高度在视口内，欢迎气泡渲染。
4. 1920×1080 预览按 16:9 显示，带「看屏中 / 本机内存中转」标签。
5. Enter 通过 `/api/skydive/command` 发出 `mode:'queue'` 指令，进入当前 demo 会话，正文含完整鲸鱼娘领航指令。
6. `skydive_say` 对应的播报进入气泡；3 个 SVG 标注（圈/箭头/带字气泡）出现在预览上，页脚显示「鲸鱼娘标了 3 处」。
7. 运行中再次 Enter 以 `mode:'steer'` 发送并包含「实时转舵」，气泡切到「收到转舵」。
8. `done` 播报和会话 settle 后切到完成姿态，鲸鱼娘跳一下、出现星星。
9. 点击语音按钮进入 `listening`，从假麦克风录制约 1.9 秒后停止；转写请求带 `providerId: 'deepseek-asr'`、`language: 'auto'`，base64 解码为合法 RIFF/WAVE、16 kHz、单声道、16-bit PCM 且含非零信号；转写文本插入 HUD 输入框，气泡提示已写入。
10. 语音服务返回 `quota-exceeded` 时，气泡显示「额度或余额不足」的可操作提示，原草稿保持不变。
11. 设置抽屉的「快速上手与自查」可展开并包含本地历史说明与 DSH 自动电脑操作动画说明；首次挂载默认自动把模拟的 DSH `configForms.get('ui-cua')` 中 `blockAnimations` 切为 `true` 并写入本机标记，打开设置时复选框为选中；手动取消后复选框保持关闭（等待 1.7 秒不被默认逻辑重新打开），再次勾选可恢复 `true`；保存鼠标速度、刷新间隔、语音语言、自定义规则、语音自动发令；顶部速度 chip 同步。
12. 录制/保存自定义热键并验证隐私模式：三个热键录制按钮中，前两个分别录制 `Control+Alt+V` 与 `Control+Shift+F8`，停止键默认显示 `⇧⌘.`；重复组合被拒绝并提示「全局快捷键需要不同的组合」；点击「打开 DSH App 授权页」触发 `pluginNavigation.openItem('ui-cua')`；保存后配置写入示例后端（`Control+Option+V` / `Control+Shift+F8` / `Shift+Command+Period`）并更新底部快捷键提示。点击「隐私模式」后 `privacyMode=true` 且 `captureEnabled=false`，预览出现隐私盾、麦克风/看屏/持续跟航锁定；此时全局 `continuous` 热键事件不产生新转写；关闭隐私后看屏保持关闭，手动点「看屏」恢复为 `captureEnabled=true`。
13. 关闭「看屏」后图片卸载并显示闭眼占位，再开恢复预览。
14. 悬停点击某条标注的 × 只移除该条（`sd-1`），其余 `sd-2`/`sd-3` 保留并提示「已移除这条标注」；再点「清标注」清空剩余 SVG 标注并更新气泡。
15. 点预览画面触发 `cancel`，卡片进入 `paused`，气泡显示「船长接管」。
16. 输入框内连按两次 Esc：第一次失焦，第二次取消任务。
17. 红色停止键取消当前任务但不关闭面板。
18. 按住顶栏拖动卡片，位置变化并写入 `localStorage`。
19. 资源列表不含第三方角色图片请求（`dsh-whale`/`DSniang`）；模拟内置头像加载失败后，出现原创矢量 SVG 回退（`.sd-pilot-art .sd-tail`）并移除失败的 `<img>`；构建后的 bundle 不含第三方素材 URL 且包含内嵌的 `data:image/jpeg;base64,`。
20. 假 SSE 发出全局 `continuous` 热键事件：HUD 进入持续跟航，无需点击麦克风；验证创建了 `skydive-pcm-capture` AudioWorkletNode（不支持时自动回退 ScriptProcessor）；假音频自动切成至少两句并生成合法 WAV；首句带完整 `[Skydive 实时桌面协作 · 鲸鱼娘领航]` 提示词并以 `queue` 自动发令；第二句在任务运行中仅发送识别原文「把设置打开」，以 `steer` 投递且不含 `Skydive`/`实时转舵`/`船长` 等系统提示内容；再发一次 `stop` 全局热键：持续跟航停止、活动任务被取消（cancel 调用与 running=false）、气泡变「船长接管」、麦克风释放后不再产生新转写。
21. 收起按钮与 `Ctrl+Space` 可折叠/展开（真实窗口另有 `Cmd+Shift+Space` 兜底）。
22. 点击顶栏历史按钮加载最近发令：最新一条是已取消的转舵「把设置打开」，列表只含用户原文、不含完整系统提示词；点击条目把它回填到输入框且不自动发送；清除记录后列表为空并显示空状态提示。
23. 发出「打开计算器」时夹具返回本机秒办 quick 响应：气泡立即显示「秒开」，输入框清空、不触发 `prompt` 事件、不唤醒 Agent（running 保持 false）；打开最近发令可见该条标记为「秒办」。
24. 点击顶栏星形按钮打开 DeepSeek 快答面板，读取 screen-state 显示 `前台：DeepSeek Harness` 与 `原生键鼠未授权（辅助功能）` 并提供「打开辅助功能设置」按钮；「看屏截图」复选框默认选中；输入问题后夹具收到 `withScreen: true` 并返回 NDJSON 流：输出区逐字显示「你好，船长！」，指标区显示 `deepseek-flash`、首字 9ms、完成 42ms、6 输出 tokens；不触发 `prompt` 事件、不唤醒会话 Agent。 同时 `skydive-pilot-stats` 显示累计遥测：`累计 3 次 · 成功 3 · 错误 0 · 平均首字 11ms`、`输入 100 / 输出 40 tokens`、`截图缓存 1/3`。
25. 在快答面板输入「打开计算器」并点「执行」：夹具收到 `mode:'act'` 的请求，返回 `action` 事件与流式汇报；动作行显示「已执行：打开计算器 → 秒开 计算器 啦～」，输出区显示汇报文本，不触发 `prompt` 事件。
26. 动作结果出来后点「朗读」：HUD 请求 `pilot/speak`，接收 `tts-start`（DeepSeek TTS/stella/24000Hz）与 base64 PCM 音频分块，经 Web Audio 播放，状态从正在播放变为「朗读完成～」；不触发 `prompt` 事件。
27. 「语音直连快引擎」默认选中（实时为默认行为）；传统 DSH 连续语音测试先临时取消勾选以验证回退路径，随后重新勾选。发 `continuous` 热键：假麦克风识别出的语音直接调用 `pilot/stream` 的 `mode:'act'`（不新增 DSH `prompt` 事件），完成后自动调用 `pilot/speak` 朗读；随后 `stop` 热键关闭持续跟航。
28. 输入「帮我拖拽窗口」点「快问」：夹具返回 `handoff:true` 文案，面板显示「交给 DSH 执行」；点击后关闭快答面板并向原 DSH `/api/skydive/command` 发送 queue 请求（包含原始请求文本）。
29. 单次按麦克风说话（默认语音直连快引擎开启）：假麦克风录音转写后直接调用 `pilot/stream` 的 `mode:'act'` 并自动 `pilot/speak` 朗读；不产生 DSH `prompt` 事件。
30. 构建后的 client bundle 不含 `dangerouslySetInnerHTML`。
31. 整个流程无未捕获页面异常或控制台错误。

生成的合成截图在 [screenshot.png](screenshot.png)（由 `SKYDIVE_UPDATE_SCREENSHOT=1 npm run test:ui` 更新）。它使用假会话、合成桌面和本仓库内置的原创 Q 版立绘，不含用户真实数据，可安全公开。

## 三、实机端到端验收（DSH Desktop）

状态：**已执行（2026-12-16）**。安装期间桌面曾自动锁屏，Computer Use 返回 `SESSION_LOCKED`，`screencapture` 与 ScreenCaptureKit 也因显示器休眠失败；用户解锁后重新验收。锁屏期间界面会显示结构化错误与「再试一次」，画面恢复后自动清除错误并继续轮询，这一恢复路径在实机出现过一次并自动恢复。

| 项目 | 预期 | 结果 |
|---|---|---|
| 插件加载 | host 通过 desktop profile 热重载成功；模型工具清单实时出现 `skydive_say` / `skydive_annotate` / `skydive_clear`；DSH 顶栏出现鲸鱼娘胶囊（真实截图确认） | 通过 |
| 展开/收起 | 点击胶囊展开；点击右上箭头收起；`Cmd+Shift+Space` 在真实 DSH 中收起并再次展开。`Ctrl+Space` 经 CUA 注入时被 macOS 输入法快捷键占用，未触发插件；已保留为默认并新增兜底快捷键 | 通过（兜底键实测；Ctrl+Space 实机路径未验证） |
| 实时预览 | ScreenCaptureKit 单帧助手成功抓取 1920×1080 桌面壁纸；排除 DSH 自身窗口与浮层后预览无递归镜像；「看屏中/看屏已关」切换后占位出现/画面恢复 | 通过 |
| 鲸鱼娘状态 | 待命（蓝白常态）、领航（流汗+扫描线）、完成（闭眼笑+星星）、已停舵（叉叉眼）四种姿态在真实 DSH 中切换；客户端重载后旧的 working 播报不再误复活任务状态 | 通过 |
| 角色外观 | 顶栏胶囊与展开 HUD 显示构建时内嵌的仓库原创 Q 版立绘「小澜 · 鲸鱼领航员」（蓝发白贝雷帽、大眼、白披肩）；展开面板为圆形水手徽章头像、环形光晕与白色对话气泡；真实 DSH 中已确认替换显示，无头夹具与构建产物确认无 `/dsh-whale/image.png`、`DSniang` 等第三方角色图片请求/地址；来源见 [ASSETS.md](ASSETS.md) | 通过（真实 DSH 截图 + 无头截图 + 构建检查） |
| 持续跟航 / 全局热键 | 宿主热键服务已编译并启动 `skydive-hotkey`（两枚 Carbon 全局热键均注册成功，宿主进程运行）；向本地热键事件日志写入事件后，经宿主 SSE 实时唤醒 HUD：出现「持续跟航中」、粉色麦克风/停止跟航按钮与开启提示；再次事件后恢复待命并释放麦克风。先把 Finder 切到前台（DSH 失焦）再触发 `continuous` 事件，再切回 DSH 确认 HUD 已进入持续跟航 —— 验证后台唤醒。自动化工具不能向系统全局热键注入物理按键（shell 无辅助功能授权，`osascript`/CGEvent 被系统拒绝），因此真实手指按 `⌃⌥Space` 仍建议人工确认；连续语音在后台的自动转写/发令链路由无头夹具完整验证。**后台指 DSH 仍运行但窗口失焦或最小化；退出 DSH 应用后不会继续。** | 通过（热键助手注册 + SSE 后台事件管线 / 无头自动收音发令；物理按键未自动注入） |
| 自定义快捷键 / 隐私模式 / App 授权入口 | 新参数版 `skydive-hotkey` 在真实宿主中重新编译并以 `log Control+Option+Space Control+Option+M` 启动；另用独立冒烟进程验证自定义 `Control+Option+V` / `Control+Shift+F8` 可注册并输出 ready。无头 UI 夹具完整验证录制、别名规范化、重复冲突拒绝、保存、隐私模式锁定看屏/麦克风/持续跟航与热键拦截、退出隐私后手动恢复看屏，以及 `pluginNavigation.openItem('ui-cua')` 入口。DSH 官方 `dsh-cua` 源码确认 App 授权按 App 持久化为 `always`（UI 文案「始终允许」），没有全局通配授权接口；HUD 设置增加按钮直达该页并给出说明。**真实 DSH 中点击录制/隐私按钮未自动化执行**，由夹具覆盖；实际物理按键仍建议人工确认。 | 通过（真实宿主 helper 编译/启动 + 自定义参数冒烟 + 无头 UI 全流程；真实界面点击未自动化） |
| 多屏抓取 / AudioWorklet / 单条标注移除 | v0.4.2 重新编译的 `skydive-capture` 在本机双屏环境（内建 2560×1664 + 外接 1920×1080）成功按当前工作屏选取并输出 1920×1080 JPEG；宿主路由单测验证 `annotationId` 只移除一条并保留其它标注与播报；无头 UI 夹具验证单条移除控件、剩余标注、清空以及持续跟航实际创建 `AudioWorkletNode`。 | 通过（Swift 编译抓帧实测 + 单元/契约 + 无头 UI） |
| 全局停止快捷键（v0.5.0） | 三参数热键助手编译成功，以 `Control+Option+Space / Control+Option+M / Shift+Command+Period` 启动并输出 ready；无头 UI 夹具通过 `stop` SSE 事件验证停止持续跟航、取消活动任务/释放麦克风，并验证三热键录制/冲突/持久化。真实物理按键仍建议人工确认。 | 通过（Swift 冒烟 + 单元/契约 + 无头 UI） |
| 指令发送 | 在真实 HUD 输入任务并回车；主会话出现完整 `[Skydive 实时桌面协作 · 鲸鱼娘领航]` 消息；HUD 切到「领航中」，按钮变「转舵」，出现停止键与扫描线 | 通过 |
| 工具链 | 当前会话 Agent 收到 steer 后实际调用 `skydive_say`（开始计时）与 `skydive_annotate`（中央青色圆圈）；HUD 气泡实时显示播报，预览出现圆圈，页脚显示「鲸鱼娘标了 1 处」；「清标注」后圆圈消失 | 通过 |
| 真正桌面操作 | 测试任务要求打开计算器；用 `/usr/bin/open -a Calculator` 成功拉起（进程存在）并随后退出，`skydive_say(done)` 让 HUD 显示完成。**注意**：`cua.getApp('com.apple.calculator').launch()` 在 CUA/DSH 授权等待中超时 120 秒（未出现用户确认），所以「CUA 启动新应用」本身未完成验证；CUA 的窗口截图、窗口定向点击/输入在同日流程中均实际可用 | 部分通过 |
| 转舵 | HUD 发令命中当前运行中会话时自动用 `mode:'steer'`；主会话收到 `[实时转舵]` 用户消息，HUD 气泡切「收到转舵！鲸鱼娘马上调整航向～」，按钮为「转舵」 | 通过 |
| 接管/停止 | 另建空闲会话，从 HUD 发出「计时巡检」任务后点「接管」：新会话主聊天显示「已停止」，HUD 切「已停舵」；新会话再次发令后用 CUA 连按两次 Esc：同样停止并切「已停舵」 | 通过（「接管」与双 Esc；停止按钮与点预览接管由无头 UI 夹具覆盖） |
| 设置与持久化 | 展开真实设置抽屉，鼠标速度/刷新/语音语言/自定义规则/语音自动发令控件齐全；「看屏」开关多次写入 `/api/skydive/config` 并反映到磁盘设置。其余字段的保存由无头 UI 夹具与状态单元测试覆盖 | 通过 |
| 语音 | HUD 麦克风 → DSH 官方语音输入（DeepSeek 云端识别，自动语种）→ 插回草稿或自动发令。真实 DSH 实机：点击麦克风后进入「倾听中」，再点后录音停止并成功拿到云端转写回执；当时环境静音，转写文本为空，气泡正确提示「没听清船长说了什么，再点麦克风说一次？」；无错误气泡。Chrome 假麦克风夹具验证了非零音频 → 16 kHz 单声道 16-bit WAV → 文本插入；失败码（如额度不足）验证了可操作提示且不破坏草稿。**实际开口说话的字准未在当前环境人工核验** | 通过（链路与静音回执通过；真实说话字准待人工确认） |
| 控制台/进程 | 通过 CUA 真实截图与主会话文本确认无崩溃；本地 `skydive-capture` 临时目录在抓屏后清理；Node 单测验证无残留 | 通过（无远程 DevTools 控制台检查） |

### 实机过程中发现并修复的问题

1. **浏览器 `ctx.remote.session.prompt` 从 HUD 调用一直 pending**：HUD 改为同源 POST `/api/skydive/command` 与 `/api/skydive/cancel`，Host 侧用 `ctx.agents.get(id).followup/steer/cancel` 直接投递并立即返回回执。修复后在真实 HUD 中发令、转舵、接管、双 Esc 均得到预期结果。
2. **预览递归镜像**：把 DSH 自身窗口也抓进了预览，造成屏幕套屏幕；Swift 助手现在从 `SCContentFilter` 排除 DSH 自身应用窗口，预览只显示桌面/其他应用。
3. **当前会话本来就在运行导致 HUD 误判**：最初用 session 的 `running` 作为 HUD active；因为当前聊天正在执行任务时，HUD 会显示转舵与停止键并可能取消无关任务。改为独立的 `taskActive` 状态，并在客户端重载/切换会话时忽略已被取消任务的陈旧 `working` 播报。
4. **`Ctrl+Space` 被 macOS 输入法占用**：新增 `Cmd+Shift+Space`（Windows/Linux 为 `Ctrl+Shift+Space`），真实 DSH 中验证可收起/展开。
5. **休眠/锁屏时 `screencapture` 卡住**：引入 ScreenCaptureKit 单帧助手与 `SIGKILL` 硬超时；无可用显示器时快速返回结构化错误而非永久挂起。
6. **跨会话/重载的旧鲸鱼娘播报误恢复领航状态**：HUD 初始挂载现在把已有 `host.whale` 只作为已读水位而不应用；切换当前 DSH 会话时重置 `taskActive`、阶段与气泡。实测客户端热重载后胶囊回到「鲸鱼娘随叫随到，点我开合～」而不再显示旧测试播报。
7. **语音原先依赖浏览器 Web Speech API，在 Electron 里没有可用识别接口**：现改为 DSH 官方「语音输入」的授权 Remote：可选获取 `remote.speech`（通过 `ctx.get('remote.speech')`，不让插件强依赖语音 Bundle），用 `MediaRecorder + AudioContext + OfflineAudioContext` 录成 16 kHz 单声道 16-bit PCM WAV，调用 `catalog()` 确认所选 Provider 为 `ready/standby`，再调用 `transcribe({audioBase64, providerId, language})`。真实 HUD 已验证录音开始/停止与云端往返（静音返回空文本），无控制台报错；官方 Plugin 未启用或未登录/未下载本地模型时给出中文指引并保留键盘输入。
8. **直接复用现有挂件的鲸鱼娘立绘有素材授权顾虑**：v0.1.2 曾运行时引用 `dsh-whale-widget` 的 `/dsh-whale/image.png`；v0.2.1 起移除该引用，改为本仓库原创设计的「小澜 · 鲸鱼领航员」内联 SVG（蓝莓渐变发、水手贝雷帽、导航耳机、海军披肩、海玻璃领结、罗盘舵轮和鲸尾），不再请求任何第三方角色图片，代码与美术素材均在 MIT 仓库内。
9. **手绘内联 SVG 风格偏简陋，而且在线素材授权需要逐一核实**：v0.2.1 的矢量立绘被反馈不够好看；调研中发现的「Grokbot 风鲸鱼娘」虽被第三方图库标为 MIT，但原始 GitHub issue 与资源库 README 表明社区投稿不包含在代码 MIT 许可内，不能直接拿来用。v0.3.0 改为用本项目自己的文本提示通过 Pollinations flux 生成原创 Q 版立绘，裁切后作为仓库内置素材 `assets/whale-navigator.jpg`，构建时内嵌进客户端包（宿主另提供 `/api/skydive/avatar` 静态镜像）；来源和提示词记录在 [ASSETS.md](ASSETS.md)。矢量 SVG 只作为图片加载失败时的回退，不再请求任何第三方角色图片。
10. **快捷键写死、每次点麦克风/看屏隐私与 DSH App 反复授权**：v0.4.0 给设置抽屉增加两个「录制快捷键」按钮（Control/Option/Shift/Command + 字母/数字/Space/F1–F12，至少含 Control/Option/Command 之一，两键不同），保存时写进插件设置并调用宿主 `hotkey.updateHotkeys()` 重编译/重载 Carbon 助手；新增 HUD「隐私模式」一键停看屏、清预览、停持续跟航/单次录音、中止转写并锁定麦克风/看屏/持续跟航，发令提示同时声明 HUD 隐私边界。DSH 官方 Computer Use 的 App 授权按 App 保存，用户在授权卡点一次「始终允许」后跨会话免问；官方没有全 App 通配放行，HUD 设置里提供「打开 DSH App 授权页」直达入口，不绕过 DSH 授权层。
11. **持续跟航每句话重复附带系统提示词太费 token**：v0.4.1 改为每个持续跟航会话只在首句附带完整领航提示词（`running` 时沿用现有 steer 提示规则），该句成功送达后后续语音句子只把识别原文发给当前会话；运行中仍按 `steer` 投递，空闲时按 `queue`；持续跟航重新开启（或切换会话后再开启）会重置首句标记。手动打字/点击发令仍保持每轮完整提示词不变。无头 UI 夹具验证了首句含完整提示词、第二句为纯原文且 mode 为 steer。
12. **多屏预览固定主屏、主线程音频回调和单条标注难移除**：v0.4.2 的抓屏助手改为自动选择当前工作屏幕（前台非 DSH 窗口所在屏 → 光标所在屏 → 主屏），双屏环境下验证选出 1920×1080 外接工作屏；持续跟航音频采集迁到独立音频渲染线程的 `AudioWorklet`（保留 ScriptProcessor 回退），`skydive_clear` 路由支持 `annotationId`，HUD 标注悬停出现 × 可单条移除并保留其它标注与播报。
13. **停止任务缺少全局快捷键**：v0.5.0 参考主流桌面副驾的停止体验，为 Carbon 热键助手增加第三个可录制全局快捷键（默认 `Shift+Command+Period`，即 `⇧⌘.`）；在 DSH 失焦/最小化时可按停当前任务、停止持续跟航/单次录音并释放麦克风，设置面板第三个录制按钮可自定义，三个热键互不相同。手动按钮、双 Esc、点预览接管仍保持可用。
14. **过期画面点击、收起后轮询与跨会话残留标注**：v0.5.1 在领航/转舵提示中明确要求只依据最新截图行动、不凭记忆猜坐标、不重复过期点击，船长接管或输入时立即停下，键鼠可能仍按下时先释放再重新观察；HUD 收起时宿主状态轮询从 1.9s 降到 2.5s、页面隐藏时降到 5s（热键仍走 SSE、会话状态仍走 DSH 订阅）；切换会话时自动清除上一会话的标注。设置中补充说明：DSH 自带的「自动电脑操作动画」已提供原生虚拟指针与窗口高亮（偏好设置 → 显示操作动画）。
15. **缺少发令回顾与上手路径、缺少自动回归**：v0.5.2 增加本地「最近发令」面板与 `/api/skydive/history` 路由（最多 40 条、只保存用户展示原文/模式/时间/取消状态、0600 权限、点击回填输入框不自动发送、可清除）；设置抽屉加入「快速上手与自查」折叠指引；新增 GitHub Actions CI，在 Ubuntu + Node 22 上执行 `npm ci && npm run verify`（构建、单元测试、包卫生与无头 UI 检查）。
16. **全局热键显示已就绪但按键没有反应**：v0.5.3 修复 Carbon 热键助手的事件循环：它此前在打印 `ready` 后只运行普通 `CFRunLoopRun()`，进程保活却不会把 `kEventHotKeyPressed` 分发给 `GetApplicationEventTarget()`，所以日志始终为空、HUD 收不到事件。现改为调用 HIToolbox 导出的 `RunApplicationEventLoop()`（通过 `@_silgen_name("RunApplicationEventLoop")` 声明），编译冒烟通过并保持常驻。
17. **电脑操作速度缺少可控加速**：v0.5.4 在 HUD 设置中增加「电脑操作提速」开关，经 DSH 官方 `configForms` 读写 `ui-cua.blockAnimations`（与 DSH 偏好设置里的「显示操作动画」同源），开启后保留静态边框和虚拟指针、移除动画等待/冷却；同时将鼠标速度「快」的提示词升级为可执行的批量策略（一次观察后对已确认连续简单动作批量执行、优先键盘快捷键等低往返方式、避免同状态重复截图、危险动作仍需确认并核对结果）。
18. **提速原来需要手动勾选**：v0.5.5 默认开启提速：默认鼠标速度改为「快」；HUD 首次挂载自动将 DSH `ui-cua.blockAnimations` 置为 `true`（静态边框与虚拟指针保留、动画等待/冷却移除），应用后用本机 `dsh.skydive.cuaStaticDefaultApplied` 标记记住；用户手动关闭后该标记阻止再次自动开启。
19. **每个小动作都等待模型思考与工具往返**：v0.5.6 增加本机秒办快速通道（`lib/quick-actions.js`）：打开常见 App（中文别名/英文应用名）、打开 http(s) URL、静音/取消静音、音量 0–100 等严格匹配的小指令由 Host 直接调用 `open` / `osascript`（参数数组、无 shell）完成，不唤醒模型、不经过 DSH Computer Use；本地执行失败或任何模糊/复杂输入自动回退到 Agent+CUA。`快` 模式提示词进一步要求模型在同一轮 `cua_run_code` 内串行批量执行已确认的连续可预测动作，并把 `skydive_say` / `skydive_annotate` 压缩到必要节点，减少模型回合。
20. **macOS 本地秒办覆盖面不够**：v0.5.7 扩展本机零 token 路径：更多原生 App 中文别名、Bilibili/GitHub/YouTube/知乎/微博/百度/Google/淘宝/京东等网站直达、Bing/百度/Google 搜索、下载/桌面/文稿/应用程序/主目录文件夹打开、音量相对调高/调低（先读取当前值并夹取 0–100）、当前时间/日期/星期；发令历史将快速通道记录标记为「秒办」。全部仅通过 macOS `open` / `osascript` 参数数组执行，失败仍回退 DSH Agent+CUA。
21. **缺少不经 DSH 回合的流式模型反馈（L2）**：v0.5.8 增加插件自有 DeepSeek 流式快答核心：Host 直接调用 `ctx.llm.stream`（`deepseek-official`/`deepseek-flash`、低推理强度、紧凑 system、512 输出上限，支持懒获取 LLM 服务），提供 Owner-only `GET/POST /api/skydive/pilot/stream` NDJSON 流；HUD 星形按钮打开快答面板逐字显示回答并展示首字/完成耗时与输出 token，不唤醒会话 Agent。流式错误/中止/空响应返回结构化错误，服务缺失返回 503。
22. **实时反馈缺少看屏与 macOS 直接动作**：v0.5.9 为 DeepSeek 快答增加看屏流式：默认请求带当前屏幕截图，Host 通过 DSH 抓屏与 `ctx.attachments.saveImage` 保存持久图片附件，并以 `image` 内容块附加到 `ctx.llm.stream` 请求，HUD 显示看屏尺寸，失败返回 capture/attachment/vision 结构化错误；同时扩展 macOS 本机按键秒办：复制/粘贴/剪切/撤销/重做/全选/保存/回车/删除/最小化窗口/关闭窗口经固定白名单 System Events 快捷键直接执行，不唤醒模型或 DSH CUA。
23. **流式模型只能回答、不能自己触发动作**：v0.5.10 增加 DeepSeek 流式动作循环原型：`mode:'act'` 时唯一暴露 `skydive_local_action(utterance)` 工具，宿主组装 `tool-call-delta` 后严格按本机白名单解析执行，发 `action` 事件，重新抓屏并把最新截图/执行结果交给第二次流式调用汇报；`done` 带 `kind:'action'`、`action` 与 `screen`。复杂/越权动作不发工具、不执行，返回 handoff 文案；未知工具、非法 JSON、白名单外短语、执行失败都返回结构化错误。
24. **单次只能执行一个本地动作**：v0.5.11 将动作工具扩展为 `utterances` 有序数组（1–4 个），宿主先整批校验全部短语再顺序执行，逐个发 `action` 事件（index/total/utterance），`done.actions` 返回每一步结果；超量或任一短语不在白名单时在执行前整体拒绝。原 `utterance` 兼容保留。
25. **缺少原生键鼠执行与本地状态卡**：v0.5.12 增加 `native/skydive-input.swift` + `lib/native-input.js`：前台状态/运行应用读取、鼠标移动/点击（左/右/1–3 次）/拖拽/滚动、Unicode 文本输入（≤1000）、修饰键快捷键；JS 与 Swift 双侧参数校验、参数数组调用；无辅助功能权限返回结构化 `accessibility-required`。新增 Owner-only `GET /api/skydive/screen-state` 返回前台/窗口/应用列表紧凑状态卡（测试用注入 stateReader 验证权限与 405）。
26. **原生输入尚未接入流式动作闭环**：v0.5.13 将 `skydive_desktop_action`（click/move/drag/scroll/key/type）接入 DeepSeek `act`：默认最多 6 轮工具往返（上限 8 轮），每轮可返回多个调用（≤8 个动作/轮、整次≤16 个），执行后重新抓屏继续决策，满轮或模型返回文本时输出汇报；同轮所有调用先整批校验（短语白名单、字段范围、仅开放导航 keyCode 与可选 shift），任一非法则不执行本轮任何动作；`desktop-action` 事件实时上报动作描述，`done.executed` 保留每一步类型/动作/结果；测试覆盖原生多轮 click→type→汇报、maxRounds 截断汇总、cmd 快捷键与非法 keyCode 整轮预拒绝。
27. **辅助功能权限不可见且动作模型没有本地状态上下文**：v0.5.14 快答面板打开时加载 screen-state，显示前台应用与辅助功能授权状态，未授权提供一键 `打开辅助功能设置`（经本机秒办打开 macOS 隐私辅助功能面板）；DeepSeek act 每轮请求附带紧凑本地状态卡（前台应用/bundleId/窗口/焦点），测试覆盖状态卡注入与权限状态 UI。
28. **快答只有文字没有语音反馈**：v0.5.15 增加 DeepSeek TTS 流式朗读：`POST /api/skydive/pilot/speak` 通过 `ctx.textToSpeech.resolve/synthesize` 流式输出 PCM，NDJSON `tts-start/audio/tts-done`；HUD「朗读」按钮用 Web Audio 边收边排队播放，跨 chunk 保留奇数字节并支持停止/关闭取消；服务未启用/失败时显示明确提示。
29. **模型只能靠整张截图理解屏幕文字，视觉 token 偏高（L1）**：v0.5.16 增加 macOS Vision 本地 OCR 助手与 `lib/ocr.js`：截图保存后在本机识别中英文文字（zh-Hans/en-US），生成紧凑 OCR 状态卡（最多 24 行/1400 字符，含像素坐标与尺寸）随动作提示词发送；OCR 失败不影响主流程，临时文件用后即删；测试覆盖真实编译与仓库合成截图的本地识别。
30. **语音仍走 DSH 回合制 Agent，缺少边说边做边答闭环**：v0.5.17 增加「语音直连快引擎」开关；v0.5.18 起默认开启（连续跟航实时），v0.5.21 起单次按麦克风说话也默认直连快引擎并自动朗读；传统草稿/发令路径在手动关闭开关时保留。UI 测试覆盖默认开启、回退路径、单次语音与连续语音 → pilot act → 自动 TTS → stop 热键全链路。
31. **缺少预算保护、使用遥测与复杂任务升级路径（L3）**：v0.5.18 增加快引擎累计遥测（调用/成功/错误/输入输出缓存 token/平均首字延迟/lastError）；`act` 默认单任务 token 预算 32000，超限停止下一次模型调用并汇总已执行步骤（`budgetExceeded:true`）；v0.5.33 起预算耗尽/轮次耗尽/桌面能力失败/模型明确交接均标记 `handoff:true`，语音模式自动携带已完成步骤转交 DSH 继续，HUD「交给 DSH 执行」一键把原请求 queue 给 DSH Agent。

## 四、发布前检查

- [x] 解锁桌面后回填实机结果
- [x] 可选真机原生输入自测 `npm run test:native-live`：`native` 探针 App 内左击按钮计数 1、右击 rightDowns 1、双击+drag 导致 mouseDowns 3/mouseUps 3、拖拽 dragEvents 21、滚轮 scrollEvents≥1（lastScrollY 120）、中文 `Skydive-测试-42` 经 AX 焦点插入回读成功、剪贴板恢复；`web` WKWebView 探针页面按钮点击 JS count 1、`<textarea>` 经 AX 写入并由 JS 读回 `Web-测试-42`、activeElement id 为 t、剪贴板恢复；实测修复 CGEvent Unicode/Cmd+V 在 AppKit 文本框不生效问题
32. **重复屏幕帧造成重复本地 OCR/附件保存，且朗读不被打断**：v0.5.19 对连续相同截图像节（SHA-256）复用附件引用、截图元数据与 OCR 状态卡，不重复 `saveImage`/OCR（`telemetry().capture:{captures,cacheHits,ocrRuns}`）；开始录音、切换持续跟航或发新请求时立即中止并释放正在播放的 TTS AudioContext。
33. **模型缺少结构化本地控件树，只能依赖截图/OCR**：v0.5.20 新增 `skydive-input ax`（macOS AXUIElement 遍历最多 120 节点/深度 5，不读取文本值，仅 role/title/description/identifier/像素框/enabled/focused）；辅助功能已授权时 `/api/skydive/pilot/stream` 动作循环的 stateReader 合并 AX 树，提示词附最多 14 个优先交互控件及像素框，未授权自动降级。
34. **单次语音仍默认只填入草稿**：v0.5.21 让单次按麦克风说话在「语音直连快引擎」默认开启时也直接进入 DeepSeek `act` 并自动 TTS 朗读（不产生 DSH prompt）；关闭开关恢复原草稿/自动发令行为。UI 新增单次语音默认直连快引擎测试。
35. **原生 `type` 在真实 AppKit 文本框不生效**：真机探针发现 `CGEventKeyboardSetUnicodeString` 被忽略、合成 Cmd+V 退化为字符 `v`；v0.5.22 的 `skydive-input type` 改为优先读取前台 AX 焦点控件、在当前选区插入文本并 AX 回读校验（`method:ax-value`），AX 不可写时回退剪贴板粘贴+多类型快照恢复并回读；点击/按键使用 `hidSystemState` 事件源与按下-抬起间隔。新增 `scripts/native-input-selftest.{swift,mjs}` 与 `npm run test:native-live` 真机验证。
36. **原生指针高级手势缺乏真机闭环验证**：v0.5.23 扩展 `scripts/native-input-selftest.swift` 探针为自定义 `ProbeCanvas`（记录 mouseDown/mouseUp/rightMouseDown/mouseDragged/scrollWheel）；`npm run test:native-live` 真机验证左击、右击、双击、拖拽、滚动、中文 AX 输入与剪贴板恢复全部生效。
37. **浏览器/WebView 文本输入与首次聚焦时序未验证**：v0.5.24 增加 WKWebView 离屏探针 `scripts/native-web-selftest.swift`：页面按钮点击 JS 计数 1、`<textarea>` 中文写入 JS 读回 `Web-测试-42`、activeElement 为 t、剪贴板恢复；`skydive-input type` 在直接读取焦点失败时扫描前台应用 AX 树寻找 focused 文本控件（≤300 节点），提升 WebView 首次聚焦稳定性；`npm run test:native-live` 现在同时运行 native 与 web 两个真机探针。
38. **快引擎累计遥测只在接口里，HUD 不可见**：v0.5.25 在快答面板增加 `skydive-pilot-stats` 遥测行（调用/成功/错误、平均首字、输入输出 tokens、截图缓存命中、最近错误），打开面板与每次快答完成自动请求 GET `/api/skydive/pilot/stream` 刷新；UI 测试断言夹具累计统计渲染。
39. **TTS 要等整段回答结束才开始朗读**：v0.5.26 在 askPilot 解析 NDJSON delta 时实时切句（中文句末/换行/英文句末标点），每句 ≤160 字符立即入队；共享 AudioContext 的队列 worker 顺序拉取 /api/skydive/pilot/speak PCM 片段并无缝调度，避免句间音频上下文重启；语音自动朗读不再等 done 整段，barge-in/新请求会清空队列并中止当前合成。UI 测试断言两句话场景首次 TTS 请求只含首个完整句 `已帮船长打开计算器！`，不发送整段拼接文本。
40. **重复未变化屏幕仍每轮上传整图消耗视觉 token**：v0.5.27 曾自动省略未变化富文本屏幕截图；v0.5.30 质量优先修正：**默认每轮都附完整截图**，帧缓存只避免重复保存/OCR；省略重复图片改为显式可选 `omitUnchangedScreenshot:true` 且仅对帧未变+本地文本上下文丰富场景生效，文本稀疏的画布/游戏场景始终附整图；遥测 `imageOmittedRounds` 默认 0。
41. **原生滚动偶发未送达（依赖默认事件 location）**：v0.5.28 的 `skydive-input scroll` 显式将滚动事件 location 设为当前鼠标位置；自测探针增加应用级 `.scrollWheel` local monitor（与 canvas 命中计数合并），连续 3 轮 native+web 真机自测全过（native scrollEvents 2–4、lastScrollY 120）。
42. **快引擎跨请求无上下文，只会理解当前一句**：v0.5.29 在 `createDeepSeekStreamService` 内维护有界对话记忆，v0.5.30 扩充为最近 8 轮（≤16 条、每条≤1200字符），附在当前请求文本前的「最近对话上下文」中；单次/连续语音与面板共享记忆，`act` 多轮工具循环只记录最终一轮用户/助手结果；Owner-only `/api/skydive/pilot/history`（GET 长度/DELETE 清空）与 HUD 记忆条数 + 清空按钮；测试覆盖跨轮指代上下文、窗口裁剪、显式隔离、act 单轮记录、HTTP 路由与 UI 清空。
43. **为降延迟自动省略截图可能损害视觉效果**：v0.5.30 质量回退修正：默认动作循环每轮都附完整截图（帧字节相同的缓存仅复用附件与 OCR，不省去图片）；重复截图省略变为 opt-in `omitUnchangedScreenshot:true`；对话记忆从 4 轮提升到 8 轮/1200 字符；TTS 长句在 80–160 字符窗口优先于逗号/顿号/空格/冒号处切分，减少词组被截断。测试断言默认第 2 轮仍有 image block，opt-in 才省略。
44. **自研原生动作层没有充分对齐 DSH CUA 的函数与最佳实践**：检查已安装 DSH `@deepseek-ai/dsh-cua` 实际接口（`getCapabilities/listApps/findApps/getApp/getAccessibilityTree/listActions/getActionSchema/performAction/invoke/setValue/selectText/typeText/paste/pressKey/sendKeyEvent/launch/activate/getWindows/getWindow/show/getScreenshot/mouseMove/toggleMouse/click/scroll/drag`）后确认 `cua` 对象只绑定在 Agent 的 `cua_run_code` 运行时，Host 插件不能直接调用 `tools.cua`；因此按 CUA 的「优先 AX 语义动作、后台低干扰、坐标 fallback」原则升级快引擎动作层：新增 `press` 按唯一标题/角色/identifier 触发 AXPress/AXConfirm/AXOpen（歧义/不存在/不支持返回结构化 code），`scroll` 增加可选 x/y 定位并在 helper 显式设置事件 location。真机探针验证 AXPress 与 located scroll 成功。
45. **真实任务只停在打开 App，动作轮空响应、预算/轮次过小与重复动作**：v0.5.32 真机真实 DeepSeek 复现 `empty-response`：动作轮 maxOutputTokens=320 被 low reasoning 耗尽；同时默认 4 轮/12000 token 预算不足以完成多步任务，重复 type/click 造成重复输入。修复：动作轮输出上限 1024 tokens、finish max-tokens 明确错误、默认 maxRounds 6（上限 8）/预算 32000、同轮完全重复桌面动作去重、press 增加 count 1..3 并强化提示词（用 count 重复、不要同一轮重复动作、完成后立即汇报）。真实 E2E：临时本机调试入口调用真实 `pilot.act` 与受控 SkydiveTaskProbe App——真实模型完成「AXPress 任务按钮 ×2、点击输入框、输入 完成-42」，耗时 12.2s，探针 `clicks:2, fieldValue:'完成-42'`，`budgetExceeded:false`；调试入口与探针在验证后已移除/关闭。
46. **复杂任务只在前台快答里硬扛，不会自动续接 DSH Agent**：v0.5.33 增加自动升级闭环：`act` 的预算耗尽/轮次耗尽/模型明确交接均返回 `handoff:true`、`handoffRecommended:true` 和 `handoffReason` 并保留 `executed` 步骤；遇到 `max-tokens`、`unsupported-action`、`desktop-unavailable`、桌面/AX 动作失败等错误时 host `error` 事件同样带 `executed` 与 `handoff:true`；手动按钮与语音自动交接都把「原任务 + 已尝试/已完成步骤 + 完整领航提示词」发给当前 DSH 会话继续，避免重复已成功动作。UI 夹具新增复杂语音自动交接测试（32 项 UI 全过）。
47. **常见点击仍绕模型、动作目标靠猜坐标、转写等待期间空闲**：v0.5.34 借鉴 OpenSkydive/Freefall：①`parseExactLabelCommand` + `resolveExactLabelTarget` 在当前 AX 控件树/OCR 中查找唯一精确标签，安全可逆则直接 AXPress（pressable）或点击中心，零模型零 token；歧义/未找到/风险词回退现有快引擎；②状态卡控件编号 `E1/E2…`，桌面工具新增 `targetId`（press/click/scroll），宿主解析到最新观察控件并拒绝未知/过期编号，每轮动作后重新读取 AX 状态卡；③语音转写前并行调用 `/api/skydive/pilot/prewarm` 预抓帧/OCR/AX，`captureForVision` 缓存命中复用；④`act` 结果返回阶段 `timings`，遥测增加 `fastPathHits` 与 `capture.prewarms`。真实探针验证：简单标签任务 1.17s / 0 tokens / clicks=2；原多步任务 13.08s / clicks=2 / fieldValue=完成-42。
48. **仍是分段语音、没有持续听/看/说，复杂操作也没有实时交回 DSH Computer Use**：v0.6.0 增加 Gemini Live 全双工模式：HUD「全双工」按钮打开持续 16 kHz PCM 上行 + 24 kHz 原生语音下行 + host 约 1 fps JPEG 看屏，服务端 VAD 自动检测打断，`interrupted` 立即清空未播放音频；实时工具 `skydive_desktop_action` 直接原生操作、`skydive_local_action` 本机秒办、`skydive_annotate` 标注、`dsh_computer_use` 委托当前 DSH Agent 用官方 Computer Use 执行；Host 提供 owner-only `/api/skydive/realtime/*`（start/stop/events/audio/text/config/status），API key 只存 `~/.dsh/skydive/gemini.key` 或环境变量，不下发浏览器；与单次语音/持续跟航互斥，隐私模式立即释放麦克风并停屏。
49. **复杂任务仍靠模型逐轮看屏与心算、DSH Computer Use 完成后无法语音回注**：v0.6.1 增加 ①`skydive_observe` 结构化观察（前台 App/窗口 + E# AX + O# OCR 坐标，一次返回）；②`skydive_rank_items` 宿主确定性解析中文/英文单位并排序返回 winner；③`skydive_desktop_batch` 最多 8 步连续原生动作，先全量校验、逐步执行、首错即停；④DSH 侧 `skydive_report` 工具与 `notifyDshReport`，Computer Use 委托完成后通过 clientContent 回注 Gemini 实时会话，鲸鱼娘主动语音汇报；实测真实 Gemini 正确先 observe 再 rank_items，得到 735.4万 > 657.2万 的正确 winner。
- v1.0.0 全双工终态验收：HUD 删除 pilot/连续跟航控件，只保留全双工按钮+麦克风；窗口设置新增 Gemini API Key（password 输入、保存后清空、不回显/不写事件）、模型、音色；测试覆盖 key 文件 0600/空值保留旧 key、host 配置路由、敏感输入框/终端等受限应用阻断屏幕推送与桌面动作、自动重连参数、全双工音频/文字/字幕/停止/隐私模式停麦停屏。
- [x] `npm run verify` 与 `SKYDIVE_LIVE_CAPTURE=1 npm test` 全部通过（91 项单元/契约全过 + 10 无头 UI 检查 + 包卫生）
- [x] `git status` 无 node_modules / 临时截屏 / 本机凭据
- [x] 合成截图可公开（假会话 + Canvas 合成桌面）
- [x] 安装说明与仓库 `Verisw/dsh-skydive` 一致
- [x] GitHub 仓库创建并推送：<https://github.com/Verisw/dsh-skydive>（公开，`main` 分支）
