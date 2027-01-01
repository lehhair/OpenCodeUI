# OpenCodeUI

中文 | [English](./README_EN.md)

一个为 [OpenCode](https://github.com/anomalyco/opencode) 打造的第三方 Web 前端界面。

**本项目完全由 AI 辅助编程（Vibe Coding）完成**——从第一行代码到最终发布，所有功能均通过与 AI 对话驱动开发。

> **免责声明**：本项目仅供学习交流使用，不对因使用本项目导致的任何问题承担责任。项目处于早期阶段，可能存在 bug 和不稳定之处。

## 预览

<img width="2298" height="1495" alt="image" src="https://github.com/user-attachments/assets/dc68837b-0560-4701-b6ab-ecb13fdc1f4f" />
<img width="2296" height="1500" alt="image" src="https://github.com/user-attachments/assets/7a8d9754-69c4-49c5-99ee-6452d94f5420" />
<img width="411" height="906" alt="image" src="https://github.com/user-attachments/assets/0cfbf8b2-3fed-4e3c-8b49-1175c6e12f54" />
## 特性

- **完整的 Chat 界面** — 消息流、Markdown 渲染、代码高亮（Shiki）
- **内置终端** — 基于 xterm.js 的 Web 终端，支持 WebGL 渲染
- **文件浏览与 Diff** — 查看工作区文件、多文件 diff 对比
- **主题系统** — 7 套内置主题（Eucalyptus / Claude / Breeze / Sakura / Ocean / Dracula / Obsidian），支持明暗模式切换和自定义 CSS
- **PWA 支持** — 可安装为桌面/移动端应用
- **移动端适配** — 安全区域、触摸优化、响应式布局
- **浏览器通知** — AI 回复完成时推送通知
- **@ 提及与 / 斜杠命令** — 对话中快速引用文件和执行命令
- **自定义快捷键** — 可配置的键位绑定
- **Docker 部署** — 前后端分离容器化，开箱即用
- **桌面应用** — 基于 Tauri 的原生客户端（macOS / Linux / Windows）
- **动态端口路由** — 容器内开发服务自动发现，生成预览链接

## 技术栈

| 类别     | 技术                           |
| -------- | ------------------------------ |
| 框架     | React 19 + TypeScript          |
| 构建     | Vite 8                         |
| 样式     | Tailwind CSS v4                |
| 代码高亮 | Shiki                          |
| 终端     | xterm.js (WebGL)               |
| Markdown | marked + KaTeX + Mermaid       |
| 桌面     | Tauri 2                        |
| 部署     | Docker (Caddy + Python Router) |

## 快速体验

无需部署，在本地启动 OpenCode 后端后直接访问托管版前端：

```bash
opencode serve --cors "https://lehhair.github.io"
```

然后打开 https://lehhair.github.io/OpenCodeUI/

## Docker 部署（纯前端）

适用于已有 `opencode serve` 在运行的场景，只需一个前端 UI 容器连接到现有后端。

> 前端已经切到 OpenCode v2 SDK，后端必须是 **opencode v2**（`opencode --version` 显示 2.x）。v1 的 `releases/latest` 二进制连不上。

```bash
git clone https://github.com/lehhair/OpenCodeUI.git
cd OpenCodeUI

# 启动（默认连接宿主机的 opencode serve :4096）
docker compose -f docker-compose.standalone.yml up -d
```

访问 `http://localhost:3000`。

**连接远程后端：**

```bash
BACKEND_URL=your-server.com:4096 PORT=8080 docker compose -f docker-compose.standalone.yml up -d
```

| 环境变量      | 默认值                      | 说明                                |
| ------------- | --------------------------- | ----------------------------------- |
| `BACKEND_URL` | `host.docker.internal:4096` | opencode serve 地址（不含协议前缀） |
| `PORT`        | `3000`                      | 前端监听端口                        |

**后端开启密码认证时（`OPENCODE_SERVER_PASSWORD`）：**

前端在服务器连接界面填入 用户名/密码 后会为每个请求自动携带 `Authorization: Basic <base64>` 头。镜像内置的 Caddy 已显式透传该头，无需额外配置。

若你使用自定义 Caddyfile（或遇到 401 认证失败），在 `reverse_proxy` 块中添加：

```caddyfile
handle_path /api/* {
	reverse_proxy your-opencode-serve:4096 {
		header_up Host {upstream_hostport}
		header_up Authorization {http.request.header.Authorization}
		flush_interval -1
	}
}
```

通过 `docker-compose.standalone.yml` 挂载自定义配置：

```yaml
volumes:
  - ./Caddyfile.standalone:/etc/caddy/Caddyfile.standalone:ro
```

## Docker 部署

### 架构与端口

部署包含三个服务，由 Gateway 统一对外：

| 服务     | 端口                   | 说明                           |
| -------- | ---------------------- | ------------------------------ |
| Gateway  | 6658（`GATEWAY_PORT`） | 统一入口，反代所有请求         |
| Gateway  | 6659（`PREVIEW_PORT`） | 开发服务预览专用               |
| Frontend | 3000（内部）           | 静态前端                       |
| Backend  | 4096（内部）           | OpenCode API                   |
| Router   | 7070（内部）           | 动态端口路由（内置于 Gateway） |

### Gateway 路由规则

端口 `6658` 上的请求按以下规则转发：

| 路径         | 转发目标       | 说明                   |
| ------------ | -------------- | ---------------------- |
| `/api/*`     | Backend :4096  | OpenCode API，支持 SSE |
| `/routes`    | Router :7070   | 动态路由管理面板       |
| `/preview/*` | Router :7070   | 预览端口切换 API       |
| 其他         | Frontend :3000 | 前端静态资源           |

端口 `6659` 用于访问容器内开发服务，Router 自动扫描 `3000-9999` 端口，通过 `/p/{token}/` 路径生成预览链接。

### 部署步骤（无需 clone 项目）

默认部署使用 GitHub Container Registry 上的预构建镜像，只需要下载 Docker 配置文件，不需要 clone 整个项目源码。

```bash
mkdir OpenCodeUI && cd OpenCodeUI

# 下载默认运行配置
curl -fsSLO https://raw.githubusercontent.com/lehhair/OpenCodeUI/main/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/lehhair/OpenCodeUI/main/.env.example

# 复制并编辑环境变量，至少填写一个 LLM API Key
cp .env.example .env

# 启动
docker compose up -d
```

访问 `http://localhost:6658`。

如果你的环境没有 `curl`，也可以直接从 GitHub 下载 `docker-compose.yml` 和 `.env.example` 放到同一个目录。

### 开启宿主机 Docker 能力（可选）

默认部署不会给后端容器开放宿主机 Docker daemon，也不会挂载宿主机根目录。这样更接近旧版本行为，老用户升级不会突然获得额外权限。

如果你需要在 OpenCode 后端容器里构建 Docker 镜像、执行 `docker compose`，或访问宿主机路径，再额外下载并启用 `docker-compose.host.yml`：

```bash
curl -fsSLO https://raw.githubusercontent.com/lehhair/OpenCodeUI/main/docker-compose.host.yml
docker compose -f docker-compose.yml -f docker-compose.host.yml up -d
```

该 override 会给 `backend` 增加：

- `privileged: true`
- `/var/run/docker.sock:/var/run/docker.sock`
- `/:/host`

只在明确需要这些能力时开启。公网部署时务必设置 `OPENCODE_SERVER_PASSWORD`。

### 从源码本地构建（可选）

只有需要修改镜像内容、调试 Dockerfile，或不想使用预构建镜像时，才需要 clone 完整项目。

```bash
git clone https://github.com/lehhair/OpenCodeUI.git
cd OpenCodeUI

# 复制并编辑环境变量，至少填写一个 LLM API Key
cp .env.example .env

# 构建并启动全部服务
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

如果本地构建后端并且需要宿主机 Docker 能力：

```bash
docker compose -f docker-compose.yml -f docker-compose.build.yml -f docker-compose.host.yml up -d --build
```

### 环境持久化（简化版）

默认后端只保留一个核心持久化卷：`opencode-home`（挂载到 `/root`）。

后端入口脚本会在启动时自动校验并补齐 `opencode` / `mise`，并在首次启动时写入 npm / pip 镜像配置。语言运行时不预装，按需用 `mise` 安装到持久化的 `/root`。

- OpenCode 配置与会话缓存
- npm / cargo / pip 等用户态缓存
- 通过 `mise` 安装的 Node / Python 多版本运行时

容器重建后，上述内容都会保留，不需要再拆成多个小卷。

首次进入后端容器可直接安装并固化运行时版本：

```bash
docker compose exec backend mise use -g node@22 python@3.12
docker compose exec backend node -v
docker compose exec backend python -V
```

`gateway` 仍保留单独卷 `opencode-router-data`，用于存放动态路由状态。

宿主机 Docker 能力由 `docker-compose.host.yml` 单独开启。不开启时，后端容器内虽然带 Docker CLI，但无法访问宿主机 Docker daemon。

### 环境变量

编辑 `.env` 文件，关键配置：

```env
# LLM API Key（至少填一个）
ANTHROPIC_API_KEY=
OPENAI_API_KEY=

# 端口
GATEWAY_PORT=6658
PREVIEW_PORT=6659

# 工作目录（挂载到容器 /workspace）
WORKSPACE=./workspace

# 公网部署务必设置（opencode v2：用户名固定 opencode，密码可用
# OPENCODE_PASSWORD，旧名 OPENCODE_SERVER_PASSWORD 也认）
OPENCODE_SERVER_USERNAME=opencode
OPENCODE_SERVER_PASSWORD=your-strong-password

# 路由服务
ROUTER_SCAN_INTERVAL=5
ROUTER_PORT_RANGE=3000-9999
ROUTER_EXCLUDE_PORTS=4096

# Backend 工具链镜像/运行时源（可选）
NPM_CONFIG_REGISTRY=https://registry.npmmirror.com
PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
```

### 反向代理

Docker 默认监听 `127.0.0.1`，公网部署需在前面加反向代理。

**Nginx：**

```nginx
server {
    listen 443 ssl;
    server_name opencode.example.com;

    ssl_certificate     /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        proxy_pass http://127.0.0.1:6658;
        proxy_http_version 1.1;

        # SSE（必须）
        proxy_set_header Connection '';
        proxy_buffering off;
        proxy_cache off;

        # WebSocket
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";

        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 86400s;
    }
}

