import { roomEvents } from "../events.js";
import { LibraryItem } from "../models/LibraryItem.js";
import { Media } from "../models/Media.js";

/** Octets déjà utilisés par les fichiers envoyés d'un compte (pour le quota). */
export async function usedBytes(userId) {
  const items = await LibraryItem.find({ userId, source: "upload" }).select("size").lean();
  return items.reduce((total, item) => total + (item.size || 0), 0);
}

/**
 * Supprime un élément de bibliothèque : ses médias dans les salons (le lecteur
 * se vide s'il le lisait), son fichier, puis l'élément. Le fichier d'une
 * bibliothèque n'appartient qu'à elle : c'est ici, et seulement ici, qu'il
 * est supprimé (jamais avec un salon, voir deleteRoom).
 */
export async function removeLibraryItem(item, storage) {
  const copies = await Media.find({ libraryItemId: item.id }).select("_id roomId").lean();
  await Media.deleteMany({ libraryItemId: item.id });
  for (const copy of copies) {
    roomEvents.emit("media:removed", String(copy.roomId), String(copy._id));
    roomEvents.emit("media:changed", String(copy.roomId));
  }
  if (item.storageKey) {
    try {
      await storage.remove(item.storageKey);
    } catch (error) {
      // Un fichier orphelin doit rester visible dans les logs.
      console.error(`[library] Fichier non supprimé : ${item.storageKey}`, error);
    }
  }
  await LibraryItem.deleteOne({ _id: item.id });
  console.log(`[library] Élément supprimé : ${item.id} (${copies.length} copie(s) retirée(s) des salons)`);
}

/** Supprime toute la bibliothèque d'un compte (suppression du compte). */
export async function deleteUserLibrary(userId, storage) {
  const items = await LibraryItem.find({ userId }).select("+storageKey");
  for (const item of items) await removeLibraryItem(item, storage);
  return items.length;
}
