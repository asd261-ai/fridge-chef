# 今晚煮什麼 (fridge-chef)

打或貼冰箱裡現有的食材,AI 回今晚就能做的 1-3 道家常食譜。
單一 Cloudflare Worker,手機優先單頁,零外部相依。

- `GET /` — 手機優先單頁 HTML(內聯 CSS/JS)。一個輸入框 + 一個按鈕,送出後同頁渲染食譜卡。
- `POST /cook` — body `{ ingredients }`,呼叫 Claude Haiku,回嚴格 JSON `{"recipes":[{"name,uses,steps}]}`。

## 防濫用

`/cook` 用 Durable Object(`RateLimiter`,SQLite-backed)做 per-IP 硬限流:
每個 IP 每 60 秒最多 12 次,超限回 429。

## 安全

- API key 只從 Worker secret `ANTHROPIC_API_KEY` 讀,**絕不寫進 code / wrangler.toml / 前端**。
- 所有插入畫面的使用者/模型字串都先 `esc()`(防 XSS)。
- 食材輸入長度上限 2000 字。

## 本地開發

```bash
npm install
npx wrangler dev
# 開 http://localhost:8787
```

注意:本地 `wrangler dev` 不會自帶 API key,`/cook` 會回 500(未設 key)。
要本地測 `/cook` 真實回應,需自行用 `.dev.vars`(別 commit)設 `ANTHROPIC_API_KEY`。
`GET /` 與限流邏輯不需要 key 即可本地驗證。

## 部署(由專案擁有者執行)

部署會碰金鑰並上線(不可逆),由你親自做:

```bash
./bin/deploy.sh          # 裝相依 → 登入檢查 → 設 key(若缺)→ deploy
./bin/deploy.sh --key    # 強制重設 ANTHROPIC_API_KEY 再 deploy(rotate 用)
```

或手動:

```bash
npx wrangler login
npx wrangler secret put ANTHROPIC_API_KEY   # 互動式貼上 key,不進 log
npx wrangler deploy
```

部署後即得 `https://fridge-chef.<子網域>.workers.dev` 公開網址。
第一次上線後請自己用手機開來測一次,確認 Claude 真的回得出食譜。
