/* ============================================================
   BR Live Chat — app.js
   Firebase v10 (modular) via CDN. Real-time chat backed by
   Firestore + Firebase Auth.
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
  serverTimestamp, runTransaction, increment, Timestamp,
  getCountFromServer, arrayUnion, arrayRemove
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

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

/* ---------- v48: the six built-in rooms are GONE ----------
   Riad: delete all existing rooms; only ONE room remains — the
   "Community room" (doc id "community", Room ID 1, owner
   Administrator). The old BUILTIN_ROOMS seed is removed so a login
   can never re-create the deleted rooms. The migration itself
   (delete rooms + create the Community room) runs in the v48 live
   test, after push approval — NOT here. */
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
  roomsLoaded: false,    // v48: the rooms snapshot has fired at least once
  currentRoom: null,     // room doc
  currentRoomId: null,   // v48: set by joinDefaultRoom (Community room, else lowest roomId)
  roomsSelectedId: null, // v48: room selected in the Chat rooms panel / list popups
  roomList: null,        // v48: { kind, title, rooms, page } for the room list popup
  roomMore: null,        // v48: { roomId, action } for the More actions popup
  movedRoom: null,       // v57.11: { roomId, action } for the moved-line "Choose action" dialog
  aboutRoomId: null,     // v48: room whose About popup is open
  lastRoomId: null,      // to print the classic "moved to room" line
  unsubMessages: null,
  unsubRoomUsers: null,
  unsubDMs: null,
  dmPeer: null,          // profile of DM partner
  unsubDmLog: null,
  dmChatIds: null,        // v46: ids of my private chats (from renderDmList) — a local existence check that never throws
  pendingLockedRoom: null,
  lbPeriod: "week",
  adminUsers: [],       // users list cached by renderAdmin()
  adminUserFilter: "",  // admin panel user search text
  guest: false,         // watching the chat without logging in
  liveSubs: false,      // rooms/users/announcements subscribed once per page session
  latestAnnouncement: "", // v30: latest announcement text (feeds the green top strip)
  tipView: null,        // toolbar button whose name bubble is shown (two-tap)
  currentView: null,    // panel view currently open (v23: .live falls back to this button)
  renderedMsgIds: new Set(), // message ids already rendered (v21: new-row animation)
  communitySel: "contacts", // v51: selected item in the Community menu
  contactSel: null,     // v51: selected contact uid in the Contacts book
  dmBox: null,          // v51: { kind: "incoming"|"outgoing", msgs: [], selectedId } for the DM boxes
  dmViewMsg: null,      // v51: { kind, msg, peer } — the DM being viewed
  dmComposePeer: null,  // v51: peer of the "Message to X" composer
  pmHistory: null,      // v57.12: { msgs: [], selectedId } for the "Messages history" list (AVACS, video 18)
  dmPopupSince: 0,      // v57.12: ms time when the incoming-PM popup system was armed (login); messages created at/before this are backlog, never popped up
  dmPopupSeen: {},      // v57.12: chatId -> latest message id already processed by the popup listener
  dmPopupUnsubs: {},    // v57.12: chatId -> unsubscribe fn for the per-chat latest-message listener
  invites: [],          // v51: pending room invitations to me
  inviteSel: null,      // v51: selected invitation id
  ignoreSel: null,      // v51: selected ignored uid in the Ignore-list
  dmPruneAt: 0,         // v51: last DM-box prune (throttled, at most once a minute)
  purseSel: "transfers", // v54: selected item in the Purse menu
  pursePruneAt: 0,      // v54: last purse-history prune (throttled, at most once a minute)
  newsItems: [],        // v54: active news (done == false), oldest first
  newsShowingId: null,  // v54: news currently in the headline strip
  newsShowingText: "",  // v54: text of the news currently in the strip
  newsShowingUntil: 0,  // v54: when the current show ends (ms)
  invisSel: "2h",       // v54: selected invisibility period
  roomBgRoom: null,     // v54: room whose background is being changed
  purseTransferPeer: null, // v54: peer of the Transfer from purse dialog
  whoRoom: null,         // v56: room shown in the "Users in room" dialog
  whoSel: null,          // v56: selected uid in the "Users in room" dialog
  aboutUserUid: null,    // v56: uid shown in the "About user" dialog
  personalInfoUid: null, // v56: uid shown in the "Personal data" dialog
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
  // v46: English (the app is English since v43) — Latin numerals + AM/PM.
  return d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit" });
}
function fmtDate(ts) {
  if (!ts) return "";
  const d = tsToDate(ts);
  if (!d) return "";
  // v46: English — e.g. "Dec 6, 2026" (was Bengali "bn-BD").
  return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}
/* Turn a Firestore Timestamp (or Date / epoch ms) into a Date, or null.
   Right after registration the profile still holds the serverTimestamp
   SENTINEL (no toDate, not a Date) — new Date(sentinel) would be an
   Invalid Date, which is how the profile card once showed
   "যোগ দিয়েছে Invalid Date". Anything unparsable returns null so the
   caller can leave that part out instead of printing garbage. */
function tsToDate(ts) {
  let d = null;
  if (!ts) return null; // v48: missing timestamp (e.g. a user doc without lastSeen) — the caller's fallback applies instead of throwing
  if (typeof ts.toDate === "function") d = ts.toDate();
  else if (ts instanceof Date) d = ts;
  else if (typeof ts === "number") d = new Date(ts);
  if (!d || isNaN(d.getTime())) return null;
  return d;
}
/* Epoch ms for a Firestore Timestamp / Date / number, or 0. */
function tsMs(ts) {
  const d = tsToDate(ts);
  return d ? d.getTime() : 0;
}
/* AVACS short date, as in the Contacts book / Ignore-list rows:
   "6/Dec/2026" (day/Mon/year). */
const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function fmtShortDate(ts) {
  const d = tsToDate(ts);
  if (!d) return "";
  return `${d.getDate()}/${SHORT_MONTHS[d.getMonth()]}/${d.getFullYear()}`;
}
/* AVACS time-ago, as in the DM message view header:
   "8 hr(s), 17 min(s)". */
function timeAgo(ts) {
  const d = tsToDate(ts);
  if (!d) return "";
  const mins = Math.max(0, Math.floor((Date.now() - d.getTime()) / 60000));
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min(s)`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} hr(s), ${mins % 60} min(s)`;
  const days = Math.floor(hrs / 24);
  return `${days} day(s), ${hrs % 24} hr(s)`;
}
/* "Male • Bangladesh • Joined Dec 6, 2026 • Messages: 3".
   Parts with no value are left out, so a pending join date never
   shows as "Invalid Date". */
function profileMetaLine(p, unknownGender = "Gender not set") {
  const gender = p.gender === "female" ? "Female" : p.gender === "male" ? "Male" : unknownGender;
  const joined = fmtDate(p.createdAt);
  return [gender, p.country || "", joined ? `Joined ${joined}` : "", `Messages: ${p.messageCount || 0}`]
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
  return role === "admin" ? "Admin"
    : role === "super_moderator" ? "Super Moderator"
    : role === "merchant" ? "Merchant" : "User";
}
/* Role suffix after the ID in profile cards — only crowned roles
   get a label (regular users show nothing, as before). */
function roleSuffix(p) {
  const r = p && p.role;
  return r === "admin" ? " • Admin"
    : r === "super_moderator" ? " • Super Moderator"
    : r === "merchant" ? " • Merchant" : "";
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
/* v46 (revised): login by Nickname OR User ID (brId). Returns the list
   of sign-in candidates for the input, claim FIRST, brId SECOND.
   - Non-digit input: only the claim (unchanged).
   - All-digit input: the claim (nickname) if it exists AND the users
     doc with brId == N if EXACTLY ONE document matches (0 or 2+
     matches = no brId candidate — a duplicate brId written directly
     via the API can never log into the wrong account).
   The caller attempts sign-in with the typed password against each
   candidate in order until one succeeds: the password itself
   disambiguates a collision (a nickname that IS another user's UID
   number), so both users log in with the same number + their own
   password. A brId only changes HOW the Auth e-mail is found; the
   password is still verified by Firebase Auth exactly as today, and
   User IDs are already public (profiles, Community list).
   v47: Firestore stores brId as a STRING (assignBrId writes
   String(next)) and Firestore queries are TYPE-SENSITIVE, so the
   lookup MUST use the string form — a number query never matches a
   string field. The v46 live test proved it: where("brId","==",6)
   matched nothing while the doc holds "6". parseInt normalizes
   leading zeros ("06" -> 6); String() makes it a string. */
async function resolveLoginTargets(input) {
  const key = String(input || "").trim();
  const targets = [];
  const claim = await getDoc(doc(db, "usernames", key.toLowerCase()));
  if (claim.exists()) {
    const info = await resolveLoginEmailInfo(claim);
    targets.push({ email: info.email, pendingEmail: info.pendingEmail, uid: claim.data().uid || null });
  }
  if (/^\d+$/.test(key)) {
    const byId = await getDocs(query(collection(db, "users"), where("brId", "==", String(parseInt(key, 10)))));
    if (byId.docs.length === 1) {
      const d = byId.docs[0];
      // Same account via both paths (nickname "6" whose brId is also
      // 6): one attempt is enough — skip the duplicate.
      if (!targets.some(t => t.uid && t.uid === d.id)) {
        let email = d.data().email || null;
        // Safety net for a legacy doc with no e-mail field: the hidden
        // internal address is derived from the nickname, not the ID.
        if (!email && d.data().nickname) email = await internalEmailFor(d.data().nickname);
        targets.push({ email, pendingEmail: d.data().pendingEmail || null, uid: d.id });
      }
    }
  }
  return targets;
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
  if (name === "admin") renderAdmin();
  if (name === "leaderboard") renderLeaderboard();
  if (name === "messages") renderDmList();
  // v57.6: rooms / settings / purse are compact dialogs now
  // (openMyPurse / openMySettings / openRoomsDialog) — no panel
  // branches here anymore (Riad 2026-12-10).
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
// v46: the Purse + Private Chat panels had no X (the shared #panelClose
// is display:none on desktop; Profile/Settings have their own inner X).
$("messagesClose").addEventListener("click", hidePanel);
// v57.6: the old Purse X is gone (the dialog's X is data-close).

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
  // v57.1: the topmost dialog paints on top — z-index follows the
  // STACK order, not DOM order (e.g. About user opens above the
  // Contacts book even though it sits earlier in the HTML).
  $(id).style.zIndex = String(modalStack.length);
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
   (send, DM, report, create room, locked rooms, private views)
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
  toast("Log in to send messages.");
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
    err.message = (err.message || "Missing or insufficient permissions") + " [Step: " + step + "]";
  }
  return err;
}
async function register(nickname, password) {
  nickname = (nickname || "").trim();
  if (!validNickname(nickname)) throw { code: "bad-name" };
  if (!password || password.length < 6) throw { code: "auth/weak-password" };
  const key = nickname.toLowerCase();
  let step = "Name check";
  // 1. Name must be free (public claim doc — readable before sign-in).
  const claimSnap = await getDoc(doc(db, "usernames", key)).catch(e => { throw tagStep(e, step); });
  if (claimSnap.exists()) throw { code: "name-taken" };
  // 2. Create the Firebase Auth user with the hidden internal email.
  step = "Account creation";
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
    step = "Old name check";
    const legacy = await getDocs(query(collection(db, "users"), where("nickname", "==", nickname), limit(1)));
    if (!legacy.empty) throw { code: "name-taken" };
    step = "ID assignment";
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
      messageCount: 0, weekCount: 0, monthCount: 0, pmCount: 0, // v55: pmCount feeds the user rating (room + PM messages)
      purseBalance: 0, invisibleUntil: null, pmColorUntil: null, // v54: purse starts at $0.00 (admin gives coins); no invisibility / PM colour
      createdAt: serverTimestamp()
    };
    step = "Profile creation";
    await setDoc(doc(db, "users", uid), profile);
    // 4. Claim the name (rules reject the write if the name was just taken).
    step = "Name claim";
    await setDoc(doc(db, "usernames", key), { uid, nickname, username: key, email, createdAt: serverTimestamp() });
    step = "Profile name";
    await updateProfile(cred.user, { displayName: nickname });
    // 5. First ever account becomes admin (one-time claim in meta/adminClaim).
    step = "Admin claim";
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
  // v54: invisibility mode — the user looks offline to everyone
  // (their own client still heartbeats; only the VISIBILITY hides).
  if (isInvisible(u)) return false;
  const seen = tsToDate(u.lastSeen);
  if (!seen) return true;
  return Date.now() - seen.getTime() < 300_000;
}
/* Re-render the user lists every 30s (unchanged in v35 — a local
   re-render from cached data, no Firestore cost), so a user whose
   heartbeat stopped drops off the online list promptly. */
setInterval(() => { if (state.user || state.guest) renderToolbarCounts(); }, 30_000);

