# Protocole de synchronisation

Ce document décrit le canal temps réel d'un salon : état partagé, messages,
tolérances, règles de conflit et de buffering. Le contrat HTTP est dans
[API_CONTRACT.md](API_CONTRACT.md).

Code : `backend/src/realtime.js` et `backend/src/sync/` côté serveur,
`frontend/src/app/shared/sync/`, `shared/services/sync.service.ts` et
`components/sync-player/` côté client.

## Principe

Le serveur est la **seule source de vérité**. Un clic sur lecture, pause ou
déplacement n'agit pas sur le lecteur local : il envoie une **commande**. Le
serveur l'horodate avec son horloge, lui donne un numéro de version, puis
diffuse le nouvel état à **tout le salon, émetteur compris**. Les lecteurs
n'appliquent que cet état partagé : tout le monde suit la même ligne de temps.

## Connexion

- Transport : Socket.IO, sur le même serveur HTTP que l'API (chemin
  `/socket.io`).
- Authentification : le **jeton de salon** est envoyé dans la poignée de main
  (`auth: { token }`). Sans jeton valide (signature, expiration, salon existant,
  participant non sorti), la connexion est refusée avec l'erreur
  `Salon fermé ou jeton invalide`.
- Le salon d'une connexion vient du jeton vérifié, jamais d'un message du
  client : une connexion ne peut agir que sur son propre salon. L'expiration du
  jeton est revérifiée à chaque commande.

## État partagé

```ts
interface PlaybackState {
  mediaId: string;
  paused: boolean;
  position: number;   // secondes, valable à `updatedAt`
  rate: number;       // vitesse de lecture, normalement 1
  updatedAt: number;  // horloge du serveur, en ms
  version: number;    // augmente à chaque changement
}
```

Position où chaque client doit se trouver :

```text
attendu = paused ? position : position + (serverNow() - updatedAt) / 1000 * rate
```

Quand aucun média n'est chargé, `playback` vaut `null`.

## Messages

### Serveur → client

| Événement | Contenu | Quand |
|---|---|---|
| `room:state` | `{ version, playback, waitingFor, participants, serverTime }` | Juste après chaque connexion : un arrivant tardif démarre à la bonne position. |
| `playback:state` | `{ version, playback, waitingFor, action, by }` | À chaque changement. `action` : `load`, `play`, `pause`, `seek`, `ended`, `buffering`, `resume`, `unload`. `by` : `{ id, name }` de l'auteur, ou `null` si le serveur a agi seul. |
| `room:participants` | `[{ id, name, account }]` | Liste des participants connectés, à chaque arrivée ou départ. `account` : entré dans le salon avec un compte (badge ✓), vérifié par le serveur. |
| `media:changed` | - | Un média a été ajouté ou supprimé : recharger la liste. |
| `chat:history` | `[{ id, from: { id, name }, text, at }]` | À chaque connexion : les 200 derniers messages de la discussion du salon (en mémoire, vidés au redémarrage du serveur). |
| `chat:message` | `{ id, from: { id, name }, text, at }` | Nouveau message de la discussion. `from` vient du jeton de l'auteur, `at` est l'heure du serveur ; le texte est affiché comme du texte, jamais comme du HTML. En plein écran, le lecteur l'affiche quelques secondes par-dessus la vidéo. |
| `room:updated` | `Room` | L'hôte a changé le code du salon. |
| `room:closed` | `{ reason }` | Le salon n'est plus accessible, puis la connexion est fermée. `reason` : `closed` (fermé par l'hôte ou expiré), `left` (ce participant a quitté le salon, par exemple dans un autre onglet du même navigateur), `expired` (jeton de salon expiré). |

### Client → serveur

