'use strict'
/**
 * 极小的 .env 加载器。
 *
 * 为什么不用 node --env-file：文件不存在时它直接报错退出，
 * 而"还没建 .env"恰恰是最常见的第一步状态，应该给出人话提示而不是 ENOENT。
 */
const fs = require('node:fs')
const path = require('node:path')

function load(file) {
  const p = file || path.resolve(__dirname, '..', '.env')
  if (!fs.existsSync(p)) return false

  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/)
    if (!m) continue
    const key = m[1]
    let val = m[2].trim()
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1)
    }
    // 真实环境变量优先，方便临时覆盖
    if (process.env[key] === undefined) process.env[key] = val
  }
  return true
}

module.exports = { load }
