#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
TEMP_ROOT="${RUNNER_TEMP:-${TMPDIR:-/tmp}}"
WORK="$(mktemp -d "$TEMP_ROOT/hypercord-release-image-e2e.XXXXXX")"
SUFFIX="${GITHUB_RUN_ID:-local}-$$"
BUILDER="hypercord-release-e2e-$SUFFIX"
REGISTRY="hypercord-release-registry-e2e-$SUFFIX"
IMAGE="localhost:5000/hypercord"

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  docker buildx rm "$BUILDER" >/dev/null 2>&1 || true
  docker rm -f "$REGISTRY" >/dev/null 2>&1 || true
  rm -rf "$WORK"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
printf '%s\n' 'Starting isolated local registry and BuildKit release-image E2E.'

extract_step() {
  python3 - "$ROOT/.github/workflows/release.yml" "$WORK/$3" "$1" "$2" <<'PYTHON'
from pathlib import Path
import sys
workflow_path, output_path, step_name, next_step_name = sys.argv[1:]
workflow = Path(workflow_path).read_text(encoding='utf-8')
start = workflow.index(f'      - name: {step_name}\n')
body_start = workflow.index('        run: |\n', start) + len('        run: |\n')
body_end = workflow.index(f'\n\n      - name: {next_step_name}', body_start)
body = workflow[body_start:body_end]
lines = []
for line in body.splitlines():
    if line.startswith('          '):
        lines.append(line[10:])
    elif not line.strip():
        lines.append('')
    else:
        raise SystemExit(f'Unexpected YAML indentation in {step_name}: {line!r}')
Path(output_path).write_text('\n'.join(lines) + '\n', encoding='utf-8')
PYTHON
}

extract_step \
  'Resolve immutable candidate build disposition' \
  'Remove temporary GitHub Container Registry credentials' \
  resolve-candidate.sh
extract_step \
  'Build immutable OCI archive without registry credentials' \
  'Upload immutable unsigned OCI archive' \
  export-candidate.sh
extract_step \
  'Validate exact OCI artifact identity and attempt' \
  'Download exact raw OCI archive artifact' \
  validate-transport.sh
extract_step \
  'Stage verified OCI layout before registry authentication' \
  'Scan pinned OCI transport before registry access' \
  stage-transport.sh
extract_step \
  'Publish or reuse exact immutable OCI candidate' \
  'Verify candidate index and platform source identity' \
  import-candidate.sh
# The production copier always uses TLS. The isolated loopback registry in this
# fixture intentionally uses HTTP; inject only the local transport settings.
sed -i 's/docker run --rm --user/docker run --rm --network host --user/; s/image copy "ocidir:/image copy --host "reg=localhost:5000,tls=disabled" "ocidir:/; s/src=$DOCKER_CONFIG,dst=/src=$FIXTURE_DOCKER_AUTH,dst=/' "$WORK/import-candidate.sh"
mkdir -p "$WORK/deploy/nonproduction" "$WORK/scripts" "$WORK/docker-auth"
cp "$ROOT/deploy/nonproduction/resolve-release-image.sh" "$WORK/deploy/nonproduction/"
cp "$ROOT/scripts/release_signing_input.py" "$ROOT/scripts/release_oci_input.py" "$WORK/scripts/"
printf '{"auths":{}}\n' > "$WORK/docker-auth/config.json"
chmod 600 "$WORK/docker-auth/config.json"
export FIXTURE_DOCKER_AUTH="$WORK/docker-auth"
cat > "$WORK/build-candidate.sh" <<'CYCLE'
#!/usr/bin/env bash
set -euo pipefail
export RELEASE_TAG="${RELEASE_TAG:-$GITHUB_REF_NAME}" RELEASE_SHA="${RELEASE_SHA:-$GITHUB_SHA}"
export RUNNER_TEMP="$PWD/runner/$GITHUB_RUN_ATTEMPT"
mkdir -p "$RUNNER_TEMP"
final_output="$GITHUB_OUTPUT"
GITHUB_OUTPUT="$RUNNER_TEMP/plan" bash ./resolve-candidate.sh
export PLAN_DIGEST="$(sed -n 's/^digest=//p' "$RUNNER_TEMP/plan")" DISPOSITION="$(sed -n 's/^disposition=//p' "$RUNNER_TEMP/plan")"
export PLAN_ATTEMPT="$(sed -n 's/^attempt=//p' "$RUNNER_TEMP/plan")" BUILD_ATTEMPT="$GITHUB_RUN_ATTEMPT" BUILD_SOURCE="$RELEASE_SHA"
export BUILD_DIGEST='' UNSIGNED_ARTIFACT_ID='' UNSIGNED_ARTIFACT_DIGEST=''
if [[ "$DISPOSITION" == build ]]; then
  GITHUB_OUTPUT="$RUNNER_TEMP/build" bash ./export-candidate.sh
  export BUILD_DIGEST="$(sed -n 's/^digest=//p' "$RUNNER_TEMP/build")"
  # Local model of the Actions artifact ZIP transport; hosted tests separately
  # exercise the actual action upload/download. Use the actual custody parser.
  mkdir "$RUNNER_TEMP/oci-archive"
  python3 - "$RUNNER_TEMP" <<'PYTHON'
