import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const here = path.dirname(fileURLToPath(import.meta.url))
const outdir = path.join(os.tmpdir(), 'dsh-skydive-ui-fixture')
const artifacts = path.join(here, '.artifacts')

function findBrowser() {
  const candidates = [
    process.env.SKYDIVE_UI_BROWSER,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean)
  return candidates.find(file => fs.existsSync(file)) || null
}

async function buildFixture() {
  fs.rmSync(outdir, { recursive: true, force: true })
  fs.mkdirSync(outdir, { recursive: true })
  fs.mkdirSync(artifacts, { recursive: true })
  await build({
    entryPoints: [path.join(here, 'fixture-entry.jsx')],
    outfile: path.join(outdir, 'app.js'),
    bundle: true,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    loader: { '.jpg': 'dataurl', '.jpeg': 'dataurl', '.png': 'dataurl' },
    jsxFactory: 'h',
    jsxFragment: 'React.Fragment',
    define: { 'process.env.NODE_ENV': '"production"' },
    legalComments: 'none',
    logLevel: 'warning',
  })
  fs.copyFileSync(path.join(here, 'index.html'), path.join(outdir, 'index.html'))
}

function writeFakeVoiceWav(file) {
  // A deterministic 48 kHz mono loop for Chrome's fake microphone: audible
  // tone bursts separated by >900 ms silence so the continuous VAD produces
  // multiple utterances, and any 1.85 s single-shot window still contains tone.
  const sampleRate = 48000
  const segments = [
    [0.25, 0], [1.0, 0.22], [1.05, 0], [0.8, 0.2],
    [1.12, 0], [0.9, 0.22], [1.2, 0],
  ]
  const samples = Math.round(segments.reduce((sum, [seconds]) => sum + seconds, 0) * sampleRate)
  const bytes = Buffer.alloc(44 + samples * 2)
  bytes.write('RIFF', 0, 'ascii')
  bytes.writeUInt32LE(bytes.length - 8, 4)
  bytes.write('WAVE', 8, 'ascii')
  bytes.write('fmt ', 12, 'ascii')
  bytes.writeUInt32LE(16, 16)
  bytes.writeUInt16LE(1, 20)
  bytes.writeUInt16LE(1, 22)
  bytes.writeUInt32LE(sampleRate, 24)
  bytes.writeUInt32LE(sampleRate * 2, 28)
  bytes.writeUInt16LE(2, 32)
  bytes.writeUInt16LE(16, 34)
  bytes.write('data', 36, 'ascii')
  bytes.writeUInt32LE(samples * 2, 40)
  let offset = 0
  for (const [seconds, amplitude] of segments) {
    const count = Math.round(seconds * sampleRate)
    for (let i = 0; i < count && offset < samples; i += 1, offset += 1) {
      const sample = amplitude === 0 ? 0 : amplitude * Math.sin((2 * Math.PI * 330 * offset) / sampleRate)
      bytes.writeInt16LE(Math.round(sample * 32767), 44 + offset * 2)
    }
  }
  fs.writeFileSync(file, bytes)
}

function serve(dir) {
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, 'http://127.0.0.1').pathname
    const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
    const file = path.join(dir, relative)
    if (!file.startsWith(dir) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.statusCode = 404
      res.end('not found')
      return
    }
    res.statusCode = 200
    res.setHeader('content-type', mime[path.extname(file)] || 'application/octet-stream')
    res.end(fs.readFileSync(file))
  })
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({ server, url: `http://127.0.0.1:${server.address().port}/` }))
  })
}

const checks = []
function pass(name) {
  checks.push(name)
  process.stdout.write(`  ✓ ${name}\n`)
}

