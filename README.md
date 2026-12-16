# dsh-skydive · 鲸鱼娘领航

**[English](README.en.md)**

把 ChatGPT **Skydive** 的核心交互形态带进 DeepSeek Harness：一个会看屏、能听会做、随叫随停的「鲸鱼娘领航员」。

> 不是把 OpenAI 的二进制抄过来，而是先拆解 Skydive 的公开行为，再用 DSH 已有扩展点重建同类体验。取证与边界见 [逆向分析](docs/REVERSE-ENGINEERING.md)。

![鲸鱼娘领航 · 无头浏览器夹具渲染图](docs/screenshot.png)

*上图由仓库内的无头 Chrome UI 夹具渲染，背景与屏幕画面均为合成演示数据，不含真实会话内容。头像为本仓库内置的原创 Q 版角色图「小澜 · 鲸鱼领航员」（`assets/whale-navigator.jpg`，由本项目文本提示生成，来源与提示词见 [素材说明](docs/ASSETS.md)），构建时以 data URL 内嵌进客户端包（宿主另提供同源镜像 `/api/skydive/avatar`）；不加载也不复制第三方挂件的美术素材，加载失败时回退到内置矢量 SVG。*

**实机状态（2026-12-16）**：已在 macOS 26.6.2 + DSH Desktop `0.3.0-rc.2` 中真实加载；真实 HUD 完成发令、转舵、`skydive_say/annotate/clear`、实时预览开关、完成与接管/双 Esc 停舵；语音输入已改接 DSH 官方「语音输入」的 DeepSeek 云端识别，真实麦克风录音/停止与云端转写往返已跑通（静音时返回空文本并提示「没听清」）；**角色升级为原创 Q 版立绘「小澜 · 鲸鱼领航员」**，顶栏胶囊与展开 HUD 显示构建时内嵌进 `client.js` 的 `assets/whale-navigator.jpg`（不请求 `/dsh-whale/image.png` 或其他第三方角色图片），加载失败时回退到内置矢量 SVG；真实 DSH 截图已确认新立绘显示。**持续跟航**：全局快捷键助手已实机注册，DSH 失焦时通过热键事件唤醒并进入持续跟航、再次停止均已验证；无头夹具验证了自动分段收音、首句排队发令、后续自动转舵、停用后不再收音。**新增设置内录制自定义快捷键、隐私模式和 DSH App 授权页入口**：宿主用新的动态参数版 Carbon 助手编译运行；无头夹具验证热键录制/保存、隐私模式锁定看屏/麦克风并拦截全局热键、关闭隐私后手动恢复看屏。**37 项单元/契约 + 23 项无头 UI 检查（含 Chrome 假麦克风完整录音转写、持续跟航自动分段、快捷键录制/隐私模式与原创头像无第三方请求）+ 实机抓屏全部通过**。实际说话字准与物理按键未经人工核验，CUA 启动新应用的完整路径也未验收，细节和限制见 [测试记录](docs/TESTING.md)。

## 她能做什么

- **鲸鱼娘帮你干活**：顶栏胶囊和展开面板使用本仓库原创的 Q 版立绘 **「小澜 · 鲸鱼领航员」**——蓝莓蓝渐变小长发、蓝色大眼、白色水手贝雷帽、海军白披肩与海玻璃蝴蝶结，柔和水彩质感；由本项目文本提示生成并随插件内置，不加载或复制第三方挂件角色图。配有圆形水手徽章框、光晕、白色对话气泡与状态动画——待命轻浮动、倾听光环脉冲、领航环绕轨道、完成跳起撒星、停舵柔化、报错轻抖。构建时把 `assets/whale-navigator.jpg` 以 data URL 内嵌进客户端包（宿主另提供同源静态镜像 `/api/skydive/avatar`）；头像元素加载失败时回退到仓库内置的原创矢量水手导航员 SVG。
- **实时看屏**：展开面板后，以约 1 fps（可调）抓取主屏幕预览。画面只在本机内存中转，不落盘、不上传第三方；关闭“看屏”立即停止抓取。
- **说人话就能开工**：HUD 把指令交给插件 Host 的同源 owner-only 接口，再直接写入当前 DSH Agent 的 `followup()` / `steer()`，由现有 Agent 与 Computer Use 工具（`cua_run_code` / `cua`）真正操作 Mac。她会边做边用一句话汇报，例如“找到设置啦，正在点～”。
- **边做边改 / 转舵**：任务进行中再发一句，会作为 `steer` 插到当前步骤边界，鲸鱼娘立刻采用新方向，不用等整轮结束。
- **在预览上指指点点**：新增 `skydive_annotate`、`skydive_clear` 工具。模型用 0..1 归一化坐标在预览上画圈、框、箭头、点、带字气泡；最多保留 16 条。
- **随时接管与停舵**：
  - 点预览画面；
  - 点面板里的「接管」；
  - 输入框外的状态下 1 秒内按两次 `Esc`；
  - 或点红色停止键。
  接管会取消当前回合并让鲸鱼娘停手；你再说一句就可以重新出发。