onAuthStateChanged(auth, async (user) => {
  hideSplash();
  state.user = user;
  if (!user) { await enterGuestMode(); return; }
  // v57.8: while register() runs, the profile doc does not exist yet
  // (it is created by register() AFTER the Auth user) — so a missing
  // profile here is EXPECTED, not an error. confirmYes sets
  // deferEnterApp while register() runs and enters the app itself
  // afterwards; never sign out here, or register() loses its session
  // and every Firestore write is refused (permission-denied).
  if (state.deferEnterApp) return; // registration in flight; confirmYes enters the app after register() returns
  state.profile = await loadProfile(user.uid);
  if (!state.profile) { // auth exists but no profile doc (shouldn't happen)
    $("authError").textContent = "Profile not found. Please register again.";
    $("authError").hidden = false; await signOut(auth); return;
  }
  if (state.profile.banned) {
    toast("This account has been banned."); await signOut(auth); return;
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
  subscribeNews(); // v54: headline news (the strip rotation)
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
  $("purseAdminSection").hidden = state.profile.role !== "admin"; // v45: admin access lives in Purse
  await ensureAdminPurse(); // v54.1: the admin's balance is $100 (refilled when it runs out)
  $("msgInput").readOnly = false;
  $("msgInput").placeholder = "";
  setOnline(true);
  subscribeLive();
  subscribeDmBadge(); // re-attached on every login + badge computed at once
  subscribeFriends(); // v49: friends subscription only (keeps state.friendIds fresh for the PM filter)
  // v57.2 (Riad 2026-12-09): capture the room I was ALREADY in BEFORE
  // this login's join — joinRoom writes currentRoom on join, and
  // clearCurrentRoom only runs on logout, so a tab close/reopen keeps
  // the stored room. Only post "[joined room]" when actually ARRIVING
  // from elsewhere (another room, first login, or after a proper
  // logout) — NOT on a reload while already in this room, which used
  // to flood the log with a join line on every reload.
  const wasRoom = state.profile && state.profile.currentRoom;
  await joinDefaultRoom(true);
  // v25: AVACS posts "Riad [joined room]" when you enter the app.
  // No room (empty state) → no join line.
  if (state.currentRoom && wasRoom !== state.currentRoomId) {
    try {
      await addDoc(collection(db, "messages"), {
        roomId: state.currentRoomId, type: "system", senderId: state.user.uid,
        roomPublic: !state.currentRoom.locked,
        text: `${state.profile.nickname} [joined room]`,
        createdAt: serverTimestamp()
      });
    } catch (_) { /* the join line is best-effort */ }
  }
  // v57.6: no default panel on entry anymore — Chat rooms is a
  // compact dialog now (Riad 2026-12-10), opened from the toolbar
  // when needed. On entry the user simply sees the chat room view.
}

// Guest mode: watch the public chat without logging in (classic AVACS).
// The login popup stays open over the chat; closing it with the X
// leaves the guest watching. No profile, no presence, no friends.
// Guests always start in the Lobby (never in a locked room left over
// from a previous signed-in session).
async function enterGuestMode() {
  state.guest = true; state.user = null; state.profile = null;
  // v46: stop the signed-in DM listeners — otherwise they die with
  // permission-denied on sign-out and toast an error at a guest.
  if (state.unsubDmLog) { state.unsubDmLog(); state.unsubDmLog = null; }
  if (state.dmBadgeUnsub) { state.dmBadgeUnsub(); state.dmBadgeUnsub = null; }
  dmPopupDisarm(); // v57.12: drop the per-chat incoming-PM popup listeners
  $("appView").hidden = false; $("meBox").hidden = true;
  $("adminToolBtn").hidden = true; $("announceBtn").hidden = true;
  $("purseAdminSection").hidden = true; // v45: no admin access for guests
  $("msgInput").readOnly = true;
  $("msgInput").placeholder = "";
  subscribeLive();
  await joinDefaultRoom(true);
  // v57.6: no default panel on entry (see enterApp) — the guest
  // simply sees the chat room view; Chat rooms opens from the toolbar.
  openAuthOverlay();
}

/* ---------- Auth form wiring: classic AVACS CONNECT ---------- */
// v57.8: true ONLY while register() runs — the auth-state listener
// must not auto-enter before register() creates the profile doc.
// There is no setup screen any more (registration goes straight
// into the app + Profile dialog); confirmYes clears this flag itself.
state.deferEnterApp = false;
state.pendingConnect = null;   // { nickname, password } waiting on the confirm

function showAuthForm(id) {
  $("connectForm").hidden = id !== "connectForm";
  // The X closes the login popup (guest mode).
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
  hideAuthMsg(); setAuthLoading("Connecting...");
  try {
    // v46: a numeric input is a User ID (brId) — a nickname must still
    // be 3–20 chars, but "1" is a valid ID.
    if (!/^\d+$/.test(nickname) && !validNickname(nickname)) throw { code: "bad-name" };
    if (!password) throw { code: "auth/weak-password" };
    await setPersistence(auth, browserLocalPersistence);
    // v46 (revised): resolve ALL candidates — claim (nickname) first,
    // then the brId doc — and try the typed password against each in
    // order until one succeeds. The password disambiguates a collision
    // (a nickname that IS another user's UID number): both users log
    // in with the same number + their own password.
    const targets = await resolveLoginTargets(nickname);
    if (!targets.length) {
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
    let signedIn = false;
    let lastErr = null;
    for (const t of targets) {
      const loginEmail = t.email;
      if (!loginEmail) continue;
      try {
        await signInWithEmailAndPassword(auth, loginEmail, password);
        signedIn = true;
        break;
      } catch (err) {
        lastErr = err;
        // v40: the doc e-mail can be stale after a verified e-mail
        // change (the sync never ran) — retry with the pending address,
        // which is the new Auth e-mail once the link was clicked. On
        // success, fix the doc so the next login works first try. A
        // wrong password still fails both attempts.
        const pending = t.pendingEmail;
        if (pending && isRealEmail(pending) && pending !== loginEmail
            && err && (err.code === "auth/invalid-credential" || err.code === "auth/user-not-found")) {
          try {
            await signInWithEmailAndPassword(auth, pending, password);
            signedIn = true;
            const uid = t.uid;
            if (uid) {
              try {
                await updateDoc(doc(db, "users", uid), { email: pending, pendingEmail: null });
                mergeOwnProfile({ email: pending, pendingEmail: null });
              } catch (_) { /* syncAuthEmail repairs it on the auth-state path */ }
            }
            break;
          } catch (err2) {
            lastErr = err2;
          }
        }
      }
    }
    if (!signedIn) throw lastErr || { code: "name-not-found" };
    // onAuthStateChanged enters the app (profile + chats restored).
  } catch (err) {
    setAuthLoading(null);
    // Wrong password for a known nick → the AVACS "Invalid password" popup.
    if (err && (err.code === "auth/wrong-password" || err.code === "auth/invalid-credential")) {
      $("invalidPwNick").textContent = nickname;
      openModal("invalidPwModal");
      return;
    }
    showAuthError("Login failed: " + friendlyAuthError(err));
  }
});
// v57.8: after a successful registration, enter the app at once and
// open the Profile dialog on top — AVACS takes a new user straight
// into their profile (Riad 2026-12-10). No setup form, no captcha;
// register() already wrote sensible defaults and every field is
// editable from the Profile table. Existing-user login does NOT
// open the Profile — this auto-open is registration-only.
async function enterAfterRegistration() {
  await enterApp();
  openMyProfile();
}
// v37: YES on "New user?" creates the account DIRECTLY with the
// nick + password already typed in the Registration popup — no separate
// "Create account" form. The claim check already ran in the connectForm
// submit (an existing nick signs in instead), so one-name-one-account
// is untouched: register() + the usernames claim + rules enforce it.
$("confirmYes").addEventListener("click", async () => {
  closeModals();
  const { nickname, password } = state.pendingConnect || {};
  hideAuthMsg(); setAuthLoading("Creating account...");
  try {
    if (!nickname || !password) throw { code: "bad-name" };
    await setPersistence(auth, browserLocalPersistence);
    state.deferEnterApp = true; // register() in flight — the auth listener must not auto-enter yet
    const profile = await register(nickname, password);
    state.profile = profile;
    setAuthLoading(null);
    state.deferEnterApp = false;
    await enterAfterRegistration(); // v57.8: straight into the room + Profile dialog (AVACS)
    toast("Welcome! Your account has been created.");
  } catch (err) {
    state.deferEnterApp = false;
    setAuthLoading(null);
    showAuthForm("connectForm");
    showAuthError("Could not create account: " + friendlyAuthError(err));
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

function friendlyAuthError(err) {
  const map = {
    "bad-name": "Name must be 3-20 characters, without @ or /.",
    "name-taken": "This name is already taken. Choose another name.",
    "name-not-found": "No account with this name. Create an account first.",
    "password-mismatch": "The two passwords do not match. Try again.",
    "id-failed": "Could not assign an ID — please try again.",
    "auth/email-already-in-use": "This name is already taken.",
    "auth/weak-password": "Password must be at least 6 characters.",
    "auth/user-not-found": "No account with this name.",
    "auth/wrong-password": "Wrong password.",
    "auth/invalid-credential": "Name or password is wrong.",
    "auth/requires-recent-login": "Please log in again and try.",
    "auth/too-many-requests": "Too many attempts — please try again in a while."
  };
  return map[err.code] || err.message;
}

/* ---------- Profile settings (v45) ----------
   The Settings panel's profile form + password form are GONE — their
   fields already live in the Profile table (Nick color, Gender, City,
   Personal, Password rows), so the forms were pure duplication. The
   one field with no Profile-table row is `status` (online/busy/away/
   invisible): it now stays at its registration value (default
   "online"; AVACS's own profile has no status editor either). `age`
   stays editable: the Personal editor's birthday save computes it
   (see ageFromBirthday, by the birthday handler). The registration
   setup form is gone (v57.8 — AVACS takes a new user straight into
   the Profile dialog, where every field is editable). */

/* ============================================================
   v45 — AVACS Settings table (video 7).
   The Settings panel is a two-column TABLE (grey label /
   pale-yellow value, selected row blue) with a lavender "Settings"
   header + X and bottom "Change" / "Main menu" pills — the same
   row look as the Profile table. Rows in AVACS order: Change user,
   Accept Private Messages, Color in chat. (v45 also had our Private
   Chat inbox row here — NOT an AVACS option, kept so DMs stayed
   reachable; v56.3 removed it per Riad, DMs stay reachable via
   Community → Incoming/Outgoing messages and the Chat menu.)
   Tapping a row selects it AND opens its editor (like the Profile
   table); "Change" opens the editor for the selected row; "Main
   menu" closes the panel. The v44 menu + Account / My Profile /
   Change Password sub-views are gone, and Sound is gone entirely
   (Riad: "সাউন্ড আপতত না" — not for now).
   New users-doc fields: pmFilter ("all" | "contacts", default
   "all") and chatColor (hex, default the app text colour). Both
   are self-updatable under the v28 rules (only role/banned/uid/
   brId/createdAt are forbidden), so no rules change is needed.
   ============================================================ */
const DEFAULT_CHAT_COLOR = "#1C1C1C"; // body --text: the app's default message-text colour
function chatColorOf(p) {
  if (p && p.chatColor && /^#[0-9a-fA-F]{6}$/.test(p.chatColor)) return p.chatColor.toUpperCase();
  return DEFAULT_CHAT_COLOR;
}
function pmFilterLabel(pmFilter) {
  return ((pmFilter || myDoc().pmFilter) === "contacts") ? "from Contact Book" : "from All";
}
let settingsSelected = "changeUser"; // AVACS f_010 highlights "Change user"
// v46: `overrides` carries a value just saved by Apply — the row shows
// it at once. The users listener rebuilds state.usersById from
// snapshots, and a stale snapshot can briefly overwrite the local
// merge after a save, so the Apply render must not depend on the
// possibly-stale cache for the value it just wrote.
function renderSettingsTable(overrides = {}) {
  const me = myDoc();
  // v56.3 (Riad 2026-12-09): the "Private Chat" inbox row is REMOVED
  // from Settings — it was not an AVACS option (kept in v45 so DMs
  // stayed reachable). DMs are still reachable via Community →
  // Incoming/Outgoing messages and via the Chat menu.
  const rows = [
    { key: "changeUser", label: "Change user", value: "" },
    { key: "pmFilter", label: "Accept Private Messages", value: pmFilterLabel(overrides.pmFilter) },
    { key: "chatColor", label: "Color in chat", value: overrides.chatColor ? chatColorOf({ chatColor: overrides.chatColor }) : chatColorOf(me) }
  ];
  $("settingsTable").innerHTML = rows.map(r => `
    <button type="button" class="profile-row ${settingsSelected === r.key ? "selected" : ""}" data-set="${r.key}">
      <span class="sf-label">${esc(r.label)}</span><span class="sf-value">${esc(r.value)}</span></button>`).join("");
  $("settingsTable").querySelectorAll(".profile-row").forEach(row => row.addEventListener("click", () => {
    settingsSelected = row.dataset.set;
    renderSettingsTable(); // refresh the highlight, then open the editor
    openSettingsEditor(settingsSelected);
  }));
}
function openSettingsEditor(key) {
  if (key === "changeUser") openLogoutConfirm();
  else if (key === "pmFilter") openPmFilterModal();
  else if (key === "chatColor") openChatColorModal();
}
$("settingsChangeBtn").addEventListener("click", () => openSettingsEditor(settingsSelected));
// v57.6: "Main menu" closes the Settings dialog (was hidePanel for the panel view).
$("settingsMainMenuBtn").addEventListener("click", closeModals);
// v57.6: the old Settings inner X is gone (the dialog's X is data-close).

/* ---------- Change user — "Are you sure log out?" (AVACS) ----------
   Yes signs out (the auth overlay / login popup returns); No closes
   the dialog and stays logged in. */
function openLogoutConfirm() { openModal("logoutConfirmModal"); }
$("logoutConfirmYes").addEventListener("click", async () => {
  closeTopModal(); setOnline(false); clearCurrentRoom(); await signOut(auth);
});
$("logoutConfirmNo").addEventListener("click", closeTopModal);

/* ---------- Accept Private Messages — "Choose PM filter" (AVACS) --
   TWO options only (Riad: the middle rating one is not needed — the
   rating system does not exist yet): "Accept from All users" +
   "Accept from Contact Book only". Apply saves pmFilter to the users
   doc. "Contact Book" = the friends list. */
let pmFilterDraft = "all";
function openPmFilterModal() {
  pmFilterDraft = (myDoc().pmFilter === "contacts") ? "contacts" : "all";
  renderPmFilterOptions();
  openModal("pmFilterModal", { stack: true });
}
function renderPmFilterOptions() {
  const opts = [
    { value: "all", label: "Accept from All users" },
    { value: "contacts", label: "Accept from Contact Book only" }
  ];
  $("pmFilterOptions").innerHTML = opts.map(o => `
    <button type="button" class="search-opt ${pmFilterDraft === o.value ? "selected" : ""}" data-val="${o.value}">${esc(o.label)}</button>`).join("");
  $("pmFilterOptions").querySelectorAll(".search-opt").forEach(b => b.addEventListener("click", () => {
    pmFilterDraft = b.dataset.val; renderPmFilterOptions();
  }));
}
$("pmFilterApplyBtn").addEventListener("click", async () => {
  closeTopModal();
  if (await saveProfileField({ pmFilter: pmFilterDraft }, "Private message filter saved.")) renderSettingsTable({ pmFilter: pmFilterDraft });
});

/* ---------- Color in chat — "Choose your color" (AVACS) ----------
   Same pattern as the v38 nick-colour picker (own ids so both pickers
   can live side by side): THREE VERTICAL R/G/B sliders + tall preview
   column, Apply / by RGB below. "by RGB" opens the black "Enter
   RGB-value" dialog (video 7 f_060) via the shared field dialog.
   Apply saves chatColor — the colour of the user's own message TEXT
   in rooms and DMs; the NAME keeps its own colour (nickColor/hash). */
let chatColorDraft = DEFAULT_CHAT_COLOR;
function openChatColorModal() {
  setChatColorInputs(chatColorOf(myDoc()));
  openModal("chatColorModal", { stack: true });
}
function setChatColorInputs(hex) {
  const { r, g, b } = hexToRgb(hex);
  $("chatColorR").value = r; $("chatColorG").value = g; $("chatColorB").value = b;
  updateChatColorPreview();
}
function updateChatColorPreview() {
  const r = +$("chatColorR").value, g = +$("chatColorG").value, b = +$("chatColorB").value;
  chatColorDraft = rgbToHex(r, g, b);
  $("chatColorRVal").textContent = r; $("chatColorGVal").textContent = g; $("chatColorBVal").textContent = b;
  $("chatColorPreviewSwatch").style.background = chatColorDraft;
  $("chatColorPreviewHex").textContent = chatColorDraft;
}
["chatColorR", "chatColorG", "chatColorB"].forEach(id => $(id).addEventListener("input", updateChatColorPreview));
$("chatColorByRgbBtn").addEventListener("click", () => {
  openFieldDialog({
    title: "Enter RGB-value", type: "text", value: chatColorDraft.slice(1), maxLength: 6,
    okLabel: "Apply", cancelLabel: "Cancel",
    onOk: (v) => {
      const hex = (v || "").trim().replace(/^#/, "");
      if (!/^[0-9a-fA-F]{6}$/.test(hex)) { toast("Enter a valid RGB value — e.g. 465152."); return; }
      closeTopModal();
      setChatColorInputs("#" + hex.toUpperCase());
    }
  });
});
$("chatColorApplyBtn").addEventListener("click", async () => {
  closeTopModal();
  if (await saveProfileField({ chatColor: chatColorDraft }, "Chat color changed.")) renderSettingsTable({ chatColor: chatColorDraft });
});

/* ---------- PM filter enforcement ----------
   v51: a user with pmFilter "contacts" accepts private messages
   from the people in their OWN one-sided `contacts` array (the
   Contacts book) — NOT from the mutual `friends` collection any
   more (v45 used friends; Riad's Community spec makes the filter
   follow the Contacts book). The gate lives in openDm (new
   conversations) + sendDm (re-check). The `friends` collection +
   refreshFriendIds stay (harmless, no longer the filter source). */
async function isFriend(uid) {
  if (!state.user || !uid || uid === state.user.uid) return false;
  if (!state.friendIds) {
    // Friends list not loaded yet (first seconds after login) — load it once.
    try {
      const snap = await getDocs(query(collection(db, "friends"), where("members", "array-contains", state.user.uid)));
      state.friendIds = new Set(snap.docs.flatMap(d => d.data().members).filter(id => id !== state.user.uid));
    } catch (_) { state.friendIds = new Set(); }
  }
  return state.friendIds.has(uid);
}
/* Is `uid` in `ownerUid`'s one-sided Contacts book? Users docs are
   publicly readable, so the live cache (subscribeUsers) usually
   answers it; the getDoc fallback covers a stale cache. */
async function isContactOf(ownerUid, uid) {
  if (!ownerUid || !uid || ownerUid === uid) return false;
  const owner = state.usersById[ownerUid];
  if (owner && Array.isArray(owner.contacts)) return owner.contacts.includes(uid);
  try {
    const snap = await getDoc(doc(db, "users", ownerUid));
    const data = snap.exists() ? snap.data() : null;
    return !!(data && Array.isArray(data.contacts) && data.contacts.includes(uid));
  } catch (_) { return false; }
}
/* Has `recipientUid` put `senderUid` on their one-sided ignore-list?
   The check is on the RECIPIENT's list (did the recipient ignore
   ME?), never on the sender's. Same cache-then-getDoc pattern. */
async function isIgnoredBy(recipientUid, senderUid) {
  if (!recipientUid || !senderUid || recipientUid === senderUid) return false;
  const r = state.usersById[recipientUid];
  if (r && Array.isArray(r.ignored)) return r.ignored.includes(senderUid);
  try {
    const snap = await getDoc(doc(db, "users", recipientUid));
    const data = snap.exists() ? snap.data() : null;
    return !!(data && Array.isArray(data.ignored) && data.ignored.includes(senderUid));
  } catch (_) { return false; }
}
/* My own one-sided lists (missing field = empty — registration
   never writes them). */
function isMyContact(uid) {
  const me = myDoc();
  return !!me && Array.isArray(me.contacts) && me.contacts.includes(uid);
}
function isMyIgnored(uid) {
  const me = myDoc();
  return !!me && Array.isArray(me.ignored) && me.ignored.includes(uid);
}
async function pmAllows(peer) {
  if (!peer || peer.pmFilter !== "contacts") return true;
  return isContactOf(peer.uid, state.user.uid);
}
/* AVACS "Can't send" popup (video 10): the peer added me to their
   ignore list, so I cannot write them a private message or send
   them files. */
function showCantSend() {
  openInfoModal({
    title: "Can't send",
    text: "You can not write private message or send files to this user since this user added you to his ignore list",
    closeLabel: "Close"
  });
}

/* ============================================================
   ROOMS
   ============================================================ */
function subscribeRooms() {
  onSnapshot(query(collection(db, "rooms"), orderBy("createdAt")), (snap) => {
    state.roomsLoaded = true; // v48: joinDefaultRoom waits for this, not for a room count
    state.rooms = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    // v54: keep the current room's live doc (its background colour
    // can change while I am in it) and re-apply the background.
    if (state.currentRoomId) {
      const cur = state.rooms.find(r => r.id === state.currentRoomId);
      if (cur) state.currentRoom = cur;
    }
    applyRoomBackground();
    renderRoomsPanel(); // v49: the sidebar room list is gone — the panel is the only room list
  }, (err) => {
    console.error("rooms listener:", err);
    toast("Rooms could not be loaded: " + (err.code || err.message));
  });
}

/* v49: the sidebar room list (renderRoomLists + the "Search rooms"
   field) is GONE — Riad: the Chat rooms panel already has rooms, so
   the sidebar needs none. Rooms live ONLY in the Chat rooms panel
   (renderRoomsPanel), and room switching happens there. The current
   room's name/desc are shown in the top strip. */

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

async function joinRoom(roomId, initial = false, opts = {}) {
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
  // On phones, close the panel drawer so the chat itself is visible.
  if (window.innerWidth <= 900) hidePanel();
  const prevId = state.lastRoomId;
  state.currentRoomId = roomId;
  state.currentRoom = room;
  applyRoomBackground(); // v54: the room's background colour (if its owner set one)
  // v48: track which room I am in (powers "Who in the room" + the
  // M/F counts in the rooms panel). One write per join; guests have
  // no profile doc, so they are not tracked (and not counted).
  if (state.user && !state.guest) {
    updateDoc(doc(db, "users", state.user.uid), { currentRoom: roomId }).catch(() => {});
  }
  // v27: no room header row any more (AVACS has none) — the room is
  // named by the "[moved to room ...]" system lines and the rooms panel.
  renderRoomsPanel(); // v49: the sidebar room list is gone; the panel is the only room list

  // v57.11: AVACS parity — when moving rooms (not on first join),
  // the OLD room gets "{nick} [moved to room 'X']" (a clickable room
  // link for the people left behind, so they see where you went and
  // can follow) and the NEW room gets "{nick} [joined room]".
  // Before v57.11 the moved line went to the NEW room instead (backwards
  // vs AVACS) and nothing was posted to the old room at all. Guests
  // never write: there is no user to attribute the line to.
  // v57.7: a fresh room creation suppresses BOTH lines — AVACS shows
  // "[created room]" + "[joined room]" instead (the create flow posts
  // those itself, so suppressMoveLine must skip both, not just one).
  if (!initial && prevId && prevId !== roomId && state.user && !opts.suppressMoveLine) {
    const oldRoom = state.rooms.find(r => r.id === prevId);
    try {
      await addDoc(collection(db, "messages"), {
        roomId: prevId, type: "system", senderId: state.user.uid, roomPublic: oldRoom ? !oldRoom.locked : true,
        text: `${state.profile.nickname} [moved to room '${room.nameBn || room.name}']`,
        targetRoomId: roomId,
        createdAt: serverTimestamp()
      });
    } catch (_) { /* the moved line is best-effort */ }
    try {
      await addDoc(collection(db, "messages"), {
        roomId, type: "system", senderId: state.user.uid, roomPublic: !room.locked,
        text: `${state.profile.nickname} [joined room]`,
        createdAt: serverTimestamp()
      });
    } catch (_) { /* the join line is best-effort */ }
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
    toast("Chat could not be loaded: " + (err.code || err.message));
  });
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
      // the name keeps its colour, the bracket part is green (video).
      // v55.1: the name is a .sender span (not a plain <b>) so tapping
      // it opens the Chat menu, exactly like a regular message name —
      // the .sender click binding below covers it, and its `if (u)`
      // guard does nothing when the user is not in the cache.
      // v57.11: a "[moved to room 'X']" bracket is a ROOM LINK — the
      // bracket is a .sys-room-link span (tapping it opens the AVACS
      // "Choose action" dialog: Go to room / About room / Menu).
      // "[joined room]" and "[created room]" stay plain .sys-rest.
      const cut = (m.text || "").indexOf(" [");
      const namePart = cut > 0 ? m.text.slice(0, cut) : (m.text || "");
      const restPart = cut > 0 ? m.text.slice(cut + 1) : "";
      const movedName = parseMovedRoomName(restPart);
      const movedTarget = movedName ? resolveMovedRoom(m.targetRoomId, movedName) : null;
      const restHtml = !restPart ? "" : movedName
        ? ` <span class="sys-room-link" data-room-id="${movedTarget ? esc(movedTarget.id) : ""}" data-room-name="${esc(movedName)}">${esc(restPart)}</span>`
        : ` <span class="sys-rest">${esc(restPart)}</span>`;
      return `<div class="line sys${newCls}${latestCls}">${avatarSvg(sender)}${crownSvg(sender)}<span class="sender" data-uid="${m.senderId}" style="color:${colorOf(sender)}">${esc(namePart)}</span>${restHtml}</div>`;
    }
    const sender = state.usersById[m.senderId] || { nickname: "?", color: "#333" };
    const body = m.imageUrl
      ? `<img class="chat-img" src="${esc(m.imageUrl)}" alt="Photo">`
      : renderSmileys(m.text);
    // v45: the message TEXT shows in the sender's chosen chat colour
    // (their chatColor, or the app default); the NAME keeps its own
    // colour (nickColor / hash colour) above.
    return `<div class="line${newCls}${latestCls}">${avatarSvg(sender)}${crownSvg(sender)}<span class="sender" data-uid="${m.senderId}" style="color:${colorOf(sender)}">${esc(sender.nickname)}</span> <span style="color:${chatColorOf(sender)}">${body}</span></div>`;
  }).join("");
  state.renderedMsgIds = new Set(messages.map(m => m.id));
  if (isInitial) {
    log.classList.remove("room-swap"); void log.offsetWidth; log.classList.add("room-swap");
  }
  // v55: tapping a name in the room opens the AVACS "Chat menu"
  // (not the small profile popup — that is the "Information" item
  // inside the menu now).
  log.querySelectorAll(".sender").forEach(el => el.addEventListener("click", () => {
    const u = state.usersById[el.dataset.uid];
    if (u) openSearchProfile(u);
  }));
  // v57.11: tapping a "[moved to room 'X']" room link opens the AVACS
  // "Choose action" dialog (Go to room / About room / Menu) for that
  // room. The room is resolved at tap time (id first, then name) so a
  // room renamed after the line was written still resolves.
  log.querySelectorAll(".sys-room-link").forEach(el => el.addEventListener("click", () => {
    openMovedRoomActions(el.dataset.roomId, el.dataset.roomName);
  }));
  log.scrollTop = log.scrollHeight;
}

/* ---------- Sending messages ---------- */
async function sendMessage() {
  if (!state.user || state.guest) return requireLogin();
  const text = $("msgInput").value.trim();
  if (!text) return;
  if (!state.currentRoom) { toast("Rooms are still loading, please try again shortly."); return; }
  if (state.profile.suspendedUntil && state.profile.suspendedUntil.toDate() > new Date()) {
    return toast("Your account is temporarily suspended.");
  }
  // v55: READ-ONLY — a user set read-only in this room cannot post.
  if (isReadOnly(state.currentRoom, state.user.uid)) {
    return toast("You are in 'Read only' mode in this room.");
  }
  // v55: ANTIFLOOD — while it is on (60 minutes from when it was
  // turned on), users with less than 1000 total messages cannot post
  // in this room. There is no "Unconfirmed" status system, so every
  // user counts as confirmed — the gate is effectively <1000 msgs.
  if (antifloodActive(state.currentRoom) && userRatingOf(myDoc()) < 1000) {
    return toast("Antiflood is on: you need 1000 messages to post in this room.");
  }
  // Simple anti-spam: block identical message sent twice in a row quickly.
  if (sendMessage._last === text && Date.now() - sendMessage._lastAt < 5000) return toast("Don't send the same message repeatedly.");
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
    toast("Message could not be sent: " + (err.code || err.message));
    return;
  }
  try {
    await updateDoc(doc(db, "users", state.user.uid), {
      messageCount: increment(1), weekCount: increment(1), monthCount: increment(1)
    });
    mergeOwnProfile({
      messageCount: (myDoc().messageCount || 0) + 1,
      weekCount: (myDoc().weekCount || 0) + 1,
      monthCount: (myDoc().monthCount || 0) + 1
    });
  } catch (_) { /* message counts are best-effort */ }
  // v55: count this message toward the ROOM's total (the room rating
  // = total messages / 1000). Atomic increment(1) — no read-then-
  // write race. Best-effort: a failed room count never blocks the
  // send, and the local room copy is updated so the panel/About
  // re-sort at once.
  try {
    await updateDoc(doc(db, "rooms", state.currentRoomId), { messageCount: increment(1) });
    const room = state.rooms.find(r => r.id === state.currentRoomId);
    if (room) room.messageCount = (Number(room.messageCount) || 0) + 1;
  } catch (_) { /* room count is best-effort */ }
  // v28: prune old messages after a successful send, fire-and-forget.
  pruneRoom(state.currentRoomId);
}
$("sendBtn").addEventListener("click", sendMessage);
$("msgInput").addEventListener("keydown", (e) => { if (e.key === "Enter") sendMessage(); });

// v57.10: the typing indicator ("X is typing...") is removed entirely —
// no typing subscription, no typing write, no typing bar. The msgInput
// focus handler below is the guest guard, NOT typing, so it stays.
$("msgInput").addEventListener("focus", () => { if (state.guest || !state.user) openAuthOverlay(); });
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
$("addSmileyBtn").addEventListener("click", () => {
  smileyInsertTarget = "msgInput";
  smileyReturnModal = "msgModal";
  openModal("smileyModal");
});

/* ---------- v25: "Choose smiley" picker ----------
   v51: the picker inserts into the room composer by default, or
   into the DM composer ("Message to X") when THAT opened it —
   smileyInsertTarget / smileyReturnModal say which input + modal
   to return to. */
let selectedSmiley = null;
let smileyInsertTarget = "msgInput";
let smileyReturnModal = "msgModal";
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
  if (!selectedSmiley) { toast("Choose a smiley first."); return; }
  $(smileyInsertTarget).value += selectedSmiley; // codes go in as text, e.g. ":1867:"
  closeModals();
  openModal(smileyReturnModal);
  $(smileyInsertTarget).focus();
  smileyInsertTarget = "msgInput";
  smileyReturnModal = "msgModal";
});
$("smileyCloseAllBtn").addEventListener("click", () => {
  selectedSmiley = null;
  smileyInsertTarget = "msgInput";
  smileyReturnModal = "msgModal";
  closeModals();
});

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
/* v49: the create form is opened ONLY from the list views' Menu
   (roomMenuCreateBtn) — the sidebar / main-panel "+ New room"
   buttons are gone (Riad: AVACS has none there). */
$("newRoomLocked").addEventListener("change", (e) => { $("newRoomPwWrap").hidden = !e.target.checked; });
$("createRoomForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (requireLogin()) return;
  // v57.7: Amateur rating (500+) required (defense in depth — the
  // Menu button already gates, but the form must refuse too).
  if (!canCreateRoom()) return showCreateRoomBlocked();
  const name = $("newRoomName").value.trim();
  const locked = $("newRoomLocked").checked;
  // v57.12: a locked (private) room needs a real password — without
  // this, sha256("") would be stored and anyone could enter with an
  // empty password.
  if (locked && $("newRoomPw").value.length < 4) { toast("Enter a password of at least 4 characters for a private room."); return; }
  try {
    // v48: Room IDs are sequential numbers in creation order — the
    // next ID comes from meta/counters.roomCount (the HIGHEST
    // ASSIGNED roomId, NOT a room count — same principle as the
    // userCount BR-ID counter; the transaction serialises creators).
    // No rules change: meta/counters is writable by any signed-in
    // user, and rooms create only requires ownerId == my uid.
    const roomId = await runTransaction(db, async (tx) => {
      const ref = doc(db, "meta", "counters");
      const snap = await tx.get(ref);
      const next = ((snap.exists() && typeof snap.data().roomCount === "number") ? snap.data().roomCount : 0) + 1;
      tx.set(ref, { roomCount: next }, { merge: true });
      return next;
    });
    const room = {
      name, nameBn: name,
      category: $("newRoomCategory").value, desc: $("newRoomDesc").value.trim(),
      locked, builtin: false, ownerId: state.user.uid, creatorId: state.user.uid,
      moderators: [], language: "English", type: locked ? "Private" : "Public",
      roomId,
      passwordHash: locked ? await sha256($("newRoomPw").value) : null,
      messageCount: 0, // v55: total room messages — the room rating (messages / 1000)
      createdAt: serverTimestamp(), memberCount: 0
    };
    const refDoc = await addDoc(collection(db, "rooms"), room);
    const newRoom = { ...room, id: refDoc.id };
    // v57.7 (AVACS): the new room joins the creator's favourites
    // (best-effort — creation still succeeds if this fails).
    try {
      await updateDoc(doc(db, "users", state.user.uid), { favRooms: arrayUnion(refDoc.id) });
      mergeOwnProfile({ favRooms: [...(myDoc().favRooms || []), refDoc.id] });
    } catch (_) { /* best-effort */ }
    // v57.7: AVACS posts "{nick} [created room]" + "{nick} [joined room]"
    // when a room is created. Both are posted before joining so they
    // are in the log when the room loads.
    await postRoomSystemMessage(newRoom, `${state.profile.nickname} [created room]`);
    await postRoomSystemMessage(newRoom, `${state.profile.nickname} [joined room]`);
    closeModals();
    // Join (the "[moved to room]" line is suppressed — a fresh
    // creation shows "[joined room]" instead, like AVACS).
    await joinRoom(refDoc.id, false, { suppressMoveLine: true });
    // v57.7: AVACS "Room created" dialog. The user is already in the
    // new room (the log shows the lines while the dialog is up, as in
    // AVACS), so OK and the X both just close it. Public wording is
    // exact AVACS; the private wording is a parallel adaptation.
    openInfoModal({
      title: "Room created",
      text: locked
        ? `You created room "${name}". Only invited users can enter your room. Room added to your favourites room list`
        : `You created room "${name}" accessible for everyone. You can invite users here. Any user can enter your room without invitation. Room added to your favourites room list`,
      closeLabel: "OK"
    });
  } catch (err) {
    toast("Room could not be created: " + (err.code || err.message));
  }
});

/* ============================================================
   v48 — AVACS CHAT ROOMS PANEL (measured from Riad's video 9, ~30s):
   "Chat rooms" panel — 3 top rooms, Favourites rooms (Where I am
   owner / Where I am moderator / Which I created + my favourited
   rooms), Public, Private (top 7 inline), Find by Room ID + Enter.
   Tapping a room opens the About room popup; More opens More
   actions; Find queries by numeric Room ID.
   v49 (Riad's 2026-12-06 correction): the main panel has ONLY a
   single centered "Enter" pill at the bottom — no "+ New room", no
   "Enter in room", no "Menu" (AVACS has none there); the sidebar
   Rooms section has no "+ New room" either. "Enter in room" + "Menu"
   live in the list views (Public / Private / filter lists); Menu
   opens a small menu with "Create a new room" — the ONLY
   room-creation entry point. "Enter" enters the selected room
   (default: the top room).
   Room IDs are sequential numbers in creation order (meta/counters
   .roomCount = the HIGHEST ASSIGNED roomId, same principle as the
   userCount BR-ID counter). The default room is the "Community room"
   (doc id "community", Room ID 1, owner Administrator); fallback is
   the lowest roomId; no rooms at all shows an empty state (never
   auto-creates). OMITTED (no such systems yet): Vote! / Votes
   statistics, List of moderators, In "Read only" mode, Room bot —
   they come with the Rating/moderator systems. No country grouping
   (Riad: not needed).
   The room-list counts "M/F" are MALE/FEMALE currently in the room
   (the only reading fitting the video's "1/2" and "37/23", and the
   About popup confirms AVACS tracks Male/Female now per room).
   Counts cover SIGNED-IN users only: guests have no profile doc, so
   they cannot be tracked (and are not counted).
   ============================================================ */
const ROOM_PAGE_SIZE = 20;
const LOCK_SVG = `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>`;

function visibleRooms() { return state.rooms.filter(r => !(state.guest && r.locked)); }
function roomDisplayName(r) { return r.nameBn || r.name; }
function roomTypeLabel(r) { return r.locked ? "Private" : "Public"; }
/* Online users currently in the room (users doc currentRoom, written
   on every joinRoom). Gender "" / "other" counts in neither half —
   same as the header M/F capsule. */
function roomOccupants(roomId) {
  const occ = Object.values(state.usersById).filter(u => u.currentRoom === roomId && isOnline(u));
  return {
    male: occ.filter(u => u.gender === "male").length,
    female: occ.filter(u => u.gender === "female").length,
    users: occ
  };
}
function roomMF(roomId) { const o = roomOccupants(roomId); return `${o.male}/${o.female}`; }
function roomOccupantCount(roomId) { const o = roomOccupants(roomId); return o.male + o.female; }

/* ============================================================
   v55 — AVACS CHAT MENU + ABOUT ROOM + MORE ACTIONS (Riad
   2026-12-09, video 12). Clicking a user's name in the room opens
   the AVACS "Chat menu" (13 items, see SEARCH_PROFILE_ACTIONS);
   About room gains a Rating row; the More menu gains the AVACS
   moderator / read-only / owner items; rooms rank by rating.
   Rating = total messages / 1000, 3 decimals (999 msgs = 0.999,
   1000 = 1.0, 1010 = 1.010). A room's total message count is kept
   on the room doc (`messageCount`, incremented once per sent
   message — best-effort, atomic `increment(1)`); a user's rating
   is room messages + private messages (`messageCount` + `pmCount`
   on the users doc). Rank names added in v57 (Riad's ladder,
   2026-12-09) — see RATING_RANKS below.
   ============================================================ */
/* A user's rating: room messages sent + private messages sent. */
function userRatingOf(u) { return (u && (Number(u.messageCount) || 0)) + (u && (Number(u.pmCount) || 0)); }
/* v57 — Rating rank names (Riad 2026-12-09): the ladder he gave:
   0-499 Novice, 500-1999 Amateur, 2000-4999 Company keeper,
   5000-24999 Hunter, 25000-99999 Veteran, 100000-199999 Elder,
   200000-299999 Long Liver, 300000+ Neo. Matches the two AVACS
   data points seen earlier: Novice at 117, Veteran at 53773. */
const RATING_RANKS = [
  { min: 0, name: "Novice" },
  { min: 500, name: "Amateur" },
  { min: 2000, name: "Company keeper" },
  { min: 5000, name: "Hunter" },
  { min: 25000, name: "Veteran" },
  { min: 100000, name: "Elder" },
  { min: 200000, name: "Long Liver" },
  { min: 300000, name: "Neo" }
];
function rankNameOf(rating) {
  let name = "Novice";
  for (const r of RATING_RANKS) if (rating >= r.min) name = r.name;
  return name;
}
/* "Novice [117]" — the rank name + count form AVACS shows. */
function ratingLabelOf(u) {
  const n = userRatingOf(u);
  return `${rankNameOf(n)} [${n}]`;
}
/* v57.7 (Riad 2026-12-10, AVACS video): only users with the Amateur
   rating or higher (500+ messages) may create a room. Admins are
   exempt so Riad is never locked out. Client-side only, like the
   ban enforcement — the rules already allow any signed-in user to
   create a room, so the gate lives here, not in firestore.rules. */
