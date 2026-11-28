'use strict'
/**
 * 把反馈服务的 include 行插进已有的 nginx 站点配置里。
 *
 *   node deploy/apply-nginx.js --conf=/etc/nginx/sites-available/family-trip
 *   node deploy/apply-nginx.js --conf=... --dry-run
 *
 * 幂等：已有 include 就直接退出。
 * 只往「含 listen 443 的那个 server 块」里插，不碰别的 server 块（那台机器上还有
 * food-api 和 XLFamily 两个服务，动错了会一起挂）。
 * 改之前存 .bak，改完由调用方跑 nginx -t 验证，失败可回滚。
 */
const fs = require('node:fs')

const INCLUDE_LINE = '    include /etc/nginx/snippets/familytrip-feedback.conf;'
const MARK = '# familytrip-feedback include'

function applyNginxUpdate(conf, { dryRun = false } = {}) {
  if (!fs.existsSync(conf)) throw new Error(`找不到 ${conf}`)
  const src = fs.readFileSync(conf, 'utf8')
  if (src.includes('familytrip-feedback.conf')) return { changed: false, reason: '已 include 过' }

  const lines = src.split('\n')

  // 找出所有 server 块：从 "server {" 开始，按花括号配对找结尾
  const blocks = []
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*server\s*\{/.test(lines[i])) continue
    let depth = 0
    for (let j = i; j < lines.length; j++) {
      for (const ch of lines[j]) {
        if (ch === '{') depth++
        else if (ch === '}') depth--
      }
      if (depth === 0) { blocks.push({ start: i, end: j }); break }
    }
  }
  if (!blocks.length) throw new Error('没找到 server 块')

  const target = blocks.find((b) => lines.slice(b.start, b.end).some((l) => /listen\s+[^;]*443/.test(l)))
  if (!target) throw new Error('没找到 listen 443 的 server 块')

  const out = [...lines]
  out.splice(target.end, 0, '', `    ${MARK}`, INCLUDE_LINE)

  if (dryRun) return { changed: false, dryRun: true, at: target.end + 1, preview: out.slice(target.end - 2, target.end + 4).join('\n') }

  fs.writeFileSync(`${conf}.bak`, src, 'utf8')
  fs.writeFileSync(conf, out.join('\n'), 'utf8')
  return { changed: true, at: target.end + 1, backup: `${conf}.bak` }
}

module.exports = { applyNginxUpdate, INCLUDE_LINE, MARK }

if (require.main === module) {
  const argv = process.argv.slice(2)
  const arg = (name, def) => {
    const hit = argv.find((a) => a.startsWith(`--${name}=`))
    return hit ? hit.slice(name.length + 3) : def
  }
  const conf = arg('conf', '')
  if (!conf) { console.error('缺 --conf='); process.exit(1) }
  try {
    const r = applyNginxUpdate(conf, { dryRun: argv.includes('--dry-run') })
    if (r.dryRun) { console.log(`会插到第 ${r.at} 行（443 块结尾前）\n${r.preview}`); process.exit(0) }
    if (!r.changed) { console.log(r.reason); process.exit(0) }
    console.log(`已插入，备份在 ${r.backup}`)
    console.log('验证：nginx -t && systemctl reload nginx')
  } catch (e) {
    console.error(e.message)
    process.exit(1)
  }
}
