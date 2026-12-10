# Kalimba Flow

実物のカリンバをマイクで認識する、17キー C調の単音練習用 MIDI 音ゲーです。外部ライブラリやサーバー処理は不要です。

## iPhone / iPad

1. GitHubでリポジトリを作成し、index.htmlをルートにアップロードします。
2. リポジトリの Settings > Pages で Deploy from a branch を選択し、main / (root) を指定します。
3. Pagesの公開HTTPS URLをSafariで開き、マイクを許可します。

公開するのはゲーム本体だけにし、著作権のあるMIDIをリポジトリへ追加する必要はありません。MIDIはSafari内で読み込みます。

## PCで試す

このフォルダで `python -m http.server 8000` を実行し、同じPCのブラウザで http://localhost:8000 を開きます。

## 注意

- マイクを使うには通常HTTPSまたはlocalhostが必要です。ChatGPT内のファイルプレビューやiOSのファイル表示ではマイクが使えない場合があります。
- 標準MIDI形式0/1（PPQ）対応。和音は最高音に簡略化します。音域補正は原曲の音を変更します。
- マイク音声は端末内で処理され、送信・保存されません。実物のカリンバでの精度は未検証です。
- デモ、MIDI読み込み、合成波による音程検出、練習モードの採点、調律表示をChromiumで確認済みです。

## ギター版（Guitar CDLC Player）

[ギター版](https://naoki000.github.io/KalimbaFlow/guitar/)（`guitar/`）は、自分で用意した Rocksmith 2014 の CDLC（`.psarc`）をブラウザだけで取り込んで、再生・譜面表示（Highway / TAB / Hybrid）・演奏判定ができる練習アプリです。NUX MG-300（USB）または iPad 内蔵マイクで判定します。CDLC や音声は端末外に送信しません。

- ソースは `guitar-cdlc-player/`、ビルド済みの公開ファイルは `guitar/` です（`guitar-cdlc-player` で `npm ci && npm run setup && npm run build` を実行すると `guitar/` が生成されます）
- 使い方・制約事項は [guitar-cdlc-player/README.md](guitar-cdlc-player/README.md)、進捗と検証結果は [guitar-cdlc-player/docs/PROGRESS.md](guitar-cdlc-player/docs/PROGRESS.md) を参照してください
- カリンバとは保存データ（IndexedDB `guitar-cdlc-player`・localStorage `gcp.*`）もキャッシュも分けています
- iPad 実機での動作は未検証です

## カリンバのお手本音

モードで「お手本：自動演奏」を選ぶと、取り込んだメロディーをカリンバ風の合成音で再生します。練習・音ゲーモードでも「練習中もカリンバ音を鳴らす」を有効にできます。マイク採点を同時に使う場合は、ガイド音を誤認識しないようイヤホンを推奨します。お手本音量も調整できます。

## 今のカリンバの音程を登録

「音程登録」タブで未登録の音から連続登録を開始し、表示された鍵盤を1音ずつ弾いてください。17音の登録が完了すると「今のカリンバの音」を採点基準に選べます。ガイド音にも登録した周波数が反映されます。標準調律のチューナーは従来どおり使用できます。基準音A4、感度、調律チェック、登録周波数、採点基準はブラウザのlocalStorageに保存されます。ブラウザや端末を変えたりサイトデータを削除したりすると引き継がれません。音程差が極端に小さい鍵盤は登録できません。単音認識のみです。実機のマイク精度は未検証です。
