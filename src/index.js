// 今晚煮什麼 fridge-chef — 單一 Cloudflare Worker
//   GET  /     → 手機優先的單頁 HTML(內聯 CSS/JS,無外部相依)
//   POST /cook → { ingredients } → 呼叫 Claude Haiku,回傳今晚能做的家常食譜(嚴格 JSON)
//
// 金鑰只從 env.ANTHROPIC_API_KEY(Worker secret)讀,絕不 hardcode、絕不放前端。

const MODEL = "claude-haiku-4-5-20251001";
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const MAX_INGREDIENTS_LEN = 2000;

const SYSTEM_PROMPT =
  "你是親切的家常料理助手(繁體中文)。" +
  "使用者會列出冰箱裡現有的食材(逗號分隔或自由文字)。" +
  "根據這些食材,提供 1 到 3 道「今晚就能做」的家常菜。" +
  "每道菜給:name(菜名)、uses(這道菜用到的食材陣列,盡量用使用者列出的)、" +
  "steps(簡單步驟陣列,3 到 6 步,每步一句白話)。" +
  "誠實:若食材太少或不搭,可以只給 1 道、或在 steps 裡建議補一兩樣常見食材" +
  "(如蛋、蔥、蒜、醬油、鹽)。不要硬湊不合理的料理。" +
  '只回傳嚴格 JSON,格式為 {"recipes":[{"name":"...","uses":["..."],"steps":["..."]}]},' +
  "不要 markdown、不要解釋、不要 code fence。若完全無法做菜,回 {\"recipes\":[]}。";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "GET" && url.pathname === "/") {
      return new Response(PAGE_HTML, {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }

    if (request.method === "POST" && url.pathname === "/cook") {
      return handleCook(request, env);
    }

    return new Response("Not found", { status: 404 });
  },
};

// 每個 IP 一個 instance(idFromName(ip)),固定窗口計數,強一致。
// 免費方案用 SQLite-backed DO(wrangler migration 用 new_sqlite_classes)。
export class RateLimiter {
  constructor(state) {
    this.state = state;
  }
  async fetch() {
    const LIMIT = 12; // 每個 IP 每窗口允許次數
    const WINDOW_MS = 60_000; // 60 秒窗口
    const now = Date.now();
    let rec = await this.state.storage.get("w");
    if (!rec || now >= rec.reset) {
      rec = { count: 0, reset: now + WINDOW_MS };
    }
    rec.count++;
    await this.state.storage.put("w", rec);
    const allowed = rec.count <= LIMIT;
    return new Response(JSON.stringify({ allowed }), {
      headers: { "content-type": "application/json" },
    });
  }
}

async function handleCook(request, env) {
  // 防濫用:每個 IP 每分鐘限 N 次 /cook(保護 Claude API 額度,避免被狂打燒錢)。
  // 用 Durable Object(強一致計數器)做可靠的 per-IP 硬限流;binding 不存在時(自架未設定)自動略過。
  if (env.RATE_LIMITER) {
    const ip = request.headers.get("cf-connecting-ip") || "unknown";
    const stub = env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(ip));
    const r = await stub.fetch("https://rl/check");
    const { allowed } = await r.json();
    if (!allowed) {
      return json({ error: "請求太頻繁了,請過一分鐘再試。" }, 429);
    }
  }

  if (!env.ANTHROPIC_API_KEY) {
    return json({ error: "伺服器未設定 API key(ANTHROPIC_API_KEY)。" }, 500);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "請求格式錯誤,需要 JSON。" }, 400);
  }

  const ingredients = (
    body && typeof body.ingredients === "string" ? body.ingredients : ""
  ).trim();
  if (!ingredients) {
    return json({ error: "請先告訴我冰箱裡有什麼食材。" }, 400);
  }
  if (ingredients.length > MAX_INGREDIENTS_LEN) {
    return json(
      { error: "食材文字太長(上限 " + MAX_INGREDIENTS_LEN + " 字),請精簡一點。" },
      400,
    );
  }

  let apiResp;
  try {
    apiResp = await fetch(ANTHROPIC_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 2048,
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: "冰箱有的食材:" + ingredients }],
      }),
    });
  } catch (e) {
    return json({ error: "無法連到 Claude API:" + String(e) }, 502);
  }

  if (!apiResp.ok) {
    const detail = await apiResp.text();
    return json(
      { error: "Claude API 回傳錯誤 (" + apiResp.status + ")", detail },
      502,
    );
  }

  const data = await apiResp.json();
  const raw =
    Array.isArray(data.content) && data.content.length
      ? data.content.map((b) => (b.type === "text" ? b.text : "")).join("")
      : "";

  const parsed = extractJson(raw);
  if (!parsed || !Array.isArray(parsed.recipes)) {
    return json({ error: "無法解析 Claude 的回覆。", raw }, 502);
  }

  // 只保留乾淨的欄位,並過濾掉沒有菜名的項目
  const recipes = parsed.recipes
    .filter((r) => r && typeof r.name === "string" && r.name.trim())
    .map((r) => ({
      name: String(r.name),
      uses: Array.isArray(r.uses)
        ? r.uses.filter((x) => typeof x === "string" && x.trim()).map(String)
        : [],
      steps: Array.isArray(r.steps)
        ? r.steps.filter((x) => typeof x === "string" && x.trim()).map(String)
        : [],
    }));

  return json({ recipes });
}

