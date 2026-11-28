'use strict'
/**
 * 工单：从 cluster 到 issue。
 *
 * 因为 superagent 是「新建 issue 就自动接手」，闸门不能放在 issue 上（它不看标签），
 * 只能放在这里 —— eligible() 决定一个 cluster 有没有资格变成 issue。
 * 没有复现步骤、没有验收标准、或者其实是"缺信息待追问"的，一律不建。
 *
 * 正文格式对齐仓库里的 .github/ISSUE_TEMPLATE/task.md（目标 / 涉及 / 验收 / 边界），
 * 因为 API 建的 issue 不会套用模板，必须自己写成一模一样。
 */
const RANK = { P0: 0, P1: 1, P2: 2, P3: 3 }
const rank = (p) => (p in RANK ? RANK[p] : 9)

const MENTION = process.env.ISSUE_MENTION || '@lixkkk01'
const BOUNDARY = (process.env.ISSUE_BOUNDARY ||
  '不跨包改；不动依赖版本；不碰 deploy/ 与 cloudfunctions/ 部署配置；只改与本工单相关的最小范围；不要自己合并')
  .split(/[;；]/).map((s) => s.trim()).filter(Boolean)

function buildIssueBody(c) {
  const lines = []
  lines.push(`<!-- feedback-cluster: ${c.key} -->`, MENTION, '')

  lines.push('**目标**', c.expected ? `${c.title}：${c.expected}` : c.title, '')

  lines.push('**现象**')
  if (c.route) lines.push(`- 页面 \`${c.route}\``)
  const envLine = [c.version && `版本 ${c.version}`, c.device, c.system].filter(Boolean).join(' · ')
  if (envLine) lines.push(`- ${envLine}`)
  lines.push(`- 反馈人数 ${c.count ?? 1}`)

  const repro = c.repro || []
  if (repro.length) {
    lines.push('', '复现：')
    repro.forEach((s, i) => lines.push(`${i + 1}. ${s}`))
  }
  if (c.expected || c.actual) lines.push('', `期望：${c.expected || '—'}`, `实际：${c.actual || '—'}`)
  lines.push('')

  lines.push('**涉及**')
  lines.push(
    c.suspectedFiles?.length
      ? c.suspectedFiles.map((f) => '`' + f + '`').join('、')
      : '（待定位，先按现象复现再决定改哪里）',
    ''
  )

  lines.push('**验收**')
  for (const a of c.acceptance || []) lines.push(`- [ ] ${a}`)
  lines.push('- [ ] `pnpm run verify` 通过', '')

  lines.push('**边界**')
  for (const b of BOUNDARY) lines.push(`- ${b}`)

  if (c.notes) lines.push('', `**备注**：${c.notes}`)
  if (c.evidence?.length) lines.push('', '**证据**', ...c.evidence.map((e) => `- ${e}`))

  return lines.join('\n')
}

async function createIssue(c) {
  const provider = (process.env.ISSUES_PROVIDER || 'github').toLowerCase()
  const repo = process.env.ISSUES_REPO || ''
  const token = process.env.ISSUES_TOKEN || ''
  if (!repo || !token) throw new Error('ISSUES_REPO / ISSUES_TOKEN 未配置')

  const title = `[${c.priority}] ${c.title}`
  const body = buildIssueBody(c)

  if (provider === 'gitee') {
    const r = await fetch(`https://gitee.com/api/v5/repos/${repo}/issues`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ access_token: token, repo, title, body }),
    })
    if (!r.ok) throw new Error(`gitee ${r.status}: ${(await r.text()).slice(0, 200)}`)
    const j = await r.json()
    return j.html_url || j.url
  }

  const labels = ['feedback', c.priority, c.type]
  const r = await fetch(`https://api.github.com/repos/${repo}/issues`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'familytrip-feedback',
    },
    body: JSON.stringify({ title, body, labels }),
  })
  if (!r.ok) throw new Error(`github ${r.status}: ${(await r.text()).slice(0, 200)}`)
  const j = await r.json()
  return j.html_url
}

/**
 * 有没有资格变成一张工单。
 * 门槛不是"重要不重要"，是"agent 拿到它能不能不猜地干活"。
 */
function eligible(c, minPriority = 'P1') {
  if (!c || !c.key) return { ok: false, why: '字段不全' }
  if (c.duplicateOf) return { ok: false, why: '重复项' }
  if (c.type === 'needs_info') return { ok: false, why: '缺信息，得先追问用户' }
  if (c.type === 'question') return { ok: false, why: '是提问，不需要改代码' }
  if (!Array.isArray(c.repro) || c.repro.length === 0) return { ok: false, why: '没有复现步骤' }
  if (!Array.isArray(c.acceptance) || c.acceptance.length === 0) return { ok: false, why: '没有验收标准' }
  if (rank(c.priority) > rank(minPriority)) return { ok: false, why: `优先级低于 ${minPriority}` }
  return { ok: true, why: '' }
}

module.exports = { RANK, rank, buildIssueBody, createIssue, eligible }
