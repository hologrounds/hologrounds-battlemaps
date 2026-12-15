import { SCENE_FLAG_SCOPE } from "./constants.js";
import { HoloGalleryApp } from "./gallery-app.js";
import { postEncounterToChat, rollEncounterTable, switchSceneVariant } from "./scene-switcher.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

/**
 * Compact floating GM HUD for instant live variant switching & encounter rolling.
 */
export class HoloHudApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "hologrounds-hud",
    classes: ["hologrounds-app", "hologrounds-hud"],
    tag: "div",
    window: {
      title: "HOLO.Hud.Title",
      icon: "fa-solid fa-sliders",
      resizable: false,
    },
    position: {
      width: 360,
      height: "auto",
      top: 84,
      left: 112,
    },
    actions: {
      switchTab: HoloHudApp.#onSwitchTab,
      selectFormat: HoloHudApp.#onSelectFormat,
      selectGroup: HoloHudApp.#onSelectGroup,
      activateVariant: HoloHudApp.#onActivateVariant,
      openMapInGallery: HoloHudApp.#onOpenMapInGallery,
      openGallery: HoloHudApp.#onOpenGallery,
      selectEncounterTab: HoloHudApp.#onSelectEncounterTab,
      rollWhisper: HoloHudApp.#onRollWhisper,
      rollPublic: HoloHudApp.#onRollPublic,
      revealLastRoll: HoloHudApp.#onRevealLastRoll,
      whisperItem: HoloHudApp.#onWhisperItem,
      publicItem: HoloHudApp.#onPublicItem,
    },
  };

  static PARTS = {
    main: {
      template: "modules/hologrounds-battlemaps/templates/hud.hbs",
    },
  };

  #tab = "variants"; // "variants" | "encounters"
  #formatPreference = null; // "static" | "animated" | null
  #selectedGroup = null;
  #selectedEncounterIdx = 0;
  #lastSceneId = null;
  #lastRollResult = null;
  #busy = false;

  static open() {
    if (!game.user?.isGM) return null;
    const existing = foundry.applications.instances.get("hologrounds-hud");
    if (existing) {
      return existing.render({ force: true });
    }
    return new HoloHudApp().render({ force: true });
  }

  static toggle() {
    if (!game.user?.isGM) return null;
    const existing = foundry.applications.instances.get("hologrounds-hud");
    if (existing?.rendered) {
      return existing.close();
    }
    return HoloHudApp.open();
  }

  static refreshIfOpen() {
    const existing = foundry.applications.instances.get("hologrounds-hud");
    if (existing?.rendered) {
      existing.render({ force: true });
    }
  }

  static #syncControlButton(isOpen) {
    const btn = document.querySelector('#scene-controls button[data-control="hologrounds"]');
    if (btn) {
      btn.setAttribute("aria-pressed", String(Boolean(isOpen)));
    }
  }

  /** @override */
  _onRender(context, options) {
    super._onRender(context, options);
    HoloHudApp.#syncControlButton(true);
  }

  /** @override */
  _onClose(options) {
    HoloHudApp.#syncControlButton(false);
    super._onClose(options);
  }

  /** @override */
  async _prepareContext() {
    const scene = canvas?.scene || null;
    const hg = scene?.flags?.[SCENE_FLAG_SCOPE];

    if (scene?.id !== this.#lastSceneId) {
      this.#lastSceneId = scene?.id || null;
      this.#formatPreference = null;
      this.#selectedGroup = null;
      this.#selectedEncounterIdx = 0;
      this.#lastRollResult = null;
      if (this.#tab === "encounters" && (!hg?.encounters || !hg.encounters.length)) {
        this.#tab = "variants";
      }
    }

    if (!scene || !hg?.mapId) {
      return {
        hasScene: false,
        sceneName: scene?.name || "",
      };
    }

    const activeVariantKey = hg.activeVariant || hg.defaultVariant;
    const activeFormat = hg.activeFormat || "static";
    const desiredFormat = this.#formatPreference || activeFormat;
    const downloadedSet = new Set(Array.isArray(hg.downloaded) ? hg.downloaded : []);

    const allVariants = Object.entries(hg.variants || {}).map(([key, v]) => ({
      key,
      label: v.label || key,
      group: v.group || "",
      groupLabel: v.groupLabel || "",
      hasStatic: Boolean(v.static?.path),
      hasAnimated: Boolean(v.animated?.path),
      staticDownloaded: Boolean(v.static?.path) && (downloadedSet.size === 0 || downloadedSet.has(`${key}:static`)),
      animatedDownloaded: Boolean(v.animated?.path) && (downloadedSet.size === 0 || downloadedSet.has(`${key}:animated`)),
    }));

    // Build era groups if present
    const groupMap = new Map();
    for (const v of allVariants) {
      if (v.group && !groupMap.has(v.group)) {
        groupMap.set(v.group, v.groupLabel || v.group);
      }
    }
    const groups = [...groupMap.entries()].map(([key, label]) => ({ key, label }));
    const activeVarObj = allVariants.find((v) => v.key === activeVariantKey);
    const currentGroup =
      groups.find((g) => g.key === this.#selectedGroup)?.key ||
      (activeVarObj?.group && groups.find((g) => g.key === activeVarObj.group)?.key) ||
      groups[0]?.key ||
      "";

    const groupTabs = groups.map((g) => ({
      ...g,
      active: g.key === currentGroup,
    }));

    const filteredVariants = (
      currentGroup && groups.length > 1 ? allVariants.filter((v) => v.group === currentGroup) : allVariants
    )
      .filter((v) => (desiredFormat === "animated" ? v.hasAnimated : v.hasStatic))
      .sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base" }));

    const variantRows = filteredVariants.map((v) => {
      const isDownloaded = desiredFormat === "animated" ? v.animatedDownloaded : v.staticDownloaded;
      const isActive = isDownloaded && v.key === activeVariantKey && desiredFormat === activeFormat;

      return {
        ...v,
        isActive,
        canSwitch: isDownloaded,
        targetFormat: desiredFormat,
      };
    });

    const encounters = Array.isArray(hg.encounters) ? hg.encounters : [];
    const hasEncounters = encounters.length > 0;
    const encIdx = Math.min(this.#selectedEncounterIdx, Math.max(0, encounters.length - 1));
    const activeEncounter = encounters[encIdx] || null;
    const encounterTabs = encounters.map((enc, idx) => ({
      idx,
      label: enc.group ? `${enc.title} (${enc.group})` : enc.title,
      active: idx === encIdx,
    }));

    return {
      hasScene: true,
      mapId: hg.mapId,
      mapName: scene.name,
      activeVariantLabel: activeVarObj?.label || activeVariantKey,
      activeFormatLabel: activeFormat === "animated" ? "Animated" : "Static",
      desiredFormat,
      isStaticDesired: desiredFormat === "static",
      isAnimatedDesired: desiredFormat === "animated",
      tab: hasEncounters ? this.#tab : "variants",
      isVariantsTab: !hasEncounters || this.#tab === "variants",
      isEncountersTab: hasEncounters && this.#tab === "encounters",
      hasEncounters,
      hasGroupTabs: groupTabs.length > 1,
      groupTabs,
      variantRows,
      encounterTabs,
      hasMultipleEncounterTabs: encounterTabs.length > 1,
      activeEncounter,
      lastRoll: this.#lastRollResult,
      busy: this.#busy,
    };
  }

  static #onSwitchTab(_ev, target) {
    this.#tab = target.dataset.tab || "variants";
    this.render({ force: true });
  }

  static async #onSelectFormat(_ev, target) {
    const fmt = target.dataset.format;
    if (!fmt || this.#busy) return;
    this.#formatPreference = fmt;

    const scene = canvas?.scene;
    const activeKey = scene?.flags?.[SCENE_FLAG_SCOPE]?.activeVariant;
    if (scene && activeKey) {
      const hg = scene.flags?.[SCENE_FLAG_SCOPE];
      const downloaded = Array.isArray(hg?.downloaded) ? hg.downloaded : [];
      const canInstantSwitch =
        Boolean(hg?.variants?.[activeKey]?.[fmt]?.path) &&
        (downloaded.length === 0 || downloaded.includes(`${activeKey}:${fmt}`));

      if (canInstantSwitch && hg.activeFormat !== fmt) {
        await this.#runSwitch(scene, activeKey, fmt);
        return;
      }
    }
    this.render({ force: true });
  }

  static #onSelectGroup(_ev, target) {
    this.#selectedGroup = target.dataset.groupKey || null;
    this.render({ force: true });
  }

  static async #onActivateVariant(_ev, target) {
    if (this.#busy) return;
    const scene = canvas?.scene;
    if (!scene) return;
    const variantKey = target.dataset.variantKey;
    const format = target.dataset.format || this.#formatPreference || "static";
    if (!variantKey) return;

    await this.#runSwitch(scene, variantKey, format);
  }

  async #runSwitch(scene, variantKey, format) {
    this.#busy = true;
    await this.render({ force: true });
    try {
      const res = await switchSceneVariant(scene, { variantKey, format });
      if (!res.ok) {
        ui.notifications.warn(game.i18n.localize("HOLO.Hud.NotDownloadedWarn"));
        HoloGalleryApp.open(scene.flags?.[SCENE_FLAG_SCOPE]?.mapId || null);
      }
    } catch (err) {
      ui.notifications.error(`HoloGrounds: ${err.message}`);
    } finally {
      this.#busy = false;
      this.render({ force: true });
    }
  }

  static #onOpenMapInGallery(_ev, target) {
    const mapId = target.dataset.mapId || canvas?.scene?.flags?.[SCENE_FLAG_SCOPE]?.mapId || null;
    HoloGalleryApp.open(mapId);
  }

  static #onOpenGallery() {
    HoloGalleryApp.open();
  }

  static #onSelectEncounterTab(_ev, target) {
    this.#selectedEncounterIdx = Number(target.dataset.encIdx || 0);
    this.#lastRollResult = null;
    this.render({ force: true });
  }

  #getActiveEncounter() {
    const encounters = canvas?.scene?.flags?.[SCENE_FLAG_SCOPE]?.encounters || [];
    const idx = Math.min(this.#selectedEncounterIdx, Math.max(0, encounters.length - 1));
    return encounters[idx] || null;
  }

  static async #onRollWhisper() {
    const enc = this.#getActiveEncounter();
    if (!enc) return;
    const res = await rollEncounterTable(enc, {
      whisperToGM: true,
      mapName: canvas?.scene?.name || "",
    });
    if (res) {
      this.#lastRollResult = {
        total: res.total,
        title: res.item.title,
        text: res.item.text,
        encounterId: enc.id,
      };
      this.render({ force: true });
    }
  }

  static async #onRollPublic() {
    const enc = this.#getActiveEncounter();
    if (!enc) return;
    const res = await rollEncounterTable(enc, {
      whisperToGM: false,
      mapName: canvas?.scene?.name || "",
    });
    if (res) {
      this.#lastRollResult = {
        total: res.total,
        title: res.item.title,
        text: res.item.text,
        encounterId: enc.id,
      };
      this.render({ force: true });
    }
  }

  static async #onRevealLastRoll() {
    const enc = this.#getActiveEncounter();
    const last = this.#lastRollResult;
    if (!enc || !last) return;
    await postEncounterToChat({
      encounter: enc,
      item: { title: last.title, text: last.text },
      rollTotal: last.total,
      whisperToGM: false,
      mapName: canvas?.scene?.name || "",
    });
  }

  static async #onWhisperItem(_ev, target) {
    const enc = this.#getActiveEncounter();
    const idx = Number(target.dataset.itemIdx);
    const item = enc?.items?.[idx];
    if (!enc || !item) return;
    await postEncounterToChat({
      encounter: enc,
      item,
      rollTotal: item.roll,
      whisperToGM: true,
      mapName: canvas?.scene?.name || "",
    });
  }

  static async #onPublicItem(_ev, target) {
    const enc = this.#getActiveEncounter();
    const idx = Number(target.dataset.itemIdx);
    const item = enc?.items?.[idx];
    if (!enc || !item) return;
    await postEncounterToChat({
      encounter: enc,
      item,
      rollTotal: item.roll,
      whisperToGM: false,
      mapName: canvas?.scene?.name || "",
    });
  }
}
