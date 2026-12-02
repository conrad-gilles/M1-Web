import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import {
  BCRYPT_ROUNDS,
  PASSWORD_MAX_BYTES,
  PASSWORD_MIN_LENGTH,
  SECRET,
  SESSION_COOKIE,
  SESSION_TTL_SECONDS,
  USERNAME_PATTERN,
} from "../config.js";

export const INVALID_USERNAME = "Pseudo invalide (3 à 20 caractères : lettres, chiffres, _ ou -)";
export const INVALID_PASSWORD = `Mot de passe invalide (${PASSWORD_MIN_LENGTH} caractères au moins, ${PASSWORD_MAX_BYTES} octets au plus)`;

/** Pseudo valide, sans espaces autour ; null s'il ne respecte pas le format. */
export function cleanUsername(value) {
  if (typeof value !== "string") return null;
  const username = value.trim();
  return USERNAME_PATTERN.test(username) ? username : null;
}

/** Vrai si le mot de passe a la bonne longueur (il n'est jamais modifié ni tronqué). */
export function isValidPassword(value) {
  return (
    typeof value === "string" &&
    [...value].length >= PASSWORD_MIN_LENGTH &&
    Buffer.byteLength(value, "utf8") <= PASSWORD_MAX_BYTES
  );
}

/**
 * bcryptjs calcule dans le processus principal : il rend la main toutes les
 * 100 ms environ, mais N calculs simultanés se partagent le processeur, et
 * chaque tour de boucle d'événements attend les N tranches. Avec 12 connexions
 * à la fois, une requête sans rapport (même /api/health) attendait plus de 2 s.
 * On ne laisse donc tourner que quelques calculs à la fois ; les autres
 * attendent leur tour dans une file (de simples promesses, sans coût).
 */
export const MAX_CONCURRENT_HASHES = 2;
let running = 0;
const waiting = [];

async function inQueue(work) {
  // Une place libre : on la prend. Sinon on attend qu'un calcul termine et nous la passe
  // (la place reste occupée pendant le passage : personne ne peut s'y glisser entre-temps).
  if (running < MAX_CONCURRENT_HASHES) running += 1;
  else await new Promise((resolve) => waiting.push(resolve));
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

export function hashPassword(password, rounds = BCRYPT_ROUNDS) {
  return inQueue(() => bcrypt.hash(password, rounds));
}

export function checkPassword(password, hash) {
  return inQueue(() => bcrypt.compare(password, hash));
}

/**
 * Empreinte d'un mot de passe que personne n'a : une connexion avec un pseudo
 * inconnu la compare quand même, pour prendre autant de temps qu'avec un
 * pseudo existant. Sinon, la durée de la réponse dirait quels pseudos existent.
 * Une empreinte par coût : le leurre doit coûter autant que les vraies empreintes.
 */
const decoyHashes = new Map();
export async function compareWithDecoy(password, rounds = BCRYPT_ROUNDS) {
  if (!decoyHashes.has(rounds)) {
    decoyHashes.set(rounds, await hashPassword("aucun-compte-n-a-ce-mot-de-passe", rounds));
  }
  await checkPassword(password, decoyHashes.get(rounds));
  return false;
}

/** Jeton de session d'un compte. `typ` empêche de le confondre avec un jeton de salon. */
export function signUserToken(user) {
  return jwt.sign({ typ: "user", uid: user.id, ver: user.tokenVersion ?? 0 }, SECRET, {
    expiresIn: SESSION_TTL_SECONDS,
  });
}

/** `{ uid, ver }` d'un jeton de compte valide, ou null. */
export function readUserToken(token) {
  try {
    const payload = jwt.verify(String(token), SECRET);
    if (payload.typ !== "user" || typeof payload.uid !== "string" || !Number.isInteger(payload.ver)) return null;
    return { uid: payload.uid, ver: payload.ver };
  } catch {
    return null; // expiré, falsifié ou illisible
  }
}

/** Valeur d'un cookie dans l'en-tête Cookie, ou null. */
export function readCookie(header, name) {
  if (typeof header !== "string") return null;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * Options du cookie de session :
 * - httpOnly : le JavaScript de la page ne peut pas le lire (une faille XSS
 *   ne peut pas voler la session) ;
 * - SameSite=Lax : il n'est pas envoyé avec une requête POST venue d'un autre
 *   site (protection contre le CSRF) ;
 * - Secure en HTTPS (Render, derrière son proxy avec TRUST_PROXY) : jamais
 *   envoyé en clair.
 */
export function sessionCookieOptions(req) {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: req.secure,
    path: "/",
    maxAge: SESSION_TTL_SECONDS * 1000,
  };
}

export function setSessionCookie(req, res, user) {
  res.cookie(SESSION_COOKIE, signUserToken(user), sessionCookieOptions(req));
}

export function clearSessionCookie(req, res) {
  const { maxAge, ...options } = sessionCookieOptions(req);
  res.clearCookie(SESSION_COOKIE, options);
}
