"use strict";

const SCOPE = "https://www.googleapis.com/auth/chat.customemojis";
const API = "https://chat.googleapis.com/v1/customEmojis";
const MAX_BYTES = 256 * 1024; // Google Chat の上限（256KB 未満）
const MIN_PX = 64;
const MAX_PX = 500;
const TARGET_PX = 256; // 自動調整するときの大きさ
const NAME_RE = /^[a-z0-9]+([-_][a-z0-9]+)*$/;
const STORAGE_KEY = "gchat-emoji-client-id";

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let items = []; // {id, filename, name, blob, url, state, message}
let nextId = 1;
let token = null;
let tokenExpiry = 0;
let tokenClient = null;
let busy = false;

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

function requestToken() {
  return new Promise((resolve, reject) => {
    if (!window.google || !google.accounts || !google.accounts.oauth2) {
      reject(new Error("Google のログイン部品を読み込めませんでした。ページを再読み込みしてください。"));
      return;
    }
    tokenClient = google.accounts.oauth2.initTokenClient({
      client_id: getClientId(),
      scope: SCOPE,
      callback: (res) => {
        if (res.error) {
          reject(new Error("ログインできませんでした（" + res.error + "）"));
          return;
        }
        token = res.access_token;
        tokenExpiry = Date.now() + (Number(res.expires_in) || 3600) * 1000 - 60000;
        resolve(token);
      },
      error_callback: (err) => {
        reject(new Error(err && err.type === "popup_closed" ? "ログイン画面が閉じられました。" : "ログインできませんでした。ポップアップがブロックされていないかご確認ください。"));
      },
    });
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

// 1ファイルを絵文字用に整える。返り値: {blob, filename, note} / 失敗時は throw
async function prepare(file) {
  const isGif = file.type === "image/gif" || /\.gif$/i.test(file.name);
  const { img, url } = await loadImage(file);
  try {
    const w = img.naturalWidth;
    const h = img.naturalHeight;
    const fits = w === h && w >= MIN_PX && w <= MAX_PX && file.size < MAX_BYTES;

    if (isGif) {
      // GIF は動きを壊さないよう加工しない
      if (w !== h) throw new Error(`GIF が正方形ではありません（${w}×${h}）`);
      if (w < MIN_PX || w > MAX_PX) throw new Error(`GIF は 64〜500px にしてください（今は ${w}px）`);
      if (file.size >= MAX_BYTES) throw new Error(`GIF が大きすぎます（${Math.round(file.size / 1024)}KB / 上限 256KB 未満）`);
      return { blob: file, filename: file.name, note: "" };
    }

    const okType = /^image\/(png|jpeg)$/.test(file.type);
    if (fits && okType) return { blob: file, filename: file.name, note: "" };

    let side = Math.min(Math.max(Math.max(w, h), MIN_PX), TARGET_PX);
    let blob = await drawSquare(img, side);
    while (blob && blob.size >= MAX_BYTES && side > MIN_PX) {
      side = Math.max(MIN_PX, Math.floor(side * 0.8));
      blob = await drawSquare(img, side);
    }
    if (!blob || blob.size >= MAX_BYTES) throw new Error("256KB 未満に収められませんでした");
    return { blob, filename: file.name.replace(/\.[^.]+$/, "") + ".png", note: "サイズを自動調整しました" };
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function addFiles(fileList) {
  const files = [...fileList].filter((f) => f.type.startsWith("image/") || /\.(png|jpe?g|gif|webp)$/i.test(f.name));
  for (const file of files) {
    const item = { id: nextId++, filename: file.name, name: suggestName(file.name), blob: null, url: URL.createObjectURL(file), state: "ready", message: "" };
    try {
      const p = await prepare(file);
      item.blob = p.blob;
      item.filename = p.filename;
      item.message = p.note;
      if (p.blob !== file) {
        URL.revokeObjectURL(item.url);
        item.url = URL.createObjectURL(p.blob);
      }
    } catch (e) {
      item.state = "invalid";
      item.message = e.message;
    }
    items.push(item);
  }
  render();
}

/* ---------- 名前のチェック ---------- */

function nameProblem(item) {
  if (!item.name) return "名前を入れてください";
  if (!NAME_RE.test(item.name)) return "半角の小文字・数字・- _ だけ使えます";
  if (items.some((o) => o !== item && o.state !== "done" && o.name === item.name)) return "同じ名前が重なっています";
  return "";
}

const uploadable = (item) => (item.state === "ready" || item.state === "error") && item.blob && !nameProblem(item);

/* ---------- 表示 ---------- */

function statusOf(item) {
  if (item.state === "done") return ["ok", "✓ 登録しました"];
  if (item.state === "uploading") return ["warn", "登録中…"];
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
    fn.textContent = item.filename;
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
    payload: { filename: item.filename, fileContent: await toBase64(item.blob) },
  });
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(API, {
      method: "POST",
      headers: { Authorization: "Bearer " + (await ensureToken()), "Content-Type": "application/json" },
      body,
    });
    if (res.ok) return;
    if (res.status === 401 && attempt < 1) { token = null; continue; }
    if ((res.status === 429 || res.status >= 500) && attempt < 3) { await sleep(2000 * (attempt + 1)); continue; }
    let json = null;
    try { json = await res.json(); } catch (_) { /* 本文なし */ }
    throw new Error(explain(res.status, json));
  }
}

async function uploadAll() {
  if (busy) return;
  try {
    await ensureToken();
    setLoginStatus("✓ ログイン済み", true);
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
      await createEmoji(item);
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
  busy = false;
  items.forEach(updateRow);
  updateSummary();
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
  token = null;
  setLoginStatus("まだログインしていません", false);
  refreshSetup();
});

$("login").addEventListener("click", async () => {
  try {
    await requestToken();
    setLoginStatus("✓ ログイン済み", true);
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
$("origin").textContent = location.origin;
