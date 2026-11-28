const api = require('../../utils/feedback-api')

// 这条上限要和后端 MAX_MEDIA 对齐，超了直接拦，别浪费朋友流量
const MAX_SHOT_BYTES = 4 * 1024 * 1024
const MAX_SHOTS = 6

Page({
  data: {
    text: '',
    shots: [], // [{ path, name, size, tempFilePath }]
    sending: false,
    ctxText: '',
  },

  onLoad() {
    const pages = getCurrentPages()
    const prev = pages.length > 1 ? pages[pages.length - 2] : {}
    const acc = wx.getAccountInfoSync().miniProgram || {}
    // getSystemInfoSync 在新基础库被拆分了，做一次降级
    const dev = wx.getDeviceInfo ? wx.getDeviceInfo() : wx.getSystemInfoSync()
    const app = wx.getAppBaseInfo ? wx.getAppBaseInfo() : {}

    this.ctx = {
      route: prev.route || '',
      query: prev.options || {},
      version: acc.version || '',
      env: acc.envVersion || 'develop',
      model: dev.model || '',
      system: dev.system || '',
      sdk: app.SDKVersion || dev.SDKVersion || '',
    }

    this.setData({
      ctxText: [this.ctx.route, this.ctx.version && 'v' + this.ctx.version, this.ctx.model]
        .filter(Boolean).join(' · '),
    })
  },

  onInput(e) {
    this.setData({ text: e.detail.value })
  },

  addShots(list) {
    const room = MAX_SHOTS - this.data.shots.length
    const ok = []
    for (const f of list.slice(0, room)) {
      const size = f.size || 0
      if (size > MAX_SHOT_BYTES) {
        wx.showToast({ title: '单张请小于 4MB', icon: 'none' })
        continue
      }
      ok.push({ path: f.tempFilePath || f.path, name: f.name || 'shot.jpg', size })
    }
    this.setData({ shots: this.data.shots.concat(ok) })
  },

  /** 相册或直接拍 */
  pickPhoto() {
    wx.chooseMedia({
      count: MAX_SHOTS - this.data.shots.length,
      mediaType: ['image', 'video'],
      sourceType: ['album', 'camera'],
      success: (r) => this.addShots(r.tempFiles),
    })
  },

  /** 关键：直接从微信聊天记录里选——省掉"先把截图存相册"这一步 */
  pickFromChat() {
    wx.chooseMessageFile({
      count: MAX_SHOTS - this.data.shots.length,
      type: 'all',
      success: (r) => this.addShots(r.tempFiles),
      fail: () => {},
    })
  },

  removeShot(e) {
    const i = Number(e.currentTarget.dataset.i)
    const next = this.data.shots.slice()
    next.splice(i, 1)
    this.setData({ shots: next })
  },

  previewShot(e) {
    const urls = this.data.shots.map((s) => s.path)
    wx.previewImage({ current: urls[Number(e.currentTarget.dataset.i)], urls })
  },

  async submit() {
    const text = this.data.text.trim()
    if (!text && !this.data.shots.length) {
      return wx.showToast({ title: '写一句或传张图吧', icon: 'none' })
    }
    // 少于 6 个字的信息量基本没法定位，逼一把
    if (text && text.length < 6 && !this.data.shots.length) {
      return wx.showToast({ title: '再说具体一点点？', icon: 'none' })
    }

    this.setData({ sending: true })
    const fs = wx.getFileSystemManager()
    try {
      const files = this.data.shots.map((s, i) => {
        const ext = (s.path.match(/\.(\w+)$/) || [, 'jpg'])[1]
        return { name: `shot-${i}.${ext}`, data: fs.readFileSync(s.path, 'base64') }
      })

      await api.post('/api/feedback', {
        source: 'miniprogram',
        kind: 'opinion',
        text,
        ctx: this.ctx,
        files,
      })

      this.setData({ text: '', shots: [], sending: false })
      wx.showModal({
        title: '收到啦',
        content: '谢谢，我这边会排进待修清单。',
        showCancel: false,
        success: () => wx.navigateBack({ delta: 1 }),
      })
    } catch (err) {
      this.setData({ sending: false })
      wx.showToast({ title: '提交失败，稍后再试', icon: 'none' })
      console.error('feedback submit failed', err)
    }
  },
})
