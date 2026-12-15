import { MODULE_ID, SCENE_FLAG_SCOPE, SETTINGS, getHoloFlag } from "./constants.js";
import { getDownloadRoot } from "./downloader.js";

/**
 * Rewrite an asset path from canonical `hologrounds_maps/...` to either the
 * exact server/CDN path returned by FilePicker.upload or the user's downloadRoot.
 * @param {string|null|undefined} rawPath
 * @param {Map<string, string>} pathMap
 * @param {string} downloadRoot
 * @returns {string|null}
 */
export function rewriteAssetPath(rawPath, pathMap, downloadRoot) {
  if (!rawPath) return null;
  if (pathMap.has(rawPath)) {
    return pathMap.get(rawPath);
  }
  if (rawPath.startsWith("hologrounds_maps/")) {
    return `${downloadRoot}/${rawPath.slice("hologrounds_maps/".length)}`;
  }
  return rawPath;
}

function sanitizeEmbeddedDocs(items, { isV13, pathMap, downloadRoot, isSounds = false } = {}) {
  if (!Array.isArray(items)) return [];
  return items.map((doc) => {
    const clean = foundry.utils.deepClone(doc);
    delete clean._key;
    if (isV13 && "levels" in clean) {
      delete clean.levels;
    }
    if (isSounds && clean.path) {
      clean.path = rewriteAssetPath(clean.path, pathMap, downloadRoot);
    }
    return clean;
  });
}

function chooseInitialVariantFormat(variantsObj, downloadedTokens, defaultVariantKey, preferredFormat) {
  const tokens = [...downloadedTokens];
  if (defaultVariantKey) {
    if (downloadedTokens.has(`${defaultVariantKey}:${preferredFormat}`)) {
      return { variantKey: defaultVariantKey, format: preferredFormat };
    }
    const altFmt = preferredFormat === "animated" ? "static" : "animated";
    if (downloadedTokens.has(`${defaultVariantKey}:${altFmt}`)) {
      return { variantKey: defaultVariantKey, format: altFmt };
    }
  }
  if (tokens.length > 0) {
    const preferredMatch = tokens.find((t) => t.endsWith(`:${preferredFormat}`));
    const chosen = preferredMatch || tokens[0];
    const [variantKey, format] = chosen.split(":");
    return { variantKey, format };
  }
  return { variantKey: defaultVariantKey || Object.keys(variantsObj)[0], format: "static" };
}

/**
 * Normalize a scene.json template for the active Foundry version (v13 or v14)
 * and rewrite all asset paths to uploaded targets.
 */
