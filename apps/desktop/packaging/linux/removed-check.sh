#!/usr/bin/env bash
# What `apt-get purge clawtrate` left on this computer, checked as root right after it: nothing. No
# file of the package, no /usr/bin link or alternative, no AppArmor profile, whether on disk,
# compiled or loaded, and no handler for clawtrate: links.
set -euo pipefail

problems=0
fail() {
  echo "removed-check: $*" >&2
  problems=$((problems + 1))
}

status=$(dpkg-query -W -f='${db:Status-Abbrev}' clawtrate 2>/dev/null || true)
case "$status" in "" | un*) ;; *) fail "dpkg still lists clawtrate as '$status'" ;; esac
for path in /opt/Clawtrate /usr/bin/clawtrate /etc/alternatives/clawtrate \
  /var/lib/dpkg/alternatives/clawtrate /usr/share/applications/clawtrate.desktop \
  /usr/share/icons/hicolor/*/apps/clawtrate.png /usr/share/doc/clawtrate \
  /etc/apparmor.d/clawtrate /etc/apparmor.d/cache/clawtrate /var/cache/apparmor/*/clawtrate; do
  if [ -e "$path" ] || [ -L "$path" ]; then fail "$path is still there"; fi
done
profiles=/sys/kernel/security/apparmor/profiles
if [ -r "$profiles" ] && grep -q '^clawtrate ' "$profiles"; then
  fail "the kernel still has the clawtrate AppArmor profile"
fi
cache=/usr/share/applications/mimeinfo.cache
if [ -f "$cache" ] && grep -q 'clawtrate\.desktop' "$cache"; then
  fail "the desktop database still names clawtrate.desktop"
fi

if [ "$problems" -gt 0 ]; then exit 1; fi
echo "Nothing of Clawtrate is left."
