"use strict";

const CFG = window.EMOJI_APP_CONFIG || {};
const NOTIFY_SPACE = (CFG.notifySpace || "").trim(); // 通知先のスペース（空なら通知しない）
const SCOPE = "https://www.googleapis.com/auth/chat.customemojis" + (NOTIFY_SPACE ? " https://www.googleapis.com/auth/chat.messages.create" : "");
// 「使用状況を調べる」を押したときだけ追加でお願いする権限（参加しているスペースとメッセージの読み取り）
const SCOPE_USAGE = " https://www.googleapis.com/auth/chat.spaces.readonly https://www.googleapis.com/auth/chat.messages.readonly";
// 何度も許可を求めないよう、必要な権限は最初のログインでまとめてお願いする
// （メールアドレスは、管理者かどうかの判定と、2 回目以降のログインを省くために使う）
const SCOPE_ALL = SCOPE + SCOPE_USAGE + " https://www.googleapis.com/auth/userinfo.email";
const SESSION_KEY = "gchat-emoji-session"; // ログイン状態（このブラウザの中だけに保存）
const ADMIN_HASHES = (CFG.adminHashes || []).map((h) => String(h).toLowerCase());
const API = "https://chat.googleapis.com/v1/customEmojis";
// Google Chat の上限は 256KB 未満。送るときに文字へ変換すると約 1.33 倍にふくらむため、
// それでも 256KB を超えないよう、余裕をもって 190KB 未満に抑える。
const MAX_BYTES = 190 * 1024;
const MIN_PX = 64;
const MAX_PX = 500;
const TARGET_PX = 256; // 自動調整するときの大きさ
const NAME_RE = /^[a-z0-9]+([-_][a-z0-9]+)*$/;
const EXT = { "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif" };
const STORAGE_KEY = "gchat-emoji-client-id";

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let items = []; // {id, filename, name, blob, url, state, message}
let nextId = 1;
let token = null;
let tokenExpiry = 0;
let tokenClient = null;
let busy = false;
let usageGranted = false; // 使用状況を調べる権限をもらえたか
let userEmail = ""; // ログインした人のメールアドレス
let isAdmin = false; // 管理者として登録されている人か

/* ---------- クライアント ID ---------- */

function getClientId() {
  const fixed = (window.EMOJI_APP_CONFIG && window.EMOJI_APP_CONFIG.clientId) || "";
  return fixed.trim() || (localStorage.getItem(STORAGE_KEY) || "").trim();
}

function refreshSetup() {
  const fixed = !!(window.EMOJI_APP_CONFIG && window.EMOJI_APP_CONFIG.clientId);
  const has = !!getClientId();
  $("step-setup").hidden = has;
  $("change-client-id").hidden = fixed || !has;
  $("login").disabled = !has;
}

/* ---------- ログイン ---------- */

async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// 管理者かどうかを確かめる（config.js には、メールアドレスそのものではなく変換した値を置いている）
async function refreshAdmin() {
  try {
    isAdmin = !!userEmail && ADMIN_HASHES.includes(await sha256(userEmail.trim().toLowerCase()));
  } catch (_) {
    isAdmin = false;
  }
}

function saveSession() {
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify({ token, tokenExpiry, usageGranted, email: userEmail }));
  } catch (_) { /* 保存できなくても続ける */ }
}

function clearSession() {
  token = null;
  tokenExpiry = 0;
  usageGranted = false;
  userEmail = "";
  isAdmin = false;
  try { localStorage.removeItem(SESSION_KEY); } catch (_) { /* 何もしない */ }
}

// ページを開き直しても、有効期限（約 1 時間）のあいだはログインしたままにする
async function restoreSession() {
  let s = null;
  try { s = JSON.parse(localStorage.getItem(SESSION_KEY) || "null"); } catch (_) { /* こわれていたら無視 */ }
  if (!s) return;
  userEmail = s.email || "";
  if (s.token && Date.now() < s.tokenExpiry) {
    token = s.token;
    tokenExpiry = s.tokenExpiry;
    usageGranted = !!s.usageGranted;
  }
  await refreshAdmin();
  loginChanged();
}

