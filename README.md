# BR Live Chat 💬

**বাংলাদেশের নিজস্ব AVACS-স্টাইলের লাইভ চ্যাট প্ল্যাটফর্ম — আসল মাল্টি-ইউজার রিয়েল-টাইম অ্যাপ।**
**Bangladesh's own AVACS-style live chat platform — a real multi-user real-time app.**

নকল ইউজার বা আগে থেকে লেখা মেসেজ নেই — সব ডেটা আসে Firebase (Auth + Firestore + Storage) থেকে, আসল রেজিস্ট্রেশনের পর। প্রথম যে অ্যাকাউন্ট খুলবে, সে-ই অ্যাডমিন।

No fake users, no hardcoded messages — all data comes from Firebase (Auth + Firestore + Storage) after real registration. The first account to register becomes the admin.

---

## ✨ ফিচার / Features

- **লগইন (ক্লাসিক AVACS "Registration" পপআপ)** — চ্যাটের উপর ভেসে ওঠা গ্লসি পপআপ: "Your nick" + "Password", **Change** / **Enter** বাটন। নাম রেজিস্টার করা থাকলে আর পাসওয়ার্ড ঠিক হলে লগইন হবে। নাম না থাকলে পপআপ আসে — "New user? Nick 'X' is unknown. Are you new here?" — **Yes** চাপলে রেজিস্ট্রেশন (নিকনেম + পাসওয়ার্ড + কনফার্ম পাসওয়ার্ড), তারপর একবারের প্রোফাইল সাজানো (অ্যাভাটার, দেশ, লিঙ্গ, স্ট্যাটাস, সম্পর্কে); **No** চাপলে লগইন ফর্মেই থাকবে। পাসওয়ার্ড ভুল হলে "❗ Invalid password" পপআপ আসে — **To correct** (আবার লেখো) বা **Forgot password** (অ্যাডমিনের সাহায্য — আমাদের কোনো ইমেইল নেই, তাই পাসওয়ার্ড ইমেইলে পাঠানো যায় না)। "লগইন মনে রাখো" টিক দিলে লগইন থেকে যাবে। প্রত্যেকের স্থায়ী নম্বর ইউজার আইডি (প্রথমজন: 1, তারপর 2, 3... — যে আগে অ্যাকাউন্ট খুলবে তার আইডি আগে, BR ছাড়া শুধু নম্বর) — একই নামে দুজন আইডি খুলতে পারবে না (`usernames` কালেকশনে নাম ক্লেইম হয়)। পাসওয়ার্ড শুধু Firebase Auth-এ থাকে, Firestore-এ নয়।
- **গেস্ট মোড (লগইন ছাড়াই চ্যাট দেখা)** — লগইন পপআপের **✕** চাপলে গেস্ট হিসেবে পাবলিক রুমের লাইভ চ্যাট দেখা যায়। মেসেজ পাঠাতে, প্রাইভেট চ্যাট করতে, বন্ধু বানাতে, রিপোর্ট করতে, রুম বানাতে বা লকড রুমে ঢুকতে হলে লগইন লাগবে — সেসব চাপলেই লগইন পপআপ খুলে যায়। উপরের **লগইন** বোতাম দিয়েও যেকোনো সময় লগইন করা যায়।
- **প্রোফাইল** — ছবি, নিজের রঙ, লিঙ্গ, দেশ, বায়ো, স্ট্যাটাস
- **রুম** — Community room (Room ID 1, মালিক Administrator) + ইউজারদের বানানো রুম। Chat rooms প্যানেলে উপরে ৩টা টপ রুম, নিচে ৭টা, Favourites (Where I am owner / moderator / Which I created), Public, Private, আর নিচে Find by Room ID। রুমের আইডি ১, ২, ৩... সিরিয়াল অনুযায়ী যায় (যে আগে রুম খুলবে তার আইডি আগে)
- **নিজের রুম** — পাবলিক বা পাসওয়ার্ড-লকড রুম বানানো যায়
- **লাইভ রুম চ্যাট** — ক্লাসিক AVACS স্টাইল: ধূসর ব্যাকগ্রাউন্ড, ফ্ল্যাট লগ, নাম নিজের রঙে, সিস্টেম লাইন যেমন `Riad [moved to room 'আড্ডা']`
- **প্রাইভেট ১:১ চ্যাট** — বাবল স্টাইল, রিড রিসিপ্ট (✓ / ✓✓), টাইপিং ইন্ডিকেটর
- **বন্ধুত্বের অনুরোধ** — পাঠানো / গ্রহণ / বাতিল
- **ইমোজি + ছবি আপলোড** — Firebase Storage-এ
- **লিডারবোর্ড** — সাপ্তাহিক / মাসিক / সবসময়, অ্যান্টি-স্প্যাম নিয়মসহ
- **অ্যাডমিন ড্যাশবোর্ড** — ইউজার তালিকা (নিকনেম, নম্বর আইডি, যোগদানের তারিখ, দেশ, অনলাইন অবস্থা), ব্যান / আনব্যান / ১ দিন সাসপেন্ড, অ্যাডমিন বানানো / ডিমোট, ইউজার মুছে ফেলা, রিপোর্ট দেখা ও সমাধান, ঘোষণা দেওয়া ও মোছা, রুম মোছা, আর ইউজার তালিকা CSV ডাউনলোড করে Google Sheets-এ নেওয়া (পাসওয়ার্ড কখনো এক্সপোর্ট হয় না)
- **ইউজার খোঁজা** — নিকনেম বা আইডি নম্বর দিয়ে

