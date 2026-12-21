import path from 'node:path'
import { createSkydiveRuntime, registerCommandRoutes, registerRealtimeRoutes, registerRoutes, registerTools } from './lib/host.js'
import { createHotkeyService } from './lib/hotkey.js'
import { createDeepSeekStreamService } from './lib/deepseek-stream.js'
import { createDshDelegate, createGeminiLiveService, readGeminiApiKey, readGeminiSettings, saveGeminiSettings } from './lib/gemini-live.js'
import { classifyFrontmostSafety, createDesktopObserver } from './lib/desktop-observer.js'
import { readBrowserDom } from './lib/browser-dom.js'
import { createHostTools } from './lib/host-tools.js'
import { parseQuickAction, runQuickAction } from './lib/quick-actions.js'
import { accessibilityTree, executeDesktopAction, frontmostState } from './lib/native-input.js'
import { recognizeImageBuffer } from './lib/ocr.js'
import { resolveDshHome } from './lib/state.js'

export const name = 'dsh-skydive'

/**
 * Everything is wired through nested optional injections so the plugin can
 * still load in compositions that omit WebServer or the tools registry.
 */
export const inject = []

export function apply(ctx, _config = {}) {
  const dataDir = path.join(resolveDshHome(), 'skydive')
  const runtime = createSkydiveRuntime({ dataDir, platform: process.platform })

  ctx.inject(['tools'], (scope) => {
    scope.effect(() => registerTools(scope.tools, runtime, ctx.logger), 'dsh-skydive: tools')
  })

  ctx.inject(['webServer'], (scope) => {
    scope.effect(() => {
      const hotkey = process.platform === 'darwin'
        ? createHotkeyService({
          dataDir,
          logger: ctx.logger,
          hotkeys: {
            continuous: runtime.store.settings.hotkeyContinuous,
            single: runtime.store.settings.hotkeySingle,
            stop: runtime.store.settings.hotkeyStop,
          },
        })
        : null
        const pilot = createDeepSeekStreamService({
          getLlm: () => {
            try { return typeof ctx.get === 'function' ? ctx.get('llm') : ctx.llm } catch { return null }
          },
          capture: runtime.capture,
          getAttachments: () => {
            try { return typeof ctx.get === 'function' ? ctx.get('attachments') : ctx.attachments } catch { return null }
          },
          getOcr: () => ({ recognizeBuffer: recognizeImageBuffer }),
          logger: ctx.logger,
        })
        const disposeRoutes = registerRoutes(
          scope.webServer, runtime, ctx.logger, hotkey, pilot, null,
          () => {
            try { return typeof ctx.get === 'function' ? ctx.get('textToSpeech') : ctx.textToSpeech } catch { return null }
          },
        )
      return () => {
        disposeRoutes()
        hotkey?.dispose?.()
      }
    }, 'dsh-skydive: routes and global hotkeys')
  })

  ctx.inject(['webServer', 'agents'], (scope) => {
    scope.effect(() => registerCommandRoutes(scope.webServer, runtime, scope.agents, ctx.logger), 'dsh-skydive: command routes')
    scope.effect(() => {
      const hostTools = createHostTools({ cwd: process.cwd() })
      const geminiLive = createGeminiLiveService({
        getApiKey: () => readGeminiApiKey(dataDir),
        capture: runtime.capture,
        quickParser: parseQuickAction,
        quickRunner: runQuickAction,
        desktopRunner: executeDesktopAction,
        observer: createDesktopObserver({
          capture: runtime.capture,
          recognizeImage: recognizeImageBuffer,
          getFrontmostState: frontmostState,
          getAccessibilityTree: accessibilityTree,
          getBrowserDom: readBrowserDom,
        }),
        getSafety: async () => classifyFrontmostSafety(await frontmostState()),
        fileTool: args => hostTools.fileTool(args),
        shellTool: args => hostTools.runShell(args),
        autoReconnect: true,
        getModel: () => readGeminiSettings(dataDir).model,
        getVoice: () => readGeminiSettings(dataDir).voice,
        saveConfig: patch => saveGeminiSettings(dataDir, patch),
        addAnnotation: args => runtime.store.addAnnotation(args),
        delegate: createDshDelegate(() => scope.agents, {
          onRecord: record => runtime.store.recordCommand?.(record),
        }),
        logger: ctx.logger,
      })
      runtime.onTaskReport = report => geminiLive.notifyDshReport(report)
      const disposeRoutes = registerRealtimeRoutes(scope.webServer, geminiLive, ctx.logger)
      return () => {
        if (runtime.onTaskReport) runtime.onTaskReport = null
        try { geminiLive.stop('plugin-dispose') } catch { /* ignore */ }
        disposeRoutes()
      }
    }, 'dsh-skydive: realtime routes')
  })
}