- **语音或打字**：麦克风走 **DSH 官方「语音输入」**（DeepSeek 云端识别或本地 SenseVoice），先做浏览器端录音并转成 16 kHz 单声道 WAV，再交给官方语音服务转写；支持普通话 / English / 日本語的识别语言提示（云端会自动识别语种）；可设为识别完自动发令，或先把文字放进输入框给你改。需在插件页保持官方「语音输入」启用并按官方引导完成登录或本地模型准备；未启用或未就绪时会给出可操作提示并可用键盘。
- **持续跟航（连续语音）**：在 HUD 点「持续跟航」，或按系统全局 **`⌃⌥Space`**（Control+Option+Space）开启；之后不用再点麦克风——保留 320 ms 预录，按 16 kHz PCM 能量自动检测说话，停顿约 0.9 秒即切出一句并交给官方语音转写；空闲会话自动**发令**，正在干活时自动**转舵**，然后继续听下一句。再按一次 `⌃⌥Space`、点「停止跟航」或点粉色麦克风即可终止并释放麦克风。另有全局 `⌃⌥M` 作为单次说话开/停。识别过程不清空输入框草稿；切换会话会停止持续跟航。
- **丢在后台也能用**：全局热键由宿主侧轻量 Carbon 助手监听，通过 SSE 推送唤醒 HUD，不依赖前台页面的 `keydown` 或定时器轮询；在 Finder/其他应用在前台、DSH 窗口失焦或最小化时，持续跟航仍可开关并继续处理收音结果。**DSH 应用本身需保持运行**（窗口可隐藏/最小化；退出 DSH 后 Agent 与语音都会停止）。
- **自己录制快捷键**：在 HUD 设置里点「持续跟航全局快捷键」或「单次说话全局快捷键」，直接按下想要的组合键即可。支持 Control / Option / Shift / Command 搭配字母、数字、Space、F1–F12（至少含 Control、Option 或 Command 之一，两枚快捷键需要不同）。保存后宿主会热重载 Carbon 助手，新的组合键立即生效并跨重启保留；默认仍是 `⌃⌥Space` 和 `⌃⌥M`。
- **隐私模式**：点 HUD 底部「隐私模式」或设置里勾选保存，立刻停止持续跟航/单次录音并释放麦克风、停止看屏并清空预览图；看屏、麦克风与持续跟航按钮锁定，全局热键触发语音也会被拦截，发送的指令会提示 Agent 当前 HUD 不看屏不收音，只听文字。关闭隐私模式后看屏与麦克风保持关闭，需要手动重新打开（更保守）。隐私模式管的是鲸鱼娘 HUD 自己的预览/麦克风；DSH Agent 执行任务时对 App 的访问仍由 DSH Computer Use 权限控制。
- **DSH App 授权说明**：每次打开新 App 的授权框来自 DSH 官方 Computer Use，按 App 单独保存。在授权卡或「插件 → 自动电脑操作 → 已保存的应用权限」点 **「始终允许」** 后，该 App 跨会话不再重复询问；HUD 设置里新增「打开 DSH App 授权页」直达。DSH 官方目前没有“所有 App 一键永久放行”的总开关，本插件不绕过它的授权层；DSH 输入框的「完全权限」/官方自动授权审查属于工具调用授权，与 App 授权是两层。
- **可调习惯**：鼠标速度（慢 / 标准 / 快）、看屏刷新、600 字自定义规则、语音语言、自动发令。
- **可拖动小船**：按住面板顶栏拖动，位置和展开状态保存在本机浏览器存储里。
- **快捷键汇总**：面板开合 `Ctrl+Space`（被 macOS 输入法占用时用 `Cmd+Shift+Space`；Windows/Linux 为 `Ctrl+Shift+Space`）；系统全局（macOS）持续跟航和单次说话默认 `⌃⌥Space` / `⌃⌥M`，可在设置中自行录制修改；展开面板时连按两次 `Esc` 停舵。

