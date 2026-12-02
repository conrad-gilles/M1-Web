# Sharing Platform

Une « watch party » : un participant ajoute un fichier audio ou vidéo,
partage le **code du salon**, et tout le monde lit le même média au même
instant. Lecture, pause et déplacement sont synchronisés, sans compte :
un nom d'affichage suffit. Un compte facultatif ajoute une bibliothèque perso
et un profil (voir « Comptes » plus bas).

Projet du cours Technologies Web (M1 Informatique), construit à partir de
l'application des TP. Les TP eux-mêmes restent sur la branche `main`.

## Structure

| Dossier | Contenu |
|---|---|
| `backend/` | API Node.js/Express, MongoDB (Mongoose), temps réel Socket.IO |
| `frontend/` | Application Angular 22 |
| `Documentation/` | Contrat HTTP, protocole de synchronisation, mise en place d'Atlas, usage de l'IA |

## Prérequis

- Node.js 22 ou plus récent ;
- un compte MongoDB Atlas (voir [ATLAS_SETUP.md](Documentation/ATLAS_SETUP.md)),
  ou aucun : `npm run start:memory` lance une base locale ;
- Git et un navigateur récent.

## Démarrer le backend

```bash
cd backend
cp .env.example .env
```

Renseigner dans `.env` l’URI MongoDB Atlas et le secret JWT. Ne jamais publier
ce fichier ni copier un secret dans le code Angular.

```bash
npm install
npm start              # avec MongoDB Atlas
npm run start:memory   # ou avec une base MongoDB locale, sans Atlas
```

Le backend écoute sur `http://localhost:3000`.

### Stockage des médias (Backblaze B2)

Avec les cinq variables `S3_*` dans `.env` (voir `.env.example`), les fichiers
vont dans le bucket privé Backblaze B2 ; sans elles, sur le disque local
(`backend/data/uploads`), ce qui suffit pour développer hors ligne. Les tests
utilisent toujours le disque local.

```bash
npm run check:storage   # aller-retour réel avec le bucket : envoi, lecture, Range, CORS, suppression
npm run setup:cors      # une fois : règle CORS du bucket (lecture seule, origines de l'app)
```

Le navigateur lit les fichiers directement depuis B2 avec une URL présignée.
Attention : en développement avec `.env`, les essais consomment le même quota
gratuit que la production (10 Go stockés, 1 Go de lecture par jour). Sur
Render, ajouter les cinq variables `S3_*` dans *Environment*.

## Démarrer le frontend

Dans un autre terminal :

```bash
cd frontend
npm install
npm start
```

Ouvrir `http://localhost:4200`, créer un salon avec un nom d'affichage, puis
partager son code (ou son lien) pour que d'autres le rejoignent. Une session
vaut pour tout le navigateur : plusieurs onglets ouverts sur le salon sont le
même participant. Pour tester seul avec plusieurs participants, ouvrir une
fenêtre de navigation privée ou un autre navigateur.

Les fichiers de `frontend/fichiers-audio-de-test/` servent pour les essais, et
les courtes vidéos de `e2e/fixtures/` (MP4, MKV, AVI, son silencieux) pour la vidéo.

### Disposition

Dans un salon, la barre du salon (code, participants, « Copier le lien »,
« Quitter » et, pour l'hôte, un menu ⋯ avec « Changer le code » et « Fermer le
salon ») occupe l'en-tête, à la place du nom du site. Sur ordinateur, le
premier écran montre le lecteur (le reste de la largeur) et la discussion
(380 px, à la même hauteur). Dessous, à parts égales : l'ajout d'un média et
les **fichiers par participant** : une arborescence avec une branche par
participant (en ligne ou non) et ce qu'il a ajouté (envoyé, fichier local,
partage direct), dans ses dossiers. Recherche, tout déplier / replier ; un
clic sur un fichier le lance pour tout le salon (un partage direct dont
l'auteur est parti est grisé) ; à côté, **télécharger** (fichier envoyé, ou
directement depuis l'appareil d'un autre participant) et **supprimer**. Le
cadre de la vidéo est en 16:9, sans dépasser la hauteur de la fenêtre ; une
vidéo d'autres proportions y tient en entier, réduite. Lecteur vide : trois
étapes pour commencer, et le panneau d'ajout est mis en avant. En plein
écran, la vidéo occupe tout l'écran. Les trois façons d'ajouter un média
sont des onglets : **Envoyer** (upload), **Fichier local** et **En direct
(P2P)**. Dans chacun, choisir le fichier ou le dossier suffit : l'envoi,
l'ajout ou le partage commence aussitôt (titre facultatif, à remplir avant ;
sinon, le nom du fichier). Sur téléphone et tablette, les zones s'empilent.

