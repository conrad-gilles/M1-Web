/*
 * Fichiers de test : UNE seule liste, lue par le générateur (generate.mjs, qui
 * les fabrique avec FFmpeg dans un conteneur) et par les tests (API et
 * navigateur), pour que « ce qui existe » et « ce qu'on attend » ne se
 * contredisent jamais.
 *
 * Chaque entrée :
 *   file     nom du fichier dans le dossier TestFiles (sous-dossiers permis)
 *   group    famille, pour choisir les fichiers d'un test
 *   kind     "audio" | "video" | null (fichier qui n'est pas un média)
 *   mime     type MIME que le navigateur envoie pour ce nom de fichier
 *   expect   ce que l'application doit faire :
 *              "upload"   envoi accepté tel quel, lisible par un navigateur
 *              "convert"  converti en MP4 dans le navigateur avant l'envoi
 *              "image"    image acceptée par la discussion (pas un média)
 *              "reject"   refusé (le formulaire, puis le serveur)
 *              "broken"   accepté par le serveur (le type MIME est bon) mais
 *                         illisible : le lecteur doit le dire
 *   duration durée attendue en secondes (médias valides)
 *   make     comment le fabriquer (voir generate.mjs)
 *
 * Les fichiers réels téléchargés à la main (mp4, mkv…) ne sont pas ici : ils
 * sont lus tels quels dans TestFiles par les tests « fichiers réels ».
 */

const SEC = 6;
const TONE = (freq = 440) => ['-f', 'lavfi', '-i', `sine=frequency=${freq}:beep_factor=4:duration=${SEC}`];
const PICTURE = ['-f', 'lavfi', '-i', `testsrc2=size=320x180:rate=25:duration=${SEC}`];
const H264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
const AAC = ['-c:a', 'aac', '-b:a', '96k'];
const MP3 = ['-c:a', 'libmp3lame', '-b:a', '96k'];

/** Image + son : testsrc2 et un bip, pendant SEC secondes. */
const clip = (...output) => ({ ffmpeg: [...PICTURE, ...TONE(), ...output, '-t', String(SEC)] });

const audio = (file, mime, ...output) => ({
  file,
  group: 'audio',
  kind: 'audio',
  mime,
  expect: 'upload',
  duration: SEC,
  make: { ffmpeg: [...TONE(), ...output, '-t', String(SEC)] },
});

/** Même fichier audio, mais d'un format que le serveur n'accepte pas. */
const rejected = (entry) => ({ ...entry, group: 'unsupported', expect: 'reject' });