// ログインの状態が変わったら、画面の表示をそろえる
function loginChanged() {
  if (token && Date.now() < tokenExpiry) {
    setLoginStatus("✓ ログイン済み" + (userEmail ? `（${userEmail}）` : ""), true);
    $("login").textContent = "ログインし直す";
    $("login").classList.remove("primary");
  } else if (userEmail) {
    setLoginStatus("前回のログインを覚えています。そのまま操作を始められます。", false);
  } else {
    setLoginStatus("まだログインしていません", false);
    $("login").textContent = "Google でログイン";
    $("login").classList.add("primary");
  }
  if (typeof window.onEmojiLogin === "function") window.onEmojiLogin();
}

// forceConsent: 許可の画面をもう一度出す（権限が足りなかったとき用）
function requestToken(forceConsent) {
  return new Promise((resolve, reject) => {
    if (!window.google || !google.accounts || !google.accounts.oauth2) {
      reject(new Error("Google のログイン部品を読み込めませんでした。ページを再読み込みしてください。"));
      return;
    }
    const config = {
      client_id: getClientId(),
      scope: SCOPE_ALL,
      callback: async (res) => {
        if (res.error) {
          reject(new Error("ログインできませんでした（" + res.error + "）"));
          return;
        }
        token = res.access_token;
        usageGranted = google.accounts.oauth2.hasGrantedAllScopes(res, ...SCOPE_USAGE.trim().split(" "));
        tokenExpiry = Date.now() + (Number(res.expires_in) || 3600) * 1000 - 60000;
        try {
          const info = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", { headers: { Authorization: "Bearer " + token } });
          if (info.ok) userEmail = (await info.json()).email || userEmail;
        } catch (_) { /* メールアドレスが分からなくても、登録などは続けられる */ }
        await refreshAdmin();
        saveSession();
        loginChanged();
        resolve(token);
      },
      error_callback: (err) => {
        reject(new Error(err && err.type === "popup_closed" ? "ログイン画面が閉じられました。" : "ログインできませんでした。ポップアップがブロックされていないかご確認ください。"));
      },
    };
    if (forceConsent) {
      config.prompt = "consent";
    } else if (userEmail) {
      // 2 回目以降は、アカウント選びや許可の画面を出さずに自動で通す
      config.prompt = "";
      config.login_hint = userEmail;
    }
    tokenClient = google.accounts.oauth2.initTokenClient(config);
    tokenClient.requestAccessToken();
  });
}

async function ensureToken() {
  if (token && Date.now() < tokenExpiry) return token;
  return requestToken();
}

function setLoginStatus(text, ok) {
  const el = $("login-status");
  el.textContent = text;
  el.className = ok ? "status ok" : "muted";
}

/* ---------- 画像の読み込みと調整 ---------- */

function suggestName(filename) {
  return filename
    .replace(/\.[^.]+$/, "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s.]+/g, "_")
    .replace(/[^a-z0-9_-]/g, "")
    .replace(/[-_]{2,}/g, "_")
    .replace(/^[-_]+|[-_]+$/g, "");
}

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("画像として読み込めませんでした"));
    };
    img.src = url;
  });
}

function drawSquare(img, side) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = side;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  const scale = side / Math.max(img.naturalWidth, img.naturalHeight);
  const w = img.naturalWidth * scale;
  const h = img.naturalHeight * scale;
  ctx.drawImage(img, (side - w) / 2, (side - h) / 2, w, h);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
}

/* ---------- GIF（動く画像）の調整 ---------- */

