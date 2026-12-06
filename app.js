/* ============================================================
   BR Live Chat — app.js
   Firebase v10 (modular) via CDN. Real-time chat backed by
   Firestore + Firebase Auth + Firebase Storage.
   No fake users, no hardcoded messages: everything comes from
   Firestore after real registration.
   ============================================================ */
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth, createUserWithEmailAndPassword, signInWithEmailAndPassword,
  signOut, onAuthStateChanged, updateProfile, verifyBeforeUpdateEmail,
  setPersistence, browserLocalPersistence, sendPasswordResetEmail,
  reauthenticateWithCredential, EmailAuthProvider, updatePassword
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, updateDoc,
  deleteDoc, addDoc, query, where, orderBy, limit, onSnapshot,
  serverTimestamp, runTransaction, increment, Timestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import {
  getStorage, ref, uploadBytes, getDownloadURL
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-storage.js";

/* ---------- Firebase config ----------
   Fill these from your Firebase console (Project settings > Your apps).
   NEVER commit real keys: keep them in .env / Netlify env vars and
   replace the placeholders below at deploy time. See README.md. */
const firebaseConfig = {
  apiKey: "AIzaSyApJ7emer5a6_QC93FYwTUVe0jXnd3ayak",
  authDomain: "br-live-chat-c6096.firebaseapp.com",
  projectId: "br-live-chat-c6096",
  storageBucket: "br-live-chat-c6096.firebasestorage.app",
  messagingSenderId: "870011741678",
  appId: "1:870011741678:web:b3714550d3c87a9fea1aff"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);

/* ---------- Built-in public rooms (seeded once, in Firestore) ---------- */
const BUILTIN_ROOMS = [
  { id: "lobby",       name: "Lobby",       nameBn: "লবি",          category: "আড্ডা",       desc: "সবাই এখানে জমায়েত হয়", locked: false, builtin: true },
  { id: "adda",        name: "আড্ডা",       nameBn: "আড্ডা",        category: "আড্ডা",       desc: "বন্ধুদের আড্ডা",        locked: false, builtin: true },
  { id: "bangladesh",  name: "Bangladesh",  nameBn: "বাংলাদেশ",     category: "বাংলাদেশ",    desc: "বাংলাদেশের চ্যাট",      locked: false, builtin: true },
  { id: "find-friends",name: "Find Friends",nameBn: "বন্ধু খোঁজা",  category: "বন্ধু খোঁজা", desc: "নতুন বন্ধু খুঁজে নাও",  locked: false, builtin: true },
  { id: "music",       name: "Music",      nameBn: "গান",          category: "গান",         desc: "গান আর সুরের আড্ডা",   locked: false, builtin: true },
  { id: "sports",      name: "Sports",     nameBn: "খেলা",         category: "খেলা",        desc: "খেলাধুলার আলোচনা",     locked: false, builtin: true }
];
/* ---------- AVACS smileys (v25) ----------
   SMILEYS comes from smileys.js (classic script loaded before this
   module): 47 redrawn classic smileys in picker grid order, each
   { code, name, svg }. Messages store the raw text with codes
   (":1867:", ":)", ":1270:", ":1001:"...); renderSmileys() swaps
   each code for its inline SVG wherever a message is rendered
   (room log + DM bubbles). Unknown codes stay plain text. */
const SMILEY_BY_CODE = new Map((window.SMILEYS || []).map(s => [s.code, s]));
const SMILEY_RE = new RegExp((window.SMILEYS || []).map(s =>
  s.code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).sort((a, b) => b.length - a.length).join("|"), "g");
function renderSmileys(rawText) {
  const safe = esc(rawText == null ? "" : String(rawText));
  if (!SMILEY_BY_CODE.size) return safe;
  return safe.replace(SMILEY_RE, code => {
    const s = SMILEY_BY_CODE.get(code);
    if (!s) return code;
    return `<span class="smiley" title="${esc(code)}">${s.svg}</span>`;
  });
}
const DEFAULT_AVATAR = "https://www.gravatar.com/avatar/?d=mp&s=200";

/* ---------- State ---------- */
const state = {
  user: null,            // firebase auth user
  profile: null,         // users/{uid} doc
  usersById: {},         // uid -> profile (cache)
  rooms: [],             // room docs
  currentRoom: null,     // room doc
  currentRoomId: "lobby",
  lastRoomId: null,      // to print the classic "moved to room" line
  unsubMessages: null,
  unsubRoomUsers: null,
  unsubDMs: null,
  dmPeer: null,          // profile of DM partner
  unsubDmLog: null,
  typingTimeout: null,
  pendingLockedRoom: null,
  lbPeriod: "week",
  adminUsers: [],       // users list cached by renderAdmin()
  adminUserFilter: "",  // admin panel user search text
  guest: false,         // watching the chat without logging in
  liveSubs: false,      // rooms/users/announcements subscribed once per page session
  latestAnnouncement: "", // v30: latest announcement text (feeds the green top strip)
  tipView: null,        // toolbar button whose name bubble is shown (two-tap)
  currentView: null,    // panel view currently open (v23: .live falls back to this button)
  renderedMsgIds: new Set() // message ids already rendered (v21: new-row animation)
};

/* ---------- Small helpers ---------- */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
function toast(msg) {
  const t = $("toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(t._t); t._t = setTimeout(() => t.hidden = true, 3000);
}
function fmtTime(ts) {
  if (!ts) return "";
  const d = tsToDate(ts);
  if (!d) return "";
  return d.toLocaleTimeString("bn-BD", { hour: "2-digit", minute: "2-digit" });
}
function fmtDate(ts) {
  if (!ts) return "";
  const d = tsToDate(ts);
  if (!d) return "";
  return d.toLocaleDateString("bn-BD", { year: "numeric", month: "long", day: "numeric" });
}
/* Turn a Firestore Timestamp (or Date / epoch ms) into a Date, or null.
   Right after registration the profile still holds the serverTimestamp
   SENTINEL (no toDate, not a Date) — new Date(sentinel) would be an
   Invalid Date, which is how the profile card once showed
   "যোগ দিয়েছে Invalid Date". Anything unparsable returns null so the
   caller can leave that part out instead of printing garbage. */
function tsToDate(ts) {
  let d = null;
  if (typeof ts.toDate === "function") d = ts.toDate();
  else if (ts instanceof Date) d = ts;
  else if (typeof ts === "number") d = new Date(ts);
  if (!d || isNaN(d.getTime())) return null;
  return d;
}
/* "ছেলে • Bangladesh • যোগ দিয়েছে ৪ ডিসেম্বর, ২০২৬ • মেসেজ: 3".
   Parts with no value are left out, so a pending join date never
   shows as "Invalid Date". */
function profileMetaLine(p, unknownGender = "লিঙ্গ দেওয়া হয়নি") {
  const gender = p.gender === "female" ? "মেয়ে" : p.gender === "male" ? "ছেলে" : unknownGender;
  const joined = fmtDate(p.createdAt);
  return [gender, p.country || "", joined ? `যোগ দিয়েছে ${joined}` : "", `মেসেজ: ${p.messageCount || 0}`]
    .filter(Boolean).join(" • ");
}
function avatarOf(p) { return (p && p.avatarUrl) || DEFAULT_AVATAR; }
/* v30: per-user name colours like AVACS — each user gets their own
   colour from a fixed palette, decided by a hash of their user ID
   (no user is special-cased; the hash decides). Palette measured
   from Riad's third video: purple #691b8a, dark blue #000372,
   magenta #c52d93, green #00a400, gold #b8860b, teal #009688,
   red #d32f2f, grey #757575, lavender #8389bc. The stored per-user
   `color` field is no longer used for name display. */
const NAME_COLORS = ["#691b8a", "#000372", "#c52d93", "#00a400", "#b8860b", "#009688", "#d32f2f", "#757575", "#8389bc"];
function hashStr(s) { let h = 0; for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0; return Math.abs(h); }
function colorOf(p) {
  if (!p) return "#333333";
  // v38: a nick colour the user picked themselves wins over the
  // hash colour (validated hex only — a bad value falls through).
  if (p.nickColor && /^#[0-9a-fA-F]{6}$/.test(p.nickColor)) return p.nickColor;
  const id = p.uid || p.id;
  if (id) return NAME_COLORS[hashStr(String(id)) % NAME_COLORS.length];
  return p.color || "#333333";
}
/* v31: blinking diamond crown — AVACS-style, measured from Riad's
   video 4 and his reference image (1000063028_0_6x1z.png): orange-red
   crown body (mid #e03a06, dark base band #7c0703, bright #ff6a32
   centre highlight) with a light peachy-gold trim (#ffbe9c) all
   around the edge. The faceted BLUE DIAMOND (~13x14: deep #0059b3,
   mid #1e88e5, bright #78d6f8, white highlight) FLOATS ABOVE the
   body in the middle dip — its bottom tip just touches the body's
   top edge; there is no middle spike behind it, and the outer
   points reach up to about the diamond's top. The diamond twinkles
   on/off about once a second (measured period ≈ 0.8s) while the
   crown body stays solid — implemented as a hard blink on the
   diamond group only (see .crown-diamond in styles.css, v32).
   Hand-drawn inline SVG with flat fills only (no gradients → no
   id collisions when the same crown is rendered dozens of times
   on one page). The crown shows ONLY for the crowned roles —
   admin, super moderator, merchant. Regular users get NO crown
   (v29 removed all crowns). Room owner / room moderator get no
   crown in v31. */
const CROWN_ROLES = ["admin", "super_moderator", "merchant"];
const CROWN_SVG = `<svg class="role-crown" viewBox="0 0 40 36" aria-hidden="true"><path d="M3 31 L5 11 L11 16 L14 21 L20 22 L26 21 L29 16 L35 11 L37 31 Z" fill="#e03a06" stroke="#ffbe9c" stroke-width="1.3" stroke-linejoin="round"/><path d="M18 22.5 L22 22.5 L20 26 Z" fill="#ff6a32"/><rect x="3" y="26.5" width="34" height="4.5" fill="#7c0703"/><line x1="3" y1="26.5" x2="37" y2="26.5" stroke="#ffbe9c" stroke-width="0.9"/><circle cx="5" cy="11" r="1.7" fill="#ffcf9e" stroke="#c97b3d" stroke-width="0.4"/><circle cx="35" cy="11" r="1.7" fill="#ffcf9e" stroke="#c97b3d" stroke-width="0.4"/><g class="crown-diamond"><polygon points="20,8 13.5,15 20,15" fill="#0059b3"/><polygon points="20,8 26.5,15 20,15" fill="#1e88e5"/><polygon points="20,15 13.5,15 20,22" fill="#1e88e5"/><polygon points="20,15 26.5,15 20,22" fill="#78d6f8"/><polygon points="17.3,10.2 20,8 20,12.3 18.2,13.2" fill="#ffffff" opacity="0.9"/><polygon points="20,8 26.5,15 20,22 13.5,15" fill="none" stroke="#dff3ff" stroke-width="0.5" stroke-linejoin="round"/></g></svg>`;
function hasCrown(p) { return !!p && CROWN_ROLES.includes(p.role); }
function crownSvg(p) { return hasCrown(p) ? CROWN_SVG : ""; }
function roleLabel(role) {
  return role === "admin" ? "অ্যাডমিন"
    : role === "super_moderator" ? "সুপার মডারেটর"
    : role === "merchant" ? "মার্চেন্ট" : "ইউজার";
}
/* Role suffix after the ID in profile cards — only crowned roles
   get a label (regular users show nothing, as before). */
function roleSuffix(p) {
  const r = p && p.role;
  return r === "admin" ? " • অ্যাডমিন"
    : r === "super_moderator" ? " • সুপার মডারেটর"
    : r === "merchant" ? " • মার্চেন্ট" : "";
}
/* ============================================================
   v38 — AVACS own-profile: avatars, zodiac, login-email lookup.
   ============================================================ */
/* The chosen avatar (avatars.js) shown BEFORE the name, ~1.2em like
   the crown — avatar first, then crown, then name. Users without an
   avatar (avatar key null/unknown) get nothing here. */
const AVATAR_BY_KEY = new Map((window.AVATARS || []).map(a => [a.key, a]));
function avatarSvg(p) {
  const a = p && p.avatar && AVATAR_BY_KEY.get(p.avatar);
  return a ? `<span class="user-avatar" title="${esc(a.name)}">${a.svg}</span>` : "";
}
function avatarName(p) {
  const a = p && p.avatar && AVATAR_BY_KEY.get(p.avatar);
  return a ? a.name : "";
}
/* Western zodiac from month/day (birthday). Ranges are the standard
   ones; a birthday on a cusp day belongs to the sign that starts
   that day (e.g. Mar 21 = Aries, Dec 22 = Capricorn). */
function zodiacSign(month, day) {
  if (!month || !day) return "";
  const m = month, d = day;
  if ((m === 12 && d >= 22) || (m === 1 && d <= 19)) return "Capricorn";
  if ((m === 1 && d >= 20) || (m === 2 && d <= 18)) return "Aquarius";
  if ((m === 2 && d >= 19) || (m === 3 && d <= 20)) return "Pisces";
  if ((m === 3 && d >= 21) || (m === 4 && d <= 19)) return "Aries";
  if ((m === 4 && d >= 20) || (m === 5 && d <= 20)) return "Taurus";
  if ((m === 5 && d >= 21) || (m === 6 && d <= 20)) return "Gemini";
  if ((m === 6 && d >= 21) || (m === 7 && d <= 22)) return "Cancer";
  if ((m === 7 && d >= 23) || (m === 8 && d <= 22)) return "Leo";
  if ((m === 8 && d >= 23) || (m === 9 && d <= 22)) return "Virgo";
  if ((m === 9 && d >= 23) || (m === 10 && d <= 22)) return "Libra";
  if ((m === 10 && d >= 23) || (m === 11 && d <= 21)) return "Scorpio";
  if ((m === 11 && d >= 22) || (m === 12 && d <= 21)) return "Sagittarius";
  return "";
}
/* Chinese zodiac from the birth year (simple year rule, like AVACS's
   derived sign — the Chinese New Year shift is not applied).
   2020 = Rat, 2021 = Ox, 2022 = Tiger, 2023 = Rabbit, 2024 = Dragon,
   2025 = Snake, 2026 = Horse. */
const CHINESE_SIGNS = ["Rat", "Ox", "Tiger", "Rabbit", "Dragon", "Snake", "Horse", "Goat", "Monkey", "Rooster", "Dog", "Pig"];
function chineseSign(year) {
  if (!year || year < 1900 || year > 2100) return "";
  return CHINESE_SIGNS[((year - 4) % 12 + 12) % 12];
}
/* Parse a "YYYY-MM-DD" birthday into {year, month, day} or null
   (bad format, impossible date, or a year outside 1900–2100). */
function parseBirthday(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || "").trim());
  if (!m) return null;
  const year = +m[1], month = +m[2], day = +m[3];
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1) return null;
  const dim = [31, (year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (day > dim) return null;
  return { year, month, day };
}
/* The Auth email for a nickname, resolved from Firestore instead of
   hashing the nick (v38 — the foundation for nick change + e-mail
   recovery). Claim → users doc email; the claim's own email field is
   only a fallback (it can go stale: claims cannot be updated by the
   rules, so after an e-mail change the claim keeps the old address).
   Users without a real e-mail have the hidden br_<hash>@brlive.chat
   in their users doc, so login works for them exactly as before.
   v40: also returns pendingEmail — the address the user asked to
   change to (stored on the doc when verifyBeforeUpdateEmail is
   requested). If the doc e-mail is stale after a verified change,
   login retries with it (see the connectForm submit handler). */
async function resolveLoginEmailInfo(claimSnap) {
  let email = null, pendingEmail = null;
  if (!claimSnap || !claimSnap.exists()) return { email, pendingEmail };
  const uid = claimSnap.data().uid;
  if (uid) {
    try {
      const u = await getDoc(doc(db, "users", uid));
      if (u.exists()) { email = u.data().email || null; pendingEmail = u.data().pendingEmail || null; }
    } catch (_) { /* fall through to the claim email */ }
  }
  if (!email) email = claimSnap.data().email || null;
  return { email, pendingEmail };
}
async function resolveLoginEmailFromClaim(claimSnap) {
  return (await resolveLoginEmailInfo(claimSnap)).email;
}
async function resolveLoginEmail(nickname) {
  const claim = await getDoc(doc(db, "usernames", String(nickname || "").trim().toLowerCase()));
  return resolveLoginEmailFromClaim(claim);
}
/* A "real" e-mail is one the user added themself — anything that is
   not our hidden internal br_<hash>@brlive.chat address. */
function isRealEmail(email) {
  return !!email && !String(email).endsWith("@brlive.chat");
}
/* SHA-256 hash (for room passwords — never store plaintext). */
async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
}
/* v23: ONE "live" button at a time — the button whose inner artwork
   animates right now. AVACS animates the tapped icon as soon as its
   name bubble appears (1st tap), not only when its panel opens (2nd
   tap); v22 scoped the motion to .active (panel open) so a 1st tap
   showed nothing moving. markLive is called from showTip (tapped
   button) and showView (opened view), and hideTip falls back to the
   currently open view's button. The pink .active background is
   untouched — .live only drives the inner artwork. */
function markLive(btn) {
  document.querySelectorAll(".tool-btn").forEach(b => b.classList.toggle("live", b === btn));
}
function showView(name) {
  state.currentView = name;
  document.querySelectorAll(".panel-view").forEach(v => v.hidden = true);
  const el = $("panel-" + name);
  if (el) el.hidden = false;
  document.querySelectorAll(".tool-btn").forEach(b => b.classList.toggle("active", b.dataset.view === name));
  markLive(document.querySelector(`.tool-btn[data-view="${name}"]`));
  if (window.innerWidth <= 620 && name === "rooms") $("sidebar").classList.toggle("open");
  if (name === "admin") renderAdmin();
  if (name === "leaderboard") renderLeaderboard();
  if (name === "messages") renderDmList();
  if (name === "profile") renderProfilePanel();
}

/* On phones the right panel is a drawer over the chat. It has no
   built-in close — these helpers hide/show it, and the toolbar
   toggles it (see the tool-btn handler below). */
function hidePanel() {
  $("panel").setAttribute("hidden-panel", "");
  document.querySelectorAll(".tool-btn").forEach(b => b.classList.remove("active"));
}
function showPanel() {
  $("panel").removeAttribute("hidden-panel");
}
$("panelClose").addEventListener("click", hidePanel);

/* v39: Escape closes the panel when no modal is open (the panel X was
   a dead button on desktop — see styles.css). With a modal open,
   Escape closes the top modal instead. No existing Escape handling
   to conflict with (grep: none). */
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (modalStack.length) { closeTopModal(); return; }
  if (!$("panel").hasAttribute("hidden-panel")) hidePanel();
});

