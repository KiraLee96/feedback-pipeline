# feedback toolkit

流水线的可执行部分。零 npm 依赖，node 20+ 就能跑。

完整说明（为什么要这么设计、怎么部署、怎么接飞书）见仓库根目录的
[README](../../README.md) 和 [references/](../../references/)。

## 命令

```bash
npm test                     # 端到端自检：起临时服务 + 模拟飞书推送 + 跑 triage
npm start                    # 起服务（读 .env）
npm run doctor               # 上线自检：真的请求飞书 / 模型 / 仓库
npm run doctor -- --fix-labels   # 顺手补齐仓库缺的标签
npm run triage               # 整理一次，只出草稿
npm run triage:push          # 整理并建 issue
npm run pending              # 看待办池
```

## 结构

```
server/index.js      一个端口接飞书 + 反馈 API + 截图直出
feishu/event.js      事件回调：校验、解密、去重、按消息类型拆解
feishu/api.js        tenant_access_token / 回消息 / 下图片
lib/store.js         JSONL 存储（换数据库只改这四个函数）
lib/ticket.js        闸门 + 工单正文 + 建 issue
lib/env.js           读 .env（文件不存在时给人话提示，不是 ENOENT）
triage/prompt.md     整理规则 —— 这块是真正的手艺，换项目必改
triage/run.js        拉新反馈 → 过闸门 → 截流 → 建 issue
scripts/setup-env.js 填空向导（逐项告诉你每个值去哪拿）
scripts/promote.js   把待办池里的草稿手动推成 issue
deploy/              nginx 片段、PM2 配置、两个安装脚本
miniprogram/         小程序反馈页 + 崩溃上报（可选，非小程序项目可删）
```

## 数据

一条反馈一行 JSON，落在 `data/feedback.jsonl`：

```json
{
  "id": "fb_xxx",
  "receivedAt": "2026-01-01T00:00:00.000Z",
  "source": "feishu",
  "kind": "opinion",
  "text": "行程详情页白屏了",
  "ctx": { "route": "pages/TripDetailPage", "version": "1.2.0", "model": "iPhone 14" },
  "media": [{ "name": "shot.jpg", "path": "/media/fb_xxx-0.jpg", "bytes": 12345 }],
  "submitter": "u_a1b2c3d4e5"
}
```

`submitter` 是 openid 的 sha256 短哈希，不存明文。截图存 `data/media/`。