import sys, zipfile
from pathlib import Path
p=Path(sys.argv[1])
with zipfile.ZipFile(p/'oci-archive/artifact.zip','w') as archive:
    archive.write(p/'oci-build/image.tar','image.tar')
PYTHON
  export UNSIGNED_ARTIFACT_ID=123 UNSIGNED_ARTIFACT_DIGEST="$(sha256sum "$RUNNER_TEMP/oci-archive/artifact.zip" | awk '{print $1}')"
fi
bash ./validate-transport.sh
if [[ "$DISPOSITION" == build ]]; then
  bash ./stage-transport.sh
fi
GITHUB_OUTPUT="$final_output" bash ./import-candidate.sh
CYCLE
extract_step \
  'Verify candidate index and platform source identity' \
  'Record source binding for newly built OCI candidate' \
  verify-candidate.sh
extract_step \
  'Publish verified reusable candidate tag after security scans' \
  'Record Alpine source provenance for both candidate platforms' \
  publish-candidate.sh
# Promote scanned digest to version and commit tags is now a separate,
# protected publication workflow. Exercise its exact implementation.
cp "$ROOT/deploy/nonproduction/publish-image-aliases.sh" "$WORK/promote-digest.sh"

cat > "$WORK/Dockerfile" <<'DOCKERFILE'
FROM scratch
ARG HYPERCORD_VERSION=dev
ARG HYPERCORD_REVISION=unknown
ARG TARGETARCH
LABEL org.opencontainers.image.source="https://github.com/nexxrt/safkjkgfasgfkdjalkaffa" \
      org.opencontainers.image.version="${HYPERCORD_VERSION}" \
      org.opencontainers.image.revision="${HYPERCORD_REVISION}" \
      org.opencontainers.image.title="HyperCord release E2E fixture" \
      test.targetarch="${TARGETARCH}"
COPY fixture-data /fixture-data
DOCKERFILE
printf 'Synthetic release E2E layer\n' > "$WORK/fixture-data"
cat > "$WORK/buildkitd.toml" <<'TOML'
[registry."localhost:5000"]
  http = true
  insecure = true
TOML
printf '1.1.1\n' > "$WORK/VERSION"
mkdir -p "$WORK/runner"

# BuildKit runs in a container. Host networking makes the disposable local
# registry reachable at localhost:5000 from both the runner and BuildKit.
docker run -d --name "$REGISTRY" -p 127.0.0.1:5000:5000 registry@sha256:a3d8aaa63ed8681a604f1dea0aa03f100d5895b6a58ace528858a7b332415373 >/dev/null
registry_ready=false
for _ in $(seq 1 30); do
  if curl --silent --fail http://127.0.0.1:5000/v2/ >/dev/null; then
    registry_ready=true
    break
  fi
  sleep 1
done
[[ "$registry_ready" == true ]] || { echo 'Local test registry did not become ready.' >&2; exit 1; }

docker buildx create \
  --name "$BUILDER" \
  --driver docker-container \
  --driver-opt network=host \
  --buildkitd-config "$WORK/buildkitd.toml" >/dev/null
