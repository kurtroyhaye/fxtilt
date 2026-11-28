# FX Tilt

A free forex and market fundamentals site. Every day it scores 10 currencies (USD, EUR, GBP, JPY, CAD, AUD, NZD, CHF, SEK, NOK), gives a call for all 45 pairs, and scores NQ, ES, Russell 2000, US30, GER40, Japan 225, gold (XAUUSD), silver (XAGUSD) and Bitcoin (BTCUSD). It also tracks every central bank's rate and inflation figures, and COT positioning from the CFTC.

- **Hosting:** GitHub Pages (free on a public repo).
- **Daily update:** GitHub Actions runs `scripts/update.mjs` every day at 05:23 UTC.
- **Judgement calls:** a free AI model (Groq) scores central bank direction, risk and geopolitics, data surprises, and index earnings. It can only change a score when it points to a real headline.

Free educational information, not financial advice.

---

## One-time setup (about 10 minutes)

### Step 1. Add your two keys as hidden secrets

1. Open this repo on GitHub.
2. Click **Settings** (top menu of the repo).
3. In the left menu, click **Secrets and variables**, then **Actions**.
4. Click **New repository secret**.
5. For **Name** type `GROQ_API_KEY`. For **Secret** paste your Groq key. Click **Add secret**.
6. Click **New repository secret** again.
7. For **Name** type `FRED_API_KEY`. For **Secret** paste your FRED key. Click **Add secret**.

Secrets stay hidden even though the repo is public. Nobody can read them, including you, after you save them.

### Step 2. Turn on the website

1. Still in **Settings**, click **Pages** in the left menu.
2. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
3. Set **Branch** to `main` and the folder to `/ (root)`. Click **Save**.
4. Wait 1 to 2 minutes, then refresh the page. Your site address appears at the top, like `https://tashell94.github.io/fxtilt/`.

### Step 3. Run the first update

1. Click the **Actions** tab at the top of the repo.
2. If GitHub asks, click **I understand my workflows, go ahead and enable them**.
3. Click **Daily update** in the left list.
4. Click **Run workflow**, then the green **Run workflow** button.
5. Wait about 5 minutes. A green tick means it worked. A red cross means something failed: click it, then click **update** to read what went wrong.

After this it runs by itself every day.

### Step 4. Check it

Open your site and go to **Method**, then **Today's data run**. It lists what worked on the last update: the AI, each data source and each news feed. Some news feeds may be unreachable on some days; the update carries on without them.

---

## Changing a score yourself

If you disagree with a score, you can set it yourself. Your score always wins over the AI and the formulas.

1. In the repo, open `data/overrides.json` and click the pencil icon to edit.
2. Add your score inside `currencies` or `indices`. For example, to set the Fed's policy direction to +2:

```json
{
 "currencies": {
  "USD": {"dir": {"score": 2, "reason": "Fed signalled a December hike."}}
 },
 "indices": {}
}
```

3. Click **Commit changes**. The site shows your score after the next update. To update right away, run the workflow as in Step 3.
4. To hand the score back to the AI, delete your line and commit again.

Factor names:
- **Currencies:** `real`, `dir`, `infl`, `grow`, `jobs`, `risk`, `surp`, `cot`.
- **Indices** (NQ, ES, RTY, US30, GER40, JP225): `rates`, `grow`, `infl`, `earn`, `risk`, `fx`, `surp`, `cot`.
- **Gold, silver, Bitcoin** (XAUUSD, XAGUSD, BTCUSD): `rates`, `real`, `usd`, `hedge`, `demand`, `risk`, `cot`.

Scores run from -2 to 2.

## Updating the calendar

Upcoming events are listed in `data/base.json` under `calendar`. Add a line in the same format: date, currency, event, note. Past events drop off by themselves.

---

## How it works

| File | What it is |
|---|---|
| `index.html` | The website. It reads `data/scores.json`. |
| `scripts/update.mjs` | The daily update script. Node 20, no packages to install. |
| `data/base.json` | Seed data checked on 27 Nov 2026, plus the calendar and the index settings. |
| `data/state.json` | The latest facts and AI scores. Created on the first run and kept up to date. |
| `data/scores.json` | What the website shows. Rebuilt every run. |
| `data/history.json` | A log of every score, bias and call change. |
| `data/overrides.json` | Your own scores. These always win. |

### Where the numbers come from

- **Policy rates and headline inflation, all 10 currencies:** the BIS (Bank for International Settlements). No key needed.
- **The inflation measure each central bank watches:** FRED for US core CPI (needs the free FRED key), Eurostat, the UK's ONS, the Bank of Canada, the RBA, the SNB, Statistics Sweden and Statistics Norway. No keys needed.
- **COT positioning:** the CFTC's weekly Commitments of Traders report. No key needed. Large speculators' net position is compared with the past 3 years, and only the top or bottom 15% counts.
- **Japan and New Zealand core inflation, PMIs and other figures:** new figures reported in headlines. A figure is only accepted if the exact number appears in a real headline, and big jumps are ignored.
- **FX rates:** ECB reference rates (Frankfurter). For context only.

### What the AI may and may not do

1. Each currency and index gets its own short AI request with the latest headlines that mention it.
2. A score only changes if the AI names a headline that really appeared in the feeds. Otherwise the old score stays.
3. A score moves at most 1 point a day, or 2 for policy direction within two days of a central bank decision.
4. Every change is written to `data/history.json` and shown in the site's Briefing.

### Costs and limits

- GitHub Pages and Actions are free for public repos.
- Groq's free tier allows a limited number of requests and tokens per minute and per day. The script makes about 15 AI requests a day, spaced out, which fits well inside it. If Groq changes its free tier, check console.groq.com.
- GitHub can pause scheduled workflows on repos with no activity for 60 days. The daily commits should keep it active. If it ever stops, run it once from the Actions tab.

### Testing on your own computer (optional)

```
node scripts/update.mjs --offline
```

This rebuilds `data/scores.json` without any network calls.