Quand un participant met en mémoire tampon, le salon l'attend (45 s au plus)
et ne repart qu'avec quelques secondes d'avance chargées (8 s, davantage si
les blocages se répètent) : la lecture ne s'arrête pas sans cesse. En partage
direct, le lecteur affiche alors le débit reçu et celui que demande la vidéo.

### Lecteur

Choisir un média le **lance pour tout le salon** dès que chacun l'a chargé
(45 s d'attente au plus par participant). Un média local reste en pause :
chacun doit d'abord choisir sa copie.

Le lecteur a **un seul jeu de contrôles**, le même en plein écran, par-dessus
le bas de l'image : barre de temps, lecture / pause, −10 s / +10 s, son et
volume, temps écoulé / durée, plein écran (entrer et sortir). Ce sont les
composants de [Media Chrome](https://github.com/muxinc/media-chrome) (MIT),
utilisés « contrôlés » : ils affichent l'état du salon et chaque clic devient
une commande pour tout le salon. Un clic sur l'image met
en pause ou relance, un double-clic passe en plein écran. Au clavier, partout
sur la page du salon (sauf pendant une saisie) : espace ou K pour lecture /
pause, flèches gauche / droite pour −5 / +5 s, J / L pour −10 / +10 s, flèches
haut / bas pour le volume (le sien seulement), M pour couper le son, F pour le
plein écran. Les touches multimédia et le casque fonctionnent aussi. Tout cela pilote
**tout le salon** ; le volume reste propre à chaque participant. Pendant la
lecture, les contrôles se cachent après 3 s sans bouger la souris.

### Discussion

La carte **« Discussion »** du salon permet d'écrire aux autres participants
en temps réel (Entrée pour envoyer). Un arrivant voit les 200 derniers
messages ; la discussion est gardée en mémoire par le serveur (vidée à son
redémarrage). 500 caractères au plus par message, 5 messages en 5 s au plus.
**Images et GIF** : bouton image à côté du champ, ou coller une image dans le
champ ; le texte saisi sert de légende. Les photos sont réduites à 1280 px par
le navigateur, un GIF part tel quel (2 Mo au plus). Les images passent par la
connexion du salon, sans stockage : le serveur en garde 10 Mo par salon pour
les arrivants (les plus anciennes expirent ensuite).
**En plein écran**, la discussion s'affiche à droite de la vidéo : on y lit
et on y écrit sans quitter le plein écran. Le bouton « Discussion » des
contrôles la masque ; les messages des autres apparaissent alors quelques
secondes en haut à droite de la vidéo, puis s'effacent.

### Comptes (facultatifs)

Sans compte, tout marche comme avant : on crée et rejoint un salon avec un
code et un nom. Un compte se crée avec un **pseudo et un mot de passe**,
depuis le lien discret « Se connecter » de l'en-tête (page `/account`, deux
onglets : « Se connecter » et « Créer un compte »).

- **Pseudo :** 3 à 20 caractères (lettres sans accent, chiffres, `_`, `-`),
  sans tenir compte des majuscules. **Mot de passe :** 8 caractères au moins,
  à confirmer à la création.
- **Il n'y a pas d'email :** un mot de passe oublié ne peut pas être récupéré.
- **Connecté**, l'en-tête montre le menu du compte : une pastille (l'initiale
  sur la couleur choisie) et le nom, qui ouvrent « Ma médiathèque »,
  « Mon profil » et « Se déconnecter ». Sur téléphone, la pastille seule.
