// Build clean release zips for Chrome Web Store / Edge Add-ons and Firefox AMO.
// Zero dependencies. Run: node scripts/pack.mjs

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');

const RUNTIME_FILES = [
  'LICENSE',
  'background.js',
  'content.js',
  'popup.html',
  'popup.js',
  'shared.js',
  'vision.frag.glsl',
  'icons/icon-16.png',
  'icons/icon-32.png',
  'icons/icon-48.png',
  'icons/icon-128.png',
];

function buildZip(targetName, manifestObj) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `vuarbit-pack-${targetName}-`));
  try {
    for (const rel of RUNTIME_FILES) {
      const src = path.join(ROOT, rel);
      const dst = path.join(tmp, rel);
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
    }
    fs.writeFileSync(path.join(tmp, 'manifest.json'), JSON.stringify(manifestObj, null, 2) + '\n');

    fs.mkdirSync(DIST, { recursive: true });
    const outZip = path.join(DIST, `vuarbit-ext-${targetName}.zip`);
    if (fs.existsSync(outZip)) fs.unlinkSync(outZip);
    execFileSync('zip', ['-r', '-q', outZip, '.'], { cwd: tmp, stdio: 'inherit' });
    const bytes = fs.statSync(outZip).size;
    console.log(`Built ${path.relative(ROOT, outZip)} (${(bytes / 1024).toFixed(1)} KB)`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

const baseManifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));

// Verify every runtime asset referenced by manifest.json is included in the zip.
const referenced = new Set([
  baseManifest.background.service_worker,
  baseManifest.action.default_popup,
  ...Object.values(baseManifest.icons || {}),
  ...Object.values((baseManifest.action && baseManifest.action.default_icon) || {}),
  ...baseManifest.content_scripts.flatMap((cs) => cs.js),
  ...baseManifest.web_accessible_resources.flatMap((r) => r.resources),
]);
for (const rel of referenced) {
  if (!RUNTIME_FILES.includes(rel)) {
    throw new Error(`Manifest asset missing from RUNTIME_FILES: ${rel}`);
  }
}

// 1. Chromium (Chrome Web Store + Microsoft Edge Add-ons)
buildZip('chromium', baseManifest);

// 2. Firefox AMO (MV3 event page loads shared.js before background.js; adds gecko metadata)
const firefoxManifest = {
  ...baseManifest,
  background: {
    scripts: ['shared.js', 'background.js'],
  },
  browser_specific_settings: {
    gecko: {
      id: 'vuarbit-overlay@bulligan.com',
      strict_min_version: '125.0',
      data_collection_permissions: {
        required: ['none'],
      },
    },
  },
};
buildZip('firefox', firefoxManifest);
