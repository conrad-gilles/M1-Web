import { Router } from "express";
import { AUTH_LIMITS, BCRYPT_ROUNDS } from "../config.js";
import { createRateLimiter } from "../middleware/rateLimit.js";
import { requireJson, requireUser } from "../middleware/userAuth.js";
import { User } from "../models/User.js";
import {
  INVALID_PASSWORD,
  INVALID_USERNAME,
  checkPassword,
  cleanUsername,
  clearSessionCookie,
  compareWithDecoy,
  hashPassword,
  isValidPassword,
  setSessionCookie,
} from "../services/authService.js";

const WRONG_CREDENTIALS = "Pseudo ou mot de passe incorrect";
const USERNAME_TAKEN = "Ce pseudo est déjà pris";

/** Une erreur E11000 de MongoDB signale un pseudo déjà pris (deux inscriptions simultanées). */
const isDuplicateKey = (error) => error?.code === 11000;

/**
 * Comptes facultatifs : inscription, connexion, déconnexion, compte connecté.
 * La session est un cookie httpOnly (voir authService.sessionCookieOptions).
 * Les mots de passe ne sont jamais écrits dans les logs ni renvoyés.
 */
export function authRoutes({ limits = {}, bcryptRounds = BCRYPT_ROUNDS } = {}) {
  const router = Router();
  const { failedLoginsPer15Min, registrationsPerHour } = { ...AUTH_LIMITS, ...limits };

  // Connexions ratées, comptées par adresse IP et par pseudo : on ne peut pas
  // essayer des mots de passe en masse, ni sur un compte en changeant d'adresse.
  const failedByIp = createRateLimiter({ limit: failedLoginsPer15Min, windowMs: 15 * 60 * 1000 });
  const failedByName = createRateLimiter({ limit: failedLoginsPer15Min, windowMs: 15 * 60 * 1000 });
  const registrations = createRateLimiter({ limit: registrationsPerHour, windowMs: 60 * 60 * 1000 });

  /** Crée un compte et ouvre sa session. */
  router.post("/register", requireJson, async (req, res, next) => {
    try {
      if (registrations.isBlocked(req.ip)) {
        console.warn(`[auth] Inscriptions trop nombreuses depuis ${req.ip}`);
        return res.status(429).json({ message: "Trop d'inscriptions depuis cette adresse, réessayez plus tard" });
      }
      const username = cleanUsername(req.body?.username);
      if (!username) return res.status(400).json({ message: INVALID_USERNAME });
      if (!isValidPassword(req.body?.password)) return res.status(400).json({ message: INVALID_PASSWORD });

      const usernameLower = username.toLowerCase();
      if (await User.findOne({ usernameLower }).lean()) {
        return res.status(409).json({ message: USERNAME_TAKEN });
      }
      const passwordHash = await hashPassword(req.body.password, bcryptRounds);
      const user = await User.create({ username, usernameLower, passwordHash });
      registrations.hit(req.ip);

      console.log(`[auth] Compte créé : ${user.username} (${user.id})`);
      setSessionCookie(req, res, user);
      res.status(201).json({ user: user.toPublic() });
    } catch (error) {
      if (isDuplicateKey(error)) return res.status(409).json({ message: USERNAME_TAKEN });
      console.error("[auth] Erreur pendant l'inscription", error);
      next(error);
    }
  });

  /** Ouvre une session. Même réponse pour un pseudo inconnu et un mauvais mot de passe. */
  router.post("/login", requireJson, async (req, res, next) => {
    try {
      const { username, password } = req.body ?? {};
      if (typeof username !== "string" || typeof password !== "string" || !username.trim() || !password) {
        return res.status(400).json({ message: "Pseudo et mot de passe requis" });
      }
      const usernameLower = username.trim().toLowerCase();
      if (failedByIp.isBlocked(req.ip) || failedByName.isBlocked(usernameLower)) {
        console.warn(`[auth] Connexions bloquées (trop d'échecs) : ${req.ip}`);
        return res.status(429).json({ message: "Trop de tentatives de connexion, réessayez dans quelques minutes" });
      }

      const user = await User.findOne({ usernameLower }).select("+passwordHash");
      // Pseudo inconnu : on compare quand même, pour répondre dans le même temps.
      const ok = user
        ? await checkPassword(password, user.passwordHash)
        : await compareWithDecoy(password, bcryptRounds);
      if (!ok) {
        failedByIp.hit(req.ip);
        failedByName.hit(usernameLower);
        console.warn(`[auth] Connexion refusée pour « ${usernameLower} »`);
        return res.status(401).json({ message: WRONG_CREDENTIALS });
      }

      console.log(`[auth] Connexion : ${user.username}`);
      setSessionCookie(req, res, user);
      res.json({ user: user.toPublic() });
    } catch (error) {
      console.error("[auth] Erreur pendant la connexion", error);
      next(error);
    }
  });

  /** Ferme la session de ce navigateur (efface le cookie). */
  router.post("/logout", requireJson, (req, res) => {
    clearSessionCookie(req, res);
    res.status(204).end();
  });

  /** Compte connecté, ou 401. */
  router.get("/me", requireUser, (req, res) => {
    res.json({ user: req.user.toPublic() });
  });

  return router;
}
