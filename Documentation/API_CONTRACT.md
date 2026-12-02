# Contrat HTTP

Base : `/api`. L'accès à un salon repose sur son code. Créer ou rejoindre un
salon renvoie un **jeton de salon**, à envoyer ensuite dans
`Authorization: Bearer <jeton>`.

Les **comptes sont facultatifs** (pseudo et mot de passe) : sans compte, on
crée et rejoint toujours un salon. La session d'un compte est un cookie
`sp_session` (voir « Comptes » plus bas), distinct du jeton de salon.

La lecture synchronisée passe par un WebSocket (Socket.IO), authentifié par le
même jeton de salon : voir [SYNC_PROTOCOL.md](SYNC_PROTOCOL.md).

MongoDB conserve les salons et les métadonnées des médias ; les octets des
fichiers sont confiés au module de stockage du backend (`backend/src/storage/` :
Backblaze B2 quand les variables `S3_*` sont renseignées, disque local sinon).
Un **média local** n'a aucun fichier côté serveur : chaque participant lit sa
propre copie.

## Routes

| Méthode | Route | Authentification | Requête | Réponse principale |
|---|---|---|---|---|
| GET | `/health` | - | - | `200 { "status": "ok" }` |
| POST | `/auth/register` | - | JSON : `{username, password}` | `201 { user: User }` + cookie de session |
| POST | `/auth/login` | - | JSON : `{username, password}` | `200 { user: User }` + cookie de session |
| POST | `/auth/logout` | - | JSON : `{}` | `204`, cookie de session effacé |
| GET | `/auth/me` | cookie de session | - | `200 { user: User }` |
| PATCH | `/auth/me` | cookie de session | JSON : `{displayName?, avatarColor?}` | `200 { user: User }` |
| POST | `/auth/password` | cookie de session | JSON : `{current, next}` | `200 { user: User }` + nouveau cookie ; les autres sessions sont fermées |
| DELETE | `/auth/me` | cookie de session | JSON : `{password}` | `204`, compte supprimé, cookie effacé |
| POST | `/rooms` | - (cookie de session facultatif) | `{name}` | `201 RoomAccess` (avec `hostToken`) |
| POST | `/rooms/:code/join` | - (cookie de session facultatif) | `{name}` | `200 RoomAccess` |
| GET | `/library?page=1&limit=10&q=…&source=…` | cookie de session | - | `200 LibraryPage` (`source=upload` ou `local` : une seule sorte d'élément ; `usedBytes` reste celui de tout le compte) |
| POST | `/library` | cookie de session | multipart : `file`, `title?`, `folder?` | `201 LibraryItem` (`source: "upload"`) |
| POST | `/library/local` | cookie de session | JSON : comme `/media/local`, plus `folder?`, `lastModified?` | `201 LibraryItem` (`source: "local"`) |
| PATCH | `/library/:id` | cookie de session | JSON : `{ title }` (1 à 200 caractères) | `200 LibraryItem` (les copies déjà ajoutées aux salons gardent leur titre) |
| DELETE | `/library/:id` | cookie de session | JSON : `{}` | `204` : l'élément, son fichier et ses copies dans les salons |
| POST | `/library/:id/add-to-room` | cookie de session + jeton de salon | JSON : `{}` | `201 Media` (déjà dans ce salon : `200` et le même `Media`) |
| GET | `/rooms/current` | jeton de salon | - | `200 Room` |
| POST | `/rooms/current/leave` | jeton de salon | - | `204` |
| POST | `/rooms/current/code` | jeton de salon + `X-Host-Token` | - | `200 Room` (nouveau code) |
| DELETE | `/rooms/current` | jeton de salon + `X-Host-Token` | - | `204` |
| GET | `/media?page=1&limit=5` | jeton de salon | - | `200 Page<Media>` |
| GET | `/media/all` | jeton de salon | - | `200 Media[]` : tous les médias du salon, du plus ancien au plus récent (2000 au plus), pour l'arborescence des fichiers |
| POST | `/media` | jeton de salon | multipart : `file`, `title`, `folder?` | `201 Media` |
| POST | `/media/local` | jeton de salon | JSON : `{title, duration, kind, originalName?, mimeType?, size?}` | `201 Media` (`source: "local"`) |
| POST | `/media/p2p` | jeton de salon | JSON : comme `/media/local` | `201 Media` (`source: "p2p"`, `owner` : le participant du jeton) |
| POST | `/media/local-folder` | jeton de salon | JSON : `{folder, items: [{originalName, duration, kind, title?, mimeType?, size?}]}` | `201 Media[]` |
| POST | `/media/p2p-folder` | jeton de salon | JSON : comme `/media/local-folder` | `201 Media[]` (`source: "p2p"`, `owner` : le participant du jeton, `folder`) |
| GET | `/media/folder?name=…` | jeton de salon | - | `200 Media[]` (médias du dossier, triés par chemin) |
| GET | `/media/:id/download` | jeton de salon | - | `200 { url, expiresAt }` : URL de téléchargement (pièce jointe nommée) |
| GET | `/media/:id/url` | jeton de salon | - | `200 MediaUrl` |
| GET | `/media/:id/stream?token=…` | jeton de l'URL | en-tête `Range` facultatif | `200` ou `206`, octets du média |
| DELETE | `/media/:id` | jeton de salon | - | `204` |

`/rooms/current` désigne toujours le salon du jeton : un jeton ne donne accès
qu'à son propre salon et à ses médias.

## Formats

- `User` : `{ id, username, displayName, avatarColor, createdAt }`. `displayName`
  vaut le pseudo tant que l'utilisateur n'en a pas choisi d'autre ;
  `avatarColor` est l'une des couleurs `teal`, `blue`, `purple`, `pink`,
  `orange`, `green`. Jamais de mot de passe ni d'empreinte.
- `username` : 3 à 20 caractères `A-Z a-z 0-9 _ -`, unique **sans tenir compte
  des majuscules** (`Reese` et `reese` sont le même compte).
- `password` : 8 caractères au moins, 72 octets au plus (limite de bcrypt),
  sans règle de composition. Il n'y a pas d'email : un mot de passe oublié
  ne peut pas être récupéré.
- `LibraryItem` : `{ id, source, kind, title, originalName, folder, mimeType, size, duration, lastModified, createdAt }`.
  `source` vaut `upload` (fichier envoyé) ou `local` (seulement les
  métadonnées : le navigateur ne donne jamais le chemin complet d'un fichier,
  donc `originalName` est le nom du fichier ou son chemin dans le dossier
  choisi). Jamais de clé de stockage.
- `LibraryPage` : `{ items: LibraryItem[], page, limit, total, pages, usedBytes, quotaBytes }`.
  `usedBytes` ne compte que les fichiers envoyés ; `q` cherche dans le titre
  (texte simple, pas une expression régulière).
- `Participant` : `{ id, name, account }`. `account` vaut `true` si le
  participant est entré dans le salon (création ou entrée) avec une session de
  compte valide : le serveur le lit dans le cookie, jamais dans le corps de la
  requête. Un cookie invalide ou expiré ne bloque pas l'entrée : le
  participant entre en invité. L'identifiant du compte n'est jamais montré
  aux autres. Le nom, lui, reste libre (un compte peut entrer sous un autre
  nom que son profil). Le badge reste celui de l'entrée : se déconnecter du
  compte ne fait pas quitter le salon.
- `Room` : `{ code, participants, expiresAt }`. `code` compte 6 caractères parmi
  `ABCDEFGHJKMNPQRSTUVWXYZ23456789` (sans `0/O`, `1/I/L`) ; la saisie n'est pas
  sensible à la casse. `expiresAt` recule à chaque activité.
- `RoomAccess` : `{ room, participant, token, hostToken? }`. `token` est le jeton
  de salon (JWT, valable 24 h). `hostToken` n'est renvoyé qu'au créateur ; il
  n'est jamais stocké en clair côté serveur et se transmet dans l'en-tête
  `X-Host-Token`.
- `name` : nom d'affichage, 1 à 30 caractères après suppression des espaces
  autour.
- `Media` : `{ id, source, duration, folder, owner, kind, title, originalName, mimeType, size, createdAt }`,
  `addedBy` : `{ id, name }` du participant qui a ajouté le média (envoi, fichier ou
  dossier local, partage direct), ou `null` pour un média ajouté avant décembre 2026 ;
  `owner` : `{ id, name }` du participant qui partage un média `source: "p2p"`
  (partage direct entre navigateurs, voir SYNC_PROTOCOL.md), sinon `null` ;
  `/media/:id/url` renvoie `url: null` et `/media/:id/download` `409` pour un
  média p2p,
  `folder` : nom du dossier d'origine (envoi ou synchronisation d'un dossier),
  ou `null` ; pour un dossier local, `originalName` est le chemin du fichier
  dans ce dossier (`"Saison 1/ep01.mkv"`),
  avec `kind` égal à `"audio"` ou `"video"` et `source` égal à :
  - `"upload"` : fichier envoyé et stocké ; `duration` vaut `null` ;
  - `"local"` : rien n'est envoyé (`POST /media/local`). `duration` (secondes)
    est la durée du fichier de celui qui l'a ajouté. À la lecture, chaque
    participant choisit sa propre copie ; le navigateur l'accepte si sa durée
    est la même **à 1 s près** (nom, taille et format peuvent différer).
    `size`, `originalName` et `mimeType` décrivent le fichier d'origine, à
    titre indicatif.