// GIF を読み、指定の大きさ（正方形）に整えたコマの一覧を作る
function readGifFrames(reader, side) {
  const W = reader.width;
  const H = reader.height;
  const n = reader.numFrames();
  const pixels = new Uint8ClampedArray(W * H * 4);
  const src = document.createElement("canvas");
  src.width = W;
  src.height = H;
  const sctx = src.getContext("2d");
  const dst = document.createElement("canvas");
  dst.width = dst.height = side;
  const dctx = dst.getContext("2d", { willReadFrequently: true });
  dctx.imageSmoothingQuality = "high";
  const scale = side / Math.max(W, H);
  const dw = Math.max(1, Math.round(W * scale));
  const dh = Math.max(1, Math.round(H * scale));
  const dx = Math.round((side - dw) / 2);
  const dy = Math.round((side - dh) / 2);

  const frames = [];
  let prev = null; // 前のコマの情報
  let saved = null; // 「前の状態に戻す」用の控え
  for (let i = 0; i < n; i++) {
    const info = reader.frameInfo(i);
    if (prev) {
      if (prev.disposal === 2) {
        for (let y = prev.y; y < prev.y + prev.height; y++) pixels.fill(0, (y * W + prev.x) * 4, (y * W + prev.x + prev.width) * 4);
      } else if (prev.disposal === 3 && saved) {
        pixels.set(saved);
      }
    }
    saved = info.disposal === 3 ? pixels.slice() : null;
    reader.decodeAndBlitFrameRGBA(i, pixels);
    prev = info;
    sctx.putImageData(new ImageData(pixels, W, H), 0, 0);
    dctx.clearRect(0, 0, side, side);
    dctx.drawImage(src, dx, dy, dw, dh);
    frames.push({ data: dctx.getImageData(0, 0, side, side).data, delay: info.delay < 2 ? 100 : info.delay * 10 });
  }
  return frames;
}

// コマの一覧から GIF を書き出す。count: 残すコマ数 / colors: 色数
function encodeGif(enc, all, side, count, colors) {
  const { GIFEncoder, quantize, applyPalette } = enc;
  // 全体からまんべんなく count コマを選ぶ（飛ばしたコマの待ち時間は、残すコマに足す）
  const frames = [];
  for (let i = 0; i < count; i++) {
    const from = Math.floor((i * all.length) / count);
    const to = Math.floor(((i + 1) * all.length) / count);
    let delay = 0;
    for (let j = from; j < to; j++) delay += all[j].delay;
    frames.push({ data: all[from].data, delay });
  }
  // 全体で共通の色見本を、数コマ分の色から作る（速く・軽くするため）
  const picks = Math.min(frames.length, 6);
  const sample = new Uint8ClampedArray(picks * side * side * 4);
  let len = 0;
  for (let k = 0; k < picks; k++) {
    const d = frames[Math.floor((k * frames.length) / picks)].data;
    for (let p = 0; p < d.length; p += 4) {
      if (d[p + 3] < 128) continue;
      sample[len++] = d[p]; sample[len++] = d[p + 1]; sample[len++] = d[p + 2]; sample[len++] = 255;
    }
  }
  const palette = len ? quantize(sample.subarray(0, len), colors - 1, { format: "rgb565" }) : [[0, 0, 0]];
  const clear = palette.length; // 透明用の色番号
  palette.push([0, 0, 0]);

  // 透明な部分がまったく無い GIF は「前のコマから変わった所だけ」を書いて軽くする
  const opaque = frames.every((f) => { for (let p = 3; p < f.data.length; p += 4) if (f.data[p] < 128) return false; return true; });
  const gif = GIFEncoder();
  let shown = null; // いま画面に出ている色番号
  frames.forEach((f, i) => {
    const index = applyPalette(f.data, palette, "rgb565");
    if (opaque) {
      const full = index.slice();
      if (shown) for (let p = 0; p < index.length; p++) if (index[p] === shown[p]) index[p] = clear;
      shown = full;
    } else {
      for (let p = 0; p < index.length; p++) if (f.data[p * 4 + 3] < 128) index[p] = clear;
    }
    gif.writeFrame(index, side, side, { palette: i === 0 ? palette : undefined, delay: f.delay, transparent: true, transparentIndex: clear, dispose: opaque ? 1 : 2, repeat: 0 });
  });
  gif.finish();
  return gif.bytes();
}

