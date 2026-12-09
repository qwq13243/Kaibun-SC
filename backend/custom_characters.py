"""Local user-defined characters and per-character portrait/voice overrides.

Stored under KAIBUN_DATA_PATH/custom_characters so user assets and settings stay
out of git and survive code updates.
"""

from __future__ import annotations

import base64
import json
import re
import shutil
import threading
import uuid
from dataclasses import replace
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from typing import Any

from PIL import Image, ImageOps, UnidentifiedImageError

from support.characters import Character
from support.producer import Birthday

PORTRAIT_SLOTS = (
    "default",
    "calm",
    "happy",
    "shy",
    "surprised",
    "sad",
    "angry",
    "thinking",
)
VALID_IMAGE_SLOTS = frozenset((*PORTRAIT_SLOTS, "avatar"))
STAFF_IDS = frozenset({"hazuki", "amai"})
RESERVED_IDS = frozenset({"producer", "narrator"})
VALID_ID = re.compile(r"^[a-z][a-z0-9_-]{1,31}$")
VALID_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_IMAGE_SIDE = 4096
FORMAT_EXT = {"PNG": ".png", "WEBP": ".webp", "JPEG": ".jpg"}
SUPPORTED_REGISTRY_VERSION = 1


class CustomCharacterError(ValueError):
    """Safe, user-facing validation error for custom character operations."""


def normalize_portrait_style(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raw = {}
    try:
        scale = float(raw.get("scale", 1.0))
        if not (scale == scale and abs(scale) != float("inf")):
            scale = 1.0
    except (TypeError, ValueError):
        scale = 1.0
    scale = round(max(0.25, min(3.5, scale)), 2)
    try:
        offset_raw = float(raw.get("offset_y", 0))
        offset_y = int(round(offset_raw)) if (offset_raw == offset_raw and abs(offset_raw) != float("inf")) else 0
    except (TypeError, ValueError):
        offset_y = 0
    offset_y = max(-100, min(120, offset_y))
    flip_x = bool(raw.get("flip_x", False))
    return {"scale": scale, "offset_y": offset_y, "flip_x": flip_x}


def _clean_line(value: Any, limit: int) -> str:
    if not isinstance(value, str):
        return ""
    return " ".join(value.splitlines()).strip()[:limit]


def _clean_speakers(raw: Any, defaults: list[str]) -> list[str]:
    items: list[str] = []
    if isinstance(raw, list):
        for item in raw:
            val = _clean_line(item, 40)
            if val and val not in items:
                items.append(val)
    for item in defaults:
        val = _clean_line(item, 40)
        if val and val not in items:
            items.append(val)
    return items[:20]


def _decode_image(encoded: str) -> tuple[bytes, str]:
    payload = encoded.strip()
    if payload.startswith("data:"):
        _, _, payload = payload.partition(",")
    if len(payload) > int(MAX_IMAGE_BYTES * 1.4):
        raise CustomCharacterError("图片大小需在 8MB 以内")
    try:
        raw = base64.b64decode(payload, validate=True)
    except ValueError:
        raise CustomCharacterError("图片编码无效，请重新选择图片") from None
    if not raw or len(raw) > MAX_IMAGE_BYTES:
        raise CustomCharacterError("图片大小需在 8MB 以内")
    prev_max = Image.MAX_IMAGE_PIXELS
    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_SIDE * MAX_IMAGE_SIDE
    try:
        with Image.open(BytesIO(raw)) as img:
            fmt = (img.format or "").upper()
            if fmt not in FORMAT_EXT:
                raise CustomCharacterError("仅支持 PNG、WebP 或 JPEG 图片")
            width, height = img.size
            if width <= 0 or height <= 0 or width > MAX_IMAGE_SIDE or height > MAX_IMAGE_SIDE:
                raise CustomCharacterError(f"图片分辨率不能超过 {MAX_IMAGE_SIDE}×{MAX_IMAGE_SIDE}")
            img.load()
            fixed = ImageOps.exif_transpose(img)
            out = BytesIO()
            if fmt == "JPEG":
                fixed.convert("RGB").save(out, format="JPEG", quality=90)
            elif fmt == "WEBP":
                fixed.save(out, format="WEBP", quality=90)
            else:
                fixed.save(out, format="PNG")
            return out.getvalue(), FORMAT_EXT[fmt]
    except CustomCharacterError:
        raise
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError):
        raise CustomCharacterError("无法解析图片文件，请换一张 PNG、WebP 或 JPEG 图片") from None
    finally:
        Image.MAX_IMAGE_PIXELS = prev_max


