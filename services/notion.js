// Client API Notion pour Tracking Culture avec application des templates de page

import {
  NOTION_KNOWN_GENRES,
  NOTION_KNOWN_PLATFORMS,
  NOTION_KNOWN_GAME_PLATFORMS,
  NOTION_KNOWN_GAME_GENRES,
  NOTION_KNOWN_YEARS,
  DEFAULT_CONFIG
} from './config.js';
import { renderTemplateBlocks } from './template-engine.js';
import { DEFAULT_SCHEMA } from './schema.default.js';
import { safeFetch } from './fetch-proxy.js';
import { browserAPI } from './browser-adapter.js';
import { buildNotionProperties } from './notion-adapter.js';
import { formatDatabaseId } from './schema-discovery.js';
import { NOTION_API_URL, buildNotionHeaders, notionFetchWithRetry } from './notion-http.js';
import { getCachedLookups } from './lookup-sync.js';

const UPPERCASE_ACRONYMS = new Set(['rpg', 'jrpg', 'fps', 'tps', 'mmo', 'nes']);

function formatLabel(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (UPPERCASE_ACRONYMS.has(s.toLowerCase())) return s.toUpperCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function buildReverseDict(dict) {
  const reverse = {};
  for (const [label, id] of Object.entries(dict)) {
    if (!reverse[id]) {
      reverse[id] = formatLabel(label);
    }
  }
  return reverse;
}

function isNotionUuid(val) {
  return typeof val === 'string' && /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i.test(val.trim());
}

function getHeaders(apiKey) {
  return buildNotionHeaders(apiKey);
}

export async function testNotionConnection(config) {
  const apiKey = config.notionApiKey || DEFAULT_CONFIG.notionApiKey;
  if (!apiKey) throw new Error('Clé API Notion manquante.');
  const dbId = formatDatabaseId(config.moviesDbId || DEFAULT_CONFIG.moviesDbId);
  if (!dbId) throw new Error('ID de base de données Films manquant.');
  const res = await notionFetchWithRetry(`${NOTION_API_URL}/databases/${dbId}`, {
    method: 'GET',
    headers: getHeaders(apiKey)
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: res.statusText }));
    if (res.status === 401) {
      throw new Error('Clé API Notion invalide (401). Vérifiez votre token d\'intégration.');
    }
    if (res.status === 404) {
      throw new Error('Base introuvable ou non partagée (404). Partagez-la via "•••" → Connexions dans Notion.');
    }
    throw new Error(`Échec connexion Notion (${res.status}): ${err.message || 'Vérifiez la clé et le partage de la base.'}`);
  }
  return true;
}

export async function testGamesDbConnection(config) {
  const apiKey = config.gamesDbApiKey || DEFAULT_CONFIG.gamesDbApiKey;
  if (!apiKey) throw new Error('Clé API TheGamesDB manquante.');
  const res = await safeFetch(`https://api.thegamesdb.net/v1/Games/ByGameName?apikey=${encodeURIComponent(apiKey)}&name=Zelda&fields=overview`);
  if (!res.ok) {
    throw new Error(`TheGamesDB (${res.status}): ${res.statusText}`);
  }
  return true;
}

// Matching genres Films / Séries
export function matchGenresToNotion(tmdbGenres) {
  if (!Array.isArray(tmdbGenres)) return [];
  const matchedIds = new Set();

  for (const g of tmdbGenres) {
    const normalized = g.trim().toLowerCase();
    if (NOTION_KNOWN_GENRES[normalized]) {
      matchedIds.add(NOTION_KNOWN_GENRES[normalized]);
      continue;
    }
    for (const [key, id] of Object.entries(NOTION_KNOWN_GENRES)) {
      if (normalized.includes(key) || key.includes(normalized)) {
        matchedIds.add(id);
        break;
      }
    }
  }

  return Array.from(matchedIds);
}