export BUILDX_BUILDER="$BUILDER"
docker buildx inspect "$BUILDER" --bootstrap >/dev/null

export IMAGE
export GITHUB_REF_NAME=v1.1.1
export GITHUB_SHA=abcdef0123456789abcdef0123456789abcdef01
export GITHUB_WORKFLOW_SHA="$GITHUB_SHA"
export GITHUB_RUN_ID="${GITHUB_RUN_ID:-1}"
export GITHUB_RUN_ATTEMPT=1
export RUNNER_TEMP="$WORK/runner"
export GITHUB_OUTPUT="$WORK/build-output.txt"
cd "$WORK"

printf '%s\n' 'Build candidate using the exact isolated release workflow shell steps.'
bash -euo pipefail "$WORK/build-candidate.sh"
DIGEST="$(sed -n 's/^digest=//p' "$GITHUB_OUTPUT" | tail -n 1)"
[[ "$DIGEST" =~ ^sha256:[a-f0-9]{64}$ ]]
FIRST_ATTEMPT_TAG="candidate-$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
RAW_DIGEST="$(docker buildx imagetools inspect --raw "$IMAGE:$FIRST_ATTEMPT_TAG" | sha256sum | awk '{print "sha256:" $1}')"
test "$RAW_DIGEST" = "$DIGEST"
# An interrupted build attempt must not publish reusable or stable aliases.
for tag in "$GITHUB_REF_NAME" "sha-$GITHUB_SHA" "candidate-verified-$GITHUB_SHA"; do
  if docker buildx imagetools inspect --raw "$IMAGE:$tag" >/dev/null 2>&1; then
    echo "Candidate build prematurely published stable alias $tag." >&2; exit 1
  fi
done
grep -qx 'fresh=true' "$GITHUB_OUTPUT"

# Verify the first candidate, then model a two-platform scanner failure.
# The reusable tag must not exist, so the next attempt builds fresh bytes.
FIRST_DIGEST="$DIGEST"
export IMAGE_DIGEST="$DIGEST" RELEASE_TAG="$GITHUB_REF_NAME" RELEASE_SHA="$GITHUB_SHA"
bash "$WORK/verify-candidate.sh"
first_amd64_manifest="$(docker buildx imagetools inspect --raw "$IMAGE@$FIRST_DIGEST" | jq -er '.manifests[] | select(.platform.os == "linux" and .platform.architecture == "amd64") | .digest')"
first_title="$(docker buildx imagetools inspect --format '{{json .Image}}' "$IMAGE@$first_amd64_manifest" | jq -er '.config.Labels["org.opencontainers.image.title"]')"
[[ "$first_title" == 'HyperCord release E2E fixture' ]]
# Model a scan failure after provenance and platform verification. This legacy
# source-only alias is deliberately ignored by the verified-candidate namespace.
docker buildx imagetools create --tag "$IMAGE:candidate-$GITHUB_SHA" "$IMAGE@$FIRST_DIGEST"
if bash -c '[[ "${SIMULATE_SCAN_FAILURE:-true}" != true ]]'; then
  echo 'The simulated scanner failure unexpectedly passed.' >&2; exit 1
fi
if docker buildx imagetools inspect --raw "$IMAGE:candidate-verified-$GITHUB_SHA" >/dev/null 2>&1; then
  echo 'A failed security scan published the reusable candidate tag.' >&2; exit 1
