TakeTwo for Windows (NVIDIA RTX 30 / 40 / 50 series)
=====================================================

What you need
- Windows 10 or 11 (64-bit)
- An NVIDIA RTX 30, 40, or 50-series GPU with at least 8 GB of VRAM
  and an up-to-date NVIDIA Game Ready / Studio driver
  (AMD, Intel, laptops without an NVIDIA GPU, and older GTX/RTX 20 cards are not supported yet)
- About 10 GB of free disk space

How to run (3 steps)
1. Right-click TakeTwo-win-x64-cuda.zip -> Extract All...
   (Do not run files directly from inside the zip.)
2. Double-click get-models.cmd once to download the voice models (~6.2 GB).
   - If Windows SmartScreen warns "Windows protected your PC", click
     "More info" -> "Run anyway".
   - If the download is interrupted, double-click get-models.cmd again;
     it resumes where it stopped.
3. Double-click TakeTwo.cmd.
   - Your web browser opens automatically when TakeTwo is ready.
   - Keep the console window open while using TakeTwo; close it to stop.

Notes
- Models supported on Windows right now: Steady (Qwen3-TTS 1.7B, 10 languages:
  English, Chinese, Japanese, Korean, German, French, Spanish, Italian,
  Portuguese, Russian), plus Speech to Text (Whisper).
  Studio (VoxCPM2 / Filipino / emotion tags) is Mac-only for now.
- On 8 GB GPUs (such as RTX 5060, 4060, 3070), TakeTwo automatically runs
  Whisper verification on the CPU so Qwen3-TTS has enough VRAM.
- Your voices, scripts, and narrations are stored in:
  %LOCALAPPDATA%\TakeTwo\library
- Models are stored in:
  %LOCALAPPDATA%\TakeTwo\models

If something goes wrong
- Double-click TakeTwo-Report.cmd to generate a privacy-scrubbed
  taketwo-report.txt file and attach it to:
  https://github.com/fnikobanagyo-alt/taketwo/issues/new
