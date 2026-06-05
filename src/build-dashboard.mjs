import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const outDir = path.join(repoRoot, "examples", "out");

const inputFiles = {
  transactions: path.join(repoRoot, "examples", "input", "transactions.csv"),
  brandMapping: path.join(repoRoot, "examples", "input", "brand_mapping.csv"),
  adSpend: path.join(repoRoot, "examples", "input", "ad_spend.csv"),
};

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = "";
  let quoted = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    const next = text[i + 1];

    if (quoted) {
      if (char === "\"" && next === "\"") {
        field += "\"";
        i += 1;
      } else if (char === "\"") {
        quoted = false;
      } else {
        field += char;
      }
      continue;
    }

    if (char === "\"") {
      quoted = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (char !== "\r") {
      field += char;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const [rawHeaders, ...rawRows] = rows.filter((cells) => cells.some((cell) => cell.trim() !== ""));
  if (!rawHeaders) {
    return [];
  }

  const headers = rawHeaders.map((header) => header.replace(/^\uFEFF/, "").trim());
  return rawRows.map((cells) => {
    const record = {};
    headers.forEach((header, index) => {
      record[header] = (cells[index] ?? "").trim();
    });
    return record;
  });
}

function toCsv(rows, headers) {
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(headers.map((header) => csvCell(row[header])).join(","));
  }
  return `${lines.join("\n")}\n`;
}

function csvCell(value) {
  const text = String(value ?? "");
  if (/[",\n\r]/.test(text)) {
    return `"${text.replaceAll("\"", "\"\"")}"`;
  }
  return text;
}

async function readCsv(filePath, requiredColumns) {
  const rows = parseCsv(await readFile(filePath, "utf8"));
  for (const [index, row] of rows.entries()) {
    for (const column of requiredColumns) {
      if (!(column in row) || row[column] === "") {
        throw new Error(`${path.basename(filePath)} row ${index + 2} is missing ${column}`);
      }
    }
  }
  return rows;
}

function amount(value, source) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    throw new Error(`${source} has invalid amount: ${value}`);
  }
  return parsed;
}

function pct(numerator, denominator) {
  if (denominator === 0) {
    return "0.0";
  }
  return ((numerator / denominator) * 100).toFixed(1);
}

function yen(value) {
  return Math.round(value).toLocaleString("ja-JP");
}

function keyFor(month, brandKey) {
  return `${month}::${brandKey}`;
}

function emptyBucket(month, brandKey, brand) {
  return {
    month,
    brand_key: brandKey,
    brand_name: brand?.brand_name ?? `Unmapped: ${brandKey}`,
    segment: brand?.segment ?? "needs review",
    sales: 0,
    cogs: 0,
    ad_spend: 0,
    operating_expense: 0,
    review_notes: new Set(),
  };
}

function applyReviewNotes(row, brandMap) {
  if (!brandMap.has(row.brand_key)) {
    row.review_notes.add("brand mapping missing");
  }

  const adRate = row.sales === 0 ? 0 : (row.ad_spend / row.sales) * 100;
  if (adRate > 30) {
    row.review_notes.add("ad rate over 30%");
  }

  const contributionProfit = row.sales - row.cogs - row.ad_spend - row.operating_expense;
  if (contributionProfit < 0) {
    row.review_notes.add("contribution profit negative");
  }

  if (row.sales === 0 && (row.cogs > 0 || row.ad_spend > 0 || row.operating_expense > 0)) {
    row.review_notes.add("cost exists without sales");
  }
}

