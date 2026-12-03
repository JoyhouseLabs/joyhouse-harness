import type { RefObject } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { useEffect } from 'react'
import { useEvent, useInterval, useMountedState } from 'react-use'
import { queryClient } from '@/config/client'
import { getIframeOrigin } from '@/utils/iframe'

interface NativeNotificationMessage {
  source?: 'dsh-notification-bridge'
  type?: string
  title?: string
  body?: string
  tag?: string
  sessionId?: string
  requireInteraction?: boolean
}

/** iframe 插件异常上报消息（dsh-tauri 桥 / 页面脚本 postMessage 通道） */
interface PluginErrorMessage {
  source?: 'dsh-plugin-error-bridge'
  type?: string
  /** 插件 id（npm 包名） */
  id?: string
  /** 异常消息 */
  error?: string
  /** 记录动作：runtime / install / update（默认 runtime） */
  action?: string
}

/**
 * iframe 剪贴板图片回退请求（desktop/paste::PASTE_SHIM_JS 发来）。
 * Linux/WebKitGTK 下 dsh iframe 的 paste 事件拿不到图片，宿主侧据此调用
 * `read_clipboard_image` 读系统剪贴板，再把 PNG data URL 回传给 iframe 重新贴图。
 */
interface ClipboardImageRequest {
  source?: 'dsh-clipboard-image-bridge'
  type?: 'dsh://clipboard-image:read'
  id?: string
}

type JoyHouseGatewayMethod = 'status' | 'checkout' | 'sync'

interface JoyHouseGatewayRequest {
  source?: 'joyhouse-gateway-client'
  type?: string
  id?: string
  method?: JoyHouseGatewayMethod
}

/** 知识库 vault 桥请求（workbench client 插件发来） */
interface JoyHouseVaultRequest {
  source?: 'joyhouse-vault-client'
  type?: string
  id?: string
  method?: string
  params?: Record<string, unknown>
}

/** vault 桥方法白名单：method → Tauri 命令与参数键校验 */
const VAULT_METHODS: Record<string, { command: string, keys: string[] }> = {
  'status': { command: 'vault_status', keys: [] },
  'sync-status': { command: 'vault_sync_status', keys: [] },
  'sync-connect': { command: 'vault_sync_connect', keys: [] },
  'sync-configure': { command: 'vault_sync_configure', keys: ['mode'] },
  'sync-run': { command: 'vault_sync_run', keys: [] },
  'sync-history': { command: 'vault_sync_history', keys: ['path', 'before'] },
  'sync-restore': { command: 'vault_sync_restore', keys: ['path', 'revision'] },

  'pick-folder': { command: 'vault_pick_folder', keys: [] },
  'set-root': { command: 'vault_set_root', keys: ['path'] },
  'list': { command: 'vault_list', keys: [] },
  'read': { command: 'vault_read', keys: ['path'] },
  'write': { command: 'vault_write', keys: ['path', 'content', 'expectedContent'] },
  'create': { command: 'vault_create', keys: ['dir', 'name'] },
  'rename': { command: 'vault_rename', keys: ['path', 'newName'] },
  'delete': { command: 'vault_delete', keys: ['path'] },
  'index': { command: 'vault_index', keys: [] },
  'search': { command: 'vault_search', keys: ['query'] },
  'read-asset': { command: 'vault_read_asset', keys: ['path'] },
  'write-asset': { command: 'vault_write_asset', keys: ['path', 'dataBase64'] },
}

/** 各参数键的类型与长度上限（Rust 侧仍会完整校验，这里拦明显滥用） */
function validVaultParam(key: string, value: unknown): boolean {
  if (typeof value !== 'string')
    return value === undefined
  const limits: Record<string, number> = {
    mode: 16,
    revision: 24,
    before: 24,
    path: 1024,
    dir: 1024,
    name: 255,
    newName: 255,
    query: 256,
    content: 2 * 1024 * 1024,
    expectedContent: 2 * 1024 * 1024,
    dataBase64: 14 * 1024 * 1024,
  }
  return value.length <= (limits[key] ?? 0)
}

