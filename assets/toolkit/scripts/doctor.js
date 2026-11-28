'use strict'
/**
 * 上线前自检：把"配置错了要等半夜才发现"变成"现在就知道"。
 *
 *   node scripts/doctor.js              # 检查
 *   node scripts/doctor.js --fix-labels # 顺手把仓库缺的标签建上
 *
 * 检查项：
 *   1. .env 在不在、必填项填没填
 *   2. 飞书 App ID/Secret 能不能换到 tenant_access_token（真请求）
 *   3. LLM Key 能不能通（真请求，1 token）
 *   4. 仓库 token 能不能读，标签齐不齐（不齐会 422）
 */
require('../lib/env').load()

const path = require('node:path')
const fs = require('node:fs')

const FIX = process.argv.includes('--fix-labels')
const PROVIDER = (process.env.ISSUES_PROVIDER || 'github').toLowerCase()
const REPO = process.env.ISSUES_REPO || ''
const TOKEN = process.env.ISSUES_TOKEN || ''

const LABELS = [
  ['feedback', '0e8a16'], ['agent-ready', '1d76db'],
  ['P0', 'b60205'], ['P1', 'd93f0b'], ['P2', 'fbca04'], ['P3', 'c2e0c6'],
  ['bug', 'd73a4a'], ['ux', 'a2eeef'], ['perf', '5319e7'], ['text', 'bfd4f2'],
  ['feature', '0075ca'], ['needs_info', 'e4e669'], ['question', 'd876e3'],
]

let hardFail = 0
const ok = (m, extra = '') => console.log(`  ok    ${m}${extra ? '  ' + extra : ''}`)
const bad = (m, extra = '') => { hardFail++; console.log(` FAIL   ${m}${extra ? '  ' + extra : ''}`) }
const warn = (m, extra = '') => console.log(` warn   ${m}${extra ? '  ' + extra : ''}`)

function section(title) { console.log(`\n${title}`) }

async function checkEnv() {
  section('1. 配置文件')
  const envPath = path.resolve(__dirname, '..', '.env')
  if (fs.existsSync(envPath)) ok('.env 存在')
  else { bad('.env 不存在', 'cp .env.example .env'); return }

  const required = ['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'LLM_API_KEY', 'ISSUES_TOKEN']
  for (const k of required) {
    if (process.env[k]) ok(k)
    else bad(`${k} 为空`)
  }

  // 光"非空"不够：.env.example 里的占位值也是非空的，会骗过检查
  const repo = process.env.ISSUES_REPO || ''
  if (!repo) bad('ISSUES_REPO 为空')
  else if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || /yourname|owner\/repo/i.test(repo)) {
    bad(`ISSUES_REPO 还是占位值：${repo}`, '要形如 KiraLee96/FamilyTrip')
  } else ok(`ISSUES_REPO  ${repo}`)

  const optional = ['FEISHU_VERIFY_TOKEN', 'FEISHU_ENCRYPT_KEY']
  for (const k of optional) {
    if (process.env[k]) ok(k)
    else warn(`${k} 为空`, '')
  }

  const salt = process.env.FEEDBACK_SALT || ''
  if (!salt) warn('FEEDBACK_SALT 为空', '会用默认盐')
  else if (salt === 'change-me-random') bad('FEEDBACK_SALT 还是模板默认值', '换成随机串')
  else ok('FEEDBACK_SALT')

  if (!process.env.FEEDBACK_TOKEN) warn('FEEDBACK_TOKEN 为空', '公网部署时 /api/feedback 会裸奔')
}

async function checkFeishu() {
  section('2. 飞书应用')
  const id = process.env.FEISHU_APP_ID
  const secret = process.env.FEISHU_APP_SECRET
  if (!id || !secret) return bad('跳过（App ID/Secret 未填）')

  try {
    const r = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: id, app_secret: secret }),
    })
    const j = await r.json()
    if (j.code === 0) ok('tenant_access_token 获取成功', `有效期 ${j.expire}s`)
    else bad(`飞书返回 ${j.code}: ${j.msg}`, '检查 App ID/Secret，确认应用已发布')
  } catch (e) {
    bad('连不上飞书开放平台', e.message)
  }
}

async function checkLlm() {
  section('3. 整理模型')
  const key = process.env.LLM_API_KEY
  if (!key) return bad('跳过（LLM_API_KEY 未填）')
  const base = (process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, '')
  const model = process.env.LLM_MODEL || 'deepseek-chat'
  try {
    const r = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: 'user', content: 'ping' }] }),
    })
    if (r.ok) return ok(`${model} 可用`)
    const t = (await r.text()).slice(0, 160)
    bad(`HTTP ${r.status}`, t.includes('model') ? `模型名可能不对：${model}` : t)
  } catch (e) {
    bad('连不上模型接口', `${base} · ${e.message}`)
  }
}

async function checkIssues() {
  section('4. 仓库')
  if (!REPO || !TOKEN) return bad('跳过（ISSUES_REPO / ISSUES_TOKEN 未填）')

  const gh = {
    headers: {
      authorization: `Bearer ${TOKEN}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'familytrip-feedback',
    },
  }

  if (PROVIDER === 'gitee') {
    try {
      const r = await fetch(`https://gitee.com/api/v5/repos/${REPO}?access_token=${encodeURIComponent(TOKEN)}`)
      if (r.ok) ok('仓库可读', REPO)
      else bad(`仓库读取失败 ${r.status}`, '检查 ISSUES_REPO 格式 owner/repo 与 token 权限')
    } catch (e) { bad('连不上 Gitee', e.message) }
    warn('Gitee 模式不检查标签', '建 issue 前先在仓库里手建 P0/P1/bug 等标签')
    return
  }

  try {
    const r = await fetch(`https://api.github.com/repos/${REPO}`, gh)
    if (!r.ok) {
      const hint = r.status === 401 ? 'token 无效或过期' : r.status === 404 ? 'repo 名不对，或 token 没有该仓库权限' : ''
      return bad(`仓库读取失败 ${r.status}`, hint)
    }
    ok('仓库可读', REPO)

    const lr = await fetch(`https://api.github.com/repos/${REPO}/labels?per_page=100`, gh)
    const existing = new Set((await lr.json()).map((l) => l.name))
    const missing = LABELS.filter(([n]) => !existing.has(n))

    if (!missing.length) return ok('标签齐全', `${existing.size} 个`)

    if (FIX) {
      let made = 0
      for (const [name, color] of missing) {
        const cr = await fetch(`https://api.github.com/repos/${REPO}/labels`, {
          method: 'POST',
          headers: { ...gh.headers, 'content-type': 'application/json' },
          body: JSON.stringify({ name, color }),
        })
        if (cr.ok) made++
      }
      ok(`补齐标签 ${made}/${missing.length}`)
    } else {
      bad(`缺 ${missing.length} 个标签`, missing.map((m) => m[0]).join(', '))
      console.log('        修：node scripts/doctor.js --fix-labels')
    }
  } catch (e) {
    bad('连不上 GitHub', e.message)
  }
}

async function main() {
  console.log('familytrip 反馈流水线 · 上线自检\n' + '='.repeat(40))
  await checkEnv()
  await checkFeishu()
  await checkLlm()
  await checkIssues()

  console.log('\n' + '='.repeat(40))
  if (hardFail) {
    console.log(`${hardFail} 项没通过。按上面的提示补，补完再跑一次。`)
    process.exit(1)
  }
  console.log('全绿。下一步：把飞书事件订阅地址指到 /feishu/event，然后 npm start。')
}

main().catch((e) => { console.error(e); process.exit(1) })
