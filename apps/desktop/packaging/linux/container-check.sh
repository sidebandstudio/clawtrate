#!/usr/bin/env bash
# In a plain Ubuntu or Debian container, as root: installs a Clawtrate Debian package with apt-get,
# taking only what it depends on, checks what it installed (installed-check.sh), removes it with
# `apt-get purge` and checks that nothing is left (removed-check.sh). With --start it also starts
# the app as a user who is not root (start-check.sh), and opens clawtrate: links through its menu
# entry with xdg-open (link-check.sh), before the purge. That needs the container
# started with --cap-add SYS_ADMIN: without it Docker refuses the namespaces Chromium's sandbox
# makes, even through the setuid helper. With it root can make a user namespace, so the postinst
# leaves the helper 0755.
#
# With --from and an earlier version's package it upgrades: it installs that one first, then the
# package given, and checks that the new version is installed and that no file of the earlier
# version is left that the new one doesn't have. Without --from it installs the same package a
# second time with --reinstall. That runs dpkg's upgrade scripts in their order, but it is not an
# upgrade: no file changes or goes away between the two.
#
#   docker run --rm -v <folder of the .deb>:/debs:ro -v <this folder>:/checks:ro ubuntu:24.04 \
#     /checks/container-check.sh /debs/clawtrate_<version>_<architecture>.deb \
#     [--from /debs/clawtrate_<earlier version>_<architecture>.deb] [--start]
set -euo pipefail

here=$(dirname "$0")
deb=$1
shift
from='' start=''
while [ $# -gt 0 ]; do
  case $1 in
    --from) from=$2; shift 2 ;;
    --start) start=1; shift ;;
    *) echo "container-check: unknown option $1" >&2; exit 2 ;;
  esac
done
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq
# Nothing recommended, which could bring a library the package forgot to depend on.
if [ -n "$from" ]; then
  apt-get install -y -qq --no-install-recommends "$from" > /dev/null
  "$here/installed-check.sh"
  # The upgrade: dpkg runs the old prerm and postrm for it, the new postinst, and removes what the
  # new version no longer has.
  apt-get install -y -qq --no-install-recommends "$deb" > /dev/null
  "$here/installed-check.sh"
  "$here/upgraded-check.sh" "$from" "$deb"
else
  apt-get install -y -qq --no-install-recommends "$deb" > /dev/null
  "$here/installed-check.sh"
  # A reinstall, not an upgrade: dpkg runs the old postrm for the upgrade, then the postinst.
  apt-get install -y -qq --no-install-recommends --reinstall "$deb" > /dev/null
  "$here/installed-check.sh"
fi
if [ -n "$start" ]; then
  # The desktop database, as a desktop has it: installing it adds the package's menu entry.
  apt-get install -y -qq --no-install-recommends xvfb xauth x11-utils dbus desktop-file-utils \
    xdg-utils python3 > /dev/null
  useradd --create-home clawtrate-check
  runuser -u clawtrate-check -- "$here/start-check.sh"
  runuser -u clawtrate-check -- "$here/link-check.sh"
fi
apt-get purge -y -qq clawtrate > /dev/null
"$here/removed-check.sh"
