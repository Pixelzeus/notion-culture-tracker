// services/migrations.js
// Versionnage et migrations idempotentes du stockage local (config & schéma)
// Sauvegarde automatique avant toute migration pour prévenir toute perte de données.

import { browserAPI } from './browser-adapter.js';
import { formatDatabaseId } from './schema-discovery.js';
import { DEFAULT_SCHEMA, validateSchema } from './schema.default.js';

export const CURRENT_STORAGE_VERSION = 2;
export const BACKUP_STORAGE_KEY = 'cultureTrackerBackupPrev';

const DB_CONFIG_KEYS = [
  'moviesDbId',
  'tvShowsDbId',
  'gamesDbId',
  'gamePlatformsDbId',
  'gameGenresDbId',
  'genresDbId',
  'platformsDbId',
  'yearlyReviewDbId'
];

function sanitizeIdField(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return formatDatabaseId(trimmed);
}

/**
 * Applique de façon idempotente la migration v1 -> v2 sur un snapshot { config, schema }.
 * @param {{ config?: any, schema?: any, storageVersion?: number }} snapshot
 * @returns {{ migrated: boolean, storageVersion: number, config: any, schema: any, notes: string[] }}
 */
export function migrateSnapshot(snapshot = {}) {
  const notes = [];
  let migrated = false;

  const config = (snapshot.config && typeof snapshot.config === 'object')
    ? JSON.parse(JSON.stringify(snapshot.config))
    : {};

  let schema = (snapshot.schema && typeof snapshot.schema === 'object' && !Array.isArray(snapshot.schema))
    ? JSON.parse(JSON.stringify(snapshot.schema))
    : null;

  // 1. Validation & repli propre du schéma si corrompu
  if (schema && !validateSchema(schema).valid) {
    notes.push('Schéma stocké invalide restauré vers DEFAULT_SCHEMA.');
    schema = JSON.parse(JSON.stringify(DEFAULT_SCHEMA));
    migrated = true;
  }

  // 2. Sanitisation de tous les IDs de bases dans config (retrait ?v=..., URLs complètes, ancres)
  for (const key of DB_CONFIG_KEYS) {
    if (typeof config[key] === 'string' && config[key].trim()) {
      const cleaned = sanitizeIdField(config[key]);
      if (cleaned !== config[key]) {
        config[key] = cleaned;
        notes.push(`config.${key} nettoyé au format UUID standard.`);
        migrated = true;
      }
    }
  }

  // 3. Sanitisation des IDs de bases et normalisation structurelle dans schema
  if (schema) {
    if (!schema.databaseMode) {
      schema.databaseMode = 'distinct';
      migrated = true;
    }
    if (schema.unifiedDatabase && typeof schema.unifiedDatabase.databaseId === 'string' && schema.unifiedDatabase.databaseId.trim()) {
      const cleaned = sanitizeIdField(schema.unifiedDatabase.databaseId);
      if (cleaned !== schema.unifiedDatabase.databaseId) {
        schema.unifiedDatabase.databaseId = cleaned;
        notes.push('schema.unifiedDatabase.databaseId nettoyé.');
        migrated = true;
      }
    }
    for (const media of ['movie', 'tv', 'game']) {
      const m = schema.mediaTypes?.[media];
      if (!m) continue;
      if (typeof m.databaseId === 'string' && m.databaseId.trim()) {
        const cleaned = sanitizeIdField(m.databaseId);
        if (cleaned !== m.databaseId) {
          m.databaseId = cleaned;
          notes.push(`schema.mediaTypes.${media}.databaseId nettoyé.`);
          migrated = true;
        }
      }
      if (m.usePageTemplate === undefined) {
        m.usePageTemplate = true;
        migrated = true;
      }
    }
    if (schema.schemaVersion !== CURRENT_STORAGE_VERSION) {
      schema.schemaVersion = CURRENT_STORAGE_VERSION;
      migrated = true;
    }
  }

  if (config.configVersion !== CURRENT_STORAGE_VERSION) {
    config.configVersion = CURRENT_STORAGE_VERSION;
    migrated = true;
  }

  const prevVersion = typeof snapshot.storageVersion === 'number' ? snapshot.storageVersion : 1;
  if (prevVersion < CURRENT_STORAGE_VERSION) {
    migrated = true;
    notes.push(`Version de stockage mise à niveau : v${prevVersion} → v${CURRENT_STORAGE_VERSION}.`);
  }

  return {
    migrated,
    storageVersion: CURRENT_STORAGE_VERSION,
    config,
    schema,
    notes
  };
}

/**
 * Exécute les migrations sur browserAPI.storage.local avec sauvegarde de secours préalable.
 * Idempotent et sûr en cas d'absence de stockage.
 * @param {{ storage?: { get: Function, set: Function } }} [options={}]
 * @returns {Promise<{ migrated: boolean, storageVersion: number, notes: string[] }>}
 */
export async function runMigrations(options = {}) {
  const storage = options.storage || browserAPI?.storage?.local;
  if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function') {
    return { migrated: false, storageVersion: CURRENT_STORAGE_VERSION, notes: ['Stockage local indisponible.'] };
  }

  try {
    const raw = await storage.get([
      'cultureTrackerConfig',
      'cultureTrackerSchema',
      'cultureTrackerStorageVersion'
    ]);

    const currentSnapshot = {
      config: raw?.cultureTrackerConfig || null,
      schema: raw?.cultureTrackerSchema || null,
      storageVersion: raw?.cultureTrackerStorageVersion
    };

    const result = migrateSnapshot(currentSnapshot);
    if (!result.migrated) {
      return { migrated: false, storageVersion: result.storageVersion, notes: result.notes };
    }

    const updates = {
      cultureTrackerStorageVersion: result.storageVersion,
      cultureTrackerConfig: result.config
    };

    if (raw?.cultureTrackerConfig || raw?.cultureTrackerSchema) {
      updates[BACKUP_STORAGE_KEY] = {
        backedUpAt: new Date().toISOString(),
        storageVersion: currentSnapshot.storageVersion || 1,
        cultureTrackerConfig: currentSnapshot.config,
        cultureTrackerSchema: currentSnapshot.schema
      };
    }

    if (result.schema) {
      updates.cultureTrackerSchema = result.schema;
    }

    await storage.set(updates);
    return { migrated: true, storageVersion: result.storageVersion, notes: result.notes };
  } catch (err) {
    console.warn('Erreur lors de la migration du stockage:', err);
    return { migrated: false, storageVersion: CURRENT_STORAGE_VERSION, notes: [err.message || String(err)] };
  }
}
