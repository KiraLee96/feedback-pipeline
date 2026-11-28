# familytrip 反馈流水线

把「朋友在微信里随口抱怨」变成「带复现步骤和验收标准的工单」，再交给 superagent 改代码。
你每天只做两个动作：**扫一眼、拍个板**。

```
微信群里朋友吐槽 / 你在飞书里粘一段
        │
        ▼ ① 收（飞书机器人 / 小程序反馈页，自动带上截图）
   data/feedback.jsonl
        │
        ▼ ② 整（每晚 23:30，模型做脏活）
   拆段 → 同因合并 → 和已有关闭项比对 → P0/P1/P2 → 写成工单 md
        │
        ▼ ③ 闸门：有复现步骤 + 有验收标准 才放行，每晚最多 3 张
   GitHub / Gitee issue（其余进待办池，等你点名）
        │
        ▼ ④ superagent 看到新 issue 就接手 → 提 PR
        │
        ▼ ⑤ 你 review、merge、发体验版 → 群里说"验一下 #12"
```

## 为什么这么搭

三件事决定了形状：

1. **微信群没法合规地自动抓。** 个人号自动化违反协议、封号，别碰。所以入口是飞书机器人——你在微信里看到什么，复制一下丢给它，成本是一次粘贴。朋友愿意的话也可以直接装个飞书。
2. **抱怨本身没有信息量。** "又卡了" 三个字，模型只能瞎猜。所以采集时要顺手带上页面路由、版本号、机型、错误栈、截图——这才是真正值钱的部分（阶段二的小程序入口负责这个）。
3. **superagent 已经是第 ④ 步了。** 不用再搭一套自动改代码的东西。你只需要保证"工单长得足够清楚，它读得懂"。

## 5 分钟本地跑通

```powershell
cd familytrip-feedback
npm test                    # 自检：起临时服务，模拟飞书推送 + 小程序提交 + triage
```

全绿就说明链路通了。然后：

```powershell
Copy-Item .env.example .env
npm run doctor              # 检查配置：会真的去请求飞书 / 模型 / 仓库
npm start
```

另开一个窗口手动塞一条：

```powershell
Invoke-RestMethod -Uri http://127.0.0.1:8787/feishu/event -Method Post -ContentType application/json -Body (@{
  header = @{ event_type = 'im.message.receive_v1' }
  event  = @{
    sender  = @{ sender_id = @{ open_id = 'ou_demo' } }
    message = @{ message_id = 'om_demo_1'; chat_id = 'oc_demo'; chat_type = 'p2p'
                 message_type = 'text'; content = '{"text":"行程详情白屏了"}'; mentions = @() }
  }
} | ConvertTo-Json -Depth 8)
```

## 飞书机器人怎么配

