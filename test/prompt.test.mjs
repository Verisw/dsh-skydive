import test from 'node:test'
import assert from 'node:assert/strict'
import { buildSkydivePrompt, SKYDIVE_TAG } from '../lib/prompt.js'

test('full Skydive prompt includes persona, tools, task and preferences', () => {
  const prompt = buildSkydivePrompt('把 Finder 切成列表视图', {
    mouseSpeed: 'slow', customInstructions: '先告诉我再点',
  })
  assert.match(prompt, new RegExp(SKYDIVE_TAG))
  assert.match(prompt, /鲸鱼娘领航员/)
  assert.match(prompt, /把 Finder 切成列表视图/)
  assert.match(prompt, /skydive_annotate/)
  assert.match(prompt, /skydive_say/)
  assert.match(prompt, /0\.\.1/)
  assert.match(prompt, /慢/)
  assert.match(prompt, /先告诉我再点/)
  assert.match(prompt, /密码、验证码、支付信息只由船长本人输入/)
  assert.match(prompt, /cua_run_code/)
  assert.match(prompt, /不要凭记忆猜坐标或屏幕元素/)
  assert.match(prompt, /不要重复过期点击/)
  assert.match(prompt, /船长始终拥有最高控制权/)
  assert.match(prompt, /先释放再重新观察屏幕/)
})

test('steer prompt is concise and asks the agent to drop stale plans', () => {
  const prompt = buildSkydivePrompt('改成用 Safari 打开', { mouseSpeed: 'fast', customInstructions: '别动书签' }, { running: true })
  assert.match(prompt, /实时转舵/)
  assert.match(prompt, /改成用 Safari 打开/)
  assert.match(prompt, /停止已经不相关的旧计划/)
  assert.match(prompt, /快/)
  assert.match(prompt, /串行批量执行/)
  assert.match(prompt, /优先用键盘快捷键等低往返方式/)
  assert.match(prompt, /避免为确认同一状态重复截图/)
  assert.match(prompt, /在同一个 cua_run_code 脚本里直接串行批量执行/)
  assert.match(prompt, /仅在开始、卡住或结束时用 skydive_say/)
  assert.match(prompt, /别动书签/)
  assert.match(prompt, /不要凭旧画面或记忆猜坐标/)
  assert.doesNotMatch(prompt, /工作方式：/)
})

test('prompt builder trims, caps, and returns empty for blank input', () => {
  assert.equal(buildSkydivePrompt('   '), '')
  assert.equal(buildSkydivePrompt('', {}, { running: true }), '')
  const long = buildSkydivePrompt('甲'.repeat(5000), { customInstructions: '乙'.repeat(1000) })
  assert.ok(long.length < 6000)
  assert.ok(long.includes('…') === false)
})

test('privacy mode is stated in full and steer prompts', () => {
  const full = buildSkydivePrompt('整理桌面', { mouseSpeed: 'normal' }, { privacyMode: true })
  assert.match(full, /隐私模式（HUD）/)
  assert.match(full, /实时看屏、预览和鲸鱼娘麦克风已关闭/)
  const steer = buildSkydivePrompt('改成只打开文件', { mouseSpeed: 'normal' }, { running: true, privacyMode: true })
  assert.match(steer, /实时转舵/)
  assert.match(steer, /隐私模式（HUD）/)
  assert.doesNotMatch(buildSkydivePrompt('整理桌面', {}, { privacyMode: false }), /隐私模式（HUD）/)
})
