"use strict";

/* ========== 一覧を見る・整理する ==========
   app.js の $ / sleep / ensureToken / token / API などをそのまま使います。 */

const USAGE_KEY = "gchat-emoji-usage"; // 使用状況の調査結果（このブラウザに保存）
const TAB_KEY = "gchat-emoji-tab";
const ADMIN_KEY = "gchat-emoji-admin-mode";
const CHUNK = 300; // 一度に画面へ並べる数
const USAGE_DAYS = 365; // 何日前までさかのぼって調べるか
const PARALLEL = 4; // 同時に調べるスペースの数
// メッセージから受け取る項目をしぼって、通信量を減らす
const MSG_FIELDS = "nextPageToken,messages(emojiReactionSummaries(emoji(customEmoji(uid,name)),reactionCount),annotations(customEmojiMetadata(customEmoji(uid,name))))";

let emojis = []; // {id, name, img}
let usage = loadUsage(); // {at, since, spaces, failed, counts:{id:回数}} または null
let mine = new Set(); // 自分が追加した絵文字の id
let mineKnown = false; // 「自分が追加したもの」を取得できたか
let picked = new Set(); // 削除するつもりで選んだ絵文字の id
let failedIds = new Map(); // 削除できなかった絵文字 id → 理由
let view = []; // いまの条件で表示対象になっている絵文字
let shown = 0; // そのうち画面に並べ終えた数
let working = false; // 調査中・削除中
let loading = false; // 一覧を読み込んでいる最中か
let loadedOnce = false; // 一覧を一度でも読み込もうとしたか
let stopAsked = false;

function loadUsage() {
  try {
    const u = JSON.parse(localStorage.getItem(USAGE_KEY) || "null");
    return u && u.counts ? u : null;
  } catch (_) {
    return null;
  }
}

const usedCount = (e) => (usage && usage.counts[e.id]) || 0;
// 管理者モードでなければ、選べるのは自分が追加したものだけ
// （実際に削除できるかどうかは Google 側でも確かめられるので、ここは押しまちがい防止の役目）
const adminMode = () => isAdmin && $("m-admin").checked;
const canPick = (id) => adminMode() || mine.has(id);

/* ---------- 通信 ---------- */

// 期限切れ（401）は取り直し、混雑（429）やサーバー側の不調（5xx）は少し待ってやり直す
async function chatFetch(url, options) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { ...(options || {}), headers: { Authorization: "Bearer " + (await ensureToken()) } });
    if (res.status === 401 && attempt < 1) { token = null; continue; }
    if ((res.status === 429 || res.status >= 500) && attempt < 5) { await sleep(2000 * (attempt + 1)); continue; }
    return res;
  }
}

async function readError(res) {
  let json = null;
  try { json = await res.json(); } catch (_) { /* 本文なし */ }
  return (json && json.error && json.error.message) || "";
}

async function chatJson(url) {
  const res = await chatFetch(url);
  if (res.ok) return res.json();
  const msg = await readError(res);
  const err = new Error(res.status === 403
    ? "権限がありません" + (msg ? "：" + msg : "")
    : `エラー（${res.status}）` + (msg ? "：" + msg : ""));
  err.status = res.status;
  throw err;
}

/* ---------- 一覧の読み込み ---------- */

async function loadEmojis() {
  if (working || loading) return;
  loading = true;
  loadedOnce = true;
  try {
    await loadEmojisNow();
  } finally {
    loading = false;
  }
}

async function loadEmojisNow() {
  try {
    await ensureToken();
  } catch (e) {
    alert(e.message);
    return;
  }
  const btn = $("m-load");
  const status = $("m-load-status");
  btn.disabled = true;
  status.className = "muted";
  try {
    const all = [];
    let pageToken = "";
    do {
      const json = await chatJson(`${API}?pageSize=200` + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : ""));
      (json.customEmojis || []).forEach((e) => {
        const id = e.uid || String(e.name || "").split("/")[1];
        if (id) all.push({ id, name: String(e.emojiName || "").replace(/^:|:$/g, ""), img: e.temporaryImageUri || "" });
      });
      status.textContent = `読み込み中… ${all.length} 個`;
      pageToken = json.nextPageToken || "";
    } while (pageToken);
    // 自分が追加したものだけを別に取得して、しるしをつける
    const own = new Set();
    let ownOk = true;
    try {
      pageToken = "";
      do {
        const json = await chatJson(`${API}?pageSize=200&filter=` + encodeURIComponent('creator("users/me")') + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : ""));
        (json.customEmojis || []).forEach((e) => {
          const id = e.uid || String(e.name || "").split("/")[1];
          if (id) own.add(id);
        });
        pageToken = json.nextPageToken || "";
      } while (pageToken);
    } catch (_) {
      ownOk = false;
    }
    mine = own;
    mineKnown = ownOk;
    emojis = all;
    // 一覧から消えた絵文字は、選択からも外す
    const alive = new Set(emojis.map((e) => e.id));
    picked = new Set([...picked].filter((id) => alive.has(id) && canPick(id)));
    failedIds = new Map([...failedIds].filter(([id]) => alive.has(id)));
    status.textContent = `✓ ${emojis.length} 個を読み込みました`;
    status.className = "status ok m-left";
    btn.textContent = "一覧を読み込み直す";
    btn.classList.remove("primary");
    $("m-tools").hidden = false;
    $("m-action").hidden = false;
    refresh();
  } catch (e) {
    status.textContent = "読み込めませんでした：" + (e.message || "通信に失敗しました");
    status.className = "status ng m-left";
  }
  btn.disabled = false;
}

