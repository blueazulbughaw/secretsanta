/* Secret Santa SPA — hash router + pages. No frameworks, no build step. */

// "Larger text on this device" (Settings). Set before the first render so the
// page never jumps from small to large.
const LARGE_TEXT_KEY = "largeText";
document.documentElement.classList.toggle("large-text", localStorage.getItem(LARGE_TEXT_KEY) === "1");

const $app = document.getElementById("app");
const $title = document.getElementById("pageTitle");
const $topbar = document.getElementById("topbar");
const $bell = document.getElementById("bellBtn");
const $badge = document.getElementById("bellBadge");
const $sidebar = document.getElementById("sidebar");
const $sidebarOverlay = document.getElementById("sidebarOverlay");
const $menuBtn = document.getElementById("menuBtn");
const $shell = document.getElementById("shell");
const $lightbox = document.getElementById("lightbox");
const $lightboxImg = document.getElementById("lightboxImg");
const $lightboxClose = document.getElementById("lightboxClose");
const $installBanner = document.getElementById("installBanner");
const $installBannerText = document.getElementById("installBannerText");
const $installBtn = document.getElementById("installBtn");
const $installDismissBtn = document.getElementById("installDismissBtn");

let ME = null;          // { user, families }
let FAMILY = null;      // active family {id, name, role}
let PENDING_JOIN_CODE = null;
let PENDING_JOIN_CLAN_NAME = null;   // set once confirmOrFixJoinCode/pageJoinClan has looked up PENDING_JOIN_CODE
let JOIN_NOTICE = null;   // {text, ok}: shown on the first page after a registration link is used by an existing account
let IS_REGISTER_ENTRY = false;
let IS_ADMIN_ENTRY = false;    // opened /ss-admin, the app admin's own sign-in
let _otpAbortController = null;  // see startOtpAutofill() below

(function captureEntryIntent() {
  // Support both hash-based (#/join/CODE, #/register) and plain-path
  // (/join/CODE, /register) URLs, since people type or paste either form -
  // the server serves the same SPA shell for any path either way.
  const hashPath = location.hash.replace(/^#/, "");
  const plainPath = location.pathname.replace(/\/+$/, "") || "/";

  const hashJoin = hashPath.match(/^\/join\/([A-Za-z0-9]+)$/i);
  const plainJoin = plainPath.match(/^\/join\/([A-Za-z0-9]+)$/i);
  const joinMatch = hashJoin || plainJoin;
  if (joinMatch) {
    PENDING_JOIN_CODE = joinMatch[1].toUpperCase();
    if (hashJoin) history.replaceState(null, "", location.pathname + location.search);
  }
  if (hashPath === "/register" || plainPath === "/register") {
    IS_REGISTER_ENTRY = true;
  }
  if (hashPath === "/ss-admin" || plainPath === "/ss-admin") {
    IS_ADMIN_ENTRY = true;
  }
})();

// ---------- "install this app" prompt ----------
// Registered at top level (not inside boot() or any page function) so it's listening
// from the very first moment the page loads - Chrome can fire beforeinstallprompt early,
// and the event is only ever delivered once; missing it means no install button all
// session. Lives outside #app (see index.html) so it survives every page navigation
// instead of being wiped by render().
(function installPrompt() {
  const DISMISS_KEY = "installBannerDismissed";
  let dismissedRecently = false;
  try { dismissedRecently = localStorage.getItem(DISMISS_KEY) === "1"; } catch (_) {}

  function dismiss() {
    $installBanner.hidden = true;
    try { localStorage.setItem(DISMISS_KEY, "1"); } catch (_) {}
  }
  $installDismissBtn.onclick = dismiss;

  // Android/Chrome: Chrome decides it's installable and offers to hand us the prompt -
  // e.preventDefault() stops Chrome's own banner so this one is the only one shown.
  let deferredPrompt = null;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
    if (dismissedRecently) return;
    $installBannerText.textContent = "Install Secret Santa on your phone for quick access.";
    $installBtn.hidden = false;
    $installBanner.hidden = false;
  });
  $installBtn.onclick = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    await deferredPrompt.userChoice;
    deferredPrompt = null;   // each prompt() only works once
    $installBanner.hidden = true;
  };
  window.addEventListener("appinstalled", () => { $installBanner.hidden = true; });

  // iOS Safari never fires beforeinstallprompt - there's no programmatic install at all,
  // just Share > Add to Home Screen - so this is a static hint instead of a real button.
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const isStandalone = window.navigator.standalone === true
    || window.matchMedia("(display-mode: standalone)").matches;
  if (isIOS && !isStandalone && !dismissedRecently) {
    $installBannerText.textContent = 'Install Secret Santa: tap Share, then "Add to Home Screen."';
    $installBanner.hidden = false;   // installBtn stays hidden - nothing to tap-to-install here
  }
})();

// ---------- helpers ----------
function esc(s) {
  const d = document.createElement("div");
  d.textContent = s == null ? "" : String(s);
  return d.innerHTML;
}
// Turns what someone typed into a full http(s) link ("amazon.com/x" becomes
// "https://amazon.com/x"). Returns "" for nothing, or null when it isn't a valid
// web link. Mirrors normalize_link_url on the server.
// Mirrors normalize_link_url() in app/utils.py: only plain http(s) links to a real-looking
// host name; no other schemes, user:password@, bare words, IP addresses or localhost.
const URL_HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/i;
function normalizeUrl(raw) {
  let url = (raw || "").trim();
  if (!url) return "";
  if (url.length > 500 || /[\s<>"'`\\{}|^\x00-\x1f\x7f]/.test(url)) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) {
    if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(url)) return null;   // mailto:, javascript: ...
    url = "https://" + url.replace(/^\/+/, "");
  }
  let u;
  try { u = new URL(url); } catch (_) { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || url.split("/")[2].includes("@")
      || u.hostname.length > 253 || !URL_HOST_RE.test(u.hostname)) return null;
  return url;
}
const LINK_HELP = "Please enter a valid web link, like https://www.example.com/item";

const MAX_PHOTO_MB = 8;
const MAX_FAVORITE_COLORS = 8;  // matches MAX_FAVORITE_COLORS in app/utils.py
function photoTooBig(file) { return !!file && file.size > MAX_PHOTO_MB * 1024 * 1024; }
const PHOTO_TOO_BIG = `Photos must be smaller than ${MAX_PHOTO_MB}MB.`;

// An archived (completed) event can still be looked at, but nothing in it can change.
const ARCHIVED_NOTE = "📦 This event is archived, so everything here is view-only.";
const archivedBanner = () => alertBox(ARCHIVED_NOTE, true);

function h(html) { const t = document.createElement("template"); t.innerHTML = html.trim(); return t.content; }
// card: put the whole page in one white card (forms, threads); pages made of
// several sections build their own cards instead.
// Message boxes start at 4 lines and grow with what's typed (up to about 12 lines)
document.addEventListener("input", (e) => {
  const t = e.target;
  if (!t.classList || !t.classList.contains("msg-box")) return;
  t.style.height = "auto";
  t.style.height = Math.min(t.scrollHeight + 2, 320) + "px";
});
function render(title, html, { wide = false, card = false } = {}) {
  // Leaving whatever page was listening for a texted code (see startOtpAutofill) -
  // stop listening so it doesn't resolve into a page that no longer has a #code field.
  if (_otpAbortController) { _otpAbortController.abort(); _otpAbortController = null; }
  $title.textContent = title;
  $app.classList.toggle("wide", wide);
  $app.innerHTML = "";
  if (card && typeof html === "string") html = `<div class="card page-card">${html}</div>`;
  $app.append(typeof html === "string" ? h(html) : html);
  window.scrollTo(0, 0);
}

const NAV = [
  { key: "dashboard", label: "My Dashboard", href: "/" },
  { key: "profile", label: "My Profile", href: "/profile" },
  { key: "events", label: "Events", href: "/events" },
  { key: "wishlist", label: "My Wishlist", href: "/wishlist" },
  { key: "messages", label: "My Messages", href: "/messages" },
  { key: "admin", label: "Manage My Clan", href: "/admin", adminOnly: true, children: [
    { key: "members", href: "/admin/members", label: "Members" },
    { key: "groups", href: "/admin/groups", label: "Households", households: true },
    { key: "manage-events", href: "/admin/events", label: "Manage Events" },
    { key: "announce", href: "/admin/announce", label: "Post Announcement" },
    { key: "tutorials", href: "/admin/tutorials", label: "Admin Tutorials" },
  ] },
  { key: "app-admin", label: "App Admin", href: "/app-admin", appAdminOnly: true, children: [
    { key: "app-clans", href: "/app-admin", label: "All Clans" },
    { key: "app-events", href: "/app-admin/events", label: "All Events" },
    { key: "app-users", href: "/app-admin/users", label: "All Users" },
  ] },
  // bottom: kept together at the foot of the menu, just above Sign Out
  { key: "settings", label: "Settings", href: "/settings", bottom: true },
  { key: "help", label: "Help & FAQ", href: "/help", bottom: true },
];

function navHref(item) {
  return item.href;
}
function navChildHtml(item, activePath) {
  const href = navHref(item);
  if (!href) return `<span class="nav-link nav-child nav-disabled">${esc(item.label)}</span>`;
  return `<a href="#${href}" class="nav-link nav-child ${activePath === href ? "active" : ""}">${esc(item.label)}</a>`;
}
// This clan doesn't use households (Clan rules > "Don't use households", e.g. a group of
// friends): nothing in the app mentions them.
const noHouses = () => !!(FAMILY && FAMILY.skip_households);

function navItemHtml(item, activePath) {
  const href = navHref(item);
  if (item.children) {
    if (!href) return `<span class="nav-link nav-disabled">${esc(item.label)}</span>`;
    const children = item.children.filter(c => !(c.households && noHouses()));
    const childHrefs = children.map(navHref);
    const isActive = activePath === href || childHrefs.some(h => h && activePath === h);
    const kids = children.map(c => navChildHtml(c, activePath)).join("");
    return `
      <div class="nav-group ${isActive ? "expanded" : ""}">
        <a href="#${href}" class="nav-link nav-parent ${isActive ? "active" : ""}">
          <span>${esc(item.label)}</span><span class="nav-caret">${isActive ? "▾" : "▸"}</span>
        </a>
        <div class="nav-children">${kids}</div>
      </div>`;
  }
  if (!href) return `<span class="nav-link nav-disabled">${esc(item.label)}</span>`;
  return `<a href="#${href}" class="nav-link ${activePath === href ? "active" : ""}">${esc(item.label)}</a>`;
}
function renderSidebar(activePath) {
  const noClan = !FAMILY && !ME.user.is_app_admin;   // signed in, not in a clan yet
  const shown = NAV.filter(i => FAMILY
      ? (!i.adminOnly || FAMILY.role === "admin") && (!i.appAdminOnly || ME.user.is_app_admin)
      : noClan ? !i.adminOnly && !i.appAdminOnly : i.appAdminOnly);
  const items = shown.filter(i => !i.bottom).map(i => navItemHtml(i, activePath)).join("");
  const bottomItems = shown.filter(i => i.bottom).map(i => navItemHtml(i, activePath)).join("");
  const brand = noClan ? `<div class="sidebar-brand">Secret Santa</div>`
    : !FAMILY ? `<div class="sidebar-brand">App Admin</div>`
    : ME.families.length > 1
    ? `<div class="sidebar-brand clan-switch">
         <label for="clanSwitch">Clan</label>
         <select id="clanSwitch">${ME.families.map(f =>
           `<option value="${f.id}" ${f.id === FAMILY.id ? "selected" : ""}>${esc(f.name)}</option>`).join("")}</select>
       </div>`
    : `<div class="sidebar-brand">${esc(FAMILY.name)}</div>`;
  $sidebar.innerHTML = `
    ${brand}
    <div class="nav-scroll">${items}</div>
    <div class="nav-bottom">${bottomItems}
      <a href="#" id="logoutLink" class="nav-link nav-logout">Sign Out</a>
    </div>
  `;
  document.getElementById("logoutLink").onclick = async (e) => {
    e.preventDefault();
    await signOut();
  };
  $sidebar.querySelectorAll("a.nav-link").forEach(a => a.addEventListener("click", closeSidebar));
  const clanSwitch = document.getElementById("clanSwitch");
  if (clanSwitch) clanSwitch.onchange = () => switchClan(clanSwitch.value);
}
// Two modes, one menu button: on phones the sidebar is an off-canvas drawer
// (open/close); on desktop it collapses so the content fills the whole page,
// and that choice is remembered.
const MOBILE_MQ = window.matchMedia("(max-width: 780px)");
function syncMenuBtn() {
  const expanded = MOBILE_MQ.matches
    ? $sidebar.classList.contains("open")
    : !$shell.classList.contains("sidebar-collapsed");
  $menuBtn.setAttribute("aria-expanded", expanded ? "true" : "false");
}
function openSidebar() {
  $sidebar.classList.add("open"); $sidebarOverlay.classList.add("open");
  document.body.classList.add("drawer-open"); syncMenuBtn();
}
function closeSidebar() {
  $sidebar.classList.remove("open"); $sidebarOverlay.classList.remove("open");
  document.body.classList.remove("drawer-open"); syncMenuBtn();
}
function setSidebarCollapsed(collapsed) {
  $shell.classList.toggle("sidebar-collapsed", collapsed);
  try { localStorage.setItem("sidebarCollapsed", collapsed ? "1" : "0"); } catch (_) {}
  syncMenuBtn();
}
function toggleSidebar() {
  if (MOBILE_MQ.matches) $sidebar.classList.contains("open") ? closeSidebar() : openSidebar();
  else setSidebarCollapsed(!$shell.classList.contains("sidebar-collapsed"));
}
function restoreSidebarState() {
  let collapsed = false;
  try { collapsed = localStorage.getItem("sidebarCollapsed") === "1"; } catch (_) {}
  $shell.classList.toggle("sidebar-collapsed", collapsed);
  syncMenuBtn();
}
MOBILE_MQ.addEventListener("change", closeSidebar);

function openLightbox(url) { $lightboxImg.src = url; $lightbox.hidden = false; }
function closeLightbox() { $lightbox.hidden = true; $lightboxImg.src = ""; }
document.addEventListener("click", (e) => {
  const trigger = e.target.closest("[data-photo]");
  if (trigger) { openLightbox(trigger.dataset.photo); return; }
  if (e.target === $lightbox) closeLightbox();
});
$lightboxClose.onclick = closeLightbox;
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeLightbox(); });
function alertBox(msg, ok = false) {
  return `<div class="alert ${ok ? "alert-ok" : "alert-error"}" role="alert">${esc(msg)}</div>`;
}
function showError(e) {
  const el = document.getElementById("msg");
  if (el) el.innerHTML = alertBox(e.message);
  else window.alert(e.message);
}
function go(hash) { location.hash = hash; }

// ---------- notifications on this device (Web Push) ----------
// Sent by services/push_service.py, shown by sw.js. iPhones/iPads only allow it in the app
// added to the Home Screen (iOS 16.4+); in Safari itself there's no PushManager at all.
const PUSH_SUPPORTED = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
const IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
function b64urlToBytes(s) {
  const raw = atob((s + "=".repeat((4 - s.length % 4) % 4)).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}
// The service worker is served at /sw.js (scope: the whole app). register() hands back the
// existing registration, waiting for a brand-new one to activate.
async function pushRegistration() {
  const reg = await navigator.serviceWorker.register("/sw.js");
  if (reg.active) return reg;
  const sw = reg.installing || reg.waiting;
  await new Promise(res => sw.addEventListener("statechange", () => { if (sw.state === "activated") res(); }));
  return reg;
}
async function currentPushSub() {
  if (!PUSH_SUPPORTED) return null;
  return (await pushRegistration()).pushManager.getSubscription();
}
async function turnOnPush() {
  const { public_key } = await api.get("/push/key");
  if (!public_key) throw new Error("Notifications aren't set up on this site yet.");
  if (await Notification.requestPermission() !== "granted") {
    throw new Error("Notifications weren't allowed. To turn them on, allow them for this site in your browser's settings.");
  }
  const reg = await pushRegistration();
  let sub;
  try {
    sub = await reg.pushManager.getSubscription()
      || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(public_key) });
  } catch (_) {  // the browser's own message ("Registration failed - ...") means nothing to anyone
    throw new Error("This device couldn't turn on notifications. Please try again, or use Chrome or Safari.");
  }
  await api.post("/push/subscribe", sub.toJSON());
  await dropOldPushRegistration();
}
// The worker used to live at /static/sw.js (scope /static/). Its subscription is moved to the
// new one - no prompt, the permission is already there - and then it's removed. If the move
// fails the old one is kept, so the device keeps getting notifications meanwhile.
async function oldPushRegistration() {
  const reg = await navigator.serviceWorker.getRegistration("/static/");
  return reg && new URL(reg.scope).pathname === "/static/" ? reg : null;
}
async function dropOldPushRegistration() {
  const old = await oldPushRegistration();
  if (!old) return;
  const sub = await old.pushManager.getSubscription();
  if (sub) {
    await api.post("/push/unsubscribe", { endpoint: sub.endpoint }).catch(() => {});
    await sub.unsubscribe().catch(() => {});
  }
  await old.unregister();
}
async function movePushToNewWorker() {
  const old = await oldPushRegistration();
  if (!old) return;
  if (await old.pushManager.getSubscription()) {
    const { public_key } = await api.get("/push/key");
    const reg = await pushRegistration();
    const sub = await reg.pushManager.getSubscription()
      || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToBytes(public_key) });
    await api.post("/push/subscribe", sub.toJSON());
  }
  await dropOldPushRegistration();
}
async function sendTestPush() {
  await api.post("/push/test", {});
}
async function turnOffPush() {
  const sub = await currentPushSub();
  if (!sub) return;
  await api.post("/push/unsubscribe", { endpoint: sub.endpoint });
  await sub.unsubscribe();
}
// On every sign-in: a device that already allows notifications is (re)linked to whoever
// signed in on it, so the server's list stays right. Silent - never asks for permission.
async function resyncPush() {
  try {
    if (!PUSH_SUPPORTED || Notification.permission !== "granted") return;
    try { await movePushToNewWorker(); } catch (_) {}
    const sub = await currentPushSub();
    if (sub) await api.post("/push/subscribe", sub.toJSON());
  } catch (_) {}
}
// Signing out stops this device getting that person's notifications (the browser keeps
// its permission, so the next person to sign in here is linked by resyncPush).
async function signOut() {
  try {
    const sub = await currentPushSub();
    if (sub) await api.post("/push/unsubscribe", { endpoint: sub.endpoint });
  } catch (_) {}
  await api.post("/auth/logout");
  location.reload();
}
// Settings' "Notifications on this device" card
async function wirePushCard() {
  const state = document.getElementById("pushState");
  const btn = document.getElementById("pushBtn");
  const testBtn = document.getElementById("pushTestBtn");
  const msg = (text, ok) => { document.getElementById("pushMsg").innerHTML = text ? alertBox(text, ok) : ""; };
  const show = async () => {
    btn.hidden = true;
    testBtn.hidden = true;
    if (!PUSH_SUPPORTED) {
      state.innerHTML = IS_IOS
        ? `<p>On an iPhone or iPad, first add Secret Santa to your Home Screen (tap <strong>Share</strong>, then <strong>Add to Home Screen</strong>). Open it from there and turn this on.</p>`
        : `<p>This browser can't show notifications.</p>`;
      return;
    }
    if (Notification.permission === "denied") {
      state.innerHTML = `<p>Notifications are blocked for this site. Allow them in your browser's settings, then come back here.</p>`;
      return;
    }
    const on = !!(await currentPushSub()) && Notification.permission === "granted";
    state.innerHTML = on ? `<p><strong>On</strong> for this device.${IS_IOS ? " An Apple Watch shows them too while this iPhone is locked." : ""}</p>` : "";
    btn.textContent = on ? "Turn Off Notifications" : "Turn On Notifications";
    btn.hidden = false;
    testBtn.hidden = !on;
    testBtn.onclick = async () => {
      testBtn.disabled = true;
      try {
        await sendTestPush();
        msg("Test sent. It should show up on this device in a few seconds (lock the phone to see it on your watch).", true);
      } catch (e) { msg(e.message); }
      testBtn.disabled = false;
    };
    btn.onclick = async () => {
      btn.disabled = true;
      try {
        if (on) { await turnOffPush(); msg("Notifications are off for this device.", true); }
        else { await turnOnPush(); msg("Notifications are on! You'll get them on this device.", true); }
      } catch (e) { msg(e.message); }
      btn.disabled = false;
      show();
    };
  };
  try { await show(); } catch (e) { state.innerHTML = `<p>This browser can't show notifications.</p>`; }
}

// Someone can be in more than one clan; the app shows one at a time. The one they last
// picked in the sidebar's clan switcher is remembered on this device (just a convenience -
// with nothing saved, or a clan they've since left, it falls back to their first clan).
const ACTIVE_CLAN_KEY = "activeClanId";
function rememberClan(id) {
  try { localStorage.setItem(ACTIVE_CLAN_KEY, String(id)); } catch (_) {}
}
function pickFamily() {
  // A tapped phone notification opens /?clan=ID#/... - go to the clan it's about
  const asked = Number(new URLSearchParams(location.search).get("clan"));
  if (asked) {
    history.replaceState(null, "", location.pathname + location.hash);
    if (ME.families.some(f => f.id === asked)) rememberClan(asked);
  }
  let saved = null;
  try { saved = Number(localStorage.getItem(ACTIVE_CLAN_KEY)); } catch (_) {}
  return ME.families.find(f => f.id === saved) || ME.families[0];
}
function switchClan(id) {
  const fam = ME.families.find(f => f.id === Number(id));
  if (!fam || fam === FAMILY) return;
  FAMILY = fam;
  rememberClan(fam.id);
  refreshBadge();
  // Every page is about the active clan, so start over on its dashboard
  if ((location.hash.replace(/^#/, "") || "/") === "/") navigate(); else go("/");
}

function wishThumbCell(item) {
  return item.photo_url
    ? `<button type="button" class="wish-thumb-btn" data-photo="${esc(item.photo_url)}" aria-label="View photo of ${esc(item.item_name)} full size">
         <img src="${esc(item.photo_url)}" alt="" class="wish-thumb"></button>`
    : `<div class="wish-thumb wish-thumb-empty">🎁</div>`;
}

// Profile photo, or the person's initials on their colour when they have none.
function safeColor(c) { return /^#[0-9a-fA-F]{6}$/.test(c || "") ? c : "#C0392B"; }
function initialsOf(name) {
  const parts = (name || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "?";
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
}
function avatarHtml(user, cls) {
  return user.photo_url
    ? `<img class="avatar ${cls}" src="${esc(user.photo_url)}" alt="">`
    : `<span class="avatar avatar-initials ${cls}" style="background:${safeColor(user.avatar_color)}" aria-hidden="true">${esc(initialsOf(user.display_name || user.full_name))}</span>`;
}

// Shared top of every wishlist card: small photo (if any), name, priority,
// description, and the link last. A gift's priority is its place in the list
// (`rank`, 1 = wanted most), which its owner sets by dragging.
function fmtMoney(n, cur = "USD") {
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency: cur || "USD" }).format(n); }
  catch (_) { return `${cur || ""} ${Number(n).toFixed(2)}`; }
}
// A gift's estimated price ("About $20.00 · $21.45 with tax") and, for a bundle, the
// things bundled up with it - each with its own photo, notes, link and price.
function wishPriceHtml(item) {
  const cur = item.currency;
  const own = item.bundle && item.bundle.length && item.price_estimate != null
    ? `<p class="wish-price muted">About ${esc(fmtMoney(item.price_estimate, cur))}</p>` : "";
  const parts = item.bundle && item.bundle.length ? `
    <div class="wish-bundle"><span class="wish-bundle-tag">Bundled with</span>
      ${item.bundle.map(t => `<div class="wish-bundle-thing">
        ${t.photo_url ? wishThumbCell({ photo_url: t.photo_url, item_name: t.name }) : ""}
        <div class="wish-bundle-text">
          <div class="wish-bundle-line"><strong>${esc(t.name)}</strong>${t.price != null ? `<span class="muted">${esc(fmtMoney(t.price, cur))}</span>` : ""}</div>
          ${t.description ? `<p class="wish-card-desc">${esc(t.description)}</p>` : ""}
          ${normalizeUrl(t.link_url) ? `<a class="wish-link" href="${esc(normalizeUrl(t.link_url))}" target="_blank" rel="noopener">See it online ↗</a>` : ""}
        </div></div>`).join("")}
    </div>` : "";
  const total = item.total_price != null ? `
    <p class="wish-price">${item.bundle && item.bundle.length ? "Bundle about" : "About"} <strong>${esc(fmtMoney(item.total_price, cur))}</strong>${item.price_with_tax != null ? ` <span class="muted">· ${esc(fmtMoney(item.price_with_tax, cur))} with tax</span>` : ""}</p>` : "";
  return own + parts + total;
}
function wishCardBody(item, rank) {
  return `
    <div class="wish-card-head">
      ${item.photo_url ? wishThumbCell(item) : ""}
      <div class="wish-card-title">
        <strong>${esc(item.item_name)}</strong>
        <span class="wish-priority">Priority ${rank}</span>
      </div>
    </div>
    ${item.description ? `<p class="wish-card-desc">${esc(item.description)}</p>` : ""}
    ${normalizeUrl(item.link_url) ? `<a class="wish-link" href="${esc(normalizeUrl(item.link_url))}" target="_blank" rel="noopener">See it online ↗</a>` : ""}
    ${wishPriceHtml(item)}`;
}

// A gift as seen by someone other than its owner: the card, plus whether it's
// been bought. Owners never get is_purchased for their own items, so their own
// card just has no purchase footer. Bought cards go light grey (.bought).
function clanWishCard(item, index, readOnly = false) {
  let footer = "";
  if (item.is_purchased === undefined) footer = "";
  else if (readOnly) footer = item.is_purchased
    ? (item.extra_gift ? `<span class="muted wish-extra-gift">✓ Someone bought this as an additional gift for your giftee.</span>`
      : `<span class="tag-bought">${item.bought_by_me ? "✓ Bought by you" : "✓ Already bought"}</span>`) : "";
  else if (!item.is_purchased) footer = `<button class="btn btn-green" data-buy="${item.id}" data-purchased="1">I Bought This</button>`;
  else if (item.bought_by_me) footer = `<span class="tag-bought">✓ Bought by you</span><button class="btn btn-quiet" data-buy="${item.id}" data-purchased="0">Undo</button>`;
  else if (item.extra_gift) footer = `<span class="muted wish-extra-gift">✓ Someone bought this as an additional gift for your giftee.</span>`;
  else footer = `<span class="tag-bought">✓ Already bought</span>`;
  return `<article class="wish-card ${item.is_purchased ? "bought" : ""}">
    ${wishCardBody(item, index + 1)}
    ${footer ? `<div class="wish-card-actions">${footer}</div>` : ""}
  </article>`;
}
function clanWishGrid(items, readOnly = false) {
  return `<div class="wish-grid">${items.map((item, n) => clanWishCard(item, n, readOnly)).join("")}</div>`;
}
// Wires the "I Bought This" / "Unbought" buttons anywhere on the page.
function wireBuyButtons() {
  $app.querySelectorAll("[data-buy]").forEach(b => b.onclick = async () => {
    // Says which state it wants (not "toggle"), so a double-tap can't buy then un-buy.
    b.disabled = true;
    try {
      await api.post(`/wishlists/${b.dataset.buy}/purchase`, { purchased: b.dataset.purchased === "1" });
      navigate();
    } catch (e) {
      b.disabled = false;
      if (e.status === 409) await navigate();  // someone else just bought it - show that
      showError(e);
    }
  });
}

// My Wishlist card (own items): small photo, name/priority, description, link
// last, then Edit/Delete at the bottom. Bought or not looks exactly the same here -
// the owner never learns a gift was bought (the buyer is told if it changes).
function myWishCard(item, eventId, rank, readOnly = false) {
  const footer = readOnly ? ""
    : `<button class="btn btn-secondary" data-edit>Edit</button>
       <button class="btn btn-quiet" data-del>Delete</button>`;
  const card = h(`<article class="wish-card" data-id="${item.id}">
    ${wishCardBody(item, rank)}
    ${footer ? `<div class="wish-card-actions">${footer}</div>` : ""}
  </article>`).firstElementChild;
  if (!readOnly) {
    card.querySelector("[data-edit]").onclick = () => go(`/events/${eventId}/wishlist/${item.id}/edit`);
    card.querySelector("[data-del]").onclick = async () => {
      if (!(await askFirst("Remove this gift from your list?"))) return;
      try { await api.del(`/wishlists/${item.id}`); navigate(); }
      catch (e) { showError(e); }
    };
  }
  return card;
}

// Long-press a card (mouse or finger), then drag it to a new place; `onDrop` gets
// the cards' data-id values in their new order. A quick tap or a scroll never
// starts a drag, and the Edit / Delete buttons and links keep working.
function enableLongPressReorder(grid, onDrop) {
  const HOLD_MS = 350, MOVE_TOLERANCE = 8, EDGE = 70;
  let timer = null, dragging = null, ghost = null, start = null, offset = null, pointerId = null;
  let initialOrder = "", swallowClick = false;
  const cards = () => [...grid.querySelectorAll(":scope > .wish-card")];
  const order = () => cards().map(c => c.dataset.id);

  function beginDrag(card) {
    const r = card.getBoundingClientRect();
    dragging = card;
    offset = { x: start.x - r.left, y: start.y - r.top };
    initialOrder = order().join(",");
    ghost = card.cloneNode(true);
    ghost.classList.add("drag-ghost");
    ghost.style.width = r.width + "px";
    ghost.style.height = r.height + "px";
    document.body.append(ghost);
    card.classList.add("drag-placeholder");
    document.body.classList.add("dragging-cards");
    moveGhost(start.x, start.y);
    if (navigator.vibrate) navigator.vibrate(15);
  }
  function moveGhost(x, y) {
    ghost.style.left = (x - offset.x) + "px";
    ghost.style.top = (y - offset.y) + "px";
  }
  function onMove(e) {
    if (e.pointerId !== pointerId) return;
    if (!dragging) {   // moved before the hold finished: that's a scroll or a swipe, not a drag
      if (Math.hypot(e.clientX - start.x, e.clientY - start.y) > MOVE_TOLERANCE) stop();
      return;
    }
    e.preventDefault();
    moveGhost(e.clientX, e.clientY);
    const over = document.elementFromPoint(e.clientX, e.clientY)?.closest(".wish-card");
    if (over && over !== dragging && over.parentElement === grid) {
      const all = cards();
      if (all.indexOf(dragging) < all.indexOf(over)) over.after(dragging); else over.before(dragging);
    }
    if (e.clientY < EDGE) window.scrollBy(0, -14);
    else if (e.clientY > window.innerHeight - EDGE) window.scrollBy(0, 14);
  }
  function stop() {
    clearTimeout(timer); timer = null;
    window.removeEventListener("pointermove", onMove);
    window.removeEventListener("pointerup", onUp);
    window.removeEventListener("pointercancel", onUp);
    if (dragging) {
      dragging.classList.remove("drag-placeholder");
      ghost.remove();
      document.body.classList.remove("dragging-cards");
      dragging = ghost = null;
      swallowClick = true;   // the release can look like a click on a button underneath
      setTimeout(() => { swallowClick = false; }, 0);
    }
  }
  function onUp(e) {
    if (e.pointerId !== pointerId) return;
    const moved = dragging && order().join(",") !== initialOrder;
    stop();
    if (moved) onDrop(order());
  }

  grid.classList.add("reorderable");
  grid.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const card = e.target.closest(".wish-card");
    if (!card || card.parentElement !== grid || e.target.closest(".wish-card-actions, a")) return;
    pointerId = e.pointerId;
    start = { x: e.clientX, y: e.clientY };
    window.addEventListener("pointermove", onMove, { passive: false });
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    timer = setTimeout(() => { timer = null; beginDrag(card); }, HOLD_MS);
  });
  // Once a drag is on, stop the page from scrolling under the finger; no menu / image drag.
  grid.addEventListener("touchmove", (e) => { if (dragging) e.preventDefault(); }, { passive: false });
  grid.addEventListener("contextmenu", (e) => { if (timer || dragging) e.preventDefault(); });
  grid.addEventListener("dragstart", (e) => e.preventDefault());
  grid.addEventListener("click", (e) => { if (swallowClick) { e.stopPropagation(); e.preventDefault(); } }, true);
}

