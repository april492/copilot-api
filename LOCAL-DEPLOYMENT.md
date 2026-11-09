# 本地部署与改造记录（新加坡出口）

本文记录本仓库在本机的部署方式、相关改造，以及仓库外的配置（Claude 桌面端、Azure）。
文中不含任何密钥；密钥只存在本机未入库的文件里。

## 1. 总体架构

```
Claude 桌面端 / Claude Code / 其他客户端
        │  http://127.0.0.1:4141   （仅本机回环可访问）
        ▼
┌──────────── Docker（compose 项目：copilot-api-sg）─────────────┐
│  copilot-api-sg-gateway   发布端口 127.0.0.1:4141；             │
│    iptables 出站白名单：仅允许 host.docker.internal:10910        │
│  copilot-api              共享上面容器的网络命名空间；           │
│    HTTP(S)_PROXY=http://host.docker.internal:10910              │
└────────────────────────────────────────────────────────────────┘
        │
        ▼
Clash Verge（mihomo）SG-Local 入口 127.0.0.1:10910
        │  强制使用 Singapore-Static（新加坡住宅 IP，前置 SG-Transit）
        ▼
GitHub / Copilot API（api.business.githubcopilot.com 等）
```

要点：

- 所有上游请求（Copilot 模型调用、GitHub API、企业账单 API）都只能经过 Clash 的 `10910` 走新加坡出口。
- Clash 或新加坡节点不可用时，请求直接失败，不会回退直连。
- 容器里不经代理的出网连接被 iptables 拒绝；出口已验证为 `loc=SG / colo=SIN`。
- 代理链路的详细说明见本机文件 `/private/tmp/singapore-proxy-claude-handoff-20261103.md`（不在仓库内）。

## 2. 仓库与 Git

| 项目 | 内容 |
| --- | --- |
| 仓库 | 私有仓库 `april492/copilot-api`（remote `origin`），分支 `main` |
| 其他 remote | `upstream` = QLHazyCoder/copilot-api；`pennz1` = 旧 origin，已失效 |
| 本地路径 | `/Users/penn/Developer/copilot-to-api` |
| 不入库的文件 | `.env.sg`（企业账单 token）；`bun.lock` 的本地镜像源改动 |

原功能分支 `codex/anthropic-server-tools` 已快进合并进 `main` 并删除，现在只保留 `main`。

## 3. Docker 部署

文件：[`docker-compose.sg.yml`](docker-compose.sg.yml)

```bash
docker compose -f docker-compose.sg.yml up -d --build   # 构建并启动 / 重新部署
docker compose -f docker-compose.sg.yml ps              # 查看状态
docker logs -f copilot-api                              # 网关日志
docker compose -f docker-compose.sg.yml down            # 停止（数据卷保留）
```

| 容器 | 镜像 | 作用 |
| --- | --- | --- |
| `copilot-api` | `copilot-api:local`（本仓库 Dockerfile） | 网关本体：把 Copilot 封装成 OpenAI / Anthropic 兼容 API，并提供 `/admin` 管理后台 |
| `copilot-api-sg-gateway` | `copilot-api-sg-gateway:local`（alpine + iptables） | 发布 `127.0.0.1:4141` 端口，并持有出站防火墙，只允许连接宿主机 `10910` |

- 数据卷 `copilot-data` 挂载到 `/data`，存放账号、配置和 token；重建容器不会丢失。
- `.env.sg` 通过 `env_file` 注入，可选：提供 `GITHUB_ENTERPRISE_BILLING_TOKENS`，格式为 JSON `{"<GitHub login>": "<PAT>"}`，用于读取 EMU 企业账单和用量。权限为 600，已加入 `.gitignore` 和 `.dockerignore`。
- 单独重启 `sg-gateway` 后，`copilot-api` 必须跟着重启（两者共享网络命名空间）。用 `up -d` 会自动处理。

### 为什么不用 socat 中转（2026-11-04 故障）

最早的方案是 `copilot-api`（内部网络）→ `sg-gateway` 里的 socat → `host.docker.internal:10910`。

