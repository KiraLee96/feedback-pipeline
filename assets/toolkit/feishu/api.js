'use strict'
/**
 * 飞书开放平台的最小封装：拿 tenant_access_token、回消息、下图片。
 * 全部用原生 fetch，不引依赖。
 */
const DOMAIN = (process.env.FEISHU_DOMAIN || 'https://open.feishu.cn').replace(/\/+$/, '')
const APP_ID = process.env.FEISHU_APP_ID || ''
const APP_SECRET = process.env.FEISHU_APP_SECRET || ''

let cache = { token: '', exp: 0 }

const enabled = () => Boolean(APP_ID && APP_SECRET)

async function tenantToken() {
  if (!enabled()) throw new Error('FEISHU_APP_ID / FEISHU_APP_SECRET 未配置')
  if (cache.token && Date.now() < cache.exp - 60_000) return cache.token
  const r = await fetch(`${DOMAIN}/open-apis/auth/v3/tenant_access_token/internal`, {
    method: 'POST',
    headers: { 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify({ app_id: APP_ID, app_secret: APP_SECRET }),
  })
  const j = await r.json()
  if (j.code !== 0) throw new Error(`tenant_access_token: ${j.code} ${j.msg}`)
  cache = { token: j.tenant_access_token, exp: Date.now() + (j.expire || 7200) * 1000 }
  return cache.token
}

async function call(path, { method = 'GET', body } = {}) {
  const token = await tenantToken()
  const r = await fetch(`${DOMAIN}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json; charset=utf-8',
    },
    body: body ? JSON.stringify(body) : undefined,
  })
  const j = await r.json().catch(() => ({}))
  if (j.code !== 0) throw new Error(`${path}: ${j.code} ${j.msg}`)
  return j.data
}

/** 回复到原消息，形成线程；失败不影响入库 */
async function replyText(messageId, text) {
  if (!enabled()) return null
  try {
    return await call(`/open-apis/im/v1/messages/${messageId}/reply`, {
      method: 'POST',
      body: { msg_type: 'text', content: JSON.stringify({ text }) },
    })
  } catch (e) {
    console.warn('[feishu] reply failed:', e.message)
    return null
  }
}

/** 下载消息里的图片资源，返回 Buffer */
async function downloadImage(imageKey) {
  const token = await tenantToken()
  const r = await fetch(
    `${DOMAIN}/open-apis/im/v1/images/${encodeURIComponent(imageKey)}?type=message`,
    { headers: { authorization: `Bearer ${token}` } }
  )
  if (!r.ok) throw new Error(`download image ${r.status}`)
  return Buffer.from(await r.arrayBuffer())
}

module.exports = { enabled, tenantToken, call, replyText, downloadImage, DOMAIN }
