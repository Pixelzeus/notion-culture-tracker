// options/onboarding.js
// Assistant guidé en 4 étapes pour le premier lancement (Onboarding Wizard)
// 100% conforme CSP (aucun script ni handler inline).

import { browserAPI } from '../services/browser-adapter.js';
import { getConfig, saveConfig } from '../services/config.js';
import { DEFAULT_SCHEMA } from '../services/schema.default.js';
import { verifyNotionToken } from '../services/notion-http.js';
import {
  listSharedDatabases,
  autoMatchDatabases,
  inspectDatabase,
  generateSchemaRecommendation,
  runDryRunDiagnostic,
  formatDatabaseId
} from '../services/schema-discovery.js';
import { syncLookupTablesForSchema } from '../services/lookup-sync.js';

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const wizardState = {
  step: 1,
  botInfo: null,
  detectedDbs: [],
  matched: null,
  lookupSummary: null,
  diagnostic: null,
  steamOnly: false
};

let overlayEl = null;
let onCompleteCallback = null;

function setStep(stepNum) {
  wizardState.step = stepNum;
  if (!overlayEl) return;

  overlayEl.querySelectorAll('.ob-step-pill').forEach((pill) => {
    const s = parseInt(pill.dataset.step, 10);
    pill.classList.toggle('active', s === stepNum);
    pill.classList.toggle('done', s < stepNum);
  });

  overlayEl.querySelectorAll('.ob-pane').forEach((pane) => {
    const s = parseInt(pane.dataset.step, 10);
    pane.style.display = s === stepNum ? 'block' : 'none';
  });

  const btnPrev = overlayEl.querySelector('#obBtnPrev');
  const btnNext = overlayEl.querySelector('#obBtnNext');
  const btnFinish = overlayEl.querySelector('#obBtnFinish');

  if (btnPrev) btnPrev.style.display = stepNum > 1 ? 'inline-flex' : 'none';
  if (btnNext) btnNext.style.display = stepNum < 4 ? 'inline-flex' : 'none';
  if (btnFinish) btnFinish.style.display = stepNum === 4 ? 'inline-flex' : 'none';
}

function setBanner(selector, kind, html) {
  const el = overlayEl?.querySelector(selector);
  if (!el) return;
  el.className = `ob-banner ob-banner-${kind}`;
  el.innerHTML = html;
  el.style.display = 'block';
}

export function openOnboardingWizard(options = {}) {
  overlayEl = document.getElementById('onboardingOverlay');
  if (!overlayEl) return;
  onCompleteCallback = typeof options.onComplete === 'function' ? options.onComplete : null;

  overlayEl.classList.remove('hidden');
  setStep(1);

  // Pré-remplir avec la configuration existante si présente
  (async () => {
    const cfg = await getConfig();
    const notionInput = overlayEl.querySelector('#obNotionToken');
    const tmdbInput = overlayEl.querySelector('#obTmdbKey');
    const tgdbInput = overlayEl.querySelector('#obTgdbKey');
    if (notionInput && cfg.notionApiKey) notionInput.value = cfg.notionApiKey;
    if (tmdbInput && cfg.tmdbApiKey) tmdbInput.value = cfg.tmdbApiKey;
    if (tgdbInput && cfg.gamesDbApiKey) tgdbInput.value = cfg.gamesDbApiKey;
  })();
}

export function closeOnboardingWizard() {
  if (!overlayEl) overlayEl = document.getElementById('onboardingOverlay');
  if (overlayEl) {
    overlayEl.classList.add('hidden');
  }
}

