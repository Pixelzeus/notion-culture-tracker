// Culture Tracker - Popup Controller

import {
  getConfig,
  saveConfig,
  NOTION_KNOWN_GENRES,
  NOTION_KNOWN_PLATFORMS,
  NOTION_KNOWN_GAME_PLATFORMS,
  NOTION_KNOWN_GAME_GENRES,
  NOTION_KNOWN_YEARS,
  DEFAULT_CONFIG
} from '../services/config.js';
import { searchMedia, getMediaDetails, testTmdbConnection } from '../services/tmdb.js';
import { searchTheGamesDb, getTheGamesDbDetails } from '../services/thegamesdb.js';
import { searchSteamGames, getSteamGameDetails, testSteamConnection } from '../services/steam.js';
import {
  createMediaPage,
  testNotionConnection,
  testGamesDbConnection,
  matchGenresToNotion,
  matchGameGenresToNotion,
  matchPlatformToNotion,
  matchGamePlatformToNotion
} from '../services/notion.js';
import { browserAPI } from '../services/browser-adapter.js';
import { DEFAULT_SCHEMA } from '../services/schema.default.js';
import { runDryRunDiagnostic, formatDatabaseId } from '../services/schema-discovery.js';
import { getCachedLookups } from '../services/lookup-sync.js';
import { runMigrations } from '../services/migrations.js';

// État de l'application
const state = {
  config: null,
  schema: null,
  lookups: null,
  activeFilter: 'all',
  currentSearchQuery: '',
  selectedItem: null,
  selectedRating: '',
  selectedGenreIds: new Set(),
  isGameMode: false
};

// Éléments du DOM
const dom = {
  // Vues
  viewSearch: document.getElementById('viewSearch'),
  viewDetail: document.getElementById('viewDetail'),
  viewSettings: document.getElementById('viewSettings'),
  btnSettings: document.getElementById('btnSettings'),
  btnBackToSearch: document.getElementById('btnBackToSearch'),
  btnBackFromSettings: document.getElementById('btnBackFromSettings'),

  // Recherche
  searchInput: document.getElementById('searchInput'),
  btnClearSearch: document.getElementById('btnClearSearch'),
  filterTabs: document.querySelectorAll('.filter-tabs .tab'),
  resultsList: document.getElementById('resultsList'),
  statusAlert: document.getElementById('statusAlert'),

  // Détails
  bannerPreview: document.getElementById('bannerPreview'),
  detailPoster: document.getElementById('detailPoster'),
  detailTitle: document.getElementById('detailTitle'),
  detailOriginalTitle: document.getElementById('detailOriginalTitle'),
  detailBadgeType: document.getElementById('detailBadgeType'),
  detailYear: document.getElementById('detailYear'),
  detailVote: document.getElementById('detailVote'),
  importForm: document.getElementById('importForm'),
  checkUseTemplate: document.getElementById('checkUseTemplate'),
  templateDescription: document.getElementById('templateDescription'),

  // Groupes spécifiques
  groupTvType: document.getElementById('groupTvType'),
  groupWatchStatus: document.getElementById('groupWatchStatus'),
  groupGameStatus: document.getElementById('groupGameStatus'),
  rowGameMeta: document.getElementById('rowGameMeta'),
  groupPlayerSupport: document.getElementById('groupPlayerSupport'),
  inputPlayerSupport: document.getElementById('inputPlayerSupport'),
  groupGameCopy: document.getElementById('groupGameCopy'),
  selectGameCopy: document.getElementById('selectGameCopy'),
  rowEpisodes: document.getElementById('rowEpisodes'),
  selectStatus: document.getElementById('selectStatus'),
  selectGameStatus: document.getElementById('selectGameStatus'),
  inputCurrentEp: document.getElementById('inputCurrentEp'),
  inputTotalEp: document.getElementById('inputTotalEp'),
  btnAllCaughtUp: document.getElementById('btnAllCaughtUp'),
  starsPicker: document.getElementById('starsPicker'),
  stars: document.querySelectorAll('.stars-picker .star'),
  btnClearRating: document.getElementById('btnClearRating'),
  checkFavourite: document.getElementById('checkFavourite'),
  rowPlatformDate: document.getElementById('rowPlatformDate'),
  groupPlatform: document.getElementById('groupPlatform'),
  selectPlatform: document.getElementById('selectPlatform'),
  groupDateViewed: document.getElementById('groupDateViewed'),
  inputDateViewed: document.getElementById('inputDateViewed'),
  groupYearWatch: document.getElementById('groupYearWatch'),
  selectYearWatch: document.getElementById('selectYearWatch'),
  groupGenres: document.getElementById('groupGenres'),
  genresTagsList: document.getElementById('genresTagsList'),
  groupCasts: document.getElementById('groupCasts'),
  inputCasts: document.getElementById('inputCasts'),
  groupGameSummary: document.getElementById('groupGameSummary'),
  textGameSummary: document.getElementById('textGameSummary'),
  labelNotes: document.getElementById('labelNotes'),
  textNotes: document.getElementById('textNotes'),
  btnSubmitImport: document.getElementById('btnSubmitImport'),
  successCard: document.getElementById('successCard'),
  linkOpenInNotion: document.getElementById('linkOpenInNotion'),

  // Paramètres
  settingsForm: document.getElementById('settingsForm'),
  settingTmdbKey: document.getElementById('settingTmdbKey'),
  settingNotionKey: document.getElementById('settingNotionKey'),
  settingGamesDbKey: document.getElementById('settingGamesDbKey'),
  settingMoviesDb: document.getElementById('settingMoviesDb'),
  settingTvShowsDb: document.getElementById('settingTvShowsDb'),
  settingGamesDb: document.getElementById('settingGamesDb'),
  settingGamePlatformsDb: document.getElementById('settingGamePlatformsDb'),
  settingGameGenresDb: document.getElementById('settingGameGenresDb'),
  settingGenresDb: document.getElementById('settingGenresDb'),
  settingPlatformsDb: document.getElementById('settingPlatformsDb'),
  settingYearlyReviewDb: document.getElementById('settingYearlyReviewDb'),
  settingsFeedback: document.getElementById('settingsFeedback'),
  btnTestAllApis: document.getElementById('btnTestAllApis'),
  btnRunPopupDiagnostic: document.getElementById('btnRunPopupDiagnostic'),
  popupDiagnosticFeedback: document.getElementById('popupDiagnosticFeedback'),
  btnOpenOptionsPage: document.getElementById('btnOpenOptionsPage'),
  bannerPerms: document.getElementById('bannerPerms')
};