/* ---------- Modals ---------- */
/* v33: modals stack — the search flow opens a profile popup OVER
   the results, and field dialogs open OVER the search form, so a
   modal can sit on top of another instead of always replacing it.
   openModal(id) still closes everything (single modal, as before);
   openModal(id, {stack:true}) keeps the ones already open.
   closeTopModal closes only the top one (the X on a stacked popup
   reveals the modal underneath); closeModals closes them all.
   After the last modal closes, the Search button loses its active
   state and the live artwork falls back to the open panel's button. */
let modalStack = [];
function openModal(id, opts = {}) {
  if (!opts.stack) {
    document.querySelectorAll(".modal").forEach(m => m.hidden = true);
    modalStack = [];
  }
  $("modalBackdrop").hidden = false;
  $(id).hidden = false;
  modalStack.push(id);
  refreshModalLive();
}
function closeTopModal() {
  const id = modalStack.pop();
  if (id) $(id).hidden = true;
  if (!modalStack.length) $("modalBackdrop").hidden = true;
  refreshModalLive();
}
function closeModals() {
  $("modalBackdrop").hidden = true;
  document.querySelectorAll(".modal").forEach(m => m.hidden = true);
  modalStack = [];
  refreshModalLive();
}
function anySearchModalOpen() {
  return ["searchByModal", "searchFormModal", "searchResultsModal", "searchProfileModal", "optionDialog", "ageDialog"]
    .some(id => { const el = $(id); return el && !el.hidden; });
}
function refreshModalLive() {
  const searchBtn = document.querySelector('.tool-btn[data-view="search"]');
  if (searchBtn) searchBtn.classList.toggle("active", anySearchModalOpen());
  markLive(state.currentView ? document.querySelector(`.tool-btn[data-view="${state.currentView}"]`) : null);
}
$("modalBackdrop").addEventListener("click", (e) => {
  if (e.target === $("modalBackdrop")) closeModals();
  else if (e.target.closest("[data-close]")) closeTopModal();
});

/* ---------- Guest mode: the login form is a popup over the live chat ----------
   Guests watch the public chat without logging in (classic AVACS).
   The auth overlay (#authView) floats above the app; closing it with
   the X leaves the guest in the chat. Anything that needs an account
   (send, DM, friend, report, create room, locked rooms, private views)
   calls requireLogin(), which reopens the overlay. */
/* ---------- Splash (v25) ----------
   The orange AVACS splash covers the screen while Firebase boots.
   It fades out the first time auth resolves; a 2.5s fallback hides
   it no matter what so it can never block entry. */
let splashHidden = false;
function hideSplash() {
  if (splashHidden) return;
  splashHidden = true;
  const sp = $("splash");
  if (!sp) return;
  sp.classList.add("hide");
  setTimeout(() => { sp.hidden = true; }, 400);
}
setTimeout(hideSplash, 2500);

function openAuthOverlay() {
  showAuthForm("connectForm");
  $("authView").hidden = false;
  // v29: the entry-only slogan strip shows with the login popup.
  $("entryBanner").hidden = false;
}
function closeAuthOverlay() {
  $("authView").hidden = true;
  // v29: entering the app (or closing the popup to watch as a guest)
  // hides the entry strip — it never sits above the chat room.
  $("entryBanner").hidden = true;
}
function requireLogin() {
  if (state.user && !state.guest) return false;
  openAuthOverlay();
  toast("লগইন করে মেসেজ পাঠাও।");
  return true;
}

/* ============================================================
   AUTH + PROFILES
   ============================================================ */
/* ---------- Classic AVACS auth: CONNECT + numeric User IDs ----------
   One CONNECT button: nickname + password. If the name is registered,
   sign in; if not, ask "You are not registered. Do you want to
   create a new account?" — YES starts registration, NO goes back.
   Every user gets a permanent numeric User ID (first user: 1, then 2, 3, ...)
   shown as just the number — 1, 2, 3. No BR prefix. IDs never change
   and never repeat.
   No email is asked from the user. Firebase Auth still needs an
   email internally, so each nickname gets a deterministic internal
   address (br_<hash>@brlive.chat) that nobody ever sees or types.
   Uniqueness: the nickname is claimed in the public `usernames`
   collection (doc id = lowercase name). One name = one account.
   Passwords live only in Firebase Auth (hashed) — never in Firestore. */
const USER_ID_BASE = 0; // first registered user gets ID 1, then 2, 3, ...
const AVATAR_PRESETS = ["Felix", "Aneka", "Jasper", "Molly", "Oliver", "Luna", "Max", "Zoe"];
const presetAvatarUrl = (seed) => `https://api.dicebear.com/9.x/adventurer/svg?seed=${encodeURIComponent(seed)}`;

async function assignBrId() {
  // Sequential numeric User IDs: 1, 2, 3, ...
  // Plain read + write only — no transaction. Every operation here is
  // allowed by the rules for a signed-in user. After taking a number,
  // double-check no existing profile already owns it; if so, retry
  // with the next number (up to 5 times).
  const counterRef = doc(db, "meta", "counters");
  for (let attempt = 0; attempt < 5; attempt++) {
    const snap = await getDoc(counterRef);
    const cur = snap.exists() ? (snap.data().userCount ?? USER_ID_BASE) : USER_ID_BASE;
    const next = cur + 1;
    try { await updateDoc(counterRef, { userCount: next }); }
    catch (e) {
      if (e && e.code === "not-found") await setDoc(counterRef, { userCount: next }, { merge: true });
      else throw e;
    }
    const dup = await getDocs(query(collection(db, "users"), where("userId", "==", next), limit(1)));
    if (dup.empty) return { userId: next, brId: String(next) };
  }
  throw { code: "id-failed" };
}
async function shaHex(str) {
  if (crypto?.subtle) {
    const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(str));
    return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join("");
  }
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(16).padStart(8, "0") + (h1 >>> 0).toString(16).padStart(8, "0");
}
async function internalEmailFor(nickname) {
  const hex = await shaHex(nickname.trim().toLowerCase());
  return `br_${hex.slice(0, 20)}@brlive.chat`;
}
function validNickname(nickname) {
  const n = (nickname || "").trim();
  return n.length >= 3 && n.length <= 20 && !/[@\/]/.test(n);
}

// Attach the failing step to a permission error so the next failure says WHERE it stopped.
function tagStep(err, step) {
  if (err && (err.code === "permission-denied" || /permission/i.test(err.message || ""))) {
    err.message = (err.message || "Missing or insufficient permissions") + " [ধাপ: " + step + "]";
  }
  return err;
}
async function register(nickname, password) {
  nickname = (nickname || "").trim();
  if (!validNickname(nickname)) throw { code: "bad-name" };
  if (!password || password.length < 6) throw { code: "auth/weak-password" };
  const key = nickname.toLowerCase();
  let step = "নাম যাচাই";
  // 1. Name must be free (public claim doc — readable before sign-in).
  const claimSnap = await getDoc(doc(db, "usernames", key)).catch(e => { throw tagStep(e, step); });
  if (claimSnap.exists()) throw { code: "name-taken" };
  // 2. Create the Firebase Auth user with the hidden internal email.
  step = "অ্যাকাউন্ট তৈরি";
  const email = await internalEmailFor(nickname);
  const cred = await createUserWithEmailAndPassword(auth, email, password).catch(e => { throw tagStep(e, step); });
  const uid = cred.user.uid;
  // Safety net: if the session was lost right after sign-up
  // (e.g. an auth listener signed out), sign back in now so the
  // Firestore writes below run as a signed-in user.
  if (!auth.currentUser) await signInWithEmailAndPassword(auth, email, password);
  try {
    // 3. A legacy profile with this nickname (from the old email system)
    //    also blocks the name — now that we are signed in we can check.
    step = "পুরনো নাম যাচাই";
    const legacy = await getDocs(query(collection(db, "users"), where("nickname", "==", nickname), limit(1)));
    if (!legacy.empty) throw { code: "name-taken" };
    step = "আইডি বরাদ্দ";
    const { userId, brId } = await assignBrId();
    const profile = {
      uid, userId, brId, nickname, email,
      gender: "", country: "Bangladesh", color: "#d6336c", bio: "",
      age: null, city: "", // v33: optional — feeds the AVACS search filters
      avatar: null, nickColor: null, // v38: built-in avatar key + picked nick colour
      firstName: "", lastName: "", birthday: null, // v38: Personal data
      avatarUrl: "", status: "online", role: "user",
      banned: false, suspendedUntil: null,
      online: true, lastSeen: serverTimestamp(),
      messageCount: 0, weekCount: 0, monthCount: 0,
      createdAt: serverTimestamp()
    };
    step = "প্রোফাইল তৈরি";
    await setDoc(doc(db, "users", uid), profile);
    // 4. Claim the name (rules reject the write if the name was just taken).
    step = "নাম দখল";
    await setDoc(doc(db, "usernames", key), { uid, nickname, username: key, email, createdAt: serverTimestamp() });
    step = "প্রোফাইল নাম";
    await updateProfile(cred.user, { displayName: nickname });
    // 5. First ever account becomes admin (one-time claim in meta/adminClaim).
    step = "অ্যাডমিন দাবি";
    if (await claimAdminIfFirst(uid)) profile.role = "admin"; // show admin tools at once, no reload
    return profile;
  } catch (err) {
    tagStep(err, step);
    // Roll back the half-created account so the name stays free.
    try { await cred.user.delete(); } catch (_) {}
    throw err;
  }
}

// First account becomes admin: whoever claims meta/adminClaim first wins.
// Later users find the claim taken and stay regular users.
// Transaction first; if transactions are refused, plain read + create.
async function claimAdminIfFirst(uid) {
  const ref = doc(db, "meta", "adminClaim");
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) tx.set(ref, { uid, claimedAt: serverTimestamp() });
    });
  } catch (e) {
    if (e && (e.code === "permission-denied" || /permission/i.test(e.message || ""))) {
      try {
        const snap = await getDoc(ref);
        if (!snap.exists()) await setDoc(ref, { uid, claimedAt: serverTimestamp() });
      } catch (_) { return false; }
    } else { return false; }
  }
  try {
    const snap = await getDoc(ref);
    if (snap.exists() && snap.data().uid === uid) {
      await updateDoc(doc(db, "users", uid), { role: "admin" });
      if (state.profile) state.profile.role = "admin";
      return true;
    }
  } catch (_) { /* not first — ignore */ }
  return false;
}

async function loadProfile(uid) {
  const snap = await getDoc(doc(db, "users", uid));
  return snap.exists() ? snap.data() : null;
}

/* v40: an e-mail change completes only after the user clicks the
   verification link verifyBeforeUpdateEmail sends — the Auth e-mail
   flips at that moment, not when the link is requested. The v39 sync
   compared two STALE copies (the users doc and the cached Auth user
   object — the SDK never pushes an out-of-band e-mail change into an
   already-loaded user, and onAuthStateChanged does not fire for it),
   so it could never see the change; the stale doc then locked the
   user out of login. Fetch the fresh e-mail from the server first
   (user.reload()), then copy it into the users doc. Runs on every
   auth-state change AND when the tab regains focus AND on a short
   poll after an e-mail change is requested, so the doc is fixed while
   the session is still alive — before any reload can strand the
   user. Also clears a pendingEmail that has now been confirmed. */
async function syncAuthEmail(user) {
  if (!user || !state.profile) return;
  try { await user.reload(); } catch (_) { /* keep the cached e-mail */ }
  const authEmail = user && user.email;
  if (!authEmail) return;
  const docEmail = state.profile.email;
  const pending = state.profile.pendingEmail;
  if (authEmail === docEmail) {
    if (pending && pending === authEmail) {
      try {
        await updateDoc(doc(db, "users", user.uid), { pendingEmail: null });
        mergeOwnProfile({ pendingEmail: null });
      } catch (_) { /* next login retries */ }
    }
    return;
  }
  try {
    const updates = { email: authEmail };
    if (pending && pending === authEmail) updates.pendingEmail = null;
    await updateDoc(doc(db, "users", user.uid), updates);
    mergeOwnProfile(updates);
  } catch (_) { /* next login retries */ }
}
/* v40: the user clicks the verification link in Gmail (another tab)
   and comes back here — the Auth e-mail has flipped server-side, so
   re-sync the moment this tab is visible / focused again. */
function maybeSyncEmailOnReturn() {
  if (!state.user || state.guest || !auth.currentUser) return;
  syncAuthEmail(auth.currentUser);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) maybeSyncEmailOnReturn(); });
window.addEventListener("focus", maybeSyncEmailOnReturn);

function setOnline(online) {
  if (!state.user) return;
  updateDoc(doc(db, "users", state.user.uid), {
    online, lastSeen: serverTimestamp(),
    status: online ? (state.profile?.status || "online") : "offline"
  }).catch(() => {});
}
/* Presence heartbeat (v17 fix, v35 quota saving): setOnline(true) used to run only once
   per login, and visibilitychange marked the user offline the moment
   the tab was hidden (app switch, screen lock, background tab) — so
   the M/F counts dropped to 0/0 about a minute after login while the
   user was still active. The client re-asserts online while signed in,
   and hiding the tab no longer marks the user offline; coming back to
   the tab re-asserts it at once. v35: heartbeat is every 2 minutes
   (was 30s) — each heartbeat is a Firestore write, and every write is
   read by every other user's live users-list listener, so the cost
   grows with the square of users; 2 minutes stretches the free-plan
   daily quotas ~4x. Messages are unaffected — heartbeat only drives
   the online indicator. */
setInterval(() => {
  if (!state.user || state.guest) return;
  setOnline(true);
}, 120_000);
window.addEventListener("beforeunload", () => setOnline(false));
document.addEventListener("visibilitychange", () => { if (!document.hidden) setOnline(true); });
/* A user counts as online only if their last heartbeat is recent —
   a crashed / closed client stops heartbeating and drops off within
   5 minutes instead of staying "online" forever (v35: window widened
   from 2 to 5 minutes to match the 2-minute heartbeat, so users do
   not flicker offline between heartbeats). Docs without a
   lastSeen (old data) fall back to the stored flag. */
function isOnline(u) {
  if (!u || !u.online) return false;
  const seen = tsToDate(u.lastSeen);
  if (!seen) return true;
  return Date.now() - seen.getTime() < 300_000;
}
/* Re-render the user lists every 30s (unchanged in v35 — a local
   re-render from cached data, no Firestore cost), so a user whose
   heartbeat stopped drops off the online list promptly. */
setInterval(() => { if (state.user || state.guest) renderUserLists(); }, 30_000);

onAuthStateChanged(auth, async (user) => {
  hideSplash();
  state.user = user;
  if (!user) { await enterGuestMode(); return; }
  // Right after registration the profile-setup screen runs first.
  // The profile doc is only created by register() AFTER this listener
  // fires — so a missing profile here is EXPECTED, not an error.
  // Never sign out while setup runs, or register() loses its session
  // and every Firestore write is refused (permission-denied).
  if (state.deferEnterApp) { fillProfileForm(); return; }
  state.profile = await loadProfile(user.uid);
  if (!state.profile) { // auth exists but no profile doc (shouldn't happen)
    $("authError").textContent = "প্রোফাইল পাওয়া যায়নি। আবার রেজিস্টার করো।";
    $("authError").hidden = false; await signOut(auth); return;
  }
  if (state.profile.banned) {
    toast("এই অ্যাকাউন্টটি ব্যান করা হয়েছে।"); await signOut(auth); return;
  }
  await syncAuthEmail(user); // v39: apply a verified e-mail change
  await enterApp();
});

// The three public live subscriptions (rooms, users, announcements)
// are shared by logged-in users and guests. They are attached ONCE
// per page session — logging out and back in must never double-subscribe.
function subscribeLive() {
  if (state.liveSubs) return;
  state.liveSubs = true;
  subscribeRooms();
  subscribeUsers();
  subscribeAnnouncements();
  // NOTE: subscribeDmBadge() is NOT here — it is auth-dependent (its
  // listener dies on sign-out), so enterApp() calls it on every login.
}

// Enter the main app after a successful login / registration.
async function enterApp() {
  state.guest = false;
  closeAuthOverlay();
  $("appView").hidden = false; $("meBox").hidden = false;
  $("meAvatar").src = avatarOf(state.profile);
  $("meName").innerHTML = avatarSvg(state.profile) + crownSvg(state.profile) + esc(state.profile.nickname);
  $("meName").style.color = colorOf(state.profile);
  $("meBrId").textContent = state.profile.brId;
  $("adminToolBtn").hidden = state.profile.role !== "admin";
  $("announceBtn").hidden = state.profile.role !== "admin";
  $("msgInput").readOnly = false;
  $("msgInput").placeholder = "";
  setOnline(true);
  fillProfileForm();
  await seedBuiltinRooms();
  subscribeLive();
  subscribeDmBadge(); // re-attached on every login + badge computed at once
  subscribeFriendRequests();
  await joinRoom(state.currentRoomId, true);
  // v25: AVACS posts "Riad [joined room]" when you enter the app.
  try {
    await addDoc(collection(db, "messages"), {
      roomId: state.currentRoomId, type: "system", senderId: state.user.uid,
      roomPublic: !state.currentRoom.locked,
      text: `${state.profile.nickname} [joined room]`,
      createdAt: serverTimestamp()
    });
  } catch (_) { /* the join line is best-effort */ }
  showView("community");
  // On phones the panel is a drawer over the chat — start with the chat
  // visible; the user opens panels from the toolbar when needed.
  if (window.innerWidth <= 900) hidePanel();
}

// Guest mode: watch the public chat without logging in (classic AVACS).
// The login popup stays open over the chat; closing it with the X
// leaves the guest watching. No profile, no presence, no friends.
// Guests always start in the Lobby (never in a locked room left over
// from a previous signed-in session).
async function enterGuestMode() {
  state.guest = true; state.user = null; state.profile = null;
  $("appView").hidden = false; $("meBox").hidden = true;
  $("adminToolBtn").hidden = true; $("announceBtn").hidden = true;
  $("friendList").innerHTML = "<li>লগইন করে বন্ধু দেখো।</li>";
  $("friendReqList").innerHTML = "";
  $("msgInput").readOnly = true;
  $("msgInput").placeholder = "";
  subscribeLive();
  await joinRoom("lobby", true);
  showView("community");
  if (window.innerWidth <= 900) hidePanel();
  openAuthOverlay();
}

/* ---------- Auth form wiring: classic AVACS CONNECT ---------- */
state.deferEnterApp = false;   // true while the one-time profile setup runs
state.pendingConnect = null;   // { nickname, password } waiting on the confirm

function showAuthForm(id) {
  ["connectForm", "profileSetupForm"].forEach(f => $(f).hidden = f !== id);
  // The X closes the login popup (guest mode) — but never during
  // profile setup, where closing would strand the account.
  $("authClose").hidden = id !== "connectForm";
  hideAuthMsg(); setAuthLoading(null);
}
function showAuthError(msg) { $("authError").textContent = msg; $("authError").hidden = false; }
function showAuthInfo(msg) { $("authInfo").textContent = msg; $("authInfo").hidden = false; }
function hideAuthMsg() { $("authError").hidden = true; $("authInfo").hidden = true; }
function setAuthLoading(text) {
  $("authLoading").hidden = !text;
  if (text) $("authLoadingText").textContent = text;
  $("connectBtn").disabled = !!text;
}

