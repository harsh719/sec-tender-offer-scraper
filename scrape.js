// SEC tender-offer scraper.
//
// Pulls SC TO-T filings from SEC EDGAR. SC TO-T is a "Tender Offer Statement
// by a Third Party" — a public M&A signal where one company (the offeror) is
// trying to acquire another (the issuer / target). Filed when the tender
// offer commences.
//
// For each filing, extracts both companies (issuer = target, offeror = buyer),
// optionally resolves the issuer's website via SearXNG and runs MailsFinder
// to find a verified contact email at the target company.
//
// Usage:
//   node scrape.js [--days=180] [--max=200] [--config=config.json]
//
// All EDGAR data is free, public, no auth. MailsFinder is optional
// (set MAILSFINDER_API_KEY env var to enable).

import fs from 'node:fs';
import path from 'node:path';

// SEC requires a User-Agent of the form "Name email@host" — without an email,
// requests are rejected 403. Set EDGAR_USER_AGENT env var to override.
const UA = process.env.EDGAR_USER_AGENT
    || 'Insider Signals Scraper signals-scraper@example.com';
const EDGAR_SEARCH = 'https://efts.sec.gov/LATEST/search-index';
const EDGAR_TICKERS = 'https://www.sec.gov/files/company_tickers.json';

// ============================================================================
// Argument parsing
// ============================================================================

function parseArgs(argv) {
    const args = { days: 180, max: 200, config: null };
    for (const a of argv.slice(2)) {
        const [k, v] = a.startsWith('--') ? a.slice(2).split('=') : [];
        if (!k) continue;
        if (k === 'days') args.days = parseInt(v, 10) || 180;
        else if (k === 'max') args.max = parseInt(v, 10) || 200;
        else if (k === 'config') args.config = String(v);
    }
    return args;
}

// SC TO-T is the only form this scraper supports — third-party tender offers.
const FORM_CODE = 'SC TO-T';

// ============================================================================
// EDGAR fetch + search
// ============================================================================

async function edgarFetch(url, expectJson = true) {
    const res = await fetch(url, {
        headers: {
            'User-Agent': UA,
            'Accept': expectJson ? 'application/json' : 'text/html,application/xhtml+xml',
        },
    });
    if (!res.ok) throw new Error(`EDGAR ${res.status} ${url}`);
    return expectJson ? res.json() : res.text();
}

function isoDateNDaysAgo(n) {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() - n);
    return d.toISOString().slice(0, 10);
}

async function searchFilings(formCode, days, maxHits) {
    const startdt = isoDateNDaysAgo(days);
    const enddt = isoDateNDaysAgo(0);
    const out = [];
    let from = 0;
    const HITS_PER_PAGE = 100;
    while (out.length < maxHits) {
        const url = `${EDGAR_SEARCH}?forms=${encodeURIComponent(formCode)}&dateRange=custom&startdt=${startdt}&enddt=${enddt}&hits=${HITS_PER_PAGE}&from=${from}`;
        let data;
        try {
            data = await edgarFetch(url);
        } catch (e) {
            console.error(`Search page from=${from} failed: ${e}`);
            break;
        }
        const hits = data?.hits?.hits || [];
        if (hits.length === 0) break;
        for (const h of hits) {
            out.push(h);
            if (out.length >= maxHits) break;
        }
        if (hits.length < HITS_PER_PAGE) break;
        from += HITS_PER_PAGE;
        await sleep(120); // be polite — EDGAR rate-limit is ~10 req/s
    }
    return out;
}

// ============================================================================
// Hit parser — splits the two sides of a filing depending on form type.
// ============================================================================

// EDGAR's display_names looks like "NAME (TICKER) (CIK 0000123456)" or
// "NAME (CIK 0000123456)" depending on whether the entity has a ticker.
function parseDisplayName(s) {
    if (!s) return { name: null, ticker: null, cik: null };
    const m = s.match(/^(.+?)\s*(?:\(([A-Z][A-Z0-9.\-]{0,7})\)\s*)?\(CIK\s*(\d+)\)\s*$/i);
    if (!m) return { name: s, ticker: null, cik: null };
    return {
        name: m[1].trim(),
        ticker: m[2] ? m[2].toUpperCase() : null,
        cik: m[3].replace(/^0+/, '') || m[3],
    };
}

