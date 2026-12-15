import {
  fetchCatalog,
  formatBytes,
  getCachedAuth,
  getPreviewUrl,
  requestMapDownload,
  resolveAllowedTiers,
} from "./api.js";
import { HoloAuthApp } from "./auth-app.js";
import { MODULE_ID, SCENE_FLAG_SCOPE, SETTINGS, getHoloFlag, getTierMeta } from "./constants.js";
import { downloadAndUploadAssets } from "./downloader.js";
import { importOrUpdateScene } from "./importer.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const TAG_ORDER = [
  "Modern",
  "Sci-Fi",
  "Wild West",
  "Post-Apoc",
  "Cyberpunk",
  "Fantasy",
  "Horror",
  "Urban",
  "Interior",
  "Underground",
  "Desert",
  "Forest",
  "Ocean",
  "Ruins",
  "Vehicle",
  "Chase",
];

/**
 * HoloGrounds Cloud Map Gallery & Inspector (ApplicationV2).
 */
export class HoloGalleryApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "hologrounds-gallery",
    classes: ["hologrounds-app", "hologrounds-gallery"],
    tag: "div",
    window: {
      title: "HOLO.GalleryTitle",
      icon: "fa-solid fa-map-location-dot",
      resizable: true,
    },
    position: {
      width: 1080,
      height: 740,
    },
    actions: {
      openAuth: HoloGalleryApp.#onOpenAuth,
      refreshCatalog: HoloGalleryApp.#onRefreshCatalog,
      selectCategory: HoloGalleryApp.#onSelectCategory,
      toggleTag: HoloGalleryApp.#onToggleTag,
      toggleUnlockedOnly: HoloGalleryApp.#onToggleUnlockedOnly,
      toggleInWorldOnly: HoloGalleryApp.#onToggleInWorldOnly,
      clearFilters: HoloGalleryApp.#onClearFilters,
      selectMap: HoloGalleryApp.#onSelectMap,
      selectGroupPreview: HoloGalleryApp.#onSelectGroupPreview,
      selectEncounterTab: HoloGalleryApp.#onSelectEncounterTab,
      selectAllUnlocked: HoloGalleryApp.#onSelectAllUnlocked,
      selectStaticOnly: HoloGalleryApp.#onSelectStaticOnly,
      selectAnimatedOnly: HoloGalleryApp.#onSelectAnimatedOnly,
      clearVariantSelection: HoloGalleryApp.#onClearVariantSelection,
      downloadSelected: HoloGalleryApp.#onDownloadSelected,
      cancelDownload: HoloGalleryApp.#onCancelDownload,
      retryFailed: HoloGalleryApp.#onRetryFailed,
      dismissDownloadError: HoloGalleryApp.#onDismissDownloadError,
    },
  };

  static PARTS = {
    main: {
      template: "modules/hologrounds-battlemaps/templates/gallery.hbs",
    },
  };

  #catalog = null;
  #user = null;
  #loading = false;
  #loadError = "";
  #search = "";
  #category = "All";
  #selectedTags = new Set();
  #unlockedOnly = false;
  #inWorldOnly = false;
  #selectedMapId = null;
  #selectedGroupKey = null;
  #previewVariantKey = null;
  #selectedEncounterIdx = 0;
  #variantSelection = new Map(); // mapId -> Set<"variantKey:fmt">
  #gridScrollTop = 0;
  #inspectorScrollTop = 0;
  #downloadState = null;
  #downloadAbort = null;
  #lastJobContext = null;

  /**
   * Open or focus the singleton Map Gallery window, optionally jumping to a map ID.
   * @param {string|null} [initialMapId=null]
   */
  static async open(initialMapId = null) {
    const existing = foundry.applications.instances.get("hologrounds-gallery");
    if (existing) {
      if (initialMapId) existing.focusMap(initialMapId);
      return existing.render({ force: true });
    }
    const app = new HoloGalleryApp();
    if (initialMapId) app.focusMap(initialMapId);
    app.render({ force: true });
    app.ensureCatalogLoaded();
    return app;
  }

  /**
   * Select a specific map in the gallery inspector (resetting filters so it is visible).
   * @param {string} mapId
   */
  focusMap(mapId) {
    this.#category = "All";
    this.#selectedTags.clear();
    this.#unlockedOnly = false;
    this.#inWorldOnly = false;
    this.#search = "";
    this.#selectedMapId = mapId;
    this.#selectedGroupKey = null;
    this.#previewVariantKey = null;
    this.#selectedEncounterIdx = 0;
  }

  /**
   * Reload catalog after Patreon login/logout or manual refresh.
   */
  async ensureCatalogLoaded(force = false) {
    if (this.#loading) return;
    if (this.#catalog && !force) return;

    this.#loading = true;
    this.#loadError = "";
    this.render({ force: true });

    try {
      const data = await fetchCatalog();
      this.#catalog = data.catalog;
      this.#user = data.user;
      if (!this.#selectedMapId && this.#catalog?.maps?.length) {
        this.#selectedMapId = this.#catalog.maps[0].id;
      }
    } catch (err) {
      this.#loadError = err.message || "Failed to load catalog";
    } finally {
      this.#loading = false;
      this.render({ force: true });
    }
  }

  #getAccessLevel() {
    return Number(this.#user?.accessLevel ?? getCachedAuth().accessLevel ?? 0);
  }

  #analyzeMap(map, accessLevel) {
    const variants = Array.isArray(map.variants) ? map.variants : [];
    let hasFree = false;
    let unlockedVariants = 0;
    let minTierRequired = 4;

    const evaluatedVariants = variants.map((v) => {
      const staticAllowed = resolveAllowedTiers(v.static);
      const animatedAllowed = resolveAllowedTiers(v.animated);
      if (staticAllowed.includes(0) || animatedAllowed.includes(0)) hasFree = true;
      for (const lvl of [...staticAllowed, ...animatedAllowed]) {
        if (lvl < minTierRequired) minTierRequired = lvl;
      }
      const isStaticUnlocked = staticAllowed.includes(accessLevel);
      const isAnimatedUnlocked = animatedAllowed.includes(accessLevel);
      if (isStaticUnlocked || isAnimatedUnlocked) unlockedVariants += 1;

      const staticMin = staticAllowed.length ? Math.min(...staticAllowed) : null;
      const animatedMin = animatedAllowed.length ? Math.min(...animatedAllowed) : null;

      return {
        key: v.key,
        label: v.label || v.key,
        group: v.group || "",
        groupLabel: v.groupLabel || "",
        previewUrl: v.preview ? getPreviewUrl(v.preview) : getPreviewUrl(map.preview),
        hasStatic: Boolean(v.static),
        hasAnimated: Boolean(v.animated),
        staticSize: v.static ? formatBytes(v.static.size) : "",
        animatedSize: v.animated ? formatBytes(v.animated.size) : "",
        staticBytes: Number(v.static?.size || 0),
        animatedBytes: Number(v.animated?.size || 0),
        isStaticUnlocked,
        isAnimatedUnlocked,
        staticRequiredLabel: staticMin !== null ? getTierMeta(staticMin).shortName : "",
        animatedRequiredLabel: animatedMin !== null ? getTierMeta(animatedMin).shortName : "",
      };
    });

    evaluatedVariants.sort((a, b) => {
      const ga = a.group === "normal" ? "" : a.groupLabel || a.group || "";
      const gb = b.group === "normal" ? "" : b.groupLabel || b.group || "";
      const gCmp = ga.localeCompare(gb, "en", { sensitivity: "base" });
      if (gCmp !== 0) return gCmp;
      return a.label.localeCompare(b.label, "en", { sensitivity: "base" });
    });

    const inWorldScene =
      game.scenes?.find((s) => getHoloFlag(s, "mapId") === map.id) || null;
    const isLocked = unlockedVariants === 0;
    const isPartial = unlockedVariants > 0 && unlockedVariants < evaluatedVariants.length;
    const minTierMeta = getTierMeta(minTierRequired);
    const encCount = Array.isArray(map.encounters) ? map.encounters.length : 0;

    return {
      ...map,
      previewUrl: getPreviewUrl(map.preview),
      evaluatedVariants,
      variantsCount: evaluatedVariants.length,
      unlockedVariants,
      hasFree,
      isLocked,
      isPartial,
      isFullyUnlocked: !isLocked && !isPartial,
      minTierRequired,
      minTierLabel: minTierMeta.shortName,
      inWorldScene,
      inWorldSceneId: inWorldScene?.id || null,
      encountersCount: encCount,
      hasEncounters: encCount > 0,
      hasGroupMerge: Boolean(map.groupPreviews && Object.keys(map.groupPreviews).length > 1),
      searchBlob: [
        map.name,
        ...(map.tags || []),
        ...evaluatedVariants.map((v) => `${v.label} ${v.groupLabel}`),
      ]
        .join(" ")
        .toLowerCase(),
    };
  }

  #getOrInitSelection(analyzedMap) {
    if (!analyzedMap) return new Set();
    if (this.#variantSelection.has(analyzedMap.id)) {
      return this.#variantSelection.get(analyzedMap.id);
    }
    const sel = new Set();
    const pref = game.settings.get(MODULE_ID, SETTINGS.PREFERRED_FORMAT) || "animated";
    for (const v of analyzedMap.evaluatedVariants) {
      if (pref === "animated" && v.isAnimatedUnlocked) {
        sel.add(`${v.key}:animated`);
      } else if (v.isStaticUnlocked) {
        sel.add(`${v.key}:static`);
      } else if (v.isAnimatedUnlocked) {
        sel.add(`${v.key}:animated`);
      }
    }
    this.#variantSelection.set(analyzedMap.id, sel);
    return sel;
  }

  #computeSelectionStats(analyzedMap, sel) {
    if (!analyzedMap) return { filesCount: 0, totalBytes: 0, totalLabel: "0 KB" };
    let filesCount = 0;
    let totalBytes = 0;
    for (const v of analyzedMap.evaluatedVariants) {
      if (v.isStaticUnlocked && sel.has(`${v.key}:static`)) {
        filesCount += 1;
        totalBytes += v.staticBytes;
      }
      if (v.isAnimatedUnlocked && sel.has(`${v.key}:animated`)) {
        filesCount += 1;
        totalBytes += v.animatedBytes;
      }
    }
    return {
      filesCount,
      totalBytes,
      totalLabel: formatBytes(totalBytes),
    };
  }

  /** @override */
  async _prepareContext() {
    const auth = getCachedAuth();
    const accessLevel = this.#getAccessLevel();
    const tierMeta = getTierMeta(accessLevel);

    if (this.#loading && !this.#catalog) {
      return {
        loading: true,
        connected: auth.connected,
        fullName: auth.fullName || null,
        accessLevel,
        tierBadge: `${tierMeta.name} (${tierMeta.price})`,
      };
    }

    if (this.#loadError && !this.#catalog) {
      return {
        loadError: this.#loadError,
        connected: auth.connected,
        fullName: auth.fullName || null,
        accessLevel,
        tierBadge: `${tierMeta.name} (${tierMeta.price})`,
      };
    }

    const rawMaps = this.#catalog?.maps || [];
    const analyzedMaps = rawMaps.map((m) => this.#analyzeMap(m, accessLevel));

    // Build clean top-level view pills (All / Free) without historical Part 1..6 clutter
    const categories = [
      {
        id: "All",
        label: game.i18n.localize("HOLO.Gallery.CatAll"),
        count: analyzedMaps.length,
        active: this.#category === "All",
      },
      {
        id: "Free",
        label: game.i18n.localize("HOLO.Gallery.CatFree"),
        count: analyzedMaps.filter((m) => m.hasFree).length,
        active: this.#category === "Free",
      },
    ];

    // Build tag chips
    const presentTags = new Set(analyzedMaps.flatMap((m) => m.tags || []));
    const orderedTags = [
      ...TAG_ORDER.filter((t) => presentTags.has(t)),
      ...[...presentTags].filter((t) => !TAG_ORDER.includes(t)).sort(),
    ];
    const tags = orderedTags.map((tag) => ({
      name: tag,
      active: this.#selectedTags.has(tag),
    }));

    // Structural filter (search is applied both here AND live in DOM without re-render)
    const searchLower = this.#search.trim().toLowerCase();
    const structFiltered = analyzedMaps.filter((m) => {
      if (this.#category === "Free" && !m.hasFree) return false;
      if (this.#unlockedOnly && m.isLocked) return false;
      if (this.#inWorldOnly && !m.inWorldScene) return false;
      for (const t of this.#selectedTags) {
        if (!(m.tags || []).includes(t)) return false;
      }
      return true;
    });

    const visibleMaps = structFiltered.map((m) => ({
      ...m,
      matchesSearch: !searchLower || m.searchBlob.includes(searchLower),
      selected: m.id === this.#selectedMapId,
    }));

    const shownCount = visibleMaps.filter((m) => m.matchesSearch).length;

    // Resolve inspector map
    let selectedMap =
      analyzedMaps.find((m) => m.id === this.#selectedMapId) ||
      visibleMaps.find((m) => m.matchesSearch) ||
      visibleMaps[0] ||
      null;

    let inspector = null;
    if (selectedMap) {
      const selSet = this.#getOrInitSelection(selectedMap);
      const stats = this.#computeSelectionStats(selectedMap, selSet);

      const groupEntries = selectedMap.groupPreviews
        ? Object.entries(selectedMap.groupPreviews).map(([key, prevPath]) => {
            const matchedVar = selectedMap.evaluatedVariants.find((v) => v.group === key);
            return {
              key,
              label: matchedVar?.groupLabel || key,
              previewUrl: getPreviewUrl(prevPath),
            };
          })
        : [];

      const activeGroupKey =
        groupEntries.find((g) => g.key === this.#selectedGroupKey)?.key || groupEntries[0]?.key || "";
      const previewChoices = selectedMap.evaluatedVariants
        .map((v) => ({
          key: v.key,
          label: v.groupLabel ? `${v.label} (${v.groupLabel})` : v.label,
          previewUrl: v.previewUrl,
          group: v.group,
        }))
        .sort((a, b) => a.label.localeCompare(b.label, "en", { sensitivity: "base" }));
      const explicitChoice = previewChoices.find((c) => c.key === this.#previewVariantKey) || null;
      const defaultChoice =
        previewChoices.find((c) => c.key === selectedMap.defaultVariant) || previewChoices[0] || null;

      let activePreviewUrl = selectedMap.previewUrl;
      let activePreviewKey = defaultChoice?.key || "";
      if (explicitChoice) {
        activePreviewUrl = explicitChoice.previewUrl;
        activePreviewKey = explicitChoice.key;
      } else if (this.#selectedGroupKey && groupEntries.find((g) => g.key === activeGroupKey)) {
        activePreviewUrl = groupEntries.find((g) => g.key === activeGroupKey).previewUrl;
        const firstInGroup = previewChoices.find((c) => c.group === activeGroupKey);
        if (firstInGroup) activePreviewKey = firstInGroup.key;
      }

      const previewOptions = previewChoices.map((c) => ({
        ...c,
        selected: c.key === activePreviewKey,
      }));

      const variants = selectedMap.evaluatedVariants.map((v) => ({
        ...v,
        staticChecked: v.isStaticUnlocked && selSet.has(`${v.key}:static`),
        animatedChecked: v.isAnimatedUnlocked && selSet.has(`${v.key}:animated`),
      }));

      const encounters = Array.isArray(selectedMap.encounters) ? selectedMap.encounters : [];
      const encIdx = Math.min(this.#selectedEncounterIdx, Math.max(0, encounters.length - 1));
      const activeEncounter = encounters[encIdx] || null;
      const encounterTabs = encounters.map((enc, idx) => ({
        idx,
        label: enc.group ? `${enc.title} (${enc.group})` : enc.title,
        active: idx === encIdx,
      }));

      inspector = {
        ...selectedMap,
        activePreviewUrl,
        previewOptions,
        hasPreviewOptions: previewOptions.length > 1,
        groupTabs: groupEntries.map((g) => ({ ...g, active: g.key === activeGroupKey })),
        hasGroupTabs: groupEntries.length > 1,
        variants,
        audioCount: (selectedMap.audioFiles || []).length,
        selectionFilesCount: stats.filesCount,
        selectionSizeLabel: stats.totalLabel,
        hasSelection: stats.filesCount > 0,
        encounterTabs,
        hasMultipleEncounterTabs: encounterTabs.length > 1,
        activeEncounter,
      };
    }

    return {
      loading: this.#loading,
      loadError: this.#loadError,
      connected: auth.connected,
      fullName: auth.fullName || null,
      accessLevel,
      tierBadge: `${tierMeta.name} (${tierMeta.price})`,
      search: this.#search,
      categories,
      tags,
      unlockedOnly: this.#unlockedOnly,
      inWorldOnly: this.#inWorldOnly,
      hasActiveFilters:
        Boolean(searchLower) ||
        this.#category !== "All" ||
        this.#selectedTags.size > 0 ||
        this.#unlockedOnly ||
        this.#inWorldOnly,
      totalCount: analyzedMaps.length,
      shownCount,
      maps: visibleMaps,
      inspector,
      downloadState: this.#downloadState,
    };
  }

  /** @override */
  _onClose(options) {
    this.#downloadAbort?.abort();
    super._onClose(options);
  }

  /** @override */
  _onRender(context, options) {
    super._onRender(context, options);
    const root = this.element;
    if (!root) return;

    const gridPane = root.querySelector(".hg-grid-pane");
    if (gridPane) {
      gridPane.scrollTop = this.#gridScrollTop;
      gridPane.addEventListener(
        "scroll",
        () => {
          this.#gridScrollTop = gridPane.scrollTop;
        },
        { passive: true },
      );
    }

    const inspPane = root.querySelector(".hg-inspector-pane");
    if (inspPane) {
      inspPane.scrollTop = this.#inspectorScrollTop;
      inspPane.addEventListener(
        "scroll",
        () => {
          this.#inspectorScrollTop = inspPane.scrollTop;
        },
        { passive: true },
      );
    }

    // Live instant search filtering without re-rendering (keeps cursor & focus)
    const searchInput = root.querySelector(".hg-search-input");
    if (searchInput) {
      searchInput.addEventListener("input", (ev) => {
        this.#search = ev.target.value || "";
        this.#applySearchDomFilter();
      });
    }

    // Track variant preview dropdown changes instantly without full re-render
    const previewSelect = root.querySelector(".hg-preview-select");
    if (previewSelect) {
      previewSelect.addEventListener("change", () => {
        const opt = previewSelect.selectedOptions?.[0];
        this.#previewVariantKey = previewSelect.value || null;
        const nextUrl = opt?.dataset?.previewUrl;
        const heroImg = root.querySelector(".hg-insp-hero img");
        if (heroImg && nextUrl) {
          heroImg.src = nextUrl;
        }
        const nextGroup = opt?.dataset?.group || "";
        if (nextGroup) {
          this.#selectedGroupKey = nextGroup;
          root.querySelectorAll(".hg-group-tab").forEach((btn) => {
            btn.classList.toggle("is-active", btn.dataset.groupKey === nextGroup);
          });
        }
      });
    }

    // Track variant selection checkboxes in memory & update Download button stats live
    root.querySelectorAll(".hg-var-chk").forEach((chk) => {
      chk.addEventListener("change", () => {
        const mapId = chk.dataset.mapId;
        const key = chk.dataset.varKey;
        const fmt = chk.dataset.fmt;
        const map = (this.#catalog?.maps || []).find((m) => m.id === mapId);
        if (!map) return;
        const analyzed = this.#analyzeMap(map, this.#getAccessLevel());
        const selSet = this.#getOrInitSelection(analyzed);
        const token = `${key}:${fmt}`;
        if (chk.checked) selSet.add(token);
        else selSet.delete(token);

        const stats = this.#computeSelectionStats(analyzed, selSet);
        const dlBtn = root.querySelector('[data-action="downloadSelected"]');
        if (dlBtn) {
          dlBtn.disabled = stats.filesCount === 0;
          const labelSpan = dlBtn.querySelector(".hg-dl-stats");
          if (labelSpan) {
            labelSpan.textContent =
              stats.filesCount > 0 ? `(${stats.filesCount} • ${stats.totalLabel})` : "";
          }
        }
      });
    });
  }

  #applySearchDomFilter() {
    const root = this.element;
    if (!root) return;
    const q = this.#search.trim().toLowerCase();
    let visible = 0;
    root.querySelectorAll(".hg-map-card").forEach((card) => {
      const hay = card.dataset.search || "";
      const match = !q || hay.includes(q);
      card.classList.toggle("hg-hidden", !match);
      if (match) visible += 1;
    });
    const counter = root.querySelector(".hg-shown-num");
    if (counter) counter.textContent = String(visible);
    const emptyMsg = root.querySelector(".hg-empty-grid");
    if (emptyMsg) emptyMsg.classList.toggle("hg-hidden", visible > 0);
  }

  static #onOpenAuth() {
    HoloAuthApp.open();
  }

  static #onRefreshCatalog() {
    this.ensureCatalogLoaded(true);
  }

  static #onSelectCategory(_ev, target) {
    this.#category = target.dataset.category || "All";
    this.#gridScrollTop = 0;
    this.render({ force: true });
  }

  static #onToggleTag(_ev, target) {
    const tag = target.dataset.tag;
    if (!tag) return;
    if (this.#selectedTags.has(tag)) this.#selectedTags.delete(tag);
    else this.#selectedTags.add(tag);
    this.#gridScrollTop = 0;
    this.render({ force: true });
  }

  static #onToggleUnlockedOnly() {
    this.#unlockedOnly = !this.#unlockedOnly;
    this.#gridScrollTop = 0;
    this.render({ force: true });
  }

  static #onToggleInWorldOnly() {
    this.#inWorldOnly = !this.#inWorldOnly;
    this.#gridScrollTop = 0;
    this.render({ force: true });
  }

  static #onClearFilters() {
    this.#search = "";
    this.#category = "All";
    this.#selectedTags.clear();
    this.#unlockedOnly = false;
    this.#inWorldOnly = false;
    this.#gridScrollTop = 0;
    this.render({ force: true });
  }

  static #onSelectMap(_ev, target) {
    const mapId = target.dataset.mapId;
    if (!mapId) return;
    this.#gridScrollTop = this.element?.querySelector(".hg-grid-pane")?.scrollTop ?? this.#gridScrollTop;
    this.#inspectorScrollTop = 0;
    this.#selectedMapId = mapId;
    this.#selectedGroupKey = null;
    this.#previewVariantKey = null;
    this.#selectedEncounterIdx = 0;
    this.render({ force: true });
  }

  static #onSelectGroupPreview(_ev, target) {
    this.#gridScrollTop = this.element?.querySelector(".hg-grid-pane")?.scrollTop ?? this.#gridScrollTop;
    this.#inspectorScrollTop =
      this.element?.querySelector(".hg-inspector-pane")?.scrollTop ?? this.#inspectorScrollTop;
    this.#selectedGroupKey = target.dataset.groupKey || null;
    this.#previewVariantKey = null;
    this.render({ force: true });
  }

  static #onSelectEncounterTab(_ev, target) {
    this.#gridScrollTop = this.element?.querySelector(".hg-grid-pane")?.scrollTop ?? this.#gridScrollTop;
    this.#inspectorScrollTop =
      this.element?.querySelector(".hg-inspector-pane")?.scrollTop ?? this.#inspectorScrollTop;
    this.#selectedEncounterIdx = Number(target.dataset.encIdx || 0);
    this.render({ force: true });
  }

  #selectFormatPreset(mode) {
    this.#gridScrollTop = this.element?.querySelector(".hg-grid-pane")?.scrollTop ?? this.#gridScrollTop;
    this.#inspectorScrollTop =
      this.element?.querySelector(".hg-inspector-pane")?.scrollTop ?? this.#inspectorScrollTop;
    const raw = (this.#catalog?.maps || []).find((m) => m.id === this.#selectedMapId);
    if (!raw) return;
    const map = this.#analyzeMap(raw, this.#getAccessLevel());
    const sel = new Set();
    for (const v of map.evaluatedVariants) {
      if ((mode === "all" || mode === "static") && v.isStaticUnlocked) {
        sel.add(`${v.key}:static`);
      }
      if ((mode === "all" || mode === "animated") && v.isAnimatedUnlocked) {
        sel.add(`${v.key}:animated`);
      }
    }
    this.#variantSelection.set(map.id, sel);
    this.render({ force: true });
  }

  static #onSelectAllUnlocked() {
    this.#selectFormatPreset("all");
  }

  static #onSelectStaticOnly() {
    this.#selectFormatPreset("static");
  }

  static #onSelectAnimatedOnly() {
    this.#selectFormatPreset("animated");
  }

  static #onClearVariantSelection() {
    this.#selectFormatPreset("none");
  }

  static #onDownloadSelected() {
    if (this.#downloadState?.active) return;
    const raw = (this.#catalog?.maps || []).find((m) => m.id === this.#selectedMapId);
    if (!raw) return;
    const map = this.#analyzeMap(raw, this.#getAccessLevel());
    const sel = this.#getOrInitSelection(map);
    if (!sel.size) return;
    this.#executeDownloadJob(map, sel);
  }

  static #onCancelDownload() {
    this.#downloadAbort?.abort();
  }

  static #onRetryFailed() {
    if (this.#downloadState?.active || !this.#lastJobContext) return;
    this.#executeRetryJob();
  }

  static #onDismissDownloadError() {
    this.#downloadState = null;
    this.#lastJobContext = null;
    this.render({ force: true });
  }

  #getPhaseLabel(phase) {
    const keyMap = {
      authorizing: "HOLO.Downloader.PhaseAuthorizing",
      checking: "HOLO.Downloader.PhaseChecking",
      downloading: "HOLO.Downloader.PhaseDownloading",
      uploading: "HOLO.Downloader.PhaseUploading",
      importing: "HOLO.Downloader.PhaseImporting",
    };
    return game.i18n.localize(keyMap[phase] || "HOLO.Downloader.PhaseDownloading");
  }

  #updateProgressDom(progress) {
    const pct = progress.total > 0 ? Math.min(100, Math.round((progress.completed / progress.total) * 100)) : 0;
    this.#downloadState = {
      ...(this.#downloadState || {}),
      active: true,
      hasFailed: false,
      phase: progress.phase,
      phaseLabel: this.#getPhaseLabel(progress.phase),
      completed: progress.completed,
      total: progress.total,
      pct,
      currentFile: progress.currentFile || "",
    };

    const root = this.element;
    if (!root) return;
    const phaseEl = root.querySelector(".hg-progress-phase");
    const numsEl = root.querySelector(".hg-progress-nums");
    const fillEl = root.querySelector(".hg-progress-fill");
    const fileEl = root.querySelector(".hg-progress-file");
    if (phaseEl) phaseEl.textContent = this.#downloadState.phaseLabel;
    if (numsEl) numsEl.textContent = `${progress.completed}/${progress.total} (${pct}%)`;
    if (fillEl) fillEl.style.width = `${pct}%`;
    if (fileEl) fileEl.textContent = this.#downloadState.currentFile;
  }

  async #executeDownloadJob(map, selectedTokens) {
    this.#downloadAbort = new AbortController();
    const signal = this.#downloadAbort.signal;

    this.#downloadState = {
      active: true,
      hasFailed: false,
      mapId: map.id,
      phase: "authorizing",
      phaseLabel: this.#getPhaseLabel("authorizing"),
      completed: 0,
      total: selectedTokens.size,
      pct: 0,
      currentFile: map.name,
    };
    await this.render({ force: true });

    try {
      const variants = [...new Set([...selectedTokens].map((t) => t.split(":")[0]))];
      const formats = [...new Set([...selectedTokens].map((t) => t.split(":")[1]))];

      const dlResp = await requestMapDownload(map.id, { variants, formats });
      const allSigned = dlResp.files || [];
      const sceneFile = allSigned.find((f) => f.type === "scene");
      if (!sceneFile?.url) {
        throw new Error("Missing scene.json download URL from server.");
      }

      const assetFiles = allSigned.filter(
        (f) => f.type === "preview" || f.type === "audio" || selectedTokens.has(`${f.variantKey}:${f.type}`),
      );

      // Fetch scene.json in parallel with asset prep
      const scenePromise = fetch(sceneFile.url, { signal }).then(async (r) => {
        if (!r.ok) throw new Error(`Failed to fetch scene.json (${r.status})`);
        return r.json();
      });

      const [rawScene, transferRes] = await Promise.all([
        scenePromise,
        downloadAndUploadAssets({
          files: assetFiles,
          signal,
          onProgress: (p) => this.#updateProgressDom(p),
        }),
      ]);

      await this.#finalizeTransfer({
        map,
        rawScene,
        selectedTokens,
        assetFiles,
        pathMap: transferRes.pathMap,
        uploaded: transferRes.uploaded,
        skipped: transferRes.skipped,
        failed: transferRes.failed,
        cancelled: transferRes.cancelled,
      });
    } catch (err) {
      if (err?.name === "AbortError" || signal.aborted) {
        this.#downloadState = null;
        ui.notifications.info(game.i18n.localize("HOLO.Downloader.CancelledNotice"));
      } else {
        this.#downloadState = {
          active: false,
          hasFailed: true,
          failSummary: err.message || "Download error",
          has413: /413/.test(err.message || ""),
          failed: [{ fileName: map.name, error: err.message || "Unknown error" }],
        };
        ui.notifications.error(`HoloGrounds: ${err.message}`);
      }
      await this.render({ force: true });
    }
  }

  async #executeRetryJob() {
    const ctx = this.#lastJobContext;
    if (!ctx) return;

    this.#downloadAbort = new AbortController();
    const signal = this.#downloadAbort.signal;
    const retryItems = ctx.failedItems;

    this.#downloadState = {
      active: true,
      hasFailed: false,
      mapId: ctx.map.id,
      phase: "downloading",
      phaseLabel: this.#getPhaseLabel("downloading"),
      completed: 0,
      total: retryItems.length,
      pct: 0,
      currentFile: "",
    };
    await this.render({ force: true });

    try {
      const transferRes = await downloadAndUploadAssets({
        files: retryItems,
        signal,
        onProgress: (p) => this.#updateProgressDom(p),
      });

      for (const [k, v] of transferRes.pathMap.entries()) {
        ctx.pathMap.set(k, v);
      }

      await this.#finalizeTransfer({
        map: ctx.map,
        rawScene: ctx.rawScene,
        selectedTokens: ctx.selectedTokens,
        assetFiles: ctx.assetFiles,
        pathMap: ctx.pathMap,
        uploaded: ctx.uploaded + transferRes.uploaded,
        skipped: ctx.skipped + transferRes.skipped,
        failed: transferRes.failed,
        cancelled: transferRes.cancelled,
      });
    } catch (err) {
      this.#downloadState = {
        active: false,
        hasFailed: true,
        failSummary: err.message || "Retry error",
        has413: /413/.test(err.message || ""),
        failed: [{ fileName: ctx.map.name, error: err.message || "Unknown error" }],
      };
      await this.render({ force: true });
    }
  }

  async #finalizeTransfer({ map, rawScene, selectedTokens, assetFiles, pathMap, uploaded, skipped, failed, cancelled }) {
    if (cancelled) {
      this.#downloadState = null;
      ui.notifications.info(game.i18n.localize("HOLO.Downloader.CancelledNotice"));
      await this.render({ force: true });
      return;
    }

    if (failed.length > 0) {
      this.#lastJobContext = {
        map,
        rawScene,
        selectedTokens,
        assetFiles,
        pathMap,
        uploaded,
        skipped,
        failedItems: failed.map((f) => f.item),
      };
      this.#downloadState = {
        active: false,
        hasFailed: true,
        failSummary: game.i18n.format("HOLO.Downloader.PartialFailNotice", { count: failed.length }),
        has413: failed.some((f) => f.is413),
        failed: failed.map((f) => ({ fileName: f.fileName, error: f.error })),
      };
      ui.notifications.warn(this.#downloadState.failSummary);
      await this.render({ force: true });
      return;
    }

    // All requested files succeeded — import or safely update Scene
    this.#updateProgressDom({
      phase: "importing",
      completed: 1,
      total: 1,
      currentFile: map.name,
    });

    const succeededTokens = new Set();
    for (const f of assetFiles) {
      if ((f.type === "static" || f.type === "animated") && f.variantKey) {
        succeededTokens.add(`${f.variantKey}:${f.type}`);
      }
    }

    const res = await importOrUpdateScene({
      rawScene,
      map,
      pathMap,
      downloadedTokens: succeededTokens.size ? succeededTokens : selectedTokens,
    });

    this.#downloadState = null;
    this.#lastJobContext = null;

    if (res.mode !== "cancelled") {
      ui.notifications.info(
        game.i18n.format("HOLO.Downloader.SuccessNotice", {
          name: map.name,
          uploaded,
          skipped,
        }),
      );
      if (res.tablesCreated > 0) {
        ui.notifications.info(
          game.i18n.format("HOLO.Importer.TablesCreated", { count: res.tablesCreated }),
        );
      }
    }

    await this.render({ force: true });
  }
}