- **La session est un cookie protégé**, illisible par le JavaScript de la
  page, valable 30 jours. Elle est distincte de la session du salon : se
  connecter ou se déconnecter ne fait pas quitter un salon.
- Après « Se connecter » depuis un salon (ou une page réservée aux comptes),
  on revient où l'on était.
- **Dans un salon :** connecté, le nom de son profil est proposé à l'entrée
  (il reste modifiable), et un **✓** à côté de son nom montre aux autres
  qu'on est entré avec un compte. Les invités n'ont pas de ✓.
- **« Mon profil »** (`/profile`) : changer son nom affiché et la couleur de
  sa pastille, changer son mot de passe (ce qui déconnecte ses autres
  navigateurs) ou supprimer son compte (définitif, aussi accessible depuis le
  bas de « Ma médiathèque »). Ces deux dernières actions demandent le mot de
  passe actuel. Le pseudo, lui, ne change pas.

**Ma médiathèque** (`/library`, depuis le menu du compte) garde vos médias
d'un salon à l'autre, en deux listes avec recherche :

- **Dans le cloud** : les fichiers envoyés (2 Go par compte, l'espace utilisé
  est affiché ; MOV/AVI/MKV convertis comme dans un salon).
- **Fichiers locaux** : seuls le nom, la taille et la durée sont gardés. Le
  navigateur ne donne jamais l'emplacement exact d'un fichier : pour lire un
  fichier local, on le choisit de nouveau dans le salon.
- Chaque élément se **renomme** (le crayon) ou se **supprime** ; pendant
  qu'un salon est ouvert, « Ajouter au salon » l'y ajoute directement.
- **Dans un salon**, l'onglet « Mon compte » du panneau d'ajout ajoute un
  élément en un clic, **sans renvoyer le fichier** ; il est rangé chez vous
  dans « Fichiers par participant ». Dans l'onglet « Envoyer », la case
  « Garder aussi dans ma bibliothèque » (à cocher avant de choisir le
  fichier) garde le fichier envoyé.
- **Fermer un salon ne supprime pas** les fichiers de votre médiathèque.
  Supprimer un élément le retire aussi des salons où vous l'aviez ajouté ; le
  renommer ne change pas les copies déjà ajoutées.

Détails de sécurité (limites d'essais, réponses, cookie) : voir
[API_CONTRACT.md](Documentation/API_CONTRACT.md), section « Comptes ».

### Mode clair / sombre

Le bouton lune / soleil de l'en-tête passe l'interface en mode sombre ou
clair. À la première visite, elle suit la préférence du système ; ensuite, le
choix est retenu. Le bouton **palette** à côté choisit au hasard une autre
couleur d'accent parmi six (vert par défaut, bleu, violet, rose, orange,
cyan), elle aussi retenue. Couleurs, typographie (Inter, Space Grotesk,
JetBrains Mono), espacements et rayons sont des variables CSS
(`frontend/src/styles.css`) ; les icônes sont des SVG dessinés dans
`frontend/src/app/shared/icons/icon.ts`.

### Comptes facultatifs (aperçu)

Un compte n'est **jamais obligatoire** : sans compte, tout fonctionne comme
avant. Pour l'instant, seule l'**interface** existe, pour la parcourir : le
lien « Se connecter » de l'en-tête, la page `/account` (connexion ou
création, sans e-mail), le menu du compte, « Ma médiathèque » (`/library` :
médias dans le cloud, fichiers locaux mémorisés) et l'onglet « Mon compte »
du salon. **Rien n'est envoyé au serveur** : un compte et une médiathèque
d'exemple sont gardés dans le navigateur (n'importe quel identifiant est
accepté). Le reste à construire est décrit dans
`SharingPlatformProjectClaude.md` (§11.1).

### Langues : français et anglais