// GIF を正方形・上限サイズ未満に作り直す（動きは残す）。maxFrames: コマ数の上限
// 返り値: {blob, frames（出来上がりのコマ数）, total（元のコマ数）}
async function convertGif(file, maxFrames = Infinity) {
  const enc = await import("./vendor/gifenc.esm.js");
  let reader;
  try {
    reader = new GifReader(new Uint8Array(await file.arrayBuffer()));
  } catch (_) {
    throw new Error("GIF を読み込めませんでした");
  }
  const total = reader.numFrames();
  const keep = Math.max(1, Math.min(total, maxFrames));
  const big = Math.max(reader.width, reader.height);
  const top = Math.min(Math.max(big, MIN_PX), 128);
  // 大きさ → コマ数 → 色数 の順に少しずつ軽くしていく
  const tries = [[top, 1, 256], [96, 1, 256], [64, 1, 256], [64, 1, 64], [64, 2, 64], [64, 3, 32], [64, 4, 16]]
    .filter(([s, st], i) => i === 0 || s < top || (s === top && st > 1));
  let frames = null;
  let lastSide = 0;
  for (const [side, step, colors] of tries) {
    if (side !== lastSide) { frames = readGifFrames(reader, side); lastSide = side; }
    const count = Math.ceil(keep / step);
    const bytes = encodeGif(enc, frames, side, count, colors);
    if (bytes.length < MAX_BYTES) return { blob: new Blob([bytes], { type: "image/gif" }), frames: count, total };
    await sleep(0); // 画面が固まらないよう一息つく
  }
  throw new Error("GIF が重すぎて、登録できる大きさまで軽くできませんでした（コマ数を減らしてお試しください）");
}

