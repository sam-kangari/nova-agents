<#
.SYNOPSIS
    Nova Agents Windows + WSL2 capability probe (PowerShell 5.1 compatible).
.DESCRIPTION
    Runs probe.py inside WSL2 and performs Windows-side checks over
    \\wsl.localhost and wsl.exe stdio/process boundaries. Installs nothing,
    requires no admin rights, changes no system settings, and stores no
    user names, emails, or home paths.
#>
param(
    [string]$Distro = "",
    [string]$OutFile = ""
)

$ErrorActionPreference = "Stop"
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$probePyPath = Join-Path $scriptDir "probe.py"
if (-not (Test-Path $probePyPath)) {
    throw "probe.py not found next to probe.ps1"
}
if ([string]::IsNullOrWhiteSpace($OutFile)) {
    $OutFile = Join-Path $scriptDir "probe-result.json"
}

function Quote-Arg {
    param([string]$Arg)
    if ($null -eq $Arg -or $Arg -eq "") {
        return '""'
    }
    if ($Arg -match '[\s"]') {
        return '"' + ($Arg -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
    }
    return $Arg
}

function Build-WslArgString {
    param([string[]]$LinuxArgs)
    $all = New-Object System.Collections.Generic.List[string]
    if (-not [string]::IsNullOrWhiteSpace($Distro)) {
        $all.Add("-d")
        $all.Add($Distro)
    }
    $all.Add("-e")
    foreach ($a in $LinuxArgs) {
        $all.Add($a)
    }
    $quoted = foreach ($item in $all) { Quote-Arg $item }
    return ($quoted -join " ")
}

function Invoke-Wsl {
    param(
        [string[]]$LinuxArgs,
        [string]$StdinText = $null,
        [int]$TimeoutMs = 60000
    )
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "wsl.exe"
    $psi.Arguments = Build-WslArgString -LinuxArgs $LinuxArgs
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    if ($null -ne $StdinText) {
        $proc.StandardInput.Write($StdinText)
    }
    $proc.StandardInput.Close()

    $outTask = $proc.StandardOutput.ReadToEndAsync()
    $errTask = $proc.StandardError.ReadToEndAsync()
    if (-not $proc.WaitForExit($TimeoutMs)) {
        try { $proc.Kill() } catch {}
        throw ("wsl.exe timed out running: " + ($LinuxArgs -join " "))
    }
    $proc.WaitForExit()
    [System.Threading.Tasks.Task]::WaitAll(@($outTask, $errTask))
    return [pscustomobject]@{
        ExitCode = $proc.ExitCode
        Stdout   = $outTask.Result
        Stderr   = $errTask.Result
    }
}

function Start-WslInteractive {
    param([string[]]$LinuxArgs)
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = "wsl.exe"
    $psi.Arguments = Build-WslArgString -LinuxArgs $LinuxArgs
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8

    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    return $proc
}

function Read-LineWithTimeout {
    param(
        [System.IO.StreamReader]$Reader,
        [int]$TimeoutMs = 5000
    )
    $task = $Reader.ReadLineAsync()
    if ($task.Wait($TimeoutMs)) {
        return $task.Result
    }
    return $null
}

function Get-WslVersionSummary {
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = "wsl.exe"
        $psi.Arguments = "--version"
        $psi.UseShellExecute = $false
        $psi.CreateNoWindow = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $proc = New-Object System.Diagnostics.Process
        $proc.StartInfo = $psi
        [void]$proc.Start()
        $ms = New-Object System.IO.MemoryStream
        $proc.StandardOutput.BaseStream.CopyTo($ms)
        [void]$proc.WaitForExit(5000)
        $bytes = $ms.ToArray()
        if ($bytes.Length -eq 0) { return "unavailable" }
        $hasNull = $false
        for ($i = 1; $i -lt [Math]::Min($bytes.Length, 40); $i += 2) {
            if ($bytes[$i] -eq 0) { $hasNull = $true; break }
        }
        $text = if ($hasNull) {
            [System.Text.Encoding]::Unicode.GetString($bytes)
        } else {
            [System.Text.Encoding]::UTF8.GetString($bytes)
        }
        $lines = $text -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne "" }
        return ($lines -join " | ")
    } catch {
        return "unavailable"
    }
}

