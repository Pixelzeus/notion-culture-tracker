// options/options.js - Culture Tracker Options Page Controller

import { browserAPI } from '../services/browser-adapter.js';
import { getConfig, saveConfig, DEFAULT_CONFIG } from '../services/config.js';
import { DEFAULT_SCHEMA, validateSchema } from '../services/schema.default.js';
import { inspectDatabase, generateSchemaRecommendation, formatDatabaseId, runDryRunDiagnostic, listSharedDatabases, autoMatchDatabases } from '../services/schema-discovery.js';
import { syncLookupTablesForSchema, getCachedLookups } from '../services/lookup-sync.js';
import { initOnboardingWizard, openOnboardingWizard } from './onboarding.js';
import { runMigrations } from '../services/migrations.js';
import { DECLARATIVE_PRESETS, resolveVariables } from '../services/template-engine.js';

// Schema logical fields definition per media type
const MEDIA_FIELD_DEFINITIONS = {
  movie: [
    { key: 'title', label: 'Titre du film', required: true, defaultType: 'title' },
    { key: 'releaseDate', label: 'Date de sortie', defaultType: 'date' },
    { key: 'rating', label: 'Note personnelle', defaultType: 'number' },
    { key: 'status', label: 'Statut de visionnage', defaultType: 'select', isOptionField: true },
    { key: 'genres', label: 'Genres', defaultType: 'relation' },
    { key: 'platform', label: 'Plateforme / Support', defaultType: 'relation' },
    { key: 'year', label: 'Année de visionnage', defaultType: 'relation' },
    { key: 'casts', label: 'Casting / Acteurs', defaultType: 'multi_select' },
    { key: 'notes', label: 'Notes & Commentaires', defaultType: 'rich_text' }
  ],
  tv: [
    { key: 'title', label: 'Titre de la série', required: true, defaultType: 'title' },
    { key: 'releaseDate', label: 'Date de sortie', defaultType: 'date' },
    { key: 'totalEp', label: 'Nombre total d\'épisodes', defaultType: 'number' },
    { key: 'rating', label: 'Note personnelle', defaultType: 'number' },
    { key: 'status', label: 'Statut de visionnage', defaultType: 'select', isOptionField: true },
    { key: 'genres', label: 'Genres', defaultType: 'relation' },
    { key: 'platform', label: 'Plateforme / Support', defaultType: 'relation' },
    { key: 'year', label: 'Année de visionnage', defaultType: 'relation' },
    { key: 'casts', label: 'Casting / Acteurs', defaultType: 'multi_select' },
    { key: 'notes', label: 'Notes & Commentaires', defaultType: 'rich_text' }
  ],
  game: [
    { key: 'title', label: 'Titre du jeu', required: true, defaultType: 'title' },
    { key: 'platform', label: 'Plateforme de jeu', defaultType: 'relation' },
    { key: 'genres', label: 'Genres', defaultType: 'relation' },
    { key: 'status', label: 'Statut de jeu', defaultType: 'select', isOptionField: true },
    { key: 'rating', label: 'Note globale', defaultType: 'number' },
    { key: 'releaseDate', label: 'Date de sortie', defaultType: 'date' },
    { key: 'playerSupport', label: 'Support Joueur / Modes', defaultType: 'select', isOptionField: true },
    { key: 'copy', label: 'Type de Copie / Format', defaultType: 'select', isOptionField: true },
    { key: 'year', label: 'Année joué', defaultType: 'relation' },
    { key: 'notes', label: 'Notes & Commentaires', defaultType: 'rich_text' }
  ]
};

// Application state
const state = {
  config: null,
  schema: null,
  activeTab: 'tabSchemas',
  activeMediaSubtab: 'movie',
  discoveredDbs: {}, // [dbId]: inspectDatabase result
  detectedSharedDbs: [], // array of { id, cleanId, title, icon, url } from listSharedDatabases
  isDirty: false,
  // Milestone 2: Template Builder State
  activeTemplateMedia: 'movie',
  previewMode: 'tokens', // 'tokens' (WYSIWYG) | 'data' (Aperçu Réel)
  lastFocusedInput: null,
  slashMenuTargetIndex: -1,
  slashMenuReplaceIndex: -1
};

// DOM references cache
const dom = {};

async function init() {
  cacheDomElements();
  setupEventListeners();
  await loadState();
  renderAll();
  initOnboardingWizard({
    onComplete: async () => {
      await loadState();
      renderAll();
      showToast('Configuration terminée ! Vous êtes prêt à importer dans Notion.', 'success');
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}

function cacheDomElements() {
  dom.notionApiKeyInput = document.getElementById('notionApiKeyInput');
  dom.btnToggleApiKeyVisibility = document.getElementById('btnToggleApiKeyVisibility');

  // Navigation
  dom.tabBtns = document.querySelectorAll('.tab-btn');
  dom.tabContents = document.querySelectorAll('.tab-content');
  dom.subtabBtns = document.querySelectorAll('#tabSchemas .subtab-btn');
  dom.mediaPanels = {
    movie: document.getElementById('mediaPanelMovie'),
    tv: document.getElementById('mediaPanelTv'),
    game: document.getElementById('mediaPanelGame')
  };

  // Mode switcher
  dom.modeCardDistinct = document.getElementById('modeCardDistinct');
  dom.modeCardUnified = document.getElementById('modeCardUnified');
  dom.unifiedDbConfigCard = document.getElementById('unifiedDbConfigCard');

  // Quick Setup / Auto-Detection & Relation Sync
  dom.btnAutoDetectAllDatabases = document.getElementById('btnAutoDetectAllDatabases');
  dom.autoDetectSummary = document.getElementById('autoDetectSummary');
  dom.btnSyncLookupTables = document.getElementById('btnSyncLookupTables');
  dom.lookupSyncSummary = document.getElementById('lookupSyncSummary');
  dom.btnOpenOnboarding = document.getElementById('btnOpenOnboarding');

  // Dual-mode database dropdowns, badges & status chips
  dom.dbSelects = {
    movie: document.getElementById('dbSelect_movie'),
    tv: document.getElementById('dbSelect_tv'),
    game: document.getElementById('dbSelect_game'),
    unified: document.getElementById('dbSelect_unified')
  };
  dom.dbDetectedBadges = {
    movie: document.getElementById('dbDetectedBadge_movie'),
    tv: document.getElementById('dbDetectedBadge_tv'),
    game: document.getElementById('dbDetectedBadge_game'),
    unified: document.getElementById('dbDetectedBadge_unified')
  };
  dom.statusChips = {
    movie: document.getElementById('statusChip_movie'),
    tv: document.getElementById('statusChip_tv'),
    game: document.getElementById('statusChip_game'),
    unified: document.getElementById('statusChip_unified')
  };

  // Unified mode inputs
  dom.unifiedDbIdInput = document.getElementById('unifiedDbIdInput');
  dom.btnInspectUnifiedDb = document.getElementById('btnInspectUnifiedDb');
  dom.unifiedDbStatusBanner = document.getElementById('unifiedDbStatusBanner');
  dom.unifiedTypePropertySelect = document.getElementById('unifiedTypePropertySelect');
  dom.unifiedMovieValueInput = document.getElementById('unifiedMovieValueInput');
  dom.unifiedTvValueInput = document.getElementById('unifiedTvValueInput');
  dom.unifiedGameValueInput = document.getElementById('unifiedGameValueInput');

  // Distinct database inputs
  dom.dbInputs = {
    movie: document.getElementById('dbIdInput_movie'),
    tv: document.getElementById('dbIdInput_tv'),
    game: document.getElementById('dbIdInput_game')
  };
  dom.inspectBtns = {
    movie: document.getElementById('btnInspect_movie'),
    tv: document.getElementById('btnInspect_tv'),
    game: document.getElementById('btnInspect_game')
  };
  dom.statusBanners = {
    movie: document.getElementById('statusBanner_movie'),
    tv: document.getElementById('statusBanner_tv'),
    game: document.getElementById('statusBanner_game')
  };
  dom.mappingRows = {
    movie: document.getElementById('mappingRows_movie'),
    tv: document.getElementById('mappingRows_tv'),
    game: document.getElementById('mappingRows_game')
  };
  dom.distinctControls = {
    movie: document.getElementById('distinctControls_movie'),
    tv: document.getElementById('distinctControls_tv'),
    game: document.getElementById('distinctControls_game')
  };

  // Actions
  dom.btnHeaderSave = document.getElementById('btnHeaderSave');
  dom.btnFooterSave = document.getElementById('btnFooterSave');
  dom.btnCancelChanges = document.getElementById('btnCancelChanges');
  dom.footerStatusText = document.getElementById('footerStatusText');
  dom.toastContainer = document.getElementById('toastContainer');

  // Tab 2: Template Builder
  dom.tplSubtabBtns = {
    movie: document.getElementById('tplSubtabBtnMovie'),
    tv: document.getElementById('tplSubtabBtnTv'),
    game: document.getElementById('tplSubtabBtnGame')
  };
  dom.tplMasterToggle = document.getElementById('tplMasterToggle');
  dom.templatePresetSelector = document.getElementById('templatePresetSelector');
  dom.btnResetTemplatePreset = document.getElementById('btnResetTemplatePreset');
  dom.paletteBtns = document.querySelectorAll('.btn-palette');
  dom.variableChipsBar = document.getElementById('variableChipsBar');
  dom.templateBlocksContainer = document.getElementById('templateBlocksContainer');
  dom.tplBlockCount = document.getElementById('tplBlockCount');
  dom.previewMediaBadge = document.getElementById('previewMediaBadge');
  dom.btnPreviewData = document.getElementById('btnPreviewData');
  dom.btnPreviewTokens = document.getElementById('btnPreviewTokens');
  dom.notionPreviewCanvas = document.getElementById('notionPreviewCanvas');
  dom.notionEditorSurface = document.getElementById('notionEditorSurface');
  dom.notionPreviewSurface = document.getElementById('notionPreviewSurface');
  dom.btnTriggerSlashMenu = document.getElementById('btnTriggerSlashMenu');
  dom.btnBottomAddBlock = document.getElementById('btnBottomAddBlock');
  dom.notionSlashMenuOverlay = document.getElementById('notionSlashMenuOverlay');
  dom.notionSlashMenu = document.getElementById('notionSlashMenu');
  dom.notionPageCover = document.getElementById('notionPageCover');
  dom.notionPageIconBadge = document.getElementById('notionPageIconBadge');
  dom.notionPageHeading = document.getElementById('notionPageHeading');
  dom.tabTemplates = document.getElementById('tabTemplates');

  // Tab 3: Diagnostics & Import/Export (Milestone 4)
  dom.btnRunDiagnostic = document.getElementById('btnRunDiagnostic') || document.getElementById('btnRunDiagnostics');
  dom.btnRunDiagnostics = dom.btnRunDiagnostic;
  dom.diagnosticResultsBox = document.getElementById('diagnosticResultsBox');
  dom.btnExportSchema = document.getElementById('btnExportSchema') || document.getElementById('btnExportJson');
  dom.btnExportJson = dom.btnExportSchema;
  dom.inputImportSchema = document.getElementById('inputImportSchema') || document.getElementById('importJsonFileInput');
  dom.importJsonFileInput = dom.inputImportSchema;
  dom.btnTriggerImport = document.getElementById('btnTriggerImport');
  dom.btnResetFactorySchema = document.getElementById('btnResetFactorySchema') || document.getElementById('btnResetDefault');
  dom.btnResetDefault = dom.btnResetFactorySchema;
}

function setupEventListeners() {
  // Main Tab Navigation
  dom.tabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const tabId = btn.dataset.tab;
      switchTab(tabId);
    });
  });

  // Media Subtab Navigation
  dom.subtabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const media = btn.dataset.media;
      switchMediaSubtab(media);
    });
  });

  // API Key Visibility Toggle
  if (dom.btnToggleApiKeyVisibility && dom.notionApiKeyInput) {
    dom.btnToggleApiKeyVisibility.addEventListener('click', () => {
      const isPassword = dom.notionApiKeyInput.type === 'password';
      dom.notionApiKeyInput.type = isPassword ? 'text' : 'password';
      dom.btnToggleApiKeyVisibility.textContent = isPassword ? '🙈' : '👁️';
    });
  }

  // Database Mode Switcher
  if (dom.modeCardDistinct) {
    dom.modeCardDistinct.addEventListener('click', () => setDatabaseMode('distinct'));
  }
  if (dom.modeCardUnified) {
    dom.modeCardUnified.addEventListener('click', () => setDatabaseMode('unified'));
  }

  // Quick Setup: Auto-Detect All Databases, Sync Lookups & Onboarding
  if (dom.btnAutoDetectAllDatabases) {
    dom.btnAutoDetectAllDatabases.addEventListener('click', () => handleAutoDetectAllDatabases());
  }
  if (dom.btnSyncLookupTables) {
    dom.btnSyncLookupTables.addEventListener('click', () => handleSyncLookupTables());
  }
  if (dom.btnOpenOnboarding) {
    dom.btnOpenOnboarding.addEventListener('click', () => openOnboardingWizard({
      onComplete: async () => {
        await loadState();
        renderAll();
        showToast('Configuration mise à jour !', 'success');
      }
    }));
  }

  // Dual-Mode Database Dropdowns Selection Handlers
  ['movie', 'tv', 'game'].forEach(media => {
    const select = dom.dbSelects?.[media];
    if (select) {
      select.addEventListener('change', async (e) => {
        const val = e.target.value;
        if (val) {
          if (dom.dbInputs[media]) {
            dom.dbInputs[media].value = val;
          }
          if (dom.dbDetectedBadges?.[media]) {
            dom.dbDetectedBadges[media].style.display = 'inline-flex';
          }
          await handleInspectDistinctDatabase(media);
          markDirty();
        }
      });
    }
  });

  if (dom.dbSelects?.unified) {
    dom.dbSelects.unified.addEventListener('change', async (e) => {
      const val = e.target.value;
      if (val) {
        if (dom.unifiedDbIdInput) {
          dom.unifiedDbIdInput.value = val;
        }
        if (dom.dbDetectedBadges?.unified) {
          dom.dbDetectedBadges.unified.style.display = 'inline-flex';
        }
        await handleInspectUnifiedDatabase();
        markDirty();
      }
    });
  }

  // Real-Time Database ID Sanitization & Cleaning on Input/Paste
  ['movie', 'tv', 'game'].forEach(media => {
    attachDatabaseIdCleaner(dom.dbInputs[media], media);
  });
  attachDatabaseIdCleaner(dom.unifiedDbIdInput, 'unified');

  // Auto-Discovery: Unified Database
  if (dom.btnInspectUnifiedDb) {
    dom.btnInspectUnifiedDb.addEventListener('click', () => handleInspectUnifiedDatabase());
  }

  // Auto-Discovery: Distinct Databases
  ['movie', 'tv', 'game'].forEach(media => {
    const btn = dom.inspectBtns[media];
    if (btn) {
      btn.addEventListener('click', () => handleInspectDistinctDatabase(media));
    }
  });

  // Unified Mode Controls
  if (dom.unifiedTypePropertySelect) {
    dom.unifiedTypePropertySelect.addEventListener('change', (e) => {
      const val = e.target.value;
      if (state.schema.unifiedDatabase) {
        state.schema.unifiedDatabase.typeProperty = val;
        markDirty();
      }
    });
  }

  if (dom.unifiedMovieValueInput) {
    dom.unifiedMovieValueInput.addEventListener('input', (e) => {
      if (state.schema.unifiedDatabase?.typeValues) {
        state.schema.unifiedDatabase.typeValues.movie = e.target.value;
        markDirty();
      }
    });
  }
  if (dom.unifiedTvValueInput) {
    dom.unifiedTvValueInput.addEventListener('input', (e) => {
      if (state.schema.unifiedDatabase?.typeValues) {
        state.schema.unifiedDatabase.typeValues.tv = e.target.value;
        markDirty();
      }
    });
  }
  if (dom.unifiedGameValueInput) {
    dom.unifiedGameValueInput.addEventListener('input', (e) => {
      if (state.schema.unifiedDatabase?.typeValues) {
        state.schema.unifiedDatabase.typeValues.game = e.target.value;
        markDirty();
      }
    });
  }

  // Tab 2: Template Builder Events
  if (dom.tplSubtabBtns) {
    Object.entries(dom.tplSubtabBtns).forEach(([media, btn]) => {
      if (btn) {
        btn.addEventListener('click', () => {
          switchTemplateMedia(media);
        });
      }
    });
  }

  if (dom.tplMasterToggle) {
    dom.tplMasterToggle.addEventListener('change', (e) => {
      const isEnabled = e.target.checked;
      const media = state.activeTemplateMedia;
      if (state.schema.mediaTypes?.[media]) {
        state.schema.mediaTypes[media].usePageTemplate = isEnabled;
      }
      // Ne pas écraser state.config.usePageTemplate global afin de garder le réglage indépendant par média
      markDirty();
      renderLivePreview();
    });
  }

  if (dom.templatePresetSelector) {
    dom.templatePresetSelector.addEventListener('change', (e) => {
      handlePresetSelection(e.target.value);
    });
  }

  if (dom.btnResetTemplatePreset) {
    dom.btnResetTemplatePreset.addEventListener('click', () => {
      const defaultPreset = `${state.activeTemplateMedia}-default`;
      handlePresetSelection(defaultPreset);
      showToast(`Modèle "${defaultPreset}" restauré pour ce média.`, 'info');
    });
  }

  if (dom.paletteBtns) {
    dom.paletteBtns.forEach(btn => {
      btn.addEventListener('click', () => {
        addBlockFromPalette(btn.dataset.blockType);
        closeSlashMenu();
      });
    });
  }

  if (dom.btnTriggerSlashMenu) {
    dom.btnTriggerSlashMenu.addEventListener('click', () => {
      openSlashMenu(0);
    });
  }

  if (dom.btnBottomAddBlock) {
    dom.btnBottomAddBlock.addEventListener('click', () => {
      openSlashMenu(-1);
    });
  }

  if (dom.notionSlashMenuOverlay) {
    dom.notionSlashMenuOverlay.addEventListener('click', (e) => {
      if (e.target === dom.notionSlashMenuOverlay) {
        closeSlashMenu();
      }
    });
  }

  document.addEventListener('keydown', (e) => {
    if (!dom.notionSlashMenuOverlay || dom.notionSlashMenuOverlay.classList.contains('hidden')) return;
    if (e.key === 'Escape') {
      closeSlashMenu();
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const items = Array.from(dom.notionSlashMenu?.querySelectorAll('.slash-menu-item') || []);
      if (items.length === 0) return;
      e.preventDefault();
      const currentIdx = items.indexOf(document.activeElement);
      const nextIdx = e.key === 'ArrowDown'
        ? (currentIdx + 1) % items.length
        : (currentIdx - 1 + items.length) % items.length;
      items[nextIdx].focus();
    }
  });

  if (dom.variableChipsBar) {
    dom.variableChipsBar.addEventListener('click', (e) => {
      const chip = e.target.closest('.chip-btn');
      if (chip && chip.dataset.token) {
        insertVariableToken(chip.dataset.token);
      }
    });
  }

  if (dom.templateBlocksContainer) {
    dom.templateBlocksContainer.addEventListener('focusin', (e) => {
      if (e.target.matches('input[type="text"], textarea')) {
        state.lastFocusedInput = e.target;
      }
    });
    dom.templateBlocksContainer.addEventListener('input', handleBlockFieldInput);
    dom.templateBlocksContainer.addEventListener('change', handleBlockFieldInput);
    dom.templateBlocksContainer.addEventListener('click', handleBlockActionClick);
    dom.templateBlocksContainer.addEventListener('keyup', (e) => {
      if (e.key === '/' && e.target.matches('input[type="text"], textarea')) {
        const val = e.target.value.trim();
        if (val === '/') {
          const blockRow = e.target.closest('.block-card');
          const index = blockRow ? parseInt(blockRow.dataset.index, 10) : -1;
          e.target.value = '';
          e.target.dispatchEvent(new Event('input', { bubbles: true }));
          // Si le bloc courant est un paragraphe vide, le remplacer directement (comme Notion)
          const mediaCfg = state.schema.mediaTypes?.[state.activeTemplateMedia];
          const currentBlock = index >= 0 ? mediaCfg?.templateBlocks?.[index] : null;
          if (currentBlock && currentBlock.type === 'paragraph' && !(currentBlock.content || '').trim()) {
            openSlashMenu(index, index);
          } else {
            openSlashMenu(index >= 0 ? index + 1 : -1);
          }
        }
      }
    });
  }

  if (dom.btnPreviewData) {
    dom.btnPreviewData.addEventListener('click', () => {
      setPreviewMode('data');
    });
  }
  if (dom.btnPreviewTokens) {
    dom.btnPreviewTokens.addEventListener('click', () => {
      setPreviewMode('tokens');
    });
  }

  // Save Buttons
  if (dom.btnHeaderSave) dom.btnHeaderSave.addEventListener('click', handleSave);
  if (dom.btnFooterSave) dom.btnFooterSave.addEventListener('click', handleSave);
  if (dom.btnCancelChanges) dom.btnCancelChanges.addEventListener('click', handleCancel);

  // Diagnostics & Backup (Milestone 4: Export / Import / Reset)
  if (dom.btnRunDiagnostics) dom.btnRunDiagnostics.addEventListener('click', handleRunDiagnostics);
  if (dom.btnExportSchema) dom.btnExportSchema.addEventListener('click', handleExportSchema);
  if (dom.btnTriggerImport && dom.inputImportSchema) {
    dom.btnTriggerImport.addEventListener('click', () => {
      dom.inputImportSchema.click();
    });
  }
  if (dom.inputImportSchema) {
    dom.inputImportSchema.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) {
        handleImportSchema(file);
      }
    });
  }
  if (dom.btnResetFactorySchema) dom.btnResetFactorySchema.addEventListener('click', handleResetFactorySchema);
}

