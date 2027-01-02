#!/usr/bin/env bash
# Opens clawtrate: links through the installed menu entry, as a browser hands one to the system,
# with `xdg-open` and the handler the package registered (docs/development/packaging.md, Linux).
# Each link is a chat link whose words are new for each run, with an `&` and an escaped space a
# shell or the entry's `%u` could break. A chat link opens a place and fills a draft; it sends
# nothing.
#
# With Clawtrate closed: the menu entry starts the app with the whole link after `--`, read from
# the process's own arguments, and its window opens. With Clawtrate open: the app runs on a
# DevTools port of its own, `xdg-open` starts a second copy that hands the link over and ends,
# and the window's page gets the link's values, read through that port. One app keeps running.
#
# Run it as a user who is not root, with xvfb-run, xauth, xprop, xwininfo, dbus-run-session,
# xdg-open, update-desktop-database's cache and python3 installed. It stops only the processes
# it started, by their ids.
set -euo pipefail

entry=/usr/share/applications/clawtrate.desktop

if [ "${CLAWTRATE_LINK_CHECK:-}" != inside ]; then
  if [ "$(id -u)" = 0 ]; then
    echo "link-check: run it as a user who is not root." >&2
    exit 1
  fi
  home=$(mktemp -d)
  trap 'rm -rf "$home"' EXIT
  mkdir -m 700 "$home/runtime"
  # On X11 under Xvfb, with no desktop named, so xdg-open reads the desktop database itself, and
  # with every place the app keeps something in the new home.
  env -u WAYLAND_DISPLAY -u DISPLAY -u XDG_CURRENT_DESKTOP -u DESKTOP_SESSION \
    CLAWTRATE_LINK_CHECK=inside HOME="$home" \
    XDG_CONFIG_HOME="$home/.config" XDG_DATA_HOME="$home/.local/share" \
    XDG_CACHE_HOME="$home/.cache" XDG_STATE_HOME="$home/.local/state" \
    XDG_RUNTIME_DIR="$home/runtime" \
    xvfb-run -a -s "-screen 0 1280x800x24" dbus-run-session -- "$0" "$@"
  exit
fi

problems=0
fail() {
  echo "link-check: $*" >&2
  problems=$((problems + 1))
}

handler=$(xdg-mime query default x-scheme-handler/clawtrate)
echo "xdg-open opens clawtrate: links with $handler."
[ "$handler" = clawtrate.desktop ] || fail "clawtrate: links open with '$handler', not clawtrate.desktop"
command=$(sed -n 's/^Exec=//p' "$entry")
program=${command%% *}

# A chat link of this run's own: its words, and the 64 hex digits of an engine no app here knows.
hex() { od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; }
bot=link-check
gateway=$(hex 32)
words() { echo "Opened by xdg-open $1 $(hex 8)"; }
link() { echo "clawtrate://chat?bot=$bot&gateway=$gateway&text=${1// /%20}"; }

# Whether process $1 still runs: there, and not a zombie its parent has yet to collect.
running() {
  local line
  read -r line 2> /dev/null < "/proc/$1/stat" || return 1
  line=${line##*) }
  [ "${line:0:1}" != Z ]
}

# A process's command line, its arguments joined by spaces, as Chromium's own processes rewrite
# theirs, and empty once it has ended.
arguments() {
  local given
  given=$(tr '\0' ' ' 2> /dev/null < "/proc/$1/cmdline") || return 0
  echo "${given% }"
}

# The app's processes: the program with no --type, as Chromium's own processes all have one.
apps() {
  local pid given
  for pid in /proc/[0-9]*; do
    pid=${pid#/proc/}
    given=$(arguments "$pid")
    case "$given" in "$program" | "$program "*) ;; *) continue ;; esac
    case " $given " in *" --type="*) continue ;; esac
    echo "$pid"
  done
}

