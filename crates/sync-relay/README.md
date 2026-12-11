# Repeaty Sync Relay (`repeaty-sync-relay`)

Repeaty 官方自托管零知识公网同步中继服务端（实现 Open Relay HTTP API v1 / 协议版本 2）。

Official self-hosted, zero-knowledge store-and-forward sync relay for Repeaty desktop E2EE sync (Open Relay HTTP API v1 / protocol 2).

> **说明 / Note**：当前尚未部署默认官方托管公网节点。如需多设备异地同步，请使用本目录提供的 Docker 镜像自建节点并配置 HTTPS 反向代理。

## 架构与零知识特性 / Architecture & Zero-Knowledge

- **端到端加密转发**：客户端在离开本机前完成 AES-256-GCM 加密，中继仅存储与转发不透明密文事件与 256 KiB 密文分块，无法读取任何卡片、笔记、评分历史、附件内容或附件文件名。
- **首次使用绑定（TOFU）**：每个同步组首次有效请求时，中继仅将 `SHA-256(X-Repeaty-Group-Auth)` 写入 SQLite（不保存明文认证令牌），后续请求均采用常量时间比较（`subtle::ConstantTimeEq`）校验。
- **持久化与原子落盘**：元数据与事件信封存储在 `<data_dir>/relay.sqlite3`（WAL + `synchronous=FULL` + `foreign_keys=ON`），附件分块密文通过临时文件 + 原子重命名落盘到 `<data_dir>/objects/<sha256(groupId)>/<objectKey>/<chunkIndex>.bin`。
- **无敏感日志**：服务端日志绝不打印访问令牌、`X-Repeaty-Group-Auth` 或密文内容。

## 快速开始（Docker Compose） / Quick Start

```bash
cd crates/sync-relay

# 1. 生成强随机访问令牌（可选，但私有节点强烈推荐）
openssl rand -base64 32

# 2. 编辑 docker-compose.yml，取消 REPEATY_RELAY_ACCESS_TOKEN 注释并填入令牌
# 3. 构建并启动中继容器
docker compose up -d --build

# 4. 查看健康状态
docker compose ps
```

### 使用纯 Docker 命令 / Standalone Docker

```bash
cd crates/sync-relay
docker build -t repeaty-sync-relay:0.28.0 .

docker run -d \
  --name repeaty-sync-relay \
  --restart unless-stopped \
  -p 127.0.0.1:8787:8787 \
  -v repeaty_relay_data:/data \
  -e REPEATY_RELAY_ACCESS_TOKEN="replace-with-strong-random-token" \
  repeaty-sync-relay:0.28.0
```

验证本机健康检查（如未设置访问令牌，去掉 `Authorization` 请求头即可）：

```bash
curl -sS \
  -H "X-Repeaty-Protocol: 2" \
  -H "Authorization: Bearer replace-with-strong-random-token" \
  http://127.0.0.1:8787/v1/health
# {"protocol":2,"status":"ok"}
```

## 环境变量配置 / Environment Variables

| 变量名                             | 默认值         | 说明                                                                                                                                                         |
| ---------------------------------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `REPEATY_RELAY_BIND`               | `0.0.0.0:8787` | 监听地址与端口                                                                                                                                               |
| `REPEATY_RELAY_DATA_DIR`           | `/data`        | 持久化数据目录（存放 `relay.sqlite3` 与 `objects/`）                                                                                                         |
| `REPEATY_RELAY_ACCESS_TOKEN`       | _(未设置)_     | 可选节点级访问令牌；启用后所有 `/v1/*` 接口（含 `/v1/health`）均强制校验 `Authorization: Bearer <token>`                                                     |
| `REPEATY_RELAY_ACCESS_TOKEN_FILE`  | _(未设置)_     | 从文件读取节点访问令牌（适合 Docker Secrets / Kubernetes Secret）；与 `REPEATY_RELAY_ACCESS_TOKEN` 互斥                                                      |
| `REPEATY_RELAY_CORS_ORIGINS`       | _(未设置)_     | 可选跨域浏览器来源白名单（逗号分隔的完整 `https://` 或回环 `http://` Origin，不支持 `*`）；当静态网页版与中继部署在不同域名时启用，同源挂载 `/v1/*` 无需设置 |
| `REPEATY_RELAY_MAX_GROUPS`         | `1000`         | 允许创建的同步组数量上限；超出后新组返回 `413`                                                                                                               |
| `REPEATY_RELAY_MAX_GROUP_BYTES`    | `1073741824`   | 单个同步组可占用的存储配额上限（默认 1 GiB）；超出返回 `413`                                                                                                 |
| `REPEATY_RELAY_MAX_BODY_BYTES`     | `16777216`     | 单次 HTTP 请求体上限（默认 16 MiB）；超出返回 `413`                                                                                                          |
| `REPEATY_RELAY_RATE_LIMIT_PER_MIN` | `600`          | 单组 / 健康检查每分钟固定窗口请求上限（`0` 表示关闭限流）；超出返回 `429` 及 `Retry-After`                                                                   |