async function buildDashboard() {
  const [transactions, brandRows, adSpendRows] = await Promise.all([
    readCsv(inputFiles.transactions, ["date", "brand_key", "kind", "amount"]),
    readCsv(inputFiles.brandMapping, ["brand_key", "brand_name", "segment"]),
    readCsv(inputFiles.adSpend, ["month", "brand_key", "amount"]),
  ]);

  const brandMap = new Map(brandRows.map((row) => [row.brand_key, row]));
  const buckets = new Map();

  for (const transaction of transactions) {
    const month = transaction.date.slice(0, 7);
    const key = keyFor(month, transaction.brand_key);
    const brand = brandMap.get(transaction.brand_key);
    const bucket = buckets.get(key) ?? emptyBucket(month, transaction.brand_key, brand);
    const value = amount(transaction.amount, `${transaction.date} ${transaction.brand_key}`);

    if (transaction.kind === "sales") {
      bucket.sales += value;
    } else if (transaction.kind === "cogs") {
      bucket.cogs += value;
    } else if (transaction.kind === "operating_expense") {
      bucket.operating_expense += value;
    } else {
      bucket.review_notes.add(`unknown kind: ${transaction.kind}`);
    }

    buckets.set(key, bucket);
  }

  for (const spend of adSpendRows) {
    const key = keyFor(spend.month, spend.brand_key);
    const brand = brandMap.get(spend.brand_key);
    const bucket = buckets.get(key) ?? emptyBucket(spend.month, spend.brand_key, brand);
    bucket.ad_spend += amount(spend.amount, `${spend.month} ${spend.brand_key}`);
    buckets.set(key, bucket);
  }

  const monthlyRows = [...buckets.values()]
    .sort((a, b) => `${a.month}:${a.brand_key}`.localeCompare(`${b.month}:${b.brand_key}`))
    .map((row) => {
      applyReviewNotes(row, brandMap);
      const grossProfit = row.sales - row.cogs;
      const contributionProfit = grossProfit - row.ad_spend - row.operating_expense;

      return {
        month: row.month,
        brand_key: row.brand_key,
        brand_name: row.brand_name,
        segment: row.segment,
        sales: row.sales,
        cogs: row.cogs,
        ad_spend: row.ad_spend,
        operating_expense: row.operating_expense,
        gross_profit: grossProfit,
        contribution_profit: contributionProfit,
        gross_margin_pct: pct(grossProfit, row.sales),
        ad_rate_pct: pct(row.ad_spend, row.sales),
        review_notes: row.review_notes.size === 0 ? "ok" : [...row.review_notes].join("; "),
      };
    });

  const brandRowsOut = buildBrandSummary(monthlyRows);
  const totals = monthlyRows.reduce(
    (acc, row) => ({
      sales: acc.sales + row.sales,
      cogs: acc.cogs + row.cogs,
      adSpend: acc.adSpend + row.ad_spend,
      operatingExpense: acc.operatingExpense + row.operating_expense,
      grossProfit: acc.grossProfit + row.gross_profit,
      contributionProfit: acc.contributionProfit + row.contribution_profit,
    }),
    { sales: 0, cogs: 0, adSpend: 0, operatingExpense: 0, grossProfit: 0, contributionProfit: 0 },
  );

  await mkdir(outDir, { recursive: true });
  await writeOutputs({ monthlyRows, brandRowsOut, totals });

  return { monthlyRows, brandRowsOut, totals };
}

function buildBrandSummary(monthlyRows) {
  const brands = new Map();

  for (const row of monthlyRows) {
    const current = brands.get(row.brand_key) ?? {
      brand_key: row.brand_key,
      brand_name: row.brand_name,
      sales: 0,
      cogs: 0,
      ad_spend: 0,
      operating_expense: 0,
      contribution_profit: 0,
      gross_profit: 0,
      months: 0,
      reviewNotes: new Set(),
    };

    current.sales += row.sales;
    current.cogs += row.cogs;
    current.ad_spend += row.ad_spend;
    current.operating_expense += row.operating_expense;
    current.contribution_profit += row.contribution_profit;
    current.gross_profit += row.gross_profit;
    current.months += 1;
    row.review_notes.split("; ").filter((note) => note !== "ok").forEach((note) => current.reviewNotes.add(note));
    brands.set(row.brand_key, current);
  }

  return [...brands.values()]
    .sort((a, b) => b.sales - a.sales)
    .map((row) => ({
      brand_key: row.brand_key,
      brand_name: row.brand_name,
      sales: row.sales,
      cogs: row.cogs,
      ad_spend: row.ad_spend,
      operating_expense: row.operating_expense,
      contribution_profit: row.contribution_profit,
      avg_gross_margin_pct: pct(row.gross_profit, row.sales),
      months: row.months,
      review_notes: row.reviewNotes.size === 0 ? "ok" : [...row.reviewNotes].join("; "),
    }));
}