| Événement | Contenu | Réponse |
|---|---|---|
| `clock:ping` | accusé de réception | `{ serverTime }` |
| `playback:command` | une commande (ci-dessous) + accusé de réception | `{ ok: true }` ou `{ ok: false, message }` |
| `buffer:start` | - | Le lecteur est bloqué depuis plus de 0,5 s. |
| `chat:image` | `{ data, caption }` + accusé de réception | Image dans la discussion : `data` binaire (PNG, JPEG, WebP ou GIF reconnu d'après ses octets, 2 Mo au plus ; le navigateur réduit les photos à 1280 px avant l'envoi), `caption` facultative (500 caractères). Refus : `Image refusée : PNG, JPEG, WebP ou GIF de 2 Mo au plus`, ou l'anti-spam (commun aux messages). Diffusée en `chat:message` avec `image: { type, size, data }`. Le salon garde 10 Mo d'images au plus dans son historique : au-delà, les plus anciennes deviennent `image: { type, size, expired: true }` (sans les octets). Les messages Socket.IO peuvent faire 3 Mo. |
| `chat:send` | texte + accusé de réception | Discussion : `{ ok: true }`, ou `{ ok: false, message }` (`Message vide ou trop long (500 caractères maximum)`, `Trop de messages, patientez un instant` au-delà de 5 messages en 5 s). Le message accepté est diffusé à tout le salon en `chat:message`. |
| `p2p:signal` | `{ to, data }` | Partage direct : message de signalisation WebRTC (`data` : `{ sdp }` ou `{ candidate }`, 64 Ko au plus) pour le participant `to` du même salon. Le serveur le relaie tel quel en `p2p:signal` `{ from, data }` vers ce seul participant ; jamais vers un autre salon ni vers l'émetteur. |
| `buffer:end` | - | Le lecteur peut de nouveau lire. |

Commandes :

| Commande | Effet |
|---|---|
| *(actions hors de nos contrôles)* | Le lecteur n'affiche pas les contrôles du navigateur : ses propres boutons, le clic sur l'image et le clavier envoient directement `play`, `pause` ou `seek`. L'élément peut encore changer sans eux (touche multimédia, casque, menu du navigateur) ; on ne voit alors que les événements `play`, `pause` et `seeked` : le lecteur marque chaque action qu'il fait lui-même (appliquer l'état, corriger la dérive) et traite toutes les autres comme des actions de l'utilisateur. 250 ms après la fin du geste, il envoie au salon `seek`, puis `play` ou `pause`, pour ce qui diffère de l'état partagé (un saut à moins de 0,5 s de la position du salon est ignoré). Pendant ce temps et jusqu'à la réponse (1 s au plus), il ne ramène pas le lecteur à l'ancien état. |
| `{ type: "load", mediaId, autoplay? }` | Charge un média du salon, en pause à 0 s. Refusée (`Média inconnu`) si le média n'appartient pas au salon. Avec `autoplay: true` (envoyé par l'interface), le salon attend que chaque participant connecté l'ait chargé : il les met tous dans `waitingFor` et applique la règle 6 (chacun envoie `buffer:end` dès que son lecteur peut lire, 45 s au plus chacun), puis démarre (`action: "resume"`). `autoplay` est ignoré pour un média local, qui reste en pause : chacun doit d'abord choisir sa copie. Un média local (`source: "local"`) se charge de la même façon : le protocole ne change pas, chaque participant applique l'état à sa propre copie dès qu'il l'a choisie. Tant qu'il ne l'a pas choisie, il n'a pas de lecteur, ne signale aucun blocage et ne retient donc pas le salon ; il rejoint la position partagée en choisissant son fichier. |
| `{ type: "play" }` | Lecture à partir de la position courante. |
| `{ type: "pause" }` | Pause à la position attendue à l'heure du serveur. |
| `{ type: "seek", position }` | Déplace tout le salon. L'état lecture/pause est conservé. Refusée (`Position invalide`) si `position` n'est pas un nombre fini positif. |
| `{ type: "ended", version, position }` | Fin du média : le salon passe en pause. Seul le premier signalement, émis pour la version courante, est pris en compte. |

## Règles

1. **Décalage d'horloge.** À chaque connexion, le client envoie 5 `clock:ping` et
   garde la mesure dont l'aller-retour est le plus court (méthode de type NTP) :
   `offset = serverTime + allerRetour / 2 - heureDeRéception`, puis
   `serverNow() = Date.now() + offset`.