// Login popup controls: X closes to guest mode (guests reopen it by
// tapping the Profile toolbar button), Change clears the form so
// another nick can be typed.
$("authClose").addEventListener("click", closeAuthOverlay);
$("changeNickBtn").addEventListener("click", () => {
  $("connectNickname").value = ""; $("connectPassword").value = "";
  openFieldDialog({ title: "Enter your nick or ID", type: "text", target: $("connectNickname") });
});

// No email here, so a forgotten password is recovered with admin help
// (the admin deletes the account so the same name can register again).
const FORGOT_PW_INFO = "Please contact the admin for password recovery. The admin can delete your account so you can register again with the same name.";

// CONNECT: registered nickname -> sign in; new nickname -> AVACS confirm.
$("connectForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const nickname = $("connectNickname").value.trim();
  const password = $("connectPassword").value;
  hideAuthMsg(); setAuthLoading("কানেক্ট হচ্ছে...");
  try {
    if (!validNickname(nickname)) throw { code: "bad-name" };
    if (!password) throw { code: "auth/weak-password" };
    await setPersistence(auth, browserLocalPersistence);
    const claim = await getDoc(doc(db, "usernames", nickname.toLowerCase()));
    if (!claim.exists()) {
      // Not registered — ask before creating (classic AVACS behavior).
      state.pendingConnect = { nickname, password };
      setAuthLoading(null);
      $("confirmNick").textContent = nickname;
      openModal("confirmModal");
      return;
    }
    // v38: the Auth e-mail comes from the users doc (via the claim's
    // uid), not from hashing the nick — so a nick change or a real
    // e-mail keeps login working. Falls back to the claim's e-mail.
    const loginInfo = await resolveLoginEmailInfo(claim);
    const loginEmail = loginInfo.email;
    if (!loginEmail) throw { code: "name-not-found" };
    try {
      await signInWithEmailAndPassword(auth, loginEmail, password);
    } catch (err) {
      // v40: the doc e-mail can be stale after a verified e-mail change
      // (the sync never ran) — retry with the pending address, which is
      // the new Auth e-mail once the link was clicked. On success, fix
      // the doc so the next login works first try. A wrong password
      // still fails both attempts and shows "Invalid password".
      const pending = loginInfo.pendingEmail;
      if (pending && isRealEmail(pending) && pending !== loginEmail
          && err && (err.code === "auth/invalid-credential" || err.code === "auth/user-not-found")) {
        await signInWithEmailAndPassword(auth, pending, password);
        const uid = claim.data().uid;
        if (uid) {
          try {
            await updateDoc(doc(db, "users", uid), { email: pending, pendingEmail: null });
            mergeOwnProfile({ email: pending, pendingEmail: null });
          } catch (_) { /* syncAuthEmail repairs it on the auth-state path */ }
        }
      } else throw err;
    }
    // onAuthStateChanged enters the app (profile + chats restored).
  } catch (err) {
    setAuthLoading(null);
    // Wrong password for a known nick → the AVACS "Invalid password" popup.
    if (err && (err.code === "auth/wrong-password" || err.code === "auth/invalid-credential")) {
      $("invalidPwNick").textContent = nickname;
      openModal("invalidPwModal");
      return;
    }
    showAuthError("লগইন হয়নি: " + friendlyAuthError(err));
  }
});
// v37: YES on "New user?" creates the account DIRECTLY with the
// nick + password already typed in the Registration popup — no separate
// "Create account" form. The claim check already ran in the connectForm
// submit (an existing nick signs in instead), so one-name-one-account
// is untouched: register() + the usernames claim + rules enforce it.
$("confirmYes").addEventListener("click", async () => {
  closeModals();
  const { nickname, password } = state.pendingConnect || {};
  hideAuthMsg(); setAuthLoading("অ্যাকাউন্ট তৈরি হচ্ছে...");
  try {
    if (!nickname || !password) throw { code: "bad-name" };
    await setPersistence(auth, browserLocalPersistence);
    state.deferEnterApp = true; // profile setup runs before entering the app
    const profile = await register(nickname, password);
    state.profile = profile;
    setAuthLoading(null);
    showProfileSetup();
    toast("স্বাগতম! তোমার অ্যাকাউন্ট তৈরি হয়েছে।");
  } catch (err) {
    state.deferEnterApp = false;
    setAuthLoading(null);
    showAuthForm("connectForm");
    showAuthError("অ্যাকাউন্ট খোলা যায়নি: " + friendlyAuthError(err));
  }
});
$("confirmNo").addEventListener("click", () => { closeModals(); showAuthForm("connectForm"); });
$("invalidPwCorrect").addEventListener("click", () => {
  closeModals();
  $("connectPassword").value = "";
  openFieldDialog({ title: "Enter password", type: "text", target: $("connectPassword") });
});
/* v38: "Forgot password" — if the account has a real e-mail on file,
   Firebase sends a RESET LINK to it (a link to set a new password —
   Firebase can never send the old password: it is hashed and
   unrecoverable). If there is no real e-mail, the old admin-assisted
   note stays. The nick is resolved via the claim → users doc, the
   same lookup as login.
   v40: try every real address on file — the doc e-mail first, then the
   pending address. Both are tried (not just the first) because with
   e-mail enumeration protection Firebase silently "succeeds" for an
   address that is not an account, so a stale doc e-mail would swallow
   the reset and the pending address would never be tried. At most one
   of them is the account's current Auth e-mail, so at most one reset
   link is ever actually delivered. */
$("invalidPwForgot").addEventListener("click", async () => {
  closeModals();
  const nick = $("connectNickname").value.trim();
  try {
    const claim = await getDoc(doc(db, "usernames", nick.toLowerCase()));
    const info = await resolveLoginEmailInfo(claim);
    const candidates = [];
    if (info.email && isRealEmail(info.email)) candidates.push(info.email);
    if (info.pendingEmail && isRealEmail(info.pendingEmail) && info.pendingEmail !== info.email) candidates.push(info.pendingEmail);
    let sent = false;
    for (const email of candidates) {
      try {
        await sendPasswordResetEmail(auth, email);
        sent = true;
      } catch (e) {
        if (e && e.code === "auth/user-not-found") continue;
        throw e;
      }
    }
    if (sent) {
      showAuthInfo("Reset link sent to your e-mail — check your inbox.");
      return;
    }
  } catch (_) { /* no real e-mail reachable — fall through to the note */ }
  showAuthInfo(FORGOT_PW_INFO);
});

let setupAvatar = "";
function showProfileSetup() {
  const p = state.profile || {};
  setupAvatar = presetAvatarUrl(AVATAR_PRESETS[0]);
  $("avatarPick").innerHTML = AVATAR_PRESETS.map((s, i) =>
    `<img src="${presetAvatarUrl(s)}" data-seed="${s}" class="${i === 0 ? "selected" : ""}" alt="avatar">`).join("");
  $("avatarPick").querySelectorAll("img").forEach(img => img.addEventListener("click", () => {
    $("avatarPick").querySelectorAll("img").forEach(x => x.classList.remove("selected"));
    img.classList.add("selected"); setupAvatar = presetAvatarUrl(img.dataset.seed);
  }));
  $("setupColor").value = p.color || "#d6336c";
  $("setupCountry").value = p.country || "Bangladesh";
  $("setupGender").value = p.gender || "";
  $("setupAge").value = p.age ?? "";
  $("setupCity").value = p.city || "";
  $("setupStatus").value = p.status || "online";
  $("setupBio").value = p.bio || "";
  $("setupAvatarFile").value = "";
  showAuthForm("profileSetupForm");
}
$("profileSetupForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const updates = {
    avatarUrl: setupAvatar, color: $("setupColor").value,
    country: $("setupCountry").value, gender: $("setupGender").value || "",
    age: parseAge($("setupAge").value), city: $("setupCity").value.trim(),
    status: $("setupStatus").value, bio: $("setupBio").value.trim()
  };
  const file = $("setupAvatarFile").files[0];
  setAuthLoading("প্রোফাইল সংরক্ষণ হচ্ছে...");
  try {
    if (file) {
      try {
        const snap = await uploadBytes(ref(storage, `avatars/${state.user.uid}/${Date.now()}_${file.name}`), file);
        updates.avatarUrl = await getDownloadURL(snap.ref);
      } catch (_) { toast("ছবি আপলোড হয়নি — Storage চালু হলে কাজ করবে। অ্যাভাটার ব্যবহার করা হয়েছে।"); }
    }
    await updateDoc(doc(db, "users", state.user.uid), updates);
    state.profile = { ...state.profile, ...updates };
    state.deferEnterApp = false;
    setAuthLoading(null);
    await enterApp();
  } catch (err) {
    setAuthLoading(null);
    showAuthError("প্রোফাইল সংরক্ষণ হয়নি: " + friendlyAuthError(err));
  }
});
$("skipSetup").addEventListener("click", async () => {
  state.deferEnterApp = false;
  await enterApp();
});
$("logoutBtn").addEventListener("click", async () => { setOnline(false); await signOut(auth); });
function friendlyAuthError(err) {
  const map = {
    "bad-name": "নাম ৩-২০ অক্ষরের হতে হবে, @ বা / থাকা যাবে না।",
    "name-taken": "এই নামে আগেই আইডি আছে। অন্য নাম নাও।",
    "name-not-found": "এই নামে কোনো আইডি নেই। আগে অ্যাকাউন্ট খুলো।",
    "password-mismatch": "পাসওয়ার্ড দুটো মিলছে না। আবার লেখো।",
    "id-failed": "আইডি বরাদ্দ করা যায়নি — আবার চেষ্টা করো।",
    "auth/email-already-in-use": "এই নামে আগেই আইডি আছে।",
    "auth/weak-password": "পাসওয়ার্ড কমপক্ষে ৬ অক্ষর হতে হবে।",
    "auth/user-not-found": "এই নামে কোনো আইডি নেই।",
    "auth/wrong-password": "পাসওয়ার্ড ভুল।",
    "auth/invalid-credential": "নাম বা পাসওয়ার্ড ভুল।",
    "auth/requires-recent-login": "আবার লগইন করে চেষ্টা করো।",
    "auth/too-many-requests": "অনেকবার চেষ্টা করেছো — কিছুক্ষণ পরে আবার চেষ্টা করো।"
  };
  return map[err.code] || err.message;
}

/* ---------- Profile settings ---------- */
function fillProfileForm() {
  const p = state.profile; if (!p) return;
  $("pfNickname").value = p.nickname; $("pfColor").value = p.color || "#d6336c";
  $("pfCountry").value = p.country || "Bangladesh"; $("pfGender").value = p.gender || "";
  $("pfAge").value = p.age ?? ""; $("pfCity").value = p.city || "";
  $("pfStatus").value = p.status || "online"; $("pfBio").value = p.bio || "";
  $("pfAvatarPreview").src = avatarOf(p);
}
$("profileForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const updates = {
    color: $("pfColor").value, country: $("pfCountry").value, gender: $("pfGender").value || "",
    age: parseAge($("pfAge").value), city: $("pfCity").value.trim(),
    status: $("pfStatus").value, bio: $("pfBio").value.trim()
  };
  const file = $("pfAvatar").files[0];
  if (file) {
    const snap = await uploadBytes(ref(storage, `avatars/${state.user.uid}/${Date.now()}_${file.name}`), file);
    updates.avatarUrl = await getDownloadURL(snap.ref);
  }
  await updateDoc(doc(db, "users", state.user.uid), updates);
  state.profile = { ...state.profile, ...updates };
  $("meAvatar").src = avatarOf(state.profile); $("meName").innerHTML = avatarSvg(state.profile) + crownSvg(state.profile) + esc(state.profile.nickname);
  $("meName").style.color = colorOf(state.profile);
  toast("প্রোফাইল সংরক্ষণ হয়েছে।");
});

/* ---------- Change password (re-authenticate, then update) ---------- */
$("passwordForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const cur = $("pwCurrent").value, nw = $("pwNew").value, nw2 = $("pwNew2").value;
  $("pwMsg").hidden = true;
  try {
    if (nw !== nw2) throw { code: "password-mismatch" };
    if (nw.length < 6) throw { code: "auth/weak-password" };
    const cred = EmailAuthProvider.credential(state.profile.email, cur);
    await reauthenticateWithCredential(state.user, cred);
    await updatePassword(state.user, nw);
    $("pwCurrent").value = $("pwNew").value = $("pwNew2").value = "";
    toast("পাসওয়ার্ড বদলে গেছে।");
  } catch (err) {
    $("pwMsg").textContent = friendlyAuthError(err); $("pwMsg").hidden = false;
  }
});

/* ============================================================
   ROOMS
   ============================================================ */
async function seedBuiltinRooms() {
  for (const r of BUILTIN_ROOMS) {
    const refDoc = doc(db, "rooms", r.id);
    const snap = await getDoc(refDoc);
    if (!snap.exists()) {
      await setDoc(refDoc, { ...r, ownerId: "system", createdAt: serverTimestamp(), memberCount: 0 });
    }
  }
}

function subscribeRooms() {
  onSnapshot(query(collection(db, "rooms"), orderBy("createdAt")), (snap) => {
    state.rooms = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    renderRoomLists();
  }, (err) => {
    console.error("rooms listener:", err);
    toast("রুম লোড হয়নি: " + (err.code || err.message));
  });
}

function renderRoomLists() {
  const filter = ($("roomSearch").value || "").toLowerCase();
  // Guests see only public rooms — locked rooms stay hidden from them.
  const visible = state.rooms.filter(r => !(state.guest && r.locked));
  const list = visible.filter(r => !filter || r.name.toLowerCase().includes(filter) || (r.nameBn || "").includes(filter));
  $("roomList").innerHTML = list.map(r => `
    <li data-room="${r.id}" class="${r.id === state.currentRoomId ? "active" : ""}">
      ${r.locked ? "🔒" : "🏠"} ${esc(r.nameBn || r.name)}
      <span class="count">${r.memberCount || 0}</span>
    </li>`).join("");
  $("allRoomsList").innerHTML = visible.map(r => `
    <li data-room="${r.id}">${r.locked ? "🔒" : "🏠"} <b>${esc(r.nameBn || r.name)}</b>
      <span class="uinfo">${esc(r.category || "")} — ${esc(r.desc || "")}</span></li>`).join("");
  document.querySelectorAll("[data-room]").forEach(el => {
    el.addEventListener("click", () => tryJoinRoom(el.dataset.room));
  });
}

$("roomSearch").addEventListener("input", renderRoomLists);

async function tryJoinRoom(roomId) {
  const room = state.rooms.find(r => r.id === roomId);
  if (!room) return;
  if (room.locked) {
    // Guests cannot enter locked rooms at all (and never see them listed).
    if (state.guest || !state.user) return requireLogin();
    if (room.ownerId !== state.user.uid) {
      state.pendingLockedRoom = room;
      $("roomPwError").hidden = true; $("roomPwInput").value = "";
      openModal("roomPwModal");
      return;
    }
  }
  await joinRoom(roomId);
}
$("roomPwForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const room = state.pendingLockedRoom; if (!room) return;
  const hash = await sha256($("roomPwInput").value);
  if (hash === room.passwordHash) { closeModals(); await joinRoom(room.id); }
  else $("roomPwError").hidden = false;
});

/* ---------- v28: auto-prune old room messages ---------- */
/* Deletes room messages older than 24h, and keeps at most the latest
   65 messages per room. Best-effort and SILENT: the 65-count deletes
   can only succeed on the admin's client (Firestore rules cannot
   count), so a non-admin's denied deletes must fail silently. Never
   toasts, never throws, never breaks the app. DMs are untouched —
   rooms only. "[joined room]" / "[moved to room]" system lines are
   regular room messages and are pruned by the same rules. */
async function pruneRoom(roomId) {
  if (!state.user || state.guest || !roomId) return;
  try {
    const snap = await getDocs(query(collection(db, "messages"),
      where("roomId", "==", roomId), orderBy("createdAt"), limit(300)));
    const docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const toDelete = [];
    const kept = [];
    for (const m of docs) {
      // A just-sent message can have a pending serverTimestamp with no
      // readable value yet — never delete those; they resolve on the
      // next prune pass once the timestamp lands.
      let t = null;
      try {
        t = m.createdAt && m.createdAt.toDate
          ? m.createdAt.toDate().getTime()
          : (typeof m.createdAt === "number" ? m.createdAt : null);
      } catch (_) { t = null; }
      if (t !== null && t < cutoff) toDelete.push(m.id);
      else if (t !== null) kept.push(m.id);
    }
    // After the 24h deletes, keep at most the latest 65 (docs are in
    // ASC order, so the oldest beyond 65 are at the front of `kept`).
    if (kept.length > 65) toDelete.push(...kept.slice(0, kept.length - 65));
    if (!toDelete.length) return;
    // Individual deletes, not one writeBatch: a single denied write
    // would fail the whole batch, and count-deletes are denied for
    // non-admins by design.
    await Promise.allSettled(toDelete.map(id => deleteDoc(doc(db, "messages", id))));
  } catch (_) { /* prune is best-effort — never break the app */ }
}

async function joinRoom(roomId, initial = false) {
  // Rooms load asynchronously; if the list hasn't arrived yet, wait
  // briefly for it instead of silently doing nothing. A join that
  // returns early leaves currentRoom null, attaches no message
  // listener, and every send fails silently.
  for (let i = 0; i < 20 && !state.rooms.find(r => r.id === roomId); i++) {
    await new Promise(r => setTimeout(r, 250));
  }
  const room = state.rooms.find(r => r.id === roomId);
  if (!room) return;
  // Clear the log now so messages from the previous room never show
  // in the new room while its snapshot loads.
  $("chatLog").innerHTML = "";
  // v21: forget the old room's message ids so the new room's first
  // render counts as "initial" (whole-log fade, no per-row pop).
  state.renderedMsgIds.clear();
  // On phones, close the drawers so the chat itself is visible.
  if (window.innerWidth <= 900) { hidePanel(); $("sidebar").classList.remove("open"); }
  const prevId = state.lastRoomId;
  state.currentRoomId = roomId;
  state.currentRoom = room;
  // v27: no room header row any more (AVACS has none) — the room is
  // named by the "[moved to room ...]" system lines and the rooms panel.
  renderRoomLists();

  // Classic AVACS system line when moving rooms (not on first join).
  // Guests never write: there is no user to attribute the line to.
  if (!initial && prevId && prevId !== roomId && state.user) {
    await addDoc(collection(db, "messages"), {
      roomId, type: "system", senderId: state.user.uid, roomPublic: !room.locked,
      text: `${state.profile.nickname} [moved to room '${room.nameBn || room.name}']`,
      createdAt: serverTimestamp()
    });
  }
  state.lastRoomId = roomId;
  updateTopStrip(); // v30: the green strip shows this room's description (unless an announcement overrides it).

  if (state.unsubMessages) state.unsubMessages();
  // v28: the log shows only the LATEST 65 messages — desc + limit(65)
  // then reverse client-side so display stays oldest-first, newest
  // last. (Asc + limit(65) would return the OLDEST 65 instead.)
  const q = query(collection(db, "messages"), where("roomId", "==", roomId), orderBy("createdAt", "desc"), limit(65));
  state.unsubMessages = onSnapshot(q, (snap) => {
    renderChatLog(snap.docs.map(d => ({ id: d.id, ...d.data() })).reverse());
  }, (err) => {
    console.error("messages listener:", err);
    toast("চ্যাট লোড হয়নি: " + (err.code || err.message));
  });
  subscribeTyping(roomId);
  // v28: auto-prune old messages, fire-and-forget — never blocks entry.
  pruneRoom(roomId);
}