// State Loading & Initialization
async function loadState() {
  await runMigrations();
  state.config = await getConfig();

  // Load active schema from browser.storage.local
  try {
    const storage = await browserAPI.storage.local.get('cultureTrackerSchema');
    if (storage && storage.cultureTrackerSchema) {
      state.schema = JSON.parse(JSON.stringify(storage.cultureTrackerSchema));
    }
  } catch (err) {
    console.warn('Erreur lecture schema stocké:', err);
  }

  if (!state.schema) {
    state.schema = JSON.parse(JSON.stringify(DEFAULT_SCHEMA));
  }

  // Ensure databaseMode and unifiedDatabase exist
  if (!state.schema.databaseMode) {
    state.schema.databaseMode = 'distinct';
  }
  if (!state.schema.unifiedDatabase) {
    state.schema.unifiedDatabase = {
      databaseId: '',
      typeProperty: 'Type',
      typeValues: {
        movie: 'Film',
        tv: 'Série TV',
        game: 'Jeu Vidéo'
      }
    };
  }

  // Pre-fill Notion API key
  if (dom.notionApiKeyInput) {
    dom.notionApiKeyInput.value = state.config.notionApiKey || '';
  }

  // Pre-fill database IDs
  if (dom.unifiedDbIdInput) {
    dom.unifiedDbIdInput.value = state.schema.unifiedDatabase?.databaseId || '';
  }
  if (dom.dbInputs.movie) {
    dom.dbInputs.movie.value = state.schema.mediaTypes?.movie?.databaseId || state.config.moviesDbId || '';
  }
  if (dom.dbInputs.tv) {
    dom.dbInputs.tv.value = state.schema.mediaTypes?.tv?.databaseId || state.config.tvShowsDbId || '';
  }
  if (dom.dbInputs.game) {
    dom.dbInputs.game.value = state.schema.mediaTypes?.game?.databaseId || state.config.gamesDbId || '';
  }

  // Pre-fill unified discriminator values
  const typeProp = state.schema.unifiedDatabase?.typeProperty;
  const typePropName = typeof typeProp === 'object' ? typeProp?.notionName : typeProp;
  if (dom.unifiedMovieValueInput) dom.unifiedMovieValueInput.value = state.schema.unifiedDatabase?.typeValues?.movie || 'Film';
  if (dom.unifiedTvValueInput) dom.unifiedTvValueInput.value = state.schema.unifiedDatabase?.typeValues?.tv || 'Série TV';
  if (dom.unifiedGameValueInput) dom.unifiedGameValueInput.value = state.schema.unifiedDatabase?.typeValues?.game || 'Jeu Vidéo';

  // Ensure templateBlocks exist for each media type
  ['movie', 'tv', 'game'].forEach(media => {
    if (state.schema.mediaTypes?.[media]) {
      const mediaCfg = state.schema.mediaTypes[media];
      if (!mediaCfg.templateBlocks || !Array.isArray(mediaCfg.templateBlocks)) {
        const presetKey = mediaCfg.template || `${media}-default`;
        const preset = DECLARATIVE_PRESETS[presetKey] || DECLARATIVE_PRESETS[`${media}-default`] || DECLARATIVE_PRESETS['simple-summary'];
        mediaCfg.templateBlocks = JSON.parse(JSON.stringify(preset));
      }
      if (mediaCfg.usePageTemplate === undefined) {
        mediaCfg.usePageTemplate = true;
      }
    }
  });

  // Load cached detected databases if available
  try {
    const storageDbs = await browserAPI.storage.local.get('cultureTrackerDetectedDbs');
    if (storageDbs && Array.isArray(storageDbs.cultureTrackerDetectedDbs) && storageDbs.cultureTrackerDetectedDbs.length > 0) {
      state.detectedSharedDbs = storageDbs.cultureTrackerDetectedDbs;
      renderAutoDetectSummary(state.detectedSharedDbs);
      populateDatabaseDropdowns(state.detectedSharedDbs);
      ['movie', 'tv', 'game'].forEach(m => syncSelectWithInput(m, dom.dbInputs[m]?.value));
      syncSelectWithInput('unified', dom.unifiedDbIdInput?.value);
    }
  } catch (err) {
    console.warn('Erreur lecture bases détectées stockées:', err);
  }

  // Load cached lookup sync summary if available
  try {
    const cachedLookups = await getCachedLookups();
    if (cachedLookups?.summary) {
      renderLookupSyncSummary(cachedLookups);
    }
  } catch (err) {
    console.warn('Erreur lecture lookups stockés:', err);
  }
}

