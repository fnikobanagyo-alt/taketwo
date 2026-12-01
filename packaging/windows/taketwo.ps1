# TakeTwo.cmd runs this: start the engine, wait until it answers, open the browser, and write
# taketwo-report.txt if it fails. -ReportOnly (TakeTwo-Report.cmd) writes the report without starting anything.
# Windows PowerShell 5.1 reads this file: keep it ASCII.
param([switch]$ReportOnly)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

$app = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot "models.ps1")
. (Join-Path $PSScriptRoot "report.ps1")

$data = $env:TAKETWO_DATA
if (-not $data) { $data = Join-Path $env:LOCALAPPDATA "TakeTwo\library" }
$models = $env:TAKETWO_MODELS
if (-not $models) { $models = Join-Path $env:LOCALAPPDATA "TakeTwo\models" }
$issues = "https://github.com/fnikobanagyo-alt/taketwo/issues/new"
$quiet = [bool]$env:TAKETWO_NO_BROWSER   # the build's own test: no windows

function Save-Report($Reason, $Code) {
    $path = New-TakeTwoReport -AppDir $app -ModelsDir $models -Reason $Reason -ExitCode $Code
    Write-Host ""
    Write-Host $Reason
    Write-Host "A report was saved: $path"
    Write-Host "Read it first, then attach it here: $issues"
    if (-not $quiet) { Start-Process notepad.exe -ArgumentList "`"$path`"" }
}

function Open-Page($Url) {
    if ($quiet) { return }
    try { Start-Process $Url } catch { Write-Host "Open this address in your browser: $Url" }
}

function Test-Answer($Url) {
    try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 5 "$Url/api/status" | Out-Null; return $true }
    catch { return $false }
}

function Get-NvidiaVramMb {
    $smi = (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if (-not $smi) { return $null }
    try {
        $line = & $smi --query-gpu=memory.total --format=csv,noheader,nounits 2>$null | Select-Object -First 1
        $val = 0
        if ($line -and [int]::TryParse($line.Trim(), [ref]$val)) { return $val }
    } catch {}
    return $null
}

try {
    if ($ReportOnly) { Save-Report "Report made on request." $null; exit 0 }

    $engine = Join-Path $app "taketwo-engine.exe"
    if (-not (Test-Path -LiteralPath $engine)) {
        Save-Report "taketwo-engine.exe is not in the TakeTwo folder. Extract the whole zip (right-click it, Extract All). If antivirus removed the file, say so in your report." $null
        exit 1
    }
    $missing = @($TakeTwoModels | Where-Object { -not (Test-Path -LiteralPath (Join-Path $models $_.Path)) })
    if ($missing.Count) {
        Write-Host "TakeTwo needs its model files first. Double-click get-models.cmd (about 6.2 GB, once), then run TakeTwo.cmd again."
        exit 1
    }

    # On 8-10 GB cards (e.g. RTX 5060 / 4060 / 3070), keep Whisper on CPU so Qwen3-TTS has enough VRAM.
    $vramMb = Get-NvidiaVramMb
    if (-not $env:TAKETWO_WHISPER_CPU -and $vramMb -and $vramMb -le 10240) {
        $env:TAKETWO_WHISPER_CPU = "1"
        Write-Host ("Detected {0:N0} MB GPU memory: running Whisper check on CPU to leave VRAM headroom for voice synthesis." -f $vramMb)
    }

    # a second double-click: open the running one instead of failing on the library lock
    $address = Join-Path $data "engine.json"
    if (Test-Path -LiteralPath $address) {
        $running = $null
        try { $running = (Get-Content -LiteralPath $address -Raw | ConvertFrom-Json).url } catch {}
        if ($running -and (Test-Answer $running)) {
            Write-Host "TakeTwo is already running: $running"
            Open-Page $running
            exit 0
        }
    }

    $env:TAKETWO_DATA = $data
    $env:TAKETWO_MODELS = $models
    $env:TAKETWO_FFMPEG = Join-Path $app "ffmpeg\ffmpeg.exe"
    $env:TAKETWO_FFPROBE = Join-Path $app "ffmpeg\ffprobe.exe"
    $log = Join-Path $app "engine.log"
    $out = Join-Path $app "engine.out.log"
    Remove-Item -LiteralPath $log, $out -ErrorAction SilentlyContinue

    Write-Host "Starting TakeTwo..."
    $p = Start-Process -FilePath $engine -ArgumentList "serve", "--ui", "ui" -WorkingDirectory $app `
        -NoNewWindow -PassThru -RedirectStandardOutput $out -RedirectStandardError $log
    $null = $p.Handle   # without this, Windows PowerShell loses the exit code

    $url = $null
    $deadline = (Get-Date).AddSeconds(120)   # antivirus scans the large GPU files on the first start
    while (-not $url -and -not $p.HasExited -and (Get-Date) -lt $deadline) {
        $ready = Get-Content -LiteralPath $out -ErrorAction SilentlyContinue | Select-String '"port":(\d+)' | Select-Object -First 1
        if ($ready) {
            $candidate = "http://127.0.0.1:" + $ready.Matches[0].Groups[1].Value
            if (Test-Answer $candidate) { $url = $candidate }
        }
        if (-not $url) { Start-Sleep -Milliseconds 300 }
    }

    if (-not $url) {
        if ($p.HasExited) {
            $p.WaitForExit()
            Save-Report "TakeTwo stopped while starting." $p.ExitCode
        } else {
            $p.Kill()
            Save-Report "TakeTwo did not answer within 120 seconds." $null
        }
        exit 1
    }

    Write-Host ""
    Write-Host "TakeTwo is running at $url"
    Write-Host "Keep this window open while you use it. Close the window to stop TakeTwo."
    Write-Host "If something fails inside TakeTwo, double-click TakeTwo-Report.cmd to save a report."
    Open-Page $url
    $p.WaitForExit()
    if ($p.ExitCode -ne 0) {
        Save-Report "TakeTwo stopped unexpectedly." $p.ExitCode
        exit 1
    }
    exit 0
} catch {
    Save-Report "The start script failed: $_" $null
    exit 1
}