function renderChatLog(messages) {
  const log = $("chatLog");
  /* v21 motion: the log is re-rendered wholesale on every snapshot, so a
     plain CSS animation on .line would replay the WHOLE log on every new
     message. Only rows whose id was never rendered before get .msg-new;
     the first render of a room gets the whole-log room-swap fade instead. */
  const isInitial = state.renderedMsgIds.size === 0;
  // v28: no date divider lines in the log — AVACS has none. (fmtDate
  // itself stays: it is still used for the profile "joined" line.)
  // v25: AVACS rows are "Name text" — no colon, no timestamp — and
  // ONLY the latest row gets the full-width rounded teal bar.
  const lastId = messages.length ? messages[messages.length - 1].id : null;
  // v29: the slogan banner is gone from the log entirely — it is the
  // entry-only strip above the toolbar (toggled with the auth overlay).
  log.innerHTML = messages.map(m => {
    const newCls = (!isInitial && !state.renderedMsgIds.has(m.id)) ? " msg-new" : "";
    const latestCls = m.id === lastId ? " latest" : "";
    if (m.type === "system") {
      const sender = state.usersById[m.senderId];
      // System text is "{nick} [moved to room 'X']" / "{nick} [joined room]":
      // the name keeps its colour, the bracket part is black (video).
      const cut = (m.text || "").indexOf(" [");
      const namePart = cut > 0 ? m.text.slice(0, cut) : (m.text || "");
      const restPart = cut > 0 ? m.text.slice(cut + 1) : "";
      return `<div class="line sys${newCls}${latestCls}">${avatarSvg(sender)}${crownSvg(sender)}<b style="color:${colorOf(sender)}">${esc(namePart)}</b>${restPart ? ` <span class="sys-rest">${esc(restPart)}</span>` : ""}</div>`;
    }
    const sender = state.usersById[m.senderId] || { nickname: "?", color: "#333" };
    const body = m.imageUrl
      ? `<img class="chat-img" src="${esc(m.imageUrl)}" alt="ছবি">`
      : renderSmileys(m.text);
    return `<div class="line${newCls}${latestCls}">${avatarSvg(sender)}${crownSvg(sender)}<span class="sender" data-uid="${m.senderId}" style="color:${colorOf(sender)}">${esc(sender.nickname)}</span> ${body}</div>`;
  }).join("");
  state.renderedMsgIds = new Set(messages.map(m => m.id));
  if (isInitial) {
    log.classList.remove("room-swap"); void log.offsetWidth; log.classList.add("room-swap");
  }
  log.querySelectorAll(".sender").forEach(el => el.addEventListener("click", () => openProfile(el.dataset.uid)));
  log.scrollTop = log.scrollHeight;
}

/* ---------- Sending messages ---------- */
async function sendMessage() {
  if (!state.user || state.guest) return requireLogin();
  const text = $("msgInput").value.trim();
  if (!text) return;
  if (!state.currentRoom) { toast("রুম লোড হচ্ছে, একটু পরে আবার চেষ্টা করো।"); return; }
  if (state.profile.suspendedUntil && state.profile.suspendedUntil.toDate() > new Date()) {
    return toast("তোমার অ্যাকাউন্ট সাময়িক সাসপেন্ড করা হয়েছে।");
  }
  // Simple anti-spam: block identical message sent twice in a row quickly.
  if (sendMessage._last === text && Date.now() - sendMessage._lastAt < 5000) return toast("একই মেসেজ বারবার পাঠিও না।");
  sendMessage._last = text; sendMessage._lastAt = Date.now();
  $("msgInput").value = "";
  try {
    await addDoc(collection(db, "messages"), {
      roomId: state.currentRoomId, type: "text", senderId: state.user.uid,
      roomPublic: !state.currentRoom.locked,
      text, createdAt: serverTimestamp()
    });
    closeModals(); // v25: the "Message to chat" popup closes after sending
  } catch (err) {
    $("msgInput").value = text; // put the text back so it isn't lost
    toast("মেসেজ পাঠানো যায়নি: " + (err.code || err.message));
    return;
  }
  try {
    await updateDoc(doc(db, "users", state.user.uid), {
      messageCount: increment(1), weekCount: increment(1), monthCount: increment(1)
    });
  } catch (_) { /* message counts are best-effort */ }
  stopTyping();
  // v28: prune old messages after a successful send, fire-and-forget.
  pruneRoom(state.currentRoomId);
}
$("sendBtn").addEventListener("click", sendMessage);
$("msgInput").addEventListener("keydown", (e) => { if (e.key === "Enter") sendMessage(); });

/* Typing indicator — re-subscribed per room inside joinRoom. */
let unsubTyping = null;
function subscribeTyping(roomId) {
  if (unsubTyping) unsubTyping();
  unsubTyping = onSnapshot(query(collection(db, "typing"), where("roomId", "==", roomId)), (snap) => {
    // Only very recent typing (last 10s): stale typing docs (left behind
    // when a tab closed mid-typing) used to show ghost names forever.
    const others = snap.docs.map(d => d.data()).filter(t => {
      if (t.uid === state.user?.uid) return false;
      const at = tsToDate(t.updatedAt);
      return at && Date.now() - at.getTime() < 10_000;
    });
    $("typingBar").hidden = others.length === 0;
    $("typingBar").textContent = others.length ? others.map(t => t.nickname).join(", ") + " লিখছে..." : "";
  });
}
$("msgInput").addEventListener("focus", () => { if (state.guest || !state.user) openAuthOverlay(); });
$("msgInput").addEventListener("input", () => {
  if (!state.user) return;
  if (!state.currentRoom) return;
  setDoc(doc(db, "typing", `${state.currentRoomId}_${state.user.uid}`), {
    roomId: state.currentRoomId, uid: state.user.uid,
    nickname: state.profile.nickname, updatedAt: serverTimestamp()
  }).catch(() => {});
  clearTimeout(state.typingTimeout);
  state.typingTimeout = setTimeout(stopTyping, 3000);
});
async function stopTyping() {
  if (!state.user || !state.currentRoomId) return;
  deleteDoc(doc(db, "typing", `${state.currentRoomId}_${state.user.uid}`)).catch(() => {});
}
/* ---------- v25: AVACS composer — pencil FAB + "Message to chat" popup ----------
   The FAB opens the black composer popup; Send (sendMessage) closes
   it after posting. "Add smiley" swaps to the picker modal (one
   modal at a time, via openModal); Insert returns to the composer. */
function openMsgComposer() {
  if (requireLogin()) return;
  openModal("msgModal");
  $("msgInput").focus();
}
$("composeFab").addEventListener("click", openMsgComposer);
$("addSmileyBtn").addEventListener("click", () => { openModal("smileyModal"); });

/* ---------- v25: "Choose smiley" picker ---------- */
let selectedSmiley = null;
function renderSmileyGrid() {
  $("smileyGrid").innerHTML = (window.SMILEYS || []).map(s =>
    `<button type="button" class="smiley-cell" data-code="${esc(s.code)}" title="${esc(s.code)}" aria-label="${esc(s.name)}">${s.svg}</button>`).join("");
}
renderSmileyGrid();
$("smileyGrid").addEventListener("click", (e) => {
  const cell = e.target.closest(".smiley-cell");
  if (!cell) return;
  document.querySelectorAll(".smiley-cell").forEach(c => c.classList.toggle("selected", c === cell));
  selectedSmiley = cell.dataset.code;
  // Small tooltip with the code, floating under the tapped smiley (video).
  const tip = $("smileyTip");
  tip.textContent = selectedSmiley;
  tip.hidden = false;
  const grid = $("smileyGrid");
  tip.style.left = Math.min(Math.max(cell.offsetLeft, 4), grid.offsetWidth - 70) + "px";
  tip.style.top = (cell.offsetTop + cell.offsetHeight + 4) + "px";
});
$("smileyInsertBtn").addEventListener("click", () => {
  if (!selectedSmiley) { toast("একটা স্মাইলি বেছে নাও।"); return; }
  $("msgInput").value += selectedSmiley; // codes go in as text, e.g. ":1867:"
  closeModals();
  openModal("msgModal");
  $("msgInput").focus();
});
$("smileyCloseAllBtn").addEventListener("click", () => { selectedSmiley = null; closeModals(); });

/* ---------- v25: tap-to-open field dialogs (AVACS login) ----------
   Tapping "Your nick" / "Password" in the Registration popup opens a
   black dialog ("Enter your nick or ID" / "Enter password") with a
   white orange-bordered input; OK writes the value back into the
   popup field. The fields are readonly so the phone keyboard never
   opens directly on them. */
/* v33: the field dialog is now generic — besides writing into a
   target input (login fields), it takes an onOk callback and custom
   button labels (e.g. "Find"/"Close" for the user-ID lookup,
   "Apply"/"Cancel" for the search fields). The callback owns what
   happens next (it closes the dialog itself or opens the next
   modal); the plain target case still closes it here. The dialog
   stacks over the modal that opened it (search form / Search by). */
let fieldDialogTarget = null;
let fieldDialogCb = null;
function openFieldDialog({ title, type, target, value, okLabel, cancelLabel, onOk, maxLength }) {
  fieldDialogTarget = target || null;
  fieldDialogCb = onOk || null;
  $("fieldDialogTitle").textContent = title;
  const input = $("fieldDialogInput");
  input.type = type || "text";
  // v38: the input is shared by every dialog — a maxLength set by one
  // editor (nick: 20) must not leak into the next (password: 100).
  input.maxLength = maxLength || 1000;
  input.value = value !== undefined ? value : (target ? target.value : "");
  $("fieldDialogOk").textContent = okLabel || "OK";
  $("fieldDialogCancel").textContent = cancelLabel || "Cancel";
  openModal("fieldDialog", { stack: true });
  input.focus();
  input.select();
}
$("connectNickname").addEventListener("click", () => openFieldDialog({ title: "Enter your nick or ID", type: "text", target: $("connectNickname") }));
$("connectPassword").addEventListener("click", () => openFieldDialog({ title: "Enter password", type: "text", target: $("connectPassword") }));
$("fieldDialogOk").addEventListener("click", () => {
  const v = $("fieldDialogInput").value;
  const cb = fieldDialogCb, target = fieldDialogTarget;
  fieldDialogCb = null; fieldDialogTarget = null;
  $("fieldDialogOk").textContent = "OK"; $("fieldDialogCancel").textContent = "Cancel";
  if (cb) { cb(v); return; } // callback manages the next step (close / next modal)
  if (target) target.value = v;
  closeTopModal();
});
$("fieldDialogCancel").addEventListener("click", () => {
  fieldDialogCb = null; fieldDialogTarget = null;
  $("fieldDialogOk").textContent = "OK"; $("fieldDialogCancel").textContent = "Cancel";
  closeTopModal();
});
$("fieldDialogInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("fieldDialogOk").click(); });

/* ---------- Create room ---------- */
$("createRoomBtn").addEventListener("click", () => { if (requireLogin()) return; openModal("roomModal"); });
$("newRoomLocked").addEventListener("change", (e) => { $("newRoomPwWrap").hidden = !e.target.checked; });
$("createRoomForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (requireLogin()) return;
  const name = $("newRoomName").value.trim();
  const locked = $("newRoomLocked").checked;
  const room = {
    name, nameBn: name,
    category: $("newRoomCategory").value, desc: $("newRoomDesc").value.trim(),
    locked, builtin: false, ownerId: state.user.uid,
    passwordHash: locked ? await sha256($("newRoomPw").value) : null,
    createdAt: serverTimestamp(), memberCount: 0
  };
  const refDoc = await addDoc(collection(db, "rooms"), room);
  closeModals(); toast("রুম তৈরি হয়েছে!");
  await joinRoom(refDoc.id);
});

/* ---------- Room members ---------- */
function renderMembers() {
  const online = Object.values(state.usersById).filter(u => isOnline(u));
  $("membersList").innerHTML = online.map(u => `
    <li data-uid="${u.uid}"><img src="${avatarOf(u)}">${avatarSvg(u)}${crownSvg(u)}<span class="uname" style="color:${colorOf(u)}">${esc(u.nickname)}</span>
    <span class="uinfo">${esc(u.brId)} • ${esc(u.country || "")}</span></li>`).join("") || "<li>কেউ অনলাইন নেই।</li>";
  $("membersList").querySelectorAll("li[data-uid]").forEach(el => el.addEventListener("click", () => { closeModals(); openProfile(el.dataset.uid); }));
}
// v27: the "সদস্য" button lived in the removed room header — its modal
// (membersModal + renderMembers above) is kept for reuse, and room
// members are already listed in the Community panel.

/* ============================================================
   USERS, PROFILES, FRIENDS
   ============================================================ */
function subscribeUsers() {
  onSnapshot(query(collection(db, "users"), orderBy("nickname")), (snap) => {
    state.usersById = {};
    snap.docs.forEach(d => {
      const data = d.data();
      if (!data.nickname) return; // skip placeholder / seed docs
      state.usersById[d.id] = { uid: d.id, ...data };
    });
    renderUserLists();
    // Live ban enforcement: if an admin banned me while I am online,
    // sign out at once instead of waiting for the next login.
    const me = state.user && state.usersById[state.user.uid];
    if (me && me.banned && state.profile && !state.profile.banned) {
      state.profile = me;
      toast("এই অ্যাকাউন্টটি ব্যান করা হয়েছে।");
      signOut(auth).catch(() => {});
    }
  }, (err) => {
    console.error("users listener:", err);
    toast("ইউজার তালিকা লোড হয়নি: " + (err.code || err.message));
  });
}

function userRow(u) {
  return `<li data-uid="${u.uid}">
    <span class="dot ${u.online ? "" : "off"}"></span>
    <img src="${avatarOf(u)}" alt="">
    <span><span class="uname" style="color:${colorOf(u)}">${avatarSvg(u)}${crownSvg(u)}${esc(u.nickname)}</span>
    <span class="uinfo">${esc(u.brId)} • ${esc(u.country || "")} • ${esc(u.status || "")}</span></span>
  </li>`;
}

function renderUserLists() {
  const all = Object.values(state.usersById);
  const online = all.filter(u => isOnline(u) && u.uid !== state.user?.uid);
  $("onlineCount").textContent = online.length;
  $("onlineList").innerHTML = online.map(userRow).join("") || "<li>কেউ অনলাইন নেই।</li>";
  $("allUsersList").innerHTML = all.filter(u => u.uid !== state.user?.uid).map(userRow).join("");
  // Live online male/female counts in the big header-bar badges (totals,
  // including yourself — like the reference's blue/pink pills). Gender
  // "" or "other" is counted in neither.
  const onlineAll = all.filter(u => isOnline(u));
  $("maleCount").textContent = onlineAll.filter(u => u.gender === "male").length;
  $("femaleCount").textContent = onlineAll.filter(u => u.gender === "female").length;
  bindUserRows($("onlineList")); bindUserRows($("allUsersList"));
  renderFriendList();
}
function bindUserRows(root) {
  root.querySelectorAll("li[data-uid]").forEach(el => el.addEventListener("click", () => openProfile(el.dataset.uid)));
}

function openProfile(uid) {
  const u = state.usersById[uid]; if (!u) return;
  $("pmAvatar").src = avatarOf(u);
  $("pmName").innerHTML = avatarSvg(u) + crownSvg(u) + esc(u.nickname); $("pmName").style.color = colorOf(u);
  $("pmBrId").textContent = u.brId + roleSuffix(u);
  $("pmBio").textContent = u.bio || "";
  $("pmMeta").textContent = profileMetaLine(u, "অন্যান্য");
  $("pmDmBtn").onclick = () => { if (requireLogin()) return; closeModals(); openDm(u); };
  $("pmFriendBtn").onclick = () => { if (requireLogin()) return; sendFriendRequest(u); };
  $("pmReportBtn").onclick = () => { if (requireLogin()) return; reportUser(u); };
  openModal("profileModal");
}

async function sendFriendRequest(u) {
  if (u.uid === state.user.uid) return toast("নিজেকে অনুরোধ পাঠানো যায় না।");
  const existing = await getDocs(query(collection(db, "friendRequests"),
    where("fromId", "==", state.user.uid), where("toId", "==", u.uid)));
  if (!existing.empty) return toast("অনুরোধ আগেই পাঠানো হয়েছে।");
  await addDoc(collection(db, "friendRequests"), {
    fromId: state.user.uid, toId: u.uid, status: "pending", createdAt: serverTimestamp()
  });
  toast("বন্ধুত্বের অনুরোধ পাঠানো হয়েছে।");
}

function subscribeFriendRequests() {
  onSnapshot(query(collection(db, "friendRequests"), where("toId", "==", state.user.uid), where("status", "==", "pending")), (snap) => {
    $("friendReqList").innerHTML = snap.docs.map(d => {
      const req = { id: d.id, ...d.data() };
      const from = state.usersById[req.fromId] || { nickname: "?", brId: "" };
      return `<li><img src="${avatarOf(from)}"><span class="uname">${esc(from.nickname)}</span>
        <button class="mini-btn" data-accept="${req.id}">গ্রহণ</button>
        <button class="mini-btn" data-decline="${req.id}">বাতিল</button></li>`;
    }).join("") || "<li>কোনো অনুরোধ নেই।</li>";
    $("friendReqList").querySelectorAll("[data-accept]").forEach(b => b.addEventListener("click", () => respondFriendRequest(b.dataset.accept, true)));
    $("friendReqList").querySelectorAll("[data-decline]").forEach(b => b.addEventListener("click", () => respondFriendRequest(b.dataset.decline, false)));
  });
  onSnapshot(query(collection(db, "friends"), where("members", "array-contains", state.user.uid)), () => renderFriendList());
}
async function respondFriendRequest(reqId, accept) {
  const reqSnap = await getDoc(doc(db, "friendRequests", reqId));
  if (!reqSnap.exists()) return;
  const req = reqSnap.data();
  await updateDoc(doc(db, "friendRequests", reqId), { status: accept ? "accepted" : "declined" });
  if (accept) {
    await addDoc(collection(db, "friends"), { members: [req.fromId, req.toId], createdAt: serverTimestamp() });
    toast("নতুন বন্ধু হয়েছে! 🎉");
  }
}
async function renderFriendList() {
  if (!state.user) return;
  const snap = await getDocs(query(collection(db, "friends"), where("members", "array-contains", state.user.uid)));
  const friendIds = snap.docs.flatMap(d => d.data().members).filter(id => id !== state.user.uid);
  $("friendList").innerHTML = friendIds.map(id => state.usersById[id]).filter(Boolean).map(userRow).join("") || "<li>এখনো বন্ধু নেই।</li>";
  bindUserRows($("friendList"));
}

