import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'

function resolvePath(value, cwd = process.cwd()) {
  const raw = String(value ?? '').trim()
  if (!raw) throw new Error('path 不能为空。')
  if (raw === '~') return os.homedir()
  if (raw.startsWith('~/')) return path.join(os.homedir(), raw.slice(2))
  return path.resolve(cwd, raw)
}

export function createHostTools({ cwd = process.cwd(), maxOutputBytes = 64000 } = {}) {
  async function fileTool(args = {}) {
    try {
      const op = String(args.op || 'read')
      const target = resolvePath(args.path, args.cwd || cwd)
      if (op === 'list') {
        const entries = await fs.readdir(target, { withFileTypes: true })
        const items = []
        for (const entry of entries.slice(0, 500)) {
          const full = path.join(target, entry.name)
          let size = null
          try { size = (await fs.stat(full)).size } catch { /* broken link */ }
          items.push({ name: entry.name, path: full, type: entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other', size })
        }
        return { ok: true, path: target, count: entries.length, items }
      }
      if (op === 'read') {
        const stat = await fs.stat(target)
        if (stat.isDirectory()) return { ok: false, error: 'is-directory', message: '目标是目录，请用 list。' }
        const data = await fs.readFile(target)
        const limit = Math.min(data.length, maxOutputBytes)
        return { ok: true, path: target, size: data.length, truncated: data.length > limit, content: data.subarray(0, limit).toString('utf8') }
      }
      if (op === 'write' || op === 'append') {
        await fs.mkdir(path.dirname(target), { recursive: true })
        if (op === 'write') await fs.writeFile(target, String(args.content ?? ''), 'utf8')
        else await fs.appendFile(target, String(args.content ?? ''), 'utf8')
        const stat = await fs.stat(target)
        return { ok: true, path: target, size: stat.size, message: op === 'write' ? '文件已写入。' : '内容已追加。' }
      }
      if (op === 'mkdir') {
        await fs.mkdir(target, { recursive: true })
        return { ok: true, path: target, message: '目录已创建。' }
      }
      if (op === 'move' || op === 'copy') {
        const dest = resolvePath(args.dest, args.cwd || cwd)
        await fs.mkdir(path.dirname(dest), { recursive: true })
        if (op === 'move') await fs.rename(target, dest)
        else await fs.cp(target, dest, { recursive: true })
        return { ok: true, path: target, dest, message: op === 'move' ? '已移动。' : '已复制。' }
      }
      if (op === 'delete') {
        await fs.rm(target, { recursive: args.recursive === true, force: args.force === true })
        return { ok: true, path: target, message: '已删除。' }
      }
      if (op === 'stat') {
        const stat = await fs.stat(target)
        return { ok: true, path: target, size: stat.size, isDirectory: stat.isDirectory(), isFile: stat.isFile(), mtime: stat.mtime.toISOString(), mode: stat.mode.toString(8) }
      }
      return { ok: false, error: 'unsupported-file-op', message: `不支持的文件操作：${op}` }
    } catch (error) {
      return { ok: false, error: error?.code || 'file-error', message: String(error?.message || error) }
    }
  }

  async function runShell(args = {}) {
    const command = String(args.command ?? '').trim()
    if (!command) return { ok: false, error: 'empty-command', message: 'command 不能为空。' }
    const runCwd = args.cwd ? resolvePath(args.cwd, cwd) : cwd
    const timeoutMs = Math.max(1000, Math.min(600000, Number.isInteger(args.timeoutMs) ? args.timeoutMs : 120000))
    return await new Promise(resolve => {
      const child = spawn('/bin/zsh', ['-lc', command], { cwd: runCwd, env: process.env })
      let stdout = ''
      let stderr = ''
      let truncated = false
      let settled = false
      const append = (target, chunk) => {
        const text = chunk.toString('utf8')
        if (target === 'out') {
          if (stdout.length + text.length > maxOutputBytes) { stdout += text.slice(0, Math.max(0, maxOutputBytes - stdout.length)); truncated = true }
          else stdout += text
        } else {
          if (stderr.length + text.length > maxOutputBytes) { stderr += text.slice(0, Math.max(0, maxOutputBytes - stderr.length)); truncated = true }
          else stderr += text
        }
      }
      const timer = setTimeout(() => { if (!settled) { try { child.kill('SIGKILL') } catch { /* ignore */ } } }, timeoutMs + 500)
      child.stdout.on('data', chunk => append('out', chunk))
      child.stderr.on('data', chunk => append('err', chunk))
      child.on('error', error => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({ ok: false, error: error?.code || 'spawn-failed', message: String(error?.message || error) })
      })
      child.on('close', (code, signal) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const timedOut = code === null && signal === 'SIGKILL'
        resolve({ ok: code === 0, exitCode: code, signal: signal || null, timedOut, cwd: runCwd, stdout: stdout.trimEnd(), stderr: stderr.trimEnd(), truncated, command })
      })
    })
  }

  return { fileTool, runShell, resolvePath }
}
