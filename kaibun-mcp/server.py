"""Zero-extra-dependency MCP stdio server for Kaibun-SC Director Plugin.

Speaks standard MCP JSON-RPC 2.0 over stdin/stdout (supports both newline-delimited JSON
and Content-Length framed messages). All actions go through Kaibun-SC's local HTTP API.
"""

from __future__ import annotations

import json
import sys
import traceback
from typing import Any

from client import KaibunClient, KaibunClientError

SERVER_INFO = {"name": "kaibun-director", "version": "0.1.0"}
PROTOCOL_VERSION = "2024-11-05"

TOOLS: list[dict[str, Any]] = [
    {
        "name": "kaibun_list_stories",
        "description": "列出本机 Kaibun-SC 中的故事摘要列表（含 ID、标题、状态与出场人物）。零费用。",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "kaibun_get_story_overview",
        "description": "获取单篇故事的精简概览、出场角色表（含声线/Spine 状态）、各幕摘要、当前字幕主题、近期导演撤销记录与 base_fingerprint。零费用。",
        "inputSchema": {
            "type": "object",
            "properties": {"story_id": {"type": "string", "description": "32位十六进制故事 ID"}},
            "required": ["story_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "kaibun_get_scene_script",
        "description": "获取指定幕的完整双语台词（ja + zh）、演出模型已选的基础姿态摘要、可见角色、已有精细演出配置与上一幕结尾站位。保持整幕完整戏剧视野。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "story_id": {"type": "string"},
                "scene_index": {"type": "integer", "minimum": 0, "description": "幕索引，从 0 开始"},
            },
            "required": ["story_id", "scene_index"],
            "additionalProperties": False,
        },
    },
    {
        "name": "kaibun_get_voice_cue_catalog",
        "description": "按需获取当前配音模型支持的 Fish Studio 语音情绪标签分组清单（柔和/开心/害羞/低落/激动/副语言等）。",
        "inputSchema": {"type": "object", "properties": {}, "additionalProperties": False},
    },
    {
        "name": "kaibun_import_json_script",
        "description": "校验并导入标准 kaibun-script-v1 JSON 剧本。默认使用 ready_local 模式直通入库（零剧本模型费、零配音费），返回故事 ID 与 base_fingerprint。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "content": {"type": "string", "description": "标准 JSON 剧本字符串"},
                "filename": {"type": "string", "default": "agent-script.json"},
                "mode": {"type": "string", "enum": ["ready_local", "tune"], "default": "ready_local"},
                "outfit_mode": {
                    "type": "string",
                    "enum": ["default", "story", "spring", "summer", "autumn", "winter"],
                    "default": "default",
                },
            },
            "required": ["content"],
            "additionalProperties": False,
        },
    },
    {
        "name": "kaibun_run_staging",
        "description": "调用 Kaibun-SC 现有演出模型自动完成服装、场景背景与整句 Spine 身体/表情预设（零 Fish 配音费用）。建议在细节精修前执行一次。",
        "inputSchema": {
            "type": "object",
            "properties": {"story_id": {"type": "string"}},
            "required": ["story_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "kaibun_direct_scene",
        "description": (
            "对单幕进行稀疏批量细节精修（零外部 API 费用，自动生成可撤销 history_id）。支持："
            "1) segment_splits / performance_segments（同一句话内细微表情与旁听微反应分段，不切音频）；"
            "2) stage_actions（角色级合并：slot 平移、depth/target_depth 景深移动、enter 入场、motion 句首动作及连续时长幅度）；"
            "3) actor_states（角色级合并听众反应）；"
            "4) line_transition（单句前停顿/淡入淡出）；"
            "5) voice_cue / voice_text_override（高光句 Fish 语气标签，仅在用户需要新配音时修改）。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "story_id": {"type": "string"},
                "scene_index": {"type": "integer", "minimum": 0},
                "base_fingerprint": {"type": "string", "description": "正式提交必填，防覆盖并发修改"},
                "dry_run": {"type": "boolean", "default": False},
                "lines": {
                    "type": "array",
                    "description": "仅列出需要精修的戏眼句补丁",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "emotion": {"type": "string", "enum": ["calm", "happy", "shy", "surprised", "sad", "angry", "thinking"]},
                            "voice_cue": {"type": ["string", "null"]},
                            "voice_text_override": {"type": ["string", "null"]},
                            "confirm_voice_override": {"type": "boolean"},
                            "stage_actions": {"type": ["object", "null"]},
                            "actor_states": {"type": ["object", "null"]},
                            "performance_segments": {"type": ["array", "null"]},
                            "segment_splits": {
                                "type": ["array", "null"],
                                "description": "紧凑锚点分段：除末段外填 ja_before/ja_end（及可选 zh_before/zh_end）与 emotion/actor_states，由服务端精确切片防抄错字",
                            },
                            "line_transition": {
                                "type": ["object", "null"],
                                "properties": {
                                    "transition": {"type": "string", "enum": ["cut", "pause", "fade", "none"]},
                                    "duration": {"type": "string", "enum": ["short", "medium", "long"]},
                                },
                            },
                            "expression": {"type": ["string", "null"]},
                            "body_action": {"type": ["string", "null"]},
                            "clear_stage": {"type": "boolean"},
                            "clear_voice_cue": {"type": "boolean"},
                            "clear_segments": {"type": "boolean"},
                            "clear_transition": {"type": "boolean"},
                        },
                        "required": ["id"],
                    },
                },
            },
            "required": ["story_id", "scene_index", "lines"],
            "additionalProperties": False,
        },
    },
    {
        "name": "kaibun_undo_direct",
        "description": "按 history_id 安全撤销指定批次的导演编排；若期间存在人工修改且 force=false，会保留历史并返回冲突列表与最新 base_fingerprint。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "story_id": {"type": "string"},
                "history_id": {"type": "string"},
                "base_fingerprint": {"type": "string"},
                "force": {"type": "boolean", "default": False},
            },
            "required": ["story_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "kaibun_dialogue_themes",
        "description": "查看可用字幕框样式（action='list'）或为作品绑定指定字幕框样式（action='set_story'，传 null 则跟随全局默认）。",
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["list", "set_story"]},
                "story_id": {"type": "string"},
                "theme_id": {"type": ["string", "null"]},
            },
            "required": ["action"],
            "additionalProperties": False,
        },
    },
    {
        "name": "kaibun_audit_story",
        "description": "纯离线规则体检（0 外部调用）：检查空译文、待复核旧配音、分段合法性、连续堆叠动作、未拉回的特写、站位撞车、长字幕溢出风险与精确 UTF-8 字节配音预算。",
        "inputSchema": {
            "type": "object",
            "properties": {"story_id": {"type": "string"}},
            "required": ["story_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "kaibun_render_preview_sheet",
        "description": (
            "离线调用与 MP4 100% 同源的 Playwright 渲染审片图（不编码视频、0 配音费），返回本地图片路径供视觉检查。"
            "默认 output_mode='sheet' 拼 2x2/3x2 带角标联系表（自动把句内分段的段1与末段并排对照）；"
            "需要细抠微表情或字体边缘时可设 output_mode='full' 与 crop='face'|'subtitle'。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "story_id": {"type": "string"},
                "scene_index": {"type": "integer", "minimum": 0, "default": 0},
                "items": {
                    "type": "array",
                    "maxItems": 6,
                    "items": {
                        "type": "object",
                        "properties": {
                            "line_id": {"type": "string"},
                            "segment_index": {"type": "integer", "minimum": 0, "default": 0},
                        },
                        "required": ["line_id"],
                    },
                },
                "max_tiles": {"type": "integer", "minimum": 1, "maximum": 6, "default": 4},
                "output_mode": {"type": "string", "enum": ["sheet", "full"], "default": "sheet"},
                "crop": {"type": "string", "enum": ["none", "face", "subtitle"], "default": "none"},
            },
            "required": ["story_id"],
            "additionalProperties": False,
        },
    },
    {
        "name": "kaibun_export_video",
        "description": (
            "控制本地 MP4 导出（action: start/status/stop/verify_frames）。"
            "start 默认禁用隐式自动补音（allow_voice_synthesis=false），若缺少配音会返回缺失列表，除非显式传 mute_missing_audio=true 导出静音占位版。"
            "verify_frames 可从已导出 MP4 抽取多时刻验证拼图供终验。"
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "action": {"type": "string", "enum": ["start", "status", "stop", "verify_frames"]},
                "story_id": {"type": "string"},
                "scene": {"type": ["integer", "null"], "description": "可选：只导出指定幕（从 0 开始）"},
                "mute_missing_audio": {"type": "boolean", "default": False},
                "count": {"type": "integer", "minimum": 1, "maximum": 6, "default": 4},
            },
            "required": ["action", "story_id"],
            "additionalProperties": False,
        },
    },
]


