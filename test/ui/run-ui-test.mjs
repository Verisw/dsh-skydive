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
    // Legacy segmented voice / DeepSeek pilot modes are gone; only full-duplex remains.
    assert.equal(await page.getByTestId('skydive-pilot-toggle').count(), 0)
    assert.equal(await page.getByTestId('skydive-continuous-toggle').count(), 0)
    assert.equal(await page.getByTestId('skydive-realtime-toggle').count(), 1)
    assert.equal(await page.getByTestId('skydive-mic').count(), 1)
    pass('HUD exposes only Gemini Live full-duplex mode')

    // Gemini API key, model and voice are configurable inside the HUD and the key is never echoed.
    await page.getByTestId('skydive-settings-toggle').click()
    await page.getByTestId('skydive-settings').waitFor({ state: 'visible', timeout: 5000 })
    await page.getByTestId('skydive-gemini-config').waitFor({ state: 'visible', timeout: 5000 })
    await page.getByTestId('skydive-gemini-key').fill('fake-gemini-key-for-ui-test')
    await page.getByTestId('skydive-gemini-model').fill('gemini-3.8-live')
    await page.getByTestId('skydive-gemini-voice').fill('Puck')
    await page.getByTestId('skydive-gemini-save').click()
    await page.waitForFunction(() => window.__fixture.events.some(e => e.type === 'gemini-config'), null, { timeout: 5000 })
    const geminiConfigEvent = await page.evaluate(() => window.__fixture.events.find(e => e.type === 'gemini-config'))
    assert.equal(geminiConfigEvent.keyLength, 'fake-gemini-key-for-ui-test'.length)
    assert.equal(geminiConfigEvent.model, 'gemini-3.8-live')
    assert.equal(geminiConfigEvent.voice, 'Puck')
    const eventJson = await page.evaluate(() => JSON.stringify(window.__fixture.events))
    assert.equal(eventJson.includes('fake-gemini-key-for-ui-test'), false, 'API key must not be echoed into events/logs')
    assert.match(await page.getByTestId('skydive-gemini-notice').innerText(), /已保存/)
    assert.equal(await page.getByTestId('skydive-gemini-key').inputValue(), '', 'key field clears after save')
    await page.getByTestId('skydive-settings-toggle').click()
    await page.getByTestId('skydive-settings').waitFor({ state: 'detached', timeout: 5000 })
    pass('Gemini API key, model and voice can be configured in the HUD without key echo')

    // Full-duplex is the only voice mode: mic starts streaming audio, transcripts appear, typing goes to Gemini.
    await page.getByTestId('skydive-mic').click()
    await page.getByTestId('skydive-realtime-panel').waitFor({ state: 'visible', timeout: 5000 })
    await page.waitForFunction(() => window.__fixture.events.some(e => e.type === 'realtime-start'), null, { timeout: 5000 })
    await page.waitForFunction(() => window.__fixture.events.some(e => e.type === 'realtime-audio' && e.bytes > 0), null, { timeout: 8000 })
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-realtime-status"]')?.textContent.includes('全双工已连接'), null, { timeout: 5000 })
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-realtime-assistant"]')?.textContent.includes('鲸鱼娘在听'), null, { timeout: 5000 })
    const realtimeStart = await page.evaluate(() => window.__fixture.events.find(e => e.type === 'realtime-start'))
    assert.equal(realtimeStart.sessionId, 'demo-session')
    assert.equal(realtimeStart.withScreen, true)
    assert.equal(realtimeStart.greet, true)
    assert.match(await page.getByTestId('skydive-realtime-user').textContent(), /帮我点击任务按钮/)
    await page.getByTestId('skydive-input').fill('帮我看一下排行榜')
    await page.getByTestId('skydive-input').press('Enter')
    await page.waitForFunction(() => window.__fixture.events.some(e => e.type === 'realtime-text'), null, { timeout: 5000 })
    assert.equal(await page.evaluate(() => window.__fixture.events.find(e => e.type === 'realtime-text').text), '帮我看一下排行榜')
    await page.waitForFunction(() => document.querySelector('[data-testid="skydive-input"]')?.value === '', null, { timeout: 3000 })
    await page.screenshot({ path: path.join(artifacts, 'working.png') })
    await page.getByTestId('skydive-mic').click()
    await page.getByTestId('skydive-realtime-panel').waitFor({ state: 'detached', timeout: 5000 })
    await page.waitForFunction(() => window.__fixture.events.some(e => e.type === 'realtime-stop'), null, { timeout: 5000 })
    pass('full-duplex is the only voice mode: mic audio, typed text, transcripts and stop work')

    // Privacy mode stops full-duplex immediately and locks the microphone.
    const stopsBeforePrivacy = await page.evaluate(() => window.__fixture.events.filter(e => e.type === 'realtime-stop').length)
    await page.getByTestId('skydive-realtime-toggle').click()
    await page.getByTestId('skydive-realtime-panel').waitFor({ state: 'visible', timeout: 5000 })
    await page.waitForFunction(() => window.__fixture.events.some(e => e.type === 'realtime-audio' && e.bytes > 0), null, { timeout: 8000 })
    await page.getByTestId('skydive-privacy-toggle').click()
    await page.getByTestId('skydive-realtime-panel').waitFor({ state: 'detached', timeout: 5000 })
    await page.waitForFunction(n => window.__fixture.events.filter(e => e.type === 'realtime-stop').length > n, stopsBeforePrivacy, { timeout: 5000 })
    assert.equal(await page.getByTestId('skydive-mic').isDisabled(), true)
    await page.getByTestId('skydive-privacy-toggle').click()
    pass('privacy mode stops full-duplex immediately and locks the microphone')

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
