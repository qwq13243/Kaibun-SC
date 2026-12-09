import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { request, type Actor, type Outline, type Story } from "./api";

function LongOutline({ outline, names, preview = false, continuationPlan, controls }: {
  outline: Outline;
  names: Record<string, string>;
  preview?: boolean;
  continuationPlan?: string;
  controls?: (scene: Outline["scenes"][number], index: number) => React.ReactNode;
}) {
  const heading = preview ? "长篇大纲修改预览" : "长篇大纲";
  return <section aria-label={heading} className="flex flex-col gap-3 rounded-lg border p-4">
    <h2 className="font-semibold">{heading} · {outline.scenes.length} 幕</h2>
    <details open>
      <summary className="cursor-pointer text-sm font-medium">全篇计划</summary>
      <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-sm leading-7 text-muted-foreground">{outline.direction || "暂无全篇计划"}</p>
    </details>
    {continuationPlan && <details open>
      <summary className="cursor-pointer text-sm font-medium">本次续写计划</summary>
      <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-sm leading-7 text-muted-foreground">{continuationPlan}</p>
    </details>}
    <div className="divide-y">
      {outline.scenes.map((scene, index) => <details key={index} className="py-2">
        <summary className="cursor-pointer text-sm font-medium">第 {index + 1} 幕 · {scene.place}</summary>
        {!!scene.speaking_roles?.length && <p className="mt-2 text-sm text-muted-foreground">发言人物：{scene.speaking_roles.map(id => names[id] || id).join("、")}</p>}
        <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-sm leading-7">{scene.direction}</p>
        {controls && <div className="mt-2">{controls(scene, index)}</div>}
      </details>)}
    </div>
  </section>;
}

