set -euo pipefail
tag=v2-development
title='AuraBot 更新清单（客户端兼容入口）'
notes='供已发布的 V2 客户端读取 development.json，包含已验证的开发提交和可安装的发行版本。安装 AuraBot 请使用 README 中的安装地址。'
repo="repos/$GH_REPO"
current=$(gh api "$repo/contents/package.json?ref=v2" --jq .content | base64 -d | jq -er .version)
if [[ "$current" != "$(jq -er .version development.json)" ]]; then
  echo "Skipping superseded version for $GITHUB_SHA"
  exit 0
fi
if release=$(gh release view "$tag" --json assets,name); then
  if jq -e 'any(.assets[]; .name == "development.json")' <<<"$release" >/dev/null; then
    gh release download "$tag" --pattern development.json --output previous.json
    before=$(jq -er '.commit | select(test("^[a-f0-9]{40}$"))' previous.json)
    if [[ "$before" != "$GITHUB_SHA" ]]; then
      status=$(gh api "$repo/compare/$before...$GITHUB_SHA?per_page=1" --jq .status)
      if [[ "$status" == behind ]]; then exit 0; fi
      [[ "$status" == ahead ]]
    fi
  fi
else
  gh release create "$tag" --target "$GITHUB_SHA" --prerelease --latest=false --title "$title" --notes "$notes"
  release=$(gh release view "$tag" --json assets,name)
fi

archive="aurabot-$current.tgz"
digest=$(sha256sum "$archive" | cut -d' ' -f1)
size=$(stat -c%s "$archive")
jq --arg digest "$digest" --argjson size "$size" '.package = {sha256:$digest,size:$size}' development.json > build.json
mv build.json development.json
if ! gh api "$repo/releases/tags/v$current" | jq -e --arg file "$archive" --arg digest "sha256:$digest" --argjson size "$size" \
  'any(.assets[]; .name == $file and .state == "uploaded" and .digest == $digest and .size == $size)' >/dev/null; then
  file="aurabot-$digest.tgz"
  if ! jq -e --arg file "$file" 'any(.assets[]; .name == $file)' <<<"$release" >/dev/null; then
    mv "$archive" "$file"
    gh release upload "$tag" "$file"
  fi
fi
gh api "$repo/releases?per_page=100" --paginate --slurp > release-pages.json
site=$(mktemp -d "$RUNNER_TEMP/aurabot-site.XXXXXXXX")
node .github/scripts/update-pages.mjs "$site"
manifest="$site/v2/development.json"
if ! cmp -s "$manifest" previous.json; then
  if ! gh release upload "$tag" "$manifest" --clobber; then
    if [[ -s previous.json ]]; then
      cp previous.json development.json
      gh release upload "$tag" development.json
    fi
    exit 1
  fi
fi
if [[ "$(jq -r .name <<<"$release")" != "$title" ]]; then
  gh release edit "$tag" --prerelease --title "$title" --notes "$notes"
fi
gh release download "$tag" --pattern development.json --output verified.json
cmp "$manifest" verified.json
echo "site=$site" >> "$GITHUB_OUTPUT"

gh api "$repo/releases/tags/$tag" | jq -r --arg keep "aurabot-$digest.tgz" '
  [.assets[] | select(.name | test("^aurabot-[a-f0-9]{64}[.]tgz$"))]
  | sort_by(.created_at) | reverse | .[3:][] | select(.name != $keep) | .name' |
while read -r old; do
  gh release delete-asset "$tag" "$old" --yes || echo "::warning::Could not remove $old"
done
