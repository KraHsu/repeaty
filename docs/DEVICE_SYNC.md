# 公网中继端到端加密同步

桌面版与静态网页版均在「设置 → 工作目录 → 设备同步」（保留 `connections.sync` 深链别名）提供基于公网中继（Store-and-Forward）的端到端加密（E2EE）学习库同步。多台设备各自保存独立的工作目录或浏览器学习库，无需同时在线或处于同一局域网；同步只交换加密后的领域事件与分块附件，不复制正在使用的 SQLite 文件，也不依赖账号系统。

> **说明**：当前尚未部署默认官方公网中继节点。使用前请填写自建或可信的 HTTPS 公网中继地址（本机调试仅允许 `http://localhost`、`http://127.0.0.1` 或 `http://[::1]`）。若静态网页版与自建中继部署在不同域名，请在中继侧通过 `REPEATY_RELAY_CORS_ORIGINS` 显式放行网页来源；若与 `/v1/*` 同源反向代理部署则无需额外 CORS 配置。浏览器只读本地工作目录试用模式不支持设备同步，不会向原目录写入任何数据。

## 零知识安全模型与加密设计

同步内容在离开本机前使用 **AES-256-GCM** 端到端加密，公网中继节点仅负责存储与转发密文信封，无法读取任何学习正文、卡片、评分、附件内容或附件元数据（文件名、MIME、内容哈希）。

- **同步组主密钥（`group_key`）**：创建同步组时由系统 CSPRNG 生成 32 字节随机密钥；桌面端保存在设备本机应用数据目录（`device-sync/device-sync.sqlite3`，目录权限 `0700`、文件权限 `0600` / Windows 仅当前用户 ACL，`PRAGMA journal_mode=DELETE` 与 `secure_delete=ON`），不随学习库目录复制；浏览器网页版保存在当前站点 IndexedDB 存储中（清理浏览器站点数据会移除本机凭据，建议保留桌面端主库并定期同步）。
- **域分离密钥派生（SHA-256）**：
  - 中继组认证令牌：`auth_token = hex(SHA-256("repeaty-relay-auth/v1\0" || group_key || "\0" || group_id))`
  - 端到端加密密钥：`enc_key = SHA-256("repeaty-relay-enc/v1\0" || group_key || "\0" || group_id)`（绝不发送给中继）
  - 不透明对象键：`object_key = hex(SHA-256("repeaty-relay-obj/v1\0" || enc_key || "\0" || kind || "\0" || id || "\0" || hash))`
- **认证加密与 AAD 绑定（AES-256-GCM，确定性 SIV 风格 96-bit Nonce）**：
  - 事件与对象元数据按 RFC 8785（JCS）规范序列化为标准 JSON 后再加密；每次加密使用域分离确定性 Nonce `SHA-256("repeaty-sync-nonce/v1\0" || enc_key || "\0" || aad || "\0" || SHA-256(plaintext))[0..12]`，确保相同内容重试时产生完全一致的密文（避免假性分叉/equivocation 误报），不同明文在相同 AAD 下不会复用 Nonce。
  - 事件密文 AAD：`repeaty-sync-event/v1\0{groupId}\0{deviceId}\0{sequence}`；解密后同时校验明文中的 `groupId`、`deviceId` 与 `sequence` 与外层信封一致，防止跨组、跨设备或重放替换。
  - 对象元数据 AAD：`repeaty-sync-obj-meta/v1\0{groupId}\0{objectKey}`；加密对象 `{ kind, id, mime, hash, size }`。
  - 对象分块 AAD：`repeaty-sync-obj-chunk/v1\0{groupId}\0{objectKey}\0{offset}`；每个 256 KiB 分块独立加密，客户端上传前与下载后均校验明文 SHA-256。
- **传输层约束**：远程中继强制要求 `https://`，禁用 HTTP 自动重定向，拒绝 URL 中的用户名、密码、查询参数和片段。可选的 `accessToken` 仅通过 `Authorization: Bearer <token>` 发送给中继用于节点级访问控制。

## 组网、邀请与异步交换

