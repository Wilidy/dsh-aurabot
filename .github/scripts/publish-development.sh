set -euo pipefail
tag=v2-development
title='AuraBot 更新清单（客户端兼容入口）'
notes='最新清单为 latest.json。development.json 保留 Canvas.8 供无法识别 Dive 的旧版客户端升级。安装 AuraBot 请使用 README 中的安装地址。'
repo="repos/$GH_REPO"
current=$(gh api "$repo/contents/package.json?ref=v2" --jq .content | base64 -d | jq -er .version)
if [[ "$current" != "$(jq -er .version development.json)" ]]; then
  echo "Skipping superseded version for $GITHUB_SHA"
  exit 0
fi
revision=$GITHUB_SHA
archive="aurabot-$current.tgz"
if [[ "${EXISTING_RELEASE:-false}" == true ]]; then
  revision=$(gh api "$repo/commits/v$current" --jq .sha)
  [[ "$revision" =~ ^[a-f0-9]{40}$ ]]
  gh release download "v$current" --pattern "$archive" --clobber
  [[ "$(tar -xOf "$archive" package/lib/revision.txt)" == "$revision" ]]
  if [[ "$revision" != "$GITHUB_SHA" ]]; then
    source_file="$RUNNER_TEMP/tagged-source.tgz"
    curl -fLsS --retry 3 "https://github.com/$GH_REPO/archive/$revision.tar.gz" -o "$source_file"
    gh api "$repo/commits?sha=$revision&per_page=100" --jq '[.[] | {sha,subject:(.commit.message | split("\n")[0][:120])}]' > tagged-history.json
    jq --arg commit "$revision" --arg sha256 "$(sha256sum "$source_file" | cut -d' ' -f1)" \
      --argjson size "$(stat -c%s "$source_file")" --slurpfile history tagged-history.json \
      '. + {commit:$commit,sha256:$sha256,size:$size,history:$history[0]}' development.json > tagged.json
    mv tagged.json development.json
  fi
fi
if release=$(gh release view "$tag" --json assets,name); then
  if jq -e 'any(.assets[]; .name == "latest.json")' <<<"$release" >/dev/null; then
    gh release download "$tag" --pattern latest.json --output previous.json
    before=$(jq -er '.commit | select(test("^[a-f0-9]{40}$"))' previous.json)
    if [[ "$before" != "$revision" ]]; then
      status=$(gh api "$repo/compare/$before...$revision?per_page=1" --jq .status)
      if [[ "$status" == behind ]]; then exit 0; fi
      [[ "$status" == ahead ]]
    fi
  fi
else
  gh release create "$tag" --target "$revision" --prerelease --latest=false --title "$title" --notes "$notes"
  release=$(gh release view "$tag" --json assets,name)
fi

digest=$(sha256sum "$archive" | cut -d' ' -f1)
size=$(stat -c%s "$archive")
jq --arg digest "$digest" --argjson size "$size" '.package = {sha256:$digest,size:$size}' development.json > build.json
mv build.json development.json
if ! gh api "$repo/releases/tags/v$current" | jq -e --arg file "$archive" --arg digest "sha256:$digest" --argjson size "$size" \
  'any(.assets[]; .name == $file and .state == "uploaded" and .digest == $digest and .size == $size)' >/dev/null; then
  [[ "${EXISTING_RELEASE:-false}" != true ]]
  file="aurabot-$digest.tgz"
  if ! jq -e --arg file "$file" 'any(.assets[]; .name == $file)' <<<"$release" >/dev/null; then
    mv "$archive" "$file"
    gh release upload "$tag" "$file"
  fi
fi
gh api "$repo/releases?per_page=100" --paginate --slurp > release-pages.json
site=$(mktemp -d "$RUNNER_TEMP/aurabot-site.XXXXXXXX")
node .github/scripts/update-pages.mjs "$site" "$revision"
cp "$site/v2/development.json" latest.json
manifest=latest.json
if ! cmp -s "$manifest" previous.json; then
  if ! gh release upload "$tag" "$manifest" --clobber; then
    if [[ -s previous.json ]]; then
      cp previous.json latest.json
      gh release upload "$tag" latest.json
    fi
    exit 1
  fi
fi
if [[ "$(jq -r .name <<<"$release")" != "$title" || ! -f previous.json ]]; then
  gh release edit "$tag" --prerelease --title "$title" --notes "$notes"
fi
gh release download "$tag" --pattern latest.json --output verified.json
cmp "$manifest" verified.json
echo "site=$site" >> "$GITHUB_OUTPUT"

gh api "$repo/releases/tags/$tag" | jq -r --arg keep "aurabot-$digest.tgz" '
  [.assets[] | select(.name | test("^aurabot-[a-f0-9]{64}[.]tgz$"))]
  | sort_by(.created_at) | reverse | .[3:][] | select(.name != $keep) | .name' |
while read -r old; do
  gh release delete-asset "$tag" "$old" --yes || echo "::warning::Could not remove $old"
done
