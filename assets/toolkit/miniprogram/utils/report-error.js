/**
 * 崩溃自动上报 —— 挂到 app.js。
 *
 * 这是整条流水线里性价比最高的一块：朋友嘴上说"又崩了"没有信息量，
 * 但错误栈 + 出错的页面路由 + 版本号，足够 AI 直接定位到文件。
 *
 * 用法：
 *   const { installErrorReporter } = require('./utils/report-error')
 *   App({ onLaunch() { installErrorReporter() }, ... })
 */
function installErrorReporter() {
  const send = (payload) => {
    const pages = getCurrentPages()
    const cur = pages[pages.length - 1]
    const acc = wx.getAccountInfoSync().miniProgram || {}
    const dev = wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()
    const app = wx.getAppBaseInfo ? wx.getAppBaseInfo() : {}

    wx.request({
      url: 'https://feedback.your-domain.com/api/feedback',
      method: 'POST',
      header: { 'content-type': 'application/json' },
      timeout: 10000,
      data: {
        source: 'crash',
        kind: 'crash',
        text: `[${payload.type}] ${payload.message}`,
        ctx: {
          route: cur && cur.route,
          query: (cur && cur.options) || {},
          version: acc.version || '',
          env: acc.envVersion || 'develop',
          model: dev.model || '',
          system: dev.system || '',
          sdk: app.SDKVersion || '',
          stack: String(payload.stack || '').slice(0, 2000),
        },
      },
      fail: () => {},
    })
  }

  // 同步异常
  const origOnError = wx.onError
  if (typeof origOnError === 'function') {
    // 保留业务里已有的 onError 由框架自行处理，这里只做旁路上报
  }
  wx.onError && wx.onError((e) => send({ type: 'error', message: e.message, stack: e.stack }))
  wx.onUnhandledRejection && wx.onUnhandledRejection((r) => send({ type: 'promise', message: String(r.reason) }))

  // 页面渲染层报错（白屏多数在这里）
  wx.onPageNotFound && wx.onPageNotFound((r) => send({ type: 'page-not-found', message: r.path }))
}

/** 手动埋点：关键流程断掉时调一下，比等用户描述准 */
function reportStep(step, extra) {
  wx.request({
    url: 'https://feedback.your-domain.com/api/feedback',
    method: 'POST',
    header: { 'content-type': 'application/json' },
    timeout: 10000,
    data: {
      source: 'trace',
      kind: 'crash',
      text: `[step] ${step} ${extra ? JSON.stringify(extra) : ''}`,
      ctx: { route: (getCurrentPages().pop() || {}).route || '' },
    },
    fail: () => {},
  })
}

module.exports = { installErrorReporter, reportStep }
