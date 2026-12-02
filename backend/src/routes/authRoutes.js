import { Router } from "express";
import { AUTH_LIMITS, BCRYPT_ROUNDS, MAX_NAME_LENGTH } from "../config.js";
import { createRateLimiter } from "../middleware/rateLimit.js";
import { requireJson, requireUser } from "../middleware/userAuth.js";
import { AVATAR_COLORS, User } from "../models/User.js";
import { deleteUserLibrary } from "../services/libraryService.js";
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
const WRONG_PASSWORD = "Mot de passe actuel incorrect";
const TOO_MANY_ATTEMPTS = "Trop de tentatives de connexion, réessayez dans quelques minutes";

/** Une erreur E11000 de MongoDB signale un pseudo déjà pris (deux inscriptions simultanées). */
const isDuplicateKey = (error) => error?.code === 11000;

/**
 * Comptes facultatifs : inscription, connexion, déconnexion, compte connecté,
 * profil, changement de mot de passe et suppression du compte.
 * La session est un cookie httpOnly (voir authService.sessionCookieOptions).
 * Les mots de passe ne sont jamais écrits dans les logs ni renvoyés.
 */
export function authRoutes({ limits = {}, bcryptRounds = BCRYPT_ROUNDS, storage } = {}) {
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
        return res.status(429).json({ message: TOO_MANY_ATTEMPTS });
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

  /**
   * Vérifie le mot de passe actuel avant une action sensible (nouveau mot de
   * passe, suppression du compte). Une session volée ne suffit donc pas, et
   * les échecs comptent comme des connexions ratées (mêmes limites).
   * Renvoie le compte avec son empreinte, ou null après avoir répondu.
   */
  async function confirmPassword(req, res, password) {
    const usernameLower = req.user.usernameLower;
    if (failedByIp.isBlocked(req.ip) || failedByName.isBlocked(usernameLower)) {
      console.warn(`[auth] Vérification du mot de passe bloquée (trop d'échecs) : ${usernameLower}`);
      res.status(429).json({ message: TOO_MANY_ATTEMPTS });
      return null;
    }
    const user = await User.findOne({ _id: req.user.id }).select("+passwordHash");
    if (typeof password !== "string" || !user || !(await checkPassword(password, user.passwordHash))) {
      failedByIp.hit(req.ip);
      failedByName.hit(usernameLower);
      console.warn(`[auth] Mot de passe actuel refusé pour « ${usernameLower} »`);
      res.status(403).json({ message: WRONG_PASSWORD });
      return null;
    }
    return user;
  }

  /**
   * Profil : nom affiché (vide = le pseudo) et couleur de l'avatar. Seuls ces
   * deux champs peuvent changer ; le pseudo, lui, est définitif.
   */
  router.patch("/me", requireJson, requireUser, async (req, res, next) => {
    try {
      const { displayName, avatarColor } = req.body ?? {};
      if (displayName === undefined && avatarColor === undefined) {
        return res.status(400).json({ message: "Rien à modifier" });
      }
      // Tout est vérifié avant de modifier quoi que ce soit : pas de demi-changement.
      if (displayName !== undefined && (typeof displayName !== "string" || displayName.trim().length > MAX_NAME_LENGTH)) {
        return res.status(400).json({ message: `Nom affiché invalide (${MAX_NAME_LENGTH} caractères maximum)` });
      }
      if (avatarColor !== undefined && !AVATAR_COLORS.includes(avatarColor)) {
        return res.status(400).json({ message: "Couleur d'avatar inconnue" });
      }
      if (displayName !== undefined) req.user.displayName = displayName.trim();
      if (avatarColor !== undefined) req.user.avatarColor = avatarColor;
      await req.user.save();
      console.log(`[auth] Profil modifié : ${req.user.username}`);
      res.json({ user: req.user.toPublic() });
    } catch (error) {
      console.error("[auth] Erreur pendant la modification du profil", error);
      next(error);
    }
  });

  /**
   * Nouveau mot de passe, avec l'actuel en confirmation. Toutes les autres
   * sessions sont fermées (tokenVersion + 1) ; celle-ci reçoit un nouveau cookie.
   */
  router.post("/password", requireJson, requireUser, async (req, res, next) => {
    try {
      const { current, next: wanted } = req.body ?? {};
      if (!isValidPassword(wanted)) return res.status(400).json({ message: INVALID_PASSWORD });
      const user = await confirmPassword(req, res, current);
      if (!user) return;

      user.passwordHash = await hashPassword(wanted, bcryptRounds);
      user.tokenVersion = (user.tokenVersion ?? 0) + 1;
      await user.save();
      console.log(`[auth] Mot de passe changé, autres sessions fermées : ${user.username}`);
      setSessionCookie(req, res, user);
      res.json({ user: user.toPublic() });
    } catch (error) {
      console.error("[auth] Erreur pendant le changement de mot de passe", error);
      next(error);
    }
  });

  /** Supprime le compte, avec le mot de passe en confirmation (définitif). */
  router.delete("/me", requireJson, requireUser, async (req, res, next) => {
    try {
      const user = await confirmPassword(req, res, req.body?.password);
      if (!user) return;

      // La bibliothèque part avec le compte : ses fichiers et leurs copies dans les salons.
      const removed = storage ? await deleteUserLibrary(user.id, storage) : 0;
      await User.deleteOne({ _id: user.id });
      console.log(`[auth] Compte supprimé : ${user.username} (${user.id}), ${removed} élément(s) de bibliothèque`);
      clearSessionCookie(req, res);
      res.status(204).end();
    } catch (error) {
      console.error("[auth] Erreur pendant la suppression du compte", error);
      next(error);
    }
  });

  return router;
}