# 预览（可选，建议绑独立域名）
server {
    listen 443 ssl;
    server_name preview.example.com;

    ssl_certificate     /path/to/cert.pem;
    ssl_certificate_key /path/to/key.pem;

    location / {
        proxy_pass http://127.0.0.1:6659;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_read_timeout 86400s;
    }
}
```

**Caddy：**

```caddyfile
opencode.example.com {
    reverse_proxy 127.0.0.1:6658 {
        flush_interval -1
    }
}

preview.example.com {
    reverse_proxy 127.0.0.1:6659
}
```

> **重要**：SSE 要求禁用缓冲。Nginx 需 `proxy_buffering off`，Caddy 需 `flush_interval -1`。

## 本地开发

需要一个运行中的 [OpenCode](https://github.com/anomalyco/opencode) 后端。

```bash
opencode serve

# 另一个终端
git clone https://github.com/lehhair/OpenCodeUI.git
cd OpenCodeUI
npm install
npm run dev
```

Vite 启动在 `http://localhost:5173`，`/api` 自动代理到 `http://127.0.0.1:4096`。

### 提交前校验

提交 PR 前，建议先在本地跑一遍和 CI 相同的校验：

```bash
npm run validate
```

这条命令会顺序执行 TypeScript 检查、ESLint、单元测试和生产构建。