function Get-Utf32Codepoints {
    param([string]$Text)
    $cps = New-Object System.Collections.Generic.List[int]
    for ($idx = 0; $idx -lt $Text.Length; $idx++) {
        $cp = [char]::ConvertToUtf32($Text, $idx)
        $cps.Add($cp)
        if ([char]::IsHighSurrogate($Text[$idx])) {
            $idx++
        }
    }
    return $cps.ToArray()
}

function Compare-IntArrays {
    param([int[]]$A, [int[]]$B)
    if ($null -eq $A -or $null -eq $B) { return $false }
    if ($A.Length -ne $B.Length) { return $false }
    for ($i = 0; $i -lt $A.Length; $i++) {
        if ($A[$i] -ne $B[$i]) { return $false }
    }
    return $true
}

$wslDir = $null
$winTempDir = $null
$eventSubs = @()
$fsw = $null

try {
    Write-Host "[1/6] Initializing temporary WSL probe workspace..."
    $initRes = Invoke-Wsl -LinuxArgs @("python3", "-c", "import tempfile, json; print(json.dumps({'dir': tempfile.mkdtemp(prefix='nova_wsl_probe_')}))")
    if ($initRes.ExitCode -ne 0) {
        throw ("Failed to initialize WSL temp dir: " + $initRes.Stderr)
    }
    $wslDir = ($initRes.Stdout | ConvertFrom-Json).dir
    $wslProbePy = "$wslDir/probe.py"

    # Copy probe.py into WSL temp workspace via base64 (avoids UNC/path/encoding issues).
    $probeB64 = [Convert]::ToBase64String([System.IO.File]::ReadAllBytes($probePyPath))
    $copyRes = Invoke-Wsl -LinuxArgs @("sh", "-c", "base64 -d > '$wslProbePy'") -StdinText $probeB64
    if ($copyRes.ExitCode -ne 0) {
        throw ("Failed to copy probe.py into WSL: " + $copyRes.Stderr)
    }

    # Create a Windows-side temp directory (never written to result JSON) to test /mnt/c.
    $winTempName = "nova_wsl_probe_" + [Guid]::NewGuid().ToString("N").Substring(0, 8)
    $winTempDir = Join-Path ([System.IO.Path]::GetTempPath()) $winTempName
    New-Item -ItemType Directory -Path $winTempDir -Force | Out-Null
    $winTempForward = $winTempDir -replace "\\", "/"
    $mntCRes = Invoke-Wsl -LinuxArgs @("wslpath", "-u", $winTempForward)
    if ($mntCRes.ExitCode -ne 0) {
        throw ("wslpath -u failed: " + $mntCRes.Stderr)
    }
    $mntCDir = $mntCRes.Stdout.Trim()

    Write-Host "[2/6] Running Linux-side probes (Q1 flock, Q2 os.replace x200 on WSL and /mnt/c)..."
    $localRes = Invoke-Wsl -LinuxArgs @("python3", $wslProbePy, "--mode", "local-all", "--mnt-c-dir", $mntCDir) -TimeoutMs 120000
    if ($localRes.ExitCode -ne 0) {
        throw ("probe.py local-all failed: " + $localRes.Stderr)
    }
    $linuxProbe = $localRes.Stdout | ConvertFrom-Json

    Write-Host "[3/6] Testing \\wsl.localhost FileSystemWatcher vs direct UNC read (Q3 part A)..."
    $watchWslDir = "$wslDir/watch_test"
    $mkWatch = Invoke-Wsl -LinuxArgs @("mkdir", "-p", $watchWslDir)
    if ($mkWatch.ExitCode -ne 0) { throw $mkWatch.Stderr }
    $uncRes = Invoke-Wsl -LinuxArgs @("wslpath", "-w", $watchWslDir)
    if ($uncRes.ExitCode -ne 0) { throw ("wslpath -w failed: " + $uncRes.Stderr) }
    $watchUnc = $uncRes.Stdout.Trim()
    $uncRootScheme = if ($watchUnc -match '^(\\\\[^\\]+\\[^\\]+)\\') { $matches[1] } else { "unknown" }

    $uncAccessible = Test-Path -Path $watchUnc
    $watcherInitOk = $false
    $watcherError = $null
    $watcherCounts = @{ Created = 0; Changed = 0; Renamed = 0; Error = 0; Total = 0 }
    $mutateOk = $false
    $uncReadTeamOk = $false
    $uncReadEventsOk = $false
    $uncLastSeq = -1
    $uncUtf8Ok = $false

    if ($uncAccessible) {
        $subPrefix = "NovaWslWatch_" + [Guid]::NewGuid().ToString("N").Substring(0, 6)
        try {
            $fsw = New-Object System.IO.FileSystemWatcher
            $fsw.Path = $watchUnc
            $fsw.Filter = "*"
            $fsw.IncludeSubdirectories = $false
            $fsw.NotifyFilter = (
                [System.IO.NotifyFilters]::FileName -bor
                [System.IO.NotifyFilters]::LastWrite -bor
                [System.IO.NotifyFilters]::Size -bor
                [System.IO.NotifyFilters]::CreationTime
            )
            foreach ($evtName in @("Created", "Changed", "Renamed", "Error")) {
                $sub = Register-ObjectEvent -InputObject $fsw -EventName $evtName -SourceIdentifier "${subPrefix}_$evtName"
                $eventSubs += $sub
            }
            $fsw.EnableRaisingEvents = $true
            $watcherInitOk = $true
        } catch {
            $watcherError = $_.Exception.Message
        }

        $mutRes = Invoke-Wsl -LinuxArgs @("python3", $wslProbePy, "--mode", "mutate-files", "--dir", $watchWslDir)
        $mutateOk = ($mutRes.ExitCode -eq 0)

        # Pump PowerShell event queue for 2000ms to catch delayed UNC notifications.
        for ($i = 0; $i -lt 40; $i++) {
            Start-Sleep -Milliseconds 50
        }
        $events = Get-Event | Where-Object { $_.SourceIdentifier -like "${subPrefix}_*" }
        foreach ($ev in $events) {
            $kind = $ev.SourceIdentifier.Replace("${subPrefix}_", "")
            if ($watcherCounts.ContainsKey($kind)) {
                $watcherCounts[$kind]++
                $watcherCounts["Total"]++
            }
            Remove-Event -EventIdentifier $ev.EventIdentifier -ErrorAction SilentlyContinue
        }

        $teamUnc = Join-Path $watchUnc "team.json"
        $eventsUnc = Join-Path $watchUnc "events.jsonl"
        if (Test-Path $teamUnc) {
            try {
                $teamObj = [System.IO.File]::ReadAllText($teamUnc, [System.Text.Encoding]::UTF8) | ConvertFrom-Json
                $uncLastSeq = $teamObj.seq
                $uncReadTeamOk = ($teamObj.seq -eq 5)
                $uncUtf8Ok = ($teamObj.note -eq ("cafe " + [char]0x2713))
            } catch {}
        }
        if (Test-Path $eventsUnc) {
            try {
                $evLines = [System.IO.File]::ReadAllLines($eventsUnc, [System.Text.Encoding]::UTF8)
                $uncReadEventsOk = ($evLines.Count -eq 5)
            } catch {}
        }
    }

    Write-Host "[4/6] Benchmarking snapshot polling via wsl.exe x10 (Q3 part B)..."
    $snapDir = "$wslDir/snap_poll"
    $setupSnap = Invoke-Wsl -LinuxArgs @("python3", $wslProbePy, "--mode", "snapshot-sim", "--dir", $snapDir, "--setup")
    if ($setupSnap.ExitCode -ne 0) { throw $setupSnap.Stderr }

    $pollLatencies = New-Object System.Collections.Generic.List[double]
    $pollPayloadBytes = 0
    $pollAllValid = $true
    for ($i = 0; $i -lt 10; $i++) {
        $sw = [System.Diagnostics.Stopwatch]::StartNew()
        $snapRes = Invoke-Wsl -LinuxArgs @("python3", $wslProbePy, "--mode", "snapshot-sim", "--dir", $snapDir)
        $parsed = $snapRes.Stdout | ConvertFrom-Json
        $sw.Stop()
        if ($snapRes.ExitCode -ne 0 -or $null -eq $parsed -or $parsed.schema -ne 1) {
            $pollAllValid = $false
        }
        $pollPayloadBytes = [System.Text.Encoding]::UTF8.GetByteCount($snapRes.Stdout.Trim())
        $pollLatencies.Add([Math]::Round($sw.Elapsed.TotalMilliseconds, 2))
    }
    $sortedPoll = $pollLatencies | Sort-Object
    $pollMean = [Math]::Round((($pollLatencies | Measure-Object -Average).Average), 2)
    $pollMedian = [Math]::Round(($sortedPoll[4] + $sortedPoll[5]) / 2.0, 2)

    Write-Host "[5/6] Testing wsl.exe stdin close and kill on child+grandchild process group (Q4)..."
    function Run-WslTreeTest {
        param(
            [string]$SubDir,
            [bool]$UseStdinGuard,
            [string]$Action
        )
        $treeDir = "$wslDir/$SubDir"
        $treeArgs = @("python3", $wslProbePy, "--mode", "tree-probe", "--dir", $treeDir)
        if ($UseStdinGuard) { $treeArgs += "--stdin-guard" }
        $p = Start-WslInteractive -LinuxArgs $treeArgs
        $startupLine = Read-LineWithTimeout -Reader $p.StandardOutput -TimeoutMs 8000
        $startupOk = -not [string]::IsNullOrWhiteSpace($startupLine)
        $exitedEarly = $false
        $exitCode = $null

        if ($Action -eq "close_stdin") {
            $p.StandardInput.Close()
            $waitMs = if ($UseStdinGuard) { 3000 } else { 1500 }
            $exitedEarly = $p.WaitForExit($waitMs)
            if ($exitedEarly) { $exitCode = $p.ExitCode }
            else { try { $p.Kill() } catch {} }
        } elseif ($Action -eq "kill_wsl") {
            try { $p.Kill() } catch {}
            $exitedEarly = $p.WaitForExit(2000)
            Start-Sleep -Milliseconds 1000
        }
        $p.Dispose()

        $chk = Invoke-Wsl -LinuxArgs @("python3", $wslProbePy, "--mode", "check-pids", "--dir", $treeDir, "--kill")
        $chkObj = $chk.Stdout | ConvertFrom-Json
        return [ordered]@{
            startup_ok            = $startupOk
            stdin_guard           = $UseStdinGuard
            windows_action        = $Action
            wsl_exited_in_window  = $exitedEarly
            wsl_exit_code         = $exitCode
            alive_before_cleanup  = $chkObj.alive_before_cleanup
            alive_after_cleanup   = $chkObj.alive_after_cleanup
        }
    }

    $q4NoGuardClose = Run-WslTreeTest -SubDir "tree_4a" -UseStdinGuard $false -Action "close_stdin"
    $q4GuardClose   = Run-WslTreeTest -SubDir "tree_4b" -UseStdinGuard $true  -Action "close_stdin"
    $q4GuardKill    = Run-WslTreeTest -SubDir "tree_4c" -UseStdinGuard $true  -Action "kill_wsl"

    Write-Host "[6/6] Testing line-by-line UTF-8 JSON streaming over wsl.exe stdio (Q5)..."
    $sp = Start-WslInteractive -LinuxArgs @("python3", $wslProbePy, "--mode", "stdio-stream")
    $sp.StandardInput.Close()
    $swStream = [System.Diagnostics.Stopwatch]::StartNew()
    $arrivals = New-Object System.Collections.Generic.List[double]
    $streamJsonOk = $true
    $streamUtf8Ok = $true
    $sawCr = $false
    while ($true) {
        $line = Read-LineWithTimeout -Reader $sp.StandardOutput -TimeoutMs 5000
        if ($null -eq $line) { break }
        $arrivals.Add([Math]::Round($swStream.Elapsed.TotalMilliseconds, 1))
        if ($line.Contains("`r")) { $sawCr = $true }
        try {
            $obj = $line | ConvertFrom-Json
            $actualCps = Get-Utf32Codepoints -Text $obj.text
            $expectedCps = [int[]]$obj.codepoints
            if (-not (Compare-IntArrays -A $actualCps -B $expectedCps)) {
                $streamUtf8Ok = $false
            }
        } catch {
            $streamJsonOk = $false
            $streamUtf8Ok = $false
        }
    }
    [void]$sp.WaitForExit(3000)
    $spExitCode = $sp.ExitCode
    $sp.Dispose()
    $streamSpanMs = if ($arrivals.Count -ge 2) { [Math]::Round($arrivals[$arrivals.Count - 1] - $arrivals[0], 1) } else { 0.0 }

    $finalReport = [ordered]@{
        schema = 1
        windows_env = [ordered]@{
            os_version         = [System.Environment]::OSVersion.VersionString
            powershell_version = $PSVersionTable.PSVersion.ToString()
            wsl_version        = Get-WslVersionSummary
            unc_root_scheme    = $uncRootScheme
        }
        linux_probe = $linuxProbe
        q3_wsl_localhost = [ordered]@{
            unc_accessible       = $uncAccessible
            watcher_init_ok      = $watcherInitOk
            watcher_error        = $watcherError
            mutate_ok            = $mutateOk
            watcher_event_counts = $watcherCounts
            unc_read_team_ok     = $uncReadTeamOk
            unc_read_events_ok   = $uncReadEventsOk
            unc_last_seq         = $uncLastSeq
            unc_utf8_ok          = $uncUtf8Ok
        }
        q3_snapshot_poll_via_wsl_exe = [ordered]@{
            iterations    = 10
            all_valid     = $pollAllValid
            payload_bytes = $pollPayloadBytes
            min_ms        = $sortedPoll[0]
            median_ms     = $pollMedian
            mean_ms       = $pollMean
            max_ms        = $sortedPoll[$sortedPoll.Count - 1]
            samples_ms    = $pollLatencies.ToArray()
        }
        q4_wsl_process_tree = [ordered]@{
            close_stdin_no_guard = $q4NoGuardClose
            close_stdin_guarded  = $q4GuardClose
            kill_wsl_guarded     = $q4GuardKill
        }
        q5_wsl_stdio_utf8 = [ordered]@{
            lines_received      = $arrivals.Count
            arrivals_ms         = $arrivals.ToArray()
            span_ms             = $streamSpanMs
            incremental_arrival = ($streamSpanMs -ge 500.0)
            saw_carriage_return = $sawCr
            json_parsed_ok      = $streamJsonOk
            utf8_codepoints_ok  = $streamUtf8Ok
            exit_code           = $spExitCode
        }
    }

    $jsonOut = $finalReport | ConvertTo-Json -Depth 10
    [System.IO.File]::WriteAllText($OutFile, $jsonOut + "`n", (New-Object System.Text.UTF8Encoding($false)))
    Write-Host ""
    Write-Host "Done. Saved result to: $OutFile"
}
finally {
    if ($null -ne $fsw) {
        try { $fsw.EnableRaisingEvents = $false; $fsw.Dispose() } catch {}
    }
    foreach ($sub in $eventSubs) {
        try { Unregister-Event -SubscriptionId $sub.Id -ErrorAction SilentlyContinue } catch {}
    }
    if ($null -ne $winTempDir -and (Test-Path $winTempDir)) {
        Remove-Item -Path $winTempDir -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($null -ne $wslDir) {
        try {
            Invoke-Wsl -LinuxArgs @("python3", "$wslDir/probe.py", "--mode", "cleanup-dir", "--dir", $wslDir) | Out-Null
        } catch {}
    }
}
