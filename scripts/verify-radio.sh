#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-${RADIO_API_BASE_URL:-https://aetheris-ai-radio-stream.fly.dev}}"
BASE_URL="${BASE_URL%/}"

fail() { printf 'FAIL  %s\n' "$1" >&2; exit 1; }
pass() { printf 'PASS  %s\n' "$1"; }

check_json() {
  local path="$1"
  local code
  code="$(curl --silent --show-error --output /dev/null --write-out '%{http_code}' --connect-timeout 10 --max-time 30 "$BASE_URL$path")" || fail "$path request failed"
  [[ "$code" == "200" ]] || fail "$path returned HTTP $code (expected 200)"
  pass "$path returned HTTP 200"
}

check_audio() {
  local path="$1"
  local expected="$2"
  local headers
  headers="$(curl --silent --show-error --head --connect-timeout 10 --max-time 25 "$BASE_URL$path")" || fail "$path HEAD request failed"
  grep -Eiq "^HTTP/[^ ]+ 200([[:space:]]|$)" <<<"$headers" || fail "$path did not return HTTP 200"
  grep -Eiq "^content-type:[[:space:]]*$expected([;[:space:]]|$)" <<<"$headers" || fail "$path did not return Content-Type $expected"
  pass "$path returned $expected"
}

printf 'Aetheris AI Radio backend verification\n'
printf 'Target: %s\n\n' "$BASE_URL"

check_json "/api/health"
check_json "/api/ai/models/status"
check_json "/api/streams/status"
check_audio "/api/stream/witchhouse.mp3" "audio/mpeg"
check_audio "/api/stream/witchhouse.ogg" "audio/ogg"
check_audio "/api/stream/witchhouse.wav" "audio/wav"

printf '\nAll backend endpoint checks passed. Test audible playback separately in a browser or media player.\n'
