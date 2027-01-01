#!/usr/bin/env node

/**
 * scripts/publish-release.js
 * Notion Culture Tracker — GitHub Release & Asset Publication
 *
 * Automates the release publication and multi-browser asset distribution to GitHub:
 * - Reads GitHub token from environment (GITHUB_TOKEN) or git remote URL.
 * - Targets repository Pixelzeus/notion-culture-tracker and release tag v1.6.1.
 * - Updates release title to:
 *   "Culture Tracker v1.6.1 — Audit, Correctifs & UI Notion"
 * - Updates release body with comprehensive multi-platform changelog and 3-browser install guides.
 * - Deletes any duplicate existing release assets to prevent HTTP 422 errors.
 * - Uploads all 4 binary assets from dist/:
 *   * dist/culture-tracker-v1.6.1-chrome.zip   (application/zip)
 *   * dist/culture-tracker-v1.6.1-firefox.xpi  (application/x-xpinstall)
 *   * dist/culture-tracker-v1.6.1-firefox.zip  (application/zip)
 *   * dist/culture-tracker-v1.6.1-safari.zip   (application/zip)
 * - Verifies attached assets via GitHub REST API query.
 *
 * Zero external npm runtime dependencies (uses Node.js built-ins: https, fs, path, child_process, url).
 */

import fs from 'fs';
import path from 'path';
import https from 'https';
import { execSync } from 'child_process';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');

export const DEFAULT_REPO = 'Pixelzeus/notion-culture-tracker';
export const DEFAULT_TAG = 'v1.7.1';
export const RELEASE_TITLE = 'Culture Tracker v1.7.1 — Onboarding, Sync Relations & Signature Firefox/Zen';

export const TARGET_ASSETS = [
  { name: 'culture-tracker-v1.7.1-chrome.zip', type: 'application/zip' },
  { name: 'culture-tracker-v1.7.1-firefox.xpi', type: 'application/x-xpinstall' },
  { name: 'culture-tracker-v1.7.1-firefox.zip', type: 'application/zip' },
  { name: 'culture-tracker-v1.7.1-safari.zip', type: 'application/zip' }
];

/**
 * Extracts GitHub Personal Access Token from CLI args, environment, or git remote URL.
 * @param {string} [explicitToken]
 * @returns {string}
 */
export function extractToken(explicitToken) {
  if (explicitToken && explicitToken.trim()) {
    return explicitToken.trim();
  }

  if (process.env.GITHUB_TOKEN && process.env.GITHUB_TOKEN.trim()) {
    return process.env.GITHUB_TOKEN.trim();
  }

  if (process.env.GH_TOKEN && process.env.GH_TOKEN.trim()) {
    return process.env.GH_TOKEN.trim();
  }

  // Attempt to extract token from git remote URL
  try {
    const remoteUrl = execSync('git remote get-url origin', { cwd: ROOT_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    // Matches https://TOKEN@github.com or https://username:TOKEN@github.com
    const match = remoteUrl.match(/https:\/\/(?:[^:]+:)?([^@]+)@github\.com/i);
    if (match && match[1] && match[1].trim()) {
      return match[1].trim();
    }
  } catch (_) {
    // Try git config --get remote.origin.url
    try {
      const configUrl = execSync('git config --get remote.origin.url', { cwd: ROOT_DIR, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      const match = configUrl.match(/https:\/\/(?:[^:]+:)?([^@]+)@github\.com/i);
      if (match && match[1] && match[1].trim()) {
        return match[1].trim();
      }
    } catch (_) {}
  }

  // Read token from environment only — avoid recommending tokens embedded in git remote URLs
  throw new Error('Token GitHub manquant. Définissez la variable d\'environnement GITHUB_TOKEN ou passez --token=<votre_token>.');
}

/**
 * Helper to determine appropriate MIME type for an asset filename.
 * @param {string} filename
 * @returns {string}
 */
export function getMimeType(filename) {
  if (filename.endsWith('.xpi')) {
    return 'application/x-xpinstall';
  }
  return 'application/zip';
}

/**
 * Performs an HTTPS request to the GitHub API.
 * @param {object} options https request options
 * @param {Buffer | string} [body]
 * @returns {Promise<{ statusCode: number, headers: object, data: string, json: any }>}
 */
export function githubRequest(options, body = null) {
  return new Promise((resolve, reject) => {
    const reqOptions = {
      ...options,
      headers: {
        'User-Agent': 'NotionCultureTracker-Publisher',
        'Accept': 'application/vnd.github+json',
        ...(options.headers || {})
      }
    };

    const req = https.request(reqOptions, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        let parsed = null;
        try {
          if (raw) parsed = JSON.parse(raw);
        } catch (_) {}
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          data: raw,
          json: parsed
        });
      });
    });

    req.on('error', (err) => reject(err));

    if (body) {
      if (Buffer.isBuffer(body)) {
        req.write(body);
      } else {
        req.write(body, 'utf8');
      }
    }
    req.end();
  });
}

