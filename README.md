<p align="center">
  <img src="public/tomato-knight.png" width="96" alt="番茄小骑士 Tomato Knight" />
</p>

<h1 align="center">番茄小骑士（Tomato Knight）</h1>

<p align="center">
  <strong>开源免费的儿童自主学习、时间管理与习惯养成 PWA 系统 + 独立儿童时间管理 AI Skill</strong>
</p>

<p align="center">
  中文文档 | <a href="./README.en.md">English Documentation</a> | <a href="./skills/kids-time-management/SKILL.md">儿童时间管理 Agent Skill</a>
</p>

---

## 这是什么项目？

**番茄小骑士（Tomato Knight）** 是一款专为家庭设计的开源儿童时间管理与习惯养成网页应用（PWA），同时内置了一套可独立使用的 **儿童时间管理 AI Agent Skill（`skills/kids-time-management`）**。

它把「家长布置任务 → 孩子用番茄钟自主专注 → 积分与时间储蓄罐正向激励 → 家长透明核对」串成一个轻量闭环，帮助小学阶段孩子减少写作业磨蹭、建立时间感，也让家长从反复催促中解脱出来。

## 界面预览

<table>
  <tr>
    <td align="center"><img src="public/screenshots/01-cover.jpg" width="260" alt="番茄小骑士封面" /><br /><sub>核心定位与特色</sub></td>
    <td align="center"><img src="public/screenshots/02-pain-points.jpg" width="260" alt="三大痛点与解法" /><br /><sub>解决写作业磨蹭与游戏讨价还价</sub></td>
    <td align="center"><img src="public/screenshots/03-ipad-tasks-pomodoro.jpg" width="260" alt="iPad任务看板与15分钟番茄钟" /><br /><sub>手机批量拆作业 + iPad 番茄专注</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="public/screenshots/04-time-savings-bank.jpg" width="260" alt="专注时间储蓄罐" /><br /><sub>时间储蓄罐与定期翻倍</sub></td>
    <td align="center"><img src="public/screenshots/05-reward-store.jpg" width="260" alt="心愿奖励商店" /><br /><sub>积分心愿商店与透明进度</sub></td>
    <td></td>
  </tr>
</table>

## 解决什么问题？

- **写作业拖拉磨蹭、一催就吵架**：把“一堆抽象作业”拆成孩子看得懂的小任务卡片，由孩子自己点开计时、自己点完成，减少亲子对抗。
- **游戏时间天天讨价还价**：通过「时间储蓄罐」和每周游戏时长上限（默认每周 30 分钟），把“能不能玩”变成双方提前约定好的透明规则。
- **普通打卡软件太成人化或要付费订阅**：界面大按钮、中文友好、支持平板独立使用，完全开源免费（MIT 协议），数据保存在自家电脑或私有服务器上，不收集家庭隐私。

## 适合什么人使用？

- **小学阶段（6～12 岁）家庭**：希望培养孩子自主写作业、阅读、练琴、整理书包等日常习惯的父母。
- **手机 + iPad / 平板双设备家庭**：家长用手机安排任务和确认兑换，孩子用 iPad 看任务看板和开专注计时。
- **使用 AI 助手的家长与开发者**：既可以直接安装自带的 [`kids-time-management` Skill](./skills/kids-time-management/SKILL.md) 让 AI 协助制定学习计划、拆分任务和每周复盘，也可以自托管完整系统。

## 与普通番茄钟有什么区别？

| 对比维度 | 普通番茄钟 | 番茄小骑士（Tomato Knight） |
| :--- | :--- | :--- |
| 使用角色 | 单人使用 | **家长端 + 儿童端双端协同**，权限隔离 |
| 任务管理 | 仅倒计时，无任务闭环 | 支持每日/未来任务、批量文本导入（如班级群作业粘贴拆解）、跨日复制 |
| 专注与休息 | 固定倒计时 | 默认 15 分钟儿童友好番茄钟，支持暂停/继续/重置、休息提醒、断网按截止时间恢复 |
| 正向激励 | 无或仅统计数字 | 积分每日上限 + 心愿奖励兑换 + **时间储蓄罐（含定期储蓄与每周游戏时长管控）** |
| 纠错与公平性 | 无流水 | 完整积分流水、专注记录、误完成撤销与原额度保留、操作审计与 JSON/CSV 导出 |
| 数据隐私 | 依赖第三方云账号 | **本地嵌入式数据库或自托管 PostgreSQL**，数据完全归家庭所有 |