function canCreateRoom() {
  if (!state.user || state.guest) return false;
  if (state.profile && state.profile.role === "admin") return true;
  return userRatingOf(state.profile) >= 500;
}
function showCreateRoomBlocked() {
  // v57.7: AVACS "Low rating" dialog — EXACT AVACS wording from Riad's
  // video 1 (frames 7-9): title "Low rating" (with the info icon),
  // text `You must have at minimum rating "Amateur" to create room`,
  // Close (left) + OK (right) pills, both just close the dialog.
  // (The earlier informative version with the user's current rating
  // was replaced — the AVACS text is the bar Riad judges by.)
  openInfoModal({
    title: "ℹ️ Low rating",
    text: `You must have at minimum rating "Amateur" to create room`,
    primaryLabel: "Close",
    closeLabel: "OK"
  });
}
/* A room's rating: total room messages / 1000, 3 decimals. */
function roomRatingOf(room) { return (Number(room && room.messageCount) || 0) / 1000; }
function fmtRoomRating(room) { return roomRatingOf(room).toFixed(3); }
/* Room manager = creator, moderator or owner (the only roles that
   may set users read-only / turn antiflood on-off). Owner/admin =
   the only roles that may change a room (owner, type, name,
   language, background, moderators). */
function isRoomManager(room, uid) {
  if (!room || !uid) return false;
  return room.creatorId === uid || room.ownerId === uid || (room.moderators || []).includes(uid);
}
/* v57.4: who may set/withdraw read-only — room creator, owner,
   moderator, admin, or a Super Moderator (Riad 2026-12-10: SM gets
   read-only power). SM gets read-only ONLY, not antiflood
   (runAntiflood stays manager-only) and no room-change powers. */
function canSetReadOnly(room, uid) {
  if (!room || !uid) return false;
  return isRoomManager(room, uid) || state.profile?.role === "admin" || state.profile?.role === "super_moderator";
}
function isRoomOwnerOrAdmin(room, uid) {
  if (!room || !uid) return false;
  // v55: the CREATOR can change the owner (and the owner, type, name,
  // language, background, moderators) — the creator never changes,
  // so the creator keeps owner powers even after handing the owner
  // role to someone else. (The Firestore rules allow owner/creator/
  // admin; this must match.)
  return room.ownerId === uid || room.creatorId === uid || state.profile?.role === "admin";
}
function isReadOnly(room, uid) {
  return !!room && !!uid && Array.isArray(room.readOnly) && room.readOnly.includes(uid);
}
/* Antiflood is ON while the flag is set and its 60-minute window
   has not expired yet. */
function antifloodActive(room) {
  if (!room || !room.antiflood) return false;
  const until = tsToDate(room.antifloodUntil);
  return !!until && until.getTime() > Date.now();
}
/* Post a system line to a room (AVACS announcements such as
   "Riad set d in 'Read only'. Reason: r.o"). Best-effort — a
   failed post never blocks the action that caused it. */
async function postRoomSystemMessage(room, text) {
  if (!room || !text) return;
  try {
    await addDoc(collection(db, "messages"), {
      roomId: room.id, type: "system", senderId: state.user.uid,
      roomPublic: !room.locked, text, createdAt: serverTimestamp()
    });
  } catch (_) { /* best-effort */ }
}
/* v55: rooms rank by RATING (total messages / 1000), highest first;
   ties go to the lowest Room ID (rooms without a numeric ID — pre-
   migration — sort last). This replaces the v48 occupants ordering
   (Riad 2026-12-09: "the room with more rating stays at the top,
   ranked by rating"). The M/F occupant counts are still shown in
   every row. */
function byRatingDesc(a, b) {
  const d = roomRatingOf(b) - roomRatingOf(a);
  if (d) return d;
  return (a.roomId ?? Infinity) - (b.roomId ?? Infinity);
}
function isFavRoom(roomId) {
  const f = myDoc()?.favRooms;
  return Array.isArray(f) && f.includes(roomId);
}
function selectedRoom() {
  return state.roomsSelectedId ? state.rooms.find(r => r.id === state.roomsSelectedId) || null : null;
}

/* ---------- Default room ---------- */
function defaultRoomId() {
  if (!state.rooms.length) return null;
  // v57.13: return to the room I was ALREADY in (stored currentRoom)
  // instead of always forcing Community. Before this, every reload
  // put the user in Community and posted a "[joined room]" line
  // there, and going back to the old room posted another one — so a
  // user who reloaded often flooded the log with "[joined room]"
  // lines (Riad 2026-12-10: Book-Keeper's flood in the "hi" room).
  // The v57.2 entry guard already skips the join line when the user
  // returns to the SAME room, so returning here makes a reload
  // post no line at all. A locked room is only auto-entered by its
  // owner (everyone else still needs the password, like tryJoinRoom).
  const stored = state.profile && state.profile.currentRoom;
  if (stored) {
    const room = state.rooms.find(r => r.id === stored);
    if (room && (!room.locked || room.ownerId === (state.user && state.user.uid))) return room.id;
  }
  const community = state.rooms.find(r => r.id === "community");
  if (community) return community.id;
  const withId = state.rooms.filter(r => typeof r.roomId === "number").sort((a, b) => a.roomId - b.roomId);
  if (withId.length) return withId[0].id;
  return state.rooms[0].id; // rooms exist but none has a numeric ID yet (pre-migration) — take the oldest
}
async function joinDefaultRoom(initial = true) {
  for (let i = 0; i < 20 && !state.roomsLoaded; i++) await new Promise(r => setTimeout(r, 250));
  const id = defaultRoomId();
  if (!id) {
    state.currentRoom = null; state.currentRoomId = null;
    renderEmptyRoomState();
    return;
  }
  await joinRoom(id, initial);
}
function renderEmptyRoomState() {
  if (state.unsubMessages) { state.unsubMessages(); state.unsubMessages = null; }
  $("chatLog").style.background = ""; // v54: no room, no background colour
  $("chatLog").innerHTML = `<div class="empty-room">No rooms yet. Open Chat rooms to create the first room.</div>`;
  updateTopStrip();
}
/* Best-effort: clear my currentRoom on logout so "Who in the room"
   never shows a user who left. (The display also filters by
   isOnline, so a stale value alone can never show an offline user.) */
function clearCurrentRoom() {
  if (!state.user) return;
  updateDoc(doc(db, "users", state.user.uid), { currentRoom: null }).catch(() => {});
}

/* ---------- The Chat rooms panel ---------- */
let roomsPanelSig = "";
function roomsPanelSignature() {
  const me = myDoc();
  const fav = (me?.favRooms || []).join(",");
  return visibleRooms().map(r => `${r.id}:${roomMF(r.id)}:${isFavRoom(r.id)}:${state.roomsSelectedId === r.id}`).join("|")
    + "#" + fav + "#" + (state.guest ? "guest" : "user");
}
function roomRowHtml(r) {
  const sel = state.roomsSelectedId === r.id ? " selected" : "";
  return `<button type="button" class="rooms-row${sel}" data-room="${r.id}">
    <span class="rooms-name">${r.locked ? LOCK_SVG : ""}${esc(roomDisplayName(r))}</span>
    <span class="rooms-count">${roomMF(r.id)}</span></button>`;
}
/* v49 text design: "Favourites rooms" is the ONLY gradient bar (white
   bold on blue/purple — see styles.css). Public/Private are plain
   bold-black rows (roomsRowHead), like AVACS. */
function roomsSecHead(label) {
  return `<div class="rooms-sec-head"><span>${esc(label)}</span><span></span></div>`;
}
function roomsRowHead(label, action) {
  return `<button type="button" class="rooms-row" data-sechead="${action}"><span class="rooms-name">${esc(label)}</span><span class="rooms-count"></span></button>`;
}
function renderRoomsPanel() {
  const body = $("roomsPanelBody");
  if (!body) return;
  const visible = visibleRooms();
  const top = [...visible].sort(byRatingDesc).slice(0, 3);
  // v49: "Enter" enters the selected room — default to the top room so
  // it always works (AVACS's main panel has only Enter). A stale
  // selection (room deleted / hidden for guests) resets the same way;
  // an explicit selection of any visible room is kept.
  if (!visible.some(r => r.id === state.roomsSelectedId) && top.length) state.roomsSelectedId = top[0].id;
  const sig = roomsPanelSignature();
  if (sig === roomsPanelSig) return; // unchanged — keep the panel's scroll + selection
  roomsPanelSig = sig;
  const favs = visibleRooms().filter(r => isFavRoom(r.id));
  const privates = visibleRooms().filter(r => r.locked).sort(byRatingDesc).slice(0, 7);
  // v49 text design: tan dividers between the sections, exactly where
  // AVACS has them (after the top 3, after the Favourites group,
  // after the Private head, after the private top 7).
  const privateSection = state.guest ? "" : `${roomsRowHead("Private", "private")}
    <div class="rooms-divider"></div>
    ${privates.map(roomRowHtml).join("")}`;
  body.innerHTML = `
    ${top.map(roomRowHtml).join("")}
    <div class="rooms-divider"></div>
    ${roomsSecHead("Favourites rooms")}
    <button type="button" class="rooms-row" data-filter="owner"><span class="rooms-name">Where I am owner</span><span class="rooms-count"></span></button>
    <button type="button" class="rooms-row" data-filter="moderator"><span class="rooms-name">Where I am moderator</span><span class="rooms-count"></span></button>
    <button type="button" class="rooms-row" data-filter="created"><span class="rooms-name">Which I created</span><span class="rooms-count"></span></button>
    ${favs.map(roomRowHtml).join("")}
    <div class="rooms-divider"></div>
    ${roomsRowHead("Public", "public")}
    ${privateSection}
    <div class="rooms-divider"></div>
    <button type="button" class="rooms-row" data-action="find"><span class="rooms-name">Find by Room ID</span><span class="rooms-count"></span></button>`;
  body.querySelectorAll("[data-room]").forEach(el => el.addEventListener("click", () => {
    const room = state.rooms.find(r => r.id === el.dataset.room);
    if (!room) return;
    state.roomsSelectedId = room.id;
    renderRoomsPanel(); // refresh the highlight, then open About
    // v57.6: About stacks ON TOP of the Rooms dialog (was a plain
    // open — fine for the panel, but it would close the dialog).
    openAboutRoom(room, { stack: true });
  }));
  body.querySelectorAll("[data-filter]").forEach(el => el.addEventListener("click", () => {
    if (requireLogin()) return;
    openRoomList(el.dataset.filter);
  }));
  body.querySelectorAll("[data-sechead]").forEach(el => el.addEventListener("click", () => openRoomList(el.dataset.sechead)));
  const findBtn = body.querySelector("[data-action='find']");
  if (findBtn) findBtn.addEventListener("click", openRoomIdDialog);
}

/* ---------- Room list popup (Favourites / Public / Private) ---------- */
function openRoomList(kind) {
  const me = state.user ? state.user.uid : null;
  let rooms = [], title = "";
  // v50: the filter lists show their OWN name as the title (the v49
  // live test found all three mis-titled "Favourites rooms, page 1").
  if (kind === "owner") { rooms = visibleRooms().filter(r => r.ownerId === me); title = "Where I am owner"; }
  else if (kind === "moderator") { rooms = visibleRooms().filter(r => (r.moderators || []).includes(me)); title = "Where I am moderator"; }
  else if (kind === "created") { rooms = visibleRooms().filter(r => r.creatorId === me); title = "Which I created"; }
  else if (kind === "public") { rooms = visibleRooms().filter(r => !r.locked).sort(byRatingDesc); title = "Public rooms"; }
  else if (kind === "private") { rooms = visibleRooms().filter(r => r.locked).sort(byRatingDesc); title = "Private rooms"; }
  state.roomList = { kind, title, rooms, page: 0 };
  renderRoomListModal();
  // v57.6: the list stacks ON TOP of the Rooms dialog (was a plain
  // open — fine for the panel, but it would close the dialog).
  openModal("roomListModal", { stack: true });
}
function renderRoomListModal() {
  const L = state.roomList;
  if (!L) return;
  const pageCount = Math.max(1, Math.ceil(L.rooms.length / ROOM_PAGE_SIZE));
  if (L.page >= pageCount) L.page = pageCount - 1;
  $("roomListTitle").textContent = `${L.title}, page ${L.page + 1}`;
  const page = L.rooms.slice(L.page * ROOM_PAGE_SIZE, (L.page + 1) * ROOM_PAGE_SIZE);
  $("roomListRows").innerHTML = page.map(r => `
    <li data-room="${r.id}" class="${state.roomsSelectedId === r.id ? "selected" : ""}">
      <span class="sr-nick">${r.locked ? LOCK_SVG : ""}${esc(roomDisplayName(r))}</span>
      <span class="sr-age">${roomMF(r.id)}</span>
      <span class="sr-city">${esc(r.language || "English")}</span></li>`).join("")
    || "<li>No rooms here.</li>";
  $("roomListRows").querySelectorAll("li[data-room]").forEach(el => el.addEventListener("click", () => {
    const room = state.rooms.find(x => x.id === el.dataset.room);
    if (!room) return;
    state.roomsSelectedId = room.id;
    renderRoomListModal(); // refresh the highlight
    openAboutRoom(room, { stack: true });
  }));
  $("roomListPrevBtn").disabled = L.page <= 0; // v48: pager has Prev too (was Next-only — no way back a page)
  $("roomListNextBtn").disabled = L.page >= pageCount - 1;
}

/* ---------- About room popup ---------- */
async function openAboutRoom(room, opts = {}) {
  state.aboutRoomId = room.id;
  const owner = state.usersById[room.ownerId];
  const creator = state.usersById[room.creatorId || room.ownerId];
  const occ = roomOccupants(room.id);
  // v55: Rating = total room messages / 1000 (3 decimals). The
  // stored messageCount is the total; the count query below covers
  // rooms created before v55 (no stored count yet) — the larger of
  // the two wins.
  const storedCount = typeof room.messageCount === "number" ? room.messageCount : null;
  const rows = [
    ["Name", esc(roomDisplayName(room))],
    ["Room ID", room.roomId != null ? String(room.roomId) : "—"],
    ["Type", roomTypeLabel(room)],
    ["Rating", storedCount != null ? fmtRoomRating(room) : "…"],
    ["Male/Female now", `${occ.male}/${occ.female}`],
    ["Language", esc(room.language || "English")],
    ["Creator", esc(creator?.nickname || "—")],
    ["Owner", esc(owner?.nickname || "—")],
    ["Date of creation", fmtDate(room.createdAt) || "—"],
    ["Messages", storedCount != null ? String(storedCount) : "…"]
  ];
  $("roomAboutTable").innerHTML = rows.map(([label, value]) => `
    <div class="profile-row static"><span class="sf-label">${esc(label)}</span><span class="sf-value">${value}</span></div>`).join("");
  openModal("roomAboutModal", opts);
  // Message count (aggregate — no per-message read).
  try {
    const snap = await getCountFromServer(query(collection(db, "messages"), where("roomId", "==", room.id)));
    if (state.aboutRoomId !== room.id) return; // another room's About opened meanwhile
    const total = Math.max(snap.data().count, storedCount != null ? storedCount : 0);
    const valueEls = $("roomAboutTable").querySelectorAll(".sf-value");
    // Rows are in order: Name, Room ID, Type, Rating, M/F, Language,
    // Creator, Owner, Date, Messages — Rating is index 3, Messages 9.
    if (valueEls[3]) valueEls[3].textContent = (total / 1000).toFixed(3);
    if (valueEls[9]) valueEls[9].textContent = String(total);
  } catch (_) {
    if (state.aboutRoomId !== room.id) return;
    const valueEls = $("roomAboutTable").querySelectorAll(".sf-value");
    if (valueEls[3]) valueEls[3].textContent = storedCount != null ? fmtRoomRating(room) : "—";
    if (valueEls[9]) valueEls[9].textContent = storedCount != null ? String(storedCount) : "—";
  }
}
$("roomAboutMoreBtn").addEventListener("click", () => {
  const room = state.rooms.find(r => r.id === state.aboutRoomId);
  if (!room) return;
  openMoreActions(room, { stack: true });
});

/* ---------- More actions popup ---------- */
function openMoreActions(room, opts = {}) {
  state.roomMore = { roomId: room.id, action: "move" };
  renderMoreActions(room);
  openModal("roomMoreModal", opts);
}
/* v55: the AVACS More menu (video 12). Move + favourites stay at
   the top (our navigation); then the AVACS items in order: Who in
   the room, About/Contact owner, List of moderators, Add moderator,
   In "Read only" mode, Change room background, Change owner,
   Change type, Change language, Rename room. Owner/admin-only
   items (Add moderator, Change owner, Change type, Change
   language, Rename room) are hidden from everyone else; Change
   room background is owner-only (v54 rule). Votes statistics is
   LATER (omitted); Room bot is not built. */
function moreActions(room) {
  const fav = isFavRoom(room.id);
  const ownerOrAdmin = state.user ? isRoomOwnerOrAdmin(room, state.user.uid) : false;
  const ownerOnly = state.user ? room.ownerId === state.user.uid : false;
  const all = [
    { id: "move", label: "Move to this room" },
    { id: "fav", label: fav ? "Remove from favourites" : "Add to favourites rooms list" },
    { id: "who", label: "Who in the room" },
    { id: "owner", label: "About/Contact owner" },
    { id: "mods", label: "List of moderators" },
    { id: "addmod", label: "Add moderator", owner: true },
    { id: "readonly", label: "In \"Read only\" mode" },
    { id: "roombg", label: "Change room background", ownerOnly: true },
    { id: "changeowner", label: "Change owner", owner: true },
    { id: "changetype", label: "Change type", owner: true },
    { id: "changelang", label: "Change language", owner: true },
    { id: "renameroom", label: "Rename room", owner: true }
  ];
  return all.filter(a => {
    if (a.ownerOnly) return ownerOnly;
    if (a.owner) return ownerOrAdmin;
    return true;
  });
}
function renderMoreActions(room) {
  const actions = moreActions(room);
  if (!actions.some(a => a.id === state.roomMore.action)) state.roomMore.action = "move";
  $("roomMoreOptions").innerHTML = actions.map(a => `
    <button type="button" class="search-opt ${state.roomMore.action === a.id ? "selected" : ""}" data-act="${a.id}">${esc(a.label)}</button>`).join("");
  $("roomMoreOptions").querySelectorAll(".search-opt").forEach(b => b.addEventListener("click", async () => {
    // v53: DIRECT-TAP (Riad 2026-12-07 ~14:31) — tapping an item
    // executes it at once; the selection is still recorded so "Show"
    // runs the same item if the user prefers the pill.
    state.roomMore.action = b.dataset.act;
    // v53: remember a direct-tap run so the Show pill right after it
    // does not re-run a toggle (see the Show handler below).
    state.roomMore.lastDirectRun = b.dataset.act;
    // v53.1: RE-RENDER so the highlight matches state (same stale-
    // highlight bug as the Community menu — Show reads state, so
    // without this it ran the last direct-tapped action instead of
    // the highlighted one). runMoreAction re-renders again after a
    // "fav" toggle; the double render is idempotent.
    renderMoreActions(room);
    await runMoreAction(room, b.dataset.act);
  }));
}
// v53: the action executor, shared by direct-tap and the Show pill.
async function runMoreAction(room, action) {
  if (action === "move") { closeModals(); await tryJoinRoom(room.id); }
  else if (action === "fav") { await toggleFavRoom(room); renderMoreActions(room); renderRoomsPanel(); }
  else if (action === "owner") {
    if (!state.usersById[room.ownerId]) { toast("The owner has no profile."); return; }
    closeModals(); openSearchProfile(state.usersById[room.ownerId]); // v57.12: AVACS opens the OWNER'S CHAT MENU (was: the small profile popup)
  }
  else if (action === "who") { openWhoInRoom(room); }
  else if (action === "mods") { openModeratorList(room); }
  else if (action === "addmod") { await runAddModerator(room); }
  else if (action === "readonly") { openReadOnlyList(room); }
  else if (action === "roombg") { openPurseRoomBgInfo(room); } // v54 flow (owner only)
  else if (action === "changeowner") { await runChangeOwner(room); }
  else if (action === "changetype") { await runChangeType(room); }
  else if (action === "changelang") { await runChangeLanguage(room); }
  else if (action === "renameroom") { await runRenameRoom(room); }
}

/* ---------- v57.11: "Choose action" for a tapped "[moved to room 'X']" line ----------
   AVACS (video 17): tapping a moved-room line in the log opens a
   "Choose action" dialog — "Go to room" / "About room" / "Menu" +
   OK. The moved line is a room link for ANY user's move, not just
   your own. The NAME in the line still opens the Chat menu (v55.1);
   only the bracket part is the room link. */
const MOVED_ROOM_ACTIONS = [
  { id: "go", label: "Go to room" },
  { id: "about", label: "About room" },
  { id: "menu", label: "Menu" }
];
// Room name inside "[moved to room 'X']" (greedy: a name containing
// a quote still parses, taking the LAST quote as the end). Null for
// any other system text ("[joined room]", "[created room]", ...).
function parseMovedRoomName(text) {
  const m = (text || "").match(/^\[moved to room '(.+)'\]$/);
  return m ? m[1] : null;
}
// Resolve the room a moved line points to: the stored targetRoomId
// first (v57.11 writes it), then the room name (old moved lines
// written before v57.11 have no targetRoomId). Null if the room is
// gone (deleted) or the name no longer matches (renamed).
function resolveMovedRoom(targetRoomId, roomName) {
  if (targetRoomId) {
    const byId = state.rooms.find(r => r.id === targetRoomId);
    if (byId) return byId;
  }
  if (roomName) return state.rooms.find(r => roomDisplayName(r) === roomName || r.name === roomName) || null;
  return null;
}
function openMovedRoomActions(roomId, roomName) {
  const room = resolveMovedRoom(roomId, roomName);
  if (!room) { toast("This room no longer exists."); return; }
  state.movedRoom = { roomId: room.id, action: "go" };
  renderMovedRoomActions(room);
  openModal("movedRoomModal");
}
function renderMovedRoomActions(room) {
  $("movedRoomOptions").innerHTML = MOVED_ROOM_ACTIONS.map(a => `
    <button type="button" class="search-opt ${state.movedRoom.action === a.id ? "selected" : ""}" data-act="${a.id}">${esc(a.label)}</button>`).join("");
  $("movedRoomOptions").querySelectorAll(".search-opt").forEach(b => b.addEventListener("click", async () => {
    // v53 DIRECT-TAP: tapping an item executes it at once; the
    // selection is still recorded so OK runs the same item.
    state.movedRoom.action = b.dataset.act;
    renderMovedRoomActions(room);
    await runMovedRoomAction(room, b.dataset.act);
  }));
}
async function runMovedRoomAction(room, action) {
  if (action === "go") { await goToMovedRoom(room); }
  else if (action === "about") { openAboutRoom(room, { stack: true }); }
  else if (action === "menu") { openMoreActions(room, { stack: true }); }
}
$("movedRoomOkBtn").addEventListener("click", async () => {
  const room = state.rooms.find(r => r.id === state.movedRoom?.roomId);
  if (!room) return closeTopModal();
  await runMovedRoomAction(room, state.movedRoom.action || "go");
});
// v57.11: "Go to room" from a moved line — a private room needs an
// INVITE (Riad 2026-12-10: "Private room ইনভাইট না করলে যেতে পারবে
// না"). Owner/creator/moderator/admin always pass; anyone else needs
// a PENDING roomInvites record (toUid == me, roomId == room.roomId,
// status == "pending"). This is invite-based, NOT a password check —
// tryJoinRoom's password prompt is untouched and only applies to the
// room list. The query filters by toUid only and matches roomId +
// status client-side, so no new composite index is needed (the same
// single-field query openInvitesBox already uses).
async function canGoToRoom(room) {
  if (!room.locked) return true;
  const me = state.user && state.user.uid;
  if (!me) return false; // guests: goToMovedRoom sends them to login
  if (isRoomManager(room, me) || state.profile?.role === "admin") return true;
  try {
    const snap = await getDocs(query(collection(db, "roomInvites"), where("toUid", "==", me)));
    return snap.docs.some(d => {
      const inv = d.data();
      return inv.roomId === room.roomId && inv.status === "pending";
    });
  } catch (_) { return false; }
}
async function goToMovedRoom(room) {
  if (!state.user || state.guest) { closeModals(); return requireLogin(); }
  if (room.id === state.currentRoomId) { closeModals(); return; } // already there
  if (!(await canGoToRoom(room))) {
    return toast("This is a private room. You need an invitation to enter.");
  }
  closeModals();
  await joinRoom(room.id);
}

/* ---------- v55: More menu — moderators / read-only / owner ---------- */
function openModeratorList(room) {
  const mods = (room.moderators || []).map(uid => state.usersById[uid]).filter(Boolean);
  const rows = mods.map(u => `<li>${avatarSvg(u)}${crownSvg(u)}<span class="uname" style="color:${colorOf(u)}">${esc(u.nickname)}</span><span class="uinfo">Moderator</span></li>`).join("")
    || `<li>There are no additional moderators for room '${esc(roomDisplayName(room))}'.</li>`;
  openRoomInfoList(`List of moderators - ${roomDisplayName(room)}`, rows);
}
async function runAddModerator(room) {
  if (!state.user) return requireLogin();
  if (!isRoomOwnerOrAdmin(room, state.user.uid)) return toast("Only the room owner can add a moderator.");
  // Candidates: users currently online in this room, excluding the
  // owner, the creator and the existing moderators.
  const cands = roomOccupants(room.id).users.filter(u =>
    u.uid !== room.ownerId && u.uid !== room.creatorId && !(room.moderators || []).includes(u.uid));
  if (!cands.length) {
    openInfoModal({ title: "Add moderator", text: "No one present in this room.", closeLabel: "Close" });
    return;
  }
  openOptionDialog({
    title: "Add moderator",
    options: cands.map(u => ({ value: u.uid, label: u.nickname })),
    onPick: async (uid) => {
      closeTopModal();
      const u = state.usersById[uid];
      if (!u) return;
      try {
        await updateDoc(doc(db, "rooms", room.id), { moderators: arrayUnion(uid) });
        if (!room.moderators) room.moderators = [];
        if (!room.moderators.includes(uid)) room.moderators.push(uid);
        toast(`${u.nickname} is now a moderator.`);
      } catch (err) {
        toast("Could not be saved: " + friendlyAuthError(err));
      }
    }
  });
}
function openReadOnlyList(room) {
  const ids = room.readOnly || [];
  const rows = ids.map(uid => {
    const u = state.usersById[uid];
    const reason = (room.readOnlyReasons || {})[uid];
    const name = u ? esc(u.nickname) : esc(uid);
    return `<li>${u ? `${avatarSvg(u)}${crownSvg(u)}<span class="uname" style="color:${colorOf(u)}">${name}</span>` : `<span class="uname">${name}</span>`}<span class="uinfo">${reason ? `Reason: ${esc(reason)}` : "Read only"}</span></li>`;
  }).join("") || `<li>There are no users in "Read only" mode for room "${esc(roomDisplayName(room))}".</li>`;
  openRoomInfoList(`In "Read only" mode - ${roomDisplayName(room)}`, rows);
}
/* Change owner: the owner picks a new owner by nickname or User ID.
   The creator NEVER changes (creatorId is left alone). AVACS posts
   "Riad Changed room owner to 'Riad'". */