// 1ファイルを絵文字用に整える。返り値: {blob, filename, note} / 失敗時は throw
async function prepare(file) {
  const isGif = file.type === "image/gif" || /\.gif$/i.test(file.name);
  const { img, url } = await loadImage(file);
  try {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const fits = w === h && w >= MIN_PX && w <= MAX_PX && file.size < MAX_BYTES;

    if (isGif) {
      if (fits) return { blob: file.type === "image/gif" ? file : new Blob([file], { type: "image/gif" }), filename: file.name, note: "", gif: file, asIs: true };
      const made = await convertGif(file);
      return { blob: made.blob, filename: file.name, note: "サイズを自動調整しました", gif: file, frames: made.frames };
    }

    const okType = /^image\/(png|jpeg)$/.test(file.type);
    if (fits && okType) return { blob: file, filename: file.name, note: "" };

    let side = Math.min(Math.max(Math.max(w, h), MIN_PX), TARGET_PX);
    let blob = await drawSquare(img, side);
    while (blob && blob.size >= MAX_BYTES && side > MIN_PX) {
      side = Math.max(MIN_PX, Math.floor(side * 0.8));
      blob = await drawSquare(img, side);
    }
    if (!blob || blob.size >= MAX_BYTES) throw new Error("登録できる大きさまで軽くできませんでした");
    return { blob, filename: file.name.replace(/\.[^.]+$/, "") + ".png", note: "サイズを自動調整しました" };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function addFiles(fileList) {
  const files = [...fileList].filter((f) => f.type.startsWith("image/") || /\.(png|jpe?g|gif|webp)$/i.test(f.name));
  const label = document.querySelector(".drop-main");
  const labelText = label.textContent;
  let n = 0;
  for (const file of files) {
    label.textContent = `画像を準備しています…（${++n} / ${files.length}）`;
    await sleep(0);
    const item = { id: nextId++, filename: file.name, name: suggestName(file.name), blob: null, url: URL.createObjectURL(file), state: "ready", message: "" };
    try {
      const p = await prepare(file);
      item.blob = p.blob;
      item.filename = p.filename;
      item.message = p.note;
      item.gif = p.gif || null; // 元の GIF（断られたときの作り直し用）
      item.asIs = !!p.asIs;
      item.frames = p.frames || 0;
      try {
        const bmp = await createImageBitmap(p.blob);
        item.info = `${bmp.width}×${bmp.height}・${Math.ceil(p.blob.size / 1024)}KB`;
        bmp.close();
      } catch (_) { /* 表示用なので失敗しても続ける */ }
      if (p.blob !== file) {
        URL.revokeObjectURL(item.url);
        item.url = URL.createObjectURL(p.blob);
      }
    } catch (e) {
      item.state = "invalid";
      item.message = e.message;
    }
    items.push(item);
    render();
  }
  label.textContent = labelText;
}

/* ---------- 名前のチェック ---------- */

function nameProblem(item) {
  if (!item.name) return "名前を入れてください";
  if (!NAME_RE.test(item.name)) return "半角の小文字・数字・- _ だけ使えます";
  if (item.name.length < 2) return "2文字以上にしてください";
  if (items.some((o) => o !== item && o.state !== "done" && o.name === item.name)) return "同じ名前が重なっています";
  return "";
}

const uploadable = (item) => (item.state === "ready" || item.state === "error") && item.blob && !nameProblem(item);

/* ---------- 表示 ---------- */

function statusOf(item) {
  if (item.state === "done") return ["ok", "✓ 登録しました" + (item.doneNote ? `（${item.doneNote}）` : "")];
  if (item.state === "uploading") return ["warn", item.message && item.message.startsWith("作り直して") ? item.message : "登録中…"];
  if (item.state === "invalid") return ["ng", item.message];
  const np = nameProblem(item);
  if (np) return ["ng", np];
  if (item.state === "error") return ["ng", item.message];
  return ["muted", item.message || "準備OK"];
}

function updateRow(item) {
  const li = document.querySelector(`li[data-id="${item.id}"]`);
  if (!li) return;
  const [cls, text] = statusOf(item);
  const st = li.querySelector(".status");
  st.className = "status " + cls;
  st.textContent = text;
  const input = li.querySelector("input");
  input.classList.toggle("bad", item.state !== "done" && !!nameProblem(item));
  input.disabled = busy || item.state === "done" || item.state === "uploading";
  li.querySelector(".del").disabled = busy;
}

function updateSummary() {
  const done = items.filter((i) => i.state === "done").length;
  const ready = items.filter(uploadable).length;
  const ng = items.length - done - ready;
  $("summary").textContent = `全 ${items.length} 件 ／ 登録できる: ${ready} 件` + (done ? ` ／ 登録済み: ${done} 件` : "") + (ng ? ` ／ 要確認: ${ng} 件` : "");
  $("upload").disabled = busy || ready === 0;
  $("upload").textContent = busy ? "登録中…" : items.some((i) => i.state === "error") ? "失敗した分をもう一度登録" : "まとめて登録する";
  $("clear").disabled = busy;
}

function render() {
  $("step-list").hidden = items.length === 0;
  const list = $("list");
  list.textContent = "";
  for (const item of items) {
    const li = document.createElement("li");
    li.dataset.id = item.id;

    const img = document.createElement("img");
    img.src = item.url;
    img.alt = "";

    const mid = document.createElement("div");
    const wrap = document.createElement("div");
    wrap.className = "name-wrap";
    const c1 = document.createElement("span");
    c1.textContent = ":";
    const input = document.createElement("input");
    input.type = "text";
    input.value = item.name;
    input.placeholder = "emoji_name";
    input.setAttribute("aria-label", "絵文字の名前");
    input.addEventListener("input", () => {
      item.name = input.value.trim().replace(/^:+|:+$/g, "");
      if (item.state === "error") { item.state = "ready"; item.message = ""; }
      items.forEach(updateRow);
      updateSummary();
    });
    const c2 = document.createElement("span");
    c2.textContent = ":";
    wrap.append(c1, input, c2);
    const fn = document.createElement("div");
    fn.className = "file";
    fn.textContent = item.filename + (item.info ? `（${item.info}）` : "");
    mid.append(wrap, fn);

    const st = document.createElement("div");
    st.className = "status";

    const del = document.createElement("button");
    del.className = "del";
    del.textContent = "×";
    del.title = "この画像を外す";
    del.addEventListener("click", () => {
      URL.revokeObjectURL(item.url);
      items = items.filter((i) => i !== item);
      render();
    });

    li.append(img, mid, st, del);
    list.append(li);
    updateRow(item);
  }
  updateSummary();
}

/* ---------- 登録 ---------- */

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1]);
    r.onerror = () => reject(new Error("画像を読み込めませんでした"));
    r.readAsDataURL(blob);
  });
}

