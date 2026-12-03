import i18next from 'i18next'

/** 只挂载当前本机服务的认证入口，不把健康检查成功当作浏览器已经登录。 */
export function authenticatedIframeUrl(info: { service_url: string, launch_url?: string | null }): string {
  try {
    const service = new URL(info.service_url)
    const launch = new URL(info.launch_url ?? '')
    const entries = [...launch.searchParams.entries()]
    if (service.protocol !== 'http:' || service.hostname !== '127.0.0.1'
      || launch.origin !== service.origin || launch.pathname !== '/'
      || launch.username || launch.password || launch.hash
      || entries.length !== 1 || entries[0][0] !== 'token'
      || !/^[\w-]{1,256}$/.test(entries[0][1])) {
      throw new Error('invalid launch URL')
    }
    launch.searchParams.set('t', String(Date.now()))
    return launch.href
  }
  catch {
    // 错误消息不能包含令牌或原始 URL。
    throw new Error(i18next.t('errors.harness_auth_not_ready'))
  }
}