## 安装

要求：DeepSeek Harness `>=0.3.0-rc.2`，macOS（实时预览与全局热键只实现 macOS），并启用 DSH 的 Computer Use（`ui-cua`）与 DSH 自身的屏幕录制权限。持续跟航还需要 DSH 官方「语音输入」就绪和麦克风权限；全局热键助手会首次用系统自带 `/usr/bin/swiftc` 延迟编译并缓存到 `~/.dsh/skydive/bin/skydive-hotkey`，没有 Swift 工具链时仍可用面板按钮启用持续跟航。

### 方式 A：从 GitHub 安装

在 DSH Desktop 的 **插件 → 添加插件** 中粘贴：

```text
github:Verisw/dsh-skydive
```

非 Desktop profile 也可以用 CLI：

```bash
dsh plugin --profile web add github:Verisw/dsh-skydive
```

安装后确认 `dsh-skydive` 在已启用列表中；在 **内置插件配置 → 自动电脑操作** 里开启 Computer Use。首次抓屏时 macOS 可能要求给 DSH / 其 Computer Use 助手屏幕录制权限。

### 方式 B：本地开发（链接目录）

1. 在 `~/.dsh/profiles/<profile>/package.json` 的 `dependencies` 与 `dsh.profile.bundles` 里加入 `dsh-skydive`（依赖值用 `link:/你的路径/dsh-skydive`）。
2. 在该 profile 目录执行 `pnpm install --ignore-scripts`，或在 DSH 的插件页添加本地目录。
3. 重载/重启 DSH，确认插件状态为启用。

或者直接把仓库目录交给 DSH 插件页的本地安装入口。

## 使用

1. 安装后，DSH 窗口顶部中间会出现一条小小的鲸鱼娘胶囊「鲸鱼娘领航 · Skydive」。
2. 点她或按 **Ctrl+Space** 展开面板；macOS 输入法抢了这个组合时改按 **Cmd+Shift+Space**。
3. 输入或说出指令，例如：
   - 「把访达切成列表视图，并按修改时间排序」
   - 「打开系统设置，指出哪里能开深色模式，别替我点」
   - 「给当前备忘录加一行：周五下午三点复盘」
4. 她开始干活后，可以继续说/写补充；底部按钮会从「发令」变成「转舵」。
5. 想接手时：直接点预览，或点「接管」，或连按两次 `Esc`。
6. 点齿轮调整鼠标速度、刷新频率与自定义规则；点「看屏」可随时闭眼/睁眼。
7. 想让鲸鱼娘持续听：按 **`⌃⌥Space`**（或点面板底部「持续跟航」）。之后直接说「把这个窗口切到白天模式」「别点了，改去改标题」这类话，每句自动发令或转舵；再按 **`⌃⌥Space`** 停止。即使切到别的 App、把 DSH 放到后台或最小化，只要 DSH 仍在运行就会继续听；单次说话也可用全局 **`⌃⌥M`** 开/停。
8. 想改快捷键：点齿轮打开「领航偏好」，在「持续跟航全局快捷键 / 单次说话全局快捷键」点录制，按下新的组合键并保存。想暂时不被看屏/收音：点底部「隐私模式」；想减少 App 授权弹窗：点设置里的「打开 DSH App 授权页」，把常用 App 设为「始终允许」。

## 安全与隐私

- **复用现有权力边界**：本插件不注入键鼠、不绕过 DSH Computer Use 的应用授权、审批与审计；真实操作由已有 `cua_run_code` / `cua` 完成。本插件只注册三个展示型工具（标注、清标注、鲸鱼娘播报）。
- **持续语音边界**：只有在你明确开启「持续跟航」或单次录音时才会占用麦克风；PCM 只在内存中按语音片段切成 WAV 交给 DSH 官方语音服务转写，不写音频文件；停止跟航、切换会话或卸载插件即关闭麦克风并释放音频上下文。全局热键事件只是本地 `~/.dsh/skydive/hotkey-events.log` 中的事件名，不记录按键内容或其他键盘输入。
- **隐私模式边界**：开启后立即停看屏（`captureEnabled=false`）、停止语音并中止转写、释放麦克风；指令附带的隐私模式规则只约束鲸鱼娘的看屏/收音，不越权改动 DSH Computer Use 对 App 的授权，也不阻止 DSH Agent 按你发出的文字任务调用自己的 Computer Use 工具。
- **本机所有**：`/api/skydive/*` 路由要求 DSH 的 `owner` peer；其他主体得到 403。抓屏帧只在 Owner 同源浏览器请求时返回。
- **不存画面**：ScreenCaptureKit 单帧助手把 JPEG 写到私有临时目录，读取后立即删除；浏览器用 `blob:` URL 显示，切走或关闭后释放；插件不把截图写进日志、磁盘或第三方服务。模型看到的画面仍来自 DSH 自己授权的 Computer Use 截图。
- **敏感操作先问**：发给 Agent 的领航指令要求发送消息/邮件、删除文件、付款、提交表单、安装软件、改账号或权限前先暂停并请船长确认；密码、验证码、支付信息只由你本人输入。
- **配置在本机**：偏好写入 `~/.dsh/skydive/settings.json`（或 `$DSH_HOME/skydive/settings.json`）。展开状态、位置只保存在 DSH 窗口的 `localStorage`。

