import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import {
  accessibilityTree, clickAt, dragPointer, ensureInputBinary, executeDesktopAction, frontmostState,
  moveMouse, pressElement, pressKey, runningApps, runInput, scrollPointer, typeText,
} from '../lib/native-input.js'

test('native input wrapper validates arguments and invokes the helper as an argument array', async () => {
  const calls = []
  const execImpl = async (file, args, options) => {
    calls.push({ file, args, options })
    return { stdout: JSON.stringify({ ok: true, command: args[0] }), stderr: '' }
  }
  const binaryPath = '/fake/skydive-input'
  assert.equal((await moveMouse({ x: 12, y: 34 }, { execImpl, binaryPath })).ok, true)
  assert.deepEqual(calls.at(-1).args, ['move', '12', '34'])
  assert.equal(calls.at(-1).file, binaryPath)
  assert.equal(calls.at(-1).options.timeout, 5000)

  await clickAt({ x: 100, y: 220, button: 'right', count: 2 }, { execImpl, binaryPath })
  assert.deepEqual(calls.at(-1).args, ['click', '100', '220', 'right', '2'])

  await dragPointer({ fromX: 1, fromY: 2, toX: 30, toY: 40, durationMs: 250 }, { execImpl, binaryPath })
  assert.deepEqual(calls.at(-1).args, ['drag', '1', '2', '30', '40', '250'])

  await scrollPointer({ deltaY: -120, deltaX: 4 }, { execImpl, binaryPath })
  assert.deepEqual(calls.at(-1).args, ['scroll', '-120', '4'])
  await scrollPointer({ deltaY: 120, deltaX: 0, x: 100, y: 200 }, { execImpl, binaryPath })
  assert.deepEqual(calls.at(-1).args, ['scroll', '120', '0', '100', '200'])
  await pressElement({ title: '发送', role: 'AXButton' }, { execImpl, binaryPath })
  assert.deepEqual(calls.at(-1).args, ['press', '发送', 'AXButton', '', '1'])
  await executeDesktopAction({ kind: 'press', title: '发送', identifier: 'send-btn' }, { execImpl, binaryPath })
  assert.deepEqual(calls.at(-1).args, ['press', '发送', '', 'send-btn', '1'])
  await pressElement({ title: '任务按钮', role: 'AXButton', count: 2 }, { execImpl, binaryPath })
  assert.deepEqual(calls.at(-1).args, ['press', '任务按钮', 'AXButton', '', '2'])

  await pressKey({ keyCode: 36, modifiers: ['cmd', 'shift'] }, { execImpl, binaryPath })
  assert.deepEqual(calls.at(-1).args, ['key', '36', 'cmd', 'shift'])

  await typeText({ text: '你好，船长！' }, { execImpl, binaryPath })
  assert.deepEqual(calls.at(-1).args, ['type', '你好，船长！'])

  await frontmostState({ execImpl, binaryPath })
  assert.deepEqual(calls.at(-1).args, ['state'])
  await runningApps({ execImpl, binaryPath })
  assert.deepEqual(calls.at(-1).args, ['windows'])
  await accessibilityTree({ maxNodes: 80, maxDepth: 4 }, { execImpl, binaryPath })
  assert.deepEqual(calls.at(-1).args, ['ax', '80', '4'])
  await executeDesktopAction({ kind: 'click', x: 5, y: 6 }, { execImpl, binaryPath })
  assert.deepEqual(calls.at(-1).args, ['click', '5', '6', 'left', '1'])
  assert.equal(await executeDesktopAction({ kind: 'unknown' }, { execImpl, binaryPath }), null)
})