export function prepareSceneData(rawScene, { pathMap, downloadRoot, downloadedTokens, mergedDownloaded }) {
  const isV13 = (game.release?.generation ?? 14) < 14;
  const preferredFormat = game.settings.get(MODULE_ID, SETTINGS.PREFERRED_FORMAT) || "animated";

  const scene = foundry.utils.deepClone(rawScene);
  delete scene._id;
  delete scene._stats;
  delete scene.sort;
  delete scene.folder;

  scene.thumb = rewriteAssetPath(scene.thumb, pathMap, downloadRoot);

  // Sanitize embedded collections
  for (const key of ["drawings", "tokens", "notes", "regions", "tiles", "templates"]) {
    if (Array.isArray(scene[key])) {
      scene[key] = sanitizeEmbeddedDocs(scene[key], { isV13, pathMap, downloadRoot });
    }
  }

  const hg = scene.flags?.[SCENE_FLAG_SCOPE];
  if (hg) {
    if (hg.basePreset) {
      hg.basePreset.lights = sanitizeEmbeddedDocs(hg.basePreset.lights, { isV13, pathMap, downloadRoot });
      hg.basePreset.walls = sanitizeEmbeddedDocs(hg.basePreset.walls, { isV13, pathMap, downloadRoot });
      hg.basePreset.sounds = sanitizeEmbeddedDocs(hg.basePreset.sounds, {
        isV13,
        pathMap,
        downloadRoot,
        isSounds: true,
      });
    }

    for (const vData of Object.values(hg.variants || {})) {
      if (vData.static?.path) {
        vData.static.path = rewriteAssetPath(vData.static.path, pathMap, downloadRoot);
      }
      if (vData.animated?.path) {
        vData.animated.path = rewriteAssetPath(vData.animated.path, pathMap, downloadRoot);
      }
      if (vData.override) {
        if (vData.override.lights) {
          vData.override.lights = sanitizeEmbeddedDocs(vData.override.lights, { isV13, pathMap, downloadRoot });
        }
        if (vData.override.walls) {
          vData.override.walls = sanitizeEmbeddedDocs(vData.override.walls, { isV13, pathMap, downloadRoot });
        }
        if (vData.override.sounds) {
          vData.override.sounds = sanitizeEmbeddedDocs(vData.override.sounds, {
            isV13,
            pathMap,
            downloadRoot,
            isSounds: true,
          });
        }
      }
    }

    const { variantKey, format } = chooseInitialVariantFormat(
      hg.variants || {},
      downloadedTokens,
      hg.defaultVariant,
      preferredFormat,
    );

    const activeVar = hg.variants?.[variantKey];
    const activeSrc =
      activeVar?.[format]?.path ||
      activeVar?.static?.path ||
      activeVar?.animated?.path ||
      rewriteAssetPath(scene.levels?.[0]?.background?.src || scene.background?.src, pathMap, downloadRoot);

    hg.activeVariant = variantKey;
    hg.activeFormat = format;
    hg.downloaded = [...(mergedDownloaded || downloadedTokens)];

    // Resolve initial lights/sounds/walls/darkness from selected variant or basePreset
    const base = hg.basePreset || {};
    const ov = activeVar?.override || {};
    scene.lights = foundry.utils.deepClone(ov.lights || base.lights || sanitizeEmbeddedDocs(scene.lights, { isV13, pathMap, downloadRoot }));
    scene.sounds = foundry.utils.deepClone(
      ov.sounds || base.sounds || sanitizeEmbeddedDocs(scene.sounds, { isV13, pathMap, downloadRoot, isSounds: true }),
    );
    scene.walls = foundry.utils.deepClone(ov.walls || base.walls || sanitizeEmbeddedDocs(scene.walls, { isV13, pathMap, downloadRoot }));
    if (scene.environment) {
      scene.environment.darknessLevel = ov.darknessLevel ?? base.darknessLevel ?? scene.environment.darknessLevel ?? 0;
    }

    if (isV13) {
      scene.background = { ...(scene.background || {}), src: activeSrc };
      delete scene.levels;
      delete scene.initialLevel;
      delete scene.shiftX;
      delete scene.shiftY;
      delete scene.transition;
      delete scene.templates;
    } else if (Array.isArray(scene.levels) && scene.levels[0]) {
      for (const lvl of scene.levels) {
        delete lvl._key;
      }
      scene.levels[0].background = { ...(scene.levels[0].background || {}), src: activeSrc };
    } else {
      scene.background = { ...(scene.background || {}), src: activeSrc };
    }
  }

  return scene;
}

async function getOrCreateFolder(name, type) {
  const existing = game.folders?.find((f) => f.type === type && f.name === name && !f.folder);
  if (existing) return existing;
  return Folder.create({ name, type });
}

/**
 * Optionally create Encounter Ideas RollTables inside the world if enabled in module settings.
 */
export async function syncEncounterRollTables(encounters = []) {
  if (!game.settings.get(MODULE_ID, SETTINGS.AUTO_IMPORT_ROLLTABLES)) return 0;
  if (!Array.isArray(encounters) || !encounters.length) return 0;

  const folder = await getOrCreateFolder("HoloGrounds Encounters", "RollTable");
  let createdCount = 0;

  for (const enc of encounters) {
    const existing = game.tables?.find(
      (t) => getHoloFlag(t, "encounterId") === enc.id,
    );
    if (existing) continue;

    const results = (enc.items || []).map((item) => ({
      type: "text",
      name: item.title || `Result ${item.roll}`,
      description: item.text || "",
      range: [Number(item.roll), Number(item.roll)],
      weight: 1,
    }));

    await RollTable.create({
      name: `HoloGrounds: ${enc.title}`,
      formula: enc.die || `1d${Math.max(1, results.length)}`,
      folder: folder?.id || null,
      replacement: true,
      displayRoll: true,
      results,
      flags: {
        [SCENE_FLAG_SCOPE]: {
          encounterId: enc.id,
        },
      },
    });
    createdCount += 1;
  }

  return createdCount;
}