2. **Les commandes passent par le serveur.** Les clients n'appliquent que l'état
   diffusé, y compris pour leurs propres clics.
3. **Messages périmés.** Un client écarte un `playback:state` dont la version est
   inférieure à celle qu'il connaît. À version égale, seule la liste d'attente
   (`waitingFor`) est mise à jour. Un `room:state` est toujours accepté : après un
   redémarrage du serveur, les versions repartent de 0.
4. **Correction de la dérive**, environ une fois par seconde pendant la lecture :

   | Écart avec la position attendue | Action |
   |---|---|
   | moins de 0,1 s | rien |
   | de 0,1 s à 1 s | vitesse × 1,05 (en retard) ou × 0,95 (en avance), jusqu'à revenir sous 0,03 s |
   | plus de 1 s | saut à la position attendue |

   En pause, le lecteur est recalé dès que l'écart dépasse 0,05 s.
5. **Pas de boucle d'écho.** Le lecteur n'a pas les contrôles natifs du
   navigateur. Ses boutons, le clic sur l'image et le clavier envoient des
   commandes ; les événements `play`, `pause` et `seeked` provoqués par le
   lecteur lui-même ne sont jamais renvoyés au serveur (voir « actions hors
   de nos contrôles »).
6. **Buffering : le salon attend le participant le plus lent.**
   - Un blocage de moins de 0,5 s est ignoré (il y en a après chaque lecture et
     chaque saut).
   - Le client n'envoie `buffer:end` qu'avec assez d'avance en mémoire : 8 s,
     doublées à chaque blocage rapproché (moins d'une minute après le
     précédent) jusqu'à 30 s ; ou la fin du média chargée ; ou le navigateur
     qui ne télécharge plus ; et au plus 40 s après `buffer:start`. Sinon, sur
     une connexion juste assez rapide, le salon repartirait avec une fraction de
     seconde et se rebloquerait aussitôt.
   - Au-delà, le client envoie `buffer:start`. Le serveur met le salon en pause
     (`action: "buffering"`) et note qui il attend (`waitingFor`).
   - Quand tous ont envoyé `buffer:end`, le serveur relance la lecture
     (`action: "resume"`).
   - **Limite de 45 s.** Un participant encore bloqué après 45 s ne retient plus
     le salon, qui repart sans lui. Ses nouveaux `buffer:start` sont ignorés
     jusqu'à son prochain `buffer:end` ; la correction de dérive le ramène
     ensuite à la bonne position.
   - Un participant qui se déconnecte est retiré de la liste d'attente.
   - Pendant l'attente : `pause` annule la reprise automatique, `play` relance
     tout de suite (les participants bloqués rattraperont seuls), `seek` déplace
     le salon qui continue d'attendre.
   - Une pause décidée par un participant n'attend personne : les `buffer:start`
     sont alors ignorés.
7. **Lecture automatique.** Les navigateurs bloquent la lecture avec son tant
   que l'utilisateur n'a pas interagi avec la page. Si `play()` est refusé (par
   exemple après un rechargement), le lecteur affiche un bouton « Cliquer pour
   rejoindre la lecture du salon » et ne signale pas de buffering.
8. **Tout le monde contrôle la lecture, tout le monde suit.** Chaque changement
   affiche une notice indiquant son auteur (« Alex est allé à 12:34 »). Si deux
   commandes se croisent, la dernière reçue par le serveur gagne.
9. **Arrivants tardifs.** `room:state` donne l'état courant dès la connexion.
10. **Salon vide.** Quand plus personne n'est connecté, la lecture passe en pause
    à la position courante.

## Reconnexion

À chaque (re)connexion du WebSocket, la page du salon relit le salon par
`GET /rooms/current` : un changement de code (`room:updated`) survenu pendant
la connexion ou une coupure est ainsi rattrapé.

## Partage direct (P2P)