test('native input wrapper rejects invalid or dangerous arguments before executing', async () => {
  let called = 0
  const execImpl = async () => { called++; return { stdout: '{"ok":true}', stderr: '' } }
  const options = { execImpl, binaryPath: '/fake/skydive-input' }
  for (const result of [
    await clickAt({ x: -1, y: 10 }, options),
    await clickAt({ x: 10, y: 10, button: 'middle' }, options),
    await clickAt({ x: 10, y: 10, count: 4 }, options),
    await dragPointer({ fromX: 0, fromY: 0, toX: 10, toY: 10, durationMs: 10 }, options),
    await scrollPointer({ deltaY: 1.5 }, options),
    await pressKey({ keyCode: 200 }, options),
    await pressKey({ keyCode: 36, modifiers: ['cmd; evil'] }, options),
    await typeText({ text: '' }, options),
    await typeText({ text: 'x'.repeat(1001) }, options),
    await typeText({ text: 'a\u0000b' }, options),
    await moveMouse({ x: '10', y: 10 }, options),
    await runInput(['state', 42], options),
    await accessibilityTree({ maxNodes: 5, maxDepth: 4 }, options),
    await accessibilityTree({ maxNodes: 80, maxDepth: 9 }, options),
    await scrollPointer({ deltaY: 120, deltaX: 0, x: 100 }, options),
    await scrollPointer({ deltaY: 120, deltaX: 0, x: 100, y: -1 }, options),
    await pressElement({}, options),
    await pressElement({ title: 'a\u0000b' }, options),
    await pressElement({ title: '发送', count: 4 }, options),
  ]) {
    assert.equal(result.ok, false)
    assert.equal(result.code, 'invalid-argument')
  }
  assert.equal(called, 0)
})

test('native input wrapper parses structured helper errors and malformed responses', async () => {
  const permissionExec = async () => {
    throw Object.assign(new Error('exit 1'), { stdout: '{"ok":false,"code":"accessibility-required","message":"需要辅助功能权限"}' })
  }
  const denied = await clickAt({ x: 10, y: 10 }, { execImpl: permissionExec, binaryPath: '/fake/skydive-input' })
  assert.deepEqual(denied, { ok: false, code: 'accessibility-required', message: '需要辅助功能权限' })

  const badExec = async () => ({ stdout: 'not json', stderr: '' })
  const malformed = await frontmostState({ execImpl: badExec, binaryPath: '/fake/skydive-input' })
  assert.equal(malformed.ok, false)
  assert.equal(malformed.code, 'helper-failed')

  const throwExec = async () => { throw new Error('spawn failed') }
  const failed = await frontmostState({ execImpl: throwExec, binaryPath: '/fake/skydive-input' })
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'helper-failed')
  assert.match(failed.message, /spawn failed/)
})

test('macOS native input helper compiles and reports safe state without posting input', { skip: process.platform !== 'darwin' }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'skydive-input-test-'))
  try {
    const binaryPath = path.join(dir, 'skydive-input')
    const built = await ensureInputBinary({ binaryPath })
    assert.equal(built, binaryPath)
    const state = await frontmostState({ binaryPath })
    assert.equal(state.ok, true)
    assert.equal(typeof state.appName, 'string')
    assert.equal(typeof state.trusted, 'boolean')
    if (state.trusted) {
      if ('window' in state) assert.ok(Number.isFinite(state.window.width) && Number.isFinite(state.window.height))
    } else {
      assert.equal('window' in state, false)
    }
    const apps = await runningApps({ binaryPath })
    assert.equal(apps.ok, true)
    assert.ok(Array.isArray(apps.apps))
    assert.ok(apps.apps.some(app => app.bundleId === 'com.deepseek.dsh'))
    const ax = await accessibilityTree({ maxNodes: 80, maxDepth: 4 }, { binaryPath })
    if (ax.ok) {
      assert.ok(Array.isArray(ax.elements))
      assert.equal(typeof ax.count, 'number')
    } else {
      assert.equal(ax.code, 'accessibility-required')
    }
    const invalid = await runInput(['unknown-command'], { binaryPath })
    assert.equal(invalid.ok, false)
    assert.equal(invalid.code, 'unknown-command')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