// UI Navigation Handlers
function switchTab(tabId) {
  state.activeTab = tabId;
  dom.tabBtns.forEach(btn => {
    const isActive = btn.dataset.tab === tabId;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  dom.tabContents.forEach(content => {
    content.classList.toggle('active', content.id === tabId);
  });
}

function switchMediaSubtab(media) {
  state.activeMediaSubtab = media;
  dom.subtabBtns.forEach(btn => {
    const isActive = btn.dataset.media === media;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
  });
  ['movie', 'tv', 'game'].forEach(m => {
    if (dom.mediaPanels[m]) {
      dom.mediaPanels[m].style.display = m === media ? 'block' : 'none';
    }
  });
}

function setDatabaseMode(mode) {
  state.schema.databaseMode = mode;
  markDirty();
  renderModeSelection();
}

function renderModeSelection() {
  const isUnified = state.schema.databaseMode === 'unified';

  if (dom.modeCardDistinct) dom.modeCardDistinct.classList.toggle('selected', !isUnified);
  if (dom.modeCardUnified) dom.modeCardUnified.classList.toggle('selected', isUnified);

  if (dom.unifiedDbConfigCard) {
    dom.unifiedDbConfigCard.style.display = isUnified ? 'block' : 'none';
  }

  // Toggle distinct db inputs visibility
  ['movie', 'tv', 'game'].forEach(media => {
    if (dom.distinctControls[media]) {
      dom.distinctControls[media].style.display = isUnified ? 'none' : 'block';
    }
  });

  // Re-render mapping rows based on available columns
  ['movie', 'tv', 'game'].forEach(media => {
    renderMappingTable(media);
  });
}

// ==========================================================================
// Intelligent Auto-Discovery & Real-Time Sanitization
// ==========================================================================

/**
 * Nettoie en temps réel les URLs et identifiants Notion saisis ou collés
 */
function attachDatabaseIdCleaner(inputElem, mediaType) {
  if (!inputElem) return;

  const cleanValue = () => {
    const raw = inputElem.value;
    if (!raw) return;
    const cleaned = formatDatabaseId(raw);
    if (cleaned && cleaned !== raw) {
      inputElem.value = cleaned;
      syncSelectWithInput(mediaType, cleaned);
      markDirty();
    }
  };

  inputElem.addEventListener('input', () => {
    cleanValue();
  });

  inputElem.addEventListener('paste', (e) => {
    const pasteData = (e.clipboardData || window.clipboardData)?.getData('text');
    if (pasteData) {
      const cleaned = formatDatabaseId(pasteData);
      if (cleaned && cleaned !== pasteData) {
        e.preventDefault();
        inputElem.value = cleaned;
        syncSelectWithInput(mediaType, cleaned);
        inputElem.dispatchEvent(new Event('input', { bubbles: true }));
        markDirty();
        return;
      }
    }
    setTimeout(cleanValue, 0);
  });

  inputElem.addEventListener('blur', () => {
    cleanValue();
  });
}

/**
 * Synchronise l'état d'un select déroulant avec une valeur d'input nettoyée
 */
function syncSelectWithInput(mediaType, cleanId) {
  const select = dom.dbSelects?.[mediaType];
  const badge = dom.dbDetectedBadges?.[mediaType];
  if (!select) return;

  if (!cleanId) {
    select.value = '';
    if (badge) badge.style.display = 'none';
    return;
  }

  const normalizedCleanId = formatDatabaseId(cleanId);
  const options = Array.from(select.options);
  const matched = options.find(opt => {
    return opt.value && (opt.value === cleanId || opt.value === normalizedCleanId || formatDatabaseId(opt.value) === normalizedCleanId);
  });

  if (matched) {
    select.value = matched.value;
    if (badge) badge.style.display = 'inline-flex';
  } else {
    select.value = '';
    if (badge) badge.style.display = 'none';
  }
}

/**
 * Affiche le résumé visuel de toutes les bases Notion détectées
 */
function renderAutoDetectSummary(databases) {
  if (!dom.autoDetectSummary) return;

  dom.autoDetectSummary.style.display = 'flex';
  dom.autoDetectSummary.className = 'auto-detect-summary';

  const pillsHtml = databases.map(db => {
    const icon = db.icon || '📁';
    const isEmoji = !icon.startsWith('http');
    const iconHtml = isEmoji 
      ? `<span class="db-icon">${escapeHtml(icon)}</span>`
      : `<img class="db-icon" src="${escapeHtml(icon)}" alt="" style="width:16px;height:16px;border-radius:3px;">`;

    let assignedClass = '';
    let badgeHtml = '';
    if (/movie|film/i.test(db.title)) {
      assignedClass = ' assigned-movie';
      badgeHtml = '<span class="db-badge">🎬 Film</span>';
    } else if (/tv|show|s[eé]rie/i.test(db.title)) {
      assignedClass = ' assigned-tv';
      badgeHtml = '<span class="db-badge">📺 Série</span>';
    } else if (/game|jeu/i.test(db.title)) {
      assignedClass = ' assigned-game';
      badgeHtml = '<span class="db-badge">🎮 Jeu</span>';
    }

    return `
      <div class="detected-db-pill${assignedClass}" data-db-id="${escapeHtml(db.cleanId)}" title="ID: ${escapeHtml(db.cleanId)}">
        <div class="detected-db-pill-main">
          ${iconHtml}
          <span class="db-title">${escapeHtml(db.title)}</span>
        </div>
        ${badgeHtml}
      </div>
    `;
  }).join('');

  dom.autoDetectSummary.innerHTML = `
    <div class="auto-detect-summary-header">
      <span>✨ ${databases.length} base(s) de données détectée(s) dans votre espace Notion :</span>
    </div>
    <div class="detected-dbs-grid">
      ${pillsHtml}
    </div>
  `;
}

/**
 * Peuple les menus déroulants pour movie, tv, game et unified avec les bases détectées
 */
function populateDatabaseDropdowns(databases) {
  const mediaKeys = ['movie', 'tv', 'game', 'unified'];

  mediaKeys.forEach(media => {
    const select = dom.dbSelects?.[media];
    if (!select) return;

    const currentId = (media === 'unified' ? dom.unifiedDbIdInput?.value : dom.dbInputs[media]?.value)?.trim();
    const currentNormalized = currentId ? formatDatabaseId(currentId) : '';

    select.innerHTML = '';

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = media === 'unified'
      ? '-- Sélectionnez une base Notion détectée --'
      : `-- Sélectionnez une base pour ${media === 'movie' ? 'les Films' : media === 'tv' ? 'les Séries' : 'les Jeux'} --`;
    select.appendChild(placeholder);

    databases.forEach(db => {
      const opt = document.createElement('option');
      opt.value = db.cleanId;
      const icon = db.icon && !db.icon.startsWith('http') ? `${db.icon} ` : '';
      opt.textContent = `${icon}${db.title}`;
      if (currentNormalized && (db.cleanId === currentNormalized || formatDatabaseId(db.id) === currentNormalized)) {
        opt.selected = true;
      }
      select.appendChild(opt);
    });

    if (dom.dbDetectedBadges?.[media]) {
      const hasMatch = select.value !== '';
      dom.dbDetectedBadges[media].style.display = hasMatch ? 'inline-flex' : 'none';
    }
  });
}

/**
 * Attribution automatique intelligente (Smart Auto-Assign)
 * - movie: title matching /movie|film/i
 * - tv: title matching /tv|show|s[eé]rie/i
 * - game: title matching /game|jeu/i
 * Met à jour les inputs, lance inspectDatabase et rend les tables de mapping automatiquement.
 */
async function autoAssignDatabases(databases) {
  const isUnified = state.schema?.databaseMode === 'unified';
  const matchedMap = autoMatchDatabases(databases);

  if (isUnified) {
    const unifiedMatched = matchedMap.unified || (databases.length === 1 ? databases[0] : null);
    if (unifiedMatched) {
      if (dom.dbSelects?.unified) {
        dom.dbSelects.unified.value = unifiedMatched.cleanId;
      }
      if (dom.unifiedDbIdInput) {
        dom.unifiedDbIdInput.value = unifiedMatched.cleanId;
      }
      if (dom.dbDetectedBadges?.unified) {
        dom.dbDetectedBadges.unified.style.display = 'inline-flex';
      }
      await handleInspectUnifiedDatabase();
    }
    return;
  }

  // Distinct mode (scoring multi-critères titre + colonnes)
  for (const media of ['movie', 'tv', 'game']) {
    const matched = matchedMap[media];
    if (matched) {
      if (dom.dbSelects?.[media]) {
        dom.dbSelects[media].value = matched.cleanId;
      }
      if (dom.dbInputs?.[media]) {
        dom.dbInputs[media].value = matched.cleanId;
      }
      if (dom.dbDetectedBadges?.[media]) {
        dom.dbDetectedBadges[media].style.display = 'inline-flex';
      }

      if (state.schema.mediaTypes?.[media]) {
        state.schema.mediaTypes[media].databaseId = matched.id;
      }
      if (media === 'movie') state.config.moviesDbId = matched.cleanId;
      if (media === 'tv') state.config.tvShowsDbId = matched.cleanId;
      if (media === 'game') state.config.gamesDbId = matched.cleanId;

      try {
        await handleInspectDistinctDatabase(media);
      } catch (err) {
        console.warn(`Erreur auto-inspection pour ${media}:`, err);
      }
    }
  }

  // Pre-fill unified select in background if matching
  const unifiedMatched = matchedMap.unified;
  if (unifiedMatched && dom.dbSelects?.unified) {
    dom.dbSelects.unified.value = unifiedMatched.cleanId;
    if (dom.unifiedDbIdInput && !dom.unifiedDbIdInput.value) {
      dom.unifiedDbIdInput.value = unifiedMatched.cleanId;
    }
  }

  if (assigned.length > 0) {
    const summaryList = assigned.map(a => `${a.media}: "${a.db.title}"`).join(', ');
    showToast(`Bases associées et inspectées automatiquement (${assigned.length}) : ${summaryList}`, 'success');
  }
}

/**
 * Handler principal pour #btnAutoDetectAllDatabases
 */
async function handleAutoDetectAllDatabases() {
  const apiKey = dom.notionApiKeyInput?.value?.trim();
  if (!apiKey) {
    showToast('Veuillez renseigner votre clé API Notion ci-dessus avant de lancer la détection.', 'error');
    dom.notionApiKeyInput?.focus();
    return;
  }

  const btn = dom.btnAutoDetectAllDatabases;
  const summaryBox = dom.autoDetectSummary;

  setButtonLoading(btn, true, 'Détection en cours...');
  if (summaryBox) {
    summaryBox.style.display = 'flex';
    summaryBox.className = 'auto-detect-summary loading';
    summaryBox.innerHTML = '<div class="auto-detect-summary-header"><span>⏳ Interrogation de l\'API Notion et détection des bases partagées...</span></div>';
  }

  try {
    const databases = await listSharedDatabases(apiKey);
    state.detectedSharedDbs = databases || [];

    // Cache in local storage
    try {
      await browserAPI.storage.local.set({ cultureTrackerDetectedDbs: state.detectedSharedDbs });
    } catch (e) {
      console.warn('Erreur mise en cache detectedSharedDbs:', e);
    }

    if (!databases || databases.length === 0) {
      if (summaryBox) {
        summaryBox.className = 'auto-detect-summary empty';
        summaryBox.innerHTML = `
          <div class="auto-detect-summary-header" style="color: var(--warning);">
            <span>⚠️ Aucune base de données Notion trouvée.</span>
          </div>
          <p style="font-size: 13px; color: var(--text-secondary); margin: 4px 0 0;">
            Assurez-vous d'avoir partagé vos bases avec votre intégration dans Notion (menu "..." en haut à droite de chaque base Notion > "Connexions" > Ajouter votre intégration).
          </p>
        `;
      }
      showToast('Aucune base Notion détectée. Vérifiez vos partages.', 'warning');
      return;
    }

    renderAutoDetectSummary(databases);
    populateDatabaseDropdowns(databases);
    await autoAssignDatabases(databases);

    showToast(`Détection réussie ! ${databases.length} base(s) Notion détectée(s).`, 'success');
    markDirty();
  } catch (err) {
    console.error('Erreur détection automatique des bases:', err);
    if (summaryBox) {
      summaryBox.className = 'auto-detect-summary error';
      summaryBox.innerHTML = `
        <div class="auto-detect-summary-header" style="color: var(--error);">
          <span>❌ Échec de la détection : ${escapeHtml(err.message)}</span>
        </div>
      `;
    }
    showToast(`Erreur détection : ${err.message}`, 'error');
  } finally {
    setButtonLoading(btn, false, '🔍 Détecter automatiquement toutes mes bases Notion');
  }
}

function renderLookupSyncSummary(payload) {
  const box = dom.lookupSyncSummary;
  if (!box || !payload?.summary) return;
  const { syncedTables = [], totalEntries = 0, missingShares = [], warnings = [] } = payload.summary;
  const timeLabel = payload.updatedAt ? new Date(payload.updatedAt).toLocaleString('fr-FR') : '';

  box.style.display = 'block';
  if (missingShares.length > 0) {
    box.className = 'auto-detect-summary empty';
    box.innerHTML = `
      <div class="auto-detect-summary-header" style="color: var(--warning);">
        <span>⚠️ ${totalEntries} entrée(s) synchronisée(s) (${syncedTables.length} table(s)) — partage Notion manquant :</span>
      </div>
      <p style="font-size: 12.5px; color: var(--text-secondary); margin: 4px 0 0;">
        Partagez ces bases de relation via <strong>••• → Connexions</strong> : ${missingShares.map(m => `<code>${escapeHtml(m.table)}</code> (${escapeHtml(m.databaseId)})`).join(', ')}.
      </p>
    `;
  } else {
    box.className = 'auto-detect-summary success';
    box.innerHTML = `
      <div class="auto-detect-summary-header">
        <span>✅ Relations synchronisées : <strong>${totalEntries}</strong> entrée(s) (${syncedTables.map(t => `<code>${escapeHtml(t)}</code>`).join(', ') || 'aucune relation requise'})</span>
        ${timeLabel ? `<span style="font-size: 11.5px; color: var(--text-secondary);">${escapeHtml(timeLabel)}</span>` : ''}
      </div>
      ${warnings.length > 0 ? `<p style="font-size: 12px; color: var(--warning); margin: 4px 0 0;">${warnings.map(w => escapeHtml(w)).join(' · ')}</p>` : ''}
    `;
  }
}

async function handleSyncLookupTables() {
  const apiKey = dom.notionApiKeyInput?.value?.trim() || state.config?.notionApiKey || '';
  if (!apiKey) {
    showToast('Veuillez renseigner votre clé API Notion ci-dessus.', 'error');
    dom.notionApiKeyInput?.focus();
    return;
  }

  const btn = dom.btnSyncLookupTables;
  setButtonLoading(btn, true, '⏳ Synchronisation...');
  try {
    const payload = await syncLookupTablesForSchema(state.schema, apiKey, {
      discoveredDbs: state.discoveredDbs,
      fallbackConfig: state.config || {}
    });
    renderLookupSyncSummary(payload);
    if (payload.summary.missingShares.length > 0) {
      showToast(`Sync partielle : ${payload.summary.missingShares.length} base(s) de relation à partager dans Notion.`, 'warning');
    } else {
      showToast(`${payload.summary.totalEntries} entrée(s) de relation synchronisée(s) !`, 'success');
    }
  } catch (err) {
    console.error('Erreur synchronisation relations Notion:', err);
    showToast(`Erreur sync relations : ${err.message}`, 'error');
  } finally {
    setButtonLoading(btn, false, '🔄 Synchroniser les relations');
  }
}

// Auto-Discovery: Inspection Handlers
async function handleInspectDistinctDatabase(media) {
  const apiKey = dom.notionApiKeyInput.value.trim();
  if (!apiKey) {
    showToast('Veuillez renseigner votre clé API Notion ci-dessus.', 'error');
    dom.notionApiKeyInput.focus();
    return;
  }

  const rawId = dom.dbInputs[media].value.trim();
  if (!rawId) {
    showToast(`Veuillez renseigner l'identifiant de la base Notion pour ${media === 'movie' ? 'les Films' : media === 'tv' ? 'les Séries' : 'les Jeux'}.`, 'error');
    dom.dbInputs[media].focus();
    return;
  }

  const btn = dom.inspectBtns[media];
  const banner = dom.statusBanners[media];
  const chip = dom.statusChips?.[media];

  setButtonLoading(btn, true, 'Inspection en cours...');
  if (chip) {
    chip.className = 'status-chip loading';
    chip.textContent = 'Inspection...';
  }
  banner.className = 'discovery-banner loading';
  banner.innerHTML = '<span>⏳ Connexion à l\'API Notion et inspection du schéma...</span>';

  try {
    const dbMetadata = await inspectDatabase(rawId, apiKey);
    state.discoveredDbs[rawId] = dbMetadata;
    state.discoveredDbs[formatDatabaseId(rawId)] = dbMetadata;

    // Save ID into schema
    if (state.schema.mediaTypes?.[media]) {
      state.schema.mediaTypes[media].databaseId = dbMetadata.id;
    }

    // Run heuristic recommendation
    const recommendation = generateSchemaRecommendation(dbMetadata, media);
    applyRecommendation(media, recommendation);

    if (chip) {
      chip.className = 'status-chip success';
      chip.textContent = 'Connectée';
    }
    banner.className = 'discovery-banner success';
    banner.innerHTML = `<span>✅ <strong>Base connectée :</strong> "${escapeHtml(dbMetadata.title)}" (${dbMetadata.propertiesCount} colonnes réelles détectées).</span>`;

    syncSelectWithInput(media, rawId);
    renderMappingTable(media);
    markDirty();
    showToast(`Base "${dbMetadata.title}" inspectée avec succès !`, 'success');
  } catch (err) {
    console.error('Erreur inspection distinct database:', err);
    if (chip) {
      chip.className = 'status-chip error';
      chip.textContent = 'Erreur';
    }
    banner.className = 'discovery-banner error';
    banner.innerHTML = `<span>❌ <strong>Erreur :</strong> ${escapeHtml(err.message)}</span>`;
    showToast(`Échec inspection : ${err.message}`, 'error');
  } finally {
    setButtonLoading(btn, false, '🔍 Auto-découvrir les colonnes');
  }
}

async function handleInspectUnifiedDatabase() {
  const apiKey = dom.notionApiKeyInput.value.trim();
  if (!apiKey) {
    showToast('Veuillez renseigner votre clé API Notion ci-dessus.', 'error');
    dom.notionApiKeyInput.focus();
    return;
  }

  const rawId = dom.unifiedDbIdInput.value.trim();
  if (!rawId) {
    showToast('Veuillez renseigner l\'identifiant de la base unifiée.', 'error');
    dom.unifiedDbIdInput.focus();
    return;
  }

  const btn = dom.btnInspectUnifiedDb;
  const banner = dom.unifiedDbStatusBanner;
  const chip = dom.statusChips?.unified;

  setButtonLoading(btn, true, 'Inspection en cours...');
  if (chip) {
    chip.className = 'status-chip loading';
    chip.textContent = 'Inspection...';
  }
  banner.className = 'discovery-banner loading';
  banner.innerHTML = '<span>⏳ Connexion à l\'API Notion et inspection de la base unifiée...</span>';

  try {
    const dbMetadata = await inspectDatabase(rawId, apiKey);
    state.discoveredDbs[rawId] = dbMetadata;
    state.discoveredDbs[formatDatabaseId(rawId)] = dbMetadata;

    state.schema.unifiedDatabase.databaseId = dbMetadata.id;

    // Populate Discriminator Property dropdown
    populateUnifiedTypeDropdown(dbMetadata);

    // Apply recommendations to all 3 media types
    ['movie', 'tv', 'game'].forEach(media => {
      const recommendation = generateSchemaRecommendation(dbMetadata, media);
      applyRecommendation(media, recommendation);
      renderMappingTable(media);
    });

    if (chip) {
      chip.className = 'status-chip success';
      chip.textContent = 'Connectée';
    }
    banner.className = 'discovery-banner success';
    banner.innerHTML = `<span>✅ <strong>Base unifiée connectée :</strong> "${escapeHtml(dbMetadata.title)}" (${dbMetadata.propertiesCount} colonnes réelles détectées).</span>`;

    syncSelectWithInput('unified', rawId);
    markDirty();
    showToast(`Base unifiée "${dbMetadata.title}" inspectée avec succès !`, 'success');
  } catch (err) {
    console.error('Erreur inspection unified database:', err);
    if (chip) {
      chip.className = 'status-chip error';
      chip.textContent = 'Erreur';
    }
    banner.className = 'discovery-banner error';
    banner.innerHTML = `<span>❌ <strong>Erreur :</strong> ${escapeHtml(err.message)}</span>`;
    showToast(`Échec inspection : ${err.message}`, 'error');
  } finally {
    setButtonLoading(btn, false, '🔍 Auto-découvrir les colonnes');
  }
}

function populateUnifiedTypeDropdown(dbMetadata) {
  if (!dom.unifiedTypePropertySelect) return;

  const currentProp = state.schema.unifiedDatabase?.typeProperty;
  const currentPropName = typeof currentProp === 'object' ? currentProp.notionName : currentProp;

  const options = [];
  let foundMatch = false;

  const props = Object.values(dbMetadata.properties || {});
  // Sort properties: status and select first
  props.sort((a, b) => {
    const scoreA = (a.type === 'select' || a.type === 'status') ? 0 : 1;
    const scoreB = (b.type === 'select' || b.type === 'status') ? 0 : 1;
    return scoreA - scoreB;
  });

  for (const prop of props) {
    const isSelected = prop.name === currentPropName;
    if (isSelected) foundMatch = true;
    options.push(`<option value="${escapeHtml(prop.name)}" ${isSelected ? 'selected' : ''}>
      ${escapeHtml(prop.name)} [${prop.type}]
    </option>`);
  }

  if (!foundMatch && currentPropName) {
    options.unshift(`<option value="${escapeHtml(currentPropName)}" selected>${escapeHtml(currentPropName)} [configuré]</option>`);
  }

  dom.unifiedTypePropertySelect.innerHTML = options.join('');
}

// Apply recommendations from schema-discovery
function applyRecommendation(media, recommendation) {
  if (!recommendation || !recommendation.recommendedProperties) return;
  const recProps = recommendation.recommendedProperties;

  const mediaConfig = state.schema.mediaTypes?.[media];
  if (!mediaConfig) return;
  if (!mediaConfig.properties) mediaConfig.properties = {};

  for (const [logicalKey, recDef] of Object.entries(recProps)) {
    if (!mediaConfig.properties[logicalKey]) {
      mediaConfig.properties[logicalKey] = {
        notionName: recDef.notionName,
        type: recDef.type
      };
    } else {
      mediaConfig.properties[logicalKey].notionName = recDef.notionName;
      mediaConfig.properties[logicalKey].type = recDef.type;
    }
  }
}

// Visual Mapping Table Renderer
function renderMappingTable(media) {
  const container = dom.mappingRows[media];
  if (!container) return;

  const mediaConfig = state.schema.mediaTypes?.[media] || {};
  const currentProps = mediaConfig.properties || {};

  // Resolve which database metadata to use
  let activeDbId = '';
  if (state.schema.databaseMode === 'unified') {
    activeDbId = state.schema.unifiedDatabase?.databaseId || dom.unifiedDbIdInput?.value.trim();
  } else {
    activeDbId = mediaConfig.databaseId || dom.dbInputs[media]?.value.trim();
  }

  const dbMetadata = state.discoveredDbs[activeDbId] || state.discoveredDbs[formatDatabaseId(activeDbId)] || null;
  const fields = MEDIA_FIELD_DEFINITIONS[media] || [];

  const html = fields.map(field => {
    const propConfig = currentProps[field.key] || null;
    const mappedNotionName = propConfig?.notionName || '';
    const mappedType = propConfig?.type || field.defaultType;
    const isMapped = !!mappedNotionName;

    // Build Notion Property Dropdown
    const selectOptions = [];
    if (!field.required) {
      selectOptions.push(`<option value="" ${!isMapped ? 'selected' : ''}>(Ne pas mapper / Inactif)</option>`);
    }

    if (dbMetadata && dbMetadata.properties) {
      // Discovered properties available
      let foundInDiscovered = false;
      for (const [propName, propDef] of Object.entries(dbMetadata.properties)) {
        const isSelected = propName === mappedNotionName;
        if (isSelected) foundInDiscovered = true;
        selectOptions.push(`
          <option value="${escapeHtml(propName)}" data-type="${propDef.type}" ${isSelected ? 'selected' : ''}>
            ${escapeHtml(propName)} [${propDef.type}]
          </option>
        `);
      }
      if (mappedNotionName && !foundInDiscovered) {
        selectOptions.unshift(`
          <option value="${escapeHtml(mappedNotionName)}" data-type="${mappedType}" selected>
            ${escapeHtml(mappedNotionName)} [${mappedType}] (Actuel)
          </option>
        `);
      }
    } else {
      // Fallback before inspection: show current mapping and defaults
      if (mappedNotionName) {
        selectOptions.push(`
          <option value="${escapeHtml(mappedNotionName)}" data-type="${mappedType}" selected>
            ${escapeHtml(mappedNotionName)} [${mappedType}]
          </option>
        `);
      }
      // Add typical defaults for quick selection
      if (field.key === 'title' && mappedNotionName !== 'Title') selectOptions.push('<option value="Title" data-type="title">Title [title]</option>');
      if (field.key === 'releaseDate' && mappedNotionName !== 'Release Date') selectOptions.push('<option value="Release Date" data-type="date">Release Date [date]</option>');
      if (field.key === 'rating' && mappedNotionName !== 'Rating') selectOptions.push('<option value="Rating" data-type="number">Rating [number]</option>');
      if (field.key === 'status' && mappedNotionName !== 'Watch Status') selectOptions.push('<option value="Watch Status" data-type="select">Watch Status [select]</option>');
      if (field.key === 'genres' && mappedNotionName !== 'Genres') selectOptions.push('<option value="Genres" data-type="relation">Genres [relation]</option>');
      if (field.key === 'platform' && mappedNotionName !== 'Platforms') selectOptions.push('<option value="Platforms" data-type="relation">Platforms [relation]</option>');
    }

    // Dynamic Options Configurator for Right Column
    let configHtml = '';
    const detectedPropDef = dbMetadata?.properties?.[mappedNotionName];

    if (!isMapped) {
      configHtml = `<span class="type-badge badge-unmapped">⚪ Non exporté</span>`;
    } else if (detectedPropDef?.options && detectedPropDef.options.length > 0) {
      // Dynamic options for select / status
      const defaultVal = propConfig?.defaultValue || '';
      const optionItems = detectedPropDef.options.map(opt => {
        const isOptSelected = opt.name === defaultVal;
        return `<option value="${escapeHtml(opt.name)}" ${isOptSelected ? 'selected' : ''}>
          ${escapeHtml(opt.name)}
        </option>`;
      });

      configHtml = `
        <div style="display: flex; flex-direction: column; gap: 4px;">
          <span style="font-size: 11px; color: var(--text-secondary); font-weight: 600;">Valeur par défaut :</span>
          <select class="form-select default-value-picker" data-media="${media}" data-field="${field.key}" style="padding: 4px 8px; font-size: 12px; min-height: 34px;">
            <option value="">(Aucune)</option>
            ${optionItems.join('')}
          </select>
        </div>
      `;
    } else if (mappedType === 'relation') {
      const lookupName = propConfig?.lookupTable || 'Table relationnelle';
      configHtml = `<span class="type-badge badge-relation" title="Lié via table relationnelle Notion">🔗 Relation (${escapeHtml(lookupName)})</span>`;
    } else if (mappedType === 'multi_select' || mappedType === 'select') {
      configHtml = `<span class="type-badge badge-multi_select" title="Valeurs injectées directement sans table relationnelle">🏷️ Colonne directe</span>`;
    } else {
      configHtml = `<span class="type-badge badge-${mappedType}">${escapeHtml(mappedType)}</span>`;
    }

    return `
      <tr>
        <td>
          <div class="field-info">
            <span class="field-name">
              ${escapeHtml(field.label)}
              ${field.required ? '<span class="field-badge-required">Requis</span>' : ''}
            </span>
            <span class="field-key">${escapeHtml(field.key)}</span>
          </div>
        </td>
        <td>
          <select class="form-select notion-prop-select" data-media="${media}" data-field="${field.key}" style="width: 100%;">
            ${selectOptions.join('')}
          </select>
        </td>
        <td>
          ${configHtml}
        </td>
      </tr>
    `;
  }).join('');

  container.innerHTML = html;

  // Attach change event listeners to dynamically created selects
  container.querySelectorAll('.notion-prop-select').forEach(sel => {
    sel.addEventListener('change', (e) => {
      const mediaType = e.target.dataset.media;
      const fieldKey = e.target.dataset.field;
      const chosenNotionName = e.target.value.trim();
      const selectedOption = e.target.options[e.target.selectedIndex];
      const detectedType = selectedOption?.dataset?.type || 'rich_text';

      handlePropertySelectionChange(mediaType, fieldKey, chosenNotionName, detectedType, dbMetadata);
    });
  });

  container.querySelectorAll('.default-value-picker').forEach(sel => {
    sel.addEventListener('change', (e) => {
      const mediaType = e.target.dataset.media;
      const fieldKey = e.target.dataset.field;
      const defaultVal = e.target.value;

      if (state.schema.mediaTypes?.[mediaType]?.properties?.[fieldKey]) {
        state.schema.mediaTypes[mediaType].properties[fieldKey].defaultValue = defaultVal;
        markDirty();
      }
    });
  });
}

function handlePropertySelectionChange(media, fieldKey, notionName, type, dbMetadata) {
  const mediaConfig = state.schema.mediaTypes?.[media];
  if (!mediaConfig) return;
  if (!mediaConfig.properties) mediaConfig.properties = {};

  if (!notionName) {
    // Unmapped
    delete mediaConfig.properties[fieldKey];
  } else {
    const existing = mediaConfig.properties[fieldKey] || {};
    const propDef = dbMetadata?.properties?.[notionName];

    mediaConfig.properties[fieldKey] = {
      ...existing,
      notionName,
      type: propDef?.type || type || existing.type || 'rich_text'
    };

    // If options are available in Notion and none set, pick first or keep existing
    if (propDef?.options?.length > 0 && !mediaConfig.properties[fieldKey].defaultValue) {
      mediaConfig.properties[fieldKey].defaultValue = propDef.options[0].name;
    }
  }

  markDirty();
  renderMappingTable(media);
}

// Full Render
function renderAll() {
  renderModeSelection();
  switchMediaSubtab(state.activeMediaSubtab);
  ['movie', 'tv', 'game'].forEach(media => {
    renderMappingTable(media);
  });
  if (state.detectedSharedDbs && state.detectedSharedDbs.length > 0) {
    renderAutoDetectSummary(state.detectedSharedDbs);
    populateDatabaseDropdowns(state.detectedSharedDbs);
    ['movie', 'tv', 'game'].forEach(m => syncSelectWithInput(m, dom.dbInputs[m]?.value));
    syncSelectWithInput('unified', dom.unifiedDbIdInput?.value);
  }
  switchTemplateMedia(state.activeTemplateMedia);
  setPreviewMode(state.previewMode || 'tokens');
}

// Dirty state & Save Handlers
function markDirty() {
  state.isDirty = true;
  if (dom.footerStatusText) {
    dom.footerStatusText.innerHTML = '<span style="color: var(--warning);">⚠️ Modifications non enregistrées</span>';
  }
}

async function handleSave() {
  // Sync Notion API key into cultureTrackerConfig
  const apiKey = dom.notionApiKeyInput.value.trim();
  state.config.notionApiKey = apiKey;

  // Sync Database IDs into cultureTrackerConfig (avec sanitisation URL -> UUID)
  if (state.schema.databaseMode === 'unified') {
    const rawUnified = dom.unifiedDbIdInput.value.trim();
    const cleanUnified = rawUnified ? formatDatabaseId(rawUnified) : '';
    state.schema.unifiedDatabase.databaseId = cleanUnified;
    dom.unifiedDbIdInput.value = cleanUnified;
  } else {
    if (dom.dbInputs.movie) {
      const raw = dom.dbInputs.movie.value.trim();
      const id = raw ? formatDatabaseId(raw) : '';
      dom.dbInputs.movie.value = id;
      state.config.moviesDbId = id;
      if (state.schema.mediaTypes?.movie) state.schema.mediaTypes.movie.databaseId = id;
    }
    if (dom.dbInputs.tv) {
      const raw = dom.dbInputs.tv.value.trim();
      const id = raw ? formatDatabaseId(raw) : '';
      dom.dbInputs.tv.value = id;
      state.config.tvShowsDbId = id;
      if (state.schema.mediaTypes?.tv) state.schema.mediaTypes.tv.databaseId = id;
    }
    if (dom.dbInputs.game) {
      const raw = dom.dbInputs.game.value.trim();
      const id = raw ? formatDatabaseId(raw) : '';
      dom.dbInputs.game.value = id;
      state.config.gamesDbId = id;
      if (state.schema.mediaTypes?.game) state.schema.mediaTypes.game.databaseId = id;
    }
  }

  // Persist cultureTrackerConfig
  const okConfig = await saveConfig(state.config);

  // Persist cultureTrackerSchema & cached detected databases
  let okSchema = false;
  try {
    await browserAPI.storage.local.set({
      cultureTrackerSchema: state.schema,
      cultureTrackerDetectedDbs: state.detectedSharedDbs || []
    });
    okSchema = true;
  } catch (err) {
    console.error('Erreur sauvegarde cultureTrackerSchema:', err);
  }

  if (okConfig && okSchema) {
    state.isDirty = false;
    if (dom.footerStatusText) {
      dom.footerStatusText.innerHTML = '<span class="save-status-indicator saved">✅ Configuration enregistrée</span>';
    }
    showToast('Toutes les modifications ont été enregistrées avec succès !', 'success');
  } else {
    showToast('Erreur lors de la sauvegarde de la configuration.', 'error');
  }
}

async function handleCancel() {
  if (confirm('Voulez-vous annuler toutes les modifications non enregistrées ?')) {
    await loadState();
    renderAll();
    state.isDirty = false;
    if (dom.footerStatusText) {
      dom.footerStatusText.innerHTML = '<span>Prêt</span>';
    }
    showToast('Modifications annulées.', 'info');
  }
}

// Tab 3: Diagnostics & Live Notion Validation
async function handleRunDiagnostics() {
  if (!dom.diagnosticResultsBox) return;

  const btn = dom.btnRunDiagnostic || dom.btnRunDiagnostics;
  const originalBtnHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner" style="width: 14px; height: 14px; border-width: 2px; display: inline-block; vertical-align: middle; margin-right: 6px;"></span> Test en cours...`;
  }

  dom.diagnosticResultsBox.innerHTML = `
    <div style="display: flex; align-items: center; gap: 12px; padding: 12px 0;">
      <div class="spinner" style="width: 20px; height: 20px; border-width: 3px;"></div>
      <div>
        <div style="font-weight: 600; font-size: 14px;">Interrogation des bases Notion en direct...</div>
        <div style="font-size: 12px; color: var(--text-secondary); margin-top: 2px;">
          Contrôle des permissions, de l'accessibilité des bases et de la concordance des colonnes configurées.
        </div>
      </div>
    </div>
  `;

  try {
    const apiKey = dom.notionApiKeyInput?.value?.trim() || state.config?.notionApiKey || '';
    if (!apiKey) {
      dom.diagnosticResultsBox.innerHTML = `
        <div class="diag-overall-banner status-error">
          <div class="diag-banner-header">
            <span class="diag-banner-icon">🔴</span>
            <div>
              <div class="diag-banner-title">Clé API Notion Manquante</div>
              <div class="diag-banner-desc">Renseignez votre token d'intégration Notion dans le champ en haut de page pour lancer le test.</div>
            </div>
          </div>
        </div>
      `;
      if (btn) {
        btn.disabled = false;
        btn.innerHTML = originalBtnHtml;
      }
      return;
    }

    const report = await runDryRunDiagnostic(state.schema, apiKey, {
      fallbackConfig: state.config || {},
      inspectFn: (id, key) => inspectDatabase(id, key)
    });

    renderDiagnosticReport(report);
    showToast(
      'Diagnostic Notion terminé.',
      report.overallStatus === 'error' ? 'error' : (report.overallStatus === 'warning' ? 'warning' : 'success')
    );
  } catch (err) {
    dom.diagnosticResultsBox.innerHTML = `
      <div class="diag-overall-banner status-error">
        <div class="diag-banner-header">
          <span class="diag-banner-icon">🔴</span>
          <div>
            <div class="diag-banner-title">Erreur lors de l'exécution du diagnostic</div>
            <div class="diag-banner-desc">${escapeHtml(err.message || String(err))}</div>
          </div>
        </div>
      </div>
    `;
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalBtnHtml;
    }
  }
}

