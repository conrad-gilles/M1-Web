/*
 * Fabrique les fichiers de test décrits dans manifest.mjs, avec FFmpeg.
 * Lancé dans un conteneur (docker/media/Dockerfile) :
 *   node generate.mjs <dossier de sortie> [--force]
 *
 * Idempotent : un fichier déjà présent est gardé (les fichiers réels que vous
 * avez téléchargés dans le même dossier ne sont jamais touchés). --force
 * refabrique tout ce que le manifeste décrit.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MEDIA } from './manifest.mjs';

const out = process.argv[2];
const force = process.argv.includes('--force');
if (!out) {
  console.error('Usage : node generate.mjs <dossier de sortie> [--force]');
  process.exit(2);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
const failures = [];
let made = 0;
let kept = 0;

function ffmpeg(args, target) {
  // Écrit dans le dossier temporaire puis déplace : jamais de fichier à moitié écrit dans TestFiles.
  const temp = path.join(work, `out-${crypto.randomUUID()}${path.extname(target)}`);
  const result = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args, temp], {
    cwd: work,
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(result.stderr.trim().split('\n').slice(-3).join(' | '));
  fs.copyFileSync(temp, target);
  fs.rmSync(temp);
}

function build(entry, target) {
  const { make } = entry;
  if (make.copy) return fs.copyFileSync(path.join(out, make.copy), target);
  if (make.text !== undefined) return fs.writeFileSync(target, make.text);
  if (make.empty) return fs.writeFileSync(target, '');
  if (make.random) {
    const bytes = crypto.randomBytes(make.random);
    if (make.header) bytes.write(make.header, 0, 'latin1');
    return fs.writeFileSync(target, bytes);
  }
  if (make.truncate) {
    const source = fs.readFileSync(path.join(out, make.truncate));
    return fs.writeFileSync(target, source.subarray(0, Math.floor(source.length * make.ratio)));
  }
  for (const [name, content] of Object.entries(make.pre ?? {})) fs.writeFileSync(path.join(work, name), content);
  return ffmpeg(make.ffmpeg, target);
}

// Les copies et les troncatures dépendent d'un autre fichier : elles passent en dernier.
const dependsOnOthers = (entry) => Boolean(entry.make.copy || entry.make.truncate);
const ordered = [...MEDIA.filter((e) => !dependsOnOthers(e)), ...MEDIA.filter(dependsOnOthers)];

for (const entry of ordered) {
  const target = path.join(out, entry.file);
  if (!force && fs.existsSync(target)) {
    kept += 1;
    continue;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  try {
    build(entry, target);
    made += 1;
    console.log(`  + ${entry.file} (${fs.statSync(target).size} octets)`);
  } catch (error) {
    failures.push(entry.file);
    console.error(`  ! ${entry.file} : ${error.message}`);
  }
}

fs.rmSync(work, { recursive: true, force: true });
console.log(`Fichiers de test : ${made} créés, ${kept} déjà là, ${failures.length} en échec.`);
process.exit(failures.length ? 1 : 0);