async function runChangeOwner(room) {
  if (!state.user) return requireLogin();
  if (!isRoomOwnerOrAdmin(room, state.user.uid)) return toast("Only the room owner can change the owner.");
  openFieldDialog({
    title: "Enter new owner (nickname or User ID)", type: "text", value: "", maxLength: 20,
    okLabel: "Next", cancelLabel: "Cancel",
    onOk: (v) => {
      const key = (v || "").trim();
      if (!key) { toast("Enter a nickname or User ID."); return; }
      const n = parseInt(key, 10);
      const u = !isNaN(n) && String(n) === key
        ? findUserById(n)
        : Object.values(state.usersById).find(x => x.nickname && x.nickname.toLowerCase() === key.toLowerCase());
      if (!u) { toast("User not found."); return; }
      if (u.uid === room.ownerId) { toast(`${u.nickname} is already the owner.`); return; }
      closeTopModal();
      openInfoModal({
        title: "Change owner",
        text: `Set ${u.nickname} (ID ${u.brId}) as new owner of room '${roomDisplayName(room)}'?`,
        primaryLabel: "Yes",
        onPrimary: async () => {
          try {
            await updateDoc(doc(db, "rooms", room.id), { ownerId: u.uid });
            room.ownerId = u.uid;
            await postRoomSystemMessage(room, `${myDoc().nickname} Changed room owner to '${u.nickname}'`);
            toast(`${u.nickname} is now the owner.`);
          } catch (err) {
            toast("Could not be saved: " + friendlyAuthError(err));
          }
        },
        closeLabel: "No"
      });
    }
  });
}
/* Change type: Private <-> Common/Public, $2.00 from the purse
   (AVACS "Changing room type" dialog). The room's `locked` and
   `type` fields change together. A system line notifies the room. */
async function runChangeType(room) {
  if (!state.user) return requireLogin();
  if (!isRoomOwnerOrAdmin(room, state.user.uid)) return toast("Only the room owner can change the type.");
  const toPrivate = !room.locked;
  const target = toPrivate ? "Private" : "Common";
  openInfoModal({
    title: "Changing room type",
    text: `You can change room "${roomDisplayName(room)}" type. All users who currently in room will receive notification about this. Price is $2.00`,
    primaryLabel: `Change to ${target}`,
    onPrimary: async () => {
      const ok = await buyPurseService(2.00, {}, async (tx) => {
        tx.update(doc(db, "rooms", room.id), { locked: toPrivate, type: toPrivate ? "Private" : "Public" });
      }, "changetype", `Change room type to ${target}`);
      if (!ok) return;
      room.locked = toPrivate; room.type = toPrivate ? "Private" : "Public";
      await postRoomSystemMessage(room, `${myDoc().nickname} changed room type to ${target}.`);
      renderRoomsPanel();
      toast(`Room type changed to ${target}.`);
    },
    closeLabel: "Cancel"
  });
}
/* Change language: only English for now (the only option shown). */
async function runChangeLanguage(room) {
  if (!state.user) return requireLogin();
  if (!isRoomOwnerOrAdmin(room, state.user.uid)) return toast("Only the room owner can change the language.");
  openOptionDialog({
    title: "Change language",
    options: [{ value: "English", label: "English" }],
    onPick: async (v) => {
      closeTopModal();
      try {
        await updateDoc(doc(db, "rooms", room.id), { language: v });
        room.language = v;
        toast(`Language set to ${v}.`);
      } catch (err) {
        toast("Could not be saved: " + friendlyAuthError(err));
      }
    }
  });
}
/* Rename room: $1.00 from the purse (AVACS "Rename room" dialog).
   The room's `name` and `nameBn` change together. */
async function runRenameRoom(room) {
  if (!state.user) return requireLogin();
  if (!isRoomOwnerOrAdmin(room, state.user.uid)) return toast("Only the room owner can rename the room.");
  openInfoModal({
    title: "Rename room",
    text: "Room renaming cost is $1.00.",
    primaryLabel: "From purse",
    onPrimary: () => {
      openFieldDialog({
        title: "Enter new name", type: "text", value: roomDisplayName(room), maxLength: 30,
        okLabel: "Rename", cancelLabel: "Cancel",
        onOk: async (v) => {
          const name = (v || "").trim();
          if (!name) { toast("Enter a room name."); return; }
          if (name === roomDisplayName(room)) { toast("That is already the room name."); return; }
          closeTopModal();
          const ok = await buyPurseService(1.00, {}, async (tx) => {
            tx.update(doc(db, "rooms", room.id), { name, nameBn: name });
          }, "rename", "Rename room");
          if (!ok) return;
          room.name = name; room.nameBn = name;
          renderRoomsPanel();
          toast(`Room renamed to '${name}'.`);
        }
      });
    },
    closeLabel: "Cancel"
  });
}
async function toggleFavRoom(room) {
  if (requireLogin()) return;
  const fav = isFavRoom(room.id);
  try {
    await updateDoc(doc(db, "users", state.user.uid), {
      favRooms: fav ? arrayRemove(room.id) : arrayUnion(room.id)
    });
    mergeOwnProfile({ favRooms: fav
      ? (myDoc().favRooms || []).filter(id => id !== room.id)
      : [...(myDoc().favRooms || []), room.id] });
    toast(fav ? "Removed from favourites." : "Added to favourites.");
  } catch (err) {
    toast("Could not be saved: " + friendlyAuthError(err));
  }
}
$("roomMoreShowBtn").addEventListener("click", async () => {
  const room = state.rooms.find(r => r.id === state.roomMore?.roomId);
  if (!room) return;
  // v53: if this exact action was JUST run by a direct tap on the
  // item, Show is a no-op — re-running "fav" here would toggle it
  // straight back. The flag is consumed, so a later Show tap runs
  // normally. (For "move"/"owner" the modal is already closed and
  // for "who" re-opening is harmless, so the guard only bites "fav".)
  if (state.roomMore.action === "fav" && state.roomMore.action === state.roomMore.lastDirectRun) {
    state.roomMore.lastDirectRun = null;
    renderMoreActions(room);
    return;
  }
  await runMoreAction(room, state.roomMore.action);
});

/* ---------- Who in the room ---------- */
/* v56 — AVACS "Users in room" (Riad 2026-12-09, video 13): the
   dialog lists the users currently in the room — gender icon +
   name on the left, Country + City on the right (like AVACS
   "IRAN, Dhakahh"). Tapping a row SELECTS it (highlighted);
   "About user" opens the About user dialog for the selected user
   and "Set to read-only" (manager-only) runs the read-only flow.
   The first occupant is auto-selected so the buttons always have
   a target. Opens from the Chat menu "Who in room" button and
   from About room → More menu "Who in the room". */
function openWhoInRoom(room) {
  state.whoRoom = room;
  state.whoSel = null;
  renderWhoInRoom();
  openModal("roomWhoModal", { stack: true });
}
function renderWhoInRoom() {
  const room = state.whoRoom;
  if (!room) return;
  const occ = roomOccupants(room.id).users;
  if (!occ.some(u => u.uid === state.whoSel)) state.whoSel = occ.length ? occ[0].uid : null;
  const list = $("roomWhoList");
  list.innerHTML = occ.map(u => {
    const sym = u.gender === "male" ? "♂" : u.gender === "female" ? "♀" : "";
    const symClass = u.gender === "male" ? "male" : u.gender === "female" ? "female" : "";
    const loc = [u.country ? String(u.country).toUpperCase() : "", u.city || ""].filter(Boolean).join(", ");
    return `<li class="who-row ${u.uid === state.whoSel ? "selected" : ""}" data-uid="${u.uid}">`
      + `<span class="who-name"><span class="who-gender ${symClass}">${sym}</span><span class="who-nick">${esc(u.nickname)}</span></span>`
      + `<span class="who-loc">${esc(loc)}</span></li>`;
  }).join("") || `<li class="who-empty">No one is in this room.</li>`;
  list.querySelectorAll("li.who-row").forEach(el => el.addEventListener("click", () => {
    state.whoSel = el.dataset.uid;
    renderWhoInRoom();
  }));
  // "Set to read-only" is for creator / moderator / owner / admin /
  // Super Moderator (v57.4) — hidden for everyone else, like the Chat menu.
  const me = state.user ? state.user.uid : null;
  const manager = room && me ? canSetReadOnly(room, me) : false;
  $("roomWhoReadonlyBtn").hidden = !manager;
}
$("roomWhoAboutBtn").addEventListener("click", () => {
  const u = state.whoSel && state.usersById[state.whoSel];
  if (!u) return toast("Choose a user first.");
  openAboutUser(u);
});
$("roomWhoReadonlyBtn").addEventListener("click", async () => {
  const u = state.whoSel && state.usersById[state.whoSel];
  const room = state.whoRoom;
  if (!u || !room) return;
  if (requireLogin()) return;
  await runSetReadOnly(room, u);
});

/* v56 — AVACS "About user" (Riad 2026-12-09, video 13): the full
   Information content. EXACTLY these 9 fields (Riad's text spec):
   Nick, UID, Gender, Nick colour (the colour CODE — #000000 for a
   new ID that never picked one, the chosen code otherwise),
   Country/region, City (profile, or "unknown"), In chat since
   (registration date), Last visit (last online date), Now in room
   (public room = room name; private room = "[hidden]").
   v57 adds a 10th row, Rating (rank name + count) — AVACS shows
   it in the user info (video 5: "Rating - Novice [0]").
   NOT included: Record type / Family status / Friends count /
   Brothers-sisters — Riad did not list them and our app does not
   collect that data; do not invent it. Replaces the simple profile
   popup for the Chat menu "Information" action. */
