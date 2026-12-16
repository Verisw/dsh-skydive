import test from 'node:test'
import assert from 'node:assert/strict'
import { parseQuickAction, runQuickAction } from '../lib/quick-actions.js'

test('quick-action parser strictly recognizes local instant desktop commands', () => {
  assert.deepEqual(parseQuickAction('打开计算器。'), { kind: 'open-app', target: 'Calculator', message: '秒开 计算器 啦～' })
  assert.deepEqual(parseQuickAction('帮我打开 Safari 浏览器'), { kind: 'open-app', target: 'Safari', message: '秒开 Safari 浏览器 啦～' })
  assert.deepEqual(parseQuickAction('打开 https://example.com/a?b=1'), {
    kind: 'open-url', url: 'https://example.com/a?b=1', message: '已帮船长打开网址～',
  })
  assert.deepEqual(parseQuickAction('静音'), { kind: 'set-muted', muted: true, message: '已静音～' })
  assert.deepEqual(parseQuickAction('取消静音'), { kind: 'set-muted', muted: false, message: '已取消静音～' })
  assert.deepEqual(parseQuickAction('把音量调到 30%'), { kind: 'set-volume', volume: 30, message: '音量已调到 30%～' })
  assert.equal(parseQuickAction('音量调到 150'), null)
})

test('quick-action parser rejects ambiguous, unsafe or long utterances so they stay in the agent path', () => {
  for (const text of [
    '', '   ', '把演示窗口切到深色模式', '改成只读', '执行 rm -rf /', '打开~/Applications', '打开"计算器"',
    '打开计算器并打开备忘录', 'file:///etc/passwd', 'javascript:alert(1)', '打开 https://a.test 然后删文件',
    '打开 ' + '很长的应用名'.repeat(10),
  ]) {
    assert.equal(parseQuickAction(text), null, `should not fast-path: ${text}`)
  }
})

test('quick-action runner uses safe argument arrays and reports failures for fallback', async () => {
  const calls = []
  const execImpl = async (file, args, options) => {
    calls.push({ file, args, options })
    return { stdout: '', stderr: '' }
  }
  const app = await runQuickAction(parseQuickAction('打开计算器'), { execImpl })
  assert.deepEqual(app, { ok: true, kind: 'open-app', message: '秒开 计算器 啦～' })
  assert.equal(calls[0].file, '/usr/bin/open')
  assert.deepEqual(calls[0].args, ['-a', 'Calculator'])
  assert.equal(calls[0].options.timeout, 3000)

  const volume = await runQuickAction(parseQuickAction('音量30'), { execImpl })
  assert.equal(volume.ok, true)
  assert.equal(calls[1].file, '/usr/bin/osascript')
  assert.deepEqual(calls[1].args, ['-e', 'set volume output volume 30'])

  const muted = await runQuickAction(parseQuickAction('静音'), { execImpl })
  assert.equal(muted.ok, true)
  assert.deepEqual(calls[2].args, ['-e', 'set volume output muted true'])

  const failed = await runQuickAction(parseQuickAction('打开 MissingApp'), {
    execImpl: async () => { throw Object.assign(new Error('not found'), { stderr: 'Unable to find application' }) },
  })
  assert.equal(failed.ok, false)
  assert.equal(failed.kind, 'open-app')
  assert.equal(failed.message, 'Unable to find application')
  assert.equal(await runQuickAction({ kind: 'unknown' }, { execImpl }), null)
})
