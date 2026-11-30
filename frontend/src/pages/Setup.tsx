import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { AlertTriangle, ArrowLeft, ArrowRight, Check, Download, Ear, Loader2, Mic2, RotateCcw, Sparkles, Wand2, X } from "lucide-react";
import { api, type DownloadState, type Engine, type Settings, type SystemInfo } from "../api";
import type { Route } from "../App";
import { Empty, PageHeader, Progress, Segmented, Switch, useToast } from "../components/ui";
import { Logo } from "../lib/logo";
import { install, useSetupQueue } from "../lib/setupQueue";
import { PACKS, PART_INFO } from "../packs";
import { modelName } from "../tiers";

const STEPS = ["System check", "Models", "Start"];
const LOW_MEMORY_GB = 16;
const FAILED = "Download failed. Check your internet connection";

type Row = { id: string; part: boolean; name: string; role: string; license: string; size: number; have: boolean };

const fmtBytes = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`);
const fmtLeft = (s: number) => (s < 90 ? "under 2 min left" : s < 5400 ? `about ${Math.round(s / 60)} min left` : `about ${(s / 3600).toFixed(1)} h left`);
const sum = (rows: Row[]) => rows.reduce((n, r) => n + r.size, 0);

/** First-run setup: check the Mac, download a model pack, then start. `onDone` closes it;
 *  `canClose` (run again from Settings) also offers leaving without finishing. */
export default function SetupPage({ onDone, canClose }: { onDone: (r: Route) => void; canClose?: boolean }) {
  const toast = useToast();
  const q = useSetupQueue();
  const [step, setStep] = useState(0);
  const [sys, setSys] = useState<SystemInfo | null>(null);
  const [engines, setEngines] = useState<Engine[] | null>(null);
  const [parts, setParts] = useState<Record<string, DownloadState>>({});
  const [settings, setSettings] = useState<Settings | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [e, p] = await Promise.all([
      api.engines(),
      Promise.all(Object.keys(PART_INFO).map(async (id) => [id, await api.downloadState({ id, part: true })] as const)),
    ]);
    setEngines(e);
    setParts(Object.fromEntries(p));
  }, []);
  const load = useCallback(() => {
    setErr(null);
    Promise.all([api.system().then(setSys), api.settings().then(setSettings), refresh()]).catch((e) => setErr((e as Error).message));
  }, [refresh]);
  useEffect(load, [load]);
  // an item finished (or the queue stopped): ask again what is on this Mac
  useEffect(() => { refresh().catch(() => {}); }, [q.done.length, q.running, refresh]);
  // a new step starts at its heading for keyboard and screen reader users; opening the screen leaves focus alone
  const body = useRef<HTMLDivElement>(null);
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    const h = body.current?.querySelector("h1");
    if (h) { h.tabIndex = -1; h.style.outline = "none"; h.focus(); } // a heading is not a control: no focus ring
  }, [step]);

  const small = !!sys && sys.memory_gb > 0 && sys.memory_gb < LOW_MEMORY_GB;
  // while downloading, the screen shows the pack being installed, also when it was closed and opened again
  const pack = PACKS.find((p) => p.id === (q.running ? q.pack : chosen ?? (small ? "quick" : "balanced")))!;
  const listed: Row[] = !engines ? [] : [
    ...pack.parts.map((id) => ({ id, part: true, ...PART_INFO[id], size: (parts[id]?.size_gb ?? 0) * 1e9, have: !!parts[id]?.downloaded })),
    ...pack.voices.flatMap((id) => {
      const e = engines.find((x) => x.id === id);
      return e ? [{ id, part: false, name: modelName(e), role: "Voice", license: e.license, size: e.size_gb * 1e9, have: e.downloaded }] : [];
    }),
  ];
  // an item the queue just finished counts at once, before the engine has been asked again; the list of finished
  // items outlives its run, so it only speaks for the pack it was installing
  const rows = listed.map((r) => ({ ...r, have: r.have || (q.pack === pack.id && q.done.includes(r.id)) }));
  const missing = rows.filter((r) => !r.have);
  const voices = (engines ?? []).filter((e) => e.kind === "clone" && e.downloaded);
  const short = !!sys && sum(missing) / 1e9 > sys.models_free_gb;

  const start = () => {
    // the first narration must use a model that is being installed, not one that isn't on this Mac
    const current = engines?.find((e) => e.id === settings?.default_engine);
    if (settings && !current?.downloaded && !pack.voices.includes(settings.default_engine)) {
      api.saveSettings({ default_engine: pack.voices[0] }).then(setSettings).catch((e) => toast((e as Error).message, "error"));
    }
    install(pack.id, missing);
  };
  const finish = async (r: Route) => {
    try { await api.saveSettings({ setup_done: true }); onDone(r); }
    catch (e) { toast(`Couldn't save: ${(e as Error).message}`, "error"); }
  };
  const desktop = !!window.vfDesktop?.isDesktop;

  return (
    <div className="app-shell flex h-full">
      <aside className="app-sidebar grain relative flex w-[232px] shrink-0 flex-col border-r border-line bg-panel">
        <div className={`drag flex items-center gap-2.5 px-5 ${desktop ? "pb-5 pt-12" : "py-5"}`}>
          <Logo size={32} />
          <div className="wordmark text-[20px] leading-none" aria-label="TakeTwo">Take<em>Two</em></div>
        </div>
        <div className="eyebrow mb-1.5 px-5">Setup</div>
        <ol className="space-y-0.5 px-3">
          {STEPS.map((label, i) => (
            <li key={label} aria-current={i === step ? "step" : undefined}
              className={`flex h-9 items-center gap-3 rounded-[10px] px-2.5 text-[13.5px] ${i === step ? "bg-surface font-medium text-fg shadow-soft" : "text-fg-2"}`}>
              <span aria-hidden="true" className="flex h-5 w-5 items-center justify-center rounded-full bg-surface-3 text-[12px] tabular-nums">
                {i < step ? <Check size={12} /> : i + 1}
              </span>
              {label}
              {i < step && <span className="sr-only">(done)</span>}
            </li>
          ))}
        </ol>
      </aside>

      <main className="app-main relative flex min-w-0 flex-1 flex-col">
        <div className="top-drag drag h-3 w-full shrink-0" />
        <div ref={body} className="min-h-0 flex-1 overflow-y-auto">
          <div key={step} className="animate-rise mx-auto max-w-3xl px-10 pb-10 pt-6">
            {err ? (
              <Empty icon={<AlertTriangle size={20} />} title="Setup couldn't load" body={<>TakeTwo's engine may still be starting.<Detail>{err}</Detail></>}
                action={<div className="flex justify-center gap-2">
                  <button className="btn btn-secondary btn-sm" onClick={load}><RotateCcw size={13} /> Try again</button>
                  <button className="btn btn-ghost btn-sm" onClick={() => onDone({ page: "home" })}>Open TakeTwo</button>
                </div>} />
            ) : !sys || !engines || !settings ? (
              <div className="text-[13px] text-fg-2" role="status">Checking this Mac…</div>
            ) : step === 0 ? (
              <>
                <PageHeader title="System" accent="check" subtitle="Voices are made on this Mac, so first a look at what it has." />
                <dl className="card divide-y divide-line">
                  <Fact label="Chip" value={sys.chip || "Unknown"} />
                  <Fact label="Memory" value={sys.memory_gb ? `${sys.memory_gb} GB` : "Unknown"} />
                  <Fact label="Graphics" value={sys.gpu} />
                  <Fact label="Free space for models" value={`${sys.models_free_gb} GB`}
                    hint={missing.length ? `The ${pack.name} pack needs about ${fmtBytes(sum(missing))} more.` : `The ${pack.name} pack is already here.`} />
                  <Fact label="Free space for your library" value={`${sys.library_free_gb} GB`} hint={sys.library_dir} />
                  <Fact label="Models folder" value={sys.models_gb ? `${sys.models_gb} GB used` : "Empty"} hint={sys.models_dir} />
                </dl>
                {small && <Warn>This Mac has {sys.memory_gb} GB of memory. The Quick pack is the safest choice.</Warn>}
                {short && <Warn>Not enough free space for the {pack.name} pack. Free some up, or pick a smaller pack.</Warn>}
              </>
            ) : step === 1 ? (
              <>
                <PageHeader title="Pick your" accent="models" subtitle="Each downloads once, then works offline. You can add or change them later on the Models page." />
                {q.running ? <div className="text-[13.5px] font-medium">{pack.name} pack</div>
                  : <Segmented label="Model pack" value={pack.id} onChange={setChosen} options={PACKS.map((p) => ({ value: p.id, label: p.name }))} />}
                <p className="mt-2 text-[13px] text-fg-2">{pack.blurb}</p>
                <ul className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
                  {rows.map((r) => <ItemCard key={r.id} r={r} q={q} />)}
                </ul>
                <InstallPanel pack={pack.name} rows={rows} q={q} onStart={start} />
                {short && !q.running && <Warn>Not enough free space: about {fmtBytes(sum(missing))} needed, {sys.models_free_gb} GB free.</Warn>}
              </>
            ) : (
              <>
                <PageHeader title="Ready to" accent="start" subtitle={voices.length
                  ? `On this Mac: ${voices.map(modelName).join(", ")}.`
                  : "No voice model yet. Download one on the Models page, or TakeTwo fetches it at your first narration."} />
                {q.running && <Note>Still downloading in the background. Keep TakeTwo open until it finishes.</Note>}
                {q.error && <Warn alert>{FAILED}, then go back to Models to try again.<Detail>{q.error}</Detail></Warn>}
                <div className="card mt-4 divide-y divide-line">
                  <div className="px-5 py-4">
                    <div className="text-[13.5px] font-medium">Your work stays here</div>
                    <p className="mt-0.5 text-[12.5px] leading-relaxed text-fg-2">Voices, scripts and audio stay on this Mac. Models are downloaded from Hugging Face. TakeTwo has no analytics or tracking.</p>
                  </div>
                  <div className="flex items-start justify-between gap-6 px-5 py-4">
                    <div>
                      <div className="text-[13.5px] font-medium">Check for updates at launch</div>
                      <p className="mt-0.5 text-[12.5px] text-fg-2">Asks GitHub whether a newer version exists. Nothing about you or your work is sent.</p>
                    </div>
                    <Switch on={settings.check_updates} label="Check for updates at launch"
                      onChange={(v) => api.saveSettings({ check_updates: v }).then(setSettings).catch((e) => toast((e as Error).message, "error"))} />
                  </div>
                </div>
                <div className="mt-6 flex flex-wrap gap-2">
                  <button className="btn btn-ember btn-lg" onClick={() => finish({ page: "voices", id: "new" })}><Sparkles size={16} /> Clone your first voice</button>
                  <button className="btn btn-secondary btn-lg" onClick={() => finish({ page: "home" })}>Open TakeTwo</button>
                </div>
              </>
            )}
          </div>
        </div>
        <footer className="flex items-center gap-3 border-t border-line px-10 py-4">
          {canClose && <button className="btn btn-ghost" onClick={() => onDone({ page: "settings" })}><X size={15} /> Close</button>}
          {step > 0 && <button className="btn btn-ghost" onClick={() => setStep(step - 1)}><ArrowLeft size={15} /> Back</button>}
          <div className="ml-auto flex items-center gap-3">
            {step === 1 && !voices.length && <button className="btn btn-link btn-sm" onClick={() => setStep(2)}>Skip for now</button>}
            {step < 2 && (
              <button className="btn btn-primary" disabled={!sys || !engines || !settings || (step === 1 && !voices.length)} onClick={() => setStep(step + 1)}>
                Continue <ArrowRight size={15} />
              </button>
            )}
          </div>
        </footer>
      </main>
    </div>
  );
}

