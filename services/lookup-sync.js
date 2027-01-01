// services/lookup-sync.js
// Synchronisation dynamique des bases de relation Notion (Genres, Plateformes, Années)
// Exploite relationDatabaseId déjà extrait par schema-discovery.js pour s'adapter à N'IMPORTE QUEL template.

import { browserAPI } from './browser-adapter.js';
import { normalizeKey } from './notion-adapter.js';
import { NOTION_API_URL, buildNotionHeaders, notionFetchWithRetry } from './notion-http.js';
import { formatDatabaseId, inspectDatabase } from './schema-discovery.js';

export const LOOKUP_STORAGE_KEY = 'cultureTrackerLookups';

/**
 * Extrait le titre texte brut d'une page Notion (trouve dynamiquement la propriété de type 'title').
 * @param {Object} page
 * @returns {string}
 */
function extractPageTitle(page) {
  if (!page || !page.properties || typeof page.properties !== 'object') return '';
  for (const prop of Object.values(page.properties)) {
    if (prop && prop.type === 'title' && Array.isArray(prop.title)) {
      const text = prop.title.map(t => t.plain_text || t.text?.content || '').join('').trim();
      if (text) return text;
    }
  }
  return '';
}

/**
 * Interroge une base de relation Notion avec pagination complète (has_more / next_cursor).
 * @param {string} databaseId
 * @param {string} apiKey
 * @param {{ fetchFn?: Function, sleepFn?: Function, maxPages?: number }} [options={}]
 * @returns {Promise<{ entries: Array<{ id: string, name: string }>, map: Record<string, string> }>}
 */
export async function fetchRelationEntries(databaseId, apiKey, options = {}) {
  if (!databaseId) throw new Error('ID de base de relation Notion manquant.');
  if (!apiKey || !String(apiKey).trim()) throw new Error('Clé API Notion manquante.');

  const cleanId = formatDatabaseId(databaseId);
  const maxPages = typeof options.maxPages === 'number' ? options.maxPages : 10;
  const entries = [];
  const map = {};
  let cursor = undefined;
  let pageCount = 0;

  do {
    const body = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;

    const res = await notionFetchWithRetry(`${NOTION_API_URL}/databases/${cleanId}/query`, {
      method: 'POST',
      headers: buildNotionHeaders(apiKey),
      body: JSON.stringify(body)
    }, options);

    if (!res.ok) {
      const err = await res.json().catch(() => ({ message: res.statusText }));
      if (res.status === 404) {
        const notFoundErr = new Error(
          `Base de relation inaccessible (${cleanId}) : partagez cette base avec votre intégration dans Notion (menu "•••" → Connexions).`
        );
        notFoundErr.code = 'OBJECT_NOT_FOUND';
        notFoundErr.status = 404;
        notFoundErr.databaseId = cleanId;
        throw notFoundErr;
      }
      throw new Error(`Échec lecture base de relation (${res.status}): ${err.message || res.statusText}`);
    }

    const data = await res.json().catch(() => ({ results: [], has_more: false }));
    const results = Array.isArray(data?.results) ? data.results : [];

    for (const page of results) {
      if (!page || !page.id) continue;
      const name = extractPageTitle(page);
      if (!name) continue;
      entries.push({ id: page.id, name });
      const norm = normalizeKey(name);
      if (norm && !map[norm]) {
        map[norm] = page.id;
      }
      if (!map[name]) {
        map[name] = page.id;
      }
    }

    cursor = data?.has_more ? data.next_cursor : undefined;
    pageCount++;
  } while (cursor && pageCount < maxPages);

  return { entries, map };
}

/**
 * Synchronise automatiquement toutes les tables de relation référencées par un schéma actif.
 * @param {Object} schema Schéma Culture Tracker actif
 * @param {string} apiKey Clé secrète Notion
 * @param {{ inspectFn?: Function, fetchEntriesFn?: Function, discoveredDbs?: Record<string, any>, fallbackConfig?: Record<string, any>, persist?: boolean }} [options={}]
 * @returns {Promise<{ updatedAt: string, tables: Record<string, Record<string, string>>, entries: Record<string, Array<{id: string, name: string}>>, summary: { syncedTables: string[], totalEntries: number, warnings: string[], missingShares: Array<{table: string, databaseId: string, message: string}> } }>}
 */
