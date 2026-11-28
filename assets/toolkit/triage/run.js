'use strict'
/**
 * 反馈 → 工单。
 *
 *   node triage/run.js              # 只产出草稿，不碰仓库
 *   node triage/run.js --mock       # 不调模型，用假数据验证链路
 *   node triage/run.js --push       # 真的建 issue（superagent 会立刻接手）
 *
 * 因为 agent 是「新建 issue 就自动接手」，所以这里有一道硬闸门：
 * 一晚最多建 MAX_ISSUES 张，且必须"有复现步骤 + 有验收标准 + 不是待追问"。
 * 不够格的进 state/pending.json 排队，你哪天想修就 promote 它。
 */
require('../lib/env').load()

const fs = require('node:fs')
const path = require('node:path')
const store = require('../lib/store')
const ticket = require('../lib/ticket')

const ROOT = path.resolve(__dirname, '..')
const OUTBOX = path.join(ROOT, 'outbox')
const STATE = path.join(ROOT, 'state')
const PENDING = path.join(STATE, 'pending.json')

const argv = new Set(process.argv.slice(2))
const MOCK = argv.has('--mock')
const PUSH = argv.has('--push') || process.env.AUTO_PUSH === '1'

const MAX_BATCH = Number(process.env.TRIAGE_MAX_BATCH || 120)
// agent 一晚上给你开 20 个 PR 是灾难，不是效率
const MAX_ISSUES = Number(process.env.MAX_ISSUES_PER_RUN || 3)
const MIN_PRIORITY = process.env.MIN_ISSUE_PRIORITY || 'P1'

const LLM_BASE = (process.env.LLM_BASE_URL || 'https://api.deepseek.com/v1').replace(/\/+$/, '')
const LLM_KEY = process.env.LLM_API_KEY || ''
const LLM_MODEL = process.env.LLM_MODEL || 'deepseek-chat'

const today = new Date().toISOString().slice(0, 10)
const DAY_DIR = path.join(OUTBOX, today)
const DAY = today

const log = (...a) => console.log('[triage]', ...a)
const readJson = (p, fallback) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return fallback } }
const writeJson = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2), 'utf8') }

async function callLlm(pending, recent) {
  const system = fs.readFileSync(path.join(__dirname, 'prompt.md'), 'utf8')
  const user = JSON.stringify({
    records: pending.map((r) => ({ id: r.id, source: r.source, kind: r.kind, text: r.text, ctx: r.ctx, media: r.media })),
    recentClusters: recent,
  })
  const r = await fetch(`${LLM_BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${LLM_KEY}` },
    body: JSON.stringify({
      model: LLM_MODEL,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }),
  })
  if (!r.ok) throw new Error(`LLM ${r.status}: ${(await r.text()).slice(0, 300)}`)
  const j = await r.json()
  return JSON.parse(j.choices?.[0]?.message?.content || '{}')
}

function mockClusters(pending) {
  const first = pending[0] || {}
  return {
    clusters: [
      {
        key: 'trip-detail-white-screen',
        title: '行程详情页白屏',
        type: 'bug', priority: 'P0', count: 2,
        submitters: [first.submitter || 'u_demo1'],
        route: first.ctx?.route || 'pages/TripDetailPage',
        version: first.ctx?.version || '1.2.0',
        device: first.ctx?.model || 'iPhone 14',
        system: first.ctx?.system || 'iOS 17',
        evidence: (first.media || []).map((m) => m.path),
        repro: ['进入任意行程详情页', '约 1 秒后整页变白'],
        expected: '正常渲染行程时间轴',
        actual: '白屏，需退出重进',
        suspectedFiles: ['pages/trip/detail.js'],
        acceptance: ['iOS 17 上打开任意行程详情不再白屏'],
        duplicateOf: null, askUser: null, notes: 'mock 数据',
      },
      {
        key: 'map-slow-and-offline',
        title: '地图加载慢且无离线方案',
        type: 'perf', priority: 'P1', count: 1,
        submitters: ['u_demo2'],
        route: 'pages/map/index', version: '1.2.0', evidence: [],
        repro: ['在 4G 下打开地图页', '等待 7-8 秒才出现瓦片'],
        expected: '2 秒内出图', actual: '明显卡顿',
        suspectedFiles: [], acceptance: ['4G 下首次出图 < 2s'],
        duplicateOf: null, askUser: null, notes: '',
      },
      {
        key: 'share-cover-ugly',
        title: '分享封面不好看',
        type: 'needs_info', priority: 'P2', count: 1,
        submitters: ['u_demo3'],
        route: '', version: '1.2.0', evidence: [],
        repro: [], expected: '用行程首图做封面', actual: '默认灰底图',
        suspectedFiles: [], acceptance: [],
        duplicateOf: null,
        askUser: '你说的封面是指分享给微信好友时的卡片图吗？能截一张现在的样子吗？',
        notes: 'mock 数据，用来验证"缺信息不建 issue"',
      },
    ],
    dropped: ['闲聊与表情包'],
  }
}