fi
sed -i 's/HyperCord release E2E fixture/HyperCord release E2E fixture retry/' "$WORK/Dockerfile"
export GITHUB_RUN_ATTEMPT=2
export GITHUB_OUTPUT="$WORK/second-attempt.txt"
bash -euo pipefail "$WORK/build-candidate.sh"
grep -qx 'fresh=true' "$GITHUB_OUTPUT"
DIGEST="$(sed -n 's/^digest=//p' "$GITHUB_OUTPUT" | tail -n 1)"
[[ "$DIGEST" =~ ^sha256:[a-f0-9]{64}$ ]]
[[ "$(docker buildx imagetools inspect --raw "$IMAGE:candidate-$GITHUB_SHA-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT" | sha256sum | awk '{print "sha256:" $1}')" == "$DIGEST" ]]
[[ "$DIGEST" != "$FIRST_DIGEST" ]]
[[ "$(docker buildx imagetools inspect --raw "$IMAGE:$FIRST_ATTEMPT_TAG" | sha256sum | awk '{print "sha256:" $1}')" == "$FIRST_DIGEST" ]]
[[ "$(docker buildx imagetools inspect --raw "$IMAGE:candidate-$GITHUB_SHA" | sha256sum | awk '{print "sha256:" $1}')" == "$FIRST_DIGEST" ]]
second_amd64_manifest="$(docker buildx imagetools inspect --raw "$IMAGE@$DIGEST" | jq -er '.manifests[] | select(.platform.os == "linux" and .platform.architecture == "amd64") | .digest')"
second_title="$(docker buildx imagetools inspect --format '{{json .Image}}' "$IMAGE@$second_amd64_manifest" | jq -er '.config.Labels["org.opencontainers.image.title"]')"
[[ "$second_title" == 'HyperCord release E2E fixture retry' ]]
if docker buildx imagetools inspect --raw "$IMAGE:candidate-verified-$GITHUB_SHA" >/dev/null 2>&1; then
  echo 'Retry prematurely created reusable candidate tag.' >&2; exit 1
fi
export IMAGE_DIGEST="$DIGEST"
export RELEASE_TAG="$GITHUB_REF_NAME"
export RELEASE_SHA="$GITHUB_SHA"
bash "$WORK/verify-candidate.sh"
# This local registry fixture has no GitHub attestation or Trivy service.
# The explicit scan-failure branch above verifies no reusable alias is written;
# now execute the exact post-scan tag step after the second attempt's checks.
bash "$WORK/publish-candidate.sh"
[[ "$(docker buildx imagetools inspect --raw "$IMAGE:candidate-verified-$GITHUB_SHA" | sha256sum | awk '{print "sha256:" $1}')" == "$DIGEST" ]]
bash "$WORK/publish-candidate.sh"
# Use the actual index/platform manifest outputs to emit the candidate record.
# The fixture is a scratch image, so this covers identity binding, not app runtime.
for arch in amd64 arm64; do
  manifest="$(sed -n "s/^${arch}_manifest=//p" "$GITHUB_OUTPUT" | tail -n 1)"
  config="$(sed -n "s/^${arch}_image=//p" "$GITHUB_OUTPUT" | tail -n 1)"
  [[ "$manifest" =~ ^sha256:[a-f0-9]{64}$ && "$config" =~ ^sha256:[a-f0-9]{64}$ ]]
  [[ "$(docker buildx imagetools inspect --raw "$IMAGE@$manifest" | sha256sum | awk '{print "sha256:" $1}')" == "$manifest" ]]
  [[ "$(docker buildx imagetools inspect --raw "$IMAGE@$manifest" | jq -er '.config.digest')" == "$config" ]]
  printf -v "${arch^^}_MANIFEST" '%s' "$manifest"
  printf -v "${arch^^}_IMAGE" '%s' "$config"
done
export AMD64_MANIFEST AMD64_IMAGE ARM64_MANIFEST ARM64_IMAGE
# Synthetic build identity, not a verified GitHub certificate. The hosted
# provenance fixture separately tests actual signed attestations.
export OCI_BUILD_INVOCATION="https://github.com/Forexpuk/hypercord/actions/runs/$GITHUB_RUN_ID/attempts/$GITHUB_RUN_ATTEMPT"
export OCI_BUILD_WORKFLOW_SHA="$GITHUB_WORKFLOW_SHA"
GITHUB_REPOSITORY=Forexpuk/hypercord GITHUB_REF=refs/heads/main INDEX_DIGEST="$DIGEST" TESTED_IMAGE="$AMD64_IMAGE" \
  python3 "$ROOT/deploy/nonproduction/candidate_evidence.py" record "$WORK/candidate.json"
jq -e --arg digest "$DIGEST" --arg sha "$RELEASE_SHA" --arg image "$AMD64_IMAGE" --arg invocation "$OCI_BUILD_INVOCATION" \
  '.schema == 3 and .workflow_sha == .source_sha and .oci_build_workflow_sha == .source_sha and .index_digest == $digest and .source_sha == $sha and .platforms.amd64.image == $image and .run_attempt == 2 and .oci_build_invocation == $invocation' "$WORK/candidate.json" > /dev/null
