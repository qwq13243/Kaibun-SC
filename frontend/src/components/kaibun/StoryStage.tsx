import { useEffect, useRef, useState } from "react";
import { MarkedAvatar } from "@/components/app/MarkedAvatar";
import { Stand } from "@/components/conversations/stand/Stand";
import { cn } from "@/lib/utils";
import type { Actor, Line } from "./api";
import type { Emotion } from "@/lib/standAnimations";
import { stageFrameHeight, type StagePose } from "./stage";
import { portraitTransform, resolvePortrait } from "./portraitResolver";
import {
  actorLeftPercent,
  cancelStageAnimations,
  depthTransform,
  moveDurationMs,
  playActorStageEffects,
  playCameraEffect,
  type CameraAction,
  type ResolvedStageMotion,
} from "./stageMotion";

export function StoryStage({
  actors,
  allActors,
  line,
  speaking,
  reducedMotion,
  poses,
  stageMotion,
  camera,
  motionNonce = 0,
}: {
  actors: Actor[];
  allActors: Actor[];
  line: Line;
  speaking: readonly string[];
  reducedMotion: boolean;
  poses: Record<string, StagePose>;
  stageMotion?: Record<string, ResolvedStageMotion>;
  camera?: CameraAction | null;
  motionNonce?: number;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const actorFxRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    if (!frame.current) return;
    const observer = new ResizeObserver(([entry]) => {
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(frame.current);
    return () => observer.disconnect();
  }, []);

  // Trigger line-local one-shot enter/motion/camera effects on line change or manual replay.
  useEffect(() => {
    playCameraEffect(frame.current, camera?.effect, reducedMotion);
    for (const actor of actors) {
      const m = stageMotion?.[actor.id];
      const fxEl = actorFxRefs.current[actor.id];
      if (!fxEl) continue;
      playActorStageEffects(fxEl, m, reducedMotion);
    }
    return () => {
      cancelStageAnimations(frame.current);
      for (const actor of actors) {
        cancelStageAnimations(actorFxRefs.current[actor.id] ?? null);
      }
    };
  }, [line.id, motionNonce, reducedMotion]);

  const bounds = allActors.flatMap(actor => actor.stand_bounds ? [actor.stand_bounds] : []);
  // Reserve the ordinary two-person shot's scale when one person is speaking alone.
  const fullFrameHeight = stageFrameHeight(bounds, size.width, size.height, Math.max(2, actors.length));
  return <div ref={frame} data-story-stage data-speaking={speaking.length > 0} className="absolute inset-x-0 top-10 bottom-0 flex items-end justify-center overflow-clip px-3">
    {actors.map((actor, index) => {
      const mood = (poses[actor.id]?.mood || "calm") as Emotion;
      const isSpeaker = line.speaker === actor.id || Boolean(line.speakers?.includes(actor.id));
      const isSpeaking = speaking.includes(actor.id);
      const staticPortrait = !actor.stand ? resolvePortrait(actor.portraits, mood) : null;
      const m = stageMotion?.[actor.id];
      const transform = depthTransform(m?.depth);
      const leftDur = !reducedMotion && m?.animate_slot ? moveDurationMs(m?.move_speed) : 0;
      const depthDur = !reducedMotion && m?.animate_depth ? moveDurationMs(m?.move_speed) : 0;
      return <div
        key={actor.id}
        data-story-actor={actor.id}
        data-actor-speaking={isSpeaking}
        data-frame-height={fullFrameHeight}
        data-stage-slot={m?.slot || "auto"}
        data-stage-depth={m?.depth || "normal"}
        style={{
          left: actorLeftPercent(m?.slot, index, actors.length),
          zIndex: isSpeaker ? 10 : index,
          transform,
          transformOrigin: "bottom center",
          transition: `left ${leftDur}ms cubic-bezier(0.22, 1, 0.36, 1), transform ${depthDur}ms cubic-bezier(0.22, 1, 0.36, 1), opacity 300ms ease`,
        }}
        className={cn("absolute bottom-0 h-full w-1/2", isSpeaker ? "opacity-100" : "opacity-85")}
      >
        <div ref={(node) => { actorFxRefs.current[actor.id] = node; }} className="h-full w-full">
          {actor.stand ? <div className="h-full translate-y-[clamp(6px,2.5%,14px)]"><Stand outfits={[actor.stand]} framing="full" fullFrameHeight={fullFrameHeight} isPaused={false} entrance="fade" direction={{ faceAction:poses[actor.id]?.faceAction,mouthAction:poses[actor.id]?.mouthAction,restMouthAction:poses[actor.id]?.restMouthAction,idleEntrance:poses[actor.id]?.idleEntrance,idleOnly:poses[actor.id]?.idleOnly,idleSeed:poses[actor.id]?.idleSeed,entrySeed:poses[actor.id]?.entrySeed,expression:poses[actor.id]?.expression, mood, bodyMood: poses[actor.id]?.bodyMood as Emotion | undefined, bodyAction: poses[actor.id]?.bodyAction, bodyVariant: poses[actor.id]?.bodyVariant ?? 0, speaking: isSpeaking, looking: true, nod: null }} isReducedMotion={reducedMotion} maxPixelRatio={1.5} /></div> :
            staticPortrait ? <div className="flex h-full items-end justify-center overflow-visible">
              <img
                src={staticPortrait}
                alt={actor.name}
                data-static-portrait={mood}
                style={{ transform: portraitTransform(actor.portrait_style) }}
                className={cn("max-h-[92%] max-w-[88%] origin-bottom object-contain select-none transition-all duration-200", !reducedMotion && isSpeaking && "brightness-105")}
              />
            </div> :
            <div className="flex h-full flex-col items-center justify-center gap-3"><MarkedAvatar name={actor.name} src={actor.avatar_url} size="call" /><span className="text-meta text-muted-foreground">{actor.name}</span></div>}
        </div>
      </div>;
    })}
  </div>;
}
