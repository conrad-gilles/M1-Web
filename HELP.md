# Help — Running the Sharing Platform project

This file summarizes everything needed to start the project again (backend +
frontend) after a restart, closed terminals, etc. It is not required by the
assignment: it is just a personal memo.

## Prerequisites (already in place)

- Node.js **v22.22.3 or newer** (checked: v22.23.2 installed via
  `winget upgrade OpenJS.NodeJS.22`). Check with:

  ```bash
  node -v
  ```

  If the version is too old, `ng serve`/`ng build` refuse to start.

- `backend/.env` is already created and filled in with the MongoDB Atlas URI
  and a randomly generated `JWT_SECRET`. **Never commit this file** (check
  with `git status` that it does not appear).

- **Do not use PowerShell** as the terminal for this project (course
  instruction): use Git Bash.

## 1. Start the backend

In a first terminal:

```bash
cd backend
npm install       # only if node_modules was deleted
npm start
```

The backend listens on `http://localhost:3000`. Check that it responds:

```bash
curl http://localhost:3000/api/health
# should respond {"status":"ok"}
```

On startup, the terminal should display (the app's log messages are in
French):

```text
[startup] Connecté à MongoDB Atlas
[startup] La base est prête à recevoir des données
[storage] Stockage local prêt : .../backend/data/uploads
Sharing Platform API: http://localhost:3000/api/health
```

If a MongoDB connection error is displayed instead: check `backend/.env`
(URI, password, IP allowed in Atlas → Network Access).

The backend now refuses to start without `JWT_SECRET` in `backend/.env`: it
signs the room tokens and the media URLs.

### If MongoDB Atlas is unreachable: local database

Errors such as `tlsv1 alert internal error` or *IP that isn't whitelisted*
mean Atlas refuses your connection (IP not in Network Access, paused cluster,
network blocking port 27017). To keep working, start the backend with a local
MongoDB instead:

```bash
cd backend
npm run start:memory
```

The first run downloads the MongoDB binary once. Data is kept in
`backend/data/mongo-dev/` between runs (ignored by Git). It does not touch
Atlas; use `npm start` again once Atlas is reachable.

## 2. Start the frontend

In a **second** terminal (leave the first one running):

```bash
cd frontend
npm install       # only if node_modules was deleted
npm start
```

Then open `http://localhost:4200` in the browser.

### If `npm install` fails with a `Cannot read properties of null (reading 'edgesOut')` error

This is a known npm bug with dependency resolution (peer deps). Fix:

```bash
rm -rf node_modules package-lock.json
npm install --legacy-peer-deps
```

## 3. Open a room

No account is needed: on the home page, enter a display name and
create a room, then share its 6-character code (or the room link). Others join
with the code and a display name. The session belongs to the whole browser:
several tabs on the room are the same participant, and the host keeps their
rights after closing and reopening the tab. To test alone with several
participants, use a private window or another browser.

An account is optional (« Se connecter » in the header): username and password,
no email. It adds a personal library (« Ma bibliothèque ») and a profile
(« Mon compte »).

**After pulling changes, restart the backend** (`Ctrl + C`, then `npm start`):
`ng serve` reloads the frontend by itself, the backend does not. A new API
route answers « Ressource inconnue » until the backend is restarted.

## 4. Stop the servers

In each terminal, `Ctrl + C`.

## Quick summary (once everything is configured)

```bash
# Terminal 1
cd backend && npm start

# Terminal 2
cd frontend && npm start

# Browser
http://localhost:4200
```

## Quick troubleshooting

| Symptom | Likely cause | Solution |
|---|---|---|
| `ng serve`/`ng build` refuses to start, Node version error | Node too old | `winget upgrade OpenJS.NodeJS.22` (or reinstall Node ≥ 22.22.3) then open a new terminal |
| `Cannot read properties of null (reading 'edgesOut')` during `npm install` | npm/Arborist bug with peer deps | `rm -rf node_modules package-lock.json && npm install --legacy-peer-deps` |
| Backend: `Échec de connexion à MongoDB` (MongoDB connection failed) | Wrong URI/password, or IP not allowed | Check `backend/.env`, check Atlas → Network Access → IP Access List |
| Blank page or CORS/404 errors on `/api/...` | Backend not started, or `proxy.conf.json` misconfigured | Check that the backend is running on port 3000 and that `frontend/proxy.conf.json` points to `http://localhost:3000` |
| Sent back to the home page with "Ce salon a été fermé ou a expiré" | The room was closed by its host, expired after 24 h without activity, or the room token expired | Create a new room or join again with the code |
| Upload rejected with an error message | Unsupported format (audio: MP3, WAV, OGG, M4A; video: MP4, WebM, OGV, plus MOV/AVI/MKV converted in the browser), or storage full (`507`) | Check the file you are using, try the ones in `frontend/fichiers-audio-de-test/` and `e2e/fixtures/`; if storage is full, delete media |
