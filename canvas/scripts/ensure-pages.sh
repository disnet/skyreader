#!/usr/bin/env bash
# Make sure a Cloudflare Pages project exists and has its custom domain.
#
#   canvas/scripts/ensure-pages.sh <project> <hostname>
#
# Creates the project if it's missing and attaches the hostname. Both are
# skipped when already done, so this runs before every deploy. DNS is done by
# hand: the hostname needs a CNAME to the project's pages.dev address once.
# Prints that pages.dev hostname on stdout; exits non-zero if it can't.
#
# Needs CLOUDFLARE_API_TOKEN (Cloudflare Pages: Edit) and CLOUDFLARE_ACCOUNT_ID.

set -euo pipefail

project="$1"
host="$2"
acct="https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/pages/projects"

cf() {
  curl -sS -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" -H 'Content-Type: application/json' "$@" || true
}
# A dotted path out of a JSON reply, or "" if the reply isn't JSON or lacks it.
field() {
  python3 -c 'import json,sys
try:
    v=json.load(sys.stdin)
    for k in sys.argv[1].split("."):
        v=v.get(k) if isinstance(v, dict) else None
except Exception:
    v=None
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
if [ -z "$sub" ]; then
  echo "::error::Could not read Pages project $project's pages.dev address." >&2
  exit 1
fi

if [ "$(cf "$acct/$project/domains/$host" | field success)" != True ]; then
  echo "Attaching $host to $project" >&2
  out="$(cf -X POST "$acct/$project/domains" --data "{\"name\":\"$host\"}")"
  if [ "$(field success <<<"$out")" != True ]; then
    echo "::warning::Could not attach $host to $project: $out" >&2
  fi
fi

echo "$sub"