// SC TO-T name order in EDGAR's display_names is [target_issuer, offeror].
// The "issuer" is the company being acquired; "offeror" is the acquiring party.
function parseHit(hit) {
    const src = hit._source || {};
    const accession = (hit._id || '').split(':')[0];
    const filed = src.file_date || src.filed_at || '';
    const names = (src.display_names || []).map(parseDisplayName);
    const target = names[0] || null;
    const offeror = names[1] || null;
    return {
        form: 'SC TO-T',
        accession,
        filed_at: filed,
        target_name: target?.name ?? null,
        target_ticker: target?.ticker ?? null,
        target_cik: target?.cik ?? null,
        offeror_name: offeror?.name ?? null,
        offeror_ticker: offeror?.ticker ?? null,
        offeror_cik: offeror?.cik ?? null,
        primary_doc_url: accession && (target?.cik || offeror?.cik)
            ? `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${target?.cik || offeror?.cik}&type=SC%20TO-T&dateb=&owner=include&count=10`
            : '',
    };
}

// ============================================================================
// Issuer-domain resolution — the EDGAR company-tickers JSON has every public
// issuer's name + ticker but NO website. We resolve domains via SearXNG when
// MailsFinder enrichment is requested.
// ============================================================================

async function resolveIssuerDomain(name, ticker) {
    // SearXNG — same hardcoded Contabo instance used by the b2b-intent-signals
    // sister project. Public, no auth.
    const SEARXNG = 'http://95.111.239.85:8888/search';
    const NON_COMPANY = ['sec.gov', 'wikipedia.org', 'linkedin.com', 'crunchbase.com', 'bloomberg.com',
        'reuters.com', 'cnbc.com', 'forbes.com', 'finance.yahoo.com', 'marketwatch.com',
        'fool.com', 'seekingalpha.com', 'investing.com', 'nasdaq.com', 'nyse.com',
        'youtube.com', 'twitter.com', 'x.com', 'facebook.com'];
    const queries = [
        ticker ? `"${ticker}" "${name}" investor relations site` : null,
        `"${name}" investor relations`,
    ].filter(Boolean);

    for (const q of queries) {
        const url = `${SEARXNG}?q=${encodeURIComponent(q)}&format=json`;
        try {
            const res = await fetch(url, { headers: { 'User-Agent': UA } });
            if (!res.ok) continue;
            const data = await res.json();
            for (const r of (data.results || []).slice(0, 8)) {
                let host;
                try { host = new URL(r.url).hostname.replace(/^www\./, '').toLowerCase(); }
                catch { continue; }
                if (NON_COMPANY.some((d) => host === d || host.endsWith('.' + d))) continue;
                if (!host.includes('.')) continue;
                // Drop multi-segment subdomains for cleaner email-domain match
                return host.replace(/^(ir|investors|investor|press|news|about)\./, '');
            }
        } catch { /* fall through */ }
    }
    return null;
}

// ============================================================================
// MailsFinder
// ============================================================================

async function findEmail(firstName, lastName, domain, apiKey) {
    if (!apiKey) return { email: null, status: 'not_enriched' };
    if (!domain) return { email: null, status: 'no_domain' };
    try {
        const res = await fetch('https://server.mailsfinder.com/api/access-key/email/findEmail', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
            body: JSON.stringify({ first_name: firstName, last_name: lastName, domain }),
        });
        if (res.status === 401 || res.status === 403) return { email: null, status: 'error' };
        if (!res.ok) return { email: null, status: 'not_found' };
        const body = await res.json();
        const email = pickEmailFrom(body);
        return email ? { email, status: 'verified' } : { email: null, status: 'not_found' };
    } catch {
        return { email: null, status: 'error' };
    }
}

function pickEmailFrom(body) {
    if (!body || typeof body !== 'object') return null;
    for (const v of [body.email, body.data?.email, body.result?.email, body.response?.email]) {
        if (typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim())) return v.trim();
    }
    return null;
}

// EDGAR insiders are written as "LAST FIRST" sometimes ("Smith John A"),
// sometimes "First Last" — try both orderings before giving up.
function splitInsiderName(full) {
    if (!full) return null;
    const parts = full.trim().replace(/,$/, '').split(/\s+/).filter(Boolean);
    if (parts.length < 2) return null;
    // EDGAR convention is usually LAST FIRST [MIDDLE], so the first token is the surname.
    return [
        { firstName: parts[1], lastName: parts[0] },
        { firstName: parts[0], lastName: parts[parts.length - 1] },
    ];
}

// ============================================================================
// CSV writer
// ============================================================================

