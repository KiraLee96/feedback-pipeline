# 换到另一个项目要改什么

工具包本身与项目无关，只有四处带项目假设。按顺序改：

## 1. `triage/prompt.md` —— 仓库形状

文件开头「这个仓库长什么样」那段是写给模型看的定位知识。换成新项目的：

- 前端框架与页面目录（例：Taro + React，`apps/client/src/pages/*.tsx`，路由 `pages/Xxx` → `pages/Xxx.tsx`）
- 后端目录约定（例：NestJS 按域分 `src/domains/<domain>/<domain>.service.ts`）
- 验证命令（例：`pnpm run verify`）

这段写得越具体，`suspectedFiles` 越准。写不出具体约定就留空，让模型交空数组——**空着比猜错好**。

## 2. `lib/ticket.js` —— 工单正文格式

`buildIssueBody()` 要产出**编码 agent 认得的结构**。

FamilyTrip 用的是仓库里的 `.github/ISSUE_TEMPLATE/task.md`（目标 / 涉及 / 验收 / 边界）。
注意：**通过 API 建的 issue 不会套用 issue template**，必须自己把正文写成模板的样子。

两个环境变量可以不改代码就调整：

```bash
ISSUE_MENTION=@your-agent-handle       # 正文开头要 @ 谁
ISSUE_BOUNDARY="不跨包改|不动依赖|不要自己合并"   # 分隔符是 ; 或 ；
```

新项目的模板不一样，就改 `buildIssueBody` 里那几行 `lines.push`。

## 3. `deploy/nginx-snippet.conf` —— 路径前缀

三个 `location` 的前缀不能和现有站点冲突。检查顺序：

1. 有没有 `location /` 兜底（有的话，任何没被更具体前缀命中的请求都会进主应用）
2. 有没有同名前缀已占用（`/api/`、`/media-files/` 这类最常见）
3. 外层 `client_max_body_size` 多大——带截图就得在 location 内抬高

## 4. `lib/ticket.js` 的 `eligible()` —— 闸门

默认：要复现步骤、要验收标准、不要 `needs_info` / `question`、不要重复项、优先级 ≥ P1。

如果新项目的 agent 不是「见 issue 就接」，这道闸门可以放松（比如放到 P2）。
但如果它是自动接的，**不要放松**——一晚上 20 个 PR 会让人放弃 review。

## 不用改的

- `server/index.js`、`feishu/*`、`lib/store.js`：与项目无关
- `miniprogram/`：只有做小程序的项目才用得上，其余项目删掉或不拷
- `test/smoke.js`：断言都是通用的

## 迁移检查清单

- [ ] `triage/prompt.md` 里的目录约定换掉了，没有残留旧项目路径
- [ ] `buildIssueBody` 的正文格式和 agent 期望的一致
- [ ] nginx 前缀不冲突，body 上限抬高了
- [ ] `ISSUES_REPO` / `ISSUE_MENTION` 指向新项目
- [ ] `npm test` 全绿，`npm run doctor` 全绿
- [ ] 手动塞一条真反馈，看它落到 outbox 的 md 里像不像人写的工单
