#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-${RADIO_API_BASE_URL:-https://aetheris-ai-radio-stream.fly.dev}}"
BASE_URL="${BASE_URL%/}"

fail() { printf 'FAIL  %s\n' "$1" >&2; exit 1; }
pass() { printf 'PASS  %s\n' "$1"; }

check_json() {
  local path="$1"
  local body
  body="$(curl --fail --silent --show-error --connect-timeout 10 --max-time 30 "$BASE_URL$path")" || fail "$path request failed"
  printf '%s' "$body" | node -e '
    const path = process.argv[1];
    let data;
    try {
      data = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    } catch {
      console.error("Response was not valid JSON");
      process.exit(1);
    }
    if (path === "/api/health" && data.ok !== true) {
      console.error("Health endpoint did not report ok=true");
      process.exit(1);
    }
    if (path === "/api/streams/status" && data.ok !== true) {
      console.error("Stream status endpoint did not report ok=true");
      process.exit(1);
    }
    if (path === "/api/ai/models/status" && (!Array.isArray(data.tasks) || data.provider !== "Google Gemini")) {
      console.error("AI model telemetry response is missing its provider or task routes");
      process.exit(1);
    }
  ' "$path" || fail "$path returned invalid or unhealthy JSON"
  pass "$path returned valid healthy JSON"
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
