set -euo pipefail

repo="repos/$GITHUB_REPOSITORY"
export GH_REPO="$GITHUB_REPOSITORY"
alias_tag=v2-latest
version=${TAG#v}
[[ "$TAG" =~ ^v2\.[0-9]+\.[0-9]+(-[0-9a-zA-Z.-]+)?$ ]]
cd "$RUNNER_TEMP"
file="aurabot-$version.tgz"
gh release download "$TAG" --pattern "$file" --output aurabot.tgz
tar tzf aurabot.tgz > files.txt
for path in index.mjs lib/packages/app/index.js dist/client.js cordis.patch.yml; do
  grep -Fx "package/$path" files.txt
done
tar xOf aurabot.tgz package/package.json | jq -e --arg v "$version" '.name == "dsh-aurabot-qq" and .version == $v'
digest="sha256:$(sha256sum aurabot.tgz | cut -d' ' -f1)"
gh api "$repo/releases/tags/$TAG" | jq -e --arg file "$file" --arg digest "$digest" \
  '.draft == false and any(.assets[]; .name == $file and .digest == $digest and .state == "uploaded")' >/dev/null
revision=$(gh api "$repo/commits/$TAG" --jq .sha)
[[ "$(tar -xOf aurabot.tgz package/lib/revision.txt)" == "$revision" ]]
current=$(gh api "$repo/contents/package.json?ref=v2" --jq .content | base64 -d | jq -er .version)
if [[ "$version" != "$current" ]]; then
  echo "Skipping superseded release $TAG (v2 is now $current)"
  exit 0
fi

title="AuraBot V2 固定安装入口"
notes="这是文档和旧链接使用的固定下载入口。安装请使用附件 aurabot.tgz，页面自动提供的 Source code 对应旧标签。在 DeepSeek Harness 添加插件时粘贴 https://github.com/$GITHUB_REPOSITORY/releases/download/$alias_tag/aurabot.tgz 。此地址随 V2 发版更新，当前版本的源码和更新记录见 [$TAG](https://github.com/$GITHUB_REPOSITORY/releases/tag/$TAG)。"
if ! gh release view "$alias_tag" >/dev/null; then
  gh release create "$alias_tag" aurabot.tgz --target "$revision" --prerelease --latest=false --title "$title" --notes "$notes"
else
  release=$(gh api "$repo/releases/tags/$alias_tag")
  id=$(jq -er '.id' <<<"$release")
  old=$(jq -r '.assets[] | select(.name=="aurabot.tgz") | .id' <<<"$release")
  if ! jq -e --arg d "$digest" 'any(.assets[]; .name=="aurabot.tgz" and .digest==$d and .state=="uploaded")' <<<"$release"; then
    staging="installer-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT.tgz"
    mv aurabot.tgz "$staging"
    gh release upload "$alias_tag" "$staging"
    asset=$(gh api "$repo/releases/$id/assets" | jq -er --arg n "$staging" --arg d "$digest" '.[] | select(.name==$n and .state=="uploaded" and .digest==$d) | .id')
    if [[ -n "$old" ]]; then
      gh api -X PATCH "$repo/releases/assets/$old" -f name="previous-$old.tgz" --silent
    fi
    if ! gh api -X PATCH "$repo/releases/assets/$asset" -f name=aurabot.tgz --silent; then
      if [[ -n "$old" ]]; then gh api -X PATCH "$repo/releases/assets/$old" -f name=aurabot.tgz --silent; fi
      exit 1
    fi
    if [[ -n "$old" ]]; then gh api -X DELETE "$repo/releases/assets/$old" --silent; fi
  fi
  gh release edit "$alias_tag" --prerelease --title "$title" --notes "$notes"
fi
gh release download "$alias_tag" --pattern aurabot.tgz --output verified.tgz
echo "${digest#sha256:}  verified.tgz" | sha256sum --check
