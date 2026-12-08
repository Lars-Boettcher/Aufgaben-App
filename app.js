import { CONFIG } from "./config.js";

const $ = (id) => document.getElementById(id);
const CLOUD = Boolean(CONFIG.supabaseUrl && CONFIG.supabaseKey);
const REMIND = [
  ["", "Keine Erinnerung"], ["0", "Zum Termin"], ["10", "10 Min. vorher"], ["30", "30 Min. vorher"],
  ["60", "1 Std. vorher"], ["1440", "1 Tag vorher"],
];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let sb = null;          // Supabase-Client
let user = null;
let tasks = [];
let query = "";

/* ---------- Speicher: Cloud (Supabase) oder Vorschau (nur dieses Gerät) ---------- */
const LKEY = "aufgaben.vorschau.v1";
const local = {
  read() { try { return JSON.parse(localStorage.getItem(LKEY)) || []; } catch { return []; } },
  write(list) { try { localStorage.setItem(LKEY, JSON.stringify(list)); } catch {} },
};
const store = {
  async list() {
    if (!CLOUD) return local.read();
    const { data, error } = await sb.from("tasks").select("*").order("created_at", { ascending: true });
    if (error) throw error;
    try { localStorage.setItem("aufgaben.cache", JSON.stringify(data)); } catch {}
    return data;
  },
  async insert(t) {
    if (!CLOUD) { const row = { id: crypto.randomUUID(), created_at: new Date().toISOString(), done: false, notes: "", ...t }; local.write([...local.read(), row]); return row; }
    const { data, error } = await sb.from("tasks").insert(t).select().single();
    if (error) throw error;
    return data;
  },
  async update(id, patch) {
    if (!CLOUD) { local.write(local.read().map((t) => (t.id === id ? { ...t, ...patch } : t))); return; }
    const { error } = await sb.from("tasks").update(patch).eq("id", id);
    if (error) throw error;
  },
  async remove(id) {
    if (!CLOUD) { local.write(local.read().filter((t) => t.id !== id)); return; }
    const { error } = await sb.from("tasks").delete().eq("id", id);
    if (error) throw error;
  },
};

/* ---------- Datum & Zeit ---------- */
const pad = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
function toISO(date, time) {
  if (!date) return null;
  const [y, m, d] = date.split("-").map(Number);
  const [hh, mm] = (time || "09:00").split(":").map(Number);
  return new Date(y, m - 1, d, hh, mm).toISOString();
}
const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
function whenText(iso) {
  const d = new Date(iso), today = startOfDay(new Date());
  const diff = Math.round((startOfDay(d) - today) / 864e5);
  const day = diff === 0 ? "Heute" : diff === 1 ? "Morgen" : diff === -1 ? "Gestern"
    : new Intl.DateTimeFormat("de-DE", { weekday: "short", day: "numeric", month: "short" }).format(d);
  return `${day}, ${hm(d)} Uhr`;
}

/* ---------- Anzeige ---------- */
function groupOf(t) {
  if (t.done) return "done";
  if (!t.due_at) return "none";
  const d = new Date(t.due_at), now = new Date(), today = startOfDay(now);
  if (d < now) return "overdue";
  if (d < addDays(today, 1)) return "today";
  if (d < addDays(today, 2)) return "tomorrow";
  if (d < addDays(today, 8)) return "week";
  return "later";
}
const GROUPS = [
  ["overdue", "Überfällig"], ["today", "Heute"], ["tomorrow", "Morgen"], ["week", "Nächste 7 Tage"],
  ["later", "Später"], ["none", "Ohne Termin"],
];
const remindLabel = (m) => (m === null || m === undefined ? "" : (REMIND.find(([v]) => v === String(m)) || [, `${m} Min. vorher`])[1]);

function itemHTML(t) {
  const late = !t.done && t.due_at && new Date(t.due_at) < new Date();
  const meta = [
    t.due_at ? `<span class="${late ? "late" : ""}">${esc(whenText(t.due_at))}</span>` : "",
    t.notes ? `<span>${esc(t.notes.split("\n")[0].slice(0, 60))}</span>` : "",
  ].join("");
  const bell = !t.done && t.due_at && t.remind_minutes !== null && t.remind_minutes !== undefined
    ? `<span class="bell" title="Erinnerung: ${esc(remindLabel(t.remind_minutes))}">🔔</span>` : "<span></span>";
  return `<li class="item${t.done ? " done" : ""}" data-id="${esc(t.id)}">
    <button class="check" data-act="toggle" aria-label="${t.done ? "Wieder öffnen" : "Erledigt"}"><span></span></button>
    <button class="body" data-act="edit"><span class="title">${esc(t.title)}</span>${meta ? `<span class="meta">${meta}</span>` : ""}</button>
    ${bell}</li>`;
}

