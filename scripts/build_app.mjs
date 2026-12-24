// Bundles src/ into plain files that open by double-clicking index.html (no server needed).
import { build } from 'esbuild';
import { copyFile, readFile, writeFile } from 'node:fs/promises';

await build({ entryPoints: ['src/main.js'], bundle: true, format: 'iife', minify: true, target: 'es2022', legalComments: 'eof', outfile: 'app/app.js' });
const cg = 'node_modules/@lichess-org/chessground/';
const css = await Promise.all([
  ...['base', 'brown', 'cburnett'].map((n) => readFile(`${cg}assets/chessground.${n}.css`, 'utf8')),
  readFile('src/style.css', 'utf8'),
]);
await writeFile('app/app.css', css.join('\n'));
await copyFile('src/index.html', 'index.html');
await copyFile(`${cg}LICENSE`, 'app/LICENSE-chessground.txt');
await copyFile('node_modules/chess.js/LICENSE', 'app/LICENSE-chess.js.txt');
