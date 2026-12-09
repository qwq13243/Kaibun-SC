"""Phase 5A Director Agent backend tools: staging-only preparation, deterministic story audit,
export-parity Playwright contact-sheet/crop visual inspection, and exported MP4 frame verification.
"""

from __future__ import annotations

import asyncio
import json
import math
import os
import shutil
import subprocess
import tempfile
import uuid
from copy import deepcopy
from pathlib import Path
from typing import Any, Literal

from fastapi import HTTPException
from PIL import Image, ImageDraw, ImageFont
from pydantic import BaseModel, ConfigDict, Field

from performance import normalize_segments
from production import cached_audio, voice_inventory, voice_lines, voice_targets
from revisions import fingerprint
from stage_states import scene_shots
from video_export import ffmpeg_path

_PREVIEW_SEM = asyncio.Semaphore(1)
_MAX_PREVIEW_FILES_PER_STORY = 16


def _effective_voice_text(line: dict[str, Any], adapter) -> str:
    """Reuse the exact pure functions from adapter.voice() so UTF-8 byte estimates match actual Fish TTS input."""
    from adapters import story_voice_text
    from character_names import speech_names

    model = getattr(adapter, "tts_model", "s2.1-pro-free")
    return speech_names(story_voice_text(line, model), adapter.characters)


