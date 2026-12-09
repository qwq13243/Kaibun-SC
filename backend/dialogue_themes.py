"""Local dialogue box & subtitle themes (including custom box images and locked presets).

Stored under KAIBUN_DATA_PATH/dialogue_themes so user-imported assets and themes
stay out of git and survive updates.
"""

from __future__ import annotations

import base64
import json
import re
import shutil
import threading
import uuid
from copy import deepcopy
from datetime import UTC, datetime
from io import BytesIO
from pathlib import Path
from typing import Any, Literal

from fastapi import HTTPException
from PIL import Image, ImageOps, UnidentifiedImageError
from pydantic import BaseModel, ConfigDict, Field

SUPPORTED_VERSION = 1
VALID_ID = re.compile(r"^[a-z][a-z0-9_-]{1,39}$")
VALID_COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
MAX_IMAGE_BYTES = 8 * 1024 * 1024
MAX_IMAGE_SIDE = 4096
FORMAT_EXT = {"PNG": ".png", "WEBP": ".webp", "JPEG": ".jpg"}
VALID_IMAGE_KINDS = frozenset({"box", "nameplate"})

BOX_MODES = frozenset({"character_color", "color", "image", "none"})
IMAGE_FITS = frozenset({"fill", "contain", "cover"})
NAME_BG_MODES = frozenset({"character_color", "color", "image", "none"})
TEXT_LANGUAGES = frozenset({"zh", "ja", "both"})
TEXT_ALIGNS = frozenset({"left", "center", "right"})
TEXT_COLOR_MODES = frozenset({"fixed", "character_color"})

SHINY_FONT_FILES = ("RoundedMplus1c-Medium.ttf", "RoundedMplus1c-Bold.ttf")
SHINY_ORIGINAL_FONT_FILES = ("primula-HummingStd-E-1.woff2", "primula-HummingStd-E-2.woff2")
SHINY_ORIGINAL_FAMILY = "'ShinyHumming', "
SHINY_CHINESE_FONT_FILE = "yuanti.woff2"
SHINY_CHINESE_FAMILY = "'ShinyYuanti', "
COMPAT_FONT_FILES = ("AlimamaShuHeiTi.ttf", "TsunagiGothic.ttf")
ALL_LOCAL_FONT_FILES = SHINY_FONT_FILES + SHINY_ORIGINAL_FONT_FILES + (SHINY_CHINESE_FONT_FILE,) + COMPAT_FONT_FILES

FONT_PRESETS = [
    {"id": "sans", "label": "默认黑体（微软雅黑 / 思源黑体）", "family": "'Microsoft YaHei', 'Noto Sans CJK SC', 'PingFang SC', sans-serif"},
    {"id": "shiny-db", "label": "闪耀圆体（Rounded Mplus 1c · 近似 enza）", "family": "'ShinyRounded', 'Hiragino Maru Gothic ProN', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif"},
    {"id": "serif", "label": "典雅宋体（思源宋体 / 宋体）", "family": "'Noto Serif CJK SC', 'Songti SC', 'SimSun', serif"},
    {"id": "rounded", "label": "圆体（幼圆 / 圆黑）", "family": "'YouYuan', 'PingFang SC', 'Hiragino Maru Gothic ProN', 'Microsoft YaHei', sans-serif"},
    {"id": "jp-sans", "label": "日系无衬线（Yu Gothic / Meiryo）", "family": "'Yu Gothic UI', 'Meiryo', 'Noto Sans JP', 'Microsoft YaHei', sans-serif"},
    {"id": "mono", "label": "像素 / 等宽风", "family": "'Cascadia Mono', 'Consolas', 'Microsoft YaHei', monospace"},
]
SHINY_ORIGINAL_PRESET = {
    "id": "shiny-humming",
    "label": "闪耀色彩原版（日文 Humming Std E）",
    "family": SHINY_ORIGINAL_FAMILY + FONT_PRESETS[1]["family"],
}
SHINY_CHINESE_PRESET = {
    "id": "shiny-yuanti",
    "label": "闪耀色彩汉化圆体",
    "family": SHINY_CHINESE_FAMILY + SHINY_ORIGINAL_PRESET["family"],
}


class DialogueThemeError(ValueError):
    """Safe user-facing validation error for dialogue box themes."""


def _num(val: Any, default: float, lo: float, hi: float, digits: int = 2) -> float:
    try:
        v = float(val)
        if not (v == v and abs(v) != float("inf")):
            return default
    except (TypeError, ValueError):
        return default
    return round(max(lo, min(hi, v)), digits)


def _color(val: Any, default: str) -> str:
    if isinstance(val, str) and VALID_COLOR.fullmatch(val.strip()):
        return val.strip().lower()
    return default


def _str_enum(val: Any, valid: frozenset[str], default: str) -> str:
    return val if isinstance(val, str) and val in valid else default


