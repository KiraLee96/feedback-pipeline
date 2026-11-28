/**
 * 小程序反馈入口的请求封装。
 * 注意：BASE 必须是 HTTPS + 已备案域名，并在「小程序后台 → 开发管理 → 服务器域名」
 * 里加进 request 合法域名，否则真机上一律失败（开发者工具可勾"不校验"绕过，但体验版不行）。
 */
const BASE = 'https://feedback.your-domain.com'

function post(path, data) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: BASE + path,
      method: 'POST',
      data,
      timeout: 15000,
      header: { 'content-type': 'application/json' },
      success: (r) => (r.statusCode < 300 ? resolve(r.data) : reject(r.data || { statusCode: r.statusCode })),
      fail: reject,
    })
  })
}

module.exports = { BASE, post }