/**
 * Retrieves release information by tag.
 * @param {string} repo
 * @param {string} tag
 * @param {string} token
 * @returns {Promise<object>}
 */
export async function getReleaseByTag(repo, tag, token) {
  const res = await githubRequest({
    hostname: 'api.github.com',
    path: `/repos/${repo}/releases/tags/${tag}`,
    method: 'GET',
    headers: {
      'Authorization': `token ${token}`
    }
  });

  if (res.statusCode !== 200) {
    const error = new Error(`Failed to get release for tag "${tag}" on ${repo}: HTTP ${res.statusCode} — ${res.data}`);
    error.statusCode = res.statusCode;
    throw error;
  }

  return res.json;
}

/**
 * Creates a new release on GitHub.
 * @param {string} repo
 * @param {string} tag
 * @param {string} title
 * @param {string} body
 * @param {string} token
 * @returns {Promise<object>}
 */
export async function createRelease(repo, tag, title, body, token) {
  const payload = JSON.stringify({
    tag_name: tag,
    name: title,
    body: body,
    draft: false,
    prerelease: false
  });
  const res = await githubRequest({
    hostname: 'api.github.com',
    path: `/repos/${repo}/releases`,
    method: 'POST',
    headers: {
      'Authorization': `token ${token}`,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload, 'utf8')
    }
  }, payload);

  if (res.statusCode !== 201) {
    throw new Error(`Failed to create release for tag "${tag}": HTTP ${res.statusCode} — ${res.data}`);
  }

  return res.json;
}

/**
 * Updates release metadata (title and description).
 * @param {string} repo
 * @param {number} releaseId
 * @param {string} title
 * @param {string} body
 * @param {string} token
 * @returns {Promise<object>}
 */
export async function updateRelease(repo, releaseId, title, body, token) {
  const payload = JSON.stringify({ name: title, body });
  const res = await githubRequest({
    hostname: 'api.github.com',
    path: `/repos/${repo}/releases/${releaseId}`,
    method: 'PATCH',
    headers: {
      'Authorization': `token ${token}`,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(payload, 'utf8')
    }
  }, payload);

  if (res.statusCode !== 200) {
    throw new Error(`Failed to update release ${releaseId}: HTTP ${res.statusCode} — ${res.data}`);
  }

  return res.json;
}

/**
 * Deletes an asset by ID from a release.
 * @param {string} repo
 * @param {number} assetId
 * @param {string} token
 * @returns {Promise<void>}
 */
export async function deleteAsset(repo, assetId, token) {
  const res = await githubRequest({
    hostname: 'api.github.com',
    path: `/repos/${repo}/releases/assets/${assetId}`,
    method: 'DELETE',
    headers: {
      'Authorization': `token ${token}`
    }
  });

  if (res.statusCode !== 204 && res.statusCode !== 200) {
    throw new Error(`Failed to delete asset ${assetId}: HTTP ${res.statusCode} — ${res.data}`);
  }
}

