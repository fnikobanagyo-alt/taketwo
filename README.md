# TakeTwo


A private voice-cloning studio that runs locally on your Mac or Windows PC. It focuses on one thing: long narration
that sounds like the cloned voice, with every part checked for dropouts, cut-off endings and wrong words.
Inspired by [ElevenLabs](https://elevenlabs.io), but everything runs on your own computer.

![Checks](https://github.com/fnikobanagyo-alt/taketwo/actions/workflows/check.yml/badge.svg)

![The review room: the narration's waveform with the part that needs review shaded, and that part's reason with Sounds fine, Re-speak and Edit words](.github/assets/review.png)

| Home | |
|---|---|
| ![Studio Desk home: resume a draft, jump to what needs review, recent scripts and voices](.github/assets/home.png) | Every part of a narration is checked for cut-off endings, wrong words, stray sounds and voice drift. What the checks doubt lands in the review room for you to hear and keep, re-speak or edit. |

See [CHANGELOG.md](CHANGELOG.md) for what's new, [CONTRIBUTING.md](CONTRIBUTING.md) to help, and
[SECURITY.md](SECURITY.md) to report a problem privately.

> **Use it responsibly.** Clone only your own voice, or a voice whose owner has given you permission. Don't
> use it to impersonate, deceive or harass anyone. Follow the laws where you live and label synthetic speech
> where that is expected.

## Download the app

### Mac (Apple Silicon, macOS 14+)
You don't need Homebrew, Python, git or Node.

1. Download **TakeTwo-mac-arm64.zip** from the [Releases page](https://github.com/fnikobanagyo-alt/taketwo/releases/tag/edge), unzip it and move **TakeTwo** to Applications.
2. The first time, macOS says "TakeTwo" Not Opened because the app isn't signed with an Apple developer account. Press **Done**, open **System Settings → Privacy & Security**, scroll to the Security section and press **Open Anyway** next to TakeTwo, then confirm. You only do this once.
3. The first launch sets TakeTwo up and downloads about 1 GB (the splash screen shows progress). Voice models download the first time they're needed (about 2 GB for your first voice, more for your first narration), so keep a connection and about 10 GB free.
4. **Updates arrive on every merge to main.** When one is ready, the sidebar shows **Restart to update**. TakeTwo downloads it, restarts, and goes back to the previous version by itself if the new one doesn't start.

Your library (voices, scripts, narrations) lives in `~/Library/Application Support/TakeTwo Library` and is never touched by updates. Help → Open data folder shows it. The program files are in `~/Library/Application Support/TakeTwo Engine`; delete that folder to reinstall.

The app carries its own `uv` and a GPLv3 build of `ffmpeg` (see [NOTICE](NOTICE)).

### Windows (NVIDIA RTX 30, 40, or 50 series, 8 GB+ VRAM)
No Python, CUDA Toolkit, git or Node required — just an up-to-date NVIDIA driver and ~10 GB free disk space.

1. Download **TakeTwo-win-x64-cuda.zip** from the [Releases page](https://github.com/fnikobanagyo-alt/taketwo/releases/tag/edge), right-click it and choose **Extract All...**.
2. Double-click **`get-models.cmd`** once to download the voice models (~6.2 GB; resumes automatically if interrupted). If Windows SmartScreen appears, click **More info → Run anyway**.
3. Double-click **`TakeTwo.cmd`**. Your browser opens automatically when TakeTwo is ready; keep the console window open while using it.

Windows runs the Rust + CUDA engine with **Steady** (Qwen3-TTS 1.7B, 10 languages) and Speech to Text (Whisper). Studio (VoxCPM2 / Filipino / direction tags) is Mac-only for now. Your library lives in `%LOCALAPPDATA%\TakeTwo\library`. If anything fails, double-click **`TakeTwo-Report.cmd`** and attach `taketwo-report.txt` to a GitHub issue.

## What you need (installing from source)
- A Mac with **Apple Silicon** (M1 or newer), **macOS 14+**. Developed on an M4 Pro with 24 GB of memory; the models use about 6 GB.
- About **10 GB of free disk space**: roughly 1 GB of Python packages and 6.2 GB of models (Qwen3-TTS 4.3 GB,
  Whisper 1.5 GB, Sidon 0.5 GB), plus room for recordings. Models download from Hugging Face the first time
  they're needed: about 2 GB for your first voice, the rest for your first narration. After that it works offline.
- [Homebrew](https://brew.sh), then:

```bash
brew install python@3.11 ffmpeg node
```

## Install and start

```bash
git clone https://github.com/fnikobanagyo-alt/taketwo.git
cd taketwo
./start.sh
```

The first run takes several minutes. Your browser opens when it's ready. Later runs start in seconds and
pick up updates after `git pull`. A git copy updates itself to tagged releases only; for the latest main, run `git pull && ./start.sh`. To check the requirements without installing anything: `./start.sh --check`.

**Optional desktop app.** It uses this folder's engine, so keep the folder where it is:

```bash
./start.sh --setup
cd desktop && npm ci && npm run dist
ditto dist/mac-arm64/TakeTwo.app /Applications/TakeTwo.app
```

## Your first narration
1. **Voices → Clone a voice.** Add 1 to 5 minutes of one person speaking, in a quiet room.
2. **Text to Speech.** Choose the voice, paste a script (up to 10,000 words) and press Narrate.
3. **Listen.** A narration ends as *Done*, or *Done, needs a listen* with the doubtful parts listed. The checks
   are good but not perfect, so listen before publishing. Any part can be re-spoken on its own.
4. **Export** WAV, MP3, SRT, VTT or the script.

## Tips for a close clone
- One speaker, no music, steady microphone distance.
- Pick the reference clip whose delivery matches what you want.
- Correct names Whisper misheard in the reference transcript.
- Add hard names in **Settings → Pronunciation fixes**.

## Models
| Model | Notes |
|---|---|
| Qwen3-TTS 1.7B (default) | Best all-round cloning, Apache-2.0 |
| VoxCPM2 | 48 kHz, Apache-2.0 |
| Qwen3-TTS 0.6B | Faster |
| Chatterbox / Multilingual | Very stable, MIT |
| Fish Audio S2 Pro | Expressive, **non-commercial** licence |
| OmniVoice | Fixed length, **non-commercial** model licence (CC-BY-NC) |

Model licences are separate from TakeTwo's. Check the model's page before commercial use.

## Direction tags
Put a tag in the script to change how the rest of that sentence is spoken. Use a known word (`[whispers]`,
`[softly]`, `[excited]`, `[happy]`, `[sad]`, `[angry]`, `[serious]`, `[calm]`, `[laughing]`, `[fast]`, `[slow]`) or
describe it in your own words, up to 60 characters of letters, spaces, commas and hyphens: `[low, steady voice]`,
`[warm, conversational tone]`, `[frustrated sigh]`. Tags side by side stack in order (`[annoyed] [under his
breath]`). `[short pause]` (0.4 s), `[pause]` (0.8 s) and `[long pause]` (1.6 s) add silence. Sound effects and
stage directions (`[music]`, `[door slams]`) are never spoken and are left out with a note. `...` adds weight or
hesitation and ALL CAPS stresses a word; both are kept as written. Tags are never spoken, and the spoken words
never change.

The **Direction** button on Text to Speech inserts a tag, explains how direction works, and copies a prompt for
any AI assistant that adds tags to a script without changing a word. The Direction field sets a line for every
part ("warm bedtime storyteller"). Only models that follow direction use them (VoxCPM2; Fish S2 Pro is
untested); the others ignore them, and TakeTwo says so. VoxCPM2 treats a sound like `[sigh]` as a description
of how the sentence is spoken, not as a recorded sound. A whisper from VoxCPM2 is quiet and breathy but still
voiced, and a directed part may sound less like the reference, so voice match and pitch are noted rather than
failed for it. Direction works best when it fits the voice's recording. Use tags sparingly. Models don't read
phonetic symbols: use the pronunciation list with a respelling.

## Privacy and safety
- Voices, scripts and audio stay on your computer. Nothing is uploaded. Model downloads and the Models
  page contact Hugging Face and PyPI. Once at launch TakeTwo asks GitHub whether a newer release exists; turn
  this off in Settings → Updates. Nothing about you, your voices or your scripts is sent.
- The engine listens only on this computer and refuses changes from other websites. It has no password, so
  any program already running under your account can use it.
- Never publish `data/`. Git ignores it, along with audio files.

## If something goes wrong
| Problem | Try |
|---|---|
| "can't start: … is missing" | Run the command it shows, then `./start.sh` again |
| Install stopped halfway | Run `./start.sh` again; it finishes the job |
| A model download stalls | Press Download again on the Models page; it resumes |
| Very slow rendering | Close memory-hungry apps. TakeTwo frees its models after 5 idle minutes |
| Old settings cause trouble | A damaged file is moved to `data/settings.json.broken` and defaults are used |
| Anything else | Desktop app log: `~/Library/Logs/TakeTwo/engine.log` |

## Publishing the app
Every push to main that passes the checks runs the `publish-edge` job in `.github/workflows/check.yml`. It builds
the interface and replaces `taketwo-engine.tar.gz` and `manifest.json` on the rolling `edge` pre-release
(`scripts/pack_engine.py` makes both). The app checks `manifest.json` at launch. `edge` is a pre-release, so
`releases/latest` stays the tagged version that git copies follow.

The app itself (the window) changes rarely. Build it with `cd desktop && npm run dist:release`, then attach
`desktop/dist-release/TakeTwo-mac-arm64.zip` to the `edge` release or a versioned release by hand.

## Updates
(Git copies.) When a new release is out, a card in the sidebar offers it. **Update** waits for running work to finish, moves
this copy to the release, reinstalls parts if needed and asks you to restart. Your library is never touched. If
anything fails it stays on the old version. A copy with its own edits, or one not installed with git, is not
updated automatically: run `git pull && ./start.sh` yourself. The desktop app's window shell only changes when
you rebuild it (`cd desktop && npm run dist`).

## Use it from Claude or your own tools
MCP server (needs [uv](https://docs.astral.sh/uv/)):

```bash
claude mcp add --scope user taketwo -- uv run --script "$PWD/mcp/taketwo_mcp.py"
```

Tools: `list_voices`, `generate_narration`, `get_status`, `get_timings`, `get_audio`.

HTTP: read `~/Library/Application Support/TakeTwo/engine.json` for the address; API docs are at `<address>/docs`.
`GET /api/generations/<id>` returns `status`, plus `outcome` (`clean` or `needs_listen`) and `review` (each doubtful
part with its text and reasons) once it's done.

## Development
```bash
backend/.venv/bin/python -B scripts/check.py     # backend tests and interface build, on temporary data
cd frontend && npm run dev                       # live interface, with the engine running
```
`backend/` is FastAPI and MLX, `frontend/` is React, `desktop/` is the Electron shell. `TAKETWO_DATA` points to
another library and `TAKETWO_PORT` forces a port (the old `VOICEFORGE_` names still work).

Publishing a release: set `APP_VERSION` in `backend/app/config.py`, commit, tag it (`git tag v2.1.0`), push the
tag, then publish a GitHub Release for that tag. The first line of its notes shows in the update card.

## Licence
[Apache-2.0](LICENSE). Not affiliated with the model authors.