/**
 * Import a downloaded map scene into the world, safely handling updates to existing scenes.
 */
export async function importOrUpdateScene({ rawScene, map, pathMap, downloadedTokens }) {
  const downloadRoot = getDownloadRoot();
  const existing = game.scenes?.find((s) => getHoloFlag(s, "mapId") === map.id) || null;

  let action = "create";
  if (existing) {
    action = await foundry.applications.api.DialogV2.wait({
      window: {
        title: game.i18n.format("HOLO.Importer.DialogTitle", { name: map.name }),
        icon: "fa-solid fa-map",
      },
      content: `<p>${game.i18n.format("HOLO.Importer.DialogBody", { name: map.name })}</p>`,
      rejectClose: false,
      buttons: [
        {
          action: "update",
          label: game.i18n.localize("HOLO.Importer.BtnUpdate"),
          icon: "fa-solid fa-arrows-rotate",
          default: true,
        },
        {
          action: "copy",
          label: game.i18n.localize("HOLO.Importer.BtnCopy"),
          icon: "fa-solid fa-copy",
        },
        {
          action: "replace",
          label: game.i18n.localize("HOLO.Importer.BtnReplace"),
          icon: "fa-solid fa-trash-can",
        },
        {
          action: "cancel",
          label: game.i18n.localize("HOLO.Auth.CancelWaiting"),
        },
      ],
    });

    if (!action || action === "cancel") {
      return { mode: "cancelled", scene: existing, tablesCreated: 0 };
    }
  }

  const prevDownloaded =
    action === "update" ? getHoloFlag(existing, "downloaded") || [] : [];
  const mergedDownloaded = new Set([...prevDownloaded, ...downloadedTokens]);

  const prepared = prepareSceneData(rawScene, {
    pathMap,
    downloadRoot,
    downloadedTokens,
    mergedDownloaded,
  });

  let sceneDoc;
  if (action === "update" && existing) {
    const isV13 = (game.release?.generation ?? 14) < 14;
    const updatePayload = {
      thumb: prepared.thumb,
      "environment.darknessLevel": prepared.environment?.darknessLevel ?? 0,
      [`flags.${SCENE_FLAG_SCOPE}`]: prepared.flags?.[SCENE_FLAG_SCOPE],
    };

    if (isV13) {
      updatePayload["background.src"] = prepared.background?.src;
    }

    await existing.update(updatePayload);

    if (!isV13 && Array.isArray(prepared.levels) && prepared.levels[0]) {
      const firstLvl = existing.levels?.sorted?.[0] || existing.levels?.contents?.[0];
      if (firstLvl) {
        await existing.updateEmbeddedDocuments("Level", [
          { _id: firstLvl.id, "background.src": prepared.levels[0].background?.src },
        ]);
      }
    }

    // Replace only HoloGrounds-managed lights, sounds, and walls; preserve manual GM items & tokens
    for (const [embeddedName, nextItems] of [
      ["AmbientLight", prepared.lights || []],
      ["AmbientSound", prepared.sounds || []],
      ["Wall", prepared.walls || []],
    ]) {
      const collection =
        embeddedName === "AmbientLight"
          ? existing.lights
          : embeddedName === "AmbientSound"
            ? existing.sounds
            : existing.walls;
      const managedIds = collection
        .filter((d) => getHoloFlag(d, "managed") === true)
        .map((d) => d.id);
      if (managedIds.length) {
        await existing.deleteEmbeddedDocuments(embeddedName, managedIds);
      }
      if (nextItems.length) {
        await existing.createEmbeddedDocuments(embeddedName, nextItems);
      }
    }

    sceneDoc = existing;
  } else {
    if (action === "replace" && existing) {
      await existing.delete();
    } else if (action === "copy") {
      prepared.name = `${prepared.name} (Copy)`;
    }

    const folder = await getOrCreateFolder("HoloGrounds", "Scene");
    prepared.folder = folder?.id || null;
    sceneDoc = await Scene.create(prepared);
  }

  const tablesCreated = await syncEncounterRollTables(
    prepared.flags?.[SCENE_FLAG_SCOPE]?.encounters || map.encounters || [],
  );

  return {
    mode: action,
    scene: sceneDoc,
    tablesCreated,
  };
}
