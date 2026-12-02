# Sharing Platform — revised project plan

> Cleaned-up version of [SharingPlatformProject.md](SharingPlatformProject.md), written after reading the
> current codebase (October 2026). The original notes are kept as they are.

## 1. The idea in one paragraph

A "watch party" platform built on top of the course's Guitar Practice Cloud app (the TP). A user uploads an
audio or video file once, shares a short **room code**, and everyone who joins with it (no account
needed) plays the same
file at the same moment: play, pause, seek and "next file" are synchronized. Each participant
**streams** the file progressively (playback starts before the whole file is downloaded, seeking works).
A later version lets every user keep the media file on their own machine and only exchange playback
commands, peer to peer, so no file has to be hosted at all.

## 2. Goals and non-goals

**Goals (v1)**
- Upload audio, then video, once; files are stored in a single place.
- Rooms joined with a **simple code, no account needed**: the host creates a room and shares its code;
  anyone who enters it joins with just a display name and can play the room's media. Accounts are
  optional (December 2026, §10): they add a personal library and a profile, never a requirement.
- **Everything synced:** when anyone plays, pauses or seeks, everyone sees it and follows (§5).
- Progressive streaming with seeking.
- Synchronized playback in a room, within about 0.5 s between participants in different places.
- Host the **entire finished application** for free, under the hard constraint below.

**Non-goals (for now)**
- Live broadcasting (webcam, screen sharing, live events). That requires different technology
  (WebRTC media servers, HLS live). This project synchronizes **on-demand files**.
- Transcoding on a server (too CPU-heavy for free hosting). More advanced formats are a **future goal**,
  converted in the user's own browser instead (§6).
- Sample-accurate sync for several speakers in the **same physical room** (< 50 ms). That is a much
  harder problem than a remote watch party.
- Large public audiences. The target is small groups (2 to 10 people per room).

**Hard constraint: 100 % free, no credit card on any service, no paid service ever**
- The **entire finished application** (frontend, API, WebSocket server, database, media storage and the
  P2P helper services) runs on free tiers. This applies to the final version, not only the PoC.
- **No service may ask for a credit card, PayPal or any other payment method**, not even "for
  verification" or to unlock a free tier. A service that asks for one is rejected, whatever its limits.
  Firebase Storage and Cloudflare R2 already fail this rule (§7.1).
- **No paid service, paid plan or paid upgrade, ever.** Every choice in this plan is final under that
  rule: there is no "switch to a paid option later".
- When a free limit is reached, the app degrades gracefully (clear message, try again later). The answer
  is never "add a card" or "upgrade the plan".
- Limits accepted by design: cold starts, a daily download allowance, small storage, and free subdomains
  only (`*.onrender.com`, `*.github.io`); no custom domain, since domains cost money.
- Free tiers change: check each service's sign-up page before creating the account.

## 3. Starting point: what the current app already does

| Need | Current state | Gap |
|---|---|---|
| File storage | Files are written to the backend's **local disk** (`backend/data/uploads`). MongoDB Atlas only stores metadata (title, size, MIME type, owner). | Local disk is wiped on free hosting (see §7). |
| Media types | Audio only, MIME whitelist, 25 MB maximum. | Video needs much larger files and another upload path. |
| Sharing | Every query filters on `ownerId`: a user can only see their own tracks. Accounts (register, login, JWT) are required. | Needs rooms joined by code, **without accounts**. The account system is removed (phase 3.2). |
| Streaming | The backend's `res.sendFile` already answers HTTP Range requests (`206 Partial Content`). **But** the frontend downloads the whole file as a Blob through `HttpClient`, because the JWT travels in the `Authorization` header and `<audio src>` / `<video src>` cannot send headers. | The media element needs a URL it can load directly. |
| Real time | REST only. | Needs a real-time channel (WebSocket). |
| Tests | `node --test` backend with mocked Mongoose, Vitest frontend. | Good base to extend. |

## 4. Target architecture

### Phase A: server-synchronized (v1)

```text
  Browser (Angular)                   Node / Express API              Object storage (B2, S3 API)
 +-------------------+   room token   +----------------------+  signed  +------------------+
 | room page         | -------------> | auth, rooms, media   | -------> | media files      |
 | <audio>/<video>   | <--WebSocket-> | room state (sync)    |   URLs   |                  |
 +-------------------+   Socket.IO    +----------+-----------+          +--------^---------+
          |                                      | metadata                      |
          |                                MongoDB Atlas                         |
          +--------------- HTTP Range requests (streaming) ----------------------+
```

- The API stores metadata and room state. Files live in object storage.
- **No account needed** (accounts are optional, §10). The host creates a room and gets a short code (6 characters, for example `K7P2QX`,
  without look-alike characters such as `0`/`O`). Others join with the code and a display name. The
  server then gives each browser a signed **room token**, scoped to that room, which it uses for the API,
  the WebSocket and media URLs. The host's browser also keeps a secret host token.
- Media belongs to a **room**, not to a person. When a room has been inactive for a while (for example
  24 h), it expires and its files are deleted from storage, which keeps the free 10 GB from filling up.
  Exception: a media added from an account's personal library points to the library's file, which
  stays until it is deleted from the library (§11.1).
- The browser streams **directly from storage** with a short-lived signed URL. The Node server never
  relays the media bytes, so it uses no bandwidth on the API host.
- Sync messages travel through the server over a WebSocket. The server is the single source of truth.

### Phase B: peer-to-peer sync with local files

```text
  Peer A (own copy of the file) <-- WebRTC DataChannel (sync messages) --> Peer B (own copy)
              ^                                                                    ^
              +------------ signaling (no own server) + public STUN ---------------+
```

- No upload: each user opens their own copy of the file in the browser.
- Only small control messages travel between peers.
- **Goal: completely serverless.** The project runs no server at all for the P2P version: the Angular
  app can be a static site (GitHub Pages or Render), and everything else happens between browsers. Same
  room code as phase A, no accounts.
- What WebRTC still needs, and how to get it without a server of our own:
  - **Signaling** (the first messages that let two browsers find each other): through free public
    infrastructure, for example the Trystero library, which meets peers with the room code over public
    BitTorrent trackers or Nostr relays, no account. Fully manual fallback: peers copy-paste (or scan as
    a QR code) a connection code to each other, with no server involved at all.
  - **STUN** (each browser learns its public address): free public STUN servers, no account.
  - **No TURN relay.** A relay is a server; without it, peers behind very strict networks (some
    company or university Wi-Fi) cannot connect. Accepted limitation.
- **Known limitation of the first P2P version:** one peer, the host, holds the room state. **When the host
  leaves, the room ends** for everyone, who must create or join a new room. Handing the room over to
  another peer (host migration) is planned later (phase 3.7).

## 5. Synchronization design (the core of the project)

Room state, held by the server in phase A and by the host peer in phase B:

```ts
interface PlaybackState {
  mediaId: string;
  paused: boolean;
  position: number;   // seconds, valid at `updatedAt`
  rate: number;       // playback rate, normally 1
  updatedAt: number;  // server clock, in ms
  version: number;    // incremented on every change, used to drop stale messages
}
```

Where a client should be right now:
`expected = paused ? position : position + (serverNow() - updatedAt) / 1000 * rate`

Rules:
1. **Clock offset.** On join, the client pings the server a few times and keeps the offset measured
   with the shortest round trip (NTP-like). `serverNow() = Date.now() + offset`.
2. **Commands go through the server.** A click on play, pause or seek sends a command. The server stamps
   it with its time and a new version, then broadcasts the new state to **everyone, sender included**.
   Clients only ever apply the shared state, so everyone follows the same timeline.
3. **Drift correction** about once per second: under 0.1 s, do nothing; between 0.1 s and 1 s, nudge
   `playbackRate` (for example 0.95 or 1.05) until caught up; above 1 s, seek.
4. **No echo loops.** Applying a remote state fires `play`, `pause` and `seeked` events on the media
   element. Those events must not be sent back as new commands.
5. **Buffering: the room waits for the slowest participant** (decision, §10).
   - **Short buffering is ignored.** Browsers buffer briefly after every play and seek (drift correction
     seeks too). A client only reports buffering once its player has been stuck for more than 0.5 s;
     otherwise the room would keep pausing itself.
   - When a participant reports buffering, the server pauses the room and remembers who is buffering.
     Once every one of them reports `canplay` again, the server resumes the room for everyone.
   - **45 s limit** (10 s until November 2026). If a participant is still buffering after 45 s, the room resumes without them. They
     stay in the room and catch up on their own (drift correction seeks them back to the right position
     once their player can play). This way one slow connection cannot freeze the room.
   - A participant who disconnects is removed from the waiting list immediately.
