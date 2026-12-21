import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHostTools } from '../lib/host-tools.js'

test('host tools read/write/list/move/delete files and run shell scripts with user permissions', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-skydive-host-tools-'))
  const tools = createHostTools({ cwd: dir })
  const target = path.join(dir, 'nested', 'hello.txt')
  const written = await tools.fileTool({ op: 'write', path: target, content: '你好，Skydive\n' })
  assert.equal(written.ok, true)
  const appended = await tools.fileTool({ op: 'append', path: target, content: '第二行\n' })
  assert.equal(appended.ok, true)
  const read = await tools.fileTool({ op: 'read', path: target })
  assert.equal(read.ok, true)
  assert.equal(read.content, '你好，Skydive\n第二行\n')
  const listed = await tools.fileTool({ op: 'list', path: path.dirname(target) })
  assert.equal(listed.count, 1)
  assert.equal(listed.items[0].name, 'hello.txt')
  const copied = await tools.fileTool({ op: 'copy', path: target, dest: path.join(dir, 'copy.txt') })
  assert.equal(copied.ok, true)
  const moved = await tools.fileTool({ op: 'move', path: path.join(dir, 'copy.txt'), dest: path.join(dir, 'moved.txt') })
  assert.equal(moved.ok, true)
  assert.equal(fs.existsSync(path.join(dir, 'moved.txt')), true)
  const shell = await tools.runShell({ command: 'node -e "console.log(6*7)"' })
  assert.equal(shell.ok, true)
  assert.equal(shell.exitCode, 0)
  assert.equal(shell.stdout, '42')
  const failed = await tools.runShell({ command: 'node -e "process.exit(3)"' })
  assert.equal(failed.ok, false)
  assert.equal(failed.exitCode, 3)
  const removed = await tools.fileTool({ op: 'delete', path: dir, recursive: true })
  assert.equal(removed.ok, true)
  assert.equal(fs.existsSync(dir), false)
})
