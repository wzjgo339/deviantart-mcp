# DeviantArt MCP Server

MCP (Model Context Protocol) 服务器，用于通过 Claude 等 AI 助手与 DeviantArt 交互。支持浏览画廊、搜索作品、获取详情和批量下载。

## 功能

| 工具 | 说明 |
|---|---|
| `get_user_gallery` | 获取指定用户的全部作品列表（分页） |
| `get_deviation_detail` | 获取单张作品的详细信息（原图 URL、视频 MP4 链接） |
| `search_deviations` | 按关键词搜索作品 |
| `download_user_images` | 下载指定用户的所有作品（图片/视频/GIF）到本地 |

## 前置条件

- Node.js 18+
- DeviantArt 开发者账号并注册应用，获取 `CLIENT_ID` 和 `CLIENT_SECRET`

## 快速开始

```bash
# 安装依赖
npm install

# 配置环境变量
set DEVIANTART_CLIENT_ID=your_client_id
set DEVIANTART_CLIENT_SECRET=your_client_secret
set DEVIANTART_REFRESH_TOKEN=your_refresh_token

# 启动
node index.js
```

## 在 Claude Code 中使用

在 Claude Code 的 MCP 配置文件（`claude_settings.json`）中添加以下配置：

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

配置完成后，在对话中直接使用即可，例如：
- "下载 deviantart 用户 xxx 的所有图片"
- "搜索 deviantart 上 cyberpunk 主题的作品"

## 环境变量

| 变量 | 说明 |
|---|---|
| `DEVIANTART_CLIENT_ID` | DeviantArt 应用的 Client ID |
| `DEVIANTART_CLIENT_SECRET` | DeviantArt 应用的 Client Secret |
| `DEVIANTART_REFRESH_TOKEN` | OAuth2 Refresh Token |
| `HTTPS_PROXY` / `HTTP_PROXY` | （可选）代理地址 |

## 许可证

MIT
