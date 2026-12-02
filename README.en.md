<p align="center">
  <img src="public/tomato-knight.png" width="96" alt="Tomato Knight" />
</p>

<h1 align="center">Tomato Knight (番茄小骑士)</h1>

<p align="center">
  <strong>Open-Source Kids Time Management, Pomodoro Focus & Habit Tracker PWA + Standalone AI Parenting Skill</strong>
</p>

<p align="center">
  <a href="./README.md">中文文档</a> | English Documentation | <a href="./skills/kids-time-management/SKILL.md">Kids Time Management Agent Skill</a>
</p>

---

## What Is Tomato Knight?

**Tomato Knight (番茄小骑士)** is a free, open-source, self-hosted **kids time management, homework Pomodoro timer, and habit tracker PWA** built for real families—paired with a standalone **AI Agent Skill (`skills/kids-time-management`)** for elementary-school study planning and gentle parenting guidance.

Instead of nagging kids to start homework or arguing over screen time, Tomato Knight gives parents a simple mobile control panel and kids a friendly tablet/iPad task board with a 15-minute focus timer, transparent point rewards, and a **Time Savings Bank** for managing game/screen time.

## Screenshots & Overview

<table>
  <tr>
    <td align="center"><img src="public/screenshots/01-cover.jpg" width="260" alt="Tomato Knight Overview" /><br /><sub>Overview & Highlights</sub></td>
    <td align="center"><img src="public/screenshots/02-pain-points.jpg" width="260" alt="Parenting Pain Points vs Solutions" /><br /><sub>Common Homework & Screen-Time Challenges</sub></td>
    <td align="center"><img src="public/screenshots/03-ipad-tasks-pomodoro.jpg" width="260" alt="iPad Task Board and 15-min Pomodoro" /><br /><sub>Mobile Batch Import + iPad Focus Timer</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="public/screenshots/04-time-savings-bank.jpg" width="260" alt="Time Savings Bank" /><br /><sub>Time Savings Bank & Term Deposits</sub></td>
    <td align="center"><img src="public/screenshots/05-reward-store.jpg" width="260" alt="Reward Store" /><br /><sub>Family Wish & Reward Store</sub></td>
    <td></td>
  </tr>
</table>

## Problems It Solves

- **Homework procrastination & constant nagging**: Breaks overwhelming assignments into bite-sized 10–15 minute cards so kids can pick a task, start the timer, and check it off themselves.
- **Daily arguments about game/screen time**: Turns "Can I play now?" into clear, mutually agreed rules using the built-in **Time Savings Bank** and a configurable weekly game-time cap (default 30 minutes/week).
- **Subscription bloat & privacy concerns**: 100% free and open source (MIT). Runs locally on your computer or self-hosted via Docker Compose—your family data stays strictly under your control.

## Who Is It For?

- **Families with elementary-school children (ages 6–12)** building independent homework, reading, music practice, and daily routine habits.
- **Phone + iPad / tablet households**: Parents manage tasks and approve redemptions on their phone while kids use a dedicated iPad/tablet PWA board.
- **Parents & developers using AI agents**: Use the standalone [`kids-time-management` Agent Skill](./skills/kids-time-management/SKILL.md) directly in Codex, Claude Code, Antigravity, or Cursor—with or without deploying the web app.

## How Is It Different From a Regular Pomodoro Timer?

| Feature | Regular Pomodoro Timer | Tomato Knight |
| :--- | :--- | :--- |
| Roles | Single user | **Parent + Kid dual-view collaboration** with isolated permissions |
| Task workflow | Countdown only | Daily & future tasks, batch text import, drag/sort, copy across dates |
| Kid-friendly focus | Fixed 25-min adult blocks | 15-min default focus + break timer, pause/resume/reset, offline deadline recovery |
| Positive reinforcement | None | Daily point cap, custom reward store with icons, **Time Savings Bank & weekly game-time cap** |
| Fairness & audit trail | None | Full point ledger, focus logs, undo/correction with daily-cap protection, JSON/CSV export |
| Privacy | Third-party cloud accounts | **Local embedded PostgreSQL (PGlite) or self-hosted PostgreSQL** |

## How Parents and Kids Collaborate

1. **Plan in 2 minutes (Parent on phone)**: Add today's homework or paste a teacher's assignment list for batch splitting, and configure rewards.
2. **Start independently (Kid on iPad / tablet)**: Open Tomato Knight from the iPad Home Screen, pick a task, run the focus timer, and tap complete.
3. **Review transparently (Synced across devices)**: Points credit atomically, focus minutes can be evaluated into the Time Savings Bank, and reward/game-time requests are approved or declined by parents with full history.

## Standalone AI Agent Skill: Kids Time Management

