import { Media } from '../models/media.model';
import { TreeNode, branchIds, buildMediaTree, filterMediaTree } from './media-tree';

const ALEX = { id: 'alex', name: 'Alex' };
const SAM = { id: 'sam', name: 'Sam' };
const LOU = { id: 'lou', name: 'Lou' };

const media = (id: string, overrides: Partial<Media> = {}): Media => ({
  id,
  source: 'upload',
  duration: 60,
  folder: null,
  owner: null,
  addedBy: ALEX,
  kind: 'video',
  title: id,
  originalName: id,
  mimeType: 'video/mp4',
  size: 1,
  createdAt: '2026-12-01T10:00:00.000Z',
  ...overrides,
});

/** Arbre en texte : « type:label » et ses enfants, pour des attentes lisibles. */
const shape = (nodes: TreeNode[]): unknown[] =>
  nodes.map((node) => (node.children.length ? { [`${node.type}:${node.label}`]: shape(node.children) } : `${node.type}:${node.label}`));

describe('arborescence des fichiers du salon', () => {
  it('une branche par participant : soi d’abord, puis les connectés, puis ceux qui sont partis', () => {
    const tree = buildMediaTree(
      [media('a'), media('b', { addedBy: LOU })],
      [SAM, ALEX],
      'sam',
    );

    expect(tree.map((node) => [node.label, node.user?.me, node.user?.online])).toEqual([
      ['Sam', true, true],
      ['Alex', false, true],
      ['Lou', false, false],
    ]);
    expect(tree[0].children).toEqual([]); // Sam n'a rien partagé : sa branche est vide
  });

  it('dossiers et sous-dossiers d’après le chemin, dossiers avant fichiers, ep2 avant ep10', () => {
    const tree = buildMediaTree(
      [
        media('film'),
        media('ep10', { folder: 'Série', originalName: 'Saison 1/ep10.mkv', title: 'ep10.mkv' }),
        media('ep2', { folder: 'Série', originalName: 'Saison 1/ep2.mkv', title: 'ep2.mkv' }),
        media('bonus', { folder: 'Série', originalName: 'bonus.mkv', title: 'bonus.mkv' }),
      ],
      [ALEX],
      'alex',
    );

    expect(shape(tree)).toEqual([
      {
        'user:Alex': [
          { 'folder:Série': [{ 'folder:Saison 1': ['file:ep2.mkv', 'file:ep10.mkv'] }, 'file:bonus.mkv'] },
          'file:film',
        ],
      },
    ]);
  });

  it('un partage direct dont l’auteur est parti est indisponible ; un envoi reste lisible', () => {
    const tree = buildMediaTree(
      [
        media('direct', { source: 'p2p', owner: LOU, addedBy: LOU }),
        media('envoi', { addedBy: LOU }),
      ],
      [ALEX],
      'alex',
    );
    const files = tree.find((node) => node.label === 'Lou')!.children;

    expect(files.map((file) => [file.label, file.unavailable])).toEqual([
      ['direct', true],
      ['envoi', false],
    ]);
  });

  it('médias sans auteur connu (ajoutés avant) : dans une dernière branche', () => {
    const tree = buildMediaTree([media('ancien', { addedBy: null })], [ALEX], 'alex');

    expect(tree.map((node) => node.type)).toEqual(['user', 'others']);
    expect(tree[1].children[0].label).toBe('ancien');
  });

  it('recherche : les fichiers qui correspondent (sans majuscules ni accents) et les branches qui y mènent', () => {
    const tree = buildMediaTree(
      [
        media('ep1', { folder: 'Série', originalName: 'Épisode 1.mkv', title: 'Épisode 1' }),
        media('film', { title: 'Le film', addedBy: SAM }),
      ],
      [ALEX, SAM],
      'alex',
    );

    expect(shape(filterMediaTree(tree, 'episode'))).toEqual([{ 'user:Alex': [{ 'folder:Série': ['file:Épisode 1'] }] }]);
    expect(filterMediaTree(tree, 'introuvable')).toEqual([]);
    expect(filterMediaTree(tree, '  ')).toBe(tree);
  });

  it('branchIds : toutes les branches (pour tout replier)', () => {
    const tree = buildMediaTree(
      [media('ep', { folder: 'Série', originalName: 'S1/ep.mkv' })],
      [ALEX],
      'alex',
    );

    expect(branchIds(tree)).toEqual(['user/alex', 'user/alex/Série', 'user/alex/Série/S1']);
  });
});
