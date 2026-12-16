# ChatGPT Skydive 行为逆向与 DSH 重建笔记

日期：2026-12-16。目标：回答「Skydive 到底怎样工作、哪些交互值得复刻」，并在 DSH 里做出鲸鱼娘版同类插件。

## 证据分级

- **已验证（公开材料）**：来自 OpenAI 自己的发布页、帮助中心与 ChatGPT Learn 页面；本文只把这些当作厂商公开描述，不当作独立实测。
- **已验证（本机工具）**：来自对本机 DSH `0.3.0-rc.2` 源码包的读取、Computer Use 能力查询、ScreenCaptureKit 实测与单元/契约测试；具体落点见文末。
- **推断**：由已验证事实组合出的架构/交互结论，文中会写明。
- **未知**：现有证据不足以判断的内部实现。

没有对 `ChatGPT.app` 二进制、网络私有协议或账号做拆包/抓包；本次交付的是公开行为面重建，而不是 OpenAI 实现提取。

## 一、Skydive 是什么（公开材料）

OpenAI 于 2026-12-14 发布 **Meet Skydive**，定位为“用文字或语音操作电脑的新界面”，在 ChatGPT macOS 桌面应用中提供。

### 1. 入口与会话

- 首次点击 ChatGPT 桌面端左下角、个人头像右侧的新 Skydive 图标；之后可用该图标、Dock 图标或键盘快捷键启动。
- 官方帮助中心列出的默认启动快捷键是 `Control + Space`，可在 Settings → Keyboard shortcuts 修改。本插件保留 `Ctrl+Space`，并额外支持 `Cmd+Shift+Space`（Windows/Linux `Ctrl+Shift+Space`）作为输入法占用时的兜底。
- Skydive 出现在屏幕顶部中央，可拖到左上或右上角；同一快捷键或指针悬停后点 X 可最小化。
- 在 Skydive 活跃时，`Command + D` 可在 Voice 与 Typing 间切换。

### 2. 输入：打字与连续语音

- 可以打字，也可以按住/点击麦克风说话；开启麦克风后可以直接说，未给麦克风权限也能只用键盘。
- 官方称模型可以在用户还没说完时就开始做第一步；语音会话中可在任务进行时继续说话或打字改变方向（“keep the bar chart, but put the legend on the right”）。
- 点麦克风图标可静音/取消静音；点波形可结束语音连接。静音前在后台继续听的时间也计入额度。

### 3. 感知与动作

- 在用户授权 Screen Recording、Accessibility（新系统里可能显示为 Device Control and Data Access）后，Skydive 能看到屏幕并用自己的指针点击、打字、滚动。
- 官方发布页明确说它**不是**旧的「截图→发给模型→再截图」循环，而是持续向模型发送整张桌面的实时视频流；说话时语音作为音频 token 直接流入模型。
- 官方称会优先把用户输入放在 Agent 输入之前；移动鼠标或开始打字可让 Skydive 暂停，但某些已开始的动作可能继续，停手后它可能重新接管指针。
- 官方称发送消息、永久删除文件等特定动作前会请求确认并暂停数秒。

### 4. 叠加层与标注

- Skydive 可以在屏幕上叠加文字、绘图和标注；可用于演示时圈出应点击的位置，或在协同工作时标注 App。
- 官方发布页称可以语音要求改变叠加文字的前景/背景色。
- 解决后可让 Skydive 清除标注；也可悬停到某个绘图上，点左上角出现的 X 移除。

### 5. 打断、停止与控制权

- 屏幕上有 Stop 按钮，只结束当前任务，不关闭 Skydive。
- 官方帮助中心给出：**1 秒内按两次 Esc** 结束任务；如果文本输入框里有闪烁光标，应使用 Stop，因为 Esc 在输入框里可能先清除草稿。
- 要完全退出，右键 Dock 里的 Skydive 图标并选 Quit。
- 可在 Settings → Integrations → Skydive 设置 Custom instructions（如「Use Apple Mail for email」）与 Mouse speed（调慢更便于观察和介入）。

### 6. 权限、可用性与隐私（厂商声明）