async function main() {
  const records = store.readAll()
  const processed = readJson(path.join(STATE, 'processed.json'), { ids: [] })
  const done = new Set(processed.ids)
  const pending = records.filter((r) => !done.has(r.id))

  if (!pending.length) return log('没有新反馈，收工。')

  log(`新反馈 ${pending.length} 条，历史工单 ${readJson(path.join(STATE, 'clusters.json'), []).length} 个`)
  const recent = readJson(path.join(STATE, 'clusters.json'), [])
    .slice(-40)
    .map((c) => ({ key: c.key, title: c.title, status: c.status || 'open', priority: c.priority }))

  const batch = pending.slice(0, MAX_BATCH)
  const out = MOCK ? mockClusters(batch) : await (async () => {
    if (!LLM_KEY) throw new Error('缺少 LLM_API_KEY。想先验证链路可以加 --mock')
    return callLlm(batch, recent)
  })()

  const clusters = Array.isArray(out.clusters) ? out.clusters : []
  log(`整理出 ${clusters.length} 个工单簇，丢弃 ${(out.dropped || []).length} 段噪音`)

  // 1. 全部落成可读草稿（不建 issue 时，这就是你的 review 材料）
  fs.mkdirSync(DAY_DIR, { recursive: true })
  for (const c of clusters) {
    fs.writeFileSync(path.join(DAY_DIR, `${c.key}.md`), ticket.buildIssueBody(c) + '\n', 'utf8')
  }

  // 2. 过闸门，排优先级，截流
  const checked = clusters.map((c) => ({ c, ...ticket.eligible(c, MIN_PRIORITY) }))
  const pass = checked.filter((x) => x.ok).map((x) => x.c)
  pass.sort((a, b) => ticket.rank(a.priority) - ticket.rank(b.priority) || (b.count || 1) - (a.count || 1))

  const toIssue = PUSH ? pass.slice(0, MAX_ISSUES) : []
  const overflow = pass.slice(MAX_ISSUES)
  const rejected = checked.filter((x) => !x.ok)

  log(PUSH
    ? `建 issue：${toIssue.length} 张（每晚上限 ${MAX_ISSUES}）`
    : `闸门通过 ${pass.length} 个，超限待办 ${overflow.length} 个，不合格 ${rejected.length} 个（没加 --push，只出草稿）`)

  // 3. 建 issue
  const issuedKeys = new Set()
  for (const c of toIssue) {
    try {
      c.issueUrl = await ticket.createIssue(c)
      issuedKeys.add(c.key)
      log(`已建 ${c.issueUrl}  ← superagent 会接手`)
    } catch (e) {
      log(`建失败 ${c.key}: ${e.message}`)
    }
  }

  // 4. 待办池：没建出来的都留着，等你手动 promote
  const queue = readJson(PENDING, []).filter((q) => !issuedKeys.has(q.key))
  const known = new Set(queue.map((q) => q.key))
  for (const x of [...overflow.map((c) => ({ c, why: '超过每晚上限' })), ...rejected.map((r) => ({ c: r.c, why: r.why }))]) {
    if (known.has(x.c.key)) continue
    queue.push({ ...x.c, queuedAt: new Date().toISOString(), queuedReason: x.why })
  }
  writeJson(PENDING, queue)

  writeJson(path.join(DAY_DIR, 'clusters.json'), {
    generatedAt: new Date().toISOString(),
    clusters: checked.map((x) => ({ ...x.c, eligible: x.ok, reason: x.why })),
    dropped: out.dropped || [],
  })

  // 5. 记账
  const all = readJson(path.join(STATE, 'clusters.json'), [])
  const seen = new Set(all.map((c) => c.key))
  for (const c of clusters) {
    if (seen.has(c.key)) continue
    all.push({ key: c.key, title: c.title, priority: c.priority, type: c.type, status: 'open', createdAt: new Date().toISOString(), issueUrl: c.issueUrl || null })
  }
  writeJson(path.join(STATE, 'clusters.json'), all)
  writeJson(path.join(STATE, 'processed.json'), { ids: [...processed.ids, ...batch.map((r) => r.id)] })

  const byP = (p) => clusters.filter((c) => c.priority === p).length
  log(`产物：${DAY_DIR}`)
  log(`余量：P0 ${byP('P0')} · P1 ${byP('P1')} · P2 ${byP('P2')} · P3/重复 ${byP('P3')} · 待办池 ${queue.length}`)
  for (const r of rejected) log(`  压住 ${r.c.key}：${r.why}`)
  if (queue.length) log(`想修待办池里的：node scripts/promote.js --list`)
}

main().catch((e) => { console.error('[triage] 失败:', e.message); process.exit(1) })