如果你习惯 `type-check` 这个命名，也可以使用：

```bash
npm run type-check
```

GitHub Actions 的 `Build Validation` workflow 会在 PR 和 `main` 分支 push 时运行同一套校验。

### Live 联调

普通单元测试会跳过真实服务器用例。live 冒烟默认连接 2.x 服务端（`4096` 与 `4199`，密码 `test123`，见各 live 测试顶部注释）：

```bash
# 终端 1 / 2
OPENCODE_PASSWORD=test123 opencode serve --port 4096 --hostname 127.0.0.1
OPENCODE_PASSWORD=test123 opencode serve --port 4199 --hostname 127.0.0.1

# 终端 3
npm run test:live
npm run test:live:reconnect
```

PowerShell 等价写法为 `$env:OPENCODE_PASSWORD='test123'; opencode serve --port 4096 --hostname 127.0.0.1`。`test:live` 会通过 opencode 的免费模型真实发送一条 `pong` 消息，需要网络和可用凭据；重连用例运行期间需要从外部杀掉并重启 4096 服务。

### 发版准备

正式发版时，优先使用下面这条命令，它会先跑完整校验，再执行版本号和 changelog 更新：

```bash
npm run release:prepare -- 0.2.0
```

命令完成后，再按提示执行 `git commit`、`git tag` 和 `git push`。

## 桌面应用

从 [Releases](https://github.com/lehhair/OpenCodeUI/releases) 下载安装包，或本地构建：

```bash
npm install
npm run tauri build
```

> **macOS 用户注意**：安装后如果打开提示"无法验证开发者"而移入废纸篓，请在终端执行以下命令移除隔离属性：
>
> ```bash
> xattr -d com.apple.quarantine /Applications/OpenCode.app
> ```

## 项目结构

```
src/
├── api/                 # API 请求封装
├── components/          # 通用组件（Terminal、DiffView 等）
├── features/            # 业务模块
│   ├── chat/            #   聊天界面
│   ├── message/         #   消息渲染
│   ├── sessions/        #   会话管理
│   ├── settings/        #   设置面板
│   ├── mention/         #   @ 提及
│   └── slash-command/   #   斜杠命令
├── hooks/               # 自定义 Hooks
├── store/               # 状态管理
├── themes/              # 主题预设
└── utils/               # 工具函数

src-tauri/               # Tauri 桌面应用（Rust）
docker/                  # Docker 配置（Gateway / Frontend / Backend）
```

## 设计说明

部分 UI 风格参考了 [Claude](https://claude.ai) 的界面设计。

## 相关项目

- [PiUI](https://github.com/lehhair/PiUI) — 与 OpenCodeUI 共享 UI 设计和交互体验的 Pi 编程助手前端

## 许可证

[GPL-3.0](./LICENSE)

## Star History

<a href="https://www.star-history.com/#lehhair/OpenCodeUI&Date">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=lehhair/OpenCodeUI&type=Date&theme=dark" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=lehhair/OpenCodeUI&type=Date" />
   <img alt="Star History Chart" src="https://api.star-history.com/svg?repos=lehhair/OpenCodeUI&type=Date" />
 </picture>
</a>

---

_本项目由 Vibe Coding 驱动开发，如果你也对 AI 辅助编程感兴趣，欢迎交流。_
