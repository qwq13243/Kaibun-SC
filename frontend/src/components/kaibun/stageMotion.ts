export type StageSlot = "auto" | "far_left" | "left" | "center" | "right" | "far_right";
export type StageDepth = "far" | "normal" | "near" | "closeup";
export type StageEnter = "none" | "fade" | "slide_left" | "slide_right" | "pop_up" | "depth_shift" | "approach" | "retreat";
export type StageMotion = "none" | "hop" | "nod" | "shake" | "sway";
export type MoveSpeed = "instant" | "fast" | "normal" | "slow";
export type CameraEffect = "none" | "shake_light" | "shake_heavy" | "flash" | "zoom_in" | "zoom_out";

export type ActorStageAction = {
  slot?: StageSlot;
  depth?: StageDepth;
  target_depth?: StageDepth;
  move_speed?: MoveSpeed;
  enter?: StageEnter;
  enter_duration?: number;
  enter_distance?: number;
  motion?: StageMotion;
  motion_duration?: number;
  motion_intensity?: number;
};

export type ResolvedStageMotion = {
  slot: StageSlot;
  depth: StageDepth;
  start_depth: StageDepth;
  target_depth: StageDepth;
  move_speed: MoveSpeed;
  animate_slot: boolean;
  animate_depth: boolean;
  enter: StageEnter;
  enter_duration: number;
  enter_distance: number;
  motion: StageMotion;
  motion_duration: number;
  motion_intensity: number;
};

export type CameraAction = {
  effect?: CameraEffect;
};

export const STAGE_SLOT_LABELS: Record<StageSlot, string> = {
  auto: "自动",
  far_left: "左外",
  left: "左",
  center: "中",
  right: "右",
  far_right: "右外",
};

export const STAGE_DEPTH_LABELS: Record<StageDepth, string> = {
  far: "远景",
  normal: "正常",
  near: "近景",
  closeup: "特写",
};

export const STAGE_ENTER_LABELS: Record<Exclude<StageEnter, "approach" | "retreat">, string> = {
  none: "无",
  fade: "渐入",
  slide_left: "左滑入",
  slide_right: "右滑入",
  pop_up: "弹出",
  depth_shift: "景深移动",
};

export const STAGE_MOTION_LABELS: Record<StageMotion, string> = {
  none: "无",
  hop: "轻跳",
  nod: "点头",
  shake: "抖动",
  sway: "轻晃",
};

export const MOVE_SPEED_LABELS: Record<MoveSpeed, string> = {
  instant: "瞬移",
  fast: "快",
  normal: "常",
  slow: "慢",
};

export const SLOT_CENTER_RATIO: Record<Exclude<StageSlot, "auto">, number> = {
  far_left: 0.15,
  left: 0.30,
  center: 0.50,
  right: 0.70,
  far_right: 0.85,
};

export const DEPTH_SCALE: Record<StageDepth, number> = {
  far: 0.88,
  normal: 1.0,
  near: 1.15,
  closeup: 1.32,
};

/** Vertical downward shift (%) paired with scale so near/closeup zoom toward face instead of clipping head at top. */
export const DEPTH_OFFSET_Y: Record<StageDepth, number> = {
  far: 0,
  normal: 0,
  near: 12,
  closeup: 26,
};

export const MOVE_MS: Record<MoveSpeed, number> = {
  instant: 0,
  fast: 320,
  normal: 640,
  slow: 1200,
};

const activeAnimations = new WeakMap<HTMLElement, Animation[]>();

export function cancelStageAnimations(el: HTMLElement | null): void {
  if (!el) return;
  const list = activeAnimations.get(el);
  if (list) {
    for (const anim of list) {
      try {
        anim.cancel();
      } catch {}
    }
    activeAnimations.delete(el);
  }
}

function trackAnimation(el: HTMLElement, anim: Animation): Animation {
  const list = activeAnimations.get(el) ?? [];
  list.push(anim);
  activeAnimations.set(el, list);
  return anim;
}

export function actorCenterRatio(slot: StageSlot | undefined, index: number, count: number): number {
  if (slot && slot !== "auto" && slot in SLOT_CENTER_RATIO) {
    return SLOT_CENTER_RATIO[slot];
  }
  return (index + 0.5) / Math.max(1, count);
}

