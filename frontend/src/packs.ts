/** First-run model packs. `voices` are engine ids; `parts` are helper downloads (backend engines.SETUP_PARTS)
 *  that would otherwise be fetched on first use. A backend test checks both. */
const PARTS = ["speech-check", "voice-cleanup"]; // every pack: checking takes, and cleaning up a new voice's recording

export const PACKS = [
  { id: "quick", name: "Quick", blurb: "For drafts and smaller Macs.", voices: ["qwen3-tts-0.6b"], parts: PARTS },
  { id: "balanced", name: "Balanced", blurb: "Recommended. Steady, natural narration for long scripts.", voices: ["qwen3-tts-1.7b"], parts: PARTS },
  { id: "quality", name: "Quality", blurb: "Adds Studio: 48 kHz, 30 languages including Filipino, follows direction.", voices: ["qwen3-tts-1.7b", "voxcpm2"], parts: PARTS },
  {
    id: "everything", name: "Everything", blurb: "Every voice model. OmniVoice and Fish Audio S2 Pro are for non-commercial use only.",
    voices: ["qwen3-tts-1.7b", "voxcpm2", "qwen3-tts-0.6b", "chatterbox", "chatterbox-multilingual", "fish-s2-pro", "omnivoice"],
    parts: [...PARTS, "chatterbox-parts"],
  },
];

export const PART_INFO: Record<string, { name: string; role: string; license: string }> = {
  "speech-check": { name: "Whisper large-v3-turbo", role: "Speech check", license: "MIT" },
  "voice-cleanup": { name: "Sidon restoration", role: "Voice clean-up", license: "MIT" },
  "chatterbox-parts": { name: "S3 speech tokenizer", role: "Needed by Chatterbox", license: "see model card" },
};
