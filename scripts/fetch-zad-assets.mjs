/* Fetch Zad's www UI/data + ASR model from the public Android APK release
   (mobayoumy71/zad-app) so this repo stays small and text-only.
   The APK is a zip: assets/www/* and assets/quran_asr/*.
   Then apply the iOS overlay: bridge script + worker URL. */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const WORKER = 'https://zad-speech.mobayoumy71.workers.dev';

const rel = await (await fetch('https://api.github.com/repos/mobayoumy71/zad-app/releases/latest', {
  headers: { 'User-Agent': 'zad-ios-build', Accept: 'application/vnd.github+json' },
})).json();
const asset = (rel.assets || []).find(a => a.name.endsWith('.apk'));
if (!asset) throw new Error('No APK asset in latest zad-app release: ' + JSON.stringify(rel).slice(0, 300));
console.log('Downloading', asset.name, asset.size, 'bytes from release', rel.tag_name);

const tmp = join(root, '.zad-assets');
rmSync(tmp, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
const apk = join(tmp, 'zad.apk');
const buf = Buffer.from(await (await fetch(asset.browser_download_url)).arrayBuffer());
writeFileSync(apk, buf);
execFileSync('unzip', ['-o', '-q', apk, 'assets/*', '-d', tmp]);

const wwwSrc = join(tmp, 'assets', 'www');
if (!existsSync(join(wwwSrc, 'index.html'))) throw new Error('assets/www/index.html missing in APK');
rmSync(join(root, 'www'), { recursive: true, force: true });
cpSync(wwwSrc, join(root, 'www'), { recursive: true });

/* ASR model kept aside; patch-ios.mjs copies it into the app bundle. */
const modelSrc = join(tmp, 'assets', 'quran_asr');
if (existsSync(modelSrc)) cpSync(modelSrc, join(tmp, 'quran_asr'), { recursive: true });

/* iOS overlay */
cpSync(join(root, 'overlay', 'js', 'ios-bridge.js'), join(root, 'www', 'js', 'ios-bridge.js'));
let html = readFileSync(join(root, 'www', 'index.html'), 'utf8');
if (!html.includes('ios-bridge.js')) {
  html = html.replace('<script src="js/app.js"></script>',
    '<script src="js/ios-bridge.js"></script>\n<script src="js/app.js"></script>');
  writeFileSync(join(root, 'www', 'index.html'), html);
}
let app = readFileSync(join(root, 'www', 'js', 'app.js'), 'utf8');
app = app.replaceAll('https://YOUR-WORKER.YOUR-SUBDOMAIN.workers.dev', WORKER);
app = app.replaceAll("'X-Zad-App':'zad-android'", "'X-Zad-App':'zad-ios'");
/* App Store build: no donate/external-payment section (same strip as
   the Google Play build). Flip PLAY_BUILD and remove the donate code. */
app = app.replace('const PLAY_BUILD = false;', 'const PLAY_BUILD = true;');
app = app.replace(/\/\/ PLAY-STRIP-START[\s\S]*?\/\/ PLAY-STRIP-END[^\n]*/,
  'function openDonate(){} // stripped in store build');
writeFileSync(join(root, 'www', 'js', 'app.js'), app);
console.log('fetch-zad-assets: www ready, worker =', WORKER);
