#!/usr/bin/env bash
# at-date.sh <time> <command…>: runs the command with the runner's clock at that time, then sets it right.
set -uo pipefail
at=$1; shift
sudo systemctl stop chrony systemd-timesyncd 2>/dev/null || true
real=$(date -u +%s); up=$(cut -d. -f1 /proc/uptime)
sudo date -u -s "$at" >/dev/null
echo "The clock says $(date)"
timeout 480 "$@"; code=$?
echo "The clock says $(date)"
sudo date -u -s "@$((real + $(cut -d. -f1 /proc/uptime) - up))" >/dev/null
exit "$code"