function renderDiagnosticReport(report) {
  if (!dom.diagnosticResultsBox) return;

  const isOk = report.overallStatus === 'ok';
  const isWarn = report.overallStatus === 'warning';

  const statusClass = isOk ? 'status-ok' : (isWarn ? 'status-warning' : 'status-error');
  const statusIcon = isOk ? '🟢' : (isWarn ? '🟠' : '🔴');
  const statusTitle = isOk
    ? 'Configuration Notion 100% Conforme'
    : (isWarn ? 'Configuration Fonctionnelle avec Avertissements' : 'Erreurs de Configuration Détectées');
  const statusDesc = isOk
    ? 'Toutes les bases configurées sont accessibles et leurs colonnes correspondent parfaitement au schéma.'
    : (isWarn
      ? 'Certaines colonnes ont des types compatibles avec adaptation (ex: select vs status), mais aucune erreur bloquante n\'empêche l\'import.'
      : 'Certaines colonnes sont introuvables ou des bases sont inaccessibles. Corrigez les erreurs signalées en rouge avant d\'importer.');

  // Summary Badges
  const badgesHtml = `
    <div class="diag-badges-row">
      <span class="diag-badge diag-badge-ok">✓ ${report.summary.valid} valide(s)</span>
      <span class="diag-badge diag-badge-warning">⚠️ ${report.summary.warnings} attention</span>
      <span class="diag-badge diag-badge-error">✕ ${report.summary.errors} erreur(s)</span>
      <span class="diag-badge diag-badge-skipped">⚪ ${report.summary.skipped} non mappé(s)</span>
    </div>
  `;

  // Per Database Tables
  let dbCardsHtml = '';
  report.databases.forEach(db => {
    const isDbErr = db.status === 'error' || Boolean(db.error);
    const isDbWarn = db.status === 'warning';
    const dbBadgeClass = isDbErr ? 'diag-badge-error' : (isDbWarn ? 'diag-badge-warning' : 'diag-badge-ok');
    const dbBadgeText = isDbErr ? '✕ Inaccessible / Erreur' : (isDbWarn ? '⚠️ Avertissements' : '✓ Prête');

    let bodyContent = '';
    if (db.error) {
      bodyContent = `
        <div class="diag-db-error-alert">
          <strong>Échec de connexion :</strong> ${escapeHtml(db.error)}
        </div>
      `;
    } else {
      const rowsHtml = db.properties.map(p => {
        let badgeHtml;
        if (p.status === 'ok') {
          badgeHtml = `<span class="diag-status-pill pill-ok">✓ Valide</span>`;
        } else if (p.status === 'warning') {
          badgeHtml = `<span class="diag-status-pill pill-warning">⚠️ Attention</span>`;
        } else if (p.status === 'error') {
          badgeHtml = `<span class="diag-status-pill pill-error">✕ Erreur</span>`;
        } else {
          badgeHtml = `<span class="diag-status-pill pill-skipped">⚪ Ignoré</span>`;
        }

        const typeDisplay = p.expectedType
          ? `<span class="diag-type-tag">${escapeHtml(p.expectedType)}</span>${p.actualType && p.actualType !== p.expectedType ? ` &rarr; <span class="diag-type-tag actual">${escapeHtml(p.actualType)}</span>` : ''}`
          : '<span style="color: var(--text-muted);">-</span>';

        return `
          <tr>
            <td><strong>${escapeHtml(p.label || p.key)}</strong></td>
            <td><code>${escapeHtml(p.notionName)}</code></td>
            <td>${typeDisplay}</td>
            <td>${badgeHtml}</td>
            <td class="diag-msg-cell">${escapeHtml(p.message || '')}</td>
          </tr>
        `;
      }).join('');

      bodyContent = `
        <div class="table-responsive">
          <table class="diagnostic-table">
            <thead>
              <tr>
                <th style="width: 24%;">Champ Culture Tracker</th>
                <th style="width: 24%;">Colonne Notion</th>
                <th style="width: 18%;">Type (Attendu / Réel)</th>
                <th style="width: 14%;">Statut</th>
                <th style="width: 20%;">Diagnostic</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>
        </div>
      `;
    }

    dbCardsHtml += `
      <div class="diagnostic-db-card">
        <div class="diag-db-header">
          <div class="diag-db-info">
            <span class="diag-db-title">${escapeHtml(db.name)}</span>
            ${db.databaseTitle ? `<span class="diag-db-subtitle">"${escapeHtml(db.databaseTitle)}"</span>` : ''}
            ${db.databaseId ? `<code class="diag-db-id">${escapeHtml(db.databaseId)}</code>` : ''}
          </div>
          <span class="diag-badge ${dbBadgeClass}">${dbBadgeText}</span>
        </div>
        ${bodyContent}
      </div>
    `;
  });

  dom.diagnosticResultsBox.innerHTML = `
    <div class="diagnostic-report-container">
      <div class="diag-overall-banner ${statusClass}">
        <div class="diag-banner-header">
          <span class="diag-banner-icon">${statusIcon}</span>
          <div>
            <div class="diag-banner-title">${statusTitle}</div>
            <div class="diag-banner-desc">${statusDesc}</div>
          </div>
        </div>
        ${badgesHtml}
      </div>
      <div class="diag-db-list">
        ${dbCardsHtml}
      </div>
    </div>
  `;
}

