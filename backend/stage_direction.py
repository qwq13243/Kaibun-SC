"""Declarative Fish Studio voice cues, stage motion/camera directions, and atomic batch director."""

from __future__ import annotations

import re
import threading
import uuid
from copy import deepcopy
from typing import Any, Literal

_DIRECTION_LOCK = threading.RLock()

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from revisions import fingerprint
from support.delivery_cues import PAIRED_TAGS, TAG_READERS, _CUE, spoken_by, voiced, without_cues
from visual_fields import actor_state, body_valid, expression_valid, mouth_valid

STAGE_SLOTS = ("auto", "far_left", "left", "center", "right", "far_right")
STAGE_DEPTHS = ("far", "normal", "near", "closeup")
STAGE_ENTERS = ("none", "fade", "slide_left", "slide_right", "pop_up", "depth_shift")
STAGE_MOTIONS = ("none", "hop", "nod", "shake", "sway")
MOVE_SPEEDS = ("instant", "fast", "normal", "slow")
EFFECT_SPEEDS = ("fast", "normal", "slow")
ENTER_DISTANCES = ("small", "normal", "large")
MOTION_INTENSITIES = ("light", "normal", "strong")
CAMERA_EFFECTS = ("none", "shake_light", "shake_heavy", "flash", "zoom_in", "zoom_out")
EMOTIONS = ("calm", "happy", "shy", "surprised", "sad", "angry", "thinking")
_MISSING = "__kaibun_missing__"

_LEGACY_ENTER_SPEED_MS = {"fast": 550, "normal": 900, "slow": 1600}
_LEGACY_MOTION_SPEED_MS = {"fast": 350, "normal": 600, "slow": 1100}
_LEGACY_SCALE_FACTOR = {"small": 0.6, "light": 0.6, "normal": 1.0, "large": 1.6, "strong": 1.6}

FISH_VOICE_CUE_GROUPS = [
    {
        "group": "柔和 / 低语",
        "items": [
            {"tag": "softly", "label": "轻柔"},
            {"tag": "whispering", "label": "耳语"},
            {"tag": "gentle", "label": "温柔"},
            {"tag": "calmly", "label": "平静"},
            {"tag": "affectionate", "label": "亲昵"},
            {"tag": "relieved", "label": "安心"},
        ],
    },
    {
        "group": "开心 / 笑声",
        "items": [
            {"tag": "happy", "label": "开心"},
            {"tag": "excited", "label": "兴奋"},
            {"tag": "laughing", "label": "笑着说"},
            {"tag": "giggling", "label": "轻笑"},
            {"tag": "chuckling", "label": "低笑"},
            {"tag": "playful", "label": "俏皮"},
            {"tag": "proud", "label": "得意"},
        ],
    },
    {
        "group": "害羞 / 紧张",
        "items": [
            {"tag": "shyly", "label": "害羞"},
            {"tag": "nervous", "label": "紧张"},
            {"tag": "embarrassed", "label": "窘迫"},
            {"tag": "hesitant", "label": "犹豫"},
            {"tag": "curious", "label": "好奇"},
        ],
    },
    {
        "group": "低落 / 哭腔",
        "items": [
            {"tag": "sad", "label": "难过"},
            {"tag": "sighing", "label": "叹气"},
            {"tag": "tearfully", "label": "带哭腔"},
            {"tag": "sobbing", "label": "抽泣"},
            {"tag": "crying", "label": "哭泣"},
            {"tag": "melancholy", "label": "惆怅"},
        ],
    },
    {
        "group": "惊讶 / 激动 / 语气",
        "items": [
            {"tag": "surprised", "label": "惊讶"},
            {"tag": "angry", "label": "生气"},
            {"tag": "shouting", "label": "喊出来"},
            {"tag": "sarcastic", "label": "揶揄"},
            {"tag": "serious", "label": "严肃"},
            {"tag": "determined", "label": "坚定"},
        ],
    },
    {
        "group": "副语言 / 节奏",
        "items": [
            {"tag": "gasping", "label": "倒吸气"},
            {"tag": "panting", "label": "轻喘"},
            {"tag": "yawning", "label": "打哈欠"},
            {"tag": "clearing throat", "label": "清嗓子"},
            {"tag": "coughing", "label": "咳嗽"},
            {"tag": "humming", "label": "轻哼"},
            {"tag": "pause", "label": "短停顿"},
            {"tag": "long pause", "label": "长停顿"},
            {"tag": "slowly", "label": "放慢"},
            {"tag": "quickly", "label": "加快"},
            {"tag": "quietly", "label": "压低声音"},
            {"tag": "loudly", "label": "提高音量"},
        ],
    },
]

_BARE_TAG = re.compile(r"^[A-Za-z][A-Za-z ,'\-]{0,40}$")
_MULTI_CUES = re.compile(r"^(?:\[[A-Za-z][A-Za-z ,'\-]{0,40}\]\s*)+$")


def voice_cue_catalog(tts_model: str) -> dict[str, Any]:
    return {
        "model": tts_model,
        "supports_paired_tags": tts_model in TAG_READERS,
        "paired_tags": list(PAIRED_TAGS) if tts_model in TAG_READERS else [],
        "groups": FISH_VOICE_CUE_GROUPS,
    }


