# MyCarRepair 🔧 — Mobile App

Trusted mechanics, anytime, anywhere. MyCarRepair connects car owners with verified mechanics in Kampala, Uganda.
Owners can send a GPS emergency SOS, book services, track repairs live, and approve every spare part (with photo and
price) before it goes on the bill. Mechanics get a live job board, digital job cards, parts quoting, earnings and reviews.

This repository is the **native Android & iOS app** described in
[`MyCarRepair_Mobile_App_Blueprint.pdf`](./MyCarRepair_Mobile_App_Blueprint.pdf) (v1.0) — React Native · Expo SDK 57 ·
TypeScript · Expo Router. One app, two role modes (owner / mechanic). The admin console stays on the web.

---

## Two apps: owner and mechanic

The same codebase builds two separate Android apps; `APP_VARIANT` selects one at build time:

| App | `APP_VARIANT` | Package | Icon |
| --- | --- | --- | --- |
| **MyCarRepair** (car owners) | `owner` | `ug.mycarrepair.app` | white car on orange |
| **MCR Mechanic** (mechanics) | `mechanic` | `ug.mycarrepair.mechanic` | orange wrench on navy |

Each app is locked to its role: there's no role toggle, and the welcome copy and icons are its own. Leaving
`APP_VARIANT` unset gives a development build with both roles (the role toggle on sign-in).

Build a sideloadable APK without EAS (needs JDK 17+ and an Android SDK with platform 36, build-tools 36 and
NDK 27.1 at `ANDROID_HOME`):

```bash
scripts/build-apk.sh owner       # → apks/MyCarRepair-owner.apk
scripts/build-apk.sh mechanic    # → apks/MCR-Mechanic.apk
```

Each APK installs on any Android phone running Android 7.0 or newer: it carries native code for both 64-bit
(`arm64-v8a`) and 32-bit (`armeabi-v7a`) phones. Emulator-only x86 builds are left out to keep the APK small
(`ARCHS=armeabi-v7a,arm64-v8a,x86,x86_64` adds them).

These APKs are signed with the Expo template's debug key, which is fine for testing but not for the Play
Store. For store builds use `npx eas-cli@latest build --profile production` with `APP_VARIANT` set.

> **The two apps share data through the backend.** Both store apps use the live API
> (`https://mycarrepair-api.onrender.com/api/v1`, set in `app.config.ts`) unless `EXPO_PUBLIC_API_URL`
> overrides it. `EXPO_PUBLIC_API_URL=""` builds a local-data-mode APK, where each app only sees its own data.

### Online updates (no new APK)

Both store apps check Expo's update service (EAS Update, projects `@ian_mufasa/mycarrepair` and
`@ian_mufasa/mycarrepair-mechanic`, channel `production`) each time they open. They download a new update in the
background and run it from the next launch.

```bash
scripts/publish-update.sh both "What changed"     # or: owner | mechanic   (needs EXPO_TOKEN)
```

- **Ships online:** anything in JavaScript and assets: screens, text, colours, logic, images.
- **Needs a new APK:** native changes: new native modules, permissions, icons, splash, Firebase config, config
  plugins. Bump `version` in `app.config.ts` for that APK: updates only reach APKs with the same version
  (`runtimeVersion` policy `appVersion`), so older APKs never receive code they can't run.
- The free Expo plan covers 1,000 monthly active users for updates.
- The server (API and `/admin`) never needs an APK: Render redeploys it on every push to `main`.

## Quick start

```bash
npm install
npx expo start          # press a (Android), i (iOS) or w (web preview)
```

- **Expo Go** runs everything except remote push notifications (Android push needs a development build since SDK 53).
- **Development build** (recommended for testing on a phone): `npx eas-cli@latest build --profile development --platform android`.
- Checks: `npm run lint` · `npm run typecheck` · `npm test`.

## Backend (shared data for both apps)

`server/` is the API the blueprint describes (§6–§8): **Node.js + Express + PostgreSQL + Socket.io**. It
implements every `/api/v1` endpoint the apps call, on the web platform's tables (same columns, plus the
additive `device_tokens`, `job_extras`, `media`, `refresh_tokens` and `password_resets`).

- **Auth:** bcrypt passwords, 24 h access tokens with 30-day rotating refresh tokens, role and ownership
  guards on every route. Pending mechanics can only reach `/me` until an admin approves them.
- **Rules enforced in the database:** the atomic first-come accept (`UPDATE … WHERE mechanic_id IS NULL`),
  FR-03 nearest-5-within-10 km dispatch (widening to 20 km after 60 s), the finish lock (422), parts
  approval, one review per job, SOS cancel → `cancelled`, and the SOS rate limit.
- **Real time:** Socket.io with the JWT in the handshake. The server joins each user to their own
  `user_<id>` room, so nobody receives anyone else's events. Users who aren't connected (app in the
  background or closed) get a push notification instead: an SOS to a mechanic arrives on the high-priority
  `sos` channel and opens the accept screen when tapped.
