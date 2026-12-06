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

## Guitar Flow

[ギター版](https://naoki000.github.io/KalimbaFlow/guitar/) (`guitar/index.html`)：標準調弦6弦・22フレット対応の単音MIDI練習ゲーム。弦とフレット番号を表示し、運指ポジションを選択できます。6弦チューナー付き。マイクは音程を判定し、同じ音を別の弦で弾いても正解です。和音の同時認識は未対応。エレキはクリーントーン推奨。JavaScriptの構文と開放弦6音の合成波による音程検出を確認済み。実機・ブラウザでの全体動作は未検証です。