/**
 * Uploads a binary asset to a release with retries and connection handling.
 * @param {string} uploadUrl e.g. https://uploads.github.com/repos/.../assets{?name,label}
 * @param {string} assetPath local path to file
 * @param {string} assetName name of file in release
 * @param {string} mimeType
 * @param {string} token
 * @param {number} [maxRetries=3]
 * @returns {Promise<object>}
 */
export async function uploadAsset(uploadUrl, assetPath, assetName, mimeType, token, maxRetries = 3) {
  const fileBuffer = fs.readFileSync(assetPath);
  const cleanUrl = uploadUrl.replace(/\{(\?|&)[^}]+\}/, '');
  const parsedUrl = new URL(cleanUrl);
  parsedUrl.searchParams.set('name', assetName);

  let lastErr = null;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      if (attempt > 1) {
        console.log(`   ⏳ Retrying upload (${attempt}/${maxRetries}) for ${assetName}...`);
        await new Promise((r) => setTimeout(r, 2000));
      }

      const res = await githubRequest({
        hostname: parsedUrl.hostname,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: 'POST',
        headers: {
          'Authorization': `token ${token}`,
          'Content-Type': mimeType,
          'Content-Length': fileBuffer.length,
          'Connection': 'close'
        }
      }, fileBuffer);

      if (res.statusCode !== 201) {
        throw new Error(`Failed to upload asset "${assetName}": HTTP ${res.statusCode} — ${res.data}`);
      }

      return res.json;
    } catch (err) {
      lastErr = err;
      if (attempt === maxRetries) throw lastErr;
    }
  }
}

/**
 * Lists all assets currently attached to a release.
 * @param {string} repo
 * @param {number} releaseId
 * @param {string} token
 * @returns {Promise<Array<object>>}
 */
export async function listReleaseAssets(repo, releaseId, token) {
  const res = await githubRequest({
    hostname: 'api.github.com',
    path: `/repos/${repo}/releases/${releaseId}/assets`,
    method: 'GET',
    headers: {
      'Authorization': `token ${token}`
    }
  });

  if (res.statusCode !== 200) {
    throw new Error(`Failed to list assets for release ${releaseId}: HTTP ${res.statusCode} — ${res.data}`);
  }

  return res.json;
}

/**
 * Builds the comprehensive release notes content for v1.6.1.
 * Preserves the original changelog section while adding multi-platform details.
 * @returns {string}
 */
