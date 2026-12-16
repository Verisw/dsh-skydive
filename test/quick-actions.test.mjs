import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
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
  assert.deepEqual(parseQuickAction('音量调高 15'), { kind: 'volume-step', delta: 15, message: '正在调高音量…' })
  assert.deepEqual(parseQuickAction('小点声'), { kind: 'volume-step', delta: -10, message: '正在调低音量…' })
  assert.equal(parseQuickAction('音量调高 80'), null)
  assert.deepEqual(parseQuickAction('打开 GitHub'), { kind: 'open-url', url: 'https://github.com/', message: '秒开 GitHub 啦～' })
  assert.deepEqual(parseQuickAction('打开辅助功能设置'), {
    kind: 'open-url', url: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility', message: '秒开 辅助功能设置 啦～',
  })
  assert.deepEqual(parseQuickAction('打开下载文件夹'), {
    kind: 'open-path', target: path.join(os.homedir(), 'Downloads'), pathLabel: '下载文件夹', message: '秒开 下载文件夹 啦～',
  })
  assert.deepEqual(parseQuickAction('搜索 今天天气'), {
    kind: 'open-url', url: 'https://www.bing.com/search?q=' + encodeURIComponent('今天天气'), message: '已帮船长搜索「今天天气」～',
  })
  assert.deepEqual(parseQuickAction('百度一下 天气'), {
    kind: 'open-url', url: 'https://www.baidu.com/s?wd=' + encodeURIComponent('天气'), message: '已帮船长搜索「天气」～',
  })
  assert.deepEqual(parseQuickAction('现在几点'), { kind: 'local-time', field: 'time' })
  assert.deepEqual(parseQuickAction('今天星期几'), { kind: 'local-time', field: 'weekday' })
  assert.deepEqual(parseQuickAction('复制'), { kind: 'key-action', action: '复制', key: 'c', mods: ['command'], message: '已复制～' })
  assert.deepEqual(parseQuickAction('最小化窗口'), { kind: 'key-action', action: '最小化窗口', key: 'm', mods: ['command'], message: '已最小化窗口～' })
  assert.deepEqual(parseQuickAction('回车'), { kind: 'key-action', action: '回车', keyCode: 36, message: '已按下回车～' })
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

test('macOS folder, search and relative volume quick actions use safe local execution', async () => {
  const calls = []
  const execImpl = async (file, args) => {
    calls.push({ file, args })
    if (args.includes('get volume settings')) return { stdout: 'output volume:35, input volume:100, alert volume:100, output muted:false\n', stderr: '' }
    return { stdout: '', stderr: '' }
  }
  const folder = await runQuickAction(parseQuickAction('打开桌面'), { execImpl })
  assert.deepEqual(folder, { ok: true, kind: 'open-path', message: '秒开 桌面 啦～' })
  assert.deepEqual(calls[0].args, [path.join(os.homedir(), 'Desktop')])

  const search = await runQuickAction(parseQuickAction('谷歌一下 DeepSeek API'), { execImpl })
  assert.equal(search.ok, true)
  assert.equal(calls[1].file, '/usr/bin/open')
  assert.equal(calls[1].args[0], 'https://www.google.com/search?q=' + encodeURIComponent('DeepSeek API'))

  const accessibility = await runQuickAction(parseQuickAction('打开辅助功能设置'), { execImpl })
  assert.deepEqual(accessibility, { ok: true, kind: 'open-url', message: '秒开 辅助功能设置 啦～' })
  assert.deepEqual(calls[2].args, ['x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'])
  calls.length = 2

  const louder = await runQuickAction(parseQuickAction('音量调高 20'), { execImpl })
  assert.deepEqual(louder, { ok: true, kind: 'volume-step', message: '音量已调到 55%～' })
  assert.deepEqual(calls[2].args, ['-e', 'get volume settings'])
  assert.deepEqual(calls[3].args, ['-e', 'set volume output volume 55'])

  const clamped = await runQuickAction(parseQuickAction('音量调低 50'), { execImpl })
  assert.equal(clamped.message, '音量已调到 0%～')
  assert.deepEqual(calls.at(-1).args, ['-e', 'set volume output volume 0'])

  const time = await runQuickAction(parseQuickAction('现在几点'), {
    execImpl,
    now: () => new Date(2026, 11, 16, 9, 5).getTime(),
  })
  assert.deepEqual(time, { ok: true, kind: 'local-time', message: '现在是 09:05～' })
})

test('macOS key-action quick commands build allowlisted System Events keystrokes', async () => {
  const calls = []
  const execImpl = async (file, args) => { calls.push({ file, args }); return { stdout: '', stderr: '' } }
  const copy = await runQuickAction(parseQuickAction('复制'), { execImpl })
  assert.deepEqual(copy, { ok: true, kind: 'key-action', message: '已复制～' })
  assert.equal(calls[0].file, '/usr/bin/osascript')
  assert.deepEqual(calls[0].args, ['-e', 'tell application "System Events" to keystroke "c" using {command down}'])

  const enter = await runQuickAction(parseQuickAction('回车'), { execImpl })
  assert.deepEqual(enter, { ok: true, kind: 'key-action', message: '已按下回车～' })
  assert.deepEqual(calls[1].args, ['-e', 'tell application "System Events" to key code 36'])

  const redo = await runQuickAction(parseQuickAction('重做'), { execImpl })
  assert.deepEqual(calls[2].args, ['-e', 'tell application "System Events" to keystroke "z" using {command down, shift down}'])
  assert.equal(redo.ok, true)

  assert.equal(await runQuickAction({ kind: 'key-action', key: 'c"; do shell script "evil', mods: ['command'] }, { execImpl }), null)
  assert.equal(await runQuickAction({ kind: 'key-action', key: 'c', mods: ['command; evil'] }, { execImpl }), null)
  assert.equal(calls.length, 3)
})
