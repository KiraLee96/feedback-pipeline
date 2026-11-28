'use strict'
/**
 * 手动把待办池里的工单推出去（superagent 会立刻接手）。
 *
 *   node scripts/promote.js --list            # 看排队了什么
 *   node scripts/promote.js share-cover-ugly  # 推一个（key 前缀也行）
 *   node scripts/promote.js --all             # 全推（慎用，agent 会并行开工）
 *
 * triage 每晚最多自动建 3 张，剩下的都躺在这里等你拍板。
 */
require('../lib/env').load()

const fs = require('node:fs')
const path = require('node:path')
const ticket = require('../lib/ticket')

const ROOT = path.resolve(__dirname, '..')
const PENDING = path.join(ROOT, 'state', 'pending.json')

const argv = process.argv.slice(2)
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')) } catch { return [] } }
const writeJson = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2), 'utf8')

function printList(queue) {
  if (!queue.length) return console.log('待办池是空的。')
  console.log(`\n待办池 ${queue.length} 个：\n`)
  for (const q of queue) {
    const flag = ticket.eligible(q).ok ? '可推' : '仍不合格'
    console.log(`  ${q.key.padEnd(30)} ${q.priority}  ${q.title}`)
    console.log(`  ${''.padEnd(30)} ${flag} · ${q.queuedReason || ''}`)
  }
  console.log('\n推一个：node scripts/promote.js <key>\n')
}

async function main() {
  const queue = readJson(PENDING)
  if (!argv.length || argv[0] === '--list') return printList(queue)

  const targets = argv[0] === '--all' ? queue : queue.filter((q) => q.key === argv[0] || q.key.startsWith(argv[0]))
  if (!targets.length) {
    console.log(`没找到 "${argv[0]}"。加 --list 看看有哪些。`)
    process.exit(1)
  }

  const promoted = []
  for (const c of targets) {
    const check = ticket.eligible(c, c.priority) // 手动推的时候放行优先级，但仍然要有复现步骤和验收标准
    if (!check.ok) {
      console.log(`跳过 ${c.key}：${check.why}`)
      continue
    }
    try {
      const url = await ticket.createIssue(c)
      console.log(`已推 ${url}`)
      promoted.push(c.key)
    } catch (e) {
      console.log(`推失败 ${c.key}: ${e.message}`)
    }
  }

  if (promoted.length) {
    writeJson(PENDING, queue.filter((q) => !promoted.includes(q.key)))
    console.log(`\n${promoted.length} 个已推出，待办池剩 ${queue.length - promoted.length} 个。`)
  }
}

main().catch((e) => { console.error(e.message); process.exit(1) })
