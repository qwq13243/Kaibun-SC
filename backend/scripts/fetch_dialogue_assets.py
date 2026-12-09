"""Download the official Shiny Colors talkbox frame and OFL Rounded Mplus 1c fonts into data/dialogue_themes/shiny-colors/.

Downloaded assets stay under KAIBUN_DATA_PATH (ignored by Git) so no proprietary game assets enter source releases.
"""

from __future__ import annotations

import sys
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "backend"))
from paths import data_root, load_environment

SHINY_ASSETS = {
    "text_frame_001.png": "https://viewer.shinycolors.moe/images/event/text_frame/001.png",
    "RoundedMplus1c-Medium.ttf": "https://raw.githubusercontent.com/google/fonts/main/ofl/roundedmplus1c/RoundedMplus1c-Medium.ttf",
    "RoundedMplus1c-Bold.ttf": "https://raw.githubusercontent.com/google/fonts/main/ofl/roundedmplus1c/RoundedMplus1c-Bold.ttf",
    "OFL.txt": "https://raw.githubusercontent.com/google/fonts/main/ofl/roundedmplus1c/OFL.txt",
}


def sync_shiny_dialogue_assets(dialogue_themes_dir: Path | None = None, *, force: bool = False) -> dict[str, str]:
    target_dir = (dialogue_themes_dir or (data_root() / "dialogue_themes")) / "shiny-colors"
    target_dir.mkdir(parents=True, exist_ok=True)
    results: dict[str, str] = {}
    with httpx.Client(
        timeout=httpx.Timeout(40, connect=15),
        follow_redirects=True,
        headers={"User-Agent": "kaibun local dialogue asset sync"},
    ) as client:
        for filename, url in SHINY_ASSETS.items():
            dest = target_dir / filename
            if dest.is_file() and dest.stat().st_size > 0 and not force:
                results[filename] = "cached"
                continue
            resp = client.get(url)
            resp.raise_for_status()
            if not resp.content:
                raise ValueError(f"下载 {filename} 为空")
            tmp = dest.with_suffix(dest.suffix + ".tmp")
            try:
                tmp.write_bytes(resp.content)
                tmp.replace(dest)
            finally:
                tmp.unlink(missing_ok=True)
            results[filename] = "downloaded"
    return results


if __name__ == "__main__":
    load_environment()
    res = sync_shiny_dialogue_assets()
    for k, v in res.items():
        print(f"{k}: {v}")