// ==========================================
// Milestone 4: Export, Import & Factory Reset
// ==========================================

export function handleExportSchema() {
  const exportPayload = {
    version: state.schema?.version || '1.0.0',
    description: state.schema?.description || "Configuration déclarative du schéma Notion pour Culture Tracker.",
    databaseMode: state.schema?.databaseMode || 'distinct',
    unifiedDatabase: state.schema?.unifiedDatabase || {
      databaseId: '',
      typeProperty: 'Type',
      typeValues: { movie: 'Film', tv: 'Série TV', game: 'Jeu Vidéo' }
    },
    mediaTypes: JSON.parse(JSON.stringify(state.schema?.mediaTypes || {})),
    customTemplates: state.schema?.customTemplates || {}
  };

  // Ensure each mediaType preserves properties, template, templateBlocks and usePageTemplate
  ['movie', 'tv', 'game'].forEach(media => {
    if (exportPayload.mediaTypes[media]) {
      const m = exportPayload.mediaTypes[media];
      if (!m.templateBlocks && state.schema?.mediaTypes?.[media]?.templateBlocks) {
        m.templateBlocks = JSON.parse(JSON.stringify(state.schema.mediaTypes[media].templateBlocks));
      }
      if (m.usePageTemplate === undefined) {
        m.usePageTemplate = state.schema?.mediaTypes?.[media]?.usePageTemplate !== false;
      }
    }
  });

  const jsonStr = JSON.stringify(exportPayload, null, 2);
  const blob = new Blob([jsonStr], { type: 'application/json' });
  const blobUrl = URL.createObjectURL(blob);

  const downloadAnchor = document.createElement('a');
  downloadAnchor.href = blobUrl;
  downloadAnchor.download = 'culture-tracker-schema.json';
  document.body.appendChild(downloadAnchor);
  downloadAnchor.click();
  downloadAnchor.remove();

  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);

  showToast('Schéma exporté avec succès sous "culture-tracker-schema.json" !', 'success');
  return exportPayload;
}

export const handleExportJson = handleExportSchema;

export async function handleImportSchema(file) {
  if (!file) return;

  const reader = new FileReader();
  reader.onload = async (event) => {
    try {
      const fileContent = event.target?.result;
      let parsed;
      try {
        parsed = JSON.parse(fileContent);
      } catch (parseErr) {
        const errMsg = `Fichier JSON invalide : ${parseErr.message}`;
        alert(errMsg);
        showToast(errMsg, 'error');
        return;
      }

      const validation = validateSchema(parsed);
      if (!validation.valid) {
        const errorBullets = (validation.errors || []).map(err => `• ${err}`).join('\n');
        const alertMsg = `Impossible d'importer le schéma : erreurs de validation détectées :\n\n${errorBullets}\n\nLe schéma actif reste inchangé.`;
        alert(alertMsg);
        showToast(`Schéma invalide (${validation.errors?.length || 0} erreur(s)).`, 'error');
        return;
      }

      // Valid schema - strip dangerous prototype-pollution keys before applying
      const stripDangerousKeys = (value) => {
        if (Array.isArray(value)) return value.map(stripDangerousKeys);
        if (!value || typeof value !== 'object') return value;
        const clean = {};
        for (const [k, v] of Object.entries(value)) {
          if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
          clean[k] = stripDangerousKeys(v);
        }
        return clean;
      };
      const safeParsed = stripDangerousKeys(parsed);

      state.schema = {
        version: safeParsed.version || '1.0.0',
        description: safeParsed.description || state.schema?.description || '',
        databaseMode: safeParsed.databaseMode || 'distinct',
        unifiedDatabase: safeParsed.unifiedDatabase || state.schema?.unifiedDatabase || {},
        mediaTypes: safeParsed.mediaTypes,
        customTemplates: safeParsed.customTemplates || state.schema?.customTemplates || {}
      };

      // Ensure templateBlocks exist on all media types
      ['movie', 'tv', 'game'].forEach(media => {
        if (state.schema.mediaTypes?.[media]) {
          const m = state.schema.mediaTypes[media];
          if (!m.templateBlocks || !Array.isArray(m.templateBlocks)) {
            const presetKey = m.template || `${media}-default`;
            m.templateBlocks = JSON.parse(JSON.stringify(DECLARATIVE_PRESETS[presetKey] || DECLARATIVE_PRESETS[`${media}-default`] || []));
          }
          if (m.usePageTemplate === undefined) {
            m.usePageTemplate = true;
          }
        }
      });

      // Persist into browserAPI.storage.local under cultureTrackerSchema
      try {
        await browserAPI.storage.local.set({ cultureTrackerSchema: state.schema });
      } catch (storageErr) {
        console.error('Erreur sauvegarde storage.local lors de l\'import:', storageErr);
      }

      // Update database input fields in UI
      if (dom.unifiedDbIdInput) {
        dom.unifiedDbIdInput.value = state.schema.unifiedDatabase?.databaseId || '';
      }
      if (dom.dbInputs?.movie) {
        dom.dbInputs.movie.value = state.schema.mediaTypes?.movie?.databaseId || '';
      }
      if (dom.dbInputs?.tv) {
        dom.dbInputs.tv.value = state.schema.mediaTypes?.tv?.databaseId || '';
      }
      if (dom.dbInputs?.game) {
        dom.dbInputs.game.value = state.schema.mediaTypes?.game?.databaseId || '';
      }

      // Refresh all UI tabs: Tab 1 mapping dropdowns, Tab 2 templates, Tab 3 diagnostics
      renderAll();
      state.isDirty = false;
      if (dom.footerStatusText) {
        dom.footerStatusText.innerHTML = '<span class="save-status-indicator saved">✅ Schéma importé</span>';
      }

      // Reset diagnostic banner to invite re-test
      if (dom.diagnosticResultsBox) {
        dom.diagnosticResultsBox.innerHTML = `
          <div style="font-weight: 600; margin-bottom: 6px;">État du système :</div>
          <p style="font-size: 13px; color: var(--text-secondary); margin: 0;">
            Nouveau schéma importé avec succès. Cliquez sur "Tester la configuration" pour valider la connexion Notion.
          </p>
        `;
      }

      showToast('Schéma JSON importé, validé et appliqué avec succès !', 'success');
    } catch (err) {
      console.error('Erreur import schéma:', err);
      alert(`Erreur inattendue lors de l'importation : ${err.message}`);
      showToast(`Erreur import : ${err.message}`, 'error');
    } finally {
      if (dom.inputImportSchema) dom.inputImportSchema.value = '';
      if (dom.importJsonFileInput) dom.importJsonFileInput.value = '';
    }
  };

  reader.onerror = () => {
    const errMsg = 'Erreur lors de la lecture du fichier.';
    alert(errMsg);
    showToast(errMsg, 'error');
  };

  reader.readAsText(file);
}

export const handleImportJson = (e) => {
  const file = e.target.files?.[0];
  if (file) handleImportSchema(file);
};

export async function handleResetFactorySchema() {
  const confirmed = confirm(
    'Attention : Voulez-vous réinitialiser le schéma vers les valeurs par défaut d\'usine ?\n\nToutes les correspondances de colonnes personnalisées seront perdues.'
  );
  if (!confirmed) return;

  // Revert state.schema to a clean deep copy of DEFAULT_SCHEMA
  state.schema = JSON.parse(JSON.stringify(DEFAULT_SCHEMA));

  // Ensure templateBlocks exist on all media types
  ['movie', 'tv', 'game'].forEach(media => {
    if (state.schema.mediaTypes?.[media]) {
      const m = state.schema.mediaTypes[media];
      if (!m.templateBlocks || !Array.isArray(m.templateBlocks)) {
        const presetKey = m.template || `${media}-default`;
        m.templateBlocks = JSON.parse(JSON.stringify(DECLARATIVE_PRESETS[presetKey] || DECLARATIVE_PRESETS[`${media}-default`] || []));
      }
      m.usePageTemplate = true;
    }
  });

  // Persist to browserAPI.storage.local under cultureTrackerSchema
  try {
    await browserAPI.storage.local.set({ cultureTrackerSchema: state.schema });
  } catch (err) {
    console.warn('Erreur sauvegarde réinitialisation usine:', err);
  }

  // Update database inputs in UI
  if (dom.unifiedDbIdInput) {
    dom.unifiedDbIdInput.value = state.schema.unifiedDatabase?.databaseId || '';
  }
  if (dom.dbInputs?.movie) {
    dom.dbInputs.movie.value = state.schema.mediaTypes?.movie?.databaseId || state.config?.moviesDbId || '';
  }
  if (dom.dbInputs?.tv) {
    dom.dbInputs.tv.value = state.schema.mediaTypes?.tv?.databaseId || state.config?.tvShowsDbId || '';
  }
  if (dom.dbInputs?.game) {
    dom.dbInputs.game.value = state.schema.mediaTypes?.game?.databaseId || state.config?.gamesDbId || '';
  }

  // Re-renders all UI tabs (Tab 1, Tab 2, Tab 3)
  renderAll();
  state.isDirty = false;
  if (dom.footerStatusText) {
    dom.footerStatusText.innerHTML = '<span class="save-status-indicator saved">✅ Paramètres d\'usine restaurés</span>';
  }

  if (dom.diagnosticResultsBox) {
    dom.diagnosticResultsBox.innerHTML = `
      <div style="font-weight: 600; margin-bottom: 6px;">État du système :</div>
      <p style="font-size: 13px; color: var(--text-secondary); margin: 0;">
        Schéma réinitialisé aux valeurs d'usine. Cliquez sur "Tester la configuration" pour vérifier la conformité Notion.
      </p>
    `;
  }

  showToast('Schéma réinitialisé avec succès aux paramètres d\'usine !', 'info');
}

