import { SESSION_COOKIE } from "../config.js";
import { User } from "../models/User.js";
import { readCookie, readUserToken } from "../services/authService.js";

/**
 * Compte de la session, d'après le cookie httpOnly : le jeton doit être
 * valide, de type « user », et porter la version actuelle du compte (une
 * version plus ancienne veut dire que les sessions ont été fermées). Null
 * sans session valide.
 */
export async function sessionUser(req) {
  const token = readCookie(req.headers.cookie, SESSION_COOKIE);
  if (!token) return null;
  const session = readUserToken(token);
  if (!session) return null;
  const user = await User.findOne({ _id: session.uid });
  if (!user || (user.tokenVersion ?? 0) !== session.ver) return null;
  return user;
}

/** Route réservée aux comptes : `req.user`, ou 401. */
export async function requireUser(req, res, next) {
  try {
    const user = await sessionUser(req);
    if (!user) return res.status(401).json({ message: "Connexion requise" });
    req.user = user;
    next();
  } catch (error) {
    console.error("[auth] Erreur pendant la vérification de la session", error);
    next(error);
  }
}

/** Route ouverte à tous : `req.user` si une session valide est présente, sinon null. */
export async function optionalUser(req, _res, next) {
  try {
    req.user = await sessionUser(req);
    next();
  } catch (error) {
    console.error("[auth] Erreur pendant la vérification de la session", error);
    next(error);
  }
}

/**
 * Les routes qui modifient quelque chose n'acceptent que du JSON. Un
 * formulaire HTML d'un autre site ne peut pas envoyer ce type de contenu :
 * c'est une seconde protection contre le CSRF, en plus de SameSite.
 */
export function requireJson(req, res, next) {
  if (req.is("application/json")) return next();
  console.warn(`[auth] Requête refusée, corps non JSON : ${req.method} ${req.path}`);
  res.status(415).json({ message: "Corps JSON requis" });
}

/**
 * Refuse une requête qu'un autre site a fait envoyer au navigateur.
 * Sec-Fetch-Site est posé par le navigateur lui-même (une page ne peut pas le
 * modifier). Sert aux envois multipart, qui ne peuvent pas exiger du JSON :
 * c'est la seconde protection contre le CSRF, en plus de SameSite.
 */
export function sameSiteOnly(req, res, next) {
  if (req.headers["sec-fetch-site"] !== "cross-site") return next();
  console.warn(`[auth] Requête d'un autre site refusée : ${req.method} ${req.path}`);
  res.status(403).json({ message: "Requête d'un autre site refusée" });
}