export function initOnboardingWizard(options = {}) {
  overlayEl = document.getElementById('onboardingOverlay');
  if (!overlayEl) return;
  onCompleteCallback = typeof options.onComplete === 'function' ? options.onComplete : null;

  const btnClose = overlayEl.querySelector('#obBtnClose');
  const btnPrev = overlayEl.querySelector('#obBtnPrev');
  const btnNext = overlayEl.querySelector('#obBtnNext');
  const btnFinish = overlayEl.querySelector('#obBtnFinish');
  const btnVerifyToken = overlayEl.querySelector('#obBtnVerifyToken');
  const btnDetectDbs = overlayEl.querySelector('#obBtnDetectDbs');
  const btnSyncVerify = overlayEl.querySelector('#obBtnSyncVerify');
  const btnSteamOnly = overlayEl.querySelector('#obBtnSteamOnly');

  if (btnClose) btnClose.addEventListener('click', closeOnboardingWizard);
  if (btnPrev) btnPrev.addEventListener('click', () => setStep(Math.max(1, wizardState.step - 1)));
  if (btnNext) btnNext.addEventListener('click', () => setStep(Math.min(4, wizardState.step + 1)));

  // Étape 1 : Vérification en direct du token Notion (/v1/users/me)
  if (btnVerifyToken) {
    btnVerifyToken.addEventListener('click', async () => {
      const token = overlayEl.querySelector('#obNotionToken')?.value.trim() || '';
      if (!token) {
        setBanner('#obTokenFeedback', 'error', '❌ Veuillez coller votre token d\'intégration Notion (<code>ntn_...</code> ou <code>secret_...</code>).');
        return;
      }

      btnVerifyToken.disabled = true;
      btnVerifyToken.textContent = '⏳ Vérification...';
      try {
        const bot = await verifyNotionToken(token);
        wizardState.botInfo = bot;
        const botLabelEl = overlayEl.querySelector('#obBotNameHint');
        if (botLabelEl) botLabelEl.textContent = bot.botName || 'votre intégration';

        const cfg = await getConfig();
        await saveConfig({ ...cfg, notionApiKey: token });

        setBanner(
          '#obTokenFeedback',
          'ok',
          `✅ Connecté ! Bot détecté : <strong>${esc(bot.botName)}</strong>${bot.workspaceName ? ` (${esc(bot.workspaceName)})` : ''}.`
        );
      } catch (err) {
        setBanner('#obTokenFeedback', 'error', `❌ ${esc(err.message)}`);
      } finally {
        btnVerifyToken.disabled = false;
        btnVerifyToken.textContent = '🔑 Tester le token';
      }
    });
  }

  // Étape 2 : Détection & scoring des bases Notion partagées
  if (btnDetectDbs) {
    btnDetectDbs.addEventListener('click', async () => {
      const token = overlayEl.querySelector('#obNotionToken')?.value.trim() || (await getConfig()).notionApiKey || '';
      if (!token) {
        setBanner('#obDetectFeedback', 'error', '❌ Renseignez et validez d\'abord votre token Notion à l\'étape 1.');
        return;
      }

      btnDetectDbs.disabled = true;
      btnDetectDbs.textContent = '⏳ Analyse en cours...';
      try {
        const dbs = await listSharedDatabases(token);
        wizardState.detectedDbs = dbs;
        const matched = autoMatchDatabases(dbs);
        wizardState.matched = matched;

        if (dbs.length === 0) {
          const botName = wizardState.botInfo?.botName || 'votre intégration';
          setBanner(
            '#obDetectFeedback',
            'warn',
            `⚠️ Aucune base partagée trouvée. Dans Notion, ouvrez chaque base → menu <strong>•••</strong> → <strong>Connexions</strong> → ajoutez <strong>${esc(botName)}</strong>, puis relancez la détection.`
          );
          return;
        }

        const listEl = overlayEl.querySelector('#obMatchedList');
        if (listEl) {
          const rows = [
            { role: 'movie', label: '🎬 Films' },
            { role: 'tv', label: '📺 Séries TV' },
            { role: 'game', label: '🎮 Jeux Vidéo' },
            { role: 'unified', label: '🗂️ Base Unifiée (si utilisée)' }
          ].map(({ role, label }) => {
            const db = matched[role];
            if (!db) {
              return `<div class="ob-match-row missing"><span>${label}</span><span class="ob-pill warn">Non détectée</span></div>`;
            }
            const score = matched.scores?.[role]?.[db.cleanId || db.id] || 0;
            return `<div class="ob-match-row ok"><span>${label} → <strong>${esc(db.title)}</strong></span><span class="ob-pill ok">Score ${score}</span></div>`;
          }).join('');
          listEl.innerHTML = rows;
          listEl.style.display = 'flex';
        }

        // Sauvegarder dans storage.local (config + schema + cache)
        const cfg = await getConfig();
        const stored = await browserAPI.storage.local.get('cultureTrackerSchema');
        const schema = stored?.cultureTrackerSchema
          ? JSON.parse(JSON.stringify(stored.cultureTrackerSchema))
          : JSON.parse(JSON.stringify(DEFAULT_SCHEMA));

        const nextCfg = { ...cfg, notionApiKey: token };
        for (const media of ['movie', 'tv', 'game']) {
          const db = matched[media];
          if (db && schema.mediaTypes?.[media]) {
            schema.mediaTypes[media].databaseId = db.cleanId;
            if (media === 'movie') nextCfg.moviesDbId = db.cleanId;
            if (media === 'tv') nextCfg.tvShowsDbId = db.cleanId;
            if (media === 'game') nextCfg.gamesDbId = db.cleanId;
          }
        }
        if (!matched.movie && !matched.tv && !matched.game && matched.unified) {
          schema.databaseMode = 'unified';
          schema.unifiedDatabase = { ...(schema.unifiedDatabase || {}), databaseId: matched.unified.cleanId };
        }

        await saveConfig(nextCfg);
        await browserAPI.storage.local.set({
          cultureTrackerSchema: schema,
          cultureTrackerDetectedDbs: dbs
        });

        setBanner(
          '#obDetectFeedback',
          'ok',
          `✅ <strong>${dbs.length}</strong> base(s) Notion détectée(s) et pré-associée(s) intelligemment.`
        );
      } catch (err) {
        setBanner('#obDetectFeedback', 'error', `❌ ${esc(err.message)}`);
      } finally {
        btnDetectDbs.disabled = false;
        btnDetectDbs.textContent = '🔍 Détecter mes bases Notion';
      }
    });
  }

  // Étape 3 : Synchronisation des tables de relation + Auto-mapping + Dry-Run
  if (btnSyncVerify) {
    btnSyncVerify.addEventListener('click', async () => {
      const cfg = await getConfig();
      const token = overlayEl.querySelector('#obNotionToken')?.value.trim() || cfg.notionApiKey || '';
      if (!token) {
        setBanner('#obSyncFeedback', 'error', '❌ Token Notion manquant.');
        return;
      }

      btnSyncVerify.disabled = true;
      btnSyncVerify.textContent = '⏳ Synchronisation & diagnostic...';
      try {
        const stored = await browserAPI.storage.local.get('cultureTrackerSchema');
        const schema = stored?.cultureTrackerSchema
          ? JSON.parse(JSON.stringify(stored.cultureTrackerSchema))
          : JSON.parse(JSON.stringify(DEFAULT_SCHEMA));

        const discovered = {};
        const mappingWarnings = [];
        for (const media of ['movie', 'tv', 'game']) {
          const m = schema.mediaTypes?.[media];
          const dbId = schema.databaseMode === 'unified'
            ? schema.unifiedDatabase?.databaseId
            : (m?.databaseId || cfg[m?.databaseKey]);
          if (!dbId || !m) continue;
          try {
            const meta = await inspectDatabase(dbId, token);
            discovered[dbId] = meta;
            discovered[formatDatabaseId(dbId)] = meta;
            const rec = generateSchemaRecommendation(meta, media);
            if (Array.isArray(rec.warnings)) mappingWarnings.push(...rec.warnings.map(w => `[${media}] ${w}`));
          } catch (err) {
            mappingWarnings.push(`[${media}] ${err.message}`);
          }
        }

        const lookupRes = await syncLookupTablesForSchema(schema, token, {
          discoveredDbs: discovered,
          fallbackConfig: cfg
        });
        wizardState.lookupSummary = lookupRes.summary;

        const diag = await runDryRunDiagnostic(schema, token, { fallbackConfig: cfg });
        wizardState.diagnostic = diag;

        const missingHtml = lookupRes.summary.missingShares.length > 0
          ? `<div style="margin-top:6px;color:#fbbf24;">⚠️ Bases de relation à partager dans Notion : ${lookupRes.summary.missingShares.map(m => `<code>${esc(m.table)}</code> (${esc(m.databaseId)})`).join(', ')}</div>`
          : '';
        const warnHtml = mappingWarnings.length > 0
          ? `<div style="margin-top:6px;color:#fbbf24;">${mappingWarnings.map(w => `• ${esc(w)}`).join('<br>')}</div>`
          : '';

        const kind = diag.overallStatus === 'error' ? 'error' : (diag.overallStatus === 'warning' || lookupRes.summary.missingShares.length > 0 ? 'warn' : 'ok');
        setBanner(
          '#obSyncFeedback',
          kind,
          `<strong>${lookupRes.summary.totalEntries}</strong> entrée(s) de relation synchronisée(s) (${lookupRes.summary.syncedTables.length} table(s)) · Diagnostic : <strong>${diag.summary.valid}</strong> valides, <strong>${diag.summary.warnings}</strong> alertes, <strong>${diag.summary.errors}</strong> erreurs.${missingHtml}${warnHtml}`
        );
      } catch (err) {
        setBanner('#obSyncFeedback', 'error', `❌ ${esc(err.message)}`);
      } finally {
        btnSyncVerify.disabled = false;
        btnSyncVerify.textContent = '🔄 Synchroniser les relations & vérifier';
      }
    });
  }

  // Étape 4 : Mode Jeux via Steam uniquement (sans clé)
  if (btnSteamOnly) {
    btnSteamOnly.addEventListener('click', () => {
      wizardState.steamOnly = true;
      const tgdbInput = overlayEl.querySelector('#obTgdbKey');
      if (tgdbInput) tgdbInput.value = '';
      setBanner('#obKeysFeedback', 'ok', '✅ Mode <strong>Steam uniquement</strong> activé : aucune clé API requise pour rechercher des jeux PC !');
    });
  }

  // Terminer & sauvegarder
  if (btnFinish) {
    btnFinish.addEventListener('click', async () => {
      const cfg = await getConfig();
      const notionToken = overlayEl.querySelector('#obNotionToken')?.value.trim() || cfg.notionApiKey || '';
      const tmdbKey = overlayEl.querySelector('#obTmdbKey')?.value.trim() || cfg.tmdbApiKey || '';
      const tgdbKey = wizardState.steamOnly
        ? ''
        : (overlayEl.querySelector('#obTgdbKey')?.value.trim() || cfg.gamesDbApiKey || '');

      await saveConfig({
        ...cfg,
        notionApiKey: notionToken,
        tmdbApiKey: tmdbKey,
        gamesDbApiKey: tgdbKey
      });
      await browserAPI.storage.local.set({ onboardingCompleted: true, onboardingPending: false });

      closeOnboardingWizard();
      if (onCompleteCallback) await onCompleteCallback();
    });
  }

  // Fermer via Échap
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlayEl && !overlayEl.classList.contains('hidden')) {
      closeOnboardingWizard();
    }
  });

  // Ouverture automatique si ?onboarding=1
  const params = new URLSearchParams(window.location.search);
  if (params.get('onboarding') === '1') {
    openOnboardingWizard({ onComplete: onCompleteCallback });
  }
}