function Fact({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="flex items-start justify-between gap-6 px-5 py-3.5">
      <dt className="min-w-0">
        <div className="text-[13.5px] font-medium">{label}</div>
        {hint && <div className="mt-0.5 break-all text-[12px] text-fg-3">{hint}</div>}
      </dt>
      <dd className="shrink-0 font-mono text-[12.5px] text-fg-2">{value}</dd>
    </div>
  );
}

/** The raw error, under the plain sentence that explains it. */
function Detail({ children }: { children: ReactNode }) {
  return <span className="mt-1 block break-words text-[12px] text-fg-3">{children}</span>;
}

/** `alert` for something that just went wrong; advice is only a status. */
function Warn({ children, alert }: { children: ReactNode; alert?: boolean }) {
  return (
    <div role={alert ? "alert" : "status"} className="mt-4 flex items-start gap-2 rounded-xl bg-warn/[0.14] px-4 py-3 text-[13px] text-warn-ink">
      <AlertTriangle size={15} className="mt-0.5 shrink-0" aria-hidden="true" /> <span className="min-w-0">{children}</span>
    </div>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <div role="status" className="flex items-center gap-2 rounded-xl bg-accent-soft px-4 py-3 text-[13px] text-fg-2"><Loader2 size={14} className="shrink-0 animate-spin text-ember-ink" /> {children}</div>;
}

type Q = ReturnType<typeof useSetupQueue>;

function ItemCard({ r, q }: { r: Row; q: Q }) {
  const Icon = r.role === "Voice" ? Mic2 : r.id === "speech-check" ? Ear : Wand2;
  const queued = q.running && q.ids.includes(r.id);
  const now = queued && q.current === r.id;
  return (
    <li className="card flex items-start gap-3 p-4">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-surface-2 text-fg-2"><Icon size={16} aria-hidden="true" /></div>
      <div className="min-w-0 flex-1">
        <div className="truncate text-[13.5px] font-medium">{r.name}</div>
        <div className="mt-0.5 text-[12px] leading-snug text-fg-3">{r.role} · about {fmtBytes(r.size)} · {r.license}</div>
        <div className="mt-2">
          {r.have ? <span className="chip bg-ok/12 text-ok-ink"><Check size={11} /> Downloaded</span>
            : now ? <span className="chip bg-accent-soft text-ember-ink"><Loader2 size={11} className="animate-spin" /> Downloading {Math.round(Math.min(0.99, q.bytes / (r.size || 1)) * 100)}%</span>
            : q.error && q.current === r.id ? <span className="chip bg-surface-2 text-danger-ink">Failed</span>
            : <span className="chip bg-surface-2 text-fg-3">{queued ? "Waiting" : "Not downloaded"}</span>}
        </div>
      </div>
    </li>
  );
}

function InstallPanel({ pack, rows, q, onStart }: { pack: string; rows: Row[]; q: Q; onStart: () => void }) {
  const missing = rows.filter((r) => !r.have);
  if (q.running) {
    const queued = rows.filter((r) => q.ids.includes(r.id));
    const total = sum(queued);
    const got = queued.reduce((n, r) => n + (r.have ? r.size : q.current === r.id ? Math.min(q.bytes, r.size) : 0), 0);
    return (
      <div className="card mt-4 p-5">
        <Progress value={total ? got / total : 0} label={`${pack} pack download`} />
        <div className="mt-2 flex flex-wrap justify-between gap-2 font-mono text-[12px] text-fg-2">
          <span>{fmtBytes(got)} of about {fmtBytes(total)}</span>
          <span>{q.speed > 1e4 ? `${(q.speed / 1e6).toFixed(1)} MB/s · ${fmtLeft(Math.max(0, total - got) / q.speed)}` : "Waiting for data…"}</span>
        </div>
      </div>
    );
  }
  if (!missing.length) return <div role="status" className="mt-4 flex items-center gap-2 text-[13.5px] text-ok-ink"><Check size={15} /> The {pack} pack is on this Mac.</div>;
  return (
    <div className="mt-4">
      {q.error && <div role="alert" className="mb-3 text-[13px] text-danger-ink">{FAILED} and try again. Finished files are kept.<Detail>{q.error}</Detail></div>}
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn btn-ember btn-lg" onClick={onStart}>
          <Download size={16} /> {q.error ? "Try again" : `Install ${pack}`} · about {fmtBytes(sum(missing))}
        </button>
      </div>
    </div>
  );
}
