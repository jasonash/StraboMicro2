/**
 * npm run build:embedded: the standalone viewer as ONE file, viewer.html,
 * for showing a project from files on a device (the Field app's web view,
 * offline). The script and the settings are inside the page, so nothing is
 * fetched but the project's own files, read from ./smzFiles/<id>/ beside it.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const from = fileURLToPath(new URL('../dist-standalone/', import.meta.url));
const out = fileURLToPath(new URL('../dist-embedded/', import.meta.url));

if (!existsSync(join(from, 'view.html'))) {
  console.error('make-embedded: dist-standalone/view.html not found; run npm run build:standalone first');
  process.exit(1);
}

const scripts = readdirSync(join(from, 'assets')).filter((f) => f.endsWith('.js'));
if (scripts.length !== 1) {
  console.error(`make-embedded: expected one script in dist-standalone/assets, found ${scripts.length}`);
  process.exit(1);
}
// A closing script tag inside the code would end the inline script early
const code = readFileSync(join(from, 'assets', scripts[0]), 'utf8').replace(/<\/script/gi, '<\\/script');

const settings = {
  smzFilesLocation: './smzFiles/',
  showHeader: false,
  // The app shows the project's name in its own band
  showTopBar: false,
  showFooter: false,
  showPdfLink: false,
  layout: 'auto',
  theme: 'dark',
};

let page = readFileSync(join(from, 'view.html'), 'utf8');
page = page.replace(/<script src="\.\/config\.js"><\/script>/, () => `<script>window.StraboMicroViewerConfig = ${JSON.stringify(settings)};</script>`);
const before = page;
page = page.replace(/<script type="module"[^>]*src="[^"]*"[^>]*><\/script>/, () => `<script type="module">${code}</script>`);
if (page === before) {
  console.error('make-embedded: the script tag of view.html was not found');
  process.exit(1);
}
// No page zoom in a web view: the image has its own pinch
page = page.replace('content="width=device-width, initial-scale=1.0"', 'content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover"');

mkdirSync(out, { recursive: true });
writeFileSync(join(out, 'viewer.html'), page);
console.log(`Embedded viewer ready: dist-embedded/viewer.html (${Math.round(page.length / 1024)} KB)`);