function render() {
  const q = query.trim().toLowerCase();
  const shown = tasks.filter((t) => !q || (t.title + " " + (t.notes || "")).toLowerCase().includes(q));
  const by = {};
  for (const t of shown) (by[groupOf(t)] ||= []).push(t);
  const sortDue = (a, b) => new Date(a.due_at) - new Date(b.due_at);
  let html = GROUPS.filter(([k]) => by[k]?.length).map(([k, label]) => {
    const list = k === "none" ? by[k] : by[k].sort(sortDue);
    return `<section class="group ${k}"><h3>${label} <span class="n">${list.length}</span></h3><ul class="list">${list.map(itemHTML).join("")}</ul></section>`;
  }).join("");
  if (by.done?.length) {
    const list = by.done.sort((a, b) => new Date(b.done_at || b.created_at) - new Date(a.done_at || a.created_at)).slice(0, 100);
    html += `<details class="group"${q ? " open" : ""}><summary>Erledigt <span class="n muted">&nbsp;${by.done.length}</span></summary><ul class="list">${list.map(itemHTML).join("")}</ul></details>`;
  }
  $("lists").innerHTML = html;
  const open = tasks.filter((t) => !t.done);
  const todayN = open.filter((t) => ["overdue", "today"].includes(groupOf(t))).length;
  $("summary").textContent = open.length ? `${open.length} offen · ${todayN} heute fällig` : "Keine offenen Aufgaben";
  $("empty").hidden = shown.some((t) => !t.done) || q !== "";
}

let lastError = "";
async function reload() {
  try { tasks = await store.list(); lastError = ""; render(); setOffline(false); }
  catch (e) {
    console.error(e);
    let tok = "kein Login-Token";
    let hasSession = false;
    try { const { data } = await sb.auth.getSession(); hasSession = !!data.session; if (hasSession) tok = "Login-Token vorhanden"; } catch {}
    if (CLOUD && !hasSession) { await forceRelogin([e?.code, e?.message].filter(Boolean).join(' ')); return; }
    lastError = [e?.code, e?.message || String(e), e?.hint, tok].filter(Boolean).join(" · ");
    try { tasks = JSON.parse(localStorage.getItem("aufgaben.cache")) || tasks; } catch {}
    render(); setOffline(true);
  }
}
function setOffline(off) {
  const b = $("banner");
  if (!CLOUD) { b.hidden = false; b.className = "banner"; b.textContent = "Vorschau: Aufgaben werden nur auf diesem Gerät gespeichert. Abgleich und Erinnerungen folgen nach der Einrichtung."; return; }
  b.hidden = !off; b.className = "banner warn";
  b.textContent = navigator.onLine === false ? "Keine Verbindung. Du siehst den letzten Stand; Änderungen gehen erst wieder mit Internet."
    : "Die Aufgaben konnten nicht geladen werden." + (lastError ? " Technische Details: " + lastError : "");
}

let toastTimer;
function toast(text, undo) {
  const el = $("toast");
  el.innerHTML = `<span>${esc(text)}</span>${undo ? '<button type="button">Rückgängig</button>' : ""}`;
  el.hidden = false;
  if (undo) el.querySelector("button").onclick = () => { el.hidden = true; undo(); };
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (el.hidden = true), 5000);
}
const fail = (e) => { console.error(e); toast("Hat nicht geklappt. Bitte nochmal versuchen."); };

/* ---------- Aufgaben anlegen ---------- */
function fillRemind(sel, val) {
  sel.innerHTML = REMIND.map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
  sel.value = val ?? "";
}
fillRemind($("qRemind"), "");
const CHIPS = [["Heute", 0], ["Morgen", 1], ["In 1 Woche", 7]];
$("chips").innerHTML = CHIPS.map(([l, n]) => `<button type="button" class="chip" data-days="${n}">${l}</button>`).join("");
$("chips").addEventListener("click", (e) => {
  const b = e.target.closest(".chip"); if (!b) return;
  const on = !b.classList.contains("on");
  document.querySelectorAll(".chip").forEach((c) => c.classList.remove("on"));
  if (on) { b.classList.add("on"); $("qDate").value = ymd(addDays(new Date(), +b.dataset.days)); if (!$("qRemind").value) $("qRemind").value = "0"; }
  else $("qDate").value = "";
});
$("qDate").addEventListener("change", () => {
  document.querySelectorAll(".chip").forEach((c) => c.classList.remove("on"));
  if ($("qDate").value && !$("qRemind").value) $("qRemind").value = "0";
});