/* ---------- 表示 ---------- */

function makeCard(e) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "emoji";
  card.dataset.id = e.id;
  card.title = `:${e.name}:`;
  card.setAttribute("aria-pressed", "false");

  if (e.img) {
    const img = document.createElement("img");
    img.loading = "lazy";
    img.decoding = "async";
    img.referrerPolicy = "no-referrer";
    img.alt = "";
    img.src = e.img;
    // 画像の URL は時間がたつと期限切れになる
    img.addEventListener("error", () => img.replaceWith(noImage()), { once: true });
    card.appendChild(img);
  } else {
    card.appendChild(noImage());
  }
  const nm = document.createElement("span");
  nm.className = "nm";
  nm.textContent = e.name;
  card.appendChild(nm);
  if (mine.has(e.id)) {
    const own = document.createElement("span");
    own.className = "own";
    own.textContent = "自分が追加";
    card.appendChild(own);
  }
  const n = usedCount(e);
  if (n) {
    const use = document.createElement("span");
    use.className = "use";
    use.textContent = `使用中 ${n}回`;
    card.appendChild(use);
  }
  paintCard(card, e.id);
  return card;
}

function noImage() {
  const d = document.createElement("span");
  d.className = "noimg";
  d.textContent = "画像なし";
  return d;
}

function paintCard(card, id) {
  const on = picked.has(id);
  card.classList.toggle("picked", on);
  card.classList.toggle("failed", failedIds.has(id));
  card.classList.toggle("locked", !canPick(id));
  card.setAttribute("aria-pressed", on ? "true" : "false");
  if (!canPick(id)) card.title = "ほかの人が追加した絵文字は、管理者だけが削除できます";
  else if (failedIds.has(id)) card.title = "削除できませんでした：" + failedIds.get(id);
}

function showMore() {
  const grid = $("m-grid");
  const frag = document.createDocumentFragment();
  const end = Math.min(shown + CHUNK, view.length);
  for (; shown < end; shown++) frag.appendChild(makeCard(view[shown]));
  grid.appendChild(frag);
}

// 条件（検索・絞り込み・並び順）に合わせて一覧を作り直す
function refresh() {
  const words = $("m-search").value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hideUsed = !!usage && $("m-hide-used").checked;
  const onlyPicked = $("m-only-picked").checked;
  const onlyMine = $("m-only-mine").checked;
  const sort = $("m-sort").value;

  view = emojis.filter((e) => {
    if (onlyPicked) return picked.has(e.id);
    if (onlyMine && !mine.has(e.id)) return false;
    if (hideUsed && usedCount(e) && !picked.has(e.id)) return false;
    return words.every((w) => e.name.toLowerCase().includes(w));
  });
  const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  if (sort === "name" || !usage) view.sort(byName);
  else if (sort === "unused") view.sort((a, b) => usedCount(a) - usedCount(b) || byName(a, b));
  else view.sort((a, b) => usedCount(b) - usedCount(a) || byName(a, b));

  $("m-grid").textContent = "";
  shown = 0;
  showMore();
  $("m-empty").hidden = view.length > 0;

  const usedTotal = usage ? emojis.filter(usedCount).length : 0;
  $("m-mine-note").textContent = !mineKnown
    ? "⚠ 自分が追加した絵文字を確認できませんでした。「一覧を読み込み直す」をお試しください。"
    : adminMode()
      ? "管理者モード：すべての絵文字を選んで削除できます。"
      : `あなたが追加した絵文字は ${mine.size} 個です。削除できるのは、自分が追加したものだけです（ほかは薄く表示されます）。`;
  $("m-count").textContent = `全 ${emojis.length} 個のうち ${view.length} 個を表示` +
    (usage ? `（使用中 ${usedTotal} 個 ／ 使われていない ${emojis.length - usedTotal} 個）` : "");
  $("m-hide-used").disabled = !usage;
  [...$("m-sort").options].forEach((o) => { if (o.value !== "name") o.disabled = !usage; });
  refreshUsageStatus();
  refreshPicked();
}

