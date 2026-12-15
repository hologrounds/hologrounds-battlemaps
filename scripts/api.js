import { MODULE_ID, SETTINGS, WORKER_URL, getTierMeta } from "./constants.js";

/**
 * Generate a UUIDv4 even in insecure (non-HTTPS LAN IP) contexts where
 * `crypto.randomUUID` is unavailable.
 * @returns {string}
 */
function generateUuidV4() {
  if (globalThis.crypto?.randomUUID) {
    return globalThis.crypto.randomUUID();
  }
  if (globalThis.crypto?.getRandomValues) {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  return `hg-${foundry.utils.randomID(16)}-${Date.now().toString(36)}`;
}

/**
 * Return the persistent installation UUID for this client, creating one on first run.
 * @returns {Promise<string>}
 */
export async function getOrCreateClientUuid() {
  let uuid = game.settings.get(MODULE_ID, SETTINGS.CLIENT_UUID);
  if (!uuid) {
    uuid = generateUuidV4();
    await game.settings.set(MODULE_ID, SETTINGS.CLIENT_UUID, uuid);
  }
  return uuid;
}

/**
 * Rotate client UUID when logging out so the next Patreon login gets a fresh session slot.
 * @returns {Promise<string>}
 */
export async function resetSessionClient() {
  const nextUuid = generateUuidV4();
  await game.settings.set(MODULE_ID, SETTINGS.CLIENT_UUID, nextUuid);
  await setCachedAuth({
    connected: false,
    accessLevel: 0,
    fullName: null,
    tierDetails: [],
    checkedAt: Date.now(),
  });
  return nextUuid;
}

/**
 * Read locally cached auth status for synchronous UI rendering.
 */
export function getCachedAuth() {
  try {
    const raw = game.settings.get(MODULE_ID, SETTINGS.CACHED_AUTH);
    if (raw && typeof raw === "object") {
      return {
        connected: Boolean(raw.connected),
        accessLevel: Number(raw.accessLevel || 0),
        fullName: raw.fullName || null,
        tierDetails: Array.isArray(raw.tierDetails) ? raw.tierDetails : [],
        checkedAt: Number(raw.checkedAt || 0),
      };
    }
  } catch {
    // Setting not registered yet during early init
  }
  return {
    connected: false,
    accessLevel: 0,
    fullName: null,
    tierDetails: [],
    checkedAt: 0,
  };
}

/**
 * Persist auth status snapshot in client settings.
 * @param {object} auth
 */
export async function setCachedAuth(auth) {
  await game.settings.set(MODULE_ID, SETTINGS.CACHED_AUTH, {
    connected: Boolean(auth?.connected),
    accessLevel: Number(auth?.accessLevel || 0),
    fullName: auth?.fullName || null,
    tierDetails: Array.isArray(auth?.tierDetails) ? auth.tierDetails : [],
    checkedAt: Date.now(),
  });
}

/**
 * Build the Patreon OAuth start URL for a given client UUID.
 * @param {string} uuid
 * @returns {string}
 */
export function getPatreonStartUrl(uuid) {
  const url = new URL(`${WORKER_URL}/api/v1/auth/patreon/start`);
  url.searchParams.set("uuid", uuid);
  return url.toString();
}

/**
 * Query Worker for the current Patreon session status and update local cache.
 * @returns {Promise<object>}
 */
export async function fetchAuthStatus() {
  const uuid = await getOrCreateClientUuid();
  const url = new URL(`${WORKER_URL}/api/v1/auth/status`);
  url.searchParams.set("uuid", uuid);

  const resp = await fetch(url.toString(), { method: "GET", cache: "no-store" });
  if (!resp.ok) {
    throw new Error(`Auth status HTTP ${resp.status}`);
  }
  const data = await resp.json();
  await setCachedAuth(data);
  return data;
}

/**
 * Fetch the live map catalog from the Worker, respecting telemetry preference.
 * @returns {Promise<object>}
 */
export async function fetchCatalog() {
  const sendAnalytics = Boolean(game.settings.get(MODULE_ID, SETTINGS.SEND_ANALYTICS));
  const cached = getCachedAuth();
  const uuid = await getOrCreateClientUuid();

  const url = new URL(`${WORKER_URL}/api/v1/catalog`);
  if (cached.connected || sendAnalytics) {
    url.searchParams.set("uuid", uuid);
  }
  if (sendAnalytics && game.release?.generation) {
    url.searchParams.set("fv", String(game.release.generation));
  }

  const resp = await fetch(url.toString(), { method: "GET", cache: "no-store" });
  if (!resp.ok) {
    throw new Error(`Catalog HTTP ${resp.status}`);
  }
  const payload = await resp.json();
  if (payload?.user) {
    await setCachedAuth({
      ...cached,
      connected: Boolean(payload.user.connected),
      accessLevel: Number(payload.user.accessLevel || 0),
      fullName: payload.user.fullName || cached.fullName,
    });
  }
  return payload;
}

/**
 * Format human-readable tier label like "Wild Card ($8)".
 * @param {number} accessLevel
 * @returns {string}
 */
export function formatTierBadge(accessLevel) {
  const meta = getTierMeta(accessLevel);
  return `${meta.name} (${meta.price})`;
}

/**
 * Build Worker-proxied edge-cached preview thumbnail URL.
 * @param {string} previewPath e.g. "previews/modern-bar.webp"
 * @returns {string}
 */
export function getPreviewUrl(previewPath) {
  if (!previewPath) return "";
  const fileName = String(previewPath).split("/").pop();
  return `${WORKER_URL}/api/v1/preview/${encodeURIComponent(fileName)}?v=2`;
}

/**
 * Resolve allowed access levels for a variant format object.
 * @param {object|null|undefined} fmtObj
 * @returns {number[]}
 */
export function resolveAllowedTiers(fmtObj) {
  if (!fmtObj) return [];
  if (Array.isArray(fmtObj.allowedTiers)) {
    return fmtObj.allowedTiers.map(Number).sort((a, b) => a - b);
  }
  if (typeof fmtObj.tier === "number") {
    return [0, 1, 2, 3, 4].filter((id) => id >= fmtObj.tier);
  }
  return [];
}

/**
 * Format byte size cleanly (KB / MB).
 * @param {number} bytes
 * @returns {string}
 */
export function formatBytes(bytes) {
  const num = Number(bytes || 0);
  if (num <= 0) return "0 KB";
  if (num < 1024 * 1024) {
    return `${Math.max(1, Math.round(num / 1024))} KB`;
  }
  return `${(num / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Request presigned R2 download URLs for authorized variants of a map.
 * @param {string} mapId
 * @param {object} [opts]
 * @param {string[]|null} [opts.variants]
 * @param {string[]} [opts.formats]
 * @returns {Promise<{mapId:string, accessLevel:number, files:Array, denied:Array}>}
 */
export async function requestMapDownload(mapId, { variants = null, formats = ["static", "animated"] } = {}) {
  const sendAnalytics = Boolean(game.settings.get(MODULE_ID, SETTINGS.SEND_ANALYTICS));
  const uuid = await getOrCreateClientUuid();
  const payload = {
    uuid,
    variants,
    formats,
  };
  if (sendAnalytics && game.release?.generation) {
    payload.foundryVersion = String(game.release.generation);
  }

  const resp = await fetch(`${WORKER_URL}/api/v1/maps/${encodeURIComponent(mapId)}/download`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.error || `Download authorization failed (${resp.status})`);
  }
  return data;
}
