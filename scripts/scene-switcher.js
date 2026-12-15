import { SCENE_FLAG_SCOPE, getHoloFlag } from "./constants.js";

function sanitizeForCreate(docs) {
  return (docs || []).map((d) => {
    const clone = foundry.utils.deepClone(d);
    delete clone._id;
    delete clone._key;
    if ((game.release?.generation ?? 14) < 14 && "levels" in clone) {
      delete clone.levels;
    }
    clone.flags = clone.flags || {};
    clone.flags[SCENE_FLAG_SCOPE] = {
      ...(clone.flags[SCENE_FLAG_SCOPE] || {}),
      managed: true,
    };
    return clone;
  });
}

async function replaceManagedEmbedded(scene, embeddedName, collection, nextDocs) {
  const managedIds = collection
    .filter((d) => getHoloFlag(d, "managed") === true)
    .map((d) => d.id);
  if (managedIds.length) {
    await scene.deleteEmbeddedDocuments(embeddedName, managedIds);
  }
  const clean = sanitizeForCreate(nextDocs);
  if (clean.length) {
    await scene.createEmbeddedDocuments(embeddedName, clean);
  }
}

/**
 * Switch a HoloGrounds Scene to a target variant and format (`static` | `animated`)
 * on the fly without disturbing tokens, combat, fog, drawings, or manual GM edits.
 *
 * @param {Scene} scene
 * @param {object} opts
 * @param {string} opts.variantKey
 * @param {"static"|"animated"} opts.format
 */
export async function switchSceneVariant(scene, { variantKey, format }) {
  if (!scene) throw new Error("No active scene.");
  const hg = scene.flags?.[SCENE_FLAG_SCOPE];
  if (!hg?.mapId || !hg?.variants) {
    throw new Error("Active scene is not a HoloGrounds map.");
  }

  const variant = hg.variants[variantKey];
  if (!variant) {
    throw new Error(`Unknown variant "${variantKey}".`);
  }

  const fmtObj = variant[format];
  if (!fmtObj?.path) {
    return { ok: false, missingFormat: true, variantKey, format };
  }

  const downloaded = Array.isArray(hg.downloaded) ? hg.downloaded : [];
  if (downloaded.length > 0 && !downloaded.includes(`${variantKey}:${format}`)) {
    return { ok: false, notDownloaded: true, variantKey, format };
  }

  const prevKey = hg.activeVariant;
  const prevVariant = prevKey ? hg.variants[prevKey] : null;

  const base = hg.basePreset || {};
  const ov = variant.override || {};

  const nextDarkness = ov.darknessLevel ?? base.darknessLevel ?? 0;
  const nextLights = ov.lights ?? base.lights ?? [];
  const nextSounds = ov.sounds ?? base.sounds ?? [];
  const nextWalls = ov.walls ?? base.walls ?? [];

  const wallsChanged = Boolean(prevVariant?.override?.walls) || Boolean(ov.walls);

  const isV13 = (game.release?.generation ?? 14) < 14;
  const updateData = {
    "environment.darknessLevel": nextDarkness,
    [`flags.${SCENE_FLAG_SCOPE}.activeVariant`]: variantKey,
    [`flags.${SCENE_FLAG_SCOPE}.activeFormat`]: format,
  };

  if (isV13) {
    updateData["background.src"] = fmtObj.path;
  }

  await scene.update(updateData, { animateDarkness: 900 });

  if (!isV13) {
    const firstLvl = scene.levels?.sorted?.[0] || scene.levels?.contents?.[0];
    if (firstLvl) {
      await scene.updateEmbeddedDocuments("Level", [
        { _id: firstLvl.id, "background.src": fmtObj.path },
      ]);
    }
  }

  await Promise.all([
    replaceManagedEmbedded(scene, "AmbientLight", scene.lights, nextLights),
    replaceManagedEmbedded(scene, "AmbientSound", scene.sounds, nextSounds),
    wallsChanged
      ? replaceManagedEmbedded(scene, "Wall", scene.walls, nextWalls)
      : Promise.resolve(),
  ]);

  return { ok: true, variantKey, format, src: fmtObj.path };
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Render an Encounter Ideas card into Foundry chat (whispered to GM by default,
 * with a button allowing the GM to reveal it to all players).
 */
export async function postEncounterToChat({
  encounter,
  item,
  rollTotal = null,
  whisperToGM = true,
  mapName = "",
}) {
  const speakerName = mapName ? `HoloGrounds — ${mapName}` : "HoloGrounds";
  const rollBadge = rollTotal !== null ? `<span class="hg-chat-roll">${rollTotal}</span>` : "";
  const revealBtn = whisperToGM
    ? `<button type="button" class="hg-chat-reveal-btn" data-hg-reveal-encounter>
         <i class="fa-solid fa-eye"></i> ${game.i18n.localize("HOLO.Hud.ShowToPlayers")}
       </button>`
    : "";

  const content = `
    <div class="hg-chat-encounter">
      <div class="hg-chat-enc-head">
        <strong><i class="fa-solid fa-dice-d20"></i> ${escapeHtml(encounter.title)}</strong>
        <span class="hg-chat-die">${escapeHtml(encounter.die || "1d4")}</span>
      </div>
      <div class="hg-chat-enc-item">
        <div class="hg-chat-enc-title">${rollBadge} <strong>${escapeHtml(item.title)}</strong></div>
        <p>${escapeHtml(item.text)}</p>
      </div>
      ${revealBtn}
    </div>
  `;

  const whisper = whisperToGM ? ChatMessage.getWhisperRecipients("GM").map((u) => u.id) : [];

  return ChatMessage.create({
    speaker: { alias: speakerName },
    content,
    whisper,
    flags: {
      [SCENE_FLAG_SCOPE]: {
        encounterRevealPayload: {
          title: encounter.title,
          die: encounter.die || "1d4",
          rollTotal,
          itemTitle: item.title,
          itemText: item.text,
          mapName,
        },
      },
    },
  });
}

/**
 * Roll the encounter die and post the result to Foundry chat.
 */
export async function rollEncounterTable(encounter, { whisperToGM = true, mapName = "" } = {}) {
  const items = Array.isArray(encounter?.items) ? encounter.items : [];
  if (!items.length) return null;

  const formula = encounter.die || `1d${items.length}`;
  const roll = await new Roll(formula).evaluate();
  const total = roll.total;
  const matched =
    items.find((it) => Number(it.roll) === total) ||
    items[Math.max(0, Math.min(items.length - 1, total - 1))];

  await postEncounterToChat({
    encounter,
    item: matched,
    rollTotal: total,
    whisperToGM,
    mapName,
  });

  return { roll, total, item: matched };
}