## 配置 HTTPS 反向代理 / HTTPS Reverse Proxy

Repeaty 桌面客户端强制所有非回环地址使用 **`https://`** 并禁用自动重定向（仅本机调试允许 `http://127.0.0.1`、`http://localhost`、`http://[::1]`）。生产部署请务必在前端挂载 HTTPS 反向代理。

### Caddy（自动申请并续期 Let's Encrypt 证书）

```caddyfile
relay.example.com {
  reverse_proxy 127.0.0.1:8787
}
```

### Nginx

```nginx
server {
  listen 443 ssl http2;
  server_name relay.example.com;

  ssl_certificate     /etc/letsencrypt/live/relay.example.com/fullchain.pem;
  ssl_certificate_key /etc/letsencrypt/live/relay.example.com/privkey.pem;

  # 需与 REPEATY_RELAY_MAX_BODY_BYTES 匹配（默认 16 MiB）
  client_max_body_size 16m;

  location / {
    proxy_pass http://127.0.0.1:8787;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

完成后，在 Repeaty 桌面端「设置 → 连接 → 设备同步」填入 `https://relay.example.com`（以及可选的访问令牌），点击「测试中继连接」即可验证。

## 备份与恢复 `/data` / Backup & Restore

中继全部持久化状态位于 `/data`（包含 `relay.sqlite3`、SQLite WAL 文件以及 `objects/` 分块密文目录）。

### 备份（推荐先短暂停止容器以确保 SQLite WAL 与分块目录完全一致）

```bash
docker compose stop repeaty-sync-relay
docker run --rm \
  -v repeaty_relay_data:/data:ro \
  -v "$(pwd)":/backup \
  debian:bookworm-slim \
  tar -czf /backup/repeaty-relay-backup-$(date +%Y%m%d).tar.gz -C /data .
docker compose start repeaty-sync-relay
```

### 恢复

```bash
docker compose stop repeaty-sync-relay
docker run --rm \
  -v repeaty_relay_data:/data \
  -v "$(pwd)":/backup:ro \
  debian:bookworm-slim \
  sh -c 'rm -rf /data/* && tar -xzf /backup/repeaty-relay-backup-YYYYMMDD.tar.gz -C /data && chown -R 10001:10001 /data'
docker compose start repeaty-sync-relay
```

> **提示**：即便中继数据目录意外丢失，各设备本机学习库仍保有完整数据；重新建组或重新同步不会破坏本机学习库。

## 安全注意事项 / Security Notes

1. **私有节点务必启用访问令牌**：设置 `REPEATY_RELAY_ACCESS_TOKEN` 或 `REPEATY_RELAY_ACCESS_TOKEN_FILE`，防止陌生人占用服务器磁盘与组配额。
2. **仅对外暴露 HTTPS**：默认 `docker-compose.yml` 仅绑定 `127.0.0.1:8787`，请勿将明文 HTTP 端口直接暴露到公网。
3. **非 root 最小权限运行**：镜像以 UID/GID `10001`（`repeaty`）运行，配合 `read_only: true`、`cap_drop: [ALL]` 与 `no-new-privileges:true`。
4. **内置健康检查**：容器 `HEALTHCHECK` 调用二进制内置的 `--healthcheck` 探测命令，自动读取 `REPEATY_RELAY_BIND` 与令牌环境变量，无需在镜像内安装 `curl`/`wget`。
5. **不泄露密钥与密文**：中继不保存 `group_key` 或 `enc_key`，且绝不将认证头、访问令牌或密文写入日志。

## 本地编译与测试 / Local Build & Tests

```bash
cargo fmt --manifest-path crates/sync-relay/Cargo.toml --check
cargo clippy --manifest-path crates/sync-relay/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path crates/sync-relay/Cargo.toml --locked
```
