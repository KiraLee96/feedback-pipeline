/**
 * familytrip-feedback 的 PM2 配置（独立文件，不改你现有的 ecosystem.config.js）
 *
 * 用法：
 *   pm2 start deploy/pm2.feedback.config.js --update-env
 *   pm2 save
 *
 * 路径全部按本文件位置推算，不写死绝对路径 —— 换目录、换机器都不用改。
 * 为什么单独一个文件：你现有的 ecosystem.config.js 里有 family-trip(:3010)
 * 和其它 app，还有生产凭证，动它风险大。PM2 支持多个配置文件，各管各的最省心。
 *
 * 内存：这台机器 2G，已跑着 NestJS + XLFamily + food-api，
 * 所以把 sidecar 压到 96M 堆、160M 软上限。
 */
const path = require('node:path')

const ROOT = path.resolve(__dirname, '..')

module.exports = {
  apps: [
    {
      name: 'familytrip-feedback',
      script: 'server/index.js',
      cwd: ROOT,

      env: {
        NODE_ENV: 'production',
        FEEDBACK_PORT: '8787',
      },

      // 零依赖纯 stdlib，正常只占 40~60M
      node_args: '--max-old-space-size=96',
      max_memory_restart: '160M',

      autorestart: true,
      max_restarts: 10,
      min_uptime: '10s',
      out_file: path.join(ROOT, 'data/logs/out.log'),
      error_file: path.join(ROOT, 'data/logs/err.log'),
      merge_logs: true,
      time: true,
    },
  ],
}
