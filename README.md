# linklet — 极简短链服务

零第三方依赖，仅使用 Node.js 内置模块（`node:http` / `node:sqlite` / `node:crypto`），单文件部署。

## 功能

- 创建短链：长 URL + 可选自定义 slug（4-16 位字母数字及 `-_`），自动生成 slug 为 6 位随机串
- 跳转：`/s/:slug` 302 跳转，并记录点击数、最近点击时间、最近 User-Agent
- 管理页 `/admin`：使用环境变量 `ADMIN_TOKEN` 作为密码，登录后 Cookie 会话（7 天过期），可查看全部短链与点击数、删除、新建
- 未登录只能使用跳转和创建 API（创建 API 需带 `ADMIN_TOKEN`）
- 首页极简深色风格：一个输入框 + 按钮，登录后可见管理入口
- 安全：创建时校验 URL 必须为 http/https；管理会话 7 天过期；API 用 `ADMIN_TOKEN` 校验（天然防 CSRF），管理页表单提交使用 `X-Admin-Token` 头校验

## 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `PORT` | 否 | 监听端口，默认 3000 |
| `ADMIN_TOKEN` | **是** | 管理密码，未设置则启动失败 |
| `BASE_URL` | 否 | 生成短链的基础 URL，默认 `http://localhost:PORT` |
| `DATA_DIR` | 否 | 数据目录，默认 `./data`，SQLite 文件存于 `DATA_DIR/linklet.sqlite` |

## 运行

```bash
PORT=3000 ADMIN_TOKEN=your-secret BASE_URL=https://your-domain.com DATA_DIR=./data node server.js
```

## Docker 部署

```bash
docker build -t linklet .
docker run -d --name linklet -p 3000:3000 \
  -e PORT=3000 \
  -e ADMIN_TOKEN=your-secret \
  -e BASE_URL=https://your-domain.com \
  -v linklet-data:/app/data \
  linklet
```

## API 示例（curl）

创建短链（随机 slug）：

```bash
curl -X POST http://localhost:3000/api/create \
  -H "Content-Type: application/json" \
  -H "X-Admin-Token: your-secret" \
  -d '{"url":"https://example.com/very/long/path"}'
# {"slug":"aB3xY9","short_url":"https://your-domain.com/s/aB3xY9"}
```

创建短链（自定义 slug）：

```bash
curl -X POST http://localhost:3000/api/create \
  -H "Content-Type: application/json" \
  -H "X-Admin-Token: your-secret" \
  -d '{"url":"https://example.com","slug":"my-link"}'
```

访问跳转（自动记录点击）：

```bash
curl -I http://localhost:3000/s/my-link
# HTTP/1.1 302 Found
# Location: https://example.com
```

## License

MIT © 2026 hutututu008
