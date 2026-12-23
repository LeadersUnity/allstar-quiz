# live-quiz

会場の前方スクリーンに選択式の問題を映し、参加者が手元のブラウザから解答するクイズアプリ。

| URL       | 使う人   | 内容                                                       |
| --------- | -------- | ---------------------------------------------------------- |
| `/`       | 参加者   | ニックネームで参加し、選択肢をタップして解答する（画像は表示しない） |
| `/screen` | スクリーン | 問題・残り時間・回答数・回答分布・正解・ランキングを表示 |
| `/admin`  | 司会     | 出題 → 締め切り → 正解発表 → ランキング表示 を操作する     |

得点は正解数で、同点の場合は正解した問題の解答時間（出題から解答までをサーバーで計測）の合計が短い方が上位。
問題ごとの制限時間が過ぎると自動で締め切る。

## 使い方

Node.js 24 以上が必要（TypeScript をそのまま実行する）。実行時の依存はスクリーンの QR コードを描く `qrcode-generator` のみ。

```bash
npm install
```

```bash
cp questions.example.json questions.json
```

```bash
ADMIN_TOKEN=$(openssl rand -hex 16) npm start
```

| 環境変数         | 既定値            | 内容                                   |
| ---------------- | ----------------- | -------------------------------------- |
| `ADMIN_TOKEN`    | （必須）          | `/admin` のログインに使うトークン      |
| `PORT`           | `3000`            |                                        |
| `QUESTIONS_FILE` | `questions.json`  | 問題ファイル                           |
| `DATA_FILE`      | `data/state.json` | 参加者と解答のスナップショット         |

問題ファイルの形式:

```json
[
  { "text": "Perl の作者は？", "choices": ["Larry Wall", "Guido van Rossum"], "answer": 0, "timeLimitSec": 20 },
  { "text": "登場が早い順に並び替えると？", "choices": ["Ruby", "C", "Perl"], "answer": [1, 2, 0], "timeLimitSec": 30 },
  {
    "text": "この動物は？",
    "image": "images/question.jpg",
    "choices": ["ラクダ", { "image": "images/b.png" }, { "text": "ヤギ", "image": "images/c.png" }],
    "answer": 0,
    "timeLimitSec": 20
  }
]
```

- `answer` は 0 始まりの選択肢番号。すべての選択肢番号を正しい順に並べた配列にすると並び替え問題になる。参加者は選択肢を順にタップして送信し、すべての順番が合っていれば正解。
- `image` は問題ファイルから見た画像のパス。問題にも選択肢にも付けられ、選択肢は `text` を省いて画像だけにできる。画像はスクリーンにだけ表示し、参加者の画面には記号（A, B, …）と `text` だけを出す。
- 画像は JPEG / PNG / GIF / WebP / SVG。出題してから読み込むので、1 枚あたり数百 KB までに縮小しておく。

`questions.json` と `images/` は答えを含むので Git に入れない（`.gitignore` 済み）。画像の URL は内容のハッシュなので、ファイル名から答えは漏れない。

## 負荷への配慮

単一プロセスがすべての状態をメモリに持ち、DB へのアクセスは解答の受付経路に一切ない。

- **プッシュは Server-Sent Events**：参加者はポーリングしない。状態が変わったときだけ、1 回だけシリアライズした同じメッセージを全員に書き込む。WebSocket より単純で、ALB をそのまま通り、ブラウザが自動で再接続する。
- **解答は小さな POST 1 回**：メモリ上の Map への書き込みと集計の加算だけ（O(1)）。経過時間はサーバー時刻で計るので、端末の時計に左右されない。
- **回答数の通知はまとめて送る**：参加や解答のたびに全員へ送らず、0.5 秒に 1 回、スクリーンと司会画面にだけ送る。
- **個人の結果は SSE で配る**：正解発表の瞬間に全員が結果を取りに来ないよう、各参加者の接続に本人の得点・順位を書き込む。
- **再接続の分散**：再接続の待ち時間を接続ごとに 1〜3 秒でばらつかせ、再起動直後に一斉に戻ってこないようにする。
- **スナップショット**：変更があっても書き込みは 1 秒に 1 回まで。一時ファイルに書いて rename するので壊れない。SIGTERM 時にも保存する。
- **静的ファイル**：起動時にメモリへ読み込み、ETag で 304 を返す。

### 計測（`npm run loadtest`、Apple Silicon の手元で負荷生成とサーバーを同居させて計測）

| 参加者 | 出題が全員に届く (p99) | 全員同時に解答 (p99) | 失敗 | 結果が全員に届く (p99) | サーバーの RSS |
| -----: | ---------------------: | -------------------: | ---: | ---------------------: | -------------: |
|    300 |                   9 ms |                57 ms |    0 |                  11 ms |         121 MB |
|  1,000 |                  18 ms |               236 ms |    0 |                  32 ms |         178 MB |

```bash
ADMIN_TOKEN=... BASE_URL=http://localhost:3000 PLAYERS=300 npm run loadtest
```

負荷テストは最初にクイズをリセットするので、本番中の環境には向けないこと。

## AWS へのデプロイ

状態をメモリに持つため、**タスク（インスタンス）は必ず 1 つ**にする。100〜1,000 人規模なら 1 プロセスで足りる。

[infra/](infra) の AWS CDK（TypeScript）で次の構成を作る。

- ECS on Fargate（ARM64、0.25 vCPU / 0.5 GB）のタスク 1 つと ALB。デプロイ時に新旧 2 タスクが並ばないよう、最小ヘルス率 0% / 最大率 100%。
- VPC はパブリックサブネットだけで、NAT ゲートウェイは作らない。タスクには ALB からしか届かない。
- `/app/data` に EFS をマウントし、タスクが置き換わってもスコアを残す。
- `ADMIN_TOKEN` は Secrets Manager で自動生成する。
- コンテナイメージは `cdk deploy` のときにビルドして ECR に置く（`questions.json` と `images/` を含むので公開しない）。
- HTTPS で配信する。ドメインを渡すと ACM 証明書と Route 53 のレコードを ALB に付ける。渡さなければ ALB の前に CloudFront を置いて `*.cloudfront.net` で配信し、ALB には CloudFront からしか届かないようにする（キャッシュはしない）。
- ALB のヘルスチェックは `GET /healthz`。SSE は 15 秒ごとにハートビートを送るので、ALB のアイドルタイムアウト（60 秒）にも CloudFront の応答待ち（30 秒）にも掛からない。Node の keep-alive は ALB より長い 65 秒。

デプロイには AWS の認証情報と、イメージをビルドする Docker が要る。`questions.json` をリポジトリ直下に置いてから実行する。

```bash
cd infra && npm install
```

アカウントとリージョンごとに一度だけ:

```bash
npx cdk bootstrap
```

ドメインなしで CloudFront から配信する場合:

```bash
npx cdk deploy
```

Route 53 で管理しているドメインで配信する場合:

```bash
npx cdk deploy -c domainName=quiz.example.com -c hostedZone=example.com
```

出力の `Url` が参加者向けの URL。`AdminTokenCommand` の値を実行すると司会のトークンが表示される。

問題を差し替えるときは `questions.json` と `images/` を編集してもう一度 `cdk deploy` する。デプロイ中はタスクが一度止まるので、本番中には行わないこと。

イベントが終わったら `npx cdk destroy` ですべて消す。EFS のスナップショットも消えるので、残したい結果は先に控えておく。

## 開発

```bash
npm install
```

```bash
npm test
```

```bash
npm run typecheck
```

インフラのテストと型チェックは `infra/` で実行する:

```bash
cd infra && npm test && npm run typecheck
```
