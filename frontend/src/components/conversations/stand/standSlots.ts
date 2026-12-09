import type { Skeleton, SkeletonData, Slot } from "./spineRuntime";

type Branch = { primary: Slot; layers: Slot[] };
type NamedLayer = { slot: Slot; detail: boolean };
type NamedGroup = Map<string, NamedLayer[]>;
const HIDDEN = 0.00001;
const OPAQUE = 0.99999;
const LIMB_VARIANT = /(?:^|_)(pocket|up|down|fold)\d*(?:_|$)/i;

function visibleAlpha(slot: Slot): number {
  return slot.getAttachment() && slot.color.a > HIDDEN ? slot.color.a : 0;
}

export function numberedLimbLayers(skeleton: Skeleton) {
  const groups = new Map<string, Map<string, { primary?: Slot; layers: Slot[] }>>();
  for (const slot of skeleton.slots) {
    const match = /^(arm_top|arm_bottom|sleeve|hand)_([LR])(\d*)(?:_([BF2]))?$/.exec(slot.data.name ?? "");
    if (!match) continue;
    const [, part, side, number, suffix] = match;
    const group = `${part}:${side}`;
    const variant = suffix === "2" ? `${number}_2` : number;
    if (!groups.has(group)) groups.set(group, new Map());
    const branches = groups.get(group)!;
    if (!branches.has(variant)) branches.set(variant, { layers: [] });
    const branch = branches.get(variant)!;
    branch.layers.push(slot);
    if (!suffix || suffix === "2") branch.primary = slot;
  }
  const paired: Branch[][] = [];
  const slots = new Set<Slot>();
  for (const branches of groups.values()) {
    if (!branches.get("")?.primary || ![...branches].some(([variant, branch]) => /^\d+$/.test(variant) && branch.primary)) continue;
    paired.push([...branches.values()].map(({ primary, layers }) => ({ primary: primary ?? layers[0], layers })));
    for (const branch of branches.values()) for (const slot of branch.layers) slots.add(slot);
  }
  return { paired, slots };
}

export function resolveNumberedLimbLayers(groups: Branch[][], setAlpha: (slot: Slot, alpha: number) => void) {
  for (const branches of groups) {
    let winner: Branch | undefined;
    let best = 0;
    let active = 0;
    let blending = false;
    for (const branch of branches) {
      const alpha = visibleAlpha(branch.primary);
      if (!alpha) continue;
      active++;
      blending ||= alpha < OPAQUE;
      if (alpha >= best) {
        best = alpha;
        winner = branch;
      }
    }
    if (!winner || active < 2 || !blending) continue;
    for (const branch of branches) {
      if (branch === winner) {
        for (const slot of branch.layers) if (visibleAlpha(slot)) setAlpha(slot, Math.min(1, slot.color.a / best));
      }
      else for (const slot of branch.layers) setAlpha(slot, 0);
    }
  }
}

export function namedLimbLayers(skeleton: Skeleton, excluded: Set<Slot>) {
  const groups = new Map<string, NamedGroup>();
  for (const slot of skeleton.slots) {
    if (excluded.has(slot)) continue;
    const name = slot.data.name ?? "";
    if (name.startsWith("_")) continue;
    const tokens = name.toLowerCase().split("_");
    const side = /(?:^|_)([LR])\d*(?:_|$)/i.exec(name)?.[1].toUpperCase();
    const part = tokens.includes("hand") ? "hand" : tokens.includes("sleeve") ? "sleeve" : tokens.includes("arm")
      ? tokens.includes("bottm") ? "bottom" : ["top", "bottom", "wrist"].find(token => tokens.includes(token)) : undefined;
    if (!side || !part) continue;
    let variant = LIMB_VARIANT.exec(name)?.[1].toLowerCase();
    for (let bone = slot.bone; !variant && bone; bone = bone.parent ?? undefined) {
      variant = LIMB_VARIANT.exec(bone.data.name)?.[1].toLowerCase();
    }
    const key = `${part}:${side}`;
    const group = groups.get(key) ?? new Map<string, NamedLayer[]>();
    const branch = group.get(variant ?? "") ?? [];
    branch.push({ slot, detail: tokens.some(token => ["b", "f", "line"].includes(token)) });
    group.set(variant ?? "", branch);
    groups.set(key, group);
  }
  return groups;
}

function branchAlpha(layers: NamedLayer[]): number {
  const primary = layers.filter(layer => !layer.detail);
  return (primary.length ? primary : layers).reduce((alpha, layer) => Math.max(alpha, visibleAlpha(layer.slot)), 0);
}

export function resolveNamedLimbLayers(groups: Map<string, NamedGroup>, setAlpha: (slot: Slot, alpha: number) => void) {
  const resolve = (group: NamedGroup | undefined, prefer?: string, hand = false) => {
    if (!group || group.size < 2) return;
    const active = [...group].flatMap(([variant, layers]) => {
      const alpha = branchAlpha(layers);
      return alpha && (hand || variant) ? [{ variant, layers, alpha }] : [];
    });
    if (active.length < 2) return;
    const preferred = active.find(branch => branch.variant === prefer);
    const winner = preferred ?? active.reduce((best, branch) => branch.alpha >= best.alpha ? branch : best);
    if (!hand || preferred || active.some(branch => branch.alpha < OPAQUE)) {
      for (const branch of active) for (const { slot } of branch.layers) {
        const alpha = visibleAlpha(slot);
        if (alpha) setAlpha(slot, branch === winner ? Math.min(1, alpha / winner.alpha) : 0);
      }
    }
    return winner.variant;
  };
  for (const side of ["L", "R"]) {
    const upperVariant = resolve(groups.get(`top:${side}`));
    const forearmHandoff = resolve(groups.get(`bottom:${side}`));
    resolve(groups.get(`sleeve:${side}`), upperVariant);
    resolve(groups.get(`wrist:${side}`), forearmHandoff);
    const hand = groups.get(`hand:${side}`);
    resolve(hand, forearmHandoff, true);
    const visible = [...(hand?.values() ?? [])].flat().filter(layer => !layer.detail && visibleAlpha(layer.slot)).map(layer => layer.slot);
    if (visible.length < 2 || !visible.some(slot => slot.color.a < OPAQUE)) continue;
    const winner = visible.reduce((best, slot) => slot.color.a >= best.color.a ? slot : best);
    for (const slot of visible) setAlpha(slot, slot === winner ? 1 : 0);
  }
}

export function repairOutfitRelay(outfitId: string, data: SkeletonData, skeleton: Skeleton) {
  if (outfitId !== "stand/1030120010") return;
  const lowering = data.findAnimation("arm_down_R");
  if (!lowering) return;
  const unrelated = new Set(["bag_body", "bag_string", "wara_sting3", "hand_L", "hand_L_2", "arm_top_L2", "arm_bottom_L2"]);
  const slots = new Set(skeleton.slots.filter(slot => unrelated.has(slot.data.name ?? "")).map(slot => slot.data.index));
  lowering.timelines = lowering.timelines.filter(timeline => !("slotIndex" in timeline && typeof timeline.slotIndex === "number" && slots.has(timeline.slotIndex)));
}