6. **Autoplay.** Browsers block playback with sound until the user has interacted with the page. Every
   participant must click once ("Join room") before sync can start playback for them.
7. **Everyone controls playback, and everyone follows** (decision, §10). When anyone plays, pauses or
   seeks, every participant's player does the same, and a short notice shows who did it (for example
   "Alex jumped to 12:34"). If two people seek at the same moment, the server keeps the last command it
   received. Finer-grained control (host only, delegated control) may come later.
8. **Late joiners** receive the current state as soon as they connect.

## 6. Media formats and file identity

- **Formats: the server stores only what browsers play natively.** Audio: MP3, AAC/M4A, OGG, WAV.
  Video: MP4 (H.264 + AAC), WebM (VP9/AV1 + Opus) and OGV. **MOV, AVI and MKV are converted to MP4 in
  the uploader's browser** before the upload (done early, November 2026, see the conversion bullet
  below and §11.1); the server never receives them. Other formats are rejected with a clear message.
- **Check the real file type** from its first bytes (magic number). Today the backend trusts
  `file.mimetype`, which is the `Content-Type` declared by the browser.
- **Large uploads.** Video files weigh hundreds of MB to several GB. One multipart request through Node
  would be slow and fragile. Upload directly from the browser to object storage with a presigned URL
  (multipart upload for large files). The API only records the metadata once storage confirms.
- **File identity in P2P mode** (answers "do files need the same length or metadata?").
  - **v1, very loose matching** (decision, §10): peers can sync if their files have the **same duration**
    (within 1 s, to absorb rounding differences between browsers) and the **same file type**. Nothing
    else is compared.
  - Known risk: two copies of "the same film" from different sources can have the same duration but a
    different encoding, intro length or frame offset, and then drift apart or show different scenes.
    Accepted for now.
  - Later, if that becomes a problem: a strict mode comparing a **content hash** (SHA-256), and a manual
    offset slider. Hashing a multi-GB file in the browser needs incremental hashing (for example
    `hash-wasm`) or a fast fingerprint (size + hash of the first and last few MB), because
    `crypto.subtle.digest` needs the whole file in memory.
- **More advanced formats** (MKV, AVI, MOV, HEVC/H.265, FLAC, ...), without paying for a server:
  convert in the user's own browser with `ffmpeg.wasm` (FFmpeg compiled to WebAssembly). MOV, AVI and
  MKV are done (§11.1); HEVC detection and FLAC are not.
  - *Remuxing* (changing only the container, for example MKV with H.264 inside → MP4) is fast.
  - *Transcoding* (changing the codec, for example HEVC → H.264) is slow, especially for full films, and
    runs on the user's CPU.
  - Server version: the uploader's browser converts before uploading. P2P version: each user converts
    their own copy, and matching (duration + type) compares the converted files.
  - Some codecs, such as HEVC, play natively only on some devices; check support with
    `MediaSource.isTypeSupported()` before converting.
- Browsers cannot reopen a local file from its path after a reload. The user selects the file again for
  each session (the File System Access API can remember it, but only in Chromium browsers).

## 7. Hosting and storage

Free tiers as checked in October–November 2026. Every service below is used **without a card** (§2).
Re-check them before creating the accounts.