# Waits up to a minute for a window of process $1 to show, and prints its id.
window_of() {
  local id pid
  for _ in $(seq 60); do
    running "$1" || return 1
    for id in $(xwininfo -root -children | awk '$1 ~ /^0x/ { print $1 }'); do
      pid=$(xprop -id "$id" _NET_WM_PID 2> /dev/null | awk '{ print $3 }')
      if [ "$pid" = "$1" ] && xwininfo -id "$id" | grep -q 'Map State: IsViewable'; then
        echo "$id"
        return
      fi
    done
    sleep 1
  done
  return 1
}

# Stops process $1, which this check started, and waits until it and every app process are gone.
stop() {
  kill -TERM "$1" 2> /dev/null || true
  for _ in $(seq 30); do
    running "$1" || break
    sleep 0.5
  done
  if running "$1"; then
    fail "the app did not quit on SIGTERM"
    kill -KILL "$1" 2> /dev/null || true
  fi
  for _ in $(seq 20); do
    [ -z "$(apps)" ] && return
    sleep 0.5
  done
  fail "app processes outlived the app: $(apps | tr '\n' ' ')"
}

[ -z "$(apps)" ] || {
  echo "link-check: Clawtrate already runs here." >&2
  exit 1
}

# 1. Clawtrate closed: the menu entry starts it with the link.
closed=$(link "$(words closed)")
xdg-open "$closed" > "$HOME/closed.log" 2>&1 &
opener=$!
app=
for _ in $(seq 30); do
  app=$(apps | head -n 1)
  [ -n "$app" ] && break
  sleep 0.5
done
if [ -z "$app" ]; then
  running "$opener" && kill -TERM "$opener" 2> /dev/null
  cat "$HOME/closed.log" >&2
  echo "link-check: xdg-open started no Clawtrate with Clawtrate closed." >&2
  exit 1
fi
# Chromium joins the arguments of its first process with spaces, and a link holds no space.
given=$(arguments "$app")
echo "With Clawtrate closed, xdg-open started process $app: $given"
[ "$given" = "$program -- $closed" ] || fail "the app was not started with the link after --"
if window=$(window_of "$app"); then
  echo "Its window $window showed."
else
  fail "no window of the app showed"
fi
stop "$app"
# xdg-open waits for the program it started, or has handed it over and ended.
for _ in $(seq 10); do
  running "$opener" || break
  sleep 0.5
done
running "$opener" && kill -TERM "$opener" 2> /dev/null
wait "$opener" 2> /dev/null || true

# 2. Clawtrate open: the menu entry's command, with a DevTools port before its `--`. An app with a
# DevTools port keeps its data in a fresh folder unless it is given one, so it is given the folder
# the first start used: the one a second copy finds the open app by.
data=$XDG_CONFIG_HOME/Clawtrate
[ -d "$data" ] || fail "the app kept no data in $data"
read -r -a argv <<< "${command% %u}"
[ "${argv[-1]}" = -- ] || fail "the menu entry's command does not end in -- %u"
switches=(--remote-debugging-port=0 "--user-data-dir=$data")
"${argv[@]:0:${#argv[@]}-1}" "${switches[@]}" -- > "$HOME/open.log" 2>&1 &
app=$!
echo "Started ${argv[*]:0:${#argv[@]}-1} ${switches[*]} -- as process $app."
if ! window=$(window_of "$app"); then
  stop "$app"
  cat "$HOME/open.log" >&2
  echo "link-check: no window of the app showed." >&2
  exit 1
fi
echo "Its window $window showed."
# Chromium says where DevTools listens, on its first process's error output.
port=
for _ in $(seq 30); do
  port=$(sed -n 's|^DevTools listening on ws://127\.0\.0\.1:\([0-9]*\)/.*|\1|p' "$HOME/open.log")
  [ -n "$port" ] && break
  sleep 0.5
done

