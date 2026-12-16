# dsh-skydive · Whale Navigator for DeepSeek Harness

> A Skydive-style real-time desktop copilot for DeepSeek Harness: watch the screen with you, take typed or spoken commands, act through your current session, accept mid-task steering, annotate the live preview, and stop the moment you take over.

[![GitHub release](https://img.shields.io/github/v/release/Verisw/dsh-skydive?style=flat-square&label=release)](https://github.com/Verisw/dsh-skydive/releases/latest)
[![License](https://img.shields.io/github/license/Verisw/dsh-skydive?style=flat-square)](LICENSE)
[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-%3E%3D0.3.0--rc.2-4f7cff?style=flat-square)](https://github.com/Verisw/dsh-skydive)
[![Platform](https://img.shields.io/badge/platform-macOS%2014%2B-2b2f44?style=flat-square)](#compatibility--limits)
[![Tests](https://img.shields.io/badge/tests-66%20unit%20%2B%2031%20UI-brightgreen?style=flat-square)](docs/TESTING.md)

**[简体中文](README.md) · [Latest release](https://github.com/Verisw/dsh-skydive/releases/latest) · [Testing](docs/TESTING.md) · [Assets](docs/ASSETS.md)**

![dsh-skydive HUD](docs/screenshot.png)

*Synthetic HUD render produced by the repository's headless Chrome fixture. The avatar is the repository's own original chibi character "Xiaolan · Whale Navigator"; provenance and prompt are in [docs/ASSETS.md](docs/ASSETS.md).*

## What it is

**dsh-skydive** is an interactive desktop copilot inside DeepSeek Harness, not just a decorative pet:

- A whale-girl pilot pill sits at the top of DSH and opens a live preview of the screen currently being worked on.
- Type, use one-shot voice input, or enable **continuous follow** and speak naturally.
- Commands are written into the **currently selected DSH session**; the existing agent and Computer Use tools perform the real work on your Mac.
- Speaking or typing while a task is running becomes **steer**, so the agent changes course without waiting for the turn to finish.
- `skydive_say` puts short progress updates in the speech bubble; `skydive_annotate` draws circles, rectangles, arrows, dots and notes on the preview.
- Take over at any moment by clicking the preview, “接管”, the red stop button, or pressing Esc twice.

In short: **DSH already provides plugins for pets, bookkeeping, voice, and desktop control; dsh-skydive combines the relevant capabilities into one real-time copilot.**

## Why install it

| | What you get |
|---|---|
| 👀 **Live preview** | Working-display preview at ~1 fps (configurable) through a lazily compiled ScreenCaptureKit helper; it prefers the screen with the frontmost non-DSH window, then the pointer's screen, then main display. Frames stay local and are deleted after reading |
| 🎙️ **Voice + continuous follow** | One-shot voice or continuous mode: energy-based VAD splits utterances after ~0.9 s silence, transcribes through DSH official Voice Input, queues or steers, then keeps listening |
| 🧭 **Steer mid-task** | Follow-up instructions are delivered as `steer` while running, `followup` when idle |
| ✍️ **Annotations** | Circle / rectangle / arrow / dot / note overlays (up to 16); hover any mark and click × to dismiss just that one, or clear all |
| 👋 **Takeover** | Preview click, takeover chip, stop button, or double Esc; cancellation uses DSH's own session controller |
| ⌨️ **Custom global hotkeys** | Defaults `Control+Option+Space` (continuous), `Control+Option+M` (one-shot) and `Shift+Command+Period` (`⇧⌘.`, stop current task); record any allowed combo in Settings; the host reloads the Carbon helper and persists it |
| 🛡️ **Privacy Mode** | Stops capture, clears the preview, stops voice/continuous follow, aborts transcription, releases the microphone, and locks capture/mic/continuous controls; leaving Privacy Mode keeps them off until manually re-enabled |
| 🐳 **Original character** | Original bundled Q-style portrait of Xiaolan, with mood-aware glow/aura/orbit/sparkle animations |
| 🧩 **Integrates instead of replacing** | Reuses DSH Computer Use, official Voice Input, current session context, existing plugins and approvals |

## Relationship to the existing DSH plugin ecosystem

| Existing DSH capability / plugin | What it provides | What dsh-skydive adds on top |
|---|---|---|
| **Computer Use (`ui-cua`)** | Window observation, clicking/typing, app launch/control, per-app consent | Live preview, voice/command cockpit, annotations and takeover; real input still runs through the current session's `cua_run_code` / `cua`, preserving DSH authorization |
| **Voice input** | DeepSeek cloud ASR or local SenseVoice transcription | One-shot capture UI plus continuous-follow VAD, auto queue/steer, custom global hotkeys and background SSE wake-up |
| **DSH sessions / Agent** | Multi-session history, models, tools, `followup` / `steer` / `cancel` | HUD follows the active session; running sessions receive steering; stop/takeover go through DSH's own controller |
| **`dsh-whale-widget`** | Desktop pet at bottom-right, API balance and usage bookkeeping, customizable bubbles/sounds/roles, drag & snap | Coexists without conflict: the widget handles bookkeeping and cuteness; dsh-skydive handles real desktop work. The bundled character is original and does not copy widget artwork |
| **Other DSH plugins** (subagent, terminal, worktree, timeline, …) | Domain-specific extensions | No need to uninstall them; the pilot simply writes into the current session, which keeps its own model, plugins and tools |

**Project-specific additions**: live preview + annotation layer + takeover/stop; continuous voice follow with VAD; recordable, hot-reloaded system-wide Carbon hotkeys; background delivery while DSH is unfocused/minimized; Privacy Mode; original Q-style character; MIT-licensed code and reproducible test fixtures.

## Features

### Real-time desktop collaboration

- **Preview**: ScreenCaptureKit single-frame helper, ~1 fps configurable; follows the active working display (frontmost non-DSH window screen → pointer screen → main display); visible only to the local owner same-origin browser.
- **Typed / spoken commands**: type directly or use DSH official Voice Input; optionally auto-send after transcription, or insert text into the composer for editing.
- **Automatic steering**: additional input while the current session is running is sent with `steer`.
- **Annotation tools**: `skydive_annotate` (circle / rectangle / arrow / note / dot; normalized 0..1 coordinates, accepts 0..100 percentages), `skydive_clear` (all marks or one by `id`); hovering a mark on the preview reveals a × for removing only that mark while keeping the rest and the current speech bubble.
- **Recent commands**: the history button in the HUD header lists the last 40 local commands with your original wording, send/steer mode, time and cancellation state. Click an entry to put it back into the composer for editing or resending; clear all records in one click. Only user-facing text is stored, never the full system prompt, screenshots or audio; the local file is `~/.dsh/skydive/history.json` (0600).
- **Faster computer use (on by default)**: Mouse speed defaults to “fast”. On first mount the HUD also sets DSH's official `ui-cua.blockAnimations` to `true` through `configForms` (static window borders and pointer feedback, no animation holds/cooldowns) and remembers that the default was applied locally. The Settings switch can still be turned off manually; that explicit choice is preserved on later mounts. “Fast” tells the model to batch already-verified predictable simple steps after one observation, prefer low-round-trip keyboard shortcuts and skip redundant re-observation of the same state, while still pausing for confirmation on sensitive actions and verifying outcomes. This is prompt policy, not a change to the DSH CUA engine timings.
- **Local instant lane (macOS, no model / no CUA)**: Strict short utterances such as `打开计算器`, `打开 Safari 浏览器`, `打开 orca`, `打开 GitHub`, `搜索 xxx` (Bing), `百度一下 xxx`, `谷歌一下 xxx`, `打开下载文件夹`, `打开桌面`, `打开 https://…`, `静音` / `取消静音`, `音量 30%` / `音量调高` / `小点声`, or `现在几点` / `今天几号` / `今天星期几` run directly in the host through argument-array macOS `open` / `osascript` calls (never a shell), with no model turn and no DSH Computer Use; history marks them `秒办`. Failures and anything ambiguous fall back to the normal Agent + CUA path. “Fast” mode also asks the model to batch consecutive predictable actions inside one `cua_run_code` script and to cut unnecessary say/annotate turns.
- **Local key-action instant commands**: explicit phrases such as `复制`, `粘贴`, `剪切`, `撤销`, `重做`, `全选`, `保存`, `回车`, `删除`, `最小化窗口`, `关闭窗口` send fixed allowlisted macOS System Events shortcuts through `osascript` with no model turn or DSH Computer Use.
- **DeepSeek streaming quick answers (L2 core)**: The star button in the HUD header opens a streaming panel where the host calls DSH's official `ctx.llm.stream` (`deepseek-official` / `deepseek-flash`, default `reasoningEffort: low`, 512 output-token cap, compact system prompt) and streams NDJSON tokens without a DSH Agent turn. The panel shows time-to-first-token, completion time and output tokens; it never pretends to perform desktop actions. `GET /api/skydive/pilot/stream` reports availability and `POST` streams the answer.
- **DeepSeek multi-round screen-aware action loop (L2 + native L0)**: The `执行` button sends `mode:'act'`, exposing `skydive_local_action(utterances)` and `skydive_desktop_action(click/move/drag/scroll/key/type)`. Each round the model can return tool calls or 1–4 ordered local phrases; the host validates the entire round before executing any side effect, captures a fresh screenshot, and continues deciding for up to 4 rounds (≤8 actions/round, ≤16 total), streaming the final report when no tool call remains. NDJSON emits `action`/`desktop-action` events. Desktop coordinates use actual latest-screenshot pixels; pilot key tool is limited to Enter/Tab/Space/Delete/Esc/arrows (optional shift); sensitive actions require user confirmation and handoff to DSH. Native input needs Accessibility permission and returns structured errors otherwise.
- **Native macOS input/state helper (L0/L1 foundation)**: A lazily compiled Swift helper (`native/skydive-input.swift` → `~/.dsh/skydive/bin/skydive-input`) and JS bridge validate arguments on both sides and support foreground state, running apps, mouse move/click/drag/scroll, Unicode typing and modifier-key shortcuts via argument arrays. Missing Accessibility permission returns structured `accessibility-required` without pretending success. Owner-only `GET /api/skydive/screen-state` exposes a compact local state card.
- **Permission onboarding & local state card**: Opening the pilot panel reads `/api/skydive/screen-state` and shows the foreground app plus Accessibility status; when untrusted it offers an `打开辅助功能设置` button that opens the macOS Accessibility privacy pane via the local instant lane. The DeepSeek action loop prepends the compact foreground/window/focus state card to its request to reduce reliance on screenshots alone.
- **DeepSeek streaming TTS playback**: The panel's `朗读` button posts the current answer (≤500 chars) to owner-only `POST /api/skydive/pilot/speak`; the host uses DSH's official `ctx.textToSpeech` (`resolve` + `synthesize`, requires DeepSeek TTS / read-aloud bundle) and streams headerless 16-bit mono PCM as NDJSON `tts-start/audio/tts-done`. The HUD queues and plays chunks via Web Audio, with stop/close cancellation and explicit unavailable errors.
- **Local Vision OCR card (L1)**: A lazily compiled `native/skydive-ocr.swift` helper + `lib/ocr.js` runs on-device macOS Vision OCR (`zh-Hans`, `en-US`) on each captured screenshot and returns up to 80 text lines with normalized/pixel boxes. The host prepends a bounded OCR card (≤24 lines/1400 chars, `(x,y,w×h) text`) to DeepSeek action prompts to reduce visual tokens and improve text-aware targeting; OCR failures are non-fatal and temp images are deleted.
- **AX Accessibility tree card (L1)**: With Accessibility trusted, `skydive-input ax` reads the frontmost app's AX tree (≤120 nodes/depth 5; never reads text values, only role/title/description/identifier/pixel frame/enabled/focused). The DeepSeek action loop prioritizes Button/TextField/TextArea/Link/CheckBox/Tab elements into up to 14 compact `Button「title」@(x,y,w×h)` entries alongside OCR and screenshots; untrusted mode degrades to NSWorkspace frontmost info.
- **Voice straight to the fast engine + auto-speak (on by default)**: Realtime interaction is the default. Both single push-to-talk and each VAD-segmented utterance from continuous follow are transcribed and sent directly to DeepSeek `mode:'act'` (no DSH session prompt / Agent turn), and the result is automatically spoken via DeepSeek streaming TTS. The pilot panel's `语音直连快引擎` switch is checked by default; turning it off restores the original DSH draft/queue/steer behavior.
- **L3 budget, telemetry and handoff**: The fast engine aggregates calls/ok/errors, input/output/cache tokens, reasoning characters and average first-token latency (`last.stats` on GET `/api/skydive/pilot/stream`, `pilot.telemetry()`). Action loops enforce a default 12,000-token per-task budget, stop before the next model call when exhausted and summarize executed steps (`budgetExceeded:true`). Replies that require full DSH desktop piloting/confirmation are flagged `handoff:true`; the HUD shows a one-click `交给 DSH 执行` button that queues the original request to the DSH Agent.
- **Frame cache and speech barge-in**: Consecutive identical screenshot bytes (SHA-256) reuse the previous attachment reference, shot metadata and OCR card without repeating `saveImage`/OCR (`telemetry().capture = {captures, cacheHits, ocrRuns}`). Starting the mic, toggling continuous follow or issuing a new request immediately stops active TTS playback and closes its AudioContext.
- **Takeover and stop**: preview click, “接管”, stop button, or Esc twice within one second.

### Voice and continuous follow

- **One-shot**: click microphone to start/stop; browser encodes 16 kHz mono 16-bit PCM WAV and calls DSH `remote.speech.transcribe`.
- **Continuous follow**: keeps the microphone open, 320 ms pre-roll + energy VAD, trailing silence ~0.9 s; each utterance is transcribed sequentially, queued when idle, steered when running, then listening continues. The first utterance of each continuous-follow run carries the full pilot prompt; later utterances are sent as plain recognized transcripts (still delivered as `steer` while running), so the system prompt is not repeated for every sentence.
- **Low-jitter audio capture**: continuous follow prefers an `AudioWorklet` on the audio rendering thread (batches 1024 samples before VAD) and automatically falls back to `ScriptProcessor` when unavailable or blocked.
- **Global hotkeys**: macOS Carbon helper; defaults `Control+Option+Space` (continuous), `Control+Option+M` (one-shot) and `Shift+Command+Period` (stop current task). Record new combos in Settings using Control/Option/Shift/Command plus letter, digit, Space, Period or F1–F12 (at least one of Control/Option/Command, three distinct combos). The global stop hotkey also works while DSH is unfocused/minimized: it stops continuous follow, cancels one-shot recording/transcription, releases the microphone and cancels the active task (takeover); with nothing active it reports standby.
- **Background operation**: host hotkey helper wakes the HUD via SSE; works while the DSH window is unfocused or minimized as long as the DSH app stays running.
- **Session aware**: continuous follow follows the active session and stops/releases the microphone when switching sessions.

### Privacy and safety

- **Privacy Mode**: toggle the HUD chip or the Settings checkbox. It immediately stops capture and clears the preview, stops continuous follow and one-shot recording, aborts transcription, releases the microphone, and disables capture/mic/continuous controls; voice hotkeys are intercepted. After turning Privacy Mode off, capture and microphone remain off until manually enabled.
- **Reuse existing authority**: no synthetic input injection into DSH, no bypass of DSH Computer Use per-app consent or approvals. Real actions use existing `cua_run_code` / `cua`.
- **Data boundaries**: preview frames are deleted after reading and never written to logs or uploaded; microphone is used only while explicitly recording; configuration stays local. Recent-command history keeps only user text, mode, time and status locally, with no screenshots or audio, and can be cleared at any time.
- **Prompt guardrails**: instructions tell the agent to pause for confirmation before sending messages, deleting files, paying, submitting forms, installing software, or changing accounts/permissions; passwords, OTPs and payment data stay with the user.

### Character and UI

- Original Q-style whale navigator “Xiaolan”: blueberry-gradient hair, white sailor beret, navy-and-white cape, sea-glass bow. The JPEG portrait `assets/whale-navigator.jpg` is embedded into the client bundle as a data URL at build time; an original inline SVG sailor-navigator remains as fallback.
- Top pill + expandable panel, draggable, position and expanded state stored in `localStorage`.
- Mood animations: idle float, listening pulse rings, working orbit, done sparkles, paused muted, error shake.
- Settings: mouse speed (slow/normal/fast), frame interval, custom instructions (≤600 chars), voice language (Mandarin/English/Japanese), voice auto-send, Privacy Mode, custom global hotkeys.

## Install

### Requirements

- **DeepSeek Harness** `>= 0.3.0-rc.2` (tested with DSH Desktop `0.3.0-rc.2`)
- **macOS 14+** for live preview and system-wide hotkeys
- DSH **Computer Use (`ui-cua`)** enabled with Screen Recording / Accessibility grants
- For voice: DSH official **Voice Input** enabled and ready (DeepSeek cloud ASR or local SenseVoice), plus microphone permission
- Global hotkeys compile a tiny Swift helper on first use via `/usr/bin/swiftc`, cached at `~/.dsh/skydive/bin/skydive-hotkey`; without Swift tooling, manual HUD buttons still work

### From GitHub

In DSH Desktop **Plugins → Add plugin**, paste:

```text
github:Verisw/dsh-skydive
```

Or for non-Desktop profiles:

```bash
dsh plugin --profile web add github:Verisw/dsh-skydive
```

Then enable `dsh-skydive`, enable **Computer Use**, and grant macOS screen/microphone permissions as prompted.

### Local development

```bash
git clone https://github.com/Verisw/dsh-skydive.git
cd dsh-skydive
npm install
npm run build
```

Add the directory via DSH's local plugin installer, or link it into `~/.dsh/profiles/<profile>/package.json` (`dependencies` + `dsh.profile.bundles`), run `pnpm install --ignore-scripts`, and reload DSH.

## Quick start

1. A pill labeled “鲸鱼娘领航 · Skydive” appears at the top center of DSH.
2. Click it or press `Ctrl+Space` / `Cmd+Shift+Space` to expand; use the gear for settings.
3. Type a task and press Enter, for example: “Switch Finder to list view and sort by date modified”.
4. While the agent runs, add another sentence; it becomes steering. Click the preview, “接管”, or press Esc twice to take over.
5. Press `Control+Option+Space` or click “持续跟航” for hands-free continuous voice; click “隐私模式” for text-only privacy.
6. To customize hotkeys: Settings → Pilot Preferences → click the recorder → press the new combo → Save.

### Shortcut reference

| Action | Default shortcut | Scope |
|---|---|---|
| Toggle HUD | `Ctrl+Space`; `Cmd+Shift+Space` fallback when macOS reserves Ctrl+Space | DSH window focused |
| Continuous follow on/off | `Control+Option+Space` (customizable) | System-wide (macOS, while DSH runs) |
| One-shot voice on/off | `Control+Option+M` (customizable) | System-wide (macOS, while DSH runs) |
| Stop current task (takeover) | `Shift+Command+Period` (`⇧⌘.`, customizable) | System-wide (macOS, while DSH runs) |
| Stop / takeover | Esc twice within 1 s, “接管”, red stop, or preview click | HUD expanded |

### App authorization

The approval prompt for each new app comes from **DSH official Computer Use**, which stores consent per app. Choose **“Always allow”** once on the approval card or under **Plugins → Computer Use → Saved application permissions**; later sessions reuse that grant for the same app. HUD Settings includes an “Open DSH App authorization page” button. DSH currently has no official wildcard switch that permanently allows every app at once; the plugin does not bypass DSH's authorization layer. DSH's composer “Full access” and official auto-review govern tool-call approval, not per-app CUA consent.

## How it works

```mermaid
flowchart LR
    U[User] -->|type / voice / hotkey| H[HUD overlay<br/>Browser]
    H -->|transcribe| V[DSH official Voice Input<br/>DeepSeek ASR / SenseVoice]
    H -->|/api/skydive/command| R[Plugin Host<br/>session routes / config / state]
    R -->|followup / steer / cancel| A[Current session Agent<br/>DSH model + Computer Use]
    A -->|cua_run_code / cua| D[macOS desktop / apps]
    A -->|skydive_say / annotate / clear| S[Shared presentation state]
    S --> H
    K[Carbon global hotkey helper] -->|event log + SSE| H
    C[ScreenCaptureKit capture helper] -->|/api/skydive/frame| H
```

- **Client (`src/client.jsx` → `client.js`)**: `shell.overlay` HUD, recording/VAD, SSE/hotkeys, settings, state machine, original character.
- **Host (`index.js` / `lib/*`)**: 3 presentation tools, owner-only state/config/frame/command/cancel/hotkey routes, Carbon helper lifecycle, ScreenCaptureKit helper.
- **No new agent**: the HUD only writes the complete `[Skydive 实时桌面协作 · 鲸鱼娘领航]` prompt into the current session's `followup` / `steer`; model, tools, approvals and workspace stay DSH-native.

## Configuration

Stored at `~/.dsh/skydive/settings.json` (or `$DSH_HOME/skydive/settings.json`); editable from HUD Settings.

| Field | Default | Meaning |
|---|---|---|
| `captureEnabled` | `true` | Allow working-display preview capture; forced `false` in Privacy Mode |
| `frameIntervalMs` | `900` | Capture interval, 500–5000 ms |
| `mouseSpeed` | `normal` | Preference: `slow` / `normal` / `fast` |
| `customInstructions` | `""` | Custom rules, ≤600 chars, included in each prompt |
| `voiceAutoSend` | `false` | Auto-send after one-shot transcription; when off, text goes into the composer |
| `voiceLang` | `zh-CN` | BCP-47 recognition hint (`zh-CN` / `en-US` / `ja-JP`) |
| `privacyMode` | `false` | Stops HUD capture/microphone and locks controls |
| `hotkeyContinuous` | `Control+Option+Space` | Continuous-follow global hotkey |
| `hotkeySingle` | `Control+Option+M` | One-shot voice global hotkey |
| `hotkeyStop` | `Shift+Command+Period` | Global stop/takeover + voice release hotkey (all three must differ) |

Expanded state and HUD position live in DSH window `localStorage`.

## Tools and HTTP API

| Tool | Purpose |
|---|---|
| `skydive_say` | Update whale-girl bubble and mood (`idle`/`listening`/`working`/`thinking`/`done`/`paused`/`error`) |
| `skydive_annotate` | Draw circle / rectangle / arrow / note / dot on preview with 0..1 normalized coordinates (0..100 accepted) |
| `skydive_clear` | Clear annotations or transient presentation state |

| Route | Access | Purpose |
|---|---|---|
| `GET /api/skydive/state` | owner | Settings, annotations, speech and capture snapshot |
| `POST /api/skydive/config` | owner | Update preferences; hotkey changes reload the Carbon helper |
| `GET /api/skydive/frame` | owner | Working-display JPEG preview frame |
| `POST /api/skydive/clear` | owner | Clear all annotations or transient state; pass `annotationId` to remove one mark |
| `GET\|POST /api/skydive/history` | owner | Read recent local commands (GET) or clear the whole local history (POST) |
| `GET\|POST /api/skydive/pilot/stream` | owner | DeepSeek streaming quick-answer status (GET) and NDJSON token stream (POST) |
| `GET|HEAD /api/skydive/avatar` | same-origin public | Bundled original portrait JPEG mirror |
| `GET /api/skydive/hotkey` | owner | Hotkey helper readiness, active combos, event revision |
| `GET /api/skydive/hotkey/events` | owner | SSE hello snapshot and real-time hotkey events |
| `POST /api/skydive/command` | owner | Send text to active session (`queue` or `steer`) |
| `POST /api/skydive/cancel` | owner | Cancel current session turn |

## Compatibility and limits

- **macOS-only parts**: ScreenCaptureKit preview and Carbon global hotkeys; other HUD/voice/command logic is cross-platform.
- **DSH must stay running**: background/minimized window works; quitting DSH stops the agent and voice.
- **App consent belongs to DSH**: per-app “Always allow” persists; there is no official wildcard allow-all switch.
- **Speech accuracy depends on DSH Voice Input provider**: silence receipts and fake-microphone end-to-end paths are tested; real accented speech and latency should be validated locally.
- **Physical global key presses are not auto-injected in tests**: helper registration and event pipeline are verified; please confirm the key feel locally.
- **Single HUD follows the active session**: not one independent whale per session. Session chat/task history stays in DSH; HUD task presentation is reset on session switch.
- **Privacy Mode scope**: controls the HUD's own preview/microphone and informs the agent; DSH Computer Use app access remains under DSH authorization.

## Development and verification

```bash
npm install
npm run build       # esbuild bundle src/client.jsx -> client.js (avatar embedded as data URL)
npm test            # unit / contract tests (one live capture test skipped by default)
SKYDIVE_LIVE_CAPTURE=1 npm test   # include real ScreenCaptureKit capture
npm run test:ui     # headless Chrome UI fixture (real React + real client.jsx)
SKYDIVE_UPDATE_SCREENSHOT=1 npm run test:ui   # update docs/screenshot.png
npm run verify      # build + unit + package hygiene + UI fixture
```

Baseline (v0.5.28): **66 unit/contract tests + 31 headless UI checks**, plus live DSH verification on macOS 26.6.2 + DSH Desktop `0.3.0-rc.2`. Details: [docs/TESTING.md](docs/TESTING.md).

## Project layout

```text
dsh-skydive/
├── index.js                 Host entry: tools, routes, hotkey service
├── client.js                Built DSH client bundle
├── src/client.jsx           HUD, original SVG, voice/VAD, settings, state machine
├── lib/                     host, state, prompt, capture, hotkey, voice helpers
├── native/                  skydive-capture.swift, skydive-hotkey.swift
├── assets/                  icon.svg, whale-navigator.jpg (original portrait)
├── test/                    node:test suites + test/ui Chrome fixture
├── docs/                    testing, assets, screenshot
├── scripts/                 build and package checks
└── cordis.patch.yml         DSH bundle patch
```

## FAQ

**Why does opening a new app still prompt?** That is DSH Computer Use per-app consent, not the HUD. Choose “Always allow” once or add the app under Plugins → Computer Use → Saved application permissions; HUD Settings links directly there. There is no official global allow-all switch.

**Does continuous follow work while DSH is in the background?** Yes, while the DSH app is running. The host listens for global hotkeys and wakes the HUD via SSE; quitting DSH stops it.

**Can I change conflicting hotkeys?** Yes: Settings → Pilot Preferences → record buttons → press combo → Save. The Carbon helper reloads with the new combinations and values persist.

**Is the avatar copied from the existing whale widget?** No. “Xiaolan” is a project-original generated illustration with a bundled vector fallback; no third-party widget art is requested or copied. See [docs/ASSETS.md](docs/ASSETS.md).

**Does it store my screen, audio or keys?** Preview frames are temporary and deleted after reading; voice PCM is transcoded in memory and sent to DSH official Voice Input, not written as audio files; settings stay local. No telemetry.

## Contributing

Issues and feature requests: [GitHub Issues](https://github.com/Verisw/dsh-skydive/issues). Releases: [GitHub Releases](https://github.com/Verisw/dsh-skydive/releases). Before a PR, run `npm run verify` and keep `client.js` buildable and free of machine-specific paths or credentials.

## License

[MIT](LICENSE) © Verisw. See [docs/ASSETS.md](docs/ASSETS.md) for the bundled original character and provenance.