- **Push (Firebase Cloud Messaging):** the server sends directly through FCM HTTP v1, no Expo account needed.
  Two pieces turn it on:
  1. `google-services.json` in the repo root (Firebase console → project settings → your apps; one file
     holds both `ug.mycarrepair.app` and `ug.mycarrepair.mechanic`). Builds then include Firebase and
     register each phone's FCM token.
  2. The Firebase service-account key on the server (Firebase console → project settings → Service accounts
     → Generate new private key). On Render: Environment → Add Secret File named `firebase-key.json` with the
     file's contents (or set `FCM_SERVICE_ACCOUNT` to the JSON, its base64, or a file path). It is a secret:
     never commit it.

  `/admin` → Settings shows whether push is on, and each account page has **Send test notification**.
  Expo push tokens (EAS builds) still work too.
- **Photos:** type-sniffed uploads, 5 MB max, served from `/media/<random key>`. **Receipts:** PDFs
  (PDFKit) behind signed 15-minute links.
- **`/admin` console** (sign in with any username and `ADMIN_PASSWORD`): live overview (open SOS, jobs in
  progress, mechanics online, job value, jobs per day), mechanic approvals, jobs with filters and a full job
  view (job card, parts quotes, bill, review), owners and mechanics with search and suspend/reactivate,
  password-reset codes to read to verified callers (there's no SMS provider yet), the shop (products, orders,
  marketplace sellers with listing checks, collection and payouts) and settings (support phone, minimum app
  version, maintenance mode, delivery fee, pickup location, seller commission, job steps per service).
  Server-rendered, no external assets.
- **`/seller` portal** for marketplace sellers (Jumia model): shops sign up at `/seller/signup`, staff approve
  them in `/admin` → Sellers, sellers list products (checked by staff before they go live), mark ordered items
  ready for collection, and follow their earnings (sale price minus commission) and payouts. MyCarRepair keeps
  the customer, delivery and payment; sellers never see buyers' details. Session cookie + same-origin checks.
- **Jobs:** each SOS issue, booked service and diagnostics job starts with its own steps (editable in `/admin` →
  Settings); mechanics can add steps and prove any step with a photo or a short video (MP4, served with HTTP
  range requests). Accepted bookings stay quiet until the day (phone reminders the evening before and that
  morning, no live tracking), and the owner chooses drop-off at the garage or pickup from an address.

Run it locally:

```bash
docker compose up --build              # PostgreSQL + API on http://localhost:4000/api/v1
# or, with your own PostgreSQL:
cd server && npm install && DATABASE_URL=postgres://… npm start
```

**Deploy** (one-time, about 5 minutes): create a permanent free PostgreSQL database on **Neon** (`neon.tech`,
region AWS Frankfurt to match the API — unlike Render's free Postgres, Neon's free tier does not expire after
30 days), then on render.com choose **New → Blueprint**, pick this repository, and paste the Neon connection
string into `DATABASE_URL` (plus your `ADMIN_PASSWORD`). The live API is `https://mycarrepair-api.onrender.com`
(admin console at `/admin`); Render redeploys it on every push to `main`. If the database is ever unreachable,
the server stays up, answers `503` on `/api/v1`, and shows the exact connection problem in `/admin` (external
uptime monitors can check `/health?strict=1`). Any Node host works too: `server/Dockerfile` builds from the
repo root.

On Render's free plan the API sleeps after 15 minutes without traffic and takes up to a minute to wake (a free
uptime monitor pinging `/health` every 5–10 minutes keeps it warm, or upgrade to Render's Starter plan). The
apps allow for cold starts: the first request after a quiet spell waits up to 75 seconds and shows "Connecting
to MyCarRepair". An online mechanic's location updates also keep the API awake.

**The apps' server address:** the owner and mechanic apps use the live API by default (`app.config.ts`), and
so do their online updates. `EXPO_PUBLIC_API_URL` points a build elsewhere, for example a local server
(`http://localhost:4000/api/v1`, development builds only). The dev build (no `APP_VARIANT`), or
`EXPO_PUBLIC_API_URL=""`, runs in **local data mode**: an empty store on the phone that enforces the same
rules, useful for trying the UI with no server. Release builds only accept `https://` API URLs.

Tests: `cd server && npm test` runs the API integration tests against PostgreSQL (`TEST_DATABASE_URL`). CI
runs them on every push.

## What is built (blueprint §3 MVP scope)

