#!/bin/bash
# The Debian package's postrm: what dpkg runs once it has removed Clawtrate's files. It starts from
# electron-builder 26.18.1's after-remove.tpl, with three changes (docs/decisions.md, Packaging on
# Linux). An upgrade keeps the link and the AppArmor profile, which the new version's postinst
# replaces in place, so a running app never loses its profile. The link is removed whichever way
# the postinst made it. And the compiled copies of the profile, which the postinst's
# `apparmor_parser --write-cache` made, go with the profile.
#
# electron-builder replaces each dollar-and-brace name in this file with a value of its own, so no
# variable here is written that way.

case "$1" in
  remove | purge) ;;
  *) exit 0 ;;
esac

# /usr/bin/clawtrate: an alternative, or a plain link where update-alternatives failed.
if type update-alternatives >/dev/null 2>&1 && update-alternatives --query clawtrate >/dev/null 2>&1; then
  update-alternatives --remove clawtrate /opt/Clawtrate/clawtrate
fi
if [ "$(readlink /usr/bin/clawtrate)" = /opt/Clawtrate/clawtrate ]; then
  rm -f /usr/bin/clawtrate
fi

# The AppArmor profile, unloaded from the running kernel before its file is deleted, unless this is
# a chroot, where the kernel's profiles are not the ones being changed.
profile=/etc/apparmor.d/clawtrate
if [ -f "$profile" ]; then
  if apparmor_status --enabled >/dev/null 2>&1 &&
    ! { [ -x /usr/bin/ischroot ] && /usr/bin/ischroot; } &&
    hash apparmor_parser 2>/dev/null; then
    apparmor_parser --remove "$profile" || true
  fi
  rm -f "$profile"
fi
rm -f /var/cache/apparmor/*/clawtrate /etc/apparmor.d/cache/clawtrate
exit 0
