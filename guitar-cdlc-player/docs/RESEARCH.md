# 技術調査メモ（Phase 0）

調査日: 2026-12-10。対象: ブラウザ（iPadOS Safari/Chrome = WebKit）だけで Rocksmith 2014 CDLC を再生・判定するための技術選定。

## 1. ワークスペースとカリンバの分離

| 項目 | 結果 |
|---|---|
| 既存リポジトリ | `naoki000/KalimbaFlow`（`index.html` カリンバ, `guitar/index.html` 既存 Guitar Flow, `README.md`, `.nojekyll`） |
| 変更禁止範囲 | 上記リポジトリ全体（ソース・UI・設定・依存・GitHub Actions・データ） |
| 本プロジェクト | KalimbaFlow 内のサブフォルダ `guitar-cdlc-player/`（ソース）。ビルド結果は `guitar/` に出力し、旧 Guitar Flow を置き換え（ユーザー指示）。ルートの `index.html`・`.nojekyll`・Pages 設定は変更しない |
| 保存データの分離 | GitHub Pages は同一ユーザーの全プロジェクトが同じオリジン（`<user>.github.io`）を共有するため、IndexedDB 名 `guitar-cdlc-player`、localStorage キー `gcp.*`、Service Worker キャッシュ名 `gcp-*`、SW スコープはプロジェクトパス配下に限定 |

## 2. CDLC（.psarc）の構造 — 実ファイルで確認済み