// Matching genres Jeux Vidéo
export function matchGameGenresToNotion(gameGenres) {
  if (!Array.isArray(gameGenres)) return [];
  const matchedIds = new Set();

  for (const g of gameGenres) {
    const normalized = g.trim().toLowerCase();
    if (NOTION_KNOWN_GAME_GENRES[normalized]) {
      matchedIds.add(NOTION_KNOWN_GAME_GENRES[normalized]);
      continue;
    }
    for (const [key, id] of Object.entries(NOTION_KNOWN_GAME_GENRES)) {
      if (normalized.includes(key) || key.includes(normalized)) {
        matchedIds.add(id);
        break;
      }
    }
  }

  return Array.from(matchedIds);
}

// Matching plateformes Films / Séries
export function matchPlatformToNotion(suggestedProviders) {
  if (!Array.isArray(suggestedProviders) || suggestedProviders.length === 0) return null;

  for (const prov of suggestedProviders) {
    const pNorm = prov.toLowerCase().replace(/[^a-z0-9]/g, '');
    const found = NOTION_KNOWN_PLATFORMS.find(p => {
      const targetNorm = p.name.toLowerCase().replace(/[^a-z0-9]/g, '');
      return targetNorm.includes(pNorm) || pNorm.includes(targetNorm);
    });
    if (found) return found.id;
  }
  return null;
}

// Matching plateformes Jeux Vidéo
export function matchGamePlatformToNotion(rawPlatformName) {
  if (!rawPlatformName) return null;
  const pNorm = rawPlatformName.toLowerCase().replace(/[^a-z0-9]/g, '');

  // Chercher correspondance directe
  for (const p of NOTION_KNOWN_GAME_PLATFORMS) {
    const targetNorm = p.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (targetNorm === pNorm || pNorm.includes(targetNorm) || targetNorm.includes(pNorm)) {
      return p.id;
    }
  }

  // Règles spécifiques
  if (pNorm.includes('steam') || pNorm.includes('windows') || pNorm === 'pc') {
    const steam = NOTION_KNOWN_GAME_PLATFORMS.find(p => p.name === 'Steam');
    if (steam) return steam.id;
  }
  if (pNorm.includes('switch')) {
    const sw = NOTION_KNOWN_GAME_PLATFORMS.find(p => p.name === 'Nintendo Switch');
    if (sw) return sw.id;
  }
  if (pNorm.includes('playstation5') || pNorm.includes('ps5')) {
    const ps5 = NOTION_KNOWN_GAME_PLATFORMS.find(p => p.name === 'Playstation 5');
    if (ps5) return ps5.id;
  }
  if (pNorm.includes('playstation4') || pNorm.includes('ps4')) {
    const ps4 = NOTION_KNOWN_GAME_PLATFORMS.find(p => p.name === 'Playstation 4');
    if (ps4) return ps4.id;
  }
  if (pNorm.includes('snes') || pNorm.includes('supernintendo')) {
    const snes = NOTION_KNOWN_GAME_PLATFORMS.find(p => p.name === 'Super Nintendo');
    if (snes) return snes.id;
  }

  return null;
}