| ID | Screen | File |
| --- | --- | --- |
| A1–A4 | Welcome, Sign in (role toggle), Sign up (owner / mechanic + garage), Forgot password | `src/app/(auth)/*` |
| O1 | Owner home — 1-tap SOS, services, live active-repair card, garage | `src/app/(owner)/(tabs)/index.tsx` |
| O2 · O3 · O4 | SOS issue picker (GPS lock) → broadcasting radar → mechanic found (live map, ETA, call) | `src/app/(owner)/sos/*` |
| X1 | Offline SOS queue, auto-send when signal returns, SMS / call fallback | `src/app/(owner)/sos/offline.tsx` |
| O5 · O6 | Garage (service-due reminder; opened from Home and Profile) · 3-step add/edit vehicle wizard, ≤ 5 compressed photos | `src/app/(owner)/garage.tsx`, `vehicle/*` |
| O7 · O8 | Book service (date strip, notes) · Diagnostics (symptoms + photo) | `src/app/(owner)/book.tsx`, `diagnostics.tsx` |
| O9 · O10 · O11 | Live tracker (5-stage timeline, checklist) · Parts approval sheet (new-total preview) · Receipt PDF + rating | `src/app/(owner)/job/*`, `quote/[id].tsx` |
| O12 · O13 | Activity (active / history by date, cached offline) · Notification centre | `(tabs)/activity.tsx`, `src/app/notifications.tsx` |
| M1 | Job board — Online toggle, stats, SOS / Bookings / Active / History, distance-sorted, Accept / Skip | `src/app/mechanic/(tabs)/index.tsx` |
| M2 | Incoming SOS — full screen, 30-s countdown, vibration, "Too late" on 409 | `src/app/mechanic/incoming/[id].tsx` |
| M3 · M4 · M5 | En route (map, call, Google Maps hand-off, "Reached car") · Digital job card (photo proof per task, finish lock) · Quote with camera | `src/app/mechanic/job/[id]/*` |
| M6 · M7 | Earnings (weekly / monthly bars, payouts) · Verification status for pending mechanics | `mechanic/(tabs)/earnings.tsx`, `src/app/verify.tsx` |
| — | Profile, edit profile, reviews, settings (biometric unlock, alerts, privacy, account deletion) | `src/app/*`, `src/features/profile-screen.tsx` |

**Business rules enforced** (local store + UI): UGX 50,000 service fee · first-come atomic claim (409) · parts are
billed only if approved, and the decision is final · "Finish job" is locked while tasks are open or quotes are pending
(422) · 1 review per job, quick-tags stored inside `reviews.feedback` · SOS cancel → `cancelled` (not `completed`) ·
diagnostic symptoms persisted in `jobs.service_type` · FR-03 dispatch to the nearest 5 online mechanics within 10 km,
widening to 20 km after 60 s · declining a booking cancels it (web parity) · pending mechanics are held on M7 · role
and ownership guards on every call · phone and exact location are revealed only to the counter-party of an accepted job.

**Native capabilities**: GPS (SOS fix, mechanic location every 15 s while online / on a job), camera and gallery with
compression (1600 px, JPEG 0.7), push-notification channels (`sos`, `jobs`, `general`) and deep links
(`mycarrepair://job/:id`, `…/quote/:id`, `…/mechanic/job/:id`), haptics, keep-awake during SOS, biometric app lock,
PDF receipts (open / share), offline cache (TanStack Query persisted), an offline banner, and dark mode.

## Project structure (blueprint §14.1)

```
src/
├── app/            Expo Router screens: (auth) · (owner) tabs + stacks · mechanic tabs + stacks · shared
├── api/            ApiClient contract, remote (HTTP + Socket.io) and local (on-device) implementations
├── models/         TypeScript models — same as the database (Appendix A)
├── components/     Button, Card, StatusPill, ChecklistRow, QuoteCard, PhotoPicker, MapCard, Stars, Toast…
├── features/       Cross-screen logic: real-time bridge, mechanic presence / incoming SOS, forms
├── services/       location, media, notifications, storage (SecureStore for tokens), receipts, offline SOS queue
├── store/          Zustand: session, preferences, toasts
├── hooks/          TanStack Query hooks, connectivity, notifications
├── theme/          Design tokens (§12): navy #0f172a, orange #F97316, red = SOS only, green = money
└── utils/          UGX formatting, stage mapping, geo, receipt HTML
```

## What I need from you (open questions)

1. **Web platform repository link:** if the web platform's PostgreSQL database should be shared too, point
   `DATABASE_URL` at it. The schema matches, and the extra tables are additive. The `/api/v1` routes could
   also move into the web backend's Express app.
2. **Password resets:** codes are read out by support from `/admin` for now. An SMS provider (Africa's
   Talking, blueprint Phase 2) would send them automatically, and could also text sellers about new orders.
3. **Storage for videos:** photos and step videos are stored in PostgreSQL. Render's free database holds 1 GB
   and expires after 30 days; move to a paid database, or connect object storage (Cloudinary, S3/R2), before
   real use.
4. For release builds: a **Google Maps API key** (`MAPS_KEY`), the **support / emergency phone number** (placeholder `+256700000000`; set it in
   `/admin` → Settings), and a **Play Store signing
   key**.