function writeCsv(filePath, rows) {
    if (rows.length === 0) { fs.writeFileSync(filePath, ''); return; }
    const cols = Object.keys(rows[0]);
    const esc = (v) => {
        if (v == null) return '';
        const s = String(v);
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    fs.writeFileSync(filePath, [cols.join(','), ...rows.map(r => cols.map(c => esc(r[c])).join(','))].join('\n') + '\n');
}

// ============================================================================
// Concurrency
// ============================================================================

async function runWithConcurrency(items, concurrency, fn) {
    const out = new Array(items.length);
    let i = 0;
    await Promise.all(Array.from({ length: concurrency }, async () => {
        while (true) {
            const idx = i++;
            if (idx >= items.length) return;
            try { out[idx] = await fn(items[idx], idx); }
            catch (e) { out[idx] = { error: String(e) }; }
        }
    }));
    return out;
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ============================================================================
// Main
// ============================================================================

async function main() {
    const args = parseArgs(process.argv);

    let cfg = {
        enableEmailEnrichment: false,
        mailsfinderApiKey: '',
        domainResolveConcurrency: 6,
        outputCsv: 'tender_offers.csv',
        outputJson: 'tender_offers.json',
    };
    if (args.config && fs.existsSync(args.config)) {
        try { cfg = { ...cfg, ...JSON.parse(fs.readFileSync(args.config, 'utf-8')) }; }
        catch (e) { console.error(`Config parse error: ${e}`); }
    }
    if (!cfg.mailsfinderApiKey && process.env.MAILSFINDER_API_KEY) {
        cfg.mailsfinderApiKey = process.env.MAILSFINDER_API_KEY;
        cfg.enableEmailEnrichment = true;
    }

    console.log(`Searching EDGAR for SC TO-T, last ${args.days} days, max ${args.max} hits...`);
    const hits = await searchFilings(FORM_CODE, args.days, args.max);
    console.log(`Got ${hits.length} filings.`);

    const records = hits.map(parseHit).filter((r) => r.target_name && r.offeror_name);
    console.log(`Parsed: ${records.length} (target + offeror both present).`);

    if (cfg.enableEmailEnrichment && cfg.mailsfinderApiKey) {
        // SC TO-T usually has named officer offerors in the filing detail (which
        // we don't fetch here), so for email enrichment we lean on the TARGET's
        // executive team: resolve target domain via SearXNG, then try MailsFinder
        // with common executive titles (CEO/CFO/COO) by querying SERP for names.
        // For v1 of this scraper we simply resolve target_domain so the user can
        // do downstream lookups manually. Inline-name MailsFinder is left to
        // `sec-insider-trading-scraper` (Form 4 / 144 has explicit insider names).
        const uniqTargets = [...new Set(records.map((r) => `${r.target_name}||${r.target_ticker || ''}`))];
        console.log(`Resolving domain for ${uniqTargets.length} unique target companies...`);
        const domainMap = new Map();
        await runWithConcurrency(uniqTargets, cfg.domainResolveConcurrency, async (key) => {
            const [name, ticker] = key.split('||');
            const d = await resolveIssuerDomain(name, ticker || null);
            domainMap.set(key, d);
        });
        records.forEach((r) => {
            const k = `${r.target_name}||${r.target_ticker || ''}`;
            r.target_domain = domainMap.get(k) || null;
        });
    } else {
        records.forEach((r) => { r.target_domain = null; });
    }

    const out = records.map((r) => ({
        form: r.form,
        accession: r.accession,
        filed_at: r.filed_at,
        target_name: r.target_name,
        target_ticker: r.target_ticker || '',
        target_cik: r.target_cik || '',
        target_domain: r.target_domain || '',
        offeror_name: r.offeror_name,
        offeror_ticker: r.offeror_ticker || '',
        offeror_cik: r.offeror_cik || '',
        primary_doc_url: r.primary_doc_url || '',
    }));

    writeCsv(cfg.outputCsv, out);
    fs.writeFileSync(cfg.outputJson, JSON.stringify(out, null, 2));

    console.log('\nDone.');
    console.log(`  Total tender offers: ${out.length}`);
    console.log(`  Targets with resolved domain: ${out.filter((r) => r.target_domain).length}`);
    console.log(`  CSV: ${path.resolve(cfg.outputCsv)}`);
    console.log(`  JSON: ${path.resolve(cfg.outputJson)}`);
}

main().catch((e) => { console.error('Fatal:', e); process.exit(1); });
