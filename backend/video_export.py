"""Local MP4 export, reusing finished videos and cached voice files."""
import asyncio
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
from contextlib import nullcontext
import threading
import wave
import traceback
import uuid
from array import array
from pathlib import Path

from paths import SPINE_RUNTIME
from production import cached_audio, voice_inventory, voice_lines, voice_targets, Production
from stage_states import cast_for, scene_shots


def ffmpeg_path():
    found = os.environ.get('KAIBUN_FFMPEG') or shutil.which('ffmpeg')
    if found and Path(found).is_file():
        return str(found)
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except ImportError:
        pass
    local = Path(os.environ.get('LOCALAPPDATA', '')) / 'Programs' / 'Python'
    candidates = list(local.glob('Python*/Lib/site-packages/imageio_ffmpeg/binaries/ffmpeg*.exe'))
    if candidates:
        return str(candidates[0])
    raise ValueError('未找到 FFmpeg，请安装或在 KAIBUN_FFMPEG 中指定路径')


def subtitle_pages(text, limit=60):
    import re
    pages = []
    while len(text) > limit:
        window = text[:limit]
        stops = [m.end() for m in re.finditer(r'[。！？!?；;，、,]', window)]
        split = stops[-1] if stops and stops[-1] >= limit // 3 else limit
        pages.append(text[:split]); text = text[split:]
    if text: pages.append(text)
    return pages or ['']


def calibration_lead(exe, video):
    """Locate the first real frame after the magenta leader, using decoded frame timestamps."""
    flags = 0x08000000 if os.name == 'nt' else 0
    result = subprocess.run([exe, '-hide_banner', '-v', 'info', '-i', str(video), '-t', '180',
                             '-vf', 'crop=16:16:0:0,scale=1:1,format=rgb24,showinfo',
                             '-fps_mode', 'passthrough', '-f', 'rawvideo', 'pipe:1'],
                            capture_output=True, creationflags=flags)
    if result.returncode:
        raise ValueError('无法校准导出视频的音画起点，请重新导出')
    frames = result.stdout
    timestamps = [float(value) for value in re.findall(rb'pts_time:([\d.eE+-]+)', result.stderr)]
    marker_seen = False
    for index, timestamp in enumerate(timestamps):
        pixel = frames[index * 3:index * 3 + 3]
        if len(pixel) != 3:
            break
        marker = pixel[0] > 200 and pixel[1] < 65 and pixel[2] > 200
        if marker:
            marker_seen = True
        elif marker_seen:
            return timestamp
    raise ValueError('未找到完整的导出校准帧，请重新导出，不复用旧录制缓存')


def pose_for(lines, index, cast, cid):
    from stage_states import pose_for as resolve
    return resolve(lines, index, cast, cid, cast_for)