1. 在第一台设备打开学习库，填写 HTTPS 公网中继地址（如中继启用鉴权则一并填写可选访问令牌），点击「保存中继配置」并可点击「测试中继连接」验证协议兼容性。
2. 点击「创建同步组」生成同步组标识与本机 32 字节 `group_key`。
3. 点击「生成同步邀请」获取 v2 邀请 JSON：
   ```json
   {
     "version": 2,
     "groupId": "<uuid>",
     "relayUrl": "https://relay.example.com",
     "groupKey": "<base64url-32-bytes>",
     "accessToken": "<optional-bearer-token>"
   }
   ```
   邀请默认隐藏，需主动显示或复制，并仅通过可信方式交给自己的其他设备。
4. 在另一台设备打开目标工作目录，粘贴邀请并点击「加入同步组」。无需第一台设备同时在线，加入时即导入中继地址与加密密钥。
5. 任一设备点击「立即同步」后，按以下顺序与中继异步交换：
   - 查询中继接收进度并推送本机增量加密事件；
   - 推送本机新增或未传完的加密附件分块；
   - 拉取中继上的远端加密事件，在本机解密并写入事件暂存；
   - 拉取中继上已完整的加密附件分块，在本机解密校验并登记对象库。
6. 交换结束后自动核对收到的更新：
   - **无冲突更新**：默认开启「无冲突时自动合入」——当前处于空闲状态时自动核对修订号与事件进度并合入学习库；若正在复习、阅读或编辑，则安全挂起等待当前活动结束后再重新核对并合入（也可在设置中关闭该开关，改为每次手动确认合入）。
   - **真实冲突或结构冲突**：始终不自动合入，保留在待处理列表由用户逐项选择版本并显式确认合入。有冲突解决结果时再次同步即可传播解决事件。

已加入同步组的学习库不能直接加入另一个组，需先「退出同步组」。退出会停止同步并删除本机保存的该组 `group_key`、中继地址与访问令牌；学习内容、插件数据以及归档的旧同步日志均保留。

## 接收与合入

同步交换只写入事件暂存和对象暂存。复习、阅读和编辑中的内容不会被远端拉取直接替换。合入（无论是空闲时的无冲突自动合入，还是用户显式确认合入）均要求当前学习库没有进行中的学习或编辑操作，并在提交前再次核对预览时的库修订号、同步组与事件进度；若预览期间学习库发生变化，系统会保留仍然有效的冲突选择并重新核对，不再静默清空已做出的选择。

合入复用原有学习库保存事务：卡片、调度、历史、退役记录、插件数据和已应用的事件进度一起提交；失败时不提前推进已应用进度。工作目录中已被外部编辑的 Markdown 和附件仍受原有覆盖检查保护。

同步合入建立本地撤销边界，之前尚未执行的撤销/重做不能跨越同步改写其他设备已修改的内容；已记录在同步日志中的撤销仍按原事件传播。

新设备在空白目录初始化后加入已有同步组时，若客户端与本地存储引擎双重确认该库仅包含未修改、未复习的默认入门卡组（不含任何自定义笔记、材料、评分或自定义学习设置），默认在建立同步基线前清空该默认入门卡组及其未使用的默认设置/活跃记录（且不产生退役记录），从而避免每增加一台设备就多出一份重复的入门卡组。若用户已修改或复习过任何内容，则原样保留并正常参与合并。

## 冲突与历史

每个修改事务都有独立身份和因果向量。重复传输不产生重复评分；乱序到达的事件等待前序事件。相同 `(deviceId, sequence)` 携带不同内容（分叉/equivocation）会被中继与客户端拒绝。

不同字段的独立编辑可自动合并；同一字段的不同修改、删除与编辑冲突，需要明确选择本机或远端内容。选择产生新的因果解决事件，不用设备时钟决定谁覆盖谁。

两台设备离线复习同一张卡时，双方独立的评分历史均保留，后续调度由用户在实际产生的两个调度分支中选择。系统不会根据缺失的历史 FSRS 参数重新编造一次评分回放。删除或退役与远端学习并发时，历史保留在退役记录中；无法满足题型、变体或引用约束的结构合并会阻止提交，不会丢弃历史强行通过。

## 附件与插件

附件按固定 `262144` 字节（256 KiB）分块加密传输，每块和完整对象均在本机核对明文 SHA-256。传输中断后，中继与本机均保留已验证分块，重试仅补传缺失分块。完整对象验证通过后才登记到本地对象库，且仅在合入执行时（无冲突自动合入或用户显式确认合入）才发布到工作目录的 `assets/`。未完成对象不会被其他设备拉取或引用。

