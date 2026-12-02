import assert from 'node:assert/strict';
import path from 'node:path';
import test, { before, describe } from 'node:test';
import { MEDIA, REAL_FILES, bytesOf, client, named, sha256 } from './helpers.js';

/*
 * Formats de fichiers : chaque fichier du manifeste (docker/media/manifest.mjs)
 * est envoyé au vrai serveur avec le type MIME que le navigateur enverrait.
 * On vérifie ce qui est accepté ou refusé, puis, pour ce qui est accepté, que
 * les octets relus par l'URL de lecture sont EXACTEMENT ceux envoyés (somme
 * SHA-256), avec des requêtes Range correctes, et que le nom d'origine survit
 * (accents, emoji, espaces, guillemets).
 */

const app = client();
let host;

before(async () => {
  host = await app.createRoom('Alex');
});

// Les images de la discussion ne sont pas des médias de salon : elles ont leurs propres tests.
const media = MEDIA.filter((entry) => entry.group !== 'chat');
const accepted = media.filter((entry) => entry.expect === 'upload' || entry.expect === 'broken');
const refused = media.filter((entry) => entry.expect === 'reject' || entry.expect === 'convert');

describe('formats acceptés : envoi, lecture, téléchargement', () => {
  for (const entry of accepted) {
    test(`${entry.file} (${entry.mime}) : envoyé, listé, relu à l’identique`, async () => {
      const bytes = bytesOf(entry);
      const response = await app.uploadMedia(host.token, entry, {}, bytes);
      assert.equal(response.status, 201, await response.clone().text());
      const media = await response.json();

      assert.equal(media.source, 'upload');
      assert.equal(media.kind, entry.kind);
      assert.equal(media.mimeType, entry.mime);
      assert.equal(media.size, bytes.length);
      assert.equal(media.originalName, path.basename(entry.file), 'le nom d’origine est gardé tel quel');
      assert.equal(media.duration, null);
      assert.equal(media.addedBy.name, 'Alex');
      assert.equal(JSON.stringify(media).includes('storageKey'), false, 'jamais de clé de stockage');

      // Le média est dans la liste du salon.
      assert.ok((await app.mediaList(host.token)).some((item) => item.id === media.id));

      // Lecture complète : les octets sont identiques.
      const full = await app.stream(host.token, media.id);
      assert.equal(full.status, 200);
      assert.equal(full.headers.get('accept-ranges'), 'bytes');
      assert.equal(full.headers.get('content-type'), entry.mime);
      assert.equal(sha256(Buffer.from(await full.arrayBuffer())), sha256(bytes));

      // Téléchargement : l'URL existe et nomme le fichier.
      const download = await app.json('GET', `/api/media/${media.id}/download`, { token: host.token });
      assert.equal(download.status, 200);
      const { url } = await download.json();
      const attachment = await fetch(app.base + url);
      assert.match(attachment.headers.get('content-disposition') ?? '', /^attachment;/);
      const encoded = /filename\*=UTF-8''(.+)$/.exec(attachment.headers.get('content-disposition'))?.[1];
      assert.equal(decodeURIComponent(encoded), path.basename(entry.file), 'le téléchargement garde le nom d’origine');
      await attachment.arrayBuffer();

      // Suppression : le média et ses octets disparaissent.
      assert.equal((await app.json('DELETE', `/api/media/${media.id}`, { token: host.token })).status, 204);
      assert.equal((await app.json('GET', `/api/media/${media.id}/url`, { token: host.token })).status, 404);
    });
  }
});

describe('formats refusés par le serveur', () => {
  for (const entry of refused) {
    test(`${entry.file} (${entry.mime || 'sans type'}) : 400 « Format de média non accepté », rien n’est gardé`, async () => {
      const before = (await app.mediaList(host.token)).length;
      const response = await app.uploadMedia(host.token, entry);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).message, 'Format de média non accepté');
      assert.equal((await app.mediaList(host.token)).length, before);
    });
  }
});