function annRowReadOnly(a) {
  const del = FAMILY.role === "admin"
    ? `<button class="icon-btn" aria-label="Delete announcement" data-del-ann="${a.id}">🗑</button>` : "";
  return `
    <tr>
      <td data-label="Title"><strong>${esc(a.title)}</strong></td>
      <td data-label="Message" class="wrap-cell">${esc(a.body)}</td>
      <td data-label="From">${esc(a.author)}</td>
      <td data-label="Date">${new Date(a.at).toLocaleDateString()}</td>
      <td data-label="" class="table-actions">${del}</td>
    </tr>`;
}
function annTable(anns) {
  return `
    <div class="table-wrap">
      <table class="data ann-table">
        <colgroup>
          <col style="width:18%"><col style="width:42%">
          <col style="width:15%"><col style="width:15%"><col style="width:10%">
        </colgroup>
        <thead><tr><th>Title</th><th>Message</th><th>From</th><th>Date</th><th></th></tr></thead>
        <tbody>${anns.map(annRowReadOnly).join("")}</tbody>
      </table>
    </div>`;
}

// The bell shows only the active clan's notifications (and ones not about any clan)
function notifUrl(path = "/notifications") {
  return FAMILY ? `${path}?family_id=${FAMILY.id}` : path;
}
async function refreshBadge() {
  try {
    const n = await api.get(notifUrl());
    $badge.hidden = n.unread === 0;
    $badge.textContent = n.unread;
    const nudge = n.items.find(i => i.type === "nudge" && !i.is_read);
    if (nudge) showNudgePopup(nudge);
  } catch (_) {}
}
// A plain "are you sure?" popup for big, hard-to-undo actions (instead of the browser's tiny
// confirm box): a title, a few lines, a red action button and Cancel. Resolves true/false.
function confirmDialog({ title, html, okLabel = "Yes", cancelLabel = "Cancel" }) {
  return new Promise(resolve => {
    const box = h(`<div class="popup-overlay" role="dialog" aria-modal="true" aria-labelledby="confirmTitle">
      <div class="popup-card popup-confirm">
        <h2 id="confirmTitle">${esc(title)}</h2>
        <div class="popup-body">${html}</div>
        <button class="btn btn-primary" data-ok>${esc(okLabel)}</button>
        <button class="btn btn-outline" data-cancel>${esc(cancelLabel)}</button>
      </div></div>`).firstElementChild;
    const done = (v) => { box.remove(); document.removeEventListener("keydown", onKey); resolve(v); };
    const onKey = (e) => { if (e.key === "Escape") done(false); };
    document.addEventListener("keydown", onKey);
    box.querySelector("[data-ok]").onclick = () => done(true);
    box.querySelector("[data-cancel]").onclick = () => done(false);
    box.onclick = (e) => { if (e.target === box) done(false); };
    document.body.append(box);
    box.querySelector("[data-cancel]").focus();   // a stray Enter/tap-through cancels
  });
}

// A plain "are you sure?" in the app's own popup (never the browser's grey confirm() box,
// which shows the site address and tiny buttons). Cancel is focused, like confirmDialog.
function askFirst(text, okLabel = "Yes") {
  return confirmDialog({ title: "Are you sure?", html: `<p>${esc(text)}</p>`, okLabel, cancelLabel: "No, Go Back" });
}

// A clan admin's "please add to your wishlist" nudge pops up over whatever page is open
// (it also arrives as a phone notification). Either button marks it read.
let nudgeShowing = false;
function showNudgePopup(n) {
  if (nudgeShowing) return;
  nudgeShowing = true;
  const box = h(`<div class="popup-overlay" role="dialog" aria-modal="true" aria-labelledby="nudgeTitle">
    <div class="popup-card">
      <div class="popup-icon">🎁</div>
      <h2 id="nudgeTitle">${esc(n.title)}</h2>
      <p>${esc(n.body || "")}</p>
      <button class="btn btn-primary" data-go>Add a Gift Idea</button>
      <button class="btn btn-quiet" data-later>Later</button>
    </div></div>`).firstElementChild;
  document.body.append(box);
  const close = async (to) => {
    box.remove(); nudgeShowing = false;
    try { await api.post(`/notifications/${n.id}/read`); } catch (_) {}
    if (to) go(to);
    refreshBadge();
  };
  box.querySelector("[data-go]").onclick = () => close(n.link_path || "/wishlist");
  box.querySelector("[data-later]").onclick = () => close(null);
  box.querySelector("[data-go]").focus();
}

// ---------- router ----------
const routes = [];
function route(pattern, fn) { routes.push({ pattern, fn }); }
// Lands on the dashboard right after signing in. Uses replaceState, not `location.hash =`,
// specifically so it does NOT fire a hashchange event: that event is wired straight to
// navigate(), which would then run concurrently with the boot() call right after this -
// racing to read the global ME before boot() has reloaded it from the now-signed-in
// /auth/me, and crashing routes that assume a signed-in ME (e.g. "Cannot read properties
// of undefined (reading 'full_name')" on the dashboard). boot() calls navigate() itself
// once ME is fresh, so this only needs to get the URL right, not route anything.
function goToDashboardAfterSignIn() {
  history.replaceState(null, "", "#/");
  boot();
}

// Pages load data before drawing, so a slow older page (e.g. the old clan's dashboard right
// after switching clans) could finish last and draw over the newer one. Each navigation
// gets a number; one that finishes after a newer one has drawn just draws the page again.
let navSeq = 0, navDrawn = 0;
async function navigate() {
  const seq = ++navSeq;
  await navigateOnce();
  if (seq < navDrawn) return navigate();
  navDrawn = Math.max(navDrawn, seq);
}
async function navigateOnce() {
  // Every route below assumes a signed-in ME (several read ME.user or FAMILY directly,
  // with no auth check of their own - boot() is normally the only gatekeeper). navigate()
  // is also wired to the hashchange event though, so anything that fires a hashchange
  // while still anonymous (e.g. a link that does `location.hash = x` before boot() has
  // ever run, or runs again, with a real session) reaches these routes straight past that
  // gatekeeper and crashes on the first ME.user access. Guard here once instead of in
  // every route, and land back on the sign-in screen instead of a crash.
  if (!ME || !ME.authenticated) { pageLogin(); return; }
  let path = location.hash.replace(/^#/, "") || "/";
  // An app admin who isn't in any clan only has All Clans (its password is changed there)
  if (!FAMILY && ME.user.is_app_admin && !path.startsWith("/app-admin")) path = "/app-admin";
  // Someone not in a clan yet: their profile and settings work as usual, the dashboard is
  // the "set up your profile, then join your clan" steps, and clan pages say to join first.
  if (!FAMILY && !ME.user.is_app_admin) {
    renderSidebar(path.replace(/^\/(events|wishlist|messages).*$/, "/$1"));
    closeSidebar();
    if (path === "/profile") return pageSecuritySetup(false, "profile");
    if (path === "/settings") return pageSecuritySetup(false, "settings");
    if (path === "/help") return pageHelp();
    if (/^\/(events|wishlist|messages)/.test(path)) return pageNeedsClan();
    if (path !== "/") { history.replaceState(null, "", "#/"); }
    return ME.pending_families.length ? pageWaitingForApproval() : pageNoFamily();
  }
  renderSidebar(path.replace(/^\/events\/\d+\/wishlist(\/.*)?$/, "/wishlist")
    .replace(/^\/events\/\d+\/messages(\/.*)?$/, "/messages")
    .replace(/^\/events\/\d+(\/.*)?$/, "/events")
    .replace(/^\/members\/\d+$/, "/admin")
    .replace(/^(\/admin\/events)\/.+$/, "$1"));
  closeSidebar();
  for (const r of routes) {
    const m = path.match(r.pattern);
    if (m) { try { await r.fn(...m.slice(1)); } catch (e) { render("Oops", alertBox(e.message)); } return; }
  }
  go("/");
}
window.addEventListener("hashchange", navigate);
$bell.onclick = () => go("/notifications");
$menuBtn.onclick = toggleSidebar;
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSidebar(); });
$sidebarOverlay.onclick = closeSidebar;

// Enter (or "Go" on a phone keyboard) in a field on the signed-out screens presses that
// screen's main button - those screens aren't <form>s, so it used to do nothing at all.
$app.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.defaultPrevented || $shell.classList.contains("authed")) return;
  const t = e.target;
  if (t.tagName !== "INPUT" || t.type === "checkbox") return;
  const btn = [...$app.querySelectorAll(".btn-primary")].find(b => b.offsetParent !== null);
  if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
});

// ---------- boot ----------
async function boot() {
  // /auth/me is a plain 200 whether or not there's a session (never a 401 here - an
  // anonymous visitor is the normal case on every page load, not an error), so this only
  // throws on a genuine network/server failure, not on "not logged in".
  try {
    ME = await api.get("/auth/me");
  } catch (_) {
    ME = { authenticated: false };
  }
  if (!ME.authenticated) {
    $topbar.hidden = true;
    $sidebar.hidden = true;
    $shell.classList.remove("authed");
    $menuBtn.hidden = true;
    // A join link (#/join/CODE) is only useful to someone who doesn't have an account yet
    // (an existing member would just sign in normally, then still has no way to add a
    // second family - a real but separate gap). Straight to the same name-confirmation
    // step pageJoinClan()'s manual entry uses, instead of a plain sign-in screen with no
    // visible way to use it - also catches a stale/bad code in a link, same as a typo'd
    // one typed by hand.
    if (IS_ADMIN_ENTRY) pageAdminLogin();
    else if (IS_REGISTER_ENTRY) pageRegisterStart();
    else if (PENDING_JOIN_CODE) confirmOrFixJoinCode(PENDING_JOIN_CODE);
    else pageLogin();
    return;
  }
  $topbar.hidden = false;
  // Set before the password/security checks below (not just the final success path) -
  // pageSecuritySetup(true) needs it for the household picker, and a brand-new account
  // that needs a password can still already have a family (e.g. an admin-added member).
  if (ME.families.length > 0) FAMILY = pickFamily();
  if (!ME.user.full_name) return pageName();
  if (ME.must_change_password) return pageForcedPasswordChange();
  if (ME.needs_security_setup) return pageSecuritySetup(true);
  // A registration link (or "Sign in to join") used by someone who already has an account:
  // ask to join that clan now, the same request a new account makes.
  if (PENDING_JOIN_CODE && !ME.user.is_app_admin) {
    const code = PENDING_JOIN_CODE;
    PENDING_JOIN_CODE = null;
    PENDING_JOIN_CLAN_NAME = null;
    if (/^\/join\//i.test(location.pathname) || /^#\/join\//i.test(location.hash)) {
      history.replaceState(null, "", "/#/");
    }
    try {
      const r = await api.post("/families/join", { join_code: code });
      JOIN_NOTICE = { text: r.message, ok: true };
      // Already in that clan: open IT, not whichever clan this device used last (the link
      // was for this clan). Still waiting for approval: stay where they were.
      if (!r.pending && r.family) rememberClan(r.family.id);
      ME = await api.get("/auth/me");
      FAMILY = ME.families.length ? pickFamily() : null;
    } catch (e) { JOIN_NOTICE = { text: e.message, ok: false }; }
  }
  // The app admin account doesn't need a clan: it lands on All Clans instead
  if (ME.families.length === 0 || IS_ADMIN_ENTRY) {
    IS_ADMIN_ENTRY = false;
    if (ME.user.is_app_admin) history.replaceState(null, "", "/#/app-admin");
  }
  restoreSidebarState();
  // Render the real page into #app FIRST, then switch the layout into "authenticated" mode
  // (reveal the sidebar, add .authed). Doing it in the other order - as this used to - flips
  // main#app's CSS out of the centered signed-out-card layout a beat before navigate()'s
  // own render() call replaces #app's content, so whatever was still sitting in #app (the
  // sign-in form, right after login) would flash misstyled: unstyled-looking, left-aligned,
  // full width, for exactly as long as that render takes.
  await navigate();
  if (JOIN_NOTICE) { $app.prepend(h(alertBox(JOIN_NOTICE.text, JOIN_NOTICE.ok))); JOIN_NOTICE = null; }
  $sidebar.hidden = false;
  $menuBtn.hidden = false;
  $shell.classList.add("authed");
  refreshBadge();
  resyncPush();
  checkLiveDraw();
}

// A password input with a show/hide eye button - used for every password field, typed-in
// or newly-created. Pass `confirm: true` to also get a matching "Confirm password" field
// right after (same id + "Confirm"); check the pair with passwordMismatchError() before
// submitting. Call wirePasswordToggles() once after render() to wire up every eye button
// currently in #app - safe to call even when a page has none.
function passwordFieldHTML(id, label, { autocomplete = "new-password", confirm = false } = {}) {
  const field = (fieldId, fieldLabel, fieldAutocomplete) => `
    <label for="${fieldId}">${esc(fieldLabel)}</label>
    <div class="password-field">
      <input id="${fieldId}" type="password" maxlength="128" autocomplete="${fieldAutocomplete}">
      <button type="button" class="password-toggle" data-pw-toggle="${fieldId}" aria-label="Show password">👁</button>
    </div>`;
  return field(id, label, autocomplete) + (confirm ? field(id + "Confirm", "Confirm Password", autocomplete) : "");
}
// Usernames (new or changed): small letters and numbers only - see new_username() in
// app/utils.py. Capitals become small as they type; a space or symbol turns the hint red.
const USERNAME_HINT = "Small letters and numbers only, no spaces. Example: lolamimi";
const USERNAME_RULE = "Usernames can only use small letters and numbers - no spaces or symbols. Example: lolamimi";
function usernameProblem(v) {
  if (/[^a-z0-9]/.test(v)) return USERNAME_RULE;
  if (v.length < 3) return "Usernames need 3 to 60 letters or numbers.";
  return null;
}
function wireUsernameField(input, hintEl) {
  input.addEventListener("input", () => {
    const pos = input.selectionStart;
    const lower = input.value.toLowerCase();
    if (lower !== input.value) { input.value = lower; input.setSelectionRange(pos, pos); }
    if (!hintEl) return;
    const bad = /[^a-z0-9]/.test(input.value);
    hintEl.textContent = bad ? USERNAME_RULE : USERNAME_HINT;
    hintEl.classList.toggle("field-warning", bad);
  });
}
function wirePasswordToggles() {
  $app.querySelectorAll("[data-pw-toggle]").forEach((btn) => {
    const input = document.getElementById(btn.dataset.pwToggle);
    btn.onclick = () => {
      const showing = input.type === "password";
      input.type = showing ? "text" : "password";
      btn.textContent = showing ? "🙈" : "👁";
      btn.setAttribute("aria-label", showing ? "Hide password" : "Show password");
    };
  });
}
// Pairs with the `confirm: true` option above - call right before submitting.
function passwordMismatchError(id) {
  const a = document.getElementById(id).value;
  const b = document.getElementById(id + "Confirm").value;
  return a !== b ? { message: "Passwords don't match. Please check both fields." } : null;
}

// ---------- auth pages ----------
// The app admin's own sign-in, at /ss-admin. Only an app admin account works here, and
// it only works here (the family sign-in refuses it) - see _password_login in api/auth.py.
function pageAdminLogin() {
  render("", `
    <div class="center" style="margin-top:2rem">
      <h2>App Admin Sign-In</h2>
      <p class="muted">For the Secret Santa app admin only.</p>
    </div>
    <label for="username">Username</label>
    <input id="username" maxlength="60" autocomplete="username" autocapitalize="none" spellcheck="false">
    ${passwordFieldHTML("password", "Password", { autocomplete: "current-password" })}
    <div id="msg"></div>
    <button class="btn btn-primary" id="loginBtn">Sign In</button>
  `);
  wirePasswordToggles();
  document.getElementById("loginBtn").onclick = async () => {
    try {
      await api.post("/auth/admin-login", {
        username: document.getElementById("username").value.trim(),
        password: document.getElementById("password").value,
      });
      boot();
    } catch (e) { showError(e); }
  };
}

// The sign-in page: an "Email | Phone number" toggle at the top (asked for by the user -
// older family members remember their phone number, not an email or a password).
//   Email side: email (or an older account's username) + password.
//   Phone side: phone number + SMS consent -> "Text Me a Sign-In Code" -> pageCodeEntry().
//     No password on this side; the texted code IS the sign-in.
// The side last used is remembered on this device (localStorage signInWith), so someone who
// signs in with their phone finds that side already open. When texted codes are off (the app
// admin's switch, GET /auth/options) there is no toggle - just the email side.
// Keep in sync with templates/_login_fallback.html (word for word).
const SIGN_IN_WITH_KEY = "signInWith";
function pageLogin(side) {
  render("", `
    <div class="center" style="margin-top:2rem">
      <div style="font-size:4rem">🎁</div>
      <h2>Welcome to Secret Santa</h2>
      <p class="muted">Family events made simple.</p>
    </div>
    <div class="signin-toggle" id="signInToggle" role="group" aria-label="Sign in with">
      <button type="button" id="withEmailBtn" aria-pressed="true">Email</button>
      <button type="button" id="withPhoneBtn" aria-pressed="false">Phone number</button>
    </div>
    <div id="emailSide">
      <label for="username">Email</label>
      <input id="username" maxlength="255" inputmode="email" autocomplete="username" autocapitalize="none" spellcheck="false">
      ${passwordFieldHTML("password", "Password", { autocomplete: "current-password" })}
      <div id="msg"></div>
      <button class="btn btn-primary" id="loginBtn">Sign In</button>
      <p class="login-link muted" id="askAdminRow" hidden>Forgot your password? Ask your clan admin to reset it.</p>
    </div>
    <div id="phoneSide" hidden>
      <p class="muted">We'll text you a one-time sign-in code. No password needed.</p>
      <label for="phone">Mobile phone number</label>
      <div class="phone-field">
        ${countrySelectHTML("phoneCountry")}
        <input id="phone" type="tel" inputmode="tel" maxlength="30" autocomplete="tel">
      </div>
      <div class="check-row" style="align-items:flex-start;margin-top:1rem">
        <input type="checkbox" id="smsConsent" style="margin-top:.3rem">
        <label for="smsConsent" style="margin:0;font-size:.85rem;font-weight:400">${SMS_CONSENT_HTML}</label>
      </div>
      <div id="phoneMsg"></div>
      <button class="btn btn-primary" id="sendCodeBtn">Text Me a Sign-In Code</button>
    </div>
    <p class="login-link">New here? <a href="#" id="joinClanBtn">Join with a clan code</a></p>

    <p class="muted center" style="font-size:.78rem;margin-top:1.5rem">
      By continuing you agree to our
      <a href="/terms" target="_blank" rel="noopener">Terms of Service</a>
      and <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.
    </p>
  `);
  wirePasswordToggles();
  const show = (usePhone) => {
    document.getElementById("withEmailBtn").setAttribute("aria-pressed", String(!usePhone));
    document.getElementById("withPhoneBtn").setAttribute("aria-pressed", String(usePhone));
    document.getElementById("emailSide").hidden = usePhone;
    document.getElementById("phoneSide").hidden = !usePhone;
    try { localStorage.setItem(SIGN_IN_WITH_KEY, usePhone ? "phone" : "email"); } catch (_) {}
  };
  // Tapping a side only switches it - no jump into its box: focusing the email box makes the
  // browser pop up its saved-passwords list before the person has even tapped it (user's ask).
  document.getElementById("withEmailBtn").onclick = () => show(false);
  document.getElementById("withPhoneBtn").onclick = () => show(true);
  let saved = side || null;
  if (!saved) { try { saved = localStorage.getItem(SIGN_IN_WITH_KEY); } catch (_) {} }
  show(saved === "phone");

  document.getElementById("loginBtn").onclick = async () => {
    const username = document.getElementById("username").value.trim();
    const password = document.getElementById("password").value;
    try {
      await api.post("/auth/login-password", { username, password });
      goToDashboardAfterSignIn();
    } catch (e) { showError(e); }
  };
  document.getElementById("sendCodeBtn").onclick = async () => {
    const say = (text) => { document.getElementById("phoneMsg").innerHTML = alertBox(text); };
    const phone = document.getElementById("phone").value.trim();
    const phone_country = document.getElementById("phoneCountry").value;
    if (!phone) return say("Please enter your phone number.");
    if (!document.getElementById("smsConsent").checked) {
      return say("Please check the box to agree to receive a text message before continuing.");
    }
    try {
      await api.post("/auth/send-code", { phone, phone_country });
      pageCodeEntry(phone, phone_country);
    } catch (e) { say(e.message); }
  };
  if (PENDING_JOIN_CODE) {
    const note = alertBox(`Sign in to join ${PENDING_JOIN_CLAN_NAME || "your clan"}.`, true);
    document.getElementById("msg").innerHTML = note;
    document.getElementById("phoneMsg").innerHTML = note;
  }
  // The app admin can turn texted codes off for everyone (All Clans > Sign-in): then no
  // toggle and no phone side - just email + password, and "ask your clan admin".
  api.get("/auth/options").then(o => {
    if (o.phone_login || !document.getElementById("signInToggle")) return;
    document.getElementById("signInToggle").hidden = true;
    show(false);
    document.getElementById("askAdminRow").hidden = false;   // never a dead end
  }).catch(() => {});
  document.getElementById("joinClanBtn").onclick = (e) => { e.preventDefault(); pageJoinClan(); };
  // Starting a brand-new clan isn't on this page (one button, two links - senior-friendly);
  // whoever starts one is sent the /register link, which opens pageRegisterStart().
}

// Entering a clan code before creating an account - the admin shares this code the same
// way they'd share the #/join/CODE link, just read aloud or typed instead of clicked.
// prefillCode/prefillError are only set when a #/join/CODE link itself didn't check out
// (see confirmOrFixJoinCode) - showing the bad code already typed in, with why, instead
// of silently dropping the person back on a blank form.
function pageJoinClan(prefillCode, prefillError) {
  render("", `
    <div class="center" style="margin-top:2rem">
      <div style="font-size:3rem">🔑</div>
      <h2>Join a Clan</h2>
      <p class="muted">Ask your clan admin for your clan's code, then enter it below.</p>
    </div>
    <label for="clanCode">Clan code</label>
    <input id="clanCode" class="code-input" maxlength="8" style="text-transform:uppercase" value="${esc(prefillCode || "")}">
    <div id="msg">${prefillError ? alertBox(prefillError) : ""}</div>
    <button class="btn btn-primary" id="findClanBtn">Continue</button>
    <button class="btn btn-quiet" id="backToLoginBtn2">Back to Sign In</button>
  `);
  document.getElementById("backToLoginBtn2").onclick = () => pageLogin();
  document.getElementById("findClanBtn").onclick = async () => {
    const code = document.getElementById("clanCode").value.trim().toUpperCase();
    if (!code) return showError({ message: "Please enter a clan code." });
    try {
      const r = await api.get(`/families/lookup-code/${encodeURIComponent(code)}`);
      pageConfirmJoinClan(code, r.name);
    } catch (e) { showError(e); }
  };
}

// Landing on a #/join/CODE link (shared or typed) goes through the same name-check as
// typing the code in by hand, instead of straight to registration - shows the clan's name
// at the top to confirm, and catches a stale or mistyped code in the link itself.
async function confirmOrFixJoinCode(code) {
  try {
    const r = await api.get(`/families/lookup-code/${encodeURIComponent(code)}`);
    pageConfirmJoinClan(code, r.name);
  } catch (e) {
    PENDING_JOIN_CODE = null;
    pageJoinClan(code, e.message);
  }
}

// One extra step before account creation: shows the clan's actual name so whoever's
// joining can confirm it's the right one before committing to it - a typo'd code could
// otherwise land them in a stranger's clan with no warning until it's done.
function pageConfirmJoinClan(code, clanName) {
  render("", `
    <div class="center" style="margin-top:2rem">
      <div style="font-size:3rem">🎉</div>
      <h2>${esc(clanName)}</h2>
      <p class="muted">Is this the clan you're trying to join?</p>
    </div>
    <button class="btn btn-primary" id="confirmJoinBtn">Yes, Join This Clan</button>
    <p class="login-link">Already have an account? <a href="#" id="haveAccountLink">Sign in to join</a></p>
    <p class="login-link"><a href="#" id="notRightClanBtn">That's not it - try another code</a></p>
  `);
  document.getElementById("notRightClanBtn").onclick = (e) => { e.preventDefault(); pageJoinClan(); };
  // Someone who already has an account (e.g. joining a second clan): sign in, and boot()
  // sends the join request with the remembered code.
  document.getElementById("haveAccountLink").onclick = (e) => {
    e.preventDefault();
    PENDING_JOIN_CODE = code;
    PENDING_JOIN_CLAN_NAME = clanName;
    pageLogin();
  };
  document.getElementById("confirmJoinBtn").onclick = () => {
    // Same effect as landing on a shared #/join/CODE link (captureEntryIntent() sets this
    // from the URL on a fresh page load); setting it directly here does the same thing
    // without a reload, since this is already a live, running page. replaceState (not
    // `location.hash =`) so the URL still ends up matching a real share link, without
    // firing a hashchange - see the comment at the top of navigate().
    PENDING_JOIN_CODE = code;
    PENDING_JOIN_CLAN_NAME = clanName;
    history.replaceState(null, "", "#/join/" + code);
    pageRegisterStart();
  };
}

// Country calling codes for the phone-entry dropdowns. Just a convenience default for
// reading a plain national number ("818 555 0100" + US -> +18185550100) - it never
// restricts input: typing a full "+44 7911 123456" always wins over whatever's picked
// here (normalize_phone() server-side ignores the selected country once it sees a "+").
// Shown as flag + dial code (not the full name) so the dropdown stays narrow next to the
// phone field, especially on a phone screen; the full name is still there as a tooltip
// and in the open dropdown list. Keep this array in sync, value for value, with the one
// in templates/sms_optin.html and the static <option> list in templates/_login_fallback.html.
const COUNTRY_CODES = [
  ["US", "🇺🇸", "United States", 1],
  ["AR", "🇦🇷", "Argentina", 54],
  ["AU", "🇦🇺", "Australia", 61],
  ["BD", "🇧🇩", "Bangladesh", 880],
  ["BR", "🇧🇷", "Brazil", 55],
  ["CA", "🇨🇦", "Canada", 1],
  ["CN", "🇨🇳", "China", 86],
  ["CO", "🇨🇴", "Colombia", 57],
  ["DO", "🇩🇴", "Dominican Republic", 1],
  ["EG", "🇪🇬", "Egypt", 20],
  ["FR", "🇫🇷", "France", 33],
  ["DE", "🇩🇪", "Germany", 49],
  ["HK", "🇭🇰", "Hong Kong", 852],
  ["IN", "🇮🇳", "India", 91],
  ["ID", "🇮🇩", "Indonesia", 62],
  ["IE", "🇮🇪", "Ireland", 353],
  ["IL", "🇮🇱", "Israel", 972],
  ["IT", "🇮🇹", "Italy", 39],
  ["JM", "🇯🇲", "Jamaica", 1],
  ["JP", "🇯🇵", "Japan", 81],
  ["KE", "🇰🇪", "Kenya", 254],
  ["MY", "🇲🇾", "Malaysia", 60],
  ["MX", "🇲🇽", "Mexico", 52],
  ["NL", "🇳🇱", "Netherlands", 31],
  ["NZ", "🇳🇿", "New Zealand", 64],
  ["NG", "🇳🇬", "Nigeria", 234],
  ["PK", "🇵🇰", "Pakistan", 92],
  ["PH", "🇵🇭", "Philippines", 63],
  ["PL", "🇵🇱", "Poland", 48],
  ["PT", "🇵🇹", "Portugal", 351],
  ["PR", "🇵🇷", "Puerto Rico", 1],
  ["SA", "🇸🇦", "Saudi Arabia", 966],
  ["SG", "🇸🇬", "Singapore", 65],
  ["ZA", "🇿🇦", "South Africa", 27],
  ["KR", "🇰🇷", "South Korea", 82],
  ["ES", "🇪🇸", "Spain", 34],
  ["SE", "🇸🇪", "Sweden", 46],
  ["TW", "🇹🇼", "Taiwan", 886],
  ["TH", "🇹🇭", "Thailand", 66],
  ["AE", "🇦🇪", "United Arab Emirates", 971],
  ["GB", "🇬🇧", "United Kingdom", 44],
  ["VN", "🇻🇳", "Vietnam", 84],
];

