import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowLeft, ArrowRight, ArrowUp, AudioWaveform, Check, Circle, Ellipsis, FileAudio, Loader2, Mic2, Plus, RefreshCw, Search, Sparkles, Square, Trash2, Upload, Wand2 } from "lucide-react";
import { ACCENTS, accentOf, api, CATEGORIES, categoryOf, fmtTime, langName, timeAgo, useLanguages, type Engine, type Profile } from "../api";
import { narrationCounts, splitName } from "../lib/groups";
import VoiceOrb from "../lib/orb";
import Player from "../components/Player";
import { Empty, InlineEdit, Modal, PageHeader, Progress, Select, Slider, Switch, useConfirm, useOutside, useToast } from "../components/ui";
import { go } from "../App";
import VoicePreview from "../components/VoicePreview";

const MAX_SECONDS = 300;
const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;
const accentOptions = (language: string) => [{ value: "", label: "Not set" }, ...(ACCENTS[language] ?? []).map((a) => ({ value: a, label: a }))];

export default function VoicesPage({ id }: { id?: string }) {
  if (id === "new") return <NewVoice />;
  if (id) return <VoiceDetail id={id} />;
  return <VoiceList />;
}

// ------------------------------------------------------------------ list

type SortKey = "name" | "language" | "delivery" | "wpm" | "s" | "uses" | "created";
const COLS: { k: SortKey; t: string; opt?: boolean; r?: boolean; desc?: boolean }[] = [
  { k: "name", t: "Voice" }, { k: "language", t: "Language" }, { k: "delivery", t: "Delivery", opt: true }, { k: "wpm", t: "Pace", r: true, desc: true },
  { k: "s", t: "Clean speech", r: true, desc: true }, { k: "uses", t: "Narrations", r: true, desc: true }, { k: "created", t: "Added", opt: true, r: true, desc: true },
];
const deliveryOf = (p: Profile) => (p.variants?.find((v) => v.index === p.active_variant) ?? p.variants?.[0])?.delivery ?? "";
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const addedOn = (ts: number) => new Date(ts * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" });

function VoiceList() {
  useLanguages(); // re-render when the catalog names arrive
  const toast = useToast();
  const [ask, confirmDialog] = useConfirm();
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [uses, setUses] = useState<Map<string, number>>(new Map());
  const [q, setQ] = useState("");
  const [kind, setKind] = useState<"all" | "cloned" | "designed">("all");
  const [langPick, setLangPick] = useState("");
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: "uses", dir: -1 });
  const [renaming, setRenaming] = useState<Profile | null>(null);
  const [version, setVersion] = useState(0);
  const [upBusy, setUpBusy] = useState(false);
  const [poke, setPoke] = useState(0);
  useEffect(() => { api.pipelineVersion().then((v) => setVersion(v.version)).catch(() => {}); }, []);
  useEffect(() => { api.generations().then((g) => setUses(narrationCounts(g))).catch(() => {}); }, []);
  useEffect(() => {
    let alive = true;
    let t: number;
    const tick = () => api.profiles().then((p) => {
      if (!alive) return;
      setProfiles(p);
      if (p.some((x) => x.status === "queued" || x.status === "analyzing")) t = window.setTimeout(tick, 2000);
    });
    tick();
    return () => { alive = false; clearTimeout(t); };
  }, [poke]);
  const outdated = (profiles ?? []).filter((p) => p.status === "ready" && (p.pipeline_version ?? 0) < version);
  const upgradeAll = async () => {
    if (!(await ask(`Update ${outdated.length} voice${outdated.length > 1 ? "s" : ""}?`, "Nothing you chose changes: names, descriptions, the reference clip in use, transcript edits and model choices all stay. Only the internal reference clips are re-cut at natural pauses (each old clip is kept as a backup), and each voice gets a fresh preview.", "Update"))) return;
    setUpBusy(true);
    try { const r = await api.upgradeAll(); toast(`Updating ${r.queued.length} voice${r.queued.length === 1 ? "" : "s"}…`, "info"); setPoke((n) => n + 1); }
    catch (e) { toast((e as Error).message, "error"); }
    finally { setUpBusy(false); }
  };
  const removeVoice = async (p: Profile) => {
    if (!(await ask(`Delete “${p.name}”?`, "This removes the voice and its recordings from TakeTwo and can't be undone. Narrations you already made stay in History.", "Delete voice"))) return;
    await api.deleteProfile(p.id);
    toast(`Deleted ${p.name}`);
    setPoke((n) => n + 1);
  };

  const all = profiles ?? [];
  const kinds = { all: all.length, cloned: all.filter((p) => !p.designed).length, designed: all.filter((p) => p.designed).length };
  const val = (p: Profile): string | number => {
    switch (sort.k) {
      case "name": return splitName(p.name).name.toLowerCase();
      case "language": return `${langName(p.language)}\t${accentOf(p)}`.toLowerCase(); // tab sorts first: by language, then accent
      case "delivery": return deliveryOf(p);
      case "wpm": return (p.speech_rate_wps ?? 0) * 60;
      case "s": return p.usable_speech_seconds ?? 0;
      case "uses": return uses.get(p.id) ?? 0;
      default: return p.created;
    }
  };
  const needle = q.trim().toLowerCase();
  const langCounts = new Map<string, number>(); // "" = not detected yet: not a language to filter by
  for (const p of all) if (p.language) langCounts.set(p.language, (langCounts.get(p.language) ?? 0) + 1);
  const lang = langCounts.has(langPick) ? langPick : ""; // the last voice in a language may be deleted
  const langFilter = [{ value: "", label: "All languages" },
    ...[...langCounts].map(([k, n]) => ({ value: k, label: `${langName(k)} (${n})` })).sort((a, b) => a.label.localeCompare(b.label))];
  const list = all
    .filter((p) => kind === "all" || (kind === "designed") === !!p.designed)
    .filter((p) => !lang || p.language === lang)
    .filter((p) => !needle || `${p.name} ${p.description ?? ""} ${langName(p.language)} ${accentOf(p)} ${categoryOf(p)}`.toLowerCase().includes(needle))
    .sort((a, b) => (val(a) > val(b) ? 1 : val(a) < val(b) ? -1 : 0) * sort.dir || (uses.get(b.id) ?? 0) - (uses.get(a.id) ?? 0));
  const langs = [...new Set(all.map((p) => p.language))];
  const tally = list.length === all.length ? `${plural(all.length, "voice")}${langs.length === 1 && langs[0] ? `, all ${langName(langs[0])}` : ""}` : `${list.length} of ${all.length} voices`;

  return (
    <div className="max-w-[1180px] px-10 pb-16 pt-6 text-[13.5px] leading-[1.45]">
      {confirmDialog}
      <PageHeader
        title="Your" accent="voices"
        subtitle="Clean speech is how much usable audio a voice was learned from, up to 5:00. Pace is how fast it naturally reads."
        actions={<>
          <button className="btn btn-secondary" onClick={() => go({ page: "design" })}><Wand2 size={15} /> Design a voice</button>
          <button className="btn btn-primary" onClick={() => go({ page: "voices", id: "new" })}><Plus size={15} /> Clone a voice</button>
        </>}
      />
      {outdated.length > 0 && (
        <div className="card relative mb-6 flex flex-wrap items-center justify-between gap-4 overflow-hidden border-accent/40 p-5">
          <div className="pointer-events-none absolute inset-0" style={{ background: "radial-gradient(500px 200px at 0% 0%, var(--accent-soft), transparent 70%)" }} />
          <div className="relative max-w-2xl">
            <div className="flex items-center gap-2 text-[14px] font-semibold"><Sparkles size={15} className="text-ember-ink" /> {outdated.length} voice{outdated.length > 1 ? "s" : ""} can be updated</div>
            <p className="mt-1 text-[12.5px] leading-relaxed text-fg-2">
              {outdated.map((p) => p.name).join(", ")} {outdated.length > 1 ? "were" : "was"} cloned before the latest improvements: studio restoration, cleaner word endings, delivery tags and clone-spoken previews. Updating re-analyzes each recording and saves it; names, descriptions and model choices are kept.
            </p>
          </div>
          <div className="relative flex items-center gap-4">
            <button className="btn btn-ember" disabled={upBusy} onClick={upgradeAll}>{upBusy ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />} Update all</button>
          </div>
        </div>
      )}
      {profiles === null ? (
        <Loader2 className="animate-spin text-fg-3" />
      ) : profiles.length === 0 ? (
        <Empty icon={<Mic2 size={22} />} title="No voices yet" body="Clone a voice from a recording, or design a brand-new one from a description."
          action={<button className="btn btn-primary" onClick={() => go({ page: "voices", id: "new" })}><Plus size={15} /> Clone a voice</button>} />
      ) : (<>
        <div className="mb-3.5 mt-[26px] flex flex-wrap items-center gap-3">
          <div className="relative w-[300px] max-[1260px]:w-[220px] max-[860px]:w-full">
            <Search size={15} className="pointer-events-none absolute left-3 top-[10px] text-fg-3" />
            <input className="field !pl-9" type="search" placeholder="Search voices" aria-label="Search voices" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="inline-flex rounded-[10px] bg-surface-3 p-0.5" role="group" aria-label="Kind of voice">
            {(["all", "cloned", "designed"] as const).map((k) => (
              <button key={k} aria-pressed={kind === k} onClick={() => setKind(k)}
                className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-[11px] text-[12.5px] ${kind === k ? "bg-surface font-medium text-fg shadow-[0_1px_2px_rgba(40,25,10,0.1)]" : "text-fg-2 hover:text-fg"}`}>
                {cap(k)} <span className={`tabular-nums ${kind === k ? "text-fg-2" : "text-fg-3"}`}>{kinds[k]}</span>
              </button>
            ))}
          </div>
          <Select label="Filter by language" className="w-44" value={lang} onChange={setLangPick} options={langFilter} />
          <span className="ml-auto text-[12.5px] tabular-nums text-fg-2" role="status">{tally}</span>
        </div>
        <table className="vt">
          <thead>
            <tr>
              {COLS.map((c) => {
                const on = sort.k === c.k;
                return (
                  <th key={c.k} scope="col" className={`${c.r ? "r" : ""}${c.opt ? " opt" : ""}`} aria-sort={on ? (sort.dir > 0 ? "ascending" : "descending") : undefined}>
                    <button onClick={() => setSort({ k: c.k, dir: on ? (-sort.dir as 1 | -1) : c.desc ? -1 : 1 })}>
                      {c.t}{on && sort.dir > 0 ? <ArrowUp size={12} className="dir" /> : <ArrowDown size={12} className="dir" />}
                    </button>
                  </th>
                );
              })}
              <th scope="col"><span className="sr-only">Actions</span></th>
            </tr>
          </thead>
          <tbody>
            {list.map((p) => <VoiceRow key={p.id} p={p} uses={uses.get(p.id) ?? 0} onRename={() => setRenaming(p)} onDelete={() => removeVoice(p)} />)}
            {!list.length && (
              <tr><td colSpan={COLS.length + 1} className="!h-auto px-[18px] py-10 text-center text-fg-2" style={{ maxWidth: "none" }}>
                No voice matches {needle ? `“${q}”` : "these filters"}. <button className="btn btn-ghost btn-sm" onClick={() => { setQ(""); setKind("all"); setLangPick(""); }}>Clear search</button>
              </td></tr>
            )}
          </tbody>
        </table>
      </>)}
      <RenameVoice p={renaming} onClose={() => setRenaming(null)} onSaved={() => { setRenaming(null); setPoke((n) => n + 1); }} />
    </div>
  );
}

function VoiceRow({ p, uses, onRename, onDelete }: { p: Profile; uses: number; onRename: () => void; onDelete: () => void }) {
  const ready = p.status === "ready";
  const n = splitName(p.name, p.description);
  const d = deliveryOf(p);
  return (
    <tr>
      <td>
        <div className="flex min-w-0 items-center gap-3">
          <VoiceOrb seed={p.id} size={32} active={p.status === "analyzing"} />
          <div className="min-w-0 overflow-hidden text-ellipsis">
            <button className="inline-block min-w-6 truncate align-top font-medium leading-6 hover:underline hover:underline-offset-[3px]" title={n.name} onClick={() => go({ page: "voices", id: p.id })}>{n.name}</button>
            {p.designed && <span className="ml-2 rounded-[5px] bg-surface-2 px-1.5 py-px text-[12px] text-fg-2">Designed</span>}
            {ready ? (n.desc && <div className="-mt-[3px] overflow-hidden text-ellipsis text-[12.5px] text-fg-2" title={n.desc}>{n.desc}</div>)
              : p.status === "error" ? <div className="-mt-[3px] overflow-hidden text-ellipsis text-[12.5px] text-fg-2" title={p.error}><span className="chip mr-1.5 bg-danger/12 text-danger-ink">Couldn't learn this voice</span>{p.error}</div>
              : <div className="-mt-[3px] text-[12.5px]"><span className="chip bg-accent-soft text-ember-ink"><Loader2 size={11} className="mr-1 animate-spin" /> Analyzing the recording…</span></div>}
          </div>
        </div>
      </td>
      <td>
        {langName(p.language)}
        {/* beside the language when there is room, under it in a narrow window so names stay readable */}
        {accentOf(p) && <span className="muted max-[1260px]:-mt-[3px] max-[1260px]:block max-[1260px]:text-[12.5px]"><span className="max-[1260px]:hidden"> · </span>{accentOf(p)}</span>}
      </td>
      <td className="opt">{ready ? cap(d) : ""}</td>
      <td className="r tabular-nums">{ready ? `${Math.round((p.speech_rate_wps ?? 0) * 60)} wpm` : ""}</td>
      <td className="r tabular-nums">{ready ? fmtTime(p.usable_speech_seconds ?? 0) : ""}</td>
      <td className={`r tabular-nums${uses || !ready ? "" : " muted"}`}>{ready ? uses || "None yet" : ""}</td>
      <td className="r opt tabular-nums">{addedOn(p.created)}</td>
      <td>
        <div className="flex items-center justify-end gap-1">
          {ready && <VoicePreview profile={p} size={30} />}
          {ready && <button className="btn btn-link btn-sm" aria-label={`Use ${n.name}`} onClick={() => go({ page: "speech", id: p.id })}>Use</button>}
          {p.status === "error" && <button className="btn btn-link btn-sm" onClick={() => go({ page: "voices", id: "new" })}>Try another recording</button>}
          <RowMenu label={`More for ${n.name}`} items={[
            { label: "Open voice", run: () => go({ page: "voices", id: p.id }) },
            ...(ready ? [{ label: "Rename", run: onRename }] : []),
            { label: "Delete voice…", run: onDelete, danger: true },
          ]} />
        </div>
      </td>
    </tr>
  );
}

/** A small action menu: closes on Escape, on a choice, and when focus or a click leaves it. */
function RowMenu({ label, items }: { label: string; items: { label: string; run: () => void; danger?: boolean }[] }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useOutside(box, useCallback(() => setOpen(false), []));
  useEffect(() => { if (open) box.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus(); }, [open]);
  return (
    <div ref={box} className="relative"
      onKeyDown={(e) => { if (e.key === "Escape" && open) { e.stopPropagation(); setOpen(false); btn.current?.focus(); } }}
      onBlur={(e) => { if (open && e.relatedTarget && !box.current?.contains(e.relatedTarget as Node)) setOpen(false); }}>
      <button ref={btn} className={`icon-btn ${open ? "!bg-surface-2 !text-fg" : ""}`} aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Ellipsis size={16} /></button>
      {open && (
        <ul role="menu" className="absolute right-0 top-[34px] z-10 min-w-[168px] rounded-[11px] border border-line-strong bg-surface p-[5px] shadow-float">
          {items.map((it) => (
            <li key={it.label} role="none">
              <button role="menuitem" className={`flex h-8 w-full items-center rounded-[7px] px-2.5 text-left hover:bg-surface-2 ${it.danger ? "text-danger-ink" : ""}`} onClick={() => { setOpen(false); it.run(); }}>{it.label}</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RenameVoice({ p, onClose, onSaved }: { p: Profile | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const [name, setName] = useState("");
  useEffect(() => { if (p) setName(p.name); }, [p]);
  const save = async () => {
    if (!p || !name.trim()) return;
    try { await api.patchProfile(p.id, { name: name.trim() }); onSaved(); } catch (e) { toast((e as Error).message, "error"); }
  };
  return (
    <Modal open={!!p} onClose={onClose} title="Rename voice">
      <label className="label" htmlFor="rename-voice">Name</label>
      <input id="rename-voice" className="field" autoFocus value={name} maxLength={120} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} />
      <div className="mt-6 flex justify-end gap-2">
        <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
        <button className="btn btn-primary" disabled={!name.trim()} onClick={save}>Save</button>
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ new voice

function NewVoice() {
  const toast = useToast();
  const langOptions = Object.entries(useLanguages()).map(([value, label]) => ({ value, label }));
  const [name, setName] = useState("");
  const [language, setLanguage] = useState("");  // "" = detect from the recording
  const [accent, setAccent] = useState("");
  const [denoise, setDenoise] = useState(false);
  const [studio, setStudio] = useState(true);
  const [file, setFile] = useState<File | null>(null);
  const [url, setUrl] = useState("");
  const [fileDur, setFileDur] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [drag, setDrag] = useState(false);

  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);  // free the previous file's memory
  const pick = (f: File) => {
    setFile(f);
    setFileDur(null);
    const u = URL.createObjectURL(f);
    setUrl(u);
    if (!name) setName(f.name.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " "));
    const a = new Audio(u);
    a.onloadedmetadata = () => setFileDur(isFinite(a.duration) ? a.duration : null);
  };

  const submit = async () => {
    if (!file) return;
    setBusy(true);
    const fd = new FormData();
    fd.append("name", name || "Untitled voice");
    fd.append("language", language);
    fd.append("accent", accent);
    fd.append("denoise", String(denoise));
    fd.append("studio", String(studio));
    fd.append("file", file);
    try {
      const p = await api.createProfile(fd);
      go({ page: "voices", id: p.id });
    } catch (e) {
      toast((e as Error).message, "error");
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl px-10 pb-16 pt-6">
      <button className="btn btn-ghost btn-sm -ml-2 mb-4" onClick={() => go({ page: "voices" })}><ArrowLeft size={14} /> Voices</button>
      <PageHeader title="Clone a" accent="voice" subtitle="Upload or record 30 seconds to 5 minutes of one person speaking naturally. TakeTwo studies all of it: more clean speech means a sharper fingerprint and better reference clips." />

      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files[0]) pick(e.dataTransfer.files[0]); }}
        className={`card relative overflow-hidden border-dashed p-8 transition ${drag ? "border-accent ring-4 ring-accent-soft" : "border-line-strong"}`}
      >
        {file ? (
          <div>
            <div className="mb-4 flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-accent-soft text-ember-ink"><FileAudio size={18} /></div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-[14px] font-medium">{file.name}</div>
                <div className="text-[12px] text-fg-3">{(file.size / 1e6).toFixed(1)} MB{fileDur ? ` · ${fmtTime(fileDur)}` : ""}</div>
              </div>
              <button className="btn btn-ghost btn-sm" onClick={() => { setFile(null); setUrl(""); }}>Remove</button>
            </div>
            <Player src={url} height={44} />
            {fileDur && fileDur > MAX_SECONDS && (
              <div className="mt-3 flex items-center gap-2 text-[12.5px] text-warn-ink"><AlertTriangle size={14} /> Longer than 5 minutes: the first 5:00 will be used.</div>
            )}
          </div>
        ) : (
          <div className="flex flex-col items-center py-6 text-center">
            <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-surface-2 text-fg-2"><Upload size={22} /></div>
            <div className="text-[15px] font-medium">Drop an audio or video file</div>
            <div className="mt-1 text-[12.5px] text-fg-3">wav · mp3 · m4a · flac · ogg · webm · mp4 · up to 5 minutes used</div>
            <div className="mt-5 flex gap-2">
              <label className="btn btn-primary cursor-pointer">
                <Upload size={15} /> Choose file
                <input type="file" accept="audio/*,video/*" className="hidden" onChange={(e) => e.target.files?.[0] && pick(e.target.files[0])} />
              </label>
              <Recorder onDone={pick} />
            </div>
          </div>
        )}
      </div>

      <div className="mt-4 rounded-xl border border-line bg-surface-2 px-4 py-3 text-[12.5px] leading-snug text-fg-2">
        <div className="font-medium text-fg">What makes a good recording</div>
        <p className="mt-1">A clone copies everything in the recording: the voice, the pace, the loudness, the room echo, even pops and hiss. Use 1 to 2 minutes of clean speech, one speaking style, one speaker and no music.</p>
      </div>

      <div className="mt-6 grid grid-cols-3 gap-4">
        <div className={ACCENTS[language] ? "" : "col-span-2"}>
          <label className="label" htmlFor="voice-name">Voice name</label>
          <input id="voice-name" className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Christopher, documentary narration" />
        </div>
        <div>
          <span className="label">Language</span>
          <Select label="Language" value={language} onChange={(v) => { setLanguage(v); setAccent(""); }} options={[{ value: "", label: "Detect from recording" }, ...langOptions]} />
          {!language && <p className="mt-1.5 text-[12px] text-fg-3">TakeTwo listens to the first 30 seconds to tell the language.</p>}
        </div>
        {ACCENTS[language] && (
          <div>
            <span className="label">Accent</span>
            <Select label="Accent" value={accent} onChange={setAccent} options={accentOptions(language)} />
          </div>
        )}
      </div>
      <div className="mt-6">
        <span className="label">Recording quality</span>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          <QualityCard on={studio} onClick={() => setStudio(true)} icon={<Sparkles size={17} />} title="Studio quality mic" badge="Recommended"
            body="Removes room echo, background noise and cheap-mic colour before cloning, and rebuilds crisp 48 kHz detail. Clones sound like a treated studio booth, with no robotic or echoey edge." />
          <QualityCard on={!studio} onClick={() => setStudio(false)} icon={<AudioWaveform size={17} />} title="Keep original sound"
            body="Clone exactly as recorded, room and mic included. Choose this if the source is already a pro studio recording, or you want its character." />
        </div>
        {!studio && (
          <div className="card mt-3 flex items-center justify-between gap-4 p-4">
            <div>
              <div className="text-[13.5px] font-medium">Always reduce background noise</div>
              <div className="text-[12px] text-fg-3">Applied automatically when noise is detected. Force it for fans or hum.</div>
            </div>
            <Switch on={denoise} onChange={setDenoise} label="Noise reduction" />
          </div>
        )}
      </div>
      <button className="btn btn-ember btn-lg mt-6 w-full" disabled={!file || busy} onClick={submit}>
        {busy ? <Loader2 size={16} className="animate-spin" /> : <Wand2 size={16} />} Analyze & clone voice
      </button>
    </div>
  );
}

function QualityCard({ on, onClick, icon, title, body, badge }: { on: boolean; onClick: () => void; icon: React.ReactNode; title: string; body: string; badge?: string }) {
  return (
    <button onClick={onClick} className={`card relative p-4 text-left transition ${on ? "border-accent/70 shadow-[0_0_0_3px_var(--accent-soft)]" : "hover:border-line-strong"}`}>
      <div className="flex items-center gap-2.5">
        <span className={`flex h-8 w-8 items-center justify-center rounded-lg ${on ? "ember text-[#1a0f07]" : "bg-surface-2 text-fg-2"}`}>{icon}</span>
        <span className="text-[14px] font-medium">{title}</span>
        {badge && <span className="chip bg-accent-soft text-ember-ink">{badge}</span>}
        <span className={`ml-auto flex h-5 w-5 items-center justify-center rounded-full border ${on ? "ember border-transparent" : "border-line-strong"}`}>{on && <Check size={11} strokeWidth={3} className="text-[#1a0f07]" />}</span>
      </div>
      <p className="mt-2.5 text-[12.5px] leading-relaxed text-fg-3">{body}</p>
    </button>
  );
}

function Recorder({ onDone }: { onDone: (f: File) => void }) {
  const toast = useToast();
  const [rec, setRec] = useState<MediaRecorder | null>(null);
  const [secs, setSecs] = useState(0);
  const timer = useRef<number | undefined>(undefined);
  const streamRef = useRef<MediaStream | null>(null);
  const recRef = useRef<MediaRecorder | null>(null);
  // Release the microphone whenever this recorder goes away (page change, error, stop).
  const release = () => {
    clearInterval(timer.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  };
  useEffect(() => () => {
    if (recRef.current && recRef.current.state !== "inactive") { recRef.current.onstop = null; recRef.current.stop(); }
    release();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const start = async () => {
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const r = new MediaRecorder(stream);
      streamRef.current = stream;
      recRef.current = r;
      const parts: Blob[] = [];
      r.ondataavailable = (e) => parts.push(e.data);
      r.onstop = () => {
        release();
        recRef.current = null;
        onDone(new File(parts, `Recording ${new Date().toLocaleString()}.webm`, { type: r.mimeType }));
        setRec(null);
      };
      r.start(1000);
      setRec(r);
      const t0 = Date.now();
      timer.current = window.setInterval(() => { const s = (Date.now() - t0) / 1000; setSecs(s); if (s >= MAX_SECONDS) r.stop(); }, 250);
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      toast("Microphone access was blocked. Allow it in System Settings → Privacy → Microphone.", "error");
    }
  };
  if (rec)
    return (
      <button className="btn btn-secondary border-danger/40 text-danger-ink" onClick={() => rec.stop()}>
        <Square size={12} fill="currentColor" /> Stop · <span className="font-mono">{fmtTime(secs)}</span> / 5:00
      </button>
    );
  return <button className="btn btn-secondary" onClick={start}><Circle size={12} fill="var(--danger)" className="text-danger-ink" /> Record</button>;
}

// ------------------------------------------------------------------ detail

function VoiceDetail({ id }: { id: string }) {
  const toast = useToast();
  const [ask, confirmDialog] = useConfirm();
  const [version, setVersion] = useState(0);
  useEffect(() => { api.pipelineVersion().then((v) => setVersion(v.version)).catch(() => {}); }, []);
  const [p, setP] = useState<Profile | null>(null);
  const [refText, setRefText] = useState("");
  // A transcript typed by the user is kept: polling must not overwrite it with the saved text.
  const dirtyRef = useRef(false);
  const loadedVariant = useRef<number | null>(null);
  const [denoise, setDenoise] = useState(false);
  const [windowSec, setWindowSec] = useState(12);
  const [nonce, setNonce] = useState(0);

  const load = useCallback(async () => {
    const x = await api.profile(id);
    setP(x);
    if (x.variants?.length) {
      const av = x.active_variant ?? 0;
      if (!dirtyRef.current || loadedVariant.current !== av) {
        setRefText(x.ref_text_override?.[String(av)] || x.variants[av].text);
        dirtyRef.current = false;
        loadedVariant.current = av;
      }
    }
    return x;
  }, [id]);

  useEffect(() => {
    let alive = true;
    let t: number;
    let waits = 0;
    const tick = async () => {
      const x = await load().catch(() => null);
      if (!alive || !x) return;
      if (x.status !== "ready" && x.status !== "error") t = window.setTimeout(tick, 1000);
      else if (x.job) t = window.setTimeout(tick, 1000);
      else if (x.status === "ready" && !x.preview && waits++ < 60) t = window.setTimeout(tick, 3000); // clone sample on its way
    };
    tick();
    return () => { alive = false; clearTimeout(t); };
  }, [load, nonce]);

  if (!p) return <div className="p-10"><Loader2 className="animate-spin text-fg-3" /></div>;
  const busy = p.status === "queued" || p.status === "analyzing";
  const av = p.active_variant ?? 0;
  const origText = p.variants?.[av]?.text ?? "";

  const patch = async (x: Parameters<typeof api.patchProfile>[1], msg: string) => {
    try { await api.patchProfile(id, x); await load(); toast(msg); } catch (e) { toast((e as Error).message, "error"); }
  };
  const reanalyze = async () => { await api.reanalyze(id, denoise, windowSec); setNonce((n) => n + 1); toast("Re-analyzing voice…", "info"); };
  const changeLanguage = async (language: string) => {
    try { await api.reanalyze(id, denoise, windowSec, undefined, language); dirtyRef.current = false; setNonce((n) => n + 1); toast("Re-analyzing voice…", "info"); }
    catch (e) { toast((e as Error).message, "error"); }
  };
  const del = async () => { if (await ask(`Delete “${p.name}”?`, "This removes the voice and its recordings from TakeTwo and can't be undone. Narrations you already made stay in History.", "Delete voice")) { await api.deleteProfile(id); toast(`Deleted ${p.name}`); go({ page: "voices" }); } };

  return (
    <div className="mx-auto max-w-5xl px-10 pb-16 pt-6">
      {confirmDialog}
      <button className="btn btn-ghost btn-sm -ml-2 mb-5" onClick={() => go({ page: "voices" })}><ArrowLeft size={14} /> Voices</button>

      <div className="card relative overflow-hidden p-7">
        <div className="pointer-events-none absolute inset-0" style={{ background: "radial-gradient(520px 300px at 92% 0%, var(--accent-soft), transparent 75%)" }} />
        <div className="relative flex items-start gap-5">
          <VoiceOrb seed={p.id} size={76} active={busy} />
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex items-center gap-2">
              <span className="eyebrow">{p.designed ? "Designed voice" : "Cloned voice"}</span>
              {p.studio && <span className="chip chip-ember text-[#1a0f07]"><Sparkles size={10} /> Studio restored</span>}
            </div>
            <div className="flex items-center gap-3">
              <VoicePreview profile={p} size={38} />
              <InlineEdit className="min-w-0 flex-1" value={p.name} inputClass="display text-[34px] leading-tight" onSave={(v) => patch({ name: v }, "Name saved")} />
            </div>
            {p.refresh_report && (
              <div className="text-[12px] leading-relaxed text-ok-ink">
                Updated: {p.refresh_report.updated.length} reference clip{p.refresh_report.updated.length === 1 ? "" : "s"} now start and end at natural pauses
                {p.refresh_report.trimmed?.length ? `; clip ${p.refresh_report.trimmed.map((i) => i + 1).join(", ")} ended mid-word, so its unfinished last word was trimmed` : ""}
                {p.refresh_report.kept.length ? `; ${p.refresh_report.kept.length} left as they were` : ""}. Your chosen clip, name and transcript edits are unchanged.
              </div>
            )}
            {p.status === "ready" && (
              <div className="text-[12px] text-fg-3">
                {p.preview ? `Preview: a ${Math.round(p.preview.duration)}s sample spoken by this clone` : "Preview: the reference recording (a sample spoken by the clone is being prepared)"}
              </div>
            )}
            <InlineEdit value={p.description ?? ""} placeholder="Add a description (e.g. calm documentary narrator)" inputClass="text-[13.5px] text-fg-2" onSave={(v) => patch({ description: v }, "Description saved")} />
          </div>
          <div className="flex shrink-0 gap-2">
            {p.status === "ready" && version > 0 && (p.pipeline_version ?? 0) < version && (
              <button className="btn btn-secondary" disabled={!!p.job} title="Re-cut this voice's reference clips at natural pauses. Keeps your chosen clip, transcript edits, name and description." aria-label="Re-cut this voice's reference clips at natural pauses. Keeps your chosen clip, transcript edits, name and description." onClick={async () => {
                try { await api.refreshProfile(id); setNonce((n) => n + 1); toast("Updating voice…", "info"); } catch (e) { toast((e as Error).message, "error"); }
              }}>{p.job ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} Update voice</button>
            )}
            <button className="btn btn-danger" onClick={del}><Trash2 size={15} /> Delete voice</button>
            <button className="btn btn-primary" disabled={p.status !== "ready"} onClick={() => go({ page: "speech", id: p.id })}>Use voice <ArrowRight size={15} /></button>
          </div>
        </div>

        {busy && (
          <div className="relative mt-6">
            <div className="mb-2 flex items-center justify-between text-[13px]">
              <span className="flex items-center gap-2"><Loader2 size={14} className="animate-spin text-ember-ink" /> {p.job?.message || "Waiting in queue…"}</span>
              <span className="font-mono text-[12px] text-fg-3">{Math.round((p.job?.progress ?? 0) * 100)}%</span>
            </div>
            <Progress value={p.job?.progress ?? 0} />
            <p className="mt-3 text-[12.5px] leading-relaxed text-fg-3">Transcribing every word, measuring noise, building a voice fingerprint from all the speech, and choosing the cleanest reference clips. About 20–60 s per 5 minutes of audio.</p>
          </div>
        )}
        {p.status === "error" && (
          <div className="relative mt-5 flex items-center justify-between gap-4 rounded-xl bg-danger/10 px-4 py-3 text-[13px] text-danger-ink">
            {p.error}
            <button className="btn btn-secondary btn-sm" onClick={reanalyze}><RefreshCw size={13} /> Re-analyze</button>
          </div>
        )}
      </div>

      {!busy && <VoiceLanguage p={p} onReanalyze={changeLanguage} onAccent={(accent) => patch({ accent }, "Accent saved")} onCategory={(category) => patch({ category }, "Category saved")} />}

      {p.status === "ready" && p.variants && (
        <>
          <div className="mt-5 grid grid-cols-2 gap-3 md:grid-cols-4">
            <Stat label="Clean speech" value={`${Math.round(p.usable_speech_seconds ?? 0)}s`} hint={`of ${fmtTime(p.duration)} analyzed`} />
            <Stat label="Voice consistency" value={`${Math.round((p.self_similarity ?? 0) * 100)}%`} hint={(p.self_similarity ?? 0) > 0.8 ? "single speaker" : "mixed or noisy"} />
            <Stat label="Room echo & noise" value={p.room_echo_db != null ? echoLabel(p.studio && p.room_echo_after_db != null ? p.room_echo_after_db : p.room_echo_db) : `${Math.round(p.snr_db ?? 0)} dB`}
              hint={p.studio && p.room_echo_db != null && p.room_echo_after_db != null ? `was ${echoLabel(p.room_echo_db).toLowerCase()} before restoration` : p.denoised ? "noise reduced" : "as recorded"} />
            <Stat label="Speaking rate" value={`${Math.round((p.speech_rate_wps ?? 0) * 60)} wpm`} hint="used to catch loops" />
          </div>

          {p.tips?.length ? (
            <div className="mt-4 space-y-1.5 rounded-xl border border-warn/30 bg-warn/[0.06] px-4 py-3 text-[13px] text-warn-ink">
              {p.tips.map((t) => <div key={t} className="flex gap-2"><AlertTriangle size={15} className="mt-0.5 shrink-0" />{t}</div>)}
            </div>
          ) : null}

          <StudioPanel p={p} onRun={async (studio) => {
            if (!(await ask(studio ? "Restore to studio quality?" : "Go back to the original sound?", studio ? "It re-analyzes the recording (about a minute) and picks fresh reference clips." : "It re-analyzes the recording and picks fresh reference clips.", studio ? "Restore" : "Re-analyze"))) return;
            await api.reanalyze(id, false, windowSec, studio); setNonce((n) => n + 1); toast(studio ? "Restoring to studio quality…" : "Re-analyzing with the original sound…", "info");
          }} />

          <section className="mt-10">
            <h2 className="text-[16px] font-semibold">Reference clip</h2>
            <p className="mb-4 mt-1 max-w-2xl text-[13px] leading-relaxed text-fg-3">
              The model copies both the voice and the delivery of this clip, so pick the one that sounds how you want your narration to feel. Options always include the speaker's most expressive and calmest clean moments. With Style exaggeration turned up, the most expressive clip is used automatically.
            </p>
            <div className="space-y-3">
              {p.variants.map((v) => {
                const on = v.index === av;
                return (
                  <div key={v.index} className={`card p-4 transition ${on ? "border-accent/60 shadow-[0_0_0_3px_var(--accent-soft)]" : ""}`}>
                    <div className="mb-3 flex items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <span className={`flex h-5 w-5 items-center justify-center rounded-full border ${on ? "ember border-transparent" : "border-line-strong"}`}>{on && <Check size={11} className="text-[#1a0f07]" strokeWidth={3} />}</span>
                        <span className="text-[13.5px] font-medium">Option {v.index + 1}</span>
                        {v.delivery && <DeliveryChip d={v.delivery} />}
                        <span className="text-[12px] text-fg-3">{fmtTime(v.start)}–{fmtTime(v.end)} · {v.duration.toFixed(1)}s · quality {Math.round(Math.min(1, v.score / 1.3) * 100)}</span>
                      </div>
                      {on ? <span className="chip chip-ember text-[#1a0f07]">In use</span> : <button className="btn btn-secondary btn-sm" onClick={() => patch({ active_variant: v.index }, `Now using option ${v.index + 1}`)}>Use this clip</button>}
                    </div>
                    <Player src={api.profileAudio(p.id, v.file)} height={34} compact />
                    <p className="mt-3 text-[12.5px] leading-relaxed text-fg-2">“{p.ref_text_override?.[String(v.index)] || v.text}”</p>
                  </div>
                );
              })}
            </div>

            <div className="card mt-4 p-5">
              <label className="label" htmlFor="ref-text">Transcript of the clip in use</label>
              <p className="mb-2 text-[12px] text-fg-3">Must match the audio word for word. Fix any names Whisper misheard: a wrong word here is a common cause of odd sounds.</p>
              <textarea id="ref-text" className="field text-[13.5px]" rows={3} value={refText} onChange={(e) => { setRefText(e.target.value); dirtyRef.current = true; }} />
              <div className="mt-3 flex gap-2">
                <button className="btn btn-primary btn-sm" disabled={refText === (p.ref_text_override?.[String(av)] || origText)} onClick={() => { dirtyRef.current = false; patch({ ref_text: refText }, "Transcript saved"); }}><Check size={13} /> Save transcript</button>
                <button className="btn btn-ghost btn-sm" onClick={() => { dirtyRef.current = false; setRefText(p.ref_text_override?.[String(av)] || origText); }}>Revert</button>
              </div>
            </div>
          </section>

          <section className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="card p-5">
              <h3 className="text-[14px] font-semibold">Re-analyze</h3>
              <div className="mt-4">
                <div className="mb-1 flex justify-between text-[13px]"><span>Reference length</span><span className="font-mono text-fg-2">{windowSec}s</span></div>
                <Slider value={windowSec} min={6} max={25} step={1} onChange={setWindowSec} />
                <p className="mt-1 text-[12px] text-fg-3">10–15s suits most models. Longer can help very expressive voices.</p>
              </div>
              <div className="mt-4 flex items-center justify-between text-[13px]">Force noise reduction <Switch label="Force noise reduction" on={denoise} onChange={setDenoise}  /></div>
              <button className="btn btn-secondary btn-sm mt-5" onClick={reanalyze}><RefreshCw size={13} /> Re-analyze voice</button>
            </div>
            <div className="card p-5">
              <h3 className="text-[14px] font-semibold">Source recording</h3>
              <div className="mt-4"><Player src={api.profileAudio(p.id, "clean.wav")} height={34} compact /></div>
              <p className="mt-3 max-h-32 overflow-y-auto text-[12.5px] leading-relaxed text-fg-3">{p.transcript}</p>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

/** The voice's language and accent. The language changes only by re-analyzing: the transcript is redone in it. */
function VoiceLanguage({ p, onReanalyze, onAccent, onCategory }: { p: Profile; onReanalyze: (language: string) => void; onAccent: (accent: string) => void; onCategory: (category: string) => void }) {
  const [next, setNext] = useState<string | null>(null);  // null = not changing
  const cat = useLanguages();
  const langOptions = Object.entries(cat).map(([value, label]) => ({ value, label }));
  const [engines, setEngines] = useState<Engine[]>([]);
  useEffect(() => { api.engines().then(setEngines).catch(() => {}); }, []);
  const name = langName(p.language);
  const speaks = engines.filter((e) => e.kind !== "design" && e.languages.includes(p.language)).map((e) => e.name);
  return (
    <section className="card mt-5 p-5" aria-label="Language, accent and category">
      <div className="flex min-h-[38px] flex-wrap items-center gap-3 text-[13.5px]">
        <span>Language: <b className="font-medium">{name || "Not detected yet"}</b></span>
        {next === null ? (
          <button className="btn btn-ghost btn-sm" onClick={() => setNext(cat[p.language] ? p.language : "")}>Change</button>
        ) : (<>
          <Select label="New language" searchable className="w-48" value={next} onChange={setNext} options={[{ value: "", label: "Detect again" }, ...langOptions]} />
          <button className="btn btn-primary btn-sm" onClick={() => { setNext(null); onReanalyze(next); }}><RefreshCw size={13} /> {next ? `Re-analyze in ${cat[next]}` : "Re-analyze and detect"}</button>
          <button className="btn btn-ghost btn-sm" onClick={() => setNext(null)}>Cancel</button>
        </>)}
      </div>
      {next !== null && <p className="mt-2 text-[12px] text-fg-3">TakeTwo transcribes the recording again and picks fresh reference clips, so transcript edits are reset.</p>}
      {name && engines.length > 0 && !engines.some((e) => e.downloaded && e.languages.includes(p.language)) && (
        <p className="mt-2 flex gap-2 text-[12.5px] text-warn-ink"><AlertTriangle size={15} className="shrink-0" /> {name} works with {speaks.length ? speaks.join(", ") : "no model yet"}.</p>
      )}
      {ACCENTS[p.language] && (
        <div className="mt-4">
          <span className="label">Accent</span>
          <Select label="Accent" className="w-56" value={accentOf(p)} onChange={onAccent} options={accentOptions(p.language)} />
          <p className="mt-1.5 text-[12px] text-fg-3">A label for finding voices. The accent you hear comes from the recording.</p>
        </div>
      )}
      <div className="mt-4">
        <span className="label">Category</span>
        <Select label="Category" className="w-56" value={CATEGORIES.includes(p.category as never) ? p.category! : ""} onChange={onCategory}
          options={[{ value: "", label: categoryOf({ ...p, category: "" }) === "Other" ? "Not set" : `Automatic · ${categoryOf({ ...p, category: "" })}` }, ...CATEGORIES.map((c) => ({ value: c, label: c }))]} />
        <p className="mt-1.5 text-[12px] text-fg-3">What the voice is for. The voice picker on Text to Speech groups voices by it.</p>
      </div>
    </section>
  );
}

function echoLabel(db: number) {
  return db <= -40 ? "Studio clean" : db <= -32 ? "Low" : db <= -26 ? "Noticeable" : "Heavy";
}

function StudioPanel({ p, onRun }: { p: Profile; onRun: (studio: boolean) => void }) {
  if (p.studio)
    return (
      <section className="card mt-5 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 text-[14px] font-semibold"><Sparkles size={15} className="text-ember-ink" /> Studio restored</h3>
            <p className="mt-1 text-[12.5px] text-fg-3">Echo, noise and mic colour were removed before cloning. Compare below.</p>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={() => onRun(false)}>Use original sound instead</button>
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div><div className="mb-2 text-[12px] text-fg-3">Before · as recorded</div><Player src={api.profileAudio(p.id, p.original_file)} height={30} compact /></div>
          <div><div className="mb-2 text-[12px] font-medium text-ember-ink">After · studio restored</div><Player src={api.profileAudio(p.id, "studio.wav")} height={30} compact /></div>
        </div>
      </section>
    );
  const bad = (p.room_echo_db ?? -50) > -32;
  return (
    <section className={`card mt-5 flex flex-wrap items-center justify-between gap-4 p-5 ${bad ? "border-accent/40" : ""}`}>
      <div className="max-w-xl">
        <h3 className="text-[14px] font-semibold">{bad ? "Room echo detected in this recording" : "Want a studio-mic sound?"}</h3>
        <p className="mt-1 text-[12.5px] leading-relaxed text-fg-3">
          Clones copy the room and mic along with the voice, which can sound echoey or robotic. Studio restoration removes echo and noise and rebuilds crisp detail before cloning.
        </p>
      </div>
      <button className="btn btn-ember" onClick={() => onRun(true)}><Sparkles size={15} /> Restore to studio quality</button>
    </section>
  );
}

function DeliveryChip({ d }: { d: "expressive" | "balanced" | "calm" }) {
  const map = { expressive: ["Expressive", "bg-accent-soft text-ember-ink"], balanced: ["Balanced", "bg-surface-2 text-fg-2"], calm: ["Calm", "bg-ok/12 text-ok-ink"] } as const;
  return <span className={`chip ${map[d][1]}`}>{map[d][0]}</span>;
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="card px-4 py-3.5">
      <div className="text-[12px] text-fg-3">{label}</div>
      <div className="mt-1 text-[22px] font-semibold tabular-nums tracking-tight">{value}</div>
      {hint && <div className="text-[12px] text-fg-3">{hint}</div>}
    </div>
  );
}