## 👀 গেস্ট মোড / Guest mode

লগইন না করেও পাবলিক চ্যাট দেখা যায় — লগইন পপআপের **✕** চাপলেই গেস্ট হিসেবে চ্যাটে থাকা যায়। গেস্ট যা করতে পারে: পাবলিক রুমের লাইভ চ্যাট দেখা, অনলাইন ইউজারদের প্রোফাইল দেখা, লিডারবোর্ড দেখা। গেস্ট যা করতে পারে না: মেসেজ পাঠানো, প্রাইভেট চ্যাট, বন্ধুত্বের অনুরোধ, রিপোর্ট, রুম বানানো, লকড রুমে ঢোকা, সেটিংস/অ্যাডমিন — এসব চাপলেই লগইন পপআপ খুলে যায়।

Guests can watch the public chat without logging in — press **✕** on the login popup to stay as a guest. Guests can watch public rooms, view profiles and the leaderboard. Sending messages, private chat, friend requests, reports, creating rooms, locked rooms, settings and admin all need an account — tapping any of them opens the login popup.

> ⚠️ পাসওয়ার্ড ভুলে গেলে ইমেইলে পাঠানো যায় না — আমাদের সিস্টেমে কোনো ইমেইল নেই। অ্যাডমিন অ্যাকাউন্টটি মুছে দিলে একই নামে আবার নতুন করে খোলা যায়।

## 🗂️ ফোল্ডার স্ট্রাকচার / Structure

```
br-live-chat/
├── index.html              # অ্যাপের একমাত্র পেজ (SPA)
├── styles.css              # ক্লাসিক AVACS লুক
├── app.js                  # পুরো অ্যাপ লজিক (Firebase v10 modular)
├── firestore.rules         # Firestore সিকিউরিটি রুলস (প্রোডাকশন)
├── storage.rules           # Storage সিকিউরিটি রুলস
├── firestore.indexes.json  # Firestore ইনডেক্স
├── firebase.json           # Firebase Hosting কনফিগ
├── netlify.toml            # Netlify ডিপ্লয় কনফিগ
├── .env.example            # এনভায়রনমেন্ট ভেরিয়েবলের নমুনা
└── .gitignore              # .env, node_modules ইগনোর করে
```

## 🗄️ ডেটাবেস স্ট্রাকচার / Firestore structure

| Collection | কাজ |
|---|---|
| `users` | প্রোফাইল: nickname, brId, color, gender, country, bio, status, role, banned, messageCount... |
| `rooms` | রুম: roomId (১, ২, ৩... সিরিয়াল নম্বর), name, desc, locked, passwordHash, ownerId, creatorId, moderators, language, type |
| `messages` | রুমের মেসেজ: roomId, senderId, text / imageUrl, type, roomPublic |
| `privateChats` | প্রাইভেট চ্যাট: members[uid, uid], lastMessage |
| `privateChats/{id}/messages` | প্রাইভেট মেসেজ: senderId, text, read |
| `friendRequests` | fromId, toId, status (pending/accepted/declined) |
| `friends` | members[uid, uid] |
| `reports` | reporterId, targetId, reason, status |
| `announcements` | text, authorId |
| `usernames` | নামের দাবি: doc id = ছোট হাতের নিকনেম, fields: uid, nickname, email |
| `meta/counters` | ইউজার আইডি কাউন্টার (userCount) + রুম আইডি কাউন্টার (roomCount) |
| `meta/adminClaim` | প্রথম অ্যাডমিনের একবারের দাবি (uid) |
| `typing` | রুমে কে লিখছে (ephemeral) |

