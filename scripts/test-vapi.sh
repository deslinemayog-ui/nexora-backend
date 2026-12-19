#!/bin/zsh
# Simulates Vapi tool-call and server webhooks against Nexora AI backend.
# Usage: ./scripts/test-vapi.sh [baseUrl] [phone]
B=${1:-http://localhost:3000/api/v1/vapi}
PHONE=${2:-+27658016132}

tool() { # name argsJson
  echo "\n== POST $B/tools [$1] $2"
  curl -s -m 30 -X POST "$B/tools" -H 'Content-Type: application/json' \
    -d "{\"message\":{\"type\":\"tool-calls\",\"call\":{\"id\":\"call_test_1\",\"customer\":{\"number\":\"$PHONE\"}},\"toolCallList\":[{\"id\":\"tc_test\",\"type\":\"function\",\"function\":{\"name\":\"$1\",\"arguments\":$2}}]}}"
  echo
}

echo "== GET $B/health"
curl -s -m 15 -w ' [HTTP %{http_code}]\n' "$B/health"

echo "\n== GET $B/blueprint (endpoints only)"
curl -s -m 15 "$B/blueprint" | head -c 350
echo

tool get_caller_profile "{\"phoneNumber\":\"$PHONE\"}"
tool get_pricing_and_wallet "{\"phoneNumber\":\"$PHONE\"}"
tool list_user_documents "{\"phoneNumber\":\"$PHONE\"}"
tool update_caller_profile "{\"phoneNumber\":\"$PHONE\",\"fullName\":\"Lameck Ndhlovu\",\"targetRole\":\"Senior Full Stack Developer\",\"targetCountry\":\"South Africa\"}"
tool submit_applications "{\"phoneNumber\":\"$PHONE\",\"agency\":\"JOB_AGENT\",\"targetRoleOrField\":\"Senior Full Stack Developer\",\"targetCountry\":\"South Africa\",\"maxSubmissions\":3,\"confirmedByCaller\":false}"
tool check_application_status "{\"phoneNumber\":\"$PHONE\"}"