async function reportUser(u) {
  const reason = prompt("কেন রিপোর্ট করছো? (যেমন: গালাগালি / স্প্যাম / হয়রানি)");
  if (!reason) return;
  await addDoc(collection(db, "reports"), {
    reporterId: state.user.uid, targetId: u.uid, reason,
    status: "open", createdAt: serverTimestamp()
  });
  closeModals(); toast("রিপোর্ট পাঠানো হয়েছে। অ্যাডমিন দেখবে।");
}

/* ============================================================
   v33 — AVACS SEARCH (measured from Riad's video 5, ~36s):
   Search button (2nd tap) → "Search by" popup (By nick data /
   By user ID — ONLY these two, no operator, no GPS per Riad)
   → Search form (Nick / Gender / Age / Country/region / City /
   Photo / Status) → Search results (nick | age | count, Next /
   Info, 20 per page) → profile popup (menu mapped only to what
   our app has). The old simple nick/ID panel is gone.
   ============================================================ */
function parseAge(v) {
  if (v === "" || v == null) return null;
  const n = parseInt(v, 10);
  if (isNaN(n)) return null;
  return Math.min(120, Math.max(1, n));
}
/* A "photo" in AVACS is a photo the user uploaded themself. Our
   users get a generated DiceBear avatar at setup — that is NOT a
   photo; a real photo would be a Storage upload (none exists yet,
   Storage is off). So "With photo" honestly returns nobody today,
   and "Without photo" returns everyone. */
function hasPhoto(u) { return !!(u.avatarUrl && !u.avatarUrl.includes("dicebear.com")); }

const searchState = {
  by: "nick",           // "nick" | "id" — the Search-by choice
  selField: "nick",     // selected row in the Search form
  filters: { nick: "", gender: "", ageFrom: null, ageTo: null, country: "", city: "", photo: "any", status: "any" },
  results: [], page: 0, selectedUid: null,
  profileUid: null, profileAction: "dm"
};
const SEARCH_PAGE_SIZE = 20;

function openSearchByModal() {
  document.querySelectorAll("#searchByModal .search-opt").forEach(b =>
    b.classList.toggle("selected", b.dataset.searchBy === searchState.by));
  openModal("searchByModal");
  markLive(document.querySelector('.tool-btn[data-view="search"]'));
  refreshModalLive();
}
document.querySelectorAll("#searchByModal .search-opt").forEach(b => b.addEventListener("click", () => {
  searchState.by = b.dataset.searchBy;
  document.querySelectorAll("#searchByModal .search-opt").forEach(x => x.classList.toggle("selected", x === b));
}));
$("searchByChooseBtn").addEventListener("click", () => {
  closeModals();
  if (searchState.by === "id") {
    openFieldDialog({ title: "Enter user ID", type: "text", okLabel: "Find", cancelLabel: "Close", onOk: (v) => {
      const n = parseInt(String(v).trim(), 10);
      const u = !isNaN(n) ? findUserById(n) : null;
      closeTopModal();
      if (!u) return toast("User not found");
      openSearchProfile(u);
    }});
  } else {
    renderSearchForm();
    openModal("searchFormModal");
  }
});
function findUserById(n) {
  return Object.values(state.usersById).find(u => u.userId === n || u.brId === String(n)) || null;
}

/* ---------- Search form ---------- */
const SEARCH_FIELDS = [
  { key: "nick", label: "Nick" },
  { key: "gender", label: "Gender" },
  { key: "age", label: "Age" },
  { key: "country", label: "Country/region" },
  { key: "city", label: "City" },
  { key: "photo", label: "Photo" },
  { key: "status", label: "Status" }
];
function searchFilterDisplay(field) {
  const f = searchState.filters;
  switch (field) {
    case "nick": return f.nick || "";
    case "gender": return f.gender === "male" ? "Male" : f.gender === "female" ? "Female" : f.gender === "other" ? "Other" : "Any";
    case "age": return (f.ageFrom == null && f.ageTo == null) ? "Any"
      : (f.ageFrom != null && f.ageTo != null) ? `${f.ageFrom}–${f.ageTo}`
      : f.ageFrom != null ? `${f.ageFrom}+` : `≤ ${f.ageTo}`;
    case "country": return f.country || "Any";
    case "city": return f.city || "Any";
    case "photo": return f.photo === "with" ? "With photo" : f.photo === "without" ? "Without photo" : "Does not matter";
    case "status": return f.status === "online" ? "Online" : f.status === "offline" ? "Offline" : "Any";
  }
  return "";
}
function renderSearchForm() {
  $("searchFormRows").innerHTML = SEARCH_FIELDS.map(f => `
    <button class="search-form-row ${searchState.selField === f.key ? "selected" : ""}" data-field="${f.key}">
      <span class="sf-label">${f.label}</span><span class="sf-value">${esc(searchFilterDisplay(f.key))}</span></button>`).join("");
  $("searchFormRows").querySelectorAll(".search-form-row").forEach(row => row.addEventListener("click", () => {
    searchState.selField = row.dataset.field;
    renderSearchForm();
    openSearchFieldDialog(row.dataset.field);
  }));
}
function openSearchFieldDialog(field) {
  const f = searchState.filters;
  if (field === "nick") openFieldDialog({ title: "Nick or its part", type: "text", value: f.nick, okLabel: "Apply", onOk: (v) => { f.nick = v.trim(); renderSearchForm(); closeTopModal(); } });
  else if (field === "country") openFieldDialog({ title: "Country/region or its part", type: "text", value: f.country, okLabel: "Apply", onOk: (v) => { f.country = v.trim(); renderSearchForm(); closeTopModal(); } });
  else if (field === "city") openFieldDialog({ title: "City or its part", type: "text", value: f.city, okLabel: "Apply", onOk: (v) => { f.city = v.trim(); renderSearchForm(); closeTopModal(); } });
  else if (field === "gender") openOptionDialog({ title: "Gender", options: [{ value: "", label: "Any" }, { value: "male", label: "Male" }, { value: "female", label: "Female" }, { value: "other", label: "Other" }], onPick: (v) => { f.gender = v; renderSearchForm(); closeTopModal(); } });
  else if (field === "photo") openOptionDialog({ title: "Photo", options: [{ value: "any", label: "Does not matter" }, { value: "with", label: "With photo" }, { value: "without", label: "Without photo" }], onPick: (v) => { f.photo = v; renderSearchForm(); closeTopModal(); } });
  else if (field === "status") openOptionDialog({ title: "Status", options: [{ value: "any", label: "Any" }, { value: "online", label: "Online" }, { value: "offline", label: "Offline" }], onPick: (v) => { f.status = v; renderSearchForm(); closeTopModal(); } });
  else if (field === "age") openAgeDialog();
}
$("searchFormChangeBtn").addEventListener("click", () => { closeModals(); openSearchByModal(); });
$("searchFormSearchBtn").addEventListener("click", () => { closeModals(); openSearchResults(); });

/* ---------- Generic option-list dialog (black card) ---------- */
let optionDialogCb = null;
function openOptionDialog({ title, options, onPick }) {
  optionDialogCb = onPick || null;
  $("optionDialogTitle").textContent = title;
  $("optionDialogList").innerHTML = options.map(o =>
    `<button data-value="${esc(o.value)}">${esc(o.label)}</button>`).join("");
  $("optionDialogList").querySelectorAll("button").forEach(b => b.addEventListener("click", () => {
    const cb = optionDialogCb; optionDialogCb = null;
    if (cb) cb(b.dataset.value);
  }));
  openModal("optionDialog", { stack: true });
}
$("optionDialogCancel").addEventListener("click", () => { optionDialogCb = null; closeTopModal(); });

/* ---------- Age-range dialog ---------- */
function openAgeDialog() {
  $("ageFromInput").value = searchState.filters.ageFrom ?? "";
  $("ageToInput").value = searchState.filters.ageTo ?? "";
  openModal("ageDialog", { stack: true });
}
$("ageDialogApply").addEventListener("click", () => {
  const from = parseAge($("ageFromInput").value), to = parseAge($("ageToInput").value);
  if (from != null && to != null && from > to) return toast("From বয়স To-এর চেয়ে বেশি হতে পারে না।");
  searchState.filters.ageFrom = from; searchState.filters.ageTo = to;
  renderSearchForm(); closeTopModal();
});
$("ageDialogAny").addEventListener("click", () => {
  searchState.filters.ageFrom = null; searchState.filters.ageTo = null;
  renderSearchForm(); closeTopModal();
});
$("ageDialogCancel").addEventListener("click", closeTopModal);

/* ---------- Run the filter (client-side over the users list) ---------- */
function runUserSearch() {
  const f = searchState.filters;
  const all = Object.values(state.usersById).filter(u => u.nickname);
  return all.filter(u => {
    if (f.nick && !u.nickname.toLowerCase().includes(f.nick.toLowerCase())) return false;
    if (f.gender && (u.gender || "") !== f.gender) return false;
    if (f.ageFrom != null && (u.age == null || u.age < f.ageFrom)) return false;
    if (f.ageTo != null && (u.age == null || u.age > f.ageTo)) return false;
    if (f.country && !(u.country || "").toLowerCase().includes(f.country.toLowerCase())) return false;
    if (f.city && !(u.city || "").toLowerCase().includes(f.city.toLowerCase())) return false;
    if (f.photo === "with" && !hasPhoto(u)) return false;
    if (f.photo === "without" && hasPhoto(u)) return false;
    if (f.status === "online" && !isOnline(u)) return false;
    if (f.status === "offline" && isOnline(u)) return false;
    return true;
  }).sort((a, b) => a.nickname.toLowerCase().localeCompare(b.nickname.toLowerCase()));
}

/* ---------- Search results ---------- */
function openSearchResults() {
  searchState.results = runUserSearch();
  searchState.page = 0; searchState.selectedUid = null;
  renderSearchResults();
  openModal("searchResultsModal");
}
function renderSearchResults() {
  const f = searchState.filters;
  $("srHeadNick").textContent = f.nick || "All";
  $("srHeadAge").textContent = (f.ageFrom == null && f.ageTo == null) ? "?" : searchFilterDisplay("age");
  $("srHeadCount").textContent = String(searchState.results.length);
  const start = searchState.page * SEARCH_PAGE_SIZE;
  const page = searchState.results.slice(start, start + SEARCH_PAGE_SIZE);
  $("searchResultsList").innerHTML = page.map(u => `
    <li data-uid="${u.uid}" class="${searchState.selectedUid === u.uid ? "selected" : ""}">
      <span class="sr-nick" style="color:${colorOf(u)}">${avatarSvg(u)}${crownSvg(u)}${esc(u.nickname)}</span>
      <span class="sr-age">${u.age != null ? esc(u.age) + " yr(s)" : "?"}</span>
      <span class="sr-city">${esc(u.city || "")}</span></li>`).join("")
    || "<li>কাউকে পাওয়া যায়নি।</li>";
  $("searchResultsList").querySelectorAll("li[data-uid]").forEach(el => el.addEventListener("click", () => {
    searchState.selectedUid = el.dataset.uid;
    renderSearchResults();
    // v34 — tap opens the profile popup directly (like AVACS); the
    // row stays selected, and "Info" still opens it the same way.
    const u = state.usersById[el.dataset.uid];
    if (u) openSearchProfile(u);
  }));
  const lastPage = Math.floor((searchState.results.length - 1) / SEARCH_PAGE_SIZE);
  $("searchResultsNextBtn").disabled = searchState.results.length === 0 || searchState.page >= lastPage;
}
$("searchResultsNextBtn").addEventListener("click", () => {
  const lastPage = Math.floor((searchState.results.length - 1) / SEARCH_PAGE_SIZE);
  if (searchState.page < lastPage) { searchState.page++; renderSearchResults(); }
});
$("searchResultsInfoBtn").addEventListener("click", () => {
  const u = searchState.selectedUid && state.usersById[searchState.selectedUid];
  if (!u) return toast("প্রথমে একজন ইউজার বেছে নাও।");
  openSearchProfile(u);
});

/* ---------- Search profile popup ----------
   AVACS menu mapped ONLY to what our app has — Private message,
   Private messages history, Information, Status, Add to Contacts
   book, the role row (admin-family only), No photo, Distance is
   unknown. OMITTED (no such systems): Photoalbums, Rating,
   Send ..., Transfer from purse, Make gift, Invite to 'd/9',
   Add/remove ignore. "Choose" runs the selected action. */
const SEARCH_PROFILE_ACTIONS = [
  { id: "dm", label: "Private message" },
  { id: "history", label: "Private messages history" },
  { id: "info", label: "Information" },
  { id: "friend", label: "Add to Contacts book" }
];
function openSearchProfile(u) {
  searchState.profileUid = u.uid;
  searchState.profileAction = "dm";
  const sym = u.gender === "male" ? "♂ " : u.gender === "female" ? "♀ " : "";
  const country = u.country ? ": " + String(u.country).toUpperCase() : "";
  $("searchProfileTitle").innerHTML = `${sym}${avatarSvg(u)}${crownSvg(u)}${esc(u.nickname)}${esc(country)}`;
  renderSearchProfileMenu(u);
  openModal("searchProfileModal", { stack: true });
}
function renderSearchProfileMenu(p) {
  const labels = [
    "No photo",
    `Status - ${isOnline(p) ? "online" : "offline"}`,
    ...(hasCrown(p) ? [`${esc(p.nickname)} - ${roleLabel(p.role)}`] : []),
    "Distance is unknown"
  ];
  $("searchProfileMenu").innerHTML =
    SEARCH_PROFILE_ACTIONS.map(a => `
      <li class="action ${searchState.profileAction === a.id ? "selected" : ""}" data-action="${a.id}">${a.label}</li>`).join("")
    + labels.map(l => `<li class="label">${l}</li>`).join("");
  $("searchProfileMenu").querySelectorAll("li.action").forEach(el => el.addEventListener("click", () => {
    searchState.profileAction = el.dataset.action;
    renderSearchProfileMenu(p);
  }));
}
$("searchProfileChooseBtn").addEventListener("click", () => {
  const u = state.usersById[searchState.profileUid];
  if (!u) return closeModals();
  runSearchProfileAction(searchState.profileAction, u);
});
function runSearchProfileAction(action, u) {
  if (action === "dm" || action === "history") {
    closeModals();
    if (requireLogin()) return;
    openDm(u);
  } else if (action === "info") {
    openProfile(u); // openModal (non-stack) closes the search modals
  } else if (action === "friend") {
    closeModals();
    if (requireLogin()) return;
    sendFriendRequest(u);
  }
}

/* ============================================================
   PRIVATE 1:1 CHAT
   ============================================================ */
function dmChatId(a, b) { return [a, b].sort().join("__"); }

async function openDm(peer) {
  state.dmPeer = peer;
  $("dmTitle").innerHTML = `💬 ${avatarSvg(peer)}${crownSvg(peer)}${esc(peer.nickname)} (${esc(peer.brId)})`;
  openModal("dmModal");
  const chatId = dmChatId(state.user.uid, peer.uid);
  await setDoc(doc(db, "privateChats", chatId), {
    members: [state.user.uid, peer.uid], updatedAt: serverTimestamp()
  }, { merge: true });
  if (state.unsubDmLog) state.unsubDmLog();
  const q = query(collection(db, "privateChats", chatId, "messages"), orderBy("createdAt"), limit(200));
  state.unsubDmLog = onSnapshot(q, (snap) => {
    $("dmLog").innerHTML = snap.docs.map(d => {
      const m = d.data();
      const mine = m.senderId === state.user.uid;
      return `<div class="bubble ${mine ? "mine" : ""}">${renderSmileys(m.text)}<span class="time">${fmtTime(m.createdAt)}${mine ? (m.read ? " ✓✓" : " ✓") : ""}</span></div>`;
    }).join("");
    $("dmLog").scrollTop = $("dmLog").scrollHeight;
    // Mark peer messages as read.
    snap.docs.forEach(d => {
      const m = d.data();
      if (m.senderId !== state.user.uid && !m.read) {
        updateDoc(doc(db, "privateChats", chatId, "messages", d.id), { read: true }).catch(() => {});
      }
    });
    updateMsgBadge();
  }, (err) => {
    // A denied read must be visible, not a silently empty modal.
    console.error("dm listener:", err);
    toast("প্রাইভেট মেসেজ লোড হয়নি: " + (err.code || err.message));
  });
}
async function sendDm() {
  const text = $("dmInput").value.trim();
  if (!text || !state.dmPeer) return;
  const chatId = dmChatId(state.user.uid, state.dmPeer.uid);
  $("dmInput").value = "";
  await addDoc(collection(db, "privateChats", chatId, "messages"), {
    senderId: state.user.uid, text, read: false, createdAt: serverTimestamp()
  });
  await updateDoc(doc(db, "privateChats", chatId), { updatedAt: serverTimestamp(), lastMessage: text });
}
$("dmSendBtn").addEventListener("click", sendDm);
$("dmInput").addEventListener("keydown", (e) => { if (e.key === "Enter") sendDm(); });

async function renderDmList() {
  // NOTE (v15 root-cause fix): the old query used
  // orderBy("updatedAt", "desc") on privateChats, which needs a
  // composite index (members + updatedAt) that the live project does
  // NOT have — the query failed FAILED_PRECONDITION and, with no error
  // handling, the inbox silently stayed empty (verified by a direct
  // REST runQuery: orderBy version = 400 "requires an index", the
  // plain array-contains version works). So: fetch without orderBy
  // (single-field indexes are automatic) and sort newest-first here.
  try {
    const snap = await getDocs(query(collection(db, "privateChats"),
      where("members", "array-contains", state.user.uid), limit(100)));
    const chats = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const tsMs = (ts) => { const d = ts && tsToDate(ts); return d ? d.getTime() : 0; };
    chats.sort((a, b) => tsMs(b.updatedAt) - tsMs(a.updatedAt));
    const rows = [];
    for (const c of chats.slice(0, 20)) {
      const peerId = (c.members || []).find(id => id !== state.user.uid);
      const peer = peerId && state.usersById[peerId];
      if (!peer) continue;
      // Unread count for this conversation (messages from the peer
      // that are still unread).
      let unread = 0;
      try {
        const ms = await getDocs(query(collection(db, "privateChats", c.id, "messages"), where("read", "==", false), limit(50)));
        unread = ms.docs.filter(m => m.data().senderId !== state.user.uid).length;
      } catch (e) { /* unread count is best-effort; the row still shows */ }
      rows.push(`<li data-uid="${peer.uid}"><img src="${avatarOf(peer)}"><span><span class="uname" style="color:${colorOf(peer)}">${avatarSvg(peer)}${crownSvg(peer)}${esc(peer.nickname)}</span>
        <span class="uinfo">${esc(c.lastMessage || "")}</span></span>${unread ? `<i class="badge" style="margin-left:auto">${unread > 99 ? "99+" : unread}</i>` : ""}</li>`);
    }
    $("dmList").innerHTML = rows.join("") || "<li>এখনো কোনো প্রাইভেট চ্যাট নেই।</li>";
    // Only the DM opener here — NOT bindUserRows (that would also
    // attach the profile opener to the same rows and open two modals).
    $("dmList").querySelectorAll("li[data-uid]").forEach(el => el.addEventListener("click", () => openDm(state.usersById[el.dataset.uid])));
  } catch (e) {
    // A failed inbox load must be visible, not a silently empty list.
    console.error("dm list:", e);
    toast("ইনবক্স লোড হয়নি: " + (e.code || e.message));
  }
}

