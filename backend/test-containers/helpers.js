import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { io as connectSocket } from 'socket.io-client';
import { MEDIA, REAL_FILES } from '../../docker/media/manifest.mjs';

/*
 * Aides des tests d'intégration en conteneurs. Ils parlent à l'application
 * réelle par le réseau (HTTP et WebSocket), avec une vraie base MongoDB et de
 * vrais fichiers lus dans TESTFILES_DIR : aucun double, aucune base simulée.
 */

export const APP_URL = process.env.APP_URL ?? 'http://localhost:3300';
export const STRICT_APP_URL = process.env.STRICT_APP_URL ?? 'http://localhost:3301';
export const FILES_DIR = process.env.TESTFILES_DIR ?? '/testfiles';
export const PASSWORD = 'mot-de-passe-solide';

let counter = 0;
/** Pseudo unique (20 caractères au plus), pour des tests qui partagent une base. */
export const unique = (base) => `${base.slice(0, 8)}${Date.now().toString(36).slice(-6)}${(counter += 1)}`.slice(0, 20);

// --- Fichiers ---------------------------------------------------------------------

export { MEDIA, REAL_FILES };
export const group = (...names) => MEDIA.filter((entry) => names.includes(entry.group));
export const named = (file) => {
  const entry = MEDIA.find((item) => item.file === file);
  if (!entry) throw new Error(`Fichier de test inconnu : ${file}`);
  return entry;
};

/** Contenu d'un fichier de test ; message clair si les fichiers n'ont pas été fabriqués. */
export function bytesOf(entry) {
  const full = path.join(FILES_DIR, entry.file);
  if (!fs.existsSync(full)) {
    throw new Error(`Fichier de test absent : ${full}. Lancez « node docker/run-tests.mjs files ».`);
  }
  return fs.readFileSync(full);
}

export const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

/** Corps multipart pour un fichier, avec le type MIME que le navigateur enverrait. */
export function formFor(entry, fields = {}, bytes = bytesOf(entry)) {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) if (value !== undefined) form.append(name, value);
  form.append('file', new Blob([bytes], { type: entry.mime }), path.basename(entry.file));
  return form;
}

// --- HTTP -------------------------------------------------------------------------

/** Cookie de session (« sp_session=… ») d'une réponse, ou null. */
export function sessionCookie(response) {
  const header = response.headers.getSetCookie().find((cookie) => cookie.startsWith('sp_session='));
  return header ? header.split(';')[0] : null;
}

