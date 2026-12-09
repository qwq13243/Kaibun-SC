# Kaibun-SC Director MCP Plugin (`kaibun-mcp`)

独立解耦的 Kaibun-SC 导演 MCP Server 与 `SKILL.md`：
- 零外部额外依赖（仅需 Kaibun-SC 现有的 `backend/.venv`）；
- 零数据库直连、零 `.env` 访问，全部通过 `.runtime/connection.json` 调用本机 REST API；
- 支持 Antigravity、Claude Code、Codex、Cursor 等任意标准 MCP 客户端。

## MCP 配置示例

将 `<path-to-Kaibun-SC>` 替换为你的本机仓库绝对路径（macOS/Linux 使用 `backend/.venv/bin/python`）：

```json
{
  "mcpServers": {
    "kaibun-director": {
      "command": "<path-to-Kaibun-SC>/backend/.venv/Scripts/python.exe",
      "args": ["<path-to-Kaibun-SC>/kaibun-mcp/server.py"],
      "env": {
        "KAIBUN_ROOT": "<path-to-Kaibun-SC>"
      }
    }
  }
}
```
