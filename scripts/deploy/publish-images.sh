#!/usr/bin/env bash
set -euo pipefail

: "${REGISTRY_USERNAME:?Missing REGISTRY_USERNAME}"
: "${REGISTRY_TOKEN:?Missing GHCR_PUSH_TOKEN repository secret}"
[[ "$RELEASE_SHA" =~ ^[a-f0-9]{40}$ ]]
image="ghcr.io/${GITHUB_REPOSITORY,,}"
# Publishing with a public repository's job identity can create a public package.
expected="${REGISTRY_USERNAME,,}:private"
if ! package=$(GH_TOKEN="$REGISTRY_TOKEN" gh api "user/packages/container/${image##*/}" --jq '.owner.login + ":" + .visibility') || [[ "${package,,}" != "$expected" ]]; then
  echo 'The pre-existing GHCR package must be private and owned by the release account.' >&2
  exit 1
fi
printf '%s' "$REGISTRY_TOKEN" | docker login ghcr.io -u "$REGISTRY_USERNAME" --password-stdin

# 共享云端草稿切换起，额外交付不可变 SHA tag。
# 运行配置固定到 digest，latest/mqtt 仅保留为兼容别名。
# 只推 :latest / :mqtt：个人项目的历史版本回退仍靠重跑旧 commit 的 workflow，
# 免得 ACR 里积一堆 :sha tag
docker build --target mqtt -t "$image:mqtt" -t "$image:mqtt-$RELEASE_SHA" .
docker push "$image:mqtt-$RELEASE_SHA"
docker push "$image:mqtt"
docker build -t "$image:latest" -t "$image:$RELEASE_SHA" .
docker push "$image:$RELEASE_SHA"
docker push "$image:latest"

app=$(docker image inspect "$image:$RELEASE_SHA" --format '{{index .RepoDigests 0}}')
mqtt=$(docker image inspect "$image:mqtt-$RELEASE_SHA" --format '{{index .RepoDigests 0}}')
[[ "$app" =~ ^"${image}"@sha256:[a-f0-9]{64}$ ]]
[[ "$mqtt" =~ ^"${image}"@sha256:[a-f0-9]{64}$ ]]
printf 'image=%s\napp=%s\nmqtt=%s\n' "$image" "$app" "$mqtt" >> "$GITHUB_OUTPUT"