export function client(base = APP_URL) {
  const json = (method, url, { token, cookie, body, headers } = {}) =>
    fetch(base + url, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(cookie ? { cookie } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

  const api = {
    base,
    json,

    async createRoom(name = 'Alex', cookie) {
      const response = await json('POST', '/api/rooms', { body: { name }, cookie });
      if (response.status !== 201) throw new Error(`Création du salon : ${response.status} ${await response.text()}`);
      return response.json();
    },

    async joinRoom(code, name = 'Sam', cookie) {
      const response = await json('POST', `/api/rooms/${code}/join`, { body: { name }, cookie });
      if (response.status !== 200) throw new Error(`Entrée dans le salon : ${response.status} ${await response.text()}`);
      return response.json();
    },

    /** Crée un compte ; renvoie `{ cookie, user, username }`. */
    async register(username = unique('user'), password = PASSWORD) {
      const response = await json('POST', '/api/auth/register', { body: { username, password } });
      if (response.status !== 201) throw new Error(`Inscription : ${response.status} ${await response.text()}`);
      return { cookie: sessionCookie(response), ...(await response.json()), username, password };
    },

    async login(username, password = PASSWORD) {
      const response = await json('POST', '/api/auth/login', { body: { username, password } });
      return { response, cookie: sessionCookie(response) };
    },

    /** Envoi dans un salon (POST /api/media). */
    uploadMedia: (token, entry, fields = {}, bytes) =>
      fetch(`${base}/api/media`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: formFor(entry, { title: path.basename(entry.file).replace(/\.[^.]+$/, ''), ...fields }, bytes),
      }),

    /** Envoi dans la bibliothèque perso (POST /api/library). */
    uploadLibrary: (cookie, entry, fields = {}, bytes, headers = {}) =>
      fetch(`${base}/api/library`, {
        method: 'POST',
        headers: { cookie, ...headers },
        body: formFor(entry, fields, bytes),
      }),

    /** Octets servis pour un média du salon (lecture par l'URL signée). */
    async stream(token, mediaId, range) {
      const { url } = await (await json('GET', `/api/media/${mediaId}/url`, { token })).json();
      return fetch(base + url, { headers: range ? { range } : {} });
    },

    async mediaList(token) {
      return (await (await json('GET', '/api/media/all', { token })).json());
    },

    /** Connexion Socket.IO d'un participant ; voir `listen`. */
    socket: (token) => listen(base, token),
  };
  return api;
}

// --- WebSocket --------------------------------------------------------------------

/**
 * Un participant connecté en temps réel. Tous les événements reçus sont gardés
 * dans `log` : `waitFor` retrouve un événement même arrivé avant l'appel,
 * ce qui évite les courses entre « j'envoie » et « j'écoute ».
 */
export function listen(base, token, { timeout = 10_000 } = {}) {
  const socket = connectSocket(base, { auth: { token }, transports: ['websocket'], reconnection: false, forceNew: true });
  const log = [];
  const waiters = [];
  socket.onAny((name, ...args) => {
    log.push({ name, args, at: Date.now() });
    for (const waiter of [...waiters]) waiter.check();
  });

  const peer = {
    socket,
    log,
    /** Premier événement `name` (après le dernier `forget`) qui satisfait `predicate`. */
    waitFor(name, predicate = () => true, limit = timeout) {
      return new Promise((resolve, reject) => {
        const find = () => log.find((entry) => entry.name === name && predicate(...entry.args));
        const timer = setTimeout(() => {
          waiters.splice(waiters.indexOf(waiter), 1);
          reject(new Error(`Événement « ${name} » attendu (reçus : ${log.map((e) => e.name).join(', ') || 'aucun'})`));
        }, limit);
        const waiter = {
          check() {
            const found = find();
            if (!found) return;
            clearTimeout(timer);
            waiters.splice(waiters.indexOf(waiter), 1);
            resolve(found.args[0]);
          },
        };
        waiters.push(waiter);
        waiter.check();
      });
    },
    /** Oublie ce qui a été reçu jusqu'ici. */
    forget: () => log.splice(0, log.length),
    count: (name) => log.filter((entry) => entry.name === name).length,
    /** Envoie un événement et attend l'accusé de réception du serveur. */
    emit: (name, ...args) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Pas d'accusé pour « ${name} »`)), timeout);
        socket.emit(name, ...args, (answer) => {
          clearTimeout(timer);
          resolve(answer);
        });
      }),
    command: (command) => peer.emit('playback:command', command),
    close: () => socket.close(),
    /** Résolu à la connexion, rejeté avec le message du serveur si elle est refusée. */
    ready: new Promise((resolve, reject) => {
      socket.once('connect', () => resolve(peer));
      socket.once('connect_error', (error) => reject(error));
    }),
  };
  return peer;
}

/**
 * Ouvre une connexion et attend qu'elle soit prête, avec TOUT l'état initial du salon : le serveur envoie
 * à la suite « room:state », « room:participants » puis « chat:history » (dans cet ordre, sur la même
 * connexion). Attendre le dernier garantit que les trois sont arrivés : sans cela, un test qui vide
 * ensuite le journal (`forget()`) retrouvait les deux derniers « fuités » sur une machine plus lente.
 */
export async function connected(base, token) {
  const peer = listen(base, token);
  await peer.ready;
  await peer.waitFor('room:state');
  await peer.waitFor('chat:history');
  return peer;
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Mesure d'un temps en millisecondes. */
export async function timed(work) {
  const start = performance.now();
  const value = await work();
  return { value, ms: performance.now() - start };
}

export const percentile = (values, p) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)];
};