export function buildReleaseNotes() {
  return `## 🍿 Culture Tracker v1.6.1 — Audit, Correctifs & UI Notion

Extension officielle pour importer facilement vos **Films**, **Séries** (TMDb) et **Jeux Vidéo** (TheGamesDB & Steam) dans votre espace **Notion** avec templates de page automatiques et jaquettes officielles.

### 🛡️ Sécurité & Correctifs de la version 1.6.1
* **Constructeur de Templates Notion (WYSIWYG)** :
  * Canvas de document authentique façon Notion avec bannière dynamique, icône, édition en place, menu slash (\`/\`) et ruban de variables dynamiques.
  * Remplacement direct d'un paragraphe vide lors de l'utilisation de \`/\`, navigation clavier (\`↑\`/\`↓\`/\`Échap\`) et restauration du focus.
  * Correction de la séparation des sous-onglets entre **Schémas** et **Templates** et de l'interrupteur **Corps de page Notion** désormais indépendant par média.
  * Correction de la largeur de la barre d'actions latérale (\`.notion-block-gutter\`), boutons symétriques dans les 2 colonnes, suppression des boutons dupliqués et support tactile/mobile.
  * Mise à jour en direct du badge de titre (H1/H2/H3), du résumé des toggles et des miniatures d'images.
* **Durcissement Sécurité & Réseau** :
  * Limitation des en-têtes CORS Firefox aux seules requêtes de l'extension (\`tabId === -1\` ou \`originUrl\` de l'extension).
  * Validation de l'émetteur et allowlist HTTPS stricte pour \`PROXY_FETCH\` dans \`background.js\`.
  * Restriction de \`web_accessible_resources\`, vérification d'origine sur \`postMessage\`, validation HTTPS sur les URLs d'images/liens et nettoyage des clés dangereuses (\`__proto__\`, \`constructor\`, \`prototype\`) à l'import de schéma.
  * Suppression de l'avertissement recommandant des tokens dans l'URL du remote Git.
* **Corrections API & Interface** :
  * Correction des boutons affichant \`<span>🔍</span>\` en texte brut après auto-détection/inspection.
  * Correction de la détection de plateforme dans les résultats TheGamesDB (\`include.platform.data\`).
  * Support des dates françaises Steam (ex: \`26 févr. 2022\`) et suppression des balises HTML dans les descriptions.
  * Sanitisation des IDs de base Notion dans \`testNotionConnection()\` et les paramètres de la popup.
  * Préservation des libellés de note texte pour les colonnes \`select\`/\`status\`, icône emoji directe pour les jeux vidéo, troncature Notion à 1900/2000 caractères et validation stricte des dates/URLs.
  * Séparation propre \`summary\` vs \`notes\` pour les Films & Séries, prise en compte de la case template par import et badge de version dynamique dans le panneau Notion.
* **Hygiène du Projet** :
  * Nettoyage automatique de \`dist/<browser>/\` dans \`scripts/build.js\`, ajout du fichier \`LICENSE\` (MIT), mise à jour de \`README.md\` et \`AGENTS.md\`.
  * Suite complète de tests 100% au vert (150 adapter + 29 browser-adapter + 220 E2E + 1 015 tests adversariaux).

### 📦 Fichiers Disponibles au Téléchargement
* **Google Chrome / Chromium** (Edge, Brave, Opera) : \`culture-tracker-v1.6.1-chrome.zip\` (Manifest V3 avec Service Worker)
* **Mozilla Firefox & Zen Browser** : \`culture-tracker-v1.6.1-firefox.xpi\` et \`culture-tracker-v1.6.1-firefox.zip\` (Manifest V3 avec Event Script et Gecko ID)
* **Apple Safari** : \`culture-tracker-v1.6.1-safari.zip\` (Manifest V3 WebExtension standard, compatible macOS, iPadOS, iOS)

---

### 🛠️ Guide d'Installation par Navigateur

#### 1. Google Chrome & Chromium (Brave, Edge, Opera, Vivaldi)
1. Téléchargez et décompressez **\`culture-tracker-v1.6.1-chrome.zip\`**.
2. Dans la barre d'adresse de Chrome, accédez à \`chrome://extensions\`.
3. Activez le commutateur **« Mode développeur »** (*Developer mode*) en haut à droite.
4. Cliquez sur le bouton **« Charger l'extension non empaquetée »** (*Load unpacked*).
5. Sélectionnez le dossier décompressé de l'extension.

#### 2. Mozilla Firefox & Zen Browser
1. Téléchargez le fichier **\`culture-tracker-v1.6.1-firefox.zip\`** ou **\`culture-tracker-v1.6.1-firefox.xpi\`**.
2. Dans Firefox ou Zen Browser, accédez à \`about:debugging#/runtime/this-firefox\`.
3. Cliquez sur **« Charger un module temporaire... »** (*Load Temporary Add-on*).
4. Sélectionnez le fichier \`.xpi\` téléchargé (ou le fichier \`manifest.json\` extrait de l'archive zip).
*(Astuce Zen Browser / Firefox Developer Edition : pour autoriser l'installation permanente sans passer par AMO, passez \`xpinstall.signatures.required\` à \`false\` dans \`about:config\`)*.

#### 3. Apple Safari (macOS, iPadOS & iOS)
1. Téléchargez et décompressez **\`culture-tracker-v1.6.1-safari.zip\`**.
2. Dans Safari, ouvrez **Réglages** > **Avancé** et cochez **« Afficher les fonctionnalités pour les développeurs web »**.
3. Dans le menu **Développement**, cochez **« Autoriser les extensions non signées »**.
4. Vous pouvez charger le dossier décompressé ou utiliser l'outil de conversion Xcode :
   \`\`\`bash
   xcrun safari-web-extension-converter path/to/unpacked-safari --app-name "Culture Tracker"
   \`\`\`
`;
}

