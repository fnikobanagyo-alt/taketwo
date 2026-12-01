import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Download } from "lucide-react";
import { langName, type Engine } from "../api";
import { Modal, Progress } from "./ui";
import { useDownload } from "./useDownload";
import { TIER_IDS, TIERS, isTrained, modelBadge, modelFacts, modelName } from "../tiers";

/** Up to 3 language chips (the narration's language first if spoken, then English), plus the rest. */
function chips(e: Engine, lang: string) {
  const order = [lang, "en", ...e.languages].filter((c, i, a) => e.languages.includes(c) && a.indexOf(c) === i);
  return { shown: order.slice(0, 3), rest: order.slice(3) };
}

function Card({ e, active, lang, onPick, onChange }: { e: Engine; active: boolean; lang: string; onPick: () => void; onChange: () => void }) {
  const { prog, start } = useDownload(e, onChange);
  const [more, setMore] = useState(false);
  const { shown, rest } = chips(e, lang);
  const badge = modelBadge(e);
  const speaks = e.languages.includes(lang);
  return (
    <div role="presentation" className={`relative rounded-2xl border p-4 transition has-[[data-card]:focus-visible]:ring-2 has-[[data-card]:focus-visible]:ring-[var(--focus)] ${active ? "border-accent bg-accent-soft ring-2 ring-accent" : "border-line-strong bg-surface hover:border-accent/50"}`}>
      <button type="button" data-card role="radio" aria-checked={active} onClick={onPick} className="block w-full rounded-lg text-left">
        <span className="flex items-center gap-2 pr-7 text-[15px] font-semibold">
          {modelName(e)}
          {badge && <span className="chip bg-surface-2 text-fg-2">{badge}</span>}
        </span>
        <span className="mt-1 block text-[13px] leading-relaxed text-fg-2">{TIERS[e.id]?.tagline ?? e.description}</span>
        <span className="mt-1.5 block text-[12px] text-fg-3">{modelFacts(e)}</span>
      </button>
      {active && <Check size={18} aria-hidden="true" className="absolute right-4 top-4 text-ember-ink" />}
      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        {shown.map((c) => <span key={c} className="chip bg-surface-2 text-fg-2">{langName(c)}</span>)}
        {rest.length > 0 && (
          <span className="relative">
            <button type="button" className="chip bg-surface-2 text-fg-2 hover:text-fg" aria-expanded={more} aria-label={`${rest.length} more languages`}
              onClick={() => setMore((x) => !x)} onKeyDown={(k) => { if (k.key === "Escape" && more) { k.stopPropagation(); k.nativeEvent.stopImmediatePropagation(); setMore(false); } }}>+{rest.length} more</button>
            {more && <div className="animate-rise absolute left-0 top-7 z-10 max-h-48 w-64 overflow-y-auto rounded-xl border border-line-strong bg-surface p-3 text-[12px] leading-relaxed text-fg-2 shadow-float">{e.languages.map(langName).join(", ")}</div>}
          </span>
        )}
        {!speaks && <span className="text-[12px] text-warn-ink">Doesn't speak {langName(lang)}</span>}
      </div>
      {!e.downloaded && (
        <div className="mt-3">
          {prog?.status === "running"
            ? <div className="flex w-48 items-center gap-2"><Progress value={prog.progress} className="flex-1" /><span className="font-mono text-[12px] text-fg-3">{Math.round(prog.progress * 100)}%</span></div>
            : <button type="button" className="btn btn-secondary btn-sm" onClick={start}><Download size={13} /> Download ({e.size_gb} GB)</button>}
          {prog?.status === "error" && <div className="mt-1.5 text-[12px] text-danger-ink">{prog.error}</div>}
        </div>
      )}
    </div>
  );
}

export function ModelPicker({ open, onClose, engines, value, lang, onPick, onChange }: { open: boolean; onClose: () => void; engines: Engine[]; value: string; lang: string; onPick: (id: string) => void; onChange: () => void }) {
  const primary = [...TIER_IDS.map((id) => engines.find((e) => e.id === id)), ...engines.filter(isTrained)].filter((e): e is Engine => !!e);
  const others = engines.filter((e) => !TIERS[e.id] && !isTrained(e));
  const [all, setAll] = useState(false);
  useEffect(() => { if (open) setAll(others.some((e) => e.id === value)); }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const list = useRef<HTMLDivElement>(null);
  // Modal focuses the first card; start on the active one instead
  useEffect(() => { if (open) requestAnimationFrame(() => requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus())); }, [open]);
  const arrows = (k: React.KeyboardEvent) => {
    if (!["ArrowDown", "ArrowUp"].includes(k.key)) return;
    const els = [...(list.current?.querySelectorAll<HTMLElement>("[data-card]") ?? [])];
    const at = els.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    k.preventDefault();
    els[(at + (k.key === "ArrowDown" ? 1 : -1) + els.length) % els.length].focus();
  };
  const card = (e: Engine) => <Card key={e.id} e={e} active={e.id === value} lang={lang} onChange={onChange} onPick={() => { onPick(e.id); onClose(); }} />;
  return (
    <Modal open={open} onClose={onClose} title="Select a model" width={560}>
      <div ref={list} role="radiogroup" aria-label="Model" onKeyDown={arrows} className="-mr-2 max-h-[62vh] space-y-2.5 overflow-y-auto py-1 pr-2">
        {primary.map(card)}
        {all && others.map(card)}
      </div>
      <div className="mt-4 border-t border-line pt-3">
        {others.length > 0 && (
          <button type="button" className="btn btn-ghost btn-sm" aria-expanded={all} onClick={() => setAll((x) => !x)}>
            {all ? "Hide other models" : `Show all models (${others.length} more)`} <ChevronDown size={14} className={all ? "rotate-180" : ""} />
          </button>
        )}
        <p className="mt-2 text-[12px] text-fg-3">Your pick becomes the default for new narrations, including ones started from Claude.</p>
      </div>
    </Modal>
  );
}
