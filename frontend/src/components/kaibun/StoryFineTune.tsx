"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { StoryCastOrder } from "./StoryCastOrder";
import { stageCast, stagePoses } from "./stage";
import { timedSegments } from "./performance";
import {
  request,
  RequestError,
  type Actor,
  type Line,
  type PerformanceSegment,
  type Scene,
  type Story,
  type VoiceCueCatalog,
} from "./api";
import type { Emotion } from "@/lib/standAnimations";
import { standCatalog } from "@/lib/standCatalog";
import { scenePresentation } from "./presentation";
import {
  describeEnterMotionLinkage,
  MOVE_SPEED_LABELS,
  STAGE_DEPTH_LABELS,
  STAGE_ENTER_LABELS,
  STAGE_MOTION_LABELS,
  STAGE_SLOT_LABELS,
  type ActorStageAction,
  type MoveSpeed,
  type StageDepth,
  type StageEnter,
  type StageMotion,
  type StageSlot,
} from "./stageMotion";

const moods: Emotion[] = ["calm", "happy", "shy", "surprised", "sad", "angry", "thinking"];
const labels = { calm: "平静", happy: "开心", shy: "害羞", surprised: "惊讶", sad: "难过", angry: "生气", thinking: "思考" };

const DEFAULT_CUE_GROUPS: VoiceCueCatalog["groups"] = [
  { group: "柔和 / 低语", items: [{ tag: "softly", label: "轻柔" }, { tag: "whispering", label: "耳语" }, { tag: "gentle", label: "温柔" }, { tag: "calmly", label: "平静" }, { tag: "affectionate", label: "亲昵" }, { tag: "relieved", label: "安心" }] },
  { group: "开心 / 笑声", items: [{ tag: "happy", label: "开心" }, { tag: "excited", label: "兴奋" }, { tag: "laughing", label: "笑着说" }, { tag: "giggling", label: "轻笑" }, { tag: "chuckling", label: "低笑" }, { tag: "playful", label: "俏皮" }, { tag: "proud", label: "得意" }] },
  { group: "害羞 / 紧张", items: [{ tag: "shyly", label: "害羞" }, { tag: "nervous", label: "紧张" }, { tag: "embarrassed", label: "窘迫" }, { tag: "hesitant", label: "犹豫" }, { tag: "curious", label: "好奇" }] },
  { group: "低落 / 哭腔", items: [{ tag: "sad", label: "难过" }, { tag: "sighing", label: "叹气" }, { tag: "tearfully", label: "带哭腔" }, { tag: "sobbing", label: "抽泣" }, { tag: "crying", label: "哭泣" }, { tag: "melancholy", label: "惆怅" }] },
  { group: "惊讶 / 激动 / 语气", items: [{ tag: "surprised", label: "惊讶" }, { tag: "angry", label: "生气" }, { tag: "shouting", label: "喊出来" }, { tag: "sarcastic", label: "揶揄" }, { tag: "serious", label: "严肃" }, { tag: "determined", label: "坚定" }] },
  { group: "副语言 / 节奏", items: [{ tag: "gasping", label: "倒吸气" }, { tag: "panting", label: "轻喘" }, { tag: "yawning", label: "打哈欠" }, { tag: "clearing throat", label: "清嗓子" }, { tag: "coughing", label: "咳嗽" }, { tag: "humming", label: "轻哼" }, { tag: "pause", label: "短停顿" }, { tag: "long pause", label: "长停顿" }, { tag: "slowly", label: "放慢" }, { tag: "quickly", label: "加快" }, { tag: "quietly", label: "压低声音" }, { tag: "loudly", label: "提高音量" }] },
];

