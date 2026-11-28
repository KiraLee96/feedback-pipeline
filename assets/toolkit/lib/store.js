'use strict'
/**
 * 反馈存储 —— 一个 JSONL 文件，够用就好。
 * 单机、单人产品、几千条量级：不需要数据库，grep 和 cat 就是最好的查询工具。
 * 真要搬 Postgres 时，只需要换掉这四个函数。
 */
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const ROOT = path.resolve(__dirname, '..')
// 测试和正式数据分开跑
const DATA_DIR = path.resolve(process.env.FEEDBACK_DATA_DIR || path.join(ROOT, 'data'))
const MEDIA_DIR = path.join(DATA_DIR, 'media')
const STORE = path.join(DATA_DIR, 'feedback.jsonl')

const SALT = process.env.FEEDBACK_SALT || 'familytrip'
const MAX_MEDIA = Number(process.env.MAX_MEDIA_BYTES || 4 * 1024 * 1024)

fs.mkdirSync(MEDIA_DIR, { recursive: true })

const uid = (p = 'fb') =>
  `${p}_${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`

/** openid / open_id 不落明文，只留可去重的短哈希 */
const hashUser = (v) =>
  v ? 'u_' + crypto.createHash('sha256').update(SALT + String(v)).digest('hex').slice(0, 10) : ''

/**
 * files: [{ name, data(base64) }] 或 [{ name, buffer }]
 * 返回可直接对外访问的 /media/xxx 路径
 */
function saveMedia(id, files) {
  const saved = []
  for (const [i, f] of (files || []).entries()) {
    if (!f) continue
    let buf = null
    if (f.buffer) buf = Buffer.isBuffer(f.buffer) ? f.buffer : Buffer.from(f.buffer)
    else if (f.data) { try { buf = Buffer.from(String(f.data), 'base64') } catch { buf = null } }
    if (!buf || !buf.length) continue

    if (buf.length > MAX_MEDIA) {
      saved.push({ name: f.name || `file${i}`, skipped: 'too_large', bytes: buf.length })
      continue
    }
    const ext = (String(f.name || '').match(/\.(png|jpe?g|gif|webp|mp4|mov)$/i) || [, 'jpg'])[1].toLowerCase()
    const file = `${id}-${i}.${ext}`
    fs.writeFileSync(path.join(MEDIA_DIR, file), buf)
    saved.push({ name: f.name || file, path: `/media/${file}`, bytes: buf.length })
  }
  return saved
}

/**
 * 落一条记录。
 * kind: opinion | chat-paste | crash | trace
 * source: feishu | miniprogram | crash | api
 */
function append(b, defaultSource, submitter) {
  const text = String(b.text || '').trim()
  const files = Array.isArray(b.files) ? b.files : []
  if (!text && !files.length) return null

  const id = uid('fb')
  const rec = {
    id,
    receivedAt: new Date().toISOString(),
    source: b.source || defaultSource || 'api',
    kind: b.kind || 'opinion',
    text,
    ctx: b.ctx && typeof b.ctx === 'object' ? b.ctx : {},
    media: saveMedia(id, files),
    submitter: hashUser(submitter || b.openid),
  }
  fs.appendFileSync(STORE, JSON.stringify(rec) + '\n', 'utf8')
  return rec
}

function readAll() {
  if (!fs.existsSync(STORE)) return []
  return fs.readFileSync(STORE, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l) } catch { return null } })
    .filter(Boolean)
}

module.exports = { ROOT, DATA_DIR, MEDIA_DIR, STORE, uid, hashUser, saveMedia, append, readAll }
