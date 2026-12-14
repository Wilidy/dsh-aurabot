set -euo pipefail
tag=v2-development
if [[ "${1:-}" == "--refresh-releases" ]]; then
  gh release download "$tag" --pattern development.json --output development.json
  jq -e '.name == "dsh-aurabot-qq" and (.commit | test("^[a-f0-9]{40}$"))' development.json >/dev/null
fi
gh api "repos/$GH_REPO/releases?per_page=100" | jq '[.[] | select(.draft == false and (.tag_name | startswith("v2."))) |
  {tag_name,prerelease,assets:[.assets[] | select(.name | endswith(".tgz")) | {name,state,browser_download_url,size,digest}]}]' > releases.json
jq --slurpfile releases releases.json '.releases = $releases[0]' development.json > merged.json
mv merged.json development.json
if assets=$(gh release view "$tag" --json assets); then
  if jq -e 'any(.assets[]; .name == "development.json")' <<<"$assets" >/dev/null; then
    gh release download "$tag" --pattern development.json --output previous.json
    before=$(jq -er '.commit | select(test("^[a-f0-9]{40}$"))' previous.json)
    if [[ "${1:-}" == "--refresh-releases" ]]; then
      jq -e --arg v "$TAG" 'any(.releases[]; .tag_name == $v and (.assets | length > 0))' development.json >/dev/null
      [[ "$(jq -r .commit development.json)" == "$before" ]]
      if cmp -s development.json previous.json; then exit 0; fi
    else
      status=$(gh api "repos/$GH_REPO/compare/$before...$GITHUB_SHA?per_page=1" --jq .status)
      if [[ "$status" == behind ]]; then exit 0; fi
      [[ "$status" == ahead || "$status" == identical ]]
    fi
  fi
  if ! gh release upload "$tag" development.json --clobber; then
    if [[ -s previous.json ]]; then
      mv previous.json development.json
      gh release upload "$tag" development.json
    fi
    exit 1
  fi
else
  gh release create "$tag" development.json --target "$GITHUB_SHA" --prerelease --latest=false \
    --title 'AuraBot 开发版更新清单' --notes '仅用于开发版检查更新。安装请使用 README 中的源码压缩包地址。'
fi
gh release download "$tag" --pattern development.json --output verified.json
cmp development.json verified.json
