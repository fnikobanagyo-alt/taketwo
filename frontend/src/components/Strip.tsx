/** A script drawn as its parts, in order and to scale (`parts` are durations).
 *  Hollow: passed. Amber: needs review. Ember: being spoken. Without `onPlay` it is a picture; with it, a group of buttons. */
export default function Strip({ parts, flagged = [], done = -1, cur = -1, playing = null, secs, big = false, onPlay }: {
  parts: number[]; flagged?: number[]; done?: number; cur?: number; playing?: number | null; secs?: number; big?: boolean; onPlay?: (i: number) => void;
}) {
  const n = parts.length;
  const say = `${n} part${n === 1 ? "" : "s"}, ${cur >= 0 ? `speaking part ${cur + 1}` : flagged.length ? `part ${flagged.map((i) => i + 1).join(", ")} ${flagged.length > 1 ? "need" : "needs"} review` : "all passed"}`;
  const group = onPlay ? { role: "group", "aria-label": "Play from a part" } : { role: "img", "aria-label": say };
  return (
    <div className={`strip${big ? " big" : ""}`} {...group}>
      {parts.map((d, i) => {
        const cls = [flagged.includes(i) ? "f" : "", i <= done ? "d" : "", i === cur ? "cur" : "", i === playing ? "playing" : ""].filter(Boolean).join(" ");
        const style = { flex: `${d || 1} 1 0`, ["--secs" as string]: `${secs ?? d}s` };
        const num = big && <b aria-hidden="true">{i + 1}</b>;
        return onPlay
          ? <button key={i} className={cls} style={style} onClick={() => onPlay(i)} aria-label={`Play from part ${i + 1}${flagged.includes(i) ? ", needs review" : ""}`}>{num}</button>
          : <i key={i} className={cls} style={style}>{num}</i>;
      })}
    </div>
  );
}
