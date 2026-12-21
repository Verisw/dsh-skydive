# dsh-skydive · 鲸鱼娘领航

> 长在 DeepSeek Harness 里的实时桌面副驾：看屏、听指令、能动手、随时接管。

[![GitHub release](https://img.shields.io/github/v/release/Verisw/dsh-skydive?style=flat-square&label=release)](https://github.com/Verisw/dsh-skydive/releases/latest)
[![License](https://img.shields.io/github/license/Verisw/dsh-skydive?style=flat-square)](LICENSE)
[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-%3E%3D0.3.0--rc.2-4f7cff?style=flat-square)](https://github.com/Verisw/dsh-skydive)
[![Platform](https://img.shields.io/badge/platform-macOS%2014%2B-2b2f44?style=flat-square)](#兼容性与限制)
[![Tests](https://img.shields.io/badge/tests-92%20unit%20%2B%2010%20UI-brightgreen?style=flat-square)](docs/TESTING.md)

**[English](README.en.md) · [最新版本](https://github.com/Verisw/dsh-skydive/releases/latest) · [测试记录](docs/TESTING.md) · [素材说明](docs/ASSETS.md)**

![dsh-skydive 鲸鱼娘领航 HUD](docs/screenshot.png)

*截图由无头 Chrome UI 夹具渲染，属于合成演示（非真实会话）。头像为原创角色「小澜 · 鲸鱼领航员」，来源见 [docs/ASSETS.md](docs/ASSETS.md)。*

## 它是什么

dsh-skydive 把实时桌面协作做成了 DSH 的一个轻量 HUD 插件：

- **看得到**：顶栏胶囊展开后实时预览当前屏幕，原创鲸鱼娘用小气泡和标注同步进度。
- **听得懂**：支持输入框打字、单次语音、持续跟航（VAD 自动分句）；运行中补充会自动变成 `steer` 转舵。
- **干得了活**：简单指令由本机秒办或 DeepSeek 视觉快引擎完成；复杂任务自动交回当前 DSH Agent，使用 DSH 官方 Computer Use 权限与多轮规划继续。
- **管得住**：点预览、「接管」、红色停止键或连按两次 `Esc` 立即取消；隐私模式一键关闭看屏与麦克风。

一句话：**语音/文字 → 看屏决策与动作执行 → 复杂任务自动升级到 DSH Agent。**

## 环境要求

- **DeepSeek Harness** `>= 0.3.0-rc.2`（DSH Desktop 已实测）
- **macOS 14+**（实时预览与全局热键目前为 macOS 实现）
- DSH 官方 **自动电脑操作 / Computer Use (`ui-cua`)** 已启用，并按引导授予辅助功能、屏幕录制权限
- 使用语音时启用 DSH 官方语音输入（DeepSeek 云端或本地 SenseVoice），并授予 DSH 麦克风权限
- 使用快答、语音自动朗读时，在 DSH 中配置可用的 DeepSeek LLM / TTS 服务

## 安装

### GitHub 安装（推荐）

DSH Desktop：**插件 → 添加插件**，粘贴：

```text
github:Verisw/dsh-skydive
```

其他 profile 可用 CLI：

```bash
dsh plugin --profile web add github:Verisw/dsh-skydive
```

安装后在插件页确认 `dsh-skydive` 已启用，并开启 **自动电脑操作**。首次抓屏时 macOS 会请求屏幕录制权限。

### 本地开发

```bash
git clone https://github.com/Verisw/dsh-skydive.git
cd dsh-skydive
npm install
npm run build
```

然后在 DSH 插件页添加本地目录（或把目录链接进 profile 的依赖），重载插件即可。

## 快速上手

1. DSH 顶栏出现胶囊「鲸鱼娘领航 · Skydive」，点击或按 `Ctrl+Space` / `Cmd+Shift+Space` 展开 HUD。
2. 输入指令回车，例如「打开系统设置并指出深色模式开关，先别点」「把访达切到列表视图」。
3. 想要连续语音：按 `⌃⌥Space` 或点「持续跟航」；默认语音直连快引擎，完成自动朗读。
4. 任务进行中继续说话或打字会自动转舵；点预览或「接管」可随时停止并接手。
5. 需要安静时打开「隐私模式」；在设置（齿轮）里可调鼠标速度、抓屏间隔、语音语言、自定义规则与快捷键。

### 快捷键速查

| 操作 | 默认快捷键 | 范围 |
|---|---|---|
| 开合 HUD | `Ctrl+Space` / `Cmd+Shift+Space` | DSH 聚焦时 |
| 持续跟航 开/停 | `⌃⌥Space` | 系统全局（可在设置录制） |
| 单次说话 开/停 | `⌃⌥M` | 系统全局（可在设置录制） |
| 停止当前任务 / 接管 | `⇧⌘.` | 系统全局（可在设置录制） |
| 停舵 / 接管 | 1 秒内连按两次 `Esc`，或点「接管」/红色按钮/预览 | HUD 展开时 |

## 核心能力

| 模块 | 能力 |
|---|---|
| **实时预览与标注** | ScreenCaptureKit 约 1 fps 抓帧，自动跟随当前工作屏幕；HUD 内标注 `circle` / `rectangle` / `arrow` / `note` / `dot`，最多 16 条，支持单条移除或清空；预览只在 owner 同源页面内使用。 |
| **唯一交互模式：Gemini Live 全双工** | HUD 只保留全双工：持续 16 kHz PCM 上行、24 kHz 原生语音下行、约 1 fps 看屏、自动打断与实时字幕；底部麦克风与「全双工」按钮、文字输入、全局跟航/单次快捷键都统一驱动同一 Gemini Live 会话。旧的 DeepSeek 分段快答/持续跟航/独立 pilot 面板已从界面移除。 |
| **本机秒办** | 严格匹配的小指令零 token 直接执行：打开常见 App/网址、搜索、打开文件夹/桌面、静音/取消静音/调音量、问时间；复制/粘贴/剪切/撤销/重做/全选/保存/回车/删除/最小化/关闭窗口等白名单按键。失败或复杂请求自动回退到完整流程。 |
| **DeepSeek 快答与朗读** | Host 调用 `ctx.llm.stream`（`deepseek-official` / `deepseek-flash`）流式返回；默认带当前屏幕截图；TTS 按句边生成边播放，朗读内容队列化，支持停止与打断。 |
| **看屏动作循环** | 工具 `skydive_local_action` 执行白名单快捷动作，`skydive_desktop_action` 执行 macOS 原生操作；每轮附**完整截图 + 本地 Vision OCR 文本卡 + AX 控件树状态卡**。`press` 优先通过 AXPress 后台触发唯一匹配控件，支持 `count` 1–3；`click/move/drag/scroll/key/type` 作为补充，其中 `type` 优先 AX 写入并回读，失败回退剪贴板粘贴并恢复。 |
| **唯一标签直通与预热** | 「点击/点一下/按下 X [两次]」在当前 AX/OCR 中唯一匹配且非敏感标签时，宿主直接 AXPress 或点击中心，零模型、零 token；标签歧义、找不到或命中发送/删除/支付等风险词时自动回退快引擎。语音转写期间并行预采集屏幕 + OCR 并预热 AX 状态卡（`POST /api/skydive/pilot/prewarm`）。 |
| **语义目标引用与阶段计时** | 状态卡控件带 E1/E2… 编号，模型可用 `skydive_desktop_action.targetId` 执行 press/click/scroll，由宿主解析为当前观察到的最新控件；每轮动作后刷新 AX 状态卡和编号。动作结果返回 `timings{captureMs,stateMs,modelMs,actionMs,totalMs}`，遥测累计 `fastPathHits` 与 `capture.prewarms`。 |
| **Gemini Live 全双工** | 全双工是默认运行形态：已配置 Gemini Key 时展开 HUD 即自动开始持续上行 16 kHz PCM、下行 24 kHz 原生语音；host 约 1 fps 推送最新 JPEG 屏幕帧，支持自动打断（`interrupted` 立即清空未播音频）、实时输入/输出转写与原生工具调用。工具包括 `skydive_desktop_action`、`skydive_local_action`、`skydive_annotate`、`dsh_computer_use`（委托当前 DSH Agent 的官方 Computer Use）。 |
| **结构化观察与确定性提速** | 新增 `skydive_observe`（一次返回前台 App/窗口 + E# AX 控件 + O# OCR 行与像素坐标）、`skydive_rank_items`（宿主解析 `657.2万/735.4万/1.2亿/12.3k/1,234` 等并确定性排序，返回 winner）、`skydive_desktop_batch`（先整体校验、再顺序执行最多 8 步原生动作，失败即停）。DSH 侧新增 `skydive_report`，Computer Use 完成/失败后把结果回注 Gemini 全双工会话，让鲸鱼娘主动语音汇报。 |
| **效果优先** | 默认每轮保留完整截图；动作轮输出上限 1024 tokens，默认最多 6 轮（上限 8）、单任务预算 32000 tokens；同轮重复桌面动作自动去重；对话记忆保留最近 8 轮（≤16 条、每条 ≤1200 字符），HUD 显示「记忆 N 条」并可一键清空。 |
| **复杂任务自动交接** | 当快引擎达到预算或轮次上限、出现 `max-tokens`/不支持动作/AX 失败，或模型明确表示需要完整桌面领航时：面板显示「交给 DSH 执行」，语音模式自动把**原始任务 + 快引擎已执行步骤 + 完整领航提示词**发回当前 DSH 会话继续（运行中 `steer`、空闲 `queue`），避免重复已完成步骤。它继续使用 DSH 的完整 Computer Use 权限、审计与多轮规划。 |
| **隐私模式** | 一键停止看屏、清空预览、停录音/持续跟航、中止转写并释放麦克风；锁定相关按钮与语音热键。退出隐私模式后看屏与麦克风保持关闭，需手动重新开启。 |
| **角色与界面** | 原创 Q 版鲸鱼领航员「小澜」，内置于插件包；顶栏胶囊可拖动、记忆展开状态与位置；支持待命/倾听/工作/完成/错误等状态动画。 |

## 权限与隐私

- **App 授权由 DSH 官方 Computer Use 管理**：新 App 首次访问时选择「始终允许」，或到「插件 → 自动电脑操作 → 已保存的应用权限」添加；HUD 设置里有直达按钮。本插件不绕过 DSH 的逐 App 授权与审批。
- **数据边界**：预览帧只在本机内存和临时文件中短暂中转，读取后删除；语音 PCM 只在内存中交给 DSH 语音服务；不保存截图或音频到日志；偏好保存在 `~/.dsh/skydive/settings.json`。**全双工模式开启时**，16 kHz 麦克风 PCM、24 kHz 模型音频与约 1 fps 屏幕 JPEG 会经本机 Host 转发到 Google Gemini Live API，直到你停止全双工或开启隐私模式。
- **最近发令**：仅本机保存最近 40 条用户文本、模式、时间与状态（`~/.dsh/skydive/history.json`，0600），可一键清除。
- **敏感操作守则**：发送消息/邮件、删除文件、付款、提交表单、安装软件、修改账号权限/密码前，领航会先停下来请你确认；密码、验证码、支付信息由你本人输入。
- **隐私模式作用域**：约束 HUD 自己的预览、麦克风与提示词中的 HUD 边界，不等同于对 DSH Agent 的全局禁截屏沙箱。

## 配置

可在 HUD 设置面板修改，保存在 `~/.dsh/skydive/settings.json`（或 `$DSH_HOME/skydive/settings.json`）：

| 字段 | 默认值 | 说明 |
|---|---|---|
| `captureEnabled` | `true` | 允许预览抓帧；隐私模式下强制关闭 |
| `frameIntervalMs` | `900` | 抓帧间隔，500–5000 ms |
| `mouseSpeed` | `normal` | 鼠标速度偏好 `slow` / `normal` / `fast`（快模式同时减少操作动画） |
| `customInstructions` | `""` | 自定义规则，≤600 字符 |
| `voiceAutoSend` | `false` | 单次语音转写后是否自动发令；关闭时先写入输入框 |
| `voiceLang` | `zh-CN` | 识别语言提示（`zh-CN` / `en-US` / `ja-JP` 等） |
| `privacyMode` | `false` | 隐私模式 |
| `hotkeyContinuous` / `hotkeySingle` / `hotkeyStop` | `Control+Option+Space` / `Control+Option+M` / `Shift+Command+Period` | 三个互不相同的系统全局快捷键 |

### Gemini Live 全双工配置

- **API Key（窗口内配置，仅 Host 读取，不回显浏览器）**：点 HUD 右上角设置，在「Gemini Live 全双工」区域填写 API Key / 模型 / 音色并保存；Key 只写入 `~/.dsh/skydive/gemini.key`（0600），窗口只显示「已配置」。也兼容环境变量 `GEMINI_API_KEY` / `GOOGLE_API_KEY`。
- **默认模型**：`gemini-3.8-live`，可在窗口设置中修改（保存到 `~/.dsh/skydive/gemini.json`）；音色同样可在窗口配置，也兼容环境变量 `SKYDIVE_GEMINI_MODEL` / `SKYDIVE_GEMINI_VOICE`。
- **默认行为**：配置好 Gemini Key 后展开 HUD 自动开启全双工；底部「全双工」或麦克风按钮可用于手动停/开；停止键与全局停止快捷键优先打断实时语音并取消当前任务。启动后 HUD 显示连接状态、实时字幕（你 / 鲸鱼娘）、工具执行状态，直接开口即可打断鲸鱼娘；文字输入发送给全双工模型。退出全双工或开启隐私模式即释放麦克风并停止看屏推送；敏感输入框（`AXSecureTextField`）与终端/系统设置/密码管理器等受保护应用会自动暂停看屏推送与桌面动作；连接异常会尝试用 session resumption 自动恢复。
- **默认纯 Gemini 自主循环**：简单与复杂任务默认全部由 Gemini Live 连续调用本机工具（observe/rank_items/desktop_action/desktop_batch/local_action/annotate）完成，不调用 DSH Agent、不消耗 DSH 模型额度；`dsh_computer_use` 默认不向模型声明，仅设置 `SKYDIVE_ENABLE_DSH_FALLBACK=1` 时作为可选回退启用。原生按键支持 shift/alt/option/ctrl/cmd 组合。
- **完整电脑权限（纯 Gemini 默认）**：新增 `skydive_files`（list/read/write/append/mkdir/move/copy/delete/stat，支持 ~ 与绝对路径）与 `skydive_terminal`（以当前用户身份 `/bin/zsh -lc` 执行任意命令/脚本，可指定 cwd 与最长 600s 超时，返回 exitCode/stdout/stderr）；由 Host 直接执行，不走 DSH、不消耗 DSH 额度。
- **可选浏览器 DOM 桥**：Chrome 以 `--remote-debugging-port=9222` 启动并设置 `SKYDIVE_CDP_URL=http://127.0.0.1:9222` 后，`skydive_observe` 额外返回页面可见文本/链接/按钮与坐标（最多 200 条），未开启时继续保持 AX+本地 OCR 回退。

HUD 展开状态与位置保存在 DSH 窗口 `localStorage`（`dsh.skydive.expanded`、`dsh.skydive.position`）。

## 兼容性与限制

- **DSH 需保持运行**：窗口失焦或最小化时全局热键仍可唤醒 HUD；退出 DSH 应用后 Agent 与语音停止。
- **macOS 实现范围**：实时预览（ScreenCaptureKit，`screencapture` 回退）与 Carbon 全局热键当前仅支持 macOS。
- **依赖 DSH 服务**：快答/动作循环需要可用的 DeepSeek LLM；朗读需要 DSH TTS；语音需要 DSH 语音输入提供方；权限与可用性以 DSH 实际配置为准。
- **实时交互形态**：只保留 Gemini Live 全双工（WebSocket + 16/24 kHz PCM + JPEG，非 WebRTC 音视频）。界面已移除 DeepSeek 分段快答、持续跟航与独立 pilot 面板；简单操作用原生助手，结构化读取用 `skydive_observe` / `skydive_rank_items`，批量动作用 `skydive_desktop_batch`，复杂任务通过 `dsh_computer_use` 交给 DSH Agent；受保护输入自动暂停自动化。
- **单实例 HUD**：跟随当前选中的 DSH 会话；切换会话会停止持续跟航并重置临时任务状态。
- **标注与界面**：标注意在 HUD 预览上显示，不覆盖其他 App 原生窗口；桌面操作动画复用 DSH 自带偏好设置。

## 开发与测试

```bash
npm install
npm run build                        # esbuild 打包 src/client.jsx → client.js
npm test                             # 单元/契约测试（默认跳过需真实抓屏的一项）
SKYDIVE_LIVE_CAPTURE=1 npm test      # 连同真实 ScreenCaptureKit 抓屏一起跑
npm run test:ui                      # 无头 Chrome UI 夹具检查
npm run verify                       # build + unit + package hygiene + UI fixture
```

当前基线：**92 项单元/契约测试**（默认 91 pass + 1 skipped，live capture 全过）、**10 项无头 UI 检查**；包含真实 DeepSeek 端到端任务验收记录（见 [docs/TESTING.md](docs/TESTING.md)）。原生输入助手还有可选的 `npm run test:native-live` 真机探针（会短暂打开自动关闭的测试窗口）。

<details>
<summary>项目结构（简）</summary>

```text
index.js / lib/host.js        Host 入口、路由、工具注册、状态与会话投递
src/client.jsx → client.js    HUD、角色、录音/VAD、快答/语音状态机
lib/deepseek-stream.js        DeepSeek 流式快答、看屏动作循环、记忆与交接
lib/gemini-live.js            Gemini Live 全双工适配层与工具执行
lib/desktop-observer.js       结构化桌面观察（前台/AX/OCR/可选 DOM 一次返回）
lib/browser-dom.js            可选 Chrome CDP DOM 读取
lib/quick-actions.js          本机秒办白名单
lib/native-input.js           原生输入/AX/状态卡助手桥接
native/*.swift                macOS 抓帧、Carbon 热键、输入/OCR 助手源码
test/ + scripts/              单元、UI 夹具、包卫生检查
docs/                         测试记录、素材说明、截图
```

</details>

更详细的测试项、验收记录与实现发现见 [docs/TESTING.md](docs/TESTING.md)；角色来源与提示词见 [docs/ASSETS.md](docs/ASSETS.md)。

## 贡献与反馈

- 问题与建议：[GitHub Issues](https://github.com/Verisw/dsh-skydive/issues)
- 发布记录：[GitHub Releases](https://github.com/Verisw/dsh-skydive/releases)
- 欢迎 PR；提交前运行 `npm run verify`，保持构建产物、测试与包卫生通过。

## License

[MIT](LICENSE) © Verisw。内置原创角色与素材说明见 [docs/ASSETS.md](docs/ASSETS.md)。
