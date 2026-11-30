import type { Engine } from "./api";

/** Purpose-named tiers for three models, keyed by engine id (a backend test checks the ids exist). Names only: no audio differs. */
export const TIERS: Record<string, { name: string; tagline: string; badge: string }> = {
  "qwen3-tts-1.7b": { name: "Steady", tagline: "Steady, natural narration for long scripts. The default.", badge: "Recommended" },
  "voxcpm2": { name: "Studio", tagline: "48 kHz output and the most languages. Follows direction tags like [whispers].", badge: "Follows direction" },
  "qwen3-tts-0.6b": { name: "Quick", tagline: "The fastest model here, for drafts. Slightly less close to the voice.", badge: "Fastest" },
};
export const TIER_IDS = Object.keys(TIERS);
const SAMPLE_KHZ: Record<string, number> = { "qwen3-tts-1.7b": 24, "qwen3-tts-0.6b": 24, voxcpm2: 48, "fish-s2-pro": 44.1 };

/** The tier name for a tier model, else the model's own name. */
export const modelName = (e: Pick<Engine, "id" | "name">) => TIERS[e.id]?.name ?? e.name;
export const modelBadge = (e: Engine) => TIERS[e.id]?.badge ?? (e.id === "fish-s2-pro" ? "Non-commercial · experimental" : "");
/** The real model name, licence and sample rate, for the muted line. */
export const modelFacts = (e: Engine) => [e.name.replace(/ \(.*/, ""), e.license, SAMPLE_KHZ[e.id] ? `${SAMPLE_KHZ[e.id]} kHz` : ""].filter(Boolean).join(" · ");
