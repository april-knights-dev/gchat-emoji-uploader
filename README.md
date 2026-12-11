# Google Chat 絵文字まとめて追加

Google Chat のカスタム絵文字を、画像をまとめてドラッグ＆ドロップするだけで一括登録できる Web アプリです。

## できること

- 画像を何枚でもまとめて追加（PNG / JPG / GIF）
- ファイル名から絵文字の名前を自動で入力（あとから修正できます）
- PNG / JPG / GIF は自動で正方形・256KB 未満に調整（動く GIF は動きを残したまま）
- 1 件ずつ結果を表示。失敗した分だけやり直せます
- 登録が終わると、決めておいたスペースに「追加されました」とお知らせを投稿（`config.js` の `notifySpace`。投稿する人はそのスペースのメンバーである必要があります）

画像はブラウザから Google に直接送られ、ほかのサーバーには保存されません。

## 使うための条件

- Google Workspace のアカウントであること
- 管理者が「カスタム絵文字」を許可していること

## はじめの設定（最初の 1 回だけ・管理者向け）

1. [Google Cloud コンソール](https://console.cloud.google.com/) でプロジェクトを用意する
2. 「Google Chat API」を有効にし、「構成」でアプリ名・アイコン・説明を入れて保存する
3. 「OAuth 同意画面」を **内部** 向けで設定する
4. 「認証情報」→「OAuth クライアント ID」を作る
   - 種類：**ウェブ アプリケーション**
   - 承認済みの JavaScript 生成元：このアプリを置く URL（例 `https://＜組織名＞.github.io`）
5. 発行されたクライアント ID を `config.js` の `clientId` に書く（書かない場合は、画面で各自が貼り付けます）

## 公開のしかた（GitHub Pages）

リポジトリの Settings → Pages → Branch を `main` にして保存すると、数分で URL が発行されます。

## 絵文字のきまり（Google 側の制限）

- 名前：半角の小文字・数字・ハイフン・アンダーバーのみ（組織内で重複不可）
- 画像：正方形、64〜500px、256KB 未満

## 使っている部品

- [omggif](https://github.com/deanm/omggif)（MIT）… GIF の読み込み
- [gifenc](https://github.com/mattdesl/gifenc)（MIT）… GIF の書き出し
