import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowRight, AudioLines, Captions, Check, FileUp, Mic2, Pause, Play, RotateCcw, Wand2 } from "lucide-react";
import { api, fmtTime, ISSUE_LABEL, timeAgo, type Generation, type Profile } from "../api";
import VoiceOrb from "../lib/orb";
import { claimAudio, onClaim, usePlayer } from "../lib/player";
import { DRAFT_KEY, DRAFT_TITLE_KEY, groupByScript, narrationCounts, splitName, type ScriptGroup } from "../lib/groups";
import { go } from "../App";
import VoicePreview from "../components/VoicePreview";
import Strip from "../components/Strip";
import { Empty, useToast } from "../components/ui";

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Working late" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

const readDraft = () => { try { return { text: localStorage.getItem(DRAFT_KEY) ?? "", title: localStorage.getItem(DRAFT_TITLE_KEY) ?? "" }; } catch { return { text: "", title: "" }; } };
const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;
const when = (ts: number) => (Date.now() / 1000 - ts < 86400 ? timeAgo(ts) : new Date(ts * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "short" }));
const SHOWN = 5; // the next-up card plus four rows

/** Welcome page: what to do, then the review queue and the voices you use most. */
export default function HomePage() {
  const toast = useToast();
  const player = usePlayer();
  const [gens, setGens] = useState<Generation[] | null>(null);
  const [voices, setVoices] = useState<Profile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"review" | "recent">("review");
  const [details, setDetails] = useState<Record<string, Generation>>({}); // parts and review items, fetched for the rows on screen
  const [skipped, setSkipped] = useState<string[]>([]);
  const [handled, setHandled] = useState(0);
  const [heard, setHeard] = useState<Set<string>>(new Set());
  const [playing, setPlaying] = useState<{ id: string; part: number } | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const owner = useRef({});
  const queueRef = useRef<HTMLDivElement>(null);
  const colsRef = useRef<HTMLDivElement>(null);
  const focusNext = useRef(false);

  const load = useCallback(() => {
    setError(null);
    return Promise.all([api.generations(), api.profiles()])
      .then(([g, p]) => { setGens(g); setVoices(p.filter((x) => x.status === "ready")); })
      .catch((e) => setError((e as Error).message));
  }, []);
  useEffect(() => { load(); }, [load]);
  const forget = (id: string) => setDetails((d) => { const { [id]: _gone, ...rest } = d; return rest; });
  const changed = () => window.dispatchEvent(new Event("tt-review")); // the sidebar count follows

  // one audio element for parts played from here; any other player pauses it
  useEffect(() => {
    const a = (audio.current = new Audio());
    const stop = () => setPlaying(null);
    a.addEventListener("ended", stop);
    a.addEventListener("pause", stop);
    const off = onClaim((o) => { if (o !== owner.current) a.pause(); });
    return () => { off(); a.pause(); a.removeEventListener("ended", stop); a.removeEventListener("pause", stop); };
  }, []);

  const groups = useMemo(() => (gens ? groupByScript(gens) : []), [gens]);
  const review = useMemo(() => groups.filter((g) => g.latest.outcome === "needs_listen"), [groups]);
  const queue = useMemo(() => [...review.filter((g) => !skipped.includes(g.key)), ...skipped.map((k) => review.find((g) => g.key === k)).filter((g): g is ScriptGroup => !!g)], [review, skipped]);
  const running = gens?.find((g) => g.status === "running" || g.status === "queued");
  const voiceName = (g: Generation) => splitName(voices?.find((v) => v.id === g.profile_id)?.name ?? g.profile_name).name;

  const shownIds = (tab === "review" && queue.length ? queue : groups).slice(0, SHOWN).map((g) => g.latest.id);
  const want = [...shownIds, ...(running ? [running.id] : [])].join(",");
  useEffect(() => {
    for (const id of want.split(",").filter(Boolean)) {
      if (details[id] && id !== running?.id) continue;
      api.generation(id).then((d) => setDetails((x) => ({ ...x, [id]: d }))).catch(() => {});
    }
  }, [want, gens]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!running) return;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [running?.id, load]); // eslint-disable-line react-hooks/exhaustive-deps

  const left = (id: string) => (details[id]?.review ?? []).map((r) => r.part - 1);
  const partOf = (id: string) => left(id)[0];

  const listen = (g: Generation, part?: number) => {
    const d = details[g.id], a = audio.current;
    const i = part ?? partOf(g.id);
    if (!d || !a || i == null || !d.chunks[i]) return;
    if (part == null && playing?.id === g.id && !a.paused) { a.pause(); return; }
    a.src = api.chunkUrl(g.id, i, d.chunks[i].audio_revision ?? Math.round(d.updated));
    claimAudio(owner.current);
    a.play().catch(() => {});
    setPlaying({ id: g.id, part: i });
    if (left(g.id).includes(i)) setHeard((h) => new Set(h).add(g.id));
  };

  const decide = async (g: Generation, respeak: boolean) => {
    const i = partOf(g.id);
    if (i == null) return;
    const title = g.title || g.text_preview;
    try { await (respeak ? api.regenerate(g.id, i) : api.accept(g.id, i)); }
    catch (e) { toast((e as Error).message, "error"); return; }
    audio.current?.pause();
    setHeard((h) => { const n = new Set(h); n.delete(g.id); return n; });
    setHandled((n) => n + 1);
    focusNext.current = true;
    forget(g.id);
    const redo = async () => { forget(g.id); await load(); changed(); };
    toast(respeak ? `Re-speaking part ${i + 1} of “${title}”. It comes back here if the new take needs review.` : `Part ${i + 1} of “${title}” marked Sounds fine.`, respeak ? "info" : "ok",
      respeak ? undefined : { action: { label: "Undo", run: async () => { await api.unaccept(g.id, i); setHandled((n) => n - 1); focusNext.current = true; await redo(); } } });
    await redo();
  };
  const skip = () => {
    if (queue.length < 2) return;
    audio.current?.pause();
    focusNext.current = true;
    setSkipped((s) => [...s.filter((k) => k !== queue[0].key), queue[0].key]);
  };
  const first = queue[0]?.latest;
  // after a decision or skip the list is redrawn: focus lands on the next script's Listen
  useEffect(() => {
    if (!focusNext.current) return;
    const b = first && queueRef.current?.querySelector<HTMLElement>(`[data-id="${first.id}"] [data-act=listen]`);
    if (b) { b.focus({ preventScroll: true }); focusNext.current = false; } else if (!queue.length) focusNext.current = false;
  });

  // Space listens, A is Sounds fine, R re-speaks, N skips (off while typing, in a dialog, or with a modifier)
  useEffect(() => {
    if (tab !== "review" || !first || !details[first.id]) return;
    const k = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (e.metaKey || e.ctrlKey || e.altKey || el?.closest?.("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      const key = e.key.toLowerCase();
      const act = e.code === "Space" && !el?.closest?.("button, a, summary, [role=button], [role=slider], [role=switch]") ? () => listen(first)
        : key === "a" ? () => decide(first, false) : key === "r" ? () => decide(first, true) : key === "n" ? skip : null;
      if (!act) return;
      e.preventDefault(); e.stopPropagation(); act();
    };
    window.addEventListener("keydown", k, true);
    return () => window.removeEventListener("keydown", k, true);
  });

  if (error)
    return (
      <div className="max-w-[1180px] px-10 pb-16 pt-6 text-[13.5px] leading-[1.45]">
        <Empty icon={<AlertTriangle size={20} />} title="TakeTwo's engine isn't answering" body={`${error}. It may still be starting, or it was closed.`}
          action={<button className="btn btn-secondary btn-sm" onClick={load}><RotateCcw size={13} /> Try again</button>} />
      </div>
    );
  if (!gens || !voices) return <div className="max-w-[1180px] px-10 pt-6 text-[13px] text-fg-2" role="status">Loading…</div>;

  const noVoices = !voices.length;
  const draft = readDraft();
  const draftWords = draft.text.trim() ? draft.text.trim().split(/\s+/).length : 0;
  const designed = voices.filter((v) => v.designed).length;
  const uses = narrationCounts(gens);
  const parts = review.reduce((n, g) => n + (g.latest.review_count ?? 0), 0);
  const playG = (g: Generation) => player.play({ src: api.audioUrl(g.id, "wav", Math.round(g.updated)), title: g.title || g.profile_name, subtitle: g.profile_name, seed: g.profile_id, download: api.audioUrl(g.id, "mp3") + "&download=true" });
  const goReview = () => {
    setTab("review");
    requestAnimationFrame(() => { colsRef.current?.scrollIntoView({ behavior: "smooth" }); queueRef.current?.querySelector<HTMLElement>("[data-act=listen]")?.focus({ preventScroll: true }); });
  };
  const mostUsed = [...voices].sort((a, b) => (uses.get(b.id) ?? 0) - (uses.get(a.id) ?? 0) || b.created - a.created).slice(0, 6);

  const meta = (g: Generation, takes: number) => `${fmtTime(g.duration)} · ${when(g.created)}${takes > 1 ? ` · narrated ${takes}×` : ""} · ${voiceName(g)}`;
  const reason = (id: string) => {
    const r = details[id]?.review?.[0];
    const more = left(id).length - 1;
    return r ? `${ISSUE_LABEL[r.issues[0]] ?? r.reasons[0] ?? "Needs review"}${more > 0 ? ` · ${plural(more, "more part")}` : ""}` : "";
  };
  const stripOf = (g: Generation, props: { big?: boolean; onPlay?: (i: number) => void } = {}) => {
    const d = details[g.id];
    if (!d) return null;
    const flagged = g.outcome === "needs_listen" ? left(g.id) : [];
    const p = playing?.id === g.id ? playing.part : null;
    return <Strip parts={d.chunks.map((c) => c.dur ?? 1)} flagged={flagged} playing={p} secs={p != null ? d.chunks[p]?.dur : undefined} {...props} />;
  };

  const row = (it: ScriptGroup) => {
    const g = it.latest, d = details[g.id], p = partOf(g.id), isHeard = heard.has(g.id);
    const nowPlaying = playing?.id === g.id;
    const name = g.title || g.text_preview;
    return (
      <div key={g.id} data-id={g.id} className="grid grid-cols-[20px_minmax(0,1fr)_104px_auto] items-center gap-x-[18px] gap-y-3.5 px-5 py-[11px] transition hover:bg-surface-2/60 max-[860px]:grid-cols-[20px_minmax(0,1fr)]">
        <VoiceOrb seed={g.profile_id} size={20} />
        <div className="min-w-0">
          <button className="block max-w-full truncate py-0.5 text-left font-medium leading-5 hover:underline hover:underline-offset-[3px]" title={name} onClick={() => go({ page: "history", id: g.id })}>{name}</button>
          <div className="text-[12.5px] tabular-nums text-fg-2">{d && p != null ? <><span className="font-semibold text-warn-ink">Part {p + 1}</span> · {reason(g.id)} · {meta(g, it.takes.length)}</> : "Loading…"}</div>
        </div>
        {stripOf(g)}
        <div className="flex min-w-[84px] items-center justify-end gap-1.5">
          {isHeard ? <>
            <button className="icon-btn" data-act="listen" aria-label={nowPlaying ? "Pause" : `Listen to part ${(p ?? 0) + 1} again`} onClick={() => listen(g)}>{nowPlaying ? <Pause size={14} /> : <RotateCcw size={14} />}</button>
            <button className="btn btn-secondary btn-sm" data-act="fine" onClick={() => decide(g, false)}>Sounds fine</button>
            <button className="btn btn-ghost btn-sm" data-act="respeak" onClick={() => decide(g, true)}>Re-speak</button>
          </> : (
            <button className="btn btn-secondary btn-sm" data-act="listen" disabled={!d || p == null} aria-label={`Listen to part ${(p ?? 0) + 1} of ${name}`} onClick={() => listen(g)}><Play size={11} fill="currentColor" /> Listen</button>
          )}
        </div>
      </div>
    );
  };

  const nextUp = (it: ScriptGroup) => {
    const g = it.latest, d = details[g.id], p = partOf(g.id);
    if (!d || p == null) return <div key={g.id} className="p-5 text-fg-2">Loading…</div>;
    const nowPlaying = playing?.id === g.id && !audio.current?.paused;
    const r = d.review![0];
    const name = g.title || g.text_preview;
    return (
      <div key={g.id} data-id={g.id} className="px-5 pb-[18px] pt-5">
        <div className="flex items-start gap-4 max-[860px]:flex-col">
          <div className="flex min-w-0 flex-1 gap-[11px]">
            <VoiceOrb seed={g.profile_id} size={24} className="mt-0.5" />
            <div className="min-w-0">
              <button className="block max-w-full py-0.5 text-left text-[16px] font-semibold leading-5 tracking-[-0.012em] hover:underline hover:underline-offset-[3px]" onClick={() => go({ page: "history", id: g.id })}>{name}</button>
              <div className="text-[12.5px] tabular-nums text-fg-2">{meta(g, it.takes.length)}</div>
            </div>
          </div>
          <div className="flex flex-none flex-wrap items-center gap-1.5">
            <button className="btn btn-primary" data-act="listen" onClick={() => listen(g)}>{nowPlaying ? <Pause size={12} fill="currentColor" /> : <Play size={12} fill="currentColor" />} {nowPlaying ? "Pause" : `Listen to part ${p + 1}`}</button>
            <button className="btn btn-secondary" data-act="fine" onClick={() => decide(g, false)}>Sounds fine</button>
            <button className="btn btn-secondary" data-act="respeak" onClick={() => decide(g, true)}>Re-speak</button>
          </div>
        </div>
        <div className="mt-4">{stripOf(g, { big: true, onPlay: (i) => listen(g, i) })}</div>
        <div className="mt-[5px] flex justify-between text-[12px] tabular-nums text-fg-3"><span>0:00</span><span>{fmtTime(g.duration)}</span></div>
        <div className="mt-3.5 flex items-baseline gap-3 max-[860px]:flex-col max-[860px]:gap-1.5">
          <span className="flex-none text-[12.5px] font-semibold text-warn-ink">Part {p + 1} · {reason(g.id)}</span>
          <q className="line-clamp-2 flex-1 text-fg-2" style={{ quotes: "“” ‘’" }}>{r.text}</q>
          <button className="btn btn-ghost btn-sm self-center" onClick={() => go({ page: "history", id: g.id })}>Open review <ArrowRight size={13} /></button>
        </div>
      </div>
    );
  };

  const runningCard = (g: Generation) => {
    const d = details[g.id];
    const done = d ? d.chunks.filter((c) => c.status === "ok" || c.status === "flagged").length : 0;
    const total = d?.chunks.length ?? 0;
    const cur = d?.chunks[done];
    return (
      <div key="running" className="px-5 pb-[18px] pt-5">
        <div className="flex items-start gap-4">
          <div className="flex min-w-0 flex-1 gap-[11px]">
            <VoiceOrb seed={g.profile_id} size={24} active className="mt-0.5" />
            <div className="min-w-0">
              <div className="truncate text-[16px] font-semibold leading-5 tracking-[-0.012em]">{g.title || g.text_preview}</div>
              <div className="text-[12.5px] tabular-nums text-fg-2" role="status">
                {g.status === "queued" ? "Waiting its turn" : total ? `Speaking part ${Math.min(done + 1, total)} of ${total}${cur?.attempts?.length ? ` · take ${cur.attempts.length + 1}` : ""}${d?.eta ? ` · about ${fmtTime(d.eta)} left` : ""}` : "Speaking"} · {voiceName(g)}
              </div>
            </div>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={async () => { try { await api.cancel(g.id); load(); } catch (e) { toast((e as Error).message, "error"); } }}>Stop</button>
        </div>
        {d && <div className="mt-4"><Strip big parts={d.chunks.map((c) => c.dur ?? 1)} done={done - 1} cur={g.status === "running" && done < total ? done : -1} /></div>}
      </div>
    );
  };

  const recentRow = (it: ScriptGroup) => {
    const g = it.latest, name = g.title || g.text_preview, bad = g.outcome === "needs_listen";
    return (
      <div key={g.id} data-id={g.id} className="grid grid-cols-[20px_minmax(0,1fr)_104px_auto] items-center gap-x-[18px] gap-y-3.5 px-5 py-[11px] transition hover:bg-surface-2/60 max-[860px]:grid-cols-[20px_minmax(0,1fr)]">
        <VoiceOrb seed={g.profile_id} size={20} />
        <div className="min-w-0">
          <button className="block max-w-full truncate py-0.5 text-left font-medium leading-5 hover:underline hover:underline-offset-[3px]" title={name} onClick={() => go({ page: "history", id: g.id })}>{name}</button>
          <div className="text-[12.5px] tabular-nums text-fg-2">
            {g.status !== "done" ? <span>{g.status === "queued" ? "Waiting" : g.status === "running" ? "Speaking" : "Stopped"}</span> : bad ? <span className="font-semibold text-warn-ink">Needs review</span> : <span className="font-medium text-ok-ink">Done</span>} · {meta(g, it.takes.length)}
          </div>
        </div>
        {stripOf(g)}
        <div className="flex min-w-[84px] items-center justify-end">
          <button className="btn btn-secondary btn-sm" disabled={g.status !== "done"} aria-label={`Play ${name}`} onClick={() => playG(g)}><Play size={11} fill="currentColor" /> Play</button>
        </div>
      </div>
    );
  };
  const latest = (
    <>
      {groups.slice(0, SHOWN).map(recentRow)}
      <div className="flex flex-wrap items-center gap-x-[18px] gap-y-1.5 py-2 pl-5 pr-2.5 text-[12.5px] text-fg-2">
        <span className="tabular-nums">{Math.min(SHOWN, groups.length)} of {groups.length} scripts</span>
        <button className="btn btn-ghost btn-sm ml-auto" onClick={() => go({ page: "history" })}>All of History <ArrowRight size={13} /></button>
      </div>
    </>
  );

  const tiles: { icon: ReactNode; title: string; body: string; fact: ReactNode; to: Parameters<typeof go>[0] }[] = [
    { icon: <AudioLines size={18} />, title: "Text to Speech", body: "Turn a full script into narration in your voice.", to: { page: "speech" },
      fact: noVoices ? "Needs a voice first" : draftWords ? <><b className="font-semibold text-fg">Draft open</b> · {draftWords.toLocaleString()} words</> : "Up to 10,000 words" },
    { icon: <Mic2 size={18} />, title: "Clone a voice", body: "Up to 5 minutes of one person speaking.", to: { page: "voices", id: "new" },
      fact: noVoices ? "No voices yet" : <><b className="font-semibold text-fg">{voices.length - designed}</b> cloned</> },
    { icon: <Wand2 size={18} />, title: "Design a voice", body: "Describe a voice in words and create it.", to: { page: "design" },
      fact: noVoices ? "No voices yet" : <><b className="font-semibold text-fg">{designed}</b> designed</> },
    { icon: <Captions size={18} />, title: "Speech to Text", body: "Transcripts and SRT captions from any audio.", to: { page: "transcribe" }, fact: "Any audio file" },
  ];

  return (
    <div className="max-w-[1180px] px-10 pb-16 pt-6 text-[13.5px] leading-[1.45]">
      <section aria-labelledby="h-home" className="rounded-[20px] border border-line bg-surface px-9 pb-7 pt-[30px] shadow-soft">
        <h1 id="h-home" className="display-home text-[50px] leading-[1.04] max-[1260px]:text-[44px]" style={{ textWrap: "balance" }}>
          {greeting()}.<br /><em>{noVoices ? "Let's clone your first voice." : "What should we voice today?"}</em>
        </h1>
        <p className="mt-3.5 max-w-[60ch] text-[14.5px] text-fg-2">
          {noVoices ? "TakeTwo learns a voice from 30 seconds to 5 minutes of one person speaking, then reads your scripts in it and checks every part. Everything stays on this computer."
            : running ? `“${running.title || "A narration"}” is being spoken right now. You can start another script; it waits its turn.`
            : "Scripts up to 10,000 words, read in voices cloned from your own recordings and checked part by part. Everything stays on this computer."}
        </p>
        <div className="mt-6 flex flex-wrap gap-2">
          {noVoices ? <>
            <button className="btn btn-ember btn-lg" onClick={() => go({ page: "voices", id: "new" })}><Mic2 size={17} /> Clone a voice</button>
            <button className="btn btn-secondary btn-lg" onClick={() => go({ page: "design" })}><Wand2 size={17} /> Design one from a description</button>
          </> : <>
            <button className="btn btn-ember btn-lg" onClick={() => go({ page: "speech" })}><AudioLines size={17} /> Start a narration</button>
            <button className="btn btn-secondary btn-lg" onClick={() => go({ page: "voices", id: "new" })}><Mic2 size={17} /> Clone a voice</button>
            {review.length > 0 ? <button className="btn btn-secondary btn-lg" onClick={goReview}><Play size={13} fill="currentColor" /> Review <span className="font-semibold tabular-nums text-warn-ink">{review.length}</span> {review.length === 1 ? "script" : "scripts"}</button>
              : draftWords > 0 && <button className="btn btn-secondary btn-lg" onClick={() => go({ page: "speech" })}><FileUp size={16} /> Resume draft · {plural(draftWords, "word")}</button>}
          </>}
        </div>
      </section>

      <nav aria-label="What to do" className="mt-4 grid grid-cols-4 gap-3.5 max-[860px]:grid-cols-2">
        {tiles.map((t) => (
          <button key={t.title} onClick={() => go(t.to)} className="group flex flex-col gap-1 rounded-[14px] border border-line bg-surface px-[18px] pb-[15px] pt-4 text-left transition hover:-translate-y-px hover:border-line-strong hover:shadow-soft">
            <span className="mb-2 grid h-9 w-9 place-items-center rounded-[10px] bg-surface-2 text-fg-2 transition group-hover:bg-accent-soft group-hover:text-ember-ink">{t.icon}</span>
            <h2 className="text-[14px] font-semibold">{t.title}</h2>
            <p className="text-[12.5px] leading-[1.45] text-fg-2 max-[1260px]:hidden">{t.body}</p>
            <span className="mt-auto pt-2 text-[12.5px] tabular-nums text-fg-2">{t.fact}</span>
          </button>
        ))}
      </nav>

      {!noVoices && (
        <div ref={colsRef} className="mt-[38px] grid scroll-mt-5 grid-cols-[minmax(0,1fr)_296px] items-start gap-11 max-[1260px]:grid-cols-1 max-[1260px]:gap-[34px]">
          <section aria-labelledby="h-queue">
            <div className="mb-3 flex min-h-8 items-center gap-3.5">
              <h2 id="h-queue" className="text-[15px] font-semibold">Scripts</h2>
              <div className="inline-flex rounded-[10px] bg-surface-3 p-0.5" role="group" aria-label="Which scripts to show">
                {([["review", "Needs review"], ["recent", "Recent"]] as const).map(([v, t]) => (
                  <button key={v} aria-pressed={tab === v} onClick={() => setTab(v)}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-lg px-[11px] text-[12.5px] ${tab === v ? "bg-surface font-medium text-fg shadow-[0_1px_2px_rgba(40,25,10,0.1)]" : "text-fg-2 hover:text-fg"}`}>
                    {t}{v === "review" && <span className={`tabular-nums ${tab === v ? "text-fg-2" : "text-fg-3"}`}>{review.length}</span>}
                  </button>
                ))}
              </div>
              <button className="btn btn-ghost btn-sm ml-auto" onClick={() => go({ page: "history" })}>All of History <ArrowRight size={13} /></button>
            </div>
            <div ref={queueRef} className="divide-y divide-line rounded-[14px] border border-line bg-surface shadow-soft">
              {running && runningCard(running)}
              {tab === "review" && queue.length ? <>
                {nextUp(queue[0])}
                {queue.slice(1, SHOWN).map(row)}
                <div className="flex flex-wrap items-center gap-x-[18px] gap-y-1.5 py-2 pl-5 pr-2.5 text-[12.5px] text-fg-2">
                  <span className="tabular-nums">{handled ? `${plural(handled, "part")} handled · ` : ""}{Math.min(queue.length, SHOWN)} of {review.length} shown, newest first</span>
                  <span className="flex flex-wrap gap-x-3 gap-y-1"><span><kbd className="key">Space</kbd> listen</span><span><kbd className="key">A</kbd> sounds fine</span><span><kbd className="key">R</kbd> re-speak</span><span><kbd className="key">N</kbd> skip</span></span>
                  <button className="btn btn-ghost btn-sm ml-auto" onClick={() => go({ page: "history" })}>Show all {review.length} <ArrowRight size={13} /></button>
                </div>
              </> : tab === "recent" ? latest : <>
                <div className="flex items-center gap-2.5 px-5 py-4 text-fg-2"><Check size={16} className="text-ok-ink" /> Nothing needs review. Your latest scripts:</div>
                {latest}
              </>}
            </div>
          </section>

          <section aria-labelledby="h-voices">
            <div className="mb-3 flex min-h-8 items-center gap-3.5">
              <h2 id="h-voices" className="text-[15px] font-semibold">Most used voices</h2>
              <button className="btn btn-ghost btn-sm ml-auto" onClick={() => go({ page: "voices" })}>All <span className="tabular-nums">{voices.length}</span> <ArrowRight size={13} /></button>
            </div>
            <ul className="max-[1260px]:grid max-[1260px]:grid-cols-2 max-[1260px]:gap-x-8 max-[860px]:block">
              {mostUsed.map((v) => {
                const n = splitName(v.name, v.description);
                return (
                  <li key={v.id} className="flex items-center gap-[11px] border-t border-line py-[9px] first:border-t-0 first:pt-0.5 max-[1260px]:nth-2:border-t-0 max-[1260px]:nth-2:pt-0.5">
                    <VoiceOrb seed={v.id} size={30} />
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium" title={n.name}>{n.name}</div>
                      <div className="truncate text-[12.5px] tabular-nums text-fg-2">{plural(uses.get(v.id) ?? 0, "narration")} · {Math.round((v.speech_rate_wps ?? 0) * 60)} wpm</div>
                    </div>
                    <VoicePreview profile={v} size={28} />
                    <button className="btn btn-link btn-sm" aria-label={`Use ${n.name}`} onClick={() => go({ page: "speech", id: v.id })}>Use</button>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>
      )}
    </div>
  );
}