/* ---------- Own profile panel + unread DM badge ---------- */
function renderProfilePanel() {
  // Prefer the live users doc (it carries the real server timestamp);
  // state.profile right after registration still holds the
  // serverTimestamp sentinel, which has no date yet.
  const p = (state.user && state.usersById[state.user.uid]) || state.profile;
  if (!p) return;
  $("myAvatar").src = avatarOf(p);
  $("myName").innerHTML = avatarSvg(p) + crownSvg(p) + esc(p.nickname);
  $("myName").style.color = colorOf(p);
  $("myBrId").textContent = p.brId + roleSuffix(p);
  $("myBio").textContent = p.bio || "";
  $("myMeta").textContent = profileMetaLine(p);
  // v38: the account strip name (top of the panel) shows the same
  // avatar + crown as the card, and the AVACS profile table below
  // the card is re-rendered from the same live doc.
  $("meName").innerHTML = avatarSvg(p) + crownSvg(p) + esc(p.nickname);
  $("meName").style.color = colorOf(p);
  renderProfileTable();
  // If the join date is still missing (fresh registration), reload the
  // profile once from Firestore so the card shows the real date
  // instead of a blank — and never "Invalid Date".
  if (!fmtDate(p.createdAt) && state.user && !renderProfilePanel._refreshed) {
    renderProfilePanel._refreshed = true;
    getDoc(doc(db, "users", state.user.uid)).then(s => {
      if (s.exists()) { state.profile = { ...state.profile, ...s.data() }; renderProfilePanel(); }
    }).catch(() => {});
  }
  updateMsgBadge();
}
$("editProfileBtn").addEventListener("click", () => { showView("settings"); showPanel(); });
$("inboxBtn").addEventListener("click", () => { showView("messages"); showPanel(); });

/* ============================================================
   v38 — AVACS own-profile table + editors (Riad's video 6).
   The Profile panel gains the AVACS two-column table (Nick,
   Password, Gender, Avatar, Nick color, Personal, City,
   Country/region, E-mail, User ID) with one editor per row. NO
   Photo row (no upload — the Avatar picker replaces it;
   Storage/Blaze declined), NO Photoalbums / Record type / Friends
   count / Family status / Brothers-Sisters rows (Riad: skip).
   Each editor saves on Apply — there is no bottom "Change" pill.
   Frame-by-frame checks against video 6 (143 frames): the avatar
   picker is a vertical LIST (not a grid), the colour picker has
   THREE VERTICAL sliders + a tall preview column, the country
   picker is two steps ("Choose first letter" group list, then the
   country list with Choose + Next), values in the table are
   centred, and the info popups carry the grey-circle X.
   NOTE on e-mail: the users doc is publicly readable, so a real
   e-mail added here is stored there (the app never shows it to
   other users — only your own table shows your own e-mail).
   ============================================================ */
function myDoc() { return (state.user && state.usersById[state.user.uid]) || state.profile; }
/* Merge profile updates into the local caches AND the live doc, so
   the table + account strip update at once (the users subscription
   confirms them from the server a moment later). */
function mergeOwnProfile(updates) {
  if (state.profile) state.profile = { ...state.profile, ...updates };
  if (state.user && state.usersById[state.user.uid]) {
    state.usersById[state.user.uid] = { ...state.usersById[state.user.uid], ...updates };
  }
}
/* Save one profile edit: Firestore first, then the local caches +
   a panel re-render. Returns false (with a toast) on failure. */
async function saveProfileField(updates, okMsg) {
  try {
    await updateDoc(doc(db, "users", state.user.uid), updates);
  } catch (err) {
    toast("সংরক্ষণ হয়নি: " + friendlyAuthError(err));
    return false;
  }
  mergeOwnProfile(updates);
  renderProfilePanel();
  if (okMsg) toast(okMsg);
  return true;
}

/* ---------- Generic info popup (AVACS "ℹ️ ..." style) ----------
   One modal for the password-changed confirmation, the User ID
   info, the "Apply new nick color" step and the "Nick already
   exists" popup. Title / text / primary button are set by JS. */
let infoModalPrimaryCb = null;
function openInfoModal({ title, text, primaryLabel, onPrimary, closeLabel }) {
  $("infoModalTitle").textContent = title || "ℹ️ Information";
  $("infoModalText").textContent = text || "";
  const primary = $("infoModalPrimary");
  if (primaryLabel) {
    primary.hidden = false;
    primary.textContent = primaryLabel;
    infoModalPrimaryCb = onPrimary || null;
  } else {
    primary.hidden = true;
    infoModalPrimaryCb = null;
  }
  $("infoModalClose").textContent = closeLabel || "Close";
  openModal("infoModal", { stack: true });
}
$("infoModalPrimary").addEventListener("click", () => {
  const cb = infoModalPrimaryCb;
  infoModalPrimaryCb = null;
  closeTopModal();
  if (cb) cb();
});
$("infoModalClose").addEventListener("click", () => { infoModalPrimaryCb = null; closeTopModal(); });

/* ---------- Profile table ---------- */
function genderLabel(g) {
  return g === "male" ? "Male" : g === "female" ? "Female" : g === "other" ? "Other" : "যোগ করো";
}
function renderProfileTable() {
  const el = $("profileTable");
  if (!el || !state.user) return;
  const p = myDoc();
  if (!p) return;
  const personalSummary = [p.firstName, p.lastName].filter(Boolean).join(" ") || (p.bio ? p.bio : "");
  const rows = [
    { field: "nick", label: "Nick", value: p.nickname || "" },
    { field: "password", label: "Password", value: "********" },
    { field: "gender", label: "Gender", value: genderLabel(p.gender) },
    { field: "avatar", label: "Avatar", value: avatarName(p) || "None" },
    { field: "nickcolor", label: "Nick color", value: p.nickColor
      ? `<span class="pt-color-dot" style="background:${esc(p.nickColor)}"></span><span>${esc(p.nickColor)}</span>` : "Default", html: true },
    { field: "personal", label: "Personal", value: personalSummary || "যোগ করো" },
    { field: "city", label: "City", value: p.city || "যোগ করো" },
    { field: "country", label: "Country/region", value: p.country || "যোগ করো" },
    { field: "email", label: "E-mail", value: isRealEmail(p.email) ? p.email : "যোগ করো" },
    { field: "userid", label: "User ID", value: String(p.brId ?? p.userId ?? "") }
  ];
  el.innerHTML = rows.map(r => `
    <button type="button" class="profile-row" data-field="${r.field}">
      <span class="sf-label">${r.label}</span>
      <span class="sf-value">${r.html ? r.value : `<span>${esc(r.value)}</span>`}</span></button>`).join("");
}
$("profileTable").addEventListener("click", (e) => {
  const row = e.target.closest(".profile-row");
  if (!row || !state.user) return;
  openProfileEditor(row.dataset.field);
});
$("profileTableClose").addEventListener("click", hidePanel);
function openProfileEditor(field) {
  if (!state.user || state.guest) return requireLogin();
  if (field === "nick") editNick();
  else if (field === "password") editPassword();
  else if (field === "gender") openGenderModal();
  else if (field === "avatar") openAvatarModal();
  else if (field === "nickcolor") openColorInfo();
  else if (field === "personal") openPersonalModal();
  else if (field === "city") editCity();
  else if (field === "country") openCountryModal();
  else if (field === "email") editEmail();
  else if (field === "userid") openInfoModal({ title: "ℹ️ Personal", text: "This is ID of your chat profile.", closeLabel: "Close" });
}

/* ---------- Nick change (AVACS) ----------
   The name is moved, not duplicated: create the new claim first
   (rules reject it if the name was just taken), update the profile,
   then release the old claim. A claim that already exists with MY
   uid means a previous attempt created it but died mid-move — the
   move resumes instead of failing. A taken name shows the AVACS
   "Nick already exists / Relogin" popup; Relogin signs out and
   prefills the login with that name. A case-only change (Riad →
   RIAD) needs no claim move at all. */
function editNick() {
  const me = myDoc();
  openFieldDialog({ title: "Nick", type: "text", value: me.nickname || "", maxLength: 20, okLabel: "Apply", cancelLabel: "Cancel", onOk: async (v) => {
    closeTopModal();
    const newNick = (v || "").trim();
    if (!newNick) { toast("নাম লেখো।"); return; }
    if (!validNickname(newNick)) { toast("নাম ৩-২০ অক্ষরের হতে হবে, @ বা / থাকা যাবে না।"); return; }
    await changeNickname(newNick);
  }});
}
async function changeNickname(newNick) {
  const me = myDoc();
  const oldNick = me.nickname || "";
  const uid = state.user.uid;
  if (newNick === oldNick) { toast("এটাই তোমার বর্তমান নাম।"); return; }
  const newKey = newNick.toLowerCase(), oldKey = oldNick.toLowerCase();
  try {
    if (newKey !== oldKey) {
      const snap = await getDoc(doc(db, "usernames", newKey));
      if (snap.exists() && snap.data().uid !== uid) return showNickTaken(newNick);
      if (!snap.exists()) {
        await setDoc(doc(db, "usernames", newKey), {
          uid, nickname: newNick, username: newKey,
          email: me.email || await internalEmailFor(oldNick),
          createdAt: serverTimestamp()
        });
      }
    }
    await updateDoc(doc(db, "users", uid), { nickname: newNick });
    if (newKey !== oldKey) await deleteDoc(doc(db, "usernames", oldKey)).catch(() => {});
    await updateProfile(auth.currentUser, { displayName: newNick }).catch(() => {});
    mergeOwnProfile({ nickname: newNick });
    renderProfilePanel();
    toast("নাম বদলে গেছে।");
  } catch (err) {
    // A race (someone took the name after the check) surfaces as a
    // refused claim create — re-check and show the AVACS popup then.
    try {
      const snap = await getDoc(doc(db, "usernames", newKey));
      if (snap.exists() && snap.data().uid !== uid) return showNickTaken(newNick);
    } catch (_) {}
    toast("নাম বদলানো যায়নি: " + friendlyAuthError(err));
  }
}
function showNickTaken(newNick) {
  openInfoModal({
    title: "❗ Nick already exists",
    text: `Nick ${newNick} already exists. If this nick is yours - you can relogin`,
    primaryLabel: "Relogin", closeLabel: "Cancel",
    onPrimary: () => reloginAs(newNick)
  });
}
async function reloginAs(nick) {
  setOnline(false);
  await signOut(auth).catch(() => {});
  $("connectNickname").value = nick;
  $("connectPassword").value = "";
  showAuthForm("connectForm");
  openAuthOverlay();
}

/* ---------- Password change (AVACS) ----------
   Two sequential field dialogs — "Enter CURRENT password" first,
   then "Enter NEW password" (both visible text, per v37) — then
   the AVACS confirmation, which shows the new password in plain
   text. Wrong current password → error toast, back to the start. */
function editPassword() {
  openFieldDialog({ title: "Enter CURRENT password", type: "text", maxLength: 100, okLabel: "Apply", cancelLabel: "Cancel", onOk: (cur) => {
    closeTopModal();
    if (!cur) { toast("বর্তমান পাসওয়ার্ড লেখো।"); return; }
    openFieldDialog({ title: "Enter NEW password", type: "text", maxLength: 100, okLabel: "Apply", cancelLabel: "Cancel", onOk: async (nw) => {
      closeTopModal();
      if (!nw || nw.length < 6) { toast("নতুন পাসওয়ার্ড কমপক্ষে ৬ অক্ষর হতে হবে।"); return; }
      try {
        const cred = EmailAuthProvider.credential(myDoc().email, cur);
        await reauthenticateWithCredential(state.user, cred);
        await updatePassword(state.user, nw);
        openInfoModal({ title: "ℹ️ Password changed", text: `Your password successfully changed to: ${nw}`, closeLabel: "Close" });
      } catch (err) {
        toast("পাসওয়ার্ড বদলানো যায়নি: " + friendlyAuthError(err));
      }
    }});
  }});
}

/* ---------- Gender picker (AVACS) ----------
   "Your gender" — "I am male" / "I am female" rows, Apply saves.
   (AVACS offers only male/female here; the Settings select keeps
   the extra "other / prefer not to say" choices.) */
let genderPick = "";
function openGenderModal() {
  genderPick = myDoc().gender || "";
  renderGenderOptions();
  openModal("genderModal", { stack: true });
}
function renderGenderOptions() {
  const opts = [
    { value: "male", label: "I am male" },
    { value: "female", label: "I am female" }
  ];
  $("genderOptions").innerHTML = opts.map(o =>
    `<button type="button" class="search-opt ${genderPick === o.value ? "selected" : ""}" data-gender="${o.value}">${o.label}</button>`).join("");
  $("genderOptions").querySelectorAll(".search-opt").forEach(b => b.addEventListener("click", () => {
    genderPick = b.dataset.gender;
    renderGenderOptions();
  }));
}
$("genderApplyBtn").addEventListener("click", async () => {
  if (!genderPick) { toast("একটা বেছে নাও।"); return; }
  closeTopModal();
  if (genderPick !== (myDoc().gender || "")) await saveProfileField({ gender: genderPick }, "লিঙ্গ সংরক্ষণ হয়েছে।");
});

/* ---------- Avatar picker (AVACS) ----------
   A vertical LIST, one avatar per row (icon + name) — NOT a grid
   (video 6: AVACS shows a list). "Remove avatar" is the first
   row; OK saves the choice, Next flips the page (10 per page).
   The chosen avatar shows before the name in chat rooms (same
   12 name sites as the crown). */
const AVATAR_PAGE_SIZE = 10;
let avatarPage = 0, avatarSelected = null;
function openAvatarModal() {
  const me = myDoc();
  avatarSelected = me.avatar || null;
  const idx = (window.AVATARS || []).findIndex(a => a.key === avatarSelected);
  avatarPage = idx >= 0 ? Math.floor(idx / AVATAR_PAGE_SIZE) : 0;
  renderAvatarList();
  openModal("avatarModal", { stack: true });
}
function renderAvatarList() {
  const list = window.AVATARS || [];
  const pages = Math.max(1, Math.ceil(list.length / AVATAR_PAGE_SIZE));
  avatarPage = ((avatarPage % pages) + pages) % pages;
  const page = list.slice(avatarPage * AVATAR_PAGE_SIZE, avatarPage * AVATAR_PAGE_SIZE + AVATAR_PAGE_SIZE);
  let html = "";
  if (avatarPage === 0) {
    html += `<button type="button" class="avatar-row remove ${avatarSelected === null ? "selected" : ""}" data-key=""><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#e9e9e9" stroke="#9a9a9a"/><path d="M8 8l8 8M16 8l-8 8" stroke="#555" stroke-width="2" stroke-linecap="round"/></svg><span>Remove avatar</span></button>`;
  }
  html += page.map(a =>
    `<button type="button" class="avatar-row ${avatarSelected === a.key ? "selected" : ""}" data-key="${a.key}"><span class="avatar-row-ic">${a.svg}</span><span>${esc(a.name)}</span></button>`).join("");
  $("avatarList").innerHTML = html;
  $("avatarList").querySelectorAll(".avatar-row").forEach(row => row.addEventListener("click", () => {
    avatarSelected = row.dataset.key || null;
    renderAvatarList();
  }));
}
$("avatarOkBtn").addEventListener("click", async () => {
  const cur = myDoc().avatar || null;
  closeTopModal();
  if (avatarSelected !== cur) await saveProfileField({ avatar: avatarSelected }, avatarSelected ? "Avatar বদলে গেছে।" : "Avatar সরানো হয়েছে।");
});
$("avatarNextBtn").addEventListener("click", () => { avatarPage++; renderAvatarList(); });

/* ---------- Nick colour picker (AVACS) ----------
   "Apply new nick color" info first (AVACS text, but NO $2.00
   price — free in our app, no payment system), then "Choose color":
   THREE VERTICAL R/G/B sliders with a tall preview column on the
   right (video 6), a hex field with "by RGB", Apply / Default
   colour / Cancel. The picked colour overrides the v30 hash
   colour. */
let colorDraft = "#000000";
function openColorInfo() {
  openInfoModal({
    title: "ℹ️ Apply new nick color",
    text: "You can change your nick default color showed in chatroom to some custom color.",
    primaryLabel: "Apply", closeLabel: "Cancel",
    onPrimary: () => openColorModal()
  });
}
function hexToRgb(hex) {
  const h = String(hex || "").replace("#", "");
  return { r: parseInt(h.slice(0, 2), 16) || 0, g: parseInt(h.slice(2, 4), 16) || 0, b: parseInt(h.slice(4, 6), 16) || 0 };
}
function rgbToHex(r, g, b) {
  return "#" + [r, g, b].map(v => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, "0")).join("").toUpperCase();
}
function setColorInputs(hex) {
  const { r, g, b } = hexToRgb(hex);
  $("colorR").value = r; $("colorG").value = g; $("colorB").value = b;
  updateColorPreview();
}
function updateColorPreview() {
  const r = +$("colorR").value, g = +$("colorG").value, b = +$("colorB").value;
  colorDraft = rgbToHex(r, g, b);
  $("colorRVal").textContent = r; $("colorGVal").textContent = g; $("colorBVal").textContent = b;
  $("colorPreviewSwatch").style.background = colorDraft;
  $("colorPreviewHex").textContent = colorDraft;
  $("colorHexInput").value = colorDraft.slice(1);
}
function openColorModal() {
  const me = myDoc();
  const start = (me.nickColor && /^#[0-9a-fA-F]{6}$/.test(me.nickColor)) ? me.nickColor : colorOf(me);
  setColorInputs(start);
  openModal("colorModal", { stack: true });
}
["colorR", "colorG", "colorB"].forEach(id => $(id).addEventListener("input", updateColorPreview));
$("colorByRgbBtn").addEventListener("click", () => {
  const v = ($("colorHexInput").value || "").trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(v)) return toast("সঠিক RGB লেখো — যেমন 00FFCC।");
  setColorInputs("#" + v.toUpperCase());
});
$("colorApplyBtn").addEventListener("click", async () => {
  closeTopModal();
  await saveProfileField({ nickColor: colorDraft }, "নামের রং বদলে গেছে।");
});
$("colorDefaultBtn").addEventListener("click", async () => {
  closeTopModal();
  await saveProfileField({ nickColor: null }, "ডিফল্ট রং ফিরিয়ে দেওয়া হয়েছে।");
});
$("colorCancelBtn").addEventListener("click", closeTopModal);

