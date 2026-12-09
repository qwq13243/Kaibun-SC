"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { computeDialogueCss, resolveSubtitleLines, type DialogueTheme, type TextAlign } from "./dialogueStyle";

const BASE_W = 1920;
const BASE_H = 1080;

export type OverlayTarget = "box" | "nameplate" | "text";
type ResizeDir = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

const HANDLE_CURSORS: Record<ResizeDir, string> = {
  nw: "nwse-resize",
  n: "ns-resize",
  ne: "nesw-resize",
  e: "ew-resize",
  se: "nwse-resize",
  s: "ns-resize",
  sw: "nesw-resize",
  w: "ew-resize",
};

const HANDLE_DIRS: ResizeDir[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

function handlePositionStyle(dir: ResizeDir, color: string): React.CSSProperties {
  const isCorner = dir.length === 2;
  const isHorizEdge = dir === "n" || dir === "s";
  const w = isCorner ? 18 : isHorizEdge ? 44 : 14;
  const h = isCorner ? 18 : isHorizEdge ? 14 : 44;

  const style: React.CSSProperties = {
    position: "absolute",
    width: `${w}px`,
    height: `${h}px`,
    borderRadius: isCorner ? "4px" : "999px",
    background: "#ffffff",
    border: `3px solid ${color}`,
    boxShadow: "0 2px 6px rgba(15,23,42,0.4)",
    cursor: HANDLE_CURSORS[dir],
    zIndex: 40,
    boxSizing: "border-box",
  };

  if (dir.includes("n")) style.top = `${-h / 2}px`;
  else if (dir.includes("s")) style.bottom = `${-h / 2}px`;
  else {
    style.top = "50%";
    style.marginTop = `${-h / 2}px`;
  }

  if (dir.includes("w")) style.left = `${-w / 2}px`;
  else if (dir.includes("e")) style.right = `${-w / 2}px`;
  else {
    style.left = "50%";
    style.marginLeft = `${-w / 2}px`;
  }

  return style;
}

export function DialogueOverlay({
  theme,
  speakerName,
  speakerColor,
  zh,
  ja,
  interactive = false,
  selectedTarget = "box",
  onSelectTarget,
  onDragStart,
  onChangeBoxRect,
  onDragNameplate,
  onResizeNameplateFont,
  onChangeBoxPadding,
  onResizeTextFont,
  onChangeTextAlign,
}: {
  theme: DialogueTheme;
  speakerName: string;
  speakerColor?: string;
  zh: string;
  ja: string;
  interactive?: boolean;
  selectedTarget?: OverlayTarget;
  onSelectTarget?: (target: OverlayTarget) => void;
  onDragStart?: () => void;
  onChangeBoxRect?: (rect: { x: number; y: number; width: number; height: number }) => void;
  onDragNameplate?: (x: number, y: number) => void;
  onResizeNameplateFont?: (fontSize: number) => void;
  onChangeBoxPadding?: (patch: {
    paddingTop?: number;
    paddingRight?: number;
    paddingBottom?: number;
    paddingLeft?: number;
  }) => void;
  onResizeTextFont?: (fontSize: number) => void;
  onChangeTextAlign?: (align: TextAlign) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0) setScale(rect.width / BASE_W);
    };
    update();
    const obs = new ResizeObserver(update);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  const { primary, secondary, primaryLang } = resolveSubtitleLines(theme, zh, ja);
  const css = computeDialogueCss(theme, speakerColor, primaryLang);
  const isDefaultAuto = Boolean(theme.builtin) && theme.id === "default-kaibun";

  // Estimate auto-shrunk font size (1px step, deducting border-box thickness) to fit inside box height cleanly.
  const effBorder = theme.box.mode === "none" ? 0 : theme.box.borderWidth || 0;
  const boxWpx = isDefaultAuto ? BASE_W * 0.84 : Math.max(120, (theme.box.width / 100) * BASE_W - effBorder * 2);
  const boxHpx = Math.max(44, (theme.box.height / 100) * BASE_H - effBorder * 2);
  const boxInnerH = isDefaultAuto
    ? (primary.length <= 240 ? 183 : Math.max(183, BASE_H * 0.32)) - 30
    : Math.max(36, boxHpx - theme.box.paddingTop - theme.box.paddingBottom);
  const boxInnerW = isDefaultAuto
    ? Math.max(120, BASE_W * 0.84 - 72)
    : Math.max(120, boxWpx - theme.box.paddingLeft - theme.box.paddingRight);
  const totalChars = primary.length + (secondary ? Math.ceil(secondary.length * 0.85) : 0);
  const maxFontStart = isDefaultAuto ? 48 : theme.text.fontSize;
  const minFontFloor = isDefaultAuto ? 14 : theme.text.minFontSize;
  let fittedSize = maxFontStart;
  let overflowAtMin = false;
  let fittedLineHeight = isDefaultAuto ? 1.35 : theme.text.lineHeight;
  const estimateHeight = (s: number, lh: number) => {
    const linesAtSize = (text: string, charWidth: number) => {
      const charsPerLine = Math.max(1, Math.floor(boxInnerW / charWidth));
      return text.split(/\r?\n/).reduce((total, line) => total + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
    };
    const primaryHeight = linesAtSize(primary, s * 1.02) * s * lh;
    const secondarySize = Math.max(10, Math.round(s * 0.72));
    return primaryHeight + (secondary ? linesAtSize(secondary, secondarySize * 1.02) * secondarySize * lh + 6 : 0);
  };
  for (let s = maxFontStart; s >= minFontFloor; s -= 1) {
    const neededH = estimateHeight(s, fittedLineHeight);
    if (neededH <= boxInnerH || totalChars === 0) {
      fittedSize = s;
      break;
    }
    if (s <= minFontFloor) {
      fittedSize = s;
      overflowAtMin = true;
    }
  }
  if (overflowAtMin && !interactive && !isDefaultAuto) {
    fittedLineHeight = Math.min(theme.text.lineHeight, 1.18);
    for (let s = minFontFloor - 1; s >= 10; s -= 1) {
      fittedSize = s;
      if (estimateHeight(s, fittedLineHeight) <= boxInnerH || s <= 10) break;
    }
  }

  function startMove(event: React.PointerEvent, target: OverlayTarget) {
    if (!interactive || !hostRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    onSelectTarget?.(target);
    onDragStart?.();

    const rect = hostRef.current.getBoundingClientRect();
    const curScale = Math.max(0.05, rect.width / BASE_W);
    const startX = event.clientX;
    const startY = event.clientY;
    const initBox = { ...theme.box };
    const initNp = { ...theme.nameplate };
    const bw = Math.max(120, (initBox.width / 100) * BASE_W);
    const bh = Math.max(54, (initBox.height / 100) * BASE_H);
    const initInnerW = Math.max(120, bw - initBox.paddingLeft - initBox.paddingRight);
    const initInnerH = Math.max(44, bh - initBox.paddingTop - initBox.paddingBottom);

    const onMove = (e: PointerEvent) => {
      const dxPct = ((e.clientX - startX) / Math.max(1, rect.width)) * 100;
      const dyPct = ((e.clientY - startY) / Math.max(1, rect.height)) * 100;
      const dxPx = (e.clientX - startX) / curScale;
      const dyPx = (e.clientY - startY) / curScale;

      if (target === "box" && onChangeBoxRect) {
        onChangeBoxRect({
          x: Math.round(Math.max(0, Math.min(100 - initBox.width, initBox.x + dxPct)) * 10) / 10,
          y: Math.round(Math.max(0, Math.min(100 - initBox.height, initBox.y + dyPct)) * 10) / 10,
          width: initBox.width,
          height: initBox.height,
        });
      } else if (target === "nameplate" && onDragNameplate) {
        onDragNameplate(
          Math.round(Math.max(0, Math.min(92, initNp.x + dxPct)) * 10) / 10,
          Math.round(Math.max(0, Math.min(92, initNp.y + dyPct)) * 10) / 10,
        );
      } else if (target === "text" && onChangeBoxPadding) {
        const maxLeft = Math.max(0, Math.round(bw - initInnerW));
        const maxTop = Math.max(0, Math.round(bh - initInnerH));
        const nextLeft = Math.round(Math.max(0, Math.min(maxLeft, initBox.paddingLeft + dxPx)));
        const nextRight = Math.max(0, Math.round(bw - initInnerW - nextLeft));
        const nextTop = Math.round(Math.max(0, Math.min(maxTop, initBox.paddingTop + dyPx)));
        const nextBottom = Math.max(0, Math.round(bh - initInnerH - nextTop));
        onChangeBoxPadding({
          paddingLeft: nextLeft,
          paddingRight: nextRight,
          paddingTop: nextTop,
          paddingBottom: nextBottom,
        });
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function startResize(event: React.PointerEvent, target: "box" | "text", dir: ResizeDir) {
    if (!interactive || !hostRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    onSelectTarget?.(target);
    onDragStart?.();

    const rect = hostRef.current.getBoundingClientRect();
    const curScale = Math.max(0.05, rect.width / BASE_W);
    const startX = event.clientX;
    const startY = event.clientY;
    const initBox = { ...theme.box };
    const initRight = initBox.x + initBox.width;
    const initBottom = initBox.y + initBox.height;
    const bw = Math.max(120, (initBox.width / 100) * BASE_W);
    const bh = Math.max(54, (initBox.height / 100) * BASE_H);

    const onMove = (e: PointerEvent) => {
      const dxPct = ((e.clientX - startX) / Math.max(1, rect.width)) * 100;
      const dyPct = ((e.clientY - startY) / Math.max(1, rect.height)) * 100;
      const dxPx = (e.clientX - startX) / curScale;
      const dyPx = (e.clientY - startY) / curScale;

      if (target === "box" && onChangeBoxRect) {
        let x = initBox.x;
        let y = initBox.y;
        let width = initBox.width;
        let height = initBox.height;

        if (dir.includes("w")) {
          const nextX = Math.max(0, Math.min(initRight - 10, initBox.x + dxPct));
          width = initRight - nextX;
          x = nextX;
        } else if (dir.includes("e")) {
          width = Math.max(10, Math.min(100 - initBox.x, initBox.width + dxPct));
        }

        if (dir.includes("n")) {
          const minY = Math.max(0, initBottom - 65);
          const nextY = Math.max(minY, Math.min(initBottom - 5, initBox.y + dyPct));
          height = initBottom - nextY;
          y = nextY;
        } else if (dir.includes("s")) {
          height = Math.max(5, Math.min(Math.min(65, 100 - initBox.y), initBox.height + dyPct));
        }

        onChangeBoxRect({
          x: Math.round(x * 10) / 10,
          y: Math.round(y * 10) / 10,
          width: Math.round(width * 10) / 10,
          height: Math.round(height * 10) / 10,
        });
      } else if (target === "text" && onChangeBoxPadding) {
        const patch: { paddingTop?: number; paddingRight?: number; paddingBottom?: number; paddingLeft?: number } = {};
        if (dir.includes("w")) {
          const maxLeft = Math.max(0, Math.round(bw - initBox.paddingRight - 120));
          patch.paddingLeft = Math.round(Math.max(0, Math.min(maxLeft, initBox.paddingLeft + dxPx)));
        }
        if (dir.includes("e")) {
          const maxRight = Math.max(0, Math.round(bw - initBox.paddingLeft - 120));
          patch.paddingRight = Math.round(Math.max(0, Math.min(maxRight, initBox.paddingRight - dxPx)));
        }
        if (dir.includes("n")) {
          const maxTop = Math.max(0, Math.round(bh - initBox.paddingBottom - 44));
          patch.paddingTop = Math.round(Math.max(0, Math.min(maxTop, initBox.paddingTop + dyPx)));
        }
        if (dir.includes("s")) {
          const maxBottom = Math.max(0, Math.round(bh - initBox.paddingTop - 44));
          patch.paddingBottom = Math.round(Math.max(0, Math.min(maxBottom, initBox.paddingBottom - dyPx)));
        }
        onChangeBoxPadding(patch);
      }
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function startFontScrub(event: React.PointerEvent, forNameplate: boolean) {
    if (!interactive) return;
    event.preventDefault();
    event.stopPropagation();
    onDragStart?.();
    const startX = event.clientX;
    const initSize = forNameplate ? theme.nameplate.fontSize : theme.text.fontSize;
    const onMove = (e: PointerEvent) => {
      const delta = Math.round((e.clientX - startX) / 4);
      if (forNameplate) onResizeNameplateFont?.(Math.max(14, Math.min(72, initSize + delta)));
      else onResizeTextFont?.(Math.max(16, Math.min(96, initSize + delta)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  const editingNameplateFont = selectedTarget === "nameplate";
  const activeFontSize = editingNameplateFont ? theme.nameplate.fontSize : theme.text.fontSize;
  const stepFont = (delta: number) => {
    onDragStart?.();
    if (editingNameplateFont) {
      onResizeNameplateFont?.(Math.max(14, Math.min(72, theme.nameplate.fontSize + delta)));
    } else {
      onResizeTextFont?.(Math.max(16, Math.min(96, theme.text.fontSize + delta)));
    }
  };

  // Separate outer positioning from inner clipped surface so 8-direction handles never get clipped by overflow:hidden.
  const {
    left: boxLeft,
    top: boxTop,
    width: boxWidth,
    height: boxHeight,
    filter: boxFilter,
    ...innerBoxCss
  } = css.boxStyle;

  const toolbarTop = theme.box.y < 12 ? "calc(100% + 18px)" : "-68px";

  return (
    <div ref={hostRef} data-dialogue-overlay className="pointer-events-none absolute inset-0 z-20 overflow-clip">
      {css.visible && (
        <div
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: `${BASE_W}px`,
            height: `${BASE_H}px`,
            transform: `scale(${scale})`,
            transformOrigin: "top left",
          }}
        >
          {css.showNameplate && speakerName && (
            <div
              data-dialogue-nameplate
              style={{
                ...css.nameplateStyle,
                pointerEvents: interactive ? "auto" : "none",
                cursor: interactive ? "move" : "default",
                outline: interactive
                  ? selectedTarget === "nameplate"
                    ? "3px solid #38bdf8"
                    : "2px dashed rgba(255,255,255,0.65)"
                  : undefined,
                zIndex: 35,
              }}
              onPointerDown={(e) => startMove(e, "nameplate")}
            >
              {css.nameplateImageUrl && (
                <img
                  src={css.nameplateImageUrl}
                  alt=""
                  style={{ position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "fill", opacity: theme.nameplate.bgOpacity, pointerEvents: "none", zIndex: 0 }}
                />
              )}
              <span lang={css.nameplateLang} style={{ position: "relative", zIndex: 1 }}>{speakerName}</span>
            </div>
          )}

          {/* Outer dialogue box frame (overflow: visible for 8-direction Word/PPT handles + floating top font toolbar) */}
          <div
            data-dialogue-box
            style={{
              position: "absolute",
              left: isDefaultAuto ? "8%" : boxLeft,
              top: isDefaultAuto ? "auto" : boxTop,
              bottom: isDefaultAuto ? "30px" : undefined,
              width: isDefaultAuto ? "84%" : boxWidth,
              height: isDefaultAuto ? "auto" : boxHeight,
              pointerEvents: interactive ? "auto" : "none",
              cursor: interactive ? "move" : "default",
              outline: interactive
                ? selectedTarget === "box"
                  ? "3px solid #38bdf8"
                  : "2px dashed rgba(255,255,255,0.72)"
                : undefined,
              zIndex: 20,
            }}
            onPointerDown={(e) => startMove(e, "box")}
          >
            {/* Floating Top Mini-Toolbar for Font Size & Alignment (completely clear of all 8 resize handles) */}
            {interactive && (
              <div
                data-floating-font-toolbar
                onPointerDown={(e) => e.stopPropagation()}
                style={{
                  position: "absolute",
                  top: toolbarTop,
                  left: "50%",
                  transform: "translateX(-50%)",
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  padding: "8px 16px",
                  borderRadius: "999px",
                  background: "rgba(15, 23, 42, 0.92)",
                  color: "#ffffff",
                  border: "2px solid rgba(255,255,255,0.22)",
                  boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
                  fontSize: "22px",
                  whiteSpace: "nowrap",
                  zIndex: 55,
                  userSelect: "none",
                  pointerEvents: "auto",
                }}
              >
                <span style={{ opacity: 0.78, fontSize: "20px" }}>
                  {editingNameplateFont ? "人名字号" : "正文字号"}
                </span>
                {overflowAtMin && (
                  <span
                    data-overflow-warning
                    style={{
                      padding: "2px 10px",
                      borderRadius: "999px",
                      background: "rgba(245, 158, 11, 0.25)",
                      color: "#fde68a",
                      fontSize: "18px",
                    }}
                  >
                    长台词可能超出框高
                  </span>
                )}
                <button
                  type="button"
                  data-font-decrease
                  onClick={() => stepFont(-2)}
                  style={{
                    padding: "2px 12px",
                    borderRadius: "999px",
                    background: "rgba(255,255,255,0.14)",
                    color: "#ffffff",
                    border: "none",
                    cursor: "pointer",
                    fontWeight: 700,
                    fontSize: "22px",
                  }}
                >
                  A-
                </button>
                <span
                  data-font-scrub
                  title="左右拖拽快速调节字号"
                  onPointerDown={(e) => startFontScrub(e, editingNameplateFont)}
                  style={{
                    minWidth: "74px",
                    textAlign: "center",
                    fontWeight: 700,
                    cursor: "ew-resize",
                    padding: "2px 8px",
                    borderRadius: "8px",
                    background: "rgba(250, 204, 21, 0.22)",
                    color: "#fde047",
                  }}
                >
                  {activeFontSize}px
                </span>
                <button
                  type="button"
                  data-font-increase
                  onClick={() => stepFont(2)}
                  style={{
                    padding: "2px 12px",
                    borderRadius: "999px",
                    background: "rgba(255,255,255,0.14)",
                    color: "#ffffff",
                    border: "none",
                    cursor: "pointer",
                    fontWeight: 700,
                    fontSize: "22px",
                  }}
                >
                  A+
                </button>
                {!editingNameplateFont && onChangeTextAlign && (
                  <>
                    <span style={{ width: "2px", height: "22px", background: "rgba(255,255,255,0.2)" }} />
                    {(
                      [
                        ["left", "左"],
                        ["center", "中"],
                        ["right", "右"],
                      ] as const
                    ).map(([al, label]) => (
                      <button
                        key={al}
                        type="button"
                        onClick={() => {
                          onDragStart?.();
                          onChangeTextAlign(al);
                        }}
                        style={{
                          padding: "2px 10px",
                          borderRadius: "8px",
                          background: theme.text.align === al ? "#38bdf8" : "transparent",
                          color: theme.text.align === al ? "#0f172a" : "#ffffff",
                          border: "none",
                          cursor: "pointer",
                          fontWeight: 700,
                          fontSize: "20px",
                        }}
                      >
                        {label}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}

            {/* Inner clipped visual surface */}
            <div
              style={{
                ...innerBoxCss,
                position: "relative",
                left: undefined,
                top: undefined,
                width: "100%",
                height: isDefaultAuto ? "auto" : "100%",
                padding: isDefaultAuto ? "15px 36px" : innerBoxCss.padding,
                filter: boxFilter,
              }}
            >
              {css.boxImageUrl && <img src={css.boxImageUrl} alt="" style={css.boxImageStyle} />}

              {interactive ? (
                <div
                  data-dialogue-text-region
                  title="拖拽移动文字位置"
                  onPointerDown={(e) => startMove(e, "text")}
                  style={{
                    position: "relative",
                    zIndex: 2,
                    width: "100%",
                    height: "100%",
                    display: "flex",
                    flexDirection: "column",
                    justifyContent: theme.text.align === "center" ? "center" : "flex-start",
                    cursor: "move",
                    outline:
                      selectedTarget === "text"
                        ? "3px solid #facc15"
                        : "2px dashed rgba(250,204,21,0.72)",
                    outlineOffset: "2px",
                    borderRadius: "4px",
                  }}
                >
                  {secondary && (
                    <p lang="ja" style={{ ...css.secondaryTextStyle, fontSize: `${Math.max(12, Math.round(fittedSize * 0.72))}px` }}>
                      {secondary}
                    </p>
                  )}
                  <p lang={primaryLang} style={{ ...css.primaryTextStyle, fontSize: `${fittedSize}px` }}>{primary}</p>

                  {/* 8-direction Word/PPT resize handles for Text Region (shown when text region is selected) */}
                  {selectedTarget === "text" &&
                    HANDLE_DIRS.map((dir) => (
                      <div
                        key={`text-${dir}`}
                        data-text-handle={dir}
                        title="拖拽调整文字区域大小"
                        onPointerDown={(e) => startResize(e, "text", dir)}
                        style={handlePositionStyle(dir, "#eab308")}
                      />
                    ))}
                </div>
              ) : (
                <>
                  {secondary && (
                    <p lang="ja"
                      style={{
                        ...css.secondaryTextStyle,
                        fontSize: `${Math.max(10, Math.round(fittedSize * 0.72))}px`,
                        lineHeight: String(fittedLineHeight),
                      }}
                    >
                      {secondary}
                    </p>
                  )}
                  <p lang={primaryLang} style={{ ...css.primaryTextStyle, fontSize: `${fittedSize}px`, lineHeight: String(fittedLineHeight) }}>
                    {primary}
                  </p>
                </>
              )}
            </div>

            {/* 8-direction Word/PPT resize handles for Dialogue Box (shown when box is selected) */}
            {interactive &&
              selectedTarget !== "text" &&
              HANDLE_DIRS.map((dir) => (
                <div
                  key={`box-${dir}`}
                  data-box-handle={dir}
                  title="拖拽调整对话框大小"
                  onPointerDown={(e) => startResize(e, "box", dir)}
                  style={handlePositionStyle(dir, "#38bdf8")}
                />
              ))}
          </div>
        </div>
      )}
    </div>
  );
}