$("quickAdd").addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = $("qTitle").value.trim();
  if (!title) { $("qTitle").focus(); return; }
  const due = toISO($("qDate").value, $("qTime").value);
  const rem = $("qRemind").value;
  const row = { title, due_at: due, remind_minutes: due && rem !== "" ? Number(rem) : null };
  $("qTitle").value = ""; $("qDate").value = ""; $("qTime").value = ""; $("qRemind").value = "";
  document.querySelectorAll(".chip").forEach((c) => c.classList.remove("on"));
  try { const saved = await store.insert(row); tasks.push(saved); render(); }
  catch (err) { $("qTitle").value = title; fail(err); }
  $("qTitle").focus();
});
$("search").addEventListener("input", (e) => { query = e.target.value; render(); });

/* ---------- Abhaken, bearbeiten, löschen ---------- */
$("lists").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-act]"); if (!btn) return;
  const id = btn.closest(".item").dataset.id;
  const t = tasks.find((x) => x.id === id); if (!t) return;
  if (btn.dataset.act === "toggle") {
    const done = !t.done;
    t.done = done; t.done_at = done ? new Date().toISOString() : null; render();
    try {
      await store.update(id, { done });
      if (done) toast("Erledigt ✓", async () => { t.done = false; render(); await store.update(id, { done: false }).catch(fail); });
    } catch (err) { t.done = !done; render(); fail(err); }
  } else openEdit(t);
});

let editing = null;
function openEdit(t) {
  editing = t;
  $("eTitle").value = t.title; $("eNotes").value = t.notes || "";
  const d = t.due_at ? new Date(t.due_at) : null;
  $("eDate").value = d ? ymd(d) : ""; $("eTime").value = d ? hm(d) : "";
  fillRemind($("eRemind"), t.remind_minutes === null || t.remind_minutes === undefined ? "" : String(t.remind_minutes));
  $("editDlg").showModal();
}
$("eCancel").onclick = () => $("editDlg").close();
$("editForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const title = $("eTitle").value.trim(); if (!title) return $("eTitle").focus();
  const due = toISO($("eDate").value, $("eTime").value);
  const rem = $("eRemind").value;
  const patch = { title, notes: $("eNotes").value, due_at: due, remind_minutes: due && rem !== "" ? Number(rem) : null };
  $("editDlg").close();
  const before = { ...editing };
  Object.assign(editing, patch); render();
  try { await store.update(editing.id, patch); } catch (err) { Object.assign(editing, before); render(); fail(err); }
});
$("eDelete").onclick = async () => {
  const t = editing; $("editDlg").close();
  tasks = tasks.filter((x) => x.id !== t.id); render();
  try {
    await store.remove(t.id);
    toast("Gelöscht", async () => {
      const { id, title, notes, due_at, remind_minutes, done } = t;
      try { const back = await store.insert({ id, title, notes, due_at, remind_minutes, done }); tasks.push(back); render(); } catch (err) { fail(err); }
    });
  } catch (err) { tasks.push(t); render(); fail(err); }
};

/* ---------- Einstellungen, Push, E-Mail ---------- */
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const pushSupported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

