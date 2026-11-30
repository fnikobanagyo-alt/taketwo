import { useSyncExternalStore } from "react";
import { api } from "../api";

/** `part` = a helper download (/api/setup), otherwise a model (/api/engines). */
export type Item = { id: string; part: boolean };
type Queue = { running: boolean; pack: string; ids: string[]; done: string[]; current: string | null; bytes: number; speed: number; error: string | null };

// Module state, so the downloads carry on one after another when the setup screen is closed.
// shortcut: reloading or quitting drops the rest of the queue (the current one finishes in the engine); move the queue to the engine if that bites.
let state: Queue = { running: false, pack: "", ids: [], done: [], current: null, bytes: 0, speed: 0, error: null };
const subs = new Set<() => void>();
const set = (patch: Partial<Queue>) => { state = { ...state, ...patch }; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
export const useSetupQueue = () => useSyncExternalStore(subscribe, () => state);

export async function install(pack: string, items: Item[]) {
  if (state.running) return;
  set({ running: true, pack, ids: items.map((i) => i.id), done: [], current: null, error: null });
  for (const item of items) {
    set({ current: item.id, bytes: 0, speed: 0 });
    try { await one(item); } catch (e) { set({ running: false, error: (e as Error).message }); return; }
    set({ done: [...state.done, item.id] });
  }
  set({ running: false, current: null });
}

async function one(item: Item) {
  await api.startDownload(item);
  const seen: [number, number][] = []; // [ms, bytes] over the last ten polls, for the speed
  for (let misses = 0; ; ) {
    await new Promise((r) => setTimeout(r, 1000));
    let p;
    try { p = await api.downloadState(item); misses = 0; } catch (e) { if (++misses < 10) continue; throw e; }
    seen.push([Date.now(), p.bytes]);
    if (seen.length > 10) seen.shift();
    const secs = (Date.now() - seen[0][0]) / 1000;
    set({ bytes: p.bytes, speed: secs > 0 ? Math.max(0, p.bytes - seen[0][1]) / secs : 0 });
    if (p.status === "done") return;
    if (p.status !== "running") throw new Error(p.detail || p.error || "The download stopped."); // raw: the screen words the failure
  }
}
