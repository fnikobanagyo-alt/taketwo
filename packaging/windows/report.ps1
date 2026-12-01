# Writes taketwo-report.txt, the file a tester attaches after a failure. The page it goes to is public,
# so the home folder, the user name and the computer name are replaced before anything is written.
# Windows PowerShell 5.1 reads this file: keep it ASCII.

function Protect-Text {
    param([string]$Text, [string]$AppDir, [string]$HomeDir, [string[]]$UserName, [string[]]$ComputerName)
    if (-not $Text) { return "" }
    foreach ($pair in @(@{ Path = $AppDir; As = "<TakeTwo folder>" }, @{ Path = $HomeDir; As = "~" })) {
        $parts = @("$($pair.Path)" -split '[\\/]+' | Where-Object { $_ })
        if ($parts.Count -lt 2) { continue }   # never replace a bare drive
        # either slash, doubled backslashes (JSON, debug output), any letter case
        $pattern = ($parts | ForEach-Object { [regex]::Escape($_) }) -join '[\\/]+'
        $Text = [regex]::Replace($Text, $pattern, $pair.As, "IgnoreCase")
    }
    # any other profile folder, including short names such as C:\Users\SOMEON~1
    $Text = [regex]::Replace($Text, '(?:\b[A-Z]:)?[\\/]+Users[\\/]+[^\\/\r\n"''<>|:*?]+', "~", "IgnoreCase")
    foreach ($pair in @(@{ Names = $UserName; As = "<user>" }, @{ Names = $ComputerName; As = "<computer>" })) {
        foreach ($name in $pair.Names) {
            if (-not $name) { continue }
            $pattern = '(?<![\p{L}\p{Nd}])' + [regex]::Escape($name) + '(?![\p{L}\p{Nd}])'
            $Text = [regex]::Replace($Text, $pattern, $pair.As, "IgnoreCase")
        }
    }
    return $Text
}

function Invoke-Captured([string]$Program, [string[]]$Arguments) {
    $ErrorActionPreference = "Continue"   # a program writing to stderr is not a script error
    try {
        $out = @(& $Program @Arguments 2>&1 | ForEach-Object { "$_" })
        return $out + "(exit code $LASTEXITCODE)"
    } catch {
        return @("could not run: $_")
    }
}

function Get-ExitText($Code) {
    if ($null -eq $Code) { return "none (the engine was still running, or was not started)" }
    $hint = switch ([int]$Code) {
        0 { "normal stop" }
        2 { "the engine reported an error; see the log below" }
        -1073741515 { "a DLL is missing: extract the whole zip again, and check antivirus quarantine" }
        -1073741701 { "a DLL does not fit this program" }
        -1073741819 { "the program crashed (access violation)" }
        -1073740791 { "the program stopped itself after an internal error; often the graphics card or its memory" }
        -1073741795 { "this processor lacks an instruction the program needs" }
        default { "" }
    }
    return ("{0} (0x{0:X8}) {1}" -f [int]$Code, $hint).TrimEnd()
}

function Get-LogTail([string]$Path, [int]$Lines) {
    if (-not (Test-Path -LiteralPath $Path)) { return @("(no file)") }
    try { return @(Get-Content -LiteralPath $Path -Tail $Lines -Encoding UTF8 -ErrorAction Stop) }
    catch { return @("(could not read: $_)") }
}

function New-TakeTwoReport {
    param([string]$AppDir, [string]$ModelsDir, [string]$Reason, $ExitCode)
    $r = New-Object System.Collections.Generic.List[string]
    $r.Add("TakeTwo test report (Windows CUDA build)")
    $r.Add("Made: $(Get-Date -Format 'yyyy-MM-dd HH:mm')")
    $r.Add("What happened: $Reason")
    $r.Add("Engine exit code: $(Get-ExitText $ExitCode)")
    $r.Add("TAKETWO_WHISPER_CPU: $(if ($env:TAKETWO_WHISPER_CPU) { $env:TAKETWO_WHISPER_CPU } else { '(unset)' })")
    $build = Join-Path $AppDir "BUILD.txt"
    if (Test-Path -LiteralPath $build) { $r.Add("Build: $(Get-Content -LiteralPath $build -TotalCount 1)") }

    $r.Add(""); $r.Add("== Computer")
    try {
        $os = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop
        $r.Add("Windows: $($os.Caption) $($os.Version)")
        $r.Add(("Memory: {0:N1} GB, {1:N1} GB free" -f ($os.TotalVisibleMemorySize / 1MB), ($os.FreePhysicalMemory / 1MB)))
    } catch {
        $r.Add("Windows: $([Environment]::OSVersion.VersionString)")
    }
    try { $r.Add("Processor: $((Get-CimInstance Win32_Processor -ErrorAction Stop | Select-Object -First 1).Name)") } catch {}

    $r.Add(""); $r.Add("== Graphics card (nvidia-smi: name, driver, video memory, in use)")
    $smi = (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if ($smi) { $r.AddRange([string[]](Invoke-Captured $smi @("--query-gpu=name,driver_version,memory.total,memory.used", "--format=csv"))) }
    else { $r.Add("nvidia-smi not found (no NVIDIA driver, or no NVIDIA card)") }

    $r.Add(""); $r.Add("== Engine version")
    $engine = Join-Path $AppDir "taketwo-engine.exe"
    if (Test-Path -LiteralPath $engine) { $r.AddRange([string[]](Invoke-Captured $engine @("--version"))) }
    else { $r.Add("taketwo-engine.exe is missing") }

    $r.Add(""); $r.Add("== Files")
    foreach ($m in $TakeTwoModels) {
        $f = Join-Path $ModelsDir $m.Path
        $state = "missing"
        if (Test-Path -LiteralPath $f) {
            $size = (Get-Item -LiteralPath $f).Length
            $state = if ($size -eq $m.Size) { "present" } else { "wrong size ($size of $($m.Size) bytes)" }
        }
        $r.Add("model $($m.Path): $state")
    }
    foreach ($f in "ffmpeg\ffmpeg.exe", "ffmpeg\ffprobe.exe", "ui\index.html") {
        $r.Add("$($f): $(if (Test-Path -LiteralPath (Join-Path $AppDir $f)) { 'present' } else { 'missing' })")
    }

    $r.Add(""); $r.Add("== Engine output (last 20 lines)")
    $r.AddRange([string[]](Get-LogTail (Join-Path $AppDir "engine.out.log") 20))
    $r.Add(""); $r.Add("== Engine log (last 200 lines)")
    $r.AddRange([string[]](Get-LogTail (Join-Path $AppDir "engine.log") 200))

    $text = Protect-Text -Text ($r -join "`r`n") -AppDir $AppDir -HomeDir $env:USERPROFILE `
        -UserName @($env:USERNAME) -ComputerName @($env:COMPUTERNAME, [System.Net.Dns]::GetHostName())
    $path = Join-Path $AppDir "taketwo-report.txt"
    Set-Content -LiteralPath $path -Value $text -Encoding UTF8
    return $path
}