function countrySelectHTML(id, selectedIso) {
  selectedIso = selectedIso || "US";
  const opts = COUNTRY_CODES.map(([iso, flag, name, dial]) =>
    `<option value="${iso}" title="${esc(name)} (+${dial})" ${iso === selectedIso ? "selected" : ""}>${flag} +${dial}</option>`
  ).join("");
  return `<select id="${id}" class="country-select" aria-label="Country code">${opts}</select>`;
}
// Best-effort: which listed country an already-saved E.164 number's dial code matches,
// so re-opening a field that already has a non-US number shows that country selected
// instead of always defaulting to US. Without this, editing an existing +63... number
// without also remembering to reselect the Philippines would silently re-save it as a
// US number instead (the typed digits get read as a US national number). Longest dial
// code wins so e.g. +971 (UAE) doesn't match on +97 of nothing shorter by accident.
function guessCountryIso(e164) {
  if (!e164 || !e164.startsWith("+")) return "US";
  const digits = e164.slice(1);
  let bestIso = "US", bestLen = 0;
  for (const [iso, , , dial] of COUNTRY_CODES) {
    const d = String(dial);
    if (digits.startsWith(d) && d.length > bestLen) { bestIso = iso; bestLen = d.length; }
  }
  return bestIso;
}
// The country <select> next to a phone field already shows its dial code, so the field
// itself showing an already-saved number's full "+18185551234" repeats it right back -
// this strips the matched dial code (same matching as guessCountryIso, so they always
// agree on where the split is), leaving just the plain national number to display/edit.
// A saved number shown to people: "(555) 201-0100" for US/Canada numbers, else as saved (+63...)
function prettyPhone(e164) {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164 || "");
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : (e164 || "");
}
// What a person types on the sign-in page: their email, else (no email) their phone number on
// the Phone number side, else - only very old accounts - their username.
function signInWithText(u) {
  if (u.email) return u.email;
  if (u.phone) return `Phone number ${prettyPhone(u.phone)}`;
  return u.username;
}

function nationalPartOf(e164) {
  if (!e164 || !e164.startsWith("+")) return e164 || "";
  const digits = e164.slice(1);
  let bestLen = 0;
  for (const [, , , dial] of COUNTRY_CODES) {
    const d = String(dial);
    if (digits.startsWith(d) && d.length > bestLen) bestLen = d.length;
  }
  return bestLen ? digits.slice(bestLen) : digits;
}

// On Android Chrome, automatically fills the code input the instant the text arrives -
// no need to switch apps and copy it. Relies on the SMS ending with the WebOTP binding
// line (see sms_service.py) and is a no-op everywhere else (desktop, iOS - those already
// get a keyboard-level suggestion from autocomplete="one-time-code" on the input, which
// this doesn't replace). Only ever fills the field; the person still taps Sign In.
function startOtpAutofill(inputId) {
  if (!("OTPCredential" in window)) return;
  _otpAbortController = new AbortController();
  navigator.credentials.get({ otp: { transport: ["sms"] }, signal: _otpAbortController.signal })
    .then((otp) => {
      const el = document.getElementById(inputId);
      if (el && otp && otp.code) {
        el.value = otp.code;
        el.dispatchEvent(new Event("input", { bubbles: true }));
      }
    })
    .catch(() => {});  // aborted (navigated away) or none arrived - nothing to show for either
}

// Forgotten passwords are the actual problem this solves, so this never needs a username -
// a phone number is something people reliably remember, unlike a password. One field, one
// checkbox (required, unchecked by default), one button.
const SMS_CONSENT_HTML = `
  By checking this box, I agree to receive one text message from Genri Labs with a one-time
  sign-in code for Secret Santa. Message and data rates may apply. Message frequency: one
  message per request. Reply STOP to opt out, HELP for help. Consent is not required to use
  Secret Santa; you can always sign in with your password instead.
  <a href="/terms" target="_blank" rel="noopener">Terms of Service</a>
  and <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.`;

// A phone number shown on screen with all but its last 4 digits hidden: "•••-•••-0100".
// Keep in sync with maskedPhone() in templates/sms_optin.html.
function maskedPhone(raw) {
  const digits = String(raw || "").replace(/\D/g, "");
  return `•••-•••-${digits.slice(-4)}`;
}

// The second step of signing in with a texted code (the password is always one tap away).
// Only reached once /auth/send-code has already confirmed the number is on an account - a
// number that isn't errors out on the sign-in page's phone side instead (NO_ACCOUNT_MESSAGE server-side),
// so this can say "we've texted" outright.
function pageCodeEntry(phone, phone_country) {
  render("", `
    <div class="center" style="margin-top:2rem"><div style="font-size:3rem">💬</div></div>
    <h2 class="center">Enter your sign-in code</h2>
    <p class="muted center">We've texted a 6-digit code to your phone number ending in <strong>${esc(maskedPhone(phone))}</strong>. It expires in 10 minutes.</p>
    <label for="code">Sign-in code</label>
    <input id="code" class="code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="6">
    <div id="msg"></div>
    <button class="btn btn-primary" id="verifyBtn">Sign In</button>
    <button class="btn btn-quiet" id="resendBtn">Send Me a New Code</button>
    <button class="btn btn-quiet" id="usePasswordBtn">Use My Password Instead</button>
  `);
  document.getElementById("code").focus();
  startOtpAutofill("code");
  document.getElementById("verifyBtn").onclick = async () => {
    try {
      await api.post("/auth/verify-otp", { phone, phone_country, code: document.getElementById("code").value.trim() });
      goToDashboardAfterSignIn();
    } catch (e) { showError(e); }
  };
  document.getElementById("resendBtn").onclick = async () => {
    try {
      await api.post("/auth/send-code", { phone, phone_country });
      document.getElementById("msg").innerHTML = alertBox("A new code is on its way.", true);
    } catch (e) { showError(e); }
  };
  document.getElementById("usePasswordBtn").onclick = () => pageLogin("email");
}

// Sign-up is one screen: email (what they sign in with), password, optional phone, and the
// Clan Name when starting a clan. The Display Name is asked right after (pageName).
function pageRegisterStart() {
  const joining = !!PENDING_JOIN_CODE;
  render("", `
    <div class="center" style="margin-top:2rem">
      <div style="font-size:4rem">🎁</div>
      <h2>Create Your Account</h2>
      ${PENDING_JOIN_CODE ? `
      <p class="muted" style="margin:0 0 .2rem">You've been invited to join</p>
      <p style="font-size:1.6rem;font-weight:700;margin:0 0 .5rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(PENDING_JOIN_CLAN_NAME || "a clan")}</p>
      ` : ""}
    </div>
    <label for="regEmail">Email</label>
    <input id="regEmail" type="email" inputmode="email" maxlength="255" autocomplete="email" autocapitalize="none" spellcheck="false">
    <p class="muted" style="margin:.3rem 0 0;font-size:.8rem">You'll sign in with your email. Nobody in your clan sees it except your clan admin.</p>
    ${passwordFieldHTML("regPassword", "Create Password", { confirm: true })}
    <label for="regPhone">Mobile phone number <span class="muted">(optional)</span></label>
    <div class="phone-field">
      ${countrySelectHTML("regPhoneCountry")}
      <input id="regPhone" type="tel" inputmode="tel" maxlength="30" autocomplete="tel">
    </div>
    <p class="muted" style="margin:.3rem 0 0;font-size:.8rem">Add it if you'd rather sign in with your phone number than your email. Nobody in your clan sees it except your clan admin.</p>
    ${joining ? "" : `
    <label for="regClan">Clan Name</label>
    <input id="regClan" maxlength="120" placeholder="e.g. The Cedeno Family">
    <p class="muted" style="margin:.3rem 0 0;font-size:.8rem">You're starting a new clan and will be its clan admin. Everyone you invite will see this name.</p>`}
    <div id="msg"></div>
    <button class="btn btn-primary" id="createBtn">${joining ? "Create Account" : "Create Account and Clan"}</button>
    <button class="btn btn-quiet" id="loginInsteadBtn">I already have an account</button>
  `);
  wirePasswordToggles();
  document.getElementById("loginInsteadBtn").onclick = () => {
    // replaceState, not `location.hash =` - see the comment at the top of navigate().
    history.replaceState(null, "", location.pathname + location.search);
    pageLogin();
  };
  document.getElementById("createBtn").onclick = async () => {
    const email = document.getElementById("regEmail").value.trim();
    if (!email) return showError({ message: "Please enter your email." });
    const mismatch = passwordMismatchError("regPassword");
    if (mismatch) return showError(mismatch);
    const clanName = joining ? "" : document.getElementById("regClan").value.trim();
    if (!joining && !clanName) return showError({ message: "Please give your clan a name." });
    try {
      const r = await api.post("/auth/register", {
        email,
        password: document.getElementById("regPassword").value,
        phone: document.getElementById("regPhone").value.trim(),
        phone_country: document.getElementById("regPhoneCountry").value,
        clan_name: clanName,
      });
      if (joining) {
        // Already confirmed which clan on the previous screen (pageConfirmJoinClan) -
        // join it now instead of landing on pageNoFamily()'s own "confirm to join" step
        // and making them approve the same thing twice.
        try {
          await api.post("/families/join", { join_code: PENDING_JOIN_CODE });
          PENDING_JOIN_CODE = null;
          PENDING_JOIN_CLAN_NAME = null;
        } catch (_) {
          // The account's made either way; let them retry the join from pageNoFamily()
          // (PENDING_JOIN_CODE is still set, so it'll be pre-filled there) instead of
          // stranding them on a form that would now reject this same username.
        }
        return boot();
      }
      if (r.family) return pageClanCreated(r.family);
      boot();
    } catch (e) { showError(e); }
  };
}

// The clan's registration link: plain /join/CODE (no #), the same link its QR code holds
function joinUrl(code) { return `${location.origin}/join/${code}`; }
function joinQrSrc(familyId, code) { return `/api/families/${familyId}/join-qr.png?c=${encodeURIComponent(code)}`; }
// "Share Registration Link": the phone's own share sheet (Messages, WhatsApp, email...)
// where there is one, otherwise copy the link. Closing the share sheet isn't an error.
// Messages go in #copyMsg.
async function shareJoinLink(clanName, code, msgId = "copyMsg") {
  const url = joinUrl(code);
  const say = (text) => { document.getElementById(msgId).innerHTML = alertBox(text, true); };
  const copy = async () => {
    try { await navigator.clipboard.writeText(url); say("Link copied!"); }
    catch (e) { say(url); }
  };
  if (!navigator.share) return copy();
  try {
    await navigator.share({ title: `Join ${clanName}`, url,
      text: `Join ${clanName} on Secret Santa: tap the link, or use clan code ${code}.` });
  } catch (e) { if (e.name !== "AbortError") copy(); }
}
// The QR code picture, tapped to share it (wireJoinQr). The phone's own long-press "Share
// image" would attach this page's address (/#/admin) instead of the registration link, so
// the long-press menu is off and the link goes in the message text. Where a device can't
// share pictures (most computers), it's saved to Downloads instead.
function joinQrHtml(familyId, clanName, code) {
  return `<button type="button" class="qr-btn" id="joinQrBtn" aria-label="Share the QR code">
      <img id="joinQr" class="join-qr" src="${joinQrSrc(familyId, code)}" alt="QR code for joining ${esc(clanName)}" width="220" height="220">
    </button>
    <p class="muted" style="font-size:.85rem;margin-top:0">Tap the QR code to share it. Scanning it with a phone camera opens the sign-up page.</p>`;
}
function wireJoinQr(clanName, getCode) {
  const img = document.getElementById("joinQr");
  img.addEventListener("contextmenu", (e) => e.preventDefault());
  document.getElementById("joinQrBtn").onclick = async () => {
    const say = (text, ok = true) => { document.getElementById("copyMsg").innerHTML = alertBox(text, ok); };
    const code = getCode();
    try {
      const blob = await (await fetch(img.src)).blob();
      const file = new File([blob], `${clanName} clan code.png`, { type: "image/png" });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: `Join ${clanName}`,
            text: `Join ${clanName} on Secret Santa: ${joinUrl(code)} (clan code ${code})` });
        } catch (e) { if (e.name !== "AbortError") throw e; }
        return;
      }
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = file.name;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      say("QR code saved to your Downloads.");
    } catch (e) { say("Couldn't share the QR code. Please try again.", false); }
  };
}

function pageClanCreated(family) {
  render("", `
    <div class="center" style="margin-top:1rem"><div style="font-size:3rem">🎉</div></div>
    <h2 class="center">${esc(family.name)} is ready!</h2>
    <p class="muted center">You're its clan admin. Share this code, link or QR code so family can join:</p>
    <div class="card center">
      <div class="reveal-name" style="font-size:1.8rem">${esc(family.join_code)}</div>
      ${joinQrHtml(family.id, family.name, family.join_code)}
      <button class="btn btn-quiet" id="shareLinkBtn">Share Registration Link</button>
      <div id="copyMsg"></div>
    </div>
    <button class="btn btn-primary" id="continueBtn">Continue to Dashboard</button>
  `);
  wireJoinQr(family.name, () => family.join_code);
  document.getElementById("shareLinkBtn").onclick = () => shareJoinLink(family.name, family.join_code);
  document.getElementById("continueBtn").onclick = () => boot();
}

// Right after an account is made: the name the family knows them by (they sign in with an
// email or username, which nobody in the family would recognise). Then a welcome popup.
function clanNameForWelcome() {
  return FAMILY?.name || ME.pending_families?.[0]?.name || "";
}
function pageName() {
  const clan = clanNameForWelcome();
  // No card of its own: before the sign-in layout switches on, #app already is one
  render("Welcome!", `
    <h2>What does ${clan ? esc(clan) : "your family"} call you?</h2>
    <div class="alert alert-info">Your family doesn't know you by your email or username, so please type the name they call you, like "Ate Glad", "Lola Mimi" or "Uncle Bob". Everyone in your clan will see this name.</div>
    <label for="name">Display Name <span class="muted">(what your family calls you)</span></label>
    <input id="name" maxlength="120" autocomplete="name" placeholder="e.g. Ate Glad">
    <div id="msg"></div>
    <button class="btn btn-primary" id="saveBtn">Continue</button>
  `);
  document.getElementById("name").focus();
  document.getElementById("saveBtn").onclick = async () => {
    const name = document.getElementById("name").value.trim();
    if (!name) return showError({ message: "Please type the name your family calls you." });
    try {
      await api.patch("/auth/me", { full_name: name });
      ME.user.full_name = name;
      showWelcomePopup(name, clan);
    } catch (e) { showError(e); }
  };
}
// "Hello, Ate Glad! Welcome to <clan>!" - pops in with confetti, then on to the profile
function showWelcomePopup(name, clan) {
  const waiting = !FAMILY && ME.pending_families?.length;
  const line = waiting
    ? `Your clan admin will let you into ${esc(clan)} soon. While you wait, tell your family a little about yourself.`
    : "Next, tell your family a little about yourself so they know what to get you.";
  const box = h(`<div class="popup-overlay" role="dialog" aria-modal="true" aria-labelledby="welcomeTitle">
    <div class="popup-card welcome-card">
      <div class="popup-icon" aria-hidden="true">🎉</div>
      <h2 id="welcomeTitle">Hello, ${esc(name)}!</h2>
      <p class="welcome-clan">${clan && !waiting ? `Welcome to ${esc(clan)}!` : "Welcome to Secret Santa!"}</p>
      <p>${line}</p>
      <button class="btn btn-primary" data-go>Set Up My Profile</button>
    </div></div>`).firstElementChild;
  document.body.append(box);
  const card = box.querySelector(".welcome-card");
  const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  card.animate(reduce
    ? [{ opacity: 0 }, { opacity: 1 }]
    : [{ transform: "scale(.4)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }],
    { duration: reduce ? 250 : 600, easing: "cubic-bezier(.34, 1.56, .64, 1)" });
  if (!reduce) confettiBurst(box);
  const btn = box.querySelector("[data-go]");
  btn.focus();
  btn.onclick = async () => {
    box.remove();
    history.replaceState(null, "", "/#/profile");
    await boot();
  };
}

function pageForcedPasswordChange() {
  render("Set a New Password", `
    <h2>Please set a new password</h2>
    <p class="muted">Your clan admin gave you a temporary password. Choose a new one only you know.</p>
    ${passwordFieldHTML("newPw", "New password", { confirm: true })}
    <div id="msg"></div>
    <button class="btn btn-primary" id="setPwBtn">Save My New Password</button>
  `);
  wirePasswordToggles();
  document.getElementById("setPwBtn").onclick = async () => {
    const mismatch = passwordMismatchError("newPw");
    if (mismatch) return showError(mismatch);
    try {
      await api.patch("/auth/security", { password: document.getElementById("newPw").value });
      boot();
    } catch (e) { showError(e); }
  };
}

// My Profile (what the clan sees) and Settings (text size, notifications, password, other
// clans) are two pages built here; a brand-new account that must set things up gets both.
async function pageSecuritySetup(forced, which = "profile") {
  const showProfile = forced || which === "profile";
  const showSettings = forced || which === "settings";
  // A brand-new account has to set a password first, so that card leads (and
  // holds the primary button); otherwise the profile leads.
  const canEditName = true;   // everyone can change their own display name
  // The field shows/edits just the national number (the country <select> already shows
  // the dial code - no need to repeat it inside the text too); these are what it starts
  // at, so Save can tell whether either one actually changed.
  const originalPhoneNational = nationalPartOf(ME.user.phone);
  const originalPhoneCountry = guessCountryIso(ME.user.phone);
  const households = FAMILY && showProfile && !noHouses() ? await api.get(`/families/${FAMILY.id}/households`) : [];
  const houseOpts = `<option value="">Not in a household yet</option>` +
    households.map(h => `<option value="${h.id}" ${h.id === FAMILY?.household_id ? "selected" : ""}>${esc(h.name)}</option>`).join("");
  const profileCard = `
    <section class="card form-card">
      <h2>Hi, ${esc(ME.user.full_name || ME.user.username)}!</h2>
      <p class="muted">The people in your events see this, so they know what to get you.</p>
      <p class="muted" style="font-size:.85rem;margin-top:-.4rem">You sign in with: <strong>${esc(ME.user.email || ME.user.username)}</strong></p>
      <div class="profile-photo-row">
        <div id="avatarPreview"></div>
        <div>
          <label for="photoInput" style="margin-top:0" id="photoLabel"></label>
          <input id="photoInput" type="file" accept="image/*">
          <p class="muted" style="margin:0 0 .4rem;font-size:.8rem">Up to ${MAX_PHOTO_MB}MB. It's cropped to a square.</p>
          <button class="btn btn-quiet" style="width:auto" id="removePhotoBtn">Remove Photo</button>
        </div>
      </div>
      <div id="photoMsg"></div>

      ${canEditName ? `
      <label for="displayName">Display Name <span class="muted">(what your family calls you)</span></label>
      <input id="displayName" maxlength="120" value="${esc(ME.user.full_name)}">` : `
      <label>Display Name <span class="muted">(what your family calls you)</span></label>
      <p style="margin:0 0 .2rem"><strong>${esc(ME.user.full_name)}</strong></p>
      <p class="muted" style="margin:0">Only your clan admin can change your display name.</p>`}
      <label for="profilePhone">Mobile phone number</label>
      <div class="phone-field">
        ${countrySelectHTML("profilePhoneCountry", originalPhoneCountry)}
        <input id="profilePhone" type="tel" inputmode="tel" maxlength="30" autocomplete="tel" value="${esc(originalPhoneNational)}">
      </div>
      <p class="muted" style="margin:.3rem 0 0;font-size:.8rem">Lets you sign in with a texted code instead of a password, and is how announcements can reach you by text.</p>
      ${FAMILY && !noHouses() ? `
      <label for="profileHousehold">Household</label>
      <select id="profileHousehold">${houseOpts}</select>
      ${households.length ? "" : `<p class="muted" style="margin:.3rem 0 0;font-size:.8rem">Your clan admin hasn't added any households yet. They'll put you in one.</p>`}` : ""}
      <label for="aboutMe">About me</label>
      <textarea id="aboutMe" rows="3" maxlength="1000">${esc(ME.user.about_me)}</textarea>
      <label for="likes">My likes</label>
      <textarea id="likes" rows="3" maxlength="1000">${esc(ME.user.likes)}</textarea>
      <label id="favColorsLabel">My favorite colors <span class="muted">(optional, up to ${MAX_FAVORITE_COLORS})</span></label>
      <div class="color-picker" id="favColors" role="group" aria-labelledby="favColorsLabel"></div>
      <label for="avoidGifts">What not to give me</label>
      <textarea id="avoidGifts" rows="3" maxlength="1000">${esc(ME.user.avoid_gifts)}</textarea>
      <div id="nameMsg"></div>
      <button class="btn ${forced ? 'btn-secondary' : 'btn-primary'}" id="saveNameBtn">Save Profile</button>
    </section>
  `;
  // No "enter your current password" step, on purpose: being on this screen at all
  // already requires a valid signed-in session, and real users here (elderly family
  // members) routinely forget their old password - the whole reason the texted
  // sign-in code exists too. See the comment on update_security() server-side.
  const hasPw = !!ME.user.has_password;
  const passwordCard = `
    <section class="card form-card">
    <h2>${hasPw ? "Reset your password" : "Set up your password"}</h2>
    <p class="muted">${hasPw ? "Choose a new password." : "You'll use this to sign in."} At least 8 characters.</p>
    ${passwordFieldHTML("newPassword", hasPw ? "New password" : "Password", { confirm: true })}
    <div id="pwMsg"></div>
    <button class="btn ${forced ? 'btn-primary' : 'btn-secondary'}" id="savePwBtn">${hasPw ? "Save My New Password" : "Save Password"}</button>
    ${forced ? "" : `
    <h3 style="margin:1.2rem 0 .2rem">Signed in somewhere else?</h3>
    <p class="muted" style="margin:0">Lost a phone, or used someone else's computer? This signs you out everywhere except here. Changing your password does this too.</p>
    <div id="othersMsg"></div>
    <button class="btn btn-quiet" id="signOutOthersBtn">Sign Out Other Devices</button>`}
    </section>
  `;
  // Joining a second clan with its code; the sidebar then shows a clan switcher
  const joinCard = forced || !FAMILY ? "" : `
    <section class="card form-card">
      <h2>Join another clan</h2>
      <p class="muted">Got a code from another clan? You'll stay in ${esc(FAMILY?.name || "your clan")} too. Their clan admin lets you in, then you can switch between them in the menu.</p>
      <div id="joinStep">
        <label for="joinCode">Clan code</label>
        <input id="joinCode" class="code-input" maxlength="8" style="text-transform:uppercase" autocomplete="off">
        <div id="joinMsg"></div>
        <button class="btn btn-secondary" id="joinClanBtn">Find Clan</button>
      </div>
    </section>`;
  // Starting their own clan with this same account; they become its clan admin
  const startClanCard = forced || ME.user.is_app_admin || !ME.can_create_family ? "" : `
    <section class="card form-card">
      <h2>Start a new clan</h2>
      <p class="muted">Want to run a clan of your own? Give it a name and you'll be its clan admin.${FAMILY ? ` You'll stay in ${esc(FAMILY.name)} too, and can switch between them in the menu.` : ""}</p>
      <label for="newClanName">Clan Name</label>
      <input id="newClanName" maxlength="120" autocomplete="off">
      <div id="newClanMsg"></div>
      <button class="btn btn-secondary" id="startClanBtn">Start My Clan</button>
    </section>`;
  const textCard = forced ? "" : `
    <section class="card form-card">
      <h2>Text size</h2>
      <div class="check-row"><input type="checkbox" id="largeText" ${localStorage.getItem(LARGE_TEXT_KEY) === "1" ? "checked" : ""}><label for="largeText" style="margin:0">Larger text on this device</label></div>
      <p class="muted switch-hint">Makes all the words and buttons bigger on this phone or computer.</p>
    </section>`;
  const pushCard = forced ? "" : `
    <section class="card form-card">
      <h2>Notifications on this device</h2>
      <p class="muted">Get a notification on this phone or computer when names are drawn, someone messages you or there's a new announcement, even when the app is closed.</p>
      <div id="pushState"></div>
      <div id="pushMsg"></div>
      <button class="btn btn-secondary" id="pushBtn" hidden></button>
      <button class="btn btn-secondary" id="pushTestBtn" style="margin-top:.5rem" hidden>Send Me a Test</button>
    </section>`;
  render(forced ? "Set Up Your Account" : showProfile ? "My Profile" : "Settings",
    forced ? passwordCard + profileCard
      : showProfile ? profileCard
      : textCard + pushCard + passwordCard + joinCard + startClanCard);
  if (pushCard && showSettings) wirePushCard();
  const othersBtn = document.getElementById("signOutOthersBtn");
  if (othersBtn) othersBtn.onclick = async () => {
    const msg = document.getElementById("othersMsg");
    try {
      await api.post("/auth/sign-out-others");
      msg.innerHTML = alertBox("Done - you're signed out everywhere except here.", true);
    } catch (e) { msg.innerHTML = alertBox(e.message); }
  };
  const largeBox = document.getElementById("largeText");
  if (largeBox) largeBox.onchange = () => {
    localStorage.setItem(LARGE_TEXT_KEY, largeBox.checked ? "1" : "0");
    document.documentElement.classList.toggle("large-text", largeBox.checked);
  };
  // Same as signing up with a code: show which clan the code is for before asking to join
  const joinBtn = document.getElementById("joinClanBtn");
  if (joinBtn) joinBtn.onclick = async () => {
    const code = document.getElementById("joinCode").value.trim();
    try {
      const found = await api.get(`/families/lookup-code/${encodeURIComponent(code)}`);
      const step = document.getElementById("joinStep");
      step.innerHTML = `
        <p>This code is for <strong>${esc(found.name)}</strong>. Is that the right clan?</p>
        <div id="joinMsg"></div>
        <button class="btn btn-secondary" id="confirmJoinBtn">Yes, Ask to Join</button>
        <button class="btn btn-quiet" id="wrongClanBtn">That's Not Right</button>`;
      document.getElementById("wrongClanBtn").onclick = () => navigate();
      document.getElementById("confirmJoinBtn").onclick = async () => {
        try {
          const r = await api.post("/families/join", { join_code: code });
          step.innerHTML = alertBox(r.message, true);
        } catch (e) { document.getElementById("joinMsg").innerHTML = alertBox(e.message); }
      };
    } catch (e) { document.getElementById("joinMsg").innerHTML = alertBox(e.message); }
  };
  const startClanBtn = document.getElementById("startClanBtn");
  if (startClanBtn) startClanBtn.onclick = async () => {
    const name = document.getElementById("newClanName").value.trim();
    const msg = document.getElementById("newClanMsg");
    if (!name) { msg.innerHTML = alertBox("Please give your clan a name."); return; }
    startClanBtn.disabled = true;
    try {
      const r = await api.post("/families", { name });
      // Open the new clan on its dashboard; boot() reloads the clan list and sidebar
      rememberClan(r.family.id);
      JOIN_NOTICE = { text: `${r.family.name} is ready, and you're its clan admin. Go to Manage My Clan to add your family.`, ok: true };
      history.replaceState(null, "", "/#/");
      await boot();
    } catch (e) {
      msg.innerHTML = alertBox(e.message);
      startClanBtn.disabled = false;
    }
  };
  wirePasswordToggles();
  if (showSettings) wirePasswordSave(forced, hasPw);
  if (!showProfile) return;
  document.getElementById("profilePhoneCountry").onchange = () => {
    // A number already on file shows with its real "+<code>" prefix (see guessCountryIso
    // above), and that leading "+" always wins over whichever country is selected - so
    // picking a different country here would otherwise silently do nothing if the old
    // "+1..." text is still sitting in the field. Clear it so there's no stale "+" left
    // to override the country they just picked, and typing their real number saves
    // under that country like they'd expect.
    const phoneInput = document.getElementById("profilePhone");
    if (phoneInput.value.trim().startsWith("+")) phoneInput.value = "";
  };
  const refreshPhotoUi = () => {
    document.getElementById("avatarPreview").innerHTML = avatarHtml(ME.user, "avatar-lg");
    document.getElementById("photoLabel").textContent = ME.user.photo_url ? "Change photo" : "Add a photo";
    document.getElementById("removePhotoBtn").hidden = !ME.user.photo_url;
  };
  refreshPhotoUi();

  // Favorite colors: tap a circle to change it, ✕ to remove it, "+ Add a Color" for
  // another. Each circle hides a real <input type="color">, so it's the browser's own
  // picker. Saved with the rest of the profile.
  let favColors = [...(ME.user.favorite_colors || [])];
  const drawColors = () => {
    const box = document.getElementById("favColors");
    box.innerHTML = favColors.map((c, i) => `
      <span class="color-chip">
        <label class="color-dot" style="background:${safeColor(c)}" title="Change this color">
          <input type="color" value="${safeColor(c)}" data-i="${i}" aria-label="Change favorite color ${i + 1}">
        </label>
        <button type="button" class="color-remove" data-rm="${i}" aria-label="Remove favorite color ${i + 1}">✕</button>
      </span>`).join("") +
      (favColors.length < MAX_FAVORITE_COLORS ? `
      <label class="btn btn-quiet color-add">+ Add a Color
        <input type="color" value="#2e7d4f" aria-label="Add a favorite color">
      </label>` : "");
    box.querySelectorAll("input[data-i]").forEach(inp => {
      inp.oninput = () => { inp.parentElement.style.background = inp.value; };
      inp.onchange = () => { favColors[Number(inp.dataset.i)] = inp.value.toLowerCase(); drawColors(); };
    });
    box.querySelectorAll("[data-rm]").forEach(b => b.onclick = () => {
      favColors.splice(Number(b.dataset.rm), 1);
      drawColors();
    });
    const add = box.querySelector(".color-add input");
    if (add) add.onchange = () => {
      const c = add.value.toLowerCase();
      if (!favColors.includes(c)) favColors.push(c);
      drawColors();
    };
  };
  drawColors();

  document.getElementById("photoInput").onchange = async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const msg = document.getElementById("photoMsg");
    if (photoTooBig(file)) {
      msg.innerHTML = alertBox(PHOTO_TOO_BIG);
      e.target.value = "";
      return;
    }
    try {
      const fd = new FormData();
      fd.append("photo", file);
      const r = await api.postForm("/auth/me/photo", fd);
      ME.user = r.user;
      msg.innerHTML = alertBox("Photo saved!", true);
    } catch (err) { msg.innerHTML = alertBox(err.message); }
    e.target.value = "";
    refreshPhotoUi();
  };
  document.getElementById("removePhotoBtn").onclick = async () => {
    const msg = document.getElementById("photoMsg");
    try {
      const r = await api.del("/auth/me/photo");
      ME.user = r.user;
      msg.innerHTML = alertBox("Photo removed.", true);
    } catch (err) { msg.innerHTML = alertBox(err.message); }
    refreshPhotoUi();
  };
  document.getElementById("saveNameBtn").onclick = async () => {
    try {
      const val = (id) => document.getElementById(id).value;
      const body = {
        about_me: val("aboutMe"), likes: val("likes"),
        favorite_colors: favColors, avoid_gifts: val("avoidGifts"),
      };
      if (canEditName) body.full_name = val("displayName");
      const r = await api.patch("/auth/me", body);
      ME.user = r.user;

      // Phone lives on /auth/security (shares its validation/uniqueness check with the
      // sign-in flow), not /auth/me - a separate call, same button. Compared against
      // what the field/country started at (not ME.user.phone directly - that's the full
      // E.164 string, not the bare national number this field shows), so just reopening
      // and resaving the form without touching either doesn't resend it. Blank is only
      // ever treated as "left alone", not "clear it": /auth/security rejects an empty
      // phone, and this screen has no way to remove one once set (not asked for; the
      // admin's Members table already can).
      const phone = val("profilePhone").trim();
      const phoneCountry = val("profilePhoneCountry");
      if (phone && (phone !== originalPhoneNational || phoneCountry !== originalPhoneCountry)) {
        const pr = await api.patch("/auth/security", { phone, phone_country: phoneCountry });
        ME.user = pr.user;
      }

      // Household lives on the membership, not the user, and needs its own endpoint -
      // the only Members-table field a member can set for themselves (see
      // update_my_household's docstring).
      if (FAMILY && !noHouses()) {
        const hid = val("profileHousehold") ? Number(val("profileHousehold")) : null;
        if (hid !== FAMILY.household_id) {
          const hr = await api.patch(`/families/${FAMILY.id}/my-household`, { household_id: hid });
          FAMILY.household_id = hr.household_id;
          FAMILY.household_name = hr.household_name;
        }
      }

      document.getElementById("nameMsg").innerHTML = FAMILY ? alertBox("Profile saved!", true)
        : alertBox("Profile saved!", true) + `<button class="btn btn-primary" onclick="go('/')">Next: Join Your Clan</button>`;
    } catch (e) {
      document.getElementById("nameMsg").innerHTML = alertBox(e.message);
    }
  };
}

