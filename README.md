# Kuroko Accounting Dashboard Demo

[![verify](https://github.com/yjin2024-tech/kuroko-accounting-dashboard/actions/workflows/verify.yml/badge.svg)](https://github.com/yjin2024-tech/kuroko-accounting-dashboard/actions/workflows/verify.yml)

会計 API 連携を想定した、架空データの管理会計ダッシュボード demo です。

この repo は、実際の freee API キーや顧客データを使わずに、会計データを取り込み、ブランド別・月別の確認用 dashboard を生成する流れを示します。

![架空データから生成した管理会計 dashboard レポート（examples/out/report.html）](docs/report-screenshot.png)

上の画像は `npm run demo` が生成する `examples/out/report.html` の出力例です。広告費率が高い月やマスタ未登録データは review 列で色分けされ、人が確認しやすい形になっています。

## 何をする demo か

```text
架空の会計データ CSV
  -> 勘定科目・ブランド・広告費を集計
  -> 月別 dashboard CSV
  -> ブランド別 summary CSV
  -> 確認用 Markdown / HTML レポート
```

対象にしているのは、会計ソフトやスプレッドシートから出したデータを、人が毎月確認しやすい形に整える小さな自動化です。

## 実行方法

```bash
npm run demo
```

出力先:

```text
examples/out/monthly_dashboard.csv
examples/out/brand_summary.csv
examples/out/summary.md
examples/out/report.html
```

検証:

```bash
npm run verify
```

## 入力データ

```text
examples/input/transactions.csv
examples/input/brand_mapping.csv
examples/input/ad_spend.csv
```

すべて架空データです。実在の会社、取引、顧客、API レスポンスではありません。

## 見てほしいポイント

- CSV で受け取った会計データを月別・ブランド別に集計する。
- 売上、原価、広告費、運営費、粗利、貢献利益を確認できる。
- 広告費率が高い月や、ブランドマスタ未登録のデータを review notes に出す。
- 最後は人が確認する前提で、CSV と HTML レポートを生成する。

## 実案件での進め方

実案件では、最初から大きな dashboard を作らず、まず 1 つの確認業務に絞ります。

1. どの会計ソフト / Sheets / CSV からデータを出すか確認する。
2. 毎月だれが、どの項目を、何分かけて確認しているか聞く。
3. 必要な出力を 1 つに絞る。
4. API 連携が必要な場合は、月額上限と権限範囲を決める。
5. 小さな PoC と操作メモを納品する。

## 範囲外

- 税務判断、会計判断、監査判断。
- 本番 freee API 認証の実装。
- 顧客の実データ処理。
- 完全自動の経営判断。

この demo は、業務データを安全な架空サンプルに置き換えたうえで、自動化の進め方と出力イメージを共有するためのものです。

## License

MIT License. 詳細は [LICENSE](LICENSE) を参照してください。
