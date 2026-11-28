---
name: feedback-pipeline
description: >-
  把散落的用户反馈（飞书消息 / 微信群粘贴 / 小程序内反馈）自动整理成带复现步骤和验收标准的工单，
  交给编码 agent 改代码。用它在新机器或新项目上部署这套流水线，或排障、调整整理规则。
  零 npm 依赖，node 20+。
---

# 反馈流水线

把「朋友随口一句'又崩了'」变成「agent 能直接开工的工单」。人只保留两个动作：**扫一眼、点 merge**。

```
飞书机器人 / 小程序反馈页
   → data/feedback.jsonl
   → 每晚 23:30 整理（拆段、合并、去重、分级）
   → 闸门（有复现步骤 + 有验收标准 + ≥P1，每晚最多 3 张）
   → GitHub / Gitee issue
   → 编码 agent 提 PR
   → 人 review + 发版
```

## 读哪份

| 要做的事 | 读 |
|---|---|
| 挂到已有站点上（服务器已跑着 nginx + PM2，如 FamilyTrip） | `references/deploy-shared.md` |
| 干净机器、新子域名、systemd | `references/deploy-standalone.md` |
| 换到另一个项目 | `references/adapt-to-new-project.md` |
| 出错了 | `references/troubleshooting.md` |

工具包在 `assets/toolkit/`，自包含：没有 npm 依赖，拷过去就能跑。

## 三条不能破的约束

1. **闸门必须在建 issue 之前。** 编码 agent 若是「见到新 issue 就自动接」，那就绝不能把缺信息、缺验收标准的东西建出去。判定在 `lib/ticket.js` 的 `eligible()`。
2. **每晚上限**（`MAX_ISSUES_PER_RUN`，默认 3）。agent 一晚上开 20 个 PR 是灾难，不是效率。
3. **不让 agent 自动合并、自动发正式版。** 它产出到 PR 为止。

## 部署前必须问清的 5 件事

| 要问 | 为什么 |
|---|---|
| 反馈入口用哪个域名 | 优先**复用已有 HTTPS 站点**加路径前缀，别新建子域（省掉 DNS + 备案 + 证书） |
| 服务器是 Ubuntu / Debian / 其他 | 决定 certbot 装法 |
| 代码放哪个目录 | 默认 `/home/ubuntu/<项目>-feedback` |
| 仓库 `owner/repo`，GitHub 还是 Gitee | 决定建 issue 的 API |
| agent 怎么触发 | 「见新 issue 就接」还是「打标签才接」——前者必须靠 `eligible()` 兜住 |

另外确认：飞书是**自建应用**（有 App ID / App Secret），还是**群自定义机器人**（只有 webhook）。
后者收不到消息，得先升级成自建应用。

## 不许向用户索要的

App Secret、LLM API Key、仓库 token —— 让用户自己写进服务器上的 `.env`，
然后跑 `node scripts/doctor.js` 让机器验。**不要在对话里收集密钥。**

## 自检

```bash
npm test              # 端到端：起服务、模拟飞书推送、跑 triage、验闸门
npm run doctor        # 真的请求飞书 / 模型 / 仓库，不是只查字符串非空
```

`npm test` 覆盖了加密回调、去重、截图落盘、闸门、issue 正文模板。
两条都绿再让用户去配飞书控制台。

## 维护

`assets/toolkit/` 是发布版；开发改动在工作区的 `familytrip-feedback/`，改完同步过来：

```bash
rsync -a --exclude data --exclude state --exclude outbox --exclude .env \
      --exclude node_modules --exclude skill \
      familytrip-feedback/ ~/.dsh/skills/feedback-pipeline/assets/toolkit/
```
