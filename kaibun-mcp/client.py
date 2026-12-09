"""Thin local HTTP client for Kaibun-SC REST API.

Never opens SQLite directly and never reads .env secrets.
Discovers the running backend solely from <KAIBUN_ROOT>/.runtime/connection.json.
"""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx


class KaibunClientError(RuntimeError):
    """User-actionable local API or connection error."""


class KaibunClient:
    def __init__(self, root: Path | None = None):
        env_root = os.environ.get("KAIBUN_ROOT")
        self.root = Path(root or env_root or Path(__file__).resolve().parents[1]).resolve()
        self.connection_file = self.root / ".runtime" / "connection.json"

    def _connection(self) -> tuple[str, str]:
        if not self.connection_file.is_file():
            raise KaibunClientError(
                f"未找到运行中的 Kaibun-SC 连接信息（{self.connection_file}）。请先在 {self.root} 启动 start.py。"
            )
        try:
            data = json.loads(self.connection_file.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise KaibunClientError(f"无法读取 Kaibun-SC 连接文件：{exc}") from None
        url = str(data.get("url") or "").rstrip("/")
        token = str(data.get("token") or "")
        if not url or not token:
            raise KaibunClientError("Kaibun-SC 连接文件缺少 url 或 token，请重启 start.py。")
        endpoint = urlsplit(url)
        if (
            endpoint.scheme != "http"
            or endpoint.hostname not in {"127.0.0.1", "localhost", "::1"}
            or endpoint.username is not None
            or endpoint.password is not None
        ):
            raise KaibunClientError("Kaibun-SC 连接地址必须是本机 HTTP 服务。")
        return url, token

    def request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: dict[str, Any] | None = None,
        timeout: float = 120.0,
    ) -> Any:
        url, token = self._connection()
        target = f"{url}/{path.lstrip('/')}"
        headers = {"x-kaibun-token": token}
        try:
            # This service is loopback-only, including when Codex is using a system proxy.
            with httpx.Client(timeout=timeout, trust_env=False) as client:
                resp = client.request(method, target, params=params, json=json_body, headers=headers)
        except httpx.ConnectError:
            raise KaibunClientError(
                f"无法连接到本机 Kaibun-SC 后端（{url}）。请确认 start.py 正在运行。"
            ) from None
        except httpx.TimeoutException:
            raise KaibunClientError(f"请求 Kaibun-SC 接口超时：{method} {path}") from None

        try:
            payload = resp.json()
        except ValueError:
            payload = {"detail": resp.text[:500]}

        if resp.status_code >= 400:
            detail = payload.get("detail") if isinstance(payload, dict) else str(payload)
            extra = {k: v for k, v in payload.items() if k != "detail"} if isinstance(payload, dict) else {}
            msg = f"HTTP {resp.status_code}: {detail}"
            if extra:
                msg += f" | {json.dumps(extra, ensure_ascii=False)}"
            raise KaibunClientError(msg)
        return payload

    # --- Compact read projections (preserves dramatic quality while dropping 50k+ UI/asset bloat) ---

    def list_stories(self) -> dict[str, Any]:
        items = self.request("GET", "/stories")
        compact = [
            {
                "id": s.get("id"),
                "title": s.get("title"),
                "status": s.get("status"),
                "phase": s.get("phase"),
                "cast": s.get("cast") or [],
                "pinned": bool(s.get("pinned")),
                "created_at": s.get("created_at"),
            }
            for s in (items or [])
        ]
        return {"count": len(compact), "stories": compact}

    def get_story_overview(self, story_id: str) -> dict[str, Any]:
        story = self.request("GET", f"/stories/{story_id}")
        catalog = self.request("GET", "/characters")
        char_by_id = {c["id"]: c for c in (catalog or []) if isinstance(c, dict) and c.get("id")}
        outline = story.get("outline") or {}
        cast_rows = []
        for cid in outline.get("cast") or []:
            c = char_by_id.get(cid) or {}
            cast_rows.append({
                "id": cid,
                "name": c.get("name") or cid,
                "short_name": c.get("short_name") or c.get("name") or cid,
                "has_voice": bool(c.get("has_voice")),
                "has_spine": bool(c.get("has_spine") or c.get("default_outfit")),
                "is_custom": bool(c.get("is_custom")),
            })
        scene_rows = []
        for idx, sc in enumerate(story.get("scenes") or []):
            lines = sc.get("lines") or []
            directed_lines = sum(1 for l in lines if l.get("stage_actions") or l.get("performance_segments") or l.get("voice_cue") or l.get("voice_text_override"))
            scene_rows.append({
                "index": idx,
                "place": sc.get("place"),
                "line_count": len(lines),
                "directed_lines": directed_lines,
                "staging_ready": bool(sc.get("scene_plan") or sc.get("performance_plan") or "background" in sc),
                "background": sc.get("background"),
                "transition": sc.get("transition", "cut"),
            })
        history = [
            {"id": h.get("id"), "scene_index": h.get("scene_index"), "source": h.get("source"), "lines": len(h.get("entries") or [])}
            for h in (story.get("direction_history") or [])[-5:]
            if isinstance(h, dict)
        ]
        return {
            "id": story.get("id"),
            "title": story.get("title"),
            "premise": story.get("premise"),
            "status": story.get("status"),
            "phase": story.get("phase"),
            "base_fingerprint": story.get("base_fingerprint"),
            "dialogue_theme_id": story.get("dialogue_theme_id"),
            "cast": cast_rows,
            "guests": outline.get("guests") or [],
            "scenes": scene_rows,
            "production": story.get("production"),
            "recent_direction_history": history,
        }

    def get_scene_script(self, story_id: str, scene_index: int) -> dict[str, Any]:
        """Return FULL bilingual script of one scene (ja + zh) plus staging baseline & existing fine-direction."""
        story = self.request("GET", f"/stories/{story_id}")
        scenes = story.get("scenes") or []
        if not 0 <= scene_index < len(scenes):
            raise KaibunClientError(f"作品共有 {len(scenes)} 幕，不存在第 {scene_index} 幕（从 0 开始计数）")
        sc = scenes[scene_index]
        line_tr = sc.get("line_transitions") or {}
        line_tr_len = sc.get("line_transition_lengths") or {}

        # Ending stage positions from previous scene for cross-scene continuity context
        prev_ending: dict[str, Any] | None = None
        if scene_index > 0:
            prev_lines = scenes[scene_index - 1].get("lines") or []
            if prev_lines:
                last_shot = prev_lines[-1].get("shot") or {}
                prev_ending = {
                    "place": scenes[scene_index - 1].get("place"),
                    "cast": last_shot.get("cast") or [],
                    "stage_motion": {
                        cid: {"slot": m.get("slot"), "depth": m.get("depth")}
                        for cid, m in (last_shot.get("stageMotion") or {}).items()
                    },
                }

        compact_lines = []
        for line in sc.get("lines") or []:
            lid = line.get("id")
            shot = line.get("shot") or {}
            poses = shot.get("poses") or {}
            auto_poses = {}
            for cid in shot.get("cast") or []:
                p = poses.get(cid) or {}
                auto_poses[cid] = {
                    "mood": p.get("mood"),
                    "body": p.get("autoBodyAction") or p.get("bodyAction"),
                    "face": p.get("autoFaceAction") or p.get("faceAction"),
                }
            row: dict[str, Any] = {
                "id": lid,
                "speaker": line.get("speaker"),
                "emotion": line.get("emotion"),
                "ja": line.get("ja"),
                "zh": line.get("zh"),
                "visible": shot.get("cast") or [],
                "auto_poses": auto_poses,
            }
            if line.get("speakers"):
                row["speakers"] = line["speakers"]
            if line.get("kind") and line.get("kind") != "dialogue":
                row["kind"] = line["kind"]
            for opt in (
                "voice_cue",
                "voice_text_override",
                "voice_override_stale",
                "stage_actions",
                "actor_states",
                "performance_segments",
                "expression",
                "body_action",
            ):
                if line.get(opt):
                    row[opt] = line[opt]
            if lid in line_tr:
                row["line_transition"] = {"transition": line_tr[lid], "duration": line_tr_len.get(lid, "short")}
            compact_lines.append(row)

        return {
            "story_id": story.get("id"),
            "title": story.get("title"),
            "base_fingerprint": story.get("base_fingerprint"),
            "scene_index": scene_index,
            "place": sc.get("place"),
            "direction": ((story.get("outline") or {}).get("scenes") or [{}])[scene_index].get("direction")
            if scene_index < len((story.get("outline") or {}).get("scenes") or [])
            else None,
            "background": sc.get("background"),
            "transition": sc.get("transition", "cut"),
            "previous_scene_ending": prev_ending,
            "lines": compact_lines,
        }