// Initialisation
document.addEventListener('DOMContentLoaded', async () => {
  const urlParams = new URLSearchParams(window.location.search);
  const isEmbedded = urlParams.get('mode') === 'embedded' || window.self !== window.top;
  if (isEmbedded) {
    document.body.classList.add('embedded');
    let parentOrigin = '*';
    if (document.referrer) {
      try {
        const refOrigin = new URL(document.referrer).origin;
        if (/^https:\/\/(www\.|app\.)?notion\.(so|com)$/i.test(refOrigin)) {
          parentOrigin = refOrigin;
        }
      } catch (_) {}
    }
    const btnEmbeddedClose = document.getElementById('btnEmbeddedClose');
    if (btnEmbeddedClose) {
      btnEmbeddedClose.addEventListener('click', () => {
        if (window.parent) {
          window.parent.postMessage({ type: 'CULTURE_TRACKER_CLOSE' }, parentOrigin);
        }
      });
    }

    window.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (window.parent) {
          window.parent.postMessage({ type: 'CULTURE_TRACKER_CLOSE' }, parentOrigin);
        }
      }
    });
  }

  if (!isEmbedded && browserAPI?.tabs?.query) {
    try {
      const [activeTab] = await browserAPI.tabs.query({ active: true, currentWindow: true });
      if (activeTab && activeTab.url && (activeTab.url.includes('notion.so') || activeTab.url.includes('notion.com'))) {
        const btnOpenInNotion = document.getElementById('btnOpenInNotion');
        if (btnOpenInNotion) {
          btnOpenInNotion.style.display = 'inline-flex';
          btnOpenInNotion.addEventListener('click', async () => {
            try {
              await browserAPI.tabs.sendMessage(activeTab.id, { type: 'TOGGLE_NOTION_PANEL' });
            } catch {
              // si pas encore injecté
            }
            window.close();
          });
        }
      }
    } catch {
      // Ignorer
    }
  }

  await runMigrations();
  state.config = await getConfig();
  try {
    const storageData = await browserAPI.storage.local.get('cultureTrackerSchema');
    state.schema = storageData?.cultureTrackerSchema || DEFAULT_SCHEMA;
  } catch (err) {
    state.schema = DEFAULT_SCHEMA;
  }
  state.lookups = await getCachedLookups();
  setupYearDropdown();
  setupEventListeners();
  checkAndPromptHostPermissions();
  renderFirstRunBannerIfNeeded();
});

function renderFirstRunBannerIfNeeded() {
  if (!dom.resultsList) return;
  if (state.config?.notionApiKey) return;
  dom.resultsList.innerHTML = `
    <div class="empty-state" style="gap: 12px;">
      <span class="empty-emoji">🚀</span>
      <p><strong>Bienvenue dans Culture Tracker !</strong><br>Connectez votre espace Notion en 4 étapes guidées pour commencer à importer vos films, séries et jeux.</p>
      <button type="button" id="btnStartOnboardingFromPopup" class="btn-primary" style="min-height: 44px; padding: 10px 18px; width: auto;">
        🚀 Configurer en 2 minutes
      </button>
    </div>`;
  const btn = document.getElementById('btnStartOnboardingFromPopup');
  if (btn) {
    btn.addEventListener('click', async () => {
      const url = browserAPI.runtime.getURL('options/options.html?onboarding=1');
      if (browserAPI.tabs?.create) {
        await browserAPI.tabs.create({ url, active: true });
      } else {
        window.open(url, '_blank');
      }
    });
  }
}

// Configuration du dropdown Bilan Annuel (priorité aux années synchronisées dynamiquement)
function setupYearDropdown() {
  dom.selectYearWatch.innerHTML = '<option value="">(Ne pas lier)</option>';
  const currentYear = new Date().getFullYear().toString();
  const dynamicYears = state.lookups?.entries?.years;
  const yearItems = (Array.isArray(dynamicYears) && dynamicYears.length > 0)
    ? dynamicYears.map(e => ({ label: e.name, id: e.id })).sort((a, b) => b.label.localeCompare(a.label))
    : Object.entries(NOTION_KNOWN_YEARS).map(([label, id]) => ({ label, id }));

  yearItems.forEach(({ label, id }) => {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = label.toLowerCase().startsWith('année') ? label : `Année ${label}`;
    if (label.includes(currentYear)) opt.selected = true;
    dom.selectYearWatch.appendChild(opt);
  });
}

// Configuration dynamique du dropdown Plateformes selon le type de média
function setupPlatformDropdown(isGame) {
  dom.selectPlatform.innerHTML = '<option value="">(Aucune)</option>';
  const dynamicKey = isGame ? 'gamePlatforms' : 'platforms';
  const dynamicPlatforms = state.lookups?.entries?.[dynamicKey];
  const list = (Array.isArray(dynamicPlatforms) && dynamicPlatforms.length > 0)
    ? dynamicPlatforms.map(e => ({ id: e.id, name: e.name }))
    : (isGame ? NOTION_KNOWN_GAME_PLATFORMS : NOTION_KNOWN_PLATFORMS);
  list.forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.id;
    opt.textContent = p.name;
    dom.selectPlatform.appendChild(opt);
  });
}

// Navigation entre les vues
function switchView(viewName) {
  dom.viewSearch.classList.remove('active');
  dom.viewDetail.classList.remove('active');
  dom.viewSettings.classList.remove('active');

  if (viewName === 'search') {
    dom.viewSearch.classList.add('active');
    dom.searchInput.focus();
  } else if (viewName === 'detail') {
    dom.viewDetail.classList.add('active');
    dom.viewDetail.scrollTop = 0;
  } else if (viewName === 'settings') {
    dom.viewSettings.classList.add('active');
    loadSettingsIntoForm();
  }
}