async function writeOutputs({ monthlyRows, brandRowsOut, totals }) {
  await writeFile(
    path.join(outDir, "monthly_dashboard.csv"),
    toCsv(monthlyRows, [
      "month",
      "brand_key",
      "brand_name",
      "segment",
      "sales",
      "cogs",
      "ad_spend",
      "operating_expense",
      "gross_profit",
      "contribution_profit",
      "gross_margin_pct",
      "ad_rate_pct",
      "review_notes",
    ]),
  );

  await writeFile(
    path.join(outDir, "brand_summary.csv"),
    toCsv(brandRowsOut, [
      "brand_key",
      "brand_name",
      "sales",
      "cogs",
      "ad_spend",
      "operating_expense",
      "contribution_profit",
      "avg_gross_margin_pct",
      "months",
      "review_notes",
    ]),
  );

  await writeFile(path.join(outDir, "summary.md"), renderMarkdown({ monthlyRows, brandRowsOut, totals }));
  await writeFile(path.join(outDir, "report.html"), renderHtml({ monthlyRows, brandRowsOut, totals }));
}

function renderMarkdown({ monthlyRows, brandRowsOut, totals }) {
  const reviewRows = monthlyRows.filter((row) => row.review_notes !== "ok");
  return `# 管理会計 dashboard summary

このファイルは架空データから自動生成されています。

## Overall

- 売上: ${yen(totals.sales)} 円
- 原価: ${yen(totals.cogs)} 円
- 広告費: ${yen(totals.adSpend)} 円
- 運営費: ${yen(totals.operatingExpense)} 円
- 粗利: ${yen(totals.grossProfit)} 円
- 貢献利益: ${yen(totals.contributionProfit)} 円

## Brand Summary

| Brand | Sales | Contribution Profit | Review |
| --- | ---: | ---: | --- |
${brandRowsOut.map((row) => `| ${row.brand_name} | ${yen(row.sales)} | ${yen(row.contribution_profit)} | ${row.review_notes} |`).join("\n")}

## Review Notes

${reviewRows.map((row) => `- ${row.month} / ${row.brand_name}: ${row.review_notes}`).join("\n")}

## Human Check

API やスクリプトの出力をそのまま経営判断に使うのではなく、広告費率が高い月、マスタ未登録データ、例外行を人が確認する前提です。
`;
}