export const handleResetDefault = handleResetFactorySchema;

// Utilities
function setButtonLoading(btn, isLoading, text) {
  if (!btn) return;
  btn.disabled = isLoading;
  btn.textContent = text;
}

function showToast(message, type = 'info') {
  if (!dom.toastContainer) return;
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.textContent = message;
  dom.toastContainer.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, 4000);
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

// ==========================================
// Milestone 2: Template Builder & Live Preview Logic
// ==========================================

const SAMPLE_PREVIEW_DATA = {
  movie: {
    title: 'Inception',
    overview: 'Dom Cobb est un voleur expérimenté, le meilleur qui soit dans l\'art périlleux de l\'extraction : voler les secrets les plus précieux enfouis au plus profond du subconscient pendant qu\'une personne rêve.',
    summary: 'Dom Cobb est un voleur expérimenté, le meilleur qui soit dans l\'art périlleux de l\'extraction : voler les secrets les plus précieux enfouis au plus profond du subconscient pendant qu\'une personne rêve.',
    releaseDate: '2010-07-16',
    year: '2010',
    rating: '8.8',
    score: '8.8',
    genres: 'Science-Fiction, Action, Thriller',
    cast: 'Leonardo DiCaprio, Joseph Gordon-Levitt, Elliot Page, Tom Hardy',
    casts: 'Leonardo DiCaprio, Joseph Gordon-Levitt, Elliot Page, Tom Hardy',
    posterUrl: 'https://image.tmdb.org/t/p/w500/9gk7adHYeDvHkCSEqAvQNLV5Uge.jpg',
    backdropUrl: 'https://image.tmdb.org/t/p/w1280/s3TBrRGB1iav7gFOCNx3H31MoES.jpg',
    platform: 'Netflix',
    status: '🟢 Vu',
    notes: 'Chef-d\'œuvre absolu de Christopher Nolan avec une bande-son magistrale de Hans Zimmer.'
  },
  tv: {
    title: 'Breaking Bad',
    overview: 'Walter White, un professeur de chimie de lycée surqualifié et sous-payé, apprend qu\'il est atteint d\'un cancer du poumon en phase terminale. Pour subvenir aux besoins de sa famille, il s\'associe avec son ancien élève Jesse Pinkman pour fabriquer et vendre de la méthamphétamine.',
    summary: 'Walter White, un professeur de chimie de lycée surqualifié et sous-payé, apprend qu\'il est atteint d\'un cancer du poumon en phase terminale. Pour subvenir aux besoins de sa famille, il s\'associe avec son ancien élève Jesse Pinkman pour fabriquer et vendre de la méthamphétamine.',
    releaseDate: '2008-01-20',
    year: '2008',
    rating: '9.5',
    score: '9.5',
    genres: 'Drame, Crime, Thriller',
    cast: 'Bryan Cranston, Aaron Paul, Anna Gunn, Dean Norris',
    casts: 'Bryan Cranston, Aaron Paul, Anna Gunn, Dean Norris',
    posterUrl: 'https://image.tmdb.org/t/p/w500/ggFHVNu6YYI5L9pCfOacjizRGt.jpg',
    backdropUrl: 'https://image.tmdb.org/t/p/w1280/tsRy63Mu5cu8etL1X7ZLyf7UP1M.jpg',
    platform: 'Netflix',
    status: '🟢 Terminé',
    totalEp: '62',
    notes: 'Une des plus grandes séries télévisées de tous les temps.'
  },
  game: {
    title: 'The Witcher 3: Wild Hunt',
    overview: 'Geralt de Riv, un chasseur de monstres mutant, recherche sa fille adoptive Ciri à travers un vaste monde ouvert ravagé par la guerre et traqué par la redoutable Chasse Sauvage.',
    summary: 'Geralt de Riv, un chasseur de monstres mutant, recherche sa fille adoptive Ciri à travers un vaste monde ouvert ravagé par la guerre et traqué par la redoutable Chasse Sauvage.',
    releaseDate: '2015-05-19',
    year: '2015',
    rating: '9.8',
    score: '9.8',
    genres: 'Action-RPG, Monde Ouvert, Dark Fantasy',
    cast: 'CD Projekt RED, Doug Cockle, Denise Gough',
    casts: 'CD Projekt RED, Doug Cockle, Denise Gough',
    posterUrl: 'https://images.igdb.com/igdb/image/upload/t_cover_big/co1r7f.png',
    backdropUrl: 'https://images.igdb.com/igdb/image/upload/t_1080p/sc6qq9.jpg',
    platform: 'PC / PS5',
    status: '🟢 Terminé',
    notes: 'Révolution du genre open-world RPG avec une écriture exceptionnelle.'
  }
};

/**
 * Bascule entre le mode Édition WYSIWYG et l'Aperçu Données Réelles
 */
function setPreviewMode(mode) {
  state.previewMode = mode;

  if (dom.btnPreviewTokens) {
    dom.btnPreviewTokens.classList.toggle('active', mode === 'tokens');
  }
  if (dom.btnPreviewData) {
    dom.btnPreviewData.classList.toggle('active', mode === 'data');
  }

  if (dom.tabTemplates) {
    dom.tabTemplates.classList.toggle('mode-edit', mode === 'tokens');
    dom.tabTemplates.classList.toggle('mode-preview', mode === 'data');
  }

  if (dom.notionEditorSurface) {
    dom.notionEditorSurface.style.display = mode === 'tokens' ? 'block' : 'none';
  }
  if (dom.notionPreviewSurface) {
    dom.notionPreviewSurface.style.display = mode === 'data' ? 'block' : 'none';
  }

  renderLivePreview();
}

/**
 * Ouvre le Notion Slash Menu Popover
 * @param {number} targetIndex - Position d'insertion (-1 pour la fin)
 * @param {number} [replaceIndex=-1] - Index d'un paragraphe vide à remplacer directement
 */
function openSlashMenu(targetIndex = -1, replaceIndex = -1) {
  state.slashMenuTargetIndex = targetIndex;
  state.slashMenuReplaceIndex = replaceIndex;
  if (dom.notionSlashMenuOverlay) {
    dom.notionSlashMenuOverlay.classList.remove('hidden');
    const firstItem = dom.notionSlashMenu?.querySelector('.slash-menu-item');
    if (firstItem) {
      firstItem.focus();
    }
  }
}

/**
 * Ferme le Notion Slash Menu Popover
 */
function closeSlashMenu() {
  state.slashMenuTargetIndex = -1;
  state.slashMenuReplaceIndex = -1;
  if (dom.notionSlashMenuOverlay) {
    dom.notionSlashMenuOverlay.classList.add('hidden');
  }
  if (state.lastFocusedInput && document.contains(state.lastFocusedInput)) {
    try {
      state.lastFocusedInput.focus();
    } catch (_) {}
  }
}

function switchTemplateMedia(media) {
  state.activeTemplateMedia = media;

  if (dom.tplSubtabBtns) {
    Object.entries(dom.tplSubtabBtns).forEach(([m, btn]) => {
      if (btn) {
        const isActive = m === media;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      }
    });
  }

  const mediaLabels = { movie: 'Films', tv: 'Séries TV', game: 'Jeux Vidéo' };
  const mediaEmojis = { movie: '🎬', tv: '📺', game: '🎮' };

  if (dom.previewMediaBadge) {
    dom.previewMediaBadge.textContent = mediaLabels[media] || media;
  }

  if (dom.notionPageIconBadge) {
    dom.notionPageIconBadge.textContent = mediaEmojis[media] || '📄';
  }

  if (dom.notionPageHeading) {
    dom.notionPageHeading.textContent = `Modèle de Page : ${mediaLabels[media] || media}`;
  }

  if (dom.notionPageCover) {
    const backdrop = SAMPLE_PREVIEW_DATA[media]?.backdropUrl;
    if (backdrop) {
      dom.notionPageCover.style.backgroundImage = `url('${backdrop}')`;
    } else {
      dom.notionPageCover.style.backgroundImage = '';
    }
  }

  const mediaCfg = state.schema.mediaTypes?.[media] || {};
  if (dom.tplMasterToggle) {
    dom.tplMasterToggle.checked = mediaCfg.usePageTemplate !== false;
  }

  if (dom.templatePresetSelector) {
    dom.templatePresetSelector.value = mediaCfg.template || (mediaCfg.templateBlocks ? 'custom' : `${media}-default`);
  }

  renderTemplateBlocksList();
  renderLivePreview();
}

function handlePresetSelection(presetKey) {
  const media = state.activeTemplateMedia;
  const mediaCfg = state.schema.mediaTypes?.[media];
  if (!mediaCfg) return;

  if (presetKey === 'custom') {
    mediaCfg.template = 'custom';
    markDirty();
    return;
  }

  const preset = DECLARATIVE_PRESETS[presetKey];
  if (preset) {
    mediaCfg.templateBlocks = JSON.parse(JSON.stringify(preset));
    mediaCfg.template = presetKey;
    if (dom.templatePresetSelector) {
      dom.templatePresetSelector.value = presetKey;
    }
    markDirty();
    renderTemplateBlocksList();
    renderLivePreview();
  }
}

function addBlockFromPalette(blockType, insertIndex = null) {
  const media = state.activeTemplateMedia;
  const mediaCfg = state.schema.mediaTypes?.[media];
  if (!mediaCfg) return;

  if (!Array.isArray(mediaCfg.templateBlocks)) {
    mediaCfg.templateBlocks = [];
  }

  const replaceIdx = state.slashMenuReplaceIndex;
  const targetIdx = (insertIndex !== null && insertIndex !== undefined)
    ? insertIndex
    : (state.slashMenuTargetIndex >= 0 ? state.slashMenuTargetIndex : -1);
  state.slashMenuTargetIndex = -1;
  state.slashMenuReplaceIndex = -1;

  const newId = `blk_${Date.now().toString(36)}_${Math.random().toString(36).substr(2, 4)}`;
  let newBlock = null;

  switch (blockType) {
    case 'heading_1':
      newBlock = { id: newId, type: 'heading_1', content: '', color: 'default', bold: false };
      break;
    case 'heading_2':
      newBlock = { id: newId, type: 'heading_2', content: '', color: 'default', bold: false };
      break;
    case 'heading_3':
      newBlock = { id: newId, type: 'heading_3', content: '', color: 'default', bold: false };
      break;
    case 'paragraph':
      newBlock = { id: newId, type: 'paragraph', content: '', color: 'default' };
      break;
    case 'callout':
      newBlock = { id: newId, type: 'callout', content: '', emoji: '📌', color: 'default' };
      break;
    case 'column_list':
    case 'columns':
      newBlock = {
        id: newId,
        type: 'column_list',
        columns: [
          { children: [{ id: `${newId}_c1`, type: 'paragraph', content: '' }] },
          { children: [{ id: `${newId}_c2`, type: 'paragraph', content: '' }] }
        ]
      };
      break;
    case 'toggle':
      newBlock = { id: newId, type: 'toggle', title: 'Titre déroulant', color: 'default', children: [{ id: `${newId}_t1`, type: 'bullet', content: '' }] };
      break;
    case 'image':
      newBlock = { id: newId, type: 'image', url: '{{posterUrl}}' };
      break;
    case 'divider':
      newBlock = { id: newId, type: 'divider' };
      break;
    default:
      newBlock = { id: newId, type: 'paragraph', content: '', color: 'default' };
  }

  if (replaceIdx >= 0 && replaceIdx < mediaCfg.templateBlocks.length) {
    mediaCfg.templateBlocks.splice(replaceIdx, 1, newBlock);
  } else if (targetIdx >= 0 && targetIdx <= mediaCfg.templateBlocks.length) {
    mediaCfg.templateBlocks.splice(targetIdx, 0, newBlock);
  } else {
    mediaCfg.templateBlocks.push(newBlock);
  }

  mediaCfg.template = 'custom';
  if (dom.templatePresetSelector) {
    dom.templatePresetSelector.value = 'custom';
  }

  markDirty();
  renderTemplateBlocksList();
  renderLivePreview();
  showToast(`Bloc "${blockType}" ajouté !`, 'info');
}

function insertVariableToken(token) {
  let target = state.lastFocusedInput;
  if (!target || !document.contains(target)) {
    target = dom.templateBlocksContainer?.querySelector('input[type="text"], textarea');
  }

  if (target) {
    target.focus();
    const start = target.selectionStart ?? target.value.length;
    const end = target.selectionEnd ?? target.value.length;
    const text = target.value;
    target.value = text.substring(0, start) + token + text.substring(end);
    const newPos = start + token.length;
    target.setSelectionRange(newPos, newPos);
    target.dispatchEvent(new Event('input', { bubbles: true }));
    showToast(`Variable ${token} insérée !`, 'info');
  } else {
    showToast(`Cliquez d'abord dans un champ de bloc pour y insérer ${token}.`, 'warning');
  }
}

function handleBlockFieldInput(e) {
  const target = e.target;
  const action = target.dataset.action;
  const media = state.activeTemplateMedia;
  const mediaCfg = state.schema.mediaTypes?.[media];
  if (!mediaCfg || !mediaCfg.templateBlocks) return;

  if (action === 'edit-block') {
    const index = parseInt(target.dataset.index, 10);
    const field = target.dataset.field;
    const block = mediaCfg.templateBlocks[index];
    if (block) {
      if (field === 'bold') {
        block.bold = target.checked;
      } else if (field === 'level') {
        block.level = parseInt(target.value, 10);
        block.type = `heading_${block.level}`;
        mediaCfg.template = 'custom';
        if (dom.templatePresetSelector) dom.templatePresetSelector.value = 'custom';
        markDirty();
        renderTemplateBlocksList();
        renderLivePreview();
        return;
      } else {
        block[field] = target.value;
        // Mise à jour ciblée du résumé de toggle et de la miniature image sans perdre le focus
        if (block.type === 'toggle' && field === 'title') {
          const summaryLabel = target.closest('details.notion-block-toggle')?.querySelector('summary > span:last-child');
          if (summaryLabel) {
            summaryLabel.textContent = target.value || 'Titre déroulant';
          }
        }
        if (block.type === 'image' && field === 'url') {
          const card = target.closest('.block-fields');
          if (card) {
            let thumb = card.querySelector('img.editor-img-thumb');
            const isHttp = /^https?:\/\//i.test(target.value.trim());
            if (isHttp) {
              if (!thumb) {
                thumb = document.createElement('img');
                thumb.className = 'editor-img-thumb';
                thumb.alt = 'thumbnail';
                thumb.style.cssText = 'height: 30px; border-radius: 4px; border: 1px solid var(--notion-border, #2f2f2f); margin-left: auto;';
                card.querySelector('.image-quick-actions')?.appendChild(thumb);
              }
              thumb.src = target.value.trim();
            } else if (thumb) {
              thumb.remove();
            }
          }
        }
      }
      mediaCfg.template = 'custom';
      if (dom.templatePresetSelector) dom.templatePresetSelector.value = 'custom';
      markDirty();
      renderLivePreview();
    }
  } else if (action === 'edit-col-sub') {
    const parentIndex = parseInt(target.dataset.parentIndex, 10);
    const colIndex = parseInt(target.dataset.colIndex, 10);
    const subIndex = parseInt(target.dataset.subIndex, 10);
    const field = target.dataset.field;
    const block = mediaCfg.templateBlocks[parentIndex];
    const subBlock = block?.columns?.[colIndex]?.children?.[subIndex];
    if (subBlock) {
      if (field === 'bold') {
        subBlock.bold = target.checked;
      } else {
        subBlock[field] = target.value;
      }
      mediaCfg.template = 'custom';
      if (dom.templatePresetSelector) dom.templatePresetSelector.value = 'custom';
      markDirty();
      renderLivePreview();
    }
  } else if (action === 'edit-toggle-child') {
    const parentIndex = parseInt(target.dataset.parentIndex, 10);
    const childIndex = parseInt(target.dataset.childIndex, 10);
    const field = target.dataset.field;
    const block = mediaCfg.templateBlocks[parentIndex];
    const child = block?.children?.[childIndex];
    if (child) {
      child[field] = target.value;
      mediaCfg.template = 'custom';
      if (dom.templatePresetSelector) dom.templatePresetSelector.value = 'custom';
      markDirty();
      renderLivePreview();
    }
  }
}