// Écouteurs d'événements
function setupEventListeners() {
  dom.btnSettings.addEventListener('click', () => switchView('settings'));
  dom.btnBackToSearch.addEventListener('click', () => switchView('search'));
  dom.btnBackFromSettings.addEventListener('click', () => switchView('search'));

  if (dom.btnOpenOptionsPage) {
    dom.btnOpenOptionsPage.addEventListener('click', async () => {
      try {
        await browserAPI.runtime.openOptionsPage();
      } catch (err) {
        console.warn('Erreur ouverture options, tentative de repli direct:', err);
        try {
          const url = browserAPI.runtime.getURL('options/options.html');
          if (browserAPI.tabs?.create) {
            await browserAPI.tabs.create({ url, active: true });
          } else {
            window.open(url, '_blank');
          }
        } catch (tabErr) {
          console.error('Impossible d\'ouvrir la page d\'options:', tabErr);
        }
      }
    });
  }

  // Recherche avec debounce
  let searchTimer = null;
  dom.searchInput.addEventListener('input', (e) => {
    const val = e.target.value.trim();
    dom.btnClearSearch.style.display = val ? 'block' : 'none';
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      performSearch(val);
    }, 300);
  });

  dom.btnClearSearch.addEventListener('click', () => {
    dom.searchInput.value = '';
    dom.btnClearSearch.style.display = 'none';
    dom.resultsList.innerHTML = `
      <div class="empty-state">
        <span class="empty-emoji">🍿</span>
        <p>Tapez le nom d'un film, d'une série ou d'un jeu vidéo pour l'importer dans Notion avec son template de page.</p>
      </div>`;
    dom.statusAlert.style.display = 'none';
  });

  // Filtres
  dom.filterTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      dom.filterTabs.forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      state.activeFilter = tab.dataset.type;
      const query = dom.searchInput.value.trim();
      if (query) performSearch(query);
    });
  });

  // Étoiles de notation
  dom.stars.forEach(star => {
    star.addEventListener('click', () => {
      const rating = star.dataset.rating;
      setRating(rating);
    });
  });

  dom.btnClearRating.addEventListener('click', () => {
    setRating('');
  });

  // Statut de visionnage (Films / Séries)
  dom.selectStatus.addEventListener('change', () => {
    const status = dom.selectStatus.value;
    if (status === '🟤 Watched') {
      if (!dom.inputDateViewed.value) {
        dom.inputDateViewed.value = new Date().toISOString().split('T')[0];
      }
      if (state.selectedItem && !state.selectedItem.isMovie && !state.selectedItem.isGame) {
        const total = parseInt(dom.inputTotalEp.value, 10);
        if (total > 0) dom.inputCurrentEp.value = total;
      }
    }
  });

  // Statut du jeu (Jeux vidéo)
  dom.selectGameStatus.addEventListener('change', () => {
    const status = dom.selectGameStatus.value;
    if (status === 'Game Complete' || status === 'Playing Now') {
      if (!dom.inputDateViewed.value) {
        dom.inputDateViewed.value = new Date().toISOString().split('T')[0];
      }
    }
  });

  // Bouton "Tout vu" pour les séries
  dom.btnAllCaughtUp.addEventListener('click', () => {
    const total = parseInt(dom.inputTotalEp.value, 10) || 0;
    dom.inputCurrentEp.value = total;
    dom.selectStatus.value = '🟤 Watched';
    if (!dom.inputDateViewed.value) {
      dom.inputDateViewed.value = new Date().toISOString().split('T')[0];
    }
  });

  if (dom.detailPoster) {
    dom.detailPoster.addEventListener('error', () => {
      if (!dom.detailPoster.src.endsWith('/icons/icon-128.png')) {
        dom.detailPoster.src = '../icons/icon-128.png';
      }
    });
  }

  dom.importForm.addEventListener('submit', handleImportSubmit);
  dom.settingsForm.addEventListener('submit', handleSaveSettings);
  if (dom.btnTestAllApis) {
    dom.btnTestAllApis.addEventListener('click', handleTestAllApis);
  }
  if (dom.btnRunPopupDiagnostic) {
    dom.btnRunPopupDiagnostic.addEventListener('click', handleRunPopupDiagnostic);
  }
  if (dom.bannerPerms) {
    dom.bannerPerms.addEventListener('click', async () => {
      await requestAllHostPermissions();
    });
  }
}

// Recherche multi-médias
async function performSearch(query) {
  if (!query) return;
  state.currentSearchQuery = query;

  dom.statusAlert.style.display = 'none';
  dom.resultsList.innerHTML = `
    <div class="loading-spinner">
      <div class="spinner"></div>
      <p>Recherche en cours...</p>
    </div>`;

  try {
    let combinedResults = [];

    // Recherche selon filtre actif
    if (state.activeFilter === 'game') {
      // Pour les jeux : TheGamesDB en priorité + Steam en parallèle
      const [tgdbRes, steamRes] = await Promise.allSettled([
        searchTheGamesDb(query, state.config),
        searchSteamGames(query)
      ]);
      const tgdbItems = tgdbRes.status === 'fulfilled' ? tgdbRes.value : [];
      const steamItems = steamRes.status === 'fulfilled' ? steamRes.value : [];

      // Fusionner : résultats TheGamesDB d'abord, puis compléments Steam non dupliqués
      const seenTitles = new Set(tgdbItems.map(g => g.title.toLowerCase().replace(/[^a-z0-9]/g, '')));
      const uniqueSteam = steamItems.filter(s => !seenTitles.has(s.title.toLowerCase().replace(/[^a-z0-9]/g, '')));

      combinedResults = [...tgdbItems, ...uniqueSteam];
    } else if (state.activeFilter === 'movie' || state.activeFilter === 'tv') {
      combinedResults = await searchMedia(query, state.activeFilter, state.config);
    } else {
      // Filtre 'Tous' : TMDb (Films + Séries) + TheGamesDB en parallèle
      const [tmdbList, tgdbList] = await Promise.allSettled([
        searchMedia(query, 'all', state.config),
        searchTheGamesDb(query, state.config)
      ]);
      const tmdbItems = tmdbList.status === 'fulfilled' ? tmdbList.value : [];
      let tgdbItems = tgdbList.status === 'fulfilled' ? tgdbList.value : [];

      // Si TheGamesDB n'a rien trouvé, tenter un coup d'œil sur Steam
      if (tgdbItems.length === 0) {
        try {
          const steamItems = await searchSteamGames(query);
          tgdbItems = steamItems.slice(0, 4);
        } catch {
          // ignorer erreur steam en mode tous
        }
      }

      combinedResults = [...tmdbItems.slice(0, 8), ...tgdbItems.slice(0, 6)];
    }

    renderSearchResults(combinedResults);
  } catch (err) {
    dom.resultsList.innerHTML = '';
    showErrorAlert(`Erreur de recherche: ${err.message}`);
  }
}

// Affichage des résultats
function renderSearchResults(results) {
  if (!results || results.length === 0) {
    dom.resultsList.innerHTML = `
      <div class="empty-state">
        <span class="empty-emoji">🔍</span>
        <p>Aucun résultat trouvé pour "<strong>${escapeHtml(state.currentSearchQuery)}</strong>".</p>
      </div>`;
    return;
  }

  dom.resultsList.innerHTML = '';
  results.forEach(item => {
    const card = document.createElement('div');
    card.className = 'result-card';

    const isGame = item.mediaType === 'game';
    const isMovie = item.mediaType === 'movie';
    let badgeClass = 'badge-tv';
    let badgeText = 'SÉRIE';

    if (isGame) {
      badgeClass = 'badge-game';
      badgeText = item.platform ? `JEU (${item.platform})` : 'JEU';
    } else if (isMovie) {
      badgeClass = 'badge-movie';
      badgeText = 'FILM';
    }

    const posterSrc = item.posterUrl || '../icons/icon-48.png';
    const yearText = item.year ? `(${item.year})` : '';
    const ratingText = item.voteAverage ? `★ ${item.voteAverage}` : '';

    card.innerHTML = `
      <img class="result-poster" src="${escapeHtml(posterSrc)}" alt="Affiche" loading="lazy">
      <div class="result-info">
        <div class="result-title-row">
          <span class="result-title">${escapeHtml(item.title)}</span>
          <span class="result-year">${escapeHtml(yearText)}</span>
        </div>
        <div class="result-meta">
          <span class="badge ${badgeClass}">${escapeHtml(badgeText)}</span>
          ${ratingText ? `<span class="badge-rating">${escapeHtml(ratingText)}</span>` : ''}
        </div>
        <p class="result-overview">${escapeHtml(item.overview)}</p>
      </div>
    `;

    const imgEl = card.querySelector('img.result-poster');
    if (imgEl) {
      imgEl.addEventListener('error', () => {
        imgEl.src = '../icons/icon-48.png';
      }, { once: true });
    }

    card.addEventListener('click', () => openDetailView(item));
    dom.resultsList.appendChild(card);
  });
}

