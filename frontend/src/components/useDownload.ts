import { useEffect, useState } from "react";
import { api, type Engine } from "../api";

/** Download state for one model, polled once a second while it runs. Shared by the Models page and the model picker. */
export function useDownload(e: Engine, onChange: () => void) {
  const [prog, setProg] = useState<{ status: string; progress: number; error?: string } | null>(e.download?.status === "running" ? { status: "running", progress: 0 } : null);
  useEffect(() => {
    if (prog?.status !== "running") return;
    const t = setInterval(async () => {
      const p = await api.downloadProgress(e.id);
      setProg(p);
      if (p.status !== "running") onChange();
    }, 1000);
    return () => clearInterval(t);
  }, [prog?.status, e.id, onChange]);
  const start = async () => { await api.downloadEngine(e.id); setProg({ status: "running", progress: 0 }); };
  return { prog, start };
}