function explain(status, body) {
  const msg = (body && body.error && body.error.message) || "";
  if (status === 409) return "同じ名前の絵文字がすでにあります";
  if (status === 403) return "権限がありません（管理者がカスタム絵文字を許可しているかご確認ください）";
  if (status === 404) return "Chat API が有効になっていないようです";
  if (status === 400) return "受け付けられませんでした：" + (msg || "名前か画像に問題があります");
  if (status === 429) return "混み合っています。少し待ってからもう一度お試しください";
  return `エラー（${status}）` + (msg ? "：" + msg : "");
}

async function createEmoji(item) {
  const body = JSON.stringify({
    emojiName: `:${item.name}:`,
    // 送るファイル名は「絵文字の名前.拡張子」に統一する（日本語・空白・.jpeg などで断られないように）
    payload: { filename: `${item.name}.${EXT[item.blob.type] || "png"}`, fileContent: await toBase64(item.blob) },
  });
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(API, {
      method: "POST",
      headers: { Authorization: "Bearer " + (await ensureToken()), "Content-Type": "application/json" },
      body,
    });
    if (res.ok) return res.json().catch(() => ({}));
    if (res.status === 401 && attempt < 1) { token = null; continue; }
    if ((res.status === 429 || res.status >= 500) && attempt < 3) { await sleep(2000 * (attempt + 1)); continue; }
    let json = null;
    try { json = await res.json(); } catch (_) { /* 本文なし */ }
    const err = new Error(explain(res.status, json));
    err.status = res.status;
    throw err;
  }
}

// Google が GIF を断ったとき、作り直したり、コマ数を減らしたりして再挑戦する。
// （公開されていない制限があるらしく、条件を満たした GIF でも断られることがあるため）
async function retryGif(item, firstError) {
  const attempt = async (limit) => {
    let made;
    try {
      made = await convertGif(item.gif, limit);
    } catch (_) {
      return null;
    }
    item.message = `作り直して再挑戦しています…（${made.frames} コマ）`;
    updateRow(item);
    item.blob = made.blob;
    try {
      const res = await createEmoji(item);
      item.doneNote = made.frames < made.total ? `コマ数を ${made.total} → ${made.frames} に減らしました` : "形式を作り直しました";
      return { res, frames: made.frames };
    } catch (e) {
      if (e.status !== 400) throw e;
      await sleep(250);
      return { res: null, frames: made.frames };
    }
  };

  let from = item.frames; // すでに断られたコマ数
  if (item.asIs) {
    // まずはコマ数そのままで、形式だけ作り直してみる
    const r = await attempt(Infinity);
    if (r && r.res) return r.res;
    if (r) from = r.frames;
  }
  // なるべく多くのコマを残せるよう、上から少しずつ減らして最初に通ったところで止める
  // （30コマ以下なら1コマずつ。多いときは試す回数が30回ほどに収まる幅で減らす）
  const step = Math.max(1, Math.round(from / 30));
  for (let n = from - step; n >= 2; n -= step) {
    const r = await attempt(n);
    if (r && r.res) return r.res;
    if (r && r.frames < n) n = r.frames; // 重さの都合でさらに減っていたら、そこから続ける
  }
  firstError.message += "（コマ数を減らして作り直しても、この GIF は受け付けられませんでした）";
  throw firstError;
}

async function uploadAll() {
  if (busy) return;
  try {
    await ensureToken();
  } catch (e) {
    alert(e.message);
    return;
  }
  const targets = items.filter(uploadable);
  busy = true;
  $("progress").hidden = false;
  $("bar").style.width = "0";
  items.forEach(updateRow);
  updateSummary();

  let n = 0;
  for (const item of targets) {
    item.state = "uploading";
    updateRow(item);
    try {
      let made;
      try {
        made = await createEmoji(item);
      } catch (e) {
        if (e.status !== 400 || !item.gif) throw e;
        made = await retryGif(item, e);
      }
      item.resource = (made && made.name) || "";
      item.state = "done";
    } catch (e) {
      item.state = "error";
      item.message = e.message || "通信に失敗しました";
    }
    n++;
    $("bar").style.width = (n / targets.length) * 100 + "%";
    updateRow(item);
    await sleep(250); // 連続送信しすぎないように少し待つ
  }
  const added = targets.filter((i) => i.state === "done");
  if (NOTIFY_SPACE && $("notify").checked && added.length) await notify(added);
  busy = false;
  items.forEach(updateRow);
  updateSummary();
}

