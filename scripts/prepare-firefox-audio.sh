#!/usr/bin/env bash
# Hosted Linux runner only; not a developer-machine audio configuration.
set -euo pipefail
if [[ "${GITHUB_ACTIONS:-}" != true || -z "${GITHUB_ENV:-}" ]]; then
  echo "This audio setup is intended for a GitHub Actions runner." >&2
  exit 1
fi
# The hosted VM may have no physical sound device. Give the real
# Firefox audio graph a clocked output without mocking its samples.
if ! command -v pactl >/dev/null; then
  sudo apt-get update
  sudo apt-get install -y --no-install-recommends pulseaudio-utils
fi
if ! pactl info >/dev/null 2>&1; then
  if ! command -v pulseaudio >/dev/null; then
    sudo apt-get install -y --no-install-recommends pulseaudio
  fi
  pulseaudio --start --exit-idle-time=-1
fi
pactl info
pactl load-module module-null-sink sink_name=hc_ci_audio sink_properties=device.description=HyperCord-CI
pactl set-default-sink hc_ci_audio
pactl list short sinks | grep -F hc_ci_audio
echo "PULSE_SINK=hc_ci_audio" >> "$GITHUB_ENV"
