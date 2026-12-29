$ErrorActionPreference = 'Stop'
$logDir = Join-Path $env:GITHUB_WORKSPACE 'wsl-logs'
New-Item -ItemType Directory -Force $logDir | Out-Null
Start-Transcript -Path (Join-Path $logDir 'wsl-smoke.log')
function Invoke-Wsl {
  & wsl.exe @args
  if ($LASTEXITCODE -ne 0) { throw "wsl.exe failed with exit code $LASTEXITCODE" }
}
try {
  Write-Host 'Windows (WSL2), beta. This runner may lack nested virtualization or require a reboot.'
  Write-Host 'A skipped or failed attempt proves no Windows GUI support.'
  & wsl.exe --install --no-distribution
  if ($LASTEXITCODE -ne 0) { throw 'WSL installation failed or requires a reboot. WSL2 and WSLg were not verified.' }
  Invoke-Wsl --update
  Invoke-Wsl --set-default-version 2
  Invoke-Wsl --install --distribution Ubuntu --web-download --no-launch
  Invoke-Wsl --set-version Ubuntu 2
  Invoke-Wsl --list --verbose
  $workspace = (& wsl.exe -d Ubuntu -u root -- wslpath -a $env:GITHUB_WORKSPACE).Trim()
  if ($LASTEXITCODE -ne 0 -or !$workspace) { throw 'Ubuntu did not start. No install or GUI checks were completed.' }
  $kernel = (& wsl.exe -d Ubuntu -u root -- uname -r) -join ''
  if ($kernel -notmatch 'WSL2') { throw "Expected a WSL2 kernel, got $kernel" }
  Invoke-Wsl -d Ubuntu -u root -- bash -lc 'apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y xvfb xauth x11-utils x11-apps imagemagick'
  Invoke-Wsl -d Ubuntu -u root -- bash -lc "apt-get install -y '$workspace/artifacts/nova-agents-linux-amd64.deb'"
  Invoke-Wsl -d Ubuntu -u root -- bash -lc 'id nova-smoke >/dev/null 2>&1 || useradd -m -s /bin/bash nova-smoke'
  Write-Host 'PROVED: WSL2 Ubuntu starts and the amd64 deb installs.'
  Invoke-Wsl -d Ubuntu -u nova-smoke -- bash -lc "xvfb-run -a bash '$workspace/desktop/testing/installed-smoke.sh'"
  Write-Host 'PROVED: installed Linux app starts in WSL2 under xvfb. This does not prove WSLg.'
  & wsl.exe -d Ubuntu -u nova-smoke -- bash -lc 'test -d /mnt/wslg && test -n "$DISPLAY" && xdpyinfo >/dev/null 2>&1'
  if ($LASTEXITCODE -eq 0) {
    Invoke-Wsl -d Ubuntu -u nova-smoke -- env "NOVA_SCREENSHOT=$workspace/wsl-logs/wslg-window.png" bash "$workspace/desktop/testing/installed-smoke.sh"
    Write-Host 'PROVED: a Nova Agents window appears on the WSLg display. Screenshot saved if capture succeeded.'
    Write-Host 'NOT PROVED: manual Windows interaction or the Start menu shortcut.'
  } else {
    Write-Host 'NOT PROVED: WSLg window or screenshot. This runner has no usable WSLg display.'
  }
} catch {
  Write-Host "INCOMPLETE: $($_.Exception.Message)"
  Write-Host 'Only the PROVED lines above are evidence. A normal Windows 11 machine still needs a manual WSLg check.'
  throw
} finally {
  Stop-Transcript
}