// 嘗試從模型輸出中抓出 JSON(容忍偶發的 code fence 或前後雜訊)
function extractJson(s) {
  if (!s) return null;
  const cleaned = s.replace(/```json\s*/gi, "").replace(/```/g, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const start = cleaned.indexOf("{");
    const end = cleaned.lastIndexOf("}");
    if (start !== -1 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

// ---- 前端單頁(手機優先,內聯) ----
const PAGE_HTML = `<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>今晚煮什麼</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E%3Ctext y='.9em' font-size='90'%3E%F0%9F%8D%B3%3C/text%3E%3C/svg%3E">
<style>
  :root { --bg:#f7f6f3; --card:#fff; --ink:#1f2328; --muted:#6b7280;
          --accent:#16a34a; --line:#e5e7eb; --chip:#ecfdf5; --paper:#fbfdf9; }
  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }
  html, body { margin:0; padding:0; background:var(--bg); color:var(--ink);
    font-family:-apple-system,"PingFang TC","Helvetica Neue",sans-serif;
    font-size:17px; line-height:1.65; }
  .wrap { max-width:680px; margin:0 auto; padding:16px 16px 64px; }
  h1 { font-size:1.2rem; margin:8px 0 4px; }
  .hint { color:var(--muted); font-size:.85rem; margin:0 0 14px; }
  textarea { width:100%; min-height:120px; padding:14px; border:1px solid var(--line);
    border-radius:12px; font-size:17px; line-height:1.6; background:var(--card);
    resize:vertical; color:var(--ink); }
  textarea:focus { outline:none; border-color:var(--accent); }
  .btn { display:block; width:100%; margin-top:12px; padding:15px; border:none;
    border-radius:12px; background:var(--accent); color:#fff; font-size:1.05rem;
    font-weight:600; cursor:pointer; }
  .btn:disabled { opacity:.55; }
  .btn-ghost { background:var(--card); color:var(--accent); border:1px solid var(--accent);
    font-weight:600; }
  .out { margin-top:20px; }
  /* 食譜卡 */
  .recipe { background:var(--paper); border:1px solid #dcefe0; border-radius:16px;
    padding:18px 18px 16px; margin-bottom:16px;
    box-shadow:0 1px 3px rgba(20,80,40,.06); }
  .recipe h2 { font-size:1.15rem; margin:0 0 10px; color:var(--ink); }
  .uses { display:flex; flex-wrap:wrap; gap:6px; margin:0 0 14px; }
  .uses .chip { background:var(--chip); color:#15803d; border:1px solid #c7ecd5;
    border-radius:999px; padding:3px 11px; font-size:.85rem; }
  .steps { margin:0; padding:0; list-style:none; counter-reset:step; }
  .steps li { position:relative; padding:6px 0 6px 34px; line-height:1.6; }
  .steps li::before { counter-increment:step; content:counter(step);
    position:absolute; left:0; top:6px; width:24px; height:24px; line-height:24px;
    text-align:center; border-radius:50%; background:var(--accent); color:#fff;
    font-size:.85rem; font-weight:700; }
  .count { color:var(--muted); font-size:.85rem; margin:0 0 12px; }
  .err { color:#b91c1c; margin-top:14px; }
  .spin { text-align:center; color:var(--muted); margin-top:24px; }
</style>
</head>
<body>
<div class="wrap">
  <h1>🍳 今晚煮什麼</h1>
  <p class="hint">打或貼冰箱裡有的食材(逗號分隔或隨意寫),按一下,看看今晚能做什麼。</p>
  <textarea id="src" placeholder="例如:雞蛋、番茄、洋蔥、剩白飯、蔥…"></textarea>
  <button class="btn btn-ghost" id="sample">試用範例</button>
  <button class="btn" id="go">想想今晚煮什麼</button>
  <div class="out" id="out"></div>
</div>
<script>
(function () {
  var go = document.getElementById("go");
  var src = document.getElementById("src");
  var out = document.getElementById("out");
  var sampleBtn = document.getElementById("sample");

  var SAMPLE = "雞蛋、番茄、洋蔥、剩白飯、蔥、醬油";

  sampleBtn.addEventListener("click", function () {
    src.value = SAMPLE;
    src.focus();
  });

  function esc(s) {
    return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
  }

  function render(recipes) {
    if (!recipes.length) {
      return '<p class="count">這些食材暫時想不到合適的菜,試著多加一兩樣常見食材(蛋、蔥、蒜)再試一次。</p>';
    }
    var html = '<p class="count">幫你想到 ' + recipes.length + ' 道:</p>';
    recipes.forEach(function (r) {
      html += '<div class="recipe">';
      html += '<h2>' + esc(r.name) + '</h2>';
      if (r.uses && r.uses.length) {
        html += '<div class="uses">';
        r.uses.forEach(function (u) {
          html += '<span class="chip">' + esc(u) + '</span>';
        });
        html += '</div>';
      }
      if (r.steps && r.steps.length) {
        html += '<ol class="steps">';
        r.steps.forEach(function (s) {
          html += '<li>' + esc(s) + '</li>';
        });
        html += '</ol>';
      }
      html += '</div>';
    });
    return html;
  }

  go.addEventListener("click", async function () {
    var ingredients = src.value.trim();
    if (!ingredients) { out.innerHTML = '<p class="err">請先告訴我冰箱裡有什麼。</p>'; return; }
    go.disabled = true;
    out.innerHTML = '<p class="spin">想想看…🍳</p>';
    try {
      var resp = await fetch("/cook", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ingredients: ingredients }),
      });
      var data = await resp.json();
      if (!resp.ok || data.error) {
        out.innerHTML = '<p class="err">' + esc(data.error || ("錯誤 " + resp.status)) + "</p>";
      } else {
        out.innerHTML = render(data.recipes || []);
      }
    } catch (e) {
      out.innerHTML = '<p class="err">連線失敗:' + esc(String(e)) + "</p>";
    } finally {
      go.disabled = false;
    }
  });
})();
</script>
</body>
</html>`;