- `POST /media/local` : `title` 1 à 200 caractères, `duration` nombre de
  secondes strictement positif, `kind` `"audio"` ou `"video"`.
- `POST /media/local-folder` : `folder` 1 à 200 caractères, 1 à 1 000 fichiers
  par requête, mêmes règles que `/media/local` pour chacun, `originalName`
  (chemin dans le dossier) obligatoire. Tout est vérifié avant d'enregistrer
  quoi que ce soit. Un autre participant relie son dossier de même nom : les
  fichiers de même chemin et de même durée (1 s près) deviennent lisibles
  pour lui ; il déclare les fichiers que le salon n'a pas encore.
- `GET /media/:id/download` : comme `/media/:id/url`, mais le navigateur
  enregistre le fichier sous son nom d'origine (`Content-Disposition:
  attachment`). Avec B2, chaque téléchargement compte dans le quota gratuit
  du jour (1 Go). `409` pour un média local (aucun fichier sur le serveur).
- **Pas de nombre maximal de médias par salon** : la limite est l'espace du
  stockage gratuit (`507` quand il est plein). Corps JSON : 1 Mo au plus.
- `Page<Media>` : `{ items, page, limit, total, pages }`. `page` vaut au moins 1,
  `limit` est compris entre 1 et 20 (5 par défaut).
- `MediaUrl` : `{ url, expiresAt, media }`. `url` est une URL temporaire limitée
  à ce média (6 h par défaut, variable `MEDIA_URL_TTL_SECONDS`), à placer
  directement dans `<audio src>` ou `<video src>`. `media` est le `Media`
  correspondant. Pour un média local, `url` et `expiresAt` valent `null` : le
  lecteur demande au participant de choisir sa copie.
- Formats acceptés à l'upload, **sans limite de taille par fichier** (la limite
  est l'espace de stockage : voir l'erreur `507`) :
  - audio (`kind: "audio"`) : MP3, WAV, OGG et M4A ;
  - vidéo (`kind: "video"`) : MP4 (`video/mp4`), WebM (`video/webm`) et OGV
    (`video/ogg`).
  `kind` est déduit du type MIME par le serveur ; le client s'en sert pour
  afficher un lecteur `<audio>` ou `<video>`. Les vidéos MOV, AVI et MKV ne
  sont pas acceptées par l'API : le frontend les convertit d'abord en MP4 dans
  le navigateur (FFmpeg WebAssembly) et envoie le résultat, nommé `*.mp4`.

## Règles des salons

- **Accès.** Connaître le code suffit pour entrer. Tout participant peut
  ajouter, lire et supprimer les médias du salon.
- **Hôte.** Le créateur peut changer le code (l'ancien cesse de fonctionner, les
  jetons déjà émis restent valides) et fermer le salon (ses médias et leurs
  fichiers sont supprimés).
- **Quitter.** `POST /rooms/current/leave` invalide aussitôt le jeton du
  participant.
- **Expiration.** Un salon inactif depuis 24 h (variable `ROOM_TTL_HOURS`) est
  refusé puis supprimé avec ses fichiers.
- **Limites.** 10 participants par salon (quand le salon est plein, les
  participants entrés depuis plus de 2 minutes et non connectés au WebSocket
  cèdent leur place), pas de nombre maximal de médias. Par adresse IP :
  10 codes erronés par tranche de 10 minutes, 10 créations de salon par heure.

## Comptes

- **Session :** cookie `sp_session`, posé par `/auth/register` et
  `/auth/login`. Il contient un JWT `{ typ: "user", uid, ver }` valable 30 jours,
  avec les attributs `HttpOnly` (illisible par le JavaScript de la page),
  `SameSite=Lax`, `Path=/`, et `Secure` quand la requête arrive en HTTPS.
  Le navigateur l'envoie tout seul sur la même origine.
- **Jetons distincts :** un jeton de salon n'ouvre pas de session de compte,
  et un jeton de compte n'ouvre pas de salon (`typ` vérifié).
- **Sessions fermées :** `ver` doit être la version actuelle du compte. Elle
  augmente au changement de mot de passe, ce qui ferme toutes les autres
  sessions ; celle qui a fait le changement reçoit un nouveau cookie. Un
  compte supprimé ferme aussi ses sessions.
- **Profil :** seuls `displayName` (30 caractères au plus ; vide = le pseudo)
  et `avatarColor` changent. Le pseudo est définitif ; un autre champ envoyé
  est ignoré. Tout est vérifié avant d'enregistrer : pas de demi-changement.
- **Actions sensibles** (nouveau mot de passe, suppression du compte) : le mot
  de passe actuel est exigé, une session ouverte ne suffit pas. Un mot de
  passe faux répond `403` et compte comme une connexion ratée (mêmes limites).
- **CSRF :** les routes `POST` des comptes n'acceptent que
  `Content-Type: application/json` (`415` sinon), ce qu'un formulaire d'un
  autre site ne peut pas envoyer. `SameSite=Lax` bloque déjà l'envoi du
  cookie dans ce cas.
- **Connexion refusée :** la même réponse `401` pour un pseudo inconnu et un
  mauvais mot de passe. Un pseudo inconnu est comparé à une empreinte de
  leurre, pour que la durée de la réponse ne révèle pas quels pseudos existent.
- **Limites :**
  - 10 connexions ratées par 15 min **par adresse IP** et **par pseudo** ;
  - 5 inscriptions par heure par adresse IP ;
  - réglables avec `FAILED_LOGINS_PER_15_MIN` et `REGISTRATIONS_PER_HOUR`.
- Les mots de passe sont hachés avec **bcrypt** (12 tours) et ne sont jamais
  écrits dans les logs.

## Bibliothèque perso

- **Réservée aux comptes**, filtrée sur le compte de la session : l'élément
  d'un autre compte répond `404`, comme un élément inexistant.
- **Quota : 2 Go de fichiers envoyés par compte** (`LIBRARY_QUOTA_MB`), `413`
  au-delà. Un envoi dont la taille annoncée dépasse déjà le quota est refusé
  avant d'être écrit sur le disque du serveur.
- **Envoi multipart :** il ne peut pas exiger du JSON. Une requête que le
  navigateur marque `Sec-Fetch-Site: cross-site` (envoyée depuis un autre site)
  est refusée (`403`), en plus de la protection `SameSite` du cookie.
- **Ajout à un salon :** le média du salon pointe vers le **même fichier** :
  rien n'est renvoyé. Le salon ne voit jamais l'identifiant de l'élément. Le
  média est rangé chez le participant qui l'ajoute (`addedBy`), comme un envoi.
- **Règles de suppression :** le fichier d'une bibliothèque n'appartient qu'à
  elle.
  - Supprimer le salon (hôte ou expiration) ou retirer le média du salon : le
    fichier reste dans la bibliothèque.
  - Supprimer l'élément : son fichier et ses copies dans **tous** les salons
    disparaissent (le lecteur se vide s'il le lisait).
  - Supprimer le compte : toute sa bibliothèque part avec lui.

## Lecture en streaming

1. `GET /media/:id/url` vérifie le jeton de salon et l'appartenance du média au
   salon, puis renvoie une URL signée :
   - **Backblaze B2** (variables `S3_*` renseignées) : URL présignée absolue
     du bucket privé (`https://<bucket>.s3.<région>.backblazeb2.com/…`),
     valable 6 h (7 jours au plus) ;
   - **disque local** (sinon) : `/api/media/:id/stream?token=…`, servie par le
     backend.