function wirePasswordSave(forced, hasPw) {
  document.getElementById("savePwBtn").onclick = async () => {
    const mismatch = passwordMismatchError("newPassword");
    if (mismatch) return document.getElementById("pwMsg").innerHTML = alertBox(mismatch.message);
    const password = document.getElementById("newPassword").value;
    try {
      await api.patch("/auth/security", { password });
      if (forced) return boot();
      ME.user.has_password = true;
      document.getElementById("pwMsg").innerHTML = alertBox(hasPw ? "Password reset!" : "Password saved!", true);
      document.getElementById("newPassword").value = "";
      document.getElementById("newPasswordConfirm").value = "";
    } catch (e) {
      const el = document.getElementById("pwMsg");
      el.innerHTML = alertBox(e.message);
    }
  };
}

route(/^\/profile$/, () => pageSecuritySetup(false, "profile"));
route(/^\/settings$/, () => pageSecuritySetup(false, "settings"));
// Old links (notifications, bookmarks) to the page that used to hold both
// ---------- Help & FAQ (everyone) and Admin Tutorials (clan admins) ----------
// Written for older family members: short questions in their words, numbered steps that
// name the exact button. Keep the button names here in step with the real pages.
function helpPage(title, intro, sections) {
  render(title, `
    <section class="card"><p style="margin:0">${intro}</p></section>
    ${sections.map(sec => `
      <section class="card help-card">
        <h2>${esc(sec.title)}</h2>
        ${sec.items.map(([q, a]) => `
          <details class="help-item">
            <summary>${esc(q)}</summary>
            <div class="help-answer">${a}</div>
          </details>`).join("")}
      </section>`).join("")}
  `, { wide: true });
}
const helpSteps = (...list) => `<ol>${list.map(x => `<li>${x}</li>`).join("")}</ol>`;
const helpBtn = (label) => `<strong>${label}</strong>`;

function pageHelp() {
  const S = helpSteps, B = helpBtn;
  helpPage("Help & FAQ",
    `Tap a question to see the answer. Still stuck? Ask your clan admin - they can help with anything here.`, [
    { title: "Signing in", items: [
      ["What do I type in the first box on the sign-in page?", `<p>At the top, tap ${B("Email")} or ${B("Phone number")} - whichever you'd rather use. The app remembers which one you picked on this phone or computer.</p><p>With ${B("Email")}: type your email, then your password, and tap ${B("Sign In")}.</p><p>With ${B("Phone number")}: type your mobile number, tick the box, and tap ${B("Text Me a Sign-In Code")}. Type the 6-digit code we text you - no password needed. Your number has to be on your account first (${B("My Profile")}, or ask your clan admin to add it).</p>`],
      ["I forgot my password. What do I do?", S(
        `On the sign-in page, tap ${B("Phone number")} at the top.`,
        `Type your phone number, tick the box, and tap ${B("Text Me a Sign-In Code")}.`,
        `Type the code. You're in! Then go to ${B("Settings")} to choose a new password.`) +
        `<p>No phone number on your account? Ask your clan admin to give you a temporary password.</p>`],
      ["Do I have to sign in every time?", `<p>No. The app keeps you signed in for 90 days on each phone or computer. You don't need to tap Sign Out when you're done.</p>`],
      ["How do I put the app on my phone's Home Screen?", `<p><strong>iPhone or iPad:</strong> open the site in Safari, tap the Share button (the square with an arrow), then ${B("Add to Home Screen")}.</p>
        <p><strong>Android:</strong> open the site in Chrome, tap the three dots at the top, then ${B("Add to Home screen")} or ${B("Install app")}.</p>
        <p>Then it opens like any other app.</p>`],
    ] },
    { title: "My wishlist", items: [
      ["How do I add a gift I'd like?", S(
        `Tap ${B("My Wishlist")} in the menu.`,
        `Tap ${B("+ Add a Gift Idea")}.`,
        `Type what it is. You can add notes (size, color), a web link, or a photo - all optional.`,
        `Tap ${B("Add to My List")}.`)],
      ["How do I show which gift I want most?", `<p>Your gifts are in order: the top one is your first choice. To move one, <strong>press and hold</strong> it, then drag it up or down and let go.</p>`],
      ["Will I find out who bought my gifts?", `<p>No - it stays a surprise. You'll never see which gift was bought or by whom. Once your Secret Santa starts shopping (or the last day for wishlists has passed), the gifts on your list can't be changed anymore.</p>`],
      ["How do I add a bundle of a few small things?", `<p>A bundle puts a few smaller things together as ONE gift, so together they add up to the event's gift amount.</p>` + S(
        `Tap ${B("+ Add a Gift Idea")} and fill in the first thing, like "Popcorn maker".`,
        `Tap ${B("+ Bundle Up Another Thing")} and fill in the next one - it has the same boxes: notes, web link, estimated price and photo.`,
        `Add as many as you like (up to 10). Tap ${B("Remove")} on one you don't want.`,
        `Tap ${B("Add to My List")}. It counts as one gift, and your Secret Santa sees everything in it.`)],
      ["What does \"Total with tax\" mean?", `<p>When you type an estimated price, the app adds sales tax so you can see about what it really costs (for a bundle, all the things together). If the total is more than your event's gift amount, or well under it, you'll see a yellow note - it's just a reminder, you can still save it.</p>`],
      ["Can I change or remove a gift?", `<p>Yes. On ${B("My Wishlist")}, tap ${B("Edit")} or ${B("Delete")} under the gift - until someone has bought it.</p>`],
    ] },
    { title: "My giftee (the person I'm buying for)", items: [
      ["How do I find out who I'm buying for?", S(
        `After your clan admin draws names, your dashboard shows ${B("Reveal My Giftee")}.`,
        `Tap it and watch the short countdown.`,
        `Your giftee's name appears. Only you can see it.`)],
      ["How do I see what my giftee wants?", `<p>Tap your giftee's name on your dashboard. Their profile shows what they like, their favorite colors, what <em>not</em> to give them, and their wishlist.</p>`],
      ["Why can't I see everyone's wishlist?", `<p>It depends on your clan. Your clan admin decides whether everyone can see every wishlist, or only the one for the person you're buying for. If you only see your giftee's list, that's the clan's choice - nothing is wrong.</p>`],
      ["How do I tell the family I bought something?", `<p>On your giftee's wishlist, tap ${B("I Bought This")} under the gift. Others in the event can see it's taken (your giftee can't), so nobody buys the same thing twice.</p>`],
      ["What if they change a gift after I bought it?", `<p>Once their Secret Santa buys something, or the last day for wishlists has passed, their list can't be changed anymore. Before that, if you bought something extra for them and they change or remove it, you get a notification saying what changed, so you can decide whether to swap what you got.</p>`],
      ["Can I ask my giftee a question without them knowing it's me?", `<p>Yes. On your giftee's profile, tap the ${B("Message")} button. They'll see it as coming from "your Secret Santa" - never your name.</p>`],
      ["How do I answer my Secret Santa?", `<p>Go to ${B("My Wishlist")}. Under your gifts, tap ${B("Message My Secret Santa")}. You won't see who they are.</p>`],
    ] },
    { title: "Events", items: [
      ["Where do I see the date, place and details?", `<p>Tap ${B("Events")} in the menu, then ${B("View Event Details")}. You'll see when and where, who's coming, and the dishes people are bringing.</p>`],
      ["How do I say what food I'm bringing?", S(
        `Open the event (${B("Events")}, then ${B("View Event Details")}).`,
        `In "Dishes to bring", tap ${B("Add My Dishes")}.`,
        `Type each dish and tap ${B("Save")}. You can change it later with ${B("Edit")}.`)],
      ["How do I join an event?", S(
        `Go to ${B("My Dashboard")} or ${B("Events")}.`,
        `Under "Events you can join", tap ${B("Join This Event")} beside it.`,
        `That's it - you're in the name draw, and you can add to your wishlist.`) +
        `<p>You can join until your clan admin draws names. After that, ask your clan admin.</p>`],
      ["I don't see an event my family is talking about.", `<p>If it's not under "Events you can join", names may already have been drawn, or it's over. Ask your clan admin to add you.</p>`],
    ] },
    { title: "My profile and settings", items: [
      ["How do I add my photo or change my name?", `<p>Tap ${B("My Profile")} in the menu, just under ${B("My Dashboard")}. Change your photo, the name your family sees, your phone, ${noHouses() ? "" : "household, "}and the things you like, then tap ${B("Save Profile")}.</p>`],
      ["The words are too small. Can I make them bigger?", `<p>Yes. Go to ${B("Settings")} and tick ${B("Larger text on this device")}. It only changes this phone or computer.</p>`],
      ["How do I get a notice on my phone when something happens?", S(
        `Go to ${B("Settings")}.`,
        `Tap ${B("Turn On Notifications")} and say "Allow".`) +
        `<p>On an iPhone or iPad, add the app to your Home Screen first (see "Signing in" above), then open it from there.</p>`],
      ["How do I change my password?", `<p>Go to ${B("Settings")}, type your new password, and tap ${B("Save My New Password")}.</p>`],
      ["I lost my phone. How do I sign it out?", `<p>On another phone or computer, go to ${B("Settings")} and tap ${B("Sign Out Other Devices")}.</p>`],
      ["How do I start my own clan?", `<p>You can run your own clan with the account you already have.</p><ol><li>Go to ${B("Settings")}.</li><li>Find "Start a new clan" and type a name for it.</li><li>Tap ${B("Start My Clan")}. You're its clan admin, and you stay in your other clans too.</li><li>Go to ${B("Manage My Clan")} to add your family, or share the registration link with them.</li></ol>`],
      ["How do I join another family's clan?", `<p>Ask that clan's admin for their clan code. Then go to ${B("Settings")}, find "Join another clan", type the code and ask to join. Once they let you in, you can switch between clans at the top of the menu.</p>`],
    ] },
  ]);
}

route(/^\/help$/, pageHelp);
route(/^\/admin\/tutorials$/, () => {
  if (FAMILY.role !== "admin") return go("/help");
  const S = helpSteps, B = helpBtn;
  helpPage("Admin Tutorials",
    `Step-by-step help for running your clan. Everything starts from ${B("Manage My Clan")} in the menu.`, [
    { title: "Getting your family in", items: [
      ["How do I invite my family?", S(
        `Go to ${B("Manage My Clan")}. While your clan is new, the "Getting started" card at the top has a ${B("Share Registration Link")} button. It's also in the last card, with a QR code.`,
        `Tap ${B("Share Registration Link")} to send it by text, WhatsApp or email - or let someone scan the QR code with their phone camera.`,
        `They make an account. You'll get a notice, and they wait for you.`,
        `Go to ${B("Members")} and tap ${B("Let In")} beside their name under "Waiting for approval".`)],
      ["Someone isn't good with phones. Can I make their account for them?", S(
        `Go to ${B("Members")}.`,
        `Tap ${B("Add a Member")} below the list. Fill in their Display Name, and their email or their phone number (at least one). Then tap ${B("Add Member")}.`,
        `A box shows their sign-in details. Tap ${B("Send Them Their Sign-In Details")} to text or email them.`) +
        `<p>With only a phone number, they don't need a password at all: on the sign-in page they tap ${B("Phone number")} and we text them a code. With an email, they get a temporary password and choose their own the first time they sign in.</p>`],
      ["The registration link got shared with the wrong person.", `<p>On ${B("Manage My Clan")}, tap ${B("Make a New Code")}. The old link and code stop working right away. Share the new one with your family.</p>`],
      ["How do I make someone else a clan admin too?", `<p>Go to ${B("Members")}, tap ${B("Edit")} beside their name, tick ${B("Clan admin")}, and tap ${B("Save Changes")}.</p>`],
    ] },
    ...(noHouses() ? [] : [{ title: "Households", items: [
      ["What is a household and why does it matter?", `<p>A household is people who live together (for example, a couple and their kids). When names are drawn, nobody gets someone from their own household - so you won't just buy for your spouse.</p>`],
      ["How do I set up households?", S(
        `Go to ${B("Households")}, type a name (like "Lola's House") and tap ${B("Add Household")}.`,
        `Go to ${B("Members")}, tap ${B("Edit")} beside each person, pick their household, and tap ${B("Save Changes")}.`) +
        `<p>Everyone in an event needs a household before names can be drawn. Members can also pick their own on My Profile.</p>`],
      ["We're a group of friends. Do we need households?", `<p>No. Before you create your first event, go to ${B("Manage My Clan")} and tick ${B("Don't use households")} under "Clan rules". It can't be changed once your clan has an event.</p>`],
    ] }]),
    { title: "Events and drawing names", items: [
      ["How do I start an event?", S(
        `Go to ${B("Manage Events")} and tap ${B("+ Create an Event")}.`,
        `Give it a name and date. Tick ${B("People bring dishes to share")} if it's a potluck.`,
        `Under "Who's joining?", tick everyone taking part.`,
        `Want a time, place, theme or gift amount? Tap ${B("More options")}. It's all optional.`,
        `Tap ${B("Create Event")}.`)],
      ["How do I draw names?", S(
        `Open the event (from ${B("Manage Events")} or your dashboard).`,
        `In the Admin card at the bottom, tap ${B("🎲 Draw Names")}.`,
        `Everyone gets a notice and taps ${B("Reveal My Giftee")} to see who they're buying for.`) +
        `<p>You'll only see how many names were drawn - never who got whom. That keeps it secret, even from you.</p>`],
      ["We're all in one room. Can everyone see their name at the same time?", `<p>Yes. When creating or editing the event, tick ${B("Draw names together, live")}. Ask everyone to open the app, then tap ${B("Draw Names")}. Every phone counts down together and shows each person their giftee at the same moment.</p>`],
      ["Someone needs to be added or removed after names are drawn.", `<p>Open the event and tap ${B("Start Over (Re-Draw Names)")} in the Admin card. Then ${B("Edit Details")} to change who's joining, and draw again. Starting over also erases the event's messages, so nobody's old Secret Santa is given away.</p>`],
      ["What are codenames?", `<p>If you tick ${B("Use fun codenames instead of real names")}, people see a fun nickname for their giftee instead of the real name. Good for a guessing game at the party.</p>`],
      ["Can I see everyone's wishlists?", `<p>Yes. Open the event and tap ${B("View Everyone's Wishlists")} in the Admin card. You always see every list there.</p>`],
      ["Who can see whose wishlist?", `<p>You decide. On ${B("Manage My Clan")}, the Clan rules switch ${B("Everyone can see and buy from every wishlist")}:</p><ul>
        <li><strong>On</strong> (the usual): everyone in an event can see every wishlist and help buy, so the family can share gifts.</li>
        <li><strong>Off</strong>: each person only sees the wishlist of the person they're buying for. Other people's lists are hidden from them.</li></ul>
        <p>Either way, nobody ever sees whether their own gifts were bought.</p>`],
      ["The event is over. What now?", `<p>Open the event and tap ${B("Archive Event")}. Everyone can still look back at it on the Events page, but nothing can be changed. Use ${B("Delete Event")} only to erase it completely (for example, a test event).</p>`],
    ] },
    { title: "Keeping everyone informed", items: [
      ["How do I post a message to the whole clan?", S(
        `Go to ${B("Post Announcement")}.`,
        `Type a title and your message.`,
        `Leave ${B("Show on Clan Dashboard")} ticked and tap ${B("Post to My Clan")}.`) +
        `<p>It shows on everyone's dashboard and they get a notice. Untick "Show on Clan Dashboard" later to take it down.</p>`],
      ["Someone hasn't added any gifts yet.", `<p>If the event has a "Last day to add wishlist gifts", the app reminds people with an empty wishlist each morning, and sends you the list of who's missing.</p>`],
    ] },
    { title: "Helping someone", items: [
      ["Someone forgot their password.", `<p>They can tap ${B("Phone number")} at the top of the sign-in page and get a texted code, if their phone number is on their account. If not, go to ${B("Members")}, tap ${B("Edit")} beside their name, then ${B("Reset Password")}, and tap ${B("Send Them Their Sign-In Details")}.</p>`],
      [`How do I fix someone's name, email${noHouses() ? " or phone" : ", phone or household"}?`, `<p>Go to ${B("Members")}, tap ${B("Edit")} beside their name, change it, and tap ${B("Save Changes")}.</p>`],
    ] },
    { title: "Clan rules", items: [
      ["What do the switches on Manage My Clan do?", `<p>They save as soon as you tick them:</p><ul>
        <li>${B("Everyone can see and buy from every wishlist")} - on: anyone can help buy for anyone. Off: people only see their own giftee's list.</li>
        <li>${B("Gift cards are allowed on wishlists")} - off: gifts mentioning a gift card are refused.</li>
        <li>${B("Members can see past events")} - off: members only see events that haven't happened yet.</li>
        <li>${B("Members can sign in with a texted code")} - off: everyone signs in with a password only.</li></ul>`],
      ["How do I set the sales tax?", S(
        `Go to ${B("Manage My Clan")}.`,
        `In the <strong>Sales tax</strong> card, type your city's rate (for example 10.25).`,
        `Tap ${B("Save Sales Tax")}.`) +
        `<p>Every gift's estimated price with tax uses it, in all your events. California is 7.25% statewide; most cities are higher.</p>`],
    ] },
  ]);
});

route(/^\/security$/, () => { location.replace("#/settings"); });

// Asked to join a clan with its code, and a clan admin hasn't let them in yet
// Signed in but not in a clan yet: set up your profile first, then join your clan
// (locked until the profile has something in it). Its own menu: My Dashboard (this page), My Profile,
// Events / My Wishlist / My Messages (pageNeedsClan) and Settings.
function profileStarted() {
  const u = ME.user;
  return !!(u.photo_url || u.about_me || u.likes || u.avoid_gifts || (u.favorite_colors || []).length);
}
function profileStepCard() {
  const done = profileStarted();
  return `
    <section class="card form-card${done ? "" : " next-step"}">
      <h2>1. Set up your profile ${done ? "✓" : ""}</h2>
      <p class="muted" style="margin-top:0">${done
        ? "Thanks! Your clan will see this once you're in. You can change it any time."
        : "Add a photo and a few things you like, so your Secret Santa knows what to get you."}</p>
      <button class="btn ${done ? "btn-quiet" : "btn-primary"}" onclick="go('/profile')">${done ? "Edit My Profile" : "Set Up My Profile"}</button>
    </section>`;
}
function pageNoFamily() {
  const hasPending = !!PENDING_JOIN_CODE;
  const ready = profileStarted();
  render("My Dashboard", `
    <h2 class="greeting">You're signed in! 🎉</h2>
    <p class="muted">You're not in a clan yet. Two quick steps:</p>
    ${profileStepCard()}
    <section class="card form-card${ready ? " next-step" : ""}">
      <h2>2. Join your clan</h2>
      ${ready ? `
      <p class="muted" style="margin-top:0">Type the clan code your clan admin gave you. Or ask them to add you.</p>
      <label for="jcode">Clan code</label>
      <input id="jcode" class="code-input" maxlength="8" style="text-transform:uppercase" autocomplete="off"
        value="${esc(PENDING_JOIN_CODE || "")}" ${hasPending ? "readonly" : ""}>
      <div id="msg"></div>
      <button class="btn btn-primary" id="joinBtn">Ask to Join</button>` : `
      <p class="muted" style="margin:0">Set up your profile first, then you can join your clan here.</p>`}
    </section>
  `);
  const joinBtn = document.getElementById("joinBtn");
  if (joinBtn) joinBtn.onclick = async () => {
    try {
      await api.post("/families/join", { join_code: document.getElementById("jcode").value });
      PENDING_JOIN_CODE = null;
      PENDING_JOIN_CLAN_NAME = null;
      boot();
    } catch (e) { showError(e); }
  };
}

// Asked to join a clan with its code, and a clan admin hasn't let them in yet
const WAITING_CHECK_MS = 15000;
function pageWaitingForApproval() {
  const names = ME.pending_families.map(f => f.name);
  render("My Dashboard", `
    <section class="card form-card center">
      <div style="font-size:3rem" aria-hidden="true">⏳</div>
      <h2>Waiting for your clan admin</h2>
      <p>You've asked to join <strong>${esc(names.join(", "))}</strong>.</p>
      <p class="muted">You don't need to do anything. Keep this page open: it checks by itself, and as soon as your clan admin lets you in, everything shows up here.</p>
      <button class="btn btn-primary" id="checkAgainBtn">Check Again</button>
      <p class="login-link"><a href="#" id="otherCodeLink">Use a different clan code</a></p>
    </section>
    ${profileStarted() ? "" : profileStepCard().replace("1. Set up your profile", "While you wait: set up your profile")}
  `);
  document.getElementById("checkAgainBtn").onclick = () => boot();
  // Checks on its own while this page is showing, so nobody has to keep tapping
  const timer = setInterval(async () => {
    if (!document.getElementById("checkAgainBtn")) return clearInterval(timer);   // left the page
    if (document.hidden) return;
    try {
      const me = await api.get("/auth/me");
      const answered = me.families.length > 0 || me.pending_families.length !== ME.pending_families.length;
      if (answered && document.getElementById("checkAgainBtn")) { clearInterval(timer); boot(); }
    } catch (_) { /* offline for a moment - try again next time */ }
  }, WAITING_CHECK_MS);
  document.getElementById("otherCodeLink").onclick = (e) => { e.preventDefault(); pageNoFamily(); };
}

// Events / My Wishlist / My Messages before someone is in a clan
function pageNeedsClan() {
  render("Secret Santa", `
    <section class="card form-card center">
      <p>Once you're in a clan, your events, wishlist and messages show up here.</p>
      <button class="btn btn-primary" onclick="go('/')">Go to My Dashboard</button>
    </section>`);
}

// ---------- main pages ----------
// One label/value row of a details list (skipped when there's no value).
function detailRow(label, valueHtml, cls = "") {
  return valueHtml ? `<dt>${label}</dt><dd class="${cls}">${valueHtml}</dd>` : "";
}
const TBA = `<span class="muted">To be announced</span>`;

// My giftee's name for an event; a link to their profile unless codenames are on
// (the profile would reveal the real name). `d` is my assignment (assigned: true).
function gifteeLink(ev, d) {
  if (!d.revealed && ev.status !== "completed") {
    return `<a class="person-link reveal-link" href="#/events/${ev.id}/my-person">🎁 Reveal My Giftee →</a>`;
  }
  return ev.use_codenames || !d.giftee_user_id
    ? `<strong>${esc(d.giftee_display_name)}</strong>`
    : `<a class="person-link" href="#/events/${ev.id}/clan/${d.giftee_user_id}"><strong>${esc(d.giftee_display_name)}</strong> →</a>`;
}

// Shown when someone isn't in any upcoming event (members only ever see the events they're in).
const NOT_JOINING = "You're not joining any upcoming events right now. If that doesn't look right, please contact your clan admin.";
const NOT_JOINING_ADMIN = "You're not joining any upcoming events right now.";

// One upcoming event on the dashboard. `d` is my assignment there (null when I'm not in it).
// "Events you can join": the clan's upcoming events I'm not in yet, until names are drawn
// (asked for by the user - members add themselves instead of waiting for the clan admin).
// One green Join button each; wireJoinEventButtons() after render().
function joinableCard(list) {
  if (!list.length) return "";
  return `
    <section class="card">
      <h2>Events you can join</h2>
      <p class="muted" style="margin-top:0">Your clan is planning ${list.length === 1 ? "this" : "these"}. Join to be in the name draw and make your wishlist.</p>
      <ul class="name-list">${list.map(e => `
        <li><span><strong>${esc(e.name)}</strong><br><span class="muted">${esc(fmtEventDate(e.event_date))}</span></span>
          <button class="btn btn-green btn-row" data-join-event="${e.id}">Join This Event</button></li>`).join("")}
      </ul>
    </section>`;
}
function wireJoinEventButtons() {
  $app.querySelectorAll("[data-join-event]").forEach(b => b.onclick = async () => {
    b.disabled = true;
    try {
      const r = await api.post(`/events/${b.dataset.joinEvent}/join`);
      await navigate();
      $app.prepend(h(alertBox(r.message, true)));
    } catch (e) { b.disabled = false; showError(e); }
  });
}
async function getJoinable() {
  try { return await api.get(`/families/${FAMILY.id}/events/joinable`); } catch (_) { return []; }
}

function dashEventBlock(e, d) {
  const gifteeHtml = !d ? `<span class="muted">You're not in this event.</span>`
    : !d.assigned ? `<span class="muted">${e.live_draw && e.status === "open"
        ? "Names are drawn live, together. Keep the app open!" : esc(d.message)}</span>`
    : gifteeLink(e, d);
  return `
    <div class="event-block">
      <h3 class="event-title"><a class="person-link" href="#/events/${e.id}">${esc(e.name)}</a>${e.status === "completed" ? ` <span class="status-tag tag-done">Archived</span>` : ""}</h3>
      <dl class="detail-list">
        <dt>My Giftee</dt><dd>${gifteeHtml}</dd>
        <dt>Date</dt><dd>${esc(fmtEventDate(e.event_date))}</dd>
        ${e.theme ? `<dt>Theme</dt><dd>${esc(e.theme)}</dd>` : ""}
        ${e.wishlist_deadline && e.wishlist_deadline >= todayIso() && e.status !== "completed"
          ? `<dt>Wishlist due</dt><dd>${esc(fmtEventDate(e.wishlist_deadline))}</dd>` : ""}
      </dl>
      <div class="event-actions">
        <button class="btn btn-outline" onclick="go('/events/${e.id}/wishlist')">My Wishlist</button>
      </div>
      <button class="btn btn-secondary btn-block" onclick="go('/events/${e.id}')">View Event Details</button>
    </div>`;
}

// The ONE thing worth doing next, shown at the top of the dashboard: the soonest event
// that needs something, in this order - watch the giftee reveal, add a first wishlist
// gift, finish setting up the account (phone, household), then go find the gift. Nothing
// to do, no card. `mine` / `wishes` line up with `upcoming` (soonest first).
function nextStep(upcoming, mine, wishes, needsHouse) {
  const live = upcoming.map((e, i) => ({ e, d: mine[i], w: wishes[i] })).filter(x => x.e.status !== "completed");
  const reveal = live.find(x => x.d.assigned && !x.d.revealed);
  if (reveal) return {
    title: "Your giftee is ready! 🎁",
    text: `Names have been drawn for ${esc(reveal.e.name)}. Tap to find out who you're giving a gift to.`,
    button: "Reveal My Giftee", path: `/events/${reveal.e.id}/my-person`,
  };
  const empty = live.find(x => !x.w.items.length && !x.w.deadline_passed);
  if (empty) return {
    title: "Add to your wishlist",
    text: `So your Secret Santa knows what to get you for ${esc(empty.e.name)}.`
      + (empty.w.deadline ? ` Please add your gifts by <strong>${esc(fmtEventDate(empty.w.deadline))}</strong>.` : "")
      ,
    button: "Add a Gift Idea", path: `/events/${empty.e.id}/wishlist/new`, setup: true,
  };
  if (!ME.user.phone || needsHouse) return {
    title: "Finish setting up your account",
    text: [!ME.user.phone ? "Add your phone number so you can sign in with a texted code instead of a password." : "",
           needsHouse ? "Pick your household, so your clan can see who's grouped with who." : ""].join(" "),
    button: "Go to My Profile", path: "/profile", setup: true,
  };
  const shop = live.find(x => x.d.assigned);
  if (shop) return {
    title: `Find a gift for ${esc(shop.d.giftee_display_name)}`,
    text: "See their wishlist, and tap \"I Bought This\" once you've got something.",
    button: "See Their Wishlist",
    path: shop.e.use_codenames || !shop.d.giftee_user_id ? `/events/${shop.e.id}/my-person` : `/events/${shop.e.id}/clan/${shop.d.giftee_user_id}`,
  };
  return null;
}

