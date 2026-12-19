// Sunda Strait Courier — make.fun entrypoint.
//
// Copies the built game (game/) and its screenshots (screenshots/) beside
// this file into the output directory, then writes dossier.json there using
// the vendored make.fun library, exactly as the kit starter hands in.

import { cpSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError } from './vendor/makefun-game.ts';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Caps for this bounty: 160 KiB of source text in the dossier, at most four
// screenshots of 256 KiB each, and the platform's game-tree limits.
const caps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

function copyTree(name: string): void {
  cpSync(join(here, name), join(outDir, name), { recursive: true });
}

function main(): void {
  mkdirSync(outDir, { recursive: true });
  copyTree('game');
  copyTree('screenshots');
  const dossier = buildDossier(outDir, caps);
  writeFileSync(join(outDir, 'dossier.json'), dossier);
  console.log(`dossier.json written (${dossier.length} bytes) to ${outDir}`);
}

try {
  main();
} catch (err) {
  if (err instanceof DossierError) {
    const limit = err.limit ? ` (limit: ${err.limit})` : '';
    console.error(`dossier rejected${limit}: ${err.message}`);
  } else {
    console.error(`entrypoint failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  process.exitCode = 1;
}