export async function createMediaPage(itemData, config) {
  const apiKey = config.notionApiKey || DEFAULT_CONFIG.notionApiKey;
  if (!apiKey) throw new Error('Clé API Notion manquante.');

  const isGame = itemData.isGame === true;
  const isMovie = itemData.isMovie === true;
  const mediaType = isGame ? 'game' : (isMovie ? 'movie' : 'tv');

  // 1. Charger le schéma actif (storage local ou DEFAULT_SCHEMA)
  let activeSchema = config.schema || config.cultureTrackerSchema || null;
  if (!activeSchema && browserAPI?.storage?.local) {
    try {
      const storage = await browserAPI.storage.local.get('cultureTrackerSchema');
      if (storage && storage.cultureTrackerSchema) {
        activeSchema = storage.cultureTrackerSchema;
      }
    } catch (e) {
      console.warn('Erreur lecture storage local pour le schéma Notion:', e);
    }
  }
  if (!activeSchema) {
    activeSchema = DEFAULT_SCHEMA;
  }

  const mediaSchema = activeSchema.mediaTypes?.[mediaType] || DEFAULT_SCHEMA.mediaTypes[mediaType];

  // 2. Préparation des tables de correspondance (priorité aux tables dynamiques synchronisées)
  const cachedLookups = config.lookupTables ? null : await getCachedLookups();
  const dynamicTables = config.lookupTables || cachedLookups?.tables || {};
  const dynamicEntries = cachedLookups?.entries || {};

  const lookupTables = {
    genres: { ...NOTION_KNOWN_GENRES, ...(dynamicTables.genres || {}) },
    gameGenres: { ...NOTION_KNOWN_GAME_GENRES, ...(dynamicTables.gameGenres || {}) },
    platforms: { ...Object.fromEntries(NOTION_KNOWN_PLATFORMS.map(p => [p.name, p.id])), ...(dynamicTables.platforms || {}) },
    gamePlatforms: { ...Object.fromEntries(NOTION_KNOWN_GAME_PLATFORMS.map(p => [p.name, p.id])), ...(dynamicTables.gamePlatforms || {}) },
    years: { ...NOTION_KNOWN_YEARS, ...(dynamicTables.years || {}) }
  };

  const mergeDynamicReverse = (baseReverse, tableKey) => {
    const out = { ...baseReverse };
    if (Array.isArray(dynamicEntries[tableKey])) {
      for (const entry of dynamicEntries[tableKey]) {
        if (entry?.id && entry?.name) out[entry.id] = entry.name;
      }
    }
    return out;
  };

  const reverseGenres = mergeDynamicReverse(
    buildReverseDict(isGame ? NOTION_KNOWN_GAME_GENRES : NOTION_KNOWN_GENRES),
    isGame ? 'gameGenres' : 'genres'
  );
  const reversePlatforms = mergeDynamicReverse(
    Object.fromEntries((isGame ? NOTION_KNOWN_GAME_PLATFORMS : NOTION_KNOWN_PLATFORMS).map(p => [p.id, p.name])),
    isGame ? 'gamePlatforms' : 'platforms'
  );
  const reverseYears = mergeDynamicReverse(buildReverseDict(NOTION_KNOWN_YEARS), 'years');

  const getPropType = (key) => (mediaSchema.properties?.[key]?.type || '').toLowerCase();

  // Genres : UUIDs pour 'relation', libellés lisibles pour 'select' / 'multi_select' / 'rich_text'
  const genresPropType = getPropType('genres');
  let resolvedGenres;
  if (genresPropType === 'relation' || genresPropType === '') {
    resolvedGenres = (itemData.genreIds && itemData.genreIds.length > 0) ? itemData.genreIds : itemData.genres;
  } else {
    if (Array.isArray(itemData.genreIds) && itemData.genreIds.length > 0) {
      resolvedGenres = itemData.genreIds
        .map(id => reverseGenres[id] || (isNotionUuid(id) ? null : id))
        .filter(Boolean);
    } else if (Array.isArray(itemData.genres)) {
      resolvedGenres = itemData.genres
        .map(g => reverseGenres[g] || (isNotionUuid(g) ? null : g))
        .filter(Boolean);
    } else {
      resolvedGenres = itemData.genres;
    }
    if ((!resolvedGenres || resolvedGenres.length === 0) && Array.isArray(itemData.genres)) {
      resolvedGenres = itemData.genres.filter(g => g && !isNotionUuid(g));
    }
  }

  // Plateforme : UUID pour 'relation', nom lisible sinon
  const platformPropType = getPropType('platform');
  let resolvedPlatform;
  if (platformPropType === 'relation' || platformPropType === '') {
    resolvedPlatform = itemData.platformId || itemData.platform || itemData.gamePlatformName;
  } else {
    const rawPlat = itemData.platform || itemData.gamePlatformName || (itemData.platformId ? reversePlatforms[itemData.platformId] : null);
    resolvedPlatform = (rawPlat && reversePlatforms[rawPlat])
      ? reversePlatforms[rawPlat]
      : (rawPlat && !isNotionUuid(rawPlat) ? rawPlat : null);
  }

  // Année : UUID pour 'relation', valeur année lisible sinon
  const yearPropType = getPropType('year');
  let resolvedYear;
  if (yearPropType === 'relation' || yearPropType === '') {
    resolvedYear = itemData.yearWatchId || itemData.year;
  } else {
    const rawYear = itemData.year || itemData.releasedYear || (itemData.yearWatchId ? reverseYears[itemData.yearWatchId] : null);
    resolvedYear = (rawYear && reverseYears[rawYear])
      ? reverseYears[rawYear]
      : (rawYear && !isNotionUuid(rawYear) ? String(rawYear) : null);
  }

  // 3. Normalisation des données média pour l'adaptateur
  const ratingPropType = (mediaSchema.properties?.rating?.type || '').toLowerCase();
  let parsedRating = itemData.rating !== undefined ? itemData.rating : itemData.gameRating;
  if (typeof parsedRating === 'string') {
    if (ratingPropType === 'number' || ratingPropType === '') {
      if (parsedRating.startsWith('⭐')) {
        parsedRating = (parsedRating.match(/⭐/g) || []).length;
      } else if (!isNaN(parseFloat(parsedRating))) {
        parsedRating = parseFloat(parsedRating);
      }
    }
    // Pour 'select' / 'status' / 'rich_text', conserver le libellé texte d'origine
  }

  const normalizedItemData = {
    ...itemData,
    title: itemData.title || 'Sans titre',
    releaseDate: itemData.releaseDate || itemData.dateViewed,
    dateViewed: itemData.dateViewed || itemData.releaseDate,
    rating: parsedRating,
    status: itemData.status || itemData.gameStatus,
    genres: resolvedGenres,
    platform: resolvedPlatform,
    year: resolvedYear,
    casts: itemData.casts,
    playerSupport: itemData.playerSupport,
    copy: itemData.copy,
    totalEp: itemData.totalEp,
    currentEp: itemData.currentEp,
    url: itemData.storeUrl || itemData.url,
    favourite: itemData.isFavourite ? '♥ Favourite ♥' : undefined,
    isFavourite: itemData.isFavourite,
    notes: (itemData.notes && itemData.notes.trim() && itemData.notes.trim() !== (itemData.summary || '').trim())
      ? itemData.notes.slice(0, 1900)
      : undefined
  };

  // 4. Construction dynamique des propriétés Notion via l'adaptateur
  const properties = buildNotionProperties(normalizedItemData, mediaSchema, lookupTables);

  // 5. Routage de la base cible & injection du discriminant en mode unifié
  let targetDatabaseId;
  const isUnifiedMode = activeSchema.databaseMode === 'unified' && Boolean(activeSchema.unifiedDatabase?.databaseId);

  if (isUnifiedMode) {
    targetDatabaseId = formatDatabaseId(activeSchema.unifiedDatabase.databaseId);
    const typeProp = activeSchema.unifiedDatabase.typeProperty;
    const typePropName = (typeof typeProp === 'object' ? typeProp?.notionName : typeProp) || 'Type';
    const typeValue = activeSchema.unifiedDatabase.typeValues?.[mediaType] || (isGame ? 'Jeu Vidéo' : (isMovie ? 'Film' : 'Série TV'));
    properties[typePropName] = {
      select: { name: String(typeValue).replace(/,/g, ' ').trim().slice(0, 100) }
    };
  } else {
    if (isGame) {
      targetDatabaseId = formatDatabaseId(mediaSchema.databaseId || config.gamesDbId || DEFAULT_CONFIG.gamesDbId);
    } else if (isMovie) {
      targetDatabaseId = formatDatabaseId(mediaSchema.databaseId || config.moviesDbId || DEFAULT_CONFIG.moviesDbId);
    } else {
      targetDatabaseId = formatDatabaseId(mediaSchema.databaseId || config.tvShowsDbId || DEFAULT_CONFIG.tvShowsDbId);
    }
  }

  // 6. Image de couverture (Cover)
  let coverUrl = null;
  if (config.useBackdropAsCover && itemData.backdropUrl) {
    coverUrl = itemData.backdropUrl;
  } else if (itemData.posterUrl) {
    coverUrl = itemData.posterUrl;
  } else if (itemData.backdropUrl) {
    coverUrl = itemData.backdropUrl;
  }

  if (coverUrl && !coverUrl.startsWith('http://') && !coverUrl.startsWith('https://')) {
    coverUrl = null;
  }

  // 7. Icône de page Notion (emoji standard supporté directement par l'API Notion v1)
  let iconPayload;
  if (isGame) {
    iconPayload = { type: 'emoji', emoji: '🎮' };
  } else if (isMovie) {
    iconPayload = { type: 'emoji', emoji: '🎥' };
  } else {
    iconPayload = { type: 'emoji', emoji: itemData.type === '🎨 Anime' ? '🎨' : '📺' };
  }

  // 8. Génération des blocs de corps de page (Template)
  const isTemplateEnabled = typeof config.usePageTemplateOverride === 'boolean'
    ? config.usePageTemplateOverride
    : (config.usePageTemplate !== false && mediaSchema.usePageTemplate !== false);
  const templateDef = mediaSchema.templateBlocks || mediaSchema.template || (isGame ? 'game-default' : (isMovie ? 'movie-default' : 'tv-default'));
  const validPosterUrl = (itemData.posterUrl && itemData.posterUrl.startsWith('http'))
    ? itemData.posterUrl
    : ((itemData.backdropUrl && itemData.backdropUrl.startsWith('http')) ? itemData.backdropUrl : null);
  const pageSummary = itemData.summary || itemData.overview || itemData.notes || '';

  const vars = {
    title: itemData.title || '',
    overview: pageSummary,
    summary: pageSummary,
    releaseDate: itemData.releaseDate || '',
    year: itemData.releasedYear || '',
    rating: itemData.rating || itemData.gameRating || '',
    genres: Array.isArray(itemData.genres) ? itemData.genres.join(', ') : (itemData.genres || ''),
    cast: Array.isArray(itemData.casts) ? itemData.casts.join(', ') : (itemData.casts || ''),
    posterUrl: validPosterUrl,
    backdropUrl: itemData.backdropUrl || '',
    platform: itemData.platform || '',
    notes: itemData.notes || '',
    storeUrl: itemData.storeUrl || '',
    totalEp: itemData.totalEp !== undefined && itemData.totalEp !== null ? String(itemData.totalEp) : '',
    currentEp: itemData.currentEp !== undefined && itemData.currentEp !== null ? String(itemData.currentEp) : ''
  };

  const children = isTemplateEnabled
    ? renderTemplateBlocks(templateDef, vars, true, activeSchema.customTemplates)
    : [];

  const body = {
    parent: { database_id: targetDatabaseId },
    icon: iconPayload,
    properties,
    children
  };

  if (coverUrl) {
    body.cover = {
      type: 'external',
      external: { url: coverUrl }
    };
  }

  const res = await notionFetchWithRetry(`${NOTION_API_URL}/pages`, {
    method: 'POST',
    headers: getHeaders(apiKey),
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const errData = await res.json().catch(() => ({ message: res.statusText }));
    throw new Error(`Erreur création Notion (${res.status}): ${errData.message || 'Vérifiez les propriétés de la base.'}`);
  }

  const createdPage = await res.json();
  const safeUrl = (typeof createdPage.url === 'string' && /^https?:\/\//i.test(createdPage.url))
    ? createdPage.url
    : `https://notion.so/${String(createdPage.id || '').replace(/-/g, '')}`;
  return {
    id: createdPage.id,
    url: safeUrl
  };
}

// Ré-exports des modules d'architecture universelle pour compatibilité globale
export { buildNotionProperties, resolveLookupId, normalizeKey } from './notion-adapter.js';
export { renderTemplateBlocks, NotionBlocks, BUILTIN_TEMPLATES } from './template-engine.js';
export { inspectDatabase, generateSchemaRecommendation, formatDatabaseId, runDryRunDiagnostic, evaluatePropertyCompatibility } from './schema-discovery.js';
export { DEFAULT_SCHEMA } from './schema.default.js';

