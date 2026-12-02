#!/usr/bin/env node
/*
 * Lance les tests en conteneurs (Docker Desktop ou Docker Engine requis).
 *
 *   node docker/run-tests.mjs                 tout : fichiers, API, persistance, navigateur
 *   node docker/run-tests.mjs api             seulement les tests d'API
 *   node docker/run-tests.mjs e2e             seulement les tests de navigateur
 *   node docker/run-tests.mjs e2e -- -g MKV   arguments passés à Playwright
 *
 * Options : --no-build (réutilise les images), --keep (laisse la pile active
 * pour l'ouvrir sur http://localhost:3300), --regen (refabrique les fichiers de
 * test). Dossier des fichiers de test : variable TESTFILES_DIR, sinon
 * ../TestFiles à côté du dépôt.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const compose = path.join(repo, 'docker', 'compose.test.yml');
const testFiles = path.resolve(process.env.TESTFILES_DIR ?? path.join(repo, '..', 'TestFiles'));

const args = process.argv.slice(2);
const separator = args.indexOf('--');
const passthrough = separator === -1 ? [] : args.slice(separator + 1);
const own = separator === -1 ? args : args.slice(0, separator);
const flag = (name) => own.includes(`--${name}`);
const suite = own.find((arg) => !arg.startsWith('--')) ?? 'all';
if (!['all', 'api', 'e2e', 'files'].includes(suite)) {
  console.error(`Suite inconnue : ${suite} (all, api, e2e, files)`);
  process.exit(2);
}

const env = { ...process.env, TESTFILES_DIR: testFiles, MSYS_NO_PATHCONV: '1' };
const step = (title) => console.log(`\n\x1b[1m▶ ${title}\x1b[0m`);

function docker(dockerArgs, { allowFailure = false } = {}) {
  const result = spawnSync('docker', dockerArgs, { stdio: 'inherit', env, cwd: repo });
  if (result.error) {
    console.error(`Docker est introuvable ou arrêté : ${result.error.message}`);
    process.exit(2);
  }
  if (result.status !== 0 && !allowFailure) process.exit(result.status ?? 1);
  return result.status ?? 1;
}
const dc = (composeArgs, options) => docker(['compose', '-f', compose, ...composeArgs], options);

if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status !== 0) {
  console.error('Docker ne répond pas : lancez Docker Desktop, puis recommencez.');
  process.exit(2);
}

// 1. Fichiers de test (FFmpeg dans un conteneur) --------------------------------
step(`Fichiers de test dans ${testFiles}`);
fs.mkdirSync(testFiles, { recursive: true });
docker(['build', '-q', '-t', 'sp-media', path.join(repo, 'docker', 'media')]);
docker(['run', '--rm', '-v', `${testFiles}:/out`, 'sp-media', '/out', ...(flag('regen') ? ['--force'] : [])]);
if (suite === 'files') process.exit(0);

// 2. Pile : MongoDB et l'application -------------------------------------------
step('Images et pile (MongoDB, application, application à limites strictes)');
if (!flag('no-build')) dc(['build']);
fs.mkdirSync(path.join(repo, 'e2e', 'test-results-containers'), { recursive: true });
dc(['down', '--volumes', '--remove-orphans'], { allowFailure: true });
dc(['up', '-d', '--wait', 'mongo', 'app', 'app-strict']);

// Les tests de navigateur par lots (chaque lot = un processus Playwright, donc un navigateur neuf). Les
// motifs sont des morceaux de chemin ; `limits-ui` doit rester dans un seul lot (ses essais se suivent).
const E2E_GROUPS = [
  ['pages', ['containers/accessibility', 'containers/chat-images', 'containers/features', 'containers/folders']],
  ['conversion', ['containers/formats-convert']],
  ['formats', ['containers/formats-local-p2p', 'containers/formats-reject', 'containers/formats-upload']],
  ['parcours', ['containers/insecure-origin', 'containers/journeys', 'containers/limits-ui', 'containers/responsive', 'containers/walkthrough', 'containers/smoke-browsers']],
  ['existants', ['e2e/tests/']],
];

let failed = false;
const failedRuns = [];
const run = (service, extra = [], extraEnv = []) => {
  const status = dc(['run', '--rm', '-T', ...extraEnv.flatMap((entry) => ['-e', entry]), service, ...extra], {
    allowFailure: true,
  });
  if (status !== 0) {
    failed = true;
    failedRuns.push(`${service}${extraEnv.length ? ` (${extraEnv.join(', ')})` : ''}`);
  }
  return status;
};

try {
  // 3. API : vraie base, vrais fichiers, vrai WebSocket ---------------------------
  if (suite === 'all' || suite === 'api') {
    step('Tests d’intégration de l’API');
    run('api-tests', ['node', '--test', '--test-concurrency=1', ...passthrough, 'test-containers/*.test.js']);

    // Persistance : l'application redémarre, la base garde tout.
    step('Persistance après redémarrage de l’application');
    dc(['restart', 'app']);
    dc(['up', '-d', '--wait', 'app']);
    run('api-tests', ['node', '--test', 'test-containers/persistence.after.test.js'], ['TEST_PHASE=after']);
  }

  // 4. Navigateurs : Chromium, Firefox et WebKit ------------------------------------
  if (suite === 'all' || suite === 'e2e') {
    step('Tests de navigateur (Playwright)');
    // Les compteurs de limites vivent en mémoire de l'application stricte : les tests d'API les ont déjà
    // entamés (même réseau), et les tests de navigateur (limits-ui.spec.js) veulent repartir de zéro.
    if (suite === 'all') {
      dc(['restart', 'app-strict']);
      dc(['up', '-d', '--wait', 'app-strict']);
    }
    // Un seul processus Playwright pour 226 tests grossit jusqu'à manquer de mémoire (Chromium garde ce que
    // les médias et ffmpeg.wasm ont alloué : 4 Go et plus vers la fin, « ENOMEM » dans le conteneur). La suite
    // est donc lancée en plusieurs fois, chacune avec un navigateur neuf ; leurs captures et rapports sont
    // rangés chacun dans son dossier (E2E_GROUP). Des arguments passés à la main (« -- -g MKV ») : un seul lancement.
    const playwright = ['npx', 'playwright', 'test', '-c', 'playwright.containers.config.js'];
    if (passthrough.length > 0) {
      run('e2e', [...playwright, ...passthrough]);
    } else {
      for (const [name, files] of E2E_GROUPS) run('e2e', [...playwright, ...files], [`E2E_GROUP=${name}`]);
    }
  }
} finally {
  if (flag('keep')) {
    console.log('\nPile laissée active : http://localhost:3300 (arrêt : docker compose -f docker/compose.test.yml down -v)');
  } else {
    step('Arrêt de la pile');
    dc(['down', '--volumes', '--remove-orphans'], { allowFailure: true });
  }
}

// Sur GitHub Actions, « ::error:: » devient une annotation visible sans ouvrir le journal.
if (failed && process.env.GITHUB_ACTIONS) console.log(`::error title=Tests en conteneurs::Suites en échec : ${failedRuns.join(' ; ')}`);
console.log(failed ? '\n\x1b[31m✘ Des tests ont échoué.\x1b[0m' :'\n\x1b[32m✔ Tous les tests en conteneurs passent.\x1b[0m');
process.exit(failed ? 1 : 0);
