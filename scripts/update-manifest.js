#!/usr/bin/env node
/**
 * scripts/update-manifest.js
 * Generates or updates updates.json for self-hosted Firefox / Zen Browser auto-updates.
 *
 * Usage:
 *   node scripts/update-manifest.js [--xpi=dist/culture-tracker-v1.6.1-firefox.xpi] [--url=https://...]
 */

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const MANIFEST_PATH = path.join(ROOT_DIR, 'manifest.json');
const UPDATES_PATH = path.join(ROOT_DIR, 'updates.json');

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
const version = manifest.version;
const geckoId = manifest.browser_specific_settings?.gecko?.id || 'culture-tracker-notion@pixelzeus.local';
const strictMinVersion = manifest.browser_specific_settings?.gecko?.strict_min_version || '109.0';

const args = process.argv.slice(2);
const argVal = (prefix) => {
  const found = args.find(a => a.startsWith(prefix));
  return found ? found.slice(prefix.length).trim() : null;
};

const xpiRel = argVal('--xpi=') || `dist/culture-tracker-v${version}-firefox.xpi`;
const xpiPath = path.isAbsolute(xpiRel) ? xpiRel : path.join(ROOT_DIR, xpiRel);
const updateLink = argVal('--url=') || `https://github.com/Pixelzeus/notion-culture-tracker/releases/download/v${version}/culture-tracker-v${version}-firefox.xpi`;

let updateHash = null;
if (fs.existsSync(xpiPath)) {
  const buf = fs.readFileSync(xpiPath);
  const digest = crypto.createHash('sha256').update(buf).digest('hex');
  updateHash = `sha256:${digest}`;
}

let data = { addons: {} };
if (fs.existsSync(UPDATES_PATH)) {
  try {
    data = JSON.parse(fs.readFileSync(UPDATES_PATH, 'utf8'));
    if (!data.addons || typeof data.addons !== 'object') data.addons = {};
  } catch {
    data = { addons: {} };
  }
}

if (!data.addons[geckoId]) {
  data.addons[geckoId] = { updates: [] };
}

const existingUpdates = Array.isArray(data.addons[geckoId].updates)
  ? data.addons[geckoId].updates.filter(u => u && u.version !== version)
  : [];

const newEntry = {
  version,
  update_link: updateLink,
  applications: {
    gecko: {
      strict_min_version: strictMinVersion
    }
  }
};
if (updateHash) {
  newEntry.update_hash = updateHash;
}

data.addons[geckoId].updates = [...existingUpdates, newEntry];
fs.writeFileSync(UPDATES_PATH, JSON.stringify(data, null, 2) + '\n', 'utf8');
console.log(`Updated ${UPDATES_PATH} for ${geckoId} v${version}${updateHash ? ` (${updateHash})` : ''}`);