def handle_tool_call(client: KaibunClient, name: str, args: dict[str, Any]) -> Any:
    if name == "kaibun_list_stories":
        return client.list_stories()

    if name == "kaibun_get_story_overview":
        return client.get_story_overview(args["story_id"])

    if name == "kaibun_get_scene_script":
        return client.get_scene_script(args["story_id"], int(args["scene_index"]))

    if name == "kaibun_get_voice_cue_catalog":
        return client.request("GET", "/voice-cues")

    if name == "kaibun_import_json_script":
        body = {
            "content": args["content"],
            "filename": args.get("filename") or "agent-script.json",
            "mode": args.get("mode") or "ready_local",
            "outfit_mode": args.get("outfit_mode") or "default",
        }
        story = client.request("POST", "/scripts/import-json", json_body=body)
        return {
            "ok": True,
            "story_id": story.get("id"),
            "title": story.get("title"),
            "status": story.get("status"),
            "base_fingerprint": story.get("base_fingerprint"),
            "scene_count": len(story.get("scenes") or []),
        }

    if name == "kaibun_run_staging":
        return client.request("POST", f"/stories/{args['story_id']}/prepare-staging", json_body={}, timeout=300.0)

    if name == "kaibun_direct_scene":
        payload: dict[str, Any] = {
            "dry_run": bool(args.get("dry_run", False)),
            "compact": True,
            "source": "agent",
            "lines": args["lines"],
        }
        if args.get("base_fingerprint"):
            payload["base_fingerprint"] = args["base_fingerprint"]
        return client.request("POST", f"/stories/{args['story_id']}/scenes/{int(args['scene_index'])}/direct", json_body=payload)

    if name == "kaibun_undo_direct":
        payload = {
            "force": bool(args.get("force", False)),
            "compact": True,
        }
        if args.get("history_id"):
            payload["history_id"] = args["history_id"]
        if args.get("base_fingerprint"):
            payload["base_fingerprint"] = args["base_fingerprint"]
        return client.request("POST", f"/stories/{args['story_id']}/direct/undo", json_body=payload)

    if name == "kaibun_dialogue_themes":
        action = args["action"]
        if action == "list":
            data = client.request("GET", "/dialogue-themes")
            return {
                "default_theme_id": data.get("default_theme_id"),
                "shiny_assets_ready": data.get("shiny_assets_ready"),
                "themes": [
                    {
                        "id": t.get("id"),
                        "name": t.get("name"),
                        "builtin": bool(t.get("builtin")),
                        "locked": bool(t.get("locked")),
                        "enabled": bool(t.get("enabled")),
                        "language": (t.get("text") or {}).get("language"),
                    }
                    for t in (data.get("themes") or [])
                ],
            }
        if action == "set_story":
            sid = args.get("story_id")
            if not sid:
                raise KaibunClientError("action='set_story' 时必须提供 story_id")
            story = client.request("POST", f"/stories/{sid}/dialogue-theme", json_body={"theme_id": args.get("theme_id")})
            return {
                "ok": True,
                "story_id": sid,
                "dialogue_theme_id": story.get("dialogue_theme_id"),
                "base_fingerprint": story.get("base_fingerprint"),
            }
        raise KaibunClientError(f"未知 action: {action}")

    if name == "kaibun_audit_story":
        return client.request("GET", f"/stories/{args['story_id']}/audit")

    if name == "kaibun_render_preview_sheet":
        body = {
            "scene_index": int(args.get("scene_index", 0)),
            "max_tiles": int(args.get("max_tiles", 4)),
            "output_mode": args.get("output_mode") or "sheet",
            "crop": args.get("crop") or "none",
        }
        if args.get("items"):
            body["items"] = args["items"]
        return client.request("POST", f"/stories/{args['story_id']}/preview-sheet", json_body=body, timeout=120.0)

    if name == "kaibun_export_video":
        action = args["action"]
        sid = args["story_id"]
        scene = args.get("scene")
        params: dict[str, Any] = {}
        if scene is not None:
            params["scene"] = int(scene)
        if action == "start":
            params["allow_voice_synthesis"] = "false"
            if args.get("mute_missing_audio"):
                params["mute_missing_audio"] = "true"
            return client.request("POST", f"/stories/{sid}/export", params=params, json_body={})
        if action == "status":
            if args.get("mute_missing_audio"):
                params["allow_muted"] = "true"
            return client.request("GET", f"/stories/{sid}/export", params=params)
        if action == "stop":
            return client.request("POST", f"/stories/{sid}/export/stop", params=params, json_body={})
        if action == "verify_frames":
            body = {"scene": scene, "count": int(args.get("count", 4))}
            return client.request("POST", f"/stories/{sid}/export-frames", json_body=body, timeout=90.0)
        raise KaibunClientError(f"未知导出 action: {action}")

    raise KaibunClientError(f"未知工具：{name}")