function renderHtml({ monthlyRows, brandRowsOut, totals }) {
  return `<!doctype html>
<html lang="ja">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Kuroko Accounting Dashboard Demo</title>
  <style>
    :root {
      color-scheme: light;
      --ink: #18202f;
      --muted: #647082;
      --line: #d9e0ea;
      --panel: #ffffff;
      --bg: #f5f7fa;
      --accent: #0f766e;
      --warn: #a15c00;
      --danger: #b42318;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: var(--bg);
      color: var(--ink);
      font-family: "Segoe UI", system-ui, -apple-system, BlinkMacSystemFont, sans-serif;
      line-height: 1.55;
    }
    main {
      width: min(1120px, calc(100vw - 32px));
      margin: 0 auto;
      padding: 32px 0 48px;
    }
    header {
      display: grid;
      gap: 8px;
      margin-bottom: 22px;
    }
    h1 {
      margin: 0;
      font-size: clamp(26px, 4vw, 42px);
      line-height: 1.12;
      letter-spacing: 0;
    }
    h2 {
      margin: 30px 0 12px;
      font-size: 20px;
      letter-spacing: 0;
    }
    p {
      margin: 0;
      color: var(--muted);
    }
    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));
      gap: 12px;
      margin: 22px 0;
    }
    .kpi {
      min-width: 0;
      background: var(--panel);
      border: 1px solid var(--line);
      border-radius: 8px;
      padding: 14px;
    }
    .label {
      color: var(--muted);
      font-size: 12px;
    }
    .value {
      margin-top: 4px;
      font-size: 24px;
      font-weight: 700;
    }
    .table-wrap {
      overflow-x: auto;
      border: 1px solid var(--line);
      border-radius: 8px;
      background: var(--panel);
    }
    table {
      width: 100%;
      border-collapse: collapse;
      min-width: 880px;
    }
    th, td {
      padding: 10px 12px;
      border-bottom: 1px solid var(--line);
      text-align: left;
      font-size: 14px;
      white-space: nowrap;
    }
    th {
      background: #edf3f7;
      color: #344255;
      font-weight: 700;
    }
    td.num {
      text-align: right;
      font-variant-numeric: tabular-nums;
    }
    tr:last-child td { border-bottom: 0; }
    .ok { color: var(--accent); font-weight: 600; }
    .warn { color: var(--warn); font-weight: 600; }
    .danger { color: var(--danger); font-weight: 600; }
    .note {
      margin-top: 16px;
      padding: 12px 14px;
      border-left: 4px solid var(--accent);
      background: #eef8f5;
      color: #244a45;
    }
    @media (max-width: 640px) {
      main { width: min(100vw - 20px, 1120px); padding-top: 22px; }
      .value { font-size: 20px; }
      th, td { padding: 9px 10px; }
    }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>Kuroko Accounting Dashboard Demo</h1>
      <p>会計 API 連携を想定した架空データから、管理会計の確認用 dashboard を生成したサンプルです。</p>
    </header>

    <section class="kpis" aria-label="summary">
      <div class="kpi"><div class="label">Sales</div><div class="value">${yen(totals.sales)}円</div></div>
      <div class="kpi"><div class="label">Gross Profit</div><div class="value">${yen(totals.grossProfit)}円</div></div>
      <div class="kpi"><div class="label">Ad Spend</div><div class="value">${yen(totals.adSpend)}円</div></div>
      <div class="kpi"><div class="label">Contribution Profit</div><div class="value">${yen(totals.contributionProfit)}円</div></div>
    </section>

    <h2>Brand Summary</h2>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>Brand</th><th>Sales</th><th>Ad Spend</th><th>Contribution Profit</th><th>Gross Margin</th><th>Review</th></tr>
        </thead>
        <tbody>
          ${brandRowsOut.map((row) => `<tr><td>${escapeHtml(row.brand_name)}</td><td class="num">${yen(row.sales)}</td><td class="num">${yen(row.ad_spend)}</td><td class="num">${yen(row.contribution_profit)}</td><td class="num">${row.avg_gross_margin_pct}%</td><td class="${noteClass(row.review_notes)}">${escapeHtml(row.review_notes)}</td></tr>`).join("\n          ")}
        </tbody>
      </table>
    </div>

    <h2>Monthly Dashboard</h2>
    <div class="table-wrap">
      <table>
        <thead>
          <tr><th>Month</th><th>Brand</th><th>Sales</th><th>COGS</th><th>Ad</th><th>Ops</th><th>Contribution</th><th>Ad Rate</th><th>Review</th></tr>
        </thead>
        <tbody>
          ${monthlyRows.map((row) => `<tr><td>${row.month}</td><td>${escapeHtml(row.brand_name)}</td><td class="num">${yen(row.sales)}</td><td class="num">${yen(row.cogs)}</td><td class="num">${yen(row.ad_spend)}</td><td class="num">${yen(row.operating_expense)}</td><td class="num">${yen(row.contribution_profit)}</td><td class="num">${row.ad_rate_pct}%</td><td class="${noteClass(row.review_notes)}">${escapeHtml(row.review_notes)}</td></tr>`).join("\n          ")}
        </tbody>
      </table>
    </div>

    <p class="note">この report は架空データから生成しています。実案件では API 権限、月額上限、確認責任者、例外時の手順を決めたうえで小さく PoC 化します。</p>
  </main>
</body>
</html>
`;
}

function noteClass(note) {
  if (note === "ok") {
    return "ok";
  }
  if (note.includes("negative") || note.includes("missing")) {
    return "danger";
  }
  return "warn";
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;");
}

async function verifyOutputs(result) {
  const monthlyCsv = await readFile(path.join(outDir, "monthly_dashboard.csv"), "utf8");
  const summary = await readFile(path.join(outDir, "summary.md"), "utf8");
  const html = await readFile(path.join(outDir, "report.html"), "utf8");

  assert.equal(result.totals.sales, 6655000);
  assert.equal(result.totals.contributionProfit, 2032000);
  assert.match(monthlyCsv, /gross_margin_pct,ad_rate_pct,review_notes/);
  assert.match(summary, /brand mapping missing/);
  assert.match(html, /Kuroko Accounting Dashboard Demo/);
  assert.ok(result.monthlyRows.some((row) => row.review_notes.includes("ad rate over 30%")));
  assert.ok(result.brandRowsOut.some((row) => row.brand_name === "Unmapped: trial"));
}

const verify = process.argv.includes("--verify");
const result = await buildDashboard();

if (verify) {
  await verifyOutputs(result);
  console.log("verify ok: generated dashboard outputs match expected sample metrics");
} else {
  console.log(`dashboard generated: ${path.relative(repoRoot, outDir)}`);
}