function handleBlockActionClick(e) {
  const target = e.target.closest('[data-action]');
  if (!target) return;

  const action = target.dataset.action;
  const media = state.activeTemplateMedia;
  const mediaCfg = state.schema.mediaTypes?.[media];
  if (!mediaCfg || !mediaCfg.templateBlocks) return;
  const blocks = mediaCfg.templateBlocks;

  if (action === 'open-slash-at') {
    const index = parseInt(target.dataset.index, 10);
    openSlashMenu(index + 1);
  } else if (action === 'move-up') {
    const index = parseInt(target.dataset.index, 10);
    if (index > 0) {
      const temp = blocks[index];
      blocks[index] = blocks[index - 1];
      blocks[index - 1] = temp;
      mediaCfg.template = 'custom';
      if (dom.templatePresetSelector) dom.templatePresetSelector.value = 'custom';
      markDirty();
      renderTemplateBlocksList();
      renderLivePreview();
    }
  } else if (action === 'move-down') {
    const index = parseInt(target.dataset.index, 10);
    if (index < blocks.length - 1) {
      const temp = blocks[index];
      blocks[index] = blocks[index + 1];
      blocks[index + 1] = temp;
      mediaCfg.template = 'custom';
      if (dom.templatePresetSelector) dom.templatePresetSelector.value = 'custom';
      markDirty();
      renderTemplateBlocksList();
      renderLivePreview();
    }
  } else if (action === 'delete-block') {
    const index = parseInt(target.dataset.index, 10);
    blocks.splice(index, 1);
    mediaCfg.template = 'custom';
    if (dom.templatePresetSelector) dom.templatePresetSelector.value = 'custom';
    markDirty();
    renderTemplateBlocksList();
    renderLivePreview();
    showToast('Bloc supprimé.', 'info');
  } else if (action === 'set-image-url') {
    const index = parseInt(target.dataset.index, 10);
    const val = target.dataset.val;
    if (blocks[index]) {
      blocks[index].url = val;
      mediaCfg.template = 'custom';
      if (dom.templatePresetSelector) dom.templatePresetSelector.value = 'custom';
      markDirty();
      renderTemplateBlocksList();
      renderLivePreview();
    }
  } else if (action === 'add-col-child') {
    const parentIndex = parseInt(target.dataset.parentIndex, 10);
    const colIndex = parseInt(target.dataset.colIndex, 10);
    const type = target.dataset.type || 'paragraph';
    const parentBlock = blocks[parentIndex];
    if (parentBlock && parentBlock.columns?.[colIndex]) {
      const newChildId = `sub_${Date.now().toString(36)}_${Math.random().toString(36).substr(2, 3)}`;
      let subBlock = { id: newChildId, type: 'paragraph', content: '' };
      if (type === 'heading_2') subBlock = { id: newChildId, type: 'heading_2', content: '', color: 'default', bold: false };
      else if (type === 'image') subBlock = { id: newChildId, type: 'image', url: '{{posterUrl}}' };
      else if (type === 'callout') subBlock = { id: newChildId, type: 'callout', content: '', emoji: '📌', color: 'default' };
      else if (type === 'toggle') subBlock = { id: newChildId, type: 'toggle', title: 'Titre', color: 'default', children: [] };
      parentBlock.columns[colIndex].children.push(subBlock);
      mediaCfg.template = 'custom';
      if (dom.templatePresetSelector) dom.templatePresetSelector.value = 'custom';
      markDirty();
      renderTemplateBlocksList();
      renderLivePreview();
    }
  } else if (action === 'set-col-sub-val') {
    const parentIndex = parseInt(target.dataset.parentIndex, 10);
    const colIndex = parseInt(target.dataset.colIndex, 10);
    const subIndex = parseInt(target.dataset.subIndex, 10);
    const field = target.dataset.field;
    const val = target.dataset.val;
    const subBlock = blocks[parentIndex]?.columns?.[colIndex]?.children?.[subIndex];
    if (subBlock && field) {
      subBlock[field] = val;
      mediaCfg.template = 'custom';
      if (dom.templatePresetSelector) dom.templatePresetSelector.value = 'custom';
      markDirty();
      renderTemplateBlocksList();
      renderLivePreview();
    }
  } else if (action === 'delete-col-child') {
    const parentIndex = parseInt(target.dataset.parentIndex, 10);
    const colIndex = parseInt(target.dataset.colIndex, 10);
    const subIndex = parseInt(target.dataset.subIndex, 10);
    const parentBlock = blocks[parentIndex];
    if (parentBlock && parentBlock.columns?.[colIndex]?.children) {
      parentBlock.columns[colIndex].children.splice(subIndex, 1);
      mediaCfg.template = 'custom';
      if (dom.templatePresetSelector) dom.templatePresetSelector.value = 'custom';
      markDirty();
      renderTemplateBlocksList();
      renderLivePreview();
    }
  } else if (action === 'add-toggle-child') {
    const parentIndex = parseInt(target.dataset.parentIndex, 10);
    const parentBlock = blocks[parentIndex];
    if (parentBlock) {
      if (!Array.isArray(parentBlock.children)) parentBlock.children = [];
      const newChildId = `tog_${Date.now().toString(36)}_${Math.random().toString(36).substr(2, 3)}`;
      parentBlock.children.push({ id: newChildId, type: 'bullet', content: '' });
      mediaCfg.template = 'custom';
      if (dom.templatePresetSelector) dom.templatePresetSelector.value = 'custom';
      markDirty();
      renderTemplateBlocksList();
      renderLivePreview();
    }
  } else if (action === 'delete-toggle-child') {
    const parentIndex = parseInt(target.dataset.parentIndex, 10);
    const childIndex = parseInt(target.dataset.childIndex, 10);
    const parentBlock = blocks[parentIndex];
    if (parentBlock && parentBlock.children) {
      parentBlock.children.splice(childIndex, 1);
      mediaCfg.template = 'custom';
      if (dom.templatePresetSelector) dom.templatePresetSelector.value = 'custom';
      markDirty();
      renderTemplateBlocksList();
      renderLivePreview();
    }
  }
}

