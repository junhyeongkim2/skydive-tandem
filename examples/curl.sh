#!/bin/sh
# Drive Skydive from anything that can make an HTTP request.
# Start the server first:  node ~/.skydive-tandem/cli.js serve --http
set -eu
TOKEN="$(node ~/.skydive-tandem/cli.js token)"
BASE="http://127.0.0.1:7788"

JOB=$(curl -s "$BASE/v1/jobs" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"task":"Calculate 37 times 17, then stop.","app":"Calculator","expected_text":"629","client":"curl"}')
ID=$(printf '%s' "$JOB" | sed -n 's/.*"job_id": "\([^"]*\)".*/\1/p')
echo "job $ID: approve it in the dialog on your Mac"

curl -s "$BASE/v1/jobs/$ID?wait=50" -H "Authorization: Bearer $TOKEN"
