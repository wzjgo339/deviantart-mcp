# DeviantArt MCP Server

MCP (Model Context Protocol) 服务器，用于通过 Claude 等 AI 助手与 DeviantArt 交互。支持浏览画廊、搜索作品、获取详情和批量下载。

## 功能

| 工具 | 说明 |
|---|---|
| `get_user_gallery` | 获取指定用户的全部作品列表（分页） |
| `get_deviation_detail` | 获取单张作品的详细信息（原图 URL、视频 MP4 链接） |
| `search_deviations` | 按关键词搜索作品 |
| `download_user_images` | 下载指定用户的所有作品（图片/视频/GIF）到本地，优先获取原图 |

## 前置条件

- Node.js 18+
- DeviantArt 开发者账号并注册应用，获取 `CLIENT_ID` 和 `CLIENT_SECRET`

## 快速开始

```bash
# 安装依赖
npm install

# 配置环境变量（至少需要 CLIENT_ID 和 CLIENT_SECRET）
set DEVIANTART_CLIENT_ID=your_client_id
set DEVIANTART_CLIENT_SECRET=your_client_secret

# 启动
node index.js
```

**注意：** 仅配置 `CLIENT_ID` 和 `CLIENT_SECRET` 时，服务器使用 `client_credentials` 模式。建议通过 OAuth2 授权获取 `refresh_token` 以获得更完整的访问权限，详见下方。

## OAuth2 授权

通过用户授权获取 `refresh_token`，可获得比 `client_credentials` 模式更完整的 API 访问权限。

```bash
# 运行授权工具（会自动打开浏览器）
node setup-oauth.mjs
```

授权流程：
1. 脚本自动在浏览器中打开 DeviantArt 授权页面
2. 登录 DeviantArt 并点击 **Accept** 授权
3. 浏览器自动跳转回本地服务器，脚本保存 `refresh_token`
4. 之后重启 Claude Code 或 `/mcp restart deviantart` 即可

授权后获取的 `refresh_token` 会自动保存到 `.token_cache.json` 文件（已加入 `.gitignore`），也可手动配置到环境变量中。

## 在 Claude Code 中使用

在 Claude Code 的 MCP 配置文件（`claude_settings.json` 或项目 `.mcp.json`）中添加以下配置：

```json
{
  "mcpServers": {
    "deviantart": {
      "command": "node",
      "args": ["D:/路径/deviantart-mcp/index.js"],
      "env": {
        "DEVIANTART_CLIENT_ID": "your_client_id",
        "DEVIANTART_CLIENT_SECRET": "your_client_secret",
        "DEVIANTART_REFRESH_TOKEN": "your_refresh_token"
      }
    }
  }
}
```

`DEVIANTART_REFRESH_TOKEN` 为可选项 — 不配置时服务器自动使用 `client_credentials` 模式。

配置完成后，在对话中直接使用即可，例如：
- "下载 deviantart 用户 xxx 的所有图片"
- "搜索 deviantart 上 cyberpunk 主题的作品"

## 环境变量

| 变量 | 说明 |
|---|---|
| `DEVIANTART_CLIENT_ID` | DeviantArt 应用的 Client ID（必填） |
| `DEVIANTART_CLIENT_SECRET` | DeviantArt 应用的 Client Secret（必填） |
| `DEVIANTART_REFRESH_TOKEN` | OAuth2 Refresh Token（可选，建议配置以获得完整访问权限） |
| `HTTPS_PROXY` / `HTTP_PROXY` | （可选）代理地址 |

## 许可证

MIT
