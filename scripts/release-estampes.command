#!/bin/bash
# Estampes release helper for macOS: double-click to run.
# Tags the current origin/main with v<package.json version> and pushes the tag.
# The tag starts the Docker image build; when it succeeds, the MCP Registry
# workflow publishes server.json by itself. Nothing is pushed until you type y.
set -euo pipefail
REPO="https://github.com/Curium-3391/Estampes.git"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
pause() { echo; read -n 1 -s -r -p "按任意鍵關閉 / press any key to close"; }
trap 'echo; echo "❌ 失敗 / failed"; pause' ERR

command -v git >/dev/null || { echo "需要 git（執行 xcode-select --install）"; exit 1; }
command -v node >/dev/null || { echo "需要 Node 22（brew install node@22）"; exit 1; }

echo "→ 下載最新 main…"
git clone --quiet --depth 50 "$REPO" "$WORK/repo"
cd "$WORK/repo"
VERSION="$(node -p "require('./package.json').version")"
TAG="v${VERSION}"
echo "   main = $(git rev-parse --short HEAD), 版本 = ${VERSION}"

[ -f server.json ] || { echo "main 還沒有 server.json（PR #296 尚未合併）"; exit 1; }
grep -q 'io.modelcontextprotocol.server.name' Dockerfile || { echo "Dockerfile 缺少 registry label"; exit 1; }
if git ls-remote --exit-code --tags origin "refs/tags/${TAG}" >/dev/null 2>&1; then
  echo "tag ${TAG} 已存在，不會覆蓋。"; exit 1
fi

echo "→ 檢查 release…"
node scripts/check-release.mjs "${TAG}"

echo
echo "即將在 main 的 $(git rev-parse --short HEAD) 推送 tag ${TAG}"
echo "這會發布 ghcr.io/curium-3391/estampes:${VERSION}（含 latest），並觸發 MCP Registry 發布。"
read -r -p "確定？輸入 y 繼續： " ans
[ "${ans}" = "y" ] || { echo "已取消，沒有推送任何東西。"; pause; exit 0; }

git tag "${TAG}"
git push origin "${TAG}"
echo
echo "✅ 已推送 ${TAG}。查看進度："
echo "   https://github.com/Curium-3391/Estampes/actions"
echo "完成後檢查： curl -s 'https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.Curium-3391/estampes'"
pause