function refreshPicked() {
  $("m-picked-count").textContent = `選んだ数：${picked.size} 個`;
  $("m-delete").disabled = working || picked.size === 0;
  $("m-delete").textContent = picked.size ? `選んだ ${picked.size} 個を削除する` : "選んだものを削除する";
}

function refreshUsageStatus() {
  if (working) return;
  const el = $("m-scan-status");
  if (!usage) {
    el.textContent = "まだ調べていません。調べると「使用中」のものを隠せます。";
    el.className = "muted";
    return;
  }
  const day = new Date(usage.at).toLocaleDateString("ja-JP");
  el.textContent = `✓ ${day} に調査済み（${usage.spaces} か所` + (usage.failed ? `・読めなかった場所 ${usage.failed}` : "") + "）";
  el.className = "status ok m-left";
  $("m-scan").textContent = "使用状況を調べ直す（過去1年）";
}

function setWorking(on) {
  working = on;
  stopAsked = false;
  ["m-load", "m-scan", "m-pick-all", "m-pick-none", "m-admin"].forEach((id) => { $(id).disabled = on; });
  $("m-stop").hidden = !on;
  $("m-stop").disabled = false;
  $("m-progress").hidden = !on;
  if (on) $("m-bar").style.width = "0";
  refreshPicked();
}

/* ---------- 使用状況の調査 ---------- */

async function listAll(url, key) {
  const out = [];
  let pageToken = "";
  do {
    const json = await chatJson(url + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : ""));
    (json[key] || []).forEach((x) => out.push(x));
    pageToken = json.nextPageToken || "";
  } while (pageToken);
  return out;
}

async function scanUsage() {
  if (working) return;
  try {
    await ensureToken();
    // スペースとメッセージを読む権限が足りないときだけ、許可の画面をもう一度出す
    if (!usageGranted) await requestToken(true);
    if (!usageGranted) throw new Error("使用状況を調べるための権限が許可されませんでした。ログイン画面で、すべての項目にチェックを入れてください。");
  } catch (e) {
    alert(e.message);
    return;
  }

  setWorking(true);
  const el = $("m-scan-status");
  el.className = "muted";
  el.textContent = "参加しているスペースを確認しています…";
  const since = new Date(Date.now() - USAGE_DAYS * 86400000).toISOString();
  const counts = {};
  const add = (ce, n) => {
    const id = ce && (ce.uid || String(ce.name || "").split("/")[1]);
    if (id) counts[id] = (counts[id] || 0) + n;
  };
  let useFields = true;

  async function scanSpace(space) {
    const base = `https://chat.googleapis.com/v1/${space.name}/messages?pageSize=1000&filter=` + encodeURIComponent(`createTime > "${since}"`);
    let pageToken = "";
    for (;;) {
      const url = base + (useFields ? "&fields=" + encodeURIComponent(MSG_FIELDS) : "") + (pageToken ? "&pageToken=" + encodeURIComponent(pageToken) : "");
      let json;
      try {
        json = await chatJson(url);
      } catch (e) {
        // 項目のしぼり込みを断られたら、しぼり込みなしでやり直す
        if (e.status === 400 && useFields) { useFields = false; continue; }
        throw e;
      }
      (json.messages || []).forEach((m) => {
        (m.emojiReactionSummaries || []).forEach((r) => add(r.emoji && r.emoji.customEmoji, Number(r.reactionCount) || 1));
        (m.annotations || []).forEach((a) => add(a.customEmojiMetadata && a.customEmojiMetadata.customEmoji, 1));
      });
      pageToken = json.nextPageToken || "";
      if (!pageToken || stopAsked) break;
    }
  }

  try {
    const spaces = await listAll("https://chat.googleapis.com/v1/spaces?pageSize=1000", "spaces");
    let done = 0;
    let failed = 0;
    let next = 0;
    const worker = async () => {
      while (next < spaces.length && !stopAsked) {
        const space = spaces[next++];
        try { await scanSpace(space); } catch (_) { failed++; }
        done++;
        $("m-bar").style.width = (done / spaces.length) * 100 + "%";
        el.textContent = `調べています… ${done} / ${spaces.length} か所`;
      }
    };
    await Promise.all(Array.from({ length: PARALLEL }, worker));
    if (stopAsked) {
      setWorking(false);
      el.textContent = "中止しました（結果は保存していません）";
      el.className = "status warn m-left";
      return;
    }
    usage = { at: Date.now(), since, spaces: spaces.length, failed, counts };
    try { localStorage.setItem(USAGE_KEY, JSON.stringify(usage)); } catch (_) { /* 保存できなくても続ける */ }
    // 使用中だと分かったものは、うっかり消さないように選択から外す
    emojis.forEach((e) => { if (usedCount(e)) picked.delete(e.id); });
    setWorking(false);
    refresh();
  } catch (e) {
    setWorking(false);
    el.textContent = "調べられませんでした：" + (e.message || "通信に失敗しました");
    el.className = "status ng m-left";
  }
}