## 🛡️ অ্যাডমিন প্যানেল / Admin panel

প্রথম যে অ্যাকাউন্ট খুলবে (ইউজার আইডি **1**), সে-ই অ্যাডমিন। অ্যাডমিন লগইন করলে উপরের টুলবারে **🛡️ Admin** বোতাম দেখা যায়। অন্য কেউ এই প্যানেল খুলতে পারবে না — Firestore রুলসও প্রতিটি কাজ আবার যাচাই করে।

The first account to register (User ID **1**) is the admin. When the admin logs in, the **🛡️ Admin** button appears in the top toolbar. Nobody else can open this panel — the Firestore rules re-check every action.

অ্যাডমিন যা যা করতে পারে / What the admin can do:

- **ইউজার তালিকা দেখা** — নিকনেম, নম্বর আইডি (1, 2, 3...), যোগদানের তারিখ, দেশ, অনলাইন অবস্থা, রোল (user/admin), ব্যান/সাসপেন্ড অবস্থা। নাম বা আইডি দিয়ে খোঁজা যায়।
- **ব্যান / আনব্যান** — ব্যান করা ইউজার সাথে সাথে লগআউট হয়ে যায়, আর আবার ঢুকতে পারে না।
- **সাসপেন্ড ১ দিন** — ২৪ ঘণ্টা মেসেজ পাঠাতে পারবে না; আবার চাপলে সাসপেন্ড তুলে নেওয়া যায়।
- **অ্যাডমিন বানানো / ডিমোট** — নিজেকে ডিমোট করা যায় না (অন্তত একজন অ্যাডমিন থাকতেই হবে)।
- **ইউজার মুছে ফেলা** — প্রোফাইল, নামের দাবি (`usernames`) আর তার রিপোর্টগুলো মুছে যায়। ⚠️ তবে Firebase-এর লগইন অ্যাকাউন্ট (Auth) ব্রাউজার থেকে মোছা যায় না — তাই ইউজার মোছার পর Firebase Console → **Authentication → Users** থেকে সেই অ্যাকাউন্টটাও মুছে দিতে হবে, নাহলে একই নামে আবার অ্যাকাউন্ট খোলা যাবে না।
- **রিপোর্ট দেখা ও সমাধান** — খোলা রিপোর্টগুলো দেখা, সমাধান করা বা মুছে ফেলা যায়।
- **ঘোষণা দেওয়া ও মোছা** — ঘোষণা সবার উপরে ব্যানারে দেখায়; পুরোনো ঘোষণা তালিকা থেকে মোছা যায়।
- **রুম মোছা** — যেকোনো রুম মোছা যায় (Community room সহ)।

## 📊 Google Sheets-এ ইউজার তালিকা / Export users to Google Sheets

অ্যাডমিন প্যানেলের **📥 CSV ডাউনলোড করো** বোতাম চাপলে `br-live-chat-users-YYYY-MM-DD.csv` ফাইল নামে। কলাম: **Nickname, User ID, Join Date, Country, Online Status** — আইডি অনুযায়ী সাজানো (1, 2, 3...)।

In the admin panel, press **📥 CSV ডাউনলোড করো** to download `br-live-chat-users-YYYY-MM-DD.csv` with columns **Nickname, User ID, Join Date, Country, Online Status**, sorted by User ID (1, 2, 3...).

Google Sheets-এ খুলতে / To open in Google Sheets:

