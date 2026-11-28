'use strict'
/**
 * .env 改写逻辑测试（向导的交互部分没法在这儿测，但"改哪一行、注释会不会丢"必须测）。
 *   node test/env-wizard.js
 */
const { getValue, setValue, mask } = require('../scripts/setup-env')

let failed = 0
const ok = (name, cond, extra = '') => {
  console.log(`${cond ? '  ok  ' : ' FAIL '} ${name}${extra ? '  ' + extra : ''}`)
  if (!cond) failed++
}

const src = [
  '# 头部注释，必须保留',
  'FEEDBACK_PORT=8787',
  '',
  '# 飞书',
  'FEISHU_APP_ID=',
  'FEISHU_APP_SECRET=old_secret',
  '',
  '# 尾部注释',
].join('\n')

const filled = setValue(setValue(src, 'FEISHU_APP_ID', 'cli_new'), 'FEISHU_APP_SECRET', 'new_secret')

ok('空值被填上', getValue(filled, 'FEISHU_APP_ID') === 'cli_new')
ok('旧值被覆盖', getValue(filled, 'FEISHU_APP_SECRET') === 'new_secret')
ok('头部注释还在', filled.includes('# 头部注释，必须保留'))
ok('中间注释还在', filled.includes('# 飞书'))
ok('尾部注释还在', filled.includes('# 尾部注释'))
ok('行数不变（没有乱插空行）', filled.split('\n').length === src.split('\n').length, `${src.split('\n').length} → ${filled.split('\n').length}`)
ok('其它键没被动', getValue(filled, 'FEEDBACK_PORT') === '8787')

// 文件里没有的键要追加，且不能粘到最后一行上
const appended = setValue(src, 'LLM_API_KEY', 'sk-x')
ok('缺失键被追加', getValue(appended, 'LLM_API_KEY') === 'sk-x')
ok('追加不破坏最后一行', appended.trimEnd().endsWith('LLM_API_KEY=sk-x'))

// 值里带 = 号（token 里常见，别截断）
const withEq = setValue(src, 'ISSUES_TOKEN', 'abc=def==')
ok('值里的等号不被吃掉', getValue(withEq, 'ISSUES_TOKEN') === 'abc=def==')

// 脱敏不能把短值原样吐出来
ok('短值全遮', mask('abc') === '***')
ok('长值留头尾', mask('sk-abcdef1234567890').startsWith('sk-a') && mask('sk-abcdef1234567890').endsWith('90'))
ok('空值明确', mask('') === '(空)')

console.log(failed ? `\n${failed} 项失败` : '\n全部通过')
process.exit(failed ? 1 : 0)