export async function syncLookupTablesForSchema(schema, apiKey, options = {}) {
  if (!apiKey || !String(apiKey).trim()) {
    throw new Error('Clé API Notion manquante pour synchroniser les tables de relation.');
  }

  const inspect = options.inspectFn || inspectDatabase;
  const fetchEntries = options.fetchEntriesFn || fetchRelationEntries;
  const discoveredDbs = options.discoveredDbs || {};
  const fallback = options.fallbackConfig || {};
  const shouldPersist = options.persist !== false;

  const tables = {};
  const entries = {};
  const warnings = [];
  const missingShares = [];
  const relationDbByTable = {};

  const isUnified = schema?.databaseMode === 'unified' && Boolean(schema?.unifiedDatabase?.databaseId);

  const mediaKeys = ['movie', 'tv', 'game'];
  for (const media of mediaKeys) {
    const mediaCfg = schema?.mediaTypes?.[media];
    if (!mediaCfg || !mediaCfg.properties) continue;

    const rawDbId = isUnified
      ? schema.unifiedDatabase.databaseId
      : (mediaCfg.databaseId || fallback[mediaCfg.databaseKey] || '');

    if (!rawDbId) continue;

    let metadata = discoveredDbs[rawDbId] || discoveredDbs[formatDatabaseId(rawDbId)] || null;
    if (!metadata) {
      try {
        metadata = await inspect(rawDbId, apiKey);
      } catch (err) {
        warnings.push(`[${media}] Impossible d'inspecter la base (${rawDbId}): ${err.message}`);
        continue;
      }
    }

    const detectedProps = metadata?.properties || {};
    for (const [, propDef] of Object.entries(mediaCfg.properties)) {
      if (!propDef || propDef.notMapped === true) continue;
      if ((propDef.type || '').toLowerCase() !== 'relation') continue;
      const lookupTable = propDef.lookupTable;
      const notionName = propDef.notionName;
      if (!lookupTable || !notionName) continue;

      if (relationDbByTable[lookupTable]) continue;

      let realProp = detectedProps[notionName];
      if (!realProp) {
        const target = normalizeKey(notionName);
        realProp = Object.values(detectedProps).find(p => normalizeKey(p.name) === target);
      }

      if (realProp?.relationDatabaseId) {
        relationDbByTable[lookupTable] = realProp.relationDatabaseId;
      }
    }
  }

  let totalEntries = 0;
  const syncedTables = [];

  for (const [tableName, relDbId] of Object.entries(relationDbByTable)) {
    try {
      const res = await fetchEntries(relDbId, apiKey, options);
      tables[tableName] = res.map;
      entries[tableName] = res.entries;
      syncedTables.push(tableName);
      totalEntries += res.entries.length;
    } catch (err) {
      const msg = err.message || String(err);
      if (err.code === 'OBJECT_NOT_FOUND' || err.status === 404) {
        missingShares.push({
          table: tableName,
          databaseId: formatDatabaseId(relDbId),
          message: msg
        });
      }
      warnings.push(`[${tableName}] ${msg}`);
    }
  }

  const payload = {
    updatedAt: new Date().toISOString(),
    tables,
    entries,
    summary: {
      syncedTables,
      totalEntries,
      warnings,
      missingShares
    }
  };

  if (shouldPersist && browserAPI?.storage?.local) {
    try {
      await browserAPI.storage.local.set({ [LOOKUP_STORAGE_KEY]: payload });
    } catch (err) {
      console.warn('Impossible de persister cultureTrackerLookups:', err);
    }
  }

  return payload;
}

/**
 * Lit les tables de correspondance dynamiques stockées localement.
 * @returns {Promise<{ updatedAt: string|null, tables: Record<string, Record<string, string>>, entries: Record<string, Array<{id: string, name: string}>> } | null>}
 */
export async function getCachedLookups() {
  if (!browserAPI?.storage?.local) return null;
  try {
    const data = await browserAPI.storage.local.get(LOOKUP_STORAGE_KEY);
    if (data && data[LOOKUP_STORAGE_KEY] && typeof data[LOOKUP_STORAGE_KEY] === 'object') {
      return data[LOOKUP_STORAGE_KEY];
    }
  } catch (err) {
    console.warn('Erreur lecture cultureTrackerLookups:', err);
  }
  return null;
}
