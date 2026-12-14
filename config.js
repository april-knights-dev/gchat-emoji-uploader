// ここに Google Cloud で発行した「OAuth クライアント ID」を入れると、
// 使う人全員が入力なしで使えるようになります。（空のままなら画面で入力できます）
window.EMOJI_APP_CONFIG = {
  clientId: "309441524052-fn7ab47stdlh70ir0uk1jdnfp4obrqaa.apps.googleusercontent.com",
  // 登録したときにお知らせを送るスペースの ID（スペースの URL の /room/ のあとの文字）。空なら送りません。
  notifySpace: "AAQANMkpO2s",
  // 管理者（すべての絵文字を削除できる人）。メールアドレスそのものは公開しないよう、
  // SHA-256 で変換した値を書く（変換のしかたは README を参照）。
  adminHashes: [
    "69bff51746b4cf0f58dd0ee02630b44a3da8fec0ded8dc7d5de71a1cd22e4c9d",
    "605ef3f3fcb982345779371034c7a98b64e5f9a11920862dc97c002863cc3723",
  ],
};