| Service | Role | Card? | Limits that matter |
|---|---|---|---|
| [Render](https://render.com/docs/free) (free web service) | Node API + WebSocket, and the built Angular app | No | Sleeps after 15 min without traffic, about 1 min to wake up. The **local filesystem is wiped** on restart, redeploy and sleep. No persistent disk on the free plan. 750 instance hours per month per workspace: enough for **one** service running all month, which is another reason to serve API and frontend from the same service. |
| [MongoDB Atlas](https://www.mongodb.com/docs/atlas/reference/free-shared-limitations/) (free cluster) | Users, media metadata, rooms | No | 512 MB in total. Metadata only, never media files (GridFS). Paused after 30 days without any connection; resume it from the Atlas dashboard. |
| [Backblaze B2](https://www.backblaze.com/cloud-storage/pricing) (free tier) | Media files (choice explained in §7.1) | No (private bucket) | 10 GB of storage. Per day: 1 GB of downloads and 2,500 download requests. S3-compatible: private bucket, presigned URLs, Range requests. |
| GitHub Pages | Angular frontend (optional) | No | Static files only. Deep links such as `/rooms/abc` need a `404.html` fallback. The dev proxy (`proxy.conf.json`) does not exist in production, so the frontend needs an API base URL and the backend a CORS configuration. |
| Public signaling (for example Trystero over public BitTorrent trackers or Nostr relays) | P2P signaling (phase 3.6) | No account | Not run by the project. Fallback: manual copy-paste of connection codes, no server at all (§4). |
| Google public STUN (`stun:stun.l.google.com:19302`) | P2P address discovery (phase 3.6) | No account | Enough for most home connections. |
| TURN relay | Not used | — | The P2P version is completely serverless (§4). Peers behind very strict networks cannot connect; accepted limitation. |

Consequences:
- The current upload code would lose every file on Render. **Storage must move to object storage
  (Backblaze B2, see §7.1) before deploying anything that accepts uploads.**
- Simplest PoC deployment: serve the built Angular app from Express on Render (same origin). No CORS,
  no cross-site cookie problems, a single deployment. Use GitHub Pages only if separate hosting is wanted.
- Cold start: the first visitor after a quiet period waits about a minute. WebSocket messages count as
  traffic, so an active room keeps the instance awake.
- Room state kept in memory works for **a single server instance**. Several instances would need shared
  state (for example Redis). That is fine for a PoC.

### 7.1 Media storage (free, no card)

The uploaded files are already outside Git (`backend/data/uploads/` is gitignored), but they sit on the
server's own disk, which Render wipes. The app needs a storage service that the backend talks to. The
choice below is the final one, not only the PoC's (§2: no paid service ever).

**Requirements**
- Free **without a credit card** (project rule, §2), so an unexpected bill is impossible.
- Usable from the Node backend, ideally through the **S3 API** so the code is not tied to one provider.
- **Private files** with expiring signed URLs: rooms decide who may play what (§8).
- **HTTP Range requests**, so `<audio>` and `<video>` can stream and seek.
- A per-file limit large enough for video (phase 3.5).

**Options compared** (researched October 2026; free tiers change often, re-check before signing up)

| Service | Free allowance | Card needed? | Verdict |
|---|---|---|---|
| **Backblaze B2** | 10 GB stored. Per day: 1 GB of downloads, 2,500 download requests (Class B) and 2,500 Class C requests (listing and similar). Uploads are free. | No. Only a *public* bucket needs payment history or a small card payment, and this project uses a private one. | **Chosen.** S3-compatible, private buckets, presigned URLs, Range requests. The 1 GB/day download allowance is the real limit. |
| Cloudflare R2 | 10 GB stored, no egress fees, 1 million Class A (write) and 10 million Class B (read) operations per month | **Yes**, a card or PayPal to activate R2. Usage beyond the free tier is billed; there is no hard cap. | **Rejected.** Technically the best fit for video, but it needs a card, which the project rules out (§2). |
| Firebase Storage | No free usage without billing anymore | **Yes.** Since 3 February 2026, Cloud Storage for Firebase requires the pay-as-you-go Blaze plan; Spark projects get 402/403 errors. | **Rejected.** The "Spark plan, no card" claim is out of date. |
| Supabase Storage | 1 GB stored, 5 GB of egress per month, 50 MB per file (reported by third-party guides) | No | **Rejected.** Too small for video, adds a Postgres project the app does not use, and free projects pause after one week without activity. |
| Cloudinary | 25 credits per month shared by storage, bandwidth and transformations (1 credit = 1 GB stored *or* 1 GB of video delivered *or* 1,000 transformations) | No | **Not now.** The only option that converts formats (MOV → MP4), but video processing uses credits fast, it has its own API instead of S3, and its free per-file video limit is not documented. Worth revisiting if format support becomes the main problem. |
| UploadThing | 2 GB stored | No | **Rejected.** An upload service aimed at Next.js/React apps, with its own API and small default per-file limits (video 16 MB, audio 8 MB, configurable). Nothing gained over B2 for Express + Angular. |
| Internet Archive | Unlimited | No | **Rejected.** Everything uploaded is public and indexed, you must hold the rights to all of it, and it is a library rather than storage for an app. Incompatible with private rooms. |
| MongoDB GridFS (existing Atlas cluster) | Shares the cluster's 512 MB | No, already set up | **Fallback.** No new account, but tiny, and every byte goes through Node. Enough for an audio-only demo. |

**Decision: Backblaze B2, private bucket, used through the S3 API.**

Setup:
1. Create the account and choose the **EU data region** at sign-up. It cannot be changed afterwards
   (moving means creating a new account).
2. Create a **private** bucket and an application key restricted to that bucket.
3. Put the settings in `backend/.env` only: `S3_ENDPOINT` (shown on the bucket page, for example
   `https://s3.eu-central-003.backblazeb2.com`), `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`,
   `S3_SECRET_ACCESS_KEY`, with empty placeholders in `.env.example`. Same rule as the MongoDB URI:
   never in Angular, Git, a screenshot or a prompt.

How the code uses it:
- **A storage module** with three functions (`save`, `signedUrl`, `remove`) and two implementations:
  local disk for development and tests, S3 for B2. Tests keep running offline, and the code is not tied
  to B2: another free S3-compatible service would only change environment variables.
- **Upload.** Audio (up to 25 MB): Node keeps receiving the upload with Multer and forwards it to B2
  (`@aws-sdk/lib-storage`), then saves the metadata. Video (phase 3.5): the browser uploads directly to B2
  with a presigned URL (this needs CORS rules on the bucket) and Node only records the metadata.
- **Playback.** The API checks the room token (the file must belong to that room), then returns a presigned GET URL
  (`@aws-sdk/s3-request-presigner`) valid for at least the media's duration (presigned URLs last 7 days
  at most). The `<audio>` or `<video>` element loads it, and its Range requests go straight to B2.
- **Delete.** `DeleteObject` together with the metadata, as `unlink` does today.

Living with the free limits:
- Every viewer downloads the file separately: a 300 MB video watched by 4 people uses 1.2 GB, more than
  the daily allowance. Audio (a few MB per MP3) and short videos are fine.
- Once an allowance is used up, B2 refuses requests with a `403` error (`download_cap_exceeded` or
  `transaction_cap_exceeded` in B2's API) until the daily counter resets. The media element only reports
  a generic `error` event, so the player should show "media temporarily unavailable" instead of failing
  silently. Never add a payment method to the B2 account: without one, B2 cannot bill anything.
- When the free limits are too small, they are accepted, not bought off: keep files short, enforce
  per-room quotas, and rely on phase 3.6, where every viewer plays their own local copy and storage
  bandwidth drops to zero.

Sources: [B2 pricing](https://www.backblaze.com/cloud-storage/pricing),
[B2 regions](https://www.backblaze.com/docs/cloud-storage-data-regions),
[B2 buckets](https://www.backblaze.com/docs/cloud-storage-create-and-manage-buckets),
[B2 caps & alerts](https://help.backblaze.com/hc/en-us/articles/217931138-How-to-use-B2-data-caps-alerts),
[B2 error codes](https://www.backblaze.com/docs/cloud-storage-native-api-error-handling-and-status-codes),
[R2 pricing](https://developers.cloudflare.com/r2/pricing/),
[R2 card requirement (Cloudflare Community)](https://community.cloudflare.com/t/why-using-r2-free-tier-involves-giving-card-info/945179),
[Firebase storage changes](https://firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024),
[Supabase pricing](https://supabase.com/pricing),
[Cloudinary plans](https://cloudinary.com/documentation/billing_and_plans),
[UploadThing file routes](https://docs.uploadthing.com/file-routes),
[Render: free tier without a card](https://render.com/articles/platforms-with-a-real-free-tier-for-developers-in-2026),
[MongoDB Atlas sign-up](https://www.mongodb.com/cloud/atlas/register),
[Metered TURN](https://www.metered.ca/stun-turn).

### 7.2 Deployment pipeline (continuous deployment)

The whole app (Angular + Express API) runs as **one free Render web service**, connected to the public
GitHub repo. MongoDB Atlas stays where it is. No service needs a card (§2).

**Branches.** `main` keeps the course TPs as they are. The project lives on **`sharing-platform`**: it is
the deployed branch, the one CI must keep green, and the one personal branches (`gilles`, `reese`, ...)
are merged into through pull requests.

**Code changes needed before the first deploy** (roadmap step 1, §9; done)
- `backend/src/app.js`: when `frontend/dist/sharing-platform/browser/index.html` exists, serve that folder with
  `express.static`, and answer every other `GET` outside `/api` with `index.html` so the Angular router
  handles `/tracks`, `/login`, etc. Placed after the API routes, before the error handler.
- `backend/src/server.js`: refuse to start when `JWT_SECRET` is missing, like it already does for
  `MONGODB_URI` (reason below).

**CI workflow** (roadmap step 2): `.github/workflows/ci.yml`, not created yet.

```yaml
name: CI
on: [push, pull_request]
jobs:
  backend:
    runs-on: ubuntu-latest
    defaults: { run: { working-directory: backend } }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm, cache-dependency-path: backend/package-lock.json }
      - run: npm ci
      - run: npm test
  frontend:
    runs-on: ubuntu-latest
    defaults: { run: { working-directory: frontend } }
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22, cache: npm, cache-dependency-path: frontend/package-lock.json }
      - run: npm ci
      - run: npm test
      - run: npm run build
```

```text
push / PR ──► GitHub Actions (CI: backend tests, frontend tests, build)
                    │ checks green on sharing-platform
                    ▼
              Render: builds Angular, starts Express ──► MongoDB Atlas (free cluster)
              https://<service>.onrender.com
```

**How it works**
1. Anyone pushes to any branch or opens a pull request → CI runs all tests (GitHub Actions is free for
   public repos).
2. A merge (or push) to `sharing-platform` → Render waits until CI is green, then redeploys automatically.
3. Commits that only touch documentation do not redeploy (build filters below).
4. The database needs no redeploy: Mongoose creates collections and indexes when the server starts.
   Data migrations, if ever needed, would be a separate script.

Express serves the Angular build, so the frontend and the API share one URL: no CORS configuration, and
Angular's relative `/api/...` calls work as in development.

**Step 1 setup: MongoDB Atlas** (roadmap step 1, §9)
- **Network Access:** Render's free plan has no fixed IP. Add the outbound IPs shown in the Render
  service (Connect → Outbound), or `0.0.0.0/0` with a strong database password.
- Use a separate database name for production (`sharing-platform-prod` in the URI) so
  development data stays apart.

**Step 1 setup: Render service (dashboard, not Blueprint)**

Create the service from the dashboard: **New → Web Service → connect GitHub → `conrad-gilles/M1-Web`**.
Blueprints (`render.yaml`) were reported to ask for a card even for free services; the dashboard flow
does not.

| Setting | Value |
|---|---|
| Branch | `sharing-platform` |
| Region | Frankfurt |
| Root Directory | *(empty)* |
| Runtime | Node |
| Build Command | `cd frontend && npm ci && npm run build && cd ../backend && npm ci --omit=dev` |
| Start Command | `cd backend && node src/server.js` (not `npm start`, which needs a `.env` file) |
| Instance Type | **Free** |

Environment variables (Render dashboard only, never in Git):

| Key | Value |
|---|---|
| `MONGODB_URI` | The Atlas URI with the production database name |
| `JWT_SECRET` | A long random string: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `NODE_VERSION` | `22` |
| `TRUST_PROXY` | `1`, so rate limits per IP see the visitor's address behind Render's proxy |
| `S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | The B2 settings (§7.1), all five or none: with only some of them the server refuses to start |

The server refuses to start without `JWT_SECRET`: the fallback secret in `app.js` is visible in the
public repo, so anyone could forge tokens with it.

**Step 2 setup: Render auto-deploy** (roadmap step 2, §9)

In the service's **Settings**:
- **Health Check Path:** `/api/health`
- **Auto-Deploy:** *Off*. Render's GitHub app never received the pushes of this repository (it belongs
  to the teammate's account), so the CI deploys instead: the `deploy` job of
  `.github/workflows/ci.yml` runs after the `backend`, `frontend` and `e2e` jobs pass, only on a push to
  `sharing-platform`, and calls the service's **Deploy Hook** (Settings → Deploy Hook), stored in the
  GitHub secret `RENDER_DEPLOY_HOOK`. Without the secret the job is skipped with a warning.

**Step 2 setup: GitHub branch protection**

**Settings → Branches → add a rule for `sharing-platform`:** require a pull request and require the `backend` and
`frontend` checks to pass. Nobody (human or AI assistant) can then push untested code to production.

**Team workflow**
1. Work on a branch (`gilles`, the teammate's branch, ...) and push it: CI runs.
2. Open a pull request to `sharing-platform`. Merge once CI is green.
3. Render deploys `sharing-platform` a few minutes later. Follow it in the service's **Events** and **Logs** tabs.
4. Something broke? Render → **Events** → *Rollback* to the previous deploy, then fix on a branch.

**Known limitations of the current deployment**
- **B2 daily download allowance:** the free plan caps downloads per day; past it, playback fails with
  a `403` that the player explains. Uploaded files themselves survive restarts since they live in B2.
- **Cold start:** after 15 minutes without traffic, the first request waits about a minute.
- **Atlas pause takes the app down:** after 30 days without any connection, Atlas pauses the free
  cluster. `server.js` refuses to start without the database, so Render keeps restarting the service and
  the app is unreachable. Fix: resume the cluster in the Atlas dashboard; Render then starts normally.

Sources: [Render Blueprint reference](https://render.com/docs/blueprint-spec),
[Render build filters](https://render.com/docs/build-filters),
[Render community: Blueprint asking for a card](https://community.render.com/t/blueprint-asking-for-credit-card-even-for-free-services/15257).

## 8. Security and privacy

- **Access rule (no account needed):** knowing the room code is what grants access. A browser may stream a
  file only with a room token for the room that contains it, checked on the server. This replaces the
  current `ownerId` filtering.
- **Room codes are short, so they must be hard to guess by brute force:** limit join attempts per IP
  address, let rooms expire after inactivity, and let the host change the code if it leaks. Anyone with
  the code can join; that is the intended trade-off of "no account needed".
- **Optional accounts** (details in `Documentation/API_CONTRACT.md`, « Comptes » and « Bibliothèque
  perso »): passwords hashed with bcrypt (12 rounds), never logged nor returned; session in an
  `HttpOnly`, `SameSite=Lax` cookie (`Secure` over HTTPS) holding a `typ: "user"` JWT, separate from the
  room token; state-changing JSON routes refuse other content types and multipart uploads refuse
  `Sec-Fetch-Site: cross-site` (CSRF); the same 401 for an unknown username and a wrong password, with a
  decoy bcrypt compare so timing reveals nothing; failed logins limited per IP and per username; the
  current password is required to change it or delete the account; another account's library item
  answers 404; the ✓ badge in rooms comes from the verified cookie, never from the request body.
- **Media URLs:** short-lived and scoped to a single file. If the URL expires during playback, the next
  Range request fails and playback stops once the buffer is empty. The lifetime must cover the media
  duration plus a margin, or the client must refresh the URL.
  **Known limitation, accepted for now:** for a long film the URL stays valid for hours, and anyone it is
  forwarded to can stream the file outside the room until it expires, using up the shared B2 daily
  download allowance (§7.1).
- **Logs:** the current HTTP logger writes `req.originalUrl`, query string included. Tokens placed in URLs
  would land in the logs. Redact query strings before introducing signed URLs.
- **WebSocket authentication:** verify the room token during the handshake, and check on every room
  event that it belongs to that room, not only on join. `JWT_SECRET` stays: it signs the room tokens.
- **CORS:** `cors()` currently accepts every origin. Restrict it to the deployed frontend.
- **Quotas:** a per-room storage limit, upload rate limiting per IP address, and rooms (with their files)
  deleted after inactivity. B2's free 10 GB and 1 GB of downloads per day are shared by all rooms.
- **Copyright:** not addressed for now; the project is too small (decision, §10). For later: letting users
  upload films or music and share them with others is distribution, which would need terms of use and a
  takedown process. The P2P mode where everyone uses their own copy avoids hosting content at all.

## 9. Roadmap

Three steps, in this order: set up the free services, automate deployment, then write the project's
code. Each step and phase ends with something that can be demonstrated.

### Step 1: free services and first deploy (no card anywhere, §2)

Mostly account setup, plus the **two small backend changes** listed in §7.2 (serve the Angular build,
require `JWT_SECRET`). They are the only code written in this step, because the app cannot run on Render
without them. They go through a normal pull request to `sharing-platform`.

| Service | What to do | Details |
|---|---|---|
| GitHub | Make `conrad-gilles/M1-Web` public and add the teammate as a collaborator. | No secret has ever been committed (checked November 2026). Keep `.env` out of Git. |
| MongoDB Atlas | Production database name, network access for Render. | §7.2 |
| Render | Sign up with GitHub, create the free web service from the dashboard, set the environment variables. | §7.2 |
| Backblaze B2 | Account (EU region), private bucket, application key restricted to that bucket. Keep the keys in a password manager; they go into Render in phase 3.4. | §7.1 |
| P2P services | Nothing to create: the P2P version uses public signaling and STUN without accounts, and no TURN relay. | §4, §7 |

**Done when:** the current app runs at `https://<service>.onrender.com` (register, log in, upload and play
a track), and no service has asked for a card. This requires the `app.js` and `server.js` changes listed
in §7.2 to be on `sharing-platform`.

### Step 2: continuous deployment

**Content:** the CI workflow (§7.2) on `sharing-platform`, Render auto-deploy after CI checks pass, build filters, health
check, branch protection on `sharing-platform` (§7.2).

**Done when:** a pull request merged into `sharing-platform` goes live with no manual action; a pull request with a
failing test cannot be merged and does not deploy; a documentation-only commit does not redeploy.

### Step 3: project coding

From here on, every phase ships through the step 2 pipeline: merged into `sharing-platform` means deployed.

| Phase | Content | Done when |
|---|---|---|
| 3.1 Groundwork | Generalize `Track` into `Media` (`kind: audio \| video`). Storage module with a local-disk implementation (§7.1). Short-lived media URLs. `<audio src>` loads the URL directly instead of a Blob. Redact URLs in logs. | The Network tab shows `206 Partial Content`, playback starts before the download finishes, seeking works, tests are updated and green. |
| 3.2 Rooms | `Room` model (code, host token, participants with display names, media list, expiry). Create a room, join with the code, leave. Room tokens. Media belongs to the room. Remove the account system (register, login, profile, demo account). | Someone without an account joins with the code and streams the room's media; a wrong code or a token from another room gets `404`. |
| 3.3 Synced playback | Socket.IO on the Express server, room state, clock offset, commands, drift correction, buffering rules, "who did what" notices. | Two browsers stay within 0.5 s through play, pause and seek; a seek by either one moves both; a late joiner starts at the right position. |
| 3.4 Cloud storage | S3 implementation of the storage module for B2, presigned download URLs, `S3_*` variables added on Render. | Files survive a Render restart; reaching B2's daily limit shows a clear message. |
| 3.5 Video | Video types and size limits, direct browser upload to B2 with presigned URLs (multipart for large files, bucket CORS rules), magic-byte check, `<video>` player UI. | A 300 MB MP4 uploads, streams and stays in sync for two viewers, within B2's free 1 GB a day. |
| 3.6 P2P sync (serverless) | WebRTC DataChannels with serverless signaling (public infrastructure such as Trystero, manual copy-paste fallback), public STUN, no TURN. Local file picker, same room codes, file matching on duration and type (§6), sync reusing the phase 3.3 protocol. The room ends when the host leaves (§4). | Two peers with matching local files stay in sync with no server run by the project, no upload and no account. |
| 3.7 Future | More advanced formats converted in the browser with `ffmpeg.wasm` (§6), host migration when the host leaves, P2P file transfer (WebTorrent-style), finer-grained playback control. | — |

Until phase 3.4, uploads live on Render's local disk and are lost on every restart. That is acceptable
for demos of phases 3.1 to 3.3; if it becomes annoying, do phase 3.4 earlier.

## 10. Decisions and open questions

**Decided (November 2026)**

| Question | Decision |
|---|---|
| Who controls playback? | **Everyone** in the room. Finer-grained control may come later (§5 rule 7). |
| Buffering | The **room waits for the slowest participant**, at most 45 s, then continues without them; buffering under 0.5 s is ignored (§5 rule 5). After a stall a player only reports ready with 8 s buffered ahead (doubling up to 30 s when stalls are close together, at most 40 s of waiting). November 2026: the limit was 10 s and players resumed with a fraction of a second buffered; on a slow live (P2P) share this gave constant play/stop and excluded the viewer, who then kept jumping to unloaded positions. |
| Paid services | **Never**, not even later (§2). |
| P2P host leaves | The room ends; accepted for the first P2P version (§4). |
| Forwarded playback URLs | Accepted for now (§8). |
| Sync tolerance | **0.5 s** between participants. |
| P2P file matching | **Very loose at first:** same duration and same file type only (§6). |
| Interface language | **French and English** (November 2026): the browser's language on the first visit (English unless it is French), then the user's FR / EN choice, remembered. Runtime translation in the frontend; the backend keeps French messages, translated on display. |
| Live P2P sharing | **WebRTC data channel + service worker, no TURN** (November 2026): free (STUN and the existing Socket.IO), original quality, real buffering and seeking. Accepted limits: strict networks cannot connect (clear message), the sharer keeps the page open and uploads once per viewer. |
| Player controls | **Media Chrome, controlled** (November 2026): looks like a modern player (YouTube-like layout) with every control asked for (±10 s, play/pause, seek bar, volume, full screen), and only displays state and emits requests, so the room stays the single source of truth and the full-screen chat stays in our frame. Rejected: Video.js and Plyr (they take over the element; awkward with the WebRTC stream and self-marked play/pause), Vidstack (its own playback state would have to be bridged to the room). |
| P2P on a slow upload | **Per-viewer quality choice: Original (the file) or Adaptive** (November 2026). Adaptive streams what the sharer's own player plays (`captureStream` + WebRTC media), so the resolution adapts and nothing buffers, while the room stays the single source of truth (everyone's play, pause and seek still drive the sharer's player). Rejected: re-encoding the file in the browser (ffmpeg.wasm far too slow for real time, WebCodecs too complex and fragile). |
| Media per room | **No maximum** (November 2026; it used to be 20), for uploads and local entries alike. The free storage is the only limit: a full storage gives a clear `507`, and a folder upload warns beforehand that it uses the shared free storage. |
| Local folder matching | **Same folder name, then same file path and same duration** (within 1 s). Files the room does not have yet are added; files with a different duration are reported, not synced. |
| Local file matching (server version) | **Same duration only, within 1 s** (November 2026): name, size and format may differ. Local files are a separate option next to uploads, played by the same room player and synced over the same Socket.IO protocol. |
| Accounts | **Optional** (decided 1 December 2026; until then: none). Rooms are still created and joined with a code and a display name, without an account (§4). An account (username + password, no email, so a forgotten password cannot be recovered) adds a personal media library (2 GB per account; for local files, the name, path inside the folder, size and duration, since browsers never give a file's full path) and an optional profile (display name, initial on a coloured circle). Reason: let regular users keep their media between rooms without uploading them again. |
| Seeking | **When one person seeks, everyone follows**, with a notice showing who did it (§5 rule 7). |
| P2P architecture | **Completely serverless** in the future: no server run by the project (§4). |
| Formats | Browser-native formats on the server; **MOV, AVI and MKV converted to MP4 in the uploader's browser** with `ffmpeg.wasm`, not on the server, to stay on Render's free tier (§6). |
| Size limits | **No per-file limit, only warnings** (decided November 2026): from 1 GB (B2's free daily download allowance), and above 200 MB for a MOV/AVI/MKV converted on the user's device. The real limit is the free storage: when it is full the upload fails with a clear `507`, and when the daily download allowance is used up the player says so (B2 answers `403`). |
| Self-hosting | **None for now.** Users do not host anything; everything the project hosts runs on free services (§2). |
| Free limit reached (B2, Atlas, Render) | **Do nothing, or show an error message.** Never pay (§2). |
| Copyright | **Nothing for now**, the project is too small (§8). |
| Demo account (`demo@example.com`) | **Removed** with the account system in phase 3.2. |
| Interface design | **Redesign from a Claude Design handoff** (December 2026), with the same stack: Angular, plain CSS with tokens in `styles.css`, Media Chrome; no UI framework or new npm dependency. Light header, Inter / Space Grotesk / JetBrains Mono (Google Fonts), inline SVG icons instead of emoji, one button hierarchy (`.btn-primary`, `-secondary`, `-outline`, `-ghost`, `.danger`, `.btn-icon`), drop zones over the real file inputs. |
| Room media list | **Replaced by the file tree** (December 2026): play, download (server or direct P2P) and delete now sit on each file of "Files per participant", next to the add panel; the paginated list duplicated it. Everyone can still delete any media (the backend has no other rule). |
| Accent colour | **Random pick from a fixed list of six** (green by default, blue, violet, pink, orange, cyan), each defined for both themes, remembered in `localStorage`. A truly random colour often fails text contrast. |

| Account pages after the redesign | **The redesign's screens, on the `comptes` server side** (December 2026, merge of `sharing-platform` into `sharing-platform-gilles`). `/account` (sign in / create, one page with two tabs, password confirmation and the server's rules), `/library` (« Ma médiathèque » : cloud and local files in two lists, each paged, with rename) and `/profile` (display name, avatar colour, password, account deletion, restyled with the redesign's tokens). They replace `/connexion`, `/inscription`, `/bibliotheque` and `/profil`. The header uses the redesign's account menu; the room's add panel keeps the « Mon compte » tab (it replaces « Ma bibliothèque »). Avatar colours map onto the six participant colours (`--avatar-1…6`). |
| Library additions for that design | `GET /api/library?source=upload` (or `local`) (one list per section) and `PATCH /api/library/:id` (rename). Media added from a library are stored under the participant who adds them (`addedBy`), so they appear in « Files per participant ». The mock-up's per-device states (« access needed », « other device », « Find the file… ») are **not built**: they need `FileSystemFileHandle` storage, left for later. |
| Tests in containers | **A separate, heavier suite runs in Docker** (December 2026): real MongoDB, the app built like production with local-disk storage (never B2 or Atlas), API tests (HTTP and WebSocket) and Playwright browser tests, with real media files of many formats made by FFmpeg in a container into `TestFiles` (next to the repo, or `TESTFILES_DIR`). One list, `docker/media/manifest.mjs`, says how each file is made and what the app must do with it. `node docker/run-tests.mjs`; the CI job `containers` runs it but does not gate deployment, and `pre-push` does not (too long). Reason: the existing suites use a mocked database and one tiny clip, so they could not catch format, codec, persistence or real-network problems. |

**Still open (for later)**
- Maximum room size. It drives the P2P topology: a full mesh (everyone connected to everyone) is fine
  for small groups only.
- When to add finer-grained playback control, and stricter file matching (content hash) if loose
  matching causes problems.
- Copyright position, if the platform ever grows.

## 11. Testing strategy

- **Backend:** extend the `node --test` suites: room access rules (right code vs wrong code, token from another room), media URL
  expiry, WebSocket events with a real Socket.IO client against `createApp()`.
- **Sync logic:** put the expected-position and drift-correction math in pure functions with an
  injectable clock, so it can be unit tested without browsers.
- **Manual:** two browsers in the same room, DevTools network throttling on one of them. Test seek,
  pause while buffering, late join, reconnection after a network drop.
- **P2P:** test across two different networks (home Wi-Fi + mobile hotspot) to find out whether TURN
  is needed.

## 11.1 Implementation status (branch `reese`, November 2026)

Phases 3.1, 3.2 and 3.3 are implemented, together with the two backend changes of step 1 (§7.2) and
the CI workflow of step 2. **Phase 3.4 is implemented (November 2026, branch `sharing-platform-gilles`):**
the B2 bucket (`sharing-platform-media`, EU region) exists and the app uses it whenever the `S3_*`
variables are set; the round trip was checked against the real bucket. The five `S3_*` variables are
set on Render since 30 November 2026; checked in production: upload, presigned URL (200, Range 206),
CORS for the Render origin, download, and the file removed from the bucket when the room is deleted.
Phases 3.5 to 3.7 are partly done (video types, in-browser conversion,
see below). **Optional accounts are implemented (December 2026, branch `comptes`, steps 1 to 6 below):**
sign-up and login, profile, password change and account deletion, accounts shown in rooms (✓), and the
personal library (server and interface).

| Item | Where |
|---|---|
| Serve the Angular build, require `JWT_SECRET` | `backend/src/app.js`, `backend/src/server.js` |
| CI workflow | `.github/workflows/ci.yml` |
| 3.1 `Media` model, storage module (local disk), signed streaming URLs, redacted logs | `backend/src/models/Media.js`, `backend/src/storage/`, `backend/src/routes/mediaRoutes.js`, `backend/src/middleware/httpLogger.js` |
| 3.2 Rooms, room tokens, host token, expiry, accounts removed | `backend/src/models/Room.js`, `backend/src/routes/roomRoutes.js`, `backend/src/services/roomService.js`, `backend/src/middleware/roomAuth.js` |
| Optional accounts, step 1 (branch `comptes`, December 2026): `User` model (collection `accounts`, username unique without case, bcrypt 12 rounds, `tokenVersion`), `/api/auth` register / login / logout / me, session in an `HttpOnly` `SameSite=Lax` cookie (`Secure` over HTTPS) holding a `typ: "user"` JWT, JSON-only POSTs against CSRF, same 401 for unknown username and wrong password (decoy bcrypt compare, so timing does not reveal usernames), failed logins limited per IP and per username, registrations per IP | `backend/src/models/User.js`, `backend/src/routes/authRoutes.js`, `backend/src/services/authService.js`, `backend/src/middleware/userAuth.js`, `backend/test/auth*.test.js` |
| Optional accounts, step 2: `AuthService` (signal of the logged-in user, session checked at start-up), one `AuthPageComponent` for `/connexion` and `/inscription` (same rules as the server checked before sending, password confirmation, no-recovery warning, `?retour=` kept but only for paths of this site, against open redirects), header with « Se connecter » or avatar + name + « Se déconnecter » (icons on phones, header may wrap to two lines). The room interceptors ignore `/api/auth/*`: a guest's 401 there no longer kicks them out of their room. Help text and errors are outside the field labels and linked with `aria-describedby` | `frontend/src/app/shared/services/auth.service.ts`, `components/auth-page/`, `components/app/`, `shared/interceptors/`, `e2e/tests/comptes.spec.js` |
| Optional accounts, step 3: « Mon compte » (`/profil`, behind `authGuard`, which waits for the session check so a direct link is not bounced to the login page): `PATCH /api/auth/me` (display name, avatar colour; everything validated before anything is saved; the username never changes), `POST /api/auth/password` (current password required, `tokenVersion + 1` closes every other session, this one gets a new cookie), `DELETE /api/auth/me` (current password + a checkbox). A wrong current password is a `403` and counts as a failed login. `AvatarComponent` shared by the header and the profile page | `backend/src/routes/authRoutes.js`, `backend/test/account.test.js`, `components/profile-page/`, `components/avatar/`, `shared/guards/auth.guard.ts`, `e2e/tests/profil.spec.js` |
| Optional accounts, step 4: accounts in rooms. Creating or joining a room reads the session cookie (`optionalUser`): the participant stores `userId`, and everyone sees only `account: true` (a ✓ badge) in the room, `GET /rooms/current` and `room:participants`; the account id is never shown, and `account`/`userId` sent in the body are ignored. An invalid or stale cookie still lets the person in, as a guest. The home page pre-fills both name fields with the profile's display name (a typed name is kept). Names stay free | `backend/src/models/Room.js`, `backend/src/routes/roomRoutes.js`, `backend/src/sync/presence.js`, `backend/test/roomAccounts.test.js`, `components/room-page/`, `components/home-page/` |
| Optional accounts, step 5: personal library, server side. `LibraryItem` (collection `library`): uploaded files (stored by the storage module) or local files (name or path inside the chosen folder, size, last modified, duration). `/api/library` list (search, used space), upload (2 GB per account, checked from `Content-Length` before Multer writes, then exactly; cross-site `Sec-Fetch-Site` refused), local declaration, delete, add to a room (the room's `Media` gets `libraryItemId` and points to the **same** file; the id is never shown to the room). Deletion rules: deleting a room (host or expiry) or the room's copy keeps the library file; deleting the item removes its file and its copies in every room; deleting the account removes its whole library | `backend/src/models/LibraryItem.js`, `backend/src/routes/libraryRoutes.js`, `backend/src/services/libraryService.js`, `backend/src/services/roomService.js`, `backend/test/library.test.js` |
| Optional accounts, step 6: personal library, interface. Page « Ma bibliothèque » (`/bibliotheque`, behind `authGuard`): used space, search, upload (MOV/AVI/MKV converted in the browser as in a room), local file kept with its name, size, last modified and duration (probed in the browser), delete with confirmation. In a room, a fourth tab « Ma bibliothèque » (logged-in only) adds an item in one click, and the upload tab gets « Garder aussi dans ma bibliothèque » (upload to the library, then add to the room). The « room closed » interceptor ignores a 401 « Connexion requise » (expired account session), so it no longer kicks the user out of the room | `components/library-page/`, `components/library-picker/`, `components/media-library/`, `shared/services/library.service.ts`, `shared/interceptors/room-closed.interceptor.ts`, `e2e/tests/bibliotheque.spec.js` |
| 3.3 Socket.IO, room state, buffering rules | `backend/src/realtime.js`, `backend/src/sync/` |
| 3.3 Clock offset, drift correction, synced player, notices | `frontend/src/app/shared/sync/`, `shared/services/sync.service.ts`, `components/sync-player/` |
| HTTP contract, WebSocket protocol | `Documentation/API_CONTRACT.md`, `Documentation/SYNC_PROTOCOL.md` |
| 3.4 B2 storage: S3 module (multipart upload from the temp file, presigned GET URLs capped at 7 days, delete of every version so hidden files stop counting), chosen when the five `S3_*` variables are set; `npm run check:storage` (real round trip) and `npm run setup:cors` (read-only CORS for the app's origins) | `backend/src/storage/s3Storage.js`, `backend/src/storage/index.js`, `backend/scripts/` |
| 3.5 (part) Video types: MP4, WebM, OGV accepted, `kind: "video"`, `<video>` player with full screen | `backend/src/config.js`, `components/media-library/`, `components/sync-player/` |
| 3.7 (early) MOV/AVI/MKV converted to MP4 in the browser (`ffmpeg.wasm`, loaded only when needed) | `frontend/src/app/shared/video/`, `shared/services/video-converter.service.ts`, `frontend/angular.json` (assets) |
| Local files synced without upload (a server-assisted step towards 3.6): `POST /api/media/local` stores only title, duration and type (`source: "local"`); the room player asks each participant for their own copy, accepted when its duration matches within 1 s, then plays it from a `blob:` URL with the usual sync | `backend/src/routes/mediaRoutes.js`, `backend/src/models/Media.js`, `components/local-media/`, `components/sync-player/`, `shared/local-media/`, `shared/services/local-files.service.ts`, `e2e/tests/local.spec.js` |
| Live P2P sharing (server-assisted, a step towards 3.6/3.7): `POST /api/media/p2p` records who shares; WebRTC data channel between browsers, signaling relayed by Socket.IO (`p2p:signal`), Google STUN, no TURN; the viewer's `<video>` loads `/p2p-stream/…`, served by a service worker that turns Range requests into byte requests to the sharer (4 MB at most, 64 KB chunks tagged with the request number, 256 KB backpressure). The bytes are streamed to the player as they arrive, the newest request is served first, requests the player abandons are cancelled, and the connection only counts as dead after 30 s without a byte (November 2026 fix: on a slow upload the viewer used to wait for a whole 4 MB block and gave up after 60 s, "no supported format" in Firefox). Same player and sync. Verified Chromium↔Chromium, Firefox→Chromium, Firefox↔Firefox, 50 MB 1080p file with its index at the end, upload throttled to 60 KB/s and 1.5 MB/s | `frontend/src/app/shared/p2p/`, `frontend/public/p2p-sw.js`, `components/p2p-share/`, `backend/src/realtime.js`, `e2e/tests/p2p.spec.js` |
| P2P folder sharing: `POST /api/media/p2p-folder` (same body and checks as `local-folder`) declares every audio/video file of a folder as a live share owned by the caller, with its `folder`; the sharer's page keeps the files and serves them. Sharing the same folder again (after a reload, from the tab or from the player) re-shares the caller's existing items (same path and duration) instead of duplicating them; the player re-shares the whole folder, not only the file being played | `backend/src/routes/mediaRoutes.js`, `components/p2p-share/`, `components/sync-player/`, `shared/local-media/local-folder.ts`, `e2e/tests/p2p.spec.js` |
| P2P with the sharer's room open in several tabs (December 2026 fix): every tab of a participant receives `p2p:signal`, and a tab without the file used to answer first, so the viewer failed ("no longer shared" or a 15 s timeout). The offer now names the media; only the tab sharing it answers, the others reply `not-shared`, which the viewer ignores if an answer arrives within 3 s. Both qualities | `shared/p2p/p2p.service.ts`, `shared/p2p/p2p-live.ts`, `e2e/tests/p2p.spec.js`, `Documentation/SYNC_PROTOCOL.md` |
| P2P adaptive quality: each viewer picks Original or Adaptive above the player (remembered; suggested when the measured speed is below the video's bitrate). Adaptive: the sharer's player is captured (`captureStream`, Firefox `mozCaptureStream` with its sound replayed locally) and sent over a WebRTC audio/video connection (up to 8 Mbit/s, adapting below); signaling tagged `live` on `p2p:signal`. The viewer's player only plays or pauses (no seek or drift correction), shows the room position, and reports ready as soon as connected (auto-start). Same controls as Original. Verified Chromium↔Chromium and Firefox↔Firefox | `frontend/src/app/shared/p2p/p2p-live.ts`, `shared/p2p/p2p.service.ts`, `components/sync-player/`, `e2e/tests/p2p.spec.js` |
| Folders and downloads: sync a local folder (same name; same path and duration per file), upload a whole folder (one file at a time, `folder` kept), download an uploaded media under its original name (`GET /media/:id/download`, B2 attachment). No media limit per room. Upload file names are now read as UTF-8 (accents were garbled) | `backend/src/routes/mediaRoutes.js`, `components/local-media/`, `components/media-library/`, `components/sync-player/`, `shared/local-media/local-folder.ts`, `e2e/tests/dossiers.spec.js`, `e2e/fixtures/dossiers/` |
| Direct (P2P) download of another participant's file: their live shares and the local files they added or picked this session. The page opens `/p2p-download/…` in a hidden frame; the service worker fetches the whole file range by range over the data channel (`range` with `low: true`) and streams it to the browser as an attachment (nothing in memory). The sharer serves playback requests first, downloads after. ⬇ button in the media list for other connected participants' files. No server, no B2. Verified Chromium and Firefox (50 MB, byte-identical) | `frontend/public/p2p-sw.js`, `shared/p2p/`, `components/media-library/`, `e2e/tests/p2p.spec.js`, `Documentation/SYNC_PROTOCOL.md` |
| Pictures and GIFs in the chat: 🖼 button or paste into the message field, the typed text is the caption. Photos are shrunk in the browser (1280 px, WebP), a GIF is sent as is (2 MB max). New Socket.IO event `chat:image` (binary); the server checks the type from the bytes (PNG, JPEG, WebP, GIF; never SVG), keeps at most 10 MB of images per room in memory (older ones expire, the message stays), same anti-spam as text; Socket.IO messages up to 3 MB. Nothing goes to B2 or MongoDB (free tiers) | `backend/src/sync/chat.js`, `backend/src/realtime.js`, `shared/chat/prepare-image.ts`, `components/chat/`, `e2e/tests/chat.spec.js`, `Documentation/SYNC_PROTOCOL.md` |
| Picking a file or folder starts the action at once (upload, upload of a folder, local file, live share, live folder): no more Upload / Add to the room / Share button; the optional title is filled in before. Warnings (large file, conversion) still show while it runs | `components/media-library/`, `components/local-media/`, `components/p2p-share/` |
| Files by participant (tree), third box of the player row (player half, chat and tree a quarter each): one branch per participant (me first, then online, then gone), their folders and sub-folders (from the file path), their files tagged uploaded / local / live; search (ignores case and accents), expand / collapse all; a click plays the file for the room; a live share whose owner left is greyed out. Backend: every media now records who added it (`addedBy`), and `GET /api/media/all` returns the whole list (the media list is paginated, 20 max). Reloads on `media:changed` | `shared/media-tree/`, `components/media-tree/`, `components/room-page/`, `backend/src/routes/mediaRoutes.js`, `backend/src/models/Media.js`, `e2e/tests/arborescence.spec.js` |
| Room bar in the app header: inside a room, the room code, actions and participants replace the site name and slogan in the header (`HeaderSlotService`: the room page hands its bar template to the header, and takes it back when leaving; without a header, the page shows it itself) | `shared/layout/header-slot.service.ts`, `components/app/`, `components/room-page/`, `e2e/tests/disposition.spec.js` |
| Player controls from **Media Chrome 4.19.5** (MIT, `media-chrome`), used *controlled* (no `<media-controller>`): the components only show the room's state (`mediacurrenttime`, `mediaduration`, `mediapaused`, `mediavolume`, `mediaisfullscreen` attributes) and emit requests (`mediaplayrequest`, `mediaseekrequest`…) that the player turns into room commands; they never touch the `<video>`, so sync, P2P (both qualities) and the full-screen chat are unchanged. Seek bar, play/pause, −10/+10 s, mute + volume, time, full screen, over the bottom of the picture; a dragged seek bar only sends its last position. Fixed 16:9 frame (half the screen width on a computer, full width on a phone, capped by the window height), any video fits inside; full screen fills the screen. Labels follow FR/EN. Registered once in `main.ts` | `shared/player/media-chrome.ts`, `src/main.ts`, `components/sync-player/`, `e2e/tests/disposition.spec.js`, `e2e/tests/controles.spec.js` |
| One set of player controls, ours, also in full screen (the browser's native controls were removed on 30 November 2026: two sets of play/pause buttons confused users, and the native full screen button showed the video alone, without the chat). Click on the picture to play/pause, double-click for full screen, keyboard anywhere on the room page except while typing (space or K play/pause, ←/→ ±5 s, J/L ±10 s, ↑/↓ local volume ±5 %, M mute, F full screen); media keys still drive the room (the player marks its own actions, so they are never sent back). In full screen the controls sit over the bottom of the video and hide after 3 s without mouse movement while playing. Verified in Chromium and Firefox | `components/sync-player/`, `e2e/tests/controles.spec.js`, `Documentation/SYNC_PROTOCOL.md` |
| Autoplay on load: choosing a media sends `load` with `autoplay: true`; the room waits for every connected participant to have loaded it (same mechanism as buffering: `waitingFor`, `buffer:end`, 45 s at most each), then starts for everyone at 0 s. A local media stays paused (everyone must first pick their copy) | `backend/src/sync/roomSync.js`, `backend/src/realtime.js`, `components/room-page/`, `components/sync-player/` |
| Room chat over Socket.IO (`chat:send` / `chat:message` / `chat:history`): author from the token, 500 characters, 5 messages per 5 s, last 200 kept in memory per room. In full screen, the chat sits on the right of the video and can be read and written without leaving full screen (same messages, kept by `SyncService`); hidden with the "Chat" button, messages from others pop up over the video for 6 s instead (a video-only full screen, still possible from the browser's menu, shows them as a subtitle cue). Also fixed: a code change missed while the socket connects or reconnects is now picked up (the room is re-read on every connection) | `backend/src/sync/chat.js`, `backend/src/realtime.js`, `components/chat/`, `components/sync-player/`, `components/room-page/`, `e2e/tests/chat.spec.js` |
| Dark mode: colours as CSS variables with a light and a dark set (`data-theme` on `<html>`), 🌙/☀️ toggle in the header, system preference on the first visit, choice remembered; the Material snackbar follows | `frontend/src/styles.css`, `shared/theme/`, `components/app/`, `e2e/tests/theme.spec.js` |
| French / English interface: `I18nService` (signal-based, `t('key')` in templates), dictionaries with a compile-time check that every French key has an English text, translation of the backend's French messages, FR / EN switch in the header | `frontend/src/app/shared/i18n/`, `components/app/`, `e2e/tests/langue.spec.js` |
| Room layout (UI only): on a computer (≥ 1000 px) the first screen shows the room bar (code, actions, participants), then the player and the chat side by side at the same height; "Add a media" and the media list are below, side by side (the page scrolls). The video frame takes the video's aspect ratio (no black bars, the browser's control bar is as wide as the picture), at most half the window height. (A first version fitted everything in one screen with no page scroll; filling in forms in small scrolling panels was awkward, so the page scrolls again.) The three ways to add a media (upload, local file, live P2P) are tabs instead of stacked cards. The home hero is gone (the header already names the site). Phones and tablets stack the panels and scroll the page; the header stays on one line | `components/room-page/`, `components/media-library/`, `components/home-page/`, `components/app/`, `frontend/src/styles.css`, `e2e/tests/disposition.spec.js` |
| End-to-end video tests and their clips | `e2e/tests/video.spec.js`, `e2e/fixtures/` |

Choices made while implementing, to review:

- **Media URLs last 6 hours** (`MEDIA_URL_TTL_SECONDS`): the server does not know a media's duration.
- **Room size: 10 participants, 20 media per room.** This settles the "maximum room size" open
  question for now (§10).
- **A closed tab does not leave the room.** When a room is full, participants who joined more than
  2 minutes ago and are not connected to the WebSocket give up their place.
- **Rate limits per IP address:** 10 wrong codes per 10 minutes, 10 rooms created per hour. Behind
  Render's proxy, set `TRUST_PROXY=1` so the client address is used.
- **CORS is closed by default** (same origin). `CORS_ORIGIN` opens it for a frontend hosted elsewhere.
- **One session per browser (`localStorage`):** every tab of a browser is the same participant, and
  the host keeps their rights after closing the tab. Leaving the room in one tab leaves it in all of
  them. To test alone with several participants, use a private window or another browser.
- **One set of player controls, ours** (30 November 2026). The browser's native controls were shown
  for a while, next to our buttons: two different play/pause buttons, and their full screen button
  showed the video alone, without our controls or the chat. Our controls send commands, the player
  only applies the shared state (§5 rule 4). Media keys still work: the player marks its own
  play/pause/seek calls, any other change counts as the user's.
- **Choosing a media starts it for everyone** (30 November 2026; it used to load paused at 0 s and
  someone had to press play). The room first waits for everyone connected to load it, 45 s at most
  each, with the buffering mechanism. A local media still loads paused.
- **During a buffering wait:** pause cancels the automatic resume, play resumes at once, seek keeps
  waiting (§5 rule 5 did not say).
- **Video is accepted, with no per-file size limit** (§10): warning from 1 GB, `507` when storage is
  full (`backend/src/storage/errors.js`), and the player explains a `403` as the daily free download
  allowance. Still missing from phase 3.5: direct upload to B2 with presigned URLs (today every upload
  goes through Node: Multer writes it to Render's small disk, then it is sent to B2 and deleted, so a
  very large file can still fill that disk during the upload), and the magic-byte check.
- **In-browser conversion (MOV/AVI/MKV):**
  - Tracks that browsers already play (H.264 video, AAC or MP3 audio) are copied into an MP4 in about a
    second. Anything else is re-encoded to H.264/AAC (`ultrafast` preset), which is slower, especially
    on phones. Only the first video and audio tracks are kept (MKV subtitles are dropped).
  - The ~32 MB converter is served from our own site (`/ffmpeg/`) and downloaded only when someone
    uploads one of these formats; other users never load it. The single-threaded build is used so no
    COOP/COEP headers are needed.
  - Above 200 MB, a warning explains that the conversion may be very slow or run out of memory, but the
    upload is not blocked (§10).
  - The converted file is uploaded as `name.mp4`, so the library shows `.mp4` as the original name.
- **Existing data:** tracks and users created before these phases stay in their old MongoDB
  collections and are no longer read. Accounts live in a new `accounts` collection.
- **Accounts (December 2026):**
  - No email, so no address check and no password recovery: the sign-up page says so.
  - Usernames are unique without case and can never change; display names are free (a guest may
    use an account's name; the ✓ badge tells them apart).
  - The ✓ badge is decided when entering the room: logging out later does not remove it, and logging
    in or out never makes anyone leave a room.
  - A new password closes every other session (`tokenVersion`); this browser gets a new cookie.
  - Library: 2 GB of uploaded files per account (`LIBRARY_QUOTA_MB`); local files keep their name or
    path inside the chosen folder, size, last modified and duration, because browsers never expose a
    file's full path, so the file is picked again when it is played. Adding an item to a room points
    to the same file; closing or expiring the room keeps it; deleting the item removes it from every
    room; deleting the account removes the whole library.

- **Interface redesign (December 2026, Claude Design handoff):** new tokens (type, spacing, radii,
  accent and avatar colours) in `frontend/src/styles.css`; light header with logo, FR/EN segmented
  control, accent and theme buttons; room bar with avatar chips and a "more" menu (`<details>`) for
  the host's actions; room grid: player | chat (380 px), then add panel | file tree (half each); dark
  empty player with three steps; chat bubbles; drop zones; home page with an intro and one card for
  both forms. Icons: `shared/icons/icon.ts` (hand-drawn SVG paths). The room's media list is gone: its
  actions moved to the tree (`media-tree.ts`), unchanged (same HTTP calls and P2P download).
- **Optional accounts merged into the redesign (December 2026).** The `comptes` server side and
  services (`AuthService`, `LibraryService`, `authGuard`, account rules) drive the redesign's screens:
  `components/account-page/` (`/account`), `components/library-page/` (`/library`),
  `components/profile-page/` (`/profile`, restyled), `components/account-tab/` (room « Mon compte »
  tab) and the header's account menu (`components/app/`). The mock-up `shared/account/` and the
  earlier `auth-page`, `avatar` and `library-picker` components are removed. Backend additions:
  `?source=` on `GET /api/library`, `PATCH /api/library/:id`, `addedBy` on media added from a library.
  Still to build: per-device local-file states (remember a `FileSystemFileHandle` from
  `showOpenFilePicker` in IndexedDB, `queryPermission` / `requestPermission` from a click; elsewhere,
  "Find the file…" opens a file input and checks the stored name, size and duration).

- **Container test suite (December 2026).** `docker/` (compose file, Dockerfiles for the app, the API
  tests, the browser tests and the media generator, `run-tests.mjs`), `backend/test-containers/` (API:
  formats byte for byte, rooms, WebSocket sync and chat, accounts and library, security, production
  rate limits and quota on a second "strict" app, load, persistence across an app restart) and
  `e2e/containers/` (formats through the UI, MKV/MOV/AVI conversion, local and P2P with several formats,
  folders, chat images, user journeys, axe accessibility, responsive 320-2560 px, Firefox and WebKit smoke;
  `playwright.containers.config.js` also runs all of `e2e/tests/` against this app). Bugs it found and
  that are fixed: `crypto.randomUUID` missing on non-secure origins (blank room page over plain HTTP on a
  LAN address, now `shared/ids/random-id.ts`), out-of-range `Range` giving 500 (now 416), malformed
  percent-encoding in a URL giving 500 (now 400 « Adresse invalide »), JSON body over 1 MB giving 500
  (now 413), and the `X-Powered-By: Express` header. Findings fixed afterwards: Theora `.ogv` has no picture in
  Chromium (nor Chrome, Edge, Safari), so an OGV is now converted to MP4 in the browser like MKV/MOV/AVI
  (`CONVERTIBLE_EXTENSIONS`; local files and P2P are not converted); P2P over plain HTTP now fails at once
  with « le partage direct demande une connexion sécurisée (HTTPS ou localhost) » (`P2pError` code
  `insecure`) instead of after 15 s with « réseau trop strict ? »; `bcryptjs` calculations are queued two
  at a time (`MAX_CONCURRENT_HASHES` in `authService.js`), so 12 simultaneous logins no longer delay
  `/api/health` by about 2 s; choosing a folder with nothing to upload in « Envoyer » now says so
  (« Ce dossier ne contient aucun fichier audio ou vidéo » or the list of refused files) instead of
  « 0 fichier(s) »; and, found by the new tests, pressing Play after a media had ended did nothing (the room
  « played » past the end and the player stayed stopped): Play (button, Space, K) now seeks to 0 first when the
  room is at the end (`requestPlay` in `sync-player.ts`); and, seen on the walkthrough screenshots, the player title read
  « Lecture :titre » (Angular drops a whitespace-only text node between elements: now `&ngsp;`) and a player in
  error kept the whole room waiting for it, up to 45 s, beside the error message (now `releaseRoom`: it
  tells the room « buffer:end » and stops holding it). The first run of the `containers` CI job failed although every test passed: the browser container ran
  out of memory (`ENOMEM`, 5 GB and more in one Playwright process, with MongoDB's default cache taking
  half of an 8 GB machine, and traces recording the media). Fixed by running the browser tests in five
  batches (`E2E_GROUPS` in `docker/run-tests.mjs`), traces off, MongoDB cache 256 MB; it also exposed a
  race in the API test helper `connected()` (it now waits for the whole initial burst). The run takes
  about ten minutes and was reproduced green from a clean checkout with `CI=true`. Also covered by `e2e/containers/features.spec.js` (room full at 10, chat input rules and
  the 5-messages-per-5-seconds limit, J/L/M shortcuts and the seek bar, end of a media, library search
  and paging) and `limits-ui.spec.js` (the 429 messages in the page, on the strict app). `walkthrough.spec.js` drives five
  user journeys by hand and saves numbered screenshots per step (and every few seconds during playback and
  conversions) in `e2e/test-results-containers/walkthrough/`, for reading the app's real state step by step.

## 12. Documentation to add as the project grows

- `API_CONTRACT.md`: the new endpoints (rooms, media URLs) and the WebSocket events with their payloads.
- `SYNC_PROTOCOL.md`: room state, messages, tolerances, conflict and buffering rules.
- A decision log: one short entry per choice (Socket.IO vs `ws`, Backblaze B2 as the storage, same origin
  vs GitHub Pages, strict vs loose matching) with the reason.
- Keep the deployment pipeline (§7.2) up to date: new environment variables (the `S3_*` storage
  settings), B2 bucket and application key setup, bucket CORS rules.
- The list of supported formats, for users.
- Known limitations: cold start, storage quota, browser support.

## 13. Existing projects worth studying

- **Syncplay**: synchronizes local files played in mpv or VLC through a small server, and flags when
  participants' files differ. The closest existing tool to phase 3.6.
- **Watch2Gether**, **Teleparty**: server-synchronized watch parties.
- **Trystero** (serverless WebRTC signaling over public infrastructure), **PeerJS**
  (https://peerjs.com/), the official WebRTC samples, and **ffmpeg.wasm** for in-browser conversion.
