# Changelog

What changed in each version of TakeTwo. The first line under a version is what the in-app update card shows.

## 2.0.0 (first release, not yet published)

The first TakeTwo release: review every doubtful part by ear, compare takes, and get told about new versions.

### Added
- **Model picker.** Text to Speech picks a model from cards: Steady (the default), Studio (48 kHz, follows
  direction tags) and Quick (fastest), with language chips, a Download button, and every other model under Show
  all models. A pick is remembered for that voice only, so Studio picked for a Tagalog voice leaves English
  voices on Steady. Narrations started from Claude use the default model in Settings. The tier names are labels
  only; the audio is unchanged.
- **Your trained models.** A VoxCPM2 model trained on this computer, added with `scripts/install_model.py`, is
  listed beside Studio and under Your trained models on the Models page. It follows direction tags like Studio.
- **Direction tags.** `[whispers]`, `[excited]`, `[pause]` and more in a script, a Direction button on Text to
  Speech, and an optional Direction line for the whole narration. Followed by VoxCPM2 (a whisper is quiet and
  breathy, not unvoiced); other models ignore it and TakeTwo says so. Tags are never spoken or captioned. Not yet
  heard on a real narration. Describe a direction in your own words (`[low, steady voice]`), stack tags
  (`[annoyed] [under his breath]`), use `[short pause]`, and keep `...` and ALL CAPS for hesitation and stress.
  Sound effects such as `[music]` are left out. The Direction menu explains how it works and copies a prompt for
  an AI assistant.
- **Clearer guidance.** A note on what makes a good recording when cloning, and a line on how the language choice
  affects accent.
- **More narration languages, including Filipino.** A Language control on Text to Speech (it follows the voice
  until you change it), 30 languages in one list for cloning, the voice page and the Voices filter, and each
  model lists the languages it really speaks. When the chosen model doesn't speak the language, TakeTwo says so
  and offers one that does. Takes are checked in the narration's language. Not yet heard in any new language.
- **Voice language and accent.** Cloning can tell the language from the recording, a voice's language can be
  changed by re-analyzing it, and an optional accent label helps sort, filter and search your voices.
- **Review room.** One waveform of the finished narration with the parts that need review shaded, above one
  list of the script's parts. Each doubtful part says why and what was measured, with **Sounds fine** (undoable),
  **Re-speak** and **Edit words**. Optional keyboard shortcuts: Space, N/P, A, R, E.
- **Earlier takes.** Re-speaking a part keeps the previous take, so Take 1 and Take 2 can be heard side by side
  and either kept; the narration is re-mixed.
- **Studio Desk home**: resume your draft, jump to what needs review, recent scripts grouped with their takes.
- **History** groups takes of the same script, shows where a narration came from (MCP), and has folder buttons
  that show a narration's audio file in Finder or Explorer. Delete can be undone.
- **Composer**: a Title field, a notice when the same script was already narrated in that voice, and a
  collapsible Delivery & tone section.
- **Update check**: once at launch TakeTwo asks GitHub for the latest release and offers it in the sidebar;
  Update waits for running work, installs, and asks before restarting. Can be turned off in Settings.
- **MCP tools**: `respeak_part`, `fix_remaining`, `find_narration`, `stop_narration`, `resume_narration`,
  `get_subtitles`, `mark_sounds_fine`; richer `list_voices`, `get_status` and `get_audio` (`output_path`).
- API: accept/undo per part, take audio and select-take, restore after delete, search, and `source` and
  `title` stored on each narration.

### Changed
- **Softer S on Steady and Quick.** Studio finish now compresses before it de-esses, so the compressor no longer
  undoes the de-esser. In a blind listening test it cut harsh S on 3 of 4 voices and sounded more natural. Studio
  narrations keep the old order.
- Renamed from **VoiceForge** to **TakeTwo**. The old name keeps working for now: `VOICEFORGE_*` settings,
  the address file under both names, and the `voiceforge` MCP entry.
- New logo, wordmark and fonts (Instrument Serif headings, Instrument Sans text).
- Wording follows the glossary: "Needs review", "Re-speak", "Stopped", "part".
- Telemetry to Microsoft is now turned off in the voice clean-up library (ONNX Runtime), so it creates no device ID.

### Accessibility
- Text contrast meets WCAG AA in light and dark mode; no text under 12 px.
- Space no longer steals focused buttons; every icon button, switch and dropdown is labelled; dropdowns work
  with the keyboard; dialogs trap focus; reduced-motion is respected.

## Before TakeTwo (published as VoiceForge, 2026-11-25)

First public version: voice cloning, long narration with every part checked, re-speak, subtitles, MCP server.