function b64ToBytes(b64) {
  const s = (b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
async function currentSub() {
  if (!pushSupported) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
async function refreshPushUI() {
  const st = $("pushState"), btn = $("pushBtn");
  $("iosHint").hidden = !(isIOS && !standalone);
  if (!CLOUD || !CONFIG.vapidPublicKey) { st.textContent = "Wird nach der Einrichtung freigeschaltet."; btn.disabled = true; return; }
  if (!pushSupported) { st.textContent = isIOS ? "Erst nach Installation auf dem Home-Bildschirm möglich." : "Dieser Browser kann keine Push-Nachrichten."; btn.disabled = true; return; }
  if (Notification.permission === "denied") { st.textContent = "Im Browser blockiert. Bitte in den Website-Einstellungen erlauben."; btn.disabled = true; return; }
  const sub = await currentSub();
  st.textContent = sub ? "Auf diesem Gerät aktiv." : "Auf diesem Gerät aus.";
  btn.textContent = sub ? "Ausschalten" : "Aktivieren";
  btn.disabled = false;
}
$("pushBtn").onclick = async () => {
  try {
    const existing = await currentSub();
    if (existing) {
      await sb.from("push_subscriptions").delete().eq("endpoint", existing.endpoint);
      await existing.unsubscribe();
      toast("Push auf diesem Gerät ausgeschaltet");
    } else {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { toast("Ohne Erlaubnis gibt es keine Push-Nachrichten."); return refreshPushUI(); }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(CONFIG.vapidPublicKey) });
      const j = sub.toJSON();
      const { error } = await sb.from("push_subscriptions").upsert({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, device: navigator.userAgent.slice(0, 200) });
      if (error) throw error;
      toast("Push ist aktiv 🔔");
    }
  } catch (err) { fail(err); }
  refreshPushUI();
};
$("mailToggle").onchange = async (e) => {
  if (!CLOUD) return;
  const { error } = await sb.from("user_settings").upsert({ user_id: user.id, email_enabled: e.target.checked, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  if (error) { e.target.checked = !e.target.checked; fail(error); } else toast(e.target.checked ? "E-Mail-Erinnerung an" : "E-Mail-Erinnerung aus");
};
$("testBtn").onclick = async () => {
  if (!CLOUD) return toast("Geht erst nach der Einrichtung.");
  $("testBtn").disabled = true;
  try {
    const { data, error } = await sb.functions.invoke("send-reminders", { body: { test: true } });
    if (error) throw error;
    const r = data?.result || {};
    const parts = [];
    if (r.push) parts.push(r.push.sent ? `Push an ${r.push.sent} Gerät(e)` : "kein Push-Gerät aktiv");
    if (r.mail) parts.push(r.mail.sent ? "E-Mail verschickt" : "E-Mail fehlgeschlagen");
    toast(parts.join(" · ") || "Gesendet");
  } catch (err) { fail(err); }
  $("testBtn").disabled = false;
};
$("settingsBtn").onclick = async () => {
  $("mailAddr").textContent = CLOUD ? `An ${user?.email || ""}` : "Wird nach der Einrichtung freigeschaltet.";
  $("mailToggle").disabled = !CLOUD; $("testBtn").disabled = !CLOUD; $("logoutBtn").hidden = !CLOUD;
  if (CLOUD) {
    const { data } = await sb.from("user_settings").select("email_enabled").eq("user_id", user.id).maybeSingle();
    $("mailToggle").checked = data ? data.email_enabled : true;
  }
  const ih = $("installHint");
  ih.hidden = standalone || isIOS || !installEvt;
  ih.innerHTML = 'Als App installieren? <button class="btn ghost" id="installBtn" style="margin-left:8px">Installieren</button>';
  if (!ih.hidden) $("installBtn").onclick = async () => { installEvt.prompt(); installEvt = null; ih.hidden = true; };
  refreshPushUI();
  $("setDlg").showModal();
};
$("setClose").onclick = () => $("setDlg").close();
$("logoutBtn").onclick = async () => { $("setDlg").close(); await sb.auth.signOut(); };
let installEvt = null;
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installEvt = e; });

/* ---------- Anmeldung ---------- */
let recovery = false;
function show(screen) { $("login").hidden = screen !== "login"; $("main").hidden = screen !== "main"; }
function loginMsg(text, err = false) { $("loginMsg").textContent = text; $("loginMsg").className = "msg" + (err ? " err" : ""); }
const creds = () => ({ email: $("email").value.trim(), password: $("password").value });
const germanErr = (e) => {
  const m = String(e?.message || e);
  if (/invalid login/i.test(m)) return "E-Mail oder Passwort stimmt nicht.";
  if (/not confirmed/i.test(m)) return "Bitte bestätige zuerst deine E-Mail (Link im Postfach).";
  if (/already registered/i.test(m)) return "Diese E-Mail hat schon ein Konto. Bitte anmelden.";
  if (/at least|password/i.test(m)) return "Das Passwort braucht mindestens 8 Zeichen.";
  return "Hat nicht geklappt: " + m;
};
$("loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const { email, password } = creds();
  if (recovery) {
    const { error } = await sb.auth.updateUser({ password });
    if (error) return loginMsg(germanErr(error), true);
    recovery = false; $("loginBtn").textContent = "Anmelden"; toast("Neues Passwort gespeichert"); return start();
  }
  if (!email || !password) return loginMsg("Bitte E-Mail und Passwort eingeben.", true);
  loginMsg("Einen Moment …");
  try { await sb.auth.signOut({ scope: "local" }); } catch {}
  const { error } = await sb.auth.signInWithPassword({ email, password });
  if (error) loginMsg(germanErr(error), true);
});
$("signupBtn").onclick = async () => {
  const { email, password } = creds();
  if (!email || password.length < 8) return loginMsg("E-Mail eingeben und ein Passwort mit mindestens 8 Zeichen wählen.", true);
  const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } });
  if (error) return loginMsg(germanErr(error), true);
  if (!data.session) loginMsg("Fast geschafft: Bitte klicke auf den Link in der E-Mail, die wir dir gerade geschickt haben.");
};
$("resetBtn").onclick = async () => {
  const { email } = creds();
  if (!email) return loginMsg("Bitte erst deine E-Mail eingeben.", true);
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  loginMsg(error ? germanErr(error) : "Wir haben dir einen Link zum Zurücksetzen geschickt.", !!error);
};