- 需要 macOS 26 或更高；截至发布，Skydive 仅内置于 ChatGPT macOS 桌面端，Windows 尚未提供。
- 发布时 Pro 100/200/500 在 EEA、英国、瑞士以外地区可用，Business Premium 所有支持地区可用；Plus 与 Business Standard 不含。
- 官方称 Skydive 的用量与 ChatGPT、Codex 现有额度共享；发布页列出的“全额度投入”时长（Pro 100 每周 5h，Pro 500 Default 25h、Fastest 2.7h 等）是厂商估算。
- 官方声称使用 Skydive 时的桌面图像、视频与麦克风音频**不保存**；可能保留输入文字转录、屏幕文字摘要与动作记录（若安全检查标记了风险）。
- 官方称安全系统会实时检查即将说/做的事，必要时阻止。更多细节在其 GPT‑6.1 Terra 系统卡 Skydive 附录中（未在本次拆解中逐条复核）。

### 7. 性能声明（未独立复测）

- 发布页称 Skydive 的相对旧 computer use 响应速度：Default 快 17 倍、Fastest 快 26 倍（对比同模型的旧 ChatGPT computer use）。
- 在 OSWorld 2.1 上，任务耗时约 2 分钟 vs 此前约 11 分钟，完成率相近；人类时间中位数 1.6 小时。
- 以上均为 OpenAI 自报数据，本仓库没有复现这些基准，也不把本插件声称为“10 倍速度”。

## 二、从这个行为面反推出的系统结构

**推断（高置信）**：Skydive 由四层组成：

1. **系统采集/执行层**：屏幕视频流、麦克风流、鼠标键盘事件、屏幕叠加窗口；需要 macOS 录屏与辅助功能权限。
2. **实时传输/编排层**：持续音视频上行、动作下行、流式播放；状态与会话管理不靠一轮一截屏。
3. **模型与安全检查层**：GPT‑6 系列实时消费视频/音频 token，输出点击/输入/绘制，同时有与动作并行的安全判断。
4. **交互呈现层**：顶部中央的 Skydive 条、语音/文字双模、Stop/接管、预览标注与设置。

**未知**：具体 IPC 协议、编码器、模型提示词、工具 schema、服务器端点、分类器结构、快捷键注册方式、代码签名/沙箱配置与内部状态机。这些需要 OpenAI 未公开的客户端/服务端制品，公开资料不足以判定。

## 三、为什么选择 DSH 来重建

本机 DSH `0.3.0-rc.2` 已具备一组与 Skydive 形态一一对应的公共扩展点（均已从安装包源码或文档核实）：

| Skydive 公开行为 | DSH 扩展点 | 本插件实现 |
|---|---|---|
| 悬浮在应用上的交互条 | `shell.overlay` 根列表 slot（`dsh-client-ui-layout`） | `src/client.jsx` 注册 `dsh-skydive-whale`，Portal 到 `document.body`，`z-index:68` |
| 当前对话持续接收指令 | `ctx.uiSession.adapter.current` + Host `ctx.agents.get(id)` | HUD → owner-only `/api/skydive/command` → `agent.followup()`（queue）或 `agent.steer()`（转舵） |
| 停止当前动作 | Host `agent.cancel({kind:'user'})` | 接管/停止键/双 Esc → `/api/skydive/cancel`，不关闭面板 |
| 实时预览 | 自建 Owner-only 路由 + macOS 抓屏 | `/api/skydive/frame`，ScreenCaptureKit 单帧助手，回退 `screencapture`（`SIGKILL` 硬超时） |
| 在屏幕上标注 | 模型工具注册 `ctx.tools.register` | `skydive_annotate`/`skydive_clear` 存内存；前端 SVG 叠在预览上 |
| 模型用同一 Agent 干活 | DSH 当前会话及其 CUA | 提示词引导 Agent 使用已挂载的 `cua_run_code`/`cua`；不新造键鼠注入 |
| 自定义指令、速度 | 本机设置 + 提示词 | `~/.dsh/skydive/settings.json`，发令时把速度和规则写入指令 |
| 语音/打字混合 | DSH 官方语音输入 Remote (`ctx.get('remote.speech')`) | 浏览器 MediaRecorder 录音 → AudioContext/OfflineAudioContext 转 16 kHz 单声道 WAV → `remote.speech.catalog()` 检查识别器就绪 → `remote.speech.transcribe()` 整段转写；支持自动发令或先填入输入框；官方语音输入未启用/未就绪时提示并退回打字 |
| 暂停/接管 | 预览 `pointerdown`、接管 chip、Esc×2 | 取消当前 turn 并把鲸鱼娘姿态置为“已停舵” |

## 四、关键实现选择

### 1. 为什么不让插件直接发 CGEvent/键鼠

