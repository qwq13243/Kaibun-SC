"use client";

import { useEffect, useMemo, useState } from "react";
import { MarkedAvatar } from "@/components/app/MarkedAvatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  request,
  type Actor,
  type BuiltinOverrideRecord,
  type CustomCharacterRecord,
  type CustomCharactersPayload,
} from "./api";
import {
  PORTRAIT_SLOTS,
  PORTRAIT_SLOT_LABELS,
  portraitTransform,
  resolvePortrait,
  type PortraitSlot,
  type PortraitStyle,
} from "./portraitResolver";

const COLOR_SWATCHES = ["#5b8fd9", "#e07a9a", "#5aa87c", "#d99b43", "#8a70c9", "#2f3e52", "#c85d53", "#4c9ea6"];
const EMOTION_SLOTS = PORTRAIT_SLOTS.filter((slot) => slot !== "default");

type Selection =
  | { kind: "new" }
  | { kind: "custom"; id: string }
  | { kind: "override"; id: string };

type FormState = {
  id: string;
  name: string;
  short_name: string;
  name_zh: string;
  name_kana: string;
  intro: string;
  sheet: string;
  color: string;
  voice_id: string;
  speakersText: string;
  portrait_style: Required<PortraitStyle>;
};

const EMPTY_FORM: FormState = {
  id: "",
  name: "",
  short_name: "",
  name_zh: "",
  name_kana: "",
  intro: "",
  sheet: "",
  color: "#5b8fd9",
  voice_id: "",
  speakersText: "",
  portrait_style: { scale: 1, offset_y: 0, flip_x: false },
};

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

function recordToForm(record: CustomCharacterRecord): FormState {
  return {
    id: record.id,
    name: record.name,
    short_name: record.short_name,
    name_zh: record.name_zh,
    name_kana: record.name_kana,
    intro: record.intro,
    sheet: record.sheet,
    color: record.color || "#5b8fd9",
    voice_id: record.voice_id,
    speakersText: (record.speakers || []).join("、"),
    portrait_style: {
      scale: record.portrait_style?.scale ?? 1,
      offset_y: record.portrait_style?.offset_y ?? 0,
      flip_x: Boolean(record.portrait_style?.flip_x),
    },
  };
}

