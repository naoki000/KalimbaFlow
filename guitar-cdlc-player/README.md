# Guitar CDLC Player

ユーザー自身が正当に入手した Rocksmith 2014 の CDLC（`.psarc`）を **ブラウザだけ** で取り込み、再生・譜面表示（Highway / TAB / Hybrid）・演奏判定を行う練習用 Web アプリです。iPad + NUX MG-300（または iPad 内蔵マイクのみ）での利用を想定しています。

- サーバー不要・有料サービス不使用。CDLC・音源・マイク音声は**端末外に送信しません**
- ゲーム本体・公式素材・楽曲は含みません。Ubisoft とは無関係です
- English summary: a browser-only (PWA) practice player for your own Rocksmith 2014 CDLC files with real-time pitch judging via a USB interface or the built-in microphone.

> 既存のカリンバアプリ（KalimbaFlow）とは完全に独立したプロジェクトです。ファイル・設定・保存データを共有しません。

## 機能
- CDLC 直接取り込み（複数・進捗・重複検出・破損検出）、PC 版・Mac 版
- 曲名・アーティスト・アルバム・アルバム画像・長さ・チューニング・カポ・Lead/Rhythm/Bass
- 本編音源（Wwise WEM）をブラウザ内でデコード（vgmstream WebAssembly）
- 表示: Hybrid（既定）/ 3D Highway / TAB、コードダイアグラム（CDLC のフォームそのまま）
- 練習: 25–100% 音程維持速度変更、A-B リピート、セクション練習、カウントイン、メトロノーム、難易度（CDLC の Dynamic Difficulty レベル、既定 100%）、自動一時停止練習
- 判定: HIT / EARLY / LATE / MISS / 判定不能、コード判定（実験的）、結果画面（セクション別・苦手コード/フレット・履歴・自己ベスト）
- 入力モード: USB（MG-300 等）/ Acoustic（内蔵マイク）/ Unplugged（アンプなしエレキ、内蔵マイク）/ 判定なし。モード毎の設定とキャリブレーション
- チューナー（CDLC 固有チューニング・カポ・セントオフセット対応）
- PWA・オフライン、日本語/英語

## 使い方
1. ホーム画面に追加（Safari: 共有 → ホーム画面に追加）して横画面で起動
2. 「CDLC を取り込む」→ ファイルアプリで `.psarc` を選択
3. 🎤 入力 → 入力モードを選び「キャリブレーション」（初回・モード変更時）
4. 曲をタップ → パートの「チューナー」で調弦 → 「演奏」
5. 演奏画面: ▶ 再生（カウントイン）、⏮ 最初から、シークバー、速度、A/B、セクション、⚙ 詳細設定

### MG-300 の推奨設定
- 音作りは MG-300 側で行います（アプリにアンプシミュレーターはありません）
- 自分の音は MG-300 のヘッドホン出力（直接モニター）で聴いてください。アプリの「ブラウザでのモニター再生」は既定 OFF（二重再生・ハウリング防止）

### 内蔵マイク（生音）で使う場合
- スピーカーから流れる楽曲がマイクに入るため、アプリは再生中の楽曲を参照信号としてスペクトル減算します。キャリブレーション手順 4 で混入量と遅延を測定してください
- 混入が大きいと判定された場合はヘッドホンを使用してください（判定が不安定な区間は MISS ではなく「判定不能」になります）

## 制約事項
- **同じ音程を別の弦・フレットで弾いた場合は区別できません**（音だけからは弦を特定できないため）
- コード判定は実験的機能です。倍音の重なりにより構成音の取り違えが起こり得ます
- ピンチハーモニクスは判定対象外（「判定不能」として集計、MISS とは区別）
- 速度変更はブラウザの `preservesPitch` を使用します。極端に遅い速度では音質が劣化する場合があります
- データはブラウザ（IndexedDB）に保存されます。iPadOS は容量不足時や長期間未使用時にサイトデータを削除することがあります。設定画面で永続化を要求し、設定・履歴は定期的にバックアップしてください（CDLC ファイル自体はバックアップに含まれません）
- 同じ `github.io` ドメインの他アプリとはオリジンを共有するため、保存名は `guitar-cdlc-player` / `gcp.*` で分離しています
- 検証状況と未実装項目は [docs/PROGRESS.md](docs/PROGRESS.md) を参照してください（iPad 実機検証は未実施）

## 開発・ビルド
必要: Node.js 22+

```bash
npm ci
npm run setup      # vgmstream wasm（固定リリース r2168、SHA-256 検証）取得 + アイコン生成
npm run fixtures   # （任意）実形式テストデータを取得（コミットしない）
npm run dev        # 開発サーバー（--host: 同一 LAN の iPad から確認可。マイクは HTTPS が必要）
npm test           # 単体テスト（fixtures が無い場合は該当テストをスキップ）
npm run build      # 型チェック + 本番ビルド（出力先はリポジトリの ../guitar/、sw.js 自動生成）
npm run preview
```

iPad 実機での開発確認は HTTPS が必要です（`getUserMedia`）。GitHub Pages へのデプロイ、または HTTPS トンネルを使用してください。

### デプロイ（GitHub Pages）
KalimbaFlow リポジトリの既存の Pages 設定（main ブランチのルートを配信）をそのまま使います。`npm run build` で `../guitar/` にビルドし、`guitar/` をコミットして push すると https://naoki000.github.io/KalimbaFlow/guitar/ に反映されます。Pages 設定やワークフローの変更は不要です。

## 構成
```
src/
  audio/     入力・AudioWorklet 解析（MPM/FFT）・混入参照・キャリブレーション・チューニング計算
  cdlc/      PSARC / SNG / DDS / マニフェスト解析、AES
  engine/    期待音程・判定・スコア
  player/    楽曲再生（共通タイムライン）・メトロノーム
  renderer/  Highway(Three.js)・TAB・コードダイアグラム
  library/   取り込み・楽曲管理・バックアップ
  storage/   IndexedDB
  workers/   WEM デコード呼び出し・Service Worker テンプレート
  ui/        各画面
  settings/  設定（入力モード別プロファイル）
  i18n/      日本語・英語
  types/     共通型
public/      アイコン・マニフェスト・wasm（vgmstream はセットアップで取得）
tests/       Vitest
docs/        RESEARCH.md（技術調査）, PROGRESS.md（進捗・検証）
```

## ライセンス
MIT（[LICENSE](LICENSE)）。同梱する vgmstream の WebAssembly ビルドは ISC ライセンス（© vgmstream contributors）。three.js・fflate は MIT。