export function StoryTune({ story, actors, onUpdated, onPreview }: { story: Story; actors: Actor[]; onUpdated: (story: Story) => void; onPreview?:()=>void }) {
  const draftKey = `kaibun-tune-draft-${story.id}`;
  const [draft] = useState(() => { try { return JSON.parse(localStorage.getItem(draftKey) || "{}"); } catch { return {}; } });
  const [feedback, setFeedback] = useState<string>(draft.feedback || "");
  const [selected, setSelected] = useState<string[]>(draft.selected || []);
  const [lineNotes, setLineNotes] = useState<Record<string, string>>(draft.lineNotes || {});
  const [sceneNotes, setSceneNotes] = useState<Record<string, string>>(draft.sceneNotes || {});
  const [edit, setEdit] = useState<string | null>(draft.edit || null);
  const [editBase,setEditBase] = useState<string | undefined>(draft.editBase || story.base_fingerprint);
  const [text, setText] = useState<string>(draft.text || "");
  const [ja, setJa] = useState<string>(draft.ja || "");
  const [speaker, setSpeaker] = useState<string>(draft.speaker || "producer");
  const [contextScenes, setContextScenes] = useState<Record<string,string>>(draft.contextScenes || {});
  const [allowStructure, setAllowStructure] = useState(false);
  const [performanceMode, setPerformanceMode] = useState("preserve");
  const [accepted, setAccepted] = useState<number[]>([]);
  const [adding, setAdding] = useState<string | null>(null);
  const [addSpeakers, setAddSpeakers] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => { try { localStorage.setItem(draftKey, JSON.stringify({ feedback, selected, edit, text, ja, speaker, lineNotes, sceneNotes, contextScenes, editBase })); } catch {} }, [draftKey, feedback, selected, edit, text, ja, speaker, lineNotes, sceneNotes, contextScenes, editBase]);
  const names = Object.fromEntries(actors.map(actor => [actor.id, actor.name]));
  names.producer = "制作人";
  for (const guest of story.outline?.guests || []) names[guest.id] = guest.name;
  async function call(path: string, body: unknown) {
    setBusy(true); setError("");
    try { onUpdated(await request<Story>(`stories/${story.id}/${path}`, path === "tune" ? {...(body as object), allow_structure:allowStructure, performance_mode:performanceMode,base_fingerprint:story.base_fingerprint} : {...(body as object),base_fingerprint:path.startsWith("lines/") ? editBase : story.base_fingerprint})); }
    catch (error) { setError(error instanceof Error ? error.message : "暂时无法完成"); throw error; }
    finally { setBusy(false); }
  }
  const adjusting = story.revision_progress?.status === "working";
  function adjustScene(index: number) {
    void call("tune", {scope:"scene", context_scenes:(contextScenes[String(index)] || "").split(/[,，\s]+/).filter(Boolean).map(Number).filter(n => Number.isInteger(n) && n > 0), instruction:feedback.trim() || "按本幕要求调整", lines:[], scene_notes:{[String(index)]:sceneNotes[String(index)] || "按全篇指导调整"}, line_notes:Object.fromEntries(story.scenes[index].lines.filter(line => selected.includes(line.id) && lineNotes[line.id]?.trim()).map(line => [line.id,lineNotes[line.id]]))}).catch(() => {});
  }
  function adjustLine(id: string) {
    void call("tune", {scope:"line", instruction:feedback.trim() || "按引用要求调整", lines:[id], scene_notes:{}, line_notes:{[id]:lineNotes[id] || "按全篇指导调整"}}).catch(() => {});
  }
  const proposal = story.revision_proposal;
  const waiting = story.status !== "tuning" || adjusting || !!proposal;
  const longStory = story.length === "hour_plus";
  const longOutlineStage = longStory && story.tuning === "outline";
  const tuneLabel = longOutlineStage ? "大纲调整要求" : "全篇指导";
  function transitionControls(scene: Outline["scenes"][number], index: number) {
    function update(transition: string, duration: string) {
      void call(`scenes/${index}/transition`, { transition, duration }).catch(() => {});
    }
    const transition = scene.transition || "cut";
    const duration = scene.transition_length || "short";
    return <><label className="text-sm">转场 <select value={transition} disabled={busy || waiting} onChange={event => update(event.target.value, duration)}><option value="cut">直接切换</option><option value="pause">短暂停顿</option><option value="fade">淡入</option></select></label><label className="ml-3 text-sm">时长 <select value={duration} disabled={busy || waiting} onChange={event => update(transition, event.target.value)}><option value="short">短</option><option value="medium">中</option><option value="long">长</option></select></label></>;
  }
  const fields: Record<string,string> = {ja:"日文",zh:"中文",speaker:"说话人",speakers:"多人配音",emotion:"情绪",expression:"表情",body_action:"指定姿态",kind:"对白／心声",voice_style:"声线",order:"顺序",onstage:"现场人物",focus:"镜头人物",screen_cast:"出场人物",actor_order:"站位",actor_states:"人物演出",body_mood:"动作",performance_segments:"句内区间"};
  return <div className="mx-auto flex max-w-5xl flex-col gap-5 px-5 py-8">
    <h1 className="text-2xl font-semibold">{story.title || story.premise}</h1>
    <aside className="flex flex-col gap-3 rounded-lg border bg-background p-4"><p role="status" className="text-sm">{story.revision_progress?.message || story.phase}</p>
      {story.revision_changes?.map(group => <details key={group.scene} open><summary>第{group.scene}幕 · {group.changes.length}处变化</summary>{group.changes.map(change => <div key={change.id} className="border-t py-2 text-sm"><p>变化：{change.fields?.map(f => fields[f] || f).join("、") || "新增／删除"}</p><p>原：{change.before_ja}　{change.before || "（新增）"}</p><p>改：{change.after_ja}　{change.after || "（删除）"}</p>{change.voice_changed && <p>需要检查或补全配音</p>}{change.performance_reset && <p>文字改变，原区间已归档；暂用第一区间演出，请重新划分。</p>}</div>)}</details>)}
      {proposal && story.revision_progress?.status === "preview" && <div className="flex flex-col gap-2"><p>{proposal.outline && longStory ? "修改尚未应用。可以应用整份大纲，或放弃本次预览。" : "模型结果尚未应用。可以应用全部，或只应用勾选的幕；未选中的建议会放弃。"}</p>{proposal.completed.map(i => <label key={i}><input type="checkbox" checked={accepted.includes(i)} onChange={e => setAccepted(v => e.target.checked ? [...v,i] : v.filter(n => n !== i))} />第{i+1}幕</label>)}<div className="flex flex-wrap gap-2"><Button disabled={busy} onClick={() => void call("tune-apply",{proposal_id:proposal.id}).then(()=>setAccepted([])).catch(()=>{})}>应用全部修改</Button>{!proposal.outline && <Button variant="outline" disabled={busy || !accepted.length} onClick={() => void call("tune-apply",{proposal_id:proposal.id,scenes:accepted}).then(()=>setAccepted([])).catch(()=>{})}>应用选中的幕</Button>}</div>{proposal.outline && (longStory ? <LongOutline outline={proposal.outline} names={{...names, ...Object.fromEntries(proposal.outline.guests.map(guest => [guest.id, guest.name]))}} preview /> : <pre className="whitespace-pre-wrap text-sm">{proposal.outline.direction}{"\n"}{proposal.outline.scenes.map((s,i) => `${i+1}. ${s.place}：${s.direction}`).join("\n")}</pre>)}</div>}
      {proposal && !adjusting && <Button variant="outline" disabled={busy} onClick={() => void call("tune-discard",{}).catch(()=>{})}>放弃本次预览</Button>}
      {story.revision_undo != null && !proposal && <Button size="sm" variant="outline" disabled={busy || waiting} onClick={() => void call("tune-undo",{}).catch(()=>{})}>回退一个已应用版本（保留最近10次）</Button>}
    </aside>
    {story.writing_batch && <p role="status" className="text-sm text-muted-foreground">正在生成第 {story.writing_batch.start}—{story.writing_batch.end} 幕，每次接写读取完整前文。</p>}
    {story.writing_draft && <details className="rounded-lg border p-3 text-sm"><summary>第 {story.writing_draft.scene_number} 幕草稿 · 已保存 {story.writing_draft.lines.length} 句</summary>{story.writing_draft.lines.map(line => <div key={line.id} className="mt-2"><p>{names[line.speaker] ?? line.speaker}：{line.ja}</p><p className="text-muted-foreground">{line.zh}</p></div>)}</details>}
    {story.writing_notice && <p role="status" className="text-sm text-muted-foreground">{story.writing_notice}</p>}
    {story.imported_script && <p className="text-sm">已导入 {story.imported_script.filename}。请检查人物与台词；没有双语标记的内容暂放在日中两栏，提交模型整理翻译后再准备配音。未识别为角色对白的行：{story.imported_script.unparsed_lines}。</p>}
    {!longOutlineStage && <div className="flex flex-wrap gap-4 text-sm"><label><input type="checkbox" checked={allowStructure} disabled={waiting} onChange={e => setAllowStructure(e.target.checked)} />允许整幕／全篇增删和重排台词（单句始终保持原位）</label><label>演出处理 <select disabled={waiting} value={performanceMode} onChange={e => setPerformanceMode(e.target.value)}><option value="preserve">保留现有演出</option><option value="regenerate">重置演出，采用模型情绪与镜头</option></select></label></div>}
    {(adjusting || ["queued", "generating", "preparing"].includes(story.status)) && <Button variant="outline" disabled={busy} onClick={() => {void call("stop", {}).catch(() => {});}}>暂停</Button>}
    {(["interrupted", "failed"].includes(story.status) || ["failed", "interrupted"].includes(story.revision_progress?.status || "")) && <Button variant="outline" disabled={busy} onClick={() => {void call("resume", {}).catch(() => {});}}>继续</Button>}
    {story.outline && (longStory ? <LongOutline outline={story.outline} names={names} continuationPlan={story.continuation_direction} controls={transitionControls} /> : <div className="rounded-lg border p-4"><p className="whitespace-pre-wrap">{story.outline.direction}</p>{story.outline.scenes.map((scene, index) => <div key={index} className="mt-4"><p className="font-semibold">第{index + 1}幕 · {scene.place}</p><p className="whitespace-pre-wrap text-sm text-muted-foreground">{scene.direction}</p>{transitionControls(scene, index)}</div>)}</div>)}
    {story.tuning === "script" && story.scenes.map((scene, scenePosition) => <section key={scene.index} className="flex flex-col gap-2 border-t pt-4"><div className="flex items-center gap-2"><h2 className="flex-1 font-semibold">第{scenePosition + 1}幕 · {scene.place}</h2>{(["up", "down", "insert", "delete"] as const).map(action => <Button key={action} size="sm" variant="ghost" disabled={busy || waiting} onClick={() => { void call(`scenes/${scenePosition}/reorder`, { action }).catch(() => {}); }}>{{up:"上移",down:"下移",insert:"新增幕",delete:"删除幕"}[action]}</Button>)}</div><details className="rounded-lg border p-3"><summary className="cursor-pointer text-sm">调整整幕</summary><div className="flex justify-end"><Button size="sm" variant="outline" disabled={busy || waiting} onClick={() => adjustScene(scenePosition)}>修改本幕</Button></div><input className="mt-2 w-full rounded border p-2 text-sm" aria-label={`第${scenePosition + 1}幕额外参考幕数`} placeholder="额外参考幕数，例如 1, 5" value={contextScenes[String(scenePosition)] || ""} onChange={e=>setContextScenes(v=>({...v,[String(scenePosition)]:e.target.value}))} /><Textarea className="mt-2" aria-label={`第${scenePosition + 1}幕调整要求`} placeholder="这幕想怎样调整" value={sceneNotes[String(scenePosition)] || ""} onChange={event => setSceneNotes(current => ({...current, [String(scenePosition)]: event.target.value}))} /></details>{scene.lines.map(line => <div key={line.id} className="rounded-lg border p-3"><div className="flex items-center gap-2"><span className="flex-1 text-sm">{names[line.speaker] ?? line.speaker}{line.kind === "thought" ? " · 心声" : ""}</span><Button size="sm" variant="ghost" disabled={busy || waiting} onClick={() => { void call(`scenes/${scenePosition}/lines`, { line_id: line.id, action: "up" }).catch(() => {}); }}>↑</Button><Button size="sm" variant="ghost" disabled={busy || waiting} onClick={() => { void call(`scenes/${scenePosition}/lines`, { line_id: line.id, action: "down" }).catch(() => {}); }}>↓</Button><Button size="sm" variant="ghost" disabled={busy || waiting} onClick={() => { setAdding(adding === line.id ? null : line.id); setAddSpeakers([]); }}>添加</Button><Button size="sm" variant="ghost" disabled={busy || waiting} onClick={() => { void call(`scenes/${scenePosition}/lines`, { line_id: line.id, action: "delete" }).catch(() => {}); }}>删除</Button><Button size="sm" variant="ghost" disabled={busy || waiting} onClick={() => { setEdit(line.id); setEditBase(story.base_fingerprint); setText(line.zh); setJa(line.ja); setSpeaker(line.speaker); }}>编辑</Button><Button size="sm" variant={selected.includes(line.id) ? "secondary" : "ghost"} onClick={() => setSelected(current => current.includes(line.id) ? current.filter(id => id !== line.id) : [...current, line.id])}>引用</Button></div>{adding === line.id && <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3"><span>选择发言人物</span>{["producer",...(story.outline?.cast || []),...(story.outline?.guests || []).map(g=>g.id)].map(id=><label key={id} className="flex items-center gap-1 text-sm"><input type="checkbox" checked={addSpeakers.includes(id)} onChange={e=>setAddSpeakers(v=>e.target.checked?[...v,id]:v.filter(x=>x!==id))} />{names[id] || story.outline?.guests.find(g=>g.id===id)?.name || id}</label>)}<Button size="sm" disabled={busy || waiting || !addSpeakers.length} onClick={()=>{void call(`scenes/${scenePosition}/lines`,{line_id:line.id,action:"insert",speakers:addSpeakers}).then(()=>setAdding(null)).catch(()=>{});}}>确认添加</Button></div>}{edit === line.id ? <div className="flex flex-col gap-2"><select aria-label="说话者" value={speaker} onChange={event => setSpeaker(event.target.value)}><option value="producer">制作人</option>{(story.outline?.cast || []).map(id => <option key={id} value={id}>{names[id] || id}</option>)}{(story.outline?.guests || []).map(guest => <option key={guest.id} value={guest.id}>{guest.name}</option>)}</select><Textarea aria-label="日语台词" value={ja} onChange={event => setJa(event.target.value)} /><Textarea aria-label="中文台词" value={text} onChange={event => setText(event.target.value)} /><Button disabled={busy || waiting || !text.trim()} onClick={() => { void call(`lines/${line.id}`, { zh: text, ja, speaker }).then(() => setEdit(null)).catch(() => {}); }}>保存</Button></div> : <><p>{line.ja}</p><p className="text-sm text-muted-foreground">{line.zh}</p>{line.performance_invalidated && <p className="text-sm">文字变化后需要重新划分演出区间，原设置已归档。</p>}{line.imported_untranslated && <p className="text-sm">待整理日文和中文</p>}</>}<label className="text-sm">此处转场 <select value={scene.line_transitions?.[line.id] || "cut"} disabled={busy || waiting} onChange={e => {void call(`scenes/${scenePosition}/lines/${line.id}/transition`, {transition:e.target.value,duration:scene.line_transition_lengths?.[line.id] || "short"}).catch(()=>{});}}><option value="cut">直接切换</option><option value="pause">短暂停顿</option><option value="fade">淡入</option></select></label><label className="ml-3 text-sm">时长 <select value={scene.line_transition_lengths?.[line.id] || "short"} disabled={busy || waiting} onChange={e=>{void call(`scenes/${scenePosition}/lines/${line.id}/transition`,{transition:scene.line_transitions?.[line.id] || "cut",duration:e.target.value}).catch(()=>{});}}><option value="short">短</option><option value="medium">中</option><option value="long">长</option></select></label>{selected.includes(line.id) && <div className="mt-2 flex flex-col gap-2 rounded-lg bg-muted p-3"><div className="flex items-center justify-between"><span className="text-sm">引用 · {names[line.speaker] ?? line.speaker}</span><Button size="sm" variant="outline" disabled={busy || waiting} onClick={() => adjustLine(line.id)}>修改本句</Button></div><Textarea aria-label={`引用 ${line.id} 的调整要求`} placeholder="这句想怎样调整" value={lineNotes[line.id] || ""} onChange={event => setLineNotes(current => ({...current, [line.id]: event.target.value}))} /></div>}</div>)}</section>)}
    
    {!longOutlineStage && <p className="text-sm text-muted-foreground">全篇调整会读取完整原稿及已完成的修改预览，每批最多处理 5 幕。单句、单幕调整沿用原有参考范围。</p>}
    {longOutlineStage && <label htmlFor="kaibun-tune-feedback" className="text-sm font-medium">{tuneLabel}</label>}
    <Textarea id="kaibun-tune-feedback" aria-label={tuneLabel} value={feedback} onChange={event => setFeedback(event.target.value)} placeholder={longOutlineStage ? "例如：第 3 幕埋下道具损坏的线索，第 12 幕再回收。" : tuneLabel} />
    {error && <p role="alert">{error}</p>}
    {onPreview&&story.scenes.some(scene=>scene.lines.some(line=>line.performance_actions))&&<Button variant="outline" onClick={onPreview}>预览演出</Button>}
    <div className="flex gap-2"><Button disabled={busy || waiting || (longOutlineStage ? !feedback.trim() : !feedback.trim() && !Object.values(lineNotes).some(note => note.trim()) && !Object.values(sceneNotes).some(note => note.trim()))} onClick={() => { void call("tune", longOutlineStage ? { scope:"all", instruction:feedback.trim() } : { scope:"all", instruction: feedback.trim() || "按引用处的要求调整", lines: selected, scene_notes: Object.fromEntries(Object.entries(sceneNotes).filter(([, note]) => note.trim())), line_notes: Object.fromEntries(selected.filter(id => lineNotes[id]?.trim()).map(id => [id, lineNotes[id]])) }).then(() => {}).catch(() => {}); }}>{longOutlineStage ? "生成大纲修改预览" : "生成全篇修改预览"}</Button><Button variant="outline" disabled={busy || waiting} onClick={() => { void call("tune-next", {}).catch(() => {}); }}>{story.tuning === "outline" ? "生成剧情" : "完成并准备演出"}</Button></div>
  </div>;
}