テストデータ: [Rocksmith2014.NET](https://github.com/iminashi/Rocksmith2014.NET)（MIT）の DLC Builder 生成テスト CDLC（PC `test_p.psarc` / Mac `test_m.psarc`、パブリックドメイン曲）。リポジトリには含めず `npm run fixtures` で取得。

```
songs/bin/generic/*.sng          (PC)   / songs/bin/macos/*.sng (Mac)   譜面（暗号化+zlib）
manifests/songs_dlc_x/*.json             アレンジメント毎のメタデータ（JSON）
manifests/songs_dlc_x/*.hsan             曲一覧（JSON）
gfxassets/album_art/album_x_{64,128,256}.dds  アルバム画像（DXT1）
audio/windows/*.wem + song_x.bnk, song_x_preview.bnk   (Mac: audio/mac/)
songs/arr/*_showlights.xml, gamexblocks/*.xblock, flatmodels/*, *.nt, appid.appid, toolkit.version
```

### PSARC
- ヘッダ 32 byte（**ビッグエンディアン**）: `PSAR`, version 1.4, `zlib`, TOC長, エントリサイズ(30), エントリ数, ブロックサイズ(65536), フラグ（4 = TOC暗号化）
- TOC: **AES-256-CFB128**（IV=0）で暗号化。エントリ = MD5(16) + zIndex(u32) + 長さ(u40) + オフセット(u40)。続いてブロック長表（ブロックサイズ 64KB → u16）
- データ: ブロック毎に zlib。表の値 0 = 非圧縮フルブロック。zlib ヘッダで始まるが非圧縮のブロックがあり得る（WEM）ため、展開失敗時は生データ扱い
- エントリ 0 = ファイル名一覧（改行区切り）
- WebCrypto は CFB 非対応 → AES-256 を TypeScript で実装（FIPS-197 / NIST SP800-38A ベクタでテスト）

### SNG
- `0x4A` + フラグ(3 = 暗号化+圧縮) + IV(16) + **AES-256-CTR** 暗号文 + 末尾 56 byte 署名
- 鍵は PC / Mac で異なる（コミュニティで公開済みの鍵。Rocksmith2014.NET / psarcjs と同一）
- 復号後: 平文長(u32 LE) + zlib。**PC・Mac ともリトルエンディアン**
- 構造: Beats, Phrases, ChordTemplates, ChordNotes, Vocals(+Symbols), PhraseIterations, PhraseExtraInfo, NLD, Actions, Events, Tones, DNAs, Sections, Levels(Anchors, AnchorExtensions, HandShapes, Arpeggios, Notes, …), Metadata（チューニング・カポ・曲長など）
- ノートマスクのビット定義は Rocksmith2014.NET `Masks.fs`（MIT）に一致させた
- **難易度**: 各 PhraseIteration は `phrases[phraseId].maxDifficulty` を持ち、Levels[d] に難易度 d のノーツが格納される（Dynamic Difficulty）。100% = 各フレーズの最大レベル。中間値は `round(max × %)` のレベルを使用し、アプリ側でノーツの間引き・生成は一切しない。
  - 検証: テスト CDLC で 100% 時のイベント数がマニフェスト `Score_MaxNotes`(7) と一致
- **カポ**: フレット値は絶対値。カポ時の開放弦（fret 0）はカポ位置で発音（Rocksmith2014.NET `Midi.fs` と同じ規則）
- コード: ノートの `chordId` → ChordTemplate のフレット/指。弦毎の奏法は `chordNotesId` → ChordNotes

### マニフェスト JSON（抜粋）
`SongName, ArtistName, AlbumName, SongYear, SongLength, ArrangementName, ArrangementProperties{pathLead,pathRhythm,pathBass,represent,bonusArr}, Tuning{string0..5}, CapoFret, CentOffset, SongAsset(→SNG名), SongBank, PreviewBankPath, AlbumArt, PersistentID, MaxPhraseDifficulty, Score_MaxNotes, SongKey`

### 本編音源の選択
`SongBank`（例 `song_x.bnk`）のバイト列に WEM ファイル名の数値 ID（u32 LE）が出現するものを本編とする。プレビュー用 bnk に出現する WEM はプレビュー。テスト CDLC で本編（813 KB, 52 s）とプレビュー（452 KB）を正しく判別。フォールバックは最大サイズの WEM。

### DDS
DXT1/DXT3/DXT5/非圧縮32bit のデコーダを TypeScript で実装し PNG 化して保存。

## 3. WEM（Wwise Vorbis）のデコード

| 候補 | 結果 |
|---|---|
| ブラウザ `decodeAudioData` | WEM 非対応。Ogg Vorbis も WebKit では確実でない |
| ww2ogg + revorb を移植 | 可能だが大規模。Vorbis デコーダも別途必要 |
| **vgmstream WebAssembly** | **採用**。公式リリース `r2168` に `vgmstream-wasm.zip`（Emscripten 版 CLI, ISC ライセンス）が同梱。Windows でのローカル Emscripten ビルドは公式ドキュメント上「問題あり」のため公式ビルドを固定バージョン＋SHA-256 検証で取得（`scripts/fetch-vgmstream.mjs`） |

- 非モジュール型の Emscripten グルー（`FS`, `callMain` がグローバル）→ クラシック Web Worker で `importScripts` し `noInitialRun` で実行
- メモリ: デコード毎に Worker を生成・終了（wasm ヒープを確実に解放）
- 実測（Node, 同一 wasm）: 42.5 s / 48 kHz ステレオの WEM を **165 ms** で 16bit WAV へ変換
- ブラウザ（Chrome）でも Worker 経由のデコード成功、オフライン（SW キャッシュ）でも成功
- 保存方針: 取り込み時は .psarc をそのまま IndexedDB に保存し、再生時に毎回デコード（WAV で保存すると 4 分曲で約 46 MB になるため）

## 4. 再生・速度変更
- `HTMLAudioElement` + `preservesPitch`（`webkitPreservesPitch`）で 25–100% の音程維持速度変更。WebKit 実装依存のため、25% 付近の音質は iPad 実機で要確認。
- 共通タイムライン: メディア要素の `currentTime` を `performance.now()` で補間・スルー補正した単一クロック（`SongPlayer.time()`）を描画・判定・メトロノーム全てが参照。独立タイマーは使わない。

## 5. 音声入力・音程検出
- `getUserMedia` で echoCancellation / noiseSuppression / autoGainControl をモード毎に設定し、`getSettings()` の実適用値を表示
- 解析は **AudioWorklet（オーディオスレッド）** で実行し、描画の負荷に影響されない
  - MPM（McLeod, FFT による自己相関）2048 点（ベースは 4096）、ホップ 512
  - 8192 点スペクトル（ハン窓）を 2 ホップ毎に送信（倍音解析・コード判定・混入抑制用）
- pitchy 等の外部ライブラリは不要と判断（MPM は自前実装 100 行程度、テストで E2–A5 を ±8 cent 以内で検出）
- Safari 17+ の `navigator.audioSession.type = 'play-and-record'` を設定（同時再生・録音のため）

## 6. 生音（内蔵マイク）判定と楽曲混入対策（追加要件）
段階的に検討した手法と採否:

| 手法 | 採否 | 理由 |
|---|---|---|
| ブラウザ標準 echoCancellation | モード毎に ON/OFF 可（既定 OFF） | iOS の音声処理は持続音を抑圧する傾向があり音楽向きでない可能性 → 実機比較が必要 |
| 参照信号による適応フィルタ（NLMS） | **不採用** | 速度変更（ピッチ維持タイムストレッチ）で再生信号がデコード PCM とサンプル単位で一致しない。ブラウザ側の出力処理も不透明 |
| **参照信号スペクトル減算** | **採用** | デコード済み PCM から再生位置のスペクトルを計算し、キャリブレーションで測った遅延・結合ゲインでマイク入力から減算。振幅スペクトル領域なのでタイムストレッチ下でも成立 |
| 立ち上がり（オンセット）検出 | 採用 | エネルギー上昇・音程変化オンセット。レガート（H/P/スライド/タップ）は免除 |
| 再生音とマイクの時間差補正 | 採用 | キャリブレーションでレベル包絡の相互相関から遅延を推定 |
| 期待音程の利用 | 採用 | CDLC の期待音のみを評価（調波 2/3 本以上の実ピーク必須、低オクターブ検査） |

合成信号テスト: 楽曲混入のみ（演奏なし）で抑制なし → 誤 HIT 多数、抑制あり → **誤 HIT 0**。混入下で正しく演奏 → 6 音中 5 音以上 HIT。

## 7. 描画
- TAB / コードダイアグラム: Canvas 2D
- Highway: Three.js（WebGL、メッシュ/スプライトをプールして毎フレームの生成を回避）
- alphaTab は不採用（Rocksmith のタイムベース譜面の時間同期表示・奏法表示を自前で制御するため。依存も大きい）

## 8. 保存・オフライン
- IndexedDB（Blob 保存可）: files（.psarc）/ songs（メタ・PNG アート・ベスト）/ history
- `navigator.storage.persist()` を設定画面から要求。**iPadOS はホーム画面 PWA 以外のサイトデータを一定期間未使用で削除し得る（ITP）ため永続を前提にしない**。設定・履歴は JSON バックアップ可能（CDLC 本体は含めない）
- Service Worker: ビルド時に全アセット（wasm 含む）の precache リストを生成。キャッシュ名にビルドハッシュを付与し、更新時は `gcp-*` の旧キャッシュのみ削除。IndexedDB のユーザーデータは更新で消えない

## 9. ライセンス確認
| 依存 | ライセンス | 用途 |
|---|---|---|
| vgmstream（wasm 公式ビルド） | ISC | WEM デコード（実行時、同梱配布） |
| three.js | MIT | Highway |
| fflate | MIT | zlib 展開 |
| Rocksmith2014.NET | MIT | 形式仕様の参照、テストデータ（取得のみ、非同梱） |
| psarcjs | MIT | 形式仕様の参照のみ（コード流用なし。Node 依存のため不採用） |
| RocksmithToTab | BSD-2-Clause | 参照のみ（PC ネイティブ/C++。難易度レベルの扱いの考え方を確認。コード流用なし） |
| pitchy | 0BSD | 不採用（自前 MPM） |
| alphaTab | MPL-2.0 | 不採用 |
