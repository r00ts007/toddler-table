#!/bin/bash
# Roots Edition — check a Supabase project before switching My Kitchen sign-in on.
# Read-only from the outside: it uses only the public "anon" key, the same key the
# website will carry, and tries what a stranger could try. It changes nothing
# (the one write attempt is expected to be refused; if it is NOT refused, the
# script says FAIL and tells you how to remove the test row).
#
# Usage:  bash check-supabase.sh https://YOURPROJECT.supabase.co
#         (it then asks for the anon / publishable key; paste it, nothing is shown)
# Never paste the service_role / secret key here.

URL="${1%/}"
if [[ ! "$URL" =~ ^https://[a-z0-9]+\.supabase\.co$ ]]; then
  echo "Give the Project URL, like: bash check-supabase.sh https://abcdefghijklm.supabase.co"; exit 2
fi
read -r -s -p "Paste the anon / publishable key (hidden): " KEY; echo
[ -n "$KEY" ] || { echo "No key given."; exit 2; }
case "$KEY" in sb_secret_*) echo "That is a SECRET key. Use the anon / publishable key."; exit 2;; esac
if [[ "$KEY" == eyJ* ]]; then
  P=$(printf '%s' "$KEY" | cut -d. -f2 | tr '_-' '/+')
  while [ $(( ${#P} % 4 )) -ne 0 ]; do P="$P="; done
  if printf '%s' "$P" | base64 -d 2>/dev/null | grep -q '"service_role"'; then
    echo "That is the service_role key. Use the anon / publishable key."; exit 2
  fi
fi

PASS=0; FAIL=0
ok()   { echo "PASS  $*"; PASS=$((PASS+1)); }
bad()  { echo "FAIL  $*"; FAIL=$((FAIL+1)); }
info() { echo "INFO  $*"; }
H=(-H "apikey: $KEY" -H "Authorization: Bearer $KEY")

# 1. Project reachable, email sign-in on
S=$(curl -s -w '\n%{http_code}' "${H[@]}" "$URL/auth/v1/settings")
code=$(tail -n1 <<<"$S"); body=$(sed '$d' <<<"$S")
if [ "$code" = 200 ]; then ok "project answers (auth settings 200)"
else bad "auth settings returned HTTP $code (wrong URL or key, project paused, or no internet). Stopping here."; exit 1; fi
if grep -q '"email":true' <<<"$body"; then ok "email sign-in is ON"; else bad "email sign-in looks OFF (Authentication → Sign In / Providers → Email)"; fi
if grep -q '"disable_signup":true' <<<"$body"; then bad "new sign-ups are OFF, so new families can't create an account"; else ok "new sign-ups allowed"; fi

# 2. A stranger can't read anyone's row
R=$(curl -s -w '\n%{http_code}' "${H[@]}" "$URL/rest/v1/roots_user_data?select=user_id&limit=5")
code=$(tail -n1 <<<"$R"); body=$(sed '$d' <<<"$R")
if grep -q 'PGRST205\|Could not find the table' <<<"$body"; then bad "table roots_user_data not found — run 01-roots_user_data.sql first"
elif [ "$code" = 401 ] || [ "$code" = 403 ] || grep -q '42501\|permission denied' <<<"$body"; then ok "signed-out read refused (HTTP $code)"
elif [ "$body" = "[]" ]; then ok "signed-out read returns nothing (RLS on)"
else bad "signed-out read returned data (HTTP $code): Row Level Security is NOT protecting the table"; fi

# 3. A stranger can't write
W=$(curl -s -w '\n%{http_code}' "${H[@]}" -H "Content-Type: application/json" -H "Prefer: return=minimal" \
  -X POST "$URL/rest/v1/roots_user_data" -d '{"user_id":"00000000-0000-0000-0000-000000000000","data":{"check":"roots"}}')
code=$(tail -n1 <<<"$W"); body=$(sed '$d' <<<"$W")
if [ "$code" = 201 ]; then bad "signed-out WRITE was accepted. Fix the rules, then delete the row with user_id 00000000-0000-0000-0000-000000000000 in Table Editor"
elif [ "$code" = 401 ] || [ "$code" = 403 ] || grep -q '42501\|permission denied\|row-level security' <<<"$body"; then ok "signed-out write refused (HTTP $code)"
else info "signed-out write failed for another reason (HTTP $code): $(head -c 160 <<<"$body") — re-run 01-roots_user_data.sql and check again"; fi

echo "---- $PASS pass, $FAIL fail"
[ "$FAIL" = 0 ] && echo "OK to put the URL and anon key in supabase-config.js." || echo "Do NOT switch sign-in on until every line passes."
[ "$FAIL" = 0 ]