if OCI_BUILD_INVOCATION='' GITHUB_REPOSITORY=Forexpuk/hypercord GITHUB_REF=refs/heads/main INDEX_DIGEST="$DIGEST" TESTED_IMAGE="$AMD64_IMAGE" \
  python3 "$ROOT/deploy/nonproduction/candidate_evidence.py" record "$WORK/missing-build-candidate.json"; then
  echo 'Candidate evidence accepted a missing OCI build identity.' >&2; exit 1
fi
test ! -e "$WORK/missing-build-candidate.json"
if GITHUB_REPOSITORY=Forexpuk/hypercord GITHUB_REF=refs/heads/main INDEX_DIGEST="$DIGEST" TESTED_IMAGE="$ARM64_IMAGE" \
  python3 "$ROOT/deploy/nonproduction/candidate_evidence.py" record "$WORK/mismatched-candidate.json"; then
  echo 'Candidate evidence accepted an untested image config.' >&2; exit 1
fi
test ! -e "$WORK/mismatched-candidate.json"
if RELEASE_SHA=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb bash "$WORK/verify-candidate.sh"; then
  echo 'Candidate verification accepted another source commit.' >&2
  exit 1
fi
if RELEASE_TAG=v1.1.2 bash "$WORK/verify-candidate.sh"; then
  echo 'Candidate verification accepted another release version.' >&2
  exit 1
fi
unset RELEASE_SHA RELEASE_TAG

printf '%s\n' 'Verify retry before promotion reuses the candidate without rebuilding.'
export GITHUB_RUN_ATTEMPT=3
export GITHUB_OUTPUT="$WORK/pre-promotion-retry.txt"
rm -f "$RUNNER_TEMP/hypercord-image-metadata.json"
mv "$WORK/Dockerfile" "$WORK/Dockerfile.saved"
bash -euo pipefail "$WORK/build-candidate.sh"
mv "$WORK/Dockerfile.saved" "$WORK/Dockerfile"
REUSED="$(sed -n 's/^digest=//p' "$GITHUB_OUTPUT" | tail -n 1)"
test "$REUSED" = "$DIGEST"
grep -qx 'fresh=false' "$GITHUB_OUTPUT"
# Acceptance attempt 3 must retain the original synthetic build attempt 2.
GITHUB_REPOSITORY=Forexpuk/hypercord GITHUB_REF=refs/heads/main RELEASE_SHA="$GITHUB_SHA" RELEASE_TAG="$GITHUB_REF_NAME" INDEX_DIGEST="$REUSED" TESTED_IMAGE="$AMD64_IMAGE" \
  python3 "$ROOT/deploy/nonproduction/candidate_evidence.py" record "$WORK/reused-candidate.json"
jq -e --arg digest "$DIGEST" --arg invocation "$OCI_BUILD_INVOCATION" \
  '.schema == 3 and .workflow_sha == .source_sha and .oci_build_workflow_sha == .source_sha and .index_digest == $digest and .run_attempt == 3 and .oci_build_invocation == $invocation' "$WORK/reused-candidate.json" > /dev/null
for tag in "$GITHUB_REF_NAME" "sha-$GITHUB_SHA"; do
  if docker buildx imagetools inspect --raw "$IMAGE:$tag" >/dev/null 2>&1; then
    echo "Candidate retry prematurely published stable alias $tag." >&2; exit 1
  fi
done

printf '%s\n' 'Reject a conflicting reusable candidate alias before stable aliases exist.'
mkdir -p "$WORK/other"
cat > "$WORK/other/Dockerfile" <<'DOCKERFILE'
FROM scratch
ARG HYPERCORD_VERSION=9.9.9
LABEL org.opencontainers.image.version="${HYPERCORD_VERSION}"
DOCKERFILE
other_metadata="$WORK/other-metadata.json"
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  --build-arg HYPERCORD_VERSION=9.9.9 \
  --provenance=true \
  --sbom=true \
  --push \
  --tag "$IMAGE:other-candidate" \
  --metadata-file "$other_metadata" \
  "$WORK/other"