L'interface existe en français et en anglais. À la première visite, elle suit
la langue du navigateur (français si c'est le français, anglais sinon) ; les
boutons **FR / EN** de l'en-tête la changent aussitôt, et le choix est retenu.
Les messages d'erreur du serveur, rédigés en français, sont traduits à
l'affichage. Tous les textes sont dans
`frontend/src/app/shared/i18n/translations.ts`.

### Synchroniser des fichiers locaux (sans les envoyer)

À côté de l'upload, l'onglet **« Fichier local »** ajoute au
salon un média dont le fichier n'est jamais envoyé : seuls son titre, sa durée
et son type partent au serveur. Quand il est lu, le lecteur du salon demande à
chaque participant de choisir **sa propre copie** ; elle est acceptée si sa
**durée est la même à 1 s près** (le nom, la taille et le format peuvent
différer). La lecture passe ensuite par le même lecteur et la même
synchronisation que les fichiers envoyés. Aucun stockage ni quota de
téléchargement n'est consommé. Après un rechargement de la page, le navigateur
demande de rechoisir le fichier (il ne peut pas le rouvrir seul), et le format
doit être lisible par le navigateur (pas de conversion pour les fichiers
locaux).

### Partager en direct (P2P)

L'onglet **« En direct (P2P) »** diffuse un fichier de votre appareil
directement vers les navigateurs des autres participants (WebRTC), sans
l'envoyer au serveur ni au stockage : qualité d'origine, mise en mémoire
tampon et déplacement comme pour un fichier en ligne, même lecteur et même
synchronisation. Gratuit : la signalisation passe par Socket.IO, un serveur
STUN public aide les navigateurs à se trouver. Limites : celui qui partage
garde la page ouverte et envoie le fichier à chaque spectateur (son débit
montant compte) ; sur les réseaux très stricts (entreprise, université,
certains mobiles), la connexion directe échoue et le lecteur l'explique ;
après un rechargement, il doit rechoisir son fichier. Les octets arrivent au
fil de l'eau : la vidéo démarre dès les premiers, même sur une connexion
lente, et ne s'arrête en erreur que si plus rien n'arrive pendant 30 s. Si le
débit montant de celui qui partage est plus faible que le débit de la vidéo,
elle se met en pause pour charger (environ 2 à 3 Mbit/s pour un film 1080p
courant). Vérifié entre deux Chromium, de Firefox vers Chromium et entre deux
Firefox (vidéo 1080p de 50 Mo, envoi limité à 60 Ko/s puis à 1,5 Mo/s).

**Dossier entier.** Le même onglet partage aussi tout un dossier : chaque
fichier audio ou vidéo (sous-dossiers compris) devient un partage direct du
salon, sans rien envoyer ; les autres peuvent en lire n'importe lequel. Après
un rechargement de la page, il suffit de choisir de nouveau le dossier (dans
l'onglet ou dans le lecteur) : tous ses fichiers sont de nouveau partagés, sans
doublon dans le salon.

**Télécharger le fichier d'un autre, en direct.** Le bouton ⬇ d'un partage
direct ou d'un fichier local ajouté par un autre participant (connecté)
télécharge le fichier directement depuis son appareil, sans passer par le
serveur ni par le stockage (aucun quota) ; possible pendant la lecture, qui
reste prioritaire. Celui qui partage doit garder sa page ouverte (après un
rechargement, il rechoisit ses fichiers). Les médias envoyés au serveur se
téléchargent avec leur propre bouton ⬇ (quota de lecture gratuit de B2).

**Qualité : Originale ou Adaptée.** Chaque spectateur choisit au-dessus du
lecteur (choix retenu ; le lecteur propose « Adaptée » quand le débit ne suit
pas) :

- **Originale** : le fichier lui-même, mis en mémoire tampon (meilleure image,
  demande un débit montant suffisant chez celui qui partage) ;
- **Adaptée** : le navigateur de celui qui partage diffuse ce que joue son
  propre lecteur, comme un appel vidéo ; la résolution s'adapte toute seule à
  la connexion et la lecture ne s'arrête pas pour charger.

Dans les deux cas, le lecteur et les commandes sont les mêmes : lecture,
pause, déplacements et ±10 s de n'importe qui pilotent tout le salon (le
lecteur de celui qui partage suit le salon, la diffusion montre ce qu'il
joue). Toujours gratuit et direct : rien ne passe par le serveur ni par le
stockage. Celui qui partage doit garder l'onglet ouvert, de préférence au
premier plan (un onglet caché peut ralentir l'image). Vérifié entre deux
Chromium et entre deux Firefox.

### Dossiers et téléchargement

- **Synchroniser un dossier local** (sans rien envoyer) : dans l'onglet
  « Fichier local », chaque participant choisit un dossier
  **de même nom**. Les fichiers de **même nom** (même chemin dans le dossier)
  et de **même durée** (1 s près) deviennent lisibles pour tout le monde ; les
  fichiers que le salon n'a pas encore y sont ajoutés, ceux dont la durée
  diffère sont signalés. Dans le lecteur, un fichier d'un dossier demande le
  dossier de même nom, pas un fichier seul.
- **Envoyer un dossier entier** : onglet « Envoyer ». Les fichiers sont
  envoyés un par un (conversion MOV/AVI/MKV comprise) et gardent le nom de
  leur dossier. Un avertissement rappelle que tout part dans le stockage
  gratuit partagé ; s'il est plein, l'envoi s'arrête avec un message.
- **Télécharger** un média envoyé (bouton ⬇) : sous son nom d'origine. Avec
  Backblaze B2, chaque téléchargement compte dans le quota gratuit de 1 Go par
  jour.
- **Pas de nombre maximal de médias par salon** : la seule limite est
  l'espace du stockage gratuit.

### Formats acceptés

| Type | Formats | Limite |
|---|---|---|
| Audio | MP3, WAV, OGG, M4A | Aucune ; avertissement à partir de 1 Go |
| Vidéo | MP4, WebM | Aucune ; avertissement à partir de 1 Go |
| Vidéo convertie | MOV, AVI, MKV, OGV (Theora) | Aucune ; avertissement au-delà de 200 Mo (conversion sur l'appareil) et à partir de 1 Go |

Il n'y a pas de limite de taille par fichier : la limite est le stockage
gratuit. Quand il est plein, l'envoi échoue avec un message clair (erreur
`507`). Quand le quota gratuit de lecture du jour est atteint (1 Go par jour
avec Backblaze B2), le lecteur le dit au lieu d'une erreur générique.

Les MOV, AVI et MKV sont convertis en MP4 **dans le navigateur** de la personne
qui les envoie (`ffmpeg.wasm`), puis envoyés comme un MP4. Le convertisseur
(~32 Mo) n'est téléchargé que la première fois qu'il sert.

## Tests

```bash
cd backend && npm test              # API, temps réel, cas d'erreur (sans MongoDB)
cd frontend && npm test             # composants et services Angular
cd frontend && npm run test:coverage   # idem, avec la couverture de code
cd e2e && npm install && npx playwright install chromium   # une seule fois
cd e2e && npm run test:full         # de bout en bout, dans de vrais navigateurs
```

Les tests de bout en bout (`e2e/`) lancent l'application complète (backend,
base MongoDB locale éphémère, build Angular) et la pilotent avec Chromium :
création et entrée dans un salon, lecture synchronisée entre deux personnes
(écart inférieur à 0,5 s), rattrapage d'un retard ou d'une avance, arrivant
tardif, onglets d'un même navigateur, actions de l'hôte, affichage sur
téléphone, salon sur un seul écran d'ordinateur, vidéo (lecteur `<video>` synchronisé, conversion des MKV et AVI dans
le navigateur), fichiers locaux synchronisés (chacun sa copie, refus d'une
durée différente). Le son des navigateurs de test est coupé.