function stripInlineVoiceTags(text: string): string {
  return text
    .replace(/\[[A-Za-z][A-Za-z ,'\-]*\]\s*/g, "")
    .replace(/<\/?(?:whisper|emphasis|soft|fast|slow|stress|forceful)>/g, "")
    .replace(/ {2,}/g, " ")
    .trim();
}

type FineTab = "voice" | "stage" | "pose";

export function StoryFineTune({
  story,
  scene,
  line,
  actors,
  names,
  onPreview,
  onUpdated,
  onDeleted,
  onAudition,
}: {
  story: Story;
  scene: Scene;
  line: Line;
  actors: Actor[];
  names: Record<string, string>;
  onPreview: (preview: { line: Line; segment: number; motionNonce: number }) => void;
  onUpdated: (story: Story) => void;
  onDeleted: (story: Story) => void;
  onAudition?: (story: Story, lineId: string) => void;
}) {
  const [tab, setTab] = useState<FineTab>("voice");
  const [motionNonce, setMotionNonce] = useState(0);
  const [overrideEdited, setOverrideEdited] = useState(false);
  const [confirmOverride, setConfirmOverride] = useState(false);
  const [draft, setDraft] = useState<Line>(() => ({
    ...line,
    screen_cast: line.screen_cast ?? stageCast(scene.lines, scene.lines.indexOf(line), story.outline?.cast || []),
    stage_actions: structuredClone(line.stage_actions || {}),
    camera: line.camera ? { ...line.camera } : null,
  }));
  const [segments, setSegments] = useState<PerformanceSegment[]>(() =>
    line.performance_segments?.length && line.performance_segments.every((s) => typeof s.ja === "string")
      ? structuredClone(line.performance_segments)
      : [{
          ja: line.ja,
          zh: line.zh,
          emotion: line.emotion,
          expression: line.expression,
          mouth_action: line.mouth_action,
          rest_mouth_action: line.rest_mouth_action,
          body_action: line.body_action,
          body_mood: line.body_mood,
          actor_states: structuredClone(line.actor_states || {}),
        }],
  );
  const [active, setActive] = useState(0);
  const [inlineGroupIndex, setInlineGroupIndex] = useState(0);
  const [showAdvancedMouth, setShowAdvancedMouth] = useState(false);
  const [cueCatalog, setCueCatalog] = useState<VoiceCueCatalog | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const token = useRef(crypto.randomUUID());
  const editBase = useRef(story.base_fingerprint);
  const cursors = useRef<Record<string, number>>({});
  const overrideCursor = useRef<number>(0);

  useEffect(() => {
    let mounted = true;
    request<VoiceCueCatalog>("voice-cues")
      .then((res) => { if (mounted) setCueCatalog(res); })
      .catch(() => {});
    return () => { mounted = false; };
  }, []);

  const cast = story.outline?.cast || [];
  const order = draft.actor_order || cast;
  const speakers = draft.speakers?.length ? draft.speakers : [draft.speaker];
  const inherited = stagePoses(scene.lines, scene.lines.findIndex((l) => l.id === line.id), cast, 5, story.id);
  const currentWardrobe = scenePresentation(scene, line.id).wardrobe;
  const fullJa = segments.map((s) => s.ja).join("");
  const fullZh = segments.map((s) => s.zh).join("");
  const cueGroups = cueCatalog?.groups ?? DEFAULT_CUE_GROUPS;

  function resolvedSegments() {
    return timedSegments(
      segments.map((seg) => ({
        ...seg,
        actor_states: Object.fromEntries(
          (draft.screen_cast || []).flatMap((id) => {
            const state = { ...draft.actor_states?.[id], ...seg.actor_states?.[id] };
            return Object.keys(state).length ? [[id, state]] : [];
          }),
        ),
      })),
    );
  }

  useEffect(() => {
    onPreview({
      line: { ...draft, ja: fullJa, zh: fullZh, performance_segments: resolvedSegments() },
      segment: active,
      motionNonce,
    });
  }, [draft, segments, active, motionNonce, onPreview]);

  function change(index: number, patch: Partial<PerformanceSegment>) {
    setActive(index);
    setSegments((v) => v.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  }

  function split(index: number) {
    const seg = segments[index];
    const ja = cursors.current[`${index}-ja`];
    const zh = cursors.current[`${index}-zh`];
    if (!ja || ja >= seg.ja.length || !zh || zh >= seg.zh.length) {
      setError("请先在这个区间的日文、中文中分别点击要划分的位置。");
      return;
    }
    setError("");
    setSegments((v) =>
      v.flatMap((s, i) =>
        i === index
          ? [
              { ...s, ja: s.ja.slice(0, ja), zh: s.zh.slice(0, zh) },
              { ...structuredClone(s), ja: s.ja.slice(ja), zh: s.zh.slice(zh) },
            ]
          : [s],
      ),
    );
    setActive(index + 1);
  }

  function updateStageAction(cid: string, patch: Partial<ActorStageAction>, replay = false) {
    setDraft((prev) => {
      const next = { ...(prev.stage_actions || {}) };
      next[cid] = { ...(next[cid] || {}), ...patch };
      return { ...prev, stage_actions: next };
    });
    if (replay) setMotionNonce((n) => n + 1);
  }

  function toggleVoiceCue(tag: string) {
    const bracketed = `[${tag}]`;
    setDraft((prev) => {
      const cur = (prev.voice_cue || "").trim();
      return { ...prev, voice_cue: cur === bracketed || cur === tag ? null : bracketed };
    });
  }

  const inlineValue = draft.voice_text_override != null && draft.voice_text_override !== "" ? draft.voice_text_override : fullJa;
  const hasInlineOverride = draft.voice_text_override != null && draft.voice_text_override.trim() !== "" && draft.voice_text_override.trim() !== fullJa.trim();

  function insertOverrideTag(snippet: string) {
    setOverrideEdited(true);
    setConfirmOverride(false);
    setDraft((prev) => {
      const base = prev.voice_text_override != null && prev.voice_text_override !== "" ? prev.voice_text_override : fullJa;
      const pos = Math.max(0, Math.min(overrideCursor.current ?? 0, base.length));
      const next = `${base.slice(0, pos)}${snippet}${base.slice(pos)}`;
      overrideCursor.current = pos + snippet.length;
      return { ...prev, voice_text_override: next, voice_override_stale: false };
    });
  }

  function clearInlineTagsOnly() {
    setOverrideEdited(true);
    setConfirmOverride(false);
    setDraft((prev) => {
      const base = prev.voice_text_override != null && prev.voice_text_override !== "" ? prev.voice_text_override : fullJa;
      const cleaned = stripInlineVoiceTags(base);
      const sameAsJa = cleaned === fullJa.trim();
      return { ...prev, voice_text_override: sameAsJa ? null : cleaned, voice_override_stale: false };
    });
  }

  const effectiveVoicePreview = hasInlineOverride
    ? draft.voice_text_override!.trim()
    : `${draft.voice_cue?.trim() ? (draft.voice_cue.trim().startsWith("[") ? draft.voice_cue.trim() : `[${draft.voice_cue.trim()}]`) : `[${draft.emotion}]`} ${fullJa}`;

  async function save(regenerate: boolean, audition = false) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const normalizedOverride =
        draft.voice_text_override?.trim() && draft.voice_text_override.trim() !== fullJa.trim()
          ? draft.voice_text_override.trim()
          : null;
      const payload: Record<string, unknown> = {
        ...draft,
        base_fingerprint: editBase.current,
        ja: fullJa,
        zh: fullZh,
        voice_cue: draft.voice_cue?.trim() || null,
        confirm_voice_override: confirmOverride,
        stage_actions: draft.stage_actions || {},
        camera: draft.camera?.effect && draft.camera.effect !== "none" ? draft.camera : null,
        performance_segments: resolvedSegments(),
        speakers,
        edit_token: token.current,
        regenerate,
      };
      if (overrideEdited) {
        payload.voice_text_override = normalizedOverride;
      } else {
        delete payload.voice_text_override;
      }
      const updated = await request<Story>(`stories/${story.id}/lines/${line.id}/fine-tune`, payload);
      token.current = crypto.randomUUID();
      editBase.current = updated.base_fingerprint;
      setOverrideEdited(false);
      setConfirmOverride(false);
      onUpdated(updated);
      setNotice(regenerate ? "已保存并重新生成配音。" : "已保存修改。");
      if (audition) onAudition?.(updated, line.id);
    } catch (e) {
      if (e instanceof RequestError && e.savedFingerprint) editBase.current = e.savedFingerprint;
      setError(e instanceof Error ? e.message : "保存失败");
      token.current = crypto.randomUUID();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-4 rounded-xl border bg-background p-4 shadow-xs">
      {/* Workbench Tab Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b pb-3">
        <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="微调面板">
          {([
            ["voice", "台词与语音情绪"],
            ["stage", "舞台走位与演出"],
            ["pose", "表情姿态与区间"],
          ] as const).map(([key, title]) => (
            <Button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              size="sm"
              variant={tab === key ? "secondary" : "ghost"}
              onClick={() => setTab(key)}
            >
              {title}
            </Button>
          ))}
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {line.directed_by === "agent" && (
            <span className="rounded-full border border-blue-500/40 bg-blue-500/10 px-2 py-0.5 text-blue-600 dark:text-blue-400">
              Agent 已编排
            </span>
          )}
          <span>当前句：{names[draft.speaker] ?? draft.speaker}</span>
        </div>
      </div>

      {/* TAB 1: Dialogue & Fish Studio Voice Emotion */}
      {tab === "voice" && (
        <div className="flex flex-col gap-4">
          {segments.length === 1 ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <label className="flex flex-col gap-1 text-sm">
                日文台词
                <Textarea
                  rows={2}
                  aria-label="日文台词"
                  value={segments[0].ja}
                  onChange={(e) => {
                    const nextJa = e.target.value;
                    change(0, { ja: nextJa });
                    if (draft.voice_text_override?.trim()) {
                      setDraft((prev) => ({ ...prev, voice_override_stale: true }));
                    }
                  }}
                />
              </label>
              <label className="flex flex-col gap-1 text-sm">
                中文字幕
                <Textarea rows={2} aria-label="中文字幕" value={segments[0].zh} onChange={(e) => change(0, { zh: e.target.value })} />
              </label>
            </div>
          ) : (
            <p className="rounded-lg border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              本句已划分为 {segments.length} 个演出区间，请在「表情姿态与区间」中逐段编辑文字；此处可直接调整整句语音情绪。
            </p>
          )}

          {/* Simplified 1-row Basic Voice Emotion + Always-Open Inline Fish Tag Editor */}
          <div className="flex flex-col gap-3 rounded-lg border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="mr-1 text-sm font-medium">语音情绪</span>
                {moods.map((m) => {
                  const currentCue = (draft.voice_cue || "").trim();
                  const activeCue = currentCue ? (currentCue === `[${m}]` || currentCue === m) : draft.emotion === m;
                  return (
                    <button
                      key={m}
                      type="button"
                      aria-pressed={activeCue}
                      onClick={() => toggleVoiceCue(m)}
                      className={cn(
                        "rounded-full border px-2.5 py-1 transition-colors",
                        activeCue ? "border-foreground bg-foreground text-background" : "hover:bg-muted",
                      )}
                    >
                      {labels[m]}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-1.5">
                <Input
                  aria-label="自定义 Fish 语音标签"
                  className="h-8 w-40 font-mono text-xs"
                  placeholder={`默认 [${draft.emotion}]`}
                  value={draft.voice_cue || ""}
                  onChange={(e) => setDraft((prev) => ({ ...prev, voice_cue: e.target.value }))}
                />
                {draft.voice_cue && (
                  <Button type="button" variant="ghost" size="sm" onClick={() => setDraft((prev) => ({ ...prev, voice_cue: null }))}>
                    还原
                  </Button>
                )}
              </div>
            </div>

            {/* Always-open inline Fish tag editor */}
            <div className="flex flex-col gap-2 border-t pt-2.5 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-muted-foreground">句内插入语气标签（仅发给配音，不改画面字幕）</span>
                <div className="flex items-center gap-1">
                  <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={clearInlineTagsOnly}>
                    清除语气标签
                  </Button>
                  {draft.voice_override_stale && (
                    <>
                      <Button type="button" variant="outline" size="sm" className="h-6 px-2 text-xs" onClick={() => { setOverrideEdited(true); setDraft((prev) => ({ ...prev, voice_text_override: null, voice_override_stale: false })); }}>
                        同步新日文
                      </Button>
                      <Button type="button" variant="ghost" size="sm" className="h-6 px-2 text-xs" onClick={() => { setConfirmOverride(true); setDraft((prev) => ({ ...prev, voice_override_stale: false })); }}>
                        确认保留旧稿
                      </Button>
                    </>
                  )}
                </div>
              </div>
              {draft.voice_override_stale && (
                <p role="alert" className="rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5 text-amber-700 dark:text-amber-300">
                  日文台词已修改，请同步新日文或手动修改下方配音文本后再保存。
                </p>
              )}
              <div className="flex flex-wrap items-center gap-1">
                {cueGroups.map((group, idx) => (
                  <button
                    key={group.group}
                    type="button"
                    onClick={() => setInlineGroupIndex(idx)}
                    className={cn(
                      "rounded px-2 py-0.5 text-[11px] transition-colors",
                      inlineGroupIndex === idx ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:bg-muted/60",
                    )}
                  >
                    {group.group}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground">光标处插入：</span>
                {(cueGroups[inlineGroupIndex]?.items ?? cueGroups[0].items).map((item) => (
                  <Button
                    key={item.tag}
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-6 px-2 text-[11px]"
                    onClick={() => insertOverrideTag(`[${item.tag}] `)}
                  >
                    {item.label} <span className="ml-1 font-mono opacity-65">[{item.tag}]</span>
                  </Button>
                ))}
                {cueCatalog?.supports_paired_tags &&
                  cueCatalog.paired_tags.map((tag) => (
                    <Button key={tag} type="button" variant="outline" size="sm" className="h-6 px-2 font-mono text-[11px]" onClick={() => insertOverrideTag(`<${tag}></${tag}>`)}>
                      {`<${tag}>`}
                    </Button>
                  ))}
              </div>
              <Textarea
                rows={2}
                aria-label="自定义语音合成文本"
                className="font-mono text-xs"
                value={inlineValue}
                onClick={(e) => { overrideCursor.current = e.currentTarget.selectionStart; }}
                onKeyUp={(e) => { overrideCursor.current = e.currentTarget.selectionStart; }}
                onSelect={(e) => { overrideCursor.current = e.currentTarget.selectionStart; }}
                onChange={(e) => {
                  const next = e.target.value;
                  overrideCursor.current = e.currentTarget.selectionStart;
                  setOverrideEdited(true);
                  setConfirmOverride(false);
                  setDraft((prev) => ({
                    ...prev,
                    voice_text_override: next.trim() === fullJa.trim() ? null : next,
                    voice_override_stale: false,
                  }));
                }}
              />
            </div>

            <div className="rounded bg-muted/40 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
              实际配音文本：{effectiveVoicePreview}
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: Declarative Stage Positioning & Motion (No Keyframes!) */}
      {tab === "stage" && (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span>位置与远近会在同场景内自动延续，入场与小动作仅在本句触发。点击选项即可在上方舞台实时预览。</span>
            <div className="flex items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setMotionNonce((n) => n + 1)}>重播动效</Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setDraft((prev) => ({ ...prev, stage_actions: {}, camera: null }))}
              >
                重置本句舞台
              </Button>
            </div>
          </div>

          {(draft.screen_cast || []).length === 0 ? (
            <p className="text-sm text-muted-foreground">本句画面中暂无出场角色。</p>
          ) : (
            (draft.screen_cast || []).map((cid) => {
              const cur = draft.stage_actions?.[cid] || {};
              const resolved = line.shot?.stageMotion?.[cid];
              const slot: StageSlot = cur.slot || resolved?.slot || "auto";
              const depth: StageDepth = cur.depth || resolved?.start_depth || resolved?.depth || "normal";
              const speed: MoveSpeed = cur.move_speed || "normal";
              const enter: StageEnter = cur.enter || "none";
              const targetDepth: StageDepth = cur.target_depth || resolved?.target_depth || depth;
              const enterDuration: number = typeof cur.enter_duration === "number" ? cur.enter_duration : (resolved?.enter_duration ?? 900);
              const enterDistance: number = typeof cur.enter_distance === "number" ? cur.enter_distance : (resolved?.enter_distance ?? 1.0);
              const motion: StageMotion = cur.motion || "none";
              const motionDuration: number = typeof cur.motion_duration === "number" ? cur.motion_duration : (resolved?.motion_duration ?? 600);
              const motionIntensity: number = typeof cur.motion_intensity === "number" ? cur.motion_intensity : (resolved?.motion_intensity ?? 1.0);
              const linkageNote = describeEnterMotionLinkage(enter, motion);
              return (
                <div key={cid} className="flex flex-col gap-2.5 rounded-lg border p-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-medium">{names[cid] ?? cid}{speakers.includes(cid) ? " · 发言" : ""}</span>
                      {linkageNote && (
                        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                          联动：{linkageNote}
                        </span>
                      )}
                    </div>
                    {cur.slot || cur.depth || cur.enter || cur.motion ? (
                      <button
                        type="button"
                        className="text-muted-foreground hover:text-foreground"
                        onClick={() => setDraft((prev) => {
                          const next = { ...(prev.stage_actions || {}) };
                          delete next[cid];
                          return { ...prev, stage_actions: next };
                        })}
                      >
                        清除此人本句设置
                      </button>
                    ) : null}
                  </div>

                  {/* Row 1: Position + Depth (or Start Depth for depth_shift) + Move Speed */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="w-10 shrink-0 text-muted-foreground">位置</span>
                      {(Object.keys(STAGE_SLOT_LABELS) as StageSlot[]).map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          aria-pressed={slot === opt}
                          onClick={() => updateStageAction(cid, { slot: opt })}
                          className={cn("rounded border px-2 py-1", slot === opt ? "border-foreground bg-foreground text-background" : "hover:bg-muted")}
                        >
                          {STAGE_SLOT_LABELS[opt]}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-muted-foreground">{enter === "depth_shift" ? "起始景深" : "景深"}</span>
                      {(Object.keys(STAGE_DEPTH_LABELS) as StageDepth[]).map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          aria-pressed={depth === opt}
                          onClick={() => updateStageAction(cid, { depth: opt }, enter === "depth_shift")}
                          className={cn("rounded border px-2 py-1", depth === opt ? "border-foreground bg-foreground text-background" : "hover:bg-muted")}
                        >
                          {STAGE_DEPTH_LABELS[opt]}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <span className="text-muted-foreground">走位</span>
                      {(Object.keys(MOVE_SPEED_LABELS) as MoveSpeed[]).map((opt) => (
                        <button
                          key={opt}
                          type="button"
                          aria-pressed={speed === opt}
                          onClick={() => updateStageAction(cid, { move_speed: opt })}
                          className={cn("rounded border px-1.5 py-1", speed === opt ? "border-foreground bg-foreground text-background" : "hover:bg-muted")}
                        >
                          {MOVE_SPEED_LABELS[opt]}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Row 2: Enter effect + target_depth (for depth_shift) + duration/distance sliders */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-2">
                    <label className="flex items-center gap-1.5">
                      <span className="w-14 shrink-0 text-muted-foreground">入场效果</span>
                      <select
                        aria-label={`${names[cid]}入场效果`}
                        className="rounded border bg-background px-2 py-1"
                        value={enter in STAGE_ENTER_LABELS ? enter : "depth_shift"}
                        onChange={(e) => {
                          const nextEnter = e.target.value as StageEnter;
                          if (nextEnter === "depth_shift") {
                            const defaultTarget: StageDepth = depth === "near" || depth === "closeup" ? "normal" : "near";
                            updateStageAction(cid, { enter: nextEnter, depth, target_depth: cur.target_depth || defaultTarget, enter_duration: enterDuration }, true);
                          } else {
                            updateStageAction(cid, { enter: nextEnter }, nextEnter !== "none");
                          }
                        }}
                      >
                        {(Object.keys(STAGE_ENTER_LABELS) as (keyof typeof STAGE_ENTER_LABELS)[]).map((opt) => (
                          <option key={opt} value={opt}>{STAGE_ENTER_LABELS[opt]}</option>
                        ))}
                      </select>
                    </label>
                    {enter === "depth_shift" && (
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="text-muted-foreground">目标景深</span>
                        {(Object.keys(STAGE_DEPTH_LABELS) as StageDepth[]).map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            aria-pressed={targetDepth === opt}
                            onClick={() => updateStageAction(cid, { depth, target_depth: opt }, true)}
                            className={cn("rounded border px-2 py-0.5", targetDepth === opt ? "border-foreground bg-foreground text-background" : "hover:bg-muted")}
                          >
                            {STAGE_DEPTH_LABELS[opt]}
                          </button>
                        ))}
                        <span className="text-[11px] text-muted-foreground">保存后后续固定</span>
                      </div>
                    )}
                    {enter !== "none" && (
                      <>
                        <label className="flex items-center gap-1.5">
                          <span className="text-muted-foreground">时长 {(enterDuration / 1000).toFixed(2)}s</span>
                          <input
                            type="range"
                            aria-label={`${names[cid]}入场时长`}
                            min={300}
                            max={2500}
                            step={50}
                            value={enterDuration}
                            onChange={(e) => updateStageAction(cid, { enter_duration: Number(e.target.value) }, false)}
                            onPointerUp={() => setMotionNonce((n) => n + 1)}
                            onKeyUp={() => setMotionNonce((n) => n + 1)}
                            className="w-24"
                          />
                        </label>
                        {enter !== "fade" && enter !== "depth_shift" && (
                          <label className="flex items-center gap-1.5">
                            <span className="text-muted-foreground">距离 {enterDistance.toFixed(1)}x</span>
                            <input
                              type="range"
                              aria-label={`${names[cid]}入场距离`}
                              min={0.3}
                              max={2.5}
                              step={0.1}
                              value={enterDistance}
                              onChange={(e) => updateStageAction(cid, { enter_distance: Number(e.target.value) }, false)}
                              onPointerUp={() => setMotionNonce((n) => n + 1)}
                              onKeyUp={() => setMotionNonce((n) => n + 1)}
                              className="w-24"
                            />
                          </label>
                        )}
                      </>
                    )}
                  </div>

                  {/* Row 3: Line-start motion + duration/intensity sliders */}
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-2">
                    <label className="flex items-center gap-1.5">
                      <span className="w-14 shrink-0 text-muted-foreground">句首动作</span>
                      <select
                        aria-label={`${names[cid]}句首小动作`}
                        className="rounded border bg-background px-2 py-1"
                        value={motion}
                        onChange={(e) => updateStageAction(cid, { motion: e.target.value as StageMotion }, e.target.value !== "none")}
                      >
                        {(Object.keys(STAGE_MOTION_LABELS) as StageMotion[]).map((opt) => (
                          <option key={opt} value={opt}>{STAGE_MOTION_LABELS[opt]}</option>
                        ))}
                      </select>
                    </label>
                    {motion !== "none" && (
                      <>
                        <label className="flex items-center gap-1.5">
                          <span className="text-muted-foreground">时长 {(motionDuration / 1000).toFixed(2)}s</span>
                          <input
                            type="range"
                            aria-label={`${names[cid]}动作时长`}
                            min={250}
                            max={2000}
                            step={50}
                            value={motionDuration}
                            onChange={(e) => updateStageAction(cid, { motion_duration: Number(e.target.value) }, false)}
                            onPointerUp={() => setMotionNonce((n) => n + 1)}
                            onKeyUp={() => setMotionNonce((n) => n + 1)}
                            className="w-24"
                          />
                        </label>
                        <label className="flex items-center gap-1.5">
                          <span className="text-muted-foreground">幅度 {motionIntensity.toFixed(1)}x</span>
                          <input
                            type="range"
                            aria-label={`${names[cid]}动作幅度`}
                            min={0.3}
                            max={2.5}
                            step={0.1}
                            value={motionIntensity}
                            onChange={(e) => updateStageAction(cid, { motion_intensity: Number(e.target.value) }, false)}
                            onPointerUp={() => setMotionNonce((n) => n + 1)}
                            onKeyUp={() => setMotionNonce((n) => n + 1)}
                            className="w-24"
                          />
                        </label>
                      </>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 3: Existing Pose, Expression, Cast Order & Intra-line Segments */}
      {tab === "pose" && (
        <div className="flex flex-col gap-4">
          <fieldset className="flex flex-wrap gap-2">
            <legend className="text-sm font-medium">出场人物与站位</legend>
            <StoryCastOrder
              actors={actors.filter((a) => cast.includes(a.id))}
              order={order}
              selected={draft.screen_cast || []}
              onOrder={(actor_order) => setDraft((v) => ({ ...v, actor_order }))}
              onSelected={(screen_cast) => setDraft((v) => ({ ...v, screen_cast }))}
            />
          </fieldset>

          <fieldset className="flex flex-wrap gap-2">
            <legend className="text-sm font-medium">发言配音</legend>
            {[...cast, "producer"].map((id) => (
              <label key={id} className="flex items-center gap-1 rounded-lg border px-3 py-1.5 text-sm">
                <input
                  type="checkbox"
                  checked={speakers.includes(id)}
                  onChange={(e) => {
                    const people = e.target.checked
                      ? id === "producer" ? [id] : [...speakers.filter((s) => s !== "producer"), id]
                      : speakers.filter((s) => s !== id);
                    if (people.length) setDraft((v) => ({ ...v, speaker: people[0], speakers: people.length > 1 ? people : undefined }));
                  }}
                />
                {names[id] ?? id}
              </label>
            ))}
          </fieldset>

          <div className="flex flex-wrap items-center gap-4 text-sm">
            {speakers.includes("fuyuko") && (
              <label>
                冬优子声线{" "}
                <select className="rounded border bg-background px-2 py-1" aria-label="声线" value={draft.voice_style || "natural"} onChange={(e) => setDraft((v) => ({ ...v, voice_style: e.target.value as "natural" | "idol" }))}>
                  <option value="natural">本音</option>
                  <option value="idol">夹子音</option>
                </select>
              </label>
            )}
            {speakers.includes("nichika") && (
              <label>
                日花声线{" "}
                <select className="rounded border bg-background px-2 py-1" aria-label="日花声线" value={draft.nichika_voice_style || "natural"} onChange={(e) => setDraft((v) => ({ ...v, nichika_voice_style: e.target.value as "natural" | "idol" }))}>
                  <option value="natural">本音</option>
                  <option value="idol">偶像声线</option>
                </select>
              </label>
            )}
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={draft.listener_state_persist !== false} onChange={(e) => setDraft((v) => ({ ...v, listener_state_persist: e.target.checked }))} />
              非发言角色表情与动作延续到后续台词
            </label>
            <label className="flex items-center gap-1.5 text-xs">
              <input type="checkbox" checked={showAdvancedMouth} onChange={(e) => setShowAdvancedMouth(e.target.checked)} />
              展开口型细节
            </label>
          </div>

          <div className="flex flex-col gap-3">
            <p className="text-sm font-medium">句内演出区间</p>
            {line.performance_invalidated && (
              <p role="alert" className="text-sm text-destructive">台词已改变，请确认或重新划分区间并保存后再导出。</p>
            )}
            {segments.map((seg, i) => (
              <div key={i} className="flex flex-col gap-3 rounded-lg border p-3" data-performance-segment={i}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">区间 {i + 1}</span>
                  <Button type="button" size="sm" variant={active === i ? "secondary" : "outline"} onClick={() => setActive(i)}>预览区间 {i + 1}</Button>
                  <Button type="button" size="sm" variant="outline" disabled={busy || segments.length >= 20} onClick={() => split(i)}>在光标处划分</Button>
                  {i > 0 && (
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setSegments((v) => v.flatMap((s, j) => (j === i - 1 ? [{ ...s, ja: s.ja + v[i].ja, zh: s.zh + v[i].zh }] : j === i ? [] : [s])));
                        setActive(i - 1);
                      }}
                    >
                      并入上一区间
                    </Button>
                  )}
                </div>
                <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                  {(["ja", "zh"] as const).map((lang) => (
                    <label key={lang} className="flex flex-col gap-1 text-xs">
                      {lang === "ja" ? "日文" : "中文"}
                      <Textarea
                        rows={2}
                        aria-label={`区间${i + 1}${lang === "ja" ? "日文" : "中文"}`}
                        value={seg[lang]}
                        onSelect={(e) => { cursors.current[`${i}-${lang}`] = e.currentTarget.selectionStart; }}
                        onChange={(e) => change(i, { [lang]: e.target.value })}
                      />
                    </label>
                  ))}
                </div>
                {(draft.screen_cast || []).map((id) => {
                  const state = {
                    mouth_action: undefined as string | null | undefined,
                    rest_mouth_action: undefined as string | null | undefined,
                    emotion: (inherited[id]?.mood || "calm") as Emotion,
                    expression: inherited[id]?.expression,
                    body_action: undefined as string | null | undefined,
                    body_mood: inherited[id]?.bodyMood as Emotion | undefined,
                    ...(speakers.includes(id)
                      ? { emotion: seg.emotion, expression: seg.expression, mouth_action: seg.mouth_action, rest_mouth_action: seg.rest_mouth_action, body_action: seg.body_action, body_mood: seg.body_mood }
                      : {}),
                    ...draft.actor_states?.[id],
                    ...seg.actor_states?.[id],
                  };
                  const row = standCatalog.characters.find((c) => c.character_id === id);
                  const outfit = currentWardrobe[id] || actors.find((a) => a.id === id)?.stand;
                  const clipNames = outfit?.animation_names || (row?.outfit === outfit?.id ? row?.animations.map((a) => a.name) : []) || [];
                  const faces = standCatalog.expressions.filter((e) => clipNames.includes(e.name));
                  const bodies = (outfit?.hold_actions || row?.animations.filter((a) => a.sustained && clipNames.includes(a.name)).map((a) => a.name) || []).filter((n) => !/^touch\d*$/.test(n));
                  const mouths = clipNames.filter((n) => n.startsWith("lip_"));
                  const talking = mouths.filter((n) => !/_s\d*$/.test(n));
                  const update = (patch: Partial<typeof state>) =>
                    change(i, { actor_states: { ...seg.actor_states, [id]: { ...seg.actor_states?.[id], ...patch } } });
                  const missingOption = (action: string | null | undefined, options: string[]) =>
                    action && !options.includes(action) && (
                      <option value={action}>{outfit?.animation_names && !clipNames.includes(action) ? "当前衣装不支持" : "原设置"} · {action}</option>
                    );
                  return (
                    <div key={id} className="flex flex-wrap items-center gap-3 text-xs">
                      <span className="font-medium">{names[id] ?? id}{speakers.includes(id) ? " · 发言" : ""}</span>
                      {line.performance_actions ? (
                        <span>情绪：{labels[state.emotion || "calm"]}</span>
                      ) : (
                        <label>
                          情绪{" "}
                          <select className="rounded border bg-background px-1.5 py-0.5" aria-label={`区间${i + 1}${names[id]}情绪`} value={state.emotion || "calm"} onChange={(e) => update({ emotion: e.target.value as Emotion })}>
                            {moods.map((m) => <option key={m} value={m}>{labels[m]}</option>)}
                          </select>
                        </label>
                      )}
                      {faces.length > 0 && (
                        <label>
                          表情{" "}
                          <select className="rounded border bg-background px-1.5 py-0.5" aria-label={`区间${i + 1}${names[id]}表情`} value={state.expression || ""} onChange={(e) => update({ expression: e.target.value || null })}>
                            <option value="">自动</option>
                            {missingOption(state.expression, clipNames)}
                            {clipNames.includes("blank") && <option value="blank">动作原生表情</option>}
                            {faces.map((f) => <option key={f.name} value={f.name}>{f.label}</option>)}
                          </select>
                        </label>
                      )}
                      {!line.performance_actions && bodies.length > 0 && (
                        <label>
                          动作{" "}
                          <select className="rounded border bg-background px-1.5 py-0.5" aria-label={`区间${i + 1}${names[id]}动作`} value={state.body_mood || ""} onChange={(e) => update({ body_mood: (e.target.value as Emotion) || null, body_action: null })}>
                            <option value="">随情绪</option>
                            {moods.map((m) => <option key={m} value={m}>{m === "calm" ? "待机" : labels[m]}</option>)}
                          </select>
                        </label>
                      )}
                      {bodies.length > 0 && (
                        <label>
                          姿态{" "}
                          <select className="rounded border bg-background px-1.5 py-0.5" aria-label={`区间${i + 1}${names[id]}指定姿态`} value={state.body_action || ""} onChange={(e) => update({ body_action: e.target.value || null })}>
                            <option value="">自动</option>
                            {missingOption(state.body_action, bodies)}
                            {bodies.map((n) => <option key={n} value={n}>{row?.animations.find((a) => a.name === n)?.label || n}</option>)}
                          </select>
                        </label>
                      )}
                      {showAdvancedMouth && mouths.length > 0 && (
                        <>
                          <label>
                            说话口型{" "}
                            <select className="rounded border bg-background px-1.5 py-0.5" aria-label={`区间${i + 1}${names[id]}说话口型`} value={state.mouth_action || ""} onChange={(e) => update({ mouth_action: e.target.value || null })}>
                              <option value="">自动</option>
                              {missingOption(state.mouth_action, talking)}
                              {talking.map((n) => <option key={n} value={n}>{n}</option>)}
                            </select>
                          </label>
                          <label>
                            静止嘴型{" "}
                            <select className="rounded border bg-background px-1.5 py-0.5" aria-label={`区间${i + 1}${names[id]}静止嘴型`} value={state.rest_mouth_action || ""} onChange={(e) => update({ rest_mouth_action: e.target.value || null })}>
                              <option value="">自动</option>
                              {missingOption(state.rest_mouth_action, mouths)}
                              {mouths.map((n) => <option key={n} value={n}>{n}</option>)}
                            </select>
                          </label>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}

      <div className="flex flex-wrap items-center gap-2 border-t pt-3">
        <Button type="button" variant="outline" disabled={busy} onClick={() => void save(false)}>保存</Button>
        <Button type="button" disabled={busy} onClick={() => void save(true, true)}>保存并试听本句</Button>
        <Button
          type="button"
          variant="ghost"
          disabled={busy}
          onClick={async () => {
            if (!window.confirm("删除这句台词及其演出设置？")) return;
            setBusy(true);
            try {
              onDeleted(await request<Story>(`stories/${story.id}/lines/${line.id}/delete`, {}));
            } catch (e) {
              setError(e instanceof Error ? e.message : "删除失败");
            } finally {
              setBusy(false);
            }
          }}
        >
          删除本句
        </Button>
      </div>
    </div>
  );
}