function renderTemplateBlocksList() {
  if (!dom.templateBlocksContainer) return;
  const media = state.activeTemplateMedia;
  const mediaCfg = state.schema.mediaTypes?.[media];
  const blocks = mediaCfg?.templateBlocks || [];

  if (dom.tplBlockCount) {
    dom.tplBlockCount.textContent = blocks.length;
  }

  if (blocks.length === 0) {
    dom.templateBlocksContainer.innerHTML = `
      <div class="notion-preview-empty" style="text-align: center; padding: 36px 16px; background: var(--notion-card-bg, #202020); border: 1px dashed var(--notion-border, #2f2f2f); border-radius: 8px; color: var(--notion-text-muted, #9b9b9b);">
        <span style="font-size: 32px; display: block; margin-bottom: 8px;">📄</span>
        <h4 style="margin: 0 0 6px; color: var(--notion-text-primary, #ffffff); font-size: 14px;">Aucun bloc configuré</h4>
        <p style="margin: 0; font-size: 12.5px;">Sélectionnez un modèle prédéfini ci-dessus ou cliquez sur <strong>+ Ajouter un bloc</strong> pour concevoir votre fiche.</p>
      </div>
    `;
    return;
  }

  const colorOptions = (selected) => [
    { id: 'default', label: 'Par défaut' },
    { id: 'blue', label: 'Bleu' },
    { id: 'gray', label: 'Gris' },
    { id: 'orange', label: 'Orange' },
    { id: 'green', label: 'Vert' },
    { id: 'red', label: 'Rouge' },
    { id: 'purple', label: 'Violet' },
    { id: 'pink', label: 'Rose' }
  ].map(c => `<option value="${c.id}" ${selected === c.id ? 'selected' : ''}>${c.label}</option>`).join('');

  const html = blocks.map((b, i) => {
    const isFirst = i === 0;
    const isLast = i === blocks.length - 1;

    let badge = 'Bloc';
    let fieldsHtml = '';

    if (b.type.startsWith('heading')) {
      const level = b.level || (b.type === 'heading_1' ? 1 : (b.type === 'heading_3' ? 3 : 2));
      badge = `H${level} Titre`;
      fieldsHtml = `
        <div class="block-field-row">
          <input type="text" class="block-input notion-inline-input" data-action="edit-block" data-field="content" data-index="${i}" value="${escapeHtml(b.content || '')}" placeholder="Texte du titre (ex: {{title}} ou Screenshots)">
          <select class="block-select" data-action="edit-block" data-field="level" data-index="${i}" style="width: 75px;">
            <option value="1" ${level === 1 ? 'selected' : ''}>H1</option>
            <option value="2" ${level === 2 ? 'selected' : ''}>H2</option>
            <option value="3" ${level === 3 ? 'selected' : ''}>H3</option>
          </select>
          <select class="block-select" data-action="edit-block" data-field="color" data-index="${i}" style="width: 110px;">
            ${colorOptions(b.color || 'default')}
          </select>
          <label style="display: flex; align-items: center; gap: 4px; font-size: 12px; color: var(--notion-text-secondary, #9b9b9b); cursor: pointer; white-space: nowrap;">
            <input type="checkbox" data-action="edit-block" data-field="bold" data-index="${i}" ${b.bold ? 'checked' : ''}>
            <span>Gras</span>
          </label>
        </div>
      `;
    } else if (b.type === 'paragraph') {
      badge = '📝 Paragraphe';
      fieldsHtml = `
        <div class="block-field-row">
          <textarea class="block-textarea notion-inline-input" data-action="edit-block" data-field="content" data-index="${i}" placeholder="Texte du paragraphe (ex: {{overview}} ou tapez / pour insérer)...">${escapeHtml(b.content || '')}</textarea>
          <select class="block-select" data-action="edit-block" data-field="color" data-index="${i}" style="width: 110px; align-self: flex-start;">
            ${colorOptions(b.color || 'default')}
          </select>
        </div>
      `;
    } else if (b.type === 'callout') {
      badge = '📌 Callout';
      fieldsHtml = `
        <div class="block-field-row" style="margin-bottom: 6px;">
          <input type="text" class="block-input" data-action="edit-block" data-field="emoji" data-index="${i}" value="${escapeHtml(b.emoji || '📌')}" style="width: 50px; text-align: center; font-size: 16px;" title="Icône émoji">
          <select class="block-select" data-action="edit-block" data-field="color" data-index="${i}" style="width: 140px;">
            ${colorOptions(b.color || 'default')}
          </select>
        </div>
        <textarea class="block-textarea notion-inline-input" data-action="edit-block" data-field="content" data-index="${i}" placeholder="Contenu du callout (ex: {{overview}})...">${escapeHtml(b.content || '')}</textarea>
      `;
    } else if (b.type === 'image') {
      badge = '🖼️ Image';
      fieldsHtml = `
        <div class="block-field-row" style="margin-bottom: 6px;">
          <input type="text" class="block-input notion-inline-input" data-action="edit-block" data-field="url" data-index="${i}" value="${escapeHtml(b.url || '')}" placeholder="URL d'image ou {{posterUrl}}">
        </div>
        <div class="image-quick-actions" style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap;">
          <button type="button" class="btn btn-secondary" data-action="set-image-url" data-index="${i}" data-val="{{posterUrl}}" style="padding: 4px 10px; font-size: 11.5px; min-height: 28px;">
            🖼️ Affiche {{posterUrl}}
          </button>
          <button type="button" class="btn btn-secondary" data-action="set-image-url" data-index="${i}" data-val="{{backdropUrl}}" style="padding: 4px 10px; font-size: 11.5px; min-height: 28px;">
            🌅 Bannière {{backdropUrl}}
          </button>
          ${b.url && /^https?:\/\//i.test(b.url.trim()) ? `<img class="editor-img-thumb" src="${escapeHtml(b.url.trim())}" alt="thumbnail" style="height: 30px; border-radius: 4px; border: 1px solid var(--notion-border, #2f2f2f); margin-left: auto;">` : ''}
        </div>
      `;
    } else if (b.type === 'divider') {
      badge = '── Séparateur';
      fieldsHtml = `
        <div class="notion-block-divider" style="margin: 8px 0;"></div>
        <div style="color: var(--notion-text-muted, #777); font-size: 11.5px; font-style: italic;">
          Ligne de séparation horizontale Notion
        </div>
      `;
    } else if (b.type === 'toggle') {
      badge = '▶ Toggle déroulant';
      const children = Array.isArray(b.children) ? b.children : [];
      const childrenHtml = children.map((child, cIdx) => `
        <div class="block-field-row" style="margin-bottom: 4px;">
          <span style="font-size: 11px; color: var(--notion-text-secondary, #9b9b9b); width: 14px;">•</span>
          <input type="text" class="block-input notion-inline-input" data-action="edit-toggle-child" data-parent-index="${i}" data-child-index="${cIdx}" data-field="content" value="${escapeHtml(child.content || '')}" placeholder="Élément de liste">
          <button type="button" class="btn-block-action btn-delete" data-action="delete-toggle-child" data-parent-index="${i}" data-child-index="${cIdx}" title="Supprimer cet élément">🗑️</button>
        </div>
      `).join('');

      fieldsHtml = `
        <details class="notion-block-toggle" open>
          <summary>
            <span class="arrow">▶</span>
            <span style="font-weight: 600; font-size: 13px;">${escapeHtml(b.title || 'Titre déroulant')}</span>
          </summary>
          <div class="toggle-content">
            <div class="block-field-row" style="margin: 8px 0;">
              <input type="text" class="block-input notion-inline-input" data-action="edit-block" data-field="title" data-index="${i}" value="${escapeHtml(b.title || '')}" placeholder="Titre du toggle">
              <select class="block-select" data-action="edit-block" data-field="color" data-index="${i}" style="width: 120px;">
                ${colorOptions(b.color || 'default')}
              </select>
            </div>
            <div class="toggle-children-container">
              <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                <span style="font-size: 11px; font-weight: 600; color: var(--notion-text-secondary, #9b9b9b);">Sous-éléments dépliants (${children.length}) :</span>
                <button type="button" class="btn btn-secondary" data-action="add-toggle-child" data-parent-index="${i}" style="padding: 2px 8px; font-size: 11px; min-height: 24px;">+ Puce</button>
              </div>
              ${childrenHtml || '<div style="font-size: 11px; color: var(--notion-text-muted, #777); font-style: italic;">Aucun sous-élément (toggle vide)</div>'}
            </div>
          </div>
        </details>
      `;
    } else if (b.type === 'column_list' || b.type === 'columns') {
      badge = '▥ 2 Colonnes';
      const col1Children = b.columns?.[0]?.children || [];
      const col2Children = b.columns?.[1]?.children || [];

      const renderColChildren = (colArr, colIdx) => colArr.map((sub, sIdx) => {
        let subBadge = sub.type;
        if (sub.type.startsWith('heading')) subBadge = 'H' + (sub.level || 2);
        else if (sub.type === 'image') subBadge = '🖼️ Img';
        else if (sub.type === 'toggle') subBadge = '▶ Tog';
        else if (sub.type === 'callout') subBadge = '📌 Call';
        else subBadge = '📝 Text';

        let subInput = '';
        if (sub.type === 'image') {
          subInput = `
            <input type="text" class="block-input notion-inline-input" data-action="edit-col-sub" data-parent-index="${i}" data-col-index="${colIdx}" data-sub-index="${sIdx}" data-field="url" value="${escapeHtml(sub.url || '')}" placeholder="URL image ou {{posterUrl}}">
            <div style="display: flex; gap: 4px; margin-top: 4px;">
              <button type="button" class="btn btn-secondary" data-action="set-col-sub-val" data-parent-index="${i}" data-col-index="${colIdx}" data-sub-index="${sIdx}" data-field="url" data-val="{{posterUrl}}" style="padding: 1px 6px; font-size: 10px; min-height: 20px;">Affiche</button>
              <button type="button" class="btn btn-secondary" data-action="set-col-sub-val" data-parent-index="${i}" data-col-index="${colIdx}" data-sub-index="${sIdx}" data-field="url" data-val="{{backdropUrl}}" style="padding: 1px 6px; font-size: 10px; min-height: 20px;">Bannière</button>
            </div>`;
        } else if (sub.type === 'toggle') {
          subInput = `<input type="text" class="block-input notion-inline-input" data-action="edit-col-sub" data-parent-index="${i}" data-col-index="${colIdx}" data-sub-index="${sIdx}" data-field="title" value="${escapeHtml(sub.title || '')}" placeholder="Titre toggle">`;
        } else if (sub.type === 'callout') {
          subInput = `
            <div style="display: flex; gap: 4px;">
              <input type="text" class="block-input" data-action="edit-col-sub" data-parent-index="${i}" data-col-index="${colIdx}" data-sub-index="${sIdx}" data-field="emoji" value="${escapeHtml(sub.emoji || '📌')}" style="width: 38px; text-align: center; padding: 2px;" title="Icône émoji">
              <input type="text" class="block-input notion-inline-input" data-action="edit-col-sub" data-parent-index="${i}" data-col-index="${colIdx}" data-sub-index="${sIdx}" data-field="content" value="${escapeHtml(sub.content || '')}" placeholder="Contenu...">
            </div>`;
        } else {
          subInput = `<input type="text" class="block-input notion-inline-input" data-action="edit-col-sub" data-parent-index="${i}" data-col-index="${colIdx}" data-sub-index="${sIdx}" data-field="content" value="${escapeHtml(sub.content || '')}" placeholder="Contenu...">`;
        }

        return `
          <div class="sub-block-card">
            <div class="sub-block-header">
              <span style="font-size: 10px; font-weight: 700; color: var(--notion-blue, #60a5fa);">${subBadge}</span>
              <button type="button" class="btn-block-action btn-delete" data-action="delete-col-child" data-parent-index="${i}" data-col-index="${colIdx}" data-sub-index="${sIdx}" style="min-width: 22px; min-height: 22px; font-size: 10px;" title="Supprimer ce sous-bloc">🗑️</button>
            </div>
            ${subInput}
          </div>
        `;
      }).join('');

      fieldsHtml = `
        <div class="columns-sub-container">
          <div class="column-sub-box">
            <div class="column-sub-header">
              <span>Colonne Gauche (${col1Children.length})</span>
              <div style="display: flex; gap: 4px; flex-wrap: wrap;">
                <button type="button" class="btn btn-secondary" data-action="add-col-child" data-parent-index="${i}" data-col-index="0" data-type="heading_2" style="padding: 2px 6px; font-size: 10px; min-height: 22px;">+H2</button>
                <button type="button" class="btn btn-secondary" data-action="add-col-child" data-parent-index="${i}" data-col-index="0" data-type="image" style="padding: 2px 6px; font-size: 10px; min-height: 22px;">+Img</button>
                <button type="button" class="btn btn-secondary" data-action="add-col-child" data-parent-index="${i}" data-col-index="0" data-type="paragraph" style="padding: 2px 6px; font-size: 10px; min-height: 22px;">+P</button>
                <button type="button" class="btn btn-secondary" data-action="add-col-child" data-parent-index="${i}" data-col-index="0" data-type="toggle" style="padding: 2px 6px; font-size: 10px; min-height: 22px;">+Tog</button>
                <button type="button" class="btn btn-secondary" data-action="add-col-child" data-parent-index="${i}" data-col-index="0" data-type="callout" style="padding: 2px 6px; font-size: 10px; min-height: 22px;">+Call</button>
              </div>
            </div>
            ${renderColChildren(col1Children, 0) || '<div style="font-size: 11px; color: var(--notion-text-muted, #777); font-style: italic;">Colonne 1 vide</div>'}
          </div>

          <div class="column-sub-box">
            <div class="column-sub-header">
              <span>Colonne Droite (${col2Children.length})</span>
              <div style="display: flex; gap: 4px; flex-wrap: wrap;">
                <button type="button" class="btn btn-secondary" data-action="add-col-child" data-parent-index="${i}" data-col-index="1" data-type="heading_2" style="padding: 2px 6px; font-size: 10px; min-height: 22px;">+H2</button>
                <button type="button" class="btn btn-secondary" data-action="add-col-child" data-parent-index="${i}" data-col-index="1" data-type="image" style="padding: 2px 6px; font-size: 10px; min-height: 22px;">+Img</button>
                <button type="button" class="btn btn-secondary" data-action="add-col-child" data-parent-index="${i}" data-col-index="1" data-type="paragraph" style="padding: 2px 6px; font-size: 10px; min-height: 22px;">+P</button>
                <button type="button" class="btn btn-secondary" data-action="add-col-child" data-parent-index="${i}" data-col-index="1" data-type="toggle" style="padding: 2px 6px; font-size: 10px; min-height: 22px;">+Tog</button>
                <button type="button" class="btn btn-secondary" data-action="add-col-child" data-parent-index="${i}" data-col-index="1" data-type="callout" style="padding: 2px 6px; font-size: 10px; min-height: 22px;">+Call</button>
              </div>
            </div>
            ${renderColChildren(col2Children, 1) || '<div style="font-size: 11px; color: var(--notion-text-muted, #777); font-style: italic;">Colonne 2 vide</div>'}
          </div>
        </div>
      `;
    }

    return `
      <div class="notion-block-row block-card" data-block-id="${escapeHtml(b.id || '')}" data-index="${i}">
        <div class="notion-block-gutter">
          <button type="button" class="notion-gutter-btn" data-action="open-slash-at" data-index="${i}" title="Insérer un bloc en dessous">+</button>
          <button type="button" class="notion-gutter-btn" data-action="move-up" data-index="${i}" ${isFirst ? 'disabled' : ''} title="Monter">▲</button>
          <button type="button" class="notion-gutter-btn" data-action="move-down" data-index="${i}" ${isLast ? 'disabled' : ''} title="Descendre">▼</button>
          <button type="button" class="notion-gutter-btn btn-delete" data-action="delete-block" data-index="${i}" title="Supprimer">🗑️</button>
        </div>
        <div class="notion-block-content">
          <div class="block-card-header">
            <div class="block-type-badge">${badge}</div>
          </div>
          <div class="block-fields">
            ${fieldsHtml}
          </div>
        </div>
      </div>
    `;
  }).join('');

  dom.templateBlocksContainer.innerHTML = html;
}

function renderLivePreview() {
  if (!dom.notionPreviewCanvas) return;
  const media = state.activeTemplateMedia;
  const mediaCfg = state.schema.mediaTypes?.[media];
  const isEnabled = mediaCfg ? mediaCfg.usePageTemplate !== false : true;
  const blocks = mediaCfg?.templateBlocks || [];
  const sample = SAMPLE_PREVIEW_DATA[media] || SAMPLE_PREVIEW_DATA.movie;
  const mode = state.previewMode || 'tokens';

  if (!isEnabled) {
    dom.notionPreviewCanvas.innerHTML = `
      <div class="notion-preview-disabled">
        <span style="font-size: 32px; display: block; margin-bottom: 8px;">🚫</span>
        <h3 style="margin: 0 0 6px; font-size: 15px;">Corps de page Notion désactivé</h3>
        <p style="margin: 0; font-size: 13px;">
          La génération du corps de page est désactivée pour ce média (<code>usePageTemplate = false</code>).
          Seules les colonnes et propriétés de base de données seront envoyées à Notion.
        </p>
      </div>
    `;
    return;
  }

  if (blocks.length === 0) {
    dom.notionPreviewCanvas.innerHTML = `
      <div class="notion-preview-empty">
        <span style="font-size: 36px; display: block; margin-bottom: 8px;">📄</span>
        <h3 style="margin: 0 0 6px; font-size: 15px;">Page Notion Vierge</h3>
        <p style="margin: 0; font-size: 13px;">Aucun bloc configuré dans ce modèle. Utilisez le bouton Ajouter un bloc pour concevoir votre fiche.</p>
      </div>
    `;
    return;
  }

  const resolveText = (text) => {
    if (!text) return '';
    if (mode === 'tokens') {
      return escapeHtml(text).replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, '<span class="token-highlight">{{$1}}</span>');
    }
    return escapeHtml(resolveVariables(text, sample));
  };

  const ALLOWED_PREVIEW_COLORS = new Set([
    'default', 'blue', 'gray', 'brown', 'orange', 'yellow', 'green', 'red', 'purple', 'pink',
    'gray_background', 'brown_background', 'orange_background', 'yellow_background',
    'green_background', 'blue_background', 'purple_background', 'pink_background', 'red_background'
  ]);

  const renderBlockPreview = (b) => {
    if (!b || !b.type) return '';
    const colorClass = (b.color && ALLOWED_PREVIEW_COLORS.has(b.color)) ? `color-${b.color}` : '';

    switch (b.type) {
      case 'heading_1':
        return `<h1 class="notion-preview-h1 ${colorClass}">${resolveText(b.content) || '<span style="color:#666;">Titre H1</span>'}</h1>`;
      case 'heading_2':
        return `<h2 class="notion-preview-h2 ${colorClass}">${resolveText(b.content) || '<span style="color:#666;">Titre H2</span>'}</h2>`;
      case 'heading_3':
        return `<h3 class="notion-preview-h3 ${colorClass}">${resolveText(b.content) || '<span style="color:#666;">Titre H3</span>'}</h3>`;
      case 'paragraph':
        return `<p class="notion-preview-p ${colorClass}">${resolveText(b.content) || '<span style="color:#555;">(Paragraphe vide)</span>'}</p>`;
      case 'callout':
        return `
          <div class="notion-preview-callout ${colorClass}">
            <span class="callout-emoji">${escapeHtml(b.emoji || '📌')}</span>
            <div class="callout-body">${resolveText(b.content) || '<span style="color:#666;">Contenu du callout...</span>'}</div>
          </div>
        `;
      case 'image': {
        const rawUrl = b.url || b.content || '';
        if (mode === 'tokens' || !rawUrl) {
          return `
            <div class="notion-preview-img-box">
              <span>🖼️ Image Notion</span>
              <span style="font-family: monospace;">${resolveText(rawUrl) || 'URL non définie'}</span>
            </div>
          `;
        }
        const resolvedUrl = resolveVariables(rawUrl, sample).trim();
        if (resolvedUrl && (resolvedUrl.startsWith('http://') || resolvedUrl.startsWith('https://'))) {
          return `
            <div class="notion-preview-img-wrapper">
              <img src="${escapeHtml(resolvedUrl)}" class="notion-preview-img" alt="Affiche">
            </div>
          `;
        }
        return `
          <div class="notion-preview-img-box">
            <span>🖼️ Aucune image valide</span>
          </div>
        `;
      }
      case 'divider':
        return `<hr class="notion-preview-divider">`;
      case 'bullet':
      case 'bulleted_list_item':
        return `<li class="notion-preview-bullet">${resolveText(b.content) || '<span style="color:#555;">(Puce vide)</span>'}</li>`;
      case 'toggle': {
        const titleText = resolveText(b.title || b.content) || 'Toggle déroulant';
        const children = Array.isArray(b.children) && b.children.length > 0
          ? b.children.map(renderBlockPreview).join('')
          : '<div style="font-size: 12px; color: #6b7280; font-style: italic; padding: 4px 0;">(Sous-blocs vides)</div>';
        return `
          <details class="notion-preview-toggle ${colorClass}" open>
            <summary><span class="arrow">▶</span> <span>${titleText}</span></summary>
            <div class="toggle-content">${children}</div>
          </details>
        `;
      }
      case 'column_list':
      case 'columns': {
        const col1Blocks = b.columns?.[0]?.children || [];
        const col2Blocks = b.columns?.[1]?.children || [];
        return `
          <div class="notion-preview-columns">
            <div class="notion-preview-col">
              ${col1Blocks.map(renderBlockPreview).join('') || '<div style="color: #6b7280; font-size: 12px; padding: 8px; border: 1px dashed #333; border-radius: 4px;">Colonne 1 vide</div>'}
            </div>
            <div class="notion-preview-col">
              ${col2Blocks.map(renderBlockPreview).join('') || '<div style="color: #6b7280; font-size: 12px; padding: 8px; border: 1px dashed #333; border-radius: 4px;">Colonne 2 vide</div>'}
            </div>
          </div>
        `;
      }
      default:
        return '';
    }
  };

  const coverHtml = (sample.backdropUrl && mode === 'data')
    ? `<div class="notion-preview-cover" style="background-image: url('${escapeHtml(sample.backdropUrl)}');"></div>`
    : '';

  const mediaEmoji = media === 'game' ? '🎮' : (media === 'tv' ? '📺' : '🎬');
  const pageTitle = mode === 'tokens' ? '<span class="token-highlight">{{title}}</span>' : escapeHtml(sample.title);

  const headerHtml = `
    ${coverHtml}
    <div class="notion-preview-icon-badge">${mediaEmoji}</div>
    <h1 class="notion-preview-page-title">${pageTitle}</h1>
  `;

  const blocksHtml = blocks.map(renderBlockPreview).join('\n');

  dom.notionPreviewCanvas.innerHTML = headerHtml + blocksHtml;

  // Attachement sécurisé des écouteurs d'erreur sans violation CSP (pas d'inline onerror)
  dom.notionPreviewCanvas.querySelectorAll('img.notion-preview-img').forEach((img) => {
    img.addEventListener('error', () => {
      const parent = img.parentElement;
      if (parent) {
        parent.innerHTML = '<div class="notion-preview-img-box"><span>🖼️ Image introuvable</span></div>';
      }
    });
  });
}

export { validateSchema };