function openAboutUser(u) {
  if (!u) return;
  state.aboutUserUid = u.uid;
  const nickColorCode = (/^#[0-9a-fA-F]{6}$/.test(u.nickColor || "")) ? String(u.nickColor).toUpperCase() : "#000000";
  const gender = u.gender === "male" ? "Male" : u.gender === "female" ? "Female" : u.gender === "other" ? "Other" : "unknown";
  const country = u.country ? String(u.country).toUpperCase() : "unknown";
  const city = u.city ? String(u.city) : "unknown";
  const rows = [
    ["Nick", u.nickname || ""],
    ["UID", u.brId || ""],
    ["Gender", gender],
    ["Nick color", nickColorCode],
    ["Country/region", country],
    ["City", city],
    ["In chat since", isoDate(u.createdAt) || "—"],
    ["Last visit", isoDate(u.lastSeen) || "—"],
    ["Now in room", nowInRoomValue(u)],
    // v57: Rating row with rank name + count ("Novice [117]") —
    // AVACS shows it in the user info (video 5: "Rating - Novice [0]").
    ["Rating", ratingLabelOf(u)]
  ];
  // v57.2: the first row (Nick) opens selected, like AVACS
  // (video 13: the Nick row is blue when the dialog opens).
  $("aboutUserTable").innerHTML = rows.map(([label, value], i) =>
    `<div class="rt-row${i === 0 ? " selected" : ""}"><span class="rt-label">${label}</span><span class="rt-value">${esc(String(value))}</span></div>`).join("");
  openModal("aboutUserModal", { stack: true });
}
/* "Now in room": a public room shows its name; a private room
   shows "[hidden]" (AVACS). No room (offline / logged out) shows "—". */
function nowInRoomValue(u) {
  const roomId = u.currentRoom;
  if (!roomId) return "—";
  const room = (state.rooms || []).find(r => r.id === roomId);
  if (!room) return "—";
  if (room.locked) return "[hidden]";
  return room.name || "—";
}
$("aboutUserPersonalBtn").addEventListener("click", () => {
  const u = state.aboutUserUid && state.usersById[state.aboutUserUid];
  if (!u) return;
  openPersonalInfo(u);
});
$("aboutUserIgnoreBtn").addEventListener("click", async () => {
  const u = state.aboutUserUid && state.usersById[state.aboutUserUid];
  if (!u) return;
  if (requireLogin()) return;
  await toggleIgnore(u.uid);
});

/* v56 — AVACS "Personal data" (video 13): First name, Second
   name, Birthday, Zodiac sign, Chinese sign, and a "More about
   user" button. Values come from the profile's personal fields;
   missing values show the AVACS fallbacks ("Date unknown" /
   "Sign unknown"). "More about user" shows the bio, or "There is
   no added info for this user." when the bio is empty. */
function openPersonalInfo(u) {
  if (!u) return;
  state.personalInfoUid = u.uid;
  const bd = parseBirthday(u.birthday);
  const rows = [
    ["First name", u.firstName || ""],
    ["Second name", u.lastName || ""],
    ["Birthday", u.birthday ? String(u.birthday) : "Date unknown"],
    ["Zodiac sign", bd ? (zodiacSign(bd.month, bd.day) || "Sign unknown") : "Sign unknown"],
    ["Chinese sign", bd ? (chineseSign(bd.year) || "Sign unknown") : "Sign unknown"]
  ];
  $("personalInfoTable").innerHTML = rows.map(([label, value]) =>
    `<div class="rt-row"><span class="rt-label">${label}</span><span class="rt-value">${esc(String(value))}</span></div>`).join("");
  openModal("personalInfoModal", { stack: true });
}
$("personalInfoMoreBtn").addEventListener("click", () => {
  const u = state.personalInfoUid && state.usersById[state.personalInfoUid];
  if (!u) return;
  const bio = (u.bio || "").trim();
  openInfoModal({
    title: "More about user",
    text: bio ? bio : "There is no added info for this user.",
    closeLabel: "OK"
  });
});

/* v51: the Community toolbar button opens the AVACS Community
   MENU now (openCommunityMenu below) — the v48 "Who in the room"
   list moved to the room About popup → More actions. This helper
   still opens Who in the room for the current room (kept for
   reuse); guests see the room's online users too (they are not
   counted themselves — no users doc). */
function openCommunityUsers() {
  const room = state.currentRoom || state.rooms.find(r => r.id === defaultRoomId());
  if (!room) return toast("No room to show.");
  openWhoInRoom(room);
}

/* ============================================================
   v51 — AVACS COMMUNITY (Riad's video 10, ~53s + his spec
   2026-12-07 ~08:34). The Community button opens a MENU
   (v53: DIRECT-TAP — tapping an item opens it at once; the
   "Choose" pill opens the selected item too) with ONLY the 6 items
   he chose: Contacts book, Incoming messages, Outgoing messages,
   Invitations to rooms, Ignore-list, About community.
   NOT built: Incoming files, This week best photo, Last week's
   best photo, Invite friend, Important messages.
   Data: one-sided `contacts` + `ignored` arrays (+ `contactDates`
   / `ignoredDates` maps for the list dates) on the users doc —
   the same pattern as favRooms, NO rules change needed. DM
   retention is 3 DAYS + max 50 per box (supersedes the deferred
   6-day plan); room invitations live in the new `roomInvites`
   collection and auto-delete after 8 DAYS. BOTH need a Firestore
   rules publish — see firestore.rules (v51) — the build does NOT
   publish rules; the prune/invite code fails silently until then.
   ============================================================ */
const COMMUNITY_MENU = [
  { id: "contacts", label: "Contacts book" },
  { id: "incoming", label: "Incoming messages" },
  { id: "outgoing", label: "Outgoing messages" },
  { id: "invites", label: "Invitations to rooms" },
  { id: "ignore", label: "Ignore-list" },
  { id: "about", label: "About community" },
];
function openCommunityMenu() {
  state.communitySel = "contacts";
  renderCommunityMenu();
  openModal("communityMenuModal");
  markLive(document.querySelector('.tool-btn[data-view="community"]'));
}
/* v57.3: AVACS own Profile is ONLY the compact table dialog — the
   panel view ("My Profile" wrapper + empty space) is gone (Riad
   2026-12-10). The toolbar Profile button opens this modal; the
   table + editors work exactly as before. */
function openMyProfile() {
  renderProfilePanel();
  openModal("myProfileModal");
  markLive(document.querySelector('.tool-btn[data-view="profile"]'));
}
/* v57.6: AVACS Purse / Settings / Chat rooms are ONLY compact
   dialogs (like the Profile in v57.3) — the panel views are gone
   (Riad 2026-12-10). Each renders its live content on open, then
   opens the modal; the toolbar button is marked live, like Profile. */
function openMyPurse() {
  renderPurseMenu();
  openModal("myPurseModal");
  markLive(document.querySelector('.tool-btn[data-view="purse"]'));
}
function openMySettings() {
  renderSettingsTable();
  openModal("mySettingsModal");
  markLive(document.querySelector('.tool-btn[data-view="settings"]'));
}
function openRoomsDialog() {
  renderRoomsPanel();
  openModal("myRoomsModal");
  markLive(document.querySelector('.tool-btn[data-view="rooms"]'));
}
function renderCommunityMenu() {
  $("communityMenuOptions").innerHTML = COMMUNITY_MENU.map(m => `
    <button type="button" class="search-opt ${state.communitySel === m.id ? "selected" : ""}" data-act="${m.id}">${esc(m.label)}</button>`).join("");
  $("communityMenuOptions").querySelectorAll(".search-opt").forEach(b => b.addEventListener("click", () => {
    // v53: DIRECT-TAP (Riad 2026-12-07 ~14:31) — tapping an item
    // opens it at once; the selection is still recorded so "Choose"
    // opens the same item if the user prefers the pill.
    // v53.1: RE-RENDER after recording the selection — without it
    // the highlight goes stale (it kept showing the previous item)
    // while state moved on, so "Choose" (which reads state) opened
    // the last direct-tapped item instead of the highlighted one.
    // The menu sits underneath the opened view (stacked), so the
    // re-render is invisible to the user.
    state.communitySel = b.dataset.act;
    renderCommunityMenu();
    openCommunityItem(state.communitySel);
  }));
}
$("communityChooseBtn").addEventListener("click", () => openCommunityItem(state.communitySel));
function openCommunityItem(item) {
  // The personal boxes need an account; About community is public
  // (its counts come from publicly readable users docs).
  if (item !== "about" && requireLogin()) return;
  if (item === "contacts") openContactsBook();
  else if (item === "incoming") openDmBox("incoming");
  else if (item === "outgoing") openDmBox("outgoing");
  else if (item === "invites") openInvitesBox();
  else if (item === "ignore") openIgnoreList();
  else if (item === "about") openAboutCommunity();
}

/* ---------- Contacts book (one-sided) ---------- */
/* Add/remove a UID in MY one-sided `contacts` array (+ the date
   map, so the list can show when the contact was added). The
   v50-removed "Send friend request" stays removed — contacts are
   one-sided saves, NOT friend requests. */
async function toggleContact(uid) {
  if (!state.user || !uid || uid === state.user.uid) return false;
  const me = myDoc();
  const contacts = (me && Array.isArray(me.contacts)) ? me.contacts : [];
  const adding = !contacts.includes(uid);
  const dates = { ...((me && me.contactDates) || {}) };
  if (adding) dates[uid] = Date.now(); else delete dates[uid];
  const next = adding ? [...contacts, uid] : contacts.filter(x => x !== uid);
  try {
    await updateDoc(doc(db, "users", state.user.uid), {
      contacts: adding ? arrayUnion(uid) : arrayRemove(uid), contactDates: dates
    });
  } catch (err) {
    toast("Could not be saved: " + friendlyAuthError(err));
    return false;
  }
  // Merge the RESOLVED arrays, not the sentinels — saveProfileField
  // merges raw updates, which would leave {_arrayUnion: [...]} in
  // the local profile (toggleFavRoom does the same resolved merge).
  mergeOwnProfile({ contacts: next, contactDates: dates });
  renderProfilePanel();
  toast(adding ? "Added to Contacts book." : "Removed from Contacts book.");
  return true;
}
function renderContactsBook() {
  const me = myDoc();
  const ids = (me && Array.isArray(me.contacts)) ? me.contacts : [];
  if (!ids.includes(state.contactSel)) state.contactSel = ids[0] || null;
  const dates = (me && me.contactDates) || {};
  $("contactsList").innerHTML = ids.map(uid => {
    const u = state.usersById[uid];
    if (!u) return ""; // contact deleted their account — skip the row
    const sym = u.gender === "male" ? "♂" : u.gender === "female" ? "♀" : "";
    return `<li data-uid="${uid}" class="${state.contactSel === uid ? "selected" : ""}">
      <span class="cb-name"><span class="cb-gender ${u.gender || ""}">${sym}</span>${avatarSvg(u)}${crownSvg(u)}
      <span class="uname" style="color:${colorOf(u)}">${esc(u.nickname)}</span></span>
      <span class="cb-date">${esc(fmtShortDate(dates[uid]))}</span>
      <span class="cb-status ${isOnline(u) ? "on" : "off"}">${isOnline(u) ? "Online" : "Offline"}</span></li>`;
  }).join("") || `<li class="empty">No contacts yet.</li>`;
  $("contactsList").querySelectorAll("li[data-uid]").forEach(el => el.addEventListener("click", () => {
    state.contactSel = el.dataset.uid;
    renderContactsBook();
    const u = state.usersById[el.dataset.uid];
    if (u) openSearchProfile(u); // tap a row → the user popup
  }));
}
function openContactsBook() {
  renderContactsBook();
  openModal("contactsModal", { stack: true });
}
$("contactsInfoBtn").addEventListener("click", () => {
  const u = state.contactSel && state.usersById[state.contactSel];
  if (!u) return toast("Choose a contact first.");
  openAboutUser(u); // v56.2 (Riad 2026-12-09): Info → the full About user dialog (10 fields since v57), like Who in room — AVACS shows the same full info from the Contacts book, not the small profile popup
});

/* ---------- Ignore-list (one-sided) ---------- */
/* Add/remove a UID in MY one-sided `ignored` array (+ the date
   map). Ignore is a user-level block, NOT a report — the Report
   action stays separate. */
async function toggleIgnore(uid) {
  if (!state.user || !uid || uid === state.user.uid) return false;
  const me = myDoc();
  const ignored = (me && Array.isArray(me.ignored)) ? me.ignored : [];
  const adding = !ignored.includes(uid);
  const dates = { ...((me && me.ignoredDates) || {}) };
  if (adding) dates[uid] = Date.now(); else delete dates[uid];
  const next = adding ? [...ignored, uid] : ignored.filter(x => x !== uid);
  try {
    await updateDoc(doc(db, "users", state.user.uid), {
      ignored: adding ? arrayUnion(uid) : arrayRemove(uid), ignoredDates: dates
    });
  } catch (err) {
    toast("Could not be saved: " + friendlyAuthError(err));
    return false;
  }
  // Merge the RESOLVED arrays, not the sentinels (see toggleContact).
  mergeOwnProfile({ ignored: next, ignoredDates: dates });
  renderProfilePanel();
  toast(adding ? "Added to ignore-list." : "Removed from ignore-list.");
  return true;
}
function renderIgnoreList() {
  const me = myDoc();
  const ids = (me && Array.isArray(me.ignored)) ? me.ignored : [];
  if (!ids.includes(state.ignoreSel)) state.ignoreSel = ids[0] || null;
  const dates = (me && me.ignoredDates) || {};
  $("ignoreList").innerHTML = ids.map(uid => {
    const u = state.usersById[uid];
    const name = u ? u.nickname : uid;
    const sym = u && u.gender === "male" ? "♂" : u && u.gender === "female" ? "♀" : "";
    return `<li data-uid="${uid}" class="${state.ignoreSel === uid ? "selected" : ""}">
      <span class="cb-name"><span class="cb-gender ${u ? u.gender || "" : ""}">${sym}</span>${u ? avatarSvg(u) + crownSvg(u) : ""}
      <span class="uname" style="color:${u ? colorOf(u) : "#222"}">${esc(name)}</span></span>
      <span class="cb-date">${esc(fmtShortDate(dates[uid]))}</span></li>`;
  }).join("") || `<li class="empty">List is empty<br>Your ignore-list is empty</li>`;
  $("ignoreDeleteBtn").hidden = ids.length === 0;
  $("ignoreCloseBtn").hidden = ids.length !== 0;
  $("ignoreList").querySelectorAll("li[data-uid]").forEach(el => el.addEventListener("click", () => {
    state.ignoreSel = el.dataset.uid;
    renderIgnoreList();
  }));
}
function openIgnoreList() {
  renderIgnoreList();
  openModal("ignoreModal", { stack: true });
}
$("ignoreDeleteBtn").addEventListener("click", async () => {
  if (!state.ignoreSel) return;
  const uid = state.ignoreSel;
  if (await toggleIgnore(uid)) { state.ignoreSel = null; renderIgnoreList(); }
});
$("ignoreCloseBtn").addEventListener("click", closeTopModal);

/* ---------- Incoming / Outgoing DM boxes ---------- */
/* Fetch all my DM messages (newest chats first, up to 60 per
   chat — more than a box ever shows). One fetch round serves both
   the prune and the box list. */
async function fetchAllDmMessages() {
  const chatsSnap = await getDocs(query(collection(db, "privateChats"),
    where("members", "array-contains", state.user.uid), limit(100)));
  const chats = chatsSnap.docs.map(d => ({ id: d.id, ...d.data() }));
  chats.sort((a, b) => tsMs(b.updatedAt) - tsMs(a.updatedAt));
  const all = [];
  for (const c of chats.slice(0, 10)) {
    const peerId = (c.members || []).find(id => id !== state.user.uid);
    if (!peerId) continue;
    const ms = await getDocs(query(collection(db, "privateChats", c.id, "messages"),
      orderBy("createdAt", "desc"), limit(60)));
    for (const d of ms.docs) all.push({ id: d.id, chatId: c.id, peerId, ...d.data() });
  }
  return all;
}
/* Retention (Riad's Community spec — SUPERSEDES the deferred
   6-day plan): each box keeps the latest 50 messages and deletes
   anything older than 3 DAYS. Runs on box open + after send +
   (throttled) on receive. Best-effort and SILENT: the 3-day
   deletes need the v51 rules publish (until then they are denied
   and the messages simply stay); the 50-count deletes of a peer's
   message younger than 3 days are denied by design — the message
   leaves the box at once (the list is sliced to 50) and is deleted
   once 3 days old. Messages with a pending serverTimestamp are
   never deleted (no readable time yet). Returns the set of deleted
   "chatId/msgId" keys (so a caller that already fetched can hide
   them without re-reading). */
async function pruneDmBoxes(preFetched) {
  if (!state.user) return new Set();
  try {
    const all = (preFetched || await fetchAllDmMessages()).filter(m => tsMs(m.createdAt) > 0);
    const cutoff = Date.now() - 3 * 24 * 60 * 60 * 1000;
    const del = new Set();
    for (const box of [all.filter(m => m.senderId !== state.user.uid), all.filter(m => m.senderId === state.user.uid)]) {
      box.sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
      box.forEach((m, i) => { if (i >= 50 || tsMs(m.createdAt) < cutoff) del.add(m.chatId + "/" + m.id); });
    }
    if (!del.size) return del;
    await Promise.allSettled([...del].map(k => {
      const [chatId, id] = k.split("/");
      return deleteDoc(doc(db, "privateChats", chatId, "messages", id));
    }));
    return del;
  } catch (_) { /* prune is best-effort — never break the app */ return new Set(); }
}
function renderDmBox() {
  const box = state.dmBox;
  if (!box) return;
  $("dmBoxTitle").textContent = box.kind === "incoming" ? "Incoming messages" : "Outgoing messages";
  $("dmBoxList").innerHTML = box.msgs.map(m => {
    const peer = state.usersById[m.peerId];
    const name = peer ? peer.nickname : m.peerId;
    return `<li data-id="${m.id}" class="${box.selectedId === m.id ? "selected" : ""}">
      <span class="uname" style="color:${peer ? colorOf(peer) : "#222"}">${peer ? avatarSvg(peer) + crownSvg(peer) : ""}${esc(name)}</span>
      <span class="cb-date">${esc(fmtShortDate(m.createdAt))}</span>
      <span class="cb-preview">${esc(m.text || "")}</span></li>`;
  }).join("") || `<li class="empty">${box.kind === "incoming" ? "No incoming messages." : "No outgoing messages."}</li>`;
  $("dmBoxList").querySelectorAll("li[data-id]").forEach(el => el.addEventListener("click", () => {
    box.selectedId = el.dataset.id;
    renderDmBox();
    const m = box.msgs.find(x => x.id === el.dataset.id);
    if (m) openDmMessageView(box.kind, m);
  }));
}
async function openDmBox(kind) {
  state.dmBox = { kind, msgs: [], selectedId: null };
  $("dmBoxTitle").textContent = kind === "incoming" ? "Incoming messages" : "Outgoing messages";
  $("dmBoxList").innerHTML = `<li class="empty">Loading...</li>`;
  openModal("dmBoxModal", { stack: true });
  try {
    // One fetch round: prune from it, then show what's left (so a
    // pruned message never flashes in the list).
    const all = await fetchAllDmMessages();
    const deleted = await pruneDmBoxes(all);
    const visible = all
      .filter(m => !deleted.has(m.chatId + "/" + m.id)
        && (kind === "incoming") !== (m.senderId === state.user.uid));
    visible.sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
    state.dmBox.msgs = visible.slice(0, 50);
    if (state.dmBox.msgs.length) state.dmBox.selectedId = state.dmBox.msgs[0].id;
    renderDmBox();
  } catch (e) {
    $("dmBoxList").innerHTML = `<li class="empty">Could not be loaded.</li>`;
    toast("Messages could not be loaded: " + (e.code || e.message));
  }
}
function dmBoxSelected() {
  const box = state.dmBox;
  if (!box) return null;
  return box.msgs.find(m => m.id === box.selectedId) || box.msgs[0] || null;
}
$("dmBoxReadBtn").addEventListener("click", () => {
  const m = dmBoxSelected();
  if (!m) return toast("Choose a message first.");
  openDmMessageView(state.dmBox.kind, m);
});
$("dmBoxAboutBtn").addEventListener("click", () => {
  const m = dmBoxSelected();
  const u = m && state.usersById[m.peerId];
  if (!u) return toast("Choose a message first.");
  openAboutUser(u); // v57.12: AVACS "About user" opens the full About user dialog (was: the Chat menu)
});

/* ---------- v57.12: "Messages history" (AVACS, video 18) ----------
   The Chat menu "Private messages history" item opens this list — ALL
   my private messages, newest first, each row: sender name | preview
   | date (like the AVACS "Messages history" dialog). Tapping a row
   (or Read) opens the green popup for that message. The per-user DM
   thread (openDm) is untouched — it stays reachable from the Chat
   menu "Private message" item. */
function renderPmHistory() {
  const h = state.pmHistory;
  if (!h) return;
  $("pmHistoryList").innerHTML = h.msgs.map(m => {
    const sender = state.usersById[m.senderId];
    const name = sender ? sender.nickname : m.senderId;
    // v57.12: AVACS Messages history rows are ONE line — name |
    // preview | date — plain black text (Riad 2026-12-10: our
    // two-line carded rows did not match AVACS). No avatar/crown
    // and no nick colour here, like AVACS.
    return `<li data-id="${m.id}" class="${h.selectedId === m.id ? "selected" : ""}">
      <span class="uname">${esc(name)}</span>
      <span class="cb-preview">${esc(m.text || "")}</span>
      <span class="cb-date">${esc(fmtShortDate(m.createdAt))}</span></li>`;
  }).join("") || `<li class="empty">No private messages.</li>`;
  $("pmHistoryList").querySelectorAll("li[data-id]").forEach(el => el.addEventListener("click", () => {
    h.selectedId = el.dataset.id;
    renderPmHistory();
    const m = h.msgs.find(x => x.id === el.dataset.id);
    if (m) openDmMessageView("history", m);
  }));
}
async function openPmHistory() {
  state.pmHistory = { msgs: [], selectedId: null };
  $("pmHistoryList").innerHTML = `<li class="empty">Loading...</li>`;
  openModal("pmHistoryModal", { stack: true });
  try {
    // Same source as the DM boxes (fetchAllDmMessages) + the same
    // 3-day/50-cap prune, so a pruned message never flashes here.
    const all = await fetchAllDmMessages();
    const deleted = await pruneDmBoxes(all);
    const visible = all.filter(m => !deleted.has(m.chatId + "/" + m.id));
    visible.sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
    state.pmHistory.msgs = visible.slice(0, 50);
    if (state.pmHistory.msgs.length) state.pmHistory.selectedId = state.pmHistory.msgs[0].id;
    renderPmHistory();
  } catch (e) {
    $("pmHistoryList").innerHTML = `<li class="empty">Could not be loaded.</li>`;
    toast("Messages could not be loaded: " + (e.code || e.message));
  }
}
function pmHistorySelected() {
  const h = state.pmHistory;
  if (!h) return null;
  return h.msgs.find(m => m.id === h.selectedId) || h.msgs[0] || null;
}
$("pmHistoryReadBtn").addEventListener("click", () => {
  const m = pmHistorySelected();
  if (!m) return toast("Choose a message first.");
  openDmMessageView("history", m);
});
/* ---------- DM message view + "Message to X" composer ---------- */
function openDmMessageView(kind, m) {
  const peer = state.usersById[m.peerId] || { uid: m.peerId, nickname: m.peerId };
  state.dmViewMsg = { kind, msg: m, peer };
  $("dmViewTitle").textContent = `${peer.nickname} - ${timeAgo(m.createdAt)} ago`;
  $("dmViewText").textContent = m.text || "";
  // v54: the sender's bought black PM colour shows here too.
  $("dmViewText").classList.toggle("pm-black", pmColorActive(state.usersById[m.senderId]));
  // v57.12: if the popup is already open (a second PM arrived while
  // the first popup is up), update it in place — show the latest one
  // instead of stacking a second popup on top.
  if (!$("dmViewModal").hidden) return;
  openModal("dmViewModal", { stack: true });
}
$("dmViewReplyBtn").addEventListener("click", async () => {
  const v = state.dmViewMsg;
  if (!v) return;
  // AVACS: replying to someone who ignored me shows "Can't send".
  if (await isIgnoredBy(v.peer.uid, state.user.uid)) { showCantSend(); return; }
  openDmComposer(v.peer);
});
$("dmViewAboutBtn").addEventListener("click", () => {
  const v = state.dmViewMsg;
  if (!v) return;
  openSearchProfile(v.peer); // About user → the user popup
});
function openDmComposer(peer) {
  state.dmComposePeer = peer;
  $("dmComposeTitle").textContent = `Message to ${peer.nickname}`;
  $("dmComposeInput").value = "";
  openModal("dmComposeModal", { stack: true });
  setTimeout(() => $("dmComposeInput").focus(), 50);
}
$("dmComposeSmileyBtn").addEventListener("click", () => {
  // The shared smiley picker inserts into the room composer by
  // default — point it at this composer while it is open.
  smileyInsertTarget = "dmComposeInput";
  smileyReturnModal = "dmComposeModal";
  openModal("smileyModal");
});
$("dmComposeSendBtn").addEventListener("click", async () => {
  const text = $("dmComposeInput").value.trim();
  const peer = state.dmComposePeer;
  if (!text || !peer) return;
  if (await isIgnoredBy(peer.uid, state.user.uid)) { showCantSend(); return; }
  const peerLive = state.usersById[peer.uid] || peer;
  if (!(await pmAllows(peerLive))) { toast("This user accepts private messages from contacts only."); return; }
  const chatId = dmChatId(state.user.uid, peer.uid);
  try {
    await setDoc(doc(db, "privateChats", chatId), {
      members: [state.user.uid, peer.uid], updatedAt: serverTimestamp()
    }, { merge: true });
    await addDoc(collection(db, "privateChats", chatId, "messages"), {
      senderId: state.user.uid, text, read: false, createdAt: serverTimestamp()
    });
    await updateDoc(doc(db, "privateChats", chatId), { updatedAt: serverTimestamp(), lastMessage: text });
  } catch (e) {
    toast("Message could not be sent: " + (e.code || e.message));
    return;
  }
  $("dmComposeInput").value = "";
  closeTopModal();
  openInfoModal({ title: "Message sent", text: `Message to ${peer.nickname} successfully sent`, closeLabel: "OK" });
  pruneDmBoxes();
});
$("dmComposeInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("dmComposeSendBtn").click(); });

/* ---------- Invitations to rooms ---------- */
/* Invite `u` to MY CURRENT room. Enforcements (Riad's spec):
   (a) contacts-only recipient + I'm not in their Contacts book,
   (b) the recipient ignored me, (c) they're already in the room.
   A pending invite to the same room is not duplicated. */
async function inviteToRoom(u) {
  if (!state.user || !u || u.uid === state.user.uid) return false;
  const room = state.currentRoom;
  if (!room) { toast("Join a room first."); return false; }
  if (u.pmFilter === "contacts" && !(await isContactOf(u.uid, state.user.uid))) {
    toast("This user accepts invitations from contacts only.");
    return false;
  }
  if (await isIgnoredBy(u.uid, state.user.uid)) { toast("You can not invite this user."); return false; }
  const target = state.usersById[u.uid];
  if (target && target.currentRoom === room.id) { toast("Already in this room."); return false; }
  try {
    // Rules are NOT filters: the roomInvites read rule allows only
    // docs where fromUid == my uid OR toUid == my uid, so the query
    // must filter by MY OWN fromUid (a toUid == invitee query is
    // denied outright). The rest is filtered client-side below.
    const dup = await getDocs(query(collection(db, "roomInvites"), where("fromUid", "==", state.user.uid)));
    if (dup.docs.some(d => { const v = d.data(); return v.toUid === u.uid && v.roomId === room.roomId && v.status === "pending"; })) {
      toast("Invitation already sent.");
      return false;
    }
    await addDoc(collection(db, "roomInvites"), {
      fromUid: state.user.uid, fromNick: (myDoc() || {}).nickname || "",
      toUid: u.uid, roomId: room.roomId, roomName: room.name,
      createdAt: serverTimestamp(), status: "pending"
    });
  } catch (e) {
    // Until the v51 rules are published, roomInvites is denied by
    // the default rule — say so instead of failing silently.
    toast("Invitation could not be sent: " + (e.code || e.message));
    return false;
  }
  // v56: no toast on success — the caller (Chat menu) shows the
  // AVACS confirmation dialog instead. Failure toasts stay.
  return true;
}
function renderInvitesBox() {
  const rows = state.invites;
  if (!rows.includes(state.inviteSel) && rows.length) state.inviteSel = rows[0].id;
  if (!rows.length) state.inviteSel = null;
  $("invitesList").innerHTML = rows.map(inv => {
    const from = state.usersById[inv.fromUid];
    const name = from ? from.nickname : (inv.fromNick || inv.fromUid);
    return `<li data-id="${inv.id}" class="${state.inviteSel === inv.id ? "selected" : ""}">
      <span class="uname" style="color:${from ? colorOf(from) : "#222"}">${from ? avatarSvg(from) + crownSvg(from) : ""}${esc(name)}</span>
      <span class="cb-date">${esc(fmtShortDate(inv.createdAt))}</span>
      <span class="cb-preview">${esc(inv.roomName || "")}</span></li>`;
  }).join("") || `<li class="empty">No invitations<br>You don't have invitations</li>`;
  $("inviteAcceptBtn").hidden = rows.length === 0;
  $("inviteDeclineBtn").hidden = rows.length === 0;
  $("inviteCloseBtn").hidden = rows.length !== 0;
  $("invitesList").querySelectorAll("li[data-id]").forEach(el => el.addEventListener("click", () => {
    state.inviteSel = el.dataset.id;
    renderInvitesBox();
  }));
}
async function openInvitesBox() {
  state.invites = [];
  state.inviteSel = null;
  $("invitesList").innerHTML = `<li class="empty">Loading...</li>`;
  openModal("invitesModal", { stack: true });
  try {
    const snap = await getDocs(query(collection(db, "roomInvites"), where("toUid", "==", state.user.uid)));
    const cutoff = Date.now() - 8 * 24 * 60 * 60 * 1000;
    const rows = [];
    for (const d of snap.docs) {
      const inv = { id: d.id, ...d.data() };
      if (inv.status !== "pending") continue;
      const t = tsMs(inv.createdAt);
      // Auto-delete after 8 DAYS (the recipient may delete them —
      // covered by the v51 rules; denied deletes fail silently).
      if (t > 0 && t < cutoff) { deleteDoc(doc(db, "roomInvites", d.id)).catch(() => {}); continue; }
      rows.push(inv);
    }
    rows.sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
    state.invites = rows;
    renderInvitesBox();
  } catch (e) {
    $("invitesList").innerHTML = `<li class="empty">Could not be loaded.</li>`;
    toast("Invitations could not be loaded: " + (e.code || e.message));
  }
}
$("inviteAcceptBtn").addEventListener("click", async () => {
  const inv = state.invites.find(i => i.id === state.inviteSel);
  if (!inv) return toast("Choose an invitation first.");
  const room = state.rooms.find(r => r.roomId === inv.roomId);
  await deleteDoc(doc(db, "roomInvites", inv.id)).catch(() => {});
  state.invites = state.invites.filter(i => i.id !== inv.id);
  state.inviteSel = null;
  renderInvitesBox();
  closeTopModal();
  if (!room) { toast("That room no longer exists."); return; }
  tryJoinRoom(room.id);
});
$("inviteDeclineBtn").addEventListener("click", async () => {
  const inv = state.invites.find(i => i.id === state.inviteSel);
  if (!inv) return toast("Choose an invitation first.");
  await deleteDoc(doc(db, "roomInvites", inv.id)).catch(() => {});
  state.invites = state.invites.filter(i => i.id !== inv.id);
  state.inviteSel = null;
  renderInvitesBox();
});
$("inviteCloseBtn").addEventListener("click", closeTopModal);

/* ---------- About community ---------- */
/* ONLY the 3 stats Riad chose: New for 24h, Total users, Time on
   server. Aggregates need no new index (single-field range +
   count). A failed count shows "—" instead of crashing. Total
   users excludes the placeholder doc. */
async function openAboutCommunity() {
  const table = $("aboutCommunityTable");
  const row = (label, value) => `<div class="profile-row static"><span class="sf-label">${esc(label)}</span><span class="sf-value">${esc(value)}</span></div>`;
  table.innerHTML = row("New for 24h", "…") + row("Total users", "…") + row("Time on server", fmtDate(new Date()));
  openModal("aboutCommunityModal", { stack: true });
  let total = "—", fresh = "—";
  try {
    const all = await getCountFromServer(query(collection(db, "users")));
    total = String(Math.max(0, all.data().count - 1));
  } catch (_) { /* keep "—" */ }
  try {
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const snap = await getCountFromServer(query(collection(db, "users"), where("createdAt", ">=", since)));
    fresh = String(snap.data().count);
  } catch (_) { /* keep "—" */ }
  table.innerHTML = row("New for 24h", fresh) + row("Total users", total) + row("Time on server", fmtDate(new Date()));
}
$("aboutCommunityOkBtn").addEventListener("click", closeTopModal);

/* ---------- Find by Room ID ---------- */
function openRoomIdDialog() {
  $("roomIdInput").value = "";
  // v57.6: the ID dialog stacks ON TOP of the Rooms dialog.
  openModal("roomIdModal", { stack: true });
  setTimeout(() => $("roomIdInput").focus(), 50);
}
$("roomIdFindBtn").addEventListener("click", async () => {
  const raw = $("roomIdInput").value.trim();
  if (!/^\d+$/.test(raw)) { toast("Enter a valid Room ID."); return; }
  const n = parseInt(raw, 10);
  closeTopModal();
  try {
    const snap = await getDocs(query(collection(db, "rooms"), where("roomId", "==", n)));
    if (snap.empty) { toast("Room not found."); return; }
    const d = snap.docs[0];
    const room = { id: d.id, ...d.data() };
    state.roomsSelectedId = room.id;
    renderRoomsPanel();
    // v57.6: About stacks ON TOP of the Rooms dialog.
    openAboutRoom(room, { stack: true });
  } catch (err) {
    toast("Room could not be found: " + (err.code || err.message));
  }
});
$("roomIdCancelBtn").addEventListener("click", closeTopModal);
$("roomIdInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("roomIdFindBtn").click(); });

/* ---------- Rooms panel + list popup pills ---------- */
/* v49: the main panel has ONLY "Enter" (AVACS) — it enters the
   selected room (default: the top room, set by renderRoomsPanel).
   "Enter in room" + "Menu" live in the list views; Menu opens the
   room menu whose only entry is "Create a new room". */
// v57.6: the old Rooms X is gone (the dialog's X is data-close).
$("roomsEnterBtn").addEventListener("click", () => {
  const r = selectedRoom();
  if (!r) return toast("Choose a room first.");
  closeModals(); // v57.6: entering from the dialog closes it (like roomListEnterBtn) so the room is visible
  tryJoinRoom(r.id);
});
$("roomListEnterBtn").addEventListener("click", () => {
  const r = selectedRoom();
  if (!r) return toast("Choose a room first.");
  closeModals(); tryJoinRoom(r.id);
});
/* v57.7 (Riad 2026-12-10): the list Menu gains "Add to favourites
   rooms list" (AVACS) — it was missing, so the button did nothing.
   The label flips to Remove when the selected room is a favourite;
   hidden when no room is selected. */
function renderRoomMenu() {
  const r = selectedRoom();
  const btn = $("roomMenuFavBtn");
  if (!r) { btn.hidden = true; return; }
  btn.hidden = false;
  btn.textContent = isFavRoom(r.id) ? "Remove from favourites rooms list" : "Add to favourites rooms list";
}
$("roomListMenuBtn").addEventListener("click", () => {
  renderRoomMenu();
  openModal("roomMenuModal", { stack: true });
});
$("roomMenuCreateBtn").addEventListener("click", () => {
  if (requireLogin()) return;
  // v57.7: Amateur rating (500+) required to create a room.
  if (!canCreateRoom()) return showCreateRoomBlocked();
  // v57.12: the create form follows the list it was opened from —
  // from the Private rooms list the room starts locked (private),
  // from anywhere else it starts public. The user can still flip
  // the checkbox. (Before this, the form always started public, so
  // a room created from the Private list came out Public.)
  const fromPrivate = state.roomList && state.roomList.kind === "private";
  $("newRoomLocked").checked = !!fromPrivate;
  $("newRoomPwWrap").hidden = !fromPrivate;
  if (fromPrivate) $("newRoomPw").value = "";
  openModal("roomModal"); // closes the menu + list, opens the create form
});
$("roomMenuFavBtn").addEventListener("click", async () => {
  const r = selectedRoom();
  if (!r) return toast("Choose a room first.");
  await toggleFavRoom(r);
  renderRoomMenu(); // flip the label at once
});
$("roomListPrevBtn").addEventListener("click", () => {
  if (!state.roomList) return;
  state.roomList.page = Math.max(0, state.roomList.page - 1);
  renderRoomListModal();
});
$("roomListNextBtn").addEventListener("click", () => {
  if (!state.roomList) return;
  state.roomList.page++;
  renderRoomListModal();
});

/* ---------- Room members ---------- */
function renderMembers() {
  const online = Object.values(state.usersById).filter(u => isOnline(u));
  $("membersList").innerHTML = online.map(u => `
    <li data-uid="${u.uid}"><img src="${avatarOf(u)}">${avatarSvg(u)}${crownSvg(u)}<span class="uname" style="color:${colorOf(u)}">${esc(u.nickname)}</span>
    <span class="uinfo">${esc(u.brId)} • ${esc(u.country || "")}</span></li>`).join("") || "<li>No one is online.</li>";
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
    renderToolbarCounts(); // v49: only the toolbar M/F capsule is left (the sidebar lists are gone)
    renderRoomsPanel(); // v48: the M/F counts follow the users snapshot live
    // Live ban enforcement: if an admin banned me while I am online,
    // sign out at once instead of waiting for the next login.
    const me = state.user && state.usersById[state.user.uid];
    if (me && me.banned && state.profile && !state.profile.banned) {
      state.profile = me;
      toast("This account has been banned.");
      clearCurrentRoom();
      signOut(auth).catch(() => {});
    }
  }, (err) => {
    console.error("users listener:", err);
    toast("User list could not be loaded: " + (err.code || err.message));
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

/* v49: was renderUserLists — the sidebar (Online list, Friends list)
   and the Community panel view (all-users list) are gone. The only
   live counts left are the toolbar M/F capsule badges (male/female
   online, including yourself — like the AVACS blue/pink pills).
   Gender "" or "other" is counted in neither. */
function renderToolbarCounts() {
  const all = Object.values(state.usersById);
  const onlineAll = all.filter(u => isOnline(u));
  $("maleCount").textContent = onlineAll.filter(u => u.gender === "male").length;
  $("femaleCount").textContent = onlineAll.filter(u => u.gender === "female").length;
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
  $("pmMeta").textContent = profileMetaLine(u, "Other");
  $("pmDmBtn").onclick = () => { if (requireLogin()) return; closeModals(); openDm(u); };
  $("pmReportBtn").onclick = () => { if (requireLogin()) return; reportUser(u); };
  openModal("profileModal");
}

/* v50: friend requests can no longer be SENT from the UI (Riad
   2026-12-06 — the sidebar Friend requests list is gone in v49, so
   requests could never be accepted). The profile popup's "Friend
   request" button is removed. v51: the search profile menu's
   "Add to Contacts book" action is NOT a friend request — it is
   the one-sided Contacts book save (toggleContact), which Riad
   asked for in the Community spec. The underlying friends data +
   logic stay intact; the v45 PM filter no longer uses them (v51:
   it checks the recipient's one-sided `contacts` array). */

/* v49: was subscribeFriendRequests — the sidebar (incl. the Friend
   requests list) is gone, so the friendRequests subscription goes with
   it. The only friends subscription left is the one keeping
   state.friendIds fresh for the v45 PM filter ("Accept from Contact
   Book only"). Friend requests still arrive in Firestore; there is no
   UI to accept them until a later version. No Firestore data is
   deleted. */
function subscribeFriends() {
  onSnapshot(query(collection(db, "friends"), where("members", "array-contains", state.user.uid)), () => refreshFriendIds());
}

/* v49: was renderFriendList — the sidebar friend list is gone, but the
   PM filter still needs state.friendIds. Keeps the Firestore read and
   the friendIds set; writes no DOM. */
async function refreshFriendIds() {
  if (!state.user) return;
  const snap = await getDocs(query(collection(db, "friends"), where("members", "array-contains", state.user.uid)));
  state.friendIds = new Set(snap.docs.flatMap(d => d.data().members).filter(id => id !== state.user.uid));
}

async function reportUser(u) {
  const reason = prompt("Why are you reporting? (e.g. abuse / spam / harassment)");
  if (!reason) return;
  await addDoc(collection(db, "reports"), {
    reporterId: state.user.uid, targetId: u.uid, reason,
    status: "open", createdAt: serverTimestamp()
  });
  closeModals(); toast("Report sent. An admin will review it.");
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
   users get no photo at registration (v57.8 removed the setup
   form's DiceBear avatar); a real photo would be a Storage upload
   (none exists yet, Storage is off). So "With photo" honestly
   returns nobody today, and "Without photo" returns everyone. */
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
  if (from != null && to != null && from > to) return toast("From age cannot be greater than To age.");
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
    || "<li>No one found.</li>";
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
  if (!u) return toast("Choose a user first.");
  openSearchProfile(u);
});

/* ---------- Chat menu (user popup) ----------
   v55: the AVACS "Chat menu" (video 12) — opens when a user's name
   is tapped in the room (the chat-log name click routes here now)
   and from Search / contacts / Who in the room, which share this
   menu. 12 items in AVACS order. NOT built (Riad — added LATER):
   View photo, Photoalbums, Send (files), Distance, Make gift,
   Transfer from purse (v55.2: removed from the menu — Riad says
   LATER; the Purse panel transfer history stays, and the transfer
   dialog itself stays for later).
   NOT built (not needed): Link to chat, Message to chat.
   "Information" opens the simple profile popup (its full content
   comes later); Rating shows rank name + count in the menu
   (v57: "Rating - Novice [117]"). Room items
   (Set "Read only", About room, Turn on/off Antiflood, Who have
   access) belong to the room the menu was opened from — the
   current room. Direct-tap (v53) runs an item at once; Choose and
   Apply both run the selected item; "Who in room" opens the room's
   online list. */
const SEARCH_PROFILE_ACTIONS = [
  { id: "dm", label: "Private message" },
  { id: "history", label: "Private messages history" },
  { id: "info", label: "Information" },
  { id: "rating", label: "Rating" },
  { id: "status", label: "Status" },
  { id: "readonly", label: "Set \"Read only\"" },
  { id: "contacts", label: "Add to Contacts book" },
  { id: "aboutroom", label: "About room" },
  { id: "antiflood", label: "Turn on/off Antiflood" },
  { id: "whoaccess", label: "Who have access" },
  { id: "transfer", label: "Transfer from purse" },
  { id: "invite", label: "Invite to room" },
  { id: "ignore", label: "Add to ignore-list" }
];
/* The room this Chat menu belongs to — the room the user was in
   when the name was tapped (the current room). Room items are
   hidden without it. */
function chatMenuRoom() { return state.currentRoom || null; }
/* Which of the 13 items to show for this target user: room items
   need a room; Set "Read only" and Turn on/off Antiflood need the
   viewer to be the room creator, a moderator or the owner; Who
   have access is for private rooms only. v57.5: Set "Read only"
   also needs the TARGET user to be in this room. */
function chatMenuActions(u) {
  const room = chatMenuRoom();
  const me = state.user ? state.user.uid : null;
  const manager = room && me ? isRoomManager(room, me) : false;
  // v57.4: Set "Read only" is also open to admin + Super Moderator
  // (canSetReadOnly); Antiflood stays manager-only.
  const roManager = room && me ? canSetReadOnly(room, me) : false;
  // v57.5 (Riad 2026-12-10): Set "Read only" shows ONLY for a user
  // who is IN this room — not for someone found via Search / Contacts
  // who is in another room or nowhere. Read-only is a room-scoped
  // action, so the target must be in the room it applies to.
  const target = (u && state.usersById[u.uid]) || u;
  const targetInRoom = !!room && !!target && target.currentRoom === room.id;
  return SEARCH_PROFILE_ACTIONS.filter(a => {
    if (a.id === "readonly") return !!roManager && !!room && targetInRoom;
    if (a.id === "aboutroom") return !!room;
    if (a.id === "antiflood") return !!manager && !!room;
    if (a.id === "whoaccess") return !!room && !!room.locked;
    return true;
  });
}
function searchProfileActionLabel(a, u) {
  if (a.id === "contacts") return isMyContact(u.uid) ? "Remove from Contacts book" : "Add to Contacts book";
  if (a.id === "ignore") return isMyIgnored(u.uid) ? "Remove from ignore-list" : "Add to ignore-list";
  // v57: Rating shows rank name + count in the menu, like AVACS
  // ("Rating - Novice [117]"); v55.2 had the plain "Rating" label
  // while rank names were still deferred.
  if (a.id === "rating") return `Rating - ${ratingLabelOf(u)}`;
  if (a.id === "antiflood") {
    const room = chatMenuRoom();
    return antifloodActive(room) ? "Turn off Antiflood" : "Turn on Antiflood";
  }
  // v56: the Invite label carries the CURRENT room name, like AVACS
  // ("Invite to 'Rrr'"). Without a room it falls back to the plain label.
  if (a.id === "invite") {
    const room = chatMenuRoom();
    return room ? `Invite to '${room.name}'` : "Invite to room";
  }
  return a.label;
}
function openSearchProfile(u) {
  searchState.profileUid = u.uid;
  searchState.profileAction = "dm";
  // v57.15: header shows the target user AVACS-style — gender icon +
  // "Nick: COUNTRY" (video 1: "Riad: BANGLADESH"; video 13: "d: IRAN").
  // Restores the name line wrongly removed in v57.3 — Riad 2026-12-10
  // ("বাদ দিছোস কেন" — it was fine before, do not remove it again).
  const sym = u.gender === "male" ? "♂" : u.gender === "female" ? "♀" : "";
  const symClass = u.gender === "male" ? "male" : u.gender === "female" ? "female" : "";
  const country = u.country ? String(u.country).toUpperCase() : "";
  $("searchProfileTitle").innerHTML =
    (sym ? `<span class="cm-title-gender ${symClass}">${sym}</span>` : "")
    + esc(u.nickname) + (country ? `: ${esc(country)}` : "");
  renderSearchProfileMenu(u);
  openModal("searchProfileModal", { stack: true });
}
/* v55.2: AVACS menu icons (hand-drawn inline SVG, AVACS size) —
   Information = blue "i", Set "Read only" = gold crown,
   Add to Contacts book = notebook. The other items have no icon
   in AVACS. The info circle carries a white stroke so it still
   reads on the blue selected row. */
function chatMenuIcon(id) {
  if (id === "info") return `<svg class="cm-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10" fill="#1e6fd9" stroke="#fff" stroke-width="1"/><rect x="10.8" y="10" width="2.4" height="8" rx="1.2" fill="#fff"/><circle cx="12" cy="7" r="1.6" fill="#fff"/></svg>`;
  if (id === "readonly") return `<svg class="cm-icon" viewBox="0 0 40 36" aria-hidden="true"><path d="M3 31 L5 11 L11 16 L14 21 L20 22 L26 21 L29 16 L35 11 L37 31 Z" fill="#e8a020" stroke="#b97d10" stroke-width="1.3" stroke-linejoin="round"/><rect x="3" y="26.5" width="34" height="4.5" fill="#8a5a08"/><circle cx="5" cy="11" r="1.7" fill="#ffd97a"/><circle cx="35" cy="11" r="1.7" fill="#ffd97a"/><circle cx="20" cy="8" r="1.7" fill="#ffd97a"/></svg>`;
  if (id === "contacts") return `<svg class="cm-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="2" fill="#fff" stroke="#e07830" stroke-width="1.6"/><line x1="9" y1="8" x2="16" y2="8" stroke="#e07830" stroke-width="1.6"/><line x1="9" y1="12" x2="16" y2="12" stroke="#e07830" stroke-width="1.6"/><line x1="9" y1="16" x2="14" y2="16" stroke="#e07830" stroke-width="1.6"/><line x1="5" y1="7" x2="3" y2="7" stroke="#e07830" stroke-width="1.6"/><line x1="5" y1="12" x2="3" y2="12" stroke="#e07830" stroke-width="1.6"/><line x1="5" y1="17" x2="3" y2="17" stroke="#e07830" stroke-width="1.6"/></svg>`;
  return "";
}
/* v55.2: AVACS group dividers — thin gold lines between item
   groups (Private message/history | Information…Contacts |
   About room…Who have access | Transfer/Invite/ignore). The divider falls
   on the last visible item of a group when a later group follows,
   so gating (manager-only, private-only) moves it correctly. */
const CHAT_MENU_GROUP = { dm: 1, history: 1, info: 3, rating: 3, status: 3, readonly: 3, contacts: 3, aboutroom: 4, antiflood: 4, whoaccess: 4, transfer: 5, invite: 5, ignore: 5 };
function renderSearchProfileMenu(p) {
  const actions = chatMenuActions(p);
  // The selected action may have been hidden by gating (e.g. the
  // room changed) — fall back to the first visible action.
  if (!actions.some(a => a.id === searchState.profileAction)) {
    searchState.profileAction = actions.length ? actions[0].id : "dm";
  }
  // v55.2: NO "No photo" / role / "Distance is unknown" label rows
  // (Riad: they do not belong in the menu). AVACS icons on the
  // items that have them, and a gold divider after the last visible
  // item of a group when a later group follows.
  $("searchProfileMenu").innerHTML =
    actions.map((a, i) => {
      const next = actions[i + 1];
      const groupEnd = next && CHAT_MENU_GROUP[next.id] > CHAT_MENU_GROUP[a.id];
      return `<li class="action ${searchState.profileAction === a.id ? "selected" : ""}${groupEnd ? " group-end" : ""}" data-action="${a.id}">${chatMenuIcon(a.id)}${searchProfileActionLabel(a, p)}</li>`;
    }).join("");
  $("searchProfileMenu").querySelectorAll("li.action").forEach(el => el.addEventListener("click", async () => {
    // v55: DIRECT-TAP (v53 style) — tapping an item runs it at once;
    // the selection is still recorded so Choose/Apply run the same
    // item if the user prefers the pills. Capture the action first:
    // the re-render below replaces the menu's children.
    const act = el.dataset.action;
    searchState.profileAction = act;
    renderSearchProfileMenu(p);
    await runSearchProfileAction(act, p);
  }));
}
function runChatMenuSelected() {
  const u = state.usersById[searchState.profileUid];
  if (!u) return closeModals();
  runSearchProfileAction(searchState.profileAction, u);
}
$("searchProfileApplyBtn").addEventListener("click", runChatMenuSelected);
$("searchProfileWhoBtn").addEventListener("click", () => {
  const room = chatMenuRoom();
  if (!room) return toast("Join a room first.");
  openWhoInRoom(room);
});
async function runSearchProfileAction(action, u) {
  const room = chatMenuRoom();
  if (action === "dm") {
    // v57.14: AVACS "Private message" opens the "Message to X"
    // composer (black dialog: input + Send + Add smiley), NOT the
    // DM thread with bubbles. Riad 2026-12-10: "Private মেসেজ এর
    // কথা বলছি" — the thread is not what AVACS shows here. The
    // composer already shows "Message sent" after sending, exactly
    // like AVACS. The thread stays reachable from the profile
    // popup's DM button and the DM list.
    closeModals();
    if (requireLogin()) return;
    openDmComposer(u);
  } else if (action === "history") {
    // v57.12: AVACS "Private messages history" opens the "Messages
    // history" LIST (all PMs, newest first) — it used to open the DM
    // thread with this user, same as "Private message".
    closeModals();
    if (requireLogin()) return;
    openPmHistory();
  } else if (action === "info") {
    openAboutUser(u); // v56: the full About user dialog (10 fields since v57), AVACS-style — replaces the simple profile popup
  } else if (action === "rating") {
    // v57: AVACS Rating dialog — a proper two-column table
    // (Messages / Private messages / Rating) with rank name +
    // count ("Rating Novice [117]"), OK button.
    openInfoModal({
      title: "Rating",
      bodyHtml: `<div class="rating-table">`
        + `<div class="rt-row"><span class="rt-label">Messages</span><span class="rt-value">${Number(u.messageCount) || 0}</span></div>`
        + `<div class="rt-row"><span class="rt-label">Private messages</span><span class="rt-value">${Number(u.pmCount) || 0}</span></div>`
        + `<div class="rt-row"><span class="rt-label">Rating</span><span class="rt-value">${ratingLabelOf(u)}</span></div>`
        + `</div>`,
      closeLabel: "OK"
    });
  } else if (action === "status") {
    openInfoModal({
      title: "User's status",
      text: `User ${u.nickname} is ${isOnline(u) ? "online" : "offline"}.`,
      closeLabel: "Close"
    });
  } else if (action === "readonly") {
    if (requireLogin()) return;
    if (!room) return toast("Join a room first.");
    await runSetReadOnly(room, u);
  } else if (action === "contacts") {
    if (requireLogin()) return;
    if (await toggleContact(u.uid)) renderSearchProfileMenu(u); // label flips Add <-> Remove
  } else if (action === "aboutroom") {
    if (!room) return toast("Join a room first.");
    openAboutRoom(room, { stack: true });
  } else if (action === "antiflood") {
    if (requireLogin()) return;
    if (!room) return toast("Join a room first.");
    await runAntiflood(room);
  } else if (action === "whoaccess") {
    if (requireLogin()) return;
    if (!room) return toast("Join a room first.");
    openWhoHaveAccess(room);
  } else if (action === "transfer") {
    // v56: Transfer from purse is BACK in the Chat menu (Riad:
    // "এখন ফিরবে" — it returns now). Reuses the v54 transfer dialog
    // (amount entry, balance-limited, not-enough handling).
    if (requireLogin()) return;
    openPurseTransfer(u);
  } else if (action === "invite") {
    if (requireLogin()) return;
    // v56: on success show the AVACS confirmation dialog
    // ("Invitation to room 'Rrr' sent to user d", OK) — the old
    // "Invitation sent." toast gave no visible confirmation.
    if (await inviteToRoom(u)) {
      const r = chatMenuRoom();
      openInfoModal({
        title: `Invite to '${r ? r.name : ""}'`,
        text: `Invitation to room '${r ? r.name : ""}' sent to user ${u.nickname}`,
        closeLabel: "OK"
      });
    }
  } else if (action === "ignore") {
    if (requireLogin()) return;
    if (await toggleIgnore(u.uid)) renderSearchProfileMenu(u); // label flips Add <-> Remove
  }
}

/* ---------- v55: Set "Read only" / withdraw (Chat menu) ----------
   Only a room creator, moderator or owner may restrict a user, and
   the room owner and creator can NEVER be set read-only (a
   moderator cannot restrict them either). AVACS asks for a reason
   ("Enter reason") and posts a system line; withdrawing posts
   "full access granted". */
async function runSetReadOnly(room, u) {
  const me = state.user.uid;
  if (u.uid === me) return toast("You cannot set yourself read-only.");
  if (u.uid === room.ownerId) return toast("The room owner cannot be set read-only.");
  if (u.uid === room.creatorId) return toast("The room creator cannot be set read-only.");
  // v56: an admin may also restrict (the "Users in room" Set to
  // read-only button is shown to creator / moderator / owner / admin).
  // v57.4: a Super Moderator may also restrict (Riad 2026-12-10).
  if (!canSetReadOnly(room, me)) return toast("Only the room creator, a moderator, the owner, an admin or a Super Moderator can do this.");
  // v57.5 (Riad 2026-12-10): read-only only applies to a user who is
  // IN this room (the target may have left since the menu opened).
  const target = state.usersById[u.uid] || u;
  if (target.currentRoom !== room.id) return toast("This user is not in this room.");
  if (isReadOnly(room, u.uid)) {
    // AVACS "Already Read Only" — offer to withdraw the restriction.
    openInfoModal({
      title: "Already Read Only",
      text: `User ${u.nickname} already in "Read only" mode. Withdraw restrictions?`,
      primaryLabel: "Withdraw",
      onPrimary: () => withdrawReadOnly(room, u),
      closeLabel: "Cancel"
    });
    return;
  }
  openFieldDialog({
    title: "Enter reason", type: "text", value: "", maxLength: 100,
    okLabel: "Set", cancelLabel: "Cancel",
    onOk: async (reason) => {
      reason = (reason || "").trim();
      closeTopModal();
      try {
        await updateDoc(doc(db, "rooms", room.id), {
          readOnly: arrayUnion(u.uid),
          readOnlyReasons: { ...(room.readOnlyReasons || {}), [u.uid]: reason }
        });
        if (!room.readOnly) room.readOnly = [];
        if (!room.readOnly.includes(u.uid)) room.readOnly.push(u.uid);
        room.readOnlyReasons = { ...(room.readOnlyReasons || {}), [u.uid]: reason };
        await postRoomSystemMessage(room, `${myDoc().nickname} set ${u.nickname} in "Read only". Reason: ${reason || "r.o"}`);
        toast(`${u.nickname} is now in "Read only" mode.`);
      } catch (err) {
        toast("Could not be saved: " + friendlyAuthError(err));
      }
    }
  });
}
async function withdrawReadOnly(room, u) {
  try {
    const reasons = { ...(room.readOnlyReasons || {}) };
    delete reasons[u.uid];
    await updateDoc(doc(db, "rooms", room.id), {
      readOnly: arrayRemove(u.uid),
      readOnlyReasons: reasons
    });
    if (room.readOnly) room.readOnly = room.readOnly.filter(id => id !== u.uid);
    room.readOnlyReasons = reasons;
    await postRoomSystemMessage(room, `${myDoc().nickname} full access granted to user ${u.nickname}`);
    toast(`Full access granted to ${u.nickname}.`);
  } catch (err) {
    toast("Could not be saved: " + friendlyAuthError(err));
  }
}

/* ---------- v55: Turn on/off Antiflood (Chat menu) ----------
   AVACS: "When 'turned on' - Antiflood forbids posting messages to
   this room for users who have less than 1000 messages or users who
   have 'Unconfirmed' status during 60 minutes". On = 60 minutes
   from now (antifloodUntil); off clears the flag. There is no
   "Unconfirmed" status system, so the gate is <1000 messages. */
async function runAntiflood(room) {
  const me = state.user.uid;
  if (!isRoomManager(room, me)) return toast("Only the room creator, a moderator or the owner can do this.");
  const on = antifloodActive(room);
  openInfoModal({
    title: on ? "Turn off Antiflood?" : "Turn on Antiflood?",
    text: `When "turned on" - Antiflood forbids posting messages to this room for users who have less than 1000 messages or users who have "Unconfirmed" status during 60 minutes`,
    primaryLabel: on ? "Turn off" : "Turn on",
    onPrimary: async () => {
      try {
        if (on) {
          await updateDoc(doc(db, "rooms", room.id), { antiflood: false, antifloodUntil: null });
          room.antiflood = false; room.antifloodUntil = null;
          toast("Antiflood turned off.");
        } else {
          const until = new Date(Date.now() + 60 * 60 * 1000);
          await updateDoc(doc(db, "rooms", room.id), { antiflood: true, antifloodUntil: until });
          room.antiflood = true; room.antifloodUntil = until;
          toast("Antiflood turned on for 60 minutes.");
        }
        const pu = state.usersById[searchState.profileUid];
        if (pu) renderSearchProfileMenu(pu); // the label flips Turn on <-> Turn off
      } catch (err) {
        toast("Could not be saved: " + friendlyAuthError(err));
      }
    },
    closeLabel: "Cancel"
  });
}

/* ---------- v55: Who have access (Chat menu, private rooms) ----------
   The users who have access to a private room: its owner, creator
   and moderators, the users currently in it, and the users with a
   pending invitation (the ones the viewer sent — the roomInvites
   rules only let a user read invites they sent or received). */
async function openWhoHaveAccess(room) {
  const seen = new Set();
  const rows = [];
  const addUser = (uid, note) => {
    if (!uid || seen.has(uid)) return;
    seen.add(uid);
    const u = state.usersById[uid];
    rows.push(`<li>${u ? `${avatarSvg(u)}${crownSvg(u)}<span class="uname" style="color:${colorOf(u)}">${esc(u.nickname)}</span>` : `<span class="uname">${esc(uid)}</span>`}<span class="uinfo">${esc(note)}</span></li>`);
  };
  addUser(room.ownerId, "Owner");
  addUser(room.creatorId, "Creator");
  (room.moderators || []).forEach(id => addUser(id, "Moderator"));
  roomOccupants(room.id).users.forEach(u => addUser(u.uid, "In this room"));
  try {
    const snap = await getDocs(query(collection(db, "roomInvites"), where("fromUid", "==", state.user.uid)));
    snap.docs.forEach(d => {
      const v = d.data();
      if (v.roomId === room.roomId && v.status === "pending") addUser(v.toUid, "Invited");
    });
  } catch (_) { /* invites are best-effort here */ }
  openRoomInfoList(`Who have access - ${roomDisplayName(room)}`, rows.join("") || "<li>No one has access yet.</li>");
}

/* ---------- v55: generic room list modal ----------
   One list modal shared by List of moderators, In "Read only"
   mode and Who have access. */
function openRoomInfoList(title, rowsHtml) {
  $("roomInfoListTitle").textContent = title;
  $("roomInfoList").innerHTML = rowsHtml;
  openModal("roomInfoListModal", { stack: true });
}

/* ============================================================
   v54 — PURSE AND SERVICES (Riad 2026-12-07 ~14:43–14:46, video 11)
   AVACS Purse menu, but ONLY the 7 items Riad chose, in AVACS
   order: Transfers to/from user, Purse services history, Amount
   in purse, Add news, Invisibility mode, Change room background,
   Private messages color. NOT built: Statistics, Merchants,
   Roulette, Lottery, Bonusolizator, Post announcement, Vote for
   room, I'm Super-Moderator!, Doorman, My gifts, Via SMS payments,
   room background IMAGE (needs Storage/Blaze — declined), SM
   powers (deferred — Riad gives that work later).
   Balance: `purseBalance` on the users doc (default $0.00). The
   ADMIN gives coins (Riad's decision) — no free starting balance.
   A user may only DECREASE their own balance (rules enforce it);
   the admin may set any value. Purchases run in a transaction
   (balance check + deduction + effect, atomic). Both histories
   are kept 1 MONTH, then auto-deleted (prune on open, throttled).
   The menu is direct-tap (v53) with a Choose pill, like Community.
   ============================================================ */
const PURSE_MENU = [
  { id: "transfers", label: "Transfers to/from user" },
  { id: "services", label: "Purse services history" },
  { id: "amount", label: "Amount in purse" },
  { id: "news", label: "Add news" },
  { id: "invis", label: "Invisibility mode" },
  { id: "roombg", label: "Change room background" },
  { id: "pmcolor", label: "Private messages color" },
];
/* AVACS invisibility prices, exactly as in video 11. */
const INVIS_PERIODS = [
  { id: "2h", label: "2 hours", hours: 2, price: 0.20 },
  { id: "1d", label: "1 day", hours: 24, price: 5.00 },
  { id: "1w", label: "1 week", hours: 24 * 7, price: 20.00 },
  { id: "1m", label: "1 month", hours: 24 * 30, price: 50.00 },
  { id: "6m", label: "6 months", hours: 24 * 30 * 6, price: 200.00 },
  { id: "1y", label: "1 year", hours: 24 * 365, price: 300.00 },
];
const PURSE_NEWS_SHOWS = 7;              // each news item shows 7 times
const PURSE_NEWS_GAP_MS = 17 * 60 * 1000; // 17 minutes between shows
const PURSE_NEWS_SHOW_MS = 60_000;        // one show lasts ~1 minute
const PURSE_HISTORY_MS = 30 * 24 * 60 * 60 * 1000; // histories kept 1 month
const PM_COLOR_DAYS = 3;
const PM_COLOR_PRICE = 2.00;
const ROOM_BG_PRICE = 1.00;

function fmtMoney(n) { return "$" + (Number(n) || 0).toFixed(2); }
function purseBalanceOf(p) { return (p && typeof p.purseBalance === "number") ? p.purseBalance : 0; }
function roundCents(n) { return Math.round((Number(n) || 0) * 100) / 100; }
/* v54.1: ADMIN PURSE (Riad 2026-12-07 ~17:17) — the Administrator's
   ID always has $100; when the $100 runs out, $100 comes again.
   On admin load, a missing / zero / negative balance is refilled
   to $100 (the rules' isAdmin() branch lets the admin set their own
   balance). A positive balance is left alone. Best-effort: a failed
   refill never blocks entering the app. */
async function ensureAdminPurse() {
  if (state.profile?.role !== "admin") return;
  if (purseBalanceOf(state.profile) > 0) return;
  try {
    await updateDoc(doc(db, "users", state.user.uid), { purseBalance: 100 });
    mergeOwnProfile({ purseBalance: 100 });
  } catch (_) { /* best-effort */ }
}
/* Invisibility: `invisibleUntil` in the future. isOnline() checks
   this, so an invisible user drops out of the M/F counts, "Who in
   the room", the Contacts book status and profile Status at once. */
function isInvisible(u) { const t = tsToDate(u && u.invisibleUntil); return !!t && t.getTime() > Date.now(); }
function pmColorActive(u) { const t = tsToDate(u && u.pmColorUntil); return !!t && t.getTime() > Date.now(); }
/* AVACS "No needed amount" popup (video 11): "Your amount in purse
   is not enough. Needed amount $X, you have only $Y". */
function showNotEnough(needed) {
  const have = purseBalanceOf(myDoc());
  openInfoModal({ title: "No needed amount", text: `Your amount in purse is not enough. Needed amount ${fmtMoney(needed)}, you have only ${fmtMoney(have)}`, closeLabel: "Close" });
}
/* Log a service use in MY Purse services history (a purchase is
   negative, an admin grant positive). Best-effort: the purchase
   itself already succeeded, so a failed log never blocks it. */
async function logPurseService(kind, label, amount) {
  try {
    await addDoc(collection(db, "purseServices"), {
      uid: state.user.uid, kind, label, amount: roundCents(amount), createdAt: serverTimestamp()
    });
  } catch (_) { /* best-effort */ }
}
/* Buy a purse service: balance check + deduction + effect in ONE
   transaction, so the money can never be deducted without the
   effect (or the effect given without payment). `userEffect` is
   written onto MY users doc with the deduction; `txWrites` (optional)
   writes anything else in the same transaction (the room doc for a
   background change). Returns false (with a toast/popup) when the
   balance is too low or the write fails. */
async function buyPurseService(price, userEffect, txWrites, logKind, logLabel) {
  const me = myDoc();
  if (purseBalanceOf(me) < price - 1e-9) { showNotEnough(price); return false; }
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(doc(db, "users", state.user.uid));
      const bal = snap.exists() && typeof snap.data().purseBalance === "number" ? snap.data().purseBalance : 0;
      if (bal < price - 1e-9) throw { code: "not-enough" };
      tx.update(doc(db, "users", state.user.uid), { ...(userEffect || {}), purseBalance: roundCents(bal - price) });
      if (txWrites) await txWrites(tx);
    });
  } catch (err) {
    if (err && err.code === "not-enough") { showNotEnough(price); return false; }
    toast("Could not be saved: " + friendlyAuthError(err));
    return false;
  }
  mergeOwnProfile({ ...(userEffect || {}), purseBalance: roundCents(purseBalanceOf(me) - price) });
  await logPurseService(logKind, logLabel, -price);
  renderPurseMenu();
  return true;
}

/* ---------- Purse menu (two-column table, like Settings) ---------- */
/* The Amount row shows the live balance; Invisibility / PM colour
   show "Active" while bought, else "Choose" like the other services. */
function purseMenuValue(item) {
  const me = myDoc();
  if (item === "amount") return fmtMoney(purseBalanceOf(me));
  if (item === "invis") return isInvisible(me) ? "Active" : "Choose";
  if (item === "pmcolor") return pmColorActive(me) ? "Active" : "Choose";
  if (item === "transfers" || item === "services") return "";
  return "Choose";
}
function renderPurseMenu() {
  state.purseSel = state.purseSel || "transfers";
  $("purseTable").innerHTML = PURSE_MENU.map(m => `
    <button type="button" class="profile-row ${state.purseSel === m.id ? "selected" : ""}" data-purse="${m.id}">
      <span class="sf-label">${esc(m.label)}</span><span class="sf-value">${esc(purseMenuValue(m.id))}</span></button>`).join("");
  $("purseTable").querySelectorAll(".profile-row").forEach(row => row.addEventListener("click", () => {
    state.purseSel = row.dataset.purse;
    renderPurseMenu(); // refresh the highlight, then open (v53.1: re-render keeps highlight in sync)
    openPurseItem(state.purseSel);
  }));
}
$("purseChooseBtn").addEventListener("click", () => openPurseItem(state.purseSel || "transfers"));
function openPurseItem(item) {
  if (requireLogin()) return; // all 7 purse items need an account
  if (item === "transfers") openPurseTransfers();
  else if (item === "services") openPurseServices();
  else if (item === "amount") openInfoModal({ title: "About purse", text: `There is ${fmtMoney(purseBalanceOf(myDoc()))} in your purse.`, closeLabel: "Close" });
  else if (item === "news") openPurseNews();
  else if (item === "invis") openPurseInvis();
  else if (item === "roombg") openPurseRoomList();
  else if (item === "pmcolor") openPursePmColor();
}

/* ---------- Purse histories: 1-month auto-delete ---------- */
/* Prune on open, throttled to once a minute (like the DM prune).
   A doc whose createdAt is still a pending serverTimestamp has no
   readable date — never delete those. Silent and best-effort. */
async function prunePurseHistory() {
  if (!state.user) return;
  if (state.pursePruneAt && Date.now() - state.pursePruneAt < 60_000) return;
  state.pursePruneAt = Date.now();
  const cutoff = Date.now() - PURSE_HISTORY_MS;
  const del = async (ref) => { try { await deleteDoc(ref); } catch (_) {} };
  try {
    const svc = await getDocs(query(collection(db, "purseServices"), where("uid", "==", state.user.uid)));
    for (const d of svc.docs) {
      const t = tsToDate(d.data().createdAt);
      if (t && t.getTime() < cutoff) await del(d.ref);
    }
    const [outQ, inQ] = await Promise.all([
      getDocs(query(collection(db, "purseTransfers"), where("fromUid", "==", state.user.uid))),
      getDocs(query(collection(db, "purseTransfers"), where("toUid", "==", state.user.uid)))
    ]);
    const seen = new Set();
    for (const d of [...outQ.docs, ...inQ.docs]) {
      if (seen.has(d.id)) continue; seen.add(d.id);
      const t = tsToDate(d.data().createdAt);
      if (t && t.getTime() < cutoff) await del(d.ref);
    }
  } catch (_) { /* best-effort prune, never blocks the list */ }
}

/* ---------- Transfers to/from user ---------- */
async function openPurseTransfers() {
  $("purseTransfersList").innerHTML = `<li class="empty">Loading...</li>`;
  openModal("purseTransfersModal", { stack: true });
  try {
    await prunePurseHistory();
    const [outQ, inQ] = await Promise.all([
      getDocs(query(collection(db, "purseTransfers"), where("fromUid", "==", state.user.uid))),
      getDocs(query(collection(db, "purseTransfers"), where("toUid", "==", state.user.uid)))
    ]);
    const seen = new Set();
    const all = [...outQ.docs, ...inQ.docs]
      .filter(d => { if (seen.has(d.id)) return false; seen.add(d.id); return true; })
      .map(d => ({ id: d.id, ...d.data() }));
    all.sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
    $("purseTransfersList").innerHTML = all.slice(0, 50).map(t => {
      const sent = t.fromUid === state.user.uid;
      const other = sent
        ? (state.usersById[t.toUid]?.nickname || t.toNick || t.toUid)
        : (state.usersById[t.fromUid]?.nickname || t.fromNick || t.fromUid);
      return `<li><span class="cb-name"><span class="uname">${sent ? "Sent to " : "Received from "}${esc(other)}</span></span>
        <span class="cb-date">${esc(fmtShortDate(t.createdAt))}</span>
        <span class="cb-status ${sent ? "off" : "on"}">${sent ? "-" : "+"}${fmtMoney(t.amount)}</span></li>`;
    }).join("") || `<li class="empty">No purse transactions</li>`;
  } catch (e) {
    $("purseTransfersList").innerHTML = `<li class="empty">Could not be loaded.</li>`;
    toast("Transfers could not be loaded: " + (e.code || e.message));
  }
}
$("purseTransfersCloseBtn").addEventListener("click", closeTopModal);

/* ---------- Purse services history ---------- */
async function openPurseServices() {
  $("purseServicesList").innerHTML = `<li class="empty">Loading...</li>`;
  openModal("purseServicesModal", { stack: true });
  try {
    await prunePurseHistory();
    const snap = await getDocs(query(collection(db, "purseServices"), where("uid", "==", state.user.uid)));
    const all = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    all.sort((a, b) => tsMs(b.createdAt) - tsMs(a.createdAt));
    $("purseServicesList").innerHTML = all.slice(0, 50).map(s => `
      <li><span class="cb-name"><span class="uname">${esc(s.label || s.kind || "")}</span></span>
        <span class="cb-date">${esc(fmtShortDate(s.createdAt))}</span>
        <span class="cb-status ${(s.amount || 0) >= 0 ? "on" : "off"}">${(s.amount || 0) >= 0 ? "+" : "-"}${fmtMoney(Math.abs(s.amount || 0))}</span></li>`).join("")
      || `<li class="empty">No purse transactions</li>`;
  } catch (e) {
    $("purseServicesList").innerHTML = `<li class="empty">Could not be loaded.</li>`;
    toast("Services history could not be loaded: " + (e.code || e.message));
  }
}
$("purseServicesCloseBtn").addEventListener("click", closeTopModal);

/* ---------- Transfer from purse (user popup) ---------- */
/* The transfer is ONE transaction — record + my balance down +
   their balance up, all or nothing — so it can never half-finish.
   (A rollback is impossible under the spend-only rules: a user may
   never increase their own balance, so the money could not be given
   back after a failed credit. The transaction removes the need for
   one.) The recipient's increase is allowed by the rules only as
   an increase of purseBalance alone (v54). */
function openPurseTransfer(u) {
  state.purseTransferPeer = u;
  $("purseTransferTo").textContent = `Transfer to ${u.nickname} — your balance: ${fmtMoney(purseBalanceOf(myDoc()))}`;
  $("purseTransferAmount").value = "";
  openModal("purseTransferModal", { stack: true });
  setTimeout(() => $("purseTransferAmount").focus(), 50);
}
$("purseTransferSendBtn").addEventListener("click", async () => {
  const peer = state.purseTransferPeer;
  if (!peer || peer.uid === state.user?.uid) return;
  const amount = roundCents(parseFloat(($("purseTransferAmount").value || "").trim()));
  if (!amount || amount <= 0) return toast("Enter an amount.");
  const me = myDoc();
  if (purseBalanceOf(me) < amount - 1e-9) { showNotEnough(amount); return; }
  const transferId = `${state.user.uid}_${peer.uid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    await runTransaction(db, async (tx) => {
      const meSnap = await tx.get(doc(db, "users", state.user.uid));
      const peerSnap = await tx.get(doc(db, "users", peer.uid));
      const bal = meSnap.exists() && typeof meSnap.data().purseBalance === "number" ? meSnap.data().purseBalance : 0;
      const peerBal = peerSnap.exists() && typeof peerSnap.data().purseBalance === "number" ? peerSnap.data().purseBalance : 0;
      if (bal < amount - 1e-9) throw { code: "not-enough" };
      tx.set(doc(db, "purseTransfers", transferId), {
        fromUid: state.user.uid, fromNick: me.nickname || "",
        toUid: peer.uid, toNick: peer.nickname || "",
        amount, createdAt: serverTimestamp()
      });
      tx.update(doc(db, "users", state.user.uid), { purseBalance: roundCents(bal - amount) });
      tx.update(doc(db, "users", peer.uid), { purseBalance: roundCents(peerBal + amount) });
    });
  } catch (err) {
    if (err && err.code === "not-enough") { showNotEnough(amount); return; }
    toast("Transfer could not be sent: " + friendlyAuthError(err));
    return;
  }
  mergeOwnProfile({ purseBalance: roundCents(purseBalanceOf(me) - amount) });
  if (state.usersById[peer.uid]) state.usersById[peer.uid] = { ...state.usersById[peer.uid], purseBalance: roundCents(purseBalanceOf(state.usersById[peer.uid]) + amount) };
  $("purseTransferAmount").value = "";
  closeTopModal();
  openInfoModal({ title: "Transfer sent", text: `${fmtMoney(amount)} sent to ${peer.nickname}.`, closeLabel: "OK" });
  renderPurseMenu();
});
$("purseTransferCancelBtn").addEventListener("click", closeTopModal);

/* ---------- Add news (headline) ---------- */
/* News is FREE (Riad gave no price). Anyone signed in may add it.
   It shows in the green headline strip in serial order (FIFO),
   7 times, 17 minutes apart — see subscribeNews / rotateNews. */
function openPurseNews() {
  $("purseNewsInput").value = "";
  openModal("purseNewsModal", { stack: true });
  setTimeout(() => $("purseNewsInput").focus(), 50);
}
$("purseNewsFromPurseBtn").addEventListener("click", async () => {
  const text = $("purseNewsInput").value.trim();
  if (!text) return;
  if (text.length > 200) return toast("News is too long (max 200 characters).");
  try {
    await addDoc(collection(db, "purseNews"), {
      text, authorId: state.user.uid, authorNick: (myDoc() || {}).nickname || "",
      createdAt: serverTimestamp(), showCount: 0, lastShownAt: null, done: false
    });
  } catch (e) {
    toast("News could not be added: " + (e.code || e.message));
    return;
  }
  await logPurseService("news", `Add news — "${text.slice(0, 40)}${text.length > 40 ? "…" : ""}"`, 0);
  $("purseNewsInput").value = "";
  closeTopModal();
  toast("News added. It will show in the headline 7 times.");
});
$("purseNewsSmileyBtn").addEventListener("click", () => {
  smileyInsertTarget = "purseNewsInput";
  smileyReturnModal = "purseNewsModal";
  openModal("smileyModal");
});
/* One live query (done == false, sorted client-side — no composite
   index needed); the rotation itself is local (a 60s timer, no
   Firestore reads). Only a due show writes, and only once. */
function subscribeNews() {
  onSnapshot(query(collection(db, "purseNews"), where("done", "==", false)), (snap) => {
    state.newsItems = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    state.newsItems.sort((a, b) => tsMs(a.createdAt) - tsMs(b.createdAt)); // FIFO, serial order
    rotateNews();
  });
}
function nextNewsDue() {
  const now = Date.now();
  return (state.newsItems || []).find(n =>
    (n.showCount || 0) < PURSE_NEWS_SHOWS &&
    (!n.lastShownAt || now - tsMs(n.lastShownAt) >= PURSE_NEWS_GAP_MS));
}
async function rotateNews() {
  const now = Date.now();
  // The current show runs until newsShowingUntil; while it runs, keep it.
  if (state.newsShowingId && now < state.newsShowingUntil) return;
  // The current show ended — clear it, then look for the next due item.
  state.newsShowingId = null;
  state.newsShowingText = "";
  const due = nextNewsDue();
  if (!due) { updateTopStrip(); return; }
  // Claim this show in a transaction so two open clients do not both
  // count the same show (a transaction retries if the doc changed,
  // and re-checks the gap + show count before writing).
  if (state.user && !state.guest) {
    try {
      const claimed = await runTransaction(db, async (tx) => {
        const snap = await tx.get(doc(db, "purseNews", due.id));
        if (!snap.exists()) return false;
        const v = snap.data();
        if ((v.showCount || 0) >= PURSE_NEWS_SHOWS) return false;
        if (v.lastShownAt && Date.now() - tsMs(v.lastShownAt) < PURSE_NEWS_GAP_MS) return false;
        const next = (v.showCount || 0) + 1;
        tx.update(doc(db, "purseNews", due.id), { showCount: next, lastShownAt: serverTimestamp(), done: next >= PURSE_NEWS_SHOWS });
        return true;
      });
      if (!claimed) { updateTopStrip(); return; }
    } catch (_) { updateTopStrip(); return; }
  }
  // Local lastShownAt too, so a guest (who cannot write) does not
  // re-show the same item every minute.
  due.lastShownAt = new Date();
  state.newsShowingId = due.id;
  state.newsShowingText = due.text;
  state.newsShowingUntil = now + PURSE_NEWS_SHOW_MS;
  updateTopStrip();
}
setInterval(() => { rotateNews(); }, 60_000);

/* ---------- Invisibility mode ---------- */
function openPurseInvis() {
  const me = myDoc();
  const until = tsToDate(me.invisibleUntil);
  const active = until && until.getTime() > Date.now();
  $("purseInvisAbout").textContent = active
    ? `Invisibility mode is active until ${fmtDate(me.invisibleUntil)} ${fmtTime(me.invisibleUntil)}. In invisibility mode your presence in Live Chat is not shown. For other users you will be in offline, your movements between rooms will be hidden.`
    : "In invisibility mode your presence in Live Chat is not shown. For other users you will be in offline, your movements between rooms will be hidden.";
  state.invisSel = INVIS_PERIODS[0].id;
  renderInvisPeriods();
  openModal("purseInvisModal", { stack: true });
}
function renderInvisPeriods() {
  $("purseInvisPeriods").innerHTML = INVIS_PERIODS.map(p => `
    <li data-period="${p.id}" class="${state.invisSel === p.id ? "selected" : ""}">
      <span class="cb-name"><span class="uname">${esc(p.label)}</span></span>
      <span class="cb-status on">${fmtMoney(p.price)}</span></li>`).join("");
  $("purseInvisPeriods").querySelectorAll("li[data-period]").forEach(el => el.addEventListener("click", () => {
    state.invisSel = el.dataset.period;
    renderInvisPeriods();
  }));
}
$("purseInvisPayBtn").addEventListener("click", async () => {
  const p = INVIS_PERIODS.find(x => x.id === state.invisSel) || INVIS_PERIODS[0];
  const me = myDoc();
  // Buying again extends from the current end (or now, if expired).
  const base = Math.max(Date.now(), tsMs(me.invisibleUntil));
  const until = new Date(base + p.hours * 60 * 60 * 1000);
  const ok = await buyPurseService(p.price, { invisibleUntil: until }, null, "invisibility", `Invisibility mode — ${p.label}`);
  if (!ok) return;
  closeTopModal();
  openInfoModal({ title: "Invisibility mode", text: `Invisibility mode is active until ${fmtDate(until)} ${fmtTime(until)}.`, closeLabel: "OK" });
  renderToolbarCounts(); // my own presence is now hidden from the counts
});
$("purseInvisCloseBtn").addEventListener("click", closeTopModal);

/* ---------- Change room background (colour only) ---------- */
function openPurseRoomList() {
  const mine = (state.rooms || []).filter(r => r.ownerId === state.user.uid);
  $("purseRoomList").innerHTML = mine.map(r => `
    <li data-room="${r.id}">
      <span class="cb-name"><span class="uname">${esc(r.nameBn || r.name)}</span></span>
      <span class="cb-date">Room ID ${r.roomId ?? "—"}</span></li>`).join("")
    || `<li class="empty">No rooms you own.<br>Create a room first to change its background.</li>`;
  $("purseRoomList").querySelectorAll("li[data-room]").forEach(el => el.addEventListener("click", () => {
    const room = (state.rooms || []).find(r => r.id === el.dataset.room);
    if (room) openPurseRoomBgInfo(room);
  }));
  openModal("purseRoomListModal", { stack: true });
}
$("purseRoomListCloseBtn").addEventListener("click", closeTopModal);
function openPurseRoomBgInfo(room) {
  state.roomBgRoom = room;
  // AVACS text (video 11). Only "Change color" is offered — image
  // upload needs Firebase Storage, which Riad declined.
  openInfoModal({
    title: "Change room background",
    text: `You can outline room "${room.nameBn || room.name}" by changing it background color or image (max size $8 Mb) visible by users. Price is $1.00`,
    primaryLabel: "Change color",
    onPrimary: () => openPurseRoomColor(room),
    closeLabel: "Close"
  });
}
let roomBgDraft = "#FFFFFF";
function openPurseRoomColor(room) {
  state.roomBgRoom = room;
  setRoomBgInputs(room.roomBgColor || "#FFFFFF");
  openModal("purseRoomColorModal", { stack: true });
}
function setRoomBgInputs(hex) {
  const { r, g, b } = hexToRgb(hex);
  $("roomBgR").value = r; $("roomBgG").value = g; $("roomBgB").value = b;
  updateRoomBgPreview();
}
function updateRoomBgPreview() {
  const r = +$("roomBgR").value, g = +$("roomBgG").value, b = +$("roomBgB").value;
  roomBgDraft = rgbToHex(r, g, b);
  $("roomBgRVal").textContent = r; $("roomBgGVal").textContent = g; $("roomBgBVal").textContent = b;
  $("roomBgPreviewSwatch").style.background = roomBgDraft;
  $("roomBgPreviewHex").textContent = roomBgDraft;
}
["roomBgR", "roomBgG", "roomBgB"].forEach(id => $(id).addEventListener("input", updateRoomBgPreview));
$("roomBgByRgbBtn").addEventListener("click", () => {
  openFieldDialog({
    title: "Enter RGB-value", type: "text", value: roomBgDraft.slice(1), maxLength: 6,
    okLabel: "Apply", cancelLabel: "Cancel",
    onOk: (v) => {
      const hex = (v || "").trim().replace(/^#/, "");
      if (!/^[0-9a-fA-F]{6}$/.test(hex)) { toast("Enter a valid RGB value — e.g. 465152."); return; }
      closeTopModal();
      setRoomBgInputs("#" + hex.toUpperCase());
    }
  });
});
$("roomBgApplyBtn").addEventListener("click", async () => {
  const room = state.roomBgRoom;
  if (!room) return;
  if (room.ownerId !== state.user.uid) { toast("Only the room owner can change its background."); return; }
  const hex = roomBgDraft;
  const ok = await buyPurseService(ROOM_BG_PRICE, null,
    (tx) => tx.update(doc(db, "rooms", room.id), { roomBgColor: hex }),
    "roomBg", `Room background — "${room.nameBn || room.name}"`);
  if (!ok) return;
  const local = (state.rooms || []).find(r => r.id === room.id);
  if (local) local.roomBgColor = hex;
  if (state.currentRoomId === room.id) {
    state.currentRoom = { ...state.currentRoom, roomBgColor: hex };
    applyRoomBackground();
  }
  closeTopModal();
  toast("Room background changed.");
});
/* Apply the current room's background colour to the chat log
   (validated hex only; anything else leaves the white default). */
function applyRoomBackground() {
  const log = $("chatLog");
  if (!log) return;
  const c = state.currentRoom && state.currentRoom.roomBgColor;
  log.style.background = (c && /^#[0-9a-fA-F]{6}$/.test(c)) ? c : "";
}

/* ---------- Private messages color ---------- */
function openPursePmColor() {
  const me = myDoc();
  const until = tsToDate(me.pmColorUntil);
  const active = until && until.getTime() > Date.now();
  openInfoModal({
    title: "Private messages color",
    text: active
      ? `Your private messages color is black until ${fmtDate(me.pmColorUntil)} ${fmtTime(me.pmColorUntil)}. Cost is $2.00 for 3 days.`
      : "Your private messages color will be black for 3 days. Cost is $2.00",
    primaryLabel: "From purse",
    onPrimary: () => { buyPmColor(); },
    closeLabel: "Close"
  });
}
async function buyPmColor() {
  const me = myDoc();
  // Buying again extends from the current end (or now, if expired).
  const base = Math.max(Date.now(), tsMs(me.pmColorUntil));
  const until = new Date(base + PM_COLOR_DAYS * 24 * 60 * 60 * 1000);
  const ok = await buyPurseService(PM_COLOR_PRICE, { pmColorUntil: until }, null, "pmColor", "Private messages color — 3 days");
  if (!ok) return;
  openInfoModal({ title: "Private messages color", text: `Your private messages color is black until ${fmtDate(until)} ${fmtTime(until)}.`, closeLabel: "OK" });
}

/* ============================================================
   PRIVATE 1:1 CHAT
   ============================================================ */
function dmChatId(a, b) { return [a, b].sort().join("__"); }

async function openDm(peer) {
  // v51: if the peer ignored me, I cannot DM them at all — the
  // AVACS "Can't send" popup, no matter whether a thread exists.
  if (await isIgnoredBy(peer.uid, state.user.uid)) { showCantSend(); return; }
  // v45: PM filter — a contacts-only user accepts DMs from people
  // in their Contacts book only (v51: the one-sided `contacts`
  // array, not the friends collection). A conversation that already
  // exists (they messaged first, or were a contact before) stays
  // open for replies.
  // v46: the existence check MUST be in try/catch — getDoc on a
  // privateChats doc that does not exist yet is DENIED by the
  // membership rule (resource is null, so "request.auth.uid in
  // resource.data.members" fails) and throws permission-denied
  // instead of returning an empty snapshot. Without the catch the
  // function rejects here, the toast below is never reached, and the
  // DM silently never opens (v45 live-test defect). A denied read
  // means no chat exists for us, so it is safe to block + toast.
  const chatId = dmChatId(state.user.uid, peer.uid);
  if (!(await pmAllows(peer))) {
    let exists = state.dmChatIds ? state.dmChatIds.has(chatId) : false;
    if (!exists) {
      try {
        const snap = await getDoc(doc(db, "privateChats", chatId));
        exists = snap.exists();
      } catch (_) { exists = false; }
    }
    if (!exists) { toast("This user accepts private messages from contacts only."); return; }
  }
  state.dmPeer = peer;
  state.dmPeerMessaged = false; // set true by the listener if the peer ever messaged here
  $("dmTitle").innerHTML = `💬 ${avatarSvg(peer)}${crownSvg(peer)}${esc(peer.nickname)} (${esc(peer.brId)})`;
  openModal("dmModal");
  await setDoc(doc(db, "privateChats", chatId), {
    members: [state.user.uid, peer.uid], updatedAt: serverTimestamp()
  }, { merge: true });
  if (state.unsubDmLog) state.unsubDmLog();
  const q = query(collection(db, "privateChats", chatId, "messages"), orderBy("createdAt"), limit(200));
  state.unsubDmLog = onSnapshot(q, (snap) => {
    // v45: track whether the peer has ever messaged in this chat — the
    // PM filter re-check in sendDm allows replies in a conversation
    // the peer already joined.
    if (snap.docs.some(d => d.data().senderId === peer.uid)) state.dmPeerMessaged = true;
    $("dmLog").innerHTML = snap.docs.map(d => {
      const m = d.data();
      const mine = m.senderId === state.user.uid;
      const who = mine ? state.usersById[state.user.uid] : state.usersById[peer.uid];
      // v45: each bubble's text shows in its sender's chat colour.
      // v54: a bought Private messages colour makes the sender's
      // bubbles BLACK (3 days) — the text is forced white so any
      // chat colour stays readable on black.
      const pmBlack = pmColorActive(who);
      return `<div class="bubble ${mine ? "mine" : ""}${pmBlack ? " pm-black" : ""}"><span style="color:${pmBlack ? "#ffffff" : chatColorOf(who)}">${renderSmileys(m.text)}</span><span class="time">${fmtTime(m.createdAt)}${mine ? (m.read ? " ✓✓" : " ✓") : ""}</span></div>`;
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
    // v51: a received DM ages the boxes — prune at most once a
    // minute from the live listener (the boxes prune on open too,
    // and sendDm prunes after every send).
    if (Date.now() - state.dmPruneAt > 60000) { state.dmPruneAt = Date.now(); pruneDmBoxes(); }
  }, (err) => {
    // A denied read must be visible, not a silently empty modal — but
    // when the user has signed out (guest), this listener dies with
    // permission-denied by design; that must fail silently (v46),
    // not toast an error at a logged-out user.
    console.error("dm listener:", err);
    if (!state.user) return;
    toast("Private messages could not be loaded: " + (err.code || err.message));
  });
}
async function sendDm() {
  const text = $("dmInput").value.trim();
  if (!text || !state.dmPeer) return;
  // v51: ignore re-check — the peer may have ignored me after the
  // DM was opened. No exception for an existing thread: an ignored
  // sender cannot write at all.
  if (await isIgnoredBy(state.dmPeer.uid, state.user.uid)) { showCantSend(); return; }
  // v45: PM filter re-check — a contacts-only peer who never messaged
  // in this chat and is not a contact cannot receive a first message
  // (the gate in openDm normally stops this earlier; this covers a
  // filter change made after the DM was opened).
  const peerLive = state.usersById[state.dmPeer.uid] || state.dmPeer;
  if (!(await pmAllows(peerLive)) && !state.dmPeerMessaged) {
    toast("This user accepts private messages from contacts only.");
    return;
  }
  const chatId = dmChatId(state.user.uid, state.dmPeer.uid);
  $("dmInput").value = "";
  await addDoc(collection(db, "privateChats", chatId, "messages"), {
    senderId: state.user.uid, text, read: false, createdAt: serverTimestamp()
  });
  await updateDoc(doc(db, "privateChats", chatId), { updatedAt: serverTimestamp(), lastMessage: text });
  // v55: count this PM toward MY user rating (room + PM messages).
  try {
    await updateDoc(doc(db, "users", state.user.uid), { pmCount: increment(1) });
    mergeOwnProfile({ pmCount: (myDoc().pmCount || 0) + 1 });
  } catch (_) { /* pm count is best-effort */ }
  // v51: a sent DM ages the boxes — prune the 3-day / 50-per-box
  // retention (best-effort, never blocks the send).
  pruneDmBoxes();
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
    // v46: keep the ids of my chats — openDm uses them as a local
    // existence check that never throws (unlike getDoc on a missing doc).
    state.dmChatIds = new Set(chats.map(c => c.id));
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
    $("dmList").innerHTML = rows.join("") || "<li>No private chats yet.</li>";
    // Only the DM opener here — NOT bindUserRows (that would also
    // attach the profile opener to the same rows and open two modals).
    $("dmList").querySelectorAll("li[data-uid]").forEach(el => el.addEventListener("click", () => openDm(state.usersById[el.dataset.uid])));
  } catch (e) {
    // A failed inbox load must be visible, not a silently empty list.
    console.error("dm list:", e);
    toast("Inbox could not be loaded: " + (e.code || e.message));
  }
}