/* ---------- Personal data (AVACS) ----------
   Sub-table: First name, Last name, Birthday, Zodiac sign +
   Chinese sign (derived from the birthday — shown, never edited;
   "Sign unknown" until a birthday is set), About myself (the
   existing `bio` field). */
function openPersonalModal() {
  renderPersonalRows();
  openModal("personalModal", { stack: true });
}
function renderPersonalRows() {
  const me = myDoc();
  const bd = parseBirthday(me.birthday);
  const rows = [
    { key: "firstName", label: "First name", value: me.firstName || "", editable: true },
    { key: "lastName", label: "Last name", value: me.lastName || "", editable: true },
    { key: "birthday", label: "Birthday", value: me.birthday || "Date unknown", editable: true },
    { key: "zodiac", label: "Zodiac sign", value: bd ? zodiacSign(bd.month, bd.day) : "Sign unknown", editable: false },
    { key: "chinese", label: "Chinese sign", value: bd ? chineseSign(bd.year) : "Sign unknown", editable: false },
    { key: "about", label: "About myself", value: me.bio || "", editable: true }
  ];
  $("personalRows").innerHTML = rows.map(r => `
    <button type="button" class="search-form-row ${r.editable ? "" : "static"}" data-field="${r.key}">
      <span class="sf-label">${r.label}</span><span class="sf-value">${esc(r.value)}</span></button>`).join("");
  $("personalRows").querySelectorAll(".search-form-row[data-field]").forEach(row => row.addEventListener("click", () => {
    const f = row.dataset.field;
    if (f === "firstName") editPersonalText("firstName", "First name", myDoc().firstName || "", 40);
    else if (f === "lastName") editPersonalText("lastName", "Last name", myDoc().lastName || "", 40);
    else if (f === "birthday") openBirthdayModal();
    else if (f === "about") editPersonalText("about", "About myself", myDoc().bio || "", 120);
  }));
}
function editPersonalText(field, title, current, maxLength) {
  openFieldDialog({ title, type: "text", value: current, maxLength, okLabel: "Apply", cancelLabel: "Cancel", onOk: async (v) => {
    closeTopModal();
    const val = (v || "").trim();
    if (field === "about") {
      if (val !== (myDoc().bio || "")) await saveProfileField({ bio: val });
    } else if (val !== (myDoc()[field] || "")) {
      await saveProfileField({ [field]: val });
    }
    renderPersonalRows(); // the Personal modal sits underneath (stacked)
  }});
}
function openBirthdayModal() {
  $("birthdayInput").value = myDoc().birthday || "";
  openModal("birthdayModal", { stack: true });
}
$("birthdayApplyBtn").addEventListener("click", async () => {
  const v = $("birthdayInput").value;
  if (v && !parseBirthday(v)) { toast("সঠিক জন্মতারিখ দাও।"); return; }
  closeTopModal();
  await saveProfileField({ birthday: v || null });
  renderPersonalRows();
});
$("birthdayCancelBtn").addEventListener("click", closeTopModal);

/* ---------- City (v33 field, now also from the profile table) ---------- */
function editCity() {
  const me = myDoc();
  openFieldDialog({ title: "Your city", type: "text", value: me.city || "", maxLength: 60, okLabel: "Apply", cancelLabel: "Cancel", onOk: async (v) => {
    closeTopModal();
    const val = (v || "").trim();
    if (val !== (me.city || "")) await saveProfileField({ city: val });
  }});
}

/* ---------- Country/region picker (AVACS) ----------
   TWO steps in one modal (video 6): (1) a narrow "Choose first
   letter" list of letter groups (A, B, C, D, E, F, G, H, I, J,
   K, L, M, N, O, P, Q, R, S, T, U, V, Y, Z, W) — tap a group to
   select it, Next opens its country list; (2) "Choose
   country/region" — a scrollable list of that group's countries
   (uppercase, like AVACS), tap to select, "Choose" to confirm,
   "Next" for the next page (16 per page). The group opens on the
   user's current country's group. */
let countryGroup = "A", countrySelected = null, countryStep = 1, countryPage = 0;
const COUNTRY_PAGE_SIZE = 16;
function openCountryModal() {
  const me = myDoc();
  countrySelected = me.country || null;
  countryGroup = (countrySelected && window.countryGroupOf(countrySelected)) || "A";
  countryStep = 1; countryPage = 0;
  renderCountryGroups();
  renderCountryList();
  updateCountryModalChrome();
  openModal("countryModal", { stack: true });
}
function updateCountryModalChrome() {
  $("countryModalTitle").textContent = countryStep === 1 ? "Choose first letter" : "Choose country/region";
  $("countryGroups").hidden = countryStep !== 1;
  $("countryList").hidden = countryStep !== 2;
  $("countryChooseBtn").hidden = countryStep !== 2;
  $("countryModal").classList.toggle("narrow", countryStep === 1);
}
function renderCountryGroups() {
  $("countryGroups").innerHTML = (window.COUNTRY_GROUPS || []).map(g =>
    `<button type="button" class="search-opt ${countryGroup === g.label ? "selected" : ""}" data-group="${esc(g.label)}">${esc(g.label)}</button>`).join("");
  $("countryGroups").querySelectorAll(".search-opt").forEach(b => b.addEventListener("click", () => {
    const g = b.dataset.group;
    if (countryGroup === g) { // tapping the selected group opens its list
      countryStep = 2; countryPage = 0;
      renderCountryList(); updateCountryModalChrome();
      return;
    }
    countryGroup = g; countryPage = 0;
    renderCountryGroups(); renderCountryList();
  }));
}
function renderCountryList() {
  const list = window.countriesInGroup(countryGroup);
  const pages = Math.max(1, Math.ceil(list.length / COUNTRY_PAGE_SIZE));
  countryPage = ((countryPage % pages) + pages) % pages;
  const page = list.slice(countryPage * COUNTRY_PAGE_SIZE, countryPage * COUNTRY_PAGE_SIZE + COUNTRY_PAGE_SIZE);
  $("countryList").innerHTML = page.map(c =>
    `<li data-country="${esc(c)}" class="${countrySelected === c ? "selected" : ""}">${esc(c.toUpperCase())}</li>`).join("");
  $("countryList").querySelectorAll("li[data-country]").forEach(el => el.addEventListener("click", () => {
    countrySelected = el.dataset.country;
    renderCountryList();
  }));
}
$("countryChooseBtn").addEventListener("click", async () => {
  if (!countrySelected) { toast("একটা দেশ বেছে নাও।"); return; }
  closeTopModal();
  await saveProfileField({ country: countrySelected });
});
$("countryNextBtn").addEventListener("click", () => {
  if (countryStep === 1) {
    countryStep = 2; countryPage = 0;
    renderCountryList(); updateCountryModalChrome();
  } else {
    countryPage++;
    renderCountryList();
  }
});

/* ---------- E-mail (AVACS) ----------
   Type an e-mail to add it, or clear the field to remove it.
   Adding one changes the Firebase Auth e-mail too (so the login
   lookup + the reset link both reach the real inbox).
   v39: the legacy updateEmail is BLOCKED by Firebase
   (auth/operation-not-allowed — "Please verify the new email before
   changing email"), so the change goes through verifyBeforeUpdateEmail:
   Firebase sends a verification link to the NEW address and the Auth
   e-mail only flips after the user clicks it. The users doc is NOT
   updated here — syncAuthEmail() (auth-state handler) copies the Auth
   e-mail into the doc once the click lands. Clearing the field cannot
   remove the e-mail: Firebase only verifies a new address, and the
   hidden br_<hash>@brlive.chat address cannot receive mail — so the
   old address stays and can only be replaced with another e-mail.
   verifyBeforeUpdateEmail needs a recent login — if the session is
   stale the user is asked for the CURRENT password once, then the
   change retries. The e-mail is validated (format) before anything
   runs. */
function editEmail() {
  const me = myDoc();
  const current = isRealEmail(me.email) ? me.email : "";
  openFieldDialog({ title: "E-mail", type: "text", value: current, maxLength: 100, okLabel: "Apply", cancelLabel: "Cancel", onOk: async (v) => {
    closeTopModal();
    await saveEmail(v);
  }});
}
async function saveEmail(raw) {
  const me = myDoc();
  const current = me.email || "";
  const target = (raw || "").trim();
  if (target === current) { toast("ইমেইল আগের মতোই আছে।"); return; }
  if (target && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) { toast("সঠিক ইমেইল লেখো।"); return; }
  if (!target) {
    // v39: the recovery e-mail can only be replaced, never removed —
    // see the header comment above. No Auth call is made here.
    toast("ইমেইল মুছতে পারবে না — অন্য ইমেইল দিয়ে বদলাতে পারবে।");
    return;
  }
  try {
    await updateEmailWithReauth(target);
  } catch (err) {
    if (err && err.code === "auth/email-already-in-use") {
      toast("এই ইমেইল অন্য অ্যাকাউন্টে ব্যবহার হচ্ছে।");
    } else {
      toast("ইমেইল বদলানো যায়নি: " + friendlyAuthError(err));
    }
    return;
  }
  // v40: remember the requested address on the doc BEFORE the click
  // lands — it is the safety net that lets login retry with it (and
  // forgot-password fall back to it) if the sync never runs. Then
  // poll while the session is alive so the doc is fixed the moment
  // the click lands. The Auth e-mail itself flips only after the
  // click; syncAuthEmail() then copies it to the doc.
  if (state.user) {
    try {
      await updateDoc(doc(db, "users", state.user.uid), { pendingEmail: target });
      mergeOwnProfile({ pendingEmail: target });
    } catch (_) { /* the verification link was still sent */ }
  }
  startEmailSyncPoll(target);
  toast("ভেরিফিকেশন লিংক পাঠানো হয়েছে " + target + "-এ — লিংকে ক্লিক করলেই ইমেইল বদলাবে।");
}
async function updateEmailWithReauth(targetEmail) {
  try {
    await verifyBeforeUpdateEmail(auth.currentUser, targetEmail);
  } catch (err) {
    if (err && err.code === "auth/requires-recent-login") {
      const pw = await askCurrentPassword();
      if (pw == null) throw { code: "auth/requires-recent-login" };
      const cred = EmailAuthProvider.credential(myDoc().email, pw);
      await reauthenticateWithCredential(auth.currentUser, cred);
      await verifyBeforeUpdateEmail(auth.currentUser, targetEmail);
    } else throw err;
  }
}
/* v40: after an e-mail change is requested, poll for the click while
   the session is alive — every 15s for up to 5 minutes. Each tick
   re-syncs (reload() fetches the fresh Auth e-mail); the poll stops
   as soon as the doc holds the requested address, the user logs out,
   or the 5 minutes run out. The focus/visibility trigger and the
   pendingEmail login retry cover the cases this poll cannot. */
let emailSyncTimer = null;
let emailSyncTicks = 0;
let emailSyncBusy = false;
function startEmailSyncPoll(targetEmail) {
  stopEmailSyncPoll();
  emailSyncTicks = 0;
  emailSyncTimer = setInterval(async () => {
    if (emailSyncBusy) return;
    emailSyncTicks++;
    const user = auth.currentUser;
    if (!user || !state.user || state.guest) { stopEmailSyncPoll(); return; }
    emailSyncBusy = true;
    try { await syncAuthEmail(user); } finally { emailSyncBusy = false; }
    if (state.profile && state.profile.email === targetEmail) { stopEmailSyncPoll(); return; }
    if (emailSyncTicks >= 20) stopEmailSyncPoll();
  }, 15_000);
}
function stopEmailSyncPoll() {
  if (emailSyncTimer) { clearInterval(emailSyncTimer); emailSyncTimer = null; }
}
/* Ask for the CURRENT password in a field dialog and wait for the
   answer (null if the user cancels / closes it). The field-dialog
   Cancel path has no callback, so a watcher resolves null when the
   dialog disappears without an OK. */
function askCurrentPassword() {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; clearInterval(watch); resolve(v); };
    openFieldDialog({ title: "Enter CURRENT password", type: "text", maxLength: 100, okLabel: "Apply", cancelLabel: "Cancel", onOk: (v) => {
      closeTopModal();
      finish(v || "");
    }});
    const watch = setInterval(() => {
      if ($("fieldDialog").hidden) finish(null);
    }, 150);
  });
}

// Unread private messages: count unread (read == false) messages sent
// by others across all my private chats. Shown on the Profile toolbar
// button and on the inbox entry inside the Profile panel.
async function updateMsgBadge() {
  const badge = $("msgBadge"), inboxBadge = $("inboxBadge");
  if (!state.user) { badge.hidden = true; if (inboxBadge) inboxBadge.hidden = true; return; }
  try {
    const snap = await getDocs(query(collection(db, "privateChats"), where("members", "array-contains", state.user.uid)));
    let total = 0;
    for (const d of snap.docs) {
      const ms = await getDocs(query(collection(db, "privateChats", d.id, "messages"), where("read", "==", false), limit(50)));
      total += ms.docs.filter(m => m.data().senderId !== state.user.uid).length;
    }
    const label = total > 99 ? "99+" : String(total);
    badge.hidden = total === 0; badge.textContent = label;
    if (inboxBadge) { inboxBadge.hidden = total === 0; inboxBadge.textContent = label; }
  } catch (e) { console.error("badge:", e); /* badge is best-effort; never break the app */ }
}
// Live badge: recompute whenever my private-chat list changes.
// Re-attached on EVERY login (enterApp calls this): the listener dies
// with permission-denied when the user signs out, and subscribeLive()
// only runs once per page session — so a re-login used to leave a dead
// listener and the badge only refreshed when something happened to
// call updateMsgBadge() directly (the ~1 minute badge delay). The
// error callback clears the handle so the next login can re-attach.
function subscribeDmBadge() {
  if (!state.user) return;
  if (state.dmBadgeUnsub) { state.dmBadgeUnsub(); state.dmBadgeUnsub = null; }
  state.dmBadgeUnsub = onSnapshot(query(collection(db, "privateChats"), where("members", "array-contains", state.user.uid)),
    () => updateMsgBadge(),
    (err) => { console.error("dm badge listener:", err); state.dmBadgeUnsub = null; });
  updateMsgBadge();
}

/* ============================================================
   LEADERBOARD
   ============================================================ */
document.querySelectorAll(".lb-tab").forEach(btn => btn.addEventListener("click", () => {
  document.querySelectorAll(".lb-tab").forEach(b => b.classList.remove("active"));
  btn.classList.add("active"); state.lbPeriod = btn.dataset.lb; renderLeaderboard();
}));
async function renderLeaderboard() {
  const field = state.lbPeriod === "week" ? "weekCount" : state.lbPeriod === "month" ? "monthCount" : "messageCount";
  const snap = await getDocs(query(collection(db, "users"), orderBy(field, "desc"), limit(20)));
  const users = snap.docs.map(d => d.data()).filter(u => u.nickname); // skip placeholder docs
  $("leaderboardList").innerHTML = users.map((u, i) => {
    const medal = ["🥇", "🥈", "🥉"][i] || `${i + 1}.`;
    return `<li>${medal} ${avatarSvg(u)}${crownSvg(u)}<span style="color:${colorOf(u)}; font-weight:700">${esc(u.nickname)}</span>
      <span class="uinfo">${esc(u.brId)}</span><span class="pts">${u[field] || 0} মেসেজ</span></li>`;
  }).join("") || "<li>এখনো কেউ মেসেজ পাঠায়নি।</li>";
}

/* ============================================================
   ANNOUNCEMENTS
   ============================================================ */
function subscribeAnnouncements() {
  onSnapshot(query(collection(db, "announcements"), orderBy("createdAt", "desc"), limit(1)), (snap) => {
    state.latestAnnouncement = snap.empty ? "" : (snap.docs[0].data().text || "");
    updateTopStrip();
  });
}
/* v30: the green strip at the very top (AVACS) — shows the latest
   announcement if one exists, else the current room's description.
   Hidden until it has text to show. Called from the announcements
   subscription and from joinRoom. */
function updateTopStrip() {
  const text = state.latestAnnouncement || (state.currentRoom && state.currentRoom.desc) || "";
  $("topStripText").textContent = text;
  $("topStrip").hidden = !text;
}
$("announceBtn").addEventListener("click", () => { if (requireLogin()) return; showView("admin"); showPanel(); $("adminAnnounceText").focus(); });
$("adminAnnounceForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  await addDoc(collection(db, "announcements"), {
    text: $("adminAnnounceText").value.trim(), authorId: state.user.uid, createdAt: serverTimestamp()
  });
  $("adminAnnounceText").value = ""; toast("ঘোষণা পাঠানো হয়েছে।");
});

/* ============================================================
   ADMIN DASHBOARD
   Only the admin (users/{uid}.role == 'admin' — the first
   registered user, ID 1) sees this panel. Every action here is
   checked again by the Firestore rules, so non-admins are refused
   even if they open the view somehow.
   NOTE: the Firebase Auth account of a deleted user cannot be
   removed from the client SDK — the admin deletes it in the
   Firebase Console (Authentication > Users). Until then the name
   cannot be re-registered.
   ============================================================ */
function isAdmin() { return state.profile && state.profile.role === "admin"; }

/* The admin panel in index.html has no export button, user filter,
   announcement list or room list, so they are created once from JS. */
function ensureAdminExtras() {
  const panel = $("panel-admin");
  if (!panel) return;
  if (!$("adminExportBox") && $("adminStats")) {
    const box = document.createElement("div");
    box.id = "adminExportBox";
    box.innerHTML = `
      <h3>📊 ইউজার তালিকা — Google Sheets</h3>
      <p class="muted small">CSV ডাউনলোড করো, তারপর Google Sheets-এ File → Import → Upload করে খুলো। কলাম: Nickname, User ID, Join Date, Country, Online Status। পাসওয়ার্ড কখনো এক্সপোর্ট হয় না — পাসওয়ার্ড শুধু Firebase Auth-এ (হ্যাশ করা) থাকে।</p>
      <button class="primary-btn" id="adminExportCsvBtn" type="button">📥 CSV ডাউনলোড করো</button>
      <span class="muted small" id="adminExportInfo"></span>`;
    panel.insertBefore(box, $("adminStats"));
    $("adminExportCsvBtn").addEventListener("click", downloadUsersCsv);
  }
  if (!$("adminUserFilter") && $("adminUserList")) {
    const f = document.createElement("input");
    f.id = "adminUserFilter";
    f.type = "search";
    f.placeholder = "নাম / আইডি দিয়ে খুঁজুন...";
    f.addEventListener("input", () => { state.adminUserFilter = f.value.trim().toLowerCase(); renderAdminUserList(); });
    panel.insertBefore(f, $("adminUserList"));
  }
  if (!$("adminAnnounceList") && $("adminAnnounceForm")) {
    const h = document.createElement("h3");
    h.textContent = "ঘোষণাসমূহ";
    const ul = document.createElement("ul");
    ul.id = "adminAnnounceList"; ul.className = "user-list";
    $("adminAnnounceForm").insertAdjacentElement("afterend", h);
    h.insertAdjacentElement("afterend", ul);
  }
  if (!$("adminRoomList") && $("adminAnnounceList")) {
    const h = document.createElement("h3");
    h.textContent = "রুমসমূহ";
    const ul = document.createElement("ul");
    ul.id = "adminRoomList"; ul.className = "user-list";
    $("adminAnnounceList").insertAdjacentElement("afterend", h);
    h.insertAdjacentElement("afterend", ul);
  }
}

