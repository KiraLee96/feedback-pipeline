'use strict'
/**
 * 飞书事件订阅回调（零依赖，走 HTTP，不用长连接 SDK）。
 *
 * 为什么走回调而不是长连接：你已经有 HTTPS 域名（小程序后端也要），
 * 挂一个 /feishu/event 就行，省掉一套 SDK 和一条常驻 WebSocket。
 *
 * 飞书侧要做的：
 *   开放平台 → 你的应用 → 事件与回调 → 订阅方式「将事件发送至开发者服务器」
 *   请求地址填 https://你的域名/feishu/event
 *   订阅事件：im.message.receive_v1（接收消息）
 *   权限：im:message、im:message.group_at_msg、im:message.p2p_msg
 *
 * 飞书要求 3 秒内响应，所以先回 200，真正的入库放到后台跑。
 */
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const store = require('../lib/store')
const feishu = require('./api')

const VERIFY_TOKEN = process.env.FEISHU_VERIFY_TOKEN || ''
const ENCRYPT_KEY = process.env.FEISHU_ENCRYPT_KEY || ''

const SEEN_FILE = path.join(store.DATA_DIR, '..', 'state', 'feishu-seen.json')

function decrypt(encrypted) {
  const raw = Buffer.from(encrypted, 'base64')
  const iv = raw.subarray(0, 16)
  const data = raw.subarray(16)
  const key = crypto.createHash('sha256').update(ENCRYPT_KEY).digest()
  const d = crypto.createDecipheriv('aes-256-cbc', key, iv)
  d.setAutoPadding(true)
  return JSON.parse(Buffer.concat([d.update(data), d.final()]).toString('utf8'))
}

/** 飞书重试很勤，靠 message_id 去重 */
function seen(messageId) {
  const ids = readSeen()
  if (ids.includes(messageId)) return true
  ids.push(messageId)
  fs.mkdirSync(path.dirname(SEEN_FILE), { recursive: true })
  fs.writeFileSync(SEEN_FILE, JSON.stringify(ids.slice(-800)), 'utf8')
  return false
}
function readSeen() {
  try { return JSON.parse(fs.readFileSync(SEEN_FILE, 'utf8')) } catch { return [] }
}

function stripMentions(text, mentions) {
  let t = String(text || '')
  for (const m of mentions || []) {
    if (m && m.key) t = t.split(m.key).join('')
  }
  return t.replace(/@_user_\d+/g, '').replace(/@_all/g, '').trim()
}

function flattenPost(content) {
  const out = []
  if (content && content.title) out.push(content.title)
  for (const para of (content && content.content) || []) {
    for (const el of para || []) {
      if (el.tag === 'text' && el.text) out.push(el.text)
      else if (el.tag === 'a' && el.text) out.push(`${el.text} ${el.href || ''}`)
    }
  }
  return out.join(' ').replace(/\s+/g, ' ').trim()
}

async function ingest(event) {
  const msg = event?.message
  if (!msg || !msg.message_id) return
  if (seen(msg.message_id)) return

  const type = msg.message_type
  let content = {}
  try { content = JSON.parse(msg.content || '{}') } catch { content = {} }

  const files = []
  let text = ''

  if (type === 'text') {
    text = stripMentions(content.text, msg.mentions)
  } else if (type === 'post') {
    text = stripMentions(flattenPost(content), msg.mentions)
  } else if (type === 'image') {
    text = '[截图]'
    try {
      const buf = await feishu.downloadImage(content.image_key)
      files.push({ name: `feishu-${content.image_key}.png`, buffer: buf })
    } catch (e) {
      console.warn('[feishu] image download failed:', e.message)
      text = '[截图，下载失败]'
    }
  } else if (type === 'file' || type === 'media') {
    text = `[文件] ${content.file_name || ''}（未下载，请手动补）`
  } else if (type === 'audio') {
    text = '[语音消息]（未转写，请补一句文字）'
  } else {
    text = `[${type}]`
  }

  text = text.trim()
  const chatId = msg.chat_id || ''
  const sender = event?.sender?.sender_id?.open_id || msg.sender?.id || ''

  // 指令不落库
  if (/^\/(status|状态)\s*$/.test(text)) {
    const all = store.readAll()
    const today = new Date().toISOString().slice(0, 10)
    const todays = all.filter((r) => r.receivedAt.startsWith(today)).length
    await feishu.replyText(msg.message_id, `共 ${all.length} 条，今天 ${todays} 条。`)
    return
  }

  if (!text && !files.length) return

  const rec = store.append(
    {
      text,
      // 长文本基本是整段群聊粘贴，短的是单条意见
      kind: text.length > 300 ? 'chat-paste' : 'opinion',
      source: 'feishu',
      ctx: { chatId, chatType: msg.chat_type || '', messageId: msg.message_id },
      files,
    },
    'feishu',
    sender
  )

  if (rec) {
    console.log(`[feishu] +1 ${rec.id} (${rec.kind}, ${text.length}字, ${files.length}图)`)
    await feishu.replyText(msg.message_id, `已收（${rec.kind === 'chat-paste' ? '整段待拆' : '单条'}）`)
  }
}

async function handleEvent(rawBody) {
  let body
  try { body = JSON.parse(rawBody) } catch { return { status: 400, body: { code: 1, msg: 'bad json' } } }

  if (body.encrypt) {
    if (!ENCRYPT_KEY) return { status: 400, body: { code: 1, msg: 'encrypt key not configured' } }
    try { body = decrypt(body.encrypt) } catch { return { status: 400, body: { code: 1, msg: 'decrypt failed' } } }
  }

  // 配置回调地址时的 URL 校验
  if (body.challenge) return { status: 200, body: { challenge: body.challenge } }

  const header = body.header || {}
  const token = header.token || body.token || ''
  if (VERIFY_TOKEN && token !== VERIFY_TOKEN) {
    return { status: 401, body: { code: 1, msg: 'bad verification token' } }
  }

  const eventType = header.event_type || body.event?.type
  if (eventType === 'im.message.receive_v1') {
    // 先回包，再慢慢入库（图片要从飞书下回来，可能超过 3 秒）
    setImmediate(() => {
      ingest(body.event).catch((e) => console.error('[feishu] ingest failed:', e.message))
    })
  }

  return { status: 200, body: { code: 0 } }
}

module.exports = { handleEvent }
