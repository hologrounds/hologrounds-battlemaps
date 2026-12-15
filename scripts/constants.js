export const MODULE_ID = "hologrounds-battlemaps";
export const SCENE_FLAG_SCOPE = "hologrounds";
export const WORKER_URL = "https://hologrounds-api.hologrounds.workers.dev";

export const SETTINGS = {
  CLIENT_UUID: "clientUuid",
  CACHED_AUTH: "cachedAuth",
  DOWNLOAD_PATH: "downloadPath",
  SHOW_SIDEBAR_BUTTON: "showSidebarButton",
  PREFERRED_FORMAT: "preferredFormat",
  AUTO_IMPORT_ROLLTABLES: "autoImportRollTables",
  SEND_ANALYTICS: "sendAnalytics",
};

export const ACCESS_TIERS = {
  0: { id: 0, name: "Free", shortName: "Free", price: "$0" },
  1: { id: 1, name: "Stranger", shortName: "Stranger", price: "$1" },
  2: { id: 2, name: "Bounty Hunter", shortName: "Bounty", price: "$3" },
  3: { id: 3, name: "Sheriff", shortName: "Sheriff", price: "$4" },
  4: { id: 4, name: "Wild Card", shortName: "Wild Card", price: "$8" },
};

/**
 * Resolve a display descriptor for an integer access level (0..4).
 * @param {number} level
 */
export function getTierMeta(level) {
  return ACCESS_TIERS[Number(level) || 0] || ACCESS_TIERS[0];
}

/**
 * Safely read a HoloGrounds flag from `flags.hologrounds` or `flags.hologrounds-battlemaps`
 * without triggering Foundry's package-scope validation error.
 * @param {object} doc
 * @param {string} key
 */
export function getHoloFlag(doc, key) {
  return doc?.flags?.[SCENE_FLAG_SCOPE]?.[key] ?? doc?.flags?.[MODULE_ID]?.[key];
}