La CI GitHub Actions ([ci.yml](.github/workflows/ci.yml)) lance les trois
suites et le build Angular à chaque push.

### Tests en conteneurs (Docker)

Une suite complète tourne **dans des conteneurs**, avec une vraie base
MongoDB (celle des tests ci-dessus est simulée), l'application construite comme
en production, et de **vrais fichiers de tous formats**. Docker (Docker
Desktop sur Windows) suffit : rien d'autre à installer, pas même FFmpeg.

```bash
node docker/run-tests.mjs            # tout : fichiers, API, redémarrage, navigateurs
node docker/run-tests.mjs api        # seulement l'API (HTTP et WebSocket)
node docker/run-tests.mjs e2e        # seulement les navigateurs
node docker/run-tests.mjs files      # seulement fabriquer les fichiers de test
node docker/run-tests.mjs e2e -- -g "MKV"   # arguments passés à Playwright
node docker/run-tests.mjs --keep     # laisse l'application sur http://localhost:3300
```

Options : `--no-build` (réutilise les images), `--regen` (refabrique les
fichiers de test). Le rapport HTML des navigateurs est dans
`e2e/test-results-containers/report/`. **Rien ne touche à Backblaze B2 ni à
MongoDB Atlas** : pas de variables `S3_*`, les fichiers vont sur le disque du
conteneur et la base disparaît à l'arrêt.

