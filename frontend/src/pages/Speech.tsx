import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ChevronDown, Drama, FileUp, Loader2, Mic2, Play, RotateCcw, Sparkles, TriangleAlert, Trash2 } from "lucide-react";
import { hasTemperature, accentOf, api, CATEGORIES, categoryOf, ApiError, DEFAULT_VS, fmtDuration, fmtTime, langName, timeAgo, useLanguages, wordCount, type Engine, type Found, type Generation, type Profile, type Settings, type VoiceSettings } from "../api";
import VoiceOrb from "../lib/orb";
import { usePlayer } from "../lib/player";
import { Empty, Segmented, Select, Slider, Switch, useOutside, useToast } from "../components/ui";
import GenerationView from "../components/GenerationView";
import { ModelPicker } from "../components/ModelPicker";
import { isTrained, modelBadge, modelName } from "../tiers";
import Strip from "../components/Strip";
import VoicePreview from "../components/VoicePreview";
import { go } from "../App";

import { DRAFT_KEY, DRAFT_TITLE_KEY, splitName } from "../lib/groups";
const MAX_WORDS = 10_000;
// The model picked for a voice stays with that voice, so Studio picked for a Tagalog voice doesn't switch every English voice to Studio.
const ENGINE_KEY = "tt-voice-engine";
const savedEngines = (): Record<string, string> => { try { return JSON.parse(localStorage.getItem(ENGINE_KEY) || "{}"); } catch { return {}; } };
const rememberEngine = (pid: string, eid: string) => { try { localStorage.setItem(ENGINE_KEY, JSON.stringify({ ...savedEngines(), [pid]: eid })); } catch { /* private mode */ } };
const engineFor = (p: Profile | undefined, e: Engine[], s: Settings) => {
  const want = (p && savedEngines()[p.id]) || p?.default_engine || s.default_engine;
  return e.some((x) => x.id === want) ? want : "qwen3-tts-1.7b";  // a removed trained model falls back to Steady
};
// rough wall-clock seconds of rendering (incl. QC) per second of audio, per engine
const RENDER_FACTOR: Record<string, number> = { "qwen3-tts-1.7b": 1.7, "qwen3-tts-0.6b": 1.1, voxcpm2: 4.5, chatterbox: 1.4, "chatterbox-multilingual": 1.5, "fish-s2-pro": 3, omnivoice: 1.4 };

