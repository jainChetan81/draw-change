#!/bin/bash
# Fetch the pinned Archify renderer into vendor/archify. Only the parts that draw are kept.
# The code that posts to a pull request (pr/attach*, pr/cli) is deleted, so this service cannot post.
set -euo pipefail
TAG=v3.4.0 COMMIT=50e924bcff4a9c89feb831b3ba94539e9cd84f72
cd "$(dirname "$0")"
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
git clone -q --depth 1 --branch "$TAG" "${ARCHIFY_REPO:-https://github.com/tt-a1i/archify}" "$tmp/src" 2>/dev/null
[ "$(git -C "$tmp/src" rev-parse HEAD)" = "$COMMIT" ] || { echo "the tag $TAG moved: commit is not $COMMIT" >&2; exit 1; }
mkdir -p "$tmp/out"
(cd "$tmp/src/archify" && cp -r LICENSE LICENSE-MIT NOTICE THIRD_PARTY_NOTICES.md package.json assets bin brand-marks delta explainer locales migrations pr renderers schemas scripts story "$tmp/out/")
rm -f "$tmp"/out/pr/{attach,attach-common,attach-gitlab,cli,preflight}.mjs "$tmp/out/bin/archify.mjs" "$tmp/out/scripts/delivery-update-child.mjs" "$tmp"/out/scripts/check-update.mjs
echo "$TAG $COMMIT" > "$tmp/out/PINNED"
rm -rf vendor/archify; mkdir -p vendor; mv "$tmp/out" vendor/archify
