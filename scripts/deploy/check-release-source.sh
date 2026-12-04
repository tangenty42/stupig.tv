#!/usr/bin/env bash
set -euo pipefail

git fetch --no-tags --depth=1 origin main
current_main=$(git rev-parse FETCH_HEAD)
[ "$(git rev-parse HEAD)" = "$RELEASE_SHA" ] &&
  git diff --quiet "$RELEASE_SHA" "$current_main" -- . ':(glob,exclude)docs/**' ':(glob,exclude)**/*.md' || {
    echo 'Runtime changes have superseded this Check; refusing a stale deployment.' >&2
    exit 1
  }