// Alte oder ungültige Anmeldung im Browser: aufräumen und zum Anmeldebildschirm
const authLog = [];
function storageOk() { try { localStorage.setItem("aufgaben.test", "1"); const ok = localStorage.getItem("aufgaben.test") === "1"; localStorage.removeItem("aufgaben.test"); return ok; } catch { return false; } }
async function forceRelogin(reason = "") {
  let keys = 0; try { keys = Object.keys(localStorage).filter((k) => k.startsWith("sb-")).length; } catch {}
  const diag = `Grund: ${reason || "–"} · Speicher: ${storageOk() ? "ok" : "gesperrt"} · sb-Einträge: ${keys} · Ablauf: ${authLog.slice(-6).join(" → ")}`;
  try { await sb.auth.signOut({ scope: "local" }); } catch {}
  try { for (const k of Object.keys(localStorage)) if (k.startsWith("sb-") && k.endsWith("-auth-token")) localStorage.removeItem(k); } catch {}
  user = null; tasks = [];
  if (channel) { sb.removeChannel(channel); channel = null; }
  show("login"); loginMsg("Bitte melde dich neu an. (" + diag + ")");
}

let channel = null;
async function start() {
  show("main");
  await reload();
  if (CLOUD && !channel) {
    channel = sb.channel("tasks-sync")
      .on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, debounce(reload, 300))
      .subscribe();
    sb.from("user_settings").upsert({ user_id: user.id, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }, { onConflict: "user_id", ignoreDuplicates: false })
      .then(({ error }) => error && console.warn(error));
  }
}
function debounce(fn, ms) { let t; return () => { clearTimeout(t); t = setTimeout(fn, ms); }; }

document.addEventListener("visibilitychange", () => { if (!document.hidden && (user || !CLOUD)) reload(); });
addEventListener("online", () => (user || !CLOUD) && reload());
setInterval(() => !document.hidden && render(), 60_000); // "überfällig" aktuell halten

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(console.error);

async function boot() {
  if (!CLOUD) { setOffline(false); return start(); }
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.2/+esm");
  sb = createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey);
  sb.auth.onAuthStateChange((event, session) => {
    authLog.push(event + (session ? "+" : "-"));
    if (event === "PASSWORD_RECOVERY") {
      recovery = true; show("login"); $("email").value = session?.user?.email || "";
      $("loginBtn").textContent = "Neues Passwort speichern"; loginMsg("Bitte neues Passwort eingeben.");
      return;
    }
    const was = user?.id; user = session?.user || null;
    if (recovery) return;
    if (user && was !== user.id) setTimeout(start, 0);
    if (!user) { show("login"); tasks = []; if (channel) { sb.removeChannel(channel); channel = null; } }
  });
  const { data } = await sb.auth.getSession();
  user = data.session?.user || null;
  if (!user) { show("login"); return; }
  const check = await sb.auth.getUser();
  if (check.error && [401, 403].includes(check.error.status)) await forceRelogin("Server kennt Anmeldung nicht: " + check.error.message);
}
boot().catch((e) => { console.error(e); show("login"); loginMsg("Die App konnte nicht starten. Bitte Internet prüfen und neu laden.", true); });
