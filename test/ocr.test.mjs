import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { ensureOcrBinary, formatOcrCard, recognizeImageBuffer, recognizeImageFile } from '../lib/ocr.js'

test('OCR wrapper parses helper results, errors and formats compact cards', async () => {
  const calls = []
  const okExec = async (file, args) => {
    calls.push({ file, args })
    return {
      stdout: JSON.stringify({
        ok: true, width: 1440, height: 900, count: 2,
        lines: [
          { text: ' 设置  ', pixelX: 10, pixelY: 20, pixelWidth: 50, pixelHeight: 18 },
          { text: '  保存\n', pixelX: 100, pixelY: 200, pixelWidth: 40, pixelHeight: 16 },
        ],
      }),
      stderr: '',
    }
  }
  const options = { execImpl: okExec, binaryPath: '/fake/skydive-ocr' }
  const result = await recognizeImageFile('/tmp/shot.jpg', options)
  assert.equal(result.ok, true)
  assert.equal(calls[0].file, '/fake/skydive-ocr')
  assert.deepEqual(calls[0].args, ['/tmp/shot.jpg'])
  assert.equal(formatOcrCard(result), '(10,20,50×18) 设置\n(100,200,40×16) 保存')
  assert.equal(formatOcrCard(result, { maxLines: 1 }), '(10,20,50×18) 设置')
  assert.equal(formatOcrCard(result, { maxChars: 10 }), '(10,20,50×')
  assert.equal(formatOcrCard({ ok: true, lines: [] }), '')
  assert.equal(formatOcrCard(null), '')

  const deniedExec = async () => { throw Object.assign(new Error('exit 1'), { stdout: '{"ok":false,"code":"invalid-image","message":"无法读取图片"}' }) }
  const denied = await recognizeImageFile('/tmp/bad.jpg', { execImpl: deniedExec, binaryPath: '/fake/skydive-ocr' })
  assert.deepEqual(denied, { ok: false, code: 'invalid-image', message: '无法读取图片' })

  const badExec = async () => ({ stdout: 'not json', stderr: '' })
  const malformed = await recognizeImageFile('/tmp/shot.jpg', { execImpl: badExec, binaryPath: '/fake/skydive-ocr' })
  assert.equal(malformed.ok, false)
  assert.equal(malformed.code, 'ocr-failed')
  assert.equal((await recognizeImageFile('', options)).code, 'invalid-argument')
  assert.equal((await recognizeImageBuffer(null, options)).code, 'invalid-argument')
})

test('OCR buffer helper uses a private temp file and cleans it up', async () => {
  let seenPath = null
  let existedDuringCall = false
  const execImpl = async (file, args) => {
    seenPath = args[0]
    existedDuringCall = existsSync(seenPath)
    return { stdout: JSON.stringify({ ok: true, width: 100, height: 80, count: 1, lines: [{ text: '你好', pixelX: 1, pixelY: 2, pixelWidth: 3, pixelHeight: 4 }], text: '你好' }), stderr: '' }
  }
  const result = await recognizeImageBuffer(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), { execImpl, binaryPath: '/fake/skydive-ocr' })
  assert.equal(result.ok, true)
  assert.equal(existedDuringCall, true)
  assert.ok(seenPath.startsWith(os.tmpdir()))
  assert.equal(existsSync(seenPath), false)
})

test('macOS Vision OCR helper compiles and recognizes the synthetic screenshot locally', { skip: process.platform !== 'darwin' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'skydive-ocr-test-'))
  try {
    const binaryPath = path.join(dir, 'skydive-ocr')
    assert.equal(await ensureOcrBinary({ binaryPath }), binaryPath)
    const screenshot = fileURLToPath(new URL('../docs/screenshot.png', import.meta.url))
    const result = await recognizeImageFile(screenshot, { binaryPath })
    assert.equal(result.ok, true)
    assert.equal(result.width, 2160)
    assert.equal(result.height, 1350)
    assert.ok(result.count > 5)
    assert.ok(Array.isArray(result.lines))
    assert.ok(result.lines.some(line => typeof line.pixelX === 'number' && typeof line.pixelY === 'number'))
    assert.match(result.text, /deepseek|skydive/i)
    assert.match(formatOcrCard(result), /^\(\d+,\d+,\d+×\d+\) /)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
