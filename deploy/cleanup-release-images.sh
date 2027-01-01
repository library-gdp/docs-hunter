#!/usr/bin/env bash
# Run in the release root under deploy.lock, after current has been switched.
set -euo pipefail
previous=${1:?}

# Read release data without evaluating it as shell code.
read_images() {
  local key value
  app=''
  codex=''
  while IFS='=' read -r key value; do
    case "$key" in
      APP_IMAGE) app=${value#docker.io/} ;;
      CODEX_IMAGE) codex=${value#docker.io/} ;;
    esac
  done < "$1"
  [[ $app =~ ^[a-z0-9.:/_-]+-app@sha256:[0-9a-f]{64}$ &&
     $codex =~ ^[a-z0-9.:/_-]+-codex@sha256:[0-9a-f]{64}$ ]]
}

read_images current/images.env
app_repo=${app%@*}
codex_repo=${codex%@*}
pinned=("$app" "$codex")
read_images "$previous/images.env"
pinned+=("$app" "$codex")

# Release order matters even when a deployment reuses an older build.
declare -A old=() keep=() remove=()
for file in release.*/images.env; do
  [[ -f $file && $file -ot $previous/images.env && ! $file -ef current/images.env ]] || continue
  read_images "$file" || continue
  [[ ${app%@*} == "$app_repo" && ${codex%@*} == "$codex_repo" ]] || continue
  for ref in "$app" "$codex"; do
    old[$ref]=1
    # With the containerd image store an untagged image can lose its name
    # entirely, but its full ID is still the recorded manifest digest.
    old[${ref#*@}]=1
  done
done
for ref in "${pinned[@]}"; do
  unset 'old[$ref]' 'old[${ref#*@}]'
done
(( ${#old[@]} )) || exit 0

images=$(docker image ls --all --no-trunc --digests --format '{{.ID}} {{.Repository}} {{.Tag}} {{.Digest}}')
[[ -n $images ]] || exit 0
while read -r id repo tag digest; do
  [[ $id =~ ^sha256:[0-9a-f]{64}$ ]] || exit 1
  ref="${repo#docker.io/}@$digest"
  if [[ $repo == '<none>' && $digest == '<none>' ]]; then ref=$id; fi
  if [[ $tag == '<none>' && ${old[$ref]:-} ]]; then
    remove[$ref]=$id
  else
    # Keep all aliases if an image also has a tag or an unrelated reference.
    keep[$id]=1
  fi
done <<< "$images"
(( ${#remove[@]} )) || exit 0

# Registry digests and local image IDs can differ. Resolve both protected
# releases and every container (including stopped ones) before any removal.
ids=$(docker image inspect --format '{{.Id}}' "${pinned[@]}")
containers=$(docker container ls -aq)
handles=()
if [[ -n $containers ]]; then
  mapfile -t handles <<< "$containers"
  used=$(docker container inspect --format '{{.Image}}' "${handles[@]}")
  ids+=$'\n'"$used"
fi
mapfile -t resolved <<< "$ids"
(( ${#resolved[@]} == ${#pinned[@]} + ${#handles[@]} )) || exit 1
for id in "${resolved[@]}"; do
  [[ $id =~ ^sha256:[0-9a-f]{64}$ ]] || exit 1
  keep[$id]=1
done

status=0
for ref in "${!remove[@]}"; do
  id=${remove[$ref]}
  if [[ ! ${keep[$id]:-} ]]; then
    echo "Removing unused release image $ref"
    docker image rm --no-prune "$ref" || status=1
  fi
done
exit "$status"