/** CSS left percentage for StoryStage (each actor wrapper has width = 50%). */
export function actorLeftPercent(slot: StageSlot | undefined, index: number, count: number): string {
  const center = actorCenterRatio(slot, index, count) * 100;
  return `${center - 25}%`;
}

/** CSS left pixels for video_stage.html (each actor wrapper has width = innerWidth). */
export function actorLeftPx(slot: StageSlot | undefined, index: number, count: number, stageWidth: number): string {
  const center = actorCenterRatio(slot, index, count) * stageWidth;
  return `${center - stageWidth / 2}px`;
}

export function depthScale(depth?: StageDepth): number {
  return depth && depth in DEPTH_SCALE ? DEPTH_SCALE[depth] : 1.0;
}

export function depthTransform(depth?: StageDepth): string | undefined {
  const key: StageDepth = depth && depth in DEPTH_SCALE ? depth : "normal";
  const scale = DEPTH_SCALE[key];
  const offsetY = DEPTH_OFFSET_Y[key];
  if (scale === 1 && offsetY === 0) return undefined;
  return offsetY !== 0 ? `translateY(${offsetY}%) scale(${scale})` : `scale(${scale})`;
}

export function moveDurationMs(speed?: MoveSpeed): number {
  return speed && speed in MOVE_MS ? MOVE_MS[speed] : 640;
}

/** Describe how an enter effect and a line-start motion will combine on the same line. */
export function describeEnterMotionLinkage(enter?: StageEnter, motion?: StageMotion): string | null {
  if (!enter || enter === "none" || !motion || motion === "none") return null;
  if (enter === "fade") return "渐入同步执行小动作";
  return "入场到位后自动衔接小动作";
}

function clampNum(val: unknown, fallback: number, lo: number, hi: number): number {
  const n = typeof val === "number" && Number.isFinite(val) ? val : fallback;
  return Math.max(lo, Math.min(hi, n));
}