export function CustomCharacterManager({
  open,
  actors,
  onClose,
  onCatalogUpdated,
}: {
  open: boolean;
  actors: Actor[];
  onClose: () => void;
  onCatalogUpdated: (actors: Actor[]) => void;
}) {
  const [data, setData] = useState<CustomCharactersPayload | null>(null);
  const [selection, setSelection] = useState<Selection>({ kind: "new" });
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [overrideVoice, setOverrideVoice] = useState("");
  const [overrideStyle, setOverrideStyle] = useState<Required<PortraitStyle>>({ scale: 1, offset_y: 0, flip_x: false });
  const [previewMood, setPreviewMood] = useState<PortraitSlot>("default");
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const keepNextNotice = useMemo(() => ({ current: false }), []);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setError("");
    setNotice("");
    request<CustomCharactersPayload>("custom-characters")
      .then((payload) => {
        if (!active) return;
        setData(payload);
        if (payload.characters.length) {
          setSelection((prev) => {
            if (prev.kind === "custom" && payload.characters.some((c) => c.id === prev.id)) return prev;
            if (prev.kind === "override") return prev;
            return { kind: "custom", id: payload.characters[0].id };
          });
        } else {
          setSelection((prev) => (prev.kind === "override" ? prev : { kind: "new" }));
        }
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : "加载人物配置失败");
      });
    return () => {
      active = false;
    };
  }, [open]);

  const activeCustom = useMemo<CustomCharacterRecord | null>(
    () => (selection.kind === "custom" ? data?.characters.find((c) => c.id === selection.id) ?? null : null),
    [data, selection],
  );
  const activeOverride = useMemo<BuiltinOverrideRecord | null>(
    () => (selection.kind === "override" ? data?.overrides[selection.id] ?? null : null),
    [data, selection],
  );
  const activeOverrideActor = useMemo<Actor | null>(
    () => (selection.kind === "override" ? actors.find((a) => a.id === selection.id) ?? null : null),
    [actors, selection],
  );

  useEffect(() => {
    setError("");
    if (keepNextNotice.current) {
      keepNextNotice.current = false;
    } else {
      setNotice("");
    }
    setPreviewMood("default");
    if (selection.kind === "new") {
      setForm(EMPTY_FORM);
    } else if (selection.kind === "custom" && activeCustom) {
      setForm(recordToForm(activeCustom));
    } else if (selection.kind === "override") {
      setOverrideVoice(activeOverride?.voice_id ?? "");
      setOverrideStyle(activeOverride?.portrait_style ?? { scale: 1, offset_y: 0, flip_x: false });
    }
  }, [selection, activeCustom, activeOverride]);

  if (!open) return null;

  const activePortraits: Partial<Record<PortraitSlot, string>> =
    selection.kind === "custom"
      ? activeCustom?.portraits ?? {}
      : selection.kind === "override"
        ? activeOverride?.portraits ?? {}
        : {};
  const activeAvatar =
    selection.kind === "custom"
      ? activeCustom?.avatar_url ?? null
      : selection.kind === "override"
        ? activeOverride?.avatar_url ?? activeOverrideActor?.avatar_url ?? null
        : null;
  const activeStyle = selection.kind === "override" ? overrideStyle : form.portrait_style;
  const resolvedPreviewUrl = resolvePortrait(activePortraits, previewMood === "default" ? "default" : previewMood);
  const emotionCount = EMOTION_SLOTS.filter((slot) => Boolean(activePortraits[slot])).length;
  const staffActors = actors.filter((a) => a.role_group === "staff");

  async function saveCustom() {
    if (!form.name.trim()) {
      setError("请先填写角色名称");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const speakers = form.speakersText
        .split(/[、,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await request<{ character: { id: string }; catalog: Actor[]; manager: CustomCharactersPayload }>("custom-characters", {
        id: selection.kind === "custom" ? selection.id : form.id.trim() || null,
        name: form.name.trim(),
        short_name: form.short_name.trim() || null,
        name_zh: form.name_zh.trim() || null,
        name_kana: form.name_kana.trim() || null,
        intro: form.intro.trim(),
        sheet: form.sheet.trim(),
        color: form.color.trim() || "#5b8fd9",
        voice_id: form.voice_id.trim(),
        speakers,
        portrait_style: form.portrait_style,
        creating: selection.kind === "new",
      });
      setData(res.manager);
      onCatalogUpdated(res.catalog);
      keepNextNotice.current = true;
      setSelection({ kind: "custom", id: res.character.id });
      setNotice("人物配置已保存并生效，现在可以直接上传立绘或在剧本中使用。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function saveOverride() {
    if (selection.kind !== "override") return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const res = await request<{ catalog: Actor[]; manager: CustomCharactersPayload }>(
        `custom-characters/${selection.id}/override`,
        { voice_id: overrideVoice.trim(), portrait_style: overrideStyle },
      );
      setData(res.manager);
      onCatalogUpdated(res.catalog);
      setNotice("已保存本地声线与立绘比例配置，立即生效。");
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
    } finally {
      setBusy(false);
    }
  }

  async function uploadImage(slot: PortraitSlot | "avatar", file?: File) {
    if (!file) return;
    const cid = selection.kind === "custom" ? selection.id : selection.kind === "override" ? selection.id : null;
    if (!cid) {
      setError("请先点击「保存人物」创建角色后再上传立绘。");
      return;
    }
    setUploading(slot);
    setError("");
    setNotice("");
    try {
      const image = await readFileAsBase64(file);
      const res = await request<{ catalog: Actor[]; manager: CustomCharactersPayload }>(
        `custom-characters/${cid}/portrait`,
        { slot, image, clear: false },
      );
      setData(res.manager);
      onCatalogUpdated(res.catalog);
      if (slot !== "avatar") setPreviewMood(slot);
      setNotice(slot === "avatar" ? "头像已更新。" : `已更新「${PORTRAIT_SLOT_LABELS[slot]}」。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "上传失败");
    } finally {
      setUploading(null);
    }
  }

  async function clearImage(slot: PortraitSlot | "avatar") {
    const cid = selection.kind === "custom" ? selection.id : selection.kind === "override" ? selection.id : null;
    if (!cid) return;
    setUploading(slot);
    setError("");
    setNotice("");
    try {
      const res = await request<{ catalog: Actor[]; manager: CustomCharactersPayload }>(
        `custom-characters/${cid}/portrait`,
        { slot, clear: true },
      );
      setData(res.manager);
      onCatalogUpdated(res.catalog);
      setNotice(slot === "avatar" ? "已清除头像。" : `已清除「${PORTRAIT_SLOT_LABELS[slot]}」，将自动回退到默认立绘。`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "清除失败");
    } finally {
      setUploading(null);
    }
  }

  async function removeCustom() {
    if (selection.kind !== "custom" || !activeCustom) return;
    const used = activeCustom.story_count;
    const msg = used > 0
      ? `“${activeCustom.name}”已被 ${used} 篇已有故事使用。确认停用并从可选人物中隐藏吗？（已有故事的立绘文件将保留）`
      : `确认删除自定义人物“${activeCustom.name}”及其上传的立绘吗？`;
    if (!window.confirm(msg)) return;
    setBusy(true);
    setError("");
    try {
      const res = await request<{ result: { archived: boolean }; catalog: Actor[]; manager: CustomCharactersPayload }>(
        `custom-characters/${activeCustom.id}/delete`,
        {},
      );
      setData(res.manager);
      onCatalogUpdated(res.catalog);
      if (res.result.archived) {
        keepNextNotice.current = true;
        setNotice("该人物已被旧故事引用，已归档隐藏（旧故事仍可正常显示与播放，可随时在此恢复）。");
      } else {
        keepNextNotice.current = true;
        setSelection(res.manager.characters.length ? { kind: "custom", id: res.manager.characters[0].id } : { kind: "new" });
        setNotice("已删除该自定义人物。");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败");
    } finally {
      setBusy(false);
    }
  }

  const canUpload = selection.kind === "custom" || selection.kind === "override";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-3 md:p-6" role="dialog" aria-modal="true" aria-label="人物与立绘管理">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border bg-background shadow-2xl">
        <div className="flex items-center justify-between border-b px-5 py-3.5">
          <div>
            <h2 className="text-lg font-semibold">自定义人物与立绘配置</h2>
            <p className="text-xs text-muted-foreground">数据仅保存在本机 data/custom_characters，不随 Git 更新覆盖。立绘只需传一张「默认立绘」即可使用，缺省情绪自动回退。</p>
          </div>
          <Button variant="ghost" onClick={onClose}>关闭</Button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Left sidebar */}
          <aside className="flex w-full shrink-0 flex-col gap-3 overflow-y-auto border-b p-4 md:w-64 md:border-r md:border-b-0">
            <Button variant={selection.kind === "new" ? "secondary" : "default"} onClick={() => setSelection({ kind: "new" })}>
              + 新建自定义人物
            </Button>

            <div className="flex flex-col gap-1">
              <p className="px-1 text-xs font-medium text-muted-foreground">自定义人物 ({data?.characters.length ?? 0})</p>
              {data?.characters.length ? data.characters.map((c) => {
                const count = Object.keys(c.portraits || {}).length;
                const active = selection.kind === "custom" && selection.id === c.id;
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setSelection({ kind: "custom", id: c.id })}
                    className={cn("flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors", active ? "bg-muted font-medium" : "hover:bg-muted/60")}
                  >
                    <MarkedAvatar name={c.name} src={c.avatar_url} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate">{c.name}{c.archived ? "（已归档）" : ""}</p>
                      <p className="text-xs text-muted-foreground">{count ? `立绘 ${count} 张` : "无立绘"} · {c.voice_id ? "有声线" : "静音"}</p>
                    </div>
                  </button>
                );
              }) : <p className="px-2 py-2 text-xs text-muted-foreground">还没有自建人物，点击上方按钮新建。</p>}
            </div>

            <div className="flex flex-col gap-1 border-t pt-3">
              <p className="px-1 text-xs font-medium text-muted-foreground">事务所职员 / 社长（可补立绘与声线）</p>
              {staffActors.map((actor) => {
                const active = selection.kind === "override" && selection.id === actor.id;
                const count = Object.keys(actor.portraits || {}).length;
                return (
                  <button
                    key={actor.id}
                    type="button"
                    onClick={() => setSelection({ kind: "override", id: actor.id })}
                    className={cn("flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm transition-colors", active ? "bg-muted font-medium" : "hover:bg-muted/60")}
                  >
                    <MarkedAvatar name={actor.name} src={actor.avatar_url} size="sm" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate">{actor.name}{actor.id === "amai" ? "（社长）" : ""}</p>
                      <p className="text-xs text-muted-foreground">{actor.stand ? "Spine 立绘" : count ? `静态立绘 ${count} 张` : "可上传立绘"}</p>
                    </div>
                  </button>
                );
              })}
            </div>
          </aside>

          {/* Right editor */}
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {error && <div role="alert" className="mb-4 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</div>}
            {notice && <div role="status" className="mb-4 rounded-lg border bg-muted/60 px-3 py-2 text-sm">{notice}</div>}

            {selection.kind === "override" ? (
              <div className="flex flex-col gap-5">
                <div>
                  <h3 className="text-base font-semibold">{activeOverrideActor?.name ?? selection.id} · 本地声线与静态立绘</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {selection.id === "amai"
                      ? "天井社长默认不配置声线与 Spine 立绘。你可以先直接留空走流程，也可以在这里或 .env 的 KAIBUN_PRESIDENT_VOICE_ID 填入 Fish 音色 ID，并上传社长剪影/立绘图片。"
                      : "此配置仅保存在本机，用于补充或覆盖内置角色的音色和静态立绘。"}
                  </p>
                </div>
                <label className="flex flex-col gap-1.5 text-sm">
                  Fish Audio 音色 ID（可选，留空沿用内置 / .env 配置）
                  <Input value={overrideVoice} onChange={(e) => setOverrideVoice(e.target.value)} placeholder="留空表示暂不覆盖声线" />
                </label>
                <div className="flex flex-wrap gap-2">
                  <Button disabled={busy} onClick={() => void saveOverride()}>保存配置</Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-semibold">{selection.kind === "new" ? "新建自定义人物" : `编辑人物：${activeCustom?.name}`}</h3>
                  {selection.kind === "custom" && (
                    <span className="rounded bg-muted px-2 py-0.5 font-mono text-xs text-muted-foreground">ID: {selection.id}</span>
                  )}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <label className="flex flex-col gap-1 text-sm">
                    角色名称（必填）
                    <Input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} placeholder="例如：佐藤美咲 / 同学A" maxLength={40} />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    简称（可选，用于按钮与剧本识别）
                    <Input value={form.short_name} onChange={(e) => setForm((f) => ({ ...f, short_name: e.target.value }))} placeholder="例如：美咲" maxLength={20} />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    日文平假名读音（可选，防止配音读错名字）
                    <Input value={form.name_kana} onChange={(e) => setForm((f) => ({ ...f, name_kana: e.target.value }))} placeholder="例如：さとう みさき" maxLength={60} />
                  </label>
                  {selection.kind === "new" ? (
                    <label className="flex flex-col gap-1 text-sm">
                      英文 ID（可选，留空自动生成）
                      <Input value={form.id} onChange={(e) => setForm((f) => ({ ...f, id: e.target.value.toLowerCase() }))} placeholder="例如：misaki 或 classmate_a" maxLength={32} />
                    </label>
                  ) : (
                    <label className="flex flex-col gap-1 text-sm">
                      中文译名（可选）
                      <Input value={form.name_zh} onChange={(e) => setForm((f) => ({ ...f, name_zh: e.target.value }))} placeholder="同角色名称" maxLength={40} />
                    </label>
                  )}
                  <label className="flex flex-col gap-1 text-sm">
                    Fish Audio 音色 ID（可选，留空走静音字幕）
                    <Input value={form.voice_id} onChange={(e) => setForm((f) => ({ ...f, voice_id: e.target.value }))} placeholder="填入 Fish Audio reference_id，或留空" maxLength={128} />
                  </label>
                  <label className="flex flex-col gap-1 text-sm">
                    剧本导入识别别名（顿号/逗号分隔，可选）
                    <Input value={form.speakersText} onChange={(e) => setForm((f) => ({ ...f, speakersText: e.target.value }))} placeholder="例如：美咲、同桌、佐藤" />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span>印象色：</span>
                  <input type="color" value={form.color} onChange={(e) => setForm((f) => ({ ...f, color: e.target.value }))} className="h-8 w-10 cursor-pointer rounded border bg-transparent" />
                  {COLOR_SWATCHES.map((hex) => (
                    <button key={hex} type="button" onClick={() => setForm((f) => ({ ...f, color: hex }))} style={{ backgroundColor: hex }} className={cn("size-6 rounded-full border", form.color.toLowerCase() === hex && "ring-2 ring-foreground ring-offset-2")} aria-label={`颜色 ${hex}`} />
                  ))}
                </div>

                <label className="flex flex-col gap-1 text-sm">
                  一句话简介（可选，给大纲参考）
                  <Input value={form.intro} onChange={(e) => setForm((f) => ({ ...f, intro: e.target.value }))} placeholder="例如：真乃的高中同班同学，性格爽朗爱吃甜食。" maxLength={500} />
                </label>

                <label className="flex flex-col gap-1 text-sm">
                  人设说明（可选：身份、性格、自称、称呼与口癖）
                  <Textarea rows={4} value={form.sheet} onChange={(e) => setForm((f) => ({ ...f, sheet: e.target.value }))} placeholder="例如：你是真乃的同班同学，平时叫她「真乃」，说话活泼自然，自称「あたし」……" maxLength={12000} />
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  <Button disabled={busy} onClick={() => void saveCustom()}>
                    {selection.kind === "new" ? "创建人物" : "保存资料"}
                  </Button>
                  {selection.kind === "custom" && activeCustom?.archived ? (
                    <Button variant="outline" disabled={busy} onClick={async () => {
                      setBusy(true); setError("");
                      try {
                        const res = await request<{ catalog: Actor[]; manager: CustomCharactersPayload }>(`custom-characters/${activeCustom.id}/restore`, {});
                        setData(res.manager); onCatalogUpdated(res.catalog);
                        keepNextNotice.current = true;
                        setNotice("已恢复该人物，现在可以在新故事中选择。");
                      } catch (e) { setError(e instanceof Error ? e.message : "恢复失败"); }
                      finally { setBusy(false); }
                    }}>恢复启用</Button>
                  ) : selection.kind === "custom" && (
                    <Button variant="outline" disabled={busy} onClick={() => void removeCustom()}>
                      {activeCustom?.story_count ? "归档隐藏" : "删除此人物"}
                    </Button>
                  )}
                </div>
              </div>
            )}

            {/* Portrait & preview section */}
            <div className="mt-6 border-t pt-5">
              <div className="mb-3 flex items-center justify-between">
                <div>
                  <h4 className="text-sm font-semibold">立绘与多情绪差分</h4>
                  <p className="text-xs text-muted-foreground">
                    {canUpload
                      ? "只需要上传「默认立绘」即可正常出场；下面 7 种情绪按需补充，未上传的情绪会自动回退使用默认立绘。"
                      : "请先点击上方「创建人物」，创建完成后即可立即在此上传立绘与头像。"}
                  </p>
                </div>
              </div>

              <div className={cn("grid grid-cols-1 gap-4 lg:grid-cols-12", !canUpload && "pointer-events-none opacity-50")}>
                <div className="flex flex-col gap-3 lg:col-span-7">
                  {/* Default portrait + avatar */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="flex flex-col gap-2 rounded-xl border bg-muted/25 p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium">默认立绘（兜底）</span>
                        {activePortraits.default && (
                          <Button variant="ghost" size="sm" disabled={uploading === "default"} onClick={() => void clearImage("default")}>清除</Button>
                        )}
                      </div>
                      <div className="flex h-28 items-center justify-center overflow-hidden rounded-lg border bg-background/70">
                        {activePortraits.default ? (
                          <img src={activePortraits.default} alt="默认立绘" className="max-h-full max-w-full object-contain" />
                        ) : (
                          <span className="text-xs text-muted-foreground">未上传（推荐透明 PNG）</span>
                        )}
                      </div>
                      <label className="inline-flex cursor-pointer items-center justify-center rounded-md border bg-background px-3 py-1.5 text-xs hover:bg-muted">
                        {uploading === "default" ? "上传中..." : activePortraits.default ? "更换默认立绘" : "上传默认立绘"}
                        <input type="file" accept="image/png,image/webp,image/jpeg" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void uploadImage("default", f); }} />
                      </label>
                    </div>

                    <div className="flex flex-col gap-2 rounded-xl border p-3">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium">头像（可选）</span>
                        {activeAvatar && (
                          <Button variant="ghost" size="sm" disabled={uploading === "avatar"} onClick={() => void clearImage("avatar")}>清除</Button>
                        )}
                      </div>
                      <div className="flex h-28 items-center justify-center rounded-lg border bg-background/70">
                        <MarkedAvatar name={selection.kind === "override" ? (activeOverrideActor?.name ?? selection.id) : (form.name || "角")} src={activeAvatar} size="call" />
                      </div>
                      <label className="inline-flex cursor-pointer items-center justify-center rounded-md border bg-background px-3 py-1.5 text-xs hover:bg-muted">
                        {uploading === "avatar" ? "上传中..." : activeAvatar ? "更换头像" : "上传头像"}
                        <input type="file" accept="image/png,image/webp,image/jpeg" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void uploadImage("avatar", f); }} />
                      </label>
                    </div>
                  </div>

                  {/* Optional 7 emotions */}
                  <details className="rounded-xl border p-3" open={emotionCount > 0}>
                    <summary className="cursor-pointer text-sm font-medium">
                      按情绪补充立绘差分（可选 · 已配置 {emotionCount}/7，未配置项自动回退到默认立绘）
                    </summary>
                    <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                      {EMOTION_SLOTS.map((slot) => {
                        const url = activePortraits[slot];
                        return (
                          <div key={slot} className="flex flex-col gap-1.5 rounded-lg border p-2 text-xs">
                            <div className="flex items-center justify-between">
                              <span className="font-medium">{PORTRAIT_SLOT_LABELS[slot]}</span>
                              {url ? (
                                <button type="button" className="text-muted-foreground hover:text-destructive" onClick={() => void clearImage(slot)}>删</button>
                              ) : (
                                <span className="text-[10px] text-muted-foreground">用默认</span>
                              )}
                            </div>
                            <button
                              type="button"
                              onClick={() => setPreviewMood(slot)}
                              className={cn("flex h-16 items-center justify-center overflow-hidden rounded border bg-muted/30", previewMood === slot && "ring-2 ring-foreground")}
                            >
                              {url ? (
                                <img src={url} alt={PORTRAIT_SLOT_LABELS[slot]} className="max-h-full max-w-full object-contain" />
                              ) : activePortraits.default ? (
                                <img src={activePortraits.default} alt="回退默认" className="max-h-full max-w-full object-contain opacity-35" />
                              ) : (
                                <span className="text-[10px] text-muted-foreground">空</span>
                              )}
                            </button>
                            <label className="cursor-pointer rounded border bg-background py-1 text-center hover:bg-muted">
                              {uploading === slot ? "..." : url ? "更换" : "上传"}
                              <input type="file" accept="image/png,image/webp,image/jpeg" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; void uploadImage(slot, f); }} />
                            </label>
                          </div>
                        );
                      })}
                    </div>
                  </details>
                </div>

                {/* Live stage framing preview */}
                <div className="flex flex-col gap-3 rounded-xl border p-3 lg:col-span-5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium">同框比例与回退预览</span>
                    <select
                      aria-label="预览情绪"
                      value={previewMood}
                      onChange={(e) => setPreviewMood(e.target.value as PortraitSlot)}
                      className="rounded border bg-background px-2 py-1 text-xs"
                    >
                      {PORTRAIT_SLOTS.map((slot) => (
                        <option key={slot} value={slot}>
                          {PORTRAIT_SLOT_LABELS[slot]}{slot !== "default" && !activePortraits[slot] && activePortraits.default ? "（回退默认）" : ""}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="relative flex h-56 items-end justify-center overflow-hidden rounded-lg border bg-linear-to-b from-slate-700/20 to-slate-900/30">
                    {/* Reference height guide line matching typical idol framing */}
                    <div className="pointer-events-none absolute inset-x-4 top-[14%] border-t border-dashed border-foreground/30 text-right text-[10px] text-muted-foreground">
                      常规头顶参考线
                    </div>
                    {resolvedPreviewUrl ? (
                      <img
                        src={resolvedPreviewUrl}
                        alt="预览立绘"
                        style={{ transform: portraitTransform(activeStyle) }}
                        className="max-h-[92%] max-w-[85%] origin-bottom object-contain transition-transform duration-150"
                      />
                    ) : (
                      <div className="mb-auto mt-auto flex flex-col items-center gap-2 text-xs text-muted-foreground">
                        <MarkedAvatar name={selection.kind === "override" ? (activeOverrideActor?.name ?? selection.id) : (form.name || "角")} src={activeAvatar} size="call" />
                        <span>无立绘时将显示头像与姓名</span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-col gap-2 text-xs">
                    <label className="flex items-center justify-between gap-2">
                      <span>缩放：{activeStyle.scale.toFixed(2)}x</span>
                      <input
                        type="range"
                        min={0.25}
                        max={3.5}
                        step={0.05}
                        value={activeStyle.scale}
                        onChange={(e) => {
                          const scale = Number(e.target.value);
                          if (selection.kind === "override") setOverrideStyle((s) => ({ ...s, scale }));
                          else setForm((f) => ({ ...f, portrait_style: { ...f.portrait_style, scale } }));
                        }}
                        className="w-36"
                      />
                    </label>
                    <label className="flex items-center justify-between gap-2">
                      <span>上下偏移：{activeStyle.offset_y}%</span>
                      <input
                        type="range"
                        min={-100}
                        max={120}
                        step={1}
                        value={activeStyle.offset_y}
                        onChange={(e) => {
                          const offset_y = Number(e.target.value);
                          if (selection.kind === "override") setOverrideStyle((s) => ({ ...s, offset_y }));
                          else setForm((f) => ({ ...f, portrait_style: { ...f.portrait_style, offset_y } }));
                        }}
                        className="w-36"
                      />
                    </label>
                    <label className="flex items-center gap-2">
                      <input
                        type="checkbox"
                        checked={activeStyle.flip_x}
                        onChange={(e) => {
                          const flip_x = e.target.checked;
                          if (selection.kind === "override") setOverrideStyle((s) => ({ ...s, flip_x }));
                          else setForm((f) => ({ ...f, portrait_style: { ...f.portrait_style, flip_x } }));
                        }}
                      />
                      <span>水平镜像翻转</span>
                    </label>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => void (selection.kind === "override" ? saveOverride() : saveCustom())}
                    >
                      保存比例设置
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
