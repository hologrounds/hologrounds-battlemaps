import { MODULE_ID, SETTINGS, getHoloFlag, getTierMeta } from "./constants.js";
import { fetchAuthStatus, fetchCatalog, getCachedAuth } from "./api.js";
import { registerSettings } from "./settings.js";
import { HoloAuthApp } from "./auth-app.js";
import { HoloGalleryApp } from "./gallery-app.js";
import { HoloHudApp } from "./hud-app.js";
import { postEncounterToChat, switchSceneVariant } from "./scene-switcher.js";

Hooks.once("init", () => {
  registerSettings();
});

Hooks.once("ready", async () => {
  const mod = game.modules.get(MODULE_ID);
  if (mod) {
    mod.api = {
      openGallery: (mapId = null) => HoloGalleryApp.open(mapId),
      openAuth: () => HoloAuthApp.open(),
      openHud: () => HoloHudApp.open(),
      toggleHud: () => HoloHudApp.toggle(),
      switchVariant: (variantKey, format = "animated", scene = canvas?.scene) =>
        switchSceneVariant(scene, { variantKey, format }),
      getAuthStatus: () => fetchAuthStatus(),
      getCatalog: () => fetchCatalog(),
    };
  }

  if (!game.user?.isGM) return;

  // Quietly revalidate cached Patreon session once on GM world load if one existed
  const cached = getCachedAuth();
  if (cached.connected) {
    fetchAuthStatus()
      .then(() => ui.scenes?.render())
      .catch(() => {});
  }
});

Hooks.on("renderSceneDirectory", (_app, html) => {
  if (!game.user?.isGM) return;
  if (!game.settings.get(MODULE_ID, SETTINGS.SHOW_SIDEBAR_BUTTON)) return;

  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root) return;

  // Prevent duplicate injection on re-render
  if (root.querySelector(".hg-sidebar-bar")) return;

  const header = root.querySelector(".directory-header");
  if (!header) return;

  const auth = getCachedAuth();
  const tier = getTierMeta(auth.accessLevel);

  const bar = document.createElement("div");
  bar.className = "hg-sidebar-bar flexrow";

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "hg-open-gallery-btn";
  btn.dataset.tooltip = game.i18n.localize("HOLO.SidebarButtonTooltip");
  btn.innerHTML = `
    <span class="hg-sidebar-left">
      <img class="hg-sidebar-logo" src="modules/hologrounds-battlemaps/assets/logo.png" alt="" />
      <span>${game.i18n.localize("HOLO.SidebarButton")}</span>
    </span>
    <span class="hg-tier-pill hg-tier-${auth.accessLevel}">${tier.shortName}</span>
  `;
  btn.addEventListener("click", () => HoloGalleryApp.open());

  bar.appendChild(btn);

  const headerActions = header.querySelector(".header-actions");
  if (headerActions?.nextSibling) {
    header.insertBefore(bar, headerActions.nextSibling);
  } else {
    header.prepend(bar);
  }
});

Hooks.on("getSceneControlButtons", (controls) => {
  if (!game.user?.isGM) return;

  const controlDef = {
    name: "hologrounds",
    title: "HOLO.Hud.ControlTooltip",
    icon: "",
    cssClass: "hg-scene-control-btn",
    order: 999,
    visible: true,
    tools: {
      toggleHud: {
        name: "toggleHud",
        title: "HOLO.Hud.Title",
        icon: "fa-solid fa-sliders",
        order: 0,
        button: true,
        onChange: () => HoloHudApp.toggle(),
      },
    },
  };

  if (Array.isArray(controls)) {
    controlDef.layer = "tokens";
    controlDef.tools = [controlDef.tools.toggleHud];
    controls.push(controlDef);
  } else {
    controls.hologrounds = controlDef;
  }
});

Hooks.on("renderSceneControls", (_app, html) => {
  if (!game.user?.isGM) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root) return;

  const btn = root.querySelector('button[data-control="hologrounds"]');
  if (!btn) return;

  if (!btn.querySelector(".hg-ctrl-logo")) {
    btn.classList.add("hg-scene-control-btn");
    const img = document.createElement("img");
    img.className = "hg-ctrl-logo";
    img.src = "modules/hologrounds-battlemaps/assets/logo.png";
    img.alt = "";
    btn.prepend(img);
  }

  const isOpen = Boolean(foundry.applications.instances.get("hologrounds-hud")?.rendered);
  btn.setAttribute("aria-pressed", String(isOpen));

  if (btn.dataset.hgBound) return;
  btn.dataset.hgBound = "1";
  btn.addEventListener(
    "click",
    (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      HoloHudApp.toggle();
    },
    { capture: true },
  );
});

Hooks.on("canvasReady", () => {
  if (!game.user?.isGM) return;
  HoloHudApp.refreshIfOpen();
});

Hooks.on("updateScene", (scene) => {
  if (!game.user?.isGM) return;
  if (scene.id === canvas?.scene?.id) {
    HoloHudApp.refreshIfOpen();
  }
});

Hooks.on("renderChatMessageHTML", (message, html) => {
  if (!game.user?.isGM) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  if (!root) return;

  const revealBtn = root.querySelector("[data-hg-reveal-encounter]");
  if (!revealBtn) return;

  revealBtn.addEventListener("click", async () => {
    const payload = getHoloFlag(message, "encounterRevealPayload");
    if (!payload) return;
    revealBtn.disabled = true;
    await postEncounterToChat({
      encounter: { title: payload.title, die: payload.die },
      item: { title: payload.itemTitle, text: payload.itemText },
      rollTotal: payload.rollTotal,
      whisperToGM: false,
      mapName: payload.mapName,
    });
    revealBtn.textContent = game.i18n.localize("HOLO.Hud.RevealedNotice");
  });
});