OTHER_DIGEST="$(jq -r '.["containerimage.digest"] // empty' "$other_metadata")"
[[ "$OTHER_DIGEST" =~ ^sha256:[a-f0-9]{64}$ ]]
# The post-verification publication step also refuses a conflicting reusable digest.
if RELEASE_TAG="$GITHUB_REF_NAME" RELEASE_SHA="$GITHUB_SHA" IMAGE_DIGEST="$OTHER_DIGEST" \
  bash "$WORK/publish-candidate.sh" > "$WORK/negative-candidate-publication.log" 2>&1; then
  echo 'Reusable candidate publication accepted a conflicting digest.' >&2; exit 1
fi
grep -q 'Conflicting existing release aliases' "$WORK/negative-candidate-publication.log"
[[ "$(docker buildx imagetools inspect --raw "$IMAGE:candidate-verified-$GITHUB_SHA" | sha256sum | awk '{print "sha256:" $1}')" == "$DIGEST" ]]
CONFLICT_SHA=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
docker buildx imagetools create --tag "$IMAGE:sha-$CONFLICT_SHA" "$IMAGE@$OTHER_DIGEST"
export GITHUB_REF_NAME=v1.1.2
export GITHUB_SHA="$CONFLICT_SHA"
export RELEASE_TAG="$GITHUB_REF_NAME" RELEASE_SHA="$GITHUB_SHA"
export IMAGE_DIGEST="$DIGEST"
if bash "$WORK/promote-digest.sh" > "$WORK/negative-promotion.log" 2>&1; then
  echo 'Promotion unexpectedly accepted a conflicting immutable commit tag.' >&2
  exit 1
fi
grep -q 'Refusing to overwrite immutable tag sha-' "$WORK/negative-promotion.log"
if docker buildx imagetools inspect --raw "$IMAGE:$GITHUB_REF_NAME" >/dev/null 2>&1; then
  echo 'Promotion partially created the version tag before rejecting the conflicting commit tag.' >&2
  exit 1
fi

# Restore the original candidate identity after the negative conflict fixture.
export GITHUB_REF_NAME=v1.1.1
export GITHUB_SHA=abcdef0123456789abcdef0123456789abcdef01
export RELEASE_TAG="$GITHUB_REF_NAME" RELEASE_SHA="$GITHUB_SHA"

printf '%s\n' 'Promote the scanned digest using the exact accepted publication implementation.'
export RELEASE_TAG="$GITHUB_REF_NAME" RELEASE_SHA="$GITHUB_SHA"
export IMAGE_DIGEST="$DIGEST"
bash "$WORK/promote-digest.sh"
for tag in "$GITHUB_REF_NAME" "sha-$GITHUB_SHA"; do
  actual="$(docker buildx imagetools inspect --raw "$IMAGE:$tag" | sha256sum | awk '{print "sha256:" $1}')"
  test "$actual" = "$DIGEST"
done

# An existing candidate/version alias disagreement must fail before any build.
docker buildx imagetools create --tag "$IMAGE:candidate-verified-$GITHUB_SHA" "$IMAGE@$OTHER_DIGEST"
if bash -euo pipefail "$WORK/build-candidate.sh" > "$WORK/negative-reuse.log" 2>&1; then
  echo 'Candidate retry accepted conflicting release aliases.' >&2
  exit 1
fi
grep -q 'Conflicting existing release aliases' "$WORK/negative-reuse.log"
# Restore the local fixture tag after proving the conflicting alias is rejected.
docker buildx imagetools create --tag "$IMAGE:candidate-verified-$GITHUB_SHA" "$IMAGE@$DIGEST"
printf '%s\n' 'Verify reruns reuse the immutable version digest.'
export GITHUB_RUN_ATTEMPT=4
export GITHUB_OUTPUT="$WORK/retry-output.txt"
bash -euo pipefail "$WORK/build-candidate.sh"
REUSED="$(sed -n 's/^digest=//p' "$GITHUB_OUTPUT" | tail -n 1)"
test "$REUSED" = "$DIGEST"

printf '%s\n' 'Release image promotion E2E passed: candidate digest, immutable tags, retry reuse and atomic conflict rejection.'