2. Le lecteur charge cette URL sans en-tête `Authorization`. B2 ou le backend
   répond aux requêtes `Range` par `206 Partial Content` (`Accept-Ranges: bytes`,
   `Content-Range`) : la lecture démarre avant la fin du téléchargement et le
   déplacement dans le média fonctionne. Avec B2, le fichier ne passe jamais
   par le backend.
3. Le jeton est porté par la chaîne de requête ; les logs HTTP du backend la
   remplacent par `?[masqué]`.
4. Quand le lecteur échoue, le frontend relit le statut de l'URL (requête
   `Range: bytes=0-0`) pour afficher la cause : `403` quota gratuit de lecture
   du jour atteint (réponse de Backblaze B2), `401` lien expiré, `404` média
   supprimé.

## Erreurs

Toutes les erreurs ont la forme `{ "message": "…" }`.

| Statut | Cas |
|---|---|
| `400` | `Fichier requis` (`POST /library`), `Pseudo invalide (3 à 20 caractères : lettres, chiffres, _ ou -)`, `Mot de passe invalide (8 caractères au moins, 72 octets au plus)` (`POST /auth/register`, `POST /auth/password`), `Pseudo et mot de passe requis` (`POST /auth/login`), `Rien à modifier`, `Nom affiché invalide (30 caractères maximum)`, `Couleur d'avatar inconnue` (`PATCH /auth/me`), `Titre requis (200 caractères maximum)` (aussi `PATCH /library/:id`), `Durée du média requise (nombre de secondes positif)`, `Type de média requis : audio ou video` (`POST /media/local`), `Nom du dossier requis (200 caractères maximum)`, `Liste de fichiers requise (1000 au plus par envoi)`, `Chemin du fichier requis dans le dossier` (`POST /media/local-folder`, `GET /media/folder`), `Corps JSON invalide`, `Adresse invalide` (pourcentage mal encodé dans l'URL), `Nom d'affichage requis (30 caractères maximum)`, `Fichier requis`, `Format de média non accepté` |
| `401` | `Pseudo ou mot de passe incorrect` (`POST /auth/login`), `Connexion requise` (cookie de session absent, invalide, expiré, d'une ancienne version ou d'un compte supprimé), `Jeton de salon requis` (en-tête absent), `Salon fermé ou jeton invalide` (jeton falsifié ou expiré, salon fermé ou expiré, participant sorti), `Lien de lecture invalide ou expiré` (route `/stream`) |
| `403` | `Requête d'un autre site refusée` (`POST /library` avec `Sec-Fetch-Site: cross-site`), `Mot de passe actuel incorrect` (`POST /auth/password`, `DELETE /auth/me`), `Action réservée à l'hôte du salon` (`X-Host-Token` absent ou faux) |
| `404` | `Élément inconnu` (élément de bibliothèque inexistant ou d'un autre compte), `Salon inconnu` (mauvais code à l'entrée), `Média inconnu` (inexistant, appartenant à un autre salon, ou identifiant invalide), `Ressource inconnue` (route `/api` inexistante) |
| `409` | `Ce pseudo est déjà pris` (`POST /auth/register`), `Salon complet`, `Média local : aucun fichier à télécharger sur le serveur` |
| `413` | `Bibliothèque pleine (2 Go par compte) : supprimez des éléments` (`POST /library`), `Corps de requête trop volumineux` (corps JSON de plus de 1 Mo) |
| `415` | `Corps JSON requis` (`POST`, `PATCH` ou `DELETE` sur `/auth/*` avec un autre type de contenu) |
| `416` | `Plage demandée hors du fichier` (`GET /media/:id/stream` avec un en-tête `Range` au-delà de la taille ; `Content-Range: bytes */taille`) |
| `429` | `Trop de tentatives, réessayez plus tard` (codes erronés), `Trop de salons créés, réessayez plus tard`, `Trop de tentatives de connexion, réessayez dans quelques minutes`, `Trop d'inscriptions depuis cette adresse, réessayez plus tard` |
| `507` | `Espace de stockage gratuit épuisé : supprimez des médias du salon ou réessayez plus tard.` (`POST /media` : disque plein, ou quota du stockage atteint) |
| `500` | `Erreur interne du serveur` (erreur inattendue, détail dans les logs uniquement), `Métadonnée supprimée, mais fichier non supprimé` (`DELETE /media/:id`) |
