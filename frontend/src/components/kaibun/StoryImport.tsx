"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { request, RequestError, type Actor, type Story } from "./api";

type ImportTab = "json" | "smart" | "local";

type JsonErrorItem = {
  path: string;
  location: string;
  field: string;
  message: string;
  suggestion: string;
};

type JsonValidationResult = {
  ok: boolean;
  errors: JsonErrorItem[];
  warnings: string[];
  truncated?: boolean;
  summary: {
    title: string;
    scene_count: number;
    line_count: number;
    cast: { id: string; name: string; has_voice: boolean }[];
    guests: { id: string; name: string }[];
  } | null;
};

type PromptTemplate = {
  format: string;
  prompt: string;
  sample: Record<string, unknown>;
};

export function StoryImport({
  cast,
  actors = [],
  onImported,
}: {
  cast: string[];
  actors?: Actor[];
  onImported: (story: Story) => void;
}) {
  const [tab, setTab] = useState<ImportTab>("json");

  const [jsonText, setJsonText] = useState("");
  const [jsonFilename, setJsonFilename] = useState("标准剧本.json");
  const [jsonBusy, setJsonBusy] = useState(false);
  const [jsonValidation, setJsonValidation] = useState<JsonValidationResult | null>(null);
  const [jsonError, setJsonError] = useState("");
  const [promptData, setPromptData] = useState<PromptTemplate | null>(null);
  const [promptCopied, setPromptCopied] = useState(false);
  const [fixCopied, setFixCopied] = useState(false);

  const [smartText, setSmartText] = useState("");
  const [smartFilename, setSmartFilename] = useState("自由草稿.txt");
  const [smartFileContent, setSmartFileContent] = useState<string | null>(null);
  const [smartFidelity, setSmartFidelity] = useState<"strict" | "polish" | "expand">("polish");
  const [smartLang, setSmartLang] = useState<"auto" | "zh" | "ja">("auto");
  const [smartInstruction, setSmartInstruction] = useState("");
  const [smartBusy, setSmartBusy] = useState(false);
  const [smartError, setSmartError] = useState("");

  const [localText, setLocalText] = useState("");
  const [localFilename, setLocalFilename] = useState("粘贴剧本.txt");
  const [localFileContent, setLocalFileContent] = useState<string | null>(null);
  const [localBusy, setLocalBusy] = useState(false);
  const [localError, setLocalError] = useState("");

  const castKey = cast.join(",");
  const actorIdsKey = actors.map((a) => `${a.id}:${a.archived ? 1 : 0}`).join(",");

  useEffect(() => {
    let active = true;
    request<PromptTemplate>("scripts/json-prompt-template", { cast })
      .then((res) => {
        if (active) setPromptData(res);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [castKey, actorIdsKey]);

  async function readTextOrDoc(
    file: File | undefined,
    setName: (v: string) => void,
    setText: (v: string) => void,
    setHex: (v: string | null) => void,
    setErr: (v: string) => void,
  ) {
    if (!file) return;
    setErr("");
    if (file.size > 6 * 1024 * 1024) {
      setErr("请选择 6MB 以内的文件。");
      return;
    }
    try {
      setName(file.name);
      if (file.name.toLowerCase().match(/\.(docx|pdf)$/)) {
        const bytes = new Uint8Array(await file.arrayBuffer());
        setHex(Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""));
        setText("已选择文件，点击下方按钮导入。");
      } else {
        const buffer = await file.arrayBuffer();
        let content = new TextDecoder("utf-8", { fatal: false }).decode(buffer);
        if (content.includes("\uFFFD")) content = new TextDecoder("gb18030").decode(buffer);
        setText(content);
        setHex(null);
      }
    } catch {
      setErr("文件读取失败，请重新选择。");
    }
  }

  async function loadJsonFile(file?: File) {
    if (!file) return;
    setJsonError("");
    setJsonValidation(null);
    if (file.size > 6 * 1024 * 1024) {
      setJsonError("JSON 文件不能超过 6MB。");
      return;
    }
    try {
      const text = await file.text();
      setJsonFilename(file.name);
      setJsonText(text);
    } catch {
      setJsonError("无法读取 JSON 文件。");
    }
  }

  async function validateJson(): Promise<JsonValidationResult | null> {
    if (!jsonText.trim()) {
      setJsonError("请先粘贴 JSON 或选择文件。");
      return null;
    }
    setJsonBusy(true);
    setJsonError("");
    try {
      const result = await request<JsonValidationResult>("scripts/validate-json", {
        content: jsonText,
        filename: jsonFilename,
      });
      setJsonValidation(result);
      return result;
    } catch (e) {
      setJsonError(e instanceof Error ? e.message : "格式校验失败");
      return null;
    } finally {
      setJsonBusy(false);
    }
  }

  async function importJson(mode: "produce" | "ready_local" | "tune") {
    const check = await validateJson();
    if (!check || !check.ok) return;
    setJsonBusy(true);
    setJsonError("");
    try {
      const story = await request<Story>("scripts/import-json", {
        content: jsonText,
        filename: jsonFilename,
        mode,
      });
      onImported(story);
    } catch (e) {
      if (e instanceof RequestError && Array.isArray(e.errors) && e.errors.length) {
        setJsonValidation({
          ok: false,
          errors: e.errors as JsonErrorItem[],
          warnings: e.warnings ?? [],
          summary: null,
        });
      } else {
        setJsonError(e instanceof Error ? e.message : "导入失败");
      }
    } finally {
      setJsonBusy(false);
    }
  }

  async function copyPrompt() {
    if (!promptData?.prompt) return;
    try {
      await navigator.clipboard.writeText(promptData.prompt);
      setPromptCopied(true);
      setTimeout(() => setPromptCopied(false), 2000);
    } catch {
      setJsonError("无法访问剪贴板，请展开下方提示词手动复制。");
    }
  }

  async function copyErrorsForAi() {
    if (!jsonValidation?.errors.length) return;
    const report =
      "刚才的 JSON 剧本未通过格式校验，请修正以下问题并重新输出完整 JSON：\n\n" +
      jsonValidation.errors
        .map(
          (err, idx) =>
            `${idx + 1}. ${err.location} [${err.path}]：${err.message}` +
            (err.suggestion ? `\n   建议：${err.suggestion}` : ""),
        )
        .join("\n");
    try {
      await navigator.clipboard.writeText(report);
      setFixCopied(true);
      setTimeout(() => setFixCopied(false), 2000);
    } catch {
      setJsonError("复制失败，请手动复制下方错误内容。");
    }
  }

  function fillSampleJson() {
    if (!promptData?.sample) return;
    setJsonFilename("示例剧本.json");
    setJsonText(JSON.stringify(promptData.sample, null, 2));
    setJsonValidation(null);
    setJsonError("");
  }

  return (
    <details className="rounded-xl border p-4">
      <summary className="cursor-pointer font-medium">导入现有剧本</summary>
      <div className="mt-4 flex flex-col gap-4">
        <div className="flex flex-wrap gap-2 border-b pb-3" role="tablist" aria-label="导入方式">
          {([
            ["json", "标准 JSON"],
            ["smart", "自由文本整理"],
            ["local", "结构化文本"],
          ] as const).map(([key, label]) => (
            <Button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              variant={tab === key ? "secondary" : "ghost"}
              size="sm"
              onClick={() => setTab(key)}
            >
              {label}
            </Button>
          ))}
        </div>

        {tab === "json" && (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              复制提示词在外部写好标准 JSON 后粘贴或上传，校验通过可直接制作或播放，无需调用剧本模型。
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" disabled={!promptData} onClick={() => void copyPrompt()}>
                {promptCopied ? "已复制提示词" : "复制 JSON 提示词"}
              </Button>
              <Button type="button" variant="outline" size="sm" disabled={!promptData} onClick={fillSampleJson}>
                填入示例
              </Button>
              <label className="inline-flex cursor-pointer items-center rounded-md border px-3 py-1.5 text-xs hover:bg-muted">
                上传 JSON 文件
                <input
                  type="file"
                  aria-label="选择 JSON 剧本文件"
                  accept=".json,.txt,application/json"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    void loadJsonFile(f);
                  }}
                />
              </label>
            </div>

            {promptData && (
              <details className="rounded-lg border px-3 py-2 text-xs">
                <summary className="cursor-pointer text-muted-foreground">查看完整提示词</summary>
                <pre className="mt-2 max-h-52 overflow-auto whitespace-pre-wrap rounded bg-muted/40 p-2 font-mono text-[11px] leading-relaxed">
                  {promptData.prompt}
                </pre>
              </details>
            )}

            <Textarea
              rows={7}
              aria-label="粘贴标准 JSON 剧本"
              className="font-mono text-xs"
              placeholder='粘贴 JSON 剧本内容，例如 {"title": "...", "scenes": [...]}'
              value={jsonText}
              onChange={(e) => {
                setJsonText(e.target.value);
                setJsonValidation(null);
                setJsonError("");
              }}
            />

            {jsonError && (
              <div role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {jsonError}
              </div>
            )}

            {jsonValidation && !jsonValidation.ok && (
              <div role="alert" className="flex flex-col gap-2 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <strong className="text-destructive">
                    发现 {jsonValidation.errors.length} 处格式问题{jsonValidation.truncated ? "以上" : ""}
                  </strong>
                  <Button type="button" variant="outline" size="sm" onClick={() => void copyErrorsForAi()}>
                    {fixCopied ? "已复制错误清单" : "复制错误清单"}
                  </Button>
                </div>
                <ul className="flex max-h-60 flex-col gap-1.5 overflow-y-auto text-xs">
                  {jsonValidation.errors.map((item, idx) => (
                    <li key={`${item.path}-${idx}`} className="rounded border border-destructive/20 bg-background/80 p-2">
                      <p className="font-medium text-destructive">
                        {idx + 1}. {item.location} · <code className="rounded bg-muted px-1">{item.path}</code>
                      </p>
                      <p className="mt-0.5 text-foreground">{item.message}</p>
                      {item.suggestion && <p className="mt-0.5 text-muted-foreground">建议：{item.suggestion}</p>}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {jsonValidation?.ok && jsonValidation.summary && (
              <div role="status" className="flex flex-col gap-1 rounded-lg border border-emerald-500/40 bg-emerald-500/5 p-3 text-sm">
                <p className="font-medium text-emerald-700 dark:text-emerald-400">
                  校验通过：{jsonValidation.summary.title}，共 {jsonValidation.summary.scene_count} 幕、{jsonValidation.summary.line_count} 句。
                </p>
                <p className="text-xs text-muted-foreground">
                  人物：{jsonValidation.summary.cast.map((c) => c.name).join("、")}
                  {jsonValidation.summary.guests.length ? `；配角：${jsonValidation.summary.guests.map((g) => g.name).join("、")}` : ""}
                </p>
                {jsonValidation.warnings.length > 0 && (
                  <ul className="mt-1 list-disc pl-4 text-xs text-muted-foreground">
                    {jsonValidation.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" disabled={jsonBusy || !jsonText.trim()} onClick={() => void validateJson()}>
                检查格式
              </Button>
              <Button type="button" disabled={jsonBusy || !jsonText.trim()} onClick={() => void importJson("produce")}>
                直接配音并制作
              </Button>
              <Button type="button" variant="secondary" disabled={jsonBusy || !jsonText.trim()} onClick={() => void importJson("ready_local")}>
                仅本地立即播放
              </Button>
              <Button type="button" variant="ghost" disabled={jsonBusy || !jsonText.trim()} onClick={() => void importJson("tune")}>
                导入到剧本精调
              </Button>
            </div>
          </div>
        )}

        {tab === "smart" && (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              直接粘贴草稿、对话笔记或小说，由模型自动识别人物、分幕并补齐双语后进入精调。
            </p>
            <input
              type="file"
              aria-label="选择自由文本剧本文件"
              accept=".txt,.md,.markdown,.docx,.pdf"
              onChange={(e) => void readTextOrDoc(e.target.files?.[0], setSmartFilename, setSmartText, setSmartFileContent, setSmartError)}
            />
            <Textarea
              rows={5}
              aria-label="粘贴自由格式剧本或草稿"
              placeholder="直接写剧情对话或大意即可"
              value={smartText}
              disabled={!!smartFileContent}
              onChange={(e) => {
                setSmartText(e.target.value);
                setSmartFilename("自由草稿.txt");
              }}
            />
            {smartFileContent && (
              <Button type="button" variant="ghost" size="sm" onClick={() => { setSmartFileContent(null); setSmartText(""); }}>
                改为粘贴文本
              </Button>
            )}
            <div className="flex flex-wrap gap-3 text-sm">
              <label className="flex items-center gap-2">
                整理程度
                <select className="rounded border bg-background px-2 py-1 text-sm" value={smartFidelity} onChange={(e) => setSmartFidelity(e.target.value as "strict" | "polish" | "expand")}>
                  <option value="polish">润色并补齐双语</option>
                  <option value="strict">尽量忠实原文</option>
                  <option value="expand">按草稿适当扩写</option>
                </select>
              </label>
              <label className="flex items-center gap-2">
                原文语言
                <select className="rounded border bg-background px-2 py-1 text-sm" value={smartLang} onChange={(e) => setSmartLang(e.target.value as "auto" | "zh" | "ja")}>
                  <option value="auto">自动识别</option>
                  <option value="zh">中文</option>
                  <option value="ja">日语</option>
                </select>
              </label>
            </div>
            <Input value={smartInstruction} onChange={(e) => setSmartInstruction(e.target.value)} placeholder="补充要求，例如指定昵称对应的人物，可留空" maxLength={2000} />
            {smartError && <p role="alert" className="text-sm text-destructive">{smartError}</p>}
            <div>
              <Button
                type="button"
                disabled={smartBusy || !smartText.trim()}
                onClick={async () => {
                  setSmartBusy(true);
                  setSmartError("");
                  try {
                    const doc = await request<Story>("scripts/import-smart", {
                      filename: smartFilename,
                      content: smartFileContent ?? smartText,
                      cast,
                      fidelity: smartFidelity,
                      source_lang: smartLang,
                      instruction: smartInstruction.trim(),
                    });
                    onImported(doc);
                  } catch (e) {
                    setSmartError(e instanceof Error ? e.message : "启动失败");
                  } finally {
                    setSmartBusy(false);
                  }
                }}
              >
                {smartBusy ? "提交中..." : "交给模型整理"}
              </Button>
            </div>
          </div>
        )}

        {tab === "local" && (
          <div className="flex flex-col gap-3">
            <p className="text-sm text-muted-foreground">
              本地直接解析 TXT、Markdown、DOCX 或 PDF，每行写 人物：台词，双语用 || 分隔，用 第1幕 地点 分场。
            </p>
            <input
              type="file"
              aria-label="选择结构化剧本文件"
              accept=".txt,.md,.markdown,.docx,.pdf"
              onChange={(e) => void readTextOrDoc(e.target.files?.[0], setLocalFilename, setLocalText, setLocalFileContent, setLocalError)}
            />
            <Textarea
              rows={5}
              aria-label="粘贴结构化剧本"
              value={localText}
              disabled={!!localFileContent}
              onChange={(e) => {
                setLocalText(e.target.value);
                setLocalFilename("粘贴剧本.txt");
              }}
            />
            {localFileContent && (
              <Button type="button" variant="ghost" size="sm" onClick={() => { setLocalFileContent(null); setLocalText(""); }}>
                改为粘贴文本
              </Button>
            )}
            {localError && <p role="alert" className="text-sm text-destructive">{localError}</p>}
            <div>
              <Button
                type="button"
                disabled={localBusy || !localText.trim()}
                onClick={async () => {
                  setLocalBusy(true);
                  setLocalError("");
                  try {
                    onImported(
                      await request<Story>("scripts/parse", {
                        filename: localFilename,
                        content: localFileContent ?? localText,
                        cast,
                      }),
                    );
                  } catch (e) {
                    setLocalError(e instanceof Error ? e.message : "导入失败");
                  } finally {
                    setLocalBusy(false);
                  }
                }}
              >
                本地解析并检查
              </Button>
            </div>
          </div>
        )}
      </div>
    </details>
  );
}
