#!/usr/bin/env bash
# What Clawtrate's Debian package put on this computer, checked as root right after
# `apt-get install ./clawtrate_<version>_<architecture>.deb` (docs/development/packaging.md, Linux):
# the app, its /usr/bin link, its sandbox helper's mode, its libraries, its menu entry and its
# handling of clawtrate: links. With --apparmor it also checks that the AppArmor profile is in
# place and loaded, as it has to be where AppArmor restricts unprivileged user namespaces.
set -euo pipefail

app=/opt/Clawtrate
problems=0
fail() {
  echo "installed-check: $*" >&2
  problems=$((problems + 1))
}

status=$(dpkg-query -W -f='${Status}' clawtrate 2>/dev/null || true)
[ "$status" = "install ok installed" ] || fail "dpkg lists clawtrate as '$status', not installed"
[ -x "$app/clawtrate" ] || fail "$app/clawtrate is not a program"
[ "$(readlink -f /usr/bin/clawtrate)" = "$app/clawtrate" ] ||
  fail "/usr/bin/clawtrate does not lead to $app/clawtrate"

# The postinst's own rule: the setuid helper only where root cannot make a user namespace, as in a
# container. Everywhere else Chromium sandboxes itself in namespaces of its own.
if [[ -L /proc/self/ns/user ]] && unshare --user true 2>/dev/null; then want=755; else want=4755; fi
mode=$(stat -c %a "$app/chrome-sandbox")
owner=$(stat -c %u:%g "$app/chrome-sandbox")
[ "$mode" = "$want" ] || fail "$app/chrome-sandbox has mode $mode, not $want"
[ "$owner" = 0:0 ] || fail "$app/chrome-sandbox belongs to $owner, not root"
echo "The sandbox helper has mode $mode."

# Every program and library of the package finds every library it needs.
checked=0
while IFS= read -r -d '' file; do
  [ "$(head -c 4 "$file" | od -An -tx1 | tr -d ' \n')" = 7f454c46 ] || continue
  checked=$((checked + 1))
  missing=$(ldd "$file" 2>&1 | grep 'not found' || true)
  [ -z "$missing" ] || fail "$file needs a library this computer lacks: $(echo $missing)"
done < <(find "$app" -type f -print0)
[ "$checked" -ge 4 ] || fail "only $checked programs and libraries were found in $app"
echo "$checked programs and libraries find every library they need."

entry=/usr/share/applications/clawtrate.desktop
[ -f "$entry" ] || fail "$entry is missing"
[ -f /usr/share/icons/hicolor/512x512/apps/clawtrate.png ] || fail "the menu entry's icon is missing"
if command -v desktop-file-validate >/dev/null; then
  desktop-file-validate "$entry" || fail "$entry is not a valid menu entry"
fi
# Where the desktop database is kept, the menu entry handles clawtrate: links.
if command -v update-desktop-database >/dev/null; then
  grep -q '^x-scheme-handler/clawtrate=\(.*;\)\?clawtrate\.desktop;' \
    /usr/share/applications/mimeinfo.cache ||
    fail "the desktop database does not name clawtrate.desktop for clawtrate: links"
fi

if [ "${1:-}" = --apparmor ]; then
  cmp -s "$app/resources/apparmor-profile" /etc/apparmor.d/clawtrate ||
    fail "/etc/apparmor.d/clawtrate is not the package's AppArmor profile"
  grep -qx 'clawtrate (unconfined)' /sys/kernel/security/apparmor/profiles ||
    fail "the kernel has not loaded the clawtrate AppArmor profile"
  echo "The AppArmor profile is loaded: $(grep '^clawtrate ' /sys/kernel/security/apparmor/profiles)."
fi

if [ "$problems" -gt 0 ]; then exit 1; fi
echo "Clawtrate is installed as it should be."