同步包含笔记和材料数据、版本引用、完整评分与代码历史、插件题目数据，以及公开 SDK 存储的插件配置和 JSON 数据。未知或未安装插件的内容仍保留。

接收端根据已接受的笔记领域内容生成可编辑 Markdown。笔记中不属于宿主模型的自定义 YAML 字段、注释和原始排版模板不会自动映射到新设备；已有本机模板继续由原有编辑器保留，整体文件保真请使用完整备份或工作目录复制。

插件代码包、插件私有文件目录、本机登录凭据、来源目录授权和代码信任不通过此同步通道传播。需要的插件在每台设备上独立安装并授权；同步不会自动执行另一台设备的代码。

## 设备边界与诊断

暂停同步会阻止所有中继交换与邀请生成；每个请求均校验当前工作目录作用域，切换或关闭学习库会立即取消进行中的网络请求并停用旧会话。浏览器只读工作目录不会连接中继，也不会写入原目录。

「查看同步诊断」仅输出协议版本、同步模式、启停/暂停状态、是否已配置中继/令牌以及脱敏后的错误分类，绝不输出中继地址、`group_key`、`accessToken`、邀请内容或学习正文。

## 文件格式与限制

首次建立同步组时，同一事务将工作目录的 SQLite `user_version` 提升为 18；旧客户端会拒绝写入。`workspace.json` 标记仍为 3，学习库 payload 和 JSON 备份仍为 19。只读网页可读取结构 18 的学习数据，忽略设备同步日志。

完整备份保留库内日志；恢复出的新工作目录具有新的库身份，生成新的本机事件写入者，避免与原库重用事件序号。

单次预览最多处理 10 万条事务、10 万项记录变更和 64 MiB 事件内容；超出限制会明确停止预览并保留已接收日志。本地基线与提交事件按 4 MiB 明文目标分片、单条事件上限 10 MiB 明文、`journal/list` 批次上限 8 MiB 明文、中继 `pull` 单次响应密文预算 12 MiB（至少返回 1 条事件，客户端遇 `sync-message-limit` 自动减半重试）。附件独立分块传输，沿用现有图片/音频和文档大小上限。

## 自建官方公网中继（Docker）

当前尚未运营默认官方托管公网中继节点。仓库已在 `crates/sync-relay/` 提供官方开源、零知识、支持 Docker 部署的自托管中继服务端（`repeaty-sync-relay`），完整实现下方的 Open Relay HTTP API v1（协议版本 2），内置 SQLite WAL + 磁盘原子分块存储、TOFU 组鉴权哈希校验、可选 Bearer 访问令牌、配额与限流保护。

部署、环境变量、HTTPS 反向代理（Caddy / Nginx）以及 `/data` 备份恢复说明请参阅 [crates/sync-relay/README.md](../crates/sync-relay/README.md)。

---

## Open Relay HTTP API v1（协议版本 2）

任何实现以下 9 个 HTTP JSON 接口的无状态/存储转发服务均可作为 Repeaty 公网中继节点使用。

### 通用请求头

| 请求头                 | 必填范围                   | 说明                                                                                                        |
| ---------------------- | -------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `X-Repeaty-Protocol`   | 全部接口                   | 固定为 `2`                                                                                                  |
| `X-Repeaty-Group-Auth` | `/v1/groups/{groupId}/*`   | 客户端派生的 64 位小写 hex `auth_token`；中继应按组首次写入绑定（TOFU）或预配置校验，不匹配返回 `401`/`403` |
| `X-Repeaty-Device-Id`  | `/v1/groups/{groupId}/*`   | 发起请求的本机设备标识                                                                                      |
| `Authorization`        | 可选（节点开启鉴权时必填） | `Bearer <accessToken>`                                                                                      |

### 错误状态码约定

| HTTP 状态码   | 客户端映射错误码             | 含义                                                                |
| ------------- | ---------------------------- | ------------------------------------------------------------------- |
| `401` / `403` | `sync-authentication-failed` | 访问令牌或 `X-Repeaty-Group-Auth` 校验失败                          |
| `409`         | `sync-equivocation`          | 同一 `(groupId, deviceId, sequence)` 收到与已存密文不一致的重复提交 |
| `413`         | `sync-message-limit`         | 请求体超出中继体积限制                                              |
| `429`         | `sync-rate-limited`          | 触发频率限制                                                        |
| `400` / `422` | `sync-invalid-message`       | 请求参数或 JSON 格式无效                                            |
| `404` / `5xx` | `sync-relay-unavailable`     | 路由不存在或中继服务不可用                                          |