/* ---------- 削除 ---------- */

function explainDelete(status, msg) {
  if (status === 404 && /chat app/i.test(msg)) return "このアプリの設定では削除できません（Google Cloud で Chat API の「構成」が必要です）";
  if (status === 403 || status === 404) return "権限がないか、すでに削除されています（ほかの人が追加したものは、管理者だけが削除できます）";
  if (status === 429) return "混み合っています。少し待ってからもう一度お試しください";
  return `エラー（${status}）` + (msg ? "：" + msg : "");
}

function askDelete() {
  if (working || !picked.size) return;
  const targets = emojis.filter((e) => picked.has(e.id) && canPick(e.id));
  const used = targets.filter(usedCount);
  $("m-confirm-text").textContent = `選んだ ${targets.length} 個の絵文字を、Google Chat から削除します。`;
  $("m-confirm-used").hidden = !used.length;
  $("m-confirm-used").textContent = used.length ? `⚠ このうち ${used.length} 個は、過去1年に使われています。` : "";
  const list = $("m-confirm-list");
  list.textContent = "";
  targets.slice(0, 60).forEach((e) => {
    if (!e.img) return;
    const img = document.createElement("img");
    img.src = e.img;
    img.alt = e.name;
    img.title = `:${e.name}:`;
    img.referrerPolicy = "no-referrer";
    list.appendChild(img);
  });
  if (targets.length > 60) list.appendChild(document.createTextNode(`…ほか ${targets.length - 60} 個`));
  $("m-confirm").showModal();
}

async function deletePicked() {
  if (working) return;
  try {
    await ensureToken();
  } catch (e) {
    alert(e.message);
    return;
  }
  const targets = emojis.filter((e) => picked.has(e.id) && canPick(e.id));
  setWorking(true);
  const result = $("m-result");
  result.hidden = true;
  const el = $("m-picked-count");
  const gone = new Set();
  const failures = [];
  let n = 0;
  for (const e of targets) {
    if (stopAsked) break;
    el.textContent = `削除しています… ${n} / ${targets.length} 個`;
    try {
      const res = await chatFetch(`${API}/${encodeURIComponent(e.id)}`, { method: "DELETE" });
      if (res.ok) {
        gone.add(e.id);
        picked.delete(e.id);
        failedIds.delete(e.id);
        const card = $("m-grid").querySelector(`[data-id="${CSS.escape(e.id)}"]`);
        if (card) card.remove();
      } else {
        const reason = explainDelete(res.status, await readError(res));
        failedIds.set(e.id, reason);
        failures.push({ name: e.name, reason });
      }
    } catch (err) {
      const reason = (err && err.message) || "通信に失敗しました";
      failedIds.set(e.id, reason);
      failures.push({ name: e.name, reason });
      // ログインし直せないときなどは、同じ失敗を繰り返さないよう止める
      if (!token) break;
    }
    n++;
    $("m-bar").style.width = (n / targets.length) * 100 + "%";
    await sleep(300); // 連続で送りすぎないように少し待つ
  }
  const stopped = n < targets.length;
  emojis = emojis.filter((e) => !gone.has(e.id));
  setWorking(false);
  refresh();

  result.hidden = false;
  result.textContent = "";
  const head = document.createElement("p");
  head.className = failures.length ? "status warn m-left" : "status ok m-left";
  head.textContent = (failures.length ? "" : "✓ ") + `${gone.size} 個を削除しました` +
    (failures.length ? `。${failures.length} 個は削除できませんでした（選択は残してあります）` : "") +
    (stopped ? `。途中で止めたため、${targets.length - n} 個は手をつけていません` : "");
  result.appendChild(head);
  if (failures.length) {
    const ul = document.createElement("ul");
    failures.slice(0, 30).forEach((f) => {
      const li = document.createElement("li");
      li.textContent = `:${f.name}: … ${f.reason}`;
      ul.appendChild(li);
    });
    if (failures.length > 30) {
      const li = document.createElement("li");
      li.textContent = `…ほか ${failures.length - 30} 個`;
      ul.appendChild(li);
    }
    result.appendChild(ul);
  }
}