// Direction tags the engine understands (mirror of backend/app/direction.py)
const TAGS: [string, string][] = [
  ["whispers", "Whispered, breathy"], ["softly", "Soft and gentle"], ["excited", "Energetic, upbeat"], ["happy", "Smiling"],
  ["sad", "Subdued"], ["angry", "Intense"], ["serious", "Firm"], ["calm", "Unhurried"], ["laughing", "Laughing as it speaks"],
  ["fast", "A little faster"], ["slow", "Slower, deliberate"], ["short pause", "A brief silence (0.4 s)"], ["pause", "A short silence (0.8 s)"], ["long pause", "A long silence (1.6 s)"],
];
// Any bracket of plain words is a direction, except sound effects and stage directions (mirror of backend/app/direction.py)
const NOT_SPOKEN = /\b(standing|sitting|walking|music|applause|gunshot|explosion|door|footsteps|background|scene|camera|sfx)\b/i;
const hasDirection = (t: string) => [...t.matchAll(/\[\s*([A-Za-z][A-Za-z ,'\u2019-]{0,59}?)\s*\]/g)].some((m) => !NOT_SPOKEN.test(m[1]));
// For any AI assistant: it may add direction, never change a spoken word.
const DIRECTION_PROMPT = `Add TakeTwo direction tags and punctuation to the script below. Do not change, add, remove or reorder a single spoken word.
Use only these forms: a short descriptive tag in square brackets before the words it applies to, such as [whispers], [low, steady voice] or [warm, conversational tone]; stack tags by writing them side by side, such as [annoyed] [under his breath]; [short pause], [pause] or [long pause] for silence; "..." for weight or hesitation; ALL CAPS for stress on a word. A tag lasts to the end of its sentence. Use tags sparingly, only where they help. Do not add sound effects, music or stage directions.
Output only the script.

Script:
`;

function DirectionMenu({ disabled, onPick }: { disabled: boolean; onPick: (tag: string) => void }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [how, setHow] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useOutside(ref, () => setOpen(false));
  const items = () => [...(list.current?.querySelectorAll<HTMLButtonElement>("[role=menuitem]") ?? [])];
  const move = (d: number) => { const els = items(); const at = els.indexOf(document.activeElement as HTMLButtonElement); els[(at + d + els.length) % els.length]?.focus(); };
  useEffect(() => { if (open) requestAnimationFrame(() => items()[0]?.focus()); }, [open]);
  const close = () => { setOpen(false); trigger.current?.focus(); };
  return (
    <div ref={ref} className="relative">
      <button ref={trigger} type="button" className="btn btn-ghost btn-sm" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); } }}><Drama size={14} /> Direction</button>
      {open && (
        <div ref={list} role="menu" aria-label="Direction tags"
          onKeyDown={(e) => {
            if (e.key === "Escape") { e.preventDefault(); close(); }
            else if (e.key === "ArrowDown") { e.preventDefault(); move(1); }
            else if (e.key === "ArrowUp") { e.preventDefault(); move(-1); }
            else if (e.key === "Tab") setOpen(false);
          }}
          className="animate-rise absolute right-0 z-50 mt-1.5 max-h-[min(70vh,640px)] w-[320px] overflow-y-auto rounded-xl border border-line-strong bg-surface p-1.5 shadow-float">
          <p className="px-2.5 pb-1.5 pt-1 text-[12px] leading-snug text-fg-3">Use sparingly. Tags work on models that follow direction (Studio).</p>
          {TAGS.map(([tag, help]) => (
            <button key={tag} type="button" role="menuitem" onClick={() => { onPick(tag); close(); }}
              className="flex w-full items-baseline gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition hover:bg-surface-2">
              <code className="shrink-0 text-fg">[{tag}]</code><span className="min-w-0 truncate text-[12px] text-fg-3">{help}</span>
            </button>
          ))}
          <div className="mt-1 border-t border-line pt-1">
            <button type="button" role="menuitem" aria-expanded={how} onClick={() => setHow((x) => !x)}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-[13px] transition hover:bg-surface-2">
              How direction works <ChevronDown size={13} aria-hidden="true" className={`transition ${how ? "rotate-180" : ""}`} />
            </button>
            {how && (
              <ul className="space-y-1.5 px-2.5 pb-2 pt-1 text-[12px] leading-snug text-fg-2">
                <li><b className="font-medium text-fg">Match the voice.</b> Direction works best when it fits the recording. A calm recording won't shout as cleanly as an energetic one.</li>
                <li><b className="font-medium text-fg">Be specific.</b> <code>[low, gravelly voice]</code> beats <code>[interesting]</code>. Any short description in brackets works, up to 60 characters.</li>
                <li><b className="font-medium text-fg">Stack tags.</b> <code>[annoyed] [under his breath]</code> become one direction, in that order.</li>
                <li><b className="font-medium text-fg">Punctuation.</b> <code>...</code> adds weight or hesitation, and ALL CAPS stresses a word.</li>
                <li><b className="font-medium text-fg">Pauses.</b> <code>[short pause]</code>, <code>[pause]</code> and <code>[long pause]</code> add silence.</li>
                <li><b className="font-medium text-fg">Pronunciation.</b> Models don't read phonetic symbols. Add the word to the pronunciation list in Settings with a respelling instead.</li>
                <li><b className="font-medium text-fg">Models.</b> Studio (VoxCPM2) follows direction. Sounds like <code>[sigh]</code> or <code>[chuckle]</code> aren't real sounds here; they only describe how the sentence is spoken. Sound effects and stage directions are left out. Other models ignore direction.</li>
              </ul>
            )}
            <button type="button" role="menuitem"
              onClick={() => { navigator.clipboard.writeText(DIRECTION_PROMPT).then(() => toast("Direction prompt copied. Paste it into any AI assistant with your script.", "info"), () => toast("Couldn't copy it", "error")); close(); }}
              className="flex w-full items-baseline gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-[13px] transition hover:bg-surface-2">
              Copy direction prompt <span className="min-w-0 truncate text-[12px] text-fg-3">for an AI assistant</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function SpeechPage({ id }: { id?: string }) {
  const toast = useToast();
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [engines, setEngines] = useState<Engine[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [profileId, setProfileId] = useState("");
  const [engineId, setEngineId] = useState("");
  const [lang, setLang] = useState("");  // the narration language; follows the voice until chosen
  const catalog = useLanguages();
  const [text, setText] = useState(() => { try { return localStorage.getItem(DRAFT_KEY) ?? ""; } catch { return ""; } });
  const [title, setTitle] = useState(() => { try { return localStorage.getItem(DRAFT_TITLE_KEY) ?? ""; } catch { return ""; } });
  const [direction, setDirection] = useState("");
  const [showTone, setShowTone] = useState(false);
  const [showModel, setShowModel] = useState(false);
  const [picker, setPicker] = useState(false);
  const modelBtn = useRef<HTMLButtonElement>(null);
  const [already, setAlready] = useState<Found | null>(null);
  const [alreadyPart, setAlreadyPart] = useState<number | null>(null);
  const [gen, setGen] = useState<Generation | null>(null);
  const [params, setParams] = useState<Record<string, number>>({});
  const [speed, setSpeed] = useState(1);
  const [vs, setVs] = useState<VoiceSettings>(DEFAULT_VS);
  const [showAdv, setShowAdv] = useState(false);
  const [genId, setGenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"settings" | "history">("settings");
  const [drag, setDrag] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const scriptRef = useRef<HTMLTextAreaElement>(null);
  const resultRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    Promise.all([api.profiles(), api.engines(), api.settings()]).then(([p, e, s]) => {
      const ready = p.filter((x) => x.status === "ready");
      setProfiles(ready);
      setEngines(e.filter((x) => x.kind !== "design"));
      setSettings(s);
      const pick = ready.find((x) => x.id === id) ?? ready[0];
      if (pick) setProfileId(pick.id);
      setEngineId(engineFor(pick, e, s));
    });
  }, [id]);
  useEffect(() => { try { localStorage.setItem(DRAFT_KEY, text); } catch { /* ignore */ } }, [text]);
  useEffect(() => { try { localStorage.setItem(DRAFT_TITLE_KEY, title); } catch { /* ignore */ } }, [title]);
  // Same script already narrated in this voice? Say so before a second render is started.
  useEffect(() => {
    setAlready(null);
    if (!profileId || wordCount(text) < 3) return;
    const t = setTimeout(() => {
      api.findNarrations({ same_script: text, voice: profileId, limit: 1 }).then((r) => setAlready(r[0] ?? null)).catch(() => {});
    }, 600);
    return () => clearTimeout(t);
  }, [text, profileId]);
  useEffect(() => {
    setAlreadyPart(null);
    if (already?.outcome === "needs_listen") api.generation(already.id).then((g) => setAlreadyPart(g.review?.[0]?.part ?? null)).catch(() => {});
  }, [already]);
  // the narration started here, followed while it speaks so the footer can show its parts
  useEffect(() => {
    setGen(null);
    if (!genId) return;
    let alive = true, t: number;
    const tick = () => api.generation(genId).then((g) => {
      if (!alive) return;
      setGen(g);
      if (g.job || g.status === "running" || g.status === "queued") t = window.setTimeout(tick, 1500);
    }).catch(() => { if (alive) t = window.setTimeout(tick, 3000); });
    tick();
    return () => { alive = false; clearTimeout(t); };
  }, [genId]);
  useEffect(() => setParams({}), [engineId]);
  // voice settings are remembered per voice, like ElevenLabs
  useEffect(() => {
    if (!profileId) return;
    try { setVs({ ...DEFAULT_VS, ...JSON.parse(localStorage.getItem(`vf-vs-${profileId}`) || "{}") }); } catch { setVs(DEFAULT_VS); }
  }, [profileId]);
  const updateVs = (patch: Partial<VoiceSettings>) => {
    const n = { ...vs, ...patch };
    setVs(n);
    try { localStorage.setItem(`vf-vs-${profileId}`, JSON.stringify(n)); } catch { /* ignore */ }
  };

  const reloadEngines = useCallback(() => api.engines().then((e) => setEngines(e.filter((x) => x.kind !== "design"))), []);
  const engine = engines.find((e) => e.id === engineId);
  const showStability = hasTemperature(engine);  // engines without a temperature ignore the Stability slider
  const profile = profiles?.find((p) => p.id === profileId);
  const voiceLang = profile?.language || "en";
  useEffect(() => setLang(voiceLang), [profileId, voiceLang]);
  const language = lang || voiceLang;
  const langWord = langName(language);
  const speaks = (e: Engine) => e.languages.includes(language);
  const directed = hasDirection(text) || !!direction.trim();
  const director = engines.find((e) => e.follows_direction && e.id === "voxcpm2") ?? engines.find((e) => e.follows_direction);
  const insertTag = (tag: string) => {
    const el = scriptRef.current;
    const at = el?.selectionStart ?? text.length, to = el?.selectionEnd ?? at;
    const ins = `[${tag}] `;
    setText(text.slice(0, at) + ins + text.slice(to));
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + ins.length, at + ins.length); });
  };
  // a downloaded model that speaks it, a recommended one first (Studio over OmniVoice for Filipino), else the smallest
  const suggestion = engines.filter(speaks).sort((a, b) => Number(b.downloaded) - Number(a.downloaded) || Number(b.recommended) - Number(a.recommended) || a.size_gb - b.size_gb)[0];
  const words = useMemo(() => wordCount(text), [text]);
  const audioSec = words / (profile?.speech_rate_wps ?? 2.6) / speed * 1.12; // + pauses
  const renderSec = audioSec * (RENDER_FACTOR[engine && isTrained(engine) ? engine.family : engineId] ?? 2);
  const parts = Math.max(1, Math.ceil(text.length / (settings?.max_chunk_chars ?? 220)));
  const over = words > MAX_WORDS;
  const running = !!gen && (!!gen.job || gen.status === "running" || gen.status === "queued");
  const parts_ = gen?.chunks ?? [];
  const doneParts = parts_.filter((c) => c.status === "ok" || c.status === "flagged").length;

  const start = useCallback(async () => {
    if (!profile || !engine || !text.trim() || over || running) return;
    setBusy(true);
    try {
      const g = await api.generate({ profile_id: profile.id, text, title: title.trim() || undefined, engine: engine.id, language, params, speed, voice_settings: vs, direction: direction.trim() || undefined });
      setGenId(g.id);
      g.direction_warnings?.forEach((w) => toast(w, "info"));
      setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 100);
    } catch (e) {
      const dup = e instanceof ApiError && typeof e.detail === "object" && e.detail ? e.detail.duplicate_of : undefined;
      if (dup) {
        // Not added twice: show the copy that is already queued or rendering.
        setGenId(dup);
        toast("Already in the queue. It wasn't added twice.", "info");
        setTimeout(() => resultRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 100);
      } else {
        toast((e as Error).message, "error");
      }
    } finally {
      setBusy(false);
    }
  }, [profile, engine, language, text, title, direction, over, running, params, speed, vs, toast]);

  useEffect(() => {
    const k = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter") { e.preventDefault(); start(); } };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [start]);

  const importFile = async (f: File) => {
    if (!/\.(txt|md|markdown|text|srt)$/i.test(f.name) && !f.type.startsWith("text/")) {
      toast("Import a .txt or .md file (for Word/Docs, copy and paste the text).", "error");
      return;
    }
    let t = await f.text();
    if (/\.srt$/i.test(f.name)) t = t.replace(/^\d+\s*$/gm, "").replace(/^[\d:,]+ --> [\d:,]+\s*$/gm, "").replace(/\n{2,}/g, "\n");
    const { text: fixed, joined } = unwrapLines(t.trim());
    setText(fixed);
    toast(`Imported ${f.name} · ${wordCount(fixed).toLocaleString()} words${joined ? ` · joined ${joined} broken lines` : ""}`);
  };

  if (profiles && !profiles.length)
    return (
      <div className="mx-auto max-w-xl px-10 py-24">
        <Empty icon={<Mic2 size={22} />} title="Clone a voice first" body="Upload up to 5 minutes of speech and TakeTwo will learn it, or design one from a description."
          action={<div className="flex gap-2"><button className="btn btn-primary" onClick={() => go({ page: "voices", id: "new" })}>Clone a voice</button><button className="btn btn-secondary" onClick={() => go({ page: "design" })}>Design a voice</button></div>} />
      </div>
    );

  const order = (p: Profile) => { const i = (CATEGORIES as readonly string[]).indexOf(categoryOf(p)); return i < 0 ? CATEGORIES.length : i; };
  const voiceOptions = [...(profiles ?? [])].sort((a, b) => order(a) - order(b)).map((p) => ({
    value: p.id, label: splitName(p.name).name, text: p.name, group: categoryOf(p),
    hint: [langName(p.language), accentOf(p), splitName(p.name, p.description).desc || `${fmtTime(p.usable_speech_seconds ?? 0)} of clean speech`].filter(Boolean).join(" · "),
    icon: <VoiceOrb seed={p.id} size={26} />, trailing: <VoicePreview profile={p} size={28} />,
  }));

  const langOptions = Object.entries({ ...catalog, [language]: catalog[language] ?? langWord }).map(([value, label]) => ({ value, label: value === voiceLang ? `${label} · voice's language` : label }));
  const delivery = (profile?.variants?.find((v) => v.index === profile.active_variant) ?? profile?.variants?.[0])?.delivery ?? "balanced";
  const wpm = Math.round((profile?.speech_rate_wps ?? 2.6) * 60);
  const said = already ? new Date(already.created * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "";
  const attempts = settings?.max_attempts ?? 4;

  return (
    <div className="-mt-3 flex min-h-full flex-1 text-[13.5px] leading-[1.45]">
      {/* ---------------------------------------------------------- editor */}
      <div className="flex min-w-0 max-w-[840px] flex-1 flex-col px-10 pb-8 pt-9 max-[1260px]:pr-7">
        <div className="flex items-end justify-between gap-6">
          <h1 className="display text-[36px] leading-[1.1]">Text to <em>Speech</em></h1>
          <div className="flex gap-2">
            <input ref={fileRef} type="file" accept=".txt,.md,.markdown,.srt,text/*" className="hidden" onChange={(e) => e.target.files?.[0] && importFile(e.target.files[0])} />
            <button className="btn btn-ghost btn-sm" onClick={() => fileRef.current?.click()}><FileUp size={14} /> Import script</button>
            <DirectionMenu disabled={running} onPick={insertTag} />
            <button className="btn btn-ghost btn-sm" disabled={running || (!text && !title)} onClick={() => {
              const was = { text, title };
              setText(""); setTitle("");
              toast("Script cleared", "info", { action: { label: "Undo", run: () => { setText(was.text); setTitle(was.title); } } });
            }}><Trash2 size={14} /> Clear</button>
          </div>
        </div>

        <div
          className={`sheet mt-6 flex flex-1 flex-col rounded-[14px] border bg-surface shadow-soft ${drag ? "border-accent" : "border-line"}`}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
          onDragLeave={() => setDrag(false)}
          onDrop={(e) => { e.preventDefault(); setDrag(false); if (e.dataTransfer.files[0]) importFile(e.dataTransfer.files[0]); }}
        >
          <div className="flex h-[52px] items-center gap-3 border-b border-line px-[22px]">
            <label htmlFor="script-title" className="text-[12.5px] font-medium text-fg-2">Title</label>
            <input id="script-title" className="h-full min-w-0 flex-1 bg-transparent focus-visible:!outline-none text-[15px] font-medium text-fg placeholder:font-normal placeholder:text-fg-3"
              placeholder="Optional. Uses the first words if you leave it empty." value={title} maxLength={120} readOnly={running} onChange={(e) => setTitle(e.target.value)} />
          </div>
          <label htmlFor="script-text" className="sr-only">Script</label>
          <textarea
            ref={scriptRef}
            id="script-text"
            className="block min-h-[300px] w-full flex-1 resize-none bg-transparent focus-visible:!outline-none px-[22px] pb-4 pt-5 text-[16px] leading-[1.65] text-fg placeholder:text-fg-3"
            placeholder="Paste or drop your script here. Up to 10,000 words."
            value={text}
            readOnly={running}
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              const pasted = e.clipboardData.getData("text/plain");
              const { text: fixed, joined } = unwrapLines(pasted);
              if (!joined) return;
              e.preventDefault();
              const el = e.currentTarget;
              const next = text.slice(0, el.selectionStart) + fixed + text.slice(el.selectionEnd);
              setText(next);
              toast(`Joined ${joined} line break${joined > 1 ? "s" : ""} that split sentences (from the copied text), so there are no odd pauses.`, "info");
            }}
          />
          {already && !running && (
            <div className={`mx-3.5 mb-3.5 flex items-center gap-2.5 rounded-[10px] border py-[9px] pl-3 pr-[9px] text-[13px] ${alreadyPart ? "border-warn/40 bg-warn/[0.08]" : "border-line bg-surface-2"}`} role="status">
              {alreadyPart && <TriangleAlert size={16} aria-hidden="true" className="shrink-0 text-warn-ink" />}
              <span className="flex-1">You narrated this on {said} in {already.voice}.{alreadyPart ? <> <b>Part {alreadyPart} still needs review.</b></> : ""}</span>
              <button className="btn btn-secondary btn-sm" onClick={() => go({ page: "history", id: already.id })}>{alreadyPart ? `Review part ${alreadyPart}` : "Open it"}</button>
            </div>
          )}
          <div className="flex min-h-16 flex-wrap items-center gap-x-[18px] gap-y-2.5 border-t border-line py-3 pl-[22px] pr-3.5 text-[13px] text-fg-2">
            {running ? <>
              <Strip parts={parts_.map((c) => c.dur ?? 1)} done={doneParts - 1} cur={gen?.status === "running" && doneParts < parts_.length ? doneParts : -1} />
              <span className="tabular-nums" role="status">
                Speaking part {Math.min(doneParts + 1, parts_.length || 1)} of {parts_.length || 1}
                {parts_[doneParts]?.attempts?.length ? ` · take ${parts_[doneParts].attempts!.length + 1}` : ""}{gen?.eta ? ` · about ${fmtTime(gen.eta)} left` : ""}
              </span>
              <div className="ml-auto flex items-center gap-3">
                <button className="btn btn-secondary" onClick={async () => { try { await api.cancel(genId!); } catch (e) { toast((e as Error).message, "error"); } }}>Stop</button>
              </div>
            </> : <>
              <span className="tabular-nums"><b className={`font-medium ${over ? "text-danger-ink" : "text-fg"}`}>{words.toLocaleString()}</b> / 10,000 words</span>
              {over ? <span role="status" className="text-danger-ink">{(words - MAX_WORDS).toLocaleString()} words over the limit. Split it into two narrations.</span>
                : <span className="tabular-nums" role="status">{words ? <>About {fmtTime(audioSec)} of audio · {parts} {parts === 1 ? "part" : "parts"} · {fmtTime(renderSec)} to render</> : "Paste a script to see its length and render time."}</span>}
              <div className="ml-auto flex items-center gap-3">
                {profile && (
                  <span className="flex max-w-[190px] items-center gap-[7px] font-medium text-fg">
                    <VoiceOrb seed={profile.id} size={20} active={busy} />
                    <span className="truncate" title={profile.name}><span className="sr-only">Voice: </span>{splitName(profile.name).name}</span>
                  </span>
                )}
                <button className="btn btn-ember btn-lg !h-10 !rounded-[11px] !pl-[18px] !pr-4 !text-[14px]" disabled={!text.trim() || !profile || busy || over} onClick={start}>
                  {busy ? <Loader2 size={16} className="animate-spin" /> : <Sparkles size={16} />} {already ? "Narrate again" : "Narrate"}
                  <kbd className="key">⌘↵</kbd>
                </button>
              </div>
            </>}
          </div>
        </div>

        {engine && !speaks(engine) && (
          <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-[22px] text-[12.5px] text-warn-ink" role="status">
            <span>{engine.name} doesn't speak {langWord}.{suggestion ? ` ${suggestion.name} does${suggestion.downloaded ? "" : ` (${suggestion.size_gb} GB download)`}.` : " No listed model does."}</span>
            {suggestion && <button className="btn btn-secondary btn-sm" onClick={() => setEngineId(suggestion.id)}>Use {suggestion.name}</button>}
          </p>
        )}
        {engine && directed && !engine.follows_direction && (
          <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 px-[22px] text-[12.5px] text-warn-ink" role="status">
            <span>{engine.name.replace(/ \(.*/, "")} ignores direction.{director ? ` ${director.name.replace(/ \(.*/, "")} follows it${director.downloaded ? "" : ` (${director.size_gb} GB download)`}.` : ""}</span>
            {director && <button className="btn btn-secondary btn-sm" onClick={() => setEngineId(director.id)}>Use {director.name.replace(/ \(.*/, "")}</button>}
          </p>
        )}
        <p className="mt-3.5 max-w-[76ch] px-[22px] text-[12.5px] leading-[1.6] text-fg-2">
          Long scripts are split into parts at sentence boundaries. Each part gets up to {attempts} takes and must pass the checks: at most {Math.round((settings?.max_wer ?? 0.12) * 100)}% word errors, no cut-off ending, no gaps or noise bursts{vs.style >= 0.3 && (settings?.compare_takes ?? 1) > 1 ? ", and takes that keep the reference's liveliness are preferred" : ""}. A part that still fails waits for you under Needs review.
        </p>
        {engine && !engine.downloaded && (
          <p className="mt-3 px-[22px] text-[12.5px] text-fg-3">{engine.name} downloads once ({engine.size_gb} GB) on first use, then works offline.</p>
        )}

        <div ref={resultRef} className="scroll-mt-6">
          {genId && <div className="mt-8"><GenerationView id={genId} /></div>}
        </div>
      </div>

      {/* ---------------------------------------------------------- side panel */}
      <aside aria-label="Narration settings" className="sticky top-0 h-screen w-[328px] shrink-0 overflow-y-auto border-l border-line bg-panel px-5 pb-24 pt-6 max-[1260px]:w-[312px]">
        <div className="mb-5"><Segmented value={tab} onChange={setTab} options={[{ value: "settings", label: "Settings" }, { value: "history", label: "History" }]} /></div>
        {tab === "settings" ? (
          <div className="space-y-[22px]">
            <div>
              <span className="label" id="voice-label">Voice</span>
              <Select value={profileId} options={voiceOptions} onChange={(v) => { setProfileId(v); if (settings) setEngineId(engineFor(profiles?.find((x) => x.id === v), engines, settings)); }} placeholder="Choose a voice" label="Voice" searchable className="[&>.field]:!h-[46px] [&>.field]:!rounded-[11px]" />
              {profile && <p className="mt-[7px] text-[12.5px] tabular-nums text-fg-2">{fmtTime(profile.usable_speech_seconds ?? 0)} of clean speech · {delivery} delivery</p>}
            </div>
            <div>
              <span className="label">Language</span>
              <Select value={language} options={langOptions} onChange={setLang} label="Language" searchable />
              <p className="mt-[7px] text-[12.5px] text-fg-2">The language of the script, and the language each take is checked in. The voice's own language keeps its recorded accent; another language aims for fluent speech and the accent may shift.</p>
            </div>
            <SliderRow label="Speed" value={speed} min={0.7} max={1.3} step={0.05} fmt={(v) => <><b className="font-medium text-fg">{v.toFixed(2)}×</b> · about {Math.round(wpm * v)} wpm</>} onChange={setSpeed} left="Slower" mid="1.00×" right="Faster" />
            <div>
              <label className="label" htmlFor="direction-line">Direction</label>
              <input id="direction-line" className="field w-full" maxLength={80} placeholder="e.g. warm bedtime storyteller, unhurried" value={direction} onChange={(e) => setDirection(e.target.value)} />
              <p className="mt-[7px] text-[12.5px] text-fg-2">How every part should sound. Only models that follow direction use it.</p>
            </div>
            <Disclosure id="tone" title="Delivery & tone" open={showTone} onToggle={() => setShowTone((x) => !x)}
              summary={`${showStability ? `${pct(vs.stability)} stable · ` : ""}${pct(vs.similarity)} similar${vs.style ? ` · style ${pct(vs.style)}` : ""}${vs.mic_match ? " · mic match" : ""}${vs.studio_finish ? " · studio finish" : ""}`}>
              <div className="space-y-[18px]">
                {showStability && <SliderRow label="Stability" value={vs.stability} min={0} max={1} step={0.05} fmt={pct} onChange={(v) => updateVs({ stability: v })} left="More variable" right="More stable"
                  help="Lower gives a livelier, more varied read. Higher keeps every line even and consistent." />}
                <SliderRow label="Similarity" value={vs.similarity} min={0} max={1} step={0.05} fmt={pct} onChange={(v) => updateVs({ similarity: v })} left="Low" right="High"
                  help={`Higher stays closer to the recording; lower leaves the voice more natural flexibility. Every part must match the voice fingerprint by at least ${Math.round((0.7 + 0.2 * vs.similarity) * 100)}% or it is re-recorded.`} />
                <SliderRow label="Style exaggeration" value={vs.style} min={0} max={1} step={0.05} fmt={pct} onChange={(v) => updateVs({ style: v })} left="None" right="Exaggerated"
                  help={styleHelp(vs.style, profile, engine)} />
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-medium">Mic match</div>
                    <p className="mt-0.5 text-[12.5px] leading-snug text-fg-2">EQ the result to the tone of the original recording (warmth, presence, air), so it sounds like the same mic.</p>
                  </div>
                  <Switch on={vs.mic_match} onChange={(v) => updateVs({ mic_match: v })} label="Mic match" />
                </div>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <div className="text-[13px] font-medium">Studio finish</div>
                    <p className="mt-0.5 text-[12.5px] leading-snug text-fg-2">Broadcast polish: rumble cut, de-essing and gentle compression for an even, radio-ready voice.</p>
                  </div>
                  <Switch on={vs.studio_finish} onChange={(v) => updateVs({ studio_finish: v })} label="Studio finish" />
                </div>
                {profile && !profile.studio && (
                  <button onClick={() => go({ page: "voices", id: profile.id })} className="w-full rounded-xl border border-accent/40 bg-accent-soft px-3.5 py-3 text-left text-[12.5px] leading-snug text-fg-2 transition hover:border-accent">
                    <span className="font-medium text-fg">Hearing echo or a robotic edge?</span> This voice was cloned from the raw recording. Restore it to studio quality on its voice page →
                  </button>
                )}
              </div>
            </Disclosure>
            <Disclosure id="model" title="Model" open={showModel} onToggle={() => setShowModel((x) => !x)}
              summary={engine ? modelName(engine) : "Choose a model"}>
              <div className="space-y-[18px]">
                <div>
                  <label className="label" id="model-label">Model</label>
                  <button ref={modelBtn} type="button" aria-haspopup="dialog" aria-labelledby="model-label model-trigger" id="model-trigger" className="field flex items-center gap-2.5 text-left" onClick={() => setPicker(true)}>
                    <span className="min-w-0 flex-1 truncate">{engine ? modelName(engine) : "Choose a model"}</span>
                    {engine && modelBadge(engine) && <span className="chip bg-surface-2 text-fg-2">{modelBadge(engine)}</span>}
                    <ChevronDown size={15} aria-hidden="true" className="shrink-0 text-fg-3" />
                  </button>
                  <ModelPicker open={picker} onClose={() => setPicker(false)} engines={engines} value={engineId} lang={language} onChange={reloadEngines}
                    onPick={(id) => { setEngineId(id); if (profileId) rememberEngine(profileId, id); }} />
                  {engine && <p className="mt-2 text-[12.5px] leading-relaxed text-fg-2">{engine.description}</p>}
                </div>
                {engine && engine.params.length > 0 && (
                  <div>
                    <button className="btn btn-secondary btn-sm" aria-expanded={showAdv} onClick={() => setShowAdv((x) => !x)}>Advanced model controls <ChevronDown size={13} className={`transition ${showAdv ? "rotate-180" : ""}`} /></button>
                    {showAdv && (
                      <div className="mt-3 space-y-4">
                        <p className="text-[12.5px] text-fg-2">Only change these to override the sliders above.</p>
                        {engine.params.map((p) => (
                          <SliderRow key={p.key} label={p.label} value={params[p.key] ?? p.default} min={p.min} max={p.max} step={p.step}
                            fmt={(v) => (Number.isInteger(p.step) ? String(v) : v.toFixed(2)) + (params[p.key] == null ? " · auto" : "")}
                            onChange={(v) => setParams({ ...params, [p.key]: v })} />
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </Disclosure>
            <button className="btn btn-ghost btn-sm -ml-2.5" onClick={() => { setParams({}); setSpeed(1); updateVs(DEFAULT_VS); }}><RotateCcw size={13} /> Reset to defaults</button>
          </div>
        ) : (
          <SideHistory onOpen={setGenId} />
        )}
      </aside>
    </div>
  );
}

/** A collapsed section whose summary line shows the current values. */
function Disclosure({ id, title, summary, open, onToggle, children }: { id: string; title: string; summary: string; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <div className="rounded-[11px] border border-line bg-surface">
      <button className="flex w-full items-center gap-2.5 rounded-[11px] px-3 py-2.5 text-left" aria-expanded={open} aria-controls={id} onClick={onToggle}>
        <span className="min-w-0 flex-1">
          <b className="block text-[13px] font-medium">{title}</b>
          <small className="mt-px block text-[12.5px] text-fg-2">{summary}</small>
        </span>
        <ChevronDown size={15} className={`shrink-0 text-fg-2 transition ${open ? "rotate-180" : ""}`} />
      </button>
      {open && <div id={id} className="border-t border-line px-3 pb-4 pt-3.5">{children}</div>}
    </div>
  );
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

function styleHelp(style: number, profile: Profile | undefined, engine: Engine | undefined) {
  const vs = profile?.variants ?? [];
  const hasTags = vs.some((v) => v.delivery);
  const loose = hasTemperature(engine);
  const base = style < 0.2
    ? "Uses the reference clip you picked for this voice, delivered as recorded."
    : !loose
      ? "Only changes the reference clip, to one rated livelier if the voice has one. That doesn't always sound livelier."
      : style < 0.5
        ? "Moves to a livelier reference clip and loosens the read for more emotion."
        : "Uses your most expressive reference clip and a looser, more emotional read.";
  const extra = engine?.id.startsWith("chatterbox") ? " Also drives Chatterbox's built-in emotion intensity." : "";
  const note = !hasTags && style >= 0.2 ? " (Delivery tags are added to this voice on first use.)" : "";
  return base + extra + note;
}

// Mirror of the engine's line-unwrapping, so pasted PDF/Docs text is fixed visibly.
const TERMINAL = /[.!?:;"')\]]$/;
export function unwrapLines(t: string): { text: string; joined: number } {
  let joined = 0;
  const blocks = t.replace(/\r\n?/g, "\n").split(/\n\s*\n/).map((block) => {
    const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
    let out = "";
    for (const ln of lines) {
      if (!out) { out = ln; continue; }
      const prev = out.slice(out.lastIndexOf("\n") + 1);
      const heading = prev.length < 50 && /^[A-Z]/.test(ln) && !/[,-]$/.test(prev);
      if (TERMINAL.test(prev) || heading) { out += "\n" + ln; continue; }
      joined++;
      if (prev.endsWith("-")) out = /^[a-z]/.test(ln) ? out.slice(0, -1) + ln : out + ln;
      else out += " " + ln;
    }
    return out;
  });
  return { text: blocks.filter(Boolean).join("\n\n"), joined };
}

function SliderRow({ label, value, min, max, step, fmt, onChange, help, left, mid, right }: { label: string; value: number; min: number; max: number; step: number; fmt: (v: number) => ReactNode; onChange: (v: number) => void; help?: string; left?: string; mid?: string; right?: string }) {
  return (
    <div>
      <div className="mb-1 flex items-baseline justify-between">
        <span className="text-[13px] font-medium">{label}</span>
        <span className="text-[12.5px] tabular-nums text-fg-2">{fmt(value)}</span>
      </div>
      <Slider label={label} value={value} min={min} max={max} step={step} onChange={onChange} />
      {(left || right) && <div className="flex justify-between text-[12px] text-fg-3"><span>{left}</span>{mid && <span>{mid}</span>}<span>{right}</span></div>}
      {help && <p className="mt-1 text-[12.5px] leading-snug text-fg-2">{help}</p>}
    </div>
  );
}

function SideHistory({ onOpen }: { onOpen: (id: string) => void }) {
  const [items, setItems] = useState<Generation[]>([]);
  const player = usePlayer();
  useEffect(() => { api.generations().then((g) => setItems(g.slice(0, 25))); }, []);
  if (!items.length) return <p className="text-[13px] text-fg-3">Nothing generated yet.</p>;
  return (
    <div className="-mx-2 space-y-0.5">
      {items.map((g) => (
        <div key={g.id} className="group flex items-center gap-3 rounded-xl px-2 py-2 transition hover:bg-surface">
          <button className="icon-btn" aria-label={`Play ${g.title || "narration"}`}
            disabled={g.status !== "done"}
            onClick={() => player.play({ src: api.audioUrl(g.id, "wav", Math.round(g.updated)), title: g.title || g.profile_name, subtitle: g.profile_name, seed: g.profile_id, download: api.audioUrl(g.id, "mp3") + "&download=true" })}
          >
            <Play size={14} fill="currentColor" />
          </button>
          <button className="min-w-0 flex-1 text-left" onClick={() => onOpen(g.id)}>
            <div className="truncate text-[12.5px]">{g.title || g.text_preview}</div>
            <div className="text-[12px] text-fg-2">{g.status === "done" ? (g.outcome === "needs_listen" ? "Needs review" : fmtDuration(g.duration)) : g.status === "cancelled" || g.status === "interrupted" ? "Stopped" : g.status === "error" ? "Didn't finish" : "Speaking"} · {timeAgo(g.created)}</div>
          </button>
        </div>
      ))}
    </div>
  );
}