export const MEDIA = [
  // --- Audio accepté par le serveur ---------------------------------------------
  audio('tone.mp3', 'audio/mpeg', '-c:a', 'libmp3lame', '-b:a', '128k'),
  audio('tone.wav', 'audio/wav', '-c:a', 'pcm_s16le', '-ar', '44100', '-ac', '2'),
  audio('tone.ogg', 'audio/ogg', '-c:a', 'libvorbis', '-q:a', '4'),
  audio('tone-opus.ogg', 'audio/ogg', '-c:a', 'libopus', '-b:a', '64k', '-f', 'ogg'),
  audio('tone.m4a', 'audio/mp4', '-c:a', 'aac', '-b:a', '128k', '-f', 'ipod'),
  audio('tone-mono-8khz.wav', 'audio/wav', '-c:a', 'pcm_u8', '-ar', '8000', '-ac', '1'),
  audio('tone-320k.mp3', 'audio/mpeg', '-c:a', 'libmp3lame', '-b:a', '320k'),
  audio('TONE-UPPERCASE.MP3', 'audio/mpeg', '-c:a', 'libmp3lame', '-b:a', '128k'),
  {
    file: 'noms/été ünïcödé 日本語 🎵 – tone.mp3',
    group: 'names',
    kind: 'audio',
    mime: 'audio/mpeg',
    expect: 'upload',
    duration: SEC,
    make: { copy: 'tone.mp3' },
  },
  {
    file: "noms/spaces & (parens) 'quotes' #hash %percent.mp3",
    group: 'names',
    kind: 'audio',
    mime: 'audio/mpeg',
    expect: 'upload',
    duration: SEC,
    make: { copy: 'tone.mp3' },
  },
  {
    file: `noms/${'très-long-'.repeat(11)}.mp3`,
    group: 'names',
    kind: 'audio',
    mime: 'audio/mpeg',
    expect: 'upload',
    duration: SEC,
    make: { copy: 'tone.mp3' },
  },
  {
    file: 'long-music-8min.wav',
    group: 'large',
    kind: 'audio',
    mime: 'audio/wav',
    expect: 'upload',
    duration: 480,
    make: {
      ffmpeg: ['-f', 'lavfi', '-i', 'sine=frequency=300:duration=480', '-c:a', 'pcm_s16le', '-ar', '22050', '-ac', '1'],
    },
  },

  // --- Vidéo acceptée par le serveur --------------------------------------------
  { file: 'clip-h264-aac.mp4', group: 'video', kind: 'video', mime: 'video/mp4', expect: 'upload', duration: SEC,
    make: clip(...H264, ...AAC, '-movflags', '+faststart') },
  { file: 'clip-h264-noaudio.mp4', group: 'video', kind: 'video', mime: 'video/mp4', expect: 'upload', duration: SEC,
    make: { ffmpeg: [...PICTURE, ...H264, '-an', '-movflags', '+faststart', '-t', String(SEC)] } },
  { file: 'clip-h264-720p.mp4', group: 'video', kind: 'video', mime: 'video/mp4', expect: 'upload', duration: 10,
    make: { ffmpeg: ['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=10', ...TONE(), ...H264, '-crf', '28', ...AAC, '-t', '10'] } },
  { file: 'clip-h264-portrait.mp4', group: 'video', kind: 'video', mime: 'video/mp4', expect: 'upload', duration: SEC,
    make: { ffmpeg: ['-f', 'lavfi', '-i', `testsrc2=size=180x320:rate=25:duration=${SEC}`, ...TONE(), ...H264, ...AAC, '-t', String(SEC)] } },
  { file: 'clip-vp8-vorbis.webm', group: 'video', kind: 'video', mime: 'video/webm', expect: 'upload', duration: SEC,
    make: clip('-c:v', 'libvpx', '-b:v', '300k', '-c:a', 'libvorbis') },
  { file: 'clip-vp9-opus.webm', group: 'video', kind: 'video', mime: 'video/webm', expect: 'upload', duration: SEC,
    make: clip('-c:v', 'libvpx-vp9', '-b:v', '300k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus') },
  { file: 'clip-theora-vorbis.ogv', group: 'video', kind: 'video', mime: 'video/ogg', expect: 'upload', duration: SEC,
    make: clip('-c:v', 'libtheora', '-q:v', '5', '-c:a', 'libvorbis') },
  { file: 'big-video-720p-60s.mp4', group: 'large', kind: 'video', mime: 'video/mp4', expect: 'upload', duration: 60,
    make: { ffmpeg: ['-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30:duration=60', ...TONE(), ...H264, '-crf', '30', ...AAC, '-t', '60'] } },
  // MP4 valide mais en H.265 : le serveur l'accepte, beaucoup de navigateurs ne le lisent pas.
  { file: 'clip-hevc.mp4', group: 'undecodable', kind: 'video', mime: 'video/mp4', expect: 'broken', duration: SEC,
    make: clip('-c:v', 'libx265', '-preset', 'ultrafast', '-tag:v', 'hvc1', '-x265-params', 'log-level=error', ...AAC) },

  // --- Vidéo convertie en MP4 dans le navigateur ---------------------------------
  { file: 'clip-h264-aac.mkv', group: 'convert', kind: 'video', mime: 'video/x-matroska', expect: 'convert', duration: SEC,
    make: clip(...H264, ...AAC) },
  { file: 'clip-vp9-opus.mkv', group: 'convert', kind: 'video', mime: 'video/x-matroska', expect: 'convert', duration: SEC,
    make: clip('-c:v', 'libvpx-vp9', '-b:v', '300k', '-deadline', 'realtime', '-cpu-used', '8', '-c:a', 'libopus') },
  { file: 'clip-two-audio-tracks.mkv', group: 'convert', kind: 'video', mime: 'video/x-matroska', expect: 'convert', duration: SEC,
    make: { ffmpeg: [...PICTURE, ...TONE(440), ...TONE(880), '-map', '0:v', '-map', '1:a', '-map', '2:a', ...H264, ...AAC, '-t', String(SEC)] } },
  { file: 'clip-subtitles.mkv', group: 'convert', kind: 'video', mime: 'video/x-matroska', expect: 'convert', duration: SEC,
    make: { pre: { 'subs.srt': '1\n00:00:01,000 --> 00:00:03,000\nBonjour\n\n2\n00:00:03,500 --> 00:00:05,000\nHello\n' },
      ffmpeg: [...PICTURE, ...TONE(), '-i', 'subs.srt', '-map', '0:v', '-map', '1:a', '-map', '2:s', ...H264, ...AAC, '-c:s', 'srt', '-t', String(SEC)] } },
  { file: 'clip-h264-aac.mov', group: 'convert', kind: 'video', mime: 'video/quicktime', expect: 'convert', duration: SEC,
    make: clip(...H264, ...AAC, '-f', 'mov') },
  { file: 'clip-mpeg4-mp3.avi', group: 'convert', kind: 'video', mime: 'video/x-msvideo', expect: 'convert', duration: SEC,
    make: clip('-c:v', 'mpeg4', '-q:v', '5', ...MP3) },
  { file: 'clip-h264-mp3.avi', group: 'convert', kind: 'video', mime: 'video/x-msvideo', expect: 'convert', duration: SEC,
    make: clip(...H264, ...MP3) },

  // --- Formats refusés (audio ou vidéo, mais pas dans la liste blanche) ----------
  rejected(audio('tone.flac', 'audio/flac', '-c:a', 'flac')),
  rejected(audio('tone.aac', 'audio/aac', '-c:a', 'aac', '-f', 'adts')),
  rejected(audio('tone.wma', 'audio/x-ms-wma', '-c:a', 'wmav2')),
  { file: 'clip.flv', group: 'unsupported', kind: 'video', mime: 'video/x-flv', expect: 'reject', duration: SEC,
    make: clip('-c:v', 'flv', '-c:a', 'libmp3lame', '-ar', '44100') },
  { file: 'clip.wmv', group: 'unsupported', kind: 'video', mime: 'video/x-ms-wmv', expect: 'reject', duration: SEC,
    make: clip('-c:v', 'wmv2', '-c:a', 'wmav2') },
  { file: 'clip.ts', group: 'unsupported', kind: 'video', mime: 'video/mp2t', expect: 'reject', duration: SEC,
    make: clip(...H264, ...AAC, '-f', 'mpegts') },
  { file: 'clip.mpg', group: 'unsupported', kind: 'video', mime: 'video/mpeg', expect: 'reject', duration: SEC,
    make: clip('-c:v', 'mpeg2video', '-c:a', 'mp2') },

  // --- Pas des médias ------------------------------------------------------------
  { file: 'notes.txt', group: 'not-media', kind: null, mime: 'text/plain', expect: 'reject',
    make: { text: 'Ceci n’est pas un média.\n' } },
  { file: 'document.pdf', group: 'not-media', kind: null, mime: 'application/pdf', expect: 'reject',
    make: { text: '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 0/Kids[]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n' } },
  { file: 'image.png', group: 'not-media', kind: null, mime: 'image/png', expect: 'reject',
    make: { ffmpeg: ['-f', 'lavfi', '-i', 'testsrc2=size=320x180', '-frames:v', '1'] } },
  { file: 'image.jpg', group: 'not-media', kind: null, mime: 'image/jpeg', expect: 'reject',
    make: { ffmpeg: ['-f', 'lavfi', '-i', 'testsrc2=size=320x180', '-frames:v', '1', '-q:v', '3'] } },
  { file: 'archive.tar', group: 'not-media', kind: null, mime: 'application/x-tar', expect: 'reject',
    make: { random: 4096 } },
  { file: 'program.exe', group: 'not-media', kind: null, mime: 'application/x-msdownload', expect: 'reject',
    make: { random: 4096, header: 'MZ' } },
  { file: 'page.html', group: 'not-media', kind: null, mime: 'text/html', expect: 'reject',
    make: { text: '<script>alert(1)</script>\n' } },
  { file: 'noextension', group: 'not-media', kind: null, mime: '', expect: 'reject',
    make: { copy: 'tone.mp3' } },

  // --- Faux médias : le type MIME est bon, le contenu non -------------------------
  { file: 'empty.mp3', group: 'broken', kind: 'audio', mime: 'audio/mpeg', expect: 'broken',
    make: { empty: true } },
  { file: 'fake.mp3', group: 'broken', kind: 'audio', mime: 'audio/mpeg', expect: 'broken',
    make: { text: 'Je suis du texte, pas du MP3.\n'.repeat(50) } },
  { file: 'corrupt.mp4', group: 'broken', kind: 'video', mime: 'video/mp4', expect: 'broken',
    make: { random: 20000 } },
  { file: 'truncated.mp4', group: 'broken', kind: 'video', mime: 'video/mp4', expect: 'broken',
    make: { truncate: 'clip-h264-720p.mp4', ratio: 0.02 } },

  // --- Images de la discussion ---------------------------------------------------
  { file: 'chat/photo.png', group: 'chat', kind: null, mime: 'image/png', expect: 'image',
    make: { ffmpeg: ['-f', 'lavfi', '-i', 'testsrc2=size=1600x900', '-frames:v', '1'] } },
  { file: 'chat/photo.jpg', group: 'chat', kind: null, mime: 'image/jpeg', expect: 'image',
    make: { ffmpeg: ['-f', 'lavfi', '-i', 'testsrc2=size=1600x900', '-frames:v', '1', '-q:v', '4'] } },
  { file: 'chat/photo.webp', group: 'chat', kind: null, mime: 'image/webp', expect: 'image',
    make: { ffmpeg: ['-f', 'lavfi', '-i', 'testsrc2=size=800x450', '-frames:v', '1', '-c:v', 'libwebp'] } },
  { file: 'chat/animation.gif', group: 'chat', kind: null, mime: 'image/gif', expect: 'image',
    make: { ffmpeg: ['-f', 'lavfi', '-i', 'testsrc2=size=200x120:rate=10:duration=1'] } },
  { file: 'chat/too-big-noise.png', group: 'chat', kind: null, mime: 'image/png', expect: 'reject',
    make: { ffmpeg: ['-f', 'lavfi', '-i', 'color=c=gray:s=1400x1400,noise=alls=100:allf=t+u', '-frames:v', '1'] } },
  { file: 'chat/fake-image.png', group: 'chat', kind: null, mime: 'image/png', expect: 'reject',
    make: { text: 'Pas une image.\n' } },

  // --- Dossiers (envoi, fichiers locaux, partage direct) --------------------------
  ...['ep01', 'ep02'].map((episode, index) => ({
    file: `dossier-serie/Saison 1/${episode}.mp4`,
    group: 'folder',
    kind: 'video',
    mime: 'video/mp4',
    expect: 'upload',
    duration: 3,
    make: { ffmpeg: ['-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15:duration=3', '-f', 'lavfi', '-i', `sine=frequency=${300 + 100 * index}:duration=3`, ...H264, ...AAC, '-t', '3'] },
  })),
  { file: 'dossier-serie/Saison 2/ep01.mp4', group: 'folder', kind: 'video', mime: 'video/mp4', expect: 'upload', duration: 3,
    make: { ffmpeg: ['-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=15:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=700:duration=3', ...H264, ...AAC, '-t', '3'] } },
  { file: 'dossier-serie/bande-son.mp3', group: 'folder', kind: 'audio', mime: 'audio/mpeg', expect: 'upload', duration: 3,
    make: { ffmpeg: ['-f', 'lavfi', '-i', 'sine=frequency=500:duration=3', ...MP3, '-t', '3'] } },
  // Audio d'un format que l'application n'accepte pas : listé comme « ignoré » à l'envoi du dossier.
  { file: 'dossier-serie/Saison 2/bonus.flac', group: 'folder', kind: 'audio', mime: 'audio/flac', expect: 'reject', duration: 3,
    make: { ffmpeg: ['-f', 'lavfi', '-i', 'sine=frequency=600:duration=3', '-c:a', 'flac', '-t', '3'] } },
  { file: 'dossier-serie/LISEZMOI.txt', group: 'folder', kind: null, mime: 'text/plain', expect: 'reject',
    make: { text: 'Ignoré à l’envoi du dossier.\n' } },
  { file: 'dossier-serie/Saison 1/Thumbs.db', group: 'folder', kind: null, mime: '', expect: 'reject',
    make: { random: 512 } },
];

/** Fichiers réels déjà présents dans TestFiles (téléchargés à la main), s'ils existent. */
export const REAL_FILES = [
  { file: 'GTA San Andreas Bigfoot UFO.mp4', kind: 'video', mime: 'video/mp4', expect: 'upload' },
  { file: 'test1.mkv', kind: 'video', mime: 'video/x-matroska', expect: 'convert' },
];

export const byGroup = (...groups) => MEDIA.filter((entry) => groups.includes(entry.group));
export const byName = (file) => {
  const entry = MEDIA.find((item) => item.file === file);
  if (!entry) throw new Error(`Fichier de test inconnu : ${file}`);
  return entry;
};
