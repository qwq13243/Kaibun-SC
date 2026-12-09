export type PortraitSlot =
  | "default"
  | "calm"
  | "happy"
  | "shy"
  | "surprised"
  | "sad"
  | "angry"
  | "thinking";

export const PORTRAIT_SLOTS: readonly PortraitSlot[] = [
  "default",
  "calm",
  "happy",
  "shy",
  "surprised",
  "sad",
  "angry",
  "thinking",
];

export const PORTRAIT_SLOT_LABELS: Record<PortraitSlot, string> = {
  default: "默认立绘",
  calm: "平静",
  happy: "开心",
  shy: "害羞",
  surprised: "惊讶",
  sad: "难过",
  angry: "生气",
  thinking: "思考",
};

export type PortraitStyle = {
  scale?: number;
  offset_y?: number;
  flip_x?: boolean;
};

/**
 * Resolve the static portrait URL for an emotion with deterministic fallback:
 * exact emotion -> default -> calm -> first available portrait -> null.
 */
export function resolvePortrait(
  portraits: Record<string, string> | null | undefined,
  emotion?: string | null,
): string | null {
  if (!portraits) return null;
  if (emotion && portraits[emotion]) return portraits[emotion];
  if (portraits.default) return portraits.default;
  if (portraits.calm) return portraits.calm;
  for (const slot of PORTRAIT_SLOTS) {
    if (portraits[slot]) return portraits[slot];
  }
  const anyUrl = Object.values(portraits).find(Boolean);
  return anyUrl || null;
}

export function portraitTransform(style?: PortraitStyle | null): string {
  const scale = typeof style?.scale === "number" && Number.isFinite(style.scale) ? style.scale : 1;
  const offsetY = typeof style?.offset_y === "number" && Number.isFinite(style.offset_y) ? style.offset_y : 0;
  const flipX = style?.flip_x ? -1 : 1;
  return `translateY(${offsetY}%) scale(${scale * flipX}, ${scale})`;
}
