import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const outDir = path.resolve('dist/public');
fs.mkdirSync(outDir, { recursive: true });

// Use native esbuild binary (works cleanly on Windows & CI without Rollup native DLL issues)
const candidates = [
  path.resolve('node_modules/@esbuild/win32-x64/esbuild.exe'),
  path.resolve('node_modules/esbuild/bin/esbuild'),
  path.resolve('node_modules/.bin/esbuild'),
];
const esbuildBin = candidates.find((p) => fs.existsSync(p));
if (!esbuildBin) {
  throw new Error('Could not find esbuild binary in node_modules.');
}

execFileSync(
  esbuildBin,
  [
    path.resolve('src/web/src/main.tsx'),
    '--bundle',
    '--minify',
    '--sourcemap',
    '--format=esm',
    '--target=es2020',
    '--jsx=automatic',
    `--outfile=${path.join(outDir, 'app.js')}`,
    '--define:process.env.NODE_ENV="production"',
  ],
  { stdio: 'inherit' }
);

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Twiggy & Genie — AI Food Ordering</title>
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link
      href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@600;700;800&display=swap"
      rel="stylesheet"
    />
    <link rel="stylesheet" href="/app.css" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/app.js"></script>
  </body>
</html>
`;

fs.writeFileSync(path.join(outDir, 'index.html'), html, 'utf8');
console.log('Built Genie web app into dist/public (app.js, app.css, index.html)');
