// Background service worker / script dual-mode (Chrome MV3, Firefox MV3, Safari MV3)
// Gère l'injection des en-têtes CORS (Firefox) et le proxy fetch universel pour contourner les restrictions CORS

const api = typeof browser !== 'undefined' ? browser : (typeof chrome !== 'undefined' ? chrome : null);

// Allowed external API hosts for proxied requests
const ALLOWED_PROXY_HOSTS = new Set([
  'api.themoviedb.org',
  'api.notion.com',
  'image.tmdb.org',
  'api.thegamesdb.net',
  'cdn.thegamesdb.net',
  'store.steampowered.com',
  'cdn.akamai.steamstatic.com',
  'shared.fastly.steamstatic.com'
]);

function isExtensionOriginRequest(details) {
  if (!details) return false;
  // Background requests have tabId === -1; extension pages share the extension originUrl
  if (details.tabId === -1) return true;
  if (typeof api?.runtime?.getURL === 'function' && typeof details.originUrl === 'string') {
    try {
      const extOrigin = new URL(api.runtime.getURL('')).origin;
      return details.originUrl.startsWith(extOrigin);
    } catch {
      return false;
    }
  }
  return false;
}

function isAllowedProxyUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && ALLOWED_PROXY_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

// 1. Injection dynamique des en-têtes Access-Control-* (supporté dans Firefox avec webRequestBlocking)
// Scopé strictement aux requêtes provenant de l'extension pour ne pas affaiblir CORS sur les autres onglets
if (api?.webRequest?.onHeadersReceived) {
  try {
    api.webRequest.onHeadersReceived.addListener(
      (details) => {
        const responseHeaders = Array.isArray(details?.responseHeaders)
          ? details.responseHeaders.filter(h => h && typeof h === 'object')
          : [];

        if (!isExtensionOriginRequest(details)) {
          return { responseHeaders };
        }

        const lowerNames = responseHeaders.map(h => (h?.name || '').toLowerCase());

        if (!lowerNames.includes('access-control-allow-origin')) {
          responseHeaders.push({ name: 'Access-Control-Allow-Origin', value: '*' });
        }
        if (!lowerNames.includes('access-control-allow-headers')) {
          responseHeaders.push({
            name: 'Access-Control-Allow-Headers',
            value: 'Authorization, Notion-Version, Content-Type, Accept, Origin, X-Requested-With'
          });
        }
        if (!lowerNames.includes('access-control-allow-methods')) {
          responseHeaders.push({
            name: 'Access-Control-Allow-Methods',
            value: 'GET, POST, PATCH, PUT, DELETE, OPTIONS'
          });
        }
        if (!lowerNames.includes('access-control-max-age')) {
          responseHeaders.push({ name: 'Access-Control-Max-Age', value: '86400' });
        }
        return { responseHeaders };
      },
      {
        urls: [
          'https://api.thegamesdb.net/*',
          'https://cdn.thegamesdb.net/*',
          'https://store.steampowered.com/*',
          'https://api.themoviedb.org/*',
          'https://api.notion.com/*'
        ]
      },
      ['blocking', 'responseHeaders']
    );
  } catch (err) {
    // webRequestBlocking n'est pas disponible dans Chrome MV3 ni Safari MV3
    // Le relai via PROXY_FETCH prend le relai de manière transparente
  }
}

// 2. Gestionnaire universel de messages d'extension (Proxy fetch et ouverture d'options)
if (api?.runtime?.onMessage) {
  api.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.type === 'PROXY_FETCH') {
      // Vérification de l'émetteur si disponible dans l'environnement d'exécution
      if (sender?.id && api.runtime?.id && sender.id !== api.runtime.id) {
        Promise.resolve().then(() => sendResponse({
          success: false,
          ok: false,
          error: 'Émetteur non autorisé pour PROXY_FETCH.'
        }));
        return true;
      }

      if (!isAllowedProxyUrl(message.url)) {
        Promise.resolve().then(() => sendResponse({
          success: false,
          ok: false,
          error: 'URL manquante ou non autorisée pour PROXY_FETCH.'
        }));
        return true;
      }

      fetch(message.url, message.options || {})
        .then(async (res) => {
          const text = await res.text();
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {
            // Pas du JSON
          }
          sendResponse({
            success: true,
            ok: res.ok,
            status: res.status,
            statusText: res.statusText,
            text,
            json
          });
        })
        .catch((err) => {
          sendResponse({
            success: false,
            ok: false,
            error: err.message || 'Erreur réseau dans le background script'
          });
        });

      return true; // Garde le canal ouvert pour la réponse asynchrone
    }

    if (message?.type === 'OPEN_OPTIONS_PAGE') {
      (async () => {
        try {
          if (api.runtime?.openOptionsPage) {
            await api.runtime.openOptionsPage();
          } else if (api.tabs?.create) {
            await api.tabs.create({ url: api.runtime.getURL('options/options.html'), active: true });
          }
          sendResponse({ success: true });
        } catch (e) {
          if (api.tabs?.create) {
            api.tabs.create({ url: api.runtime.getURL('options/options.html'), active: true })
              .then(() => sendResponse({ success: true }))
              .catch(err => sendResponse({ success: false, error: err.message }));
          } else {
            sendResponse({ success: false, error: e?.message || String(e) });
          }
        }
      })();

      return true;
    }
  });
}

// 3. Cycle de vie d'installation & mise à jour (ouverture de l'assistant au premier lancement)
if (api?.runtime?.onInstalled?.addListener) {
  api.runtime.onInstalled.addListener((details) => {
    try {
      if (details?.reason === 'install') {
        if (api.storage?.local?.set) {
          Promise.resolve(api.storage.local.set({ onboardingPending: true })).catch(() => {});
        }
        if (api.tabs?.create && typeof api.runtime?.getURL === 'function') {
          Promise.resolve(api.tabs.create({
            url: api.runtime.getURL('options/options.html?onboarding=1'),
            active: true
          })).catch(() => {});
        }
      } else if (details?.reason === 'update') {
        if (api.storage?.local?.set) {
          Promise.resolve(api.storage.local.set({ migrationPending: true })).catch(() => {});
        }
      }
    } catch (_) {
      // Ne jamais faire crasher le service worker lors de l'événement onInstalled
    }
  });
}