route(/^\/$/, async () => {
  // The whole Display Name: its first word is often a title ("Ate Glad", "Lola Mimi", "Uncle Bob")
  const first = (ME.user.full_name || "").trim() || "there";
  const [all, anns, joinable, households] = await Promise.all([
    api.get(`/families/${FAMILY.id}/events`),
    api.get(`/families/${FAMILY.id}/announcements`),
    getJoinable(),
    api.get(`/families/${FAMILY.id}/households`).catch(() => []),
  ]);
  // No households in the clan yet = nothing to pick, so it can't hold their setup up
  const needsHouse = !noHouses() && !FAMILY.household_id && households.length > 0;
  // Only the events I'm joining (a clan admin can see the rest under Manage My Clan > Events).
  const upcoming = all.filter(e => e.i_am_participating && !eventHasHappened(e) && e.status !== "cancelled")
    .sort((x, y) => x.event_date.localeCompare(y.event_date));
  const [mine, wishes] = await Promise.all([
    Promise.all(upcoming.map(e => api.get(`/events/${e.id}/assignments/mine`))),
    Promise.all(upcoming.map(e => api.get(`/events/${e.id}/wishlists/mine`))),
  ]);
  const annHtml = anns.length ? annTable(anns) : `<p class="muted" style="margin:0">No announcements yet.</p>`;
  const sections = [
    `<div class="greeting"><h2>Hello, ${esc(first)}! 👋</h2></div>`,
  ];

  // The Getting started checklist covers the setup steps (wishlist, phone, household), so
  // "Your next step" only shows alongside it for what can't wait: reveal, shopping.
  const startCard = memberStartCard(upcoming, wishes, joinable, mine, needsHouse);
  let step = nextStep(upcoming, mine, wishes, needsHouse);
  if (step && step.setup && startCard) step = null;
  if (step) {
    sections.push(`
    <section class="card next-step">
      <p class="next-step-kicker">Your next step</p>
      <h2>${step.title}</h2>
      <p>${step.text}</p>
      <button class="btn btn-primary btn-block" onclick="go('${step.path}')">${step.button}</button>
    </section>`);
  }

  if (startCard) sections.push(startCard);

  sections.push(`<div class="dash-section"><h2>Announcements</h2>${annHtml}</div>`);

  sections.push(upcoming.length ? `
    <section class="card">
      <h2>My upcoming event${upcoming.length === 1 ? "" : "s"}</h2>
      ${upcoming.map((e, i) => dashEventBlock(e, mine[i])).join("")}
    </section>` : `
    <section class="card">
      <h2>My upcoming events</h2>
      <p class="muted">${joinable.length ? "You're not joining any events yet. You can join one below." : FAMILY.role === "admin" ? NOT_JOINING_ADMIN : NOT_JOINING}</p>
      ${FAMILY.role === "admin" ? `<button class="btn btn-secondary" style="width:auto" onclick="go('/admin/events')">Manage Events</button>` : ""}
    </section>`);

  if (joinable.length) sections.push(joinableCard(joinable));

  if (FAMILY.role === "admin") {
    sections.push(`
    <section class="card">
      <h2>Admin</h2>
      <button class="btn btn-primary btn-block" onclick="go('/admin')">Manage My Clan</button>
    </section>`);
  }

  render("My Dashboard", sections.join(""));
  wireJoinEventButtons();
  $app.querySelectorAll("[data-del-ann]").forEach(b => b.onclick = async () => {
    if (!(await askFirst("Delete this announcement?"))) return;
    await api.del(`/announcements/${b.dataset.delAnn}`);
    navigate();
  });
});

// Dish sign-up card on the event page. Open until the event is archived; each person
// has ONE entry that can hold several dishes, which they can edit or remove.
const MAX_DISHES = 10;
function mountDishes(el, ev, initial) {
  let entries = initial;
  const canEdit = ev.i_am_participating && (ev.status === "open" || ev.status === "matched");
  const mineEntry = () => entries.find(e => e.user.id === ME.user.id);
  const msg = (html) => { el.querySelector("#dishMsg").innerHTML = html; };

  function view() {
    let body;
    {
      const list = entries.length ? `<ul class="dish-list">${entries.map(e => `
        <li class="dish-entry">
          <a class="person-link" href="#/events/${ev.id}/clan/${e.user.id}">${avatarHtml(e.user, "avatar-sm")}<span>${esc(e.user.display_name)}${e.user.id === ME.user.id ? ` <span class="muted">(you)</span>` : ""}</span></a>
          <div class="dish-chips">${e.dishes.map(d => `<span class="dish-chip">${esc(d.name)}</span>`).join("")}</div>
          ${canEdit && e.user.id === ME.user.id ? `<div class="dish-entry-actions">
            <button class="btn btn-secondary" data-edit-dishes>Edit</button>
            <button class="btn btn-quiet" data-remove-dishes>Remove</button></div>` : ""}
        </li>`).join("")}</ul>`
        : `<p class="muted" style="margin:0 0 .6rem">No one has added a dish yet.</p>`;
      body = list + (canEdit && !mineEntry()
        ? `<button class="btn btn-primary" style="width:auto;margin-bottom:0" data-edit-dishes>Add My Dishes</button>` : "");
    }
    el.innerHTML = `<h2>Dishes to bring</h2><div id="dishMsg"></div>${body}`;
    el.querySelectorAll("[data-edit-dishes]").forEach(b => b.onclick = editor);
    const remove = el.querySelector("[data-remove-dishes]");
    if (remove) remove.onclick = async () => {
      if (!(await askFirst("Remove all of your dishes from the list?"))) return;
      try { entries = await api.del(`/events/${ev.id}/dishes/mine`); view(); }
      catch (e) { msg(alertBox(e.message)); }
    };
  }

  function editor() {
    const mine = mineEntry();
    el.innerHTML = `
      <h2>${mine ? "Edit my dishes" : "What are you bringing?"}</h2>
      <div id="dishMsg"></div>
      <div id="dishRows"></div>
      <button type="button" class="btn btn-quiet" style="width:auto" id="addDishRow">+ Add another dish</button>
      <div class="form-actions">
        <button class="btn btn-primary" id="saveDishes">Save</button>
        <button class="btn btn-quiet" id="cancelDishes">Cancel</button>
      </div>`;
    const rows = el.querySelector("#dishRows");
    const addBtn = el.querySelector("#addDishRow");
    const sync = () => {   // keep one row at least, and cap how many
      addBtn.hidden = rows.children.length >= MAX_DISHES;
      rows.querySelectorAll(".icon-btn").forEach(b => { b.hidden = rows.children.length === 1; });
    };
    const addRow = (value = "") => {
      const row = h(`<div class="dish-row"><input maxlength="120" aria-label="Dish name" value="${esc(value)}"><button type="button" class="icon-btn" aria-label="Remove this dish">✕</button></div>`).firstElementChild;
      row.querySelector(".icon-btn").onclick = () => { row.remove(); sync(); };
      row.querySelector("input").onkeydown = (e) => {   // Enter starts the next dish
        if (e.key !== "Enter") return;
        e.preventDefault();
        if (e.target.value.trim() && rows.children.length < MAX_DISHES) addRow().querySelector("input").focus();
      };
      rows.append(row);
      sync();
      return row;
    };
    (mine ? mine.dishes.map(d => d.name) : [""]).forEach(name => addRow(name));
    rows.querySelector("input").focus();
    addBtn.onclick = () => addRow().querySelector("input").focus();
    el.querySelector("#cancelDishes").onclick = view;
    el.querySelector("#saveDishes").onclick = async () => {
      const dishes = [...rows.querySelectorAll("input")].map(i => i.value.trim()).filter(Boolean);
      if (!dishes.length) return msg(alertBox("Please type a dish, or press Cancel."));
      try { entries = await api.put(`/events/${ev.id}/dishes/mine`, { dishes }); view(); }
      catch (e) { msg(alertBox(e.message)); }
    };
  }
  view();
}

// Events (sidebar): every event I'm joining - upcoming first, then past - each in its own
// card, laid out like an event on the dashboard. An archived one opens as a read-only record.
route(/^\/events$/, async () => {
  const [all, joinable] = await Promise.all([api.get(`/families/${FAMILY.id}/events`), getJoinable()]);
  const mine = all.filter(e => e.i_am_participating && e.status !== "cancelled");
  const upcoming = mine.filter(e => !eventHasHappened(e)).sort((x, y) => x.event_date.localeCompare(y.event_date));
  const past = mine.filter(eventHasHappened).sort((x, y) => y.event_date.localeCompare(x.event_date));
  const shown = [...upcoming, ...past];
  const assignments = await Promise.all(shown.map(e => api.get(`/events/${e.id}/assignments/mine`)));
  const card = (e) => `<section class="card">${dashEventBlock(e, assignments[shown.indexOf(e)])}</section>`;
  render("Events", `
    <h2 class="section-title" style="margin-top:0">Upcoming</h2>
    ${upcoming.length ? upcoming.map(card).join("")
      : `<div class="card"><p class="muted" style="margin:0">${joinable.length ? "You're not joining any events yet. You can join one below." : FAMILY.role === "admin" ? NOT_JOINING_ADMIN : NOT_JOINING}</p></div>`}
    ${joinableCard(joinable)}
    ${past.length ? `<h2 class="section-title">Past</h2>${past.map(card).join("")}` : ""}
  `);
  wireJoinEventButtons();
});
// The old Past Events address still works.
route(/^\/past$/, () => { location.replace("#/events"); });

// "My Wishlist" and "My Messages" belong to an event. With one upcoming event I'm joining
// they go straight to it; with several, a simple picker (just the event's name) - not the
// full event details shown on the Events page.
async function eventChooser(title, label, pathFor) {
  const all = await api.get(`/families/${FAMILY.id}/events`);
  const mine = all.filter(e => e.i_am_participating && !eventHasHappened(e) && e.status !== "cancelled")
    .sort((x, y) => x.event_date.localeCompare(y.event_date));
  if (mine.length === 1) { location.replace(`#${pathFor(mine[0])}`); return; }
  if (!mine.length) {
    return render(title, `<div class="card"><p style="margin:0">${FAMILY.role === "admin" ? NOT_JOINING_ADMIN : NOT_JOINING}</p></div>`);
  }
  render(title, `
    <p class="muted" style="margin-top:0">You're joining more than one event. Which one?</p>
    <div class="wish-grid">${mine.map(e => `
      <a class="wish-card card-link event-picker-card" href="#${pathFor(e)}"><strong>${esc(e.name)} ${label}</strong></a>`).join("")}</div>`);
}
route(/^\/wishlist$/, () => eventChooser("My Wishlist", "Wishlist", e => `/events/${e.id}/wishlist`));
route(/^\/messages$/, () => eventChooser("My Messages", "Messages", e => `/events/${e.id}/messages`));

// The event page any clan member can open: what/where/when, the rules the clan
// admin set, and who's coming (each row opens that person's profile).
route(/^\/events\/(\d+)$/, async (id) => {
  const [ev, people, dishes] = await Promise.all([
    api.get(`/events/${id}`), api.get(`/events/${id}/attendees`), api.get(`/events/${id}/dishes`),
  ]);
  const st = eventStatus(ev);
  const mine = ev.i_am_participating ? await api.get(`/events/${id}/assignments/mine`) : null;
  const drawStatus = FAMILY.role === "admin" && ev.status === "matched"
    ? await api.get(`/events/${id}/assignments/status`) : null;
  const gm = people.find(u => u.id === ev.game_master_id);
  const extras = [
    detailRow("Game master", gm ? `<a class="person-link" href="#/events/${id}/clan/${gm.id}">${esc(gm.display_name)}</a>` : ""),
    detailRow("Theme", esc(ev.theme)),
    detailRow("Gift amount", ev.budget_amount ? `${esc(ev.budget_currency)} ${ev.budget_amount}` : ""),
    detailRow("Last day to add gifts", ev.wishlist_deadline ? esc(fmtEventDate(ev.wishlist_deadline)) : ""),
    detailRow("Rules", esc(ev.rules)),
    detailRow("What to bring", esc(ev.what_to_bring)),
    detailRow("Additional Details", esc(ev.other_info)),
  ].join("");
  const isAdmin = FAMILY.role === "admin";
  const household = (u) => u.household_name ? esc(u.household_name)
    : isAdmin && ev.status === "open" ? "⚠ No household yet" : "—";
  const rows = people.map(u => `
    <li><a class="person-link person-row" href="#/events/${id}/clan/${u.id}">${avatarHtml(u, "avatar-sm")}<span>${esc(u.display_name)}${u.id === ME.user.id ? ` <span class="muted">(you)</span>` : ""}</span>${noHouses() ? "" : `<span class="person-household">${household(u)}</span>`}</a></li>`).join("");
  render(ev.name, `
    ${ev.status === "completed" ? archivedBanner() : ""}
    <section class="card">
      <h2>${esc(ev.name)} <span class="status-tag ${st.cls}">${st.label}</span></h2>
      <dl class="detail-list">
        <dt>Date</dt><dd>${esc(fmtEventDate(ev.event_date))}</dd>
        <dt>Time</dt><dd>${ev.event_time ? esc(fmtEventTime(ev.event_time)) : TBA}</dd>
        <dt>Where</dt><dd>${ev.location ? esc(ev.location) : TBA}</dd>
        ${extras}
      </dl>
      ${extras ? "" : `<p class="muted">Your clan admin hasn't added rules or other details yet.</p>`}
      ${ev.i_am_participating ? `<button class="btn btn-primary btn-block" onclick="go('/events/${id}/wishlist')">My Wishlist</button>` : ""}
    </section>
    ${mine && mine.assigned ? `
    <section class="card">
      <h2>Your Giftee is</h2>
      <p class="giftee-name">${gifteeLink(ev, mine)}</p>
    </section>` : ""}
    ${ev.dishes_enabled ? `<section class="card" id="dishCard"></section>` : ""}
    <section class="card">
      <h2>Who's coming (${people.length})</h2>
      ${people.length
        ? `${noHouses() ? "" : `<div class="list-head people-head">Household</div>`}<ul class="people-rows">${rows}</ul>`
        : `<p class="muted" style="margin:0">No one has been added to this event yet.</p>`}
    </section>
    ${isAdmin ? `
    <section class="card">
      <h2>Admin</h2>
      <div id="msg"></div>
      ${drawStatus ? `<div class="alert alert-ok">✅ Names are drawn! ${drawStatus.revealed} of ${drawStatus.matched} people have peeked.</div>` : ""}
      <div class="form-actions">
        ${ev.status !== "completed" ? `<button class="btn btn-secondary" onclick="go('/admin/events/${id}/edit')">Edit Details</button>` : ""}
        ${ev.status === "open" ? `<button class="btn btn-primary" id="drawBtn">🎲 Draw Names</button>` : ""}
        ${ev.status === "matched" ? `<button class="btn btn-quiet" id="rerollBtn">Start Over (Re-Draw Names)</button>` : ""}
        ${ev.status !== "completed" ? `<button class="btn btn-quiet" id="archiveBtn">Archive Event</button>` : ""}
        <button class="btn btn-quiet" onclick="go('/admin/events/${id}/wishlists')">View Everyone's Wishlists</button>
        <button class="btn btn-quiet" id="deleteEventBtn">Delete Event</button>
      </div>
    </section>` : ""}
  `, { wide: true });
  const deleteEventBtn = document.getElementById("deleteEventBtn");
  if (deleteEventBtn) deleteEventBtn.onclick = () => deleteEvent(ev, () => go("/admin/events"));
  const drawBtn = document.getElementById("drawBtn");
  if (drawBtn) drawBtn.onclick = async () => {
    // Before drawing: who's in, and who in the clan is NOT in this event yet
    let joiningNames = [], left = [];
    try {
      const parts = await api.get(`/events/${id}/participants`);   // every clan member, ticked or not
      const names = (want) => parts.filter(p => p.is_participating === want)
        .map(p => p.user.display_name || p.user.full_name).sort((a, b) => a.localeCompare(b));
      joiningNames = names(true); left = names(false);
    } catch (e) { return showError(e); }
    const ok = await confirmDialog({
      title: "Draw names now?",
      html: `<p><strong>${joiningNames.length} ${joiningNames.length === 1 ? "person is" : "people are"} joining:</strong> ${esc(joiningNames.join(", "))}</p>
        ${left.length ? `<div class="alert alert-info" style="text-align:left"><strong>Not in this event yet:</strong> ${esc(left.join(", "))}.<br>
          To include them, tap Cancel, then Edit Details and tick them under "Who's joining?".</div>`
          : `<p class="muted">Everyone in the clan is included.</p>`}
        ${ev.live_draw ? `<p><strong>Live draw:</strong> everyone with the app open sees the countdown now, and their giftee in 20 seconds. Is everyone ready?</p>` : ""}`,
      okLabel: left.length ? "Draw Names Anyway" : "Yes, Draw Names",
    });
    if (!ok) return;
    try {
      const r = await api.post(`/events/${id}/assignments/generate`);
      if (ev.live_draw) { checkLiveDraw(); return; }
      const repeat = r.repeated
        ? ` Heads up: ${r.repeated} ${r.repeated === 1 ? "person has" : "people have"} the same giftee as in an earlier event, because there aren't enough people to avoid it.` : "";
      document.getElementById("msg").innerHTML = alertBox(`🎉 Done! ${r.matched} people matched.${repeat}`, true);
      setTimeout(navigate, repeat ? 5000 : 1200);
    } catch (e) { showError(e); }
  };
  const rerollBtn = document.getElementById("rerollBtn");
  if (rerollBtn) rerollBtn.onclick = async () => {
    const ok = await confirmDialog({
      title: "Delete this draw?",
      html: `<p>This <strong>deletes the names already drawn</strong> for ${esc(ev.name)} - everyone loses their giftee - and erases this event's Secret Santa messages.</p>
        <p>You'll need to draw names again, and everyone will get a new giftee. This can't be undone.</p>
        <p><strong>Are you sure?</strong></p>`,
      okLabel: "Yes, Delete the Draw",
    });
    if (!ok) return;
    try { await api.del(`/events/${id}/assignments`); navigate(); }
    catch (e) { showError(e); }
  };
  const archiveBtn = document.getElementById("archiveBtn");
  if (archiveBtn) archiveBtn.onclick = async () => {
    if (!(await askFirst("Archive this event? Everyone can still look at its messages, wishlists and dishes, but no one will be able to send messages, change wishlists, add dishes or edit it anymore. This can't be undone."))) return;
    try {
      await api.post(`/events/${id}/complete`);
      navigate();
    } catch (e) { showError(e); }
  };
  if (ev.dishes_enabled) mountDishes(document.getElementById("dishCard"), ev, dishes);
});

route(/^\/events\/(\d+)\/my-person$/, async (id) => {
  const [d, ev] = await Promise.all([api.get(`/events/${id}/assignments/mine`), api.get(`/events/${id}`)]);
  if (!d.assigned) return render("My Giftee", `<div class="card center"><p>${esc(d.message)}</p></div>`);
  if (d.waiting) {
    // Live draw still counting down: join everyone else's countdown
    render("My Giftee", `<div class="card center"><p>Names are being drawn for ${esc(ev.name)}. Everyone sees theirs at the same moment!</p></div>`);
    return startLiveReveal(Number(id), d.reveal_at - d.server_now + Date.now());
  }
  const archived = ev.status === "completed";
  const firstLook = !d.revealed && !archived;
  // The names that flick past during the countdown (fetched first, so the page under it
  // never shows the answer before the countdown is covering it).
  const people = firstLook && !ev.use_codenames ? await api.get(`/events/${id}/attendees`).catch(() => []) : [];
  const budget = d.budget_amount
    ? `<p class="center muted">Gift budget: <strong>${esc(d.budget_currency)} ${d.budget_amount}</strong></p>` : "";
  render("My Giftee", `
    ${archived ? archivedBanner() : ""}
    <p class="center" style="margin-top:2rem">You ${archived ? "gave" : "are giving"} a gift to…</p>
    <div class="reveal-name">🎁 ${esc(d.giftee_display_name)}</div>
    ${budget}
    ${archived ? "" : `<p class="center muted">Shh — it's a secret! 🤫</p>`}
    ${ev.use_codenames || !d.giftee_user_id ? "" : `<button class="btn btn-primary" onclick="go('/events/${id}/clan/${d.giftee_user_id}')">See Their Wishlist</button>`}
    ${archived ? "" : `<button class="btn btn-secondary" onclick="go('/events/${id}/messages/giftee')">Send Them a Secret Message</button>`}
  `, { card: true });
  if (!firstLook) return;
  // First look: play the countdown over the page, then remember it's been seen.
  playGifteeReveal({
    getName: async () => d.giftee_display_name,
    otherNames: people.filter(u => u.id !== ME.user.id).map(u => u.display_name),
    onRevealed: () => api.post(`/events/${id}/assignments/mine/reveal`).catch(() => {}),
  });
});

// ---------- live draw ----------
// An event with "Draw names together, live": when the clan admin taps Draw Names, every
// phone with the app open (any page) gets the same countdown, ending at the same moment
// (the server's reveal_at, adjusted for this phone's clock), and then its own giftee.
// The app asks GET /live-draw every few seconds while such an event is waiting for names,
// and about twice a minute otherwise.
const LIVE_OPEN = new Set();
let liveTimer = 0;
async function checkLiveDraw() {
  clearTimeout(liveTimer);
  if (!ME?.authenticated || !FAMILY) return;
  let watching = false;
  if (document.visibilityState === "visible") {
    try {
      const r = await api.get("/live-draw");
      watching = r.watching;
      const offset = r.server_now - Date.now();
      for (const dr of r.draws) startLiveReveal(dr.event_id, dr.reveal_at - offset);
    } catch (_) { /* offline for a moment - try again next time */ }
  }
  liveTimer = setTimeout(checkLiveDraw, watching ? 2500 : 30000);
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState !== "visible") return;
  checkLiveDraw();
  if (ME && ME.authenticated) refreshBadge();   // also brings up a waiting nudge
});

async function startLiveReveal(eventId, endAt) {
  if (LIVE_OPEN.has(eventId)) return;
  LIVE_OPEN.add(eventId);
  const ev = await api.get(`/events/${eventId}`).catch(() => null);
  const people = ev && !ev.use_codenames ? await api.get(`/events/${eventId}/attendees`).catch(() => []) : [];
  playGifteeReveal({
    endAt,
    kicker: "Everyone's names are being drawn…",
    otherNames: people.filter(u => u.id !== ME.user.id).map(u => u.display_name),
    // Asked for right at the shared moment; a phone whose clock runs a little fast just
    // asks again until the server says it's time.
    getName: async () => {
      for (let i = 0; i < 20; i++) {
        const d = await api.get(`/events/${eventId}/assignments/mine`).catch(() => null);
        if (d && d.assigned && !d.waiting) return d.giftee_display_name;
        await new Promise(r => setTimeout(r, 400));
      }
      return null;
    },
    onRevealed: () => api.post(`/events/${eventId}/assignments/mine/reveal`).catch(() => {}),
    onClose: (revealed) => {
      LIVE_OPEN.delete(eventId);
      if (revealed) navigate();       // the page underneath now shows the name
    },
  });
}

// The countdown that reveals someone's giftee: 15 seconds the first time they look, or, in
// a live draw, until the shared `endAt` (Date.now() time). Runs on the clock (not frame
// counts) so a backgrounded tab still finishes on time; leaving the page part-way stops it
// without counting as seen. `getName` gives the name at the end, `onRevealed` runs as it
// appears and `onClose(revealed)` when the overlay goes away.
const REVEAL_SECONDS = 15;
const SHUFFLE_EMOJI = ["🎁", "🎄", "⭐", "🎅", "❄️", "🔔", "🦌", "🍪"];
function playGifteeReveal({ getName, otherNames, onRevealed, onClose = () => {},
                           endAt = Date.now() + REVEAL_SECONDS * 1000,
                           kicker = "Drawing your giftee…" }) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const pool = otherNames.length > 1 ? otherNames : SHUFFLE_EMOJI;
  const buzz = (p) => { try { navigator.vibrate && navigator.vibrate(p); } catch (_) { /* not supported */ } };
  const stage = h(`
    <div class="reveal-stage" role="dialog" aria-modal="true" aria-label="Revealing your giftee">
      <div class="reveal-countdown">
        <p class="reveal-kicker">${esc(kicker)}</p>
        <div class="reveal-ring">
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle class="ring-track" cx="60" cy="60" r="54"></circle>
            <circle class="ring-fill" cx="60" cy="60" r="54"></circle>
          </svg>
          <span class="reveal-count">${Math.max(1, Math.ceil((endAt - Date.now()) / 1000))}</span>
        </div>
        <div class="reveal-gift" aria-hidden="true">🎁</div>
        <p class="reveal-shuffle" aria-hidden="true">&nbsp;</p>
      </div>
      <div class="reveal-result" aria-live="polite" hidden>
        <p class="reveal-kicker">You are giving a gift to…</p>
        <div class="reveal-final"></div>
        <p class="reveal-hint">Tap anywhere to continue</p>
      </div>
    </div>`).firstElementChild;
  document.body.append(stage);
  document.body.classList.add("reveal-open");
  const $ = (sel) => stage.querySelector(sel);
  const countEl = $(".reveal-count"), shuffleEl = $(".reveal-shuffle");
  stage.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, easing: "ease-out" });

  const startAt = Date.now();
  const total = Math.max(endAt - startAt, 1);
  const ring = $(".ring-fill");
  ring.style.animation = "none";      // drawn from the clock below, so it matches endAt
  let shown = Infinity, lastShuffle = 0, raf = 0, revealed = false, closeTimer = 0, closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(raf);
    clearTimeout(closeTimer);
    window.removeEventListener("hashchange", close);
    document.body.classList.remove("reveal-open");
    onClose(revealed);
    if (!stage.isConnected) return;
    stage.animate([{ opacity: 1 }, { opacity: 0 }], { duration: reduce ? 150 : 300, easing: "ease-in" })
      .finished.then(() => stage.remove(), () => stage.remove());
  };
  window.addEventListener("hashchange", close);

  const pop = (el, big) => el.animate(reduce
    ? [{ opacity: .4 }, { opacity: 1 }]
    : [{ transform: `scale(${big ? 1.6 : 1.35})`, opacity: .35 }, { transform: "scale(1)", opacity: 1 }],
    { duration: 450, easing: "cubic-bezier(.34, 1.56, .64, 1)" });

  const reveal = async () => {
    revealed = true;
    const name = await getName();
    if (closed) return;
    if (!name) { revealed = false; close(); return; }
    $(".reveal-countdown").hidden = true;
    $(".reveal-result").hidden = false;
    const finalEl = $(".reveal-final");
    finalEl.textContent = name;
    stage.classList.add("is-revealed");
    finalEl.animate(reduce
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [{ transform: "scale(.3)", opacity: 0 }, { transform: "scale(1)", opacity: 1 }],
      { duration: reduce ? 300 : 700, easing: "cubic-bezier(.34, 1.56, .64, 1)" });
    $(".reveal-hint").animate([{ opacity: 0 }, { opacity: 0, offset: .6 }, { opacity: 1 }], { duration: 1500 });
    if (!reduce) confettiBurst(stage);
    buzz([60, 40, 120]);
    onRevealed();
    stage.addEventListener("click", close);
    closeTimer = setTimeout(close, 9000);
  };

  const tick = (now) => {
    const t = Date.now();
    const elapsed = (t - startAt) / 1000;
    const left = Math.ceil((endAt - t) / 1000);
    ring.style.strokeDashoffset = String(339.3 * Math.min((t - startAt) / total, 1));
    if (left < shown && left > 0) {
      shown = left;
      countEl.textContent = left;
      pop(countEl, left <= 3);
      if (left <= 3) { stage.classList.add("is-final"); buzz(30); }
    }
    // The names flick past quickly at first, then slow down toward the reveal.
    if (!reduce) {
      const gap = 70 + 420 * Math.pow(Math.min(elapsed * 1000 / total, 1), 2);
      if (now - lastShuffle > gap) {
        lastShuffle = now;
        shuffleEl.textContent = pool[Math.floor(Math.random() * pool.length)];
      }
    }
    if (t >= endAt) { if (!revealed) reveal(); return; }
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
}

function confettiBurst(host) {
  const colors = ["#C0392B", "#2E7D4F", "#F5C518", "#FFFFFF"];
  const box = document.createElement("div");
  box.className = "confetti";
  box.setAttribute("aria-hidden", "true");
  host.append(box);
  const reach = Math.min(window.innerWidth, 760) * 0.55;
  for (let i = 0; i < 90; i++) {
    const piece = document.createElement("i");
    piece.style.background = colors[i % colors.length];
    piece.style.width = `${6 + Math.random() * 6}px`;
    piece.style.height = `${8 + Math.random() * 10}px`;
    box.append(piece);
    const angle = Math.random() * Math.PI * 2;
    const dist = 80 + Math.random() * reach;
    const x = Math.cos(angle) * dist, y = Math.sin(angle) * dist * 0.75 - 140;
    const spin = (Math.random() * 2 - 1) * 720;
    piece.animate([
      { transform: "translate(0, 0) rotate(0deg)", opacity: 1 },
      { transform: `translate(${x}px, ${y}px) rotate(${spin / 2}deg)`, opacity: 1, offset: .35 },
      { transform: `translate(${x * 1.15}px, ${y + 320 + Math.random() * 320}px) rotate(${spin}deg)`, opacity: 0 },
    ], { duration: 2200 + Math.random() * 1400, easing: "cubic-bezier(.2, .7, .4, 1)", fill: "forwards" });
  }
  setTimeout(() => box.remove(), 4000);
}

route(/^\/events\/(\d+)\/wishlist$/, async (id) => {
  const [d, a] = await Promise.all([api.get(`/events/${id}/wishlists/mine`), api.get(`/events/${id}/assignments/mine`)]);
  const full = d.items.length >= d.limit;
  const closed = d.archived || d.deadline_passed;
  render("My Wishlist", `
    <div id="msg"></div>
    ${d.archived ? archivedBanner() : ""}
    ${!d.archived ? wishRulesNote(d) : ""}
    <div class="wish-toolbar">
      <p class="muted" style="margin:0">${d.items.length} of ${d.limit} gifts${full && !d.archived ? " — your list is full" : ""}</p>
      ${full || closed ? "" : `<button class="btn btn-primary" style="width:auto;margin:0" id="newWishBtn">+ Add a Gift Idea</button>`}
    </div>
    ${d.items.length > 1 && !d.archived && !d.frozen ? `<p class="muted" style="margin-top:0">Press and hold a gift, then drag it to change its priority. The gift at the top is the one you want most.</p>` : ""}
    ${d.items.length
      ? `<div class="wish-grid" id="myWishGrid"></div>`
      : `<div class="card"><p class="muted" style="margin:0">${closed ? "Your list is empty." : "Your list is empty. Add your first gift idea!"}</p></div>`}
    ${a.assigned && !d.archived ? `
    <section class="card">
      <h2>Your Secret Santa</h2>
      <p class="muted">Want to give them a hint, or ask them something? They'll get your message, but you won't see who they are.</p>
      <button class="btn btn-outline" style="width:auto" onclick="go('/events/${id}/messages/giver')">Message My Secret Santa</button>
    </section>` : ""}
  `);
  const grid = document.getElementById("myWishGrid");
  if (grid) {
    d.items.forEach((i, n) => grid.append(myWishCard(i, id, n + 1, d.archived || !!d.frozen)));
    if (d.items.length > 1 && !d.archived && !d.frozen) enableLongPressReorder(grid, async (order) => {
      grid.querySelectorAll(".wish-priority").forEach((el, n) => { el.textContent = `Priority ${n + 1}`; });
      try {
        await api.put(`/events/${id}/wishlists/order`, { item_ids: order.map(Number) });
        document.getElementById("msg").innerHTML = alertBox("Order saved!", true);
      } catch (e) { showError(e); navigate(); }
    });
  }
  const newBtn = document.getElementById("newWishBtn");
  if (newBtn) newBtn.onclick = () => go(`/events/${id}/wishlist/new`);
});

// The clan's wishlist rules, said once at the top of My Wishlist and the gift form.
function wishRulesNote(d) {
  const notes = [];
  if (d.deadline) {
    notes.push(d.deadline_passed
      ? `The last day to add or change gifts was ${esc(fmtEventDate(d.deadline))}. Your list can't be changed anymore.`
      : `Please add your gifts by <strong>${esc(fmtEventDate(d.deadline))}</strong>. After that, your list can't be changed.`);
  }
  if (d.frozen && !d.deadline_passed) notes.push(esc(d.frozen));
  if (!d.gift_cards_allowed) notes.push("No gift cards, please. Your clan admin asked for real gifts this time.");
  return notes.length ? `<div class="alert alert-info">${notes.join("<br>")}</div>` : "";
}