class CustomCharacterStore:
    def __init__(self, directory: Path):
        self.directory = Path(directory).resolve()
        self.directory.mkdir(parents=True, exist_ok=True)
        self.registry_path = self.directory / "registry.json"
        self._lock = threading.RLock()

    def _read_registry(self, *, strict: bool = False) -> dict[str, Any]:
        if not self.registry_path.is_file():
            return {"version": SUPPORTED_REGISTRY_VERSION, "characters": {}, "overrides": {}}
        try:
            data = json.loads(self.registry_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            if strict:
                raise CustomCharacterError("自定义人物配置文件损坏或无法读取，已中止写入以防覆盖原数据") from exc
            return {"version": SUPPORTED_REGISTRY_VERSION, "characters": {}, "overrides": {}}
        if not isinstance(data, dict) or data.get("version", 1) != SUPPORTED_REGISTRY_VERSION:
            if strict:
                raise CustomCharacterError("自定义人物配置版本不受支持，已中止写入以防覆盖原数据")
            return {"version": SUPPORTED_REGISTRY_VERSION, "characters": {}, "overrides": {}}
        return {
            "version": SUPPORTED_REGISTRY_VERSION,
            "characters": data.get("characters") if isinstance(data.get("characters"), dict) else {},
            "overrides": data.get("overrides") if isinstance(data.get("overrides"), dict) else {},
        }

    def _write_registry(self, data: dict[str, Any]) -> None:
        self.directory.mkdir(parents=True, exist_ok=True)
        temp = self.registry_path.with_suffix(f".{uuid.uuid4().hex}.tmp")
        try:
            temp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            temp.replace(self.registry_path)
        finally:
            temp.unlink(missing_ok=True)

    def _resolve_asset(self, rel: str | None) -> Path | None:
        if not isinstance(rel, str) or not rel.strip():
            return None
        path = (self.directory / rel).resolve()
        try:
            path.relative_to(self.directory)
        except ValueError:
            return None
        return path if path.is_file() else None

    def _portraits_map(self, entry: dict[str, Any]) -> tuple[tuple[str, Path], ...]:
        raw = entry.get("portraits")
        if not isinstance(raw, dict):
            return ()
        result: list[tuple[str, Path]] = []
        for slot in PORTRAIT_SLOTS:
            path = self._resolve_asset(raw.get(slot))
            if path is not None:
                result.append((slot, path))
        return tuple(result)

    def asset_path(self, cid: str, slot: str, builtin: dict[str, Character] | None = None) -> Path | None:
        if slot not in VALID_IMAGE_SLOTS:
            return None
        with self._lock:
            reg = self._read_registry()
            entry = reg["characters"].get(cid) or reg["overrides"].get(cid)
            if isinstance(entry, dict):
                rel = entry.get("avatar") if slot == "avatar" else (entry.get("portraits") or {}).get(slot)
                found = self._resolve_asset(rel)
                if found is not None:
                    return found
        if builtin and cid in builtin:
            base = builtin[cid]
            if slot == "avatar":
                return base.avatar if base.avatar and Path(base.avatar).is_file() else None
            base_map = dict(getattr(base, "portraits", ()) or ())
            p = base_map.get(slot)
            if p and Path(p).is_file():
                return Path(p)
        return None

    def override_voice_id(self, cid: str) -> str | None:
        """Return explicit local voice override if configured, else None."""
        with self._lock:
            reg = self._read_registry()
            ov = reg["overrides"].get(cid)
            if isinstance(ov, dict) and isinstance(ov.get("voice_id"), str) and ov["voice_id"].strip():
                return ov["voice_id"].strip()
            return None

    def portrait_urls(self, cid: str, entry: dict[str, Any]) -> dict[str, str]:
        urls: dict[str, str] = {}
        for slot, path in self._portraits_map(entry):
            try:
                version = path.stat().st_mtime_ns
            except OSError:
                version = 0
            urls[slot] = f"/api/kaibun/custom-characters/{cid}/asset/{slot}?v={version}"
        return urls

    def avatar_url(self, cid: str, entry: dict[str, Any]) -> str | None:
        path = self._resolve_asset(entry.get("avatar"))
        if not path:
            return None
        try:
            version = path.stat().st_mtime_ns
        except OSError:
            version = 0
        return f"/api/kaibun/custom-characters/{cid}/asset/avatar?v={version}"

    def build_characters(self, builtin: dict[str, Character]) -> dict[str, Character]:
        """Build complete character table including archived custom characters.

        Archived custom characters stay resolvable by ID for existing stories,
        playback, revision and export, while UI pickers and new-story creation
        filter by `not character.archived`.
        """
        with self._lock:
            reg = self._read_registry()
        merged: dict[str, Character] = {}
        for cid, base in builtin.items():
            role_group = "staff" if cid in STAFF_IDS else "idol"
            override = reg["overrides"].get(cid) if isinstance(reg["overrides"].get(cid), dict) else {}
            voice_id = (
                override["voice_id"].strip()
                if isinstance(override.get("voice_id"), str) and override["voice_id"].strip()
                else base.voice_id
            )
            avatar = self._resolve_asset(override.get("avatar")) or base.avatar
            base_portraits = {slot: Path(p) for slot, p in (getattr(base, "portraits", ()) or ()) if Path(p).is_file()}
            override_portraits = dict(self._portraits_map(override))
            merged_portraits = {**base_portraits, **override_portraits}
            portraits = tuple((slot, merged_portraits[slot]) for slot in PORTRAIT_SLOTS if slot in merged_portraits)
            if override.get("portrait_style"):
                portrait_style = normalize_portrait_style(override.get("portrait_style"))
            elif getattr(base, "portrait_style", None):
                portrait_style = normalize_portrait_style(base.portrait_style)
            else:
                portrait_style = None
            merged[cid] = replace(
                base,
                voice_id=voice_id,
                avatar=avatar,
                is_custom=False,
                archived=False,
                role_group=role_group,
                portraits=portraits,
                portrait_style=portrait_style,
            )

        for cid, entry in reg["characters"].items():
            if not isinstance(entry, dict):
                continue
            if cid in merged or cid in RESERVED_IDS or not VALID_ID.fullmatch(cid):
                continue
            name = _clean_line(entry.get("name"), 40)
            if not name:
                continue
            short_name = _clean_line(entry.get("short_name"), 20) or None
            if short_name == name:
                short_name = None
            name_zh = _clean_line(entry.get("name_zh"), 40) or name
            name_kana = _clean_line(entry.get("name_kana"), 60) or None
            color = entry.get("color") if isinstance(entry.get("color"), str) and VALID_COLOR.fullmatch(entry["color"]) else "#5b8fd9"
            intro = (entry.get("intro") or "").strip()[:500] if isinstance(entry.get("intro"), str) else ""
            sheet = (entry.get("sheet") or "").strip()[:12000] if isinstance(entry.get("sheet"), str) else ""
            if not sheet:
                sheet = f"# 人设：{name}\n\n{intro or '用户自定义角色。'}"
            voice_id = _clean_line(entry.get("voice_id"), 128)
            speakers = tuple(_clean_speakers(entry.get("speakers"), [name, short_name or "", name_zh]))
            merged[cid] = Character(
                id=cid,
                name=name,
                intro=intro or f"{name}（自定义角色）",
                voice_id=voice_id,
                sheet=sheet,
                avatar=self._resolve_asset(entry.get("avatar")),
                color=color.lower(),
                birthday=Birthday(1, 1),
                age=18,
                speakers=speakers,
                short_name=short_name,
                name_zh=name_zh,
                name_kana=name_kana,
                is_custom=True,
                archived=bool(entry.get("archived")),
                role_group="custom",
                portraits=self._portraits_map(entry),
                portrait_style=normalize_portrait_style(entry.get("portrait_style")),
            )
        return merged

    def list_payload(self, builtin: dict[str, Character], usage: dict[str, int] | None = None) -> dict[str, Any]:
        with self._lock:
            reg = self._read_registry()
        usage = usage or {}
        custom_list = []
        for cid, entry in reg["characters"].items():
            if not isinstance(entry, dict):
                continue
            custom_list.append({
                "id": cid,
                "name": entry.get("name", cid),
                "short_name": entry.get("short_name") or "",
                "name_zh": entry.get("name_zh") or entry.get("name", cid),
                "name_kana": entry.get("name_kana") or "",
                "intro": entry.get("intro") or "",
                "sheet": entry.get("sheet") or "",
                "color": entry.get("color") or "#5b8fd9",
                "voice_id": entry.get("voice_id") or "",
                "speakers": entry.get("speakers") or [],
                "avatar_url": self.avatar_url(cid, entry),
                "portraits": self.portrait_urls(cid, entry),
                "portrait_style": normalize_portrait_style(entry.get("portrait_style")),
                "archived": bool(entry.get("archived")),
                "story_count": usage.get(cid, 0),
                "updated_at": entry.get("updated_at") or "",
            })
        overrides_out = {}
        for cid, base in builtin.items():
            ov = reg["overrides"].get(cid) if isinstance(reg["overrides"].get(cid), dict) else {}
            if cid in STAFF_IDS or ov or getattr(base, "portraits", ()):
                urls = {}
                for slot, path in getattr(base, "portraits", ()) or ():
                    if Path(path).is_file():
                        try:
                            version = Path(path).stat().st_mtime_ns
                        except OSError:
                            version = 0
                        urls[slot] = f"/api/kaibun/custom-characters/{cid}/asset/{slot}?v={version}"
                urls.update(self.portrait_urls(cid, ov))
                raw_style = ov.get("portrait_style") or getattr(base, "portrait_style", None)
                overrides_out[cid] = {
                    "id": cid,
                    "name": base.name,
                    "role_group": "staff" if cid in STAFF_IDS else "idol",
                    "voice_id": ov.get("voice_id") or "",
                    "default_voice_configured": bool(base.voice_id),
                    "avatar_url": self.avatar_url(cid, ov),
                    "portraits": urls,
                    "portrait_style": normalize_portrait_style(raw_style),
                }
        return {
            "slots": list(PORTRAIT_SLOTS),
            "characters": custom_list,
            "overrides": overrides_out,
        }

    def save_custom(self, payload: dict[str, Any], builtin: dict[str, Character], *, creating: bool | None = None) -> dict[str, Any]:
        with self._lock:
            reg = self._read_registry(strict=True)
            name = _clean_line(payload.get("name"), 40)
            if not name:
                raise CustomCharacterError("请填写角色名称")

            raw_id = _clean_line(payload.get("id"), 32).lower()
            if raw_id:
                if not VALID_ID.fullmatch(raw_id):
                    raise CustomCharacterError("角色 ID 需以小写字母开头，仅含小写字母、数字、下划线或连字符（2-32位）")
                if raw_id in builtin or raw_id in RESERVED_IDS:
                    raise CustomCharacterError(f"角色 ID「{raw_id}」与内置角色冲突，请换一个")
                if creating is True and raw_id in reg["characters"]:
                    raise CustomCharacterError(f"角色 ID「{raw_id}」已存在，请换一个 ID 或直接编辑已有角色")
                cid = raw_id
            else:
                cid = f"custom_{uuid.uuid4().hex[:8]}"
                while cid in reg["characters"] or cid in builtin:
                    cid = f"custom_{uuid.uuid4().hex[:8]}"

            existing = reg["characters"].get(cid) if isinstance(reg["characters"].get(cid), dict) else {}
            color = _clean_line(payload.get("color"), 16) or existing.get("color") or "#5b8fd9"
            if not VALID_COLOR.fullmatch(color):
                raise CustomCharacterError("印象色需为 #rrggbb 格式（例如 #5b8fd9）")

            short_name = _clean_line(payload.get("short_name"), 20)
            name_zh = _clean_line(payload.get("name_zh"), 40) or name
            name_kana = _clean_line(payload.get("name_kana"), 60)
            intro = (payload.get("intro") or "").strip()[:500] if isinstance(payload.get("intro"), str) else ""
            sheet = (payload.get("sheet") or "").strip()[:12000] if isinstance(payload.get("sheet"), str) else ""
            voice_id = _clean_line(payload.get("voice_id"), 128)
            speakers = _clean_speakers(payload.get("speakers"), [name, short_name, name_zh])

            now = datetime.now(UTC).isoformat()
            record = {
                "id": cid,
                "name": name,
                "short_name": short_name,
                "name_zh": name_zh,
                "name_kana": name_kana,
                "intro": intro,
                "sheet": sheet,
                "color": color.lower(),
                "voice_id": voice_id,
                "speakers": speakers,
                "avatar": existing.get("avatar"),
                "portraits": existing.get("portraits") if isinstance(existing.get("portraits"), dict) else {},
                "portrait_style": normalize_portrait_style(payload.get("portrait_style", existing.get("portrait_style"))),
                "archived": False,
                "created_at": existing.get("created_at") or now,
                "updated_at": now,
            }
            reg["characters"][cid] = record
            self._write_registry(reg)
            return record

    def restore_custom(self, cid: str) -> dict[str, Any]:
        with self._lock:
            reg = self._read_registry(strict=True)
            entry = reg["characters"].get(cid)
            if not isinstance(entry, dict):
                raise CustomCharacterError("没有找到这个自定义人物")
            entry["archived"] = False
            entry["updated_at"] = datetime.now(UTC).isoformat()
            self._write_registry(reg)
            return entry

    def save_override(self, cid: str, payload: dict[str, Any], builtin: dict[str, Character]) -> dict[str, Any]:
        if cid not in builtin:
            raise CustomCharacterError("只能对内置角色保存本地覆盖设置")
        with self._lock:
            reg = self._read_registry(strict=True)
            existing = reg["overrides"].get(cid) if isinstance(reg["overrides"].get(cid), dict) else {}
            voice_id = _clean_line(payload.get("voice_id"), 128) if "voice_id" in payload else (existing.get("voice_id") or "")
            portrait_style = normalize_portrait_style(payload.get("portrait_style", existing.get("portrait_style")))
            record = {
                "voice_id": voice_id,
                "avatar": existing.get("avatar"),
                "portraits": existing.get("portraits") if isinstance(existing.get("portraits"), dict) else {},
                "portrait_style": portrait_style,
                "updated_at": datetime.now(UTC).isoformat(),
            }
            reg["overrides"][cid] = record
            self._write_registry(reg)
            return record

    def save_image(
        self,
        cid: str,
        slot: str,
        image_base64: str | None,
        builtin: dict[str, Character],
        *,
        clear: bool = False,
    ) -> dict[str, Any]:
        if slot not in VALID_IMAGE_SLOTS:
            raise CustomCharacterError("不支持的立绘情绪槽位")

        # Validate & re-encode BEFORE touching registry or existing image files.
        decoded: tuple[bytes, str] | None = None
        if not clear:
            if not image_base64:
                raise CustomCharacterError("请提供图片内容")
            decoded = _decode_image(image_base64)

        with self._lock:
            reg = self._read_registry(strict=True)
            is_custom = cid in reg["characters"]
            is_builtin = cid in builtin
            if not is_custom and not is_builtin:
                raise CustomCharacterError("没有找到这个人物")

            target_map = reg["characters"] if is_custom else reg["overrides"]
            entry = target_map.setdefault(cid, {"portraits": {}, "portrait_style": normalize_portrait_style(None)})
            portraits = entry.setdefault("portraits", {})

            old_rel = entry.get("avatar") if slot == "avatar" else portraits.get(slot)
            old_path = self._resolve_asset(old_rel)
            new_dest: Path | None = None

            if clear:
                if slot == "avatar":
                    entry["avatar"] = None
                else:
                    portraits.pop(slot, None)
            else:
                assert decoded is not None
                data, ext = decoded
                folder = self.directory / cid / ("portraits" if slot != "avatar" else "")
                folder.mkdir(parents=True, exist_ok=True)
                # Write a fresh versioned filename so old file stays untouched until registry commits.
                filename = f"{slot}-{uuid.uuid4().hex[:8]}{ext}"
                new_dest = folder / filename
                temp = new_dest.with_suffix(f".{uuid.uuid4().hex}.tmp")
                try:
                    temp.write_bytes(data)
                    temp.replace(new_dest)
                finally:
                    temp.unlink(missing_ok=True)
                rel = new_dest.relative_to(self.directory).as_posix()
                if slot == "avatar":
                    entry["avatar"] = rel
                else:
                    portraits[slot] = rel

            entry["updated_at"] = datetime.now(UTC).isoformat()
            try:
                self._write_registry(reg)
            except Exception:
                if new_dest is not None:
                    new_dest.unlink(missing_ok=True)
                raise

            # Only remove old file AFTER registry has been atomically committed.
            if old_path is not None and old_path != new_dest:
                old_path.unlink(missing_ok=True)

            return {
                "id": cid,
                "slot": slot,
                "avatar_url": self.avatar_url(cid, entry),
                "portraits": self.portrait_urls(cid, entry),
            }

    def delete_custom(self, cid: str, *, used_count: int = 0) -> dict[str, Any]:
        """Server decides archive vs physical delete strictly from live reference count."""
        with self._lock:
            reg = self._read_registry(strict=True)
            entry = reg["characters"].get(cid)
            if not isinstance(entry, dict):
                raise CustomCharacterError("没有找到这个自定义人物")
            if used_count > 0:
                entry["archived"] = True
                entry["updated_at"] = datetime.now(UTC).isoformat()
                self._write_registry(reg)
                return {"id": cid, "deleted": False, "archived": True, "story_count": used_count}
            reg["characters"].pop(cid, None)
            self._write_registry(reg)
            folder = (self.directory / cid).resolve()
            try:
                folder.relative_to(self.directory)
                if folder.is_dir():
                    shutil.rmtree(folder, ignore_errors=True)
            except ValueError:
                pass
            return {"id": cid, "deleted": True, "archived": False, "story_count": 0}


def story_character_usage(store) -> dict[str, int]:
    """Count stories referencing each character across cast, lines, stage states, and exploration."""
    counts: dict[str, int] = {}
    for brief in store.list():
        doc = store.get(brief["id"])
        if not doc:
            continue
        seen: set[str] = set(doc.get("requested_cast") or [])
        outline = doc.get("outline") or {}
        seen.update(outline.get("cast") or [])
        for scene in doc.get("scenes") or []:
            seen.update((scene.get("outfits") or {}).keys())
            for line in scene.get("lines") or []:
                if sp := line.get("speaker"):
                    seen.add(sp)
                seen.update(line.get("speakers") or [])
                seen.update(line.get("onstage") or [])
                seen.update(line.get("focus") or [])
                seen.update(line.get("screen_cast") or [])
                seen.update((line.get("actor_states") or {}).keys())
        for cid in seen:
            counts[cid] = counts.get(cid, 0) + 1
    return counts
