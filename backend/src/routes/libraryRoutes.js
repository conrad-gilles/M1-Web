import { Router } from "express";
import fsPromises from "node:fs/promises";
import mongoose from "mongoose";
import { ALLOWED_MIME_TYPES, LIBRARY_QUOTA_BYTES } from "../config.js";
import { roomEvents } from "../events.js";
import { roomAuth } from "../middleware/roomAuth.js";
import { upload } from "../middleware/upload.js";
import { requireJson, requireUser, sameSiteOnly } from "../middleware/userAuth.js";
import { LibraryItem } from "../models/LibraryItem.js";
import { Media } from "../models/Media.js";
import { removeLibraryItem, usedBytes } from "../services/libraryService.js";
import { localMedia } from "./mediaRoutes.js";

const UNKNOWN_ITEM = "Élément inconnu";
const INVALID_TITLE = "Titre requis (200 caractères maximum)";
/** Marge pour l'en-tête multipart, lors du contrôle rapide de Content-Length. */
const MULTIPART_OVERHEAD = 64 * 1024;

/** « Bibliothèque pleine (2 Go par compte)… » : en Go quand c'est un nombre rond, sinon en Mo. */
export function quotaMessage(quotaBytes) {
  const mb = quotaBytes / (1024 * 1024);
  const size = mb >= 1024 && mb % 1024 === 0 ? `${mb / 1024} Go` : `${Math.round(mb)} Mo`;
  return `Bibliothèque pleine (${size} par compte) : supprimez des éléments`;
}

/** Nom de dossier nettoyé (1 à 200 caractères), ou null. */
function folderName(value) {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name && name.length <= 200 ? name : null;
}

/** Texte de recherche transformé en expression régulière sûre (caractères spéciaux échappés). */
const searchPattern = (text) => new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");

async function discardTempFile(file) {
  if (!file) return;
  try {
    await fsPromises.unlink(file.path);
  } catch (error) {
    if (error.code !== "ENOENT") console.error(`[library] Fichier temporaire non supprimé : ${file.filename}`, error);
  }
}

/**
 * Bibliothèque perso d'un compte (compte obligatoire). Chaque requête est
 * filtrée sur le compte de la session : l'élément d'un autre compte répond
 * 404, comme un élément inexistant, pour ne pas révéler qu'il existe.
 * Flux d'un envoi : multipart -> Multer (dossier temporaire, type contrôlé)
 * -> quota du compte -> module de stockage -> métadonnées dans MongoDB.
 */
