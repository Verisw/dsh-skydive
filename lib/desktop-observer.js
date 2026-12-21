const PREFERRED_ROLES = new Set(['AXButton', 'AXTextField', 'AXTextArea', 'AXLink', 'AXCheckBox', 'AXRadioButton', 'AXPopUpButton', 'AXComboBox', 'AXTab', 'AXMenuItem'])
const RESTRICTED_BUNDLES = new Set([
  'com.apple.terminal', 'com.googlecode.iterm2', 'dev.warp.warp-stable', 'com.apple.scripteditor2',
  'com.apple.systempreferences', 'com.apple.securityagent', 'com.apple.loginwindow',
  'com.apple.keychainaccess', 'org.keepassxc.keepassxc', 'com.1password.1password', 'com.bitwarden.desktop',
])
const RESTRICTED_NAME_RE = /terminal|iterm|warp|script editor|system settings|system preferences|keychain|keepass|1password|bitwarden|passwords|登录窗口|系统设置|钥匙串|密码/i

export function classifyFrontmostSafety(front) {
  if (!front?.ok) return { ok: false, code: front?.code || 'state-unavailable', message: front?.message || '未能读取前台状态。' }
  if (front.focusedRole === 'AXSecureTextField') {
    return { ok: false, code: 'secure-field', message: '当前焦点在密码/安全输入框，已暂停屏幕观察、屏幕推送与桌面动作。' }
  }
  if (RESTRICTED_BUNDLES.has(String(front.bundleId || '').toLowerCase()) || RESTRICTED_NAME_RE.test(`${front.appName || ''} ${front.bundleId || ''}`)) {
    return { ok: false, code: 'restricted-app', message: '当前前台是终端/系统设置/密码管理等受保护应用，已暂停屏幕观察、屏幕推送与桌面动作。' }
  }
  return { ok: true }
}

function clean(value, max) {
  return String(value ?? '').replace(/\u0000/g, '').replace(/\s+/g, ' ').trim().slice(0, max)
}

/**
 * One-shot structured snapshot of the current desktop: frontmost app/window,
 * AX controls (E#) and local OCR lines (O# with pixel boxes). This keeps
 * list/number reading deterministic instead of asking the realtime model to
 * infer everything from a 1 fps video stream.
 */
export function createDesktopObserver({
  capture = null,
  recognizeImage = null,
  getFrontmostState = null,
  getAccessibilityTree = null,
  getBrowserDom = null,
  now = () => Date.now(),
} = {}) {
  return async function observe({ includeOcr = true, includeAx = true, maxOcrLines = 100 } = {}) {
    const started = now()
    try {
      const [front, axRaw, webRaw] = await Promise.all([
        typeof getFrontmostState === 'function' ? getFrontmostState() : Promise.resolve(null),
        includeAx && typeof getAccessibilityTree === 'function'
          ? getAccessibilityTree({ maxNodes: 260, maxDepth: 8 }).catch(() => null)
          : Promise.resolve(null),
        typeof getBrowserDom === 'function' ? Promise.resolve(getBrowserDom()).catch(() => null) : Promise.resolve(null),
      ])
      const safety = classifyFrontmostSafety(front)
      if (!safety.ok) return safety
      let ax = null
      if (includeAx) {
        const rawElements = Array.isArray(axRaw?.elements) ? axRaw.elements : []
        const filtered = rawElements.filter(el => el && typeof el === 'object' && (
          PREFERRED_ROLES.has(el.role) || el.title || el.description || el.identifier
        ))
        const items = filtered.slice(0, 80).map((el, index) => ({
          id: `E${index + 1}`,
          role: clean(el.role, 40),
          title: clean(el.title, 100),
          description: clean(el.description, 100),
          identifier: clean(el.identifier, 100),
          x: Number.isFinite(Number(el.x)) ? Number(el.x) : null,
          y: Number.isFinite(Number(el.y)) ? Number(el.y) : null,
          width: Number.isFinite(Number(el.width)) ? Number(el.width) : null,
          height: Number.isFinite(Number(el.height)) ? Number(el.height) : null,
          enabled: el.enabled !== false,
        }))
        ax = {
          ok: axRaw?.ok === true,
          count: items.length,
          total: Number.isFinite(Number(axRaw?.count)) ? Number(axRaw.count) : rawElements.length,
          truncated: axRaw?.truncated === true || filtered.length > items.length,
          items,
        }
      }
      let ocr = null
      if (includeOcr) {
        const limit = Math.max(10, Math.min(200, Number.isInteger(maxOcrLines) ? maxOcrLines : 100))
        try {
          if (typeof capture?.capture === 'function' && typeof recognizeImage === 'function') {
            const shot = await capture.capture()
            if (shot?.buffer?.length) {
              const recognized = await recognizeImage(shot.buffer)
              if (recognized?.ok) {
                const rawLines = Array.isArray(recognized.lines) ? recognized.lines : []
                const items = rawLines.slice(0, limit).map((line, index) => ({
                  id: `O${index + 1}`,
                  text: clean(line?.text, 200),
                  x: Number.isFinite(Number(line?.pixelX)) ? Number(line.pixelX) : null,
                  y: Number.isFinite(Number(line?.pixelY)) ? Number(line.pixelY) : null,
                  width: Number.isFinite(Number(line?.pixelWidth)) ? Number(line.pixelWidth) : null,
                  height: Number.isFinite(Number(line?.pixelHeight)) ? Number(line.pixelHeight) : null,
                })).filter(item => item.text)
                ocr = {
                  width: recognized.width ?? null,
                  height: recognized.height ?? null,
                  count: recognized.count ?? rawLines.length,
                  totalLines: rawLines.length,
                  truncated: rawLines.length > items.length,
                  items,
                  text: items.map(item => item.text).join('\n'),
                }
              }
            }
          }
        } catch { /* OCR is best-effort; AX/front state still returned */ }
      }
      return {
        ok: true,
        observationId: `obs-${started}`,
        capturedAt: now(),
        elapsedMs: Math.max(0, now() - started),
        front: {
          appName: clean(front.appName, 80),
          bundleId: clean(front.bundleId, 120),
          windowTitle: clean(front.windowTitle, 160),
          focusedRole: clean(front.focusedRole, 60),
          focusedTitle: clean(front.focusedTitle, 100),
          window: front.window && typeof front.window === 'object' ? front.window : null,
        },
        ax,
        ocr,
        web: webRaw && Array.isArray(webRaw.items)
          ? { title: clean(webRaw.title, 200), url: clean(webRaw.url, 500), count: webRaw.items.length, items: webRaw.items.slice(0, 200) }
          : null,
      }
    } catch (error) {
      return { ok: false, code: 'observe-failed', message: clean(error?.message || error, 240) || '结构化观察失败。' }
    }
  }
}
