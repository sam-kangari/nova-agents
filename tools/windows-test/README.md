# Windows test

This is not the Windows app. The app is not ready yet.
This small test checks how Windows and WSL2 work together on your PC. We need the answers to build the app.

It installs nothing, needs no administrator rights and changes no settings.
It does not collect user names, emails or folder paths.

## What you need

- Windows 10 or 11 with WSL2 and a Linux distribution, for example Ubuntu.
- Python 3 inside WSL. To check, open PowerShell and run `wsl python3 --version`.

## Run it

1. Download the [ZIP file](https://github.com/sam-kangari/nova-agents/archive/refs/heads/desktop-app.zip) and extract it.
2. Open the extracted folder, then `tools`, then `windows-test`.
3. Click the address bar of the folder window, type `powershell` and press Enter.
4. Run:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\probe.ps1
   ```
   To test another distribution, add `-Distro Ubuntu` with its name.
5. Wait until it says `Done`. It takes about half a minute.

## Send the result

The test writes `probe-result.json` in the same folder. Send that file back.

If you see an error instead, copy the text from the window. Add the output of `wsl --status` and `wsl --version`.
