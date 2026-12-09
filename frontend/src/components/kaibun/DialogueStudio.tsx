"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { BackIcon } from "@/theme/icons";
import { request, type Actor, type Background } from "./api";
import { DialogueOverlay, type OverlayTarget } from "./DialogueOverlay";
import type { BoxMode, DialogueTheme, DialogueThemesPayload, ImageFit, NameBgMode, TextAlign, TextColorMode, TextLanguage } from "./dialogueStyle";
import { portraitTransform, resolvePortrait } from "./portraitResolver";
import { Stand } from "@/components/conversations/stand/Stand";

const SAMPLE_LINES = [
  {
    label: "日常短句",
    ja: "プロデューサーさん、今日もお疲れ様ですっ！",
    zh: "制作人，今天也辛苦啦！",
  },
  {
    label: "长台词测试",
    ja: "みんなで練習した時間がちゃんと形になって、こうしてステージの上から景色を見られるのが、すごく嬉しいんです。",
    zh: "大家一起练习的时光真正化作了成果，能像这样站在舞台上眺望眼前的风景，我真的打从心底里觉得很开心。",
  },
  {
    label: "测试台词",
    ja: "ふむ……異なる世界から来た来訪者か。なかなか興味深い展開だな。",
    zh: "嗯……来自异世界的访客吗。真是有趣的展开啊。",
  },
];

function safeStoryId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const storyId = (new URLSearchParams(window.location.search).get("story") || "").trim();
    if (/^[a-f0-9]{16,64}$/.test(storyId)) return storyId;
  } catch {}
  return null;
}

function safeReturnUrl(): string {
  const sid = safeStoryId();
  return sid ? `/?story=${sid}` : "/";
}

function mergePersistedImages(snapshot: DialogueTheme, current: DialogueTheme | null): DialogueTheme {
  const next = structuredClone(snapshot);
  if (!current || current.id !== next.id) return next;
  next.box.image = current.box.image;
  next.box.imageUrl = current.box.imageUrl;
  next.nameplate.image = current.nameplate.image;
  next.nameplate.imageUrl = current.nameplate.imageUrl;
  return next;
}

function clampBoxGeometry(box: DialogueTheme["box"]): DialogueTheme["box"] {
  const width = Math.round(Math.max(10, Math.min(100, box.width)) * 10) / 10;
  const height = Math.round(Math.max(5, Math.min(65, box.height)) * 10) / 10;
  const x = Math.round(Math.max(0, Math.min(100 - width, box.x)) * 10) / 10;
  const y = Math.round(Math.max(0, Math.min(100 - height, box.y)) * 10) / 10;
  return { ...box, x, y, width, height };
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (file.size > 8 * 1024 * 1024) {
      reject(new Error("图片需小于 8MB"));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const value = typeof reader.result === "string" ? reader.result : "";
      if (!value) reject(new Error("读取图片失败"));
      else resolve(value);
    };
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}