## 与 ChatGPT Skydive 的关系与差异

相同点：实时看屏预览、打字或语音下指令、边做边改、完成前可打断、屏幕标注、鼠标速度与自定义指令、双击 Esc 停止的交互骨架。

**这不是 OpenAI 客户端的等价移植**，关键差异：

| 维度 | ChatGPT Skydive（公开描述） | 本插件 |
|---|---|---|
| 形态 | ChatGPT macOS 独立客户端界面；系统级叠加层 | DSH Web 插件，用 `shell.overlay` 浮在 DSH 窗口之上 |
| 感知通道 | 官方称向模型连续流式发送桌面视频和语音 token | 浏览器抓屏约 1 fps 供你看；模型通过 DSH CUA 自己按需截图观察 |
| 语音 | 流式语音直接进入模型 | 本机麦克风录音 → DSH 官方「语音输入」的 DeepSeek 云端 / 本地 SenseVoice 整段转写后插入或发令；官方语音输入未启用时提示并退回打字 |
| 操作 | OpenAI 自研的实时 computer-use 栈与 GPT‑6 系列 | DSH 当前会话的模型 + `cua_run_code` / `cua` |
| 屏幕绘制 | 官方称可直接叠加在 macOS 桌面上 | 标注画在 HUD 的实时预览上，不覆盖其他 App 原生窗口 |
| 全局热键/取消 | 有全局快捷键；Esc 两次在系统内生效 | `Ctrl+Space` / `Cmd+Shift+Space` 与双击 Esc 只在 DSH 窗口聚焦时生效 |
| 平台 | macOS 26+，Pro/Business Premium 等 | 当前 macOS；电脑操作能力取决于 DSH CUA 权限与模型 |

**未知**：OpenAI 客户端内部函数、模型提示词、流式协议、安全分类器实现与闭源推理细节；本仓库没有通过未授权二进制分析获取这些内容。速度倍数、OSWorld 成绩均为 OpenAI 自报，未独立复测。

## 开发与验证

```bash
npm install
npm run build       # esbuild 把 src/client.jsx 打成 DSH ModuleLoader bundle
npm test            # 25 项单元/契约测试（无显示器依赖）
SKYDIVE_UPDATE_SCREENSHOT=1 npm run test:ui  # 无头 Chrome 里的 23 项 React UI 交互检查（含假麦克风、持续跟航、快捷键/隐私模式与原创头像）
SKYDIVE_LIVE_CAPTURE=1 npm test   # 额外跑真实 ScreenCaptureKit 抓屏测试
npm run verify      # build + tests + 包卫生检查 + UI 夹具检查
```

测试结果和实机验收清单见 [docs/TESTING.md](docs/TESTING.md)。

## 目录

```text
dsh-skydive/
├── index.js                     Host 入口（注册工具与 /api/skydive/*）
├── client.js                    构建产物：浏览器 ModuleLoader bundle
├── src/client.jsx               鲸鱼娘 HUD、语音、状态机、设置界面
├── lib/state.js                 设置/标注/鲸鱼娘播报的共享内存状态
├── lib/capture.js               ScreenCaptureKit 助手 + screencapture 回退
├── lib/host.js                  owner-only 路由与模型工具注册
├── lib/prompt.js                领航 / 转舵指令构造
├── native/skydive-capture.swift macOS 单帧抓屏助手源码（首次使用自动编译）
├── test/                        node:test 单元与契约测试
├── docs/                        逆向分析与测试记录
└── cordis.patch.yml             DSH bundle patch
```

## License

MIT。鲸鱼娘角色为本项目原创 SVG/CSS 绘制，不包含第三方美术素材。
