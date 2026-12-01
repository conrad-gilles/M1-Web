import { Media } from '../models/media.model';
import { Participant } from '../models/participant.model';

/*
 * Arborescence des fichiers du salon : une branche par participant (ceux qui
 * sont connectés et ceux qui ont ajouté des médias), puis ses dossiers (et
 * leurs sous-dossiers, d'après le chemin du fichier), puis ses fichiers.
 * Fonction pure : l'affichage est dans components/media-tree.
 */

export interface TreeUser {
  id: string;
  name: string;
  online: boolean;
  me: boolean;
}

export interface TreeNode {
  /** Identifiant stable (déplier / replier). */
  id: string;
  type: 'user' | 'folder' | 'file' | 'others';
  label: string;
  children: TreeNode[];
  /** Branche d'un participant. */
  user?: TreeUser;
  /** Fichier. */
  media?: Media;
  /** Partage direct dont l'auteur n'est pas connecté : il ne peut pas être lu. */
  unavailable?: boolean;
}

/** Qui a ajouté le média (pour un partage direct : celui qui le partage). */
function adderOf(media: Media): { id: string; name: string } | null {
  return media.addedBy ?? media.owner ?? null;
}

const byLabel = (a: TreeNode, b: TreeNode) => a.label.localeCompare(b.label, undefined, { numeric: true });

/** Dossiers d'abord, puis fichiers, chacun dans l'ordre alphabétique (ep2 avant ep10). */
function sortTree(nodes: TreeNode[]): TreeNode[] {
  const folders = nodes.filter((node) => node.type !== 'file').sort(byLabel);
  const files = nodes.filter((node) => node.type === 'file').sort(byLabel);
  for (const folder of folders) folder.children = sortTree(folder.children);
  return [...folders, ...files];
}

/** Place les fichiers d'un participant dans leurs dossiers (« Série/Saison 1/ep01.mkv »). */
function filesOf(prefix: string, items: Media[], online: Set<string>): TreeNode[] {
  const root: TreeNode[] = [];
  const folders = new Map<string, TreeNode>();
  const folderNode = (path: string[]): TreeNode[] => {
    let level = root;
    for (let depth = 1; depth <= path.length; depth += 1) {
      const id = `${prefix}/${path.slice(0, depth).join('/')}`;
      let folder = folders.get(id);
      if (!folder) {
        folder = { id, type: 'folder', label: path[depth - 1], children: [] };
        folders.set(id, folder);
        level.push(folder);
      }
      level = folder.children;
    }
    return level;
  };

  for (const media of items) {
    // Dans un dossier : le chemin du fichier donne ses sous-dossiers.
    const path = media.folder ? [media.folder, ...media.originalName.split('/').slice(0, -1)] : [];
    const owner = media.source === 'p2p' ? media.owner?.id : undefined;
    folderNode(path).push({
      id: `${prefix}/file/${media.id}`,
      type: 'file',
      label: media.title,
      children: [],
      media,
      unavailable: owner !== undefined && !online.has(owner),
    });
  }
  return sortTree(root);
}

/**
 * Construit l'arborescence. Ordre des branches : soi d'abord, puis les
 * participants connectés, puis ceux qui ne le sont plus (par nom). Les médias
 * ajoutés avant que le salon ne retienne leur auteur forment une dernière
 * branche (« autres médias »).
 */
export function buildMediaTree(media: Media[], participants: Participant[], meId: string | null): TreeNode[] {
  const online = new Set(participants.map((participant) => participant.id));
  const users = new Map<string, TreeUser>();
  for (const participant of participants) {
    users.set(participant.id, { id: participant.id, name: participant.name, online: true, me: participant.id === meId });
  }
  const byUser = new Map<string, Media[]>();
  const others: Media[] = [];
  for (const item of media) {
    const adder = adderOf(item);
    if (!adder) {
      others.push(item);
      continue;
    }
    if (!users.has(adder.id)) {
      users.set(adder.id, { id: adder.id, name: adder.name, online: online.has(adder.id), me: adder.id === meId });
    }
    byUser.set(adder.id, [...(byUser.get(adder.id) ?? []), item]);
  }

  const rank = (user: TreeUser) => (user.me ? 0 : user.online ? 1 : 2);
  const ordered = [...users.values()].sort(
    (a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  );
  const tree: TreeNode[] = ordered.map((user) => ({
    id: `user/${user.id}`,
    type: 'user',
    label: user.name,
    user,
    children: filesOf(`user/${user.id}`, byUser.get(user.id) ?? [], online),
  }));
  if (others.length > 0) {
    tree.push({ id: 'others', type: 'others', label: '', children: filesOf('others', others, online) });
  }
  return tree;
}

/**
 * Garde les fichiers dont le titre contient le texte cherché (sans tenir
 * compte des majuscules ni des accents), avec les branches qui y mènent.
 */
export function filterMediaTree(tree: TreeNode[], query: string): TreeNode[] {
  const normalize = (text: string) => text.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const wanted = normalize(query.trim());
  if (!wanted) return tree;
  const keep = (node: TreeNode): TreeNode | null => {
    if (node.type === 'file') return normalize(node.label).includes(wanted) ? node : null;
    const children = node.children.map(keep).filter((child): child is TreeNode => child !== null);
    return children.length > 0 ? { ...node, children } : null;
  };
  return tree.map(keep).filter((node): node is TreeNode => node !== null);
}

/** Identifiants de toutes les branches (pour « tout replier »). */
export function branchIds(tree: TreeNode[]): string[] {
  return tree.flatMap((node) => (node.type === 'file' ? [] : [node.id, ...branchIds(node.children)]));
}
