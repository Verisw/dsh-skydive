/**
 * Optional Chrome DevTools Protocol DOM snapshot. Enable by launching Chrome
 * with --remote-debugging-port=9222 and setting SKYDIVE_CDP_URL=http://127.0.0.1:9222.
 * Returns null silently when CDP is not available (fallback remains AX + OCR).
 */
export async function readBrowserDom({ cdpUrl = process.env.SKYDIVE_CDP_URL || '' } = {}) {
  if (!cdpUrl || typeof fetch !== 'function' || typeof WebSocket === 'undefined') return null
  try {
    const targets = await fetch(`${cdpUrl.replace(/\/$/, '')}/json/list`).then(response => response.json())
    const target = Array.isArray(targets) ? targets.find(item => item?.type === 'page' && /^https?:/i.test(item.url || '')) : null
    if (!target?.webSocketDebuggerUrl) return null
    const expression = `(() => {
      const out = [];
      const seen = new Set();
      for (const el of document.querySelectorAll('a,button,[role=button],h1,h2,h3,p,li,span,div')) {
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        if (rect.width < 2 || rect.height < 2 || rect.bottom < 0 || rect.top > innerHeight * 2) continue;
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        const text = (el.innerText || '').replace(/\\s+/g, ' ').trim();
        if (!text || text.length > 200 || seen.has(text)) continue;
        seen.add(text);
        out.push({ text, href: el.href || '', x: Math.round(rect.x), y: Math.round(rect.y + scrollY), width: Math.round(rect.width), height: Math.round(rect.height) });
        if (out.length >= 200) break;
      }
      return { title: document.title, url: location.href, items: out };
    })()`
    return await new Promise(resolve => {
      let settled = false
      const finish = value => { if (settled) return; settled = true; clearTimeout(timer); resolve(value) }
      const ws = new WebSocket(target.webSocketDebuggerUrl)
      const timer = setTimeout(() => { try { ws.close() } catch { /* ignore */ } finish(null) }, 1500)
      ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
      ws.onmessage = event => {
        try {
          const message = JSON.parse(String(event.data))
          const value = message?.result?.result?.value
          try { ws.close() } catch { /* ignore */ }
          finish(value && Array.isArray(value.items) ? value : null)
        } catch { finish(null) }
      }
      ws.onerror = () => finish(null)
      ws.onclose = () => finish(null)
    })
  } catch {
    return null
  }
}
