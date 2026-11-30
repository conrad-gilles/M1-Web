/*
 * Service worker du partage direct (P2P).
 *
 * Le lecteur vidéo charge /p2p-stream/<média>?page=<page> et demande des
 * plages d'octets (en-tête Range), comme auprès d'un serveur ordinaire. Ce
 * service worker transmet chaque demande à la page (P2pService), qui va
 * chercher ces octets chez le participant qui partage le fichier (WebRTC).
 * La réponse « 206 Partial Content » part dès le début de la plage et les
 * octets suivent au fil de l'eau : même sur une connexion lente, la vidéo
 * démarre vite. Si le lecteur abandonne la requête, la page est prévenue
 * (`cancel`) et celui qui partage arrête d'envoyer cette plage.
 *
 * Messages de la page, sur le port de chaque demande :
 *   { skip } ce n'est pas elle · { accept } c'est elle · { begin } · { chunk } · { end } · { error }
 */
const PREFIX = "/p2p-stream/";
/** Une page doit dire « c'est moi » ou « pas moi » dans ce délai. */
const HANDSHAKE_MS = 10_000;

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
// Page chargée sans service worker (rechargement forcé) : elle demande à être prise en charge.
self.addEventListener("message", (event) => {
  if (event.data?.type === "p2p-claim") event.waitUntil(self.clients.claim());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(PREFIX)) return;
  event.respondWith(serve(event, url));
});

/** « bytes=500-999 » -> { start: 500, end: 999 } ; « bytes=500- » -> fin ouverte. */
function parseRange(header) {
  const match = /^bytes=(\d+)-(\d*)$/.exec(header ?? "bytes=0-");
  if (!match) return { start: 0, end: null };
  return { start: Number(match[1]), end: match[2] === "" ? null : Number(match[2]) };
}

function rangeHeaders(info) {
  return {
    "Content-Type": info.mime,
    "Content-Length": String(info.end - info.start + 1),
    "Content-Range": `bytes ${info.start}-${info.end}/${info.total}`,
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
  };
}

/**
 * Demande les octets à une page. Résout avec la réponse à donner au lecteur,
 * ou null si ce n'est pas cette page qui lit ce média.
 */
function ask(client, request) {
  return new Promise((resolve) => {
    const { port1: port, port2 } = new MessageChannel();
    let state = "waiting"; // waiting -> accepted -> streaming -> done
    let controller = null;
    const stop = () => {
      state = "done";
      port.close();
    };
    const handshake = setTimeout(() => {
      if (state !== "waiting") return;
      stop();
      resolve(null);
    }, HANDSHAKE_MS);

    port.onmessage = ({ data: message = {} }) => {
      if (state === "waiting") {
        clearTimeout(handshake);
        if (message.skip) {
          stop();
          return resolve(null);
        }
        state = "accepted";
        if (message.accept) return;
      }
      if (state === "accepted") {
        if (message.error) {
          stop();
          return resolve(new Response(`Partage direct : ${message.error}`, { status: 502 }));
        }
        if (message.body) {
          // Page d'une version précédente : plage entière d'un coup.
          stop();
          return resolve(new Response(message.body, { status: 206, headers: rangeHeaders(message) }));
        }
        if (message.begin) {
          state = "streaming";
          const body = new ReadableStream({
            start(streamController) {
              controller = streamController;
            },
            cancel() {
              // Le lecteur abandonne cette requête (déplacement, changement de média).
              if (state === "done") return;
              port.postMessage({ cancel: true });
              stop();
            },
          });
          resolve(new Response(body, { status: 206, headers: rangeHeaders(message.begin) }));
        }
        return;
      }
      if (state === "streaming") {
        if (message.chunk) controller.enqueue(new Uint8Array(message.chunk));
        else if (message.end) {
          stop();
          controller.close();
        } else if (message.error) {
          stop();
          controller.error(new Error(`Partage direct : ${message.error}`));
        }
      }
    };
    client.postMessage({ type: "p2p-range", ...request }, [port2]);
  });
}

async function serve(event, url) {
  const mediaId = decodeURIComponent(url.pathname.slice(PREFIX.length));
  const page = url.searchParams.get("page");
  const { start, end } = parseRange(event.request.headers.get("range"));

  // La page qui a fait la requête d'abord, les autres ensuite.
  const pages = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  const own = event.clientId ? pages.find((client) => client.id === event.clientId) : undefined;
  const ordered = own ? [own, ...pages.filter((client) => client !== own)] : pages;
  for (const client of ordered) {
    const response = await ask(client, { mediaId, page, start, end });
    if (response) return response;
  }
  return new Response("Partage direct : page introuvable", { status: 404 });
}