def default_theme_template() -> dict[str, Any]:
    return {
        "id": "default-kaibun",
        "name": "怪文书经典（默认）",
        "builtin": True,
        "enabled": True,
        "box": {
            "mode": "character_color",
            "color": "#242731",
            "opacity": 0.78,
            "image": None,
            "imageFit": "fill",
            "x": 8.0,
            "y": 79.0,
            "width": 84.0,
            "height": 18.0,
            "borderRadius": 22,
            "borderColor": "#ffffff",
            "borderWidth": 0,
            "paddingTop": 18,
            "paddingRight": 36,
            "paddingBottom": 18,
            "paddingLeft": 36,
        },
        "nameplate": {
            "show": False,
            "x": 8.0,
            "y": 72.5,
            "paddingX": 26,
            "paddingY": 8,
            "borderRadius": 12,
            "bgMode": "character_color",
            "bgColor": "#1e293b",
            "bgOpacity": 0.9,
            "image": None,
            "textColor": "#ffffff",
            "fontSize": 32,
            "fontWeight": "700",
            "strokeColor": "#000000",
            "strokeWidth": 1,
        },
        "text": {
            "language": "zh",
            "fontFamily": FONT_PRESETS[0]["family"],
            "fontSize": 48,
            "minFontSize": 16,
            "lineHeight": 1.35,
            "fontWeight": "700",
            "align": "center",
            "colorMode": "fixed",
            "color": "#ffffff",
            "secondaryColor": "#e2e8f0",
            "strokeColor": "#000000",
            "strokeWidth": 1.0,
            "shadow": True,
        },
    }


def builtin_themes() -> dict[str, dict[str, Any]]:
    kaibun = default_theme_template()

    shiny = deepcopy(kaibun)
    shiny.update(id="shiny-colors", name="闪耀色彩经典", builtin=True, locked=True)
    # Enza scenarioPlayer layout scaled from 1136x640 -> 1920x1080:
    # origin (80,464) -> (135.2, 783.0), body offset (148,60) -> padLeft 250 / padTop 101,
    # wrap width 661 -> 1117px (padRight 52), nameplate offset (160,14) -> (405.6, 806.6),
    # The enza translation patch uses yuanti for the Humming dialogue slot.
    shiny["box"].update(
        mode="image",
        color="#fef6f7",
        opacity=1.0,
        image="shiny-colors/text_frame_001.png",
        imageFit="fill",
        x=7.0,
        y=72.5,
        width=73.9,
        height=25.3,
        borderRadius=0,
        borderColor="#ffffff",
        borderWidth=0,
        paddingTop=101,
        paddingRight=52,
        paddingBottom=22,
        paddingLeft=250,
    )
    shiny["nameplate"].update(
        show=True,
        x=21.1,
        y=74.7,
        paddingX=4,
        paddingY=2,
        borderRadius=0,
        bgMode="none",
        bgColor="#ffffff",
        bgOpacity=0.0,
        textColor="#555555",
        fontSize=37,
        fontWeight="400",
        strokeColor="#000000",
        strokeWidth=0.0,
    )
    shiny["text"].update(
        language="zh",
        fontFamily=SHINY_CHINESE_PRESET["family"],
        fontSize=37,
        minFontSize=18,
        lineHeight=1.37,
        fontWeight="400",
        align="left",
        colorMode="fixed",
        color="#555555",
        secondaryColor="#6b6569",
        strokeColor="#000000",
        strokeWidth=0.0,
        shadow=False,
    )

    classic = deepcopy(kaibun)
    classic.update(id="classic-vn", name="经典半透明框", builtin=True)
    classic["box"].update(
        mode="color",
        color="#0f172a",
        opacity=0.84,
        x=6.0,
        y=72.0,
        width=88.0,
        height=24.0,
        borderRadius=16,
        borderColor="#94a3b8",
        borderWidth=2,
        paddingTop=26,
        paddingRight=44,
        paddingBottom=22,
        paddingLeft=44,
    )
    classic["nameplate"].update(show=True, x=7.5, y=65.5, bgMode="character_color", bgOpacity=0.92, fontSize=32)
    classic["text"].update(language="zh", fontSize=40, align="left", lineHeight=1.42)

    sub_only = deepcopy(kaibun)
    sub_only.update(id="subtitle-only", name="无框电影字幕", builtin=True)
    sub_only["box"].update(mode="none", x=6.0, y=80.0, width=88.0, height=16.0, paddingTop=8, paddingBottom=8)
    sub_only["nameplate"].update(show=False)
    sub_only["text"].update(fontSize=46, strokeWidth=2.2, shadow=True, align="center")

    none_theme = deepcopy(kaibun)
    none_theme.update(id="none", name="纯画面无字幕", builtin=True, enabled=False)
    none_theme["box"].update(mode="none")
    none_theme["nameplate"].update(show=False)

    return {
        kaibun["id"]: kaibun,
        shiny["id"]: shiny,
        classic["id"]: classic,
        sub_only["id"]: sub_only,
        none_theme["id"]: none_theme,
    }