## 家长与孩子如何协同？（真实家庭流程）

1. **放学前 / 晚上规划（家长手机端）**：家长在手机上录入当天作业与习惯任务（支持粘贴整段作业清单批量拆分），设置积分与心愿奖励。
2. **自主开始专注（孩子 iPad / 平板端）**：孩子从主屏幕打开“番茄小骑士”，自己挑选任务、点击开始番茄计时，专注完成后自己点确认完成。
3. **透明激励与复盘（双端同步）**：任务积分自动入账，专注时长可由家长评估存入「时间储蓄罐」；孩子想兑换奖励或游戏时间时发起申请，家长在手机端一键确认或说明原因拒绝，全程有流水可查。

## 独立 AI Agent Skill：儿童时间管理顾问

即使你暂时不部署网页系统，也可以单独使用本仓库内置的 **`skills/kids-time-management/SKILL.md`**（遵循 [Agent Skills 开放规范](https://agentskills.io)，兼容 Codex、Claude Code、Antigravity、Cursor 等支持 `SKILL.md` 的平台）。

它能帮你：
- 按孩子年龄和学段制定贴合现实的学习与作息计划
- 把“写完今天作业”等大任务拆成 10～20 分钟可自主启动的小块
- 设计不内卷、不惩罚、不过度物质化的习惯养成与积分奖励机制
- 帮家长用“低催促沟通话术”替代反复唠叨
- 诊断写作业拖延原因并输出每周成长复盘建议

查看完整说明与安装方法：[skills/kids-time-management/SKILL.md](./skills/kids-time-management/SKILL.md)

## 如何通过 iPad 和手机使用？

- **本机免费体验（仅当前电脑）**：按下方「本地免费体验」启动后，在电脑浏览器打开 `http://127.0.0.1:3000` 即可试用全部功能。
- **手机 + iPad 跨设备正式使用**：完成云端 HTTPS 部署后：
  1. 家长用手机浏览器打开自家域名，登录家长账号，在「设置」中生成一次性儿童配对码（无时间过期限制，用过或重发即失效）。
  2. 孩子用 iPad 的 Safari 打开同一网址，输入配对码即可绑定儿童端。
  3. 在 iPad Safari 点击「分享 → 添加到主屏幕」，即可像原生 App 一样全屏打开；配合 iPad 系统自带的「引导式访问」，可在专注期间锁定在当前页面。

## 用 AI 智能体一键辅助部署（推荐）

如果你不熟悉命令行，可以直接把本仓库地址发给任意 AI 编程助手 / 智能体（如 Antigravity、Codex、Claude Code、Cursor 等），复制下面这段提示词发送即可：

```text
请帮我部署这个开源项目：https://github.com/qigangliang7-design/tomato-knight
要求：
1. 先问我是想「在当前电脑本地免费体验」，还是「部署到我的云服务器（手机/iPad 跨设备用）」。
2. 如果是本地体验：帮我拉取代码、检查 Node.js 24 环境、执行 npm ci && npm run build && npm start，并告诉我打开网址和 .data/setup-token 里的初始口令。
3. 如果是云服务器部署：严格按照 deploy/部署步骤.md 和 compose.yaml 逐步带我操作，帮我自动生成高强度随机密钥写入 .env（不要把真实密钥写进代码），启动后验证 /api/health 与 HTTPS 访问正常。
```

## 本地免费体验（无需服务器）

环境要求：Node.js 24+。

```bash
git clone https://github.com/qigangliang7-design/tomato-knight.git
cd tomato-knight
npm ci
npm run build
npm start
```

打开 <http://127.0.0.1:3000> ：
- 首次初始化口令保存在 `.data/setup-token`（仅本机查看，勿公开），用于创建首位家长账号（密码至少 10 位）。
- 本地数据自动保存在 `.data/postgres`（嵌入式 PostgreSQL / PGlite），重启服务数据不丢失，请勿删除 `.data`。
- 如需前端热更新开发，可另开终端运行 `npm run web`，并将 API 服务的 `APP_ORIGIN` 设为 `http://127.0.0.1:5173`。

## 自托管云端部署与维护

项目内置 `Dockerfile`、`compose.yaml`（PostgreSQL + Node 应用 + Caddy 自动 HTTPS + Restic 加密异地备份）及升级脚本，详见 `deploy/` 目录：

- [deploy/部署步骤.md](deploy/部署步骤.md)：从零配置服务器、域名、HTTPS 与加密备份
- [deploy/家庭版1.1使用说明.md](deploy/家庭版1.1使用说明.md)：多家长账号、时间储蓄罐、游戏时长管控与升级说明
- [deploy/多家庭升级与备份恢复手册.md](deploy/多家庭升级与备份恢复手册.md)：多家庭模式升级与备份恢复指南
- [deploy/本地管理员初始化.md](deploy/本地管理员初始化.md)：本地多家庭测试版平台管理员初始化

## 验证与测试

```bash
npm run build
npm test
npm run test:e2e
```

端到端测试会自动启动独立临时服务与隔离数据库，不会影响本地正式家庭数据。

## 数据安全与隐私设计

- 云端使用独立 PostgreSQL，本地使用 PGlite，共用同一套数据库结构与 SQL 迁移。生产环境强制要求配置 `DATABASE_URL` 和 `APP_ORIGIN`。
- 所有写请求校验同源自定义请求头；会话通过 `HttpOnly Cookie` 传递（生产 HTTPS 启用 `Secure`）；密码采用 `scrypt` 哈希，设备会话仅存令牌哈希。
- 支持随时导出完整业务 JSON 与任务/积分/兑换 CSV 表格，数据不锁定在任何平台。

## 常见问题（FAQ）

### 1. 孩子写作业磨蹭、一催就抵触，番茄小骑士怎么帮到我们？
磨蹭往往来自“任务太大不知道从哪开始”和“大人一直在旁边盯着催”。建议先把作业拆成 10～15 分钟能做完的小任务（例如“数学口算 1 页”“语文生字抄写”），让孩子自己挑先做哪一个并点开番茄钟。系统通过清晰的倒计时和可视化进度把“家长催”变成“任务清单推着走”。

### 2. 积分奖励会不会让孩子只为了分数才学习？
如果只用高额物质奖励挂钩所有学习，确实容易削弱内驱力。番茄小骑士专门设计了**每日积分上限**（默认 20 分，可调）、**非物质心愿奖励**（如选周末去哪玩、选晚饭菜单、亲子桌游时间）以及**时间储蓄罐**，鼓励把专注当成日常节奏，而不是“做一题给一块钱”的交易。你也可以配合自带的 `kids-time-management` Skill 设计更温和的奖励过渡方案。

### 3. 孩子误点了“完成任务”怎么办？积分会乱吗？
不会。家长端可以撤销误完成并退回对应积分，同时系统会保留该任务原本占用的当日额度，防止反复撤销刷分；所有增减分、兑换、退款和撤销都有完整流水与审计记录。

### 4. 平板断网或者切换页面了，正在计时的番茄钟会丢吗？
不会。番茄钟按截止时间自动恢复，儿童端支持本地缓存与待同步队列，断网时也能继续记录，恢复网络后自动补交；若发生多端冲突会明确提示并保留本机冲突副本。

### 5. 这个项目完全免费吗？有广告或收费墙吗？
完全免费开源（MIT License），无广告、无会员墙、无数据上报。如果你只在本机试用完全零成本；如果要手机 + iPad 外网跨设备使用，只需自行准备一台普通云服务器和域名即可私有部署。

### 6. 怎么让 AI 助手（Codex / Claude Code / Antigravity 等）直接调用这个 Skill？
直接把本仓库的 `skills/kids-time-management/` 目录复制到你的 Agent Skills 目录（或使用支持 Agent Skills 规范的安装工具加载本仓库），之后直接向 AI 提问“帮我给小学二年级孩子制定不催作业的晚间计划”即可触发。

## 开源协议

本项目基于 [MIT License](LICENSE) 开源，欢迎免费使用、修改、自托管与二次开发。
