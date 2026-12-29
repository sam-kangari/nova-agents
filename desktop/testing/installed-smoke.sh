#!/bin/bash
set -euo pipefail

work=$(mktemp -d)
app_pid=
cleanup() {
  if [ -n "$app_pid" ]; then
    kill -TERM "$app_pid" 2>/dev/null || true
    for attempt in $(seq 1 5); do
      kill -0 "$app_pid" 2>/dev/null || break
      sleep 1
    done
    kill -KILL "$app_pid" 2>/dev/null || true
    wait "$app_pid" 2>/dev/null || true
  fi
  rm -rf "$work"
}
trap cleanup EXIT

[ "$(id -u)" != 0 ] || { echo 'FAIL: start the app as a normal user'; exit 1; }
[ "$(stat -c '%U:%G %a' /opt/nova-agents-app/chrome-sandbox)" = 'root:root 4755' ]
test -x /usr/bin/nova-agents-app
test -f /usr/share/applications/nova-agents-app.desktop
mkdir -p "$work/home"
HOME="$work/home" SHELL=/bin/bash PATH=/usr/bin:/bin nova-agents-app --ozone-platform=x11 --user-data-dir="$work/data" > "$work/app.log" 2>&1 &
app_pid=$!
window=
for attempt in $(seq 1 60); do
  if ! kill -0 "$app_pid" 2>/dev/null; then
    cat "$work/app.log"
    echo 'FAIL: installed application exited before showing a window'
    exit 1
  fi
  window=$(xwininfo -root -tree 2>/dev/null | awk '/"Nova Agents"/ { print $1; exit }')
  if [ -n "$window" ]; then break; fi
  sleep 1
done
cat "$work/app.log"
[ -n "$window" ] || { echo 'FAIL: no Nova Agents X11 window appeared'; exit 1; }
echo 'PROVED: the installed deb has a root-owned setuid sandbox and starts as a normal user with an X11 window.'
echo 'NOT PROVED: interactive project work, real provider logins, or Windows Start menu integration.'
if [ -n "${NOVA_SCREENSHOT:-}" ]; then
  if xwd -silent -id "$window" -out "$work/window.xwd" && convert "$work/window.xwd" "$NOVA_SCREENSHOT"; then
    echo "Captured application window: $NOVA_SCREENSHOT"
  else
    echo 'Screenshot unavailable; window startup was still verified.'
  fi
fi
kill -TERM "$app_pid"
for attempt in $(seq 1 20); do
  if ! kill -0 "$app_pid" 2>/dev/null; then
    wait "$app_pid"
    app_pid=
    echo 'PROVED: the installed app exits cleanly on SIGTERM.'
    exit 0
  fi
  sleep 1
done
echo 'FAIL: installed app did not exit on SIGTERM'
exit 1
