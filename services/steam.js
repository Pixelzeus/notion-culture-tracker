// Client API Steam Store pour la recherche de jeux vidéo
import { safeFetch } from './fetch-proxy.js';

export async function searchSteamGames(query) {
  if (!query || !query.trim()) return [];

  const url = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(query.trim())}&l=french&cc=FR`;
  const res = await safeFetch(url);
  if (!res.ok) {
    throw new Error(`Erreur recherche Steam (${res.status})`);
  }

  const data = await res.json();
  const items = data.items || [];

  return items.map(item => {
    const appId = item.id;
    return {
      id: appId,
      mediaType: 'game',
      source: 'steam',
      isGame: true,
      title: item.name,
      originalTitle: 'Plateforme : Steam (PC)',
      releaseDate: null,
      year: null,
      posterUrl: `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/library_600x900_2x.jpg`,
      backdropUrl: `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`,
      overview: 'Jeu vidéo disponible sur Steam.',
      voteAverage: null,
      platform: 'Steam'
    };
  });
}

const FRENCH_MONTHS = {
  'janv': '01', 'janvier': '01', 'jan': '01',
  'fevr': '02', 'fev': '02', 'fevrier': '02', 'feb': '02',
  'mars': '03', 'mar': '03',
  'avr': '04', 'avril': '04', 'apr': '04',
  'mai': '05', 'may': '05',
  'juin': '06', 'jun': '06',
  'juil': '07', 'juillet': '07', 'jul': '07',
  'aout': '08', 'aug': '08',
  'sept': '09', 'sep': '09', 'septembre': '09',
  'oct': '10', 'octobre': '10',
  'nov': '11', 'novembre': '11',
  'dec': '12', 'decembre': '12'
};

function parseSteamReleaseDate(rawDate) {
  if (!rawDate || typeof rawDate !== 'string') return { year: null, isoDate: null };
  const matchYear = rawDate.match(/\b(19\d\d|20\d\d)\b/);
  const year = matchYear ? parseInt(matchYear[1], 10) : null;

  // Format français Steam ex: "26 févr. 2022" ou "15 mai 2024"
  const normalized = rawDate
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[.,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const frMatch = normalized.match(/^(\d{1,2})\s+([a-z]+)\s+(\d{4})$/);
  if (frMatch && FRENCH_MONTHS[frMatch[2]]) {
    const day = frMatch[1].padStart(2, '0');
    const month = FRENCH_MONTHS[frMatch[2]];
    return { year, isoDate: `${frMatch[3]}-${month}-${day}` };
  }

  const parsed = Date.parse(rawDate);
  if (!isNaN(parsed)) {
    return { year, isoDate: new Date(parsed).toISOString().split('T')[0] };
  }
  return { year, isoDate: null };
}

function stripHtmlTags(str) {
  if (!str || typeof str !== 'string') return '';
  return str
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .trim();
}

export async function getSteamGameDetails(appId) {
  const url = `https://store.steampowered.com/api/appdetails?appids=${encodeURIComponent(appId)}&l=french`;
  const res = await safeFetch(url);
  if (!res.ok) {
    throw new Error(`Erreur détails Steam (${res.status})`);
  }

  const json = await res.json();
  const raw = json[String(appId)];
  if (!raw || !raw.success || !raw.data) {
    throw new Error('Détails du jeu introuvables sur Steam.');
  }

  const data = raw.data;

  // Détection du mode de jeu (Player Support)
  const cats = data.categories || [];
  const playerSupport = [];
  if (cats.some(c => c.id === 2 || c.description.toLowerCase().includes('solo') || c.description.toLowerCase().includes('single-player'))) {
    playerSupport.push('Singleplayer');
  }
  if (cats.some(c => c.id === 1 || c.id === 36 || c.description.toLowerCase().includes('multi'))) {
    playerSupport.push('Multiplayer');
  }
  if (cats.some(c => c.id === 9 || c.id === 38 || c.description.toLowerCase().includes('co-op') || c.description.toLowerCase().includes('coop'))) {
    playerSupport.push('Co-op');
  }
  if (cats.some(c => c.id === 49 || c.description.toLowerCase().includes('pvp') || c.description.toLowerCase().includes('compétitif'))) {
    playerSupport.push('Online Competitive');
  }
  if (playerSupport.length === 0) {
    playerSupport.push('Singleplayer');
  }

  // Année & Date (supporte formats français Steam ex: "26 févr. 2022" et formats standards)
  const { year, isoDate } = parseSteamReleaseDate(data.release_date?.date);

  return {
    id: appId,
    appId: appId,
    mediaType: 'game',
    source: 'steam',
    isGame: true,
    isMovie: false,
    title: data.name,
    originalTitle: 'Plateforme : Steam (PC)',
    gamePlatformName: 'Steam',
    storeUrl: `https://store.steampowered.com/app/${encodeURIComponent(appId)}`,
    releaseDate: isoDate,
    releasedYear: year,
    developers: data.developers || [],
    genres: (data.genres || []).map(g => g.description),
    playerSupport,
    posterUrl: `https://cdn.akamai.steamstatic.com/steam/apps/${appId}/library_600x900_2x.jpg`,
    backdropUrl: data.header_image || `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`,
    overview: stripHtmlTags(data.short_description || data.detailed_description || '')
  };
}

export async function testSteamConnection() {
  const url = 'https://store.steampowered.com/api/appdetails?appids=105600&l=french';
  const res = await safeFetch(url);
  if (!res.ok) {
    throw new Error(`Steam Store (${res.status}): ${res.statusText}`);
  }
  return true;
}