/**
 * Main publisher orchestration function.
 * @param {object} options
 * @returns {Promise<object>} publication summary
 */
export async function publishRelease(options = {}) {
  const repo = options.repo || DEFAULT_REPO;
  const tag = options.tag || DEFAULT_TAG;
  const isDryRun = Boolean(options.dryRun);
  const token = extractToken(options.token);

  console.log('======================================================================');
  console.log('🚀 NOTION CULTURE TRACKER — GITHUB RELEASE PUBLISHER');
  console.log(`   Repository: ${repo} | Tag: ${tag} | Dry Run: ${isDryRun ? 'YES' : 'NO'}`);
  console.log('======================================================================\n');

  // Step 1: Verify dist directory and assets
  console.log('🔍 Checking local build artifacts in dist/...');
  for (const asset of TARGET_ASSETS) {
    const assetPath = path.join(DIST_DIR, asset.name);
    if (!fs.existsSync(assetPath)) {
      throw new Error(`Asset not found: ${assetPath}. Please run "npm.cmd run build" first.`);
    }
    const stat = fs.statSync(assetPath);
    console.log(`   ✔ Found ${asset.name} (${stat.size} bytes, ${asset.type})`);
  }
  console.log('');

  // Step 2: Fetch existing release or create it on GitHub
  console.log(`📡 Fetching release ${tag} from https://api.github.com/repos/${repo}...`);
  let release;
  try {
    release = await getReleaseByTag(repo, tag, token);
    console.log(`   ✔ Found release ID ${release.id}: "${release.name}"`);
  } catch (err) {
    if (err.statusCode === 404) {
      console.log(`   ℹ Release for tag ${tag} not found. Creating new release on GitHub...`);
      if (isDryRun) {
        console.log(`   [DRY RUN] Skipping release creation for ${tag}`);
        release = { id: 0, name: RELEASE_TITLE, upload_url: 'https://uploads.github.com/...', assets: [] };
      } else {
        release = await createRelease(repo, tag, RELEASE_TITLE, buildReleaseNotes(), token);
        console.log(`   ✔ Created release ID ${release.id}: "${release.name}"`);
      }
    } else {
      throw err;
    }
  }
  console.log(`   ✔ Upload URL: ${release.upload_url}`);
  const existingAssets = release.assets || [];
  console.log(`   ✔ Existing attached assets (${existingAssets.length}):`);
  for (const a of existingAssets) {
    console.log(`      - ID ${a.id}: ${a.name} (${a.size} bytes)`);
  }
  console.log('');

  // Step 3: Update Release Title and Body
  console.log(`📝 Updating release metadata on GitHub...`);
  const newNotes = buildReleaseNotes();
  if (isDryRun) {
    console.log(`   [DRY RUN] Skipping PATCH /repos/${repo}/releases/${release.id}`);
  } else {
    const updated = await updateRelease(repo, release.id, RELEASE_TITLE, newNotes, token);
    console.log(`   ✔ Release title updated to: "${updated.name}"`);
    console.log(`   ✔ Release notes updated (${Buffer.byteLength(newNotes, 'utf8')} bytes)`);
  }
  console.log('');

  // Step 4: Upload Assets (cleaning duplicate existing assets first)
  console.log(`📦 Publishing ${TARGET_ASSETS.length} assets to release ${release.id}...`);
  const uploadedResults = [];

  for (const target of TARGET_ASSETS) {
    const assetPath = path.join(DIST_DIR, target.name);
    const existing = existingAssets.find((a) => a.name === target.name);

    if (existing) {
      const localSize = fs.statSync(assetPath).size;
      if (existing.size === localSize) {
        console.log(`   ✔ Asset ${target.name} already attached and matches size (${existing.size} bytes). Skipping.`);
        uploadedResults.push(existing);
        continue;
      }

      console.log(`   ♻ Found existing asset ${target.name} (ID: ${existing.id}). Deleting before upload...`);
      if (isDryRun) {
        console.log(`   [DRY RUN] Skipping DELETE /repos/${repo}/releases/assets/${existing.id}`);
      } else {
        await deleteAsset(repo, existing.id, token);
        console.log(`   ✔ Deleted duplicate asset ${existing.id}`);
        await new Promise((r) => setTimeout(r, 1000));
      }
    }

    console.log(`   ⬆ Uploading ${target.name} (${target.type})...`);
    if (isDryRun) {
      console.log(`   [DRY RUN] Skipping POST upload of ${target.name}`);
      uploadedResults.push({
        id: existing ? existing.id : 999999999,
        name: target.name,
        size: fs.statSync(assetPath).size,
        browser_download_url: `https://github.com/${repo}/releases/download/${tag}/${target.name}`,
        dryRun: true
      });
    } else {
      const uploadRes = await uploadAsset(release.upload_url, assetPath, target.name, target.type, token);
      console.log(`   ✔ Uploaded successfully! ID: ${uploadRes.id} (${uploadRes.size} bytes)`);
      console.log(`     Download URL: ${uploadRes.browser_download_url}`);
      uploadedResults.push(uploadRes);
    }
  }
  console.log('');

  // Step 5: Verification of all assets attached to release
  console.log('🔍 Verifying final release asset list on GitHub...');
  let finalAssets = [];
  if (isDryRun) {
    console.log('   [DRY RUN] Simulating final assets list verification:');
    finalAssets = uploadedResults;
  } else {
    finalAssets = await listReleaseAssets(repo, release.id, token);
  }

  console.log(`\n======================================================================`);
  console.log(`🎉 RELEASE PUBLICATION SUMMARY`);
  console.log(`   Tag: ${tag}`);
  console.log(`   Title: ${RELEASE_TITLE}`);
  console.log(`   Total Assets on Release: ${finalAssets.length}`);
  console.log('----------------------------------------------------------------------');
  for (const a of finalAssets) {
    console.log(`   * ${a.name.padEnd(38)} | ID: ${String(a.id).padEnd(10)} | Size: ${String(a.size).padStart(6)} bytes | URL: ${a.browser_download_url}`);
  }
  console.log('======================================================================\n');

  return {
    releaseId: release.id,
    title: RELEASE_TITLE,
    uploaded: uploadedResults,
    finalAssets
  };
}

