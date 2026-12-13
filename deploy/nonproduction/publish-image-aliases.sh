#!/usr/bin/env bash
# Final publication only: caller must verify accepted release evidence.
set -euo pipefail
: "${IMAGE:?Canonical image required}" "${IMAGE_DIGEST:?Accepted digest required}"
: "${RELEASE_TAG:?Accepted version required}" "${RELEASE_SHA:?Accepted source required}" "${RUNNER_TEMP:?Runner temp required}"
[[ "$IMAGE_DIGEST" =~ ^sha256:[a-f0-9]{64}$ ]] || { echo '::error::Invalid scanned image digest.'; exit 1; }
release_tag="$RELEASE_TAG"
release_sha="$RELEASE_SHA"
[[ "$release_tag" =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ && "$release_sha" =~ ^[a-f0-9]{40}$ ]]
[[ "$(docker buildx imagetools inspect --raw "$IMAGE@$IMAGE_DIGEST" | sha256sum | awk '{print "sha256:" $1}')" == "$IMAGE_DIGEST" ]] ||
  { echo '::error::Accepted OCI index no longer resolves to the exact digest.'; exit 1; }
tags=("$release_tag" "sha-$release_sha")
declare -A tag_state=()

# Preflight every target before writing any tag. This prevents a
# partially promoted release if the second tag is already immutable.
for tag in "${tags[@]}"; do
  safe_tag="${tag//[^A-Za-z0-9_.-]/_}"
  manifest_file="$RUNNER_TEMP/hypercord-existing-$safe_tag.json"
  inspect_error="$RUNNER_TEMP/hypercord-existing-$safe_tag.err"
  if docker buildx imagetools inspect --raw "$IMAGE:$tag" > "$manifest_file" 2> "$inspect_error"; then
    existing_digest="$(sha256sum "$manifest_file" | awk '{print "sha256:" $1}')"
    if [[ "$existing_digest" != "$IMAGE_DIGEST" ]]; then
      echo "::error::Refusing to overwrite immutable tag $tag: it already resolves to $existing_digest, not $IMAGE_DIGEST."
      exit 1
    fi
    tag_state["$tag"]=present
    echo "Tag $tag already points to the verified digest."
  else
    if ! grep -Eiq 'manifest unknown|no such manifest|not found|404' "$inspect_error"; then
      cat "$inspect_error" >&2
      echo "::error::Could not safely determine whether immutable tag $tag already exists."
      exit 1
    fi
    tag_state["$tag"]=absent
  fi
done

for tag in "${tags[@]}"; do
  if [[ "${tag_state[$tag]}" == absent ]]; then
    docker buildx imagetools create --tag "$IMAGE:$tag" "$IMAGE@$IMAGE_DIGEST"
  fi
  promoted_digest="$(docker buildx imagetools inspect --raw "$IMAGE:$tag" | sha256sum | awk '{print "sha256:" $1}')"
  if [[ "$promoted_digest" != "$IMAGE_DIGEST" ]]; then
    echo "::error::Promoted tag $tag resolves to $promoted_digest, not the scanned digest $IMAGE_DIGEST."
    exit 1
  fi
done
