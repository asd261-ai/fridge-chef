#!/usr/bin/env bash
#
# deploy.sh — 一鍵部署「今晚煮什麼 fridge-chef」到 Cloudflare Workers
#
# 由專案擁有者親自執行(碰金鑰 + 上線,屬不可逆步驟)。
# 安全:API key 一律走 `wrangler secret put` 的互動式輸入,
#       value 只進 wrangler,絕不經由參數/環境變數/log 外流。
#
# 用法:
#   ./bin/deploy.sh           # 完整流程(裝相依→登入檢查→設 key(若缺)→deploy)
#   ./bin/deploy.sh --key     # 強制重設 ANTHROPIC_API_KEY 再 deploy(rotate 用)
#
set -euo pipefail

# 切到專案根目錄(不管從哪裡呼叫都對)
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
echo "▶ 專案:$ROOT"

WRANGLER="npx --yes wrangler"
FORCE_KEY=0
[[ "${1:-}" == "--key" ]] && FORCE_KEY=1

# 1) 相依
if [[ ! -d node_modules ]]; then
  echo "▶ 安裝相依(wrangler)…"
  npm install
else
  echo "✓ node_modules 已存在,跳過 npm install"
fi

# 2) 登入檢查(沒登入就引導,不自動帶憑證)
echo "▶ 檢查 Cloudflare 登入狀態…"
if ! $WRANGLER whoami >/dev/null 2>&1; then
  echo "  尚未登入,開啟瀏覽器登入 Cloudflare…"
  $WRANGLER login
else
  echo "✓ 已登入:$($WRANGLER whoami 2>/dev/null | grep -i 'account' | head -1 || echo 'OK')"
fi

# 3) 設定 API key(互動式,value 不經此腳本)
need_key=$FORCE_KEY
if [[ $FORCE_KEY -eq 0 ]]; then
  # 用 secret list 判斷是否已設過;列不到就視為需要設
  if $WRANGLER secret list 2>/dev/null | grep -q "ANTHROPIC_API_KEY"; then
    echo "✓ ANTHROPIC_API_KEY secret 已存在(要換用 ./bin/deploy.sh --key)"
  else
    need_key=1
  fi
fi
if [[ $need_key -eq 1 ]]; then
  echo "▶ 設定 ANTHROPIC_API_KEY(接下來貼上你的 key,輸入不會顯示也不會進 log)…"
  $WRANGLER secret put ANTHROPIC_API_KEY
fi

# 4) 部署
echo "▶ 部署中…"
$WRANGLER deploy

echo ""
echo "✅ 部署完成。"
echo "   上面印出的 https://fridge-chef.<子網域>.workers.dev 就是公開網址。"
echo ""
echo "⚠ 上線後請自己先測一次(這段本地沒驗過):"
echo "   用手機瀏覽器開網址 → 打幾樣冰箱食材 → 按「想想今晚煮什麼」"
echo "   確認 Claude Haiku 真的回得出食譜,OK 再分享網址。"
