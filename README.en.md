# dsh-skydive · Whale Pilot for DeepSeek Harness

**Skydive-style real-time desktop copiloting as a DSH plugin**: a chibi whale-girl navigator watches the screen with you, takes typed or spoken instructions, steers mid-task, annotates the live preview, and stops the moment you take over.

This is a behavior-first reconstruction inside DSH, not a port of OpenAI's macOS binary. See [REVERSE-ENGINEERING.md](docs/REVERSE-ENGINEERING.md) for the public evidence and known gaps.

![Whale-girl pilot rendered in the headless UI fixture](docs/screenshot.png)

*Screenshot rendered by the repository's headless-Chrome UI fixture with synthetic screen and demo data. The avatar is the repository's own bundled original chibi portrait "Xiaolan · Whale Navigator" (`assets/whale-navigator.jpg`, generated from a project text prompt; provenance and prompt in [ASSETS.md](docs/ASSETS.md)), embedded into the client bundle as a data URL at build time (the host also mirrors it at `/api/skydive/avatar`). No third-party widget artwork is loaded or copied; an inline original SVG remains as an offline fallback.*

## Features

- Whale-girl HUD (`shell.overlay`) using the original bundled chibi portrait "Xiaolan · Whale Navigator": long blueberry hair, big aqua eyes, white sailor beret, navy-and-white cape and a sea-glass bow. The image is generated from this project's own text prompt, stored under `assets/`, and embedded into the client bundle as a data URL at build time (the host also mirrors it at `/api/skydive/avatar`); no `/dsh-whale/image.png` or third-party character art is requested. An original inline SVG sailor-navigator is kept as a fallback. Mood-aware glow/aura/orbit/sparkle animations and a white speech bubble accompany it. Draggable, collapsed by default, toggled with `Ctrl+Space` or `Cmd+Shift+Space` when macOS reserves the former for input-source switching.
- Live main-display preview (~1 fps configurable) via a lazily compiled ScreenCaptureKit helper; frames stay in memory and are deleted after reading.
- Commands become normal DSH session turns; instructions sent while a turn is running are admitted as `steer` so the agent can change course at the next step boundary.
- Presentation-only tools: `skydive_annotate` (circle / rectangle / arrow / note / dot in normalized coordinates), `skydive_clear`, `skydive_say` (whale-girl progress lines and moods).
- Takeover by clicking the preview, pressing the takeover chip, pressing Esc twice, or using the stop button. Cancellation goes through DSH's own session controller.
- Voice input through DSH's official Voice Input service (DeepSeek cloud ASR or local SenseVoice): browser-side recording to 16 kHz mono WAV, then transcription through `remote.speech`. Also includes custom instructions, cursor-speed preference, capture toggle, frame interval and voice language settings.
- Continuous follow mode: toggle "持续跟航" in the HUD or press the system-wide `Control+Option+Space` hotkey. It keeps the microphone open, splits PCM into utterances with energy-based VAD (320 ms pre-roll, ~0.9 s trailing silence), transcribes each segment through DSH Voice Input, automatically queues the first command and steers later utterances, then keeps listening until you toggle it off. `Control+Option+M` toggles one-shot voice capture. A tiny host-side Carbon hotkey helper is delivered over SSE, so toggles still work while DSH is unfocused or minimized (DSH itself must stay running).
- Owner-only same-origin API routes: `/api/skydive/state`, `/config`, `/frame`, `/clear`.

## Requirements

- DeepSeek Harness `>=0.3.0-rc.2`
- macOS (ScreenCaptureKit helper; macOS 14+ for `SCScreenshotManager`, with a `screencapture` fallback)
- DSH Computer Use enabled (`ui-cua`) with Screen Recording / Accessibility grants

## Install

From the DSH Desktop Plugins → Add plugin dialog:

```text
github:Verisw/dsh-skydive
```

Or in a non-Desktop profile:

```bash
dsh plugin --profile web add github:Verisw/dsh-skydive
```

Then enable the `dsh-skydive` bundle and make sure Computer Use is enabled.

## Use

Click the whale-girl pill at the top of the DSH window or press `Ctrl+Space` / `Cmd+Shift+Space`. Type or speak a task. While the agent runs, the send button changes to “转舵” and a new message is delivered as steering. Click the preview or use “接管”, `Esc` twice, or the stop button to take over. Click the gear for custom instructions, mouse speed, frame interval and voice settings.

## Safety & privacy

- Real input remains in DSH's authorized CUA pipeline with its approval/audit behavior. This plugin adds only display/annotation/speech helpers.
- `/api/skydive/*` requires the owner peer; other principals receive 403.
- Captures are written to a private temp directory, read, and immediately deleted. They are not persisted, uploaded, or written to logs. Model vision still comes only from DSH's own authorized Computer Use screenshots.
- The instruction template asks the agent to pause for confirmation before sending messages, deleting, paying, submitting forms, installing software or changing accounts, and to leave passwords/OTP/payment data to the user.
- Settings live in `~/.dsh/skydive/settings.json` (or `$DSH_HOME/skydive`).

## Important differences from OpenAI Skydive

OpenAI's public launch material describes a native macOS app with continuous desktop video and audio-token streaming, model-side real-time audio/video, OS-level overlays and global hotkeys. This plugin is a DSH-window overlay; it captures periodic frames for the human preview while the model uses DSH's existing Computer Use tools; voice records the microphone, encodes 16 kHz mono WAV and transcribes through DSH's official Voice Input service (DeepSeek cloud ASR or local SenseVoice); annotations appear in the preview rather than over arbitrary native windows; shortcuts only work while DSH is focused. OpenAI's internal implementation is unknown here; vendor-reported benchmarks were not reproduced.

## Develop & verify

```bash
npm install
npm run build
npm test
SKYDIVE_UPDATE_SCREENSHOT=1 npm run test:ui
SKYDIVE_LIVE_CAPTURE=1 npm test
npm run verify
```

See [docs/TESTING.md](docs/TESTING.md) and [docs/REVERSE-ENGINEERING.md](docs/REVERSE-ENGINEERING.md).

MIT License. The whale-girl illustration is original SVG/CSS authored for this project.
