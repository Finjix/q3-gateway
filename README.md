# Q3 Gateway

供同一企业成员使用的 Claude Code 和 Claude Desktop 内网中转平台。一个 Windows 进程同时提供中文控制台、Anthropic Messages 代理和用量统计。

## 使用者

1. 在公司网络中打开飞书工作台的「AI 小薯」或直接访问网页地址 `http://10.9.168.64:11451`。点击「飞书登录」，在飞书官方页面核对验证码并确认授权。弹窗被拦截时点击「打开飞书」。授权完成后回到原网页，首次使用需联系薯薯或蛋堡获取邀请码。同一飞书账号跨设备只需验证一次。
2. 进入「我的密钥」，按设备分别创建 API Key，立即保存完整密钥。关闭弹窗后只保留摘要与首尾提示，遗失时应撤销并重新创建。
3. 在「我的密钥」、创建成功弹窗或「接入指南」选择客户端。两个客户端共用同一个 HTTPS 地址，默认选中 Claude Desktop，复制其 Gateway base URL（例如 `https://10.9.168.64:11451`），首次使用这两个客户端前请按下方步骤核对并安装根证书。无需在飞书中安装证书。
4. 使用命令行时切换至「Claude Code」，复制 ANTHROPIC_BASE_URL 和配置。将以下配置合并进用户目录的 `.claude/settings.json`，保留原有设置。把示例地址改成实际网关地址，替换密钥占位符。不要在地址后添加 `/v1`。

```json
{
  "env": {
    "ANTHROPIC_BASE_URL": "https://10.9.168.64:11451",
    "ANTHROPIC_AUTH_TOKEN": "替换为自己的 Q3 Key"
  }
}
```

也可以在当前 PowerShell 窗口临时使用，或从「接入指南」复制对应系统的命令。

```powershell
$env:ANTHROPIC_BASE_URL = "https://10.9.168.64:11451"
$env:ANTHROPIC_AUTH_TOKEN = "替换为自己的 Q3 Key"
claude
```

```sh
export ANTHROPIC_BASE_URL="https://10.9.168.64:11451"
export ANTHROPIC_AUTH_TOKEN="替换为自己的 Q3 Key"
claude
```

使用 `/status` 核对连接，`/model` 查看可用模型。避免混用其他 API Key、登录凭证和第三方云提供商配置。终端可能保存命令历史，建议使用仅自己可读的用户配置文件。