### 端点列表

#### 1. 健康与协议检查

`GET /v1/health`

响应 `200 OK`：

```json
{
  "protocol": 2,
  "status": "ok"
}
```

#### 2. 查询同步组接收进度

`GET /v1/groups/{groupId}/status`

响应 `200 OK`：

```json
{
  "protocol": 2,
  "groupId": "group-uuid",
  "receivedClock": {
    "device-a": 12,
    "device-b": 7
  }
}
```

`receivedClock` 表示中继已连续收到的各设备最大 `sequence`。

#### 3. 推送加密事件批次

`POST /v1/groups/{groupId}/events`

请求体：

```json
{
  "events": [
    {
      "deviceId": "device-a",
      "sequence": 13,
      "nonce": "<base64-12-bytes>",
      "ciphertext": "<base64-aes-256-gcm>"
    }
  ]
}
```

语义：幂等写入；同一 `(deviceId, sequence)` 若 `nonce` 与 `ciphertext` 完全相同则视为重复投递成功，若不一致必须拒绝并返回 `409 Conflict`。

响应 `200 OK`：

```json
{
  "receivedClock": {
    "device-a": 13,
    "device-b": 7
  }
}
```

#### 4. 拉取加密事件批次

`POST /v1/groups/{groupId}/events/pull`

请求体：

```json
{
  "clock": {
    "device-a": 10,
    "device-b": 7
  },
  "limit": 128
}
```

语义：返回所有满足 `sequence > clock[deviceId]`（缺失视为 `0`）的事件信封，按 `(deviceId, sequence)` 递增排序，最多返回 `limit` 条。

响应 `200 OK`：

```json
{
  "events": [
    {
      "deviceId": "device-a",
      "sequence": 11,
      "nonce": "<base64-12-bytes>",
      "ciphertext": "<base64-aes-256-gcm>"
    }
  ]
}
```

#### 5. 列出同步组对象目录

`GET /v1/groups/{groupId}/objects`

响应 `200 OK`：

```json
{
  "chunkSize": 262144,
  "objects": [
    {
      "objectKey": "<64-hex>",
      "metaNonce": "<base64-12-bytes>",
      "metaCiphertext": "<base64-aes-256-gcm>",
      "complete": true
    }
  ]
}
```

#### 6. 初始化或查询对象上传进度

`POST /v1/groups/{groupId}/objects/{objectKey}/init`

请求体：

```json
{
  "metaNonce": "<base64-12-bytes>",
  "metaCiphertext": "<base64-aes-256-gcm>",
  "chunkSize": 262144
}
```

响应 `200 OK`：

```json
{
  "complete": false,
  "received": [0, 2],
  "chunkSize": 262144
}
```

`received` 为已接收的分块索引数组（`offset / 262144`），用于断点续传。

#### 7. 上传单个加密对象分块

`PUT /v1/groups/{groupId}/objects/{objectKey}/chunks/{offset}`

请求体：

```json
{
  "offset": 0,
  "nonce": "<base64-12-bytes>",
  "ciphertext": "<base64-aes-256-gcm>"
}
```

响应 `200 OK`：

```json
{
  "complete": false,
  "received": [0, 1, 2],
  "chunkSize": 262144
}
```

#### 8. 下载单个加密对象分块

`GET /v1/groups/{groupId}/objects/{objectKey}/chunks/{offset}`

响应 `200 OK`：

```json
{
  "offset": 0,
  "nonce": "<base64-12-bytes>",
  "ciphertext": "<base64-aes-256-gcm>"
}
```

#### 9. 确认对象上传完成

`POST /v1/groups/{groupId}/objects/{objectKey}/finish`

请求体：

```json
{
  "chunkCount": 3
}
```

语义：校验 `0..chunkCount-1` 全部已收齐（空对象 `chunkCount === 0` 时无需分块），将对象标记为 `complete: true`。

响应 `200 OK`：

```json
{
  "complete": true
}
```