**Fichiers de test.** Ils sont dans `../TestFiles` (à côté du dépôt), ou dans le
dossier de la variable `TESTFILES_DIR`. Le script y **fabrique** une soixantaine
de fichiers avec FFmpeg (dans un conteneur) à partir de la liste unique
[docker/media/manifest.mjs](docker/media/manifest.mjs), qui dit aussi ce que
l'application doit en faire :

| Famille | Exemples | Attendu |
|---|---|---|
| Audio accepté | MP3 (128 et 320 kbit/s), WAV (stéréo, mono 8 kHz), OGG Vorbis et Opus, M4A | envoyé, lu |
| Vidéo acceptée | MP4 H.264 (avec et sans son, 720p, portrait), WebM VP8 et VP9 | envoyé, lu |
| À convertir | MKV (H.264, VP9, deux pistes audio, sous-titres), MOV, AVI (MPEG-4, H.264), OGV (Theora) | converti en MP4 dans le navigateur |
| Refusés | FLAC, AAC, WMA, FLV, WMV, TS, MPG ; TXT, PDF, PNG, JPG, TAR, EXE, HTML, sans extension | refusé avec un message |
| Faux médias | MP3 vide, faux MP3 (du texte), MP4 corrompu ou tronqué, MP4 en H.265 | accepté par le serveur, illisible : le salon ne se bloque pas |
| Noms difficiles | accents, emoji, japonais, espaces, guillemets, `#`, `%`, 120 caractères | nom d'origine conservé |
| Gros | vidéo 720p de 35 Mo, son WAV de 8 minutes | déplacement par requêtes partielles |
| Dossiers | `dossier-serie/` (deux saisons, un MP3, deux fichiers à ignorer) | rangé en arborescence |
| Images de discussion | PNG, JPEG, WebP, GIF animé ; faux PNG ; image de 5,7 Mo | acceptées, refusées |

Les fichiers que vous avez téléchargés à la main dans ce dossier (un MP4 et un
MKV) ne sont jamais modifiés : ils sont envoyés tels quels par les tests
« fichiers réels ».

**Ce que la suite vérifie.**

- *API* (`backend/test-containers/`, Node, vraie base, vrai WebSocket) :
  chaque fichier envoyé puis relu **octet pour octet** (somme SHA-256), requêtes
  `Range`, téléchargement sous le nom d'origine ; salons, entrée, sortie, hôte ;
  synchronisation entre plusieurs participants, buffering, discussion,
  images ; comptes, session, mot de passe, suppression ; bibliothèque (envoi de
  fichiers réels, quota, renommage, suppression en cascade) ; **sécurité**
  (jetons falsifiés ou expirés, isolation entre salons et entre comptes,
  injections, fuites d'information, CORS) ; **limites de production** (salons,
  codes erronés, inscriptions, connexions, quota de 30 Mo) sur une seconde
  application ; **charge** (salon de 10 participants, 30 envois simultanés,
  20 lectures partielles) ; **persistance** après redémarrage de l'application.
