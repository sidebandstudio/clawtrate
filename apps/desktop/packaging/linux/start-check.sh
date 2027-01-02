#!/usr/bin/env bash
# Starts the installed Clawtrate as its menu entry does, on a display and with a home of its own,
# and checks what a person relies on (docs/development/packaging.md, Linux). Its window opens and
# stays open, with the class the menu entry names (StartupWMClass). Each page runs in Chromium's
# sandbox: seccomp filtering ("Seccomp: 2" in /proc/<pid>/status) in a PID namespace of its own
# (NSpid has two ids). No process of the app runs with --no-sandbox. With --apparmor it also checks
# that the app runs under its own AppArmor profile.
#
# Run it as a user who is not root, with xvfb-run, xauth, xprop, xwininfo and dbus-run-session
# installed. It stops only the processes it started.
set -euo pipefail

entry=/usr/share/applications/clawtrate.desktop

if [ "${CLAWTRATE_START_CHECK:-}" != inside ]; then
  if [ "$(id -u)" = 0 ]; then
    echo "start-check: run it as a user who is not root." >&2
    exit 1
  fi
  home=$(mktemp -d)
  trap 'rm -rf "$home"' EXIT
  mkdir -m 700 "$home/runtime"
  # On X11 under Xvfb, with every place the app keeps something in the new home.
  env -u WAYLAND_DISPLAY -u DISPLAY CLAWTRATE_START_CHECK=inside HOME="$home" \
    XDG_CONFIG_HOME="$home/.config" XDG_DATA_HOME="$home/.local/share" \
    XDG_CACHE_HOME="$home/.cache" XDG_STATE_HOME="$home/.local/state" \
    XDG_RUNTIME_DIR="$home/runtime" \
    xvfb-run -a -s "-screen 0 1280x800x24" dbus-run-session -- "$0" "$@"
  exit
fi

problems=0
fail() {
  echo "start-check: $*" >&2
  problems=$((problems + 1))
}

# The menu entry's own command, with no link: `%u` stands for none.
command=$(sed -n 's/^Exec=//p' "$entry")
read -r -a argv <<< "${command% %u}"
log=$HOME/app.log
"${argv[@]}" > "$log" 2>&1 &
app=$!
started=$SECONDS
echo "Started ${argv[*]} as process $app."

# Whether process $1 still runs: there, and not a zombie its parent has yet to collect.
running() {
  local line
  read -r line 2> /dev/null < "/proc/$1/stat" || return 1
  line=${line##*) }
  [ "${line:0:1}" != Z ]
}

stop() {
  kill -TERM "$app" 2> /dev/null || true
  for _ in $(seq 30); do
    running "$app" || break
    sleep 0.5
  done
  if running "$app"; then
    fail "the app did not quit on SIGTERM"
    kill -KILL "$app" 2> /dev/null || true
  fi
  wait "$app" 2> /dev/null || true
}

# The app's window: a top-level window it shows, with its process id.
window=
for _ in $(seq 60); do
  if ! running "$app"; then
    cat "$log" >&2
    echo "start-check: the app quit before its window opened." >&2
    exit 1
  fi
  for id in $(xwininfo -root -children | awk '$1 ~ /^0x/ { print $1 }'); do
    pid=$(xprop -id "$id" _NET_WM_PID 2> /dev/null | awk '{ print $3 }')
    if [ "$pid" = "$app" ] && xwininfo -id "$id" | grep -q 'Map State: IsViewable'; then
      window=$id
      break 2
    fi
  done
  sleep 1
done
if [ -z "$window" ]; then
  fail "no window of the app showed within a minute"
  stop
  cat "$log" >&2
  exit 1
fi
echo "Its window $window showed after $((SECONDS - started)) seconds: $(xprop -id "$window" WM_NAME)."
# Desktops match the window to its menu entry by either of WM_CLASS's two names.
class=$(xprop -id "$window" WM_CLASS)
echo "$class"
wanted=$(sed -n 's/^StartupWMClass=//p' "$entry")
[ "$class" = "WM_CLASS(STRING) = \"$wanted\", \"$wanted\"" ] ||
  fail "the window's class is not the menu entry's StartupWMClass, $wanted"

# Still running some 20 seconds after it started.
while ((SECONDS - started < 20)); do sleep 1; done
running "$app" || fail "the app quit within 20 seconds of starting"

# The time process $1 started, in clock ticks after boot, from /proc/<pid>/stat: with its id, it
# names that one process, never a later one given the same id.
started_at() {
  local line fields
  read -r line 2> /dev/null < "/proc/$1/stat" || return 1
  fields=(${line##*) })
  echo "${fields[19]}"
}

# Every process the app started, from each one's parent in /proc/<pid>/stat.
declare -A parent start
for stat in /proc/[0-9]*/stat; do
  read -r line 2> /dev/null < "$stat" || continue
  fields=(${line##*) })
  pid=${stat#/proc/}
  parent[${pid%/stat}]=${fields[1]}
  start[${pid%/stat}]=${fields[19]}
done
processes=("$app")
for ((i = 0; i < ${#processes[@]}; i++)); do
  for pid in "${!parent[@]}"; do
    [ "${parent[$pid]}" = "${processes[$i]}" ] && processes+=("$pid")
  done
done
echo "The app runs ${#processes[@]} processes."

renderers=0
for pid in "${processes[@]}"; do
  arguments=$(tr '\0' ' ' < "/proc/$pid/cmdline" 2> /dev/null) || continue
  type=$(grep -o -- '--type=[a-z-]*' <<< "$arguments" | head -n 1 || true)
  type=${type:---type=browser}
  echo "Process $pid: ${type#--type=}."
  case "$arguments" in *--no-sandbox*) fail "process $pid ($type) runs with --no-sandbox" ;; esac
  [ "$type" = --type=renderer ] || continue
  # A page process that has ended meanwhile is not counted.
  status=$(cat "/proc/$pid/status" 2> /dev/null) || continue
  renderers=$((renderers + 1))
  seccomp=$(awk '/^Seccomp:/ { print $2 }' <<< "$status")
  ids=$(awk '/^NSpid:/ { print NF - 1 }' <<< "$status")
  nspid=$(grep '^NSpid:' <<< "$status" | tr -s ' \t' ' ' || true)
  echo "Page process $pid: Seccomp: $seccomp, $nspid."
  [ "$seccomp" = 2 ] || fail "page process $pid is not filtered by seccomp (Seccomp: $seccomp)"
  [ "${ids:-0}" -ge 2 ] || fail "page process $pid is not in a PID namespace of its own ($nspid)"
done
[ "$renderers" -gt 0 ] || fail "the app runs no page process"

if [ "${1:-}" = --apparmor ]; then
  label=$(cat "/proc/$app/attr/current")
  echo "The app runs under the AppArmor profile $label."
  [ "$label" = "clawtrate (unconfined)" ] || fail "the app does not run under its AppArmor profile"
fi

stop
# What the app started ends with it; anything left is stopped by its process id, once its start
# time shows it is still the process the app started.
ours() { running "$1" && [ "$(started_at "$1")" = "${start[$1]}" ]; }
for _ in $(seq 20); do
  left=()
  for pid in "${processes[@]}"; do ours "$pid" && left+=("$pid"); done
  [ "${#left[@]}" -gt 0 ] || break
  sleep 0.5
done
for pid in "${left[@]}"; do
  fail "process $pid outlived the app"
  kill -KILL "$pid" 2> /dev/null || true
done

if [ "$problems" -gt 0 ]; then
  cat "$log" >&2
  exit 1
fi
echo "Clawtrate started, showed its window and kept every page in the sandbox."