# Evaluates $1 in the app's page, which the preload gives `clawtrateHost`, and prints the value.
page() {
  python3 -I - "$port" "$1" << 'PY'
import base64, json, os, socket, struct, sys, urllib.request
from urllib.parse import urlparse

port, expression = sys.argv[1], sys.argv[2]
targets = json.load(urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=10))
pages = [t for t in targets if t.get("type") == "page" and "webSocketDebuggerUrl" in t]
for target in pages:
    url = urlparse(target["webSocketDebuggerUrl"])
    sock = socket.create_connection((url.hostname, url.port), timeout=10)
    key = base64.b64encode(os.urandom(16)).decode()
    sock.sendall(
        (f"GET {url.path} HTTP/1.1\r\nHost: {url.netloc}\r\nUpgrade: websocket\r\n"
         f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n").encode()
    )
    reply = b""
    while b"\r\n\r\n" not in reply:
        reply += sock.recv(1)
    if b" 101 " not in reply.split(b"\r\n")[0]:
        sys.exit(f"DevTools refused the connection: {reply.splitlines()[0]!r}")

    def exactly(n):
        data = b""
        while len(data) < n:
            chunk = sock.recv(n - len(data))
            if not chunk:
                sys.exit("DevTools closed the connection")
            data += chunk
        return data

    def send(message):
        data = json.dumps(message).encode()
        mask = os.urandom(4)
        size = len(data)
        head = bytes([0x81]) + (
            bytes([0x80 | size]) if size < 126 else bytes([0x80 | 126]) + struct.pack(">H", size)
        )
        sock.sendall(head + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def receive():
        first, second = exactly(2)
        size = second & 0x7F
        if size == 126:
            size = struct.unpack(">H", exactly(2))[0]
        elif size == 127:
            size = struct.unpack(">Q", exactly(8))[0]
        data = exactly(size)
        return json.loads(data) if first & 0x0F == 1 else None

    send({"id": 1, "method": "Runtime.evaluate",
          "params": {"expression": f"typeof window.clawtrateHost === 'object' ? ({expression}) : undefined",
                     "returnByValue": True}})
    while (answer := receive()) is None or answer.get("id") != 1:
        pass
    sock.close()
    value = answer.get("result", {}).get("result", {}).get("value")
    if value is not None:
        print(value)
        sys.exit()
sys.exit("no page of the app has clawtrateHost")
PY
}

if [ -z "$port" ]; then
  fail "the app opened no DevTools port"
else
  # Beside the page's own listener: what the preload hands on, as the page gets it.
  page "(window.linksHeard = [], window.clawtrateHost.onChatLink((l) => window.linksHeard.push(l)), 'listening')" > /dev/null
  text=$(words open)
  open=$(link "$text")
  xdg-open "$open" > "$HOME/second.log" 2>&1 &
  opener=$!
  for _ in $(seq 30); do
    running "$opener" || break
    sleep 0.5
  done
  if running "$opener"; then
    fail "xdg-open did not end within 15 seconds with Clawtrate open"
    kill -TERM "$opener" 2> /dev/null || true
  fi
  code=0
  wait "$opener" 2> /dev/null || code=$?
  [ "$code" = 0 ] || fail "xdg-open ended with $code with Clawtrate open: $(cat "$HOME/second.log")"
  expression="JSON.stringify(window.linksHeard.map(({ status, link }) => ({ status, ...link })))"
  wanted=$(printf '[{"status":"valid","bot":"%s","gateway":"%s","text":"%s"}]' "$bot" "$gateway" "$text")
  heard=
  for _ in $(seq 30); do
    heard=$(page "$expression")
    [ "$heard" = "$wanted" ] && break
    sleep 0.5
  done
  echo "With Clawtrate open, its page got $heard."
  [ "$heard" = "$wanted" ] || fail "the page did not get the link's values once: wanted $wanted"
  others=$(apps | grep -vx "$app" || true)
  [ -z "$others" ] || fail "another Clawtrate kept running: $(tr '\n' ' ' <<< "$others")"
fi
stop "$app"

if [ "$problems" -gt 0 ]; then
  cat "$HOME/closed.log" "$HOME/open.log" >&2
  exit 1
fi
echo "Clawtrate got each link through its menu entry, closed and open."