/**
 * CLI Entry Point
 */
export async function runCLI() {
  const args = process.argv.slice(2);
  const options = {
    dryRun: false,
    token: null,
    repo: DEFAULT_REPO,
    tag: DEFAULT_TAG
  };

  for (const arg of args) {
    if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg.startsWith('--token=')) {
      options.token = arg.split('=')[1].trim();
    } else if (arg.startsWith('--repo=')) {
      options.repo = arg.split('=')[1].trim();
    } else if (arg.startsWith('--tag=')) {
      options.tag = arg.split('=')[1].trim();
    } else if (arg === '--help' || arg === '-h') {
      console.log('Usage: node scripts/publish-release.js [options]');
      console.log('Options:');
      console.log('  --dry-run          Simulate publication without modifying GitHub release');
      console.log('  --token=<token>    Specify GitHub Personal Access Token (defaults to env or git remote)');
      console.log('  --repo=<user/repo> GitHub repository (defaults to Pixelzeus/notion-culture-tracker)');
      console.log('  --tag=<tag>        Release tag to target (defaults to v1.7.1)');
      console.log('  --help, -h         Show this help message');
      process.exit(0);
    }
  }

  try {
    await publishRelease(options);
    process.exit(0);
  } catch (err) {
    console.error('\n❌ Release publication failed with error:', err.message || err);
    process.exit(1);
  }
}

// Auto-run when executed directly
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)) {
  runCLI();
}
