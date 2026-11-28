'use strict'
/**
 * familytrip feedback sidecar —— 零依赖 Node 服务
 *
 * 一个端口干三件事：
 *   1. 接飞书机器人的消息（/feishu/event）
 *   2. 接小程序反馈页 / 崩溃上报（/api/feedback）
 *   3. 把截图吐出来给 triage 和编码 agent 看（/media/xxx）
 *
 *   node --env-file=.env server/index.js
 */
require('../lib/env').load()

const http = require('node:http')
const fs = require('node:fs')
const path = require('node:path')

const store = require('../lib/store')
const feishuEvent = require('../feishu/event')

const PORT = Number(process.env.FEEDBACK_PORT || 8787)
const TOKEN = process.env.FEEDBACK_TOKEN || ''
const MAX_BODY = Number(process.env.MAX_BODY_BYTES || 12 * 1024 * 1024)

const MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.mp4': 'video/mp4', '.mov': 'video/quicktime',
}

function send(res, code, obj) {
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'content-type,x-token',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  })
  res.end(JSON.stringify(obj))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (c) => {
      size += c.length
      if (size > MAX_BODY) { reject(new Error('body too large')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

const authorized = (req) => (!TOKEN ? true : req.headers['x-token'] === TOKEN)

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`)
  const p = url.pathname

  if (req.method === 'OPTIONS') return send(res, 204, {})

  if (req.method === 'GET' && p === '/health') {
    return send(res, 200, { ok: true, count: store.readAll().length })
  }

  // 飞书回调：走飞书自己的签名机制，不用 x-token
  if (req.method === 'POST' && p === '/feishu/event') {
    let raw = ''
    try { raw = await readBody(req) } catch { return send(res, 413, { code: 1, msg: 'too large' }) }
    const out = await feishuEvent.handleEvent(raw)
    return send(res, out.status, out.body)
  }

  // 证据直出，方便在 Cursor / 工单里点开
  if (req.method === 'GET' && p.startsWith('/media/')) {
    const name = path.basename(decodeURIComponent(p))
    const fp = path.join(store.MEDIA_DIR, name)
    if (!fp.startsWith(store.MEDIA_DIR) || !fs.existsSync(fp)) return send(res, 404, { ok: false, error: 'not found' })
    res.writeHead(200, { 'content-type': MIME[path.extname(fp).toLowerCase()] || 'application/octet-stream' })
    return fs.createReadStream(fp).pipe(res)
  }

  if (!authorized(req)) return send(res, 401, { ok: false, error: 'bad token' })

  if (req.method === 'GET' && p === '/api/feedback') {
    const since = url.searchParams.get('since')
    const limit = Math.min(Number(url.searchParams.get('limit') || 200), 2000)
    let rows = store.readAll()
    if (since) rows = rows.filter((r) => r.receivedAt >= since)
    return send(res, 200, { ok: true, count: rows.length, records: rows.slice(-limit) })
  }

  if (req.method === 'POST' && (p === '/api/feedback' || p === '/api/feedback/batch')) {
    let body
    try { body = JSON.parse((await readBody(req)) || '{}') } catch { return send(res, 400, { ok: false, error: 'bad json' }) }

    // 整段群聊粘贴：不在这儿切分，交给 triage 里的模型按发言人和语义拆，比正则准
    if (p.endsWith('/batch')) {
      const raw = String(body.raw || '').trim()
      if (!raw) return send(res, 400, { ok: false, error: 'empty raw' })
      const rec = store.append({ text: raw, kind: 'chat-paste', source: body.source || 'wechat-paste' }, 'wechat-paste')
      return send(res, 200, { ok: true, record: { id: rec.id, chars: raw.length } })
    }

    const rec = store.append(body, 'miniprogram')
    if (!rec) return send(res, 400, { ok: false, error: 'empty feedback' })
    return send(res, 200, { ok: true, id: rec.id })
  }

  return send(res, 404, { ok: false, error: 'not found' })
})

server.listen(PORT, () => {
  console.log(`[feedback] http://127.0.0.1:${PORT}`)
  console.log(`[feedback] store  ${store.STORE}`)
  console.log(`[feedback] token  ${TOKEN ? 'enabled' : 'DISABLED (dev only)'}`)
  console.log(`[feedback] feishu ${process.env.FEISHU_APP_ID ? 'configured' : 'not configured'}`)
})