// The fields of one thing: the gift itself, and each thing bundled up with it. `k` makes
// the ids unique ("" for the gift itself, "-1", "-2"... for bundled things).
function wishThingFields(k, t = {}) {
  const hadPhoto = !!t.photo_url;
  return `
    <label for="iname${k}">What is it?</label>
    <input id="iname${k}" class="t-name" maxlength="200" value="${esc(t.item_name || t.name || "")}">
    <label for="idesc${k}">Notes <span class="muted">(size, color, where to buy, optional)</span></label>
    <textarea id="idesc${k}" class="t-desc" rows="3" maxlength="1000">${esc(t.description || "")}</textarea>
    <label for="ilink${k}">Web link <span class="muted">(optional)</span></label>
    <input id="ilink${k}" class="t-link" type="text" inputmode="url" maxlength="500" autocapitalize="none" autocomplete="off" spellcheck="false" value="${esc(t.link_url || "")}">
    <label for="iprice${k}">Estimated price <span class="muted">(about how much, optional)</span></label>
    <input id="iprice${k}" class="t-price" type="number" inputmode="decimal" min="0" step="0.01" placeholder="0.00" value="${esc((t.price_estimate ?? t.price) != null ? (t.price_estimate ?? t.price) : "")}">
    <label for="iphoto${k}">Photo <span class="muted">(optional)</span></label>
    <input id="iphoto${k}" class="t-photo visually-hidden" type="file" accept="image/*" data-keep="${esc(t.photo_url || "")}">
    <label for="iphoto${k}" class="photo-drop">
      <span class="photo-drop-preview">${hadPhoto ? `<img src="${esc(t.photo_url)}" alt="">` : "📷"}</span>
      <span class="photo-drop-text">${hadPhoto ? "Change the photo" : "Take or choose a photo"}</span>
      <span class="muted photo-drop-note">Up to ${MAX_PHOTO_MB}MB.</span>
    </label>`;
}

// Add / edit share one form; `item` is null when adding. A gift can be a bundle: tap
// "+ Bundle Up Another Thing" for another thing with the same fields; together they're
// ONE gift on the list, bought as a whole.
function renderWishForm(eventId, d, item) {
  const editing = !!item;
  render(editing ? "Edit Gift Idea" : "Add a Gift Idea", `
    <div id="msg"></div>
    ${wishRulesNote(d)}
    <div class="wish-thing" id="mainThing">${wishThingFields("", item || {})}</div>
    <div id="bundleThings"></div>
    <div class="bundle-add">
      <p class="muted" id="bundleHint">Is it less than the event's gift amount? Bundle a few things together as one gift so they add up to it.</p>
      <button type="button" class="btn btn-secondary" id="addThingBtn" style="width:auto">+ Bundle Up Another Thing</button>
    </div>
    <div id="priceSummary" class="price-summary" aria-live="polite"></div>
    <div class="form-actions">
      <button class="btn btn-green" id="saveWishBtn">${editing ? "Save Changes" : "Add to My List"}</button>
      <button class="btn btn-quiet" id="cancelWishBtn">Cancel</button>
    </div>
  `, { card: true });
  const backToList = () => go(`/events/${eventId}/wishlist`);
  document.getElementById("cancelWishBtn").onclick = backToList;
  const thingsEl = document.getElementById("bundleThings");
  const addBtn = document.getElementById("addThingBtn");
  const MAX_EXTRA = 9;
  let nextKey = 1;

  // Photo pickers and link tidying, for any thing's fields.
  const wireThing = (box) => {
    const photoInput = box.querySelector(".t-photo");
    photoInput.onchange = () => {
      const file = photoInput.files[0];
      if (!file) return;
      if (photoTooBig(file)) { showError({ message: PHOTO_TOO_BIG }); photoInput.value = ""; return; }
      const img = document.createElement("img");
      img.alt = "";
      img.src = URL.createObjectURL(file);
      box.querySelector(".photo-drop-preview").replaceChildren(img);
      box.querySelector(".photo-drop-text").textContent = "Photo added ✓ Tap to change it";
      document.getElementById("msg").innerHTML = "";
    };
    // Fill in https:// as soon as they leave the field, so they see what will be saved.
    box.querySelector(".t-link").onchange = (e) => {
      const link = normalizeUrl(e.target.value);
      if (link === null) showError({ message: LINK_HELP });
      else { e.target.value = link; document.getElementById("msg").innerHTML = ""; }
    };
  };
  const renumber = () => {
    [...thingsEl.children].forEach((box, n) => { box.querySelector(".bundle-thing-title").textContent = `Bundled thing ${n + 2}`; });
    addBtn.hidden = thingsEl.children.length >= MAX_EXTRA;
    document.getElementById("bundleHint").textContent = thingsEl.children.length
      ? "Anything else to bundle up with it?" : "Is it less than the event's gift amount? Bundle a few things together as one gift so they add up to it.";
  };
  const addThing = (t = {}) => {
    const box = h(`<section class="wish-thing bundle-thing">
      <div class="bundle-thing-head"><h3 class="bundle-thing-title"></h3>
        <button type="button" class="link-like bundle-remove">Remove</button></div>
      ${wishThingFields(`-${nextKey++}`, t)}
    </section>`).firstElementChild;
    box.querySelector(".bundle-remove").onclick = () => { box.remove(); renumber(); updatePrice(); };
    thingsEl.append(box);
    wireThing(box);
    renumber();
    return box;
  };
  wireThing(document.getElementById("mainThing"));
  (editing && item.bundle ? item.bundle : []).forEach(t => addThing(t));
  addBtn.onclick = () => { addThing().querySelector(".t-name").focus(); updatePrice(); };

  // Estimated price: once one is typed, the total with tax and a gentle reminder
  // against the event's gift amount.
  const priceOf = (box) => { const v = parseFloat(box.querySelector(".t-price").value); return isNaN(v) ? null : v; };
  const updatePrice = () => {
    const box = document.getElementById("priceSummary");
    const prices = [document.getElementById("mainThing"), ...thingsEl.children].map(priceOf).filter(v => v != null);
    if (!prices.length) { box.innerHTML = ""; return; }
    const price = prices.reduce((a, b) => a + b, 0);
    const rate = d.sales_tax_rate || 0, cur = d.currency;
    const total = Math.round(price * (1 + rate / 100) * 100 + 1e-6) / 100;  // half-up, like the server
    let warn = "";
    if (d.budget_amount) {
      if (total > d.budget_amount) warn = `That's more than the ${esc(fmtMoney(d.budget_amount, cur))} gift amount for this event.`;
      else if (total < d.budget_amount / 2) warn = `That's well under the ${esc(fmtMoney(d.budget_amount, cur))} gift amount for this event. You could bundle up another thing with it.`;
    }
    box.innerHTML = `<div class="price-total">
        <span>${thingsEl.children.length ? "Bundle estimated price" : "Estimated price"}: <strong>${esc(fmtMoney(price, cur))}</strong></span>
        <span>With tax${rate ? ` (${rate}%)` : ""}: <strong>${esc(fmtMoney(total, cur))}</strong></span>
        ${d.budget_amount ? `<span class="muted">Gift amount: ${esc(fmtMoney(d.budget_amount, cur))}</span>` : ""}
      </div>
      ${warn ? `<div class="alert alert-info" style="margin:.5rem 0 0">${warn}</div>` : ""}`;
  };
  document.getElementById("mainThing").parentElement.addEventListener("input", (e) => { if (e.target.classList.contains("t-price")) updatePrice(); });
  updatePrice();

  document.getElementById("saveWishBtn").onclick = async () => {
    const stop = (message) => { showError({ message }); window.scrollTo(0, 0); };
    try {
      const boxes = [document.getElementById("mainThing"), ...thingsEl.children];
      const links = boxes.map(b => normalizeUrl(b.querySelector(".t-link").value));
      if (links.includes(null)) return stop(LINK_HELP);
      const photos = boxes.map(b => b.querySelector(".t-photo").files[0]);
      if (photos.some(photoTooBig)) return stop(PHOTO_TOO_BIG);
      if (!boxes[0].querySelector(".t-name").value.trim()) return stop("Please type what the gift is.");
      const fd = new FormData();
      const main = boxes[0];
      fd.append("item_name", main.querySelector(".t-name").value);
      fd.append("description", main.querySelector(".t-desc").value);
      fd.append("link_url", links[0]);
      fd.append("price_estimate", main.querySelector(".t-price").value);
      if (photos[0]) fd.append("photo", photos[0]);
      const parts = boxes.slice(1).map((b, n) => {
        if (photos[n + 1]) fd.append(`part_photo_${n}`, photos[n + 1]);
        return { item_name: b.querySelector(".t-name").value, description: b.querySelector(".t-desc").value,
                 link_url: links[n + 1], price_estimate: b.querySelector(".t-price").value,
                 keep_photo: b.querySelector(".t-photo").dataset.keep || null };
      });
      const unnamed = parts.find((p, n) => !p.item_name.trim() && (p.description.trim() || p.link_url || p.price_estimate || photos[n + 1] || p.keep_photo));
      if (unnamed) return stop("Please type what each bundled thing is.");
      fd.append("bundle", JSON.stringify(parts));
      if (editing) await api.patchForm(`/wishlists/${item.id}`, fd);
      else await api.postForm(`/events/${eventId}/wishlists`, fd);
      backToList();
    } catch (e) { showError(e); window.scrollTo(0, 0); }
  };
}

function wishFormBlocked(eventId, msg) {
  render("My Wishlist", alertBox(msg) + `
    <button class="btn btn-secondary" style="width:auto" onclick="go('/events/${eventId}/wishlist')">Back to My Wishlist</button>`);
}

route(/^\/events\/(\d+)\/wishlist\/new$/, async (id) => {
  const d = await api.get(`/events/${id}/wishlists/mine`);
  if (d.archived) return wishFormBlocked(id, "This event is archived, so wishlists are view-only.");
  if (d.deadline_passed) {
    return wishFormBlocked(id, `The last day to add gifts was ${fmtEventDate(d.deadline)}. Please ask your clan admin if you still need to add something.`);
  }
  if (d.items.length >= d.limit) {
    return wishFormBlocked(id, `Your list is full (${d.limit} gifts). Remove one to add another.`);
  }
  renderWishForm(id, d, null);
});

route(/^\/events\/(\d+)\/wishlist\/(\d+)\/edit$/, async (id, itemId) => {
  const d = await api.get(`/events/${id}/wishlists/mine`);
  if (d.archived) return wishFormBlocked(id, "This event is archived, so wishlists are view-only.");
  const item = d.items.find(i => i.id === Number(itemId));
  if (!item) return wishFormBlocked(id, "We couldn't find that gift idea.");
  if (d.frozen) return wishFormBlocked(id, d.frozen);
  renderWishForm(id, d, item);
});

// The old "Their Wishlist" page is gone (a giftee's wishlist lives on their profile).
// Notifications sent before that still link here, so pass them on.
route(/^\/events\/(\d+)\/giftee$/, async (id) => {
  const [d, ev] = await Promise.all([api.get(`/events/${id}/assignments/mine`), api.get(`/events/${id}`)]);
  location.replace(d.assigned && d.giftee_user_id && !ev.use_codenames
    ? `#/events/${id}/clan/${d.giftee_user_id}` : `#/events/${id}/my-person`);
});

// The person's profile shown like an ID: photo on the side, details beside it
// (stacked on a phone). Empty fields are skipped.
// Favorite colors as circles. Only real "#rrggbb" values ever reach a style attribute.
function colorDotsHtml(colors) {
  const ok = (colors || []).filter(c => /^#[0-9a-fA-F]{6}$/.test(c));
  return ok.length ? `<span class="color-dots">${ok.map(c =>
    `<span class="color-dot" style="background:${c}" role="img" aria-label="Color ${c}" title="${c}"></span>`).join("")}</span>` : "";
}
function idCardHtml(user, household = "") {
  const name = user.display_name || user.full_name;
  const rows = [
    ["Household", household && !noHouses() ? esc(household) : ""],
    ["About me", user.about_me ? esc(user.about_me) : ""],
    ["Likes", user.likes ? esc(user.likes) : ""],
    ["Favorite colors", colorDotsHtml(user.favorite_colors)],
    ["Please don't give me", user.avoid_gifts ? esc(user.avoid_gifts) : "", "id-avoid"],
  ].filter(r => r[1]);
  return `
    <section class="id-card">
      <div class="id-band">🎄 ${esc(FAMILY.name)}</div>
      <div class="id-body">
        <div class="id-photo">${user.photo_url
          ? `<img class="id-img" src="${esc(user.photo_url)}" alt="Photo of ${esc(name)}">`
          : `<span class="id-initials" style="background:${safeColor(user.avatar_color)}" aria-hidden="true">${esc(initialsOf(name))}</span>`}</div>
        <div class="id-details">
          <h2 class="id-name">${esc(name)}</h2>
          ${rows.length
            ? `<dl class="id-fields">${rows.map(([k, v, cls]) => `<dt>${k}</dt><dd class="${cls || ""}">${v}</dd>`).join("")}</dl>`
            : `<p class="muted">${esc(name)} hasn't filled out their profile yet.</p>`}
        </div>
      </div>
    </section>`;
}

function personCard(user, eventId) {
  const name = user.display_name || user.full_name;
  const photo = user.photo_url
    ? `<img class="person-img" src="${esc(user.photo_url)}" alt="">`
    : `<span class="person-initials" style="background:${safeColor(user.avatar_color)}" aria-hidden="true">${esc(initialsOf(name))}</span>`;
  const card = h(`<button type="button" class="person-card" aria-label="${esc(name)}'s profile and wishlist">
    <span class="person-photo">${photo}</span>
    <span class="person-name">${esc(name)}${user.id === ME.user.id ? " (You)" : ""}</span>
  </button>`).firstElementChild;
  card.onclick = () => go(`/events/${eventId}/clan/${user.id}`);
  return card;
}

route(/^\/events\/(\d+)\/clan$/, async (id) => {
  const [list, ev] = await Promise.all([api.get(`/events/${id}/wishlists/clan`), api.get(`/events/${id}`)]);
  list.sort((a, b) => a.user.display_name.localeCompare(b.user.display_name));
  render("My Clan", list.length
    ? `<p class="muted" style="margin-top:0">Event: <strong>${esc(ev.name)}</strong>. Tap someone to see their profile and wishlist.</p><div class="person-grid" id="personGrid"></div>`
    : `<div class="card center"><p>No one's joined this event yet.</p></div>`);
  const grid = document.getElementById("personGrid");
  if (grid) list.forEach(entry => grid.append(personCard(entry.user, id)));
});

// A clan member's profile card on its own (no event needed), e.g. from Manage My Clan.
route(/^\/members\/(\d+)$/, async (uid) => {
  const members = await api.get(`/families/${FAMILY.id}/members`);
  const m = members.find(x => x.user.id === Number(uid));
  if (!m) return render("Clan Member", alertBox("We couldn't find that person in this clan."));
  render(m.user.display_name, idCardHtml(m.user, m.household_name));
});

route(/^\/events\/(\d+)\/clan\/(\d+)$/, async (id, uid) => {
  const [list, mine, ev] = await Promise.all([
    api.get(`/events/${id}/wishlists/clan`), api.get(`/events/${id}/assignments/mine`),
    api.get(`/events/${id}`),
  ]);
  const archived = ev.status === "completed";
  const entry = list.find(e => e.user.id === Number(uid));
  if (!entry) {
    return render("My Clan", alertBox("We couldn't find that person in this event.") + `
      <button class="btn btn-secondary" style="width:auto" onclick="go('/events/${id}/clan')">Back to My Clan</button>`);
  }
  const n = entry.items.length;
  const name = entry.user.display_name;
  const isMyGiftee = mine.assigned && mine.giftee_user_id === entry.user.id && !archived;
  render(name, `
    ${archived ? archivedBanner() : ""}
    ${idCardHtml(entry.user, entry.household_name)}
    ${isMyGiftee ? `
    <section class="card">
      <button class="btn btn-secondary" style="width:auto;margin-top:0" onclick="go('/events/${id}/messages/giftee')">Message ${esc(name)}</button>
      <p class="muted" style="margin:.4rem 0 0">You're ${esc(name)}'s Secret Santa. Your message is sent anonymously, so they'll only see that it's from their Secret Santa.</p>
    </section>` : ""}
    <h2 class="section-title">Wishlist${n ? ` <span class="muted">· ${n} gift idea${n === 1 ? "" : "s"}</span>` : ""}</h2>
    ${entry.wishlist_hidden ? `<div class="card"><p class="muted" style="margin:0">Only ${esc(name)}'s Secret Santa can see this wishlist.</p></div>`
      : n ? clanWishGrid(entry.items, archived) : `<div class="card"><p class="muted" style="margin:0">No gift ideas yet.</p></div>`}
  `);
  wireBuyButtons();
});

// Which conversation was open on the Messages page, so it stays open after sending.
let openMessageThread = null;
route(/^\/events\/(\d+)\/messages$/, async (id) => {
  const [d, ev] = await Promise.all([api.get(`/events/${id}/messages`), api.get(`/events/${id}`)]);
  const archived = ev.status === "completed";
  // Each conversation is a toggle; opening one closes the other.
  function thread(key, label, note) {
    const t = d[key];
    if (!t) return "";
    const msgs = t.messages.map(m =>
      `<div class="bubble ${m.mine ? "mine" : "theirs"}">${esc(m.body)}</div>`).join("")
      || `<p class="muted center">${archived ? "No messages." : "No messages yet. Say hello!"}</p>`;
    const n = t.messages.length;
    const count = n ? ` <span class="muted">· ${n} message${n === 1 ? "" : "s"}</span>` : "";
    return `<details class="card msg-toggle" data-thread="${key}" ${openMessageThread === `${id}:${key}` ? "open" : ""}>
      <summary>${label}${count}</summary>
      ${note && !archived ? `<p class="muted" style="margin-top:0">${note}</p>` : ""}
      <div>${msgs}</div>
      ${archived ? "" : `<label for="in-${key}">Write a message</label>
      <textarea id="in-${key}" class="msg-box" rows="4" maxlength="2000" placeholder="Type your message here"></textarea>
      <button class="btn btn-primary" data-send="${key}">Send</button>`}</details>`;
  }
  render("Messages", `
    <div id="msg"></div>
    <p class="muted" style="margin-top:0">Event: <strong>${esc(ev.name)}</strong>. These conversations are only for this event.</p>
    ${archived ? archivedBanner() : ""}
    ${d.giftee ? thread("giftee", `Message to my Giftee (${esc(d.giftee.with_display_name)})`,
      "Your messages here are sent anonymously.") : ""}
    ${thread("giver", "Message to my Secret Santa")}
    ${!d.giftee && !d.giver ? `<div class="card center"><p>Messages open up after names are drawn.</p></div>` : ""}
  `);
  const toggles = [...$app.querySelectorAll(".msg-toggle")];
  toggles.forEach(t => t.addEventListener("toggle", () => {
    if (t.open) {
      openMessageThread = `${id}:${t.dataset.thread}`;
      toggles.forEach(other => { if (other !== t) other.open = false; });
    } else if (openMessageThread === `${id}:${t.dataset.thread}`) openMessageThread = null;
  }));
  $app.querySelectorAll("[data-send]").forEach(b => b.onclick = async () => {
    const key = b.dataset.send;
    const input = document.getElementById(`in-${key}`);
    if (!input.value.trim()) return;
    try {
      await api.post(`/events/${id}/messages`, { to: key, body: input.value });
      openMessageThread = `${id}:${key}`;
      navigate();
    } catch (e) { showError(e); }
  });
});

async function renderMessageThread(id, key, label) {
  const [d, ev] = await Promise.all([api.get(`/events/${id}/messages`), api.get(`/events/${id}`)]);
  const t = d[key];
  const archived = ev.status === "completed";
  if (!t) {
    render(label, `<div class="card center"><p>Messages open up after names are drawn.</p></div>`);
    return;
  }
  const msgs = t.messages.map(m =>
    `<div class="bubble ${m.mine ? "mine" : "theirs"}">${esc(m.body)}</div>`).join("")
    || `<p class="muted center">${archived ? "No messages." : "No messages yet. Say hello!"}</p>`;
  render(label, `
    <div id="msg"></div>
    <p class="muted" style="margin-top:0">Event: <strong>${esc(ev.name)}</strong>. This conversation is only for this event.</p>
    <h2>${esc(t.with_display_name)}</h2>
    ${archived ? archivedBanner() : key === "giftee" ? `<p class="muted" style="margin-top:0">Your messages here are sent anonymously.</p>` : ""}
    <div>${msgs}</div>
    ${archived ? "" : `
    <label for="msgin">Write a message</label>
    <textarea id="msgin" class="msg-box" rows="4" maxlength="2000" placeholder="Type your message here"></textarea>
    <button class="btn btn-primary" id="sendBtn">Send</button>`}
  `, { card: true });
  const sendBtn = document.getElementById("sendBtn");
  if (sendBtn) sendBtn.onclick = async () => {
    const input = document.getElementById("msgin");
    if (!input.value.trim()) return;
    try { await api.post(`/events/${id}/messages`, { to: key, body: input.value }); navigate(); }
    catch (e) { showError(e); }
  };
}
route(/^\/events\/(\d+)\/messages\/giver$/, (id) => renderMessageThread(id, "giver", "Message to my Secret Santa"));
route(/^\/events\/(\d+)\/messages\/giftee$/, (id) => renderMessageThread(id, "giftee", "Message to my Giftee"));

route(/^\/announcements$/, async () => {
  const anns = await api.get(`/families/${FAMILY.id}/announcements`);
  const list = anns.length ? annTable(anns) : `<div class="card center"><p>No announcements yet.</p></div>`;
  render("Announcements", list);
  $app.querySelectorAll("[data-del-ann]").forEach(b => b.onclick = async () => {
    if (!(await askFirst("Delete this announcement?"))) return;
    await api.del(`/announcements/${b.dataset.delAnn}`);
    navigate();
  });
});

route(/^\/notifications$/, async () => {
  const d = await api.get(notifUrl());
  const list = d.items.map(n => {
    const inner = `
      <strong>${esc(n.title)}</strong>
      ${n.body ? `<p>${esc(n.body)}</p>` : ""}
      <p class="muted">${new Date(n.at).toLocaleString()}</p>`;
    const style = n.is_read ? "opacity:.65" : "";
    return n.link_path
      ? `<a class="card notif-card" href="#${esc(n.link_path)}" data-notif="${n.id}" style="${style}">${inner}</a>`
      : `<div class="card" style="${style}">${inner}</div>`;
  }).join("") || `<div class="card center"><p>Nothing here yet.</p></div>`;
  render("Notifications", `
    ${d.unread ? `<button class="btn btn-quiet" id="readAll">Mark All as Read</button>` : ""}
    ${list}`);
  // Opening one marks it read; the link itself does the navigating.
  $app.querySelectorAll("[data-notif]").forEach(a => a.addEventListener("click", () => {
    api.post(`/notifications/${a.dataset.notif}/read`).then(refreshBadge).catch(() => {});
  }));
  const ra = document.getElementById("readAll");
  if (ra) ra.onclick = async () => { await api.post(notifUrl("/notifications/read-all")); refreshBadge(); navigate(); };
  refreshBadge();
});

// ---------- app admin ----------
// Every clan on the site, for the app admin (User.is_app_admin) only: who's in each and
// who runs it, when it was created, and deleting test clans and accounts. (New clans are
// started by their own clan admin at sign-up, not from here.) An app admin can only open a clan
// they're in themselves.
route(/^\/app-admin$/, async () => {
  if (!ME.user.is_app_admin) return go("/");
  const [{ clans, no_clan }, appSettings] = await Promise.all([
    api.get("/app-admin/clans"), api.get("/app-admin/settings")]);
  const people = new Set([...clans.flatMap(c => c.members.map(m => m.user_id)), ...no_clan.map(p => p.user_id)]).size;
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  // created_at is UTC from the server (no zone on it), shown in the viewer's time zone
  const created = (iso) => iso
    ? new Date(iso + "Z").toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric",
                                                     hour: "numeric", minute: "2-digit" }) : "unknown";
  const personRow = (m, showHousehold) => `
    <li><span>${esc(m.display_name)} <span class="muted">(${esc(m.username)})</span>${m.role === "admin" ? ` <span class="pill">Clan admin</span>` : ""}${m.is_active ? "" : ` <span class="muted">— inactive</span>`}</span>
    <span class="row-actions">${showHousehold ? `<span class="list-note">${esc(m.household_name || "—")}</span>` : ""}
    <button class="btn btn-quiet btn-row" data-del-user="${m.user_id}" data-name="${esc(m.display_name)}">Delete</button></span></li>`;
  const clanCard = (c) => {
    const admins = c.members.filter(m => m.role === "admin").map(m => m.display_name);
    const mine = ME.families.some(f => f.id === c.id);
    return `
      <section class="card form-card">
        <h2>${esc(c.name)} <button class="btn btn-quiet btn-row" data-rename-clan="${c.id}" data-name="${esc(c.name)}" style="margin-left:.4rem">Rename</button></h2>
        <p class="muted" style="margin-top:0">Created ${esc(created(c.created_at))} · Code ${esc(c.join_code)} · ${plural(c.members.length, "member", "members")} · ${plural(c.event_count, "event", "events")}</p>
        <p><strong>Clan admins:</strong> ${admins.length ? esc(admins.join(", ")) : "none"}</p>
        ${c.members.length
          ? `${c.skip_households ? "" : `<div class="list-head">Household</div>`}<ul class="name-list">${c.members.map(m => personRow(m, !c.skip_households)).join("")}</ul>`
          : `<p class="muted">No members.</p>`}
        ${c.waiting.length ? `<p class="muted">Waiting for approval: ${esc(c.waiting.map(w => `${w.display_name} (${w.username})`).join(", "))}</p>` : ""}
        ${mine && c.id !== FAMILY?.id ? `<button class="btn btn-secondary" data-open-clan="${c.id}">Switch to This Clan</button>` : ""}
        <button class="btn btn-quiet" data-del-clan="${c.id}" data-name="${esc(c.name)}">Delete Clan</button>
      </section>`;
  };
  render("All Clans", `
    <div id="msg"></div>
    <section class="card form-card">
      <p style="margin:0">${plural(clans.length, "clan", "clans")}, ${plural(people, "person", "people")} in all.</p>
    </section>
    <section class="card form-card">
      <h2>Sign-in</h2>
      <div class="check-row"><input type="checkbox" id="phoneLoginSwitch" ${appSettings.phone_login ? "checked" : ""}><label for="phoneLoginSwitch" style="margin:0">People can sign in with a texted code</label></div>
      <p class="muted switch-hint">When this is off, everyone signs in with their username and password, in every clan. Each clan admin can also turn it off just for their clan.</p>
      <div id="phoneLoginMsg"></div>
    </section>
    ${clans.map(clanCard).join("")}
    ${no_clan.length ? `
    <section class="card form-card">
      <h2>Not in any clan</h2>
      <p class="muted" style="margin-top:0">Accounts that aren't in a clan, e.g. left over from a deleted test clan.</p>
      <ul class="name-list">${no_clan.map(m => personRow(m, false)).join("")}</ul>
    </section>` : ""}
    ${FAMILY ? "" : `
    <section class="card form-card">
      <h2>Change my password</h2>
      <p class="muted" style="margin-top:0">At least 8 characters.</p>
      ${passwordFieldHTML("newPassword", "New password", { confirm: true })}
      <div id="pwMsg"></div>
      <button class="btn btn-secondary" id="savePwBtn">Change Password</button>
    </section>`}
  `, { wide: true });
  const phoneSwitch = document.getElementById("phoneLoginSwitch");
  phoneSwitch.onchange = async () => {
    const msg = document.getElementById("phoneLoginMsg");
    try {
      const r = await api.patch("/app-admin/settings", { phone_login: phoneSwitch.checked });
      msg.innerHTML = alertBox(r.phone_login ? "People can sign in with a texted code." : "Texted sign-in codes are off for everyone.", true);
    } catch (e) { phoneSwitch.checked = !phoneSwitch.checked; msg.innerHTML = alertBox(e.message); }
  };
  $app.querySelectorAll("[data-rename-clan]").forEach(b => b.onclick = async () => {
    const name = prompt("New name for this clan:", b.dataset.name);
    if (name === null || name.trim() === b.dataset.name) return;
    try { await api.patch(`/app-admin/clans/${b.dataset.renameClan}`, { name }); navigate(); }
    catch (e) { showError(e); window.scrollTo(0, 0); }
  });
  $app.querySelectorAll("[data-open-clan]").forEach(b => b.onclick = () => switchClan(b.dataset.openClan));
  $app.querySelectorAll("[data-del-clan]").forEach(b => b.onclick = async () => {
    if (!(await askFirst(`Delete the clan "${b.dataset.name}"? This permanently erases it and everything in it (events, name draws, wishlists, messages, dishes, announcements, households). The people's accounts stay. It can't be undone.`))) return;
    try {
      await api.del(`/app-admin/clans/${b.dataset.delClan}`);
      if (ME.families.some(f => f.id === Number(b.dataset.delClan))) return boot();  // was one of mine
      navigate();
    } catch (e) { showError(e); window.scrollTo(0, 0); }
  });
  $app.querySelectorAll("[data-del-user]").forEach(b => b.onclick = async () => {
    if (!(await askFirst(`Delete ${b.dataset.name}'s account? This permanently erases it from every clan they're in, with their wishlists, messages and dishes. It can't be undone.`))) return;
    try {
      await api.del(`/app-admin/users/${b.dataset.delUser}`);
      navigate();
    } catch (e) { showError(e); window.scrollTo(0, 0); }
  });
  const savePw = document.getElementById("savePwBtn");
  if (savePw) {
    wirePasswordToggles();
    savePw.onclick = async () => {
      const mismatch = passwordMismatchError("newPassword");
      if (mismatch) return document.getElementById("pwMsg").innerHTML = alertBox(mismatch.message);
      try {
        await api.patch("/auth/security", { password: document.getElementById("newPassword").value });
        document.getElementById("pwMsg").innerHTML = alertBox("Password changed!", true);
        document.getElementById("newPassword").value = "";
        document.getElementById("newPasswordConfirm").value = "";
      } catch (e) { document.getElementById("pwMsg").innerHTML = alertBox(e.message); }
    };
  }
});