// Ouverture de la fiche détaillée
async function openDetailView(basicItem) {
  switchView('detail');
  dom.successCard.style.display = 'none';
  dom.importForm.style.display = 'flex';
  dom.btnSubmitImport.disabled = true;
  dom.btnSubmitImport.innerHTML = '<div class="spinner" style="width:16px;height:16px;border-width:2px;"></div> Chargement des détails...';

  try {
    let details;
    const isGame = basicItem.mediaType === 'game';
    state.isGameMode = isGame;

    if (isGame) {
      // Routage selon la source (Steam vs TheGamesDB)
      if (basicItem.source === 'steam') {
        details = await getSteamGameDetails(basicItem.id);
      } else {
        details = await getTheGamesDbDetails(basicItem.id, state.config);
      }
    } else {
      details = await getMediaDetails(basicItem.id, basicItem.mediaType, state.config);
    }

    state.selectedItem = details;

    // Titres & Métadonnées
    dom.detailTitle.textContent = details.title;
    dom.detailOriginalTitle.textContent = details.originalTitle || '';
    dom.detailYear.textContent = details.releasedYear ? details.releasedYear : '';
    dom.detailVote.textContent = basicItem.voteAverage ? `⭐ TMDb ${basicItem.voteAverage}/10` : '';

    // Bannières & Affiches (avec validation protocole HTTP(S) et repli image)
    const rawBgUrl = details.backdropUrl || details.posterUrl || '';
    const safeBgUrl = /^https?:\/\//i.test(rawBgUrl)
      ? rawBgUrl.replace(/['()\\]/g, (ch) => encodeURIComponent(ch))
      : '';
    dom.bannerPreview.style.backgroundImage = safeBgUrl ? `url('${safeBgUrl}')` : 'none';
    dom.detailPoster.src = (details.posterUrl && /^https?:\/\//i.test(details.posterUrl))
      ? details.posterUrl
      : '../icons/icon-128.png';

    // Configuration des plateformes selon le type
    setupPlatformDropdown(isGame);

    // Configuration selon le type (JEU vs SÉRIE vs FILM)
    if (isGame) {
      dom.detailBadgeType.className = 'badge badge-game';
      const platLabel = details.gamePlatformName || basicItem.platform || '';
      dom.detailBadgeType.textContent = platLabel ? `JEU (${platLabel})` : 'JEU VIDÉO';

      dom.templateDescription.textContent = 'Crée le template "Game Title Here" (Colonnes, affiche, DLC, guides, Pros & Cons).';

      dom.groupTvType.style.display = 'none';
      dom.rowEpisodes.style.display = 'none';
      dom.groupWatchStatus.style.display = 'none';
      dom.groupCasts.style.display = 'none';

      dom.groupGameStatus.style.display = 'block';
      dom.rowGameMeta.style.display = 'flex';
      dom.rowPlatformDate.style.display = 'flex';
      dom.groupGenres.style.display = 'block';

      dom.inputPlayerSupport.value = (details.playerSupport || []).join(', ');
      dom.selectGameStatus.value = 'Want To Play';
      dom.selectGameCopy.value = 'Digital Copy';
      dom.inputDateViewed.value = '';

      // Plateforme de jeu pré-sélectionnée
      const matchedPlatformId = matchGamePlatformToNotion(details.gamePlatformName || basicItem.platform);
      dom.selectPlatform.value = matchedPlatformId || '';

      // Genres de jeu pré-cochés
      const matchedGenreIds = matchGameGenresToNotion(details.genres);
      state.selectedGenreIds = new Set(matchedGenreIds);
      renderGenreTags(true);

      // Résumé de jeu dans la page VS Notes personnelles
      if (dom.groupGameSummary) {
        dom.groupGameSummary.style.display = 'block';
        dom.textGameSummary.value = details.overview || '';
      }
      if (dom.labelNotes) {
        dom.labelNotes.textContent = 'Notes personnelles (optionnel)';
      }
      dom.textNotes.placeholder = 'Vos notes personnelles dans Notion (laissez vide pour aucune note)...';
      dom.textNotes.value = '';
    } else {
      const isMovie = details.isMovie;
      dom.detailBadgeType.className = `badge ${isMovie ? 'badge-movie' : 'badge-tv'}`;
      dom.detailBadgeType.textContent = isMovie ? 'FILM' : 'SÉRIE TV';

      if (isMovie) {
        dom.templateDescription.textContent = 'Crée le template "Movie Title" (Colonnes, affiche de film, Screenshots, résumé TMDb, Thoughts & Standouts).';
        dom.groupTvType.style.display = 'none';
        dom.rowEpisodes.style.display = 'none';
      } else {
        dom.templateDescription.textContent = 'Crée le template "TV Title" (Colonnes, affiche de série, Screenshots, résumé TMDb, Thoughts & Standouts).';
        dom.groupTvType.style.display = 'block';
        dom.rowEpisodes.style.display = 'flex';
        dom.inputTotalEp.value = details.totalEp || 0;
        dom.inputCurrentEp.value = 0;

        const radioAnime = document.querySelector('input[name="tvSubType"][value="🎨 Anime"]');
        const radioTv = document.querySelector('input[name="tvSubType"][value="📺 TV show"]');
        if (details.isAnime && radioAnime) radioAnime.checked = true;
        else if (radioTv) radioTv.checked = true;
      }

      dom.groupGameStatus.style.display = 'none';
      dom.rowGameMeta.style.display = 'none';

      dom.groupWatchStatus.style.display = 'block';
      dom.groupGenres.style.display = 'block';
      dom.groupCasts.style.display = 'block';
      dom.rowPlatformDate.style.display = 'flex';

      dom.selectStatus.value = state.config.defaultWatchStatus || '🔵 To Watch';
      dom.inputDateViewed.value = '';

      // Genres Films/Séries pré-cochés
      const matchedGenreIds = matchGenresToNotion(details.genres);
      state.selectedGenreIds = new Set(matchedGenreIds);
      renderGenreTags(false);

      // Plateforme suggérée
      const matchedPlatformId = matchPlatformToNotion(details.suggestedProviders);
      dom.selectPlatform.value = matchedPlatformId || '';

      // Casting
      dom.inputCasts.value = details.casts ? details.casts.join(', ') : '';

      if (dom.groupGameSummary) {
        dom.groupGameSummary.style.display = 'none';
      }
      if (dom.labelNotes) {
        dom.labelNotes.textContent = 'Synopsis / Description';
      }
      dom.textNotes.placeholder = 'Résumé...';
      dom.textNotes.value = details.overview || '';
    }

    setRating('');
    dom.checkFavourite.checked = false;
    const activeMediaSchema = state.schema?.mediaTypes?.[basicItem.mediaType];
    const mediaTemplateEnabled = activeMediaSchema?.usePageTemplate !== false;
    dom.checkUseTemplate.checked = state.config.usePageTemplate !== false && mediaTemplateEnabled;

    if (activeMediaSchema?.template && dom.templateDescription) {
      const tplLabels = {
        'simple-summary': 'Utilise le modèle "Résumé simple" (image & callout).',
        'blank': 'Page vierge (uniquement les propriétés de la base).',
        'custom': 'Utilise votre modèle personnalisé configuré dans les options avancées.'
      };
      if (tplLabels[activeMediaSchema.template]) {
        dom.templateDescription.textContent = tplLabels[activeMediaSchema.template];
      }
    }

    // Adaptation dynamique du formulaire au schéma Notion actif
    adaptPopupFormToSchema(basicItem.mediaType, state.schema || DEFAULT_SCHEMA);

    dom.btnSubmitImport.disabled = false;
    dom.btnSubmitImport.innerHTML = `
      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2">
        <line x1="12" y1="5" x2="12" y2="19"></line>
        <line x1="5" y1="12" x2="19" y2="12"></line>
      </svg>
      Ajouter dans Notion`;
  } catch (err) {
    showErrorAlert(`Impossible de charger les détails: ${err.message}`);
    dom.btnSubmitImport.disabled = false;
    dom.btnSubmitImport.textContent = 'Réessayer';
  }
}

// Rendu des tags de genres selon le mode (Jeux vs Films/Séries)
function renderGenreTags(isGame = false) {
  dom.genresTagsList.innerHTML = '';
  const dynamicKey = isGame ? 'gameGenres' : 'genres';
  const dynamicGenres = state.lookups?.entries?.[dynamicKey];
  const uniqueGenres = [];
  const seenIds = new Set();

  if (Array.isArray(dynamicGenres) && dynamicGenres.length > 0) {
    for (const g of dynamicGenres) {
      if (g?.id && g?.name && !seenIds.has(g.id)) {
        seenIds.add(g.id);
        uniqueGenres.push({ name: g.name, id: g.id });
      }
    }
  } else {
    const sourceDict = isGame ? NOTION_KNOWN_GAME_GENRES : NOTION_KNOWN_GENRES;
    for (const [name, id] of Object.entries(sourceDict)) {
      if (!seenIds.has(id)) {
        seenIds.add(id);
        uniqueGenres.push({ name: capitalize(name), id });
      }
    }
  }

  uniqueGenres.sort((a, b) => {
    const aSel = state.selectedGenreIds.has(a.id);
    const bSel = state.selectedGenreIds.has(b.id);
    if (aSel && !bSel) return -1;
    if (!aSel && bSel) return 1;
    return a.name.localeCompare(b.name);
  });

  uniqueGenres.forEach(g => {
    const tag = document.createElement('button');
    tag.type = 'button';
    tag.className = `genre-tag ${state.selectedGenreIds.has(g.id) ? 'selected' : ''}`;
    tag.textContent = g.name;
    tag.addEventListener('click', () => {
      if (state.selectedGenreIds.has(g.id)) {
        state.selectedGenreIds.delete(g.id);
        tag.classList.remove('selected');
      } else {
        state.selectedGenreIds.add(g.id);
        tag.classList.add('selected');
      }
    });
    dom.genresTagsList.appendChild(tag);
  });
}

// Notation par étoiles
function setRating(ratingValue) {
  state.selectedRating = ratingValue;
  const starCount = ratingValue ? (ratingValue.match(/⭐/g) || []).length : 0;
  dom.stars.forEach((star, index) => {
    if (index < starCount) star.classList.add('active');
    else star.classList.remove('active');
  });
}

// Soumission de l'import
async function handleImportSubmit(e) {
  e.preventDefault();
  if (!state.selectedItem) return;

  const item = state.selectedItem;
  const isGame = item.isGame === true;
  const isMovie = item.isMovie === true;

  const coverRadio = document.querySelector('input[name="coverChoice"]:checked');
  const preferBackdrop = coverRadio ? coverRadio.value === 'backdrop' : true;

  let importPayload;

  const selectedPlatformOption = dom.selectPlatform.options[dom.selectPlatform.selectedIndex];
  const selectedPlatformName = (dom.selectPlatform.value && selectedPlatformOption) ? selectedPlatformOption.textContent.trim() : null;
  const selectedYearOption = dom.selectYearWatch.options[dom.selectYearWatch.selectedIndex];
  const selectedYearLabel = (dom.selectYearWatch.value && selectedYearOption)
    ? selectedYearOption.textContent.replace(/^Année\s+/i, '').trim()
    : null;

  if (isGame) {
    const starCount = state.selectedRating ? (state.selectedRating.match(/⭐/g) || []).length : 0;
    const gameRating = starCount > 0 ? (starCount === 1 ? '1 Star 💥 ' : `${starCount} Stars 💥 `) : null;
    const rawPlayerSupport = dom.inputPlayerSupport.value.split(',').map(s => s.trim()).filter(Boolean);

    const gameSummaryText = (dom.textGameSummary && dom.textGameSummary.value.trim()) || item.overview || '';

    importPayload = {
      isGame: true,
      title: item.title,
      summary: gameSummaryText,
      storeUrl: item.storeUrl,
      releaseDate: item.releaseDate,
      releasedYear: item.releasedYear,
      gameStatus: dom.selectGameStatus.value,
      gameRating,
      copy: dom.selectGameCopy.value,
      playerSupport: rawPlayerSupport,
      platformId: dom.selectPlatform.value || null,
      platform: selectedPlatformName || item.gamePlatformName || null,
      genreIds: Array.from(state.selectedGenreIds),
      genres: item.genres || [],
      yearWatchId: dom.selectYearWatch.value || null,
      year: selectedYearLabel || item.releasedYear || null,
      isFavourite: dom.checkFavourite.checked,
      notes: dom.textNotes.value.trim(),
      posterUrl: item.posterUrl,
      backdropUrl: item.backdropUrl
    };
  } else {
    let selectedTvType = '📺 TV show';
    if (!isMovie) {
      const checkedRadio = document.querySelector('input[name="tvSubType"]:checked');
      if (checkedRadio) selectedTvType = checkedRadio.value;
    }

    const rawCasts = dom.inputCasts.value.split(',').map(s => s.trim()).filter(Boolean);

    importPayload = {
      isGame: false,
      isMovie,
      type: isMovie ? '🎥 Movie' : selectedTvType,
      title: item.title,
      status: dom.selectStatus.value,
      releasedYear: item.releasedYear,
      releaseDate: item.releaseDate,
      dateViewed: dom.inputDateViewed.value || null,
      rating: state.selectedRating || null,
      isFavourite: dom.checkFavourite.checked,
      totalEp: !isMovie ? parseInt(dom.inputTotalEp.value, 10) || 0 : null,
      currentEp: !isMovie ? parseInt(dom.inputCurrentEp.value, 10) || 0 : null,
      platformId: dom.selectPlatform.value || null,
      platform: selectedPlatformName || null,
      yearWatchId: dom.selectYearWatch.value || null,
      year: selectedYearLabel || item.releasedYear || null,
      genreIds: Array.from(state.selectedGenreIds),
      genres: item.genres || [],
      casts: rawCasts,
      summary: item.overview || '',
      overview: item.overview || '',
      notes: dom.textNotes.value.trim(),
      posterUrl: item.posterUrl,
      backdropUrl: item.backdropUrl
    };
  }

  const activeConfig = {
    ...state.config,
    useBackdropAsCover: preferBackdrop,
    usePageTemplate: dom.checkUseTemplate.checked,
    usePageTemplateOverride: dom.checkUseTemplate.checked
  };

  dom.btnSubmitImport.disabled = true;
  dom.btnSubmitImport.innerHTML = `
    <div class="spinner" style="width:16px;height:16px;border-width:2px;"></div>
    Création dans Notion avec template...`;

  try {
    const result = await createMediaPage(importPayload, activeConfig);

    dom.importForm.style.display = 'none';
    dom.successCard.style.display = 'flex';
    dom.linkOpenInNotion.href = (typeof result.url === 'string' && /^https?:\/\//i.test(result.url))
      ? result.url
      : '#';
  } catch (err) {
    showErrorAlert(`Erreur lors de l'ajout dans Notion: ${err.message}`);
    dom.btnSubmitImport.disabled = false;
    dom.btnSubmitImport.textContent = 'Réessayer';
  }
}

// Paramètres : chargement
function loadSettingsIntoForm() {
  dom.settingTmdbKey.value = state.config.tmdbApiKey || '';
  dom.settingNotionKey.value = state.config.notionApiKey || '';
  dom.settingGamesDbKey.value = state.config.gamesDbApiKey || '';
  dom.settingMoviesDb.value = state.config.moviesDbId || '';
  dom.settingTvShowsDb.value = state.config.tvShowsDbId || '';
  dom.settingGamesDb.value = state.config.gamesDbId || '';
  if (dom.settingGamePlatformsDb) dom.settingGamePlatformsDb.value = state.config.gamePlatformsDbId || '';
  if (dom.settingGameGenresDb) dom.settingGameGenresDb.value = state.config.gameGenresDbId || '';
  dom.settingGenresDb.value = state.config.genresDbId || '';
  dom.settingPlatformsDb.value = state.config.platformsDbId || '';
  dom.settingYearlyReviewDb.value = state.config.yearlyReviewDbId || '';
  dom.settingsFeedback.style.display = 'none';
}

// Paramètres : sauvegarde
async function handleSaveSettings(e) {
  e.preventDefault();
  const cleanOrDefault = (input, fallback) => {
    const raw = input ? input.value.trim() : '';
    return (raw ? formatDatabaseId(raw) : '') || fallback;
  };
  const newConfig = {
    ...state.config,
    tmdbApiKey: dom.settingTmdbKey.value.trim() || DEFAULT_CONFIG.tmdbApiKey,
    notionApiKey: dom.settingNotionKey.value.trim() || DEFAULT_CONFIG.notionApiKey,
    gamesDbApiKey: dom.settingGamesDbKey.value.trim() || DEFAULT_CONFIG.gamesDbApiKey,
    moviesDbId: cleanOrDefault(dom.settingMoviesDb, DEFAULT_CONFIG.moviesDbId),
    tvShowsDbId: cleanOrDefault(dom.settingTvShowsDb, DEFAULT_CONFIG.tvShowsDbId),
    gamesDbId: cleanOrDefault(dom.settingGamesDb, DEFAULT_CONFIG.gamesDbId),
    gamePlatformsDbId: cleanOrDefault(dom.settingGamePlatformsDb, DEFAULT_CONFIG.gamePlatformsDbId),
    gameGenresDbId: cleanOrDefault(dom.settingGameGenresDb, DEFAULT_CONFIG.gameGenresDbId),
    genresDbId: cleanOrDefault(dom.settingGenresDb, DEFAULT_CONFIG.genresDbId),
    platformsDbId: cleanOrDefault(dom.settingPlatformsDb, DEFAULT_CONFIG.platformsDbId),
    yearlyReviewDbId: cleanOrDefault(dom.settingYearlyReviewDb, DEFAULT_CONFIG.yearlyReviewDbId)
  };

  const ok = await saveConfig(newConfig);
  if (ok) {
    state.config = newConfig;
    showSettingsFeedback('Paramètres enregistrés avec succès !', 'success');
    setTimeout(() => switchView('search'), 900);
  } else {
    showSettingsFeedback('Erreur lors de la sauvegarde.', 'error');
  }
}

// Test de toutes les connexions d'APIs en une seule fois
async function handleTestAllApis() {
  const tempConfig = {
    ...state.config,
    tmdbApiKey: dom.settingTmdbKey.value.trim() || DEFAULT_CONFIG.tmdbApiKey,
    notionApiKey: dom.settingNotionKey.value.trim() || DEFAULT_CONFIG.notionApiKey,
    gamesDbApiKey: dom.settingGamesDbKey.value.trim() || DEFAULT_CONFIG.gamesDbApiKey,
    moviesDbId: dom.settingMoviesDb.value.trim() || DEFAULT_CONFIG.moviesDbId
  };

  dom.btnTestAllApis.disabled = true;
  dom.btnTestAllApis.textContent = '⏳ Tests en cours...';
  showSettingsFeedback('Vérification de toutes les APIs...', 'warning');

  const [tmdbRes, notionRes, gamesDbRes, steamRes] = await Promise.allSettled([
    testTmdbConnection(tempConfig),
    testNotionConnection(tempConfig),
    testGamesDbConnection(tempConfig),
    testSteamConnection()
  ]);

  const items = [
    { name: 'TMDb (Films & Séries)', res: tmdbRes, okText: 'Clé valide & API accessible' },
    { name: 'Notion (Bases de données)', res: notionRes, okText: 'Clé valide & bases accessibles' },
    { name: 'TheGamesDB (Jeux vidéo)', res: gamesDbRes, okText: 'Clé valide & catalogue accessible' },
    { name: 'Steam (Storefront PC)', res: steamRes, okText: 'Store accessible (aucune clé requise)' }
  ];

  let successCount = 0;
  const lines = items.map(item => {
    if (item.res.status === 'fulfilled') {
      successCount++;
      return `<div style="margin: 3px 0;"><strong>${item.name}</strong> : <span style="color: #10b981; font-weight: 600;">✅ Connecté</span> <span style="color: var(--text-secondary); font-size: 11px;">(${item.okText})</span></div>`;
    } else {
      const errMsg = escapeHtml(item.res.reason?.message || 'Erreur inconnue');
      return `<div style="margin: 3px 0;"><strong>${item.name}</strong> : <span style="color: #ef4444; font-weight: 600;">❌ Échec</span> <span style="color: #fca5a5; font-size: 11px;">(${errMsg})</span></div>`;
    }
  });

  const allOk = successCount === items.length;
  const anyOk = successCount > 0;
  const feedbackType = allOk ? 'success' : anyOk ? 'warning' : 'error';

  const html = `
    <div style="font-size: 12px; line-height: 1.5;">
      <div style="font-weight: 700; margin-bottom: 6px; font-size: 13px;">
        ${allOk ? '🎉 Toutes les APIs sont opérationnelles !' : `⚠️ ${successCount}/${items.length} APIs opérationnelles :`}
      </div>
      ${lines.join('')}
    </div>
  `;

  showSettingsFeedback(html, feedbackType, true);

  dom.btnTestAllApis.disabled = false;
  dom.btnTestAllApis.textContent = '🔍 Tester toutes les APIs';
}

// Vérification proactive des autorisations d'hôtes cross-navigateur
async function checkAndPromptHostPermissions() {
  if (browserAPI?.permissions?.contains) {
    try {
      const hasPerms = await browserAPI.permissions.contains({
        origins: [
          'https://api.thegamesdb.net/*',
          'https://api.themoviedb.org/*',
          'https://api.notion.com/*'
        ]
      });
      if (!hasPerms && dom.bannerPerms) {
        dom.bannerPerms.style.display = 'block';
      }
    } catch {
      // Ignorer si non supporté
    }
  }
}

// Demande interactive des autorisations d'accès aux APIs
async function requestAllHostPermissions() {
  if (browserAPI?.permissions?.request) {
    try {
      const granted = await browserAPI.permissions.request({
        origins: [
          'https://api.themoviedb.org/*',
          'https://api.notion.com/*',
          'https://image.tmdb.org/*',
          'https://api.thegamesdb.net/*',
          'https://cdn.thegamesdb.net/*',
          'https://store.steampowered.com/*',
          'https://cdn.akamai.steamstatic.com/*',
          'https://shared.fastly.steamstatic.com/*'
        ]
      });
      if (granted && dom.bannerPerms) {
        dom.bannerPerms.style.display = 'none';
        showSettingsFeedback('Autorisations accordées avec succès !', 'success');
      }
      return granted;
    } catch (err) {
      console.warn('Erreur demande permissions:', err);
    }
  }
  return false;
}

function showErrorAlert(msg) {
  dom.statusAlert.className = 'alert-box alert-error';
  dom.statusAlert.textContent = msg;
  dom.statusAlert.style.display = 'block';
}

function showSettingsFeedback(msg, type, isHtml = false) {
  dom.settingsFeedback.className = `alert-box alert-${type}`;
  if (isHtml) {
    dom.settingsFeedback.innerHTML = msg;
  } else {
    dom.settingsFeedback.textContent = msg;
  }
  dom.settingsFeedback.style.display = 'block';
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function capitalize(s) {
  if (!s) return '';
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Adapte dynamiquement la visibilité des champs du formulaire popup au schéma Notion actif
 * Masque les groupes non mappés et ajuste les largeurs des colonnes flex composées.
 * @param {string} mediaType 'movie' | 'tv' | 'game'
 * @param {Object} activeSchema Schéma Notion actif
 */
export function adaptPopupFormToSchema(mediaType, activeSchema) {
  const schema = activeSchema || state.schema || DEFAULT_SCHEMA;
  const mediaSchema = schema?.mediaTypes?.[mediaType];
  if (!mediaSchema || !mediaSchema.properties) return;

  function isMapped(propKey) {
    const prop = mediaSchema.properties[propKey];
    if (!prop) return false;
    if (prop.notMapped === true) return false;
    return Boolean(prop.notionName && String(prop.notionName).trim().length > 0);
  }

  // 1. Casting (Films / Séries) : masquer si non mappé ou si jeu
  if (dom.groupCasts) {
    if (mediaType === 'game') {
      dom.groupCasts.style.display = 'none';
    } else {
      dom.groupCasts.style.display = isMapped('casts') ? 'block' : 'none';
    }
  }

  // 2. Bilan Annuel (Yearly Review)
  const yearGroup = dom.groupYearWatch || dom.selectYearWatch?.closest('.form-group');
  if (yearGroup) {
    yearGroup.style.display = isMapped('year') ? 'block' : 'none';
  }

  // 3. Notes / Synopsis
  if (dom.groupNotes) {
    dom.groupNotes.style.display = isMapped('notes') ? 'block' : 'none';
  }

  // 4. Modes de jeu & Copie (#rowGameMeta pour jeux vidéo)
  if (dom.rowGameMeta) {
    if (mediaType !== 'game') {
      dom.rowGameMeta.style.display = 'none';
    } else {
      const supportMapped = isMapped('playerSupport');
      const copyMapped = isMapped('copy');
      const supportGroup = dom.groupPlayerSupport || dom.inputPlayerSupport?.closest('.form-group');
      const copyGroup = dom.groupGameCopy || dom.selectGameCopy?.closest('.form-group');

      if (!supportMapped && !copyMapped) {
        if (supportGroup) supportGroup.style.display = 'none';
        if (copyGroup) copyGroup.style.display = 'none';
        dom.rowGameMeta.style.display = 'none';
      } else {
        dom.rowGameMeta.style.display = 'flex';
        if (supportGroup) {
          supportGroup.style.display = supportMapped ? '' : 'none';
          supportGroup.style.flex = copyMapped ? '1' : '1 1 100%';
        }
        if (copyGroup) {
          copyGroup.style.display = copyMapped ? '' : 'none';
          copyGroup.style.flex = supportMapped ? '1' : '1 1 100%';
        }
      }
    }
  }

  // 5. Plateforme & Date vue / jouée (#rowPlatformDate)
  if (dom.rowPlatformDate) {
    const platMapped = isMapped('platform');
    const dateMapped = isMapped('releaseDate') || isMapped('dateViewed');
    const platGroup = dom.groupPlatform || dom.selectPlatform?.closest('.form-group');
    const dateGroup = dom.groupDateViewed || dom.inputDateViewed?.closest('.form-group');

    if (!platMapped && !dateMapped) {
      if (platGroup) platGroup.style.display = 'none';
      if (dateGroup) dateGroup.style.display = 'none';
      dom.rowPlatformDate.style.display = 'none';
    } else {
      dom.rowPlatformDate.style.display = 'flex';
      if (platGroup) {
        platGroup.style.display = platMapped ? '' : 'none';
        platGroup.style.flex = dateMapped ? '1' : '1 1 100%';
      }
      if (dateGroup) {
        dateGroup.style.display = dateMapped ? '' : 'none';
        dateGroup.style.flex = platMapped ? '1' : '1 1 100%';
      }
    }
  }

  // 6. Genres
  if (dom.groupGenres) {
    dom.groupGenres.style.display = isMapped('genres') ? 'block' : 'none';
  }

  // 7. Statuts
  const statusMapped = isMapped('status');
  if (mediaType === 'game') {
    if (dom.groupGameStatus) dom.groupGameStatus.style.display = statusMapped ? 'block' : 'none';
    if (dom.groupWatchStatus) dom.groupWatchStatus.style.display = 'none';
  } else {
    if (dom.groupWatchStatus) dom.groupWatchStatus.style.display = statusMapped ? 'block' : 'none';
    if (dom.groupGameStatus) dom.groupGameStatus.style.display = 'none';
  }

  // 8. Note & Favori
  const ratingMapped = isMapped('rating');
  const favMapped = isMapped('favourite') || isMapped('isFavourite');
  const ratingGroup = dom.starsPicker?.closest('.form-group');
  const favGroup = dom.checkFavourite?.closest('.form-group');
  if (ratingGroup) ratingGroup.style.display = ratingMapped ? '' : 'none';
  if (favGroup) favGroup.style.display = favMapped ? '' : 'none';

  // 9. Épisodes et sous-type (Séries TV)
  if (mediaType === 'tv') {
    const epMapped = isMapped('totalEp') || isMapped('currentEp');
    if (dom.rowEpisodes) dom.rowEpisodes.style.display = epMapped ? 'flex' : 'none';
    const typeMapped = isMapped('type') || isMapped('tvSubType');
    if (dom.groupTvType) dom.groupTvType.style.display = typeMapped ? 'block' : 'none';
  }
}

/**
 * Exécute le test non-destructif du schéma Notion depuis la vue Paramètres de la popup
 */
async function handleRunPopupDiagnostic() {
  if (!dom.popupDiagnosticFeedback) return;
  dom.popupDiagnosticFeedback.style.display = 'block';
  dom.popupDiagnosticFeedback.innerHTML = `
    <div style="display: flex; align-items: center; gap: 8px;">
      <div class="spinner" style="width: 14px; height: 14px; border-width: 2px;"></div>
      <span>Vérification des bases Notion en cours...</span>
    </div>
  `;

  try {
    const activeSchema = state.schema || DEFAULT_SCHEMA;
    const apiKey = state.config?.notionApiKey || dom.settingNotionKey?.value || '';

    const report = await runDryRunDiagnostic(activeSchema, apiKey, {
      fallbackConfig: state.config || {}
    });

    const isOk = report.overallStatus === 'ok';
    const isWarn = report.overallStatus === 'warning';
    const statusIcon = isOk ? '🟢' : (isWarn ? '🟠' : '🔴');
    const statusTitle = isOk
      ? 'Schéma Notion 100% conforme'
      : (isWarn ? 'Schéma fonctionnel avec avertissements' : 'Erreurs de configuration détectées');

    let pillsHtml = `
      <div style="margin-top: 6px; margin-bottom: 8px;">
        <span class="diag-summary-pill pill-ok">✓ ${report.summary.valid} valides</span>
        ${report.summary.warnings > 0 ? `<span class="diag-summary-pill pill-warning">⚠️ ${report.summary.warnings} alertes</span>` : ''}
        ${report.summary.errors > 0 ? `<span class="diag-summary-pill pill-error">✕ ${report.summary.errors} erreurs</span>` : ''}
        ${report.summary.skipped > 0 ? `<span class="diag-summary-pill" style="background: rgba(148,163,184,0.15); color: #94a3b8; border: 1px solid rgba(148,163,184,0.3);">⚪ ${report.summary.skipped} ignorés</span>` : ''}
      </div>
    `;

    let detailsList = '';
    report.databases.forEach(db => {
      if (db.error) {
        detailsList += `<div style="color: #f87171; font-size: 11.5px; margin-bottom: 3px;">✕ <strong>${escapeHtml(db.name)}</strong>: ${escapeHtml(db.error)}</div>`;
      } else {
        const errors = db.properties.filter(p => p.status === 'error');
        const warnings = db.properties.filter(p => p.status === 'warning');
        if (errors.length > 0) {
          detailsList += `<div style="color: #f87171; font-size: 11.5px; margin-bottom: 3px;">✕ <strong>${escapeHtml(db.name)}</strong>: ${errors.length} colonne(s) introuvable(s) (${escapeHtml(errors.map(e => e.notionName).join(', '))})</div>`;
        } else if (warnings.length > 0) {
          detailsList += `<div style="color: #fbbf24; font-size: 11.5px; margin-bottom: 3px;">⚠️ <strong>${escapeHtml(db.name)}</strong>: ${warnings.length} avertissement(s) de type</div>`;
        } else {
          detailsList += `<div style="color: #34d399; font-size: 11.5px; margin-bottom: 3px;">✓ <strong>${escapeHtml(db.name)}</strong>: toutes colonnes conformes</div>`;
        }
      }
    });

    dom.popupDiagnosticFeedback.innerHTML = `
      <div style="font-weight: 600; display: flex; align-items: center; gap: 6px;">
        <span>${statusIcon}</span>
        <span>${statusTitle}</span>
      </div>
      ${pillsHtml}
      <div style="margin-top: 6px;">${detailsList}</div>
    `;
  } catch (err) {
    dom.popupDiagnosticFeedback.innerHTML = `
      <div style="color: #f87171; font-weight: 600;">🔴 Échec du diagnostic</div>
      <p style="margin: 4px 0 0; font-size: 11.5px;">${escapeHtml(err.message || String(err))}</p>
    `;
  }
}

