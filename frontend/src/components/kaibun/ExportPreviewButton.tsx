"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Actor, Scene } from "./api";
import type { DialogueTheme } from "./dialogueStyle";
import { DialogueOverlay } from "./DialogueOverlay";
import { portraitTransform, resolvePortrait } from "./portraitResolver";
import { scenePresentation } from "./presentation";
import { stageCast, orderedStageCast } from "./stage";
import { actorCenterRatio, depthTransform } from "./stageMotion";

const FALLBACK_SAMPLE = {
  speakerName: "櫻木真乃",
  speakerColor: "#ffbad6",
  ja: "プロデューサーさん、今日はみんなと一緒に事務所でお話ししましょう！",
  zh: "制作人，今天大家一起在事务所好好聊聊吧！",
};

function opacityBadge(theme: DialogueTheme): string {
  if (!theme.enabled) return "纯画面无字幕";
  if (theme.box.mode === "none") return "无框字幕";
  const pct = Math.round((theme.box.opacity ?? 1) * 100);
  if (theme.box.mode === "image") return `底图不透明度 ${pct}%`;
  return `框体不透明度 ${pct}%`;
}

export function ExportPreviewButton({
  storyId,
  theme,
  scenes,
  scope,
  currentLineId,
  actors,
  cast,
  names,
}: {
  storyId: string;
  theme: DialogueTheme;
  scenes: Scene[];
  scope: string;
  currentLineId?: string | null;
  actors: Actor[];
  cast: string[];
  names: Record<string, string>;
}) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [shiftX, setShiftX] = useState(0);
  const [placeBelow, setPlaceBelow] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const visible = open || pinned;

  const cancelClose = () => {
    if (closeTimer.current) {
      clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };

  const scheduleClose = () => {
    cancelClose();
    if (pinned) return;
    closeTimer.current = setTimeout(() => setOpen(false), 120);
  };

  useEffect(() => () => cancelClose(), []);

  useEffect(() => {
    if (!pinned) return;
    const onDown = (event: MouseEvent) => {
      if (!wrapperRef.current?.contains(event.target as Node)) {
        setPinned(false);
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setPinned(false);
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [pinned]);

  useLayoutEffect(() => {
    if (!visible || !wrapperRef.current || !popoverRef.current) return;
    const triggerRect = wrapperRef.current.getBoundingClientRect();
    const popRect = popoverRef.current.getBoundingClientRect();
    const margin = 12;
    const spaceAbove = triggerRect.top;
    const spaceBelow = window.innerHeight - triggerRect.bottom;
    setPlaceBelow(spaceAbove < popRect.height + margin && spaceBelow > spaceAbove);

    let dx = 0;
    if (popRect.right > window.innerWidth - margin) {
      dx -= popRect.right - (window.innerWidth - margin);
    }
    if (popRect.left + dx < margin) {
      dx += margin - (popRect.left + dx);
    }
    setShiftX(Math.round(dx));
  }, [visible, theme.id, scope]);

  const sample = useMemo(() => {
    const scopedScene = scope === "" ? undefined : scenes[Number(scope)];
    const exportScenes = scopedScene ? [scopedScene] : scenes;
    const currentScene = currentLineId
      ? exportScenes.find(scene => scene.lines.some(line => line.id === currentLineId && line.speaker !== "narrator"))
      : undefined;
    const targetScene = currentScene ?? exportScenes.find(scene => scene.lines.some(line => line.speaker !== "narrator"));
    const lineIdx = targetScene?.lines.findIndex(line => currentScene ? line.id === currentLineId : line.speaker !== "narrator") ?? -1;
    const line = targetScene?.lines[lineIdx];
    if (!targetScene || !line) {
      return {
        sceneLabel: "示例画面",
        backgroundUrl: null as string | null,
        speakerName: theme.id === "shiny-colors" ? "樱木真乃" : FALLBACK_SAMPLE.speakerName,
        speakerColor: FALLBACK_SAMPLE.speakerColor,
        zh: FALLBACK_SAMPLE.zh,
        ja: FALLBACK_SAMPLE.ja,
        actors: [],
      };
    }
    const presentation = scenePresentation(targetScene, line.id);
    const onstageIds = line.shot?.cast ?? orderedStageCast(
      line.screen_cast ?? (line.speakers?.length
        ? cast.filter(id => line.speakers?.includes(id)).slice(0, 7)
        : stageCast(targetScene.lines, lineIdx, cast, 5)),
      line.actor_order,
    );

    const previewActors = onstageIds.flatMap((id, index) => {
      const actor = actors.find((a) => a.id === id);
      if (!actor) return [];
      const emotion = line.shot?.poses[id]?.mood ?? line.actor_states?.[id]?.emotion ?? (line.speaker === id ? line.emotion : "calm");
      const wardrobeThumb = presentation.wardrobe[id]?.thumbnail ?? null;
      const portraitUrl = wardrobeThumb ? null : resolvePortrait(actor.portraits, emotion);
      const motion = line.shot?.stageMotion?.[id];
      return [
        {
          id: actor.id,
          name: actor.name,
          portraitUrl: portraitUrl || wardrobeThumb || null,
          isThumb: !portraitUrl && Boolean(wardrobeThumb),
          avatarUrl: actor.avatar_url || null,
          portraitStyle: portraitUrl ? actor.portrait_style : null,
          center: actorCenterRatio(motion?.slot, index, onstageIds.length),
          depth: depthTransform(motion?.depth),
          width: 100 / Math.max(2, onstageIds.length),
          zIndex: id === line.speaker || line.speakers?.includes(id) ? 10 : index,
        },
      ];
    });

    const speakerActor = actors.find((a) => a.id === line.speaker);
    const chineseName = theme.id === "shiny-colors" ? speakerActor?.name_zh : undefined;
    return {
      sceneLabel: `第${targetScene.index + 1}幕 · ${targetScene.place || "场景"}`,
      backgroundUrl: presentation.background?.url ?? null,
      speakerName: (line.speakers?.length ?? 0) > 1 ? "多人" : chineseName || names[line.speaker] || line.speaker,
      speakerColor: speakerActor?.color || "#324d74",
      zh: line.zh,
      ja: line.ja,
      actors: previewActors,
    };
  }, [scenes, scope, currentLineId, actors, cast, names, theme.id]);

  return (
    <div
      ref={wrapperRef}
      className="relative inline-flex"
      onMouseEnter={() => {
        cancelClose();
        setOpen(true);
      }}
      onMouseLeave={scheduleClose}
      onFocus={() => {
        cancelClose();
        setOpen(true);
      }}
      onBlur={(event) => {
        if (!wrapperRef.current?.contains(event.relatedTarget as Node | null)) {
          scheduleClose();
        }
      }}
    >
      <Button
        type="button"
        variant={pinned ? "secondary" : "ghost"}
        size="sm"
        aria-expanded={visible}
        onClick={() => setPinned((prev) => !prev)}
      >
        预览导出效果
      </Button>

      {visible && (
        <div
          ref={popoverRef}
          role="dialog"
          aria-label="导出画面静态预览"
          onMouseEnter={cancelClose}
          onMouseLeave={scheduleClose}
          style={{ transform: shiftX ? `translateX(${shiftX}px)` : undefined }}
          className={`absolute left-0 z-50 w-[min(520px,calc(100vw-2rem))] overflow-hidden rounded-xl border bg-background opacity-100 shadow-2xl isolate ${
            placeBelow ? "top-full mt-2" : "bottom-full mb-2"
          }`}
        >
          {/* Opaque 16:9 static preview frame matching 1920x1080 video_stage.html */}
          <div
            className="relative aspect-video w-full overflow-hidden bg-[#242731]"
            style={
              !sample.backgroundUrl
                ? {
                    backgroundImage:
                      "linear-gradient(45deg, rgba(255,255,255,0.06) 25%, transparent 25%, transparent 75%, rgba(255,255,255,0.06) 75%, rgba(255,255,255,0.06)), linear-gradient(45deg, rgba(255,255,255,0.06) 25%, transparent 25%, transparent 75%, rgba(255,255,255,0.06) 75%, rgba(255,255,255,0.06))",
                    backgroundPosition: "0 0, 10px 10px",
                    backgroundSize: "20px 20px",
                  }
                : undefined
            }
          >
            {sample.backgroundUrl && (
              <img
                src={sample.backgroundUrl}
                alt=""
                className="pointer-events-none absolute inset-0 size-full object-cover"
              />
            )}

            {/* Lightweight static cast layer behind dialogue box so box transparency / PNG alpha is clearly visible */}
            {sample.actors.length > 0 && (
              <div className="pointer-events-none absolute inset-0 overflow-hidden">
                {sample.actors.map((actor) => (
                  <div key={actor.id} className="absolute inset-y-0 flex origin-bottom items-end justify-center"
                    style={{ left: `${actor.center * 100 - actor.width / 2}%`, width: `${actor.width}%`, transform: actor.depth, zIndex: actor.zIndex }}>
                    {actor.portraitUrl ? (
                      <img
                        src={actor.portraitUrl}
                        alt={actor.name}
                        style={
                          actor.isThumb
                            ? { transform: "translateY(8%) scale(1.08)" }
                            : { transform: portraitTransform(actor.portraitStyle) }
                        }
                        className="max-h-[94%] max-w-[92%] origin-bottom object-contain object-bottom"
                      />
                    ) : actor.avatarUrl ? (
                      <div className="mb-[18%] flex flex-col items-center gap-1.5">
                        <img
                          src={actor.avatarUrl}
                          alt={actor.name}
                          className="size-16 rounded-full border-2 border-white/60 object-cover shadow-md"
                        />
                      </div>
                    ) : (
                      <span className="mb-[32%] rounded bg-black/40 px-2 py-0.5 text-xs text-white/85">
                        {actor.name}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            )}

            <DialogueOverlay
              theme={theme}
              speakerName={sample.speakerName}
              speakerColor={sample.speakerColor}
              zh={sample.zh}
              ja={sample.ja}
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-background px-3 py-2 text-xs text-muted-foreground">
            <span className="truncate">
              <strong className="font-medium text-foreground">{theme.name}</strong> · {opacityBadge(theme)} · {sample.sceneLabel}
            </span>
            <a
              href={`/dialogue-studio?story=${encodeURIComponent(storyId)}`}
              className="shrink-0 underline hover:text-foreground"
            >
              去工坊调整
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