结果 Claude Code 的请求经常出现 `Request failed · Retrying`，网关日志里是 `ECONNRESET`。排查结论：

- 在 Docker Desktop 上，"容器 → 另一个容器 → host.docker.internal" 这条路径上，**超过约 200 KB 的上传会被重置**。换成 socat 还是 Bun 写的转发都一样。
- Claude Code 每轮请求都带完整的系统提示词和工具定义，经常超过这个大小。

现在的方案是共享网络命名空间并直连宿主机代理，同时用 iptables 保证不会绕过代理。验证结果：150 / 300 / 600 KB 的请求全部返回 200。

## 4. 访问入口

| 用途 | 地址 |
| --- | --- |
| 管理后台 | http://127.0.0.1:4141/admin （登录页 `/admin/login`） |
| 账号 / 模型 / 用量 | `/admin/accounts`、`/admin/models`、`/admin/usage` |
| Anthropic 兼容 API | `POST http://127.0.0.1:4141/v1/messages` |
| OpenAI 兼容 API | `http://127.0.0.1:4141/v1/chat/completions`、`/v1/responses`、`/v1/models` |

- 管理后台密码沿用上游默认值，哈希见 `src/lib/config.ts` 中的 `DEFAULT_ADMIN_SECRET_HASH`。建议改掉。
- 网关目前没有启用 API Key 校验，安全只依赖端口只绑定在 `127.0.0.1`。
- 每个模型都有 `-1m` 别名（例如 `claude-opus-5.5-1m`），表示同一个上游模型、放宽上下文上限。见 `src/lib/model-context-tiers.ts`。

## 5. 代码改造（本轮提交）

| 提交 | 内容 |
| --- | --- |
| `1a0ce57` | 新增 `docker-compose.sg.yml`：新加坡出口的本地部署 |
| `a33523e` | 通过不入库的 `.env.sg` 加载企业账单 token |
| `bf9b4d8` | 修复 `/admin/models`、`/admin/usage` 报错（见下方说明） |
| `cefd8d5` | 用量页重做：以"实际可用 AI Credits"为核心，新增 `GET /admin/api/credits` |
| `1435f95` | 企业成员用量面板，新增 `GET /admin/api/enterprise-usage`；企业账单接口改为容错调用 |
| `1ac119a` | 成员表视觉优化：状态徽章、按模型厂商配色、主要消耗者高亮 |
| `3428006` | 去掉 socat 中转，改为共享网络命名空间加 iptables 出站白名单 |

**`bf9b4d8` 修复说明**：启动时获取 Copilot token 若偶发失败，运行时上下文会被清空且不再重试。现在会自愈。`/api/models` 改用当前上下文刷新；`/api/usage-summary` 会回退使用当前账号的 GitHub token。

**`cefd8d5` 中的 AI Credits 计算**：

- 同时考虑三层限制：账号自身额度、企业额度池、企业预算。
- 显示时取"最先触顶"的那一层（`limitedBy`），并标注受限来源。

**`1435f95` 中的企业成员用量面板**：

- 席位列表来自 `/enterprises/{e}/copilot/billing/seats`。
- 每个成员的 AI Credits 来自 `/enterprises/{e}/settings/billing/ai_credit/usage?user=` 等接口。
- 企业汇总数据比按成员查询的数据更新慢，所以自动取较新的一份（`pickFresherModels`）。
- 用量显示"未知"的根因：以前任何错误（超时、5xx）都被当成"无权限"并缓存 60 秒。现在区分错误类型，并在出错时使用上一次的数据兜底。
- 当前企业：`division-comms`（EMU，10 个 business 席位）。"GH-Copilot-Users" 是给成员分配席位的 GitHub 团队（`assigning_team`）。

相关文件：

- `src/services/github/enterprise-api.ts`
- `src/services/github/get-enterprise-credit-usage.ts`
- `src/services/github/get-enterprise-member-usage.ts`
- `src/lib/credit-overview.ts`
- `web/admin/src/pages/UsagePage.vue`
- `web/admin/src/components/EnterpriseUsagePanel.vue`