def normalize_theme(raw: dict[str, Any], *, existing: dict[str, Any] | None = None) -> dict[str, Any]:
    base = deepcopy(existing or default_theme_template())
    name = " ".join(str(raw.get("name") or base.get("name") or "").splitlines()).strip()[:50]
    if not name:
        raise DialogueThemeError("请填写字幕样式名称")
    base["name"] = name
    base["enabled"] = bool(raw.get("enabled", base.get("enabled", True)))

    raw_box = raw.get("box") if isinstance(raw.get("box"), dict) else {}
    b = base["box"]
    b["mode"] = _str_enum(raw_box.get("mode", b["mode"]), BOX_MODES, "character_color")
    b["color"] = _color(raw_box.get("color"), b["color"])
    b["opacity"] = _num(raw_box.get("opacity", b["opacity"]), 0.8, 0.0, 1.0, 2)
    b["imageFit"] = _str_enum(raw_box.get("imageFit", b["imageFit"]), IMAGE_FITS, "fill")
    b["width"] = _num(raw_box.get("width", b["width"]), 84.0, 10.0, 100.0, 1)
    b["height"] = _num(raw_box.get("height", b["height"]), 18.0, 5.0, 65.0, 1)
    b["x"] = _num(raw_box.get("x", b["x"]), 8.0, 0.0, round(100.0 - b["width"], 1), 1)
    b["y"] = _num(raw_box.get("y", b["y"]), 78.0, 0.0, round(100.0 - b["height"], 1), 1)
    b["borderRadius"] = int(_num(raw_box.get("borderRadius", b["borderRadius"]), 16, 0, 80, 0))
    b["borderColor"] = _color(raw_box.get("borderColor"), b["borderColor"])
    b["borderWidth"] = int(_num(raw_box.get("borderWidth", b["borderWidth"]), 0, 0, 16, 0))
    for pad in ("paddingTop", "paddingRight", "paddingBottom", "paddingLeft"):
        b[pad] = int(_num(raw_box.get(pad, b[pad]), 20, 0, 600, 0))
    # Clamp borderWidth & horizontal/vertical padding deducting actual border-box thickness so inner text stays readable.
    box_w_px = max(120.0, (b["width"] / 100.0) * 1920.0)
    box_h_px = max(54.0, (b["height"] / 100.0) * 1080.0)
    eff_border = b["borderWidth"] if b["mode"] != "none" else 0
    if eff_border > 0:
        max_border = max(0, int((box_h_px - 44) // 2))
        if eff_border > max_border:
            b["borderWidth"] = max_border
            eff_border = max_border
    avail_w = max(120.0, box_w_px - 2 * eff_border)
    avail_h = max(44.0, box_h_px - 2 * eff_border)
    max_pad_x = max(0, int(avail_w - 120))
    sum_pad_x = b["paddingLeft"] + b["paddingRight"]
    if sum_pad_x > max_pad_x and sum_pad_x > 0:
        scale_x = max_pad_x / sum_pad_x
        b["paddingLeft"] = int(b["paddingLeft"] * scale_x)
        b["paddingRight"] = max(0, max_pad_x - b["paddingLeft"])
    max_pad_y = max(0, int(avail_h - 44))
    sum_pad_y = b["paddingTop"] + b["paddingBottom"]
    if sum_pad_y > max_pad_y and sum_pad_y > 0:
        scale_y = max_pad_y / sum_pad_y
        b["paddingTop"] = int(b["paddingTop"] * scale_y)
        b["paddingBottom"] = max(0, max_pad_y - b["paddingTop"])

    raw_np = raw.get("nameplate") if isinstance(raw.get("nameplate"), dict) else {}
    np = base["nameplate"]
    np["show"] = bool(raw_np.get("show", np["show"]))
    np["x"] = _num(raw_np.get("x", np["x"]), 8.0, 0.0, 92.0, 1)
    np["y"] = _num(raw_np.get("y", np["y"]), 66.0, 0.0, 92.0, 1)
    np["paddingX"] = int(_num(raw_np.get("paddingX", np["paddingX"]), 24, 0, 120, 0))
    np["paddingY"] = int(_num(raw_np.get("paddingY", np["paddingY"]), 8, 0, 60, 0))
    np["borderRadius"] = int(_num(raw_np.get("borderRadius", np["borderRadius"]), 10, 0, 60, 0))
    np["bgMode"] = _str_enum(raw_np.get("bgMode", np["bgMode"]), NAME_BG_MODES, "character_color")
    np["bgColor"] = _color(raw_np.get("bgColor"), np["bgColor"])
    np["bgOpacity"] = _num(raw_np.get("bgOpacity", np["bgOpacity"]), 0.9, 0.0, 1.0, 2)
    np["textColor"] = _color(raw_np.get("textColor"), np["textColor"])
    np["fontSize"] = int(_num(raw_np.get("fontSize", np["fontSize"]), 32, 14, 72, 0))
    np["fontWeight"] = str(raw_np.get("fontWeight", np["fontWeight"])) if str(raw_np.get("fontWeight", np["fontWeight"])) in ("400", "500", "600", "700", "800") else "700"
    np["strokeColor"] = _color(raw_np.get("strokeColor"), np["strokeColor"])
    np["strokeWidth"] = _num(raw_np.get("strokeWidth", np["strokeWidth"]), 1.0, 0.0, 8.0, 1)

    raw_txt = raw.get("text") if isinstance(raw.get("text"), dict) else {}
    tx = base["text"]
    tx["language"] = _str_enum(raw_txt.get("language", tx["language"]), TEXT_LANGUAGES, "zh")
    ff = raw_txt.get("fontFamily")
    if isinstance(ff, str) and ff.strip() and len(ff) <= 200 and ";" not in ff and "{" not in ff and "}" not in ff:
        tx["fontFamily"] = ff.strip()
    tx["fontSize"] = int(_num(raw_txt.get("fontSize", tx["fontSize"]), 44, 16, 96, 0))
    tx["minFontSize"] = int(_num(raw_txt.get("minFontSize", tx["minFontSize"]), 16, 12, tx["fontSize"], 0))
    tx["lineHeight"] = _num(raw_txt.get("lineHeight", tx["lineHeight"]), 1.38, 1.0, 2.2, 2)
    tx["fontWeight"] = str(raw_txt.get("fontWeight", tx["fontWeight"])) if str(raw_txt.get("fontWeight", tx["fontWeight"])) in ("400", "500", "600", "700", "800") else "700"
    tx["align"] = _str_enum(raw_txt.get("align", tx["align"]), TEXT_ALIGNS, "center")
    tx["colorMode"] = _str_enum(raw_txt.get("colorMode", tx["colorMode"]), TEXT_COLOR_MODES, "fixed")
    tx["color"] = _color(raw_txt.get("color"), tx["color"])
    tx["secondaryColor"] = _color(raw_txt.get("secondaryColor"), tx["secondaryColor"])
    tx["strokeColor"] = _color(raw_txt.get("strokeColor"), tx["strokeColor"])
    tx["strokeWidth"] = _num(raw_txt.get("strokeWidth", tx["strokeWidth"]), 1.0, 0.0, 8.0, 1)
    tx["shadow"] = bool(raw_txt.get("shadow", tx["shadow"]))
    return base


def _decode_image(encoded: str) -> tuple[bytes, str]:
    payload = encoded.strip()
    if payload.startswith("data:"):
        _, _, payload = payload.partition(",")
    if len(payload) > int(MAX_IMAGE_BYTES * 1.4):
        raise DialogueThemeError("图片大小需在 8MB 以内")
    try:
        raw = base64.b64decode(payload, validate=True)
    except ValueError:
        raise DialogueThemeError("图片编码无效，请重新选择图片") from None
    if not raw or len(raw) > MAX_IMAGE_BYTES:
        raise DialogueThemeError("图片大小需在 8MB 以内")
    prev_max = Image.MAX_IMAGE_PIXELS
    Image.MAX_IMAGE_PIXELS = MAX_IMAGE_SIDE * MAX_IMAGE_SIDE
    try:
        with Image.open(BytesIO(raw)) as img:
            fmt = (img.format or "").upper()
            if fmt not in FORMAT_EXT:
                raise DialogueThemeError("仅支持 PNG、WebP 或 JPEG 图片")
            width, height = img.size
            if width <= 0 or height <= 0 or width > MAX_IMAGE_SIDE or height > MAX_IMAGE_SIDE:
                raise DialogueThemeError(f"图片分辨率不能超过 {MAX_IMAGE_SIDE}×{MAX_IMAGE_SIDE}")
            img.load()
            fixed = ImageOps.exif_transpose(img)
            out = BytesIO()
            if fmt == "JPEG":
                fixed.convert("RGB").save(out, format="JPEG", quality=92)
            elif fmt == "WEBP":
                fixed.save(out, format="WEBP", quality=92)
            else:
                fixed.save(out, format="PNG")
            return out.getvalue(), FORMAT_EXT[fmt]
    except DialogueThemeError:
        raise
    except (UnidentifiedImageError, Image.DecompressionBombError, OSError, ValueError):
        raise DialogueThemeError("无法解析图片文件，请换一张 PNG、WebP 或 JPEG 图片") from None
    finally:
        Image.MAX_IMAGE_PIXELS = prev_max


BUNDLED_DIR = (Path(__file__).resolve().parents[1] / "config" / "dialogue_themes").resolve()


class DialogueThemeStore:
    def __init__(self, directory: Path, bundled_directory: Path | None = None):
        self.directory = Path(directory).resolve()
        self.directory.mkdir(parents=True, exist_ok=True)
        self.bundled_directory = Path(bundled_directory).resolve() if bundled_directory is not None else BUNDLED_DIR
        self.registry_path = self.directory / "registry.json"
        self._lock = threading.RLock()
        self._builtins = builtin_themes()

    def _read_registry(self, *, strict: bool = False) -> dict[str, Any]:
        if not self.registry_path.is_file():
            return {"version": SUPPORTED_VERSION, "default_theme_id": "default-kaibun", "themes": {}}
        try:
            data = json.loads(self.registry_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            if strict:
                raise DialogueThemeError("字幕主题配置文件损坏，已中止写入以防覆盖原数据") from exc
            return {"version": SUPPORTED_VERSION, "default_theme_id": "default-kaibun", "themes": {}}
        if not isinstance(data, dict) or data.get("version", 1) != SUPPORTED_VERSION:
            if strict:
                raise DialogueThemeError("字幕主题配置版本不受支持，已中止写入")
            return {"version": SUPPORTED_VERSION, "default_theme_id": "default-kaibun", "themes": {}}
        return {
            "version": SUPPORTED_VERSION,
            "default_theme_id": data.get("default_theme_id") if isinstance(data.get("default_theme_id"), str) else "default-kaibun",
            "themes": data.get("themes") if isinstance(data.get("themes"), dict) else {},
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
        for root in (self.directory, self.bundled_directory):
            if not root.is_dir():
                continue
            path = (root / rel).resolve()
            try:
                path.relative_to(root)
            except ValueError:
                continue
            if path.is_file():
                return path
        return None

    def _rel_asset_posix(self, path: Path) -> str:
        for root in (self.directory, self.bundled_directory):
            try:
                return path.resolve().relative_to(root).as_posix()
            except ValueError:
                continue
        return path.name

    def _present_theme(self, theme: dict[str, Any], *, for_export: bool = False) -> dict[str, Any]:
        out = deepcopy(theme)
        tid = out["id"]
        family = out["text"]["fontFamily"]
        if SHINY_ORIGINAL_FAMILY in family and not self._has_original_fonts():
            family = family.replace(SHINY_ORIGINAL_FAMILY, "", 1)
        if SHINY_CHINESE_FAMILY in family and not self.font_path(SHINY_CHINESE_FONT_FILE):
            family = family.replace(SHINY_CHINESE_FAMILY, "", 1)
        out["text"]["fontFamily"] = family
        for section, kind in (("box", "box"), ("nameplate", "nameplate")):
            rel = out[section].get("image")
            path = self._resolve_asset(rel)
            if path is not None:
                if for_export:
                    rel_posix = self._rel_asset_posix(path)
                    out[section]["imageUrl"] = "/dialogue-themes/" + rel_posix
                else:
                    try:
                        ver = path.stat().st_mtime_ns
                    except OSError:
                        ver = 0
                    out[section]["imageUrl"] = f"/api/kaibun/dialogue-themes/{tid}/asset/{kind}?v={ver}"
            else:
                out[section]["imageUrl"] = None
        return out

    def default_theme_id(self) -> str:
        with self._lock:
            reg = self._read_registry()
        tid = reg["default_theme_id"]
        if tid in self._builtins or tid in reg["themes"]:
            return tid
        return "default-kaibun"

    def _resolve_raw(self, reg: dict[str, Any], theme_id: str | None) -> dict[str, Any]:
        """Resolve theme chain: explicit existing ID -> existing global default -> built-in default."""
        if theme_id:
            found = self._builtins.get(theme_id) or reg["themes"].get(theme_id)
            if isinstance(found, dict):
                return found
        default_id = reg.get("default_theme_id")
        if default_id:
            found = self._builtins.get(default_id) or reg["themes"].get(default_id)
            if isinstance(found, dict):
                return found
        return self._builtins["default-kaibun"]

    def get(self, theme_id: str | None, *, for_export: bool = False) -> dict[str, Any]:
        with self._lock:
            reg = self._read_registry()
            raw = self._resolve_raw(reg, theme_id)
            return self._present_theme(raw, for_export=for_export)

    def _local_font_files_for_theme(self, raw: dict[str, Any]) -> list[str]:
        family = str((raw.get("text") or {}).get("fontFamily") or "")
        needed: list[str] = []
        if "ShinyYuanti" in family:
            needed.append(SHINY_CHINESE_FONT_FILE)
        if "ShinyHumming" in family:
            needed.extend(SHINY_ORIGINAL_FONT_FILES)
        if "ShinyRounded" in family:
            needed.extend(SHINY_FONT_FILES)
        if "AlimamaShuHeiTi" in family:
            needed.append("AlimamaShuHeiTi.ttf")
        if "TsunagiGothic" in family:
            needed.append("TsunagiGothic.ttf")
        return needed

    def _font_fingerprint(self, raw: dict[str, Any]) -> dict[str, tuple[str, int, int]]:
        fonts: dict[str, tuple[str, int, int]] = {}
        for fname in self._local_font_files_for_theme(raw):
            fpath = self._resolve_asset(f"shiny-colors/{fname}")
            if fpath is not None:
                st = fpath.stat()
                fonts[fname] = (fpath.name, st.st_size, st.st_mtime_ns)
        return fonts

    def theme_fingerprint_data(self, theme_id: str | None) -> dict[str, Any]:
        with self._lock:
            reg = self._read_registry()
            raw = self._resolve_raw(reg, theme_id)
            files = {}
            for section in ("box", "nameplate"):
                path = self._resolve_asset(raw[section].get("image"))
                if path is not None:
                    st = path.stat()
                    files[section] = (path.name, st.st_size, st.st_mtime_ns)
            return {"theme": deepcopy(raw), "files": files, "fonts": self._font_fingerprint(raw)}

    def freeze_for_export(self, theme_id: str | None, asset_dir: Path) -> tuple[dict[str, Any], dict[str, Any]]:
        """Atomically snapshot the effective theme and copy its assets for an in-flight export."""
        asset_dir.mkdir(parents=True, exist_ok=True)
        with self._lock:
            reg = self._read_registry()
            raw = deepcopy(self._resolve_raw(reg, theme_id))
            files = {}
            presented = self._present_theme(raw, for_export=True)
            for section in ("box", "nameplate"):
                path = self._resolve_asset(raw[section].get("image"))
                if path is not None:
                    st = path.stat()
                    files[section] = (path.name, st.st_size, st.st_mtime_ns)
                    dest = asset_dir / f"{section}-{path.name}"
                    shutil.copy2(path, dest)
                    presented[section]["imageUrl"] = "/dialogue-themes/" + dest.name
                else:
                    presented[section]["imageUrl"] = None
            # Freeze local fonts referenced by the theme so MP4 export renders identical typography offline.
            fonts_dir = asset_dir / "fonts"
            fonts_sig = self._font_fingerprint(raw)
            for fname in fonts_sig:
                fpath = self._resolve_asset(f"shiny-colors/{fname}")
                if fpath is not None:
                    fonts_dir.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(fpath, fonts_dir / fname)
            return presented, {"theme": raw, "files": files, "fonts": fonts_sig}

    def shiny_assets_ready(self) -> bool:
        if self._resolve_asset("shiny-colors/text_frame_001.png") is None:
            return False
        return self.font_path(SHINY_CHINESE_FONT_FILE) is not None or all(self.font_path(name) for name in SHINY_FONT_FILES)

    def _has_original_fonts(self) -> bool:
        return all(self.font_path(name) for name in SHINY_ORIGINAL_FONT_FILES)

    def font_path(self, filename: str) -> Path | None:
        if filename not in ALL_LOCAL_FONT_FILES:
            return None
        return self._resolve_asset(f"shiny-colors/{filename}")

    def list_payload(self) -> dict[str, Any]:
        with self._lock:
            reg = self._read_registry()
        items = [self._present_theme(t) for t in self._builtins.values()]
        for tid, raw in reg["themes"].items():
            if isinstance(raw, dict) and tid not in self._builtins:
                items.append(self._present_theme(raw))
        fonts = list(FONT_PRESETS)
        if self._has_original_fonts():
            fonts.append(SHINY_ORIGINAL_PRESET)
        if self.font_path(SHINY_CHINESE_FONT_FILE):
            fonts.append({**SHINY_CHINESE_PRESET, "family": self._present_theme(self._builtins["shiny-colors"])["text"]["fontFamily"]})
        return {
            "default_theme_id": self.default_theme_id(),
            "shiny_assets_ready": self.shiny_assets_ready(),
            "fonts": fonts,
            "themes": items,
        }

    def asset_path(self, tid: str, kind: str) -> Path | None:
        if kind not in VALID_IMAGE_KINDS:
            return None
        with self._lock:
            reg = self._read_registry()
        raw = self._builtins.get(tid) or reg["themes"].get(tid)
        if not isinstance(raw, dict):
            return None
        rel = (raw.get(kind) or {}).get("image")
        return self._resolve_asset(rel)

    def save_theme(self, payload: dict[str, Any]) -> dict[str, Any]:
        with self._lock:
            reg = self._read_registry(strict=True)
            raw_id = (payload.get("id") or "").strip().lower() if isinstance(payload.get("id"), str) else ""
            if raw_id:
                if raw_id in self._builtins:
                    raise DialogueThemeError("内置模板不可直接覆盖，请复制为新样式后再编辑")
                if not VALID_ID.fullmatch(raw_id):
                    raise DialogueThemeError("样式 ID 需以小写字母开头，仅含小写字母、数字、下划线或连字符")
                tid = raw_id
            else:
                tid = f"theme_{uuid.uuid4().hex[:8]}"
                while tid in reg["themes"] or tid in self._builtins:
                    tid = f"theme_{uuid.uuid4().hex[:8]}"

            existing = reg["themes"].get(tid) if isinstance(reg["themes"].get(tid), dict) else None
            clone_from = (payload.get("clone_from") or "").strip() if isinstance(payload.get("clone_from"), str) else ""
            clone_source: dict[str, Any] | None = None
            if clone_from and existing is None:
                clone_source = self._builtins.get(clone_from) or reg["themes"].get(clone_from)
                if not isinstance(clone_source, dict):
                    raise DialogueThemeError("未找到要复制的源字幕样式")

            base_record = existing if existing is not None else clone_source
            record = normalize_theme(payload, existing=base_record)
            record["id"] = tid
            record["builtin"] = False
            record["updated_at"] = datetime.now(UTC).isoformat()

            copied_files: list[Path] = []
            if clone_source is not None:
                folder = self.directory / tid
                for kind in VALID_IMAGE_KINDS:
                    src_path = self._resolve_asset((clone_source.get(kind) or {}).get("image"))
                    if src_path is not None:
                        folder.mkdir(parents=True, exist_ok=True)
                        dest = folder / f"{kind}-{uuid.uuid4().hex[:8]}{src_path.suffix}"
                        shutil.copy2(src_path, dest)
                        copied_files.append(dest)
                        record[kind]["image"] = dest.relative_to(self.directory).as_posix()
                    else:
                        record[kind]["image"] = None

            reg["themes"][tid] = record
            try:
                self._write_registry(reg)
            except Exception:
                for path in copied_files:
                    path.unlink(missing_ok=True)
                raise
            return self._present_theme(record)

    def save_image(self, tid: str, kind: str, image_base64: str | None, *, clear: bool = False) -> dict[str, Any]:
        if kind not in VALID_IMAGE_KINDS:
            raise DialogueThemeError("仅支持上传对话框背景图（box）或人名栏底图（nameplate）")
        decoded: tuple[bytes, str] | None = None
        if not clear:
            if not image_base64:
                raise DialogueThemeError("请提供图片内容")
            decoded = _decode_image(image_base64)

        with self._lock:
            reg = self._read_registry(strict=True)
            if tid in self._builtins:
                raise DialogueThemeError("内置模板不可上传图片，请先复制为自定义样式")
            entry = reg["themes"].get(tid)
            if not isinstance(entry, dict):
                raise DialogueThemeError("没有找到这个字幕样式")

            old_path = self._resolve_asset((entry.get(kind) or {}).get("image"))
            new_dest: Path | None = None
            if clear:
                entry[kind]["image"] = None
            else:
                assert decoded is not None
                data, ext = decoded
                folder = self.directory / tid
                folder.mkdir(parents=True, exist_ok=True)
                new_dest = folder / f"{kind}-{uuid.uuid4().hex[:8]}{ext}"
                temp = new_dest.with_suffix(f".{uuid.uuid4().hex}.tmp")
                try:
                    temp.write_bytes(data)
                    temp.replace(new_dest)
                finally:
                    temp.unlink(missing_ok=True)
                entry[kind]["image"] = new_dest.relative_to(self.directory).as_posix()
                if kind == "box":
                    entry["box"]["mode"] = "image"
                else:
                    entry["nameplate"]["bgMode"] = "image"
                    entry["nameplate"]["show"] = True

            entry["updated_at"] = datetime.now(UTC).isoformat()
            try:
                self._write_registry(reg)
            except Exception:
                if new_dest is not None:
                    new_dest.unlink(missing_ok=True)
                raise

            if old_path is not None and old_path != new_dest:
                old_path.unlink(missing_ok=True)
            return self._present_theme(entry)

    def delete_theme(self, tid: str) -> dict[str, Any]:
        with self._lock:
            reg = self._read_registry(strict=True)
            if tid in self._builtins:
                raise DialogueThemeError("内置模板不能删除")
            if tid not in reg["themes"]:
                raise DialogueThemeError("没有找到这个字幕样式")
            reg["themes"].pop(tid, None)
            if reg["default_theme_id"] == tid:
                reg["default_theme_id"] = "default-kaibun"
            self._write_registry(reg)
            folder = (self.directory / tid).resolve()
            try:
                folder.relative_to(self.directory)
                if folder.is_dir():
                    shutil.rmtree(folder, ignore_errors=True)
            except ValueError:
                pass
            return {"deleted": True, "id": tid, "default_theme_id": reg["default_theme_id"]}

    def set_default(self, tid: str) -> str:
        with self._lock:
            reg = self._read_registry(strict=True)
            if tid not in self._builtins and tid not in reg["themes"]:
                raise DialogueThemeError("没有找到指定的字幕样式")
            reg["default_theme_id"] = tid
            self._write_registry(reg)
            return tid


class SaveDialogueThemeBody(BaseModel):
    model_config = ConfigDict(extra="ignore")

    id: str | None = Field(default=None, max_length=40)
    clone_from: str | None = Field(default=None, max_length=40)
    name: str = Field(min_length=1, max_length=50)
    enabled: bool | None = None
    box: dict[str, Any] = Field(default_factory=dict)
    nameplate: dict[str, Any] = Field(default_factory=dict)
    text: dict[str, Any] = Field(default_factory=dict)


class DialogueThemeImageBody(BaseModel):
    kind: Literal["box", "nameplate"] = "box"
    image: str | None = Field(default=None, max_length=14_000_000)
    clear: bool = False


class SetDefaultThemeBody(BaseModel):
    theme_id: str = Field(min_length=1, max_length=40)


class StoryDialogueThemeBody(BaseModel):
    theme_id: str | None = Field(default=None, max_length=40)


def install_dialogue_theme_routes(app, store, adapter, story_or_404, presentation):
    themes: DialogueThemeStore = adapter.dialogue_themes

    @app.get("/dialogue-themes")
    async def list_dialogue_themes():
        return themes.list_payload()

    @app.post("/dialogue-themes")
    async def save_dialogue_theme(body: SaveDialogueThemeBody):
        try:
            payload = body.model_dump(exclude_none=True)
            saved = themes.save_theme(payload)
            return {"theme": saved, "catalog": themes.list_payload()}
        except DialogueThemeError as err:
            raise HTTPException(422, str(err)) from None

    @app.post("/dialogue-themes/default")
    async def set_default_dialogue_theme(body: SetDefaultThemeBody):
        try:
            default_id = themes.set_default(body.theme_id)
            return {"default_theme_id": default_id, "catalog": themes.list_payload()}
        except DialogueThemeError as err:
            raise HTTPException(422, str(err)) from None

    @app.post("/dialogue-themes/{tid}")
    async def update_dialogue_theme(tid: str, body: SaveDialogueThemeBody):
        try:
            payload = body.model_dump(exclude_none=True)
            payload["id"] = tid
            saved = themes.save_theme(payload)
            return {"theme": saved, "catalog": themes.list_payload()}
        except DialogueThemeError as err:
            raise HTTPException(422, str(err)) from None

    @app.post("/dialogue-themes/{tid}/image")
    async def upload_dialogue_theme_image(tid: str, body: DialogueThemeImageBody):
        try:
            saved = themes.save_image(tid, body.kind, body.image, clear=body.clear)
            return {"theme": saved, "catalog": themes.list_payload()}
        except DialogueThemeError as err:
            raise HTTPException(422, str(err)) from None

    @app.post("/dialogue-themes/{tid}/delete")
    async def delete_dialogue_theme(tid: str):
        try:
            result = themes.delete_theme(tid)
            # Clear stale explicit bindings on stories so they cleanly follow global default.
            for brief in store.list():
                doc = store.get(brief["id"])
                if doc and doc.get("dialogue_theme_id") == tid:
                    doc.pop("dialogue_theme_id", None)
                    store.save(doc)
            return {"result": result, "catalog": themes.list_payload()}
        except DialogueThemeError as err:
            raise HTTPException(422, str(err)) from None

    @app.post("/dialogue-themes/shiny-colors/sync")
    async def sync_shiny_colors_assets():
        import asyncio
        from scripts.fetch_dialogue_assets import sync_shiny_dialogue_assets

        try:
            synced = await asyncio.to_thread(sync_shiny_dialogue_assets, themes.directory, force=False)
            return {"synced": synced, "catalog": themes.list_payload()}
        except Exception as err:
            raise HTTPException(502, f"从 ShinyColorsDB 下载官方素材失败：{err}") from None

    @app.get("/dialogue-themes/fonts/{filename}")
    async def dialogue_theme_font(filename: str):
        from fastapi.responses import FileResponse

        path = themes.font_path(filename)
        if not path or not path.is_file():
            raise HTTPException(404, "字体尚未同步")
        media = "font/woff2" if path.suffix.lower() == ".woff2" else "font/ttf"
        return FileResponse(path, media_type=media, headers={"Cache-Control": "no-cache"})

    @app.get("/dialogue-themes/{tid}/asset/{kind}")
    async def dialogue_theme_asset(tid: str, kind: str):
        from fastapi.responses import FileResponse

        path = themes.asset_path(tid, kind)
        if not path or not path.is_file():
            raise HTTPException(404, "没有这个对话框素材")
        return FileResponse(path, headers={"Cache-Control": "public,max-age=86400"})

    @app.post("/stories/{id}/dialogue-theme")
    async def set_story_dialogue_theme(id: str, body: StoryDialogueThemeBody):
        doc = story_or_404(id)
        if body.theme_id is not None:
            catalog = themes.list_payload()
            if not any(t["id"] == body.theme_id for t in catalog["themes"]):
                raise HTTPException(422, "请选择有效的字幕样式")
            doc["dialogue_theme_id"] = body.theme_id
        else:
            doc.pop("dialogue_theme_id", None)
        store.save(doc)
        return presentation(doc)
