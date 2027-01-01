// services/notion-http.js
// Helper HTTP Notion avec gestion des rate-limits (429 Retry-After),
// backoff exponentiel sur erreurs transitoires (502/503/504) et vérification de token (/v1/users/me).

import { safeFetch } from './fetch-proxy.js';

export const NOTION_API_URL = 'https://api.notion.com/v1';
export const NOTION_VERSION = '2022-06-28';

const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);

/**
 * Construit les en-têtes standard pour l'API Notion.
 * @param {string} apiKey
 * @returns {Record<string, string>}
 */
export function buildNotionHeaders(apiKey) {
  return {
    'Authorization': `Bearer ${String(apiKey || '').trim()}`,
    'Notion-Version': NOTION_VERSION,
    'Content-Type': 'application/json'
  };
}

/**
 * Calcule le délai d'attente en millisecondes avant un nouvel essai.
 * Respecte Retry-After (secondes) pour HTTP 429 si présent.
 * @param {Response|{headers?: any}} res
 * @param {number} attempt (1-indexed)
 * @param {number} baseDelayMs
 * @returns {number}
 */
function computeRetryDelayMs(res, attempt, baseDelayMs = 400) {
  try {
    const headerVal = typeof res?.headers?.get === 'function'
      ? res.headers.get('retry-after')
      : (res?.headers?.['retry-after'] || res?.headers?.['Retry-After']);
    if (headerVal !== undefined && headerVal !== null) {
      const sec = parseFloat(String(headerVal));
      if (!isNaN(sec) && sec >= 0) {
        return Math.min(Math.round(sec * 1000), 10000);
      }
    }
  } catch (_) {}
  return Math.min(baseDelayMs * Math.pow(2, attempt - 1), 8000);
}

function defaultSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Exécute une requête vers l'API Notion avec retry/backoff sur 429 / 502 / 503 / 504.
 * @param {string} url
 * @param {RequestInit} [options={}]
 * @param {{ maxRetries?: number, baseDelayMs?: number, fetchFn?: Function, sleepFn?: Function }} [config={}]
 * @returns {Promise<Response>}
 */
export async function notionFetchWithRetry(url, options = {}, config = {}) {
  const maxRetries = typeof config.maxRetries === 'number' ? config.maxRetries : 3;
  const baseDelayMs = typeof config.baseDelayMs === 'number' ? config.baseDelayMs : 400;
  const fetcher = config.fetchFn || safeFetch;
  const sleep = config.sleepFn || defaultSleep;

  let lastResponse = null;
  let lastError = null;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    try {
      const res = await fetcher(url, options);
      if (!RETRYABLE_STATUSES.has(res.status) || attempt > maxRetries) {
        return res;
      }
      lastResponse = res;
      const delay = computeRetryDelayMs(res, attempt, baseDelayMs);
      await sleep(delay);
    } catch (err) {
      lastError = err;
      if (attempt > maxRetries) {
        throw err;
      }
      const delay = Math.min(baseDelayMs * Math.pow(2, attempt - 1), 8000);
      await sleep(delay);
    }
  }

  if (lastResponse) return lastResponse;
  throw lastError || new Error('Échec de requête Notion après plusieurs tentatives.');
}

/**
 * Vérifie la validité d'un token Notion via GET /v1/users/me et retourne l'identité du bot.
 * Permet de distinguer clairement HTTP 401 (clé invalide) de HTTP 404 (base non partagée).
 * @param {string} apiKey
 * @param {{ fetchFn?: Function, sleepFn?: Function }} [options={}]
 * @returns {Promise<{ ok: boolean, botId: string, botName: string, workspaceName: string }>}
 */
export async function verifyNotionToken(apiKey, options = {}) {
  const trimmed = String(apiKey || '').trim();
  if (!trimmed) {
    throw new Error('Clé API Notion manquante.');
  }

  const res = await notionFetchWithRetry(`${NOTION_API_URL}/users/me`, {
    method: 'GET',
    headers: buildNotionHeaders(trimmed)
  }, options);

  if (!res.ok) {
    const err = await res.json().catch(() => ({ message: res.statusText }));
    if (res.status === 401) {
      throw new Error('Clé API Notion invalide (401). Vérifiez votre token d\'intégration (ntn_... ou secret_...).');
    }
    throw new Error(`Erreur Notion (${res.status}): ${err.message || res.statusText}`);
  }

  const data = await res.json().catch(() => ({}));
  return {
    ok: true,
    botId: data.id || '',
    botName: data.name || data.bot?.owner?.workspace_name || 'Intégration Notion',
    workspaceName: data.bot?.workspace_name || ''
  };
}
