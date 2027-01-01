// test/lookup-sync.test.js
// Tests unitaires pour lookup-sync, notion-http (retry 429/5xx),
// scoring intelligent des bases, migrations idempotentes et conformité manifest AMO.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { fetchRelationEntries, syncLookupTablesForSchema } from '../services/lookup-sync.js';
import { notionFetchWithRetry, verifyNotionToken } from '../services/notion-http.js';
import { autoMatchDatabases, scoreDatabaseForMedia, generateSchemaRecommendation } from '../services/schema-discovery.js';
import { migrateSnapshot, runMigrations, CURRENT_STORAGE_VERSION } from '../services/migrations.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;

function assert(cond, msg) {
  if (cond) {
    passed++;
    console.log(`  ✅ PASS: ${msg}`);
  } else {
    failed++;
    console.error(`  ❌ FAIL: ${msg}`);
  }
}

async function runTests() {
  console.log('🧪 1. Tests notionFetchWithRetry (HTTP 429 Retry-After & 503)');
  let callCount = 0;
  const slept = [];
  const res429 = await notionFetchWithRetry(
    'https://api.notion.com/v1/users/me',
    { method: 'GET' },
    {
      maxRetries: 2,
      baseDelayMs: 50,
      sleepFn: async (ms) => slept.push(ms),
      fetchFn: async () => {
        callCount++;
        if (callCount === 1) {
          return { ok: false, status: 429, statusText: 'Too Many Requests', headers: { get: (k) => k.toLowerCase() === 'retry-after' ? '1' : null } };
        }
        if (callCount === 2) {
          return { ok: false, status: 503, statusText: 'Service Unavailable', headers: { get: () => null } };
        }
        return { ok: true, status: 200, statusText: 'OK', json: async () => ({ id: 'bot-1', name: 'Tracker Bot' }) };
      }
    }
  );
  assert(res429.ok && res429.status === 200, 'notionFetchWithRetry réussit après 429 et 503');
  assert(callCount === 3, 'notionFetchWithRetry effectue exactement 3 tentatives');
  assert(slept[0] === 1000, 'Retry-After: 1 respecté (1000ms)');
  assert(slept[1] === 100, 'Backoff exponentiel appliqué sur 503 (100ms)');

  console.log('\n🧪 2. Tests verifyNotionToken (/v1/users/me)');
  const bot = await verifyNotionToken('secret_valid', {
    fetchFn: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ id: 'u1', name: 'Culture Tracker Bot', bot: { workspace_name: 'Mon Espace' } })
    })
  });
  assert(bot.ok && bot.botName === 'Culture Tracker Bot' && bot.workspaceName === 'Mon Espace', 'verifyNotionToken extrait le nom du bot et workspace');

  let err401 = null;
  try {
    await verifyNotionToken('secret_bad', {
      fetchFn: async () => ({ ok: false, status: 401, statusText: 'Unauthorized', json: async () => ({ message: 'invalid' }) })
    });
  } catch (e) {
    err401 = e;
  }
  assert(err401 && err401.message.includes('401'), 'verifyNotionToken signale clairement HTTP 401');

  console.log('\n🧪 3. Tests fetchRelationEntries (pagination & 404 guidé)');
  let qCount = 0;
  const paged = await fetchRelationEntries('312aec4b87d9814880f6f328c5638e77', 'secret_ok', {
    sleepFn: async () => {},
    fetchFn: async () => {
      qCount++;
      if (qCount === 1) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: [{ id: 'g-1', properties: { Name: { type: 'title', title: [{ plain_text: 'Sci-Fi' }] } } }],
            has_more: true,
            next_cursor: 'cur-2'
          })
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          results: [{ id: 'g-2', properties: { Nom: { type: 'title', title: [{ plain_text: 'Comédie' }] } } }],
          has_more: false
        })
      };
    }
  });
  assert(qCount === 2, 'fetchRelationEntries suit has_more / next_cursor sur 2 pages');
  assert(paged.entries.length === 2, 'fetchRelationEntries collecte les 2 entrées');
  assert(paged.map['sci-fi'] === 'g-1' && paged.map['comedie'] === 'g-2', 'Clés normalisées (accents & casse) indexées');

  let err404 = null;
  try {
    await fetchRelationEntries('312aec4b87d9814880f6f328c5638e77', 'secret_ok', {
      sleepFn: async () => {},
      fetchFn: async () => ({ ok: false, status: 404, statusText: 'Not Found', json: async () => ({ message: 'object_not_found' }) })
    });
  } catch (e) {
    err404 = e;
  }
  assert(err404 && err404.code === 'OBJECT_NOT_FOUND' && err404.message.includes('Connexions'), '404 relation produit un message guidant le partage Notion');

  console.log('\n🧪 4. Tests syncLookupTablesForSchema (dynamic + missingShares)');
  const syncRes = await syncLookupTablesForSchema(
    {
      databaseMode: 'distinct',
      mediaTypes: {
        movie: {
          databaseKey: 'moviesDbId',
          databaseId: 'db-movie',
          properties: {
            genres: { notionName: 'Genres', type: 'relation', lookupTable: 'genres' },
            year: { notionName: 'Year', type: 'relation', lookupTable: 'years' }
          }
        }
      }
    },
    'secret_ok',
    {
      persist: false,
      discoveredDbs: {
        'db-movie': {
          properties: {
            Genres: { name: 'Genres', type: 'relation', relationDatabaseId: 'db-genres' },
            Year: { name: 'Year', type: 'relation', relationDatabaseId: 'db-years-private' }
          }
        }
      },
      fetchEntriesFn: async (dbId) => {
        if (dbId === 'db-years-private') {
          const e = new Error('Non partagée');
          e.code = 'OBJECT_NOT_FOUND';
          e.status = 404;
          throw e;
        }
        return { entries: [{ id: 'y-1', name: 'Action' }], map: { action: 'y-1' } };
      }
    }
  );
  assert(syncRes.summary.syncedTables.includes('genres'), 'Table genres synchronisée');
  assert(syncRes.summary.totalEntries === 1, '1 entrée synchronisée');
  assert(syncRes.summary.missingShares.length === 1 && syncRes.summary.missingShares[0].table === 'years', 'Base non partagée rapportée dans missingShares');

  console.log('\n🧪 5. Tests scoreDatabaseForMedia & autoMatchDatabases');
  const sampleDbs = [
    { id: '1', cleanId: '1', title: 'Catalogue Visionnage', propertyNames: ['Title', 'Watch Status', 'Total Episodes', 'Rating', 'Genres'] },
    { id: '2', cleanId: '2', title: 'Ma Vidéothèque Films', propertyNames: ['Title', 'Watch Status', 'Casting', 'Release Date', 'Rating'] },
    { id: '3', cleanId: '3', title: 'Backlog Gaming', propertyNames: ['Title', 'Game Platform', 'Player Support', 'Copy', 'Rating'] },
    { id: '4', cleanId: '4', title: 'Genres', propertyNames: ['Name'] },
    { id: '5', cleanId: '5', title: 'Culture Tracker Hub', propertyNames: ['Title', 'Type', 'Total Episodes', 'Player Support', 'Rating'] }
  ];
  const matched = autoMatchDatabases(sampleDbs);
  assert(matched.tv?.cleanId === '1', 'Score colonnes identifie la base TV malgré titre ambigu');
  assert(matched.movie?.cleanId === '2', 'Score identifie la base Films');
  assert(matched.game?.cleanId === '3', 'Score identifie la base Jeux Vidéo');
  assert(matched.unified?.cleanId === '5', 'Score identifie la base Unifiée');
  assert(scoreDatabaseForMedia(sampleDbs[3], 'movie') < 25, 'Table de lookup simple rejetée');

  const recWarn = generateSchemaRecommendation({
    id: 'm1',
    title: 'Movies',
    properties: { Title: { type: 'title' }, Genres: { type: 'select', options: [] } }
  }, 'movie');
  assert(Array.isArray(recWarn.warnings) && recWarn.warnings.some(w => w.includes('select')), 'generateSchemaRecommendation avertit si Genres est en select');

  console.log('\n🧪 6. Tests migrations (idempotence & backup)');
  const snap = migrateSnapshot({
    storageVersion: 1,
    config: { moviesDbId: 'https://www.notion.so/my-db-e62d1861c71282cc94db810409d6efa3?v=0' },
    schema: {
      databaseMode: 'distinct',
      mediaTypes: {
        movie: {
          databaseId: 'e62d1861c71282cc94db810409d6efa3?v=0',
          properties: { title: { notionName: 'Title', type: 'title' } }
        }
      }
    }
  });
  assert(snap.migrated === true && snap.storageVersion === CURRENT_STORAGE_VERSION, 'Migration v1 -> v2 effectuée');
  assert(snap.config.moviesDbId === 'e62d1861-c712-82cc-94db-810409d6efa3', 'URL ?v=0 nettoyée en UUID dans config');
  assert(snap.schema.mediaTypes.movie.databaseId === 'e62d1861-c712-82cc-94db-810409d6efa3', 'URL ?v=0 nettoyée en UUID dans schema');
  const snap2 = migrateSnapshot({ storageVersion: snap.storageVersion, config: snap.config, schema: snap.schema });
  assert(snap2.migrated === false, 'Migration v2 -> v2 strictement idempotente');

  const mem = { cultureTrackerStorageVersion: 1, cultureTrackerConfig: { moviesDbId: 'e62d1861c71282cc94db810409d6efa3?v=0' } };
  const mockStorage = {
    get: async (keys) => {
      const out = {};
      for (const k of keys) if (k in mem) out[k] = mem[k];
      return out;
    },
    set: async (items) => Object.assign(mem, items)
  };
  await runMigrations({ storage: mockStorage });
  assert(Boolean(mem.cultureTrackerBackupPrev), 'Sauvegarde cultureTrackerBackupPrev créée avant migration');
  assert(mem.cultureTrackerStorageVersion === CURRENT_STORAGE_VERSION, 'Version stockage mise à jour');

  console.log('\n🧪 7. Tests conformité manifest Firefox AMO');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'manifest.json'), 'utf8'));
  const gecko = manifest.browser_specific_settings?.gecko || {};
  assert(Array.isArray(gecko.data_collection_permissions?.required) && gecko.data_collection_permissions.required.includes('none'), 'manifest.json déclare data_collection_permissions.required: ["none"]');
  assert(typeof gecko.update_url === 'string' && gecko.update_url.startsWith('https://'), 'manifest.json déclare update_url HTTPS');

  console.log('\n🧪 8. Tests régression generateSchemaRecommendation (ordre défavorable & read-only)');
  const tvRec = generateSchemaRecommendation({
    id: 'tv-db',
    title: 'All TV Shows',
    properties: {
      'Type': { type: 'select', options: [{ name: '📺 TV show' }] },
      'Date viewed': { type: 'date' },
      'Notes': { type: 'rich_text' },
      'Ep Status': { type: 'formula' },
      'État': { type: 'status' },
      'Genres': { type: 'relation', relationDatabaseId: 'g-db' },
      'Release Date': { type: 'date' },
      'Rating': { type: 'select', options: [{ name: '⭐⭐⭐⭐' }] },
      'Watch Status': { type: 'select', options: [{ name: '🔵 To Watch' }] },
      'Released Year': { type: 'number' },
      'Year Watched': { type: 'relation', relationDatabaseId: 'y-db' },
      'Total Episodes': { type: 'number' },
      'Platforms': { type: 'relation', relationDatabaseId: 'p-db' },
      'Title': { type: 'title' }
    }
  }, 'tv');
  assert(tvRec.recommendedProperties.genres?.notionName === 'Genres', 'TV: Genres (relation) choisi avant Type (select)');
  assert(tvRec.recommendedProperties.releaseDate?.notionName === 'Release Date', 'TV: Release Date choisi avant Date viewed');
  assert(tvRec.recommendedProperties.rating?.notionName === 'Rating', 'TV: Rating (select) choisi avant Notes (rich_text)');
  assert(tvRec.recommendedProperties.status?.notionName === 'Watch Status', 'TV: Watch Status choisi avant Ep Status (formula)');
  assert(tvRec.recommendedProperties.year?.notionName === 'Year Watched', 'TV: Year Watched choisi avant Released Year');

  const gameRec = generateSchemaRecommendation({
    id: 'game-db',
    title: 'TBP - All Games',
    properties: {
      'Player Support': { type: 'multi_select' },
      'État': { type: 'status' },
      'Notes': { type: 'rich_text' },
      'Game Platform': { type: 'relation', relationDatabaseId: 'gp-db' },
      'Game Status': { type: 'select' },
      'Overall Rating': { type: 'select' },
      'Copy': { type: 'select' },
      'Genres': { type: 'relation', relationDatabaseId: 'gg-db' },
      'Year Played': { type: 'relation', relationDatabaseId: 'y-db' },
      'Release Date': { type: 'date' },
      'Title': { type: 'title' }
    }
  }, 'game');
  assert(gameRec.recommendedProperties.platform?.notionName === 'Game Platform', 'Game: Game Platform choisi avant Player Support');
  assert(gameRec.recommendedProperties.playerSupport?.notionName === 'Player Support', 'Game: Player Support mappé sur playerSupport');
  assert(gameRec.recommendedProperties.status?.notionName === 'Game Status', 'Game: Game Status choisi avant État');
  assert(gameRec.recommendedProperties.rating?.notionName === 'Overall Rating', 'Game: Overall Rating choisi avant Notes');

  const preset = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, 'presets', 'pixelzeus-template.json'), 'utf8'));
  assert(preset.mediaTypes.movie.properties.rating.type === 'select', 'Preset: movie.rating en select');
  assert(preset.mediaTypes.tv.properties.rating.type === 'select', 'Preset: tv.rating en select');
  assert(preset.mediaTypes.game.properties.rating.type === 'select', 'Preset: game.rating en select');
  assert(preset.mediaTypes.game.properties.playerSupport.type === 'multi_select', 'Preset: game.playerSupport en multi_select');
  assert(preset.mediaTypes.game.properties.status.defaultValue === 'Want To Play', 'Preset: game.status défaut Want To Play');
  assert(preset.mediaTypes.game.properties.copy.defaultValue === 'Digital Copy', 'Preset: game.copy défaut Digital Copy');

  console.log(`\n========================================`);
  console.log(`RÉSULTAT GLOBAL LOOKUP/ONBOARDING: ${passed} PASSÉS, ${failed} ÉCHECS`);
  if (failed > 0) process.exit(1);
  console.log('🎉 TOUS LES TESTS LOOKUP/ONBOARDING SONT AU VERT !');
}

runTests().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