// All Events (app admin): every event in every clan - fix a name or date, or delete it.
// Never anything about who drew whom.
const APP_EVENT_STATUS = { open: "Names not drawn", matched: "Names drawn", completed: "Archived", draft: "Draft", cancelled: "Cancelled" };
route(/^\/app-admin\/events$/, async () => {
  if (!ME.user.is_app_admin) return go("/");
  const events = await api.get("/app-admin/events");
  const row = (e) => `
    <tr data-ev="${e.id}">
      <td data-label="Event"><input data-name maxlength="120" value="${esc(e.name)}"></td>
      <td data-label="Clan">${esc(e.clan_name)}</td>
      <td data-label="Date"><input data-date type="date" value="${esc(e.event_date)}"></td>
      <td data-label="Status">${esc(APP_EVENT_STATUS[e.status] || e.status)} · ${e.people} ${e.people === 1 ? "person" : "people"}</td>
      <td><span class="table-actions">
        <button class="btn btn-primary btn-row" data-save disabled>Saved</button>
        <button class="btn btn-quiet btn-row" data-del data-name="${esc(e.name)}" data-clan="${esc(e.clan_name)}">Delete</button>
      </span></td>
    </tr>`;
  render("All Events", `
    <div id="msg"></div>
    <section class="card">
      <p class="muted" style="margin-top:0">${events.length} ${events.length === 1 ? "event" : "events"} in all clans, newest first. Change a name or date, then Save. Everything else is changed by the clan admin on the event page.</p>
      ${events.length ? `
      <div class="table-wrap">
        <table class="data">
          <colgroup><col style="width:28%"><col style="width:20%"><col style="width:16%"><col style="width:18%"><col style="width:18%"></colgroup>
          <thead><tr><th>Event</th><th>Clan</th><th>Date</th><th>Status</th><th></th></tr></thead>
          <tbody>${events.map(row).join("")}</tbody>
        </table>
      </div>` : `<p class="muted">No events yet.</p>`}
    </section>
  `, { wide: true });
  $app.querySelectorAll("tr[data-ev]").forEach(tr => {
    const id = tr.dataset.ev;
    const saveBtn = tr.querySelector("[data-save]");
    const changed = () => { saveBtn.textContent = "Save"; saveBtn.disabled = false; saveBtn.classList.add("btn-unsaved"); };
    tr.querySelectorAll("input").forEach(i => { i.addEventListener("input", changed); i.addEventListener("change", changed); });
    saveBtn.onclick = async () => {
      try {
        await api.patch(`/app-admin/events/${id}`, {
          name: tr.querySelector("[data-name]").value, event_date: tr.querySelector("[data-date]").value });
        saveBtn.textContent = "Saved"; saveBtn.disabled = true; saveBtn.classList.remove("btn-unsaved");
      } catch (e) { showError(e); window.scrollTo(0, 0); }
    };
    const del = tr.querySelector("[data-del]");
    del.onclick = async () => {
      if (!(await askFirst(`Delete "${del.dataset.name}" (${del.dataset.clan})? This permanently erases it with its name draw, wishlists, messages, dishes and announcements. It can't be undone.`))) return;
      try { await api.del(`/app-admin/events/${id}`); navigate(); }
      catch (e) { showError(e); window.scrollTo(0, 0); }
    };
  });
});

// All Users (app admin): every account - edit name, username, phone, email; reset a
// password; delete. Same rules as a clan admin's Members page.
route(/^\/app-admin\/users$/, async () => {
  if (!ME.user.is_app_admin) return go("/");
  const users = await api.get("/app-admin/users");
  const when = (iso) => iso ? new Date(iso + "Z").toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }) : "never";
  const clansOf = (u) => u.is_app_admin ? "App admin" : u.clans.length
    ? u.clans.map(c => esc(c.name) + (c.role === "admin" ? " (clan admin)" : "")).join(", ") : `<span class="muted">Not in any clan</span>`;
  const row = (u) => `
    <tr data-user="${u.id}">
      <td data-label="Display Name"><input data-name maxlength="120" value="${esc(u.display_name)}"></td>
      <td data-label="Username"><input data-username maxlength="60" value="${esc(u.username)}" autocapitalize="none" autocomplete="off" spellcheck="false"></td>
      <td data-label="Phone"><input data-phone type="tel" maxlength="30" value="${esc(u.phone)}"></td>
      <td data-label="Email"><input data-email type="email" maxlength="255" value="${esc(u.email)}"></td>
      <td data-label="Clans">${clansOf(u)}<br><span class="muted" style="font-size:.75rem">Last sign-in: ${esc(when(u.last_login_at))}</span></td>
      <td><span class="table-actions">
        <button class="btn btn-primary btn-row" data-save disabled>Saved</button>
        ${u.is_app_admin ? "" : `
        <button class="btn btn-quiet btn-row" data-reset data-name="${esc(u.display_name || u.username)}">Reset Password</button>
        <button class="btn btn-quiet btn-row" data-del data-name="${esc(u.display_name || u.username)}">Delete</button>`}
      </span></td>
    </tr>`;
  render("All Users", `
    <div id="msg"></div>
    <section class="card">
      <p class="muted" style="margin-top:0">${users.length} ${users.length === 1 ? "account" : "accounts"}. Change anything in a row, then Save. Phone numbers without a + are read as US numbers.</p>
      <div class="table-wrap">
        <table class="data">
          <colgroup><col style="width:15%"><col style="width:13%"><col style="width:14%"><col style="width:17%"><col style="width:20%"><col style="width:21%"></colgroup>
          <thead><tr><th>Display Name</th><th>Username</th><th>Phone</th><th>Email</th><th>Clans</th><th></th></tr></thead>
          <tbody>${users.map(row).join("")}</tbody>
        </table>
      </div>
    </section>
  `, { wide: true });
  $app.querySelectorAll("tr[data-user]").forEach(tr => {
    const id = tr.dataset.user;
    const saveBtn = tr.querySelector("[data-save]");
    const changed = () => { saveBtn.textContent = "Save"; saveBtn.disabled = false; saveBtn.classList.add("btn-unsaved"); };
    tr.querySelectorAll("input").forEach(i => { i.addEventListener("input", changed); i.addEventListener("change", changed); });
    wireUsernameField(tr.querySelector("[data-username]"));
    saveBtn.onclick = async () => {
      const v = (sel) => tr.querySelector(sel).value;
      try {
        await api.patch(`/app-admin/users/${id}`, { full_name: v("[data-name]"), username: v("[data-username]"),
                                                   phone: v("[data-phone]"), email: v("[data-email]") });
        saveBtn.textContent = "Saved"; saveBtn.disabled = true; saveBtn.classList.remove("btn-unsaved");
        document.getElementById("msg").innerHTML = "";
      } catch (e) { showError(e); window.scrollTo(0, 0); }
    };
    const reset = tr.querySelector("[data-reset]");
    if (reset) reset.onclick = async () => {
      if (!(await askFirst(`Give ${reset.dataset.name} a temporary password? They'll be signed out everywhere and asked to choose a new one when they sign in.`))) return;
      try {
        const r = await api.post(`/app-admin/users/${id}/reset-password`);
        document.getElementById("msg").innerHTML = alertBox(`${reset.dataset.name}'s temporary password: ${r.temp_password}`, true);
        window.scrollTo(0, 0);
      } catch (e) { showError(e); window.scrollTo(0, 0); }
    };
    const del = tr.querySelector("[data-del]");
    if (del) del.onclick = async () => {
      if (!(await askFirst(`Delete ${del.dataset.name}'s account? This permanently erases it from every clan they're in, with their wishlists, messages and dishes. It can't be undone.`))) return;
      try { await api.del(`/app-admin/users/${id}`); navigate(); }
      catch (e) { showError(e); window.scrollTo(0, 0); }
    };
  });
});

// ---------- admin ----------
// A card that just lists names, with the button that manages them underneath.
// Each name is text, or {name, href} to make it a link.
// An item may carry a `note` (shown in a second column, under `columnHeader`).
function nameListCard(title, names, empty, path, buttonLabel, columnHeader = "") {
  const item = (n) => typeof n === "string" ? esc(n)
    : `<a class="person-link" href="#${n.href}">${esc(n.name)}</a>`;
  const note = (n) => typeof n === "string" || !n.note ? "" : `<span class="list-note">${esc(n.note)}</span>`;
  const list = names.length
    ? `${columnHeader ? `<div class="list-head">${esc(columnHeader)}</div>` : ""}
       <ul class="name-list">${names.map(n => `<li>${item(n)}${note(n)}</li>`).join("")}</ul>`
    : `<p class="muted" style="margin-top:0">${empty}</p>`;
  return `
    <section class="card form-card">
      <h2>${title}</h2>
      ${list}
      <button class="btn btn-primary" onclick="go('${path}')">${buttonLabel}</button>
    </section>`;
}

// The on/off clan rules on Manage My Clan (CLAN_SWITCHES in api/families.py). Each saves as
// soon as it's ticked.
const CLAN_SWITCHES = [
  { field: "open_wishlists", label: "Everyone can see and buy from every wishlist",
    off: "When this is off, members only see their giftee's wishlist.",
    onSaved: "Everyone can see every wishlist.", offSaved: "Members now see only their giftee's wishlist." },
  { field: "allow_gift_cards", label: "Gift cards are allowed on wishlists",
    off: "When this is off, a gift card can't be added, and you're told who tried and what they typed.",
    onSaved: "Gift cards are allowed.", offSaved: "Gift cards can't be added to wishlists now." },
  { field: "show_past_events", label: "Members can see past events",
    off: "When this is off, events that are over are hidden from members. You still see them all.",
    onSaved: "Members can see past events.", offSaved: "Past events are now hidden from members." },
  { field: "allow_phone_login", label: "Members can sign in with a texted code",
    off: "When this is off, members sign in with their username and password only.",
    onSaved: "Members can sign in with a texted code.", offSaved: "Members now sign in with a password only." },
  { field: "skip_households", label: "Don't use households", beforeEvents: true,
    off: "For a group of friends, for example. Nobody needs a household, and anyone can draw anyone. You can only change this before your clan's first event.",
    locked: "This can't be changed anymore, because your clan already has an event.",
    onSaved: "Households are turned off.", offSaved: "Households are turned on." },
];

route(/^\/admin$/, async () => {
  const [fam, events, members, households, waiting] = await Promise.all([
    api.get(`/families/${FAMILY.id}`),
    api.get(`/families/${FAMILY.id}/events`),
    api.get(`/families/${FAMILY.id}/members`),
    api.get(`/families/${FAMILY.id}/households`),
    api.get(`/families/${FAMILY.id}/join-requests`),
  ]);
  let joinCode = fam.join_code;
  const byName = (x, y) => x.localeCompare(y);
  render("Manage My Clan", `
    ${gettingStartedCard(members, waiting, events, households)}
    ${waiting.length ? `
    <section class="card form-card" style="border-left:4px solid var(--yellow)">
      <h2>Waiting for you</h2>
      <p>${waiting.length === 1 ? `${esc(waiting[0].user.display_name)} wants` : `${waiting.length} people want`} to join the clan.</p>
      <button class="btn btn-primary" onclick="go('/admin/members')">Review on Members Page</button>
    </section>` : ""}
    <section class="card form-card">
      <h2>Clan name</h2>
      <label for="clanName">Name</label>
      <input id="clanName" maxlength="120" value="${esc(fam.name)}">
      <div id="nameMsg"></div>
      <button class="btn btn-secondary" id="saveClanName">Save Clan Name</button>
    </section>

    <section class="card form-card">
      <h2>Clan rules</h2>
      ${CLAN_SWITCHES.map(c => `
      <div class="check-row"><input type="checkbox" id="sw_${c.field}" data-switch="${c.field}" ${fam[c.field] ? "checked" : ""} ${c.beforeEvents && events.length ? "disabled" : ""}><label for="sw_${c.field}" style="margin:0">${c.label}</label></div>
      <p class="muted switch-hint">${c.beforeEvents && events.length ? c.locked : c.off}</p>`).join("")}
      <div id="wishMsg"></div>
    </section>

    <section class="card form-card">
      <h2>Sales tax</h2>
      <p class="muted" style="margin-top:0">Used to show each gift's estimated price with tax, in every event. California is 7.25% statewide, but most cities add more (many around Los Angeles are 10.25%) - use your city's rate.</p>
      <label for="clanTax">Sales tax %</label>
      <input id="clanTax" type="number" inputmode="decimal" min="0" max="20" step="0.001" value="${esc(fam.sales_tax_rate)}">
      <div id="taxMsg"></div>
      <button class="btn btn-secondary" id="saveClanTax">Save Sales Tax</button>
    </section>

    ${nameListCard("Events", events.map(e => ({ name: e.name, href: `/events/${e.id}` })), "No events yet.", "/admin/events", "Manage Events")}
    ${nameListCard("Clan Members", members.map(m => ({ name: m.user.display_name, href: `/members/${m.user.id}`, note: noHouses() ? "" : m.household_name || "—" }))
      .sort((x, y) => byName(x.name, y.name)), "No members yet.", "/admin/members", "Manage Clan Members", noHouses() ? "" : "Household")}
    ${noHouses() ? "" : nameListCard("Households", households.map(h => h.name).sort(byName), "No households yet.", "/admin/groups", "Manage Household Names")}

    <section class="card form-card">
      <h2>Announcements</h2>
      <button class="btn btn-primary" onclick="go('/admin/announce')">Post Announcement</button>
    </section>

    <div class="card form-card center">
      <p class="muted">Share this code so family can join:</p>
      <div class="reveal-name" style="font-size:1.8rem" id="joinCodeShown">${esc(fam.join_code)}</div>
      ${joinQrHtml(FAMILY.id, fam.name, fam.join_code)}
      <p class="muted" style="font-size:.85rem;margin-top:0">You approve everyone who joins.</p>
      <button class="btn btn-primary" id="shareLinkBtn">Share Registration Link</button>
      <button class="btn btn-quiet" id="newCodeBtn">Make a New Code</button>
      <div id="copyMsg"></div>
    </div>
  `, { wide: true });
  document.getElementById("saveClanName").onclick = async () => {
    try {
      const r = await api.patch(`/families/${FAMILY.id}`, { name: document.getElementById("clanName").value });
      FAMILY.name = r.family.name;
      document.getElementById("nameMsg").innerHTML = alertBox("Clan name saved!", true);
    } catch (e) { showError(e); }
  };
  document.getElementById("saveClanTax").onclick = async () => {
    try {
      const r = await api.patch(`/families/${FAMILY.id}`, { sales_tax_rate: document.getElementById("clanTax").value });
      document.getElementById("clanTax").value = r.family.sales_tax_rate;
      document.getElementById("taxMsg").innerHTML = alertBox(`Sales tax saved: ${r.family.sales_tax_rate}%.`, true);
    } catch (e) { document.getElementById("taxMsg").innerHTML = alertBox(e.message); }
  };
  $app.querySelectorAll("[data-switch]").forEach(box => box.onchange = async () => {
    const c = CLAN_SWITCHES.find(x => x.field === box.dataset.switch);
    try {
      await api.patch(`/families/${FAMILY.id}`, { [c.field]: box.checked });
      if (c.field === "skip_households") {
        // The menu, the checklist and this page's household cards all change with it
        FAMILY.skip_households = box.checked;
        await navigate();
      }
      const msg = document.getElementById("wishMsg");
      if (!msg) return;
      msg.innerHTML = alertBox(`Saved. ${box.checked ? c.onSaved : c.offSaved}`, true);
      if (c.field === "skip_households") msg.scrollIntoView({ block: "center" });
    } catch (e) { box.checked = !box.checked; showError(e); }
  });
  document.getElementById("newCodeBtn").onclick = async () => {
    if (!(await askFirst("Make a new clan code? The old code and registration link stop working. Everyone already in the clan stays in."))) return;
    try {
      const r = await api.post(`/families/${FAMILY.id}/join-code`);
      document.getElementById("joinCodeShown").textContent = r.join_code;
      document.getElementById("joinQr").src = joinQrSrc(FAMILY.id, r.join_code);
      joinCode = r.join_code;
      document.getElementById("copyMsg").innerHTML = alertBox("New code made. The old one no longer works.", true);
    } catch (e) { document.getElementById("copyMsg").innerHTML = alertBox(e.message); }
  };
  wireJoinQr(FAMILY.name, () => joinCode);
  document.getElementById("shareLinkBtn").onclick = () => shareJoinLink(FAMILY.name, joinCode);
  const startShare = document.getElementById("startShareBtn");
  if (startShare) startShare.onclick = () => shareJoinLink(FAMILY.name, joinCode, "startMsg");
});

// A "Getting started" checklist card (Manage My Clan for clan admins, the dashboard for
// everyone - asked for by the user). Each step: done = ticked "Done"; not done = "Where:" a
// link to the page where it's done; the NEXT step also gets its big button. Shown until
// every single step is done, then it's gone (returns "").
// (The next step's button already goes there, so it gets no "Where:" line - no doubling up.)
// step = { done, title, text, where: [label, path], button: html,
//          subs: [{ done, label, tag }] - smaller items inside one step; tag e.g. "optional" }
function startStepsCard(steps, extraClass = "") {
  if (steps.every(st => st.done)) return "";
  const next = steps.findIndex(st => !st.done);
  return `
    <section class="card next-step getting-started ${extraClass}">
      <p class="next-step-kicker">Getting started</p>
      <ol class="start-steps">${steps.map((st, i) => `
        <li class="${st.done ? "is-done" : i === next ? "is-next" : ""}">
          <span class="start-mark" aria-hidden="true">${st.done ? "✓" : i + 1}</span>
          <div>
            <strong>${st.title}</strong>${st.done ? ' <span class="muted">Done</span>' : ""}
            ${st.done ? "" : `<p class="muted">${st.text}</p>`}
            ${!st.done && st.subs ? `<ul class="start-subs">${st.subs.map(sub => `
              <li class="${sub.done ? "is-done" : ""}"><span aria-hidden="true">${sub.done ? "✓" : "○"}</span>
                <span>${esc(sub.label)}${sub.tag ? ` <span class="muted">(${esc(sub.tag)})</span>` : ""}</span></li>`).join("")}
            </ul>` : ""}
            ${!st.done && st.where && !(i === next && st.button) ? `<p class="start-where">Where: <a href="#${st.where[1]}">${esc(st.where[0])}</a></p>` : ""}
            ${i === next && st.button ? st.button : ""}
          </div>
        </li>`).join("")}
      </ol>
    </section>`;
}

// Manage My Clan, while a clan is new: invite, households, first event, draw names. The
// households step is done once every member is in one (names can't be drawn until then);
// a clan that doesn't use households has no such step.
function gettingStartedCard(members, waiting, events, households) {
  const drawnEv = events.find(e => e.status === "matched" || e.status === "completed");
  const openEv = events.find(e => e.status === "open");
  const homeless = members.filter(m => !m.household_id);
  const names = homeless.slice(0, 5).map(m => esc(m.user.display_name || m.user.full_name)).join(", ")
    + (homeless.length > 5 ? ` and ${homeless.length - 5} more` : "");
  return startStepsCard([
    { done: members.length > 1 || waiting.length > 0, title: "Invite your family",
      text: "Send them the registration link (the code card at the bottom of this page), or add them yourself on the Members page. You let each person in when they sign up.",
      where: ["Members", "/admin/members"],
      button: `<button class="btn btn-primary" id="startShareBtn">Share Registration Link</button><div id="startMsg"></div>` },
    ...(noHouses() ? [] : [{ done: households.length > 0 && homeless.length === 0, title: "Set up households",
      text: !households.length
        ? "Make one for each home (like \"The Cruz House\"), then put each person in theirs, so people who live together don't draw each other. Everyone needs one before you can draw names. <strong>Just a group of friends?</strong> Tick \"Don't use households\" under Clan rules below, before you create an event."
        : `Not in a household yet: ${names}. Tap Edit beside each name on the Members page to pick theirs.`,
      where: households.length ? ["Members", "/admin/members"] : ["Households", "/admin/groups"],
      button: households.length
        ? `<button class="btn btn-primary" onclick="go('/admin/members')">Go to Members</button>`
        : `<button class="btn btn-primary" onclick="go('/admin/groups')">Add Households</button>` }]),
    { done: events.length > 0, title: "Create your first event",
      text: "Pick a name and a date, and tick who's joining.",
      where: ["Manage Events", "/admin/events"],
      button: `<button class="btn btn-primary" onclick="go('/admin/events/new')">Create an Event</button>` },
    { done: !!drawnEv, title: "Draw names",
      text: "Once everyone has joined, open the event and tap Draw Names (in its Admin card).",
      where: openEv ? [openEv.name, `/events/${openEv.id}`] : ["Manage Events", "/admin/events"],
      button: openEv ? `<button class="btn btn-primary" onclick="go('/events/${openEv.id}')">Open ${esc(openEv.name)}</button>` : "" },
  ], "form-card");
}

// The dashboard's own checklist, for every member (asked for by the user), in the order things
// happen: set up your profile (smaller items: photo & likes, household, phone - the phone is
// optional and doesn't hold the step up), join an event, add a gift idea, then - once the
// clan admin draws names - reveal your giftee. The wishlist step counts as done once there's a gift
// on any upcoming event's list (or that list's deadline has passed). Shown until every step
// is done. `mine` = assignments/mine per upcoming event.
function memberStartCard(upcoming, wishes, joinable = [], mine = [], needsHouse = true) {
  const live = upcoming.map((e, i) => ({ e, w: wishes[i], d: mine[i] || {} })).filter(x => x.e.status !== "completed");
  const listed = live.some(x => x.w.items.length || x.w.deadline_passed);
  const empty = live.find(x => !x.w.items.length && !x.w.deadline_passed);
  const toReveal = live.find(x => x.d.assigned && !x.d.revealed);
  const revealed = live.some(x => x.d.assigned && x.d.revealed);
  const profileBtn = (label) => `<button class="btn btn-primary" onclick="go('/profile')">${label}</button>`;
  return startStepsCard([
    { done: profileStarted() && !needsHouse, title: "Set up your profile",
      text: "So your Secret Santa knows what to get you.",
      subs: [
        { done: profileStarted(), label: "A photo and a few things you like" },
        ...(noHouses() ? [] : [{ done: !!FAMILY.household_id, label: "Your household - who you live with, so you don't draw each other",
          tag: !FAMILY.household_id && !needsHouse ? "your clan admin will add these" : "" }]),
        { done: !!ME.user.phone, label: "Your phone number - then you can sign in with a texted code", tag: "optional" },
      ],
      where: ["My Profile", "/profile"], button: profileBtn("Set Up My Profile") },
    { done: live.length > 0, title: "Join an event",
      text: joinable.length ? `Your clan is planning ${esc(joinable[0].name)} (${esc(fmtEventDate(joinable[0].event_date))}). Join to be in the name draw.`
        : "When your clan plans an event, you'll be able to join it here.",
      where: ["Events", "/events"],
      button: joinable.length ? `<button class="btn btn-green" data-join-event="${joinable[0].id}">Join ${esc(joinable[0].name)}</button>` : "" },
    { done: listed, title: "Add a gift idea to your wishlist",
      text: empty ? `For ${esc(empty.e.name)}.` + (empty.w.deadline ? ` Please add it by <strong>${esc(fmtEventDate(empty.w.deadline))}</strong>.` : "")
        : "Once you've joined an event, add what you'd like.",
      where: ["My Wishlist", empty ? `/events/${empty.e.id}/wishlist` : "/wishlist"],
      button: empty ? `<button class="btn btn-primary" onclick="go('/events/${empty.e.id}/wishlist/new')">Add a Gift Idea</button>` : "" },
    { done: revealed, title: "Reveal your giftee",
      text: toReveal ? `Names have been drawn for ${esc(toReveal.e.name)}! Find out who you're giving a gift to.`
        : "Wait for your clan admin to draw names - we'll let you know. Then you'll find out who you're giving a gift to.",
      where: toReveal ? [toReveal.e.name, `/events/${toReveal.e.id}/my-person`] : null,
      button: toReveal ? `<button class="btn btn-primary" onclick="go('/events/${toReveal.e.id}/my-person')">Reveal My Giftee</button>` : "" },
  ]);
}

route(/^\/admin\/members$/, async () => {
  const [households, members, waiting] = await Promise.all([
    api.get(`/families/${FAMILY.id}/households`),
    api.get(`/families/${FAMILY.id}/members`),
    api.get(`/families/${FAMILY.id}/join-requests`),
  ]);
  const houseOpts = hid => `<option value="">Not in a household yet</option>` +
    households.map(hh => `<option value="${hh.id}" ${hh.id === hid ? "selected" : ""}>${esc(hh.name)}</option>`).join("");
  const byName = (x, y) => (x.user.full_name || "").localeCompare(y.user.full_name || "");

  // A plain list - nothing here can be changed by accident; each person has ONE Edit button
  const memberRow = (m) => `
    <tr>
      <td data-label="Display Name"><strong>${esc(m.user.full_name || m.user.username)}</strong>${m.role === "admin" ? ' <span class="status-tag">Clan admin</span>' : ""}</td>
      <td data-label="Signs in with">${esc(signInWithText(m.user))}</td>
      ${noHouses() ? "" : `<td data-label="Household">${esc(m.household_name || "—")}</td>`}
      <td class="table-actions"><button class="btn btn-secondary btn-row" data-edit="${m.membership_id}">Edit</button></td>
    </tr>`;

  render("Members", `
    <div id="msg"></div>
    ${waiting.length ? `
    <section class="card" style="border-left:4px solid var(--yellow)">
      <h2>Waiting for approval</h2>
      <p class="muted" style="margin-top:0">They used the clan code. They can't see anything in the clan until you let them in.</p>
      <ul class="name-list">${waiting.map(w => `
        <li><span>${esc(w.user.display_name)} <span class="muted">(${esc(w.user.email || w.user.username)})</span></span>
        <span class="row-actions">
          <button class="btn btn-green btn-row" data-approve="${w.id}">Let In</button>
          <button class="btn btn-quiet btn-row" data-decline="${w.id}" data-name="${esc(w.user.display_name)}">Decline</button>
        </span></li>`).join("")}</ul>
    </section>` : ""}
    <div class="table-wrap">
      <table class="data" id="membersTable">
        <thead><tr><th>Display Name</th><th>Signs in with</th>${noHouses() ? "" : "<th>Household</th>"}<th></th></tr></thead>
        <tbody>${members.sort(byName).map(memberRow).join("")}</tbody>
      </table>
    </div>
    <div class="list-add">
      <button class="btn btn-green" id="addMemberBtn">Add a Member</button>
      <p class="muted">Easier for most people: share the registration link from Manage My Clan so they sign up themselves.</p>
    </div>
  `, { wide: true });

  $app.querySelectorAll("[data-approve]").forEach(b => b.onclick = async () => {
    try { await api.post(`/families/${FAMILY.id}/join-requests/${b.dataset.approve}/approve`); navigate(); }
    catch (e) { showError(e); }
  });
  $app.querySelectorAll("[data-decline]").forEach(b => b.onclick = async () => {
    if (!(await askFirst(`Decline ${b.dataset.name}? They won't be let in, and can ask again with the clan code.`, "Yes, Decline"))) return;
    try { await api.post(`/families/${FAMILY.id}/join-requests/${b.dataset.decline}/decline`); navigate(); }
    catch (e) { showError(e); }
  });
  $app.querySelectorAll("[data-edit]").forEach(b => b.onclick = () => {
    const m = members.find(x => x.membership_id === Number(b.dataset.edit));
    openMemberEditor(m, houseOpts);
  });

  document.getElementById("addMemberBtn").onclick = () => openAddMember(houseOpts);
});

// Members page > Add a Member: a popup (changed at the user's request - it used to be a
// one-line card above the list). Email or phone, at least one - that's how they'll sign in.
function openAddMember(houseOpts) {
  const box = h(`<div class="popup-overlay" role="dialog" aria-modal="true" aria-labelledby="addTitle">
    <div class="popup-card popup-form">
      <h2 id="addTitle">Add a Member</h2>
      <label for="newName">Display Name</label>
      <input id="newName" maxlength="120" placeholder="e.g. Lola Mimi">
      <label for="newEmail">Email</label>
      <input id="newEmail" type="email" maxlength="255" autocapitalize="none" spellcheck="false">
      <label for="newPhone">Phone</label>
      <div class="phone-field">${countrySelectHTML("newPhoneCountry")}<input id="newPhone" type="tel" inputmode="tel" maxlength="30"></div>
      <p class="muted" style="font-size:.85rem;margin:.4rem 0 0">Add their email or their phone number (at least one) - that's how they'll sign in. With only a phone number they sign in with a texted code, no password.</p>
      ${noHouses() ? "" : `<label for="newHouse">Household</label>
      <select id="newHouse">${houseOpts(null)}</select>`}
      <div class="check-row"><input type="checkbox" id="newAdmin"><label for="newAdmin" style="margin:0">Clan admin</label></div>
      <div id="addMsg"></div>
      <button class="btn btn-green" data-add>Add Member</button>
      <button class="btn btn-quiet" data-close>Cancel</button>
    </div></div>`).firstElementChild;
  document.body.append(box);
  const close = () => box.remove();
  box.querySelector("[data-close]").onclick = close;
  box.onclick = (e) => { if (e.target === box) close(); };
  box.querySelector("#newName").focus();
  const v = (id) => box.querySelector(id).value;
  const addBtn = box.querySelector("[data-add]");
  addBtn.onclick = async () => {
    addBtn.disabled = true;
    try {
      const r = await api.post(`/families/${FAMILY.id}/members`, {
        full_name: v("#newName"), email: v("#newEmail"),
        phone: v("#newPhone"), phone_country: v("#newPhoneCountry"),
        ...(noHouses() ? {} : { household_id: v("#newHouse") ? Number(v("#newHouse")) : null }),
        role: box.querySelector("#newAdmin").checked ? "admin" : "member",
      });
      close();
      await showSignInDetails(r.user.full_name, r.user, r.temp_password, true);
      navigate();
    } catch (e) {
      box.querySelector("#addMsg").innerHTML = alertBox(e.message);
      addBtn.disabled = false;
    }
  };
}