async function main() {
  const executablePath = findBrowser()
  if (!executablePath) {
    process.stdout.write('UI fixture skipped: no Chrome/Chromium executable found (set SKYDIVE_UI_BROWSER to run it).\n')
    return
  }
  const { chromium } = await import('playwright-core')
  await buildFixture()
  const fakeAudioPath = path.join(outdir, 'fake-voice.wav')
  writeFakeVoiceWav(fakeAudioPath)
  const { server, url } = await serve(outdir)
  let browser
  try {
    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: [
        '--no-sandbox', '--disable-dev-shm-usage', '--force-color-profile=srgb',
        '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
        `--use-file-for-fake-audio-capture=${fakeAudioPath}`,
      ],
    })
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 1.5,
      locale: 'zh-CN',
      colorScheme: 'dark',
    })
    const page = await context.newPage()
    const pageErrors = []
    const consoleErrors = []
    page.on('pageerror', error => pageErrors.push(String(error?.stack || error)))
    page.on('console', message => {
      if (message.type() === 'error') consoleErrors.push(message.text())
    })

    await page.goto(url, { waitUntil: 'load' })
    await page.waitForFunction(() => window.__fixtureReady === true || Boolean(window.__fixtureError), { timeout: 10000 })
    const fixtureError = await page.evaluate(() => window.__fixtureError || null)
    assert.equal(fixtureError, null, `fixture boot failed: ${fixtureError}`)
    pass('fixture boots with real React + client.jsx')

    const pill = page.getByTestId('skydive-pill')
    await pill.waitFor({ state: 'visible' })
    assert.match(await pill.innerText(), /鲸鱼娘领航/)
    assert.match(await pill.innerText(), /Skydive/)
    assert.equal(await pill.evaluate(el => el.classList.contains('sd-pill')), true)
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-testid="skydive-avatar-pill"] .sd-avatar-img')
      return Boolean(img && img.complete && img.naturalWidth > 0)
    }, null, { timeout: 5000 })
    assert.match(await page.locator('[data-testid="skydive-avatar-pill"] .sd-avatar-img').getAttribute('src'), /^data:image\/jpeg;base64,/)
    assert.equal(await page.locator('.sd-pill-avatar img').count(), 1)
    await page.screenshot({ path: path.join(artifacts, 'collapsed.png') })
    pass('collapsed whale-girl pill is visible and labelled')

    await pill.click()
    const card = page.getByTestId('skydive-card')
    await card.waitFor({ state: 'visible' })
    const box = await card.boundingBox()
    assert.ok(box && box.width >= 680 && box.width <= 780, `unexpected card width ${box?.width}`)
    assert.ok(box.height < 900, `card taller than viewport: ${box.height}`)
    await page.waitForFunction(() => {
      const img = document.querySelector('[data-testid="skydive-avatar-hero"] .sd-avatar-img')
      return Boolean(img && img.complete && img.naturalWidth > 0)
    }, null, { timeout: 5000 })
    assert.match(await page.locator('[data-testid="skydive-avatar-hero"] .sd-avatar-img').getAttribute('src'), /^data:image\/jpeg;base64,/)
    assert.equal(await page.locator('[data-testid="skydive-avatar-hero"] .sd-avatar-img').getAttribute('alt'), '小澜 · 鲸鱼领航员')
    assert.equal(await page.locator('[data-testid="skydive-avatar-hero"] .sd-pilot-art').count(), 0)
    assert.match(await page.locator('.sd-brand-title').innerText(), /Skydive/)
    assert.match(await page.locator('.sd-bubble').innerText(), /船长/)
    pass('expanded HUD loads the bundled whale-navigator portrait, speech bubble and brand')

    await page.waitForFunction(() => {
      const img = document.querySelector('.sd-preview img')
      return Boolean(img && img.complete && img.naturalWidth > 0)
    }, { timeout: 10000 })
    const previewMetrics = await page.evaluate(() => {
      const img = document.querySelector('.sd-preview img')
      const p = document.querySelector('.sd-preview')
      return { naturalWidth: img.naturalWidth, naturalHeight: img.naturalHeight, width: p.clientWidth, height: p.clientHeight }
    })
    assert.equal(previewMetrics.naturalWidth, 1920)
    assert.equal(previewMetrics.naturalHeight, 1080)
    assert.ok(Math.abs(previewMetrics.width / previewMetrics.height - 16 / 9) < 0.04, 'preview must preserve screen aspect ratio')
    assert.equal(await page.locator('.sd-preview-label').innerText().then(t => /看屏中/.test(t)), true)
    pass('mocked ScreenCaptureKit frame displays at 16:9 with live label')

    await page.evaluate(() => window.__fixture.setAutoRunMs(0))
    const input = page.getByTestId('skydive-input')
    await input.fill('把演示窗口切到深色模式')
    await input.press('Enter')
    await page.waitForFunction(() => window.__fixture.events.length === 1)
    let events = await page.evaluate(() => window.__fixture.events)
    assert.equal(events[0].type, 'prompt')
    assert.equal(events[0].mode, 'queue')
    assert.equal(events[0].sessionId, 'demo-session')
    assert.match(events[0].text, /Skydive 实时桌面协作 · 鲸鱼娘领航/)
    assert.match(events[0].text, /把演示窗口切到深色模式/)
    assert.match(events[0].text, /skydive_annotate/)
    assert.match(events[0].text, /skydive_say/)
    assert.equal(await page.evaluate(() => window.__fixture.running), true)
    await page.waitForFunction(() => document.querySelector('.sd-bubble')?.textContent.includes('好嘞船长'), { timeout: 3000 })
    assert.equal(await card.evaluate(el => el.classList.contains('is-working')), true)
    assert.match(await page.locator('.sd-bubble').innerText(), /好嘞船长/)
    assert.match(await page.getByTestId('skydive-send').innerText(), /转舵/)
    pass('Enter sends a queue-mode Skydive prompt into the active session')

    await page.evaluate(() => {
      window.__fixture.addWhale('找到“切换为深色”啦，船长点这里～', 'working')
      window.__fixture.setAnnotations([
        { id: 'sd-1', kind: 'circle', x: 0.62, y: 0.43, radius: 0.052, color: 'amber', createdAt: 1 },
        { id: 'sd-2', kind: 'arrow', x: 0.84, y: 0.24, x2: 0.635, y2: 0.405, color: 'cyan', createdAt: 2 },
        { id: 'sd-3', kind: 'note', x: 0.62, y: 0.43, radius: 0.04, text: '这里切换深色模式', color: 'pink', createdAt: 3 },
      ])
    })
    await page.waitForFunction(() => document.querySelector('.sd-bubble')?.textContent.includes('切换为深色'), { timeout: 5000 })
    await page.waitForFunction(() => document.querySelectorAll('.sd-annotation').length === 3, { timeout: 5000 })
    assert.match(await page.locator('.sd-annotation.sd-ann-note text').textContent(), /这里切换深色模式/)
    assert.match(await page.locator('.sd-preview-foot').innerText(), /鲸鱼娘标了 3 处/)
    assert.match(await page.locator('[data-testid="skydive-avatar-hero"]').getAttribute('class'), /sd-mood-working/)
    assert.equal(await page.locator('[data-testid="skydive-avatar-hero"] .sd-avatar-orbit').count(), 1)
    await page.screenshot({ path: path.join(artifacts, 'working.png') })
    pass('agent whale speech and SVG annotations render in the live preview')

    await input.fill('改成只用键盘，别动鼠标')
    await input.press('Enter')
    await page.waitForFunction(() => window.__fixture.events.length === 2)
    events = await page.evaluate(() => window.__fixture.events)
    assert.equal(events[1].mode, 'steer')
    assert.match(events[1].text, /实时转舵/)
    assert.match(events[1].text, /改成只用键盘，别动鼠标/)
    await page.waitForFunction(() => document.querySelector('.sd-bubble')?.textContent.includes('收到转舵'), { timeout: 3000 })
    assert.match(await page.locator('.sd-bubble').innerText(), /收到转舵/)
    pass('running task receives follow-up as steer mode')

    await page.evaluate(() => {
      window.__fixture.addWhale('全部办妥啦，船长！', 'done')
      window.__fixture.setRunning(false)
    })
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-card"]')?.classList.contains('sd-phase-done'), { timeout: 5000 })
    await page.waitForFunction(() => document.querySelector('.sd-bubble')?.textContent.includes('全部办妥'), { timeout: 5000 })
    assert.match(await page.locator('.sd-bubble').innerText(), /全部办妥/)
    assert.match(await page.locator('.sd-status').innerText(), /已完成/)
    assert.equal(await page.locator('.sd-mood-done .sd-sparkles').count(), 1)
    pass('done speech and settled session produce the happy whale pose')

    // Voice: record from Chrome's fake microphone, then transcribe through the DSH speech Remote mock.
    await page.getByTestId('skydive-pilot-toggle').click()
    await page.getByTestId('skydive-pilot-panel').waitFor({ state: 'visible' })
    await page.getByTestId('skydive-pilot-voice-mode').uncheck()
    await page.getByTestId('skydive-pilot-toggle').click()
    await page.getByTestId('skydive-pilot-panel').waitFor({ state: 'detached' })
    await page.getByTestId('skydive-mic').click()
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-card"]')?.classList.contains('sd-phase-listening'), { timeout: 8000 })
    await page.waitForTimeout(2400)
    await page.getByTestId('skydive-mic').click()
    await page.waitForFunction(() => window.__fixture.events.some(e => e.type === 'transcribe'), { timeout: 10000 })
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-input"]').value.includes('把设置打开'), { timeout: 5000 })
    const voiceEvent = await page.evaluate(() => window.__fixture.events.find(e => e.type === 'transcribe'))
    assert.equal(voiceEvent.providerId, 'deepseek-asr')
    assert.equal(voiceEvent.language, 'auto')
    const wav = Buffer.from(voiceEvent.audioBase64, 'base64')
    assert.equal(wav.toString('ascii', 0, 4), 'RIFF')
    assert.equal(wav.toString('ascii', 8, 12), 'WAVE')
    assert.equal(wav.readUInt32LE(24), 16000)
    assert.equal(wav.readUInt16LE(22), 1)
    assert.equal(wav.readUInt16LE(34), 16)
    assert.ok(wav.length > 6000, `voice recording unexpectedly short: ${wav.length}`)
    let nonZero = 0
    for (let i = 44; i + 1 < wav.length; i += 2) {
      if (wav.readInt16LE(i) !== 0) nonZero += 1
    }
    assert.ok(nonZero > 100, `voice WAV contains no captured signal (${nonZero} non-zero samples)`)
    assert.match(await page.locator('.sd-bubble').innerText(), /已经写进输入框/)
    pass('voice button records via microphone, encodes 16 kHz WAV and inserts DSH speech text')

    // Provider failure is shown without destroying the draft.
    await input.fill('先留着')
    await page.evaluate(() => window.__fixture.setVoiceFailure({
      code: 'speech/transcription-failed', message: 'quota', details: { code: 'quota-exceeded', reason: 'quota exhausted' },
    }))
    await page.getByTestId('skydive-mic').click()
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-card"]')?.classList.contains('sd-phase-listening'), { timeout: 8000 })
    await page.waitForTimeout(1900)
    await page.getByTestId('skydive-mic').click()
    await page.waitForFunction(() => document.querySelector('.sd-bubble')?.textContent.includes('额度或余额不足'), { timeout: 10000 })
    assert.equal(await input.inputValue(), '先留着')
    await page.evaluate(() => window.__fixture.setVoiceFailure(null))
    await input.fill('')
    pass('speech provider failures show an actionable bubble and preserve the draft')
    await page.getByTestId('skydive-pilot-toggle').click()
    await page.getByTestId('skydive-pilot-panel').waitFor({ state: 'visible' })
    await page.getByTestId('skydive-pilot-voice-mode').check()
    await page.getByTestId('skydive-pilot-toggle').click()
    await page.getByTestId('skydive-pilot-panel').waitFor({ state: 'detached' })

    await page.getByTestId('skydive-settings-toggle').click()
    await page.getByTestId('skydive-settings').waitFor({ state: 'visible' })
    const guide = page.getByTestId('skydive-guide')
    await guide.waitFor({ state: 'visible' })
    await guide.locator('summary').click()
    assert.match(await guide.innerText(), /快速上手与自查/)
    assert.match(await guide.innerText(), /最近发令只在本机保存用户文本/)
    assert.match(await page.getByTestId('skydive-native-cua-note').innerText(), /自动电脑操作动画/)
    const animationToggle = page.getByTestId('skydive-cua-animations-static')
    await page.waitForFunction(() => window.__fixture.cuaPreferenceEvents.some(e => e.type === 'cua-preference' && e.field === 'blockAnimations' && e.value === true), null, { timeout: 4000 })
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-cua-animations-static"]')?.checked === true, null, { timeout: 3000 })
    assert.equal(await page.evaluate(() => localStorage.getItem('dsh.skydive.cuaStaticDefaultApplied')), '1')
    await animationToggle.uncheck()
    await page.waitForFunction(() => window.__fixture.cuaPreferenceEvents.some(e => e.type === 'cua-preference' && e.field === 'blockAnimations' && e.value === false), null, { timeout: 3000 })
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-cua-animations-static"]')?.checked === false, null, { timeout: 3000 })
    await page.waitForTimeout(1700)
    assert.equal(await animationToggle.isChecked(), false, 'explicit opt-out must not be overridden by the default-on loop')
    await animationToggle.check()
    await page.waitForFunction(() => {
      const events = window.__fixture.cuaPreferenceEvents.filter(e => e.type === 'cua-preference' && e.field === 'blockAnimations')
      return events.length >= 3 && events.at(-1).value === true
    }, null, { timeout: 3000 })
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-cua-animations-static"]')?.checked === true, null, { timeout: 3000 })
    const selects = page.locator('.sd-settings select')
    await selects.nth(0).selectOption('fast')
    await selects.nth(1).selectOption('1500')
    await selects.nth(2).selectOption('en-US')
    await page.locator('.sd-settings textarea').fill('先说明再点击，别碰浏览器标签页')
    await page.getByTestId('skydive-settings-voice-autosend').check()
    await page.getByTestId('skydive-save-settings').click()
    await page.getByTestId('skydive-settings').waitFor({ state: 'detached' })
    const saved = await page.evaluate(() => window.__fixture.state.settings)
    assert.deepEqual({
      mouseSpeed: saved.mouseSpeed, frameIntervalMs: saved.frameIntervalMs, voiceLang: saved.voiceLang,
      customInstructions: saved.customInstructions, voiceAutoSend: saved.voiceAutoSend,
    }, {
      mouseSpeed: 'fast', frameIntervalMs: 1500, voiceLang: 'en-US',
      customInstructions: '先说明再点击，别碰浏览器标签页', voiceAutoSend: true,
    })
    assert.match(await page.getByTestId('skydive-speed-fast').getAttribute('class'), /is-active/)
    assert.match(await page.locator('.sd-bubble').innerText(), /记住啦/)
    pass('settings drawer saves speed, cadence, language, custom rules and voice auto-send')

    // Custom global hotkeys, CUA authorization shortcut and Privacy Mode.
    await page.getByTestId('skydive-settings-toggle').click()
    await page.getByTestId('skydive-settings').waitFor({ state: 'visible' })
    await page.getByTestId('skydive-hotkey-continuous').click()
    await page.keyboard.press('Control+Alt+V')
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-hotkey-continuous"]')?.textContent.includes('⌃⌥V'))
    await page.getByTestId('skydive-hotkey-single').click()
    await page.keyboard.press('Control+Shift+F8')
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-hotkey-single"]')?.textContent.includes('⌃⇧F8'))
    assert.match(await page.getByTestId('skydive-hotkey-stop').innerText(), /⇧⌘\./)
    await page.getByTestId('skydive-hotkey-single').click()
    await page.keyboard.press('Control+Alt+V')
    await page.locator('.sd-hotkey-notice').waitFor({ state: 'visible' })
    assert.match(await page.locator('.sd-hotkey-notice').innerText(), /不同/)
    await page.keyboard.press('Escape')
    await page.getByTestId('skydive-open-cua-settings').click()
    assert.equal(await page.evaluate(() => window.__fixture.events.some(e => e.type === 'open-cua-settings' && e.id === 'ui-cua')), true)
    await page.getByTestId('skydive-save-settings').click()
    await page.getByTestId('skydive-settings').waitFor({ state: 'detached' })
    await page.waitForFunction(() => {
      const settings = window.__fixture.state.settings
      return settings.hotkeyContinuous === 'Control+Option+V' && settings.hotkeySingle === 'Control+Shift+F8' && settings.hotkeyStop === 'Shift+Command+Period'
    })
    const hotkeyBubbleText = await page.locator('.sd-kbd').innerText()
    assert.match(hotkeyBubbleText, /⌃⌥V 持续跟航/)

    const transcribesBeforePrivacy = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'transcribe').length)
    await page.getByTestId('skydive-privacy-toggle').click()
    await page.getByTestId('skydive-privacy-shield').waitFor({ state: 'visible' })
    assert.equal(await page.evaluate(() => window.__fixture.state.settings.privacyMode), true)
    assert.equal(await page.evaluate(() => window.__fixture.state.settings.captureEnabled), false)
    assert.equal(await page.locator('.sd-preview img').count(), 0)
    assert.equal(await page.getByTestId('skydive-mic').isDisabled(), true)
    assert.equal(await page.getByTestId('skydive-capture-toggle').isDisabled(), true)
    assert.equal(await page.getByTestId('skydive-continuous-toggle').isDisabled(), true)
    await page.evaluate(() => window.__fixture.emitHotkey('continuous'))
    await page.waitForTimeout(420)
    assert.equal(await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'transcribe').length), transcribesBeforePrivacy)
    assert.match(await page.locator('.sd-bubble').innerText(), /隐私模式已开启/)
    await page.getByTestId('skydive-privacy-toggle').click()
    await page.getByTestId('skydive-privacy-shield').waitFor({ state: 'detached' })
    await page.waitForFunction(() => window.__fixture.state.settings.privacyMode === false)
    assert.equal(await page.evaluate(() => window.__fixture.state.settings.captureEnabled), false, 'leaving privacy leaves capture off until manually enabled')
    await page.getByTestId('skydive-capture-toggle').click()
    await page.waitForFunction(() => window.__fixture.state.settings.captureEnabled === true)
    pass('custom hotkeys record/save, CUA authorization entry opens, and privacy mode blocks capture/microphone until turned off')

    await page.getByTestId('skydive-capture-toggle').click()
    await page.locator('.sd-placeholder.is-disabled').waitFor({ state: 'visible' })
    assert.equal(await page.evaluate(() => window.__fixture.state.settings.captureEnabled), false)
    assert.equal(await page.locator('.sd-preview img').count(), 0)
    assert.match(await page.locator('.sd-placeholder.is-disabled').innerText(), /看屏已关/)
    await page.getByTestId('skydive-capture-toggle').click()
    await page.waitForFunction(() => {
      const img = document.querySelector('.sd-preview img')
      return Boolean(img && img.complete && img.naturalWidth > 0)
    }, { timeout: 10000 })
    assert.equal(await page.evaluate(() => window.__fixture.state.settings.captureEnabled), true)
    pass('capture toggle stops frame fetches and renders the closed-eye placeholder')

    assert.equal(await page.locator('.sd-annotation').count(), 3)
    await page.getByTestId('skydive-remove-annotation-sd-1').click({ force: true })
    await page.waitForFunction(() => window.__fixture.state.annotations.length === 2, { timeout: 4000 })
    assert.deepEqual(await page.evaluate(() => window.__fixture.state.annotations.map(a => a.id)), ['sd-2', 'sd-3'])
    await page.waitForFunction(() => document.querySelector('.sd-bubble')?.textContent.includes('已移除这条标注'), null, { timeout: 4000 })
    assert.match(await page.locator('.sd-bubble').innerText(), /已移除这条标注/)
    await page.getByTestId('skydive-clear-annotations').click()
    await page.waitForFunction(() => document.querySelectorAll('.sd-annotation').length === 0, { timeout: 4000 })
    assert.match(await page.locator('.sd-bubble').innerText(), /擦干净/)
    pass('single-mark dismiss keeps other marks; clear-annotations removes remaining overlay marks')

    // Takeover by clicking the preview.
    await input.fill('打开访达的演示文件夹')
    await input.press('Enter')
    await page.waitForFunction(() => window.__fixture.events.filter(e => e.type === 'prompt').length === 3)
    assert.equal(await page.evaluate(() => window.__fixture.running), true)
    const cancelsBefore = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'cancel').length)
    await page.getByTestId('skydive-preview').click({ position: { x: 120, y: 100 } })
    await page.waitForFunction(n => window.__fixture.events.filter(e => e.type === 'cancel').length > n, cancelsBefore)
    assert.equal(await page.evaluate(() => window.__fixture.running), false)
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-card"]')?.classList.contains('sd-phase-paused'), { timeout: 3000 })
    assert.match(await page.locator('.sd-bubble').innerText(), /船长接管/)
    pass('clicking the preview takes over and cancels the active turn')

    // Double Esc while typing: first Esc blurs, second cancels.
    await input.fill('再打开备忘录')
    await input.press('Enter')
    await page.waitForFunction(() => window.__fixture.events.filter(e => e.type === 'prompt').length === 4)
    const cancelsBeforeEsc = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'cancel').length)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(120)
    await page.keyboard.press('Escape')
    await page.waitForFunction(n => window.__fixture.events.filter(e => e.type === 'cancel').length > n, cancelsBeforeEsc)
    assert.equal(await page.evaluate(() => window.__fixture.running), false)
    await page.waitForFunction(() => document.querySelector('.sd-bubble')?.textContent.includes('船长接管'), { timeout: 3000 })
    pass('two Esc presses within one second stop the task and pause')

    // Explicit Stop button.
    await input.fill('再检查一下设置')
    await input.press('Enter')
    await page.waitForFunction(() => window.__fixture.events.filter(e => e.type === 'prompt').length === 5)
    const cancelsBeforeStop = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'cancel').length)
    await page.getByTestId('skydive-stop').click()
    await page.waitForFunction(n => window.__fixture.events.filter(e => e.type === 'cancel').length > n, cancelsBeforeStop)
    await page.waitForFunction(() => document.querySelector('.sd-bubble')?.textContent.includes('已停舵'), { timeout: 3000 })
    assert.equal(await page.evaluate(() => window.__fixture.running), false)
    pass('the red stop button cancels the task without closing the panel')

    // Drag by the header and persist the position.
    const cardBox = await card.boundingBox()
    const headerBox = await page.locator('.sd-head').boundingBox()
    assert.ok(cardBox && headerBox)
    const startX = headerBox.x + 120
    const startY = headerBox.y + 18
    await page.mouse.move(startX, startY)
    await page.mouse.down()
    await page.mouse.move(startX - 56, startY + 44, { steps: 6 })
    await page.mouse.up()
    await page.waitForTimeout(100)
    const movedBox = await card.boundingBox()
    assert.ok(movedBox && Math.abs(movedBox.x - cardBox.x) > 20 && Math.abs(movedBox.y - cardBox.y) > 15, 'header drag did not move card')
    const storedPosition = await page.evaluate(() => localStorage.getItem('dsh.skydive.position'))
    assert.ok(storedPosition && storedPosition.includes('x'), 'position was not persisted')
    pass('dragging the whale card moves it and persists its position')

    // Our bundled raster portrait is primary; the original inline SVG is the missing-image fallback.
    const avatarResourceRequests = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name).filter(name => /dsh-whale|DSniang/i.test(name)))
    assert.deepEqual(avatarResourceRequests, [])
    await page.evaluate(() => {
      document.querySelector('[data-testid="skydive-avatar-hero"] .sd-avatar-img')?.dispatchEvent(new Event('error'))
    })
    await page.waitForFunction(() => Boolean(document.querySelector('[data-testid="skydive-avatar-hero"] .sd-avatar-fallback .sd-pilot-art .sd-tail')), null, { timeout: 3000 })
    assert.equal(await page.locator('[data-testid="skydive-avatar-hero"] .sd-avatar-img').count(), 0)
    pass('bundled portrait loads without third-party requests and original SVG remains as fallback')

    // Global hotkey toggles continuous follow: VAD segments fake speech with no
    // clicks, auto-sends the first utterance and steers with the next, then stops.
    await page.getByTestId('skydive-pilot-toggle').click()
    await page.getByTestId('skydive-pilot-panel').waitFor({ state: 'visible' })
    await page.getByTestId('skydive-pilot-voice-mode').uncheck()
    await page.getByTestId('skydive-pilot-toggle').click()
    await page.getByTestId('skydive-pilot-panel').waitFor({ state: 'detached' })
    const transcribeBeforeContinuous = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'transcribe').length)
    const promptsBeforeContinuous = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'prompt').length)
    await page.evaluate(() => window.__fixture.emitHotkey('continuous'))
    await page.waitForFunction(() => {
      const button = document.querySelector('[data-testid="skydive-continuous-toggle"]')
      return button?.classList.contains('is-continuous') && button.textContent.includes('停止跟航')
    }, null, { timeout: 6000 })
    await page.waitForFunction(n => window.__fixture.events.filter(e => e.type === 'transcribe').length >= n + 2, transcribeBeforeContinuous, { timeout: 22000 })
    await page.waitForFunction(n => window.__fixture.events.filter(e => e.type === 'prompt').length >= n + 2, promptsBeforeContinuous, { timeout: 6000 })
    assert.ok(await page.evaluate(() => window.__fixture.workletNodes) >= 1, 'continuous capture should use AudioWorklet when available')
    const continuousEvents = await page.evaluate(() => window.__fixture.events)
    const continuousPrompts = continuousEvents.filter(e => e.type === 'prompt').slice(promptsBeforeContinuous)
    assert.match(continuousPrompts[0].text, /Skydive 实时桌面协作 · 鲸鱼娘领航/)
    assert.equal(continuousPrompts[0].mode, 'queue')
    assert.equal(continuousPrompts[1].text, '把设置打开', 'later continuous utterances carry only the recognized transcript')
    assert.equal(continuousPrompts[1].mode, 'steer')
    assert.doesNotMatch(continuousPrompts[1].text, /Skydive 实时桌面协作|实时转舵|船长/)
    const continuousTranscribes = continuousEvents.filter(e => e.type === 'transcribe').slice(transcribeBeforeContinuous)
    const continuousWav = Buffer.from(continuousTranscribes[0].audioBase64, 'base64')
    assert.equal(continuousWav.toString('ascii', 0, 4), 'RIFF')
    assert.ok(continuousWav.length > 12000, `continuous utterance too short: ${continuousWav.length}`)
    const cancelsBeforeStopHotkey = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'cancel').length)
    await page.evaluate(() => window.__fixture.emitHotkey('stop'))
    await page.waitForFunction(() => {
      const button = document.querySelector('[data-testid="skydive-continuous-toggle"]')
      return button && !button.classList.contains('is-continuous') && button.textContent.includes('持续跟航')
    }, { timeout: 5000 })
    await page.waitForFunction(n => window.__fixture.events.filter(e => e.type === 'cancel').length > n, cancelsBeforeStopHotkey, { timeout: 5000 })
    await page.waitForFunction(() => window.__fixture.running === false, null, { timeout: 5000 })
    await page.waitForFunction(() => document.querySelector('.sd-bubble')?.textContent.includes('接管'), null, { timeout: 5000 })
    const transcribesAfterStop = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'transcribe').length)
    await page.waitForTimeout(1600)
    assert.equal(await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'transcribe').length), transcribesAfterStop)
    await page.evaluate(() => window.__fixture.setRunning(false))
    await page.getByTestId('skydive-pilot-toggle').click()
    await page.getByTestId('skydive-pilot-panel').waitFor({ state: 'visible' })
    await page.getByTestId('skydive-pilot-voice-mode').check()
    await page.getByTestId('skydive-pilot-toggle').click()
    await page.getByTestId('skydive-pilot-panel').waitFor({ state: 'detached' })
    pass('global hotkeys toggle continuous follow, auto-segment/queue/steer, and the stop hotkey cancels the active task and releases the mic')

    // Collapse, then toggle via Ctrl+Space.
    await page.getByTestId('skydive-collapse').click()
    await pill.waitFor({ state: 'visible' })
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('dsh.skydive.expanded'))), false)
    await page.screenshot({ path: path.join(artifacts, 'collapsed-working.png') })
    await page.keyboard.press('Control+Space')
    await card.waitFor({ state: 'visible' })
    await page.keyboard.press('Control+Space')
    await pill.waitFor({ state: 'visible' })
    pass('collapse button and Ctrl+Space toggle the HUD')

    // Local command history: newest entry is the cancelled steer, entries carry
    // only the user-facing text (not the system prompt), click restores draft,
    // and clear removes all local records.
    await pill.click()
    await card.waitFor({ state: 'visible' })
    await page.getByTestId('skydive-history-toggle').click()
    const historyPanel = page.getByTestId('skydive-history')
    await historyPanel.waitFor({ state: 'visible' })
    await page.waitForFunction(() => document.querySelectorAll('.sd-history-item').length >= 3, null, { timeout: 5000 })
    const newestHistory = await page.locator('.sd-history-item').first().innerText()
    assert.match(newestHistory, /转舵/)
    assert.match(newestHistory, /把设置打开/)
    assert.match(newestHistory, /已取消/)
    assert.doesNotMatch(await historyPanel.innerText(), /Skydive 实时桌面协作|鲸鱼娘领航员/)
    await page.locator('.sd-history-item').first().click()
    await historyPanel.waitFor({ state: 'detached' })
    assert.equal(await input.inputValue(), '把设置打开')
    await page.getByTestId('skydive-history-toggle').click()
    await historyPanel.waitFor({ state: 'visible' })
    await page.getByTestId('skydive-history-clear').click()
    await page.waitForFunction(() => document.querySelectorAll('.sd-history-item').length === 0 && Boolean(document.querySelector('.sd-history-empty')), null, { timeout: 5000 })
    await page.getByTestId('skydive-history-toggle').click()
    await historyPanel.waitFor({ state: 'detached' })
    pass('recent-command history persists local text, marks cancelled steers, restores draft and clears')

    const promptsBeforeQuick = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'prompt').length)
    await input.fill('打开计算器')
    await input.press('Enter')
    await page.waitForFunction(() => document.querySelector('.sd-bubble')?.textContent.includes('秒开'), null, { timeout: 4000 })
    assert.equal(await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'prompt').length), promptsBeforeQuick)
    assert.equal(await input.inputValue(), '')
    assert.equal(await page.evaluate(() => window.__fixture.running), false)
    await page.getByTestId('skydive-history-toggle').click()
    await historyPanel.waitFor({ state: 'visible' })
    const quickHistoryItem = await page.locator('.sd-history-item').first().innerText()
    assert.match(quickHistoryItem, /秒办/)
    assert.match(quickHistoryItem, /打开计算器/)
    await page.getByTestId('skydive-history-toggle').click()
    await historyPanel.waitFor({ state: 'detached' })
    pass('local quick command shows an instant done bubble without waking the agent')

    const pilotPromptsBefore = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'prompt').length)
    await page.getByTestId('skydive-pilot-toggle').click()
    const pilotPanel = page.getByTestId('skydive-pilot-panel')
    await pilotPanel.waitFor({ state: 'visible' })
    await page.getByTestId('skydive-pilot-state').waitFor({ state: 'visible' })
    await page.getByTestId('skydive-pilot-stats').waitFor({ state: 'visible' })
    const pilotStatsText = await page.getByTestId('skydive-pilot-stats').innerText()
    assert.match(pilotStatsText, /累计 3 次 · 成功 3 · 错误 0 · 平均首字 11ms/)
    assert.match(pilotStatsText, /输入 100 \/ 输出 40 tokens/)
    assert.match(pilotStatsText, /截图缓存 1\/3/)
    assert.match(pilotStatsText, /记忆 2 条/)
    await page.getByTestId('skydive-pilot-clear-history').click()
    await page.waitForFunction(() => window.__fixture.events.some(e => e.type === 'pilot-history-clear'), null, { timeout: 4000 })
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-pilot-stats"]')?.textContent.includes('记忆 0 条'), null, { timeout: 3000 })
    assert.match(await page.locator('.sd-bubble').innerText(), /已清空快引擎对话上下文/)
    const pilotStateText = await page.getByTestId('skydive-pilot-state').innerText()
    assert.match(pilotStateText, /前台：DeepSeek Harness/)
    assert.match(pilotStateText, /原生键鼠未授权/)
    assert.equal(await page.getByTestId('skydive-pilot-accessibility').isVisible(), true)
    assert.equal(await page.getByTestId('skydive-pilot-screen').isChecked(), true)
    await page.getByTestId('skydive-pilot-input').fill('解释一下什么是闭包')
    await page.getByTestId('skydive-pilot-ask').click()
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-pilot-output"]')?.textContent.includes('你好，船长！'), null, { timeout: 4000 })
    const pilotMeta = await page.getByTestId('skydive-pilot-meta').innerText()
    assert.match(pilotMeta, /deepseek-flash/)
    assert.match(pilotMeta, /首字 9ms/)
    assert.match(pilotMeta, /完成 42ms/)
    assert.match(pilotMeta, /6 输出 tokens/)
    assert.equal(await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'pilot').length), 1)
    assert.equal(await page.evaluate(() => window.__fixture.events.find(e => e.type === 'pilot')?.withScreen), true)
    assert.equal(await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'prompt').length), pilotPromptsBefore)
    await page.getByTestId('skydive-pilot-toggle').click()
    await pilotPanel.waitFor({ state: 'detached' })
    pass('DeepSeek pilot panel streams NDJSON answer without waking the session agent')

    await page.getByTestId('skydive-pilot-toggle').click()
    await pilotPanel.waitFor({ state: 'visible' })
    await page.getByTestId('skydive-pilot-input').fill('打开计算器')
    await page.getByTestId('skydive-pilot-act').click()
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-pilot-action"]')?.textContent.includes('已执行'), null, { timeout: 4000 })
    const actionLine = await page.getByTestId('skydive-pilot-action').innerText()
    assert.match(actionLine, /打开计算器/)
    assert.match(actionLine, /秒开 计算器/)
    assert.match(await page.getByTestId('skydive-pilot-output').innerText(), /已帮船长打开计算器/)
    assert.equal(await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'pilot' && e.mode === 'act').length), 1)
    assert.equal(await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'prompt').length), pilotPromptsBefore)
    await page.getByTestId('skydive-pilot-speak').click()
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-pilot-speech"]')?.textContent.includes('朗读完成'), null, { timeout: 5000 })
    assert.equal(await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'tts').length), 1)
    assert.equal(await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'prompt').length), pilotPromptsBefore)
    assert.equal(await page.getByTestId('skydive-pilot-voice-mode').isChecked(), true)
    pass('DeepSeek pilot reply speaks through streaming DeepSeek TTS PCM playback')
    await page.getByTestId('skydive-pilot-toggle').click()
    await pilotPanel.waitFor({ state: 'detached' })
    pass('DeepSeek pilot action mode performs an allowlisted local action and streams the report')

    const promptsBeforeVoicePilot = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'prompt').length)
    const pilotActsBefore = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'pilot' && e.mode === 'act').length)
    const ttsBefore = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'tts').length)
    await page.evaluate(() => window.__fixture.emitHotkey('continuous'))
    await page.waitForFunction(n => window.__fixture.events.filter(e => e.type === 'pilot' && e.mode === 'act').length > n, pilotActsBefore, { timeout: 14000 })
    await page.waitForFunction(n => window.__fixture.events.filter(e => e.type === 'tts').length > n, ttsBefore, { timeout: 12000 })
    const voiceTtsEvents = await page.evaluate(n => window.__fixture.events.filter(e => e.type === 'tts').slice(n), ttsBefore)
    assert.equal(voiceTtsEvents[0].text, '已帮船长打开计算器！')
    assert.ok(voiceTtsEvents.every(e => e.text !== '已帮船长打开计算器！窗口已经出现了。'), 'voice auto-speak should queue individual sentences instead of one full blob')
    await page.evaluate(() => window.__fixture.emitHotkey('stop'))
    await page.waitForFunction(() => {
      const button = document.querySelector('[data-testid="skydive-continuous-toggle"]')
      return button && !button.classList.contains('is-continuous') && button.textContent.includes('持续跟航')
    }, { timeout: 5000 })
    await page.waitForTimeout(1600)
    assert.equal(await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'prompt').length), promptsBeforeVoicePilot)
    pass('voice-mode continuous follow routes transcripts to pilot act and auto-speaks without DSH prompts')

    await page.getByTestId('skydive-pilot-toggle').click()
    await pilotPanel.waitFor({ state: 'visible' })
    const promptsBeforeHandoff = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'prompt').length)
    await page.getByTestId('skydive-pilot-input').fill('帮我拖拽窗口')
    await page.getByTestId('skydive-pilot-ask').click()
    await page.getByTestId('skydive-pilot-handoff').waitFor({ state: 'visible', timeout: 4000 })
    await page.getByTestId('skydive-pilot-handoff').click()
    await pilotPanel.waitFor({ state: 'detached' })
    await page.waitForFunction(n => window.__fixture.events.filter(e => e.type === 'prompt').length > n, promptsBeforeHandoff, { timeout: 4000 })
    const handoffEvent = await page.evaluate(n => window.__fixture.events.filter(e => e.type === 'prompt').slice(n).at(-1), promptsBeforeHandoff)
    assert.match(handoffEvent.text, /帮我拖拽窗口/)
    assert.equal(handoffEvent.mode, 'queue')
    pass('DeepSeek pilot handoff button escalates complex requests to DSH agent')

    const promptsBeforeSingleRealtime = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'prompt').length)
    const pilotActsBeforeSingle = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'pilot' && e.mode === 'act').length)
    const ttsBeforeSingle = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'tts').length)
    await page.getByTestId('skydive-mic').click()
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-card"]')?.classList.contains('sd-phase-listening'), { timeout: 8000 })
    await page.waitForTimeout(2400)
    await page.getByTestId('skydive-mic').click()
    await page.waitForFunction(n => window.__fixture.events.filter(e => e.type === 'pilot' && e.mode === 'act').length > n, pilotActsBeforeSingle, { timeout: 12000 })
    await page.waitForFunction(n => window.__fixture.events.filter(e => e.type === 'tts').length > n, ttsBeforeSingle, { timeout: 10000 })
    assert.equal(await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'prompt').length), promptsBeforeSingleRealtime)
    await page.waitForFunction(() => window.__fixture.events.some(e => e.type === 'pilot-prewarm'), null, { timeout: 5000 })
    const prewarmEvent = await page.evaluate(() => window.__fixture.events.find(e => e.type === 'pilot-prewarm'))
    assert.equal(prewarmEvent.withScreen, true)
    pass('single push-to-talk voice routes to pilot act with auto-speech by default')

    // Full-duplex Gemini Live mode: streaming mic PCM, transcript updates, and clean stop.
    await page.getByTestId('skydive-realtime-toggle').click()
    await page.getByTestId('skydive-realtime-panel').waitFor({ state: 'visible', timeout: 5000 })
    await page.waitForFunction(() => window.__fixture.events.some(e => e.type === 'realtime-start'), null, { timeout: 5000 })
    await page.waitForFunction(() => window.__fixture.events.some(e => e.type === 'realtime-audio' && e.bytes > 0), null, { timeout: 8000 })
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-realtime-status"]')?.textContent.includes('全双工已连接'), null, { timeout: 5000 })
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-realtime-assistant"]')?.textContent.includes('鲸鱼娘在听'), null, { timeout: 5000 })
    const realtimeStart = await page.evaluate(() => window.__fixture.events.find(e => e.type === 'realtime-start'))
    assert.equal(realtimeStart.sessionId, 'demo-session')
    assert.equal(realtimeStart.withScreen, true)
    assert.equal(realtimeStart.greet, true)
    const realtimeUser = await page.getByTestId('skydive-realtime-user').textContent()
    assert.match(realtimeUser, /帮我点击任务按钮/)
    await page.getByTestId('skydive-realtime-toggle').click()
    await page.getByTestId('skydive-realtime-panel').waitFor({ state: 'detached', timeout: 5000 })
    await page.waitForFunction(() => window.__fixture.events.some(e => e.type === 'realtime-stop'), null, { timeout: 5000 })
    pass('full-duplex Gemini Live streams mic audio, renders transcripts, and stops cleanly')

    // Complex voice tasks that exhaust the pilot must hand off to DSH with progress context.
    const promptsBeforeAutoHandoff = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'prompt').length)
    await page.evaluate(() => window.__fixture.setVoiceTranscript('复杂交接：整理所有窗口并生成报告'))
    await page.getByTestId('skydive-mic').click()
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-card"]')?.classList.contains('sd-phase-listening'), { timeout: 8000 })
    await page.waitForTimeout(2400)
    await page.getByTestId('skydive-mic').click()
    await page.waitForFunction(() => window.__fixture.events.some(e => e.type === 'pilot' && e.mode === 'act' && String(e.text).includes('复杂交接')), null, { timeout: 12000 })
    await page.waitForFunction(n => window.__fixture.events.filter(e => e.type === 'prompt').length > n, promptsBeforeAutoHandoff, { timeout: 8000 })
    const autoHandoffEvent = await page.evaluate(n => window.__fixture.events.filter(e => e.type === 'prompt').slice(n).at(-1), promptsBeforeAutoHandoff)
    assert.match(autoHandoffEvent.text, /复杂交接：整理所有窗口并生成报告/)
    assert.match(autoHandoffEvent.text, /快引擎已尝试或已完成的步骤/)
    assert.match(autoHandoffEvent.text, /AX 触发 Button「任务按钮」 ×2/)
    assert.match(autoHandoffEvent.text, /输入文字「完成-42」/)
    assert.match(autoHandoffEvent.text, /Skydive 实时桌面协作|鲸鱼娘领航/)
    assert.ok(['queue', 'steer'].includes(autoHandoffEvent.mode), `unexpected handoff mode ${autoHandoffEvent.mode}`)
    await page.evaluate(() => window.__fixture.setVoiceTranscript('把设置打开'))
    pass('voice-mode complex task auto-handoffs to DSH with completed steps and full prompt')

    // Model output is always plain text; no innerHTML is used for model copy.
    const htmlSource = fs.readFileSync(path.join(root, 'client.js'), 'utf8')
    assert.equal(htmlSource.includes('dangerouslySetInnerHTML'), false)
    assert.equal(htmlSource.includes('/dsh-whale/image.png'), false)
    assert.equal(htmlSource.includes('DSniang'), false)
    assert.equal(htmlSource.includes('data:image/jpeg;base64,'), true)
    pass('client bundle never renders model text as raw HTML')

    assert.deepEqual(pageErrors, [], `page errors: ${pageErrors.join('\n')}`)
    assert.deepEqual(consoleErrors, [], `console errors: ${consoleErrors.join('\n')}`)
    pass('no uncaught page errors or console errors')

    if (process.env.SKYDIVE_UPDATE_SCREENSHOT === '1') {
      fs.copyFileSync(path.join(artifacts, 'working.png'), path.join(root, 'docs', 'screenshot.png'))
      process.stdout.write('  · copied working screenshot to docs/screenshot.png\n')
    }
    process.stdout.write(`\nUI fixture passed: ${checks.length} checks. Artifacts: ${artifacts}\n`)
  } finally {
    if (browser) await browser.close().catch(() => {})
    await new Promise(resolve => server.close(resolve))
  }
}

await main()
