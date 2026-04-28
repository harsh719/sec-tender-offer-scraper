# SEC Tender Offer Scraper (SC TO-T)

Standalone Node script that pulls **SEC EDGAR SC TO-T** filings — "Tender Offer Statement by a Third Party". Each filing represents a public M&A event: one company (the **offeror**) is making a tender offer to acquire shares of another (the **target**).

This is one of the cleanest M&A signals available — filed publicly when a tender offer commences, with both parties named.

Single file. Zero dependencies beyond Node 20+. Public EDGAR API, no auth.

For insider-trading signals (Form 4 / 144), see the companion repo: [`sec-insider-trading-scraper`](https://github.com/harsh719/sec-insider-trading-scraper).

## Quick start

```bash
git clone https://github.com/harsh719/sec-tender-offer-scraper.git
cd sec-tender-offer-scraper

# Last 180 days of tender offers (default — SC TO-T is rare, ~5–20/month)
node scrape.js

# Last 30 days only
node scrape.js --days=30

# With domain resolution (uses SearXNG to find each target's website)
MAILSFINDER_API_KEY=anything node scrape.js
```

## Output

CSV + JSON, columns:

| Column | Notes |
|---|---|
| `form` | Always `SC TO-T` |
| `accession` | EDGAR accession number — unique per filing |
| `filed_at` | Filing timestamp (ISO date) |
| `target_name` | Company being acquired |
| `target_ticker` | Stock ticker (when listed) |
| `target_cik` | EDGAR CIK identifier |
| `target_domain` | Resolved via SearXNG (only when enrichment is enabled) |
| `offeror_name` | Acquiring entity / fund / company |
| `offeror_ticker` | Stock ticker if a public-company offeror |
| `offeror_cik` | EDGAR CIK if registered |
| `primary_doc_url` | EDGAR browse URL for the target's recent SC TO-T filings |

## CLI flags

| Flag | Default | Purpose |
|---|---|---|
| `--days=180` | `180` | Trailing window. SC TO-T volume is low, so wider windows are usually appropriate. |
| `--max=200` | `200` | Hard cap on filings per run. |
| `--config=path` | none | Path to JSON config. |

## What enrichment does (and doesn't do) here

Unlike Form 4 / 144 (which name a specific insider in `display_names`), SC TO-T's display_names is `[target_company, offeror]` — neither side is a specific person. So this scraper doesn't run MailsFinder per-filing. Instead, when `MAILSFINDER_API_KEY` env var or config flag is set, it resolves the **target's website domain** via SearXNG so you can do downstream lookups manually (find the target's CFO/CEO via their own site or LinkedIn, then run MailsFinder).

If you want per-person enrichment driven by Form 4 insider data, use [`sec-insider-trading-scraper`](https://github.com/harsh719/sec-insider-trading-scraper).

## Recent samples

The script just produced these against live EDGAR data:

| Target | Ticker | Acquiring Offeror | Filed |
|---|---|---|---|
| Urgent.ly Inc. | ULYX | Agero, Inc. | 2026-04-27 |
| Terns Pharmaceuticals | TERN | Merck & Co., Inc. | 2026-04-24 |
| Day One Biopharmaceuticals | DAWN | Servier Pharmaceuticals | 2026-04-23 |
| Blue Owl Capital Corp II | — | Cox Capital Partners Special Situations | 2026-04-27 |

## What this is good for

- M&A target/buyer tracking
- Post-merger advisory outreach (consultants, investment banks)
- Insider liquidity intelligence (executives at the target often see liquidity events post-deal)
- Combining with [`sec-insider-trading-scraper`](https://github.com/harsh719/sec-insider-trading-scraper) — when an SC TO-T fires, expect related Form 4s + 144s from the target's executives in the following weeks

## Caveats

- **EDGAR rate limit** — 10 requests/second. Script paces itself.
- **`User-Agent` requirement** — SEC blocks 403 without `Name email@host`. Default works; set `EDGAR_USER_AGENT` env var to override.
- **Tender offers are rare** — single-digit per day is normal. Use a wider `--days` window (default is 180).
- **No SC TO-T means no signal** — the scraper doesn't fabricate hits when there's a quiet period. An empty output is a valid result.

## Companion repos

- [`sec-insider-trading-scraper`](https://github.com/harsh719/sec-insider-trading-scraper) — Form 4 + 144 insider-liquidity signals.
- [`sec-insider-signals-scraper`](https://github.com/harsh719/sec-insider-signals-scraper) — combined repo (Form 4 + 144 + SC TO-T).
- [`b2b-intent-signals-scraper`](https://github.com/harsh719/b2b-intent-signals-scraper) — Apify orchestrator across 7 B2B intent sources.
- [`yc-startup-leads-scraper`](https://github.com/harsh719/yc-startup-leads-scraper) — YC hiring-startup leads.

## License

MIT.