class VideoExport:
    def __init__(self, store, adapter, production=None):
        self.store, self.adapter = store, adapter
        self.jobs = {}
        self.tasks = {}
        self.cancel_events = {}
        self.directory = store.directory / 'exports'
        self.directory.mkdir(exist_ok=True)
        self.production = production or Production(store, adapter)

    async def stop_story(self, story_id):
        """Wait for recording threads as well as async voice work before cleanup."""
        keys = {key for table in (self.tasks, self.jobs, self.cancel_events) for key in table
                if key == story_id or re.fullmatch(re.escape(story_id) + r'-scene-\d+', key)}
        for key in keys:
            self.cancel_events.setdefault(key, threading.Event()).set()
        # Cancelling asyncio.to_thread does not stop its worker. Signal the
        # worker cooperatively, then await the job before deleting any output.
        await asyncio.gather(*(self.tasks[key] for key in keys if key in self.tasks), return_exceptions=True)
        for key in keys:
            self.tasks.pop(key, None)
            self.jobs.pop(key, None)
            self.cancel_events.pop(key, None)

    def fingerprint(self, doc, *, theme_fingerprint_override=None, mute_missing_audio=False):
        voices = []
        for line in voice_lines(doc, self.adapter):
            path = cached_audio(self.store, self.adapter, doc['id'], line)
            if not path:
                if mute_missing_audio:
                    voices.append((line['id'], 'MUTED', 0, 0))
                    continue
                return None
            stat = path.stat()
            voices.append((line['id'], path.name, stat.st_size, stat.st_mtime_ns))
        data = {'version': 36, 'scenes': doc['scenes'], 'outline': doc.get('outline'), 'voices': voices}
        if mute_missing_audio:
            data['mute_missing_audio'] = True
        if theme_fingerprint_override is not None:
            data['dialogue_theme'] = theme_fingerprint_override
        elif hasattr(self.adapter, 'dialogue_themes'):
            data['dialogue_theme'] = self.adapter.dialogue_themes.theme_fingerprint_data(doc.get('dialogue_theme_id'))
        missing = self.requested_outfits(doc) - self.available_outfits(doc)
        if missing:
            data['unavailable_outfits'] = sorted(missing)
        cast = (doc.get('outline') or {}).get('cast', [])
        portrait_sig = {}
        for cid in cast:
            character = self.adapter.characters.get(cid)
            if not character:
                continue
            entries = []
            for slot, path in getattr(character, 'portraits', ()) or ():
                if Path(path).is_file():
                    st = Path(path).stat()
                    entries.append((slot, Path(path).name, st.st_size, st.st_mtime_ns))
            portrait_sig[cid] = dict(
                name=getattr(character, 'short_name', None) or getattr(character, 'name', cid),
                display_names=(getattr(character, 'name', None), getattr(character, 'name_zh', None)),
                color=getattr(character, 'color', None),
                files=entries,
                style=getattr(character, 'portrait_style', None),
            )
        if portrait_sig:
            data['portraits'] = portrait_sig
        return hashlib.sha256(json.dumps(data, ensure_ascii=False, sort_keys=True).encode()).hexdigest()

    def requested_outfits(self, doc):
        cast = (doc.get('outline') or {}).get('cast', [])
        outfits = {(cid, self.adapter.characters[cid].default_outfit) for cid in cast if cid in self.adapter.characters}
        for scene in doc['scenes']:
            for outfit_map in [scene.get('outfits') or {}, *(scene.get('outfit_changes') or {}).values()]:
                outfits.update(outfit_map.items())
        return {(cid, oid) for cid, oid in outfits if oid}

    def available_outfits(self, doc):
        if not SPINE_RUNTIME.is_file():
            return set()
        return {(cid, oid) for cid, oid in self.requested_outfits(doc) if self.adapter.outfit(cid, oid)}

    def _read_publish_meta(self, key: str) -> dict | None:
        meta = self.directory / (key + '.json')
        try:
            data = json.loads(meta.read_text(encoding='utf-8'))
            return data if isinstance(data, dict) else None
        except (OSError, ValueError):
            return None

    def output_path(self, doc):
        key = doc.get('export_id', doc['id'])
        meta = self._read_publish_meta(key)
        if meta:
            name = meta.get('file')
            if isinstance(name, str) and name and Path(name).name == name:
                return self.directory / name
        try:
            name = json.loads((self.directory / (key + '-latest.json')).read_text(encoding='utf-8'))['file']
            if Path(name).name == name:
                return self.directory / name
        except (OSError, ValueError, KeyError):
            pass
        return self.directory / (key + '.mp4')

    def cached(self, doc, *, allow_muted=False):
        if doc.get('status') != 'ready':
            return False
        key = doc.get('export_id', doc['id'])
        meta = self._read_publish_meta(key)
        if not meta:
            return False
        is_muted = bool(meta.get('muted'))
        if is_muted and not allow_muted:
            return False
        path = self.output_path(doc)
        if not path.is_file() or not path.stat().st_size:
            return False
        try:
            fingerprint = self.fingerprint(doc, mute_missing_audio=is_muted)
            return bool(fingerprint and meta.get('fingerprint') == fingerprint)
        except (OSError, ValueError):
            return False

    def status(self, doc, *, allow_muted=False):
        job = self.jobs.get(doc.get('export_id', doc['id']))
        if job and job.get('status') == 'working':
            return job
        if self.cached(doc, allow_muted=allow_muted):
            return {'status': 'ready', 'progress': 100, 'message': '已使用此前导出的视频'}
        return job if job and job.get('status') in ('failed', 'interrupted') else {'status': 'idle', 'progress': 0, 'message': ''}

    def start(self, doc, *, allow_voice_synthesis=True, mute_missing_audio=False):
        sid = doc.get('export_id', doc['id'])
        if sid in self.tasks and not self.tasks[sid].done():
            return self.jobs[sid]
        if not mute_missing_audio and self.cached(doc):
            return self.status(doc)
        self.cancel_events[sid] = threading.Event()
        self.jobs[sid] = {'status': 'working', 'message': '正在检查素材', 'progress': 0}
        self.tasks[sid] = asyncio.create_task(
            self.run(doc, allow_voice_synthesis=allow_voice_synthesis, mute_missing_audio=mute_missing_audio)
        )
        return self.jobs[sid]

    async def run(self, doc, *, allow_voice_synthesis=True, mute_missing_audio=False):
        sid = doc['id']
        job = self.jobs[doc.get('export_id', sid)]
        try:
            exe = ffmpeg_path()
            targets, ready = voice_inventory(self.store, self.adapter, doc)
            missing = [line for line in targets if line['id'] not in ready]
            if missing and not allow_voice_synthesis and not mute_missing_audio:
                raise ValueError(f'当前导出已禁止自动配音，但仍有 {len(missing)} 条音轨未生成，请先补齐配音或启用静音占位导出')
            if allow_voice_synthesis and not mute_missing_audio:
                for index, line in enumerate(missing):
                    if self.cancel_events[doc.get('export_id', sid)].is_set():
                        raise ValueError('导出已停止')
                    job['message'] = f'正在补全缺失语音 {index + 1} / {len(missing)}'
                    try:
                        await self.production.produce_voice(sid, line)
                    except Exception:
                        raise ValueError('缺失语音补全失败，请检查语音服务后重试') from None
            export_id = doc.get('export_id', sid)
            frozen_theme = None
            frozen_theme_dir = None
            frozen_theme_fp = None
            if hasattr(self.adapter, 'dialogue_themes'):
                stage_dir = self.directory / 'checkpoints' / export_id / ('theme-staging-' + uuid.uuid4().hex[:8])
                frozen_theme, frozen_theme_fp = self.adapter.dialogue_themes.freeze_for_export(doc.get('dialogue_theme_id'), stage_dir)
                frozen_theme_dir = stage_dir
            fingerprint = self.fingerprint(doc, theme_fingerprint_override=frozen_theme_fp, mute_missing_audio=mute_missing_audio)
            if self.cancel_events[doc.get('export_id', sid)].is_set():
                if frozen_theme_dir is not None:
                    shutil.rmtree(frozen_theme_dir, ignore_errors=True)
                raise ValueError('导出已停止')
            entries = []
            for scene in doc['scenes']:
                for line in scene['lines']:
                    if line.get('speaker') == 'narrator':
                        continue
                    audios = []
                    for voice in voice_targets(line, self.adapter):
                        audio = cached_audio(self.store, self.adapter, sid, voice)
                        if not audio:
                            if mute_missing_audio:
                                continue
                            raise ValueError('有配音尚未准备好，请先继续完成这篇故事的语音')
                        audios.append((voice['speaker'], audio))
                    entries.append((scene, line, audios))
            if not entries:
                if frozen_theme_dir is not None:
                    shutil.rmtree(frozen_theme_dir, ignore_errors=True)
                raise ValueError('这篇故事还没有可以导出的对话')
            job['message'] = '正在合成画面与声音'
            output = self.directory / (export_id + '.mp4')
            checkpoint = self.directory / 'checkpoints' / export_id / str(fingerprint)
            if frozen_theme_dir is not None:
                final_theme_dir = checkpoint / 'frozen_theme_assets'
                checkpoint.mkdir(parents=True, exist_ok=True)
                if final_theme_dir.exists():
                    shutil.rmtree(final_theme_dir, ignore_errors=True)
                shutil.move(str(frozen_theme_dir), str(final_theme_dir))
                frozen_theme_dir = final_theme_dir
            run_doc = dict(doc, frozen_dialogue_theme=frozen_theme, frozen_dialogue_theme_dir=str(frozen_theme_dir) if frozen_theme_dir else None)
            staged = checkpoint / ('staged-' + uuid.uuid4().hex + '.mp4')
            await asyncio.to_thread(self.record, run_doc, entries, exe, staged, job, checkpoint)

            # Re-read live story and verify fingerprint & cancellation BEFORE touching published MP4/meta.
            fresh_doc = self.store.get(sid)
            if fresh_doc is not None and export_id != sid and '-scene-' in export_id:
                try:
                    sc_idx = int(export_id.rsplit('-scene-', 1)[1])
                    fresh_doc = dict(fresh_doc, export_id=export_id, scenes=[fresh_doc['scenes'][sc_idx]])
                except (ValueError, IndexError):
                    fresh_doc = None
            cancelled = self.cancel_events.get(export_id, threading.Event()).is_set()
            if not cancelled and fresh_doc is not None and self.fingerprint(fresh_doc, mute_missing_audio=mute_missing_audio) == fingerprint:
                self._publish_output(export_id, staged, output, fingerprint, muted=mute_missing_audio)
                await asyncio.to_thread(self.clear_checkpoint, checkpoint)
                job.update(status='ready', progress=100, message='导出完成')
            else:
                staged.unlink(missing_ok=True)
                await asyncio.to_thread(self.clear_checkpoint, checkpoint)
                job.update(status='interrupted', progress=100, message='导出期间字幕样式或内容已变更，已保留此前成片，请重新导出')
        except Exception as exc:
            if 'frozen_theme_dir' in locals() and frozen_theme_dir is not None and 'theme-staging-' in frozen_theme_dir.name:
                shutil.rmtree(frozen_theme_dir, ignore_errors=True)
            export_key = doc.get('export_id', sid)
            if self.cancel_events.get(export_key, threading.Event()).is_set():
                job.update(status='interrupted', message='导出已暂停，已完成片段已保留，可以重新导出')
                return
            (self.directory / (export_key + '-error.log')).write_text(traceback.format_exc(), encoding='utf-8')
            job.update(status='failed', message=str(exc) if isinstance(exc, ValueError) else '导出失败，请检查本地素材与视频组件后重试')

    def _publish_output(self, export_id, staged, output, fingerprint, *, muted=False):
        """Publish a versioned MP4 and commit ONE atomic index JSON holding both filename and fingerprint.

        If metadata commit fails, the new versioned MP4 is removed and the previously published MP4 + index
        remain completely intact. Even if a Windows media player holds the previous MP4 open, publishing
        succeeds cleanly without touching the locked old file.
        """
        old_meta = self._read_publish_meta(export_id)
        old_file = None
        if old_meta and isinstance(old_meta.get('file'), str) and Path(old_meta['file']).name == old_meta['file']:
            old_file = self.directory / old_meta['file']
        elif output.is_file():
            old_file = output

        versioned = self.directory / f"{export_id}-{str(fingerprint)[:10]}-{uuid.uuid4().hex[:6]}.mp4"
        os.replace(staged, versioned)
        meta = self.directory / (export_id + '.json')
        temp = meta.with_suffix(f'.{uuid.uuid4().hex[:8]}.tmp')
        payload = {'file': versioned.name, 'fingerprint': fingerprint}
        if muted:
            payload['muted'] = True
        try:
            temp.write_text(
                json.dumps(payload, ensure_ascii=False),
                encoding='utf-8',
            )
            os.replace(temp, meta)
        except Exception:
            temp.unlink(missing_ok=True)
            versioned.unlink(missing_ok=True)
            raise

        # Best-effort cleanup of superseded output and legacy -latest.json after atomic commit.
        (self.directory / (export_id + '-latest.json')).unlink(missing_ok=True)
        if old_file is not None and old_file != versioned:
            try:
                old_file.unlink(missing_ok=True)
            except OSError:
                pass

    def clear_checkpoint(self, checkpoint):
        try:
            root = self.directory.resolve() / 'checkpoints'
            expected = root / checkpoint.parent.name / checkpoint.name
            if checkpoint.resolve() == expected:
                shutil.rmtree(expected, ignore_errors=True)
                expected.parent.rmdir()
        except (OSError, RuntimeError):
            pass

    def record(self, doc, entries, exe, output, job, checkpoint):
        # Completed clips survive failures, cancellation and server restarts.
        checkpoint.mkdir(parents=True, exist_ok=True)
        parts = []
        for start in [0]:
            if self.cancel_events.get(doc.get('export_id', doc['id']), threading.Event()).is_set():
                raise ValueError('导出已暂停，已完成片段已保存')
            target = checkpoint / f'{start:05}.mp4'
            if not target.is_file() or not target.stat().st_size:
                part_doc = dict(doc, recording_directory=str(checkpoint / f'work-{start:05}'))
                job['message'] = f'正在录制第 {start + 1} 至 {len(entries)} 句，已完成片段会保留'
                self.record_part(part_doc, entries, exe, target, job)
            parts.append(target)
            job.update(progress=int(len(entries) / len(entries) * 90), message=f'已保存 {len(entries)} / {len(entries)} 句')
        listing = checkpoint / 'concat.txt'
        listing.write_text(''.join("file '" + part.as_posix().replace("'", "'\\''") + "'\n" for part in parts), encoding='utf-8')
        job['message'] = '正在封装已保存片段'
        final = checkpoint / ('complete-' + uuid.uuid4().hex + '.mp4')
        result = subprocess.run([exe, '-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', str(listing), '-c', 'copy', '-movflags', '+faststart', str(final)], capture_output=True, creationflags=0x08000000 if os.name == 'nt' else 0)
        if result.returncode:
            (checkpoint / 'merge-error.log').write_bytes(result.stderr)
            raise ValueError('视频封装失败，已录制片段已保留，重试会直接封装')
        os.replace(final, output)

    def build_stage_item(
        self,
        doc,
        scene,
        line,
        frame,
        available_outfits,
        dialogue_theme,
        *,
        voice_durations=None,
        duration=3.5,
        cue_duration=3.5,
        transition='cut',
        transition_length='short',
    ):
        """Single source of truth for assembling a video_stage.html item (shared by MP4 export and preview-sheet)."""
        import re

        voice_durations = voice_durations or {}
        outfits, background = frame['outfits'], frame['background']
        thought = frame['thought']
        shot = frame['cast']
        actors = []
        for cid in shot:
            character = self.adapter.characters.get(cid)
            oid = outfits.get(cid) or getattr(character, 'default_outfit', None)
            visual = frame['poses'][cid]
            motion = (frame.get('stageMotion') or {}).get(cid)
            if (cid, oid) not in available_outfits:
                portrait_map = {}
                custom_root = getattr(getattr(self.adapter, 'custom_characters', None), 'directory', None)
                chars_root = (Path(__file__).resolve().parents[1] / 'characters').resolve()
                for slot, path in getattr(character, 'portraits', ()) or ():
                    if Path(path).is_file():
                        resolved = Path(path).resolve()
                        mapped = None
                        if custom_root is not None:
                            try:
                                rel = resolved.relative_to(Path(custom_root).resolve()).as_posix()
                                mapped = '/custom-characters/' + rel
                            except (ValueError, OSError):
                                mapped = None
                        if mapped is None:
                            try:
                                rel = resolved.relative_to(chars_root).as_posix()
                                mapped = '/characters/' + rel
                            except (ValueError, OSError):
                                mapped = None
                        if mapped is not None:
                            portrait_map[slot] = mapped
                actors.append(dict(
                    **visual,
                    id=cid,
                    name=getattr(character, 'short_name', None) or getattr(character, 'name', cid),
                    outfit=None,
                    portraits=portrait_map or None,
                    portraitStyle=getattr(character, 'portrait_style', None),
                    stageMotion=motion,
                    speaking=False,
                    isSpeaker=cid in (line.get('speakers') or [line.get('speaker')]),
                ))
                continue
            actors.append(dict(
                **visual,
                id=cid,
                outfit=oid,
                height=((self.adapter.outfit(cid, oid) or {}).get('bounds') or {}).get('height', 1000),
                stageMotion=motion,
                speaking=cid in voice_durations and not thought,
                voiceDuration=voice_durations.get(cid, 0),
                isSpeaker=cid in (line.get('speakers') or [line.get('speaker')]),
            ))
        char = self.adapter.characters.get(line.get('speaker'))
        color = getattr(char, 'color', None) or '#324d74'
        if not re.fullmatch(r'#[0-9a-fA-F]{6}', color):
            color = '#324d74'
        guest_names = {g['id']: g['name'] for g in (doc.get('outline') or {}).get('guests', [])}
        speaker_id = line.get('speaker')
        chinese_name = getattr(char, 'name_zh', None) if (dialogue_theme or {}).get('id') == 'shiny-colors' else None
        speaker_name = '多人' if line.get('speakers') and len(line['speakers']) > 1 else (
            '制作人' if speaker_id == 'producer' else chinese_name or getattr(char, 'name', None) or guest_names.get(speaker_id, speaker_id or '')
        )
        subtitle = line.get('zh', '')
        bg = self.adapter.backgrounds.image_path(background)
        return dict(
            actors=actors,
            camera=frame.get('camera'),
            dialogueTheme=dialogue_theme,
            speakerName=speaker_name,
            ja=line.get('ja', ''),
            line={key: line[key] for key in ("speaker", "speakers", "emotion", "actor_states", "body_action", "last_fine_edit_token") if key in line},
            segments=line.get("performance_segments") or [],
            zh=subtitle,
            pages=subtitle_pages(subtitle),
            transition=transition,
            transition_length=transition_length,
            color=color,
            background='/backgrounds/' + bg.name if bg else '',
            cue_duration=cue_duration,
            duration=duration,
            variant=(int(line['id'].split('-')[-1]) // 2 if line['id'].split('-')[-1].isdigit() else 0),
        )

    def record_part(self, doc, entries, exe, output, job):
        import json
        cancelled = self.cancel_events.get(doc.get('export_id', doc['id']), threading.Event())
        node = shutil.which('node')
        if not node:
            raise ValueError('视频导出需要 Node.js，请先安装后重试')
        flags = 0x08000000 if os.name == 'nt' else 0
        cast = (doc.get('outline') or {}).get('cast', [])
        items, sounds = [], []
        active_scene = None
        available_outfits = self.available_outfits(doc)
        dialogue_theme = doc.get('frozen_dialogue_theme') if doc.get('frozen_dialogue_theme') is not None else (
            self.adapter.dialogue_themes.get(doc.get('dialogue_theme_id'), for_export=True) if hasattr(self.adapter, 'dialogue_themes') else None
        )
        for scene, line, audio_files in entries:
            new_scene = scene is not active_scene
            if new_scene:
                active_scene = scene
                shots = scene_shots(scene, cast, doc['id'])
            frame = shots[line['id']]
            decoded = []
            voice_durations = {}
            for actor, path in audio_files:
                result = subprocess.run([exe, '-v', 'error', '-i', str(path), '-f', 's16le', '-ac', '2', '-ar', '24000', 'pipe:1'], capture_output=True, creationflags=flags)
                if result.returncode:
                    raise ValueError('有语音文件无法读取，请重新准备这句配音')
                data = array('h'); data.frombytes(result.stdout); decoded.append(data)
                if data:
                    voice_durations[actor] = len(data) / 48000
            length = max((len(a) for a in decoded), default=0)
            if len(decoded) == 1:
                mixed = decoded[0]
            else:
                mixed = array('h', [0]) * length
                for data in decoded:
                    for i, value in enumerate(data):
                        mixed[i] = max(-32768, min(32767, mixed[i] + value // len(decoded)))
            sounds.append(mixed)
            thought = frame['thought']
            duration = length / 48000 + .45 if length else (min(20, max(5, len(line.get('zh', '')) * .15)) if thought else min(12, max(3, len(line.get('zh', '')) * .115)))
            tr = ((scene.get('transition', 'cut') if new_scene and items else scene.get('line_transitions', {}).get(line['id'], 'cut')) if items else 'cut')
            tr_len = (scene.get('transition_length', 'short') if new_scene else scene.get('line_transition_lengths', {}).get(line['id'], 'short'))
            items.append(self.build_stage_item(
                doc, scene, line, frame, available_outfits, dialogue_theme,
                voice_durations=voice_durations,
                duration=duration,
                cue_duration=(length / 48000 if length else duration),
                transition=tr,
                transition_length=tr_len,
            ))
        root = Path(__file__).resolve().parents[1]
        folder = Path(doc['recording_directory'])
        folder.mkdir(parents=True, exist_ok=True)
        with nullcontext(str(folder)) as folder:
            temp = Path(folder)
            if not ((temp / 'record.webm').is_file() and (temp / 'offsets.json').is_file()):
                custom_dir = str(self.adapter.custom_characters.directory.resolve()) if hasattr(self.adapter, 'custom_characters') else ''
                theme_dir = doc.get('frozen_dialogue_theme_dir') or (str(self.adapter.dialogue_themes.directory.resolve()) if hasattr(self.adapter, 'dialogue_themes') else '')
                proc = subprocess.Popen([node, str(root / 'backend' / 'video_record.cjs'), str(root), str(self.adapter.asset_root.resolve()), str((self.adapter.backgrounds.directory / 'originals').resolve()), str(temp), custom_dir, theme_dir], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=flags)
                assert proc.stdin and proc.stdout and proc.stderr
                proc.stdin.write(json.dumps(items, ensure_ascii=False).encode('utf-8')); proc.stdin.close()
                def cancel_process():
                    while proc.poll() is None:
                        if cancelled.wait(.25):
                            subprocess.run(['taskkill', '/PID', str(proc.pid), '/T', '/F'], capture_output=True, creationflags=flags) if os.name == 'nt' else proc.terminate()
                            return
                threading.Thread(target=cancel_process, daemon=True).start()
                for raw in proc.stdout:
                    try:
                        count = json.loads(raw)['progress']
                        job.update(progress=int(count / len(items) * 85), message=f'正在录制第 {count} / {len(items)} 句')
                    except (ValueError, KeyError): pass
                errors = proc.stderr.read()
                if cancelled.is_set():
                    proc.wait()
                    raise ValueError('导出已停止，可以重新导出')
                if proc.wait():
                    (self.directory / 'video-error.log').write_bytes(errors[-8000:])
                    raise ValueError('立绘演出录制失败，请检查本地素材和浏览器')
            timing = json.loads((temp / 'offsets.json').read_text(encoding='utf-8'))
            wav = wave.open(str(temp / 'audio.wav'), 'wb')
            wav.setparams((2, 2, 24000, 0, 'NONE', 'not compressed'))
            written = 0
            for offset, sound in zip(timing['offsets'], sounds):
                target = round(offset * 24000)
                if target > written:
                    wav.writeframes(b'\0' * ((target - written) * 4)); written = target
                wav.writeframes(sound.tobytes()); written += len(sound) // 2
            total = round(timing['elapsed'] * 24000)
            if total > written: wav.writeframes(b'\0' * ((total - written) * 4))
            wav.close()
            probe = subprocess.run([exe, '-i', str(temp / 'record.webm')], capture_output=True, text=True, encoding='utf-8', errors='replace', creationflags=flags)
            match = re.search(r'Duration: (\d+):(\d+):([\d.]+)', probe.stderr)
            recorded = (int(match[1]) * 3600 + int(match[2]) * 60 + float(match[3])) if match else timing['elapsed']
            lead = calibration_lead(exe, temp / 'record.webm') if timing.get('calibration_marker') else max(0, timing.get('recording_start', recorded - timing['elapsed']))
            job['message'] = '正在生成视频文件'
            result = subprocess.run([exe, '-y', '-v', 'error', '-ss', str(lead), '-i', str(temp / 'record.webm'), '-i', str(temp / 'audio.wav'), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', '-shortest', str(temp / 'result.mp4')], capture_output=True, creationflags=flags)
            if result.returncode:
                (temp / 'ffmpeg-error.log').write_bytes(result.stderr)
                raise ValueError('视频合成失败，录制画面已保存，可重试；详情见 ffmpeg-error.log')
            os.replace(temp / 'result.mp4', output)