export function DialogueStudio() {
  const [catalog, setCatalog] = useState<DialogueThemesPayload | null>(null);
  const [actors, setActors] = useState<Actor[]>([]);
  const [backgrounds, setBackgrounds] = useState<Background[]>([]);
  const [selectedId, setSelectedId] = useState<string>("default-kaibun");
  const [draft, setDraft] = useState<DialogueTheme | null>(null);
  const [past, setPast] = useState<DialogueTheme[]>([]);
  const [future, setFuture] = useState<DialogueTheme[]>([]);
  const [selectedTarget, setSelectedTarget] = useState<OverlayTarget>("box");
  const [panelTab, setPanelTab] = useState<"box" | "nameplate" | "text">("box");
  const [sampleIdx, setSampleIdx] = useState(0);
  const [previewActorId, setPreviewActorId] = useState<string>("mano");
  const [previewBgId, setPreviewBgId] = useState<string>("");
  const [returnTo, setReturnTo] = useState<string>("/");
  const [sourceStoryId, setSourceStoryId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const draftRef = useRef<DialogueTheme | null>(null);
  draftRef.current = draft;
  const draftRevRef = useRef(0);

  useEffect(() => {
    setReturnTo(safeReturnUrl());
    setSourceStoryId(safeStoryId());
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      request<DialogueThemesPayload>("dialogue-themes"),
      request<Actor[]>("characters"),
      request<Background[]>("backgrounds").catch(() => [] as Background[]),
    ])
      .then(([themesRes, actorsRes, bgRes]) => {
        if (!active) return;
        setCatalog(themesRes);
        setActors(actorsRes.filter((a) => !a.archived));
        setBackgrounds(bgRes.filter((b) => b.url));
        const initId = themesRes.default_theme_id || "default-kaibun";
        setSelectedId(initId);
        const found = themesRes.themes.find((t) => t.id === initId) || themesRes.themes[0];
        if (found) setDraft(structuredClone(found));
        if (actorsRes.length && !actorsRes.some((a) => a.id === "mano")) {
          setPreviewActorId(actorsRes[0].id);
        }
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : "加载字幕样式失败");
      });
    return () => {
      active = false;
    };
  }, []);

  const previewActor = useMemo(() => actors.find((a) => a.id === previewActorId) ?? actors[0] ?? null, [actors, previewActorId]);
  const previewBg = useMemo(() => backgrounds.find((b) => b.id === previewBgId) ?? null, [backgrounds, previewBgId]);
  const sample = SAMPLE_LINES[sampleIdx] ?? SAMPLE_LINES[0];
  const chinesePreview = draft?.id === "shiny-colors";
  const previewSpeakerName = (chinesePreview ? previewActor?.name_zh : undefined)
    || previewActor?.name || (chinesePreview ? "樱木真乃" : "櫻木真乃");
  const isBuiltin = Boolean(draft?.builtin);

  function selectTheme(id: string, sourceCatalog = catalog) {
    setSelectedId(id);
    setPast([]);
    setFuture([]);
    setError("");
    setNotice("");
    const found = sourceCatalog?.themes.find((t) => t.id === id);
    if (found) setDraft(structuredClone(found));
  }

  const pushHistory = useCallback((snapshot?: DialogueTheme | null) => {
    const cur = snapshot ?? draftRef.current;
    if (!cur || cur.builtin) return;
    setPast((prev) => [...prev.slice(-59), structuredClone(cur)]);
    setFuture([]);
  }, []);

  const undo = useCallback(() => {
    setPast((prev) => {
      if (!prev.length) return prev;
      const previous = prev[prev.length - 1];
      const current = draftRef.current;
      if (current) setFuture((f) => [structuredClone(current), ...f.slice(0, 59)]);
      draftRevRef.current += 1;
      setDraft(mergePersistedImages(previous, current));
      return prev.slice(0, -1);
    });
  }, []);

  const redo = useCallback(() => {
    setFuture((prev) => {
      if (!prev.length) return prev;
      const next = prev[0];
      const current = draftRef.current;
      if (current) setPast((p) => [...p.slice(-59), structuredClone(current)]);
      draftRevRef.current += 1;
      setDraft(mergePersistedImages(next, current));
      return prev.slice(1);
    });
  }, []);

  async function cloneCurrent(customName?: string) {
    if (!draft) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await request<{ theme: DialogueTheme; catalog: DialogueThemesPayload }>("dialogue-themes", {
        clone_from: draft.id,
        name: customName || `${draft.name.replace(/（默认）$/, "")}·自定义`,
        enabled: draft.enabled,
        box: draft.box,
        nameplate: draft.nameplate,
        text: draft.text,
      });
      setCatalog(res.catalog);
      setSelectedId(res.theme.id);
      setPast([]);
      setFuture([]);
      setDraft(structuredClone(res.theme));
      setNotice("已复制为新样式，现在可以自由修改参数或上传图片。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "新建失败");
    } finally {
      setBusy(false);
    }
  }

  const saveDraft = useCallback(async (): Promise<boolean> => {
    const current = draftRef.current;
    if (!current || current.builtin) return true;
    const sentId = current.id;
    const sentRev = draftRevRef.current;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await request<{ theme: DialogueTheme; catalog: DialogueThemesPayload }>("dialogue-themes", current);
      setCatalog(res.catalog);
      setDraft((prev) => {
        if (!prev || prev.id !== sentId) return prev;
        if (draftRevRef.current !== sentRev) return prev;
        return structuredClone(res.theme);
      });
      setNotice("样式已保存，导出视频和静态预览将立即生效。");
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  async function ensureSavedBeforeAction(id: string): Promise<boolean> {
    const current = draftRef.current;
    if (!current || current.builtin || current.id !== id) return true;
    const persisted = catalog?.themes.find((t) => t.id === id);
    if (persisted && JSON.stringify(persisted) === JSON.stringify(current)) return true;
    return saveDraft();
  }

  async function setAsDefault(id: string) {
    if (!(await ensureSavedBeforeAction(id))) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await request<{ default_theme_id: string; catalog: DialogueThemesPayload }>("dialogue-themes/default", { theme_id: id });
      setCatalog(res.catalog);
      setNotice("已保存并设为全局默认导出字幕样式（未单独指定样式的作品将自动使用该样式）。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "设置默认失败");
    } finally {
      setBusy(false);
    }
  }

  async function applyToCurrentStory(id: string) {
    if (!sourceStoryId) return;
    if (!(await ensureSavedBeforeAction(id))) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await request(`stories/${sourceStoryId}/dialogue-theme`, { theme_id: id });
      setNotice("已保存并应用到当前故事，返回后可直接预览或导出视频。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "应用到当前故事失败");
    } finally {
      setBusy(false);
    }
  }

  async function deleteCurrent() {
    if (!draft || draft.builtin) return;
    if (!window.confirm(`确认删除自定义字幕样式“${draft.name}”吗？`)) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await request<{ result: { default_theme_id: string }; catalog: DialogueThemesPayload }>(`dialogue-themes/${draft.id}/delete`, {});
      setCatalog(res.catalog);
      selectTheme(res.result.default_theme_id, res.catalog);
      setNotice("已删除该自定义样式。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败");
    } finally {
      setBusy(false);
    }
  }

  async function uploadImage(kind: "box" | "nameplate", file?: File) {
    if (!file || !draft || draft.builtin) return;
    const targetId = draft.id;
    setUploading(kind);
    setError("");
    setNotice("");
    try {
      const image = await readFileAsBase64(file);
      const res = await request<{ theme: DialogueTheme; catalog: DialogueThemesPayload }>(`dialogue-themes/${targetId}/image`, { kind, image, clear: false });
      setCatalog(res.catalog);
      setDraft((prev) => {
        if (!prev || prev.id !== targetId) return prev;
        return {
          ...prev,
          box: kind === "box"
            ? { ...prev.box, mode: res.theme.box.mode, image: res.theme.box.image, imageUrl: res.theme.box.imageUrl }
            : prev.box,
          nameplate: kind === "nameplate"
            ? { ...prev.nameplate, show: res.theme.nameplate.show, bgMode: res.theme.nameplate.bgMode, image: res.theme.nameplate.image, imageUrl: res.theme.nameplate.imageUrl }
            : prev.nameplate,
        };
      });
      setNotice(kind === "box" ? "已上传对话框底图，可在画布中直接拖拽位置和大小。" : "已上传人名栏底图。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "图片上传失败");
    } finally {
      setUploading(null);
    }
  }

  async function clearImage(kind: "box" | "nameplate") {
    if (!draft || draft.builtin) return;
    const targetId = draft.id;
    setUploading(kind);
    setError("");
    setNotice("");
    try {
      const res = await request<{ theme: DialogueTheme; catalog: DialogueThemesPayload }>(`dialogue-themes/${targetId}/image`, { kind, clear: true });
      setCatalog(res.catalog);
      setDraft((prev) => {
        if (!prev || prev.id !== targetId) return prev;
        return {
          ...prev,
          box: kind === "box"
            ? { ...prev.box, mode: res.theme.box.mode, image: res.theme.box.image, imageUrl: res.theme.box.imageUrl }
            : prev.box,
          nameplate: kind === "nameplate"
            ? { ...prev.nameplate, bgMode: res.theme.nameplate.bgMode, image: res.theme.nameplate.image, imageUrl: res.theme.nameplate.imageUrl }
            : prev.nameplate,
        };
      });
      setNotice("已清除图片。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "清除失败");
    } finally {
      setUploading(null);
    }
  }

  function patchBox(patch: Partial<DialogueTheme["box"]>, recordHistory = true) {
    if (recordHistory) pushHistory();
    draftRevRef.current += 1;
    setDraft((prev) => (prev ? { ...prev, box: clampBoxGeometry({ ...prev.box, ...patch }) } : prev));
  }

  function patchNameplate(patch: Partial<DialogueTheme["nameplate"]>, recordHistory = true) {
    if (recordHistory) pushHistory();
    draftRevRef.current += 1;
    setDraft((prev) => (prev ? { ...prev, nameplate: { ...prev.nameplate, ...patch } } : prev));
  }

  function patchText(patch: Partial<DialogueTheme["text"]>, recordHistory = true) {
    if (recordHistory) pushHistory();
    draftRevRef.current += 1;
    setDraft((prev) => {
      if (!prev) return prev;
      const nextText = { ...prev.text, ...patch };
      if (nextText.minFontSize > nextText.fontSize) nextText.minFontSize = nextText.fontSize;
      return { ...prev, text: nextText };
    });
  }

  // Keyboard shortcuts: Ctrl+Z undo, Ctrl+Y / Ctrl+Shift+Z redo, Ctrl+S save, Arrow keys nudge selected target.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const cur = draftRef.current;
      if (!cur || cur.builtin) return;
      const target = event.target as HTMLElement | null;
      const inInput = Boolean(target?.closest("input,textarea,select,[contenteditable=true]"));
      const mod = event.ctrlKey || event.metaKey;

      if (mod && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void saveDraft();
        return;
      }
      if (inInput) return;

      if (mod && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && event.key.toLowerCase() === "y") {
        event.preventDefault();
        redo();
        return;
      }
      if (["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(event.key)) {
        event.preventDefault();
        const mult = event.shiftKey ? 5 : 1;
        const dx = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
        const dy = event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
        pushHistory(cur);
        draftRevRef.current += 1;
        setDraft((prev) => {
          if (!prev || prev.builtin) return prev;
          if (selectedTarget === "box") {
            const step = 0.5 * mult;
            return { ...prev, box: clampBoxGeometry({ ...prev.box, x: prev.box.x + dx * step, y: prev.box.y + dy * step }) };
          }
          if (selectedTarget === "nameplate") {
            const step = 0.5 * mult;
            return {
              ...prev,
              nameplate: {
                ...prev.nameplate,
                x: Math.round(Math.max(0, Math.min(92, prev.nameplate.x + dx * step)) * 10) / 10,
                y: Math.round(Math.max(0, Math.min(92, prev.nameplate.y + dy * step)) * 10) / 10,
              },
            };
          }
          // Nudge text padding inside box
          const stepPx = 4 * mult;
          const bw = Math.max(120, (prev.box.width / 100) * 1920);
          const bh = Math.max(54, (prev.box.height / 100) * 1080);
          const innerW = Math.max(120, bw - prev.box.paddingLeft - prev.box.paddingRight);
          const innerH = Math.max(44, bh - prev.box.paddingTop - prev.box.paddingBottom);
          const nextLeft = Math.round(Math.max(0, Math.min(bw - innerW, prev.box.paddingLeft + dx * stepPx)));
          const nextTop = Math.round(Math.max(0, Math.min(bh - innerH, prev.box.paddingTop + dy * stepPx)));
          return {
            ...prev,
            box: {
              ...prev.box,
              paddingLeft: nextLeft,
              paddingRight: Math.max(0, Math.round(bw - innerW - nextLeft)),
              paddingTop: nextTop,
              paddingBottom: Math.max(0, Math.round(bh - innerH - nextTop)),
            },
          };
        });
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [selectedTarget, pushHistory, undo, redo, saveDraft]);

  const staticPortrait = previewActor && !previewActor.stand ? resolvePortrait(previewActor.portraits, "happy") : null;

  return (
    <div className="flex min-h-dvh flex-col bg-background text-foreground">
      <header className="flex min-h-16 flex-wrap items-center justify-between gap-3 border-b px-4 md:px-6">
        <div className="flex items-center gap-3">
          <a href={returnTo} className="flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
            <BackIcon className="size-4" /> 返回怪文书
          </a>
          <span className="text-muted-foreground">/</span>
          <h1 className="text-base font-semibold">字幕框样式</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {draft && (
            <>
              {!isBuiltin && (
                <>
                  <Button variant="ghost" size="sm" disabled={!past.length || busy} onClick={undo} title="撤销 (Ctrl+Z)">
                    撤销
                  </Button>
                  <Button variant="ghost" size="sm" disabled={!future.length || busy} onClick={redo} title="重做 (Ctrl+Y)">
                    重做
                  </Button>
                </>
              )}
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void cloneCurrent()}>
                复制为新样式
              </Button>
              {!isBuiltin && (
                <Button size="sm" disabled={busy} onClick={() => void saveDraft()} title="保存样式 (Ctrl+S)">
                  保存样式
                </Button>
              )}
              {sourceStoryId && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void applyToCurrentStory(draft.id)}
                >
                  应用到当前故事
                </Button>
              )}
              <Button
                variant="secondary"
                size="sm"
                disabled={busy || catalog?.default_theme_id === draft.id}
                onClick={() => void setAsDefault(draft.id)}
              >
                {catalog?.default_theme_id === draft.id ? "当前全局默认" : "设为全局默认"}
              </Button>
            </>
          )}
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Left sidebar: theme list */}
        <aside className="flex w-full shrink-0 flex-col gap-3 border-b p-4 lg:w-64 lg:border-r lg:border-b-0">
          <p className="text-xs font-medium text-muted-foreground">样式列表</p>
          <div className="flex flex-col gap-1">
            {(catalog?.themes ?? []).map((item) => {
              const active = item.id === selectedId;
              const isDef = catalog?.default_theme_id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectTheme(item.id)}
                  className={cn(
                    "flex items-center justify-between rounded-lg px-3 py-2 text-left text-sm transition-colors",
                    active ? "bg-muted font-medium" : "hover:bg-muted/60",
                  )}
                >
                  <span className="truncate">{item.name}</span>
                  <span className="ml-2 shrink-0 text-[10px] text-muted-foreground">
                    {isDef ? "默认" : item.locked ? "锁定" : item.builtin ? "内置" : "自建"}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
            内置模板已锁定，点击「复制为新样式」即可自由导入底图、调整位置尺寸与字体。
          </p>
        </aside>

        {/* Center: 16:9 WYSIWYG Preview Canvas */}
        <main className="flex min-w-0 flex-1 flex-col gap-4 p-4 md:p-6">
          {error && <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</div>}
          {notice && <div role="status" className="rounded-lg border bg-muted/60 px-3 py-2 text-sm">{notice}</div>}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-1.5">
                预览人物
                <select className="rounded border bg-background px-2 py-1" value={previewActorId} onChange={(e) => setPreviewActorId(e.target.value)}>
                  {actors.map((a) => (
                    <option key={a.id} value={a.id}>{a.name}</option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-1.5">
                预览背景
                <select className="rounded border bg-background px-2 py-1" value={previewBgId} onChange={(e) => setPreviewBgId(e.target.value)}>
                  <option value="">中性深色背景</option>
                  {backgrounds.slice(0, 40).map((b) => (
                    <option key={b.id} value={b.id}>{b.label}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="flex items-center gap-1">
              {SAMPLE_LINES.map((s, idx) => (
                <Button key={s.label} type="button" size="sm" variant={sampleIdx === idx ? "secondary" : "ghost"} className="h-7 px-2 text-xs" onClick={() => setSampleIdx(idx)}>
                  {s.label}
                </Button>
              ))}
            </div>
          </div>

          {/* 16:9 Preview Stage matching 1920x1080 export aspect ratio */}
          <div className="relative aspect-video w-full overflow-hidden rounded-xl border bg-[#242731] shadow-sm">
            {previewBg?.url && (
              <img src={previewBg.url} alt="" className="pointer-events-none absolute inset-0 size-full object-cover" />
            )}
            <div className="pointer-events-none absolute inset-0 flex items-end justify-center overflow-hidden">
              {previewActor?.stand ? (
                <div className="h-full w-1/2 translate-y-[2%]">
                  <Stand
                    outfits={[previewActor.stand]}
                    framing="waist"
                    isPaused={false}
                    entrance="fade"
                    direction={{ mood: "happy", bodyVariant: 0, speaking: false, looking: true, nod: null }}
                    isReducedMotion={false}
                    maxPixelRatio={1.5}
                  />
                </div>
              ) : staticPortrait ? (
                <img
                  src={staticPortrait}
                  alt={previewActor?.name || ""}
                  style={{ transform: portraitTransform(previewActor?.portrait_style) }}
                  className="max-h-[94%] max-w-[46%] origin-bottom object-contain"
                />
              ) : (
                <div className="m-auto text-lg text-white/60">{previewActor?.name || "角色预览"}</div>
              )}
            </div>

            {draft && (
              <DialogueOverlay
                theme={draft}
                speakerName={previewSpeakerName}
                speakerColor={previewActor?.color || "#ffbad6"}
                zh={sample.zh}
                ja={sample.ja}
                interactive={!isBuiltin}
                selectedTarget={selectedTarget}
                onSelectTarget={(target) => {
                  setSelectedTarget(target);
                  setPanelTab(target);
                }}
                onDragStart={() => pushHistory()}
                onChangeBoxRect={(rect) => patchBox(rect, false)}
                onDragNameplate={(x, y) => patchNameplate({ x, y }, false)}
                onResizeNameplateFont={(fontSize) => patchNameplate({ fontSize }, false)}
                onChangeBoxPadding={(pad) => patchBox(pad, false)}
                onResizeTextFont={(fontSize) => patchText({ fontSize }, false)}
                onChangeTextAlign={(align) => patchText({ align }, false)}
              />
            )}
          </div>

          <p className="text-xs text-muted-foreground">
            {isBuiltin
              ? draft?.id === "default-kaibun"
                ? "内置「怪文书经典」会根据台词行数自动伸缩字幕框高度；点击「复制为新样式」后将转为固定尺寸画布框，可自由拖拽与缩放。"
                : "当前模板已锁定，点击「复制为新样式」即可自由编辑。"
              : "点击蓝框或黄框可拖拽移动并四边四角缩放，顶部浮条可调字号与对齐；支持方向键微调、Ctrl+Z 撤销、Ctrl+Y 重做、Ctrl+S 保存。"}
          </p>
        </main>

        {/* Right inspector */}
        {draft && (
          <aside className="flex w-full shrink-0 flex-col gap-4 border-t p-4 lg:w-96 lg:overflow-y-auto lg:border-t-0 lg:border-l">
            {isBuiltin && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-xs">
                <span>当前模板已锁定</span>
                <div className="flex items-center gap-1.5">
                  {draft.id === "shiny-colors" && catalog?.shiny_assets_ready === false && (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={async () => {
                        setBusy(true);
                        setError("");
                        try {
                          const res = await request<{ catalog: DialogueThemesPayload }>("dialogue-themes/shiny-colors/sync", {});
                          setCatalog(res.catalog);
                          const refreshed = res.catalog.themes.find((t) => t.id === "shiny-colors");
                          if (refreshed) setDraft(structuredClone(refreshed));
                          setNotice("已同步 ShinyColorsDB 官方对话框素材与字体。");
                        } catch (e) {
                          setError(e instanceof Error ? e.message : "同步素材失败");
                        } finally {
                          setBusy(false);
                        }
                      }}
                    >
                      同步官方素材
                    </Button>
                  )}
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void cloneCurrent()}>复制后编辑</Button>
                </div>
              </div>
            )}

            <div className="flex items-center gap-2">
              <Input
                aria-label="样式名称"
                disabled={isBuiltin}
                value={draft.name}
                onChange={(e) => {
                  draftRevRef.current += 1;
                  setDraft((prev) => (prev ? { ...prev, name: e.target.value } : prev));
                }}
              />
              {!isBuiltin && (
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => void deleteCurrent()}>删除</Button>
              )}
            </div>

            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                disabled={isBuiltin}
                checked={draft.enabled}
                onChange={(e) => {
                  draftRevRef.current += 1;
                  setDraft((prev) => (prev ? { ...prev, enabled: e.target.checked } : prev));
                }}
              />
              显示字幕与对话框
            </label>

            <div className="flex gap-1 border-b pb-2">
              {([
                ["box", "对话框"],
                ["nameplate", "人名栏"],
                ["text", "字体与排版"],
              ] as const).map(([key, label]) => (
                <Button
                  key={key}
                  type="button"
                  size="sm"
                  variant={panelTab === key ? "secondary" : "ghost"}
                  onClick={() => {
                    setPanelTab(key);
                    setSelectedTarget(key);
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>

            <fieldset disabled={isBuiltin || !draft.enabled} className="flex flex-col gap-3 text-xs disabled:opacity-55">
              {panelTab === "box" && (
                <>
                  <label className="flex flex-col gap-1">
                    对话框样式
                    <select
                      className="rounded border bg-background px-2 py-1.5"
                      value={draft.box.mode}
                      onChange={(e) => {
                        const mode = e.target.value as BoxMode;
                        patchBox(mode === "image" ? { mode, borderWidth: 0, borderRadius: 0 } : { mode });
                      }}
                    >
                      <option value="character_color">随角色印象色</option>
                      <option value="color">纯色背景</option>
                      <option value="image">自定义底图</option>
                      <option value="none">无框</option>
                    </select>
                  </label>

                  {draft.box.mode === "image" && (
                    <div className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-2.5">
                      <div className="flex items-center justify-between">
                        <span className="font-medium">对话框底图（PNG / WebP）</span>
                        {draft.box.imageUrl && (
                          <button type="button" className="text-muted-foreground hover:text-destructive" onClick={() => void clearImage("box")}>清除</button>
                        )}
                      </div>
                      <label className="inline-flex cursor-pointer items-center justify-center rounded border bg-background px-3 py-1.5 hover:bg-muted">
                        {uploading === "box" ? "上传中..." : draft.box.imageUrl ? "更换底图" : "上传底图"}
                        <input
                          type="file"
                          aria-label="上传对话框底图"
                          accept="image/png,image/webp,image/jpeg"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            e.target.value = "";
                            void uploadImage("box", f);
                          }}
                        />
                      </label>
                      <label className="flex items-center justify-between gap-2">
                        填充方式
                        <select className="rounded border bg-background px-2 py-1" value={draft.box.imageFit} onChange={(e) => patchBox({ imageFit: e.target.value as ImageFit })}>
                          <option value="fill">拉伸铺满</option>
                          <option value="contain">保持比例</option>
                          <option value="cover">裁切铺满</option>
                        </select>
                      </label>
                    </div>
                  )}

                  {draft.box.mode === "color" && (
                    <label className="flex items-center justify-between gap-2">
                      背景颜色
                      <input type="color" value={draft.box.color} onChange={(e) => patchBox({ color: e.target.value })} className="h-7 w-12 cursor-pointer rounded border" />
                    </label>
                  )}

                  {draft.box.mode !== "none" && (
                    <>
                      <label className="flex items-center justify-between gap-2">
                        <span>不透明度：{Math.round(draft.box.opacity * 100)}%</span>
                        <input type="range" min={0} max={1} step={0.02} value={draft.box.opacity} onChange={(e) => patchBox({ opacity: Number(e.target.value) })} className="w-40" />
                      </label>
                      <div className="grid grid-cols-2 gap-2">
                        <label className="flex flex-col gap-1">圆角 ({draft.box.borderRadius}px)<input type="range" min={0} max={60} value={draft.box.borderRadius} onChange={(e) => patchBox({ borderRadius: Number(e.target.value) })} /></label>
                        <label className="flex flex-col gap-1">边框宽度 ({draft.box.borderWidth}px)<input type="range" min={0} max={10} value={draft.box.borderWidth} onChange={(e) => patchBox({ borderWidth: Number(e.target.value) })} /></label>
                      </div>
                      {draft.box.borderWidth > 0 && (
                        <label className="flex items-center justify-between">边框颜色<input type="color" value={draft.box.borderColor} onChange={(e) => patchBox({ borderColor: e.target.value })} className="h-7 w-12 rounded border" /></label>
                      )}
                    </>
                  )}

                  <div className="grid grid-cols-2 gap-2 border-t pt-2">
                    <label className="flex flex-col gap-1">水平位置 X ({draft.box.x}%)<input type="range" min={0} max={80} step={0.5} value={draft.box.x} onChange={(e) => patchBox({ x: Number(e.target.value) })} /></label>
                    <label className="flex flex-col gap-1">垂直位置 Y ({draft.box.y}%)<input type="range" min={0} max={90} step={0.5} value={draft.box.y} onChange={(e) => patchBox({ y: Number(e.target.value) })} /></label>
                    <label className="flex flex-col gap-1">宽度 ({draft.box.width}%)<input type="range" min={15} max={100} step={0.5} value={draft.box.width} onChange={(e) => patchBox({ width: Number(e.target.value) })} /></label>
                    <label className="flex flex-col gap-1">高度 ({draft.box.height}%)<input type="range" min={6} max={60} step={0.5} value={draft.box.height} onChange={(e) => patchBox({ height: Number(e.target.value) })} /></label>
                  </div>

                  <div className="grid grid-cols-2 gap-2 border-t pt-2">
                    <label className="flex flex-col gap-1">文字上边距 ({draft.box.paddingTop}px)<input type="range" min={0} max={240} value={draft.box.paddingTop} onChange={(e) => patchBox({ paddingTop: Number(e.target.value) })} /></label>
                    <label className="flex flex-col gap-1">文字下边距 ({draft.box.paddingBottom}px)<input type="range" min={0} max={240} value={draft.box.paddingBottom} onChange={(e) => patchBox({ paddingBottom: Number(e.target.value) })} /></label>
                    <label className="flex flex-col gap-1">文字左边距 ({draft.box.paddingLeft}px)<input type="range" min={0} max={360} value={draft.box.paddingLeft} onChange={(e) => patchBox({ paddingLeft: Number(e.target.value) })} /></label>
                    <label className="flex flex-col gap-1">文字右边距 ({draft.box.paddingRight}px)<input type="range" min={0} max={360} value={draft.box.paddingRight} onChange={(e) => patchBox({ paddingRight: Number(e.target.value) })} /></label>
                  </div>
                </>
              )}

              {panelTab === "nameplate" && (
                <>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={draft.nameplate.show} onChange={(e) => patchNameplate({ show: e.target.checked })} />
                    显示人名栏
                  </label>
                  {draft.nameplate.show && (
                    <>
                      <label className="flex flex-col gap-1">
                        底色样式
                        <select className="rounded border bg-background px-2 py-1.5" value={draft.nameplate.bgMode} onChange={(e) => patchNameplate({ bgMode: e.target.value as NameBgMode })}>
                          <option value="character_color">随角色印象色</option>
                          <option value="color">纯色</option>
                          <option value="image">自定义底图</option>
                          <option value="none">无底色</option>
                        </select>
                      </label>
                      {draft.nameplate.bgMode === "image" && (
                        <div className="flex items-center gap-2">
                          <label className="cursor-pointer rounded border bg-background px-3 py-1.5 hover:bg-muted">
                            {uploading === "nameplate" ? "上传中..." : "上传名牌底图"}
                            <input type="file" accept="image/png,image/webp,image/jpeg" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void uploadImage("nameplate", f); }} />
                          </label>
                          {draft.nameplate.imageUrl && <button type="button" className="text-muted-foreground hover:text-destructive" onClick={() => void clearImage("nameplate")}>清除</button>}
                        </div>
                      )}
                      {draft.nameplate.bgMode === "color" && (
                        <label className="flex items-center justify-between">底色<input type="color" value={draft.nameplate.bgColor} onChange={(e) => patchNameplate({ bgColor: e.target.value })} className="h-7 w-12 rounded border" /></label>
                      )}
                      <div className="grid grid-cols-2 gap-2">
                        <label className="flex flex-col gap-1">水平 X ({draft.nameplate.x}%)<input type="range" min={0} max={85} step={0.5} value={draft.nameplate.x} onChange={(e) => patchNameplate({ x: Number(e.target.value) })} /></label>
                        <label className="flex flex-col gap-1">垂直 Y ({draft.nameplate.y}%)<input type="range" min={0} max={90} step={0.5} value={draft.nameplate.y} onChange={(e) => patchNameplate({ y: Number(e.target.value) })} /></label>
                        <label className="flex flex-col gap-1">字号 ({draft.nameplate.fontSize}px)<input type="range" min={16} max={64} value={draft.nameplate.fontSize} onChange={(e) => patchNameplate({ fontSize: Number(e.target.value) })} /></label>
                        <label className="flex flex-col gap-1">不透明度 ({Math.round(draft.nameplate.bgOpacity * 100)}%)<input type="range" min={0} max={1} step={0.02} value={draft.nameplate.bgOpacity} onChange={(e) => patchNameplate({ bgOpacity: Number(e.target.value) })} /></label>
                      </div>
                      <label className="flex items-center justify-between">人名文字颜色<input type="color" value={draft.nameplate.textColor} onChange={(e) => patchNameplate({ textColor: e.target.value })} className="h-7 w-12 rounded border" /></label>
                    </>
                  )}
                </>
              )}

              {panelTab === "text" && (
                <>
                  <label className="flex flex-col gap-1">
                    显示语言
                    <select className="rounded border bg-background px-2 py-1.5" value={draft.text.language} onChange={(e) => patchText({ language: e.target.value as TextLanguage })}>
                      <option value="zh">仅中文字幕</option>
                      <option value="ja">仅日语原文</option>
                      <option value="both">中日双语上下显示</option>
                    </select>
                  </label>
                  <label className="flex flex-col gap-1">
                    字体样式
                    <select className="rounded border bg-background px-2 py-1.5" value={draft.text.fontFamily} onChange={(e) => patchText({ fontFamily: e.target.value })}>
                      {(catalog?.fonts ?? []).map((f) => (
                        <option key={f.id} value={f.family}>{f.label}</option>
                      ))}
                    </select>
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1">基准字号 ({draft.text.fontSize}px)<input type="range" min={18} max={76} value={draft.text.fontSize} onChange={(e) => patchText({ fontSize: Number(e.target.value) })} /></label>
                    <label className="flex flex-col gap-1">长句最小字号 ({draft.text.minFontSize}px)<input type="range" min={12} max={draft.text.fontSize} value={draft.text.minFontSize} onChange={(e) => patchText({ minFontSize: Number(e.target.value) })} /></label>
                    <label className="flex flex-col gap-1">行高 ({draft.text.lineHeight})<input type="range" min={1.05} max={2.0} step={0.05} value={draft.text.lineHeight} onChange={(e) => patchText({ lineHeight: Number(e.target.value) })} /></label>
                    <label className="flex flex-col gap-1">
                      对齐方式
                      <select className="rounded border bg-background px-2 py-1" value={draft.text.align} onChange={(e) => patchText({ align: e.target.value as TextAlign })}>
                        <option value="left">左对齐</option>
                        <option value="center">居中</option>
                        <option value="right">右对齐</option>
                      </select>
                    </label>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1">
                      文字颜色模式
                      <select className="rounded border bg-background px-2 py-1" value={draft.text.colorMode} onChange={(e) => patchText({ colorMode: e.target.value as TextColorMode })}>
                        <option value="fixed">固定颜色</option>
                        <option value="character_color">随角色印象色</option>
                      </select>
                    </label>
                    {draft.text.colorMode === "fixed" && (
                      <label className="flex flex-col gap-1">文字颜色<input type="color" value={draft.text.color} onChange={(e) => patchText({ color: e.target.value })} className="h-7 w-full rounded border" /></label>
                    )}
                  </div>
                  {draft.text.language === "both" && (
                    <label className="flex items-center justify-between">日文副行颜色<input type="color" value={draft.text.secondaryColor} onChange={(e) => patchText({ secondaryColor: e.target.value })} className="h-7 w-12 rounded border" /></label>
                  )}
                  <div className="grid grid-cols-2 gap-2">
                    <label className="flex flex-col gap-1">描边粗细 ({draft.text.strokeWidth}px)<input type="range" min={0} max={5} step={0.2} value={draft.text.strokeWidth} onChange={(e) => patchText({ strokeWidth: Number(e.target.value) })} /></label>
                    <label className="flex flex-col gap-1">描边颜色<input type="color" value={draft.text.strokeColor} onChange={(e) => patchText({ strokeColor: e.target.value })} className="h-7 w-full rounded border" /></label>
                  </div>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={draft.text.shadow} onChange={(e) => patchText({ shadow: e.target.checked })} />
                    开启文字投影
                  </label>
                </>
              )}
            </fieldset>
          </aside>
        )}
      </div>
    </div>
  );
}