export function libraryRoutes({ storage, quotaBytes = LIBRARY_QUOTA_BYTES }) {
  const router = Router();
  router.use(requireUser);

  /** Trouve un élément du compte de la session, ou répond 404. */
  async function ownItem(req, res) {
    if (!mongoose.isValidObjectId(req.params.id)) {
      res.status(404).json({ message: UNKNOWN_ITEM });
      return null;
    }
    const item = await LibraryItem.findOne({ _id: req.params.id, userId: req.user.id }).select("+storageKey");
    if (!item) {
      console.warn(`[library] Élément introuvable ou d'un autre compte : ${req.params.id}`);
      res.status(404).json({ message: UNKNOWN_ITEM });
    }
    return item;
  }

  /**
   * Une page de la bibliothèque (recherche par titre, et `source=upload|local`
   * pour une seule sorte d'élément), et l'espace utilisé.
   */
  router.get("/", async (req, res, next) => {
    try {
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 10));
      const query = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 100) : "";
      const source = ["upload", "local"].includes(req.query.source) ? req.query.source : null;
      const filter = {
        userId: req.user.id,
        ...(source ? { source } : {}),
        ...(query ? { title: searchPattern(query) } : {}),
      };

      const [items, total, used] = await Promise.all([
        LibraryItem.find(filter).sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
        LibraryItem.countDocuments(filter),
        usedBytes(req.user.id),
      ]);
      res.json({
        items: items.map((item) => item.toPublic()),
        page,
        limit,
        total,
        pages: Math.max(1, Math.ceil(total / limit)),
        usedBytes: used,
        quotaBytes,
      });
    } catch (error) {
      console.error("[library] Erreur de lecture de la bibliothèque", error);
      next(error);
    }
  });

  /**
   * Envoie un fichier dans la bibliothèque : champ `file`, champs texte
   * `title` et `folder`. Quota de 2 Go par compte (413 au-delà).
   */
  router.post(
    "/",
    sameSiteOnly,
    // Contrôle rapide avant d'écrire quoi que ce soit : un fichier trop gros
    // pour le quota ne remplit pas le disque du serveur pendant l'envoi.
    async (req, res, next) => {
      try {
        const announced = Number(req.headers["content-length"]) || 0;
        if ((await usedBytes(req.user.id)) + announced > quotaBytes + MULTIPART_OVERHEAD) {
          console.warn(`[library] Envoi refusé avant écriture : quota de ${req.user.username}`);
          return res.status(413).json({ message: quotaMessage(quotaBytes) });
        }
        next();
      } catch (error) {
        next(error);
      }
    },
    upload.single("file"),
    async (req, res, next) => {
      let stored = false;
      try {
        if (!req.file) return res.status(400).json({ message: "Fichier requis" });
        // Contrôle exact, une fois la taille réelle connue.
        if ((await usedBytes(req.user.id)) + req.file.size > quotaBytes) {
          await discardTempFile(req.file);
          console.warn(`[library] Envoi refusé : quota de ${req.user.username}`);
          return res.status(413).json({ message: quotaMessage(quotaBytes) });
        }

        const key = req.file.filename;
        await storage.save({ tempPath: req.file.path, key, mimeType: req.file.mimetype });
        stored = true;
        const item = await LibraryItem.create({
          userId: req.user.id,
          source: "upload",
          kind: ALLOWED_MIME_TYPES.get(req.file.mimetype),
          title: (typeof req.body.title === "string" && req.body.title.trim()) || req.file.originalname,
          originalName: req.file.originalname,
          folder: folderName(req.body.folder),
          storageKey: key,
          mimeType: req.file.mimetype,
          size: req.file.size,
        });
        console.log(`[library] Fichier ajouté à la bibliothèque de ${req.user.username} : ${item.id}`);
        res.status(201).json(item.toPublic());
      } catch (error) {
        console.error("[library] Erreur pendant l'envoi", error);
        // Aucun fichier orphelin ne doit rester si une étape échoue.
        await discardTempFile(req.file);
        if (stored) {
          try {
            await storage.remove(req.file.filename);
          } catch (cleanupError) {
            console.error(`[library] Fichier orphelin non supprimé : ${req.file.filename}`, cleanupError);
          }
        }
        next(error);
      }
    },
  );

  /**
   * Déclare un fichier local (rien n'est envoyé) : titre, durée, type, nom ou
   * chemin dans le dossier, taille, date de modification, dossier.
   */
  router.post("/local", requireJson, async (req, res, next) => {
    try {
      const checked = localMedia(req.body);
      if (checked.error) return res.status(400).json({ message: checked.error });
      const { lastModified } = req.body;
      const item = await LibraryItem.create({
        ...checked.value,
        userId: req.user.id,
        folder: folderName(req.body.folder),
        lastModified: Number.isFinite(lastModified) && lastModified >= 0 ? lastModified : null,
      });
      console.log(`[library] Fichier local ajouté à la bibliothèque de ${req.user.username} : ${item.id}`);
      res.status(201).json(item.toPublic());
    } catch (error) {
      console.error("[library] Erreur pendant l'ajout d'un fichier local", error);
      next(error);
    }
  });

  /**
   * Renomme un élément (titre de 1 à 200 caractères). Les copies déjà
   * ajoutées aux salons gardent leur titre.
   */
  router.patch("/:id", requireJson, async (req, res, next) => {
    try {
      const title = typeof req.body.title === "string" ? req.body.title.trim() : "";
      if (!title || title.length > 200) return res.status(400).json({ message: INVALID_TITLE });
      const item = await ownItem(req, res);
      if (!item) return;
      item.title = title;
      await item.save();
      console.log(`[library] Élément ${item.id} renommé`);
      res.json(item.toPublic());
    } catch (error) {
      console.error("[library] Erreur pendant le renommage", error);
      next(error);
    }
  });

  /** Supprime un élément, son fichier et ses copies dans les salons. */
  router.delete("/:id", requireJson, async (req, res, next) => {
    try {
      const item = await ownItem(req, res);
      if (!item) return;
      await removeLibraryItem(item, storage);
      res.status(204).end();
    } catch (error) {
      console.error("[library] Erreur de suppression", error);
      next(error);
    }
  });

  /**
   * Ajoute un élément au salon du jeton (Authorization: Bearer) sans renvoyer
   * le fichier : le média du salon pointe vers le même fichier. Déjà ajouté
   * à ce salon : le média existant est renvoyé (200).
   */
  router.post("/:id/add-to-room", requireJson, roomAuth, async (req, res, next) => {
    try {
      const item = await ownItem(req, res);
      if (!item) return;

      const existing = await Media.findOne({ roomId: req.room.id, libraryItemId: item.id });
      if (existing) return res.json(existing.toPublic());

      const media = await Media.create({
        roomId: req.room.id,
        libraryItemId: item.id,
        source: item.source,
        kind: item.kind,
        title: item.title,
        originalName: item.originalName,
        folder: item.folder,
        mimeType: item.mimeType,
        size: item.size,
        // Arborescence « Fichiers par participant » : rangé chez celui qui l'ajoute.
        ownerId: req.participant.id,
        ownerName: req.participant.name,
        ...(item.storageKey ? { storageKey: item.storageKey } : {}),
        ...(item.duration != null ? { duration: item.duration } : {}),
      });
      console.log(`[library] Élément ${item.id} ajouté au salon ${req.room.id}`);
      roomEvents.emit("media:changed", req.room.id);
      res.status(201).json(media.toPublic());
    } catch (error) {
      console.error("[library] Erreur pendant l'ajout au salon", error);
      next(error);
    }
  });

  return router;
}
