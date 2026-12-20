#!/usr/bin/env bash
# Make sure a Cloudflare Pages project exists and answers on its custom domain.
#
#   canvas/scripts/ensure-pages.sh <project> <hostname>
#
# Creates the project if it's missing, attaches the hostname, and, when the
# token can edit DNS on the hostname's zone, adds the CNAME to the project's
# pages.dev address. Every step is skipped when it's already done, so this runs
# before every deploy. Prints the project's pages.dev hostname on stdout.
#
# Needs CLOUDFLARE_API_TOKEN (Cloudflare Pages: Edit; Zone DNS: Edit for the
# CNAME) and CLOUDFLARE_ACCOUNT_ID. Without DNS access it warns and carries on:
# add the record by hand once (Pages > project > Custom domains does it in one click).

set -euo pipefail

project="$1"
host="$2"
api="https://api.cloudflare.com/client/v4"
acct="$api/accounts/$CLOUDFLARE_ACCOUNT_ID/pages/projects"

cf() {
  curl -sS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'Content-Type: application/json' "$@"
}
field() {
  python3 -c 'import json,sys
d=json.load(sys.stdin)
v=d
for k in sys.argv[1].split("."):
    v=(v or {}).get(k) if isinstance(v, dict) else None
print("" if v is None else v)' "$1"
}

if [ "$(cf "$acct/$project" | field success)" != True ]; then
  echo "Creating Pages project $project" >&2
  out="$(cf -X POST "$acct" --data "{\"name\":\"$project\",\"production_branch\":\"main\"}")"
  if [ "$(field success <<<"$out")" != True ]; then
    echo "::error::Could not create Pages project $project: $out" >&2
    exit 1
  fi
fi
sub="$(cf "$acct/$project" | field result.subdomain)"

if [ "$(cf "$acct/$project/domains/$host" | field success)" != True ]; then
  echo "Attaching $host to $project" >&2
  out="$(cf -X POST "$acct/$project/domains" --data "{\"name\":\"$host\"}")"
  if [ "$(field success <<<"$out")" != True ]; then
    echo "::warning::Could not attach $host to $project: $out" >&2
  fi
fi

# The zone is the hostname's last two labels (skyreader.app).
zone_name="${host#*.}"
zone="$(cf "$api/zones?name=$zone_name" | python3 -c 'import json,sys
r=json.load(sys.stdin).get("result") or []
print(r[0]["id"] if r else "")')"
if [ -z "$zone" ]; then
  echo "::warning::This token can't see the $zone_name zone, so $host needs a CNAME to $sub added by hand." >&2
elif [ -z "$(cf "$api/zones/$zone/dns_records?name=$host" | python3 -c 'import json,sys; print(len(json.load(sys.stdin).get("result") or []) or "")')" ]; then
  echo "Adding CNAME $host -> $sub" >&2
  out="$(cf -X POST "$api/zones/$zone/dns_records" --data "{\"type\":\"CNAME\",\"name\":\"$host\",\"content\":\"$sub\",\"proxied\":true}")"
  if [ "$(field success <<<"$out")" != True ]; then
    echo "::warning::Could not add the CNAME for $host (needs Zone DNS: Edit). Add $host -> $sub by hand." >&2
  fi
fi

echo "$sub"