如果 Claude Code 无法识别系统根证书，可按[官方网络说明](https://code.claude.com/docs/en/network-config)将 `NODE_EXTRA_CA_CERTS` 指向已核对的 PEM 根证书文件，重启终端后再运行 `claude`。Windows 可用 `certutil -encode Q3-Gateway-CA.cer Q3-Gateway-CA.pem` 转换格式。切勿关闭证书校验。

在「使用明细」点击请求时间可以看每笔用量、实际返回的模型和计费组成。客户端重试、工具调用和后台任务可能会产生额外请求。

## 安装根证书和配置 Claude Desktop（Windows）

飞书和浏览器使用 `http://10.9.168.64:11451`，Claude Desktop 和 Claude Code 共用 `https://10.9.168.64:11451`。同一端口按协议分流，无需本机转发。原有根证书、个人密钥、邀请码验证状态和用量记录继续有效。旧客户端配置只需更换地址。

1. 登录网关后在「接入指南 → Claude Desktop」下载 `Q3-Gateway-CA.cer`，或从管理员处取得。通过可信渠道向管理员核对启动窗口里的 SHA-256 指纹。在文件所在目录运行 `Get-FileHash .\Q3-Gateway-CA.cer -Algorithm SHA256`，比较时忽略冒号。
2. 每台电脑首次使用时双击证书，点「安装证书」，选择「本地计算机」，允许管理员授权。选择「将所有的证书都放入下列存储」，浏览并选中「受信任的根证书颁发机构」，确认安装。该信任对整台电脑生效，请只安装核对过的证书。详见 [Claude Desktop 对私有 CA 的要求](https://claude.com/docs/third-party/claude-desktop/network-proxy)。
3. 从系统托盘完全退出 Claude 并重新打开。进入第三方推理设置，选择 Gateway，使用 Static API key。Gateway base URL 填「接入指南」显示的 HTTPS 地址，例如 `https://10.9.168.64:11451`，不加 `/v1`。Gateway API key 填在「我的密钥」中创建的个人 Q3 Key，认证方式选 Bearer。点击 Test connection，成功后应用并重启。参见 [Claude Desktop 网关配置](https://claude.com/docs/third-party/claude-desktop/gateway)。

安装证书后可以在浏览器打开 `https://10.9.168.64:11451/health` 检查连接。若连接超时，检查当前内网 IP 和 HTTPS 端口的入站策略。若提示证书错误，请检查证书存储位置、指纹和系统时钟。停止使用时，管理员可在 `certlm.msc` 的「受信任的根证书颁发机构 → 证书」中按证书名称和指纹核实并移除对应的 Q3 Gateway LAN CA。

## 运行网关

安装 Node.js 22.19+ 和 npm。已配置的电脑双击 [start.cmd](start.cmd)，控制台分开列出 HTTP 网页入口和 HTTPS API Base URL。首次启动需要联网下载依赖，每次启动都会构建前后端。在启动窗口按 Ctrl+C 可停止服务。每个目录只启动一个实例。

迁移到新电脑时，复制 [.env.example](.env.example) 为 `.env` 后填写下表。该文件只放在网关服务端。将其与 `data` 的读取、写入权限限制给运行账号和系统，勿将密钥写入源码、示例或日志。

| 变量 | 含义 |
| --- | --- |
| HOST | 留空时自动选择允许网段内的本机 IPv4，优先以太网。也可指定固定网卡地址 |
| PORT | 网页和模型 API 共用的端口，默认 11451，范围 1 至 65535。旧配置 HTTPS_PORT 已停用 |
| ALLOW_CIDR | 允许访问的客户端 IPv4 网段，默认 10.0.0.0/8，多个用逗号分隔，需包括服务端 IP |
| FEISHU_APP_ID、FEISHU_APP_SECRET | 企业自建应用的凭证 |
| FEISHU_TENANT | 企业的 tenant_key |
| INITIAL_ADMIN_OPEN_ID | 初始管理员在当前应用下的 open_id，首次创建该账号时生效 |

全新安装时，由指定的初始管理员用飞书登录并设置邀请码，再到「管理后台 → 网关设置」填写上游 Key。其他成员在邀请码设置完成前无法进入网关。

旧版升级时，首次启动会从原配置导入 `UPSTREAM_KEY` 和 `INVITE_CODE`。确认两项均已配置后即可从 `.env` 删除这两行。后续启动只使用数据库中保存的设置。

验证记录随数据库持久保存。未经验证的账号不能访问业务接口或使用密钥。每个账号每分钟最多尝试五次。更换主机 IP 或端口后，需同步更新飞书网页应用的桌面端和移动端主页，发布新版本。

本机使用「AI 小薯」应用，初始管理员为钟丰骏。应用凭证和企业配置独立保存在网关的本机配置中。无需启动 lark-agent。平台使用设备授权，登录时调用飞书的用户信息接口，仅在内存中临时使用飞书访问令牌，不持久化飞书凭证或请求离线权限。网页登录会话有效期为 24 小时。仅在飞书应用可用范围内、且属于指定企业的成员可登录。

**证书管理**　首次启动自动生成专用根证书，有效期约 10 年。只分发 `data/client/Q3-Gateway-CA.cer`。签发私钥存放在 `data/tls/issuer.dat`，在 Windows 上由运行网关的账号通过 DPAPI 加密。严禁分发签发私钥或整个 data 目录。启动时按当前 IP 重新签发服务端证书，长期运行时自动续签。根证书未更换时，重启或变更 IP 无需重装证书，但 IP 变化后须更新客户端地址。迁移主机、变更 Windows 账号、根证书过期或私钥泄露时，先停止服务并妥善隔离旧的 `data/tls` 与 `data/client`，再启动生成新证书，客户端移除旧根并验证安装新根。

**内网访问**　飞书网页和管理操作使用 HTTP，仅限可信内网。HTTP 页面、会话 Cookie 和在线创建的个人密钥可能被截获或篡改。请通过可信渠道核对根证书指纹，勿将网关映射到公网。Claude 的 `/v1/` 模型接口仅接受 HTTPS，HTTP 请求会被拒绝。访问网关会校验来源 IP、Host 和 Origin。服务不会修改 Windows 证书库、防火墙或开机启动项。

## 管理员

- 在「网关设置」分别修改上游 Key 和邀请码。网关使用新 Key 查询 `https://lumos.diandian.info/winky/claude/v1/models`，验证成功才会替换旧 Key。新请求立即使用新 Key，正在执行的请求不受影响。邀请码区分大小写，只影响尚未验证的账号。两项均不回显。
- 邀请码以加盐哈希保存，上游 Key 加密存入 SQLite。在 Windows 上，`data/gateway.sqlite.key` 由 [Windows 数据保护](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.dataprotectionscope) 绑定到运行网关的账号。同机恢复时请保留该文件并使用原账号。迁移到新电脑或新 Windows 账号时，保留完整备份，在新副本中不带上该文件，启动后由管理员重新填写上游 Key。
- 在「用户管理」中为已登录成员授予或撤销管理员权限。最后一个启用中的管理员受到保护。停用账号将注销其网页会话，并拒绝其全部 Key 的后续请求。恢复时原先启用的 Key 会重新生效。
- 在「全局密钥」中可强制停用或撤销他人密钥。撤销不可恢复，历史用量保留。密钥没有自动过期时间，平台未自动同步企业通讯录。成员离职、转岗或撤出飞书应用范围时，管理员应同步停用网关账号或撤销密钥。
- 在「请求日志」按用户、Key、模型、状态、北京时间筛选。在「费用统计」按用户、密钥、模型或日期分组。导出 CSV 采用当前筛选条件和排序，包含所有页。
- SQLite 数据位于 `data/gateway.sqlite`，使用 WAL。保存用户、密钥摘要、会话摘要、用量、价格快照和管理操作记录。不会把提示词、工具输入、代码或回复正文写进账本。需要备份时先停止服务，再复制整个 data 目录并安全保管。恢复时沿用原应用和租户。

## 计费口径

按 [Anthropic 官方价格](https://platform.claude.com/docs/en/about-claude/pricing) 估算美元费用，仅统计，不扣款、不设置额度。实际结算由上游决定。定价表见 [server/prices.json](server/prices.json)，金额以整数存储（每美元 10¹⁰ 个单位）。调整价格须更新表中的版本、单价及相应测试，再重新启动。模型列表自动刷新，价格表由维护者按官方变更更新，历史请求保留原价。

- 总输入 = 普通输入 + 5 分钟缓存写入 + 1 小时缓存写入 + 缓存读取。总 Token 包含总输入和输出。缓存命中率为缓存读取占总输入的比例，汇总时先累加再求比例。
- 使用实际响应模型匹配价格，兼容上游返回的 `anthropic/claude-…` 模型名。处理 Haiku 5.5 的 100,000 输入分档、快速模式、美国区域推理和按次计费的服务端搜索。流式响应按累计用量合并，每个 HTTP 推理请求只记录一笔。
- 模型未知、返回用量缺失或中断时标记待核对。已知 Token 尽量保留，未定价部分不计入费用合计。服务端代码执行涉及组织免费时长等外部数据，无法从响应确定的附加工具费用会标注。普通的本地 Claude Code 工具调用按模型实际消耗计费。

## 接口与检查

| 方法与路径 | 说明 |
| --- | --- |
| GET /health | 服务存活，不代表上游或飞书在线 |
| HEAD /api/hello | 客户端预热 |
| GET /v1/models | Claude 模型列表，优先上游，失败时保留最近结果或内置清单 |
| POST /v1/messages | 普通和 SSE 推理，支持 `?beta=true` |
| POST /v1/messages/count_tokens | 计数，不纳入推理账单 |

`/v1` 接受 `Authorization: Bearer <Q3 Key>` 或 `x-api-key`。每个来源 IP 每分钟一般请求上限 1200 次，启动飞书授权上限 12 次。请求体上限 32 MiB，等待上游数据超时为 5 分钟。参见 [Claude Code 网关协议](https://code.claude.com/docs/en/llm-gateway-protocol)。

- 检查服务可用性可运行 `Invoke-RestMethod https://10.9.168.64:11451/health`。请使用当前实际地址，避免使用 127.0.0.1。若其他电脑无法访问，核对地址、网段路由和入站策略。地址由 DHCP 分配时建议预留固定 IP。
- 登录失败时检查本机能否访问 accounts.feishu.cn、open.feishu.cn，并检查应用可用范围、登录身份和租户配置。上游鉴权失败时到「网关设置」重新验证并保存上游 Key。轮换飞书应用凭证时也须同步其他共用该应用的服务。
- `npm ci` 安装锁定版本，`npm test` 构建并运行自动化测试。测试使用临时数据库和模拟上游，不读取正式账号或产生推理费用。
