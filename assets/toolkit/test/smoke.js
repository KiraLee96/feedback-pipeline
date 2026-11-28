'use strict'
/**
 * 端到端自检：起一个临时服务，模拟飞书推消息、小程序提交、再来一次 triage。
 * 改完代码或部署完，跑这一条就知道链路还通不通：
 *
 *   node test/smoke.js
 */
const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')

const ROOT = path.resolve(__dirname, '..')
const ticket = require('../lib/ticket')
const PORT = Number(process.env.SMOKE_PORT || 8799)
const BASE = `http://127.0.0.1:${PORT}`
const TMP_DATA = path.join(ROOT, '.tmp-smoke-data')
const ENCRYPT_KEY = 'smoke-encrypt-key'
const VERIFY_TOKEN = 'smoke-verify-token'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = 0
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '  ok  ' : ' FAIL '} ${name}${extra ? '  ' + extra : ''}`)
  if (!cond) failed++
}

const env = {
  ...process.env,
  FEEDBACK_PORT: String(PORT),
  FEEDBACK_SALT: 'smoke',
  FEEDBACK_DATA_DIR: TMP_DATA,
  FEISHU_ENCRYPT_KEY: ENCRYPT_KEY,
  FEISHU_VERIFY_TOKEN: VERIFY_TOKEN,
}

const post = (p, body) =>
  fetch(BASE + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async (r) => ({ status: r.status, body: await r.json() }))

function encrypt(obj, key) {
  const k = crypto.createHash('sha256').update(key).digest()
  const iv = crypto.randomBytes(16)
  const c = crypto.createCipheriv('aes-256-cbc', k, iv)
  const enc = Buffer.concat([c.update(JSON.stringify(obj)), c.final()])
  return Buffer.concat([iv, enc]).toString('base64')
}

const textEvent = (text, id) => ({
  header: { token: VERIFY_TOKEN, event_type: 'im.message.receive_v1' },
  event: {
    sender: { sender_id: { open_id: 'ou_test_sender' } },
    message: {
      message_id: id,
      chat_id: 'oc_test_chat',
      chat_type: 'p2p',
      message_type: 'text',
      content: JSON.stringify({ text }),
      mentions: [],
    },
  },
})

async function main() {
  fs.rmSync(TMP_DATA, { recursive: true, force: true })
  fs.rmSync(path.join(ROOT, 'outbox'), { recursive: true, force: true })
  fs.rmSync(path.join(ROOT, 'state'), { recursive: true, force: true })

  const server = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env, stdio: 'inherit' })
  try {
    for (let i = 0; i < 60; i++) {
      try { if ((await fetch(BASE + '/health')).ok) break } catch {}
      await sleep(100)
    }

    // 1. 小程序反馈（带一张 1x1 图）
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
    const r1 = await post('/api/feedback', {
      source: 'miniprogram',
      text: '行程详情页点进去白屏，iPhone 14',
      ctx: { route: 'pages/trip/detail', version: '1.2.0', model: 'iPhone 14' },
      files: [{ name: 'shot.jpg', data: png }],
    })
    ok('小程序反馈入库', r1.status === 200 && r1.body.ok)

    const rows = await (await fetch(BASE + '/api/feedback')).json()
    ok('能读回记录', rows.count === 1, `count=${rows.count}`)
    const shot = rows.records[0].media[0]?.path
    ok('截图已落盘', Boolean(shot), shot)
    if (shot) {
      const img = await fetch(BASE + shot)
      ok('截图可访问', img.ok && img.headers.get('content-type') === 'image/jpeg')
    }
    ok('openid 已哈希', rows.records[0].submitter === '' || rows.records[0].submitter.startsWith('u_'))

    // 2. 飞书 URL 校验
    const c = await post('/feishu/event', { type: 'url_verification', challenge: 'abc123' })
    ok('飞书 challenge 回显', c.body.challenge === 'abc123')

    // 3. 飞书加密消息
    const enc = encrypt(textEvent('地图加载要七八秒，能不能加离线地图', 'om_1'), ENCRYPT_KEY)
    const r3 = await post('/feishu/event', { encrypt: enc })
    ok('加密事件被接受', r3.status === 200)

    // 4. 飞书明文消息（未加密）
    const r4 = await post('/feishu/event', textEvent('分享出去的封面好丑', 'om_2'))
    ok('明文事件被接受', r4.status === 200)

    // 5. 重放同一条，应该被去重
    await post('/feishu/event', textEvent('分享出去的封面好丑', 'om_2'))

    await sleep(400) // ingest 是后台跑的
    const after = await (await fetch(BASE + '/api/feedback')).json()
    ok('飞书消息入库且去重', after.count === 3, `count=${after.count}（1 + 2，重放不计）`)

    // 6. 令牌错误应被拒
    const bad = await post('/feishu/event', {
      header: { token: 'wrong', event_type: 'im.message.receive_v1' },
      event: { message: { message_id: 'om_x', message_type: 'text', content: '{"text":"x"}' } },
    })
    ok('错误 verify token 被拒', bad.status === 401)

    // 7. 跑一次 triage（mock，不花钱）
    const triage = spawn(process.execPath, ['triage/run.js', '--mock'], { cwd: ROOT, env, stdio: 'inherit' })
    const code = await new Promise((r) => triage.on('exit', r))
    ok('triage 正常退出', code === 0)

    const dayDir = path.join(ROOT, 'outbox', new Date().toISOString().slice(0, 10))
    const files = fs.existsSync(dayDir) ? fs.readdirSync(dayDir) : []
    ok('产出工单 md', files.filter((f) => f.endsWith('.md')).length > 0, files.join(', '))
    if (files.includes('trip-detail-white-screen.md')) {
      const md = fs.readFileSync(path.join(dayDir, 'trip-detail-white-screen.md'), 'utf8')
      ok('套用仓库 issue 模板', ['**目标**', '**现象**', '**涉及**', '**验收**', '**边界**'].every((s) => md.includes(s)))
      ok('带 agent 提及', md.includes('@lixkkk01'))
      ok('工单含证据段', md.includes('**证据**'))
      ok('工单含执行约束', md.includes('不要自己合并'))
      ok('验收含 verify', md.includes('pnpm run verify'))
    }

    // 8. 闸门：superagent 自动接手，所以"不合格的不能变成 issue"
    const bug = { key: 'k', type: 'bug', priority: 'P0', repro: ['a'], acceptance: ['b'] }
    ok('合格的 P0 可建', ticket.eligible(bug, 'P1').ok === true)
    ok('缺复现步骤不建', ticket.eligible({ ...bug, repro: [] }, 'P1').ok === false)
    ok('缺验收标准不建', ticket.eligible({ ...bug, acceptance: [] }, 'P1').ok === false)
    ok('待追问的不建', ticket.eligible({ ...bug, type: 'needs_info' }, 'P1').ok === false)
    ok('P2 默认不建', ticket.eligible({ ...bug, priority: 'P2' }, 'P1').ok === false)
    ok('重复项不建', ticket.eligible({ ...bug, duplicateOf: 'x' }, 'P1').ok === false)

    const queue = JSON.parse(fs.readFileSync(path.join(ROOT, 'state', 'pending.json'), 'utf8'))
    ok('不合格的进待办池', queue.some((q) => q.key === 'share-cover-ugly'), `pending=${queue.length}`)
    ok('合格的没进待办池', !queue.some((q) => q.key === 'trip-detail-white-screen'))
  } finally {
    server.kill()
    await sleep(150)
    fs.rmSync(TMP_DATA, { recursive: true, force: true })
  }

  console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
  process.exit(failed ? 1 : 0)
}

main().catch((e) => { console.error(e); process.exit(1) })
