import mongoose from "mongoose";

/*
 * Élément de la bibliothèque perso d'un compte. Il survit aux salons : on
 * l'ajoute à un salon sans renvoyer le fichier (le média du salon pointe vers
 * le même fichier, voir Media.libraryItemId).
 * - upload : fichier envoyé, gardé par le module de stockage (storageKey) ;
 * - local : rien n'est envoyé. Le navigateur ne donne jamais le chemin
 *   complet d'un fichier : on garde son nom (ou son chemin dans le dossier
 *   choisi), sa taille, sa date de modification et sa durée, pour reconnaître
 *   la copie que l'utilisateur choisira de nouveau.
 */
const schema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    source: { type: String, enum: ["upload", "local"], required: true },
    kind: { type: String, required: true, enum: ["audio", "video"] },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    // Nom du fichier, ou son chemin dans le dossier choisi (« Saison 1/ep01.mkv »).
    originalName: { type: String, default: "", maxlength: 500 },
    folder: { type: String, default: null, trim: true, maxlength: 200 },
    storageKey: {
      type: String,
      select: false,
      required() {
        return this.source === "upload";
      },
    },
    mimeType: { type: String, default: "", maxlength: 100 },
    size: { type: Number, required: true, min: 0 },
    duration: {
      type: Number,
      min: 0,
      required() {
        return this.source === "local";
      },
    },
    // Date de modification du fichier local (millisecondes), pour le reconnaître.
    lastModified: { type: Number, default: null, min: 0 },
  },
  { timestamps: true },
);

// Liste d'un compte, la plus récente d'abord.
schema.index({ userId: 1, createdAt: -1 });

/** Données renvoyées à son propriétaire (jamais la clé de stockage). */
schema.methods.toPublic = function () {
  return {
    id: this.id,
    source: this.source,
    kind: this.kind,
    title: this.title,
    originalName: this.originalName,
    folder: this.folder ?? null,
    mimeType: this.mimeType,
    size: this.size,
    duration: this.duration ?? null,
    lastModified: this.lastModified ?? null,
    createdAt: this.createdAt,
  };
};

export const LibraryItem = mongoose.model("LibraryItem", schema, "library");