DSH 已有 `dsh-cua`、`dsh-cua-macos`、`dsh-computer-use` 与 UI 授权；它们的权限、应用级同意、截图坐标、输入清理与 Session 审计都已实现。插件重复一套会绕过这些语义、增加维护面。因此本插件只做「人机实时协作界面」，动作仍由当前模型通过 CUA 工具完成。

### 2. 为什么模型不是直接看插件预览的 JPEG

模型每一步已经通过 CUA 获取其需要的截图和 AX 树；把 1 fps JPEG 再塞给模型会重复消耗上下文，还可能把全屏隐私内容暴露给不支持图片的模型路由。预览帧只给用户“看到鲸鱼娘看到了什么”；模型仍走 DSH 自己支持图片输入的路由。

### 3. 为什么用 ScreenCaptureKit 而不是 `screencapture`

实测发现显示器休眠/锁屏时 `/usr/sbin/screencapture -x -t jpg -m` 可挂起超过 6 秒；Node `execFile` 默认超时信号是 `SIGTERM`，截图进程不退出，会拖住请求。新的 `native/skydive-capture.swift` 用 `SCShareableContent` + `SCScreenshotManager.captureImage` 获取单帧并编码 JPEG，首次在 `~/.dsh/skydive/bin/skydive-capture` 懒编译，之后直接调用；失败时用 `screencapture` 且 `killSignal:'SIGKILL'` 兜底。CSP/权限方面仍是同一个 DSH 进程的屏幕录制授权。

### 4. 为什么标注只画在预览上

DSH 插件 API 允许贡献 Web 窗口内的 overlay slot，但没有让普通 Web 插件创建任意原生透明叠加窗口的稳定公共接口。把标注画在预览上保留了“鲸鱼娘指给你看”的核心反馈，又不诱使插件越权申请额外原生窗口/辅助功能权限。README 已明确把它列为与官方 Skydive 的差异。

## 五、可验证与未覆盖清单

| 问题 | 结论 | 证据类型 |
|---|---|---|
| Skydive 能打字和语音吗？ | 能，且可中途切换/补充 | 公开材料（OpenAI 发布页/Learn/Help） |
| 是持续视频/语音流还是每步截图轮询？ | 官方称持续视音频流；旧式循环已被其明确对比 | 公开材料（OpenAI 发布页） |
| 如何停止？ | Stop 按钮、1 秒内 Esc×2、同快捷键；输入框内用 Stop | 公开材料（Help/Learn） |
| 标注在哪里？ | 官方称覆盖在 macOS 桌面上；可圈、可画、可清除 | 公开材料 |
| DSH 0.3.0-rc.2 有 `shell.overlay` 吗？ | 有，root list slot | 本机安装包源码 `dsh-client-ui-layout` |
| 当前会话能被 prompt/steer/cancel 吗？ | 能，Host 的 `ctx.agents.get(id)` 暴露 `followup/steer/cancel` | 本机安装包源码 + 本机工具注册实测 |
| 本机 CUA 权限可用吗？ | 实测 `getCapabilities()` 显示 macOS、AX 与 Screen Recording 均 true | 本机工具输出 |
| ScreenCaptureKit 助手能出图吗？ | 实测编译+抓取成功，输出 1920×1080 JPEG | 本机测试 |
| OpenAI 内部如何实现/提示词是什么？ | 未知 | 无未公开制品证据 |
| 官方速度数据是否真实？ | 未独立复测 | 只能归为厂商自报 |

## 六、公开来源

1. OpenAI, **Meet Skydive** (2026-12-14): https://openai.com/index/meet-skydive/
2. ChatGPT Learn, **Skydive**: https://learn.chatgpt.com/docs/features/skydive
3. OpenAI Help Center, **Using Skydive on your Mac** (article 20001745): https://help.openai.com/en/articles/20001745-using-skydive-on-your-mac
4. 上述发布页提供的 GPT‑6.1 Terra system card 链接（Skydive appendix）；本文只使用发布页中可直接读到的摘要，未逐条核验系统卡正文。
5. 本机 DSH `0.3.0-rc.2` 安装包内文档与源码：`dsh/docs/subsystems/{slots,client-modules,web-server,computer-use}.zh.md`、`dsh-client-ui-layout/src/client/index.ts`、`dsh-client-ui-session/src/client/index.ts`、`dsh-agent/src/runtime-types.ts`、`dsh-cua/README.zh.md`。实际发送走 Host 的 `ctx.agents.get(id).followup/steer/cancel`，不依赖浏览器生成 Remote。