// One person's details in a popup (Members page > Edit): Save Changes, and - set apart below -
// Reset Password and Remove from Clan, each asking first.
function openMemberEditor(m, houseOpts) {
  const u = m.user;
  const box = h(`<div class="popup-overlay" role="dialog" aria-modal="true" aria-labelledby="editTitle">
    <div class="popup-card popup-form">
      <h2 id="editTitle">${esc(u.full_name || u.username)}</h2>
      <label for="edName">Display Name</label>
      <input id="edName" maxlength="120" value="${esc(u.full_name)}">
      <label for="edEmail">Email</label>
      <input id="edEmail" type="email" maxlength="255" value="${esc(u.email || "")}" autocapitalize="none" spellcheck="false">
      <label for="edPhone">Phone</label>
      <div class="phone-field">${countrySelectHTML("edPhoneCountry", guessCountryIso(u.phone))}<input id="edPhone" type="tel" inputmode="tel" maxlength="30" value="${esc(nationalPartOf(u.phone))}"></div>
      <label for="edUsername">Username</label>
      <input id="edUsername" maxlength="60" value="${esc(u.username)}" autocapitalize="none" autocomplete="off" spellcheck="false">
      ${noHouses() ? "" : `<label for="edHouse">Household</label>
      <select id="edHouse">${houseOpts(m.household_id)}</select>`}
      <div class="check-row"><input type="checkbox" id="edAdmin" ${m.role === "admin" ? "checked" : ""}><label for="edAdmin" style="margin:0">Clan admin</label></div>
      <div id="edMsg"></div>
      <button class="btn btn-green" data-save>Save Changes</button>
      <button class="btn btn-quiet" data-close>Cancel</button>
      <div class="popup-danger">
        <button class="btn btn-quiet" data-reset>Reset Password</button>
        <button class="btn btn-quiet" data-remove>Remove from Clan</button>
      </div>
    </div></div>`).firstElementChild;
  document.body.append(box);
  wireUsernameField(box.querySelector("#edUsername"));
  const close = () => box.remove();
  const say = (text, ok = false) => { box.querySelector("#edMsg").innerHTML = alertBox(text, ok); };
  const base = `/families/${FAMILY.id}/members/${m.membership_id}`;
  box.querySelector("[data-close]").onclick = close;
  box.onclick = (e) => { if (e.target === box) close(); };
  box.querySelector("#edName").focus();
  box.querySelector("[data-save]").onclick = async () => {
    const v = id => box.querySelector(id).value;
    try {
      await api.patch(base, {
        full_name: v("#edName"), username: v("#edUsername"), email: v("#edEmail"),
        phone: v("#edPhone"), phone_country: v("#edPhoneCountry"),
        ...(noHouses() ? {} : { household_id: v("#edHouse") ? Number(v("#edHouse")) : null }),
        role: box.querySelector("#edAdmin").checked ? "admin" : "member",
      });
      close();
      navigate();
    } catch (e) { say(e.message); }
  };
  box.querySelector("[data-reset]").onclick = async () => {
    if (!(await askFirst(`Give ${u.full_name || u.username} a new temporary password? Their old password stops working and they're signed out on every device.`, "Yes, Reset It"))) return;
    try {
      const r = await api.post(`${base}/reset-password`);
      close();
      await showSignInDetails(u.full_name, u.email ? u : { username: u.username }, r.temp_password, false);
    } catch (e) { say(e.message); }
  };
  box.querySelector("[data-remove]").onclick = async () => {
    if (!(await askFirst(`Remove ${u.full_name || u.username} from the clan? This can't be undone.`, "Yes, Remove"))) return;
    try {
      await api.del(base);
      close();
      navigate();
    } catch (e) { say(e.message); }
  };
}

// After adding someone or resetting their password: their sign-in details in a popup, with ONE
// button that opens the phone's share sheet (Messages, email...) with the message already
// written - instead of "write this down". Resolves when closed.
// `who` is the account ({email} / {phone} / {username}). No password (null) = a phone-only
// member: they tap Phone number on the sign-in page and get a texted code - nothing to type
// but their own number.
function showSignInDetails(name, who, password, isNew) {
  const byPhone = !password;
  const signIn = who.email || (who.phone ? prettyPhone(who.phone) : who.username);
  const loginLabel = who.email ? "Email" : "Sign in with";   // an old username-only account
  const message = byPhone
    ? `Hi ${name}! Here's how to sign in to Secret Santa:\nWebsite: ${location.origin}\n` +
      `Tap "Phone number", type your phone number ${signIn}, and we'll text you a sign-in code. No password needed.`
    : `Hi ${name}! ${isNew ? "Here's how to sign in to" : "Your new sign-in details for"} Secret Santa:\n` +
      `Website: ${location.origin}\n${loginLabel}: ${signIn}\nTemporary password: ${password}\n` +
      `You'll choose your own password after you sign in.`;
  const details = byPhone ? `
          <dt>Website</dt><dd>${esc(location.host)}</dd>
          <dt>Sign in with</dt><dd><strong>Phone number</strong><br>${esc(signIn)}</dd>` : `
          <dt>Website</dt><dd>${esc(location.host)}</dd>
          <dt>${loginLabel}</dt><dd><strong>${esc(signIn)}</strong></dd>
          <dt>Password</dt><dd><strong>${esc(password)}</strong></dd>`;
  return new Promise(resolve => {
    const box = h(`<div class="popup-overlay" role="dialog" aria-modal="true" aria-labelledby="detailsTitle">
      <div class="popup-card popup-form">
        <div class="popup-icon" aria-hidden="true">${isNew ? "🎉" : "🔑"}</div>
        <h2 id="detailsTitle">${isNew ? `${esc(name)} is added!` : "New password made"}</h2>
        <p>${byPhone
          ? `Send ${esc(name)} these details. On the sign-in page they tap <strong>Phone number</strong> and we text them a code - no password needed.`
          : `Send ${esc(name)} these details. The password is only shown this once.`}</p>
        <dl class="detail-list signin-details">${details}
        </dl>
        <div id="sendMsg"></div>
        <button class="btn btn-green" data-send>Send Them Their Sign-In Details</button>
        <button class="btn btn-quiet" data-done>Done</button>
      </div></div>`).firstElementChild;
    document.body.append(box);
    const done = () => { box.remove(); resolve(); };
    box.querySelector("[data-done]").onclick = done;
    box.querySelector("[data-send]").onclick = async () => {
      const say = (t) => { box.querySelector("#sendMsg").innerHTML = alertBox(t, true); };
      if (navigator.share) {
        try { await navigator.share({ title: "Secret Santa sign-in", text: message }); return; }
        catch (e) { if (e.name === "AbortError") return; }
      }
      try { await navigator.clipboard.writeText(message); say("Copied! Paste it into a text or email to them."); }
      catch (_) { say("Copy the details above and send them by text or email."); }
    };
    box.querySelector("[data-send]").focus();
  });
}

route(/^\/admin\/groups$/, async () => {
  if (noHouses()) return go("/admin");
  const households = await api.get(`/families/${FAMILY.id}/households`);

  function groupRow(hh) {
    const tr = h(`<tr>
      <td data-label="Household Name"><input data-name maxlength="120" value="${esc(hh.name)}"></td>
      <td class="table-actions">
        <button class="btn btn-secondary" data-save>Save</button>
        <button class="btn btn-quiet" data-del>Delete</button>
      </td>
    </tr>`).firstElementChild;
    const msg = () => document.getElementById("msg");
    tr.querySelector("[data-save]").onclick = async () => {
      try {
        await api.patch(`/households/${hh.id}`, { name: tr.querySelector("[data-name]").value });
        msg().innerHTML = alertBox("Saved!", true);
      } catch (e) { showError(e); }
    };
    tr.querySelector("[data-del]").onclick = async () => {
      try {
        await api.del(`/households/${hh.id}`);
        tr.remove();
        updateEmptyState();
      } catch (e) { showError(e); }
    };
    return tr;
  }

  render("Households", `
    <p class="muted">People in the same household won't draw each other's names.</p>
    <div id="msg"></div>
    <section class="card inline-form">
      <h2>Add a household</h2>
      <div class="inline-form-row">
        <div><label for="hname">Household name</label><input id="hname" maxlength="120"></div>
        <button class="btn btn-primary" id="addHouse">Add Household</button>
      </div>
    </section>

        <div class="table-wrap">
      <table class="data" id="groupsTable">
        <colgroup><col style="width:70%"><col style="width:30%"></colgroup>
        <thead><tr><th>Household Name</th><th></th></tr></thead>
        <tbody></tbody>
      </table>
    </div>
    <p class="muted center" id="noGroups">No households yet.</p>
  `, { wide: true });
  const gtbody = $app.querySelector("#groupsTable tbody");
  const noGroups = document.getElementById("noGroups");
  function updateEmptyState() {
    noGroups.style.display = gtbody.children.length ? "none" : "";
  }
  households.forEach(hh => gtbody.append(groupRow(hh)));
  updateEmptyState();
  document.getElementById("addHouse").onclick = async () => {
    try {
      const r = await api.post(`/families/${FAMILY.id}/households`,
        { name: document.getElementById("hname").value });
      document.getElementById("hname").value = "";
      gtbody.append(groupRow(r.household));
      updateEmptyState();
    } catch (e) { showError(e); }
  };
});

// Each event has its own participants, wishlists and giftee/gifter
// pairs, so who's joining is chosen per event (from the clan's members).
function fmtEventDate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(undefined,
    { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}
function fmtEventTime(hhmm) {
  const [hh, mm] = hhmm.split(":").map(Number);
  return new Date(2000, 0, 1, hh, mm).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
const EVENT_STATUS = {
  open:      { emoji: "🎄", label: "Not drawn yet", cls: "tag-open" },
  matched:   { emoji: "✅", label: "Names drawn",   cls: "tag-drawn" },
  completed: { emoji: "📦", label: "Archived",      cls: "tag-done" },
};
function eventStatus(e) { return EVENT_STATUS[e.status] || { emoji: "🚫", label: e.status, cls: "tag-done" }; }

// An event has happened once its day has passed or it's archived.
function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function eventHasHappened(e) { return e.status === "completed" || e.event_date < todayIso(); }

// Permanently deletes an event after a confirmation, then runs `done`.
async function deleteEvent(ev, done) {
  if (!(await askFirst(`Delete "${ev.name}"? This permanently erases the event and everything in it (name draw, wishlists, messages, dishes and its announcements) for everyone. It can't be undone.`))) return;
  try {
    await api.del(`/events/${ev.id}`);
    done();
  } catch (e) { showError(e); }
}

function eventCard(e) {
  const st = eventStatus(e);
  const rules = [e.use_codenames ? "Fun codenames" : "", e.allow_same_household && !noHouses() ? "Same-household matches allowed" : ""]
    .filter(Boolean).join(" · ");
  const card = h(`<a class="wish-card card-link event-card" href="#/events/${e.id}">
    <div class="wish-card-head">
      <span class="event-emoji" aria-hidden="true">${st.emoji}</span>
      <div class="wish-card-title">
        <strong>${esc(e.name)}</strong>
        <span class="wish-priority">${esc(fmtEventDate(e.event_date))}</span>
      </div>
    </div>
    <div><span class="status-tag ${st.cls}">${st.label}</span></div>
    <ul class="event-meta">
      <li>👥 ${e.participant_count ?? 0} joining</li>
      <li>🎁 Up to ${e.wishlist_limit} gifts each</li>
      ${e.budget_amount ? `<li>💰 Budget ${esc(e.budget_currency)} ${e.budget_amount}</li>` : ""}
      ${rules ? `<li>⚙️ ${esc(rules)}</li>` : ""}
    </ul>
  </a>`).firstElementChild;
  return card;
}

route(/^\/admin\/events$/, async () => {
  const events = await api.get(`/families/${FAMILY.id}/events`);
  render("Manage Events", `
    <div class="wish-toolbar">
      <p class="muted" style="margin:0">${events.length ? `${events.length} event${events.length === 1 ? "" : "s"}` : ""}</p>
      <button class="btn btn-primary" style="width:auto;margin:0" id="newEventBtn">+ Create an Event</button>
    </div>
    ${events.length
      ? `<div class="wish-grid" id="eventGrid"></div>`
      : `<div class="card"><p class="muted" style="margin:0">No events yet. Create one and pick who's joining.</p></div>`}
  `, { wide: true });
  const grid = document.getElementById("eventGrid");
  if (grid) events.forEach(e => grid.append(eventCard(e)));
  document.getElementById("newEventBtn").onclick = () => go("/admin/events/new");
});

// Add / edit share one form; `ev` is null when creating.
// The clan admin's report under the event form: who still has no gifts (with a Nudge
// button and when they were last nudged) and who tried to add a gift card.
function fmtWhen(iso) {
  return new Date(iso + "Z").toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}
async function mountEventReport(ev) {
  const holder = h(`<div class="event-report"></div>`).firstElementChild;
  $app.append(holder);
  let r;
  try { r = await api.get(`/events/${ev.id}/report`); } catch (_) { return; }
  const houseHead = noHouses() ? "" : "<th>Household</th>";
  const houseCell = (x) => noHouses() ? ""
    : `<td data-label="Household">${esc(x.household) || `<span class="muted">—</span>`}</td>`;
  const nudgeCell = (p) => `
    <span class="table-actions nudge-cell">
      <button class="btn btn-primary btn-row" data-nudge="${p.user_id}" data-name="${esc(p.name)}">${p.nudged_at ? "Nudge Again" : "Nudge"}</button>
      <span class="muted nudge-status">${p.nudged_at ? `Nudge sent ${esc(fmtWhen(p.nudged_at))}` : ""}</span>
    </span>`;
  holder.innerHTML = `
    <section class="card report-card">
      <h2>No gifts on their wishlist yet</h2>
      <p class="muted" style="margin-top:0">People joining this event who haven't added anything. Tap Nudge to send them a reminder - it pops up on their phone.</p>
      ${r.no_wishlist.length ? `
      <div class="table-wrap"><table class="data">
        ${noHouses() ? "" : `<colgroup><col style="width:32%"><col style="width:26%"><col style="width:42%"></colgroup>`}
        <thead><tr><th>Name</th>${houseHead}<th></th></tr></thead>
        <tbody>${r.no_wishlist.map(p => `<tr>
          <td data-label="Name">${esc(p.name)}</td>
          ${houseCell(p)}
          <td>${nudgeCell(p)}</td></tr>`).join("")}</tbody>
      </table></div>` : `<p class="muted">🎉 Everyone has added at least one gift.</p>`}
    </section>
    <section class="card report-card">
      <h2>Tried to add a gift card</h2>
      <p class="muted" style="margin-top:0">Gifts that were turned away because your clan doesn't allow gift cards.</p>
      ${r.gift_card_attempts.length ? `
      <div class="table-wrap"><table class="data">
        ${noHouses() ? "" : `<colgroup><col style="width:24%"><col style="width:22%"><col style="width:36%"><col style="width:18%"></colgroup>`}
        <thead><tr><th>Name</th>${houseHead}<th>What they typed</th><th>When</th></tr></thead>
        <tbody>${r.gift_card_attempts.map(a => `<tr>
          <td data-label="Name">${esc(a.name)}</td>
          ${houseCell(a)}
          <td data-label="What they typed">${esc(a.typed)}</td>
          <td data-label="When">${esc(fmtWhen(a.at))}</td></tr>`).join("")}</tbody>
      </table></div>` : `<p class="muted">Nobody has tried to add a gift card.</p>`}
    </section>`;
  holder.querySelectorAll("[data-nudge]").forEach(btn => btn.onclick = async () => {
    btn.disabled = true;
    try {
      const res = await api.post(`/events/${ev.id}/nudge/${btn.dataset.nudge}`);
      btn.textContent = "Nudge Again";
      btn.closest(".nudge-cell").querySelector(".nudge-status").textContent = `Nudge sent ${fmtWhen(res.nudged_at)}`;
    } catch (e) { showError(e); window.scrollTo(0, 0); }
    btn.disabled = false;
  });
}

async function renderEventForm(ev) {
  const editing = !!ev;
  const [members, households, parts] = await Promise.all([
    api.get(`/families/${FAMILY.id}/members`),
    api.get(`/families/${FAMILY.id}/households`),
    editing ? api.get(`/events/${ev.id}/participants`) : Promise.resolve(null),
  ]);
  const houseName = Object.fromEntries(households.map(x => [x.id, x.name]));
  // New event: everyone starts checked (uncheck who's sitting this one out).
  const joining = editing
    ? new Set(parts.filter(p => p.is_participating).map(p => p.user.id))
    : new Set(members.map(m => m.user.id));
  const people = [...members].sort((x, y) => x.user.display_name.localeCompare(y.user.display_name));
  const rows = people.map(m => `
    <label class="check-row">
      <input type="checkbox" data-uid="${m.user.id}" ${joining.has(m.user.id) ? "checked" : ""}>
      <span>${esc(m.user.display_name)}
        <span class="muted">${noHouses() ? "" : m.household_id ? "• " + esc(houseName[m.household_id] || "") : "• ⚠ no household yet"}</span></span>
    </label>`).join("");

  // After the draw, who's joining and the draw rules are locked; the event
  // details (when, where, what to bring...) stay editable.
  const locked = editing && ev.status === "matched";
  const textarea = (id, label, value, hint) => `
    <label for="${id}">${label}${hint ? ` <span class="muted">${hint}</span>` : ""}</label>
    <textarea id="${id}" rows="3" maxlength="2000">${esc(value)}</textarea>`;

  // The few things every event needs come first; everything optional waits under
  // "More options" (open when editing, so nothing already set is hidden).
  render(editing ? "Edit Event" : "Create an Event", `
    <div id="msg"></div>
    <label for="ename">Event name</label>
    <input id="ename" maxlength="120" value="${esc(editing ? ev.name : "")}" placeholder="e.g. Christmas 2026">
    <label for="edate">Date of the event</label>
    <input id="edate" type="date" value="${esc(editing ? ev.event_date : "")}">
    <label for="edeadline">Last day to add wishlist gifts <span class="muted">(optional)</span></label>
    <input id="edeadline" type="date" value="${esc(editing ? ev.wishlist_deadline || "" : "")}">
    <p class="muted field-hint">Until then, anyone with an empty wishlist gets a reminder every morning, and you get a list of who they are.</p>
    <div class="check-row" style="margin-top:1rem"><input type="checkbox" id="edishes" ${editing && ev.dishes_enabled ? "checked" : ""}><label for="edishes" style="margin:0">People bring dishes to share</label></div>
    <p class="muted switch-hint">Adds a "Dishes to bring" list to the event page, where everyone writes what food they're bringing.</p>

    ${locked ? `
    <div class="alert alert-ok" style="max-width:480px">🔒 Names are already drawn, so who's joining and the draw rules can't change. Use "Start Over" on the event page if you need to.</div>
    ` : `
    <h2 style="margin-top:1.5rem">Who's joining?</h2>
    <p class="muted">Only the people ticked here are in this event's name draw and see its wishlists.</p>
    <div class="picker-tools">
      <span class="muted" id="joinCount"></span>
      <button type="button" class="btn btn-quiet" id="pickAll">Select everyone</button>
      <button type="button" class="btn btn-quiet" id="pickNone">Clear</button>
    </div>
    <div class="people-picker">${rows || `<p class="muted" style="padding:.6rem">No members in this clan yet.</p>`}</div>
    `}

    <details class="more-options" ${editing ? "open" : ""}>
      <summary>More options <span class="muted">(optional: time, place, theme, gift amount, rules...)</span></summary>
      <label for="etime">Time</label>
      <input id="etime" type="time" value="${esc(editing ? ev.event_time || "" : "")}">
      <label for="eplace">Where</label>
      <input id="eplace" maxlength="255" value="${esc(editing ? ev.location : "")}">
      <label for="etheme">Theme</label>
      <input id="etheme" maxlength="120" value="${esc(editing ? ev.theme : "")}">
      <label for="egm">Game master <span class="muted">(one of the people joining)</span></label>
      <select id="egm"></select>
      <label for="ebudget">Gift amount</label>
      <input id="ebudget" type="number" inputmode="decimal" min="0" step="0.01" value="${esc(editing && ev.budget_amount ? ev.budget_amount : "")}">
      <p class="muted" style="margin:.3rem 0 0;font-size:.85rem">People get a reminder when a gift (with tax) is over this amount, or well under it.</p>

      <h3 style="margin-top:1.4rem">Good to know</h3>
      <p class="muted">Everyone in the event sees these on the event page.</p>
      ${textarea("erules", "Rules", editing ? ev.rules : "")}
      ${textarea("ebring", "What to bring", editing ? ev.what_to_bring : "")}
      ${textarea("eother", "Additional details", editing ? ev.other_info : "")}

      ${locked ? "" : `
      <h3 style="margin-top:1.4rem">Name draw</h3>
      <label for="elimit">Wishlist size <span class="muted">(gifts each person can list)</span></label>
      <input id="elimit" type="number" min="1" max="20" value="${editing ? ev.wishlist_limit : 5}">
      <div class="check-row"><input type="checkbox" id="ecodes" ${editing && ev.use_codenames ? "checked" : ""}><label for="ecodes" style="margin:0">Use fun codenames instead of real names</label></div>
      ${noHouses() ? "" : `<div class="check-row"><input type="checkbox" id="esame" ${editing && ev.allow_same_household ? "checked" : ""}><label for="esame" style="margin:0">Family in the same household can draw each other</label></div>`}
      <div class="check-row"><input type="checkbox" id="elive" ${editing && ev.live_draw ? "checked" : ""}><label for="elive" style="margin:0">Draw names together, live</label></div>
      <p class="muted switch-hint">For when everyone's in the same room: when you tap Draw Names, every phone counts down together and shows each person their giftee at the same moment.</p>`}
    </details>

    <div class="form-actions">
      <button class="btn btn-green" id="saveEventBtn">${editing ? "Save Changes" : "Create Event"}</button>
      <p class="login-link"><a href="#" id="cancelEventBtn">Cancel, don't ${editing ? "save" : "create it"}</a></p>
    </div>
  `, { wide: true, card: true });

  const boxes = () => [...$app.querySelectorAll("[data-uid]")];
  // The game master menu lists only the people who are joining, and follows the checkboxes.
  let gmValue = editing && ev.game_master_id ? String(ev.game_master_id) : "";
  const gmSelect = document.getElementById("egm");
  gmSelect.onchange = () => { gmValue = gmSelect.value; };
  const fillGameMaster = (ids) => {
    gmSelect.innerHTML = `<option value="">No game master</option>` + people
      .filter(m => ids.has(m.user.id))
      .map(m => `<option value="${m.user.id}">${esc(m.user.display_name)}</option>`).join("");
    gmSelect.value = ids.has(Number(gmValue)) ? gmValue : "";
    gmValue = gmSelect.value;
  };
  if (editing) mountEventReport(ev);
  if (locked) fillGameMaster(joining);
  if (!locked) {
    const updateCount = () => {
      const n = boxes().filter(c => c.checked).length;
      document.getElementById("joinCount").textContent = `${n} of ${boxes().length} joining`;
      fillGameMaster(new Set(boxes().filter(c => c.checked).map(c => Number(c.dataset.uid))));
    };
    $app.querySelector(".people-picker").addEventListener("change", updateCount);
    document.getElementById("pickAll").onclick = () => { boxes().forEach(c => c.checked = true); updateCount(); };
    document.getElementById("pickNone").onclick = () => { boxes().forEach(c => c.checked = false); updateCount(); };
    updateCount();
  }
  document.getElementById("cancelEventBtn").onclick = (e) => {
    e.preventDefault();
    go(editing ? `/events/${ev.id}` : "/admin/events");
  };

  document.getElementById("saveEventBtn").onclick = async () => {
    const val = (id) => document.getElementById(id).value;
    const body = {
      name: val("ename"),
      event_date: val("edate"),
      event_time: val("etime"),
      wishlist_deadline: val("edeadline"),
      location: val("eplace"),
      theme: val("etheme"),
      budget_amount: val("ebudget") || null,
      rules: val("erules"),
      what_to_bring: val("ebring"),
      other_info: val("eother"),
      dishes_enabled: document.getElementById("edishes").checked,
    };
    if (!locked) {
      body.wishlist_limit = Number(val("elimit")) || 5;
      body.use_codenames = document.getElementById("ecodes").checked;
      if (!noHouses()) body.allow_same_household = document.getElementById("esame").checked;
      body.live_draw = document.getElementById("elive").checked;
    }
    const ids = boxes().filter(c => c.checked).map(c => Number(c.dataset.uid));
    try {
      if (editing) {
        // Who's joining first, so the game master can be someone just added.
        if (!locked) await api.put(`/events/${ev.id}/participants`, { user_ids: ids });
        body.game_master_id = gmValue ? Number(gmValue) : null;
        await api.patch(`/events/${ev.id}`, body);
        return go(`/events/${ev.id}`);
      }
      const r = await api.post(`/families/${FAMILY.id}/events`, body);
      const newId = r.event.id;
      try {
        await api.put(`/events/${newId}/participants`, { user_ids: ids });
        if (gmValue) await api.patch(`/events/${newId}`, { game_master_id: Number(gmValue) });
      } catch (e) {
        window.alert(`The event was created, but saving who's joining (or the game master) failed: ${e.message}`);
        return go(`/admin/events/${newId}/edit`);
      }
      go(`/events/${newId}`);
    } catch (e) { showError(e); }
  };
}

function eventFormBlocked(id, msg) {
  render("Edit Event", alertBox(msg) + `
    <button class="btn btn-secondary" style="width:auto" onclick="go('/events/${id}')">Back to Event</button>`,
    { wide: true });
}

route(/^\/admin\/events\/new$/, async () => { await renderEventForm(null); });

route(/^\/admin\/events\/(\d+)\/edit$/, async (id) => {
  const ev = await api.get(`/events/${id}`);
  if (ev.status === "completed") {
    return eventFormBlocked(id, "This event is archived and can't be edited.");
  }
  await renderEventForm(ev);
});

// The separate manage page is gone: everything it did is at the end of the event page.
route(/^\/admin\/events\/(\d+)$/, (id) => { location.replace(`#/events/${id}`); });

route(/^\/admin\/events\/(\d+)\/wishlists$/, async (id) => {
  const [all, ev] = await Promise.all([api.get(`/events/${id}/wishlists`), api.get(`/events/${id}`)]);
  const archived = ev.status === "completed";
  all.sort((a, b) => a.user.display_name.localeCompare(b.user.display_name));
  const people = all.map(w => `
    <section class="person-section">
      <div class="person-head">
        ${avatarHtml(w.user, "avatar-md")}
        <h2 style="margin:0">${esc(w.user.display_name)}</h2>
      </div>
      ${w.items.length ? clanWishGrid(w.items, archived) : `<div class="card"><p class="muted" style="margin:0">No gift ideas yet.</p></div>`}
    </section>`).join("");
  render("All Wishlists", all.length
    ? (archived ? archivedBanner() : "") + people
    : `<div class="card"><p class="muted" style="margin:0">No one's joined this event yet.</p></div>`, { wide: true });
  wireBuyButtons();
});

route(/^\/admin\/announce$/, async () => {
  const anns = await api.get(`/families/${FAMILY.id}/announcements?scope=all`);

  function annRow(a) {
    const tr = h(`<tr>
      <td data-label="Title"><input data-title maxlength="200" value="${esc(a.title)}"></td>
      <td data-label="Message"><textarea data-body rows="2" maxlength="5000">${esc(a.body)}</textarea></td>
      <td data-label="Show on Dashboard"><input type="checkbox" data-published ${a.is_published ? "checked" : ""} aria-label="Show on Clan Dashboard"></td>
      <td class="table-actions">
        <button class="btn btn-secondary" data-save>Save</button>
        <button class="btn btn-quiet" data-del>Delete</button>
      </td>
    </tr>`).firstElementChild;
    tr.querySelector("[data-save]").onclick = async () => {
      try {
        await api.patch(`/announcements/${a.id}`, {
          title: tr.querySelector("[data-title]").value,
          body: tr.querySelector("[data-body]").value,
          is_published: tr.querySelector("[data-published]").checked,
        });
        document.getElementById("msg").innerHTML = alertBox("Saved!", true);
      } catch (e) { showError(e); }
    };
    tr.querySelector("[data-del]").onclick = async () => {
      if (!(await askFirst("Delete this announcement?"))) return;
      try {
        await api.del(`/announcements/${a.id}`);
        tr.remove();
      } catch (e) { showError(e); }
    };
    return tr;
  }

  render("Announcements", `
    <div id="msg"></div>
    <section class="card form-card">
    <h2>Post a new announcement</h2>
    <label>Title</label><input id="atitle" maxlength="200">
    <label>Message</label><textarea id="abody" rows="4" maxlength="5000"></textarea>
    <div class="check-row"><input type="checkbox" id="apub" checked><label for="apub" style="margin:0">Show on Clan Dashboard</label></div>
    <button class="btn btn-primary" id="postBtn">Post to My Clan</button>
    </section>

        <h2 class="section-title">Existing announcements</h2>
    ${anns.length ? `
      <div class="table-wrap">
        <table class="data" id="annTable">
          <colgroup>
            <col style="width:22%"><col style="width:42%"><col style="width:14%"><col style="width:22%">
          </colgroup>
          <thead><tr><th>Title</th><th>Message</th><th>Show on Dashboard</th><th></th></tr></thead>
          <tbody></tbody>
        </table>
      </div>` : `<div class="card"><p class="muted" style="margin:0">No announcements yet.</p></div>`}
  `, { wide: true });

  const tbody = document.querySelector("#annTable tbody");
  if (tbody) anns.forEach(a => tbody.append(annRow(a)));

  document.getElementById("postBtn").onclick = async () => {
    try {
      await api.post(`/families/${FAMILY.id}/announcements`, {
        title: document.getElementById("atitle").value,
        body: document.getElementById("abody").value,
        is_published: document.getElementById("apub").checked,
      });
      go("/");
    } catch (e) { showError(e); }
  };
});

window.go = go;
boot();
