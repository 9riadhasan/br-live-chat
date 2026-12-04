# BR Live Chat 💬

**বাংলাদেশের নিজস্ব AVACS-স্টাইলের লাইভ চ্যাট প্ল্যাটফর্ম — আসল মাল্টি-ইউজার রিয়েল-টাইম অ্যাপ।**
**Bangladesh's own AVACS-style live chat platform — a real multi-user real-time app.**

নকল ইউজার বা আগে থেকে লেখা মেসেজ নেই — সব ডেটা আসে Firebase (Auth + Firestore + Storage) থেকে, আসল রেজিস্ট্রেশনের পর। প্রথম যে অ্যাকাউন্ট খুলবে, সে-ই অ্যাডমিন।

No fake users, no hardcoded messages — all data comes from Firebase (Auth + Firestore + Storage) after real registration. The first account to register becomes the admin.

---

## ✨ ফিচার / Features

- **লগইন (ক্লাসিক AVACS CONNECT)** — নিকনেম + পাসওয়ার্ড দিয়ে CONNECT চাপো। নাম রেজিস্টার করা থাকলে লগইন হবে; না থাকলে জিজ্ঞেস করবে "You are not registered. Do you want to create a new account?" — YES চাপলে রেজিস্ট্রেশন (নিকনেম + পাসওয়ার্ড + কনফার্ম পাসওয়ার্ড), তারপর একবারের প্রোফাইল সাজানো (অ্যাভাটার, দেশ, লিঙ্গ, স্ট্যাটাস, সম্পর্কে)। "লগইন মনে রাখো" টিক দিলে লগইন থেকে যাবে। প্রত্যেকের স্থায়ী নম্বর ইউজার আইডি (প্রথমজন: 1, তারপর 2, 3... — যে আগে অ্যাকাউন্ট খুলবে তার আইডি আগে, BR ছাড়া শুধু নম্বর) — একই নামে দুজন আইডি খুলতে পারবে না (`usernames` কালেকশনে নাম ক্লেইম হয়)। পাসওয়ার্ড শুধু Firebase Auth-এ থাকে, Firestore-এ নয়।
- **প্রোফাইল** — ছবি, নিজের রঙ, লিঙ্গ, দেশ, বায়ো, স্ট্যাটাস
- **৬টি পাবলিক রুম** — Lobby, আড্ডা, Bangladesh, Find Friends, Music, Sports
- **নিজের রুম** — পাবলিক বা পাসওয়ার্ড-লকড রুম বানানো যায়
- **লাইভ রুম চ্যাট** — ক্লাসিক AVACS স্টাইল: ধূসর ব্যাকগ্রাউন্ড, ফ্ল্যাট লগ, নাম নিজের রঙে, সিস্টেম লাইন যেমন `Riad [moved to room 'আড্ডা']`
- **প্রাইভেট ১:১ চ্যাট** — বাবল স্টাইল, রিড রিসিপ্ট (✓ / ✓✓), টাইপিং ইন্ডিকেটর
- **বন্ধুত্বের অনুরোধ** — পাঠানো / গ্রহণ / বাতিল
- **ইমোজি + ছবি আপলোড** — Firebase Storage-এ
- **লিডারবোর্ড** — সাপ্তাহিক / মাসিক / সবসময়, অ্যান্টি-স্প্যাম নিয়মসহ
- **অ্যাডমিন ড্যাশবোর্ড** — ইউজার সংখ্যা, অনলাইন, ব্যান / সাসপেন্ড / অ্যাডমিন বানানো, রুম ম্যানেজমেন্ট, রিপোর্ট, ঘোষণা
- **ইউজার খোঁজা** — নিকনেম বা আইডি নম্বর দিয়ে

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
| `rooms` | রুম: name, nameBn, category, desc, locked, passwordHash, ownerId |
| `messages` | রুমের মেসেজ: roomId, senderId, text / imageUrl, type |
| `privateChats` | প্রাইভেট চ্যাট: members[uid, uid], lastMessage |
| `privateChats/{id}/messages` | প্রাইভেট মেসেজ: senderId, text, read |
| `friendRequests` | fromId, toId, status (pending/accepted/declined) |
| `friends` | members[uid, uid] |
| `reports` | reporterId, targetId, reason, status |
| `announcements` | text, authorId |
| `typing` | রুমে কে লিখছে (ephemeral) |
| `meta/counters` | ইউজার আইডি কাউন্টার (userCount) |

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