describe('requêtes Range (lecture partielle, déplacement dans la vidéo)', () => {
  let media;
  let bytes;
  before(async () => {
    const entry = named('clip-h264-720p.mp4');
    bytes = bytesOf(entry);
    media = await (await app.uploadMedia(host.token, entry, {}, bytes)).json();
  });

  const ranged = async (range) => {
    const response = await app.stream(host.token, media.id, range);
    return { response, body: Buffer.from(await response.arrayBuffer()) };
  };

  test('début du fichier : 206 et le bon Content-Range', async () => {
    const { response, body } = await ranged('bytes=0-99');
    assert.equal(response.status, 206);
    assert.equal(response.headers.get('content-range'), `bytes 0-99/${bytes.length}`);
    assert.deepEqual(body, bytes.subarray(0, 100));
  });

  test('milieu du fichier (un « seek »)', async () => {
    const { response, body } = await ranged('bytes=1000000-1099999');
    assert.equal(response.status, 206);
    assert.equal(body.length, 100_000);
    assert.deepEqual(body, bytes.subarray(1_000_000, 1_100_000));
  });

  test('« bytes=N- » : jusqu’à la fin ; « bytes=-N » : les N derniers octets', async () => {
    const tail = await ranged(`bytes=${bytes.length - 500}-`);
    assert.equal(tail.response.status, 206);
    assert.deepEqual(tail.body, bytes.subarray(bytes.length - 500));

    const last = await ranged('bytes=-64');
    assert.equal(last.response.status, 206);
    assert.deepEqual(last.body, bytes.subarray(bytes.length - 64));
  });

  test('au-delà de la fin : 416', async () => {
    const { response } = await ranged(`bytes=${bytes.length + 10}-`);
    assert.equal(response.status, 416);
  });

  test('plusieurs lectures partielles mises bout à bout redonnent le fichier', async () => {
    const parts = [];
    const step = Math.ceil(bytes.length / 7);
    for (let start = 0; start < bytes.length; start += step) {
      const { response, body } = await ranged(`bytes=${start}-${Math.min(start + step, bytes.length) - 1}`);
      assert.equal(response.status, 206);
      parts.push(body);
    }
    assert.equal(sha256(Buffer.concat(parts)), sha256(bytes));
  });
});

describe('cas limites des noms et des contenus', () => {
  test('titre fourni : il remplace le nom du fichier ; sinon le nom du fichier sert de titre', async () => {
    const entry = named('tone.mp3');
    const titled = await (await app.uploadMedia(host.token, entry, { title: 'Mon titre ✨' })).json();
    assert.equal(titled.title, 'Mon titre ✨');
    const untitled = await (await app.uploadMedia(host.token, entry, { title: '' })).json();
    assert.equal(untitled.title, 'tone.mp3');
  });

  test('nom piégé « ../../etc/passwd.mp3 » : jamais utilisé comme chemin, le fichier se relit normalement', async () => {
    const entry = named('tone.mp3');
    const bytes = bytesOf(entry);
    const form = new FormData();
    form.append('title', 'piège');
    form.append('file', new Blob([bytes], { type: 'audio/mpeg' }), '../../etc/passwd.mp3');
    const response = await fetch(`${app.base}/api/media`, {
      method: 'POST',
      headers: { authorization: `Bearer ${host.token}` },
      body: form,
    });
    assert.equal(response.status, 201);
    const media = await response.json();
    const full = await app.stream(host.token, media.id);
    assert.equal(sha256(Buffer.from(await full.arrayBuffer())), sha256(bytes));
  });

  test('type MIME menti : le serveur suit le type annoncé (kind), il ne lit pas le contenu', async () => {
    // Un MP3 annoncé « video/mp4 » : accepté, rangé comme vidéo. Le lecteur du
    // navigateur est le seul à savoir que ce n’est pas une vidéo (voir les tests de navigateur).
    const mp3 = named('tone.mp3');
    const response = await app.uploadMedia(host.token, { ...mp3, mime: 'video/mp4' });
    assert.equal(response.status, 201);
    assert.equal((await response.json()).kind, 'video');
  });

  test('envoi sans fichier : 400 « Fichier requis »', async () => {
    const response = await fetch(`${app.base}/api/media`, {
      method: 'POST',
      headers: { authorization: `Bearer ${host.token}` },
      body: new FormData(),
    });
    assert.equal(response.status, 400);
    assert.equal((await response.json()).message, 'Fichier requis');
  });

  test('titre de 5000 caractères : refusé ou raccourci, jamais une erreur 500', async () => {
    const response = await app.uploadMedia(host.token, named('tone.mp3'), { title: 'x'.repeat(5000) });
    assert.ok(response.status < 500, `statut ${response.status}`);
  });

  test('un dossier d’origine est gardé ; un nom de dossier vide est ignoré', async () => {
    const entry = named('tone.mp3');
    const inFolder = await (await app.uploadMedia(host.token, entry, { folder: 'Mon dossier' })).json();
    assert.equal(inFolder.folder, 'Mon dossier');
    const without = await (await app.uploadMedia(host.token, entry, { folder: '   ' })).json();
    assert.equal(without.folder, null);
  });
});

describe('fichiers réels téléchargés à la main (s’ils sont dans TestFiles)', () => {
  for (const real of REAL_FILES) {
    test(`${real.file}`, async (t) => {
      let bytes;
      try {
        bytes = bytesOf(real);
      } catch {
        return t.skip('fichier absent de TestFiles');
      }
      const entry = { ...real, file: real.file };
      const response = await app.uploadMedia(host.token, entry, {}, bytes);
      if (real.expect === 'convert') {
        // Un MKV brut n’est jamais accepté : le navigateur le convertit d’abord.
        assert.equal(response.status, 400);
        return;
      }
      assert.equal(response.status, 201);
      const media = await response.json();
      const full = await app.stream(host.token, media.id);
      assert.equal(sha256(Buffer.from(await full.arrayBuffer())), sha256(bytes));
    });
  }
});