def normalize_voice_cue(value: Any) -> str | None:
    """Normalize Fish Studio voice cue(s) to canonical bracketed form or None."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("语音情绪 voice_cue 需为字符串或 null")
    cleaned = " ".join(value.strip().split())
    if not cleaned:
        return None
    if len(cleaned) > 120:
        raise ValueError("语音情绪标签过长（最多 120 字符）")
    if _BARE_TAG.fullmatch(cleaned):
        return f"[{cleaned}]"
    if _MULTI_CUES.fullmatch(cleaned):
        tags = re.findall(r"\[[A-Za-z][A-Za-z ,'\-]{0,40}\]", cleaned)
        if tags and all(_CUE.fullmatch(t) for t in tags):
            return " ".join(tags)
    raise ValueError("语音情绪需为 Fish Studio 英文标签，例如 softly、whispering 或 [softly] [shyly]")


def normalize_voice_text_override(value: Any, model: str = "s2.1-pro-free") -> str | None:
    if value is None:
        return None
    if not isinstance(value, str):
        raise ValueError("自定义语音文本 voice_text_override 需为字符串或 null")
    cleaned = value.strip()
    if not cleaned:
        return None
    if len(cleaned) > 1600:
        raise ValueError("自定义语音文本过长（最多 1600 字符）")
    if not without_cues(cleaned).strip() or not spoken_by(voiced(cleaned), model).strip():
        raise ValueError("自定义语音文本去掉语气标签后没有可朗读的台词文字")
    return cleaned


def _norm_ms(val: Any, legacy_map: dict[str, int], lo: int, hi: int, field: str) -> int:
    if isinstance(val, str) and val in legacy_map:
        return legacy_map[val]
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"舞台演出 {field} 需为 {lo}–{hi} 毫秒数值")
    v = int(round(float(val)))
    if not (lo <= v <= hi):
        raise ValueError(f"舞台演出 {field} 需在 {lo}–{hi} 毫秒范围内")
    return v


def _norm_factor(val: Any, lo: float, hi: float, field: str) -> float:
    if isinstance(val, str) and val in _LEGACY_SCALE_FACTOR:
        return _LEGACY_SCALE_FACTOR[val]
    if isinstance(val, bool) or not isinstance(val, (int, float)):
        raise ValueError(f"舞台演出 {field} 需为 {lo}–{hi} 数值")
    v = round(float(val), 2)
    if not (lo <= v <= hi):
        raise ValueError(f"舞台演出 {field} 需在 {lo}–{hi} 范围内")
    return v


def normalize_actor_stage_action(raw: Any) -> dict[str, Any]:
    if not isinstance(raw, dict):
        raise ValueError("人物舞台演出配置必须是对象")
    allowed_keys = {
        "slot",
        "depth",
        "target_depth",
        "move_speed",
        "enter",
        "enter_duration",
        "enter_speed",
        "enter_distance",
        "motion",
        "motion_duration",
        "motion_speed",
        "motion_intensity",
    }
    extra = set(raw) - allowed_keys
    if extra:
        raise ValueError(f"舞台演出包含未知字段：{', '.join(sorted(extra))}")
    result: dict[str, Any] = {}
    for key, valid in (
        ("slot", STAGE_SLOTS),
        ("depth", STAGE_DEPTHS),
        ("target_depth", STAGE_DEPTHS),
        ("move_speed", MOVE_SPEEDS),
    ):
        if key in raw and raw[key] is not None:
            val = raw[key]
            if not isinstance(val, str) or val not in valid:
                raise ValueError(f"舞台演出 {key} 值 {val!r} 无效，可选：{', '.join(valid)}")
            result[key] = val
    if "enter" in raw and raw["enter"] is not None:
        val = raw["enter"]
        if val in ("approach", "retreat"):
            if "target_depth" in result:
                val = "depth_shift"
            else:
                result["enter"] = val
                val = None
        if val is not None:
            if not isinstance(val, str) or val not in STAGE_ENTERS:
                raise ValueError(f"舞台演出 enter 值 {val!r} 无效，可选：{', '.join(STAGE_ENTERS)}")
            result["enter"] = val
    if "enter_duration" in raw and raw["enter_duration"] is not None:
        result["enter_duration"] = _norm_ms(raw["enter_duration"], _LEGACY_ENTER_SPEED_MS, 300, 2500, "enter_duration")
    elif "enter_speed" in raw and raw["enter_speed"] is not None:
        result["enter_duration"] = _norm_ms(raw["enter_speed"], _LEGACY_ENTER_SPEED_MS, 300, 2500, "enter_speed")
    if "enter_distance" in raw and raw["enter_distance"] is not None:
        result["enter_distance"] = _norm_factor(raw["enter_distance"], 0.3, 2.5, "enter_distance")
    if "motion" in raw and raw["motion"] is not None:
        val = raw["motion"]
        if val == "lean_in":
            val = "none"
        if not isinstance(val, str) or val not in STAGE_MOTIONS:
            raise ValueError(f"舞台演出 motion 值 {val!r} 无效，可选：{', '.join(STAGE_MOTIONS)}")
        result["motion"] = val
    if "motion_duration" in raw and raw["motion_duration"] is not None:
        result["motion_duration"] = _norm_ms(raw["motion_duration"], _LEGACY_MOTION_SPEED_MS, 250, 2000, "motion_duration")
    elif "motion_speed" in raw and raw["motion_speed"] is not None:
        result["motion_duration"] = _norm_ms(raw["motion_speed"], _LEGACY_MOTION_SPEED_MS, 250, 2000, "motion_speed")
    if "motion_intensity" in raw and raw["motion_intensity"] is not None:
        result["motion_intensity"] = _norm_factor(raw["motion_intensity"], 0.3, 2.5, "motion_intensity")
    return result


def normalize_stage_actions(raw: Any, cast: set[str] | list[str]) -> dict[str, dict[str, str]]:
    if raw is None:
        return {}
    if not isinstance(raw, dict):
        raise ValueError("stage_actions 需为按角色 ID 索引的对象")
    cast_set = set(cast)
    cleaned: dict[str, dict[str, str]] = {}
    for cid, action in raw.items():
        if not isinstance(cid, str) or cid not in cast_set:
            raise ValueError(f"舞台演出包含非本故事角色「{cid}」")
        if action is None:
            continue
        norm = normalize_actor_stage_action(action)
        if norm:
            cleaned[cid] = norm
    return cleaned


def normalize_camera(raw: Any) -> dict[str, str] | None:
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError("camera 必须是对象，例如 {\"effect\": \"shake_light\"}")
    extra = set(raw) - {"effect"}
    if extra:
        raise ValueError(f"camera 包含未知字段：{', '.join(sorted(extra))}")
    effect = raw.get("effect", "none")
    if not isinstance(effect, str) or effect not in CAMERA_EFFECTS:
        raise ValueError(f"camera.effect 值 {effect!r} 无效，可选：{', '.join(CAMERA_EFFECTS)}")
    return None if effect == "none" else {"effect": effect}


def resolve_scene_stage_motions(lines: list[dict[str, Any]], visible_by_line: list[list[str]]) -> list[dict[str, dict[str, Any]]]:
    """Resolve per-line, per-actor stage motion state.

    `slot` and `depth` persist across consecutive lines while an actor remains visible in the scene.
    When `enter == "depth_shift"`, the actor animates from `start_depth` (`depth`) to `target_depth`,
    and `target_depth` becomes the new persisted depth for subsequent lines.
    `animate_slot` / `animate_depth` are true only for explicit user/director transitions so normal
    actor count changes under `auto` do NOT trigger sliding animations.
    """
    carry: dict[str, dict[str, str]] = {}
    resolved: list[dict[str, dict[str, Any]]] = []
    for line, visible in zip(lines, visible_by_line):
        vis_set = set(visible)
        for cid in list(carry):
            if cid not in vis_set:
                carry.pop(cid, None)
        actions = line.get("stage_actions") or {}
        frame: dict[str, dict[str, Any]] = {}
        for cid in visible:
            was_visible = cid in carry
            prev = carry.get(cid, {"slot": "auto", "depth": "normal"})
            act = actions.get(cid) if isinstance(actions, dict) else None
            act = act if isinstance(act, dict) else {}
            explicit_slot = act.get("slot") if act.get("slot") in STAGE_SLOTS else None
            explicit_depth = act.get("depth") if act.get("depth") in STAGE_DEPTHS else None
            slot = explicit_slot or prev["slot"]
            start_depth = explicit_depth or prev["depth"]

            raw_enter = act.get("enter")
            if raw_enter in ("approach", "retreat") and act.get("target_depth") not in STAGE_DEPTHS:
                # Preserve legacy one-shot approach/retreat animation without mutating subsequent scene depth.
                enter = raw_enter
            else:
                if raw_enter in ("approach", "retreat"):
                    raw_enter = "depth_shift"
                enter = raw_enter if raw_enter in STAGE_ENTERS else "none"

            target_depth = act.get("target_depth") if act.get("target_depth") in STAGE_DEPTHS else start_depth
            end_depth = target_depth if enter == "depth_shift" else start_depth

            move_speed = act.get("move_speed") if act.get("move_speed") in MOVE_SPEEDS else "normal"

            raw_edur = act.get("enter_duration", act.get("enter_speed"))
            if isinstance(raw_edur, str) and raw_edur in _LEGACY_ENTER_SPEED_MS:
                enter_duration = _LEGACY_ENTER_SPEED_MS[raw_edur]
            elif isinstance(raw_edur, (int, float)) and not isinstance(raw_edur, bool):
                enter_duration = max(300, min(2500, int(round(raw_edur))))
            else:
                enter_duration = 900

            raw_edist = act.get("enter_distance")
            if isinstance(raw_edist, str) and raw_edist in _LEGACY_SCALE_FACTOR:
                enter_distance = _LEGACY_SCALE_FACTOR[raw_edist]
            elif isinstance(raw_edist, (int, float)) and not isinstance(raw_edist, bool):
                enter_distance = round(max(0.3, min(2.5, float(raw_edist))), 2)
            else:
                enter_distance = 1.0

            raw_motion = act.get("motion")
            motion = raw_motion if raw_motion in STAGE_MOTIONS else "none"

            raw_mdur = act.get("motion_duration", act.get("motion_speed"))
            if isinstance(raw_mdur, str) and raw_mdur in _LEGACY_MOTION_SPEED_MS:
                motion_duration = _LEGACY_MOTION_SPEED_MS[raw_mdur]
            elif isinstance(raw_mdur, (int, float)) and not isinstance(raw_mdur, bool):
                motion_duration = max(250, min(2000, int(round(raw_mdur))))
            else:
                motion_duration = 600

            raw_mint = act.get("motion_intensity")
            if isinstance(raw_mint, str) and raw_mint in _LEGACY_SCALE_FACTOR:
                motion_intensity = _LEGACY_SCALE_FACTOR[raw_mint]
            elif isinstance(raw_mint, (int, float)) and not isinstance(raw_mint, bool):
                motion_intensity = round(max(0.3, min(2.5, float(raw_mint))), 2)
            else:
                motion_intensity = 1.0

            animate_slot = bool(was_visible and explicit_slot is not None and slot != prev["slot"] and slot != "auto")
            animate_depth = bool(was_visible and enter != "depth_shift" and explicit_depth is not None and end_depth != prev["depth"])

            carry[cid] = {"slot": slot, "depth": end_depth}
            frame[cid] = {
                "slot": slot,
                "depth": end_depth,
                "start_depth": start_depth,
                "target_depth": target_depth,
                "move_speed": move_speed,
                "animate_slot": animate_slot,
                "animate_depth": animate_depth,
                "enter": enter,
                "enter_duration": enter_duration,
                "enter_distance": enter_distance,
                "motion": motion,
                "motion_duration": motion_duration,
                "motion_intensity": motion_intensity,
            }
        resolved.append(frame)
    return resolved


VALID_LINE_TRANSITIONS = ("cut", "pause", "fade")
VALID_TRANSITION_DURATIONS = ("short", "medium", "long")


def resolve_segment_splits(splits: list[dict[str, Any]], line: dict[str, Any]) -> list[dict[str, Any]]:
    """Expand compact anchor/offset split specs into full performance_segments without copying whole sentences.

    Each item may specify `ja_end` (int codepoint index) or `ja_before` (unique substring starting the NEXT segment),
    and similarly `zh_end` or `zh_before`. The final segment omits split boundaries and consumes the remainder.
    """
    if not isinstance(splits, list) or not 1 <= len(splits) <= 20:
        raise ValueError("segment_splits 需包含 1 至 20 个分段")
    full_ja = str(line.get("ja") or "")
    full_zh = str(line.get("zh") or "")
    if not full_ja.strip() or not full_zh.strip():
        raise ValueError("缺少完整日文或中文台词，无法按锚点分段")

    ja_cursor = 0
    zh_cursor = 0
    out: list[dict[str, Any]] = []
    for idx, spec in enumerate(splits):
        if not isinstance(spec, dict):
            raise ValueError("segment_splits 每项必须是对象")
        is_last = idx == len(splits) - 1
        if is_last:
            ja_end = len(full_ja)
            zh_end = len(full_zh)
        else:
            if "ja_end" in spec and spec["ja_end"] is not None:
                if not isinstance(spec["ja_end"], int) or isinstance(spec["ja_end"], bool):
                    raise ValueError("ja_end 必须是整数偏移量")
                ja_end = spec["ja_end"]
            elif isinstance(spec.get("ja_before"), str) and spec["ja_before"]:
                anchor = spec["ja_before"]
                pos = full_ja.find(anchor, ja_cursor)
                if pos == -1:
                    raise ValueError(f"ja_before 锚点 {anchor!r} 未在剩余日文中找到")
                if full_ja.find(anchor, pos + 1) != -1:
                    raise ValueError(f"ja_before 锚点 {anchor!r} 在剩余日文中出现多次，请加长锚点消除歧义")
                ja_end = pos
            else:
                raise ValueError(f"第 {idx + 1} 段缺少 ja_end 或 ja_before 切分点")

            if "zh_end" in spec and spec["zh_end"] is not None:
                if not isinstance(spec["zh_end"], int) or isinstance(spec["zh_end"], bool):
                    raise ValueError("zh_end 必须是整数偏移量")
                zh_end = spec["zh_end"]
            elif isinstance(spec.get("zh_before"), str) and spec["zh_before"]:
                anchor = spec["zh_before"]
                pos = full_zh.find(anchor, zh_cursor)
                if pos == -1:
                    raise ValueError(f"zh_before 锚点 {anchor!r} 未在剩余中文中找到")
                if full_zh.find(anchor, pos + 1) != -1:
                    raise ValueError(f"zh_before 锚点 {anchor!r} 在剩余中文中出现多次，请加长锚点消除歧义")
                zh_end = pos
            else:
                # Proportional fallback on zh when only ja split is given, aligned cleanly to codepoint boundary.
                ratio = ja_end / max(1, len(full_ja))
                zh_end = max(zh_cursor + 1, min(len(full_zh) - (len(splits) - 1 - idx), int(round(ratio * len(full_zh)))))

        if not (ja_cursor < ja_end <= len(full_ja)) or not (zh_cursor < zh_end <= len(full_zh)):
            raise ValueError(f"第 {idx + 1} 段切分边界无效或倒序")

        ja_slice = full_ja[ja_cursor:ja_end]
        zh_slice = full_zh[zh_cursor:zh_end]
        if not ja_slice.strip() or not zh_slice.strip():
            raise ValueError(f"第 {idx + 1} 段切片内容为空")
        ja_cursor = ja_end
        zh_cursor = zh_end

        seg: dict[str, Any] = {
            "ja": ja_slice,
            "zh": zh_slice,
            "emotion": spec.get("emotion", line.get("emotion", "calm")),
        }
        for opt_key in ("body_mood", "expression", "body_action", "mouth_action", "rest_mouth_action", "actor_states"):
            if opt_key in spec and spec[opt_key] is not None:
                seg[opt_key] = spec[opt_key]
        out.append(seg)
    return out


def normalize_line_transition(raw: Any) -> tuple[str, str] | None:
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError("line_transition 必须是对象，如 {\"transition\": \"pause\", \"duration\": \"short\"}")
    extra = set(raw) - {"transition", "duration"}
    if extra:
        raise ValueError(f"line_transition 包含未知字段：{', '.join(sorted(extra))}")
    tr = raw.get("transition")
    if tr is None or tr == "none":
        return None
    if not isinstance(tr, str) or tr not in VALID_LINE_TRANSITIONS:
        raise ValueError(f"line_transition.transition 无效，可选：{', '.join(VALID_LINE_TRANSITIONS)}")
    dur = raw.get("duration", "short")
    if not isinstance(dur, str) or dur not in VALID_TRANSITION_DURATIONS:
        raise ValueError(f"line_transition.duration 无效，可选：{', '.join(VALID_TRANSITION_DURATIONS)}")
    return (tr, dur)


class DirectLinePatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=64)
    emotion: Literal["calm", "happy", "shy", "surprised", "sad", "angry", "thinking"] | None = None
    voice_cue: str | None = None
    voice_text_override: str | None = None
    confirm_voice_override: bool = False
    stage_actions: dict[str, dict[str, Any] | None] | None = None
    camera: dict[str, Any] | None = None
    expression: str | None = None
    body_action: str | None = None
    mouth_action: str | None = None
    rest_mouth_action: str | None = None
    actor_states: dict[str, dict[str, str | None] | None] | None = None
    performance_segments: list[dict[str, Any]] | None = None
    segment_splits: list[dict[str, Any]] | None = None
    line_transition: dict[str, Any] | None = None
    clear_stage: bool = False
    clear_voice_cue: bool = False
    clear_segments: bool = False
    clear_transition: bool = False


class DirectSceneRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    base_fingerprint: str | None = None
    dry_run: bool = False
    compact: bool = False
    source: Literal["agent", "user"] = "agent"
    lines: list[DirectLinePatch] = Field(min_length=1, max_length=100)


class UndoDirectRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    history_id: str | None = Field(default=None, max_length=64)
    base_fingerprint: str | None = Field(default=None, max_length=128)
    force: bool = False
    compact: bool = False


def _apply_line_patch(line: dict[str, Any], patch: DirectLinePatch, cast: set[str], source: str, tts_model: str = "s2.1-pro-free") -> list[str]:
    changed: list[str] = []
    fields = patch.model_fields_set

    if patch.clear_voice_cue:
        if line.pop("voice_cue", None) is not None:
            changed.append("voice_cue")
        if line.pop("voice_text_override", None) is not None:
            changed.append("voice_text_override")
        if line.pop("voice_override_stale", None) is not None:
            changed.append("voice_override_stale")

    if patch.clear_stage:
        if line.pop("stage_actions", None) is not None:
            changed.append("stage_actions")
        if line.pop("camera", None) is not None:
            changed.append("camera")

    if "emotion" in fields and patch.emotion is not None and line.get("emotion") != patch.emotion:
        line["emotion"] = patch.emotion
        changed.append("emotion")

    if "voice_cue" in fields and not patch.clear_voice_cue:
        cue = normalize_voice_cue(patch.voice_cue)
        if cue is None:
            if line.pop("voice_cue", None) is not None:
                changed.append("voice_cue")
        elif line.get("voice_cue") != cue:
            line["voice_cue"] = cue
            changed.append("voice_cue")

    if "voice_text_override" in fields and not patch.clear_voice_cue:
        ov = normalize_voice_text_override(patch.voice_text_override, tts_model)
        if ov is None:
            if line.pop("voice_text_override", None) is not None:
                changed.append("voice_text_override")
            if line.pop("voice_override_stale", None) is not None:
                changed.append("voice_override_stale")
        elif line.get("voice_text_override") != ov:
            line["voice_text_override"] = ov
            line.pop("voice_override_stale", None)
            changed.append("voice_text_override")
        elif patch.confirm_voice_override and line.pop("voice_override_stale", None) is not None:
            changed.append("voice_override_stale")
    elif patch.confirm_voice_override and line.pop("voice_override_stale", None) is not None:
        changed.append("voice_override_stale")

    if "stage_actions" in fields and not patch.clear_stage:
        if patch.stage_actions is None:
            if line.pop("stage_actions", None) is not None:
                changed.append("stage_actions")
        else:
            # Actor-level & field-level sparse merge: omitted actors/fields preserve existing direction.
            merged_raw = deepcopy(line.get("stage_actions") or {})
            for cid, act in patch.stage_actions.items():
                if not isinstance(cid, str) or cid not in cast:
                    raise ValueError(f"舞台演出包含非本故事角色「{cid}」")
                if act is None:
                    merged_raw.pop(cid, None)
                else:
                    if not isinstance(act, dict):
                        raise ValueError("人物舞台演出配置必须是对象")
                    prev_act = deepcopy(merged_raw.get(cid) or {})
                    for k, v in act.items():
                        if v is None:
                            prev_act.pop(k, None)
                        else:
                            prev_act[k] = v
                    if prev_act:
                        merged_raw[cid] = prev_act
                    else:
                        merged_raw.pop(cid, None)
            sa = normalize_stage_actions(merged_raw, cast)
            if not sa:
                if line.pop("stage_actions", None) is not None:
                    changed.append("stage_actions")
            elif line.get("stage_actions") != sa:
                line["stage_actions"] = sa
                changed.append("stage_actions")

    if "camera" in fields and not patch.clear_stage:
        cam = normalize_camera(patch.camera)
        if cam is None:
            if line.pop("camera", None) is not None:
                changed.append("camera")
        elif line.get("camera") != cam:
            line["camera"] = cam
            changed.append("camera")

    for field, check in (
        ("expression", expression_valid),
        ("body_action", body_valid),
        ("mouth_action", mouth_valid),
        ("rest_mouth_action", mouth_valid),
    ):
        if field in fields:
            val = getattr(patch, field)
            if not check(val):
                raise ValueError(f"{field} 值 {val!r} 无效")
            if line.get(field) != val:
                if val is None:
                    line.pop(field, None)
                else:
                    line[field] = val
                changed.append(field)

    if "actor_states" in fields:
        if patch.actor_states is None:
            if line.pop("actor_states", None) is not None:
                changed.append("actor_states")
        else:
            merged_states = deepcopy(line.get("actor_states") or {})
            for cid, st in patch.actor_states.items():
                if cid not in cast:
                    raise ValueError(f"actor_states 包含无效角色「{cid}」")
                if st is None:
                    merged_states.pop(cid, None)
                else:
                    if not isinstance(st, dict):
                        raise ValueError(f"actor_states[{cid}] 必须是对象")
                    prev_st = deepcopy(merged_states.get(cid) or {})
                    for k, v in st.items():
                        if v is None:
                            prev_st.pop(k, None)
                        else:
                            prev_st[k] = v
                    if prev_st:
                        merged_states[cid] = actor_state(prev_st)
                    else:
                        merged_states.pop(cid, None)
            if not merged_states:
                if line.pop("actor_states", None) is not None:
                    changed.append("actor_states")
            elif line.get("actor_states") != merged_states:
                line["actor_states"] = merged_states
                changed.append("actor_states")

    if patch.clear_segments:
        if line.pop("performance_segments", None) is not None:
            changed.append("performance_segments")
    elif "performance_segments" in fields or "segment_splits" in fields:
        from performance import normalize_segments

        if "performance_segments" in fields and "segment_splits" in fields and patch.performance_segments is not None and patch.segment_splits is not None:
            raise ValueError("performance_segments 与 segment_splits 不能同时传入")
        raw_segs = patch.performance_segments
        if "segment_splits" in fields and patch.segment_splits is not None:
            raw_segs = resolve_segment_splits(patch.segment_splits, line)
        if raw_segs is None:
            if line.pop("performance_segments", None) is not None:
                changed.append("performance_segments")
        else:
            checked_segs = normalize_segments(raw_segs, line, cast)
            if line.get("performance_segments") != checked_segs:
                line["performance_segments"] = checked_segs
                line.pop("performance_invalidated", None)
                changed.append("performance_segments")

    if changed:
        line["directed_by"] = source
    return changed


def install_direction_routes(app, store, adapter, author, exports, story_or_404, presentation):
    from production import voice_targets

    @app.get("/voice-cues")
    async def get_voice_cues():
        return voice_cue_catalog(adapter.tts_model)

    def _read_line_transition(sc: dict[str, Any], lid: str) -> Any:
        tr = (sc.get("line_transitions") or {}).get(lid, _MISSING)
        dur = (sc.get("line_transition_lengths") or {}).get(lid, _MISSING)
        if tr == _MISSING and dur == _MISSING:
            return _MISSING
        return [None if tr == _MISSING else tr, None if dur == _MISSING else dur]

    def _write_line_transition(sc: dict[str, Any], lid: str, value: Any) -> None:
        if value == _MISSING or value is None:
            if isinstance(sc.get("line_transitions"), dict):
                sc["line_transitions"].pop(lid, None)
            if isinstance(sc.get("line_transition_lengths"), dict):
                sc["line_transition_lengths"].pop(lid, None)
            return
        tr, dur = value
        if tr is None:
            if isinstance(sc.get("line_transitions"), dict):
                sc["line_transitions"].pop(lid, None)
        else:
            sc.setdefault("line_transitions", {})[lid] = tr
        if dur is None:
            if isinstance(sc.get("line_transition_lengths"), dict):
                sc["line_transition_lengths"].pop(lid, None)
        else:
            sc.setdefault("line_transition_lengths", {})[lid] = dur

    @app.post("/stories/{id}/scenes/{index}/direct")
    async def direct_scene(id: str, index: int, body: DirectSceneRequest):
        """Atomic batch staging & Fish voice direction endpoint (human bulk or Agent)."""
        with _DIRECTION_LOCK:
            doc = story_or_404(id)
            if author.busy(id) or any(
                job.get("status") == "working"
                for key, job in exports.jobs.items()
                if key == id or key.startswith(id + "-scene-")
            ):
                raise HTTPException(409, "请先停止当前制作或导出")
            if not body.dry_run and not body.base_fingerprint:
                raise HTTPException(422, "正式提交导演修改需要提供 base_fingerprint")
            if body.base_fingerprint and body.base_fingerprint != fingerprint(doc):
                raise HTTPException(409, "剧本已更新，请刷新后重试")
            if not 0 <= index < len(doc.get("scenes") or []):
                raise HTTPException(404, "没有这一幕")

            cast = set((doc.get("outline") or {}).get("cast") or [])
            candidate = deepcopy(doc)
            scene = candidate["scenes"][index]
            by_id = {line["id"]: line for line in scene["lines"]}

            seen_ids: set[str] = set()
            diff_items: list[dict[str, Any]] = []
            undo_entries: list[dict[str, Any]] = []
            voice_affected: list[str] = []

            for patch in body.lines:
                if patch.id in seen_ids:
                    raise HTTPException(422, f"批量导演请求包含重复的台词 ID：{patch.id}")
                seen_ids.add(patch.id)
                target_line = by_id.get(patch.id)
                if target_line is None:
                    raise HTTPException(422, f"第 {index + 1} 幕中没有台词 {patch.id}")

                before_line = deepcopy(target_line)
                before_tr = _read_line_transition(scene, patch.id)
                prev_sigs = [
                    (t["id"], adapter.voice_signature(t)[0])
                    for t in voice_targets(target_line, adapter)
                ]
                try:
                    changed = _apply_line_patch(target_line, patch, cast, body.source, adapter.tts_model)
                    if patch.clear_transition:
                        _write_line_transition(scene, patch.id, _MISSING)
                    elif "line_transition" in patch.model_fields_set:
                        norm_tr = normalize_line_transition(patch.line_transition)
                        _write_line_transition(scene, patch.id, _MISSING if norm_tr is None else list(norm_tr))
                except ValueError as err:
                    raise HTTPException(422, f"台词 {patch.id}：{err}") from None

                after_tr = _read_line_transition(scene, patch.id)
                if before_tr != after_tr:
                    changed.append("line_transition")
                    target_line["directed_by"] = body.source

                if not changed:
                    continue

                next_sigs = [
                    (t["id"], adapter.voice_signature(t)[0])
                    for t in voice_targets(target_line, adapter)
                ]
                voice_changed = prev_sigs != next_sigs
                if voice_changed:
                    target_line["audio_revision"] = uuid.uuid4().hex
                    voice_affected.append(patch.id)

                tracked_keys = (set(changed) - {"line_transition"}) | {"directed_by"}
                if voice_changed:
                    tracked_keys.add("audio_revision")
                field_diffs: dict[str, dict[str, Any]] = {}
                for key in sorted(tracked_keys):
                    bv = before_line.get(key, _MISSING)
                    av = target_line.get(key, _MISSING)
                    if bv != av:
                        field_diffs[key] = {"before": deepcopy(bv), "after": deepcopy(av)}
                if before_tr != after_tr:
                    field_diffs["line_transition"] = {"before": deepcopy(before_tr), "after": deepcopy(after_tr)}
                if field_diffs:
                    undo_entries.append({"id": patch.id, "fields": field_diffs})

                diff_items.append({
                    "id": patch.id,
                    "fields": changed,
                    "voice_changed": voice_changed,
                })

            if body.dry_run:
                return {
                    "ok": True,
                    "dry_run": True,
                    "changed_count": len(diff_items),
                    "changes": diff_items,
                    "voice_affected_ids": voice_affected,
                    "base_fingerprint": fingerprint(doc),
                }

            history_id = None
            if diff_items:
                history = doc.setdefault("direction_history", [])
                history_id = uuid.uuid4().hex[:12]
                history.append({
                    "id": history_id,
                    "version": 2,
                    "scene_index": index,
                    "source": body.source,
                    "entries": undo_entries,
                })
                del history[:-10]
                doc["scenes"][index] = scene
                store.save(doc)

            resp: dict[str, Any] = {
                "ok": True,
                "dry_run": False,
                "history_id": history_id,
                "base_fingerprint": fingerprint(doc),
                "changed_count": len(diff_items),
                "changes": diff_items,
                "voice_affected_ids": voice_affected,
            }
            if not body.compact:
                resp["story"] = presentation(doc)
            return resp

    @app.post("/stories/{id}/direct/undo")
    async def undo_direct(id: str, body: UndoDirectRequest | None = None):
        """Surgically undo a batch direction entry without losing history on conflict or overwriting later manual edits."""
        with _DIRECTION_LOCK:
            doc = story_or_404(id)
            if author.busy(id) or any(
                job.get("status") == "working"
                for key, job in exports.jobs.items()
                if key == id or key.startswith(id + "-scene-")
            ):
                raise HTTPException(409, "请先停止当前制作或导出")
            history = doc.get("direction_history") or []
            if not history:
                raise HTTPException(409, "没有可撤销的导演编排记录")

            current_fp = fingerprint(doc)
            if body and body.base_fingerprint and body.base_fingerprint != current_fp:
                raise HTTPException(409, "剧本在撤销确认期间已被再次修改，请刷新后重新确认")

            force = bool(body.force) if body else False
            compact = bool(body.compact) if body else False
            wanted_id = body.history_id if body else None
            if wanted_id is not None:
                target_idx = next((i for i, item in enumerate(history) if item.get("id") == wanted_id), None)
                if target_idx is None:
                    raise HTTPException(404, "没有找到指定的导演撤销记录")
            else:
                target_idx = len(history) - 1

            snap = history[target_idx]
            snap_id = snap.get("id")
            conflicts: list[dict[str, str]] = []
            reverted_lines: list[str] = []

            def build_resp(undone: bool, fp_val: str) -> dict[str, Any]:
                base = {} if compact else presentation(doc)
                base.update(
                    undone=undone,
                    history_id=snap_id,
                    base_fingerprint=fp_val,
                    undo_conflicts=conflicts,
                    reverted_lines=reverted_lines,
                )
                return base

            if snap.get("version") == 2 and isinstance(snap.get("entries"), list):
                by_line_id: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
                for sc in (doc.get("scenes") or []):
                    for line in (sc.get("lines") or []):
                        if isinstance(line, dict) and line.get("id"):
                            by_line_id[line["id"]] = (sc, line)
                # Phase 1: pre-check all conflicts BEFORE mutating doc or popping history!
                for entry in snap["entries"]:
                    lid = entry.get("id")
                    pair = by_line_id.get(lid)
                    if pair is None:
                        conflicts.append({"line_id": str(lid), "field": "*"})
                        continue
                    sc, line = pair
                    for field, diff in (entry.get("fields") or {}).items():
                        if field == "audio_revision":
                            continue
                        cur_val = _read_line_transition(sc, lid) if field == "line_transition" else line.get(field, _MISSING)
                        after_val = diff.get("after", _MISSING)
                        if cur_val != after_val:
                            conflicts.append({"line_id": lid, "field": field})

                if conflicts and not force:
                    return build_resp(False, current_fp)

                # Phase 2: apply revert cleanly and pop ONLY the targeted entry.
                history.pop(target_idx)
                for entry in snap["entries"]:
                    lid = entry.get("id")
                    pair = by_line_id.get(lid)
                    if pair is None:
                        continue
                    sc, line = pair
                    prev_sigs = [
                        (t["id"], adapter.voice_signature(t)[0])
                        for t in voice_targets(line, adapter)
                    ]
                    reverted_any = False
                    for field, diff in (entry.get("fields") or {}).items():
                        if field == "audio_revision":
                            continue
                        before_val = diff.get("before", _MISSING)
                        if field == "line_transition":
                            _write_line_transition(sc, lid, before_val)
                        elif before_val == _MISSING:
                            line.pop(field, None)
                        else:
                            line[field] = deepcopy(before_val)
                        reverted_any = True
                    if reverted_any:
                        reverted_lines.append(lid)
                        next_sigs = [
                            (t["id"], adapter.voice_signature(t)[0])
                            for t in voice_targets(line, adapter)
                        ]
                        if prev_sigs != next_sigs:
                            line["audio_revision"] = uuid.uuid4().hex
                conflicts = []
            else:
                # Legacy v1 whole-scene snapshot cannot safely detect later manual edits; refuse unless force=True.
                if not force:
                    conflicts = [{"line_id": "*", "field": "legacy_snapshot"}]
                    return build_resp(False, current_fp)
                history.pop(target_idx)
                s_idx = snap.get("scene_index")
                if isinstance(s_idx, int) and 0 <= s_idx < len(doc.get("scenes") or []):
                    doc["scenes"][s_idx]["lines"] = deepcopy(snap["lines"])

            doc["direction_history"] = history
            store.save(doc)
            return build_resp(True, fingerprint(doc))