def _write_message(msg: dict[str, Any], framed: bool) -> None:
    raw = json.dumps(msg, ensure_ascii=False).encode("utf-8")
    out = sys.stdout.buffer
    if framed:
        header = f"Content-Length: {len(raw)}\r\n\r\n".encode("ascii")
        out.write(header + raw)
    else:
        out.write(raw + b"\n")
    out.flush()


def _read_message() -> tuple[dict[str, Any] | None, bool]:
    inp = sys.stdin.buffer
    while True:
        line = inp.readline()
        if not line:
            return None, False
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.lower().startswith(b"content-length:"):
            length = int(stripped.split(b":", 1)[1].strip())
            # Consume remaining headers until blank line
            while True:
                h = inp.readline()
                if not h or h in (b"\r\n", b"\n"):
                    break
            body = inp.read(length)
            return json.loads(body.decode("utf-8")), True
        return json.loads(stripped.decode("utf-8")), False


def run_stdio_server() -> None:
    client = KaibunClient()
    while True:
        try:
            req, framed = _read_message()
        except Exception:
            sys.stderr.write(traceback.format_exc())
            sys.stderr.flush()
            continue
        if req is None:
            break

        method = req.get("method")
        req_id = req.get("id")
        params = req.get("params") or {}

        # Notifications have no id and expect no reply.
        if req_id is None:
            continue

        try:
            if method == "initialize":
                result = {
                    "protocolVersion": params.get("protocolVersion") or PROTOCOL_VERSION,
                    "capabilities": {"tools": {"listChanged": False}},
                    "serverInfo": SERVER_INFO,
                }
            elif method == "ping":
                result = {}
            elif method == "tools/list":
                result = {"tools": TOOLS}
            elif method == "tools/call":
                tname = params.get("name", "")
                targs = params.get("arguments") or {}
                try:
                    data = handle_tool_call(client, tname, targs)
                    result = {
                        "content": [{"type": "text", "text": json.dumps(data, ensure_ascii=False, indent=2)}],
                        "isError": False,
                    }
                except KaibunClientError as err:
                    result = {
                        "content": [{"type": "text", "text": str(err)}],
                        "isError": True,
                    }
            else:
                _write_message(
                    {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": f"Method not found: {method}"}},
                    framed,
                )
                continue

            _write_message({"jsonrpc": "2.0", "id": req_id, "result": result}, framed)
        except Exception as exc:
            sys.stderr.write(traceback.format_exc())
            sys.stderr.flush()
            _write_message(
                {"jsonrpc": "2.0", "id": req_id, "error": {"code": -32603, "message": str(exc)}},
                framed,
            )


if __name__ == "__main__":
    run_stdio_server()
