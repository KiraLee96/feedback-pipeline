# feedback-pipeline

把散落的用户反馈，变成编码 agent 能直接开工的工单。

> 你在微信里被朋友吐槽"又白屏了" → 粘给飞书机器人 → 每晚自动整理 → 一张带复现步骤和验收标准的 issue → agent 提 PR → 你点 merge。

给独立开发者、小团队用的。零 npm 依赖，一条 `node` 命令就能跑。

## 它解决什么

自己做产品的人都有一个收藏夹：几百条"用户说这里有问题"。真要动手时，你还得把它们读一遍、去重、判断哪个是同一个 bug、想清楚怎么复现、再翻译成技术语言。

这件事的前 80% 是纯机械劳动，但没人愿意做，所以一直积着。

这条流水线把它拆成两半：

- **机器做**：拆段、同因合并、和已修复项比对（回归 vs 重复）、分级、写复现步骤、写验收标准、建 issue
- **你做**：扫一眼、点 merge

## 流水线

```
飞书机器人 / 小程序反馈页
   → data/feedback.jsonl          每条带页面路由、版本号、机型、截图
   → 每晚 23:30 整理              拆段 → 合并 → 去重 → P0/P1/P2
   → 闸门呢？                    有复现步骤 + 有验收标准 + ≥P1，每晚最多 3 张
   → GitHub / Gitee issue         正文套用仓库的 issue 模板
   → 编码 agent 提 PR
   → 人 review + 发版
```

## 三条不能破的约束

这三条不是保守，是踩过才写的：

1. **闸门在建 issue 之前。** 如果 agent 是「见到新 issue 就自动接」，那就绝不能把缺信息、缺验收标准的东西建出去。判定在 `lib/ticket.js` 的 `eligible()`。
2. **每晚上限 3 张。** agent 一晚上开 20 个 PR 是灾难，不是效率。人的 review 带宽才是真正的瓶颈。
3. **不让 agent 自动合并、自动发正式版。** 它产出到 PR 为止。

## 它不是什么

- 不是客服机器人。它不收用户消息做实时回复，只做"记录 → 整理 → 派活"。
- 不是自动修 bug 的黑盒。它不知道哪条该修，那是人的判断。
- 不替你判断对错。它只保证"工单足够清楚，agent 不用猜"。

## 安装

这是一个 [DSH](https://github.com/) skill，也可以脱离 DSH 单独用（`assets/toolkit/` 是纯 Node 程序）。

```bash
# 装成 skill（得到 /feedback-pipeline 能力）
git clone <repo> ~/.dsh/skills/feedback-pipeline

# 只想当工具用
cd ~/.dsh/skills/feedback-pipeline/assets/toolkit
npm test        # 端到端自检，不需要任何密钥
```

Windows：

```powershell
git clone <repo> "$env:USERPROFILE\.dsh\skills\feedback-pipeline"
```

## 部署到服务器

两种模式，能 shared 就 shared：

| | shared | standalone |
|---|---|---|
| 场景 | 服务器已跑着 HTTPS 站点 + nginx + PM2 | 干净机器 |
| 做法 | 加三个路径前缀，不新建域名 | 新子域 + systemd + 自动 certbot |
| 风险 | 低 | 中（新站点、新证书、国内要备案） |

```bash
# shared：挂到已有站点
bash deploy/install-shared.sh --domain=api.example.com \
     --nginx-conf=/etc/nginx/sites-available/your-site

# standalone：干净机器
bash deploy/install.sh --domain=fb.example.com --email=you@example.com
```

两个都支持 `--dry-run`。详细步骤、踩过的坑在 `references/`。

## 密钥怎么填

**对话里不要收密钥。** 用向导，它逐项告诉你每个值去哪拿，填完只打印脱敏摘要：

```bash
node scripts/setup-env.js
node scripts/doctor.js          # 真的去请求飞书 / 模型 / 仓库，不是查字符串非空
node scripts/doctor.js --fix-labels   # 顺手补齐仓库缺的标签
```

## 飞书怎么配

自建应用（不是群自定义机器人，那个收不到消息）：

1. 添加应用能力 → 机器人
2. 权限：`im:message`、`im:message:send_as_bot`、`im:message.p2p_msg`、`im:message.group_at_msg`
3. 事件与回调 → 订阅方式「将事件发送至开发者服务器」→ `https://<域名>/feishu/event`
4. 订阅 `im.message.receive_v1`
5. 发布版本

群聊里机器人只收到 `@它` 的消息，私聊不受限。

## 仓库结构

```
SKILL.md                 技能说明：什么时候用、部署前必须问什么
references/
  deploy-shared.md       挂到已有站点（推荐）
  deploy-standalone.md   干净机器 + 新子域
  adapt-to-new-project.md 换项目要改哪 4 处
  troubleshooting.md      按现象查
assets/toolkit/          可独立运行的完整程序
  server/                飞书回调 + 反馈 API + 截图直出
  triage/                每晚整理（prompt.md 是真正的手艺）
  lib/                   JSONL 存储、闸门、工单正文
  feishu/                事件解密、去重、token、下载图片
  deploy/                nginx 片段、PM2、安装脚本
  miniprogram/           小程序反馈页 + 崩溃上报（可选）
  test/                  端到端自检
```

## 为什么用 JSONL 不用数据库

单机、单人产品、几千条量级。`cat` 和 `grep` 就是最好的查询工具，部署时不用装 MySQL。
真要搬 Postgres，改 `lib/store.js` 里四个函数。

## 一个命名上的说明

进程名、systemd unit、nginx snippet 里都叫 `familytrip-feedback` —— 那是它第一次
真实部署时的项目名，后来没改。改动会打断已经跑起来的实例，所以留着。
当成一个无意义标识符就好，或者你部署时统一替换（`deploy/` 里有几处）。

## 许可

MIT