/* ---------- Own profile panel + unread DM badge ---------- */
function renderProfilePanel() {
  // Prefer the live users doc (it carries the real server timestamp);
  // state.profile right after registration still holds the
  // serverTimestamp sentinel, which has no date yet.
  const p = (state.user && state.usersById[state.user.uid]) || state.profile;
  if (!p) return;
  // v42: the my-profile card is gone (the Profile panel is only the
  // AVACS table now) — the account strip name (in the Purse admin
  // section since v45) still shows the same avatar + crown, and the
  // table is re-rendered from the same live doc.
  $("meName").innerHTML = avatarSvg(p) + crownSvg(p) + esc(p.nickname);
  $("meName").style.color = colorOf(p);
  renderProfileTable();
  // If the join date is still missing (fresh registration), reload the
  // profile once from Firestore so state.profile carries the real
  // server timestamp instead of the sentinel.
  if (!fmtDate(p.createdAt) && state.user && !renderProfilePanel._refreshed) {
    renderProfilePanel._refreshed = true;
    getDoc(doc(db, "users", state.user.uid)).then(s => {
      if (s.exists()) { state.profile = { ...state.profile, ...s.data() }; renderProfilePanel(); }
    }).catch(() => {});
  }
  updateMsgBadge();
}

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
    toast("Could not be saved: " + friendlyAuthError(err));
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
function openInfoModal({ title, text, bodyHtml, primaryLabel, onPrimary, closeLabel }) {
  $("infoModalTitle").textContent = title || "ℹ️ Information";
  // v55.2: bodyHtml renders a rich body (e.g. the Rating table) in
  // #infoModalBody; plain callers still use the text paragraph.
  if (bodyHtml) {
    $("infoModalText").hidden = true;
    const body = $("infoModalBody");
    body.hidden = false;
    body.innerHTML = bodyHtml;
  } else {
    $("infoModalBody").hidden = true;
    $("infoModalText").hidden = false;
    $("infoModalText").textContent = text || "";
  }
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
  return g === "male" ? "Male" : g === "female" ? "Female" : g === "other" ? "Other" : "Add";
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
    { field: "personal", label: "Personal", value: personalSummary || "Add" },
    { field: "city", label: "City", value: p.city || "Add" },
    { field: "country", label: "Country/region", value: p.country || "Add" },
    { field: "email", label: "E-mail", value: isRealEmail(p.email) ? p.email : "Add one" },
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
// v57.3: the panel-profile X is gone — the Profile dialog's own
// .modal-close (data-close) closes it via closeTopModal.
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
    if (!newNick) { toast("Enter a name."); return; }
    if (!validNickname(newNick)) { toast("Name must be 3-20 characters, without @ or /."); return; }
    await changeNickname(newNick);
  }});
}
async function changeNickname(newNick) {
  const me = myDoc();
  const oldNick = me.nickname || "";
  const uid = state.user.uid;
  if (newNick === oldNick) { toast("This is already your current name."); return; }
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
    toast("Name changed.");
  } catch (err) {
    // A race (someone took the name after the check) surfaces as a
    // refused claim create — re-check and show the AVACS popup then.
    try {
      const snap = await getDoc(doc(db, "usernames", newKey));
      if (snap.exists() && snap.data().uid !== uid) return showNickTaken(newNick);
    } catch (_) {}
    toast("Name could not be changed: " + friendlyAuthError(err));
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
    if (!cur) { toast("Enter your current password."); return; }
    openFieldDialog({ title: "Enter NEW password", type: "text", maxLength: 100, okLabel: "Apply", cancelLabel: "Cancel", onOk: async (nw) => {
      closeTopModal();
      if (!nw || nw.length < 6) { toast("New password must be at least 6 characters."); return; }
      try {
        const cred = EmailAuthProvider.credential(myDoc().email, cur);
        await reauthenticateWithCredential(state.user, cred);
        await updatePassword(state.user, nw);
        openInfoModal({ title: "ℹ️ Password changed", text: `Your password successfully changed to: ${nw}`, closeLabel: "Close" });
      } catch (err) {
        toast("Password could not be changed: " + friendlyAuthError(err));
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
  if (!genderPick) { toast("Choose one."); return; }
  closeTopModal();
  if (genderPick !== (myDoc().gender || "")) await saveProfileField({ gender: genderPick }, "Gender saved.");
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
  if (avatarSelected !== cur) await saveProfileField({ avatar: avatarSelected }, avatarSelected ? "Avatar changed." : "Avatar removed.");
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
  if (!/^[0-9a-fA-F]{6}$/.test(v)) return toast("Enter a valid RGB value — e.g. 00FFCC.");
  setColorInputs("#" + v.toUpperCase());
});
$("colorApplyBtn").addEventListener("click", async () => {
  closeTopModal();
  await saveProfileField({ nickColor: colorDraft }, "Nick color changed.");
});
$("colorDefaultBtn").addEventListener("click", async () => {
  closeTopModal();
  await saveProfileField({ nickColor: null }, "Default color restored.");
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
/* v45: the Profile table has no age row (AVACS's Personal has none
   either), so saving a birthday also computes and saves `age` — the
   search filters + user rows read it. Clearing the birthday clears it. */
function ageFromBirthday(v) {
  const bd = parseBirthday(v);
  if (!bd) return null;
  const now = new Date();
  let age = now.getFullYear() - bd.year;
  if (now.getMonth() + 1 < bd.month || (now.getMonth() + 1 === bd.month && now.getDate() < bd.day)) age--;
  return (age >= 0 && age <= 120) ? age : null;
}
$("birthdayApplyBtn").addEventListener("click", async () => {
  const v = $("birthdayInput").value;
  if (v && !parseBirthday(v)) { toast("Enter a valid birthday."); return; }
  closeTopModal();
  await saveProfileField({ birthday: v || null, age: v ? ageFromBirthday(v) : null });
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
  if (!countrySelected) { toast("Choose a country."); return; }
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
  if (target === current) { toast("E-mail is already the same."); return; }
  if (target && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) { toast("Enter a valid e-mail."); return; }
  if (!target) {
    // v39: the recovery e-mail can only be replaced, never removed —
    // see the header comment above. No Auth call is made here.
    toast("You cannot remove your e-mail — you can replace it with another one.");
    return;
  }
  try {
    await updateEmailWithReauth(target);
  } catch (err) {
    if (err && err.code === "auth/email-already-in-use") {
      toast("This e-mail is already used by another account.");
    } else {
      toast("E-mail could not be changed: " + friendlyAuthError(err));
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
  toast("Verification link sent to " + target + " — click the link and your e-mail will change.");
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
// button (the badge).
async function updateMsgBadge() {
  const badge = $("msgBadge");
  if (!state.user) { badge.hidden = true; state.unreadDmCount = 0; return; }
  try {
    const snap = await getDocs(query(collection(db, "privateChats"), where("members", "array-contains", state.user.uid)));
    let total = 0;
    for (const d of snap.docs) {
      const ms = await getDocs(query(collection(db, "privateChats", d.id, "messages"), where("read", "==", false), limit(50)));
      total += ms.docs.filter(m => m.data().senderId !== state.user.uid).length;
    }
    const label = total > 99 ? "99+" : String(total);
    badge.hidden = total === 0; badge.textContent = label;
    // v45: the Settings table's Private Chat row shows the unread count
    // ("N new") from this state — refresh it live when Settings is open.
    state.unreadDmCount = total;
    if (state.currentView === "settings") renderSettingsTable();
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
  // v57.12: arm the incoming-PM popup system + attach per-chat
  // latest-message listeners (a new chat gets one, a vanished chat
  // loses its listener — see subscribeDmPopupChats).
  dmPopupArm();
  state.dmBadgeUnsub = onSnapshot(query(collection(db, "privateChats"), where("members", "array-contains", state.user.uid)),
    (snap) => { updateMsgBadge(); subscribeDmPopupChats(snap); },
    (err) => { console.error("dm badge listener:", err); state.dmBadgeUnsub = null; });
  updateMsgBadge();
}

/* ---------- v57.12: AVACS incoming-PM green popup (video 18) ----------
   When a private message arrives, AVACS shows a GREEN popup over the
   room — "{sender} — {message}" with Reply / About user. Ours only
   showed a badge until now. One latest-message listener per private
   chat (orderBy createdAt desc, limit 1) notices a new PM at once.
   "New" is decided two ways so the unread backlog NEVER pops up on
   login: (1) dmPopupSince — the ms time the system was armed at
   login; a message created at/before it already existed when I logged
   in; (2) dmPopupSeen — the latest message id already processed per
   chat, so a snapshot re-fire never re-pops the same message. */
function dmPopupArm() {
  state.dmPopupSince = Date.now();
  state.dmPopupSeen = {};
  dmPopupDisarmListeners(); // drop any listeners from a previous login
}
function dmPopupDisarmListeners() {
  for (const unsub of Object.values(state.dmPopupUnsubs || {})) { try { unsub(); } catch (_) {} }
  state.dmPopupUnsubs = {};
}
function dmPopupDisarm() { dmPopupDisarmListeners(); state.dmPopupSeen = {}; state.dmPopupSince = 0; }
/* Keep one latest-message listener per chat I am in. Called from the
   chat-list snapshot: a new chat (someone DMs me for the first time)
   gets a listener; a chat that vanished loses its listener. */
function subscribeDmPopupChats(snap) {
  if (!state.user || !snap) return;
  const live = new Set();
  snap.forEach(d => {
    const chatId = d.id;
    live.add(chatId);
    if (state.dmPopupUnsubs[chatId]) return; // already listening
    state.dmPopupUnsubs[chatId] = onSnapshot(
      query(collection(db, "privateChats", chatId, "messages"), orderBy("createdAt", "desc"), limit(1)),
      (msnap) => { if (!msnap.empty) dmPopupOnLatest(chatId, msnap.docs[0]); },
      (err) => { console.error("dm popup listener:", err); delete state.dmPopupUnsubs[chatId]; });
  });
  for (const chatId of Object.keys(state.dmPopupUnsubs)) {
    if (!live.has(chatId)) { try { state.dmPopupUnsubs[chatId](); } catch (_) {} delete state.dmPopupUnsubs[chatId]; delete state.dmPopupSeen[chatId]; }
  }
}
/* A per-chat latest-message snapshot arrived. Pure decision (the
   async guards live in maybePopupIncomingPm): skip if already
   processed, if it is my own message, or if it predates the arming
   time (backlog from before login). The id is marked seen even when a
   guard below skips the popup — a message is never re-popped. */
function dmPopupOnLatest(chatId, docSnap) {
  const m = docSnap.data ? docSnap.data() : docSnap;
  const id = docSnap.id;
  if (!m || !id) return;
  if (state.dmPopupSeen[chatId] === id) return;
  state.dmPopupSeen[chatId] = id;
  if (!state.user) return;
  if (m.senderId === state.user.uid) return;
  if (tsMs(m.createdAt) <= state.dmPopupSince) return;
  maybePopupIncomingPm(chatId, { id, chatId, peerId: m.senderId, ...m });
}
/* Show the green popup for a new incoming PM, unless a guard says not
   to: I ignored the sender; the sender's contacts-only PM filter
   blocks my reply; or I am already looking at that DM thread / its
   composer (the message shows there live). Several PMs arriving at
   once show only the latest — openDmMessageView updates an open
   popup in place instead of stacking another one. */
async function maybePopupIncomingPm(chatId, m) {
  if (!state.user) return;
  const senderId = m.senderId;
  if (!senderId || senderId === state.user.uid) return;
  if (await isIgnoredBy(state.user.uid, senderId)) return;
  const sender = state.usersById[senderId];
  if (sender && !(await pmAllows(sender))) return;
  if (state.dmPeer && state.dmPeer.uid === senderId && !$("dmModal").hidden) return;
  if (state.dmComposePeer && state.dmComposePeer.uid === senderId && !$("dmComposeModal").hidden) return;
  openDmMessageView("incoming", m);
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
      <span class="uinfo">${esc(u.brId)}</span><span class="pts">${u[field] || 0} messages</span></li>`;
  }).join("") || "<li>No one has sent a message yet.</li>";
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
  // v54: headline news outranks announcements — a news item being
  // shown takes the strip until its show ends, then the strip falls
  // back to the announcement / room description.
  const text = state.newsShowingText || state.latestAnnouncement || (state.currentRoom && state.currentRoom.desc) || "";
  $("topStripText").textContent = text;
  $("topStrip").hidden = !text;
}
$("announceBtn").addEventListener("click", () => { if (requireLogin()) return; showView("admin"); showPanel(); $("adminAnnounceText").focus(); });
$("adminAnnounceForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  await addDoc(collection(db, "announcements"), {
    text: $("adminAnnounceText").value.trim(), authorId: state.user.uid, createdAt: serverTimestamp()
  });
  $("adminAnnounceText").value = ""; toast("Announcement sent.");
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
      <h3>📊 User list — Google Sheets</h3>
      <p class="muted small">Download the CSV, then in Google Sheets use File → Import → Upload to open it. Columns: Nickname, User ID, Join Date, Country, Online Status. Passwords are never exported — passwords stay only in Firebase Auth (hashed).</p>
      <button class="primary-btn" id="adminExportCsvBtn" type="button">📥 Download CSV</button>
      <span class="muted small" id="adminExportInfo"></span>`;
    panel.insertBefore(box, $("adminStats"));
    $("adminExportCsvBtn").addEventListener("click", downloadUsersCsv);
  }
  if (!$("adminUserFilter") && $("adminUserList")) {
    const f = document.createElement("input");
    f.id = "adminUserFilter";
    f.type = "search";
    f.placeholder = "Search by name / ID...";
    f.addEventListener("input", () => { state.adminUserFilter = f.value.trim().toLowerCase(); renderAdminUserList(); });
    panel.insertBefore(f, $("adminUserList"));
  }
  if (!$("adminAnnounceList") && $("adminAnnounceForm")) {
    const h = document.createElement("h3");
    h.textContent = "Announcements";
    const ul = document.createElement("ul");
    ul.id = "adminAnnounceList"; ul.className = "user-list";
    $("adminAnnounceForm").insertAdjacentElement("afterend", h);
    h.insertAdjacentElement("afterend", ul);
  }
  if (!$("adminRoomList") && $("adminAnnounceList")) {
    const h = document.createElement("h3");
    h.textContent = "Rooms";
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
  if (!isAdmin()) return toast("Admins only.");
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
  if (info) info.textContent = `${users.length} users exported. Open the file in Google Sheets via File → Import → Upload.`;
  toast("CSV downloaded.");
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
      <span class="uinfo">ID ${esc(u.userId ?? u.brId ?? "?")} • ${roleLabel(u.role)}${u.banned ? " • 🚫 Banned" : ""}${suspended ? " • ⏸️ Suspended" : ""} • ${isOnline(u) ? "🟢 Online" : "⚪ Offline"} • Joined: ${isoDate(u.createdAt) || "—"} • ${esc(u.country || "")} • Purse ${fmtMoney(purseBalanceOf(u))}</span></span>
      <span style="margin-left:auto; display:flex; gap:4px; flex-wrap:wrap; justify-content:flex-end">
        <button class="mini-btn" data-give-coins="${u.uid}" ${isMe ? "disabled" : ""}>Give coins</button>
        <select class="role-select" data-role="${u.uid}" ${isMe || u.role === "admin" ? "disabled" : ""} title="Change role">
          <option value="user" ${u.role === "user" ? "selected" : ""}>User</option>
          <option value="super_moderator" ${u.role === "super_moderator" ? "selected" : ""}>Super Moderator</option>
          <option value="merchant" ${u.role === "merchant" ? "selected" : ""}>Merchant</option>
          <option value="admin" ${u.role === "admin" ? "selected" : ""} disabled>Admin</option>
        </select>
        <button class="mini-btn" data-ban="${u.uid}" ${isMe ? "disabled" : ""}>${u.banned ? "Unban" : "Ban"}</button>
        <button class="mini-btn" data-suspend="${u.uid}" ${isMe ? "disabled" : ""}>${suspended ? "Unsuspend" : "Suspend 1 day"}</button>
        <button class="mini-btn" data-promote="${u.uid}" ${isMe ? "disabled" : ""}>${u.role === "admin" ? "Demote" : "Make admin"}</button>
        <button class="mini-btn danger" data-delete-user="${u.uid}" ${isMe ? "disabled" : ""}>Delete</button>
      </span></li>`;
  }).join("") || "<li>No users found.</li>";
  list.querySelectorAll("[data-ban]").forEach(b => b.addEventListener("click", async () => {
    const u = (state.adminUsers || []).find(x => x.uid === b.dataset.ban);
    if (!u) return;
    if (u.uid === state.user.uid) return toast("You cannot ban yourself.");
    try {
      await updateDoc(doc(db, "users", u.uid), { banned: !u.banned });
      toast(u.banned ? "Unbanned." : "Banned.");
      renderAdmin();
    } catch (err) { toast("Failed: " + (err.message || err.code || "")); }
  }));
  list.querySelectorAll("[data-suspend]").forEach(b => b.addEventListener("click", async () => {
    const u = (state.adminUsers || []).find(x => x.uid === b.dataset.suspend);
    if (!u) return;
    if (u.uid === state.user.uid) return toast("You cannot suspend yourself.");
    try {
      const suspended = u.suspendedUntil && u.suspendedUntil.toDate
        && u.suspendedUntil.toDate() > new Date();
      if (suspended) {
        await updateDoc(doc(db, "users", u.uid), { suspendedUntil: null });
        toast("Suspension removed.");
      } else {
        const until = Timestamp.fromDate(new Date(Date.now() + 24 * 60 * 60 * 1000));
        await updateDoc(doc(db, "users", u.uid), { suspendedUntil: until });
        toast("Suspended for 1 day.");
      }
      renderAdmin();
    } catch (err) { toast("Failed: " + (err.message || err.code || "")); }
  }));
  list.querySelectorAll("[data-promote]").forEach(b => b.addEventListener("click", async () => {
    const u = (state.adminUsers || []).find(x => x.uid === b.dataset.promote);
    if (!u) return;
    if (u.uid === state.user.uid && u.role === "admin") {
      return toast("You cannot demote yourself — at least one admin must remain.");
    }
    try {
      await updateDoc(doc(db, "users", u.uid), { role: u.role === "admin" ? "user" : "admin" });
      toast("Role changed.");
      renderAdmin();
    } catch (err) { toast("Failed: " + (err.message || err.code || "")); }
  }));
  /* v54.1: ADMIN GIVES COINS (Riad 2026-12-07 ~17:17) — the
     Administrator's ID always has $100; when it runs out, $100
     comes again, and the admin gives it to users. The grant
     DEDUCTS from the admin's own balance in the SAME transaction
     as the recipient's credit + the services-history grant record
     (so the money can never be given without being taken from the
     admin). If the admin's balance is <= 0 it refills to $100
     first; if the deduction brings it to <= 0 it refills to $100
     in the same transaction. A grant above the admin's current
     balance is blocked with the AVACS not-enough popup — so one
     grant is at most $100. The amount is asked in the shared black
     field dialog (AVACS style). */
  list.querySelectorAll("[data-give-coins]").forEach(b => b.addEventListener("click", () => {
    const u = (state.adminUsers || []).find(x => x.uid === b.dataset.giveCoins);
    if (!u) return;
    if (u.uid === state.user.uid) return toast("Use your own balance — you cannot give coins to yourself.");
    openFieldDialog({
      title: `Give coins to ${u.nickname}`, type: "text", value: "", maxLength: 12,
      okLabel: "Give", cancelLabel: "Cancel",
      onOk: async (v) => {
        const amount = roundCents(parseFloat((v || "").trim()));
        if (!amount || amount <= 0) { toast("Enter an amount of coins."); return; }
        closeTopModal();
        let newAdminBal;
        try {
          newAdminBal = await runTransaction(db, async (tx) => {
            const adminSnap = await tx.get(doc(db, "users", state.user.uid));
            const recipSnap = await tx.get(doc(db, "users", u.uid));
            let adminBal = adminSnap.exists() && typeof adminSnap.data().purseBalance === "number" ? adminSnap.data().purseBalance : 0;
            if (adminBal <= 0) adminBal = 100; // v54.1: auto-refill when exhausted
            if (amount > adminBal + 1e-9) throw { code: "not-enough" };
            const recipBal = recipSnap.exists() && typeof recipSnap.data().purseBalance === "number" ? recipSnap.data().purseBalance : 0;
            let after = roundCents(adminBal - amount);
            if (after <= 0) after = 100; // v54.1: auto-refill when the grant empties it
            tx.update(doc(db, "users", state.user.uid), { purseBalance: after });
            tx.update(doc(db, "users", u.uid), { purseBalance: roundCents(recipBal + amount) });
            const grantId = `${state.user.uid}_${u.uid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
            tx.set(doc(db, "purseServices", grantId), {
              uid: u.uid, kind: "grant", label: "Coins from admin", amount, createdAt: serverTimestamp()
            });
            return after;
          });
        } catch (err) {
          if (err && err.code === "not-enough") { showNotEnough(amount); return; }
          toast("Failed: " + (err.message || err.code || "")); return;
        }
        mergeOwnProfile({ purseBalance: newAdminBal });
        if (state.usersById[u.uid]) state.usersById[u.uid] = { ...state.usersById[u.uid], purseBalance: roundCents(purseBalanceOf(state.usersById[u.uid]) + amount) };
        toast(`${fmtMoney(amount)} given to ${u.nickname}.`);
        renderAdmin();
      }
    });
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
    if (u.uid === state.user.uid) return toast("You cannot change your own role.");
    if (u.role === "admin") return toast("An admin's role cannot be changed here.");
    const newRole = s.value;
    if (!["user", "super_moderator", "merchant"].includes(newRole)) return;
    if (newRole === u.role) return;
    try {
      await updateDoc(doc(db, "users", u.uid), { role: newRole });
      toast(`"${u.nickname}" is now ${roleLabel(newRole)}.`);
      renderAdmin();
    } catch (err) { toast("Failed: " + (err.message || err.code || "")); renderAdmin(); }
  }));
  list.querySelectorAll("[data-delete-user]").forEach(b => b.addEventListener("click", () => deleteUserAccount(b.dataset.deleteUser)));
}

/* Delete a user: profile doc + name claim + their reports.
   The Auth account itself cannot be deleted from the client SDK —
   the admin removes it in Firebase Console > Authentication, and
   until then the nickname cannot be re-registered. */
async function deleteUserAccount(uid) {
  if (uid === state.user?.uid) return toast("You cannot delete your own account.");
  const u = (state.adminUsers || []).find(x => x.uid === uid) || state.usersById[uid];
  if (!u || !u.nickname) return toast("User not found.");
  if (!confirm(`"${u.nickname}" (ID ${u.userId ?? u.brId ?? "?"}) — delete this account?\nThe profile and name claim will be deleted. This cannot be undone.`)) return;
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
    toast("User deleted. Also delete their login account in Firebase Console → Authentication, otherwise the name cannot be registered again.");
    renderAdmin();
  } catch (err) {
    toast("Could not delete: " + (err.message || err.code || ""));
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
    <div class="stat"><b>${state.adminUsers.length}</b>Total users</div>
    <div class="stat"><b>${onlineCount}</b>Online</div>
    <div class="stat"><b>${rooms.length}</b>Rooms</div>
    <div class="stat"><b id="adminOpenReports">…</b>Open reports</div>`;
  renderAdminUserList();
  const roomList = $("adminRoomList");
  if (roomList) {
    roomList.innerHTML = rooms.map(r => {
      return `<li><span>${r.locked ? "🔒" : "🏠"} <b>${esc(r.nameBn || r.name)}</b>
        <span class="uinfo">${esc(r.category || "")} • Room ID ${r.roomId ?? "—"} • ${r.builtin ? "Built-in room" : "User's room"}</span></span>
        ${r.builtin ? "" : `<button class="mini-btn danger" data-del-room="${r.id}" style="margin-left:auto">Delete</button>`}</li>`;
    }).join("") || "<li>No rooms.</li>";
    roomList.querySelectorAll("[data-del-room]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("Delete this room? The room's messages will remain.")) return;
      try {
        await deleteDoc(doc(db, "rooms", b.dataset.delRoom));
        toast("Room deleted."); renderAdmin();
      } catch (err) { toast("Failed: " + (err.message || err.code || "")); }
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
        <span class="uinfo">Reported by: ${esc(reporter?.nickname || "?")} • ${fmtDate(r.createdAt)}</span></span>
        <span style="margin-left:auto; display:flex; gap:4px">
          <button class="mini-btn" data-resolve="${r.id}">Resolve</button>
          <button class="mini-btn danger" data-del-report="${r.id}">Delete</button>
        </span></li>`;
    }).join("") || "<li>No open reports.</li>";
    $("reportList").querySelectorAll("[data-resolve]").forEach(b => b.addEventListener("click", async () => {
      try {
        await updateDoc(doc(db, "reports", b.dataset.resolve), { status: "resolved" });
        toast("Report resolved."); renderAdmin();
      } catch (err) { toast("Failed: " + (err.message || err.code || "")); }
    }));
    $("reportList").querySelectorAll("[data-del-report]").forEach(b => b.addEventListener("click", async () => {
      if (!confirm("Delete this report?")) return;
      try {
        await deleteDoc(doc(db, "reports", b.dataset.delReport));
        toast("Report deleted."); renderAdmin();
      } catch (err) { toast("Failed: " + (err.message || err.code || "")); }
    }));
  } catch (err) {
    console.error("reports load:", err);
    const openEl = $("adminOpenReports");
    if (openEl) openEl.textContent = "?";
    $("reportList").innerHTML = "<li>Reports could not be loaded.</li>";
  }
  // Recent announcements (same independent loading).
  try {
    const annSnap = await getDocs(query(collection(db, "announcements"), orderBy("createdAt", "desc"), limit(10)));
    const annList = $("adminAnnounceList");
    if (annList) {
      annList.innerHTML = annSnap.docs.map(d => {
        const a = { id: d.id, ...d.data() };
        return `<li><span>📢 ${esc(a.text)} <span class="uinfo">${fmtDate(a.createdAt)}</span></span>
          <button class="mini-btn danger" data-del-ann="${a.id}" style="margin-left:auto">Delete</button></li>`;
      }).join("") || "<li>No announcements.</li>";
      annList.querySelectorAll("[data-del-ann]").forEach(b => b.addEventListener("click", async () => {
        if (!confirm("Delete this announcement?")) return;
        try {
          await deleteDoc(doc(db, "announcements", b.dataset.delAnn));
          toast("Announcement deleted."); renderAdmin();
        } catch (err) { toast("Failed: " + (err.message || err.code || "")); }
      }));
    }
  } catch (err) {
    console.error("announcements load:", err);
    const annList = $("adminAnnounceList");
    if (annList) annList.innerHTML = "<li>Announcements could not be loaded.</li>";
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
  // v51: the Community button opens the AVACS Community MENU
  // (Contacts book / Incoming / Outgoing / Invitations /
  // Ignore-list / About community). "Who in the room" lives in the
  // room About popup → More actions now. 1st tap shows the name
  // bubble (two-tap behaviour above); 2nd tap lands here.
  if (btn.dataset.view === "community") { openCommunityMenu(); return; }
  // Guests keep the public views (community/rooms/search/leaderboard/help);
  // profile, settings and admin need an account.
  if (state.guest && ["profile", "settings", "admin"].includes(btn.dataset.view)) return requireLogin();
  if (btn.dataset.view === "admin" && state.profile?.role !== "admin") return toast("Admins only.");
  // v57.3: the Profile button opens the compact Profile dialog (not a
  // panel view) — Riad 2026-12-10. (The guest guard above already
  // blocks guests from Profile.)
  if (btn.dataset.view === "profile") { openMyProfile(); return; }
  // v57.6: Purse / Settings / Chat rooms open compact dialogs (not
  // panel views) — Riad 2026-12-10. (The guest guard above already
  // blocks guests from Settings; Purse + Rooms stay open to guests,
  // as before — each Purse item still requires login on tap.)
  if (btn.dataset.view === "purse") { openMyPurse(); return; }
  if (btn.dataset.view === "settings") { openMySettings(); return; }
  if (btn.dataset.view === "rooms") { openRoomsDialog(); return; }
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