Un média `source: "p2p"` reste sur l'appareil de celui qui le partage
(`owner`). Le spectateur ouvre une connexion WebRTC vers lui (offre, réponse
et candidats ICE relayés par `p2p:signal` ; serveur STUN public de Google ;
pas de TURN), puis un canal de données fiable et ordonné. Son lecteur charge
`/p2p-stream/<média>?page=<page>` : le service worker `p2p-sw.js` transforme
chaque requête Range en demande d'octets sur le canal (`info`, puis `range`
de 4 Mo au plus) et répond `206 Partial Content` dès le début de la plage ;
les octets suivent au fil de l'eau, la vidéo démarre donc vite même sur une
connexion lente. La lecture, la mise en mémoire tampon, les sauts et la
synchronisation sont ensuite ceux d'un fichier en ligne, en qualité d'origine.

Sur le canal, celui qui partage répond `begin`, envoie des morceaux binaires
de 64 Ko précédés du numéro de la demande (4 octets), puis `end`. Plusieurs
plages peuvent être en cours : la plus récente est servie d'abord (un saut
n'attend pas la fin de la plage précédente), une plage abandonnée par le
lecteur est annulée (`cancel`), et 256 Ko au plus attendent dans le canal
(contre-pression). Le spectateur ne juge la connexion coupée que si plus aucun
octet n'arrive pendant 30 s : il l'explique et propose de réessayer. Sans
connexion directe possible (réseau trop strict), après 15 s, le lecteur
l'explique aussi. Le fichier ne passe jamais par le serveur ni par le stockage.

**Téléchargement direct.** Un participant peut télécharger le fichier d'un
autre (partage direct, ou fichier local que celui-ci a ajouté ou choisi pendant
la session), par le même canal de données : la page ouvre
`/p2p-download/<média>?page=<page>&name=<nom>` dans un cadre caché ; le service
worker demande le fichier plage après plage (`range` avec `low: true`) et le
transmet au navigateur en pièce jointe, au fil de l'eau (rien en mémoire).
Celui qui partage sert toujours d'abord les demandes de lecture, puis celles de
faible priorité : regarder et télécharger en même temps ne fait pas hacher la
lecture. Rien ne passe par le serveur ni par le stockage.

**Plusieurs onglets.** Un participant qui a le salon ouvert dans plusieurs
onglets reçoit les messages `p2p:signal` dans chacun. L'offre porte donc le
média voulu (`mediaId`, ou `live.mediaId` en qualité adaptée) : seul l'onglet
qui le partage répond ; les autres répondent `error: "not-shared"`. Le
spectateur ignore cette erreur si une réponse arrive dans les 3 s ; sinon, il
explique que le fichier n'est plus partagé.

**Qualité adaptée (diffusion).** Au choix de chaque spectateur, au lieu du
fichier : le navigateur de celui qui partage capture ce que joue son propre
lecteur (`captureStream`, `mozCaptureStream` dans Firefox) et l'envoie par une
connexion WebRTC audio/vidéo ; la résolution suit le débit. Signalisation :
mêmes messages `p2p:signal`, dont `data` porte en plus
`live: { mediaId, by: "viewer" | "sharer" }` à côté de `sdp`, `candidate` ou
`error: "not-shared"`. Le spectateur envoie l'offre (réception seule). Le
lecteur de celui qui partage suit l'état du salon comme d'habitude ; chez le
spectateur, le lecteur ne fait que lire ou mettre en pause (pas de saut ni de
correction de dérive : l'image est déjà synchronisée), affiche la position du
salon, et se dit prêt pour le lancement automatique dès la connexion établie.
Les commandes de tous restent celles du salon (`playback:command`).

## Limites connues

- L'état des salons est **en mémoire** : il convient à une seule instance de
  serveur et se perd à chaque redémarrage (les lecteurs repartent sans média
  chargé, il suffit d'en choisir un).
- La tolérance visée est de **0,5 s** entre participants distants. La
  synchronisation au niveau de l'échantillon, pour plusieurs enceintes dans une
  même pièce, n'est pas un objectif.
- Le serveur ne connaît pas la durée des médias : il s'appuie sur le
  signalement `ended` des lecteurs.
