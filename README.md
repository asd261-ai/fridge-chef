# 今晚煮什麼 (fridge-chef)

Type the ingredients sitting in your fridge → AI gives you 1–3 home-style recipes you can actually cook tonight. No login, no app, just one mobile page.

打或貼冰箱裡現有的食材 → AI 回今晚就能做的 1–3 道家常食譜。無登入、無 App,一頁手機網頁搞定。

**▶ Live demo:** https://fridge-chef.asd261-af5.workers.dev/

---

## Why 緣起

The hardest question of the day usually isn't work — it's *"what do I cook tonight?"* You stand in front of an open fridge with some random ingredients and no idea what they add up to. This tool takes that pile of leftovers and turns it into a few concrete dinners.

每天最難的問題,常常不是工作,而是「今晚到底要煮什麼」。盯著打開的冰箱、一堆零散食材,卻想不出能湊成什麼。這個小工具把那堆剩料變成幾道具體的晚餐。

---

## How it works 設計哲學

Deliberately stripped down to its single core action: **ingredients in → cookable recipes out.**

- **1 LLM call** — one request to Claude Haiku returns a strict JSON list of `{ name, uses, steps }`.
- **1 page of HTML** — a single mobile-first page with inline CSS/JS, no external dependencies, no build step.
- **No login, no payment, no database** — nothing to sign up for, nothing stored. The page is stateless.

「最好的零件是沒有零件」——刪到只剩核心動作:給食材、回食譜。一個 LLM call + 一頁 HTML,無登入、無付費、無資料庫。

- `GET /` — mobile-first single page (inline CSS/JS). One input, one button; recipe cards render on the same page.
- `POST /cook` — body `{ ingredients }`, calls Claude Haiku, returns strict JSON `{"recipes":[{name,uses,steps}]}`.

---

## Anti-abuse 防濫用

`/cook` is rate-limited per IP with a Cloudflare Durable Object (`RateLimiter`, SQLite-backed): max 12 requests per 60 seconds per IP, `429` over the limit. Strongly-consistent counting, so the limit is actually enforced (not eventually-consistent / leaky).

`/cook` 用 Durable Object 做 per-IP 硬限流:每 IP 每 60 秒最多 12 次,超限回 429。強一致計數,限流真的擋得住。

## Security 安全

- The API key is read only from the Worker secret `ANTHROPIC_API_KEY` — **never** in code / `wrangler.toml` / the frontend.
- Every user/model string inserted into the page is `esc()`-escaped (XSS).
- Ingredient input is capped at 2000 chars.

---

## Local development 本地開發

```bash
npm install
npx wrangler dev
# open http://localhost:8787
```

`wrangler dev` won't carry an API key, so `/cook` returns 500 (no key). To test `/cook` locally, set `ANTHROPIC_API_KEY` in `.dev.vars` (don't commit it). `GET /` and the rate-limit logic verify locally without a key.

## Deploy 部署

Deploying touches the secret and goes live (irreversible), so the owner runs it:

```bash
./bin/deploy.sh          # install deps → login check → set key (if missing) → deploy
./bin/deploy.sh --key    # force-reset ANTHROPIC_API_KEY then deploy (rotation)
```

Or manually:

```bash
npx wrangler login
npx wrangler secret put ANTHROPIC_API_KEY   # paste key interactively, never logged
npx wrangler deploy
```

---

## Built by one person + AI

This is one of a series of small, single-purpose tools built solo with Claude — same minimal recipe each time: one LLM call, one page, cut everything that isn't the core action. Sibling project: [english-reading-helper](https://github.com/asd261-ai/english-reading-helper).

一人 + AI 做的系列小工具之一,每個都同一套最小配方:一個 LLM call、一頁 HTML、砍掉所有不是核心動作的東西。姊妹作:[english-reading-helper](https://github.com/asd261-ai/english-reading-helper)。

## License

MIT — see [LICENSE](LICENSE).