在 [open.feishu.cn](https://open.feishu.cn) 建一个**企业自建应用**（免费版飞书就够）：

1. **添加应用能力 → 机器人**。
2. **权限管理**开通（名称以控制台为准）：
   - `im:message`（读消息）
   - `im:message:send_as_bot`（回消息）
   - `im:message.p2p_msg`（私聊消息）
   - `im:message.group_at_msg`（群里 @ 它的消息）
3. **事件与回调 → 订阅方式**选「将事件发送至开发者服务器」，请求地址填
   `https://你的域名/feishu/event`
   订阅事件：`im.message.receive_v1`（接收消息）
4. 把 **Verification Token** 和 **Encrypt Key**（建议开）抄进 `.env`。
5. **发布版本**，管理员审核通过。

配置这一步飞书会立刻发一个 `challenge` 校验请求，服务得先跑起来、且公网能访问。

### 本地调试（还没服务器时）

```powershell
# 任选一个内网穿透，把 8787 暴露成 https
npx localtunnel --port 8787
# 或 cpolar / frp / ngrok
```

回调地址就填穿透给你的 https 地址。**注意：飞书要 3 秒内回包**，代码已经先回 200 再后台入库，图片下载慢也不影响。

### 用的时候注意

- **私聊机器人**：说什么都收。
- **群聊**：默认只有 `@机器人` 的消息会推给你（除非申请「获取群组所有消息」权限，一般用不上）。所以群里的用法是：`@familytrip助手` + 粘贴。
- 粘贴一整段微信群聊记录最好，triage 会按发言人和语义拆成多条。
- 截图直接发，会下回来存到 `data/media/`。
- 语音消息目前只记占位符，不转写（要的话加 faster-whisper，约 40 行）。
- 发 `/status` 查积压条数。

## 部署：挂到你已有的站点上（推荐）

你的 `api.familytripallinone.cn` 已经有 HTTPS、备案、证书、nginx、PM2，**不需要新子域名**。
加三个路径前缀 + 一个小进程就行：

```bash
scp -r . ubuntu@<你的服务器>:/home/ubuntu/familytrip-feedback
ssh ubuntu@<你的服务器> 'cd /home/ubuntu/familytrip-feedback && bash deploy/install-shared.sh --dry-run'
ssh ubuntu@<你的服务器> 'cd /home/ubuntu/familytrip-feedback && bash deploy/install-shared.sh --apply-nginx'
```

| 前缀 | 用途 |
|---|---|
| `/feishu/` | 飞书事件回调 |
| `/fb-api/` | 小程序反馈页 / 崩溃上报 |
| `/fb-media/` | 截图证据 |

路径刻意避开 `/api/`（会被 `location /` 兜底转给 NestJS :3010）和 `/media-files/`（对象存储直出）。

`--apply-nginx` 会把 include 插进**含 `listen 443` 的那个 server 块**，先备份成
`family-trip.bak`，`nginx -t` 不过就自动回滚。它只认 443 块，所以同机的
`food-api`(:5050) 和 `XLFamily`(:3000) 不会被牵连。

不加这个参数就只打印要你手动加的那一行。

### 干净机器 / 新项目

没有现成站点时用另一条：

```bash
bash deploy/install.sh --domain=fb.example.com --email=you@example.com
```

新子域 + systemd + 自动 certbot。**能 shared 就别 standalone**——新子域要重新备案、重新签证书。

部署细节、踩过的坑、验证命令都在 skill 里：
`~/.dsh/skills/feedback-pipeline/references/deploy-shared.md`。

## superagent 怎么接

triage 建出来的 issue 长这样（真实产物，来自自检）：

```markdown
**优先级** P0 · **类型** bug · **反馈人数** 2
**页面** `pages/trip/detail`
**版本** 1.2.0

### 复现步骤
1. 进入任意行程详情页
2. 约 1 秒后整页变白

**期望**：正常渲染行程时间轴
**实际**：白屏，需退出重进

**疑似位置**：`pages/trip/detail.js`

### 验收标准
- [ ] iOS 17 上打开任意行程详情不再白屏

### 证据
- /media/fb_mwzy4arg1db9e0-0.jpg
```

它包含 superagent 需要的全部东西：**改哪里、改完怎么算对、拿什么对照**，末尾还带一句执行约束（只改最小范围、不要自己合并、在 PR 里逐条勾验收）。

### 你的 agent 是「见新 issue 就自动接」，所以闸门在**建 issue 之前**

这是最容易翻车的地方：如果 triage 一晚吐出 20 张 issue，你的 agent 就会开 20 个 PR，天亮时你面对一堆看不懂的 diff，比不自动化更累。所以 `lib/ticket.js` 里有一道硬闸门，一个 cluster 必须同时满足：

1. 有复现步骤（`repro` 非空）
2. 有验收标准（`acceptance` 非空）
3. 不是 `needs_info` / `question`（这两类改不了代码，得先追问用户）
4. 不是重复项
5. 优先级不低于 `MIN_ISSUE_PRIORITY`（默认 P1）

过了闸门还要排队：**每晚最多建 `MAX_ISSUES_PER_RUN` 张（默认 3）**，按 P0 优先、反馈人数多优先截取。

剩下的全部进 `state/pending.json` 待办池，你哪天想修就点名推出去：

```powershell
node scripts/promote.js --list           # 看排队了什么
node scripts/promote.js share-cover-ugly # 推一个（key 前缀也行）
```

**注意 `promote` 仍然会检查复现步骤和验收标准**，只是放行优先级。不合格的推不出去——这是故意的，别让 agent 去猜。

想调松紧：

| 环境变量 | 默认 | 含义 |
|---|---|---|
| `MAX_ISSUES_PER_RUN` | `3` | 一晚最多建几张 |
| `MIN_ISSUE_PRIORITY` | `P1` | 低于这个优先级不自动建 |
| `AUTO_PUSH` | `0` | 设 `1` 才真的建 issue；不开就只出草稿 |

给 superagent 的系统提示建议（贴着这套工单格式写）：

```
你处理本仓库新建的、带 feedback 标签的 issue。
- 先复述 issue 里的「验收标准」，逐条对应到你要改的点
- 只改与该 issue 相关的最小范围，不做无关重构
- 改完跑 npm run lint / build，把结果贴进 PR
- PR 描述里逐条勾选验收标准，并写清"哪些是我推断的、需要人确认"
- 不要自己合并
```

**不要让它自动合并、自动发正式版。** 小程序审核有周期，行程/订单/隐私相关的东西，一次错误合并的代价远大于省下的十分钟。它的产出上限是「一个等你点 merge 的 PR」，这条线别松。

## 阶段二：让小程序自己带上下文（可选）

飞书入口解决"收得到"，但不解决"信息量"。朋友说"闪退了"，你仍然不知道是哪一页、哪个版本。

`miniprogram/` 里是两个可以直接抄的文件：

| 文件 | 作用 |
|---|---|
| `pages/feedback/index.*` | 反馈页，自动带上 `route` / `version` / `env` / 机型 / SDK 版本，支持相册、拍照、**从微信聊天记录选图**（`wx.chooseMessageFile`，省掉"先存相册"这一步） |
| `utils/report-error.js` | `wx.onError` / `onUnhandledRejection` / `onPageNotFound` 上报，崩溃自动落库，带错误栈和出错页面 |

接入三步：

1. 把两个目录拷进你的小程序，`app.json` 注册 `pages/feedback/index`。
2. `utils/feedback-api.js` 里的 `BASE` 改成你的 HTTPS 域名。
3. 小程序后台 → 开发管理 → 服务器域名 → 加进 **request 合法域名**。

> 三个坑：
> ① request 必须 HTTPS 且域名已备案，**体验版和正式版都会校验**（开发者工具里可以勾"不校验"骗自己，真机不行）。
> ② `wx.getSystemInfoSync` 在新基础库被拆成 `getDeviceInfo` / `getAppBaseInfo`，代码里已做降级。
> ③ 图片单张限 4MB，超了前端拦、后端也拦。

这一步要发版，所以放最后。**先让飞书链路跑一周**，确认你确实每天只需要看 5 分钟，再决定要不要动小程序。

## 花费

一次整理（3 条新反馈 + 40 条历史工单摘要）大约 4–6k 输入 token、1–2k 输出。
DeepSeek 上跑一次是**几分钱**。一个月不到两块。

## 红线

- `.env` 已在 `.gitignore` 里，别把 `FEISHU_APP_SECRET`、`ISSUES_TOKEN` 提交上去。
- `openid` / `open_id` 只存 sha256 短哈希（`FEEDBACK_SALT` 换成你自己的随机串）。
- 截图里可能有乘客姓名、身份证、酒店订单号。**`data/` 整个目录在 gitignore 里**，别推到远端仓库；对外分享工单时把 `/media/` 那行删掉。
- 这套东西默认只读不写：除了建 issue，它不改你仓库任何东西。

## 目录

```
lib/store.js          JSONL 存储（换数据库只改这四个函数）
lib/ticket.js         闸门 + 工单正文 + 建 issue（改门槛就在 eligible()）
feishu/event.js       事件回调：校验、解密、去重、按消息类型拆解
feishu/api.js         tenant_access_token / 回消息 / 下图片
server/index.js       一个端口接飞书 + 小程序 + 出图
triage/prompt.md      整理规则（这块是真正的手艺，可以随时调）
triage/run.js         拉新反馈 → 过闸门 → 截流 → 建 issue
scripts/promote.js    把待办池里的草稿手动推成 issue
test/smoke.js         端到端自检
miniprogram/          阶段二：反馈页 + 崩溃上报
```

## 排错

| 现象 | 原因 |
|---|---|
| 飞书后台保存回调地址时报错 | 服务没起、或公网访问不到、或 `challenge` 没回（看服务日志） |
| 事件推送成功但库里没记录 | 看日志 `[feishu] ingest failed`：多半是 `im:message` 权限没通过审核 |
| 群里发消息收不到 | 没 @ 机器人；群聊默认只推 @ 消息 |
| 图片入库了但 `data/media` 是空的 | `im:message` 权限缺 `im:resource`，或图片超过 4MB |
| 日志报 `decrypt failed` | `FEISHU_ENCRYPT_KEY` 和控制台不一致；先把 Encrypt Key 留空试一次 |
| triage 报 `LLM 401` | `LLM_API_KEY` 没填，或 `LLM_BASE_URL` 少了 `/v1` |
| 建 issue 报 422 | 仓库缺 `feedback` / `P0` 这类标签，先去仓库手动建一次 |
| 一晚冒出好几个 PR | `MAX_ISSUES_PER_RUN` 设太大了，调回 2~3 |