You do **not** have to deploy the web app to benefit from this repository. The included **`skills/kids-time-management/SKILL.md`** follows the open [Agent Skills specification](https://agentskills.io) and works across Codex, Claude Code, Antigravity, Cursor, and other compatible agents.

Capabilities include:
- Age-appropriate daily study & routine planning (grades 1–6)
- Breaking vague homework into small, self-startable 10–20 minute blocks
- Balancing focus, rest, play, and screen time without over-scheduling
- Low-nagging communication scripts for parents
- Gentle habit-building plans & non-punitive reward systems (avoiding over-quantification)
- Procrastination diagnosis and weekly growth retrospectives

See full documentation: [skills/kids-time-management/SKILL.md](./skills/kids-time-management/SKILL.md)

## Using Tomato Knight on iPad and Mobile

- **Local trial on one computer**: Follow the Quick Start below and open `http://127.0.0.1:3000`.
- **Cross-device family use (Phone + iPad)**: After deploying with HTTPS:
  1. Parent signs in on mobile and generates a one-time, non-expiring pairing code in **Settings**.
  2. Child opens the same HTTPS URL in iPad Safari and enters the pairing code.
  3. Tap **Share → Add to Home Screen** on iPad Safari to install it as a full-screen PWA (optionally combine with iPad **Guided Access** during study sessions).

## AI-Assisted Setup (Copy & Paste)

Not comfortable with the terminal? Share this repository URL with your AI coding assistant (Antigravity, Codex, Claude Code, Cursor, etc.) and paste:

```text
Please help me set up this open-source project: https://github.com/qigangliang7-design/tomato-knight
Requirements:
1. First ask whether I want to run it locally for free on this computer, or deploy it to my own cloud server for phone + iPad cross-device use.
2. For local trial: clone the repo, verify Node.js 24, run npm ci && npm run build && npm start, and tell me the local URL and initial setup token in .data/setup-token.
3. For cloud deployment: follow deploy/部署步骤.md and compose.yaml step by step, generate strong random secrets for .env (never commit real secrets), and verify /api/health and HTTPS after startup.
```

## Quick Start (Free Local Run)

Requires **Node.js 24+**.

```bash
git clone https://github.com/qigangliang7-design/tomato-knight.git
cd tomato-knight
npm ci
npm run build
npm start
```

Open <http://127.0.0.1:3000>:
- Find your one-time setup token in `.data/setup-token` (keep it local and private) to create the first parent account (minimum 10-character password).
- Local data is stored persistently in `.data/postgres` (embedded PostgreSQL via PGlite). Do not delete `.data`.
- For frontend hot-reload development, run `npm run web` in a second terminal and set `APP_ORIGIN=http://127.0.0.1:5173` for the API server.

## Self-Hosted Docker Deployment

The repository ships with a `Dockerfile`, `compose.yaml` (PostgreSQL + Node.js app + Caddy automatic HTTPS + Restic encrypted offsite backup), and upgrade scripts under `deploy/`:

- `deploy/部署步骤.md`: Step-by-step cloud server, domain, HTTPS, and encrypted backup setup
- `deploy/家庭版1.1使用说明.md`: Multi-parent accounts, Time Savings Bank, weekly game-time cap, and upgrade guide
- `deploy/多家庭升级与备份恢复手册.md`: Multi-family upgrade and backup/restore handbook
- `deploy/本地管理员初始化.md`: Local platform admin initialization for multi-family mode

## Testing

```bash
npm run build
npm test
npm run test:e2e
```

Playwright end-to-end tests launch an isolated test server and temporary database without touching your local family data.

## Security & Privacy

- Same SQL schema and migrations for both local PGlite and production PostgreSQL (`DATABASE_URL` and `APP_ORIGIN` required in production).
- Same-origin custom header checks on state-changing requests, `HttpOnly` (and `Secure` in production HTTPS) session cookies, `scrypt` password hashing, and hashed device session tokens.
- Full JSON business export and CSV exports for tasks, points, and redemptions—zero vendor lock-in.

## FAQ

### 1. How does Tomato Knight help kids who procrastinate on homework?
Procrastination usually comes from tasks feeling too big and parents hovering. Splitting homework into 10–15 minute chunks and letting the child choose the order and start their own timer shifts ownership from "parent nagging" to "visible checklist + countdown."

### 2. Won't points make kids only study for rewards?
Over-rewarding can hurt intrinsic motivation. Tomato Knight includes a **daily point cap** (default 20 points), encourages non-material family rewards (choosing weekend activities, dinner menu, or family board games), and provides a Time Savings Bank so focus becomes a calm habit rather than a transaction. Pair it with the included `kids-time-management` Skill to design healthy, gradual reward tapering.

### 3. What if a child taps "Complete" by mistake?
Parents can undo accidental completions and refund points while preserving the original daily-cap slot to prevent gaming the limit. Every adjustment, redemption, and refund is recorded in the audit ledger.

### 4. What happens if the iPad goes offline during a focus session?
Timers recover accurately from their deadline timestamp. The child view caches state locally, queues offline completions for automatic sync on reconnect, and preserves local conflict copies if concurrent edits occur.

### 5. Is Tomato Knight completely free?
Yes—100% free and open source under the MIT License, with no ads, paywalls, or telemetry. Running locally costs nothing; cross-device self-hosting only requires your own server/VPS and domain.

## License

Released under the [MIT License](LICENSE).
