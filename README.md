# StarSSH 应用商店

这个仓库维护 [StarSSH](https://github.com/qiweiff/star-ssh) 工作区的应用目录。使用支持应用商店的客户端，在目标服务器工作区打开「应用商店」。目录更新不要求重新安装客户端。

| 应用 | 如何使用 |
| --- | --- |
| Nginx | 打开已有的「证书/网站」管理界面，继续使用离线内置版、官方源和 StarSSH 独立版。 |
| [Xray-core](https://github.com/XTLS/Xray-core) | 在 Linux amd64 或 arm64 上安装原生版本，配置并校验后手动启动。 |
| [frp](https://github.com/fatedier/frp) | 一次安装 frps 和 frpc，按需独立配置和启动。支持手动填写连接及管理 TCP、UDP、HTTP 和 HTTPS 隧道。需要支持 frp 的 StarSSH 客户端。 |
| [Docker](https://docs.docker.com/engine/install/) | 通过服务器上的 Docker 官方 APT 源安装 Engine、Compose 和 Buildx。已有环境直接进入 Docker 工作区。目录仅提供入口，不下发安装命令或软件源。 |
| [StarSSH Sync](https://github.com/qiweiff/star-ssh/tree/main/backend) | 在一台可信服务器上自建配置同步服务。通过 Docker Compose 运行，默认只监听服务器本机。开放注册，请先限制访问来源。 |
| [Redis](https://redis.io/) | 管理内存上限、RDB 快照、密码和 SSH 隧道。 |
| [MySQL](https://www.mysql.com/) | 创建数据库、授权应用账号、备份和恢复到新库。 |
| [PostgreSQL](https://www.postgresql.org/) | 创建数据库、管理登录角色、备份和恢复到新库。 |

[查看目录](catalog.json) · [下载签名目录](https://github.com/qiweiff/star-ssh-appstore/releases/latest/download/catalog.signed.json) · [检查记录](https://github.com/qiweiff/star-ssh-appstore/actions)

## 更新应用版本

1. 从 main 创建短期分支。使用 Node.js 22 运行 `node catalog.mjs --upstream`，上游稳定版变化时会输出候选版本并以非零状态退出。每天的定时检查也会报告差异。
2. 核对 [Xray-core](https://github.com/XTLS/Xray-core/releases) 或 [frp](https://github.com/fatedier/frp/releases) 的正式发布记录和两个架构的 SHA-256。在 `catalog.json` 中将新版本放在首位，最多保留六个版本。任何目录改动都要增加 `revision`。
3. 运行 `node --test catalog.test.mjs` 和 `python3 check_assets.py`。后者下载并校验 ZIP 或 tar.gz、必需文件及 ELF 架构，不执行下载的程序。
4. 发起 PR。检查通过并合并到 main 后，Actions 用专用 Ed25519 密钥签名，发布单个包含原文与签名的 `catalog.signed.json`。发布过的序号不可覆盖。撤回版本需要在更高序号的目录中移除对应条目。

## 新增 Docker Compose 应用

第 5 版目录开始支持一个 HTTP 容器、一个端口、一个持久数据卷。参考 [StarSSH Sync](catalog.json)，填写唯一的 `compose-` 前缀 ID、适配器 `docker-compose`、名称、描述和以下 `compose` 字段。旧客户端继续使用此前已验证的目录。

| 字段 | 用途 |
| --- | --- |
| `image`、`tag`、`digest` | 镜像地址采用 `ghcr.io/组织/镜像` 或 `docker.io/组织/镜像`。填写固定版本和多架构镜像索引的 `sha256:…` 摘要。安装按摘要拉取。 |
| `port`、`dataPath` | 容器服务端口与容器内数据目录。宿主机的监听设置由用户选择，目录不指定。 |
| `environment` | 固定、公开的字符串键值对，无参数时填写 `{}`。不得包含密码、令牌或其他凭据。 |
| `healthPath` | HTTP 服务专用。在容器内使用 `wget` 访问的路径，例如 `/health`。 |
| `database` | 第 6 版起可选 `redis`、`mysql` 或 `postgres`，与 `healthPath` 互斥。数据库必须使用固定的 `compose-<引擎>` ID 和空的 `environment`。 |

数据库的镜像仓库、版本系列、端口和数据目录须匹配 [StarSSH 内置清单](https://github.com/qiweiff/star-ssh/blob/main/helper/store-databases.json)。安装时服务器生成密码，客户端内置健康检查、配置和备份操作。增加新引擎或切换大版本前，先在客户端实现和验证相应的数据迁移方案。

通用安装和管理界面支持仅本机（默认）、所有 IPv4 网卡、指定 IPv4 或 IPv6 地址、不映射端口四种方式。切换方式或修改宿主机端口不改变容器内部端口、健康检查和数据卷。

先在隔离环境验证镜像可以启动、通过健康检查、保留数据重装。递增 `revision` 并运行 `node --test catalog.test.mjs` 和 `node catalog.mjs --images`。后者通过 Docker Buildx 检查标签对应的摘要以及 Linux amd64、arm64 支持。请保留既有 ID、镜像来源和数据路径。发布目录不会自动升级现有容器。

## 新增单文件 Linux 工具

使用支持 `linux-binary` 的 StarSSH，维护者只需在 `catalog.json` 的 `apps` 数组中添加条目，递增 `revision` 并完成上面的检查。数组顺序只影响展示，应用按唯一 ID 匹配适配器。请保留所有已发布的应用 ID 和内置应用的适配器。旧客户端会拒绝包含新适配器的目录，继续使用之前缓存的已验证目录或内置目录。应先发布支持新适配器的客户端，再新增第一款工具。

| 字段 | 约束 |
| --- | --- |
| `id` | 唯一的 `tool-` 前缀 ID，后跟 1 到 40 个小写英文字母、数字或连字符，首字符为字母或数字 |
| `adapter` | 固定为 `linux-binary` |
| `repository` | GitHub 的 `所有者/仓库名`，两部分分别以英文字母或数字开头，至多 64 个字母、数字、下划线或连字符 |
| `name`、`description` | 显示名称和使用说明，每项最多 140 个字符 |
| `releases` | 按版本降序排列的 1 到 6 条记录，每条包含三段数字组成的 `version` 和 `amd64`、`arm64` 两个小写 SHA-256 摘要 |

例如，`example/demo` 的版本 `1.2.3` 需要在 GitHub 的 `v1.2.3` Release 提供 `demo-linux-amd64` 和 `demo-linux-arm64`。每个文件应是可独立运行、大小不超过 64 MiB 的 ELF 程序。整个目录最多包含 32 个应用，原文不超过 32 KiB。安装后用户可以复制路径、切换版本或卸载。安装过程不会启动程序、修改 PATH 或注册服务。

## 信任范围

客户端内置公钥和安装逻辑。目录只允许已支持的适配器及对应字段，不能提供任意 Compose 文件、宿主机挂载、特权选项或安装脚本。新安装方式需要先在 [StarSSH](https://github.com/qiweiff/star-ssh) 实现。发布仅向用户提供可选版本，用户自行确认服务器变更。

此仓库不分发第三方二进制。应用许可和使用条件请参阅各自上游项目。请勿在 PR 或问题报告中上传真实连接、配置文件、口令和私钥。