interface JoyHouseGatewayStatus {
  phase: 'configuration-required' | 'needs-checkout' | 'pending' | 'active'
  provider: string
  displayName: string
  accountLabel?: string
  plan?: string
  expiresAt?: string
}

function gatewayError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error)
  const match = /^([A-Z][A-Z0-9_]+):(.*)$/s.exec(message)
  return {
    code: match?.[1] ?? 'JOYHOUSE_GATEWAY_FAILED',
    message: (match?.[2] ?? message).trim().slice(0, 500),
  }
}

export function useIframeShim(iframeRef: RefObject<HTMLIFrameElement | null>) {
  const isMounted = useMountedState()

  // 接收 iframe 的「原生通知」请求，转发给 Tauri 命令弹出系统通知
  function handleMessage(event: MessageEvent<NativeNotificationMessage>) {
    const data = event.data
    if (!data || typeof data !== 'object' || data.source !== 'dsh-notification-bridge') {
      return
    }
    // 只接受 DSH 直接 iframe 发来的消息；不兼容多层嵌套 iframe。
    if (event.source !== iframeRef.current?.contentWindow) {
      return
    }
    const iframeOrigin = getIframeOrigin(iframeRef)
    if (!iframeOrigin || event.origin !== iframeOrigin) {
      return
    }
    if (data.type !== 'dsh://native-notification') {
      return
    }
    void invoke('show_native_notification', {
      payload: {
        title: data.title ?? '',
        body: data.body ?? '',
        tag: data.tag ?? null,
        sessionId: data.sessionId ?? null,
        requireInteraction: Boolean(data.requireInteraction),
      },
    }).catch(error => console.error('[notification] show_native_notification failed:', error))
  }

  // 接收 iframe 的「插件异常上报」：记录到后端错误注册表并刷新插件列表。
  // 内嵌页面（或 dsh-tauri 扩展）捕获插件运行期异常后，以
  // `{ source: 'dsh-plugin-error-bridge', type: 'dsh://plugin-error', id, error }`
  // postMessage 到宿主，宿主经 `report_plugin_error` 持久化并推送新列表，
  // 「插件」面板据此展示 danger 图标与更新/卸载入口。
  function handlePluginError(event: MessageEvent<PluginErrorMessage>) {
    const data = event.data
    if (!data || typeof data !== 'object' || data.source !== 'dsh-plugin-error-bridge') {
      return
    }
    if (event.source !== iframeRef.current?.contentWindow) {
      return
    }
    const iframeOrigin = getIframeOrigin(iframeRef)
    if (!iframeOrigin || event.origin !== iframeOrigin) {
      return
    }
    if (data.type !== 'dsh://plugin-error' || !data.id || !data.error) {
      return
    }
    void invoke('report_plugin_error', {
      id: data.id,
      error: data.error,
      action: data.action ?? 'runtime',
    })
      .then(() => {
        void queryClient.invalidateQueries({ queryKey: ['plugins'] })
      })
      .catch(error => console.error('[plugin-error] report_plugin_error failed:', error))
  }

  // 接收 iframe 的「剪贴板图片回退」请求：读取系统剪贴板图片并把 PNG data URL 回传，
  // 使 Linux/WebKitGTK 下 dsh iframe 的贴图（paste 事件拿不到图片）能走原生剪贴板通路。
  function handleClipboardImage(event: MessageEvent<ClipboardImageRequest>) {
    const data = event.data
    if (!data || typeof data !== 'object' || data.source !== 'dsh-clipboard-image-bridge') {
      return
    }
    // 只接受 DSH 直接 iframe 发来的消息；不兼容多层嵌套 iframe。
    if (event.source !== iframeRef.current?.contentWindow) {
      return
    }
    const iframeOrigin = getIframeOrigin(iframeRef)
    if (!iframeOrigin || event.origin !== iframeOrigin) {
      return
    }
    if (data.type !== 'dsh://clipboard-image:read' || !data.id) {
      return
    }
    // 在闭包外把收窄后的值固定到局部常量，避免 TS 在闭包内丢失控制流收窄
    const reqId = data.id
    const origin = iframeOrigin
    function reply(dataUrl: string | null) {
      iframeRef.current?.contentWindow?.postMessage(
        { source: 'dsh-desktop-clipboard', id: reqId, data_url: dataUrl },
        origin,
      )
    }
    void invoke<{ data_url?: string } | null>('read_clipboard_image')
      .then(result => reply(result?.data_url ?? null))
      .catch((error) => {
        console.error('[clipboard-image] read_clipboard_image failed:', error)
        reply(null)
      })
  }

  // JoyHouse 首启页只通过这条受来源约束的桥请求公开状态。支付、控制面访问和
  // 网关 token 写入均由 Rust 命令完成；响应中没有凭证字段。
  function handleJoyHouseGateway(event: MessageEvent<JoyHouseGatewayRequest>) {
    const data = event.data
    if (!data || typeof data !== 'object' || data.source !== 'joyhouse-gateway-client')
      return
    if (event.source !== iframeRef.current?.contentWindow)
      return
    const iframeOrigin = getIframeOrigin(iframeRef)
    if (!iframeOrigin || event.origin !== iframeOrigin)
      return
    if (data.type !== 'joyhouse://gateway/request'
      || typeof data.id !== 'string'
      || data.id.length === 0
      || data.id.length > 128
      || !['status', 'checkout', 'sync'].includes(data.method ?? '')) {
      return
    }

    const id = data.id
    const origin = iframeOrigin
    const command = data.method === 'checkout'
      ? 'start_joyhouse_checkout'
      : data.method === 'sync'
        ? 'sync_joyhouse_gateway'
        : 'get_joyhouse_gateway_status'

    function reply(payload: object) {
      iframeRef.current?.contentWindow?.postMessage({
        source: 'joyhouse-desktop-gateway',
        type: 'joyhouse://gateway/response',
        id,
        ...payload,
      }, origin)
    }

    void invoke<JoyHouseGatewayStatus>(command)
      .then(status => reply({ ok: true, status }))
      .catch(error => reply({ ok: false, error: gatewayError(error) }))
  }

  // 知识库 vault 桥：workbench client 插件经此请求 vault 文件操作。方法白名单
  // 映射到 Tauri 命令，参数逐键校验类型与长度；路径安全（守卫、白名单）在
  // Rust service 层强制执行，宿主只做转发。
  function handleJoyHouseVault(event: MessageEvent<JoyHouseVaultRequest>) {
    const data = event.data
    if (!data || typeof data !== 'object' || data.source !== 'joyhouse-vault-client')
      return
    if (event.source !== iframeRef.current?.contentWindow)
      return
    const iframeOrigin = getIframeOrigin(iframeRef)
    if (!iframeOrigin || event.origin !== iframeOrigin)
      return
    if (data.type !== 'joyhouse://vault/request'
      || typeof data.id !== 'string'
      || data.id.length === 0
      || data.id.length > 128) {
      return
    }
    const method = VAULT_METHODS[data.method ?? '']
    const params = (data.params ?? {}) as Record<string, unknown>
    if (!method
      || typeof params !== 'object'
      || Array.isArray(params)
      || Object.keys(params).some(key =>
        !method.keys.includes(key) || !validVaultParam(key, params[key]))) {
      return
    }

    const id = data.id
    const origin = iframeOrigin
    const command = method.command
    function reply(payload: object) {
      iframeRef.current?.contentWindow?.postMessage({
        source: 'joyhouse-desktop-vault',
        type: 'joyhouse://vault/response',
        id,
        ...payload,
      }, origin)
    }

    void invoke<unknown>(command, params)
      .then(data => reply({ ok: true, data }))
      .catch(error => reply({ ok: false, error: gatewayError(error) }))
  }

  useEvent('message', handleMessage)
  useEvent('message', handlePluginError)
  useEvent('message', handleClipboardImage)
  function handleJoyHouseAccount(event: MessageEvent) {
    const data = event.data, frame = iframeRef.current?.contentWindow, origin = getIframeOrigin(iframeRef)
    if (!frame || event.source !== frame || !origin || event.origin !== origin || !data || typeof data !== 'object'
      || data.source !== 'joyhouse-account-client' || data.type !== 'joyhouse://account/request'
      || typeof data.id !== 'string' || data.id.length > 128
      || !['status', 'start', 'reopen', 'logout', 'feedback', 'account'].includes(data.method)) return
    const accountFrame = frame, accountOrigin = origin
    function reply(payload: object) {
      if (iframeRef.current?.contentWindow === accountFrame && getIframeOrigin(iframeRef) === accountOrigin)
        accountFrame.postMessage({ source: 'joyhouse-desktop-account', type: 'joyhouse://account/response', id: data.id, ...payload }, accountOrigin)
    }
    void invoke('joyhouse_account', { method: data.method })
      .then(value => reply({ ok: true, value }))
      .catch(() => reply({ ok: false, error: 'JOYHOUSE_ACCOUNT_FAILED' }))
  }
  useEvent('message', handleJoyHouseAccount)
  useEvent('message', handleJoyHouseGateway)
  useEvent('message', handleJoyHouseVault)

  // 系统通知点击 → 通知 iframe 聚焦对应会话
  useEffect(() => {
    let unlisten: (() => void) | undefined
    void listen<{ sessionId?: string | null, title?: string, tag?: string }>(
      'dsh-notification-clicked',
      (event) => {
        const payload = event.payload
        const iframeOrigin = getIframeOrigin(iframeRef)
        if (!iframeOrigin)
          return
        iframeRef.current?.contentWindow?.postMessage(
          {
            type: 'dsh://focus-session',
            sessionId: payload.sessionId || undefined,
            title: payload.title || undefined,
            tag: payload.tag || undefined,
          },
          iframeOrigin,
        )
      },
    ).then((unlistener) => {
      // 订阅完成前若已卸载则立即释放，避免回调泄漏
      if (isMounted()) {
        unlisten = unlistener
      }
      else {
        unlistener()
      }
    })
    return () => {
      unlisten?.()
    }
  // eslint-disable-next-line react/exhaustive-deps
  }, [])

  // 将窗口可见性（最小化/隐藏/失焦）同步给 iframe，便于其暂停渲染
  function syncVisibility() {
    void (async () => {
      try {
        const appWindow = getCurrentWindow()
        const [minimized, visible] = await Promise.all([
          appWindow.isMinimized(),
          appWindow.isVisible(),
        ])
        const hidden = minimized || !visible
        const iframeOrigin = getIframeOrigin(iframeRef)
        if (!iframeOrigin)
          return
        iframeRef.current?.contentWindow?.postMessage(
          { type: 'dsh://visibility-state', hidden },
          iframeOrigin,
        )
      }
      catch (error) {
        console.error('[notification] sync visibility failed:', error)
      }
    })()
  }

  // 窗口焦点/尺寸变化时即时同步可见性
  useEffect(() => {
    let unlisteners: Array<() => void> = []
    void (async () => {
      try {
        const appWindow = getCurrentWindow()
        syncVisibility()
        const unFocus = await appWindow.onFocusChanged(() => {
          void syncVisibility()
        })
        const unResized = await appWindow.onResized(() => {
          void syncVisibility()
        })
        if (isMounted()) {
          unlisteners = [unFocus, unResized]
        }
        else {
          unFocus()
          unResized()
        }
      }
      catch (error) {
        console.error('[notification] visibility listeners failed:', error)
      }
    })()
    return () => {
      unlisteners.forEach(fn => fn())
    }
  // eslint-disable-next-line react/exhaustive-deps
  }, [])

  // 兜底轮询：覆盖监听不到的状态变化（如任务栏切换）；主路径是文档可见性事件，5s 足够
  useInterval(syncVisibility, 5000)
}