- *Navigateurs* (`e2e/containers/`, Playwright) : tous les tests de `e2e/tests/`
  contre cette application, puis chaque format par l'interface (envoi, lecture
  chez deux participants, synchronisation), conversion MKV/MOV/AVI/OGV, fichiers
  locaux et partage P2P avec plusieurs formats, dossiers, images de discussion,
  parcours complets (soirée à trois, utilisateur avec compte, coupure réseau,
  rechargement, arrivant tardif, téléphone), **accessibilité** (axe-core,
  WCAG 2.1 AA, clair et sombre, clavier), **adaptation aux écrans** (320 px à
  2560 px, zoom, rotation) et, sur Firefox et WebKit, des tests de fumée ; fonctions plus rares (salon complet,
  anti-spam de la discussion, raccourcis J / L / M, fin d'un média, recherche et pagination de la
  médiathèque) et messages des **limites de production** affichés dans la page. Limite connue : un OGV
  (Theora) n'a pas d'image dans Chromium ; il est donc converti en MP4 à l'envoi, mais pas en « fichier
  local » ni en P2P, où chacun lit le fichier tel quel.

**Parcours en captures d'écran.** `e2e/containers/walkthrough.spec.js` fait à la main cinq
parcours (un salon à deux, un compte et sa médiathèque, les erreurs, un téléphone, un exemple
de chaque famille de fichiers) et prend une capture numérotée à chaque étape, plus des captures
à intervalle régulier pendant la lecture et les conversions. Elles sont dans
`e2e/test-results-containers/walkthrough/<parcours>/NN-étape.png` (non versionné) : on les
parcourt dans l'ordre pour voir ce que voit l'utilisateur. `node docker/run-tests.mjs e2e -- containers/walkthrough.spec.js`
les refait seules.

**Mémoire.** Les tests de navigateur sont lancés en cinq lots (un processus Playwright, donc un
navigateur neuf, par lot ; `E2E_GROUP` range captures et rapports par lot dans
`e2e/test-results-containers/artifacts/<lot>` et `report/<lot>`). Un seul processus pour les 226 tests
grossissait jusqu'à 5 Go et plus, et finissait par « ENOMEM » : le job CI échouait alors même que
tous les tests passaient. Pour la même raison, les traces Playwright sont désactivées (elles
gardent en mémoire le contenu des médias) et le cache de MongoDB est limité à 256 Mo. La suite
dure ainsi une dizaine de minutes. Avec des arguments (`-- -g MKV`), un seul lancement.

La CI lance la même commande (job `containers`, qui ne bloque pas le
déploiement). Le hook `pre-push` ne la lance pas : elle est trop longue.

### Bloquer un push qui casse les tests

GitHub ne peut pas refuser un push : la CI tourne après. Le hook
[.githooks/pre-push](.githooks/pre-push) lance donc, avant chaque `git push`,
les tests du backend, ceux du frontend et le build Angular (~25 s), et annule le
push si l'un échoue. Les tests de bout en bout restent dans la CI. À activer une
fois par clone :

```bash
git config core.hooksPath .githooks
```

En cas d'urgence, `git push --no-verify` passe outre.

## Documentation

- [SharingPlatformProjectClaude.md](SharingPlatformProjectClaude.md) : plan du projet, choix et état d'avancement ;
- [SharingPlatformProject.md](SharingPlatformProject.md) : notes d'origine ;
- [API_CONTRACT.md](Documentation/API_CONTRACT.md) : routes HTTP, authentification par jeton de salon, formats ;
- [SYNC_PROTOCOL.md](Documentation/SYNC_PROTOCOL.md) : canal temps réel et règles de synchronisation ;
- [ATLAS_SETUP.md](Documentation/ATLAS_SETUP.md) : créer la base MongoDB Atlas ;
- [HELP.md](HELP.md) : mémo pour lancer le projet et dépanner ;
- [RAPPORT_IA_MODELE.md](Documentation/RAPPORT_IA_MODELE.md) : modèle de compte rendu d'usage de l'IA ;
- [CONSEILS_POUR_UTILISER_ASSISTANT_AI.md](Documentation/CONSEILS_POUR_UTILISER_ASSISTANT_AI.md) : utiliser correctement un assistant IA.

Chaque sous-projet contient ses consignes pour les assistants de programmation
(`AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `best-practices.md`).
