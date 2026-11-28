'use strict'
/**
 * .env 填空向导 —— 不用编辑器，不用传文件。
 *
 *   node scripts/setup-env.js
 *
 * 逐项问，直接回车就保留原值。秘密值在屏幕上会被打出来（你自己在 SSH 会话里），
 * 结束后只打印脱敏摘要，那份摘要可以直接贴给别人看。
 */
require('../lib/env').load()

const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')

const ROOT = path.resolve(__dirname, '..')
const ENV_PATH = path.join(ROOT, '.env')

const FIELDS = [
  { key: 'FEISHU_APP_ID', label: '飞书 App ID', where: '开放平台 → 应用 → 凭证与基础信息', secret: false },
  { key: 'FEISHU_APP_SECRET', label: '飞书 App Secret', where: '同一页，点「显示」', secret: true },
  { key: 'FEISHU_VERIFY_TOKEN', label: '飞书 Verification Token', where: '应用 → 事件与回调 → 加密策略', secret: true },
  { key: 'FEISHU_ENCRYPT_KEY', label: '飞书 Encrypt Key', where: '同页；不想开加密就直接回车留空', secret: true },
  { key: 'LLM_API_KEY', label: 'LLM API Key', where: 'platform.deepseek.com → API keys', secret: true },
  { key: 'ISSUES_REPO', label: '仓库', where: '格式 owner/repo', secret: false, default: 'KiraLee96/FamilyTrip' },
  { key: 'ISSUES_TOKEN', label: '仓库 token', where: 'GitHub Fine-grained token，Issues 读写', secret: true },
  { key: 'AUTO_PUSH', label: '自动建单（0=只出草稿 / 1=真建）', where: '', secret: false, default: '0' },
]

const mask = (v) => {
  if (!v) return '(空)'
  if (v.length <= 8) return '*'.repeat(v.length)
  return `${v.slice(0, 4)}${'*'.repeat(Math.min(12, v.length - 6))}${v.slice(-2)}`
}

function readEnvFile() {
  if (!fs.existsSync(ENV_PATH)) {
    const example = path.join(ROOT, '.env.example')
    if (!fs.existsSync(example)) throw new Error('既没有 .env 也没有 .env.example')
    fs.copyFileSync(example, ENV_PATH)
    console.log('没有 .env，已从 .env.example 复制一份\n')
  }
  return fs.readFileSync(ENV_PATH, 'utf8')
}

/** 只改 key= 那一行，注释和顺序原样保留 */
function setValue(text, key, value) {
  const lines = text.split('\n')
  const idx = lines.findIndex((l) => new RegExp(`^\\s*${key}\\s*=`).test(l))
  if (idx === -1) return `${text.replace(/\n*$/, '')}\n${key}=${value}\n`
  lines[idx] = `${key}=${value}`
  return lines.join('\n')
}

const getValue = (text, key) => {
  const m = text.match(new RegExp(`^\\s*${key}\\s*=(.*)$`, 'm'))
  return m ? m[1].trim() : ''
}

async function main() {
  // 非交互式会静默卡住或直接退出，先说清楚，别让人对着黑屏猜
  if (!process.stdin.isTTY) {
    console.error('这个向导需要在交互式终端里跑（SSH 登录后直接执行）。')
    console.error('非交互场景请直接编辑 .env，或用 scp 上传本地填好的文件。')
    process.exit(1)
  }

  let text = readEnvFile()

  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const ask = (q) => new Promise((res) => rl.question(q, res))

  console.log('逐项填，直接回车 = 保留原值。\n')

  for (const f of FIELDS) {
    const cur = getValue(text, f.key)
    const shown = cur ? mask(cur) : '(空)'
    console.log(`\n${f.label}  [当前 ${shown}]`)
    if (f.where) console.log(`  在哪拿：${f.where}`)
    const ans = ((await ask('  > ')) || '').trim()

    if (ans) {
      text = setValue(text, f.key, ans)
    } else if (!cur && f.default) {
      text = setValue(text, f.key, f.default)
    }
  }

  rl.close()

  // 兜底：这两个必须有值，否则后面全是空转
  if (!getValue(text, 'FEEDBACK_PORT')) text = setValue(text, 'FEEDBACK_PORT', '8787')
  if (!getValue(text, 'LLM_BASE_URL')) text = setValue(text, 'LLM_BASE_URL', 'https://api.deepseek.com/v1')
  if (!getValue(text, 'LLM_MODEL')) text = setValue(text, 'LLM_MODEL', 'deepseek-chat')
  if (!getValue(text, 'ISSUES_PROVIDER')) text = setValue(text, 'ISSUES_PROVIDER', 'github')

  fs.writeFileSync(ENV_PATH, text, 'utf8')
  try { fs.chmodSync(ENV_PATH, 0o600) } catch {}

  console.log('\n' + '='.repeat(48))
  console.log('已写入 .env，下面是脱敏摘要（可以贴给别人看）：\n')
  for (const f of FIELDS) {
    const v = getValue(text, f.key)
    console.log(`  ${f.key.padEnd(22)} ${f.secret ? mask(v) : v || '(空)'}`)
  }
  console.log('\n下一步：')
  console.log('  node scripts/doctor.js           # 真的去请求飞书/模型/仓库')
  console.log('  pm2 restart familytrip-feedback  # 让运行中的进程读到新配置')
}

if (require.main === module) {
  main().catch((e) => { console.error(e.message); process.exit(1) })
}

module.exports = { getValue, setValue, mask }