/* ---------- スペースへのお知らせ ---------- */

async function postMessage(text) {
  const res = await fetch(`https://chat.googleapis.com/v1/spaces/${encodeURIComponent(NOTIFY_SPACE)}/messages`, {
    method: "POST",
    headers: { Authorization: "Bearer " + (await ensureToken()), "Content-Type": "application/json" },
    // 指定しないと Markdown として扱われ、改行が空白につぶれることがあるため、Chat 形式を明示する
    body: JSON.stringify({ text, markupSyntax: "MARKUP_SYNTAX_CHAT" }),
  });
  return res.status;
}

async function notify(added) {
  const el = $("notify-status");
  el.className = "muted";
  el.textContent = "スペースにお知らせを送っています…";
  try {
    const PER = 30; // 1通に載せる数（長くなりすぎないように分ける）
    for (let i = 0; i < added.length; i += PER) {
      const part = added.slice(i, i + PER);
      const head = i === 0 ? `🎉 新しい絵文字が ${added.length} 個追加されました！` : "（つづき）";
      const line = (it, withEmoji) => (withEmoji ? `<${it.resource || "customEmojis/:" + it.name + ":"}> ` : "") + "`:" + it.name + ":`";
      let status = await postMessage(head + "\n" + part.map((it) => line(it, true)).join("\n"));
      // 絵文字つきで断られたら、名前だけで送り直す
      if (status === 400) status = await postMessage(head + "\n" + part.map((it) => line(it, false)).join("\n"));
      if (status === 403 || status === 404) throw new Error("通知先のスペースに参加しているかご確認ください");
      if (status < 200 || status >= 300) throw new Error(`エラー（${status}）`);
    }
    el.className = "status ok";
    el.textContent = "✓ スペースにお知らせしました";
  } catch (e) {
    el.className = "status ng";
    el.textContent = "絵文字は登録できましたが、お知らせは送れませんでした：" + (e.message || "通信に失敗しました");
  }
}

/* ---------- 画面の操作 ---------- */

$("save-client-id").addEventListener("click", () => {
  const v = $("client-id").value.trim();
  if (!/\.apps\.googleusercontent\.com$/.test(v)) {
    alert("「〜.apps.googleusercontent.com」で終わるクライアント ID を貼り付けてください。");
    return;
  }
  localStorage.setItem(STORAGE_KEY, v);
  refreshSetup();
});

$("change-client-id").addEventListener("click", () => {
  $("client-id").value = localStorage.getItem(STORAGE_KEY) || "";
  localStorage.removeItem(STORAGE_KEY);
  clearSession();
  loginChanged();
  refreshSetup();
});

$("login").addEventListener("click", async () => {
  try {
    // このボタンは、アカウントを選び直したいときにも使えるよう、前回の記憶を使わない
    userEmail = "";
    await requestToken();
  } catch (e) {
    alert(e.message);
  }
});

const drop = $("drop");
drop.addEventListener("click", () => $("file").click());
drop.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); $("file").click(); }
});
$("file").addEventListener("change", (e) => {
  addFiles(e.target.files);
  e.target.value = "";
});
["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => addFiles(e.dataTransfer.files));
// 枠の外に落としてもブラウザが画像を開いてしまわないように
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());

$("clear").addEventListener("click", () => {
  items.forEach((i) => URL.revokeObjectURL(i.url));
  items = [];
  render();
});
$("upload").addEventListener("click", uploadAll);

refreshSetup();
restoreSession();
$("origin").textContent = location.origin;
$("notify-wrap").hidden = !NOTIFY_SPACE;