/* ---------- 画面の操作 ---------- */

function showTab(name) {
  const manage = name === "manage";
  $("tab-add").hidden = manage;
  $("tab-manage").hidden = !manage;
  $("tabbtn-add").setAttribute("aria-selected", manage ? "false" : "true");
  $("tabbtn-manage").setAttribute("aria-selected", manage ? "true" : "false");
  try { localStorage.setItem(TAB_KEY, name); } catch (_) { /* 覚えられなくても続ける */ }
  autoLoad();
}

// ログイン済みなら、タブを開いただけで一覧を読み込む（ボタンを押す手間を省く）
function autoLoad() {
  if ($("tab-manage").hidden || loadedOnce || working) return;
  if (token && Date.now() < tokenExpiry) loadEmojis();
}

// ログインの状態が変わったとき（app.js から呼ばれる）
window.onEmojiLogin = () => {
  $("m-admin-row").hidden = !isAdmin;
  picked = new Set([...picked].filter(canPick));
  if (emojis.length) refresh();
  autoLoad();
};
$("tabbtn-add").addEventListener("click", () => showTab("add"));
$("tabbtn-manage").addEventListener("click", () => showTab("manage"));

$("m-load").addEventListener("click", loadEmojis);
$("m-scan").addEventListener("click", scanUsage);
$("m-stop").addEventListener("click", () => {
  stopAsked = true;
  $("m-stop").disabled = true;
});

let searchTimer = 0;
$("m-search").addEventListener("input", () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refresh, 150);
});
["m-sort", "m-hide-used", "m-only-picked", "m-only-mine"].forEach((id) => $(id).addEventListener("change", refresh));

$("m-admin").checked = localStorage.getItem(ADMIN_KEY) !== "0";
$("m-admin").addEventListener("change", () => {
  try { localStorage.setItem(ADMIN_KEY, adminMode() ? "1" : "0"); } catch (_) { /* 覚えられなくても続ける */ }
  // 管理者モードをやめたら、ほかの人の絵文字は選択から外す
  picked = new Set([...picked].filter(canPick));
  refresh();
});

$("m-grid").addEventListener("click", (ev) => {
  const card = ev.target.closest(".emoji");
  if (!card || working) return;
  const id = card.dataset.id;
  if (!canPick(id)) return;
  if (picked.has(id)) picked.delete(id);
  else picked.add(id);
  paintCard(card, id);
  refreshPicked();
});

// 「表示中をすべて選ぶ」では、使用中のものは選ばない
$("m-pick-all").addEventListener("click", () => {
  view.forEach((e) => { if (!usedCount(e) && canPick(e.id)) picked.add(e.id); });
  $("m-grid").querySelectorAll(".emoji").forEach((c) => paintCard(c, c.dataset.id));
  refreshPicked();
});
$("m-pick-none").addEventListener("click", () => {
  picked.clear();
  if ($("m-only-picked").checked) { $("m-only-picked").checked = false; refresh(); return; }
  $("m-grid").querySelectorAll(".emoji").forEach((c) => paintCard(c, c.dataset.id));
  refreshPicked();
});

$("m-delete").addEventListener("click", askDelete);
$("m-confirm-no").addEventListener("click", () => $("m-confirm").close());
$("m-confirm-yes").addEventListener("click", () => {
  $("m-confirm").close();
  deletePicked();
});

// 下までスクロールしたら続きを並べる
new IntersectionObserver((entries) => {
  if (entries.some((x) => x.isIntersecting) && shown < view.length) showMore();
}, { rootMargin: "800px" }).observe($("m-more"));

// 調査中・削除中にうっかりページを閉じないように
window.addEventListener("beforeunload", (e) => {
  if (working) e.preventDefault();
});

showTab(location.hash === "#manage" || localStorage.getItem(TAB_KEY) === "manage" ? "manage" : "add");
// app.js 側のログイン確認が先に終わっていた場合に備えて、ここでも一度そろえる
window.onEmojiLogin();
