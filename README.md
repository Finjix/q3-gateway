# Q3 Gateway

供同一企业成员使用的 Claude Code 和 Claude Desktop 内网中转平台。一个 Windows 进程同时提供中文控制台、Anthropic Messages 代理和用量统计。

## 使用者

1. 连上公司内网，在飞书工作台打开「AI 小薯」，或访问 [Q3 Gateway](http://10.9.168.64:11451)。点「飞书登录」，核对授权码并确认。首次登录向薯薯或蛋堡领取邀请码，输入一次即可。
2. 点「我的密钥 → 创建密钥」，填一个名字，点「创建」。复制并保存完整的 `q3-` 密钥，关闭后无法再次查看。请勿把密钥发给其他人。
3. 点「接入指南」，选择 [Windows 或 Mac 安装包](#安装证书)，每台电脑只装一次。Claude Desktop 和 Claude Code 共用这张证书。
4. 使用桌面应用请看 [Claude Desktop 设置](#claude-desktop-设置)。使用终端请看下方的 Claude Code 设置。

## Claude Code 设置

在「接入指南」的「配置 Claude Code」部分复制配置，填入自己的密钥。将以下内容合并到用户目录下的 `.claude/settings.json`，保留原有设置。地址末尾不要加 `/v1`。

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

## 安装证书

登录后，打开「接入指南」。只安装从可信来源获得、已核实的工具包，安装后整台电脑都会信任网关根证书。没有管理员权限或系统阻止运行时，请联系薯薯或蛋堡。

| 系统 | 下载后怎么做 |
| --- | --- |
| Windows | 点「Windows 安装包」。右键 ZIP 文件，选「全部解压」。打开解压后的文件夹，双击 `Install.cmd`，在系统弹窗中点「是」。 |
| Mac | 点「Mac 安装包」。双击 ZIP 文件解压，打开文件夹，双击 `Install.command`。按系统提示输入管理员密码。 |

看到「安装成功」或「已安装」后，完全退出 Claude 再打开。Windows 在右下角托盘退出，Mac 按 Command + Q。用命令行的同事重开终端。打开 [连接测试](https://10.9.168.64:11451/health)，没有证书警告且看到 `"ok":true` 就可以继续。

工具会核对随包证书指纹。Windows 安装到「本地计算机 → 受信任的根证书颁发机构」，Mac 安装到「系统」钥匙串并限定 SSL 信任。手动安装可展开「手动下载与证书指纹」，通过可信渠道向管理员核对 SHA-256。停止使用时，请管理员在 Windows 的 `certlm.msc` 或 Mac 的「钥匙串访问 → 系统」中核实指纹后移除对应的 Q3 Gateway LAN CA。参见 [Claude Desktop 证书说明](https://claude.com/docs/third-party/claude-desktop/network-proxy)。

## Claude Desktop 设置

1. 打开 Claude 的第三方推理设置，在 Connection 里选 Gateway。
2. Credential kind 选 Static API key，Gateway base URL 填 `https://10.9.168.64:11451`，末尾不加 `/v1`。Gateway API key 粘贴自己保存的完整密钥，Gateway auth scheme 选 Bearer。
3. 点 Test connection，成功后点 Apply Changes 并重启。发一句「只回复 OK」试用。参见 [Claude Desktop 网关配置](https://claude.com/docs/third-party/claude-desktop/gateway)。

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
| FEISHU_SPEND_CHAT_ID | 可选，填入接收[每日用量提醒](#每日用量提醒)的飞书群 ID（`oc_` 开头）。留空关闭，重启后生效 |
| INITIAL_ADMIN_OPEN_ID | 初始管理员在当前应用下的 open_id，首次创建该账号时生效 |

全新安装时，由指定的初始管理员用飞书登录并设置邀请码，再到「管理后台 → 网关设置」填写上游 Key。其他成员在邀请码设置完成前无法进入网关。

旧版升级时，首次启动会从原配置导入 `UPSTREAM_KEY` 和 `INVITE_CODE`。确认两项均已配置后即可从 `.env` 删除这两行。后续启动只使用数据库中保存的设置。

验证记录随数据库持久保存。未经验证的账号不能访问业务接口或使用密钥。每个账号每分钟最多尝试五次。更换主机 IP 或端口后，需同步更新飞书网页应用的桌面端和移动端主页，发布新版本。

本机使用「AI 小薯」应用，初始管理员为钟丰骏。应用凭证和企业配置独立保存在网关的本机配置中。无需启动 lark-agent。平台使用设备授权，登录时调用飞书的用户信息接口，仅在内存中临时使用飞书访问令牌，不持久化飞书凭证或请求离线权限。网页登录会话有效期为 24 小时。仅在飞书应用可用范围内、且属于指定企业的成员可登录。

**证书管理**　首次启动自动生成专用根证书，有效期约 10 年。「接入指南」为已通过验证的用户生成 Windows 和 Mac 安装包，每个包只含安装脚本和当前公开根证书 `data/client/Q3-Gateway-CA.cer`。请通过可信渠道提供安装包或其 SHA-256 校验值，包内校验无法防止 HTTP 下载的脚本和证书被同时替换。签发私钥存放在 `data/tls/issuer.dat`，在 Windows 上由运行网关的账号通过 DPAPI 加密。严禁分发签发私钥或整个 data 目录。启动时按当前 IP 重新签发服务端证书，长期运行时自动续签。根证书未更换时，重启或变更 IP 无需重装证书，但 IP 变化后须更新客户端地址。迁移主机、变更 Windows 账号、根证书过期或私钥泄露时，先停止服务并妥善隔离旧的 `data/tls` 与 `data/client`，再启动生成新证书，客户端移除旧根并验证安装新根。

**内网访问**　飞书网页和管理操作使用 HTTP，仅限可信内网。HTTP 页面、会话 Cookie 和在线创建的个人密钥可能被截获或篡改。请通过可信渠道核对根证书指纹，勿将网关映射到公网。Claude 的 `/v1/` 模型接口仅接受 HTTPS，HTTP 请求会被拒绝。访问网关会校验来源 IP、Host 和 Origin。服务不会修改 Windows 证书库、防火墙或开机启动项。

## 管理员

- 在「网关设置」分别修改上游 Key 和邀请码。网关使用新 Key 查询 `https://lumos.diandian.info/winky/claude/v1/models`，验证成功才会替换旧 Key。新请求立即使用新 Key，正在执行的请求不受影响。邀请码区分大小写，只影响尚未验证的账号。
- 已验证的管理员可点击「当前值」旁的眼睛查看对应内容。切换标签页或 30 秒后自动隐藏。服务端只在点击时加密返回所选项，审计记录包含查看人、时间和字段名。请仅在可信内网和设备上查看，HTTP 页面和会话仍可能被劫持。
- 邀请码以加盐哈希校验，另将邀请码和上游 Key 加密存入 SQLite。旧版只有邀请码摘要，原码继续有效。管理员重新保存或下次成员成功验证邀请码后，系统会补存加密副本，刷新设置页即可查看。
- 在 Windows 上，`data/gateway.sqlite.key` 由 [Windows 数据保护](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.dataprotectionscope) 绑定到运行网关的账号。同机恢复时请保留该文件并使用原账号。迁移到新电脑或新 Windows 账号时，保留完整备份，在新副本中不带上该文件，启动后由管理员重新填写上游 Key。邀请码可按上述方式恢复显示。
- 在「用户管理」中为已登录成员授予或撤销管理员权限。最后一个启用中的管理员受到保护。停用账号将注销其网页会话，并拒绝其全部 Key 的后续请求。恢复时原先启用的 Key 会重新生效。
- 在「全局密钥」中可强制停用或撤销他人密钥。撤销不可恢复，历史用量保留。密钥没有自动过期时间，平台未自动同步企业通讯录。成员离职、转岗或撤出飞书应用范围时，管理员应同步停用网关账号或撤销密钥。
- 在「请求日志」按用户、Key、模型、状态、北京时间筛选。在「费用统计」按用户、密钥、模型或日期分组。导出 CSV 采用当前筛选条件和排序，包含所有页。
- 「费用统计」顶部并排显示今日、本周、本月的预估费用，按北京时间从当天、周一、每月 1 日零点起算。三项金额跟随用户、密钥、模型和状态筛选，独立于表格的日期范围。点击金额可筛选表格和导出范围，再次点击清除日期筛选。「全局概览」和「个人概览」顶部可选择今日、本周、本月或累计。下方使用分析图表可独立选择近 7 天或近 30 天。
- SQLite 数据位于 `data/gateway.sqlite`，使用 WAL。保存用户、密钥摘要、会话摘要、用量、价格快照和管理操作记录。不会把提示词、工具输入、代码或回复正文写进账本。需要备份时先停止服务，再复制整个 data 目录并安全保管。恢复时沿用原应用和租户。

## 每日用量提醒

将「AI 小薯」加入目标群，确认机器人可在群内发言，并为应用开通[以应用身份发消息](https://open.feishu.cn/document/server-docs/im-v1/message/create)（`im:message:send_as_bot`）权限。把该群的 `chat_id` 填入服务端 `.env` 的 `FEISHU_SPEND_CHAT_ID`，重启网关。请选用相关成员都已加入的内部群。

每笔费用入账后，网关按请求开始时间和北京时间自然日，合计该用户所有密钥的预估费用。普通成员当天累计超过阈值时，「AI 小薯」在指定群内 @ 本人，每人每天最多一次。默认阈值为 300 美元，刚好达到阈值不会触发。管理员的用量照常计费，免于提醒。

管理员可在「网关设置 → 每日用量提醒」修改全局阈值，金额以美元为单位，最多两位小数。阈值保存在 SQLite，保存后下一笔费用入账时按新值检查当天累计金额，不会立即批量补发。重试前也会核对当前阈值和管理员身份。

三种文案按提醒创建顺序轮换，重试时沿用原文。群里只提醒「用量有点多」，不显示提醒门槛、累计金额、密钥或请求内容。提醒不影响继续使用。

发送记录保存在 SQLite，重启后沿用。失败时在当天最多重试三次，间隔约 1、5、15 分钟。超过首次触发后 55 分钟或已跨日就停止重试。停用提醒不会影响计费。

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