function startEnterAnimation(
  el: HTMLElement,
  action: Partial<ResolvedStageMotion>,
): { anim: Animation | null; durationMs: number } {
  const enter = action.enter;
  const duration = Math.round(clampNum(action.enter_duration, 900, 300, 2500));
  const dist = clampNum(action.enter_distance, 1.0, 0.3, 2.5);

  if (enter === "fade") {
    return {
      anim: trackAnimation(el, el.animate([{ opacity: 0 }, { opacity: 1 }], { duration, easing: "ease-out" })),
      durationMs: duration,
    };
  }
  if (enter === "slide_left") {
    const offset = Math.round(16 * dist);
    return {
      anim: trackAnimation(
        el,
        el.animate(
          [
            { opacity: 0, transform: `translateX(-${offset}%)` },
            { opacity: 1, transform: "translateX(0%)" },
          ],
          { duration, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        ),
      ),
      durationMs: duration,
    };
  }
  if (enter === "slide_right") {
    const offset = Math.round(16 * dist);
    return {
      anim: trackAnimation(
        el,
        el.animate(
          [
            { opacity: 0, transform: `translateX(${offset}%)` },
            { opacity: 1, transform: "translateX(0%)" },
          ],
          { duration, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        ),
      ),
      durationMs: duration,
    };
  }
  if (enter === "pop_up") {
    const dy = Math.round(10 * dist);
    const sc = Number(Math.max(0.75, 1 - 0.06 * dist).toFixed(3));
    return {
      anim: trackAnimation(
        el,
        el.animate(
          [
            { opacity: 0, transform: `translateY(${dy}%) scale(${sc})` },
            { opacity: 1, transform: "translateY(0%) scale(1)" },
          ],
          { duration, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
        ),
      ),
      durationMs: duration,
    };
  }
  if (enter === "approach" || enter === "retreat") {
    // Legacy one-shot approach/retreat playback without mutating subsequent scene depth.
    const startScale = enter === "approach"
      ? Number(Math.max(0.75, 1 - 0.14 * dist).toFixed(3))
      : Number(Math.min(1.35, 1 + 0.14 * dist).toFixed(3));
    return {
      anim: trackAnimation(
        el,
        el.animate(
          [
            { transformOrigin: "bottom center", transform: `scale(${startScale})` },
            { transformOrigin: "bottom center", transform: "scale(1)" },
          ],
          { duration, easing: "cubic-bezier(0.25, 0.9, 0.35, 1)" },
        ),
      ),
      durationMs: duration,
    };
  }
  if (enter === "depth_shift") {
    const startKey: StageDepth = action.start_depth && action.start_depth in DEPTH_SCALE ? action.start_depth : "normal";
    const endKey: StageDepth = action.depth && action.depth in DEPTH_SCALE ? action.depth : startKey;
    const s0 = DEPTH_SCALE[startKey];
    const y0 = DEPTH_OFFSET_Y[startKey];
    const s1 = DEPTH_SCALE[endKey];
    const y1 = DEPTH_OFFSET_Y[endKey];
    if (s0 === s1 && y0 === y1) return { anim: null, durationMs: 0 };
    const relScale = Number((s0 / s1).toFixed(4));
    const relY = Number(((y0 - y1) / s1).toFixed(2));
    return {
      anim: trackAnimation(
        el,
        el.animate(
          [
            { transformOrigin: "bottom center", transform: `translateY(${relY}%) scale(${relScale})` },
            { transformOrigin: "bottom center", transform: "translateY(0%) scale(1)" },
          ],
          { duration, easing: "cubic-bezier(0.25, 0.9, 0.35, 1)" },
        ),
      ),
      durationMs: duration,
    };
  }
  return { anim: null, durationMs: 0 };
}

function startMotionAnimation(
  el: HTMLElement,
  motion: StageMotion,
  durationMs: number,
  intensity: number,
  delay = 0,
): Animation | null {
  const duration = Math.round(clampNum(durationMs, 600, 250, 2000));
  const inf = clampNum(intensity, 1.0, 0.3, 2.5);
  const opts = (easing: string): KeyframeAnimationOptions => ({ duration, delay, easing });

  if (motion === "hop") {
    const h = Math.round(18 * inf);
    return trackAnimation(
      el,
      el.animate(
        [{ transform: "translateY(0px)" }, { transform: `translateY(-${h}px)` }, { transform: "translateY(0px)" }],
        opts("ease-out"),
      ),
    );
  }
  if (motion === "nod") {
    const d = Math.round(10 * inf);
    return trackAnimation(
      el,
      el.animate(
        [{ transform: "translateY(0px)" }, { transform: `translateY(${d}px)` }, { transform: "translateY(0px)" }],
        opts("ease-in-out"),
      ),
    );
  }
  if (motion === "shake") {
    const a = Math.round(10 * inf);
    const b = Math.round(6 * inf);
    return trackAnimation(
      el,
      el.animate(
        [
          { transform: "translateX(0px)" },
          { transform: `translateX(-${a}px)` },
          { transform: `translateX(${a}px)` },
          { transform: `translateX(-${b}px)` },
          { transform: `translateX(${b}px)` },
          { transform: "translateX(0px)" },
        ],
        opts("ease-in-out"),
      ),
    );
  }
  if (motion === "sway") {
    const x = Math.round(8 * inf);
    const deg = Number((1.2 * inf).toFixed(2));
    return trackAnimation(
      el,
      el.animate(
        [
          { transform: "translateX(0px) rotate(0deg)" },
          { transform: `translateX(-${x}px) rotate(-${deg}deg)` },
          { transform: `translateX(${x}px) rotate(${deg}deg)` },
          { transform: "translateX(0px) rotate(0deg)" },
        ],
        opts("ease-in-out"),
      ),
    );
  }
  return null;
}

/**
 * Play one-shot actor enter + line-start motion with characteristic-based linkage:
 * - Cancels previous line-local animations cleanly.
 * - `fade` + `motion` run simultaneously.
 * - Positional/depth enters + `motion` chain seamlessly on arrival.
 */
export function playActorStageEffects(
  el: HTMLElement | null,
  action: Partial<ResolvedStageMotion> | undefined,
  reducedMotion = false,
): void {
  cancelStageAnimations(el);
  if (!el || reducedMotion || !action || typeof el.animate !== "function") return;
  const enter = action.enter && action.enter !== "none" ? action.enter : null;
  const motion = action.motion && action.motion !== "none" ? action.motion : null;
  if (!enter && !motion) return;

  const mDur = clampNum(action.motion_duration, 600, 250, 2000);
  const mInt = clampNum(action.motion_intensity, 1.0, 0.3, 2.5);

  if (enter && !motion) {
    startEnterAnimation(el, action);
    return;
  }
  if (!enter && motion) {
    startMotionAnimation(el, motion, mDur, mInt, 0);
    return;
  }
  if (enter && motion) {
    if (enter === "fade") {
      startEnterAnimation(el, action);
      startMotionAnimation(el, motion, mDur, mInt, 60);
    } else {
      const { anim, durationMs } = startEnterAnimation(el, action);
      startMotionAnimation(el, motion, mDur, mInt, anim ? durationMs : 0);
    }
  }
}

export function playCameraEffect(el: HTMLElement | null, effect: CameraEffect | undefined, reducedMotion = false): void {
  cancelStageAnimations(el);
  if (!el || reducedMotion || !effect || effect === "none" || typeof el.animate !== "function") return;
  if (effect === "shake_light") {
    trackAnimation(
      el,
      el.animate(
        [
          { transform: "translate(0px, 0px)" },
          { transform: "translate(-5px, 3px)" },
          { transform: "translate(5px, -3px)" },
          { transform: "translate(-3px, -2px)" },
          { transform: "translate(0px, 0px)" },
        ],
        { duration: 320, easing: "ease-in-out" },
      ),
    );
  } else if (effect === "shake_heavy") {
    trackAnimation(
      el,
      el.animate(
        [
          { transform: "translate(0px, 0px)" },
          { transform: "translate(-12px, 6px)" },
          { transform: "translate(12px, -6px)" },
          { transform: "translate(-8px, -4px)" },
          { transform: "translate(8px, 4px)" },
          { transform: "translate(0px, 0px)" },
        ],
        { duration: 440, easing: "ease-in-out" },
      ),
    );
  } else if (effect === "flash") {
    trackAnimation(
      el,
      el.animate([{ filter: "brightness(1)" }, { filter: "brightness(1.85)" }, { filter: "brightness(1)" }], {
        duration: 360,
        easing: "ease-out",
      }),
    );
  } else if (effect === "zoom_in") {
    trackAnimation(
      el,
      el.animate([{ transform: "scale(1)" }, { transform: "scale(1.06)" }], { duration: 800, easing: "ease-out" }),
    );
  } else if (effect === "zoom_out") {
    trackAnimation(
      el,
      el.animate([{ transform: "scale(1.06)" }, { transform: "scale(1)" }], { duration: 800, easing: "ease-out" }),
    );
  }
}

export function resolvePreviewStageMotions(
  lines: readonly { stage_actions?: Record<string, ActorStageAction> }[],
  lineIndex: number,
  visibleByLine: readonly (readonly string[])[],
): Record<string, ResolvedStageMotion> {
  const carry: Record<string, { slot: StageSlot; depth: StageDepth }> = {};
  let current: Record<string, ResolvedStageMotion> = {};
  const end = Math.min(lineIndex, lines.length - 1);
  for (let i = 0; i <= end; i++) {
    const visible = visibleByLine[i] || [];
    const visSet = new Set(visible);
    for (const cid of Object.keys(carry)) {
      if (!visSet.has(cid)) delete carry[cid];
    }
    const actions = lines[i]?.stage_actions || {};
    const frame: Record<string, ResolvedStageMotion> = {};
    for (const cid of visible) {
      const wasVisible = cid in carry;
      const prev = carry[cid] || { slot: "auto", depth: "normal" };
      const act = actions[cid] || {};
      const slot = act.slot || prev.slot;
      const startDepth = act.depth || prev.depth;
      const enter: StageEnter = act.enter || "none";
      const targetDepth: StageDepth = act.target_depth || startDepth;
      const endDepth: StageDepth = enter === "depth_shift" ? targetDepth : startDepth;
      const animateSlot = Boolean(wasVisible && act.slot && slot !== prev.slot && slot !== "auto");
      const animateDepth = Boolean(wasVisible && enter !== "depth_shift" && act.depth && endDepth !== prev.depth);
      carry[cid] = { slot, depth: endDepth };
      frame[cid] = {
        slot,
        depth: endDepth,
        start_depth: startDepth,
        target_depth: targetDepth,
        move_speed: act.move_speed || "normal",
        animate_slot: animateSlot,
        animate_depth: animateDepth,
        enter,
        enter_duration: clampNum(act.enter_duration, 900, 300, 2500),
        enter_distance: clampNum(act.enter_distance, 1.0, 0.3, 2.5),
        motion: act.motion || "none",
        motion_duration: clampNum(act.motion_duration, 600, 250, 2000),
        motion_intensity: clampNum(act.motion_intensity, 1.0, 0.3, 2.5),
      };
    }
    current = frame;
  }
  return current;
}