校验命令：

```bash
bun run typecheck
bun test tests
bun run test:admin-web
```

## 6. 仓库外的本机配置

### 6.1 Claude 桌面端接入网关（第三方推理模式）

Claude 桌面端在第三方模式下使用独立的数据目录，订阅模式的数据不受影响。目录：
`~/Library/Application Support/Claude-3p/`

| 文件 | 内容 |
| --- | --- |
| `claude_desktop_config.json` | `"deploymentMode": "3p"`，启动时直接进入网关模式 |
| `configLibrary/_meta.json` | 指向当前生效的配置 `appliedId` |
| `configLibrary/<uuid>.json` | 网关配置（见下） |

网关配置内容：

- `inferenceProvider: "gateway"`
- `inferenceGatewayBaseUrl: "http://127.0.0.1:4141"`
- `inferenceGatewayApiKey`：占位值，网关不校验；App 首次启动时已把它移入钥匙串。
- `inferenceModels`，排在第一个的是默认模型：
  - `claude-opus-5.5-1m`（默认）
  - `claude-sonnet-5.5-1m`
  - `claude-sonnet-5`：Auto mode 固定请求这个模型，所以必须列出。
  - `claude-haiku-5.5`
- `defaultModelEffort: "high"`；`disableNonessentialTelemetry: true`。
- `managedMcpServers`：三个免登录的远程 MCP：
  - Microsoft Learn：`https://learn.microsoft.com/api/mcp`
  - Claude Docs：`https://platform.claude.com/docs/mcp`
  - Claude Code Docs：`https://code.claude.com/docs/mcp`

使用说明：

- **网关模式请用普通的「Claude」启动**。`~/Applications/Claude (10910).app` 是给订阅模式用的启动器，会把整个 App（包括回环地址）都塞进 10910 代理，可能导致连不上 `127.0.0.1:4141`。
- 网关模式下看不到 claude.ai 账号里的连接器、技能和插件（例如 Gmail）。这些依赖 Anthropic 账号，属于正常现象。
- 切回订阅模式：在登录页选择 Anthropic 账号登录，或把 `deploymentMode` 改成 `"1p"`；然后用「Claude (10910)」启动。
- 改完配置需要完全退出 App 再打开。日志在 `~/Library/Logs/Claude-3p/main.log`，搜索 `[custom-3p]`。

### 6.2 Azure 云端实例（已暂停）

| 资源 | 资源组 / 区域 | 状态 |
| --- | --- | --- |
| Container App `copilot-api-jpw` | `AOAI-Penn` / japanwest | 2026-11-04 已手动 **Stop**（未删除） |
| Container App `copilot-api-eastus` | `rg-copilot-api-eastus` / eastus | 之前就是 Stopped |

恢复运行（当前版本的 az CLI 没有 `containerapp start` 子命令，所以直接调用 REST 接口）：

```bash
SUB=$(az account show --query id -o tsv)
az rest --method post --url "https://management.azure.com/subscriptions/$SUB/resourceGroups/AOAI-Penn/providers/Microsoft.App/containerApps/copilot-api-jpw/start?api-version=2024-03-01"
```

## 7. 常见问题排查

| 现象 | 检查 |
| --- | --- |
| Claude 显示 `Request failed · Retrying` | `docker logs copilot-api` 中查找 `ECONNRESET` 或 5xx；确认 Clash 已运行且 10910 可用 |
| 后台用量显示"未知" | `.env.sg` 中的 token 是否有效；查看 `/admin/api/credits` 的 `limitedBy` 和错误信息 |
| 怀疑出口不是新加坡 | `docker exec copilot-api bun -e 'console.log(await (await fetch("https://speed.cloudflare.com/cdn-cgi/trace")).text())'`，应看到 `loc=SG` |
| 确认直连被拦截 | `docker exec copilot-api wget -Y off -T 5 -q -O- https://speed.cloudflare.com/cdn-cgi/trace`，应失败 |
