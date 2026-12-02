# 运维脚本说明（多家庭版）

以下脚本仅由服务器管理员在受控终端中执行。不要将任何密码写入命令参数、聊天记录或脚本文件。

## 1. 初始化首个平台管理员

首次启用多家庭管理后台（`/admin`）前，在容器中交互式创建首个平台管理员（密码隐藏输入，已有管理员时拒绝覆盖）：

```bash
sudo docker compose -p little-growth exec -it app node --import tsx scripts/init-platform-admin.ts
```

Mac 本地联调（需先停止本地 API 服务，避免同时打开同一嵌入式数据库）：

```bash
npm run admin:init:local
```

## 2. 家长密码应急恢复

日常找回密码请优先通过 `/admin` 平台管理后台生成 30 分钟单次重置链接。仅在无法使用后台的应急情况下，由服务器管理员通过标准输入重置指定家长账号（必须通过 `PARENT_USERNAME` 明确指定目标账号）：

```bash
read -r -s -p '新密码（10～128位）: ' GROWTH_NEW_PASSWORD
printf '\n'
printf '%s' "$GROWTH_NEW_PASSWORD" | sudo docker compose -p little-growth exec -T -e PARENT_USERNAME='目标家长账号' app node --import tsx scripts/reset-password.ts
unset GROWTH_NEW_PASSWORD
```

该操作仅修改目标未停用家庭主家长账号的密码，并撤销该账号的旧家长登录及未使用的密码重置链接；不影响该家庭儿童设备配对或其他家庭的登录状态，同时在 `platform_audit` 记录“完成密码重置”（不记录密码）。