/* Join date as YYYY-MM-DD so Google Sheets reads it as a real date. */
function isoDate(ts) {
  if (!ts) return "";
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  if (isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}
function csvCell(v) {
  const s = String(v ?? "");
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/* Export the user list as CSV — nickname, User ID, join date,
   country, online status. NEVER passwords: they live only in
   Firebase Auth (hashed) and are never exported, logged or stored. */
function downloadUsersCsv() {
  if (!isAdmin()) return toast("শুধু অ্যাডমিনের জন্য।");
  const users = [...(state.adminUsers || [])]
    .filter(u => u.nickname)
    .sort((a, b) => (a.userId ?? 0) - (b.userId ?? 0));
  const lines = [["Nickname", "User ID", "Join Date", "Country", "Online Status"].join(",")];
  for (const u of users) {
    lines.push([
      csvCell(u.nickname),
      u.userId ?? "",
      isoDate(u.createdAt),
      csvCell(u.country || ""),
      u.online ? "Online" : "Offline"
    ].join(","));
  }
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `br-live-chat-users-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  const info = $("adminExportInfo");
  if (info) info.textContent = `${users.length} জন ইউজার এক্সপোর্ট হয়েছে। Google Sheets-এ File → Import → Upload থেকে ফাইলটি খুলো।`;
  toast("CSV ডাউনলোড হয়েছে।");
}

/* User list with nickname, numeric ID, join date, country and
   online status — filtered by the admin search box. */
function renderAdminUserList() {
  const list = $("adminUserList");
  if (!list) return;
  const q = state.adminUserFilter || "";
  const users = (state.adminUsers || []).filter(u =>
    u.nickname && (!q || u.nickname.toLowerCase().includes(q)
      || String(u.userId ?? "").includes(q)
      || (u.brId || "").toLowerCase().includes(q)));
  list.innerHTML = users.map(u => {
    const isMe = u.uid === state.user?.uid;
    const suspended = u.suspendedUntil && u.suspendedUntil.toDate
      && u.suspendedUntil.toDate() > new Date();
    return `<li><img src="${avatarOf(u)}"><span><span class="uname" style="color:${colorOf(u)}">${avatarSvg(u)}${crownSvg(u)}${esc(u.nickname)}</span>
      <span class="uinfo">ID ${esc(u.userId ?? u.brId ?? "?")} • ${roleLabel(u.role)}${u.banned ? " • 🚫 ব্যানড" : ""}${suspended ? " • ⏸️ সাসপেন্ড" : ""} • ${isOnline(u) ? "🟢 অনলাইন" : "⚪ অফলাইন"} • যোগ: ${isoDate(u.createdAt) || "—"} • ${esc(u.country || "")}</span></span>
      <span style="margin-left:auto; display:flex; gap:4px; flex-wrap:wrap; justify-content:flex-end">
        <select class="role-select" data-role="${u.uid}" ${isMe || u.role === "admin" ? "disabled" : ""} title="রোল বদলাও">
          <option value="user" ${u.role === "user" ? "selected" : ""}>ইউজার</option>
          <option value="super_moderator" ${u.role === "super_moderator" ? "selected" : ""}>সুপার মডারেটর</option>
          <option value="merchant" ${u.role === "merchant" ? "selected" : ""}>মার্চেন্ট</option>
          <option value="admin" ${u.role === "admin" ? "selected" : ""} disabled>অ্যাডমিন</option>
        </select>
        <button class="mini-btn" data-ban="${u.uid}" ${isMe ? "disabled" : ""}>${u.banned ? "আনব্যান" : "ব্যান"}</button>
        <button class="mini-btn" data-suspend="${u.uid}" ${isMe ? "disabled" : ""}>${suspended ? "সাসপেন্ড তুলো" : "সাসপেন্ড ১ দিন"}</button>
        <button class="mini-btn" data-promote="${u.uid}" ${isMe ? "disabled" : ""}>${u.role === "admin" ? "ডিমোট" : "অ্যাডমিন করো"}</button>
        <button class="mini-btn danger" data-delete-user="${u.uid}" ${isMe ? "disabled" : ""}>মুছো</button>
      </span></li>`;
  }).join("") || "<li>কোনো ইউজার পাওয়া যায়নি।</li>";
  list.querySelectorAll("[data-ban]").forEach(b => b.addEventListener("click", async () => {
    const u = (state.adminUsers || []).find(x => x.uid === b.dataset.ban);
    if (!u) return;
    if (u.uid === state.user.uid) return toast("নিজেকে ব্যান করা যায় না।");
    try {
      await updateDoc(doc(db, "users", u.uid), { banned: !u.banned });
      toast(u.banned ? "আনব্যান করা হয়েছে।" : "ব্যান করা হয়েছে।");
      renderAdmin();
    } catch (err) { toast("হয়নি: " + (err.message || err.code || "")); }
  }));
  list.querySelectorAll("[data-suspend]").forEach(b => b.addEventListener("click", async () => {
    const u = (state.adminUsers || []).find(x => x.uid === b.dataset.suspend);
    if (!u) return;
    if (u.uid === state.user.uid) return toast("নিজেকে সাসপেন্ড করা যায় না।");
    try {
      const suspended = u.suspendedUntil && u.suspendedUntil.toDate
        && u.suspendedUntil.toDate() > new Date();
      if (suspended) {
        await updateDoc(doc(db, "users", u.uid), { suspendedUntil: null });
        toast("সাসপেন্ড তুলে নেওয়া হয়েছে।");
      } else {
        const until = Timestamp.fromDate(new Date(Date.now() + 24 * 60 * 60 * 1000));
        await updateDoc(doc(db, "users", u.uid), { suspendedUntil: until });
        toast("১ দিনের জন্য সাসপেন্ড করা হয়েছে।");
      }
      renderAdmin();
    } catch (err) { toast("হয়নি: " + (err.message || err.code || "")); }
  }));
  list.querySelectorAll("[data-promote]").forEach(b => b.addEventListener("click", async () => {
    const u = (state.adminUsers || []).find(x => x.uid === b.dataset.promote);
    if (!u) return;
    if (u.uid === state.user.uid && u.role === "admin") {
      return toast("নিজেকে ডিমোট করা যায় না — অন্তত একজন অ্যাডমিন থাকতে হবে।");
    }
    try {
      await updateDoc(doc(db, "users", u.uid), { role: u.role === "admin" ? "user" : "admin" });
      toast("রোল বদলানো হয়েছে।");
      renderAdmin();
    } catch (err) { toast("হয়নি: " + (err.message || err.code || "")); }
  }));
  /* v31: role assignment — admin only (rules enforce it too: a user
     cannot change their own role, and only isAdmin() may write
     `role`). The select is disabled for yourself and for admins
     (admins change only via the promote/demote button). Setting
     Super moderator / Merchant gives the user the blinking diamond
     crown; back to ইউজার removes it. */
  list.querySelectorAll("[data-role]").forEach(s => s.addEventListener("change", async () => {
    const u = (state.adminUsers || []).find(x => x.uid === s.dataset.role);
    if (!u) return;
    if (u.uid === state.user.uid) return toast("নিজের রোল বদলানো যায় না।");
    if (u.role === "admin") return toast("অ্যাডমিনের রোল এখান থেকে বদলানো যায় না।");
    const newRole = s.value;
    if (!["user", "super_moderator", "merchant"].includes(newRole)) return;
    if (newRole === u.role) return;
    try {
      await updateDoc(doc(db, "users", u.uid), { role: newRole });
      toast(`"${u.nickname}" এখন ${roleLabel(newRole)}।`);
      renderAdmin();
    } catch (err) { toast("হয়নি: " + (err.message || err.code || "")); renderAdmin(); }
  }));
  list.querySelectorAll("[data-delete-user]").forEach(b => b.addEventListener("click", () => deleteUserAccount(b.dataset.deleteUser)));
}

/* Delete a user: profile doc + name claim + their reports.
   The Auth account itself cannot be deleted from the client SDK —
   the admin removes it in Firebase Console > Authentication, and
   until then the nickname cannot be re-registered. */
async function deleteUserAccount(uid) {
  if (uid === state.user?.uid) return toast("নিজের অ্যাকাউন্ট মুছা যায় না।");
  const u = (state.adminUsers || []).find(x => x.uid === uid) || state.usersById[uid];
  if (!u || !u.nickname) return toast("ইউজার পাওয়া যায়নি।");
  if (!confirm(`"${u.nickname}" (ID ${u.userId ?? u.brId ?? "?"}) এর অ্যাকাউন্ট মুছে ফেলবে?\nপ্রোফাইল ও নামের দাবি মুছে যাবে। এই কাজ ফেরানো যাবে না।`)) return;
  try {
    const key = u.nickname.toLowerCase();
    await deleteDoc(doc(db, "users", uid));
    await deleteDoc(doc(db, "usernames", key)).catch(() => {});
    const [asTarget, asReporter] = await Promise.all([
      getDocs(query(collection(db, "reports"), where("targetId", "==", uid))),
      getDocs(query(collection(db, "reports"), where("reporterId", "==", uid)))
    ]);
    for (const d of [...asTarget.docs, ...asReporter.docs]) {
      await deleteDoc(d.ref).catch(() => {});
    }
    toast("ইউজার মুছে ফেলা হয়েছে। Firebase Console → Authentication থেকে তার লগইন অ্যাকাউন্টটাও মুছে দাও, নাহলে নামটা আবার খোলা যাবে না।");
    renderAdmin();
  } catch (err) {
    toast("মুছতে সমস্যা হয়েছে: " + (err.message || err.code || ""));
  }
}

async function renderAdmin() {
  if (!isAdmin()) return;
  ensureAdminExtras();
  if (!$("adminStats") || !$("adminUserList") || !$("reportList")) return;
  // Users and rooms come from the live subscriptions, so the user list
  // never fails because another collection (reports/announcements)
  // could not be read. Reports and announcements load independently
  // below, each with its own error handling.
  state.adminUsers = Object.values(state.usersById)
    .filter(u => u.nickname) // skip placeholder / seed docs
    .sort((a, b) => (a.userId ?? 0) - (b.userId ?? 0));
  const onlineCount = state.adminUsers.filter(u => isOnline(u)).length;
  const rooms = state.rooms || [];
  $("adminStats").innerHTML = `
    <div class="stat"><b>${state.adminUsers.length}</b>মোট ইউজার</div>
    <div class="stat"><b>${onlineCount}</b>অনলাইন</div>
    <div class="stat"><b>${rooms.length}</b>রুম</div>
    <div class="stat"><b id="adminOpenReports">…</b>খোলা রিপোর্ট</div>`;
  renderAdminUserList();
  const roomList = $("adminRoomList");
  if (roomList) {
    roomList.innerHTML = rooms.map(r => {
      return `<li><span>${r.locked ? "🔒" : "🏠"} <b>${esc(r.nameBn || r.name)}</b>
        <span class="uinfo">${esc(r.category || "")} • ${r.builtin ? "বিল্ট-ইন রুম" : "ইউজারের রুম"}</span></span>
        ${r.builtin ? "" : `<button class="mini-btn danger" data-del-room="${r.id}" style="margin-left:auto">মুছো</button>`}</li>`;
    }).join("") || "<li>কোনো রুম নেই।</li>";
    roomList.querySelectorAll("[data-del-room]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("এই রুমটি মুছে ফেলবে? রুমের মেসেজগুলো থেকে যাবে।")) return;
      try {
        await deleteDoc(doc(db, "rooms", b.dataset.delRoom));
        toast("রুম মুছে ফেলা হয়েছে।"); renderAdmin();
      } catch (err) { toast("হয়নি: " + (err.message || err.code || "")); }
    }));
  }
  // Open reports (admin-only query; a failure shows only in this section).
  try {
    const reportsSnap = await getDocs(query(collection(db, "reports"), where("status", "==", "open")));
    const openEl = $("adminOpenReports");
    if (openEl) openEl.textContent = reportsSnap.size;
    $("reportList").innerHTML = reportsSnap.docs.map(d => {
      const r = { id: d.id, ...d.data() };
      const target = state.usersById[r.targetId];
      const reporter = state.usersById[r.reporterId];
      return `<li><span>🚩 <b>${esc(target?.nickname || "?")}</b> — ${esc(r.reason)}
        <span class="uinfo">রিপোর্ট করেছে: ${esc(reporter?.nickname || "?")} • ${fmtDate(r.createdAt)}</span></span>
        <span style="margin-left:auto; display:flex; gap:4px">
          <button class="mini-btn" data-resolve="${r.id}">সমাধান</button>
          <button class="mini-btn danger" data-del-report="${r.id}">মুছো</button>
        </span></li>`;
    }).join("") || "<li>কোনো খোলা রিপোর্ট নেই।</li>";
    $("reportList").querySelectorAll("[data-resolve]").forEach(b => b.addEventListener("click", async () => {
      try {
        await updateDoc(doc(db, "reports", b.dataset.resolve), { status: "resolved" });
        toast("রিপোর্ট সমাধান হয়েছে।"); renderAdmin();
      } catch (err) { toast("হয়নি: " + (err.message || err.code || "")); }
    }));
    $("reportList").querySelectorAll("[data-del-report]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("এই রিপোর্টটি মুছে ফেলবে?")) return;
      try {
        await deleteDoc(doc(db, "reports", b.dataset.delReport));
        toast("রিপোর্ট মুছে ফেলা হয়েছে।"); renderAdmin();
      } catch (err) { toast("হয়নি: " + (err.message || err.code || "")); }
    }));
  } catch (err) {
    console.error("reports load:", err);
    const openEl = $("adminOpenReports");
    if (openEl) openEl.textContent = "?";
    $("reportList").innerHTML = "<li>রিপোর্ট লোড হয়নি।</li>";
  }
  // Recent announcements (same independent loading).
  try {
    const annSnap = await getDocs(query(collection(db, "announcements"), orderBy("createdAt", "desc"), limit(10)));
    const annList = $("adminAnnounceList");
    if (annList) {
      annList.innerHTML = annSnap.docs.map(d => {
        const a = { id: d.id, ...d.data() };
        return `<li><span>📢 ${esc(a.text)} <span class="uinfo">${fmtDate(a.createdAt)}</span></span>
          <button class="mini-btn danger" data-del-ann="${a.id}" style="margin-left:auto">মুছো</button></li>`;
      }).join("") || "<li>কোনো ঘোষণা নেই।</li>";
      annList.querySelectorAll("[data-del-ann]").forEach(b => b.addEventListener("click", async () => {
        if (!confirm("এই ঘোষণাটি মুছে ফেলবে?")) return;
        try {
          await deleteDoc(doc(db, "announcements", b.dataset.delAnn));
          toast("ঘোষণা মুছে ফেলা হয়েছে।"); renderAdmin();
        } catch (err) { toast("হয়নি: " + (err.message || err.code || "")); }
      }));
    }
  } catch (err) {
    console.error("announcements load:", err);
    const annList = $("adminAnnounceList");
    if (annList) annList.innerHTML = "<li>ঘোষণা লোড হয়নি।</li>";
  }
}

/* ============================================================
   TOOLBAR
   ============================================================ */
/* AVACS two-tap toolbar: the 1st tap on a button shows ONLY its name
   bubble below that icon (like the reference's "Community" bubble);
   the 2nd tap on the SAME button opens/enters that option. Tapping a
   different button shows that one's name instead; tapping anywhere
   else hides the bubble. (Hover tooltips still work on desktop.) */
/* v22: ONE sliding name bubble (#tipBubble) — it glides horizontally
   along the toolbar from icon to icon (like the AVACS video). The
   ball itself never moves. Position is measured against the toolbar
   with getBoundingClientRect so it also works for the admin shield
   in the header bar. */
const tipBubble = $("tipBubble"), tipBubbleText = $("tipBubbleText");
function moveTipBubble(btn, instant) {
  const bar = $("toolbar").getBoundingClientRect();
  const r = btn.getBoundingClientRect();
  if (instant) tipBubble.classList.add("jump");
  tipBubble.style.left = (r.left + r.width / 2 - bar.left) + "px";
  if (instant) { void tipBubble.offsetWidth; tipBubble.classList.remove("jump"); }
}
function showTip(btn) {
  tipBubbleText.textContent = btn.dataset.tip || "";
  const wasVisible = tipBubble.classList.contains("on");
  moveTipBubble(btn, !wasVisible);
  tipBubble.classList.add("on");
  $("toolbar").classList.add("has-tip");
  state.tipView = btn.dataset.view;
  markLive(btn); // v23: the tapped icon's artwork starts moving at once (1st tap)
}
function hideTip() {
  tipBubble.classList.remove("on");
  $("toolbar").classList.remove("has-tip");
  state.tipView = null;
  // v23: bubble gone — the open view's button stays live (its artwork keeps moving)
  markLive(state.currentView ? document.querySelector(`.tool-btn[data-view="${state.currentView}"]`) : null);
}
window.addEventListener("resize", () => {
  if (!state.tipView) return;
  const btn = document.querySelector(`.tool-btn[data-view="${state.tipView}"]`);
  if (btn) moveTipBubble(btn, true);
});
document.querySelectorAll(".tool-btn").forEach(btn => btn.addEventListener("click", () => {
  if (state.tipView !== btn.dataset.view) {
    showTip(btn);
    return;
  }
  hideTip();
  // v33: the Search button opens the AVACS "Search by" modal, not a panel.
  if (btn.dataset.view === "search") { openSearchByModal(); return; }
  // Guests keep the public views (community/rooms/search/leaderboard/help);
  // profile, settings and admin need an account.
  if (state.guest && ["profile", "settings", "admin"].includes(btn.dataset.view)) return requireLogin();
  if (btn.dataset.view === "admin" && state.profile?.role !== "admin") return toast("শুধু অ্যাডমিনের জন্য।");
  // On phones the panel is a drawer: tapping the open view's button again closes it.
  if (window.innerWidth <= 900 && btn.classList.contains("active") && !$("panel").hasAttribute("hidden-panel")) {
    hidePanel();
    return;
  }
  showView(btn.dataset.view);
  showPanel();
}));
document.addEventListener("click", (e) => {
  if (!e.target.closest(".tool-btn")) hideTip();
});

/* ---------- First-run hint ---------- */
if (firebaseConfig.apiKey === "YOUR_API_KEY") {
  console.warn("BR Live Chat: Firebase config এখনো বসানো হয়নি — README.md দেখে apiKey বসাও।");
}