def _estimate_subtitle_overflow(theme: dict[str, Any] | None, zh: str, ja: str) -> bool:
    if not theme or not theme.get("enabled", True):
        return False
    box = theme.get("box") or {}
    tx = theme.get("text") or {}
    lang = tx.get("language", "zh")
    if lang == "ja":
        primary, secondary = (ja or zh or ""), ""
    elif lang == "both" and ja and zh and ja != zh:
        primary, secondary = zh, ja
    else:
        primary, secondary = (zh or ja or ""), ""
    if not primary and not secondary:
        return False
    eff_border = 0 if box.get("mode") == "none" else float(box.get("borderWidth") or 0)
    box_w = max(120.0, (float(box.get("width", 84)) / 100.0) * 1920.0 - 2 * eff_border)
    box_h = max(44.0, (float(box.get("height", 18)) / 100.0) * 1080.0 - 2 * eff_border)
    inner_w = max(120.0, box_w - float(box.get("paddingLeft", 36)) - float(box.get("paddingRight", 36)))
    inner_h = max(36.0, box_h - float(box.get("paddingTop", 18)) - float(box.get("paddingBottom", 18)))
    min_s = max(12, int(tx.get("minFontSize") or 16))
    lh = float(tx.get("lineHeight") or 1.35)
    c_p = max(1, int(inner_w // (min_s * 1.02)))
    lines_p = max(1, math.ceil(len(primary) / c_p))
    lines_s = max(1, math.ceil(len(secondary) / max(1, int(inner_w // (min_s * 0.8))))) if secondary else 0
    needed = (lines_p + lines_s) * min_s * lh + (8 if secondary else 0)
    return needed > inner_h


def audit_story_doc(doc: dict[str, Any], store, adapter) -> dict[str, Any]:
    """Run deterministic offline checks across blockers, direction quality warnings, and UTF-8 voice budget."""
    cast = (doc.get("outline") or {}).get("cast") or []
    scenes = doc.get("scenes") or []
    theme = adapter.dialogue_themes.get(doc.get("dialogue_theme_id")) if hasattr(adapter, "dialogue_themes") else None

    untranslated: list[str] = []
    stale_voice_overrides: list[str] = []
    performance_invalidated: list[str] = []
    invalid_segments: list[dict[str, str]] = []
    warnings: list[dict[str, Any]] = []
    long_subtitle_risks: list[dict[str, Any]] = []

    for s_idx, scene in enumerate(scenes):
        lines = scene.get("lines") or []
        shots = scene_shots(scene, cast, doc["id"])
        motion_streak: dict[str, int] = {}
        close_depth_streak: dict[str, int] = {}

        for line in lines:
            lid = line.get("id", "")
            ja = str(line.get("ja") or "")
            zh = str(line.get("zh") or "")
            if line.get("imported_untranslated") or not ja.strip() or not zh.strip():
                untranslated.append(lid)
            if line.get("voice_override_stale"):
                stale_voice_overrides.append(lid)
            if line.get("performance_invalidated"):
                performance_invalidated.append(lid)
            if line.get("performance_segments"):
                try:
                    normalize_segments(line["performance_segments"], line, set(cast))
                except ValueError as err:
                    invalid_segments.append({"line_id": lid, "reason": str(err)})

            # Voiceless cue check
            if line.get("voice_cue") or line.get("voice_text_override"):
                if not voice_targets(line, adapter):
                    warnings.append({
                        "type": "voiceless_cue",
                        "scene_index": s_idx,
                        "line_id": lid,
                        "message": f"台词 {lid} 配置了语音标签/覆盖，但发言人当前未配置声线，不会产生语音效果",
                    })

            # Subtitle overflow risk under active dialogue theme
            if _estimate_subtitle_overflow(theme, zh, ja):
                long_subtitle_risks.append({
                    "scene_index": s_idx,
                    "line_id": lid,
                    "zh_len": len(zh),
                    "ja_len": len(ja),
                })

            shot = shots.get(lid) or {}
            visible = shot.get("cast") or []
            motions = shot.get("stageMotion") or {}
            # Slot collision among visible actors with explicit non-auto slots
            slot_owners: dict[str, list[str]] = {}
            for cid in visible:
                m = motions.get(cid) or {}
                slot = m.get("slot", "auto")
                if slot != "auto":
                    slot_owners.setdefault(slot, []).append(cid)
                if m.get("motion", "none") != "none":
                    motion_streak[cid] = motion_streak.get(cid, 0) + 1
                    if motion_streak[cid] == 3:
                        warnings.append({
                            "type": "consecutive_motion",
                            "scene_index": s_idx,
                            "line_id": lid,
                            "actor": cid,
                            "message": f"角色 {cid} 在台词 {lid} 处已连续 3 句触发句首动作，建议留白保持自然",
                        })
                else:
                    motion_streak[cid] = 0

                depth = m.get("depth", "normal")
                if depth in ("near", "closeup"):
                    close_depth_streak[cid] = close_depth_streak.get(cid, 0) + 1
                    if close_depth_streak[cid] == 6:
                        warnings.append({
                            "type": "unreturned_depth",
                            "scene_index": s_idx,
                            "line_id": lid,
                            "actor": cid,
                            "message": f"角色 {cid} 已连续 6 句停留在 {depth} 景深，请确认是否需要在情绪回落后拉回 normal",
                        })
                else:
                    close_depth_streak[cid] = 0

            for slot, owners in slot_owners.items():
                if len(owners) > 1:
                    warnings.append({
                        "type": "slot_collision",
                        "scene_index": s_idx,
                        "line_id": lid,
                        "slot": slot,
                        "actors": owners,
                        "message": f"台词 {lid} 中 {', '.join(owners)} 同时固定在 {slot} 站位，可能严重重叠",
                    })

    targets, ready = voice_inventory(store, adapter, doc)
    missing_targets = [t for t in targets if t["id"] not in ready]
    missing_utf8_bytes = sum(len(_effective_voice_text(t, adapter).encode("utf-8")) for t in missing_targets)
    missing_line_ids = list(dict.fromkeys(t["id"].split("~")[0] for t in missing_targets))

    blockers = {
        "untranslated": untranslated,
        "stale_voice_overrides": stale_voice_overrides,
        "performance_invalidated": performance_invalidated,
        "invalid_segments": invalid_segments,
    }
    has_blockers = any(bool(v) for v in blockers.values())

    return {
        "story_id": doc["id"],
        "status": doc.get("status"),
        "base_fingerprint": fingerprint(doc),
        "ok": not has_blockers,
        "blockers": blockers,
        "warnings": warnings[:40],
        "warning_count": len(warnings),
        "long_subtitle_risks": long_subtitle_risks[:20],
        "dialogue_theme_id": theme["id"] if theme else None,
        "voice_budget": {
            "tts_configured": bool(getattr(adapter, "tts_key", "")),
            "tts_model": getattr(adapter, "tts_model", "s2.1-pro-free"),
            "total_tracks": len(targets),
            "cached_tracks": len(ready),
            "missing_tracks": len(missing_targets),
            "missing_line_ids": missing_line_ids,
            "missing_utf8_bytes": missing_utf8_bytes,
        },
    }


def _select_auto_preview_items(doc: dict[str, Any], scene_index: int, max_tiles: int) -> list[dict[str, Any]]:
    scene = doc["scenes"][scene_index]
    lines = [l for l in (scene.get("lines") or []) if l.get("speaker") != "narrator"]
    if not lines:
        return []
    cast = (doc.get("outline") or {}).get("cast") or []
    shots = scene_shots(scene, cast, doc["id"])
    picked: list[dict[str, Any]] = []
    seen: set[tuple[str, int]] = set()

    def add(lid: str, seg_idx: int, reason: str):
        if len(picked) >= max_tiles or (lid, seg_idx) in seen:
            return
        seen.add((lid, seg_idx))
        picked.append({"line_id": lid, "segment_index": seg_idx, "reason": reason})

    # 1. Pairwise frames for lines with performance_segments (seg 0 vs last seg) so micro-expression transitions are visually verified!
    for line in lines:
        segs = line.get("performance_segments") or []
        if len(segs) >= 2:
            add(line["id"], 0, "句内分段-前段")
            add(line["id"], len(segs) - 1, f"句内分段-第{len(segs)}段")
            if len(picked) >= max_tiles - 1:
                break

    # 2. Lines with explicit stage_actions (depth_shift / slot / enter / motion)
    for line in lines:
        if line.get("stage_actions"):
            add(line["id"], 0, "舞台演出改动")

    # 3. Densest multi-actor shot & longest subtitle line
    by_cast = max(lines, key=lambda l: len((shots.get(l["id"]) or {}).get("cast") or []))
    add(by_cast["id"], 0, "最多同框人数")
    by_len = max(lines, key=lambda l: len(str(l.get("zh") or "")) + len(str(l.get("ja") or "")))
    add(by_len["id"], 0, "最长台词排版")

    # 4. Opening & closing lines if slots remain
    add(lines[0]["id"], 0, "本幕首句")
    add(lines[-1]["id"], 0, "本幕尾句")
    return picked[:max_tiles]


def _load_header_font(size: int = 18):
    for candidate in (
        r"C:\Windows\Fonts\msyh.ttc",
        r"C:\Windows\Fonts\msyhbd.ttc",
        r"C:\Windows\Fonts\simhei.ttf",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    ):
        if Path(candidate).is_file():
            try:
                return ImageFont.truetype(candidate, size=size)
            except OSError:
                continue
    return ImageFont.load_default()


def _compose_contact_sheet(tiles: list[tuple[Path, str]], out_path: Path) -> Path:
    if not tiles:
        raise ValueError("没有可拼接的预览帧")
    n = len(tiles)
    cols = 1 if n == 1 else (2 if n <= 4 else 3)
    rows = math.ceil(n / cols)
    tile_w, tile_h = (1280, 720) if cols == 1 else (960, 540) if cols == 2 else (640, 360)
    header_h = 36
    font = _load_header_font(18 if cols <= 2 else 15)
    canvas = Image.new("RGB", (cols * tile_w, rows * (tile_h + header_h)), (18, 22, 30))
    draw = ImageDraw.Draw(canvas)

    for idx, (img_path, label) in enumerate(tiles):
        r, c = divmod(idx, cols)
        x0 = c * tile_w
        y0 = r * (tile_h + header_h)
        draw.rectangle([x0, y0, x0 + tile_w, y0 + header_h], fill=(30, 36, 48))
        draw.text((x0 + 12, y0 + 7), label, fill=(241, 245, 249), font=font)
        with Image.open(img_path) as im:
            resized = im.convert("RGB").resize((tile_w, tile_h), Image.Resampling.LANCZOS)
            canvas.paste(resized, (x0, y0 + header_h))
    out_path.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out_path, format="JPEG", quality=88)
    return out_path


def _crop_frame(src: Path, out_path: Path, crop: str) -> Path:
    with Image.open(src) as im:
        rgb = im.convert("RGB")
        w, h = rgb.size
        if crop == "subtitle":
            box = (0, int(h * 0.62), w, h)
        elif crop == "face":
            box = (int(w * 0.12), 0, int(w * 0.88), int(h * 0.68))
        else:
            box = (0, 0, w, h)
        rgb.crop(box).save(out_path, format="PNG")
    return out_path


def _prune_old_previews(preview_dir: Path) -> None:
    if not preview_dir.is_dir():
        return
    files = sorted((p for p in preview_dir.iterdir() if p.is_file()), key=lambda p: p.stat().st_mtime, reverse=True)
    for stale in files[_MAX_PREVIEW_FILES_PER_STORY:]:
        stale.unlink(missing_ok=True)


class PreviewItemSpec(BaseModel):
    model_config = ConfigDict(extra="forbid")

    line_id: str = Field(min_length=1, max_length=64)
    segment_index: int = Field(default=0, ge=0, le=19)


class PreviewSheetRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scene_index: int = Field(default=0, ge=0, le=63)
    items: list[PreviewItemSpec] | None = Field(default=None, max_length=6)
    max_tiles: int = Field(default=4, ge=1, le=6)
    output_mode: Literal["sheet", "full"] = "sheet"
    crop: Literal["none", "face", "subtitle"] = "none"


class ExportFramesRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    scene: int | None = None
    count: int = Field(default=4, ge=1, le=6)


def install_director_tool_routes(app, store, adapter, author, exports, story_or_404, presentation):
    root = Path(__file__).resolve().parents[1]

    @app.get("/stories/{id}/audit")
    async def audit_story(id: str):
        doc = story_or_404(id)
        return await asyncio.to_thread(audit_story_doc, doc, store, adapter)

    @app.post("/stories/{id}/prepare-staging")
    async def prepare_staging_only(id: str):
        """Run ONLY the automated staging model (outfits + backgrounds + Spine presets) with ZERO Fish TTS calls."""
        doc = story_or_404(id)
        if author.busy(id) or any(
            job.get("status") == "working"
            for key, job in exports.jobs.items()
            if key == id or key.startswith(id + "-scene-")
        ):
            raise HTTPException(409, "请先停止当前制作或导出")
        if not doc.get("outline") or not doc.get("scenes"):
            raise HTTPException(409, "请先完成剧本生成或导入")

        # Run staging model (reuses existing scene_plan cache & PresetDirector; zero Fish TTS!).
        if hasattr(adapter, "prepare_scene_production"):
            try:
                await adapter.prepare_scene_production(doc)
            except Exception as err:
                raise HTTPException(502, f"演出模型准备未完成：{err}") from None
        else:
            cast = (doc.get("outline") or {}).get("cast") or []
            for scene in doc["scenes"]:
                outfits = scene.setdefault("outfits", {})
                for cid in cast:
                    chosen = (doc.get("requested_outfits") or {}).get(cid) or getattr(adapter.characters.get(cid), "default_outfit", None)
                    if chosen and adapter.outfit(cid, chosen):
                        outfits.setdefault(cid, chosen)
                scene.setdefault("background", None)
                scene.setdefault("background_changes", {})

        targets, ready = voice_inventory(store, adapter, doc)
        doc["production"] = dict(
            voices_done=len(ready),
            voices_total=len(targets),
            staging_done=True,
            staging_scenes_done=len(doc["scenes"]),
            staging_scenes_total=len(doc["scenes"]),
        )
        doc.update(
            tuning=None,
            status="ready",
            phase="基础演出已就绪，可由导演精修细节后按需补齐配音",
            error=None,
            production_version=max(1, int(doc.get("production_version") or 1)),
        )
        store.save(doc)
        return {
            "ok": True,
            "story_id": id,
            "status": doc["status"],
            "base_fingerprint": fingerprint(doc),
            "staging_scenes": len(doc["scenes"]),
            "voices_done": len(ready),
            "voices_total": len(targets),
        }

    @app.post("/stories/{id}/preview-sheet")
    async def render_preview_sheet(id: str, body: PreviewSheetRequest):
        """Render export-parity static frames via Playwright (0 FFmpeg video encoding, 0 Fish TTS)."""
        doc = story_or_404(id)
        scenes = doc.get("scenes") or []
        if not 0 <= body.scene_index < len(scenes):
            raise HTTPException(404, "没有这一幕")
        scene = scenes[body.scene_index]
        by_id = {l["id"]: l for l in (scene.get("lines") or []) if l.get("speaker") != "narrator"}
        if not by_id:
            raise HTTPException(422, "这一幕没有可预览的对白台词")

        if body.items:
            selected = []
            for spec in body.items[: body.max_tiles]:
                if spec.line_id not in by_id:
                    raise HTTPException(422, f"第 {body.scene_index + 1} 幕中没有台词 {spec.line_id}")
                segs = by_id[spec.line_id].get("performance_segments") or []
                if spec.segment_index > 0 and spec.segment_index >= len(segs):
                    raise HTTPException(422, f"台词 {spec.line_id} 没有第 {spec.segment_index + 1} 个演出分段")
                selected.append({"line_id": spec.line_id, "segment_index": spec.segment_index, "reason": "指定镜位"})
        else:
            selected = _select_auto_preview_items(doc, body.scene_index, body.max_tiles)

        if not selected:
            raise HTTPException(422, "没有可渲染的预览镜位")

        node = shutil.which("node")
        if not node:
            raise HTTPException(500, "预览渲染需要 Node.js")

        def _render_sync() -> dict[str, Any]:
            preview_dir = store.directory / "exports" / "previews" / id
            preview_dir.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix="kaibun-preview-") as td:
                tmp_root = Path(td)
                frozen_theme = None
                theme_dir = ""
                if hasattr(adapter, "dialogue_themes"):
                    tdir = tmp_root / "frozen_theme"
                    frozen_theme, _ = adapter.dialogue_themes.freeze_for_export(doc.get("dialogue_theme_id"), tdir)
                    theme_dir = str(tdir.resolve())

                cast = (doc.get("outline") or {}).get("cast") or []
                shots = scene_shots(scene, cast, doc["id"])
                avail_outfits = exports.available_outfits(doc)

                captures = []
                tile_meta = []
                for idx, sel in enumerate(selected):
                    lid = sel["line_id"]
                    seg_idx = sel["segment_index"]
                    line = by_id[lid]
                    frame = shots[lid]
                    item = exports.build_stage_item(
                        doc, scene, line, frame, avail_outfits, frozen_theme,
                        duration=4.0, cue_duration=4.0,
                    )
                    # Settle long enough for Spine mixDuration and any enter/depth_shift transition to reach target state.
                    max_dur = 550
                    for m in (frame.get("stageMotion") or {}).values():
                        if m.get("enter") not in (None, "none"):
                            max_dur = max(max_dur, int(m.get("enter_duration") or 900) + 120)
                        if m.get("motion") not in (None, "none"):
                            max_dur = max(max_dur, int(m.get("motion_duration") or 600) + 120)
                    raw_png = tmp_root / f"frame_{idx}.png"
                    captures.append({
                        "item": item,
                        "segmentIndex": seg_idx,
                        "settleMs": min(2400, max_dur),
                        "outPath": str(raw_png),
                    })
                    segs = line.get("performance_segments") or []
                    seg_tag = f" [seg {seg_idx + 1}/{len(segs)}]" if segs else ""
                    label = f"S{body.scene_index + 1} {lid}{seg_tag} | {item['speakerName']} ({sel['reason']})"
                    tile_meta.append((raw_png, label, lid, seg_idx, sel["reason"]))

                custom_dir = str(adapter.custom_characters.directory.resolve()) if hasattr(adapter, "custom_characters") else ""
                flags = 0x08000000 if os.name == "nt" else 0
                proc = subprocess.run(
                    [
                        node,
                        str(root / "backend" / "preview_render.cjs"),
                        str(root),
                        str(adapter.asset_root.resolve()),
                        str((adapter.backgrounds.directory / "originals").resolve()),
                        custom_dir,
                        theme_dir,
                    ],
                    input=json.dumps({"captures": captures}, ensure_ascii=False).encode("utf-8"),
                    capture_output=True,
                    timeout=90,
                    creationflags=flags,
                )
                if proc.returncode != 0:
                    err_text = proc.stderr.decode("utf-8", errors="replace").strip()[-400:]
                    raise RuntimeError(f"离线预览渲染失败：{err_text}")

                tag = uuid.uuid4().hex[:8]
                output_files: list[str] = []
                if body.output_mode == "full" or (len(tile_meta) == 1 and body.crop != "none"):
                    for idx, (raw_png, _label, lid, seg_idx, _reason) in enumerate(tile_meta):
                        dest = preview_dir / f"s{body.scene_index}_{lid}_seg{seg_idx}_{body.crop}_{tag}.png"
                        _crop_frame(raw_png, dest, body.crop)
                        output_files.append(str(dest.resolve()))
                else:
                    sheet_path = preview_dir / f"sheet_s{body.scene_index}_{tag}.jpg"
                    _compose_contact_sheet([(p, lbl) for p, lbl, _, _, _ in tile_meta], sheet_path)
                    output_files.append(str(sheet_path.resolve()))
                _prune_old_previews(preview_dir)
                return {
                    "ok": True,
                    "story_id": id,
                    "scene_index": body.scene_index,
                    "output_mode": body.output_mode,
                    "crop": body.crop,
                    "files": output_files,
                    "tiles": [
                        {"line_id": lid, "segment_index": seg_idx, "label": lbl, "reason": reason}
                        for _, lbl, lid, seg_idx, reason in tile_meta
                    ],
                }

        async with _PREVIEW_SEM:
            try:
                return await asyncio.to_thread(_render_sync)
            except Exception as err:
                raise HTTPException(500, str(err)) from None

    @app.post("/stories/{id}/export-frames")
    async def extract_export_frames(id: str, body: ExportFramesRequest):
        """Extract verification frames from an already-exported MP4 into a single labeled contact sheet."""
        doc = story_or_404(id)
        if body.scene is not None:
            if not 0 <= body.scene < len(doc.get("scenes") or []):
                raise HTTPException(404, "没有这一幕")
            doc = dict(doc, export_id=f"{doc['id']}-scene-{body.scene}", scenes=[doc["scenes"][body.scene]])
        mp4_path = exports.output_path(doc)
        if not mp4_path.is_file() or not mp4_path.stat().st_size:
            raise HTTPException(404, "还没有可抽帧的已导出视频，请先导出 MP4")

        def _extract_sync() -> dict[str, Any]:
            exe = ffmpeg_path()
            flags = 0x08000000 if os.name == "nt" else 0
            # Probe duration via ffmpeg stderr
            probe = subprocess.run([exe, "-i", str(mp4_path)], capture_output=True, text=True, creationflags=flags)
            import re
            m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", probe.stderr or "")
            dur = (int(m.group(1)) * 3600 + int(m.group(2)) * 60 + float(m.group(3))) if m else 4.0
            n = max(1, min(6, body.count))
            timestamps = [round(max(0.3, min(dur - 0.25, dur * ((i + 0.5) / n))), 2) for i in range(n)]
            preview_dir = store.directory / "exports" / "previews" / id
            preview_dir.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix="kaibun-mp4check-") as td:
                tiles = []
                for idx, ts in enumerate(timestamps):
                    frame_p = Path(td) / f"f{idx}.png"
                    subprocess.run(
                        [exe, "-y", "-v", "error", "-ss", str(ts), "-i", str(mp4_path), "-frames:v", "1", str(frame_p)],
                        check=True,
                        capture_output=True,
                        creationflags=flags,
                    )
                    if frame_p.is_file() and frame_p.stat().st_size:
                        tiles.append((frame_p, f"MP4 t={ts:.2f}s / {dur:.2f}s"))
                out_sheet = preview_dir / f"mp4_verify_{uuid.uuid4().hex[:8]}.jpg"
                _compose_contact_sheet(tiles, out_sheet)
                _prune_old_previews(preview_dir)
                return {
                    "ok": True,
                    "mp4_path": str(mp4_path.resolve()),
                    "duration_sec": round(dur, 2),
                    "sheet_path": str(out_sheet.resolve()),
                    "timestamps": timestamps,
                }

        try:
            return await asyncio.to_thread(_extract_sync)
        except Exception as err:
            raise HTTPException(500, f"成片抽帧失败：{err}") from None
