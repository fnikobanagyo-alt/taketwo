# get-models.cmd runs this: download the model files into %LOCALAPPDATA%\TakeTwo\models (or TAKETWO_MODELS)
# and check each against its SHA-256. A stopped download continues on the next run.
# Windows PowerShell 5.1 reads this file: keep it ASCII.
param([long]$MaxBytes = [long]::MaxValue)   # the build's own test fetches only the small files
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
. (Join-Path $PSScriptRoot "models.ps1")

$models = $env:TAKETWO_MODELS
if (-not $models) { $models = Join-Path $env:LOCALAPPDATA "TakeTwo\models" }

function Get-Size($Path) { if (Test-Path -LiteralPath $Path) { (Get-Item -LiteralPath $Path).Length } else { 0 } }
function Test-Hash($Path, $Sha256) { (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -eq $Sha256 }

try {
    $wanted = @($TakeTwoModels | Where-Object { $_.Size -le $MaxBytes })
    New-Item -ItemType Directory -Force -Path $models | Out-Null

    $need = [long]0
    foreach ($m in $wanted) {
        $dest = Join-Path $models $m.Path
        if ((Get-Size $dest) -ne $m.Size) { $need += $m.Size - [Math]::Min((Get-Size "$dest.part"), $m.Size) }
    }
    $drive = (Get-Item -LiteralPath $models).PSDrive
    if ($drive.Free -and $need -gt 0 -and $drive.Free -lt ($need + 1GB)) {
        throw ("Not enough free space on drive {0}: {1:N1} GB needed, {2:N1} GB free." -f $drive.Name, ($need / 1GB), ($drive.Free / 1GB))
    }

    $i = 0
    foreach ($m in $wanted) {
        $i++
        $dest = Join-Path $models $m.Path
        Write-Host ("[{0}/{1}] {2} ({3:N0} MB)" -f $i, $wanted.Count, $m.Path, ($m.Size / 1MB))
        if ((Get-Size $dest) -eq $m.Size -and (Test-Hash $dest $m.Sha256)) { Write-Host "  already here"; continue }
        New-Item -ItemType Directory -Force -Path (Split-Path -Parent $dest) | Out-Null
        $part = "$dest.part"
        if ((Get-Size $part) -gt $m.Size) { Remove-Item -LiteralPath $part }
        if ((Get-Size $part) -ne $m.Size) {
            # curl.exe ships with Windows 10 and 11; -C - continues a partial file
            & curl.exe --location --fail --retry 5 --retry-delay 5 --continue-at - --output $part $m.Url
            if ($LASTEXITCODE -ne 0) { throw "The download stopped (curl exit code $LASTEXITCODE). Run get-models.cmd again; it continues where it stopped." }
        }
        if (-not (Test-Hash $part $m.Sha256)) {
            Remove-Item -LiteralPath $part
            throw "$($m.Path) arrived damaged and was deleted. Run get-models.cmd again."
        }
        Move-Item -LiteralPath $part -Destination $dest -Force
    }
    Write-Host ""
    Write-Host "All model files are ready. You can now double-click TakeTwo.cmd."
    exit 0
} catch {
    Write-Host ""
    Write-Host "$_"
    exit 1
}