1. [Google Sheets](https://sheets.google.com) খোলো → **Blank spreadsheet** (বা আগের কোনো শিট)
2. **File → Import → Upload** → CSV ফাইলটি বেছে নাও
3. **Import location: Replace current sheet** → **Import data** চাপো
4. ব্যাস — ইউজার তালিকা শিটে চলে আসবে। নতুন ইউজার এলে আবার CSV ডাউনলোড করে একইভাবে Import করো (Replace করলে পুরোনো তালিকা নতুন তালিকা দিয়ে বদলে যাবে)।

> 🔒 **পাসওয়ার্ড কখনো এক্সপোর্ট হয় না — কখনোই না।** CSV-তে, Google Sheets-এ বা অন্য কোনো ফাইলে পাসওয়ার্ড থাকে না। পাসওয়ার্ড শুধু Firebase Auth-এ হ্যাশ করা অবস্থায় থাকে, অ্যাডমিনও তা দেখতে পায় না। পাসওয়ার্ড ভুলে গেলে অ্যাডমিন ইউজারের অ্যাকাউন্ট মুছে দিলে একই নামে আবার নতুন করে খোলা যায়।
>
> 🔒 **Passwords are NEVER exported — never.** The CSV, the Sheet and every other file contain no passwords. Passwords live only in Firebase Auth (hashed); even the admin cannot see them. If a user forgets their password, the admin deletes the account so the same name can register again.

## 🔧 সেটআপ / Setup

### ১. Firebase কনফিগ বসাও

1. Firebase Console খোলো → প্রজেক্ট **BR Live Chat** (`br-live-chat-c6096`)
2. Project settings → Your apps → Web app → কনফিগ কপি করো
3. `app.js`-এর `firebaseConfig`-এ `YOUR_API_KEY`, `YOUR_MESSAGING_SENDER_ID`, `YOUR_APP_ID` বদলে আসল মান বসাও
   - অথবা `.env.example` কপি করে `.env` বানাও — `.env` কখনো GitHub-এ যাবে না (`.gitignore`-এ আছে)
4. Authentication → Sign-in method → **Email/Password** চালু আছে কিনা দেখো
5. Storage → `storage.rules` অনুযায়ী রুলস বসাও (নিচে দেখো)

### ২. Firestore রুলস বসাও

```bash
npm install -g firebase-tools
firebase login
firebase deploy --only firestore:rules,firestore:indexes,storage
```

অথবা Firebase Console → Firestore → Rules ট্যাবে `firestore.rules`-এর পুরো কনটেন্ট পেস্ট করে **Publish** করো। একইভাবে Storage → Rules-এ `storage.rules` পেস্ট করো।

> ⚠️ শুরুতে Firestore production mode-এ থাকে, যা ডিফল্টভাবে সব read/write বন্ধ রাখে। রুলস না বসালে অ্যাপ কাজ করবে না।

### ৩. লোকালে চালাও

```bash
# যেকোনো স্ট্যাটিক সার্ভার চলবে, যেমন:
npx serve .
# অথবা
python3 -m http.server 8000
```

তারপর ব্রাউজারে `http://localhost:8000` খোলো।

## 🚀 Netlify-তে ডিপ্লয় / Deploy to Netlify

1. এই রিপো GitHub-এ পুশ করো
2. Netlify → **Add new site → Import an existing project** → GitHub → `9riadhasan/br-live-chat`
3. Build command: খালি রাখো (বা `echo 'Static site'`) — Publish directory: `.`
4. **Deploy site** চাপো — `netlify.toml` বাকিটা সামলে নেবে
5. (ঐচ্ছিক) Site settings → Domain management থেকে নিজের ডোমেইন লাগাতে পারো

## 📱 Android APK বানানো / Capacitor APK steps

```bash
npm install @capacitor/core @capacitor/cli
npx cap init "BR Live Chat" com.brlivechat.app
npx cap add android
npx cap sync
npx cap open android        # Android Studio খুলবে
```

Android Studio-তে **Build → Generate Signed App Bundle / APK** থেকে APK বানাও। প্রথমে সাইনিং কী বানাতে হবে (Build → Generate Signed Bundle → Create new keystore)। বিস্তারিত: https://capacitorjs.com/docs/android

## 🔐 নিরাপত্তা / Security

- পাসওয়ার্ড কখনো প্লেইন টেক্সটে সংরক্ষণ করা হয় না — Firebase Auth হ্যাশ করে রাখে
- রুমের পাসওয়ার্ড SHA-256 হ্যাশ হিসেবে থাকে, প্লেইন টেক্সট নয়
- প্রাইভেট চ্যাট শুধু দুই অংশগ্রহণকারীই দেখতে পারে (Firestore রুলসে নিশ্চিত)
- অ্যাডমিন ছাড়া কেউ নিজেকে অ্যাডমিন বানাতে বা কাউকে ব্যান করতে পারে না

## 📄 লাইসেন্স / License

MIT — নিজের মতো করে ব্যবহার ও পরিবর্তন করতে পারো।
