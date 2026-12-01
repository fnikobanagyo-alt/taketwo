# Assembles the self-contained Windows CUDA zip from rust/out/cuda-build, frontend/dist, ffmpeg, and packaging/windows.
# Run on windows-2022 in .github/workflows/windows-cuda.yml.
param(
    [string]$CudaBuildDir = "rust/out/cuda-build",
    [string]$UiDir = "frontend/dist",
    [string]$FfmpegDir = "dist-windows/ffmpeg",
    [string]$OutDir = "dist-windows",
    [string]$ZipName = "TakeTwo-win-x64-cuda.zip",
    [string]$BuildInfo = ""
)
$ErrorActionPreference = "Stop"

$pkg = $PSScriptRoot
$repo = Resolve-Path (Join-Path $pkg "..\..")
$stage = Join-Path $OutDir "TakeTwo"
if (Test-Path -LiteralPath $stage) { Remove-Item -Recurse -Force -LiteralPath $stage }
New-Item -ItemType Directory -Force -Path $stage, (Join-Path $stage "scripts"), (Join-Path $stage "ffmpeg"), (Join-Path $stage "ui"), (Join-Path $stage "licenses") | Out-Null

# 1. Engine executable, ONNX Runtime DLL, and NVIDIA CUDA redistributable DLLs right next to the exe
Copy-Item -LiteralPath (Join-Path $CudaBuildDir "taketwo-engine.exe") -Destination $stage
Copy-Item -LiteralPath (Join-Path $CudaBuildDir "onnxruntime.dll") -Destination $stage
$cudaDlls = Get-ChildItem -Path (Join-Path $CudaBuildDir "cuda") -Filter "*.dll" -ErrorAction Stop
if ($cudaDlls.Count -eq 0) { throw "No CUDA DLLs found in $CudaBuildDir/cuda" }
foreach ($dll in $cudaDlls) {
    Copy-Item -LiteralPath $dll.FullName -Destination $stage
}

# Verify critical DLLs are present beside taketwo-engine.exe
foreach ($pat in "onnxruntime.dll", "cudart64_*.dll", "cublas64_*.dll", "cublasLt64_*.dll") {
    if (-not (Get-ChildItem -Path $stage -Filter $pat)) {
        throw "Required DLL matching '$pat' is missing from $stage"
    }
}

# 2. FFmpeg + FFprobe
Copy-Item -LiteralPath (Join-Path $FfmpegDir "ffmpeg.exe") -Destination (Join-Path $stage "ffmpeg")
Copy-Item -LiteralPath (Join-Path $FfmpegDir "ffprobe.exe") -Destination (Join-Path $stage "ffmpeg")
if (Test-Path -LiteralPath (Join-Path $FfmpegDir "LICENSE.txt")) {
    Copy-Item -LiteralPath (Join-Path $FfmpegDir "LICENSE.txt") -Destination (Join-Path $stage "licenses\FFmpeg-LICENSE.txt")
}

# 3. Built React UI
if (-not (Test-Path -LiteralPath (Join-Path $UiDir "index.html"))) {
    throw "Frontend build missing at $UiDir/index.html"
}
Copy-Item -Recurse -Path (Join-Path $UiDir "*") -Destination (Join-Path $stage "ui")

# 4. Launchers, helper scripts, README, and licenses
foreach ($f in "TakeTwo.cmd", "get-models.cmd", "TakeTwo-Report.cmd", "README-Windows.txt") {
    Copy-Item -LiteralPath (Join-Path $pkg $f) -Destination $stage
}
foreach ($f in "models.ps1", "get-models.ps1", "taketwo.ps1", "report.ps1") {
    Copy-Item -LiteralPath (Join-Path $pkg $f) -Destination (Join-Path $stage "scripts")
}
if (Test-Path -LiteralPath (Join-Path $CudaBuildDir "licenses")) {
    Copy-Item -Recurse -Path (Join-Path $CudaBuildDir "licenses\*") -Destination (Join-Path $stage "licenses")
}
foreach ($f in "LICENSE", "NOTICE") {
    $src = Join-Path $repo $f
    if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination (Join-Path $stage "licenses\TakeTwo-$f.txt") }
}

# 5. Build stamp
$stamp = if ($BuildInfo) { $BuildInfo } else { "local $(Get-Date -Format 'yyyy-MM-dd HH:mm')" }
Set-Content -LiteralPath (Join-Path $stage "BUILD.txt") -Value $stamp -Encoding ASCII

# 6. Zip with a top-level TakeTwo/ folder inside
$zipPath = Join-Path (Resolve-Path $OutDir) $ZipName
if (Test-Path -LiteralPath $zipPath) { Remove-Item -Force -LiteralPath $zipPath }
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory((Resolve-Path $stage), $zipPath, [System.IO.Compression.CompressionLevel]::Optimal, $true)

$zipMb = [Math]::Round((Get-Item -LiteralPath $zipPath).Length / 1MB, 1)
Write-Host "Built $zipPath ($zipMb MB)"
