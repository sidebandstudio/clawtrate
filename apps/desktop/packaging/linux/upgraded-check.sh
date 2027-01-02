#!/usr/bin/env bash
# After an upgrade from one Clawtrate Debian package to a later one, checked as root:
#
#   upgraded-check.sh <earlier .deb> <later .deb>
#
# The later version is the one installed, and no file or link the earlier version installed is
# left unless the later version installs it too. installed-check.sh checks the rest.
set -euo pipefail

from=$1
to=$2
problems=0
fail() {
  echo "upgraded-check: $*" >&2
  problems=$((problems + 1))
}

old=$(dpkg-deb -f "$from" Version)
new=$(dpkg-deb -f "$to" Version)
dpkg --compare-versions "$new" gt "$old" || fail "$new is not later than $old"
installed=$(dpkg-query -W -f='${Version}' clawtrate)
[ "$installed" = "$new" ] || fail "dpkg lists clawtrate $installed, not $new"

# Paths as dpkg-deb lists them: ./opt/Clawtrate/... becomes /opt/Clawtrate/...; directories left out.
paths() { dpkg-deb --fsys-tarfile "$1" | tar -t | grep -v '/$' | sed 's|^\.||' | sort -u; }
gone=$(comm -23 <(paths "$from") <(paths "$to"))
count=0
while IFS= read -r path; do
  [ -n "$path" ] || continue
  count=$((count + 1))
  if [ -e "$path" ] || [ -L "$path" ]; then fail "$path of $old is still there after the upgrade"; fi
done <<< "$gone"
echo "Upgraded from $old to $new; $count paths of $old that $new lacks are gone."

if [ "$problems" -gt 0 ]; then exit 1; fi
