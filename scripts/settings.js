import { MODULE_ID, SETTINGS } from "./constants.js";
import { HoloAuthApp } from "./auth-app.js";

/**
 * Register all HoloGrounds module settings and menus during init.
 */
export function registerSettings() {
  game.settings.registerMenu(MODULE_ID, "accountMenu", {
    name: "HOLO.Settings.AccountMenuName",
    label: "HOLO.Settings.AccountMenuLabel",
    hint: "HOLO.Settings.AccountMenuHint",
    icon: "fa-brands fa-patreon",
    type: HoloAuthApp,
    restricted: true,
  });

  game.settings.register(MODULE_ID, SETTINGS.DOWNLOAD_PATH, {
    name: "HOLO.Settings.DownloadPathName",
    hint: "HOLO.Settings.DownloadPathHint",
    scope: "world",
    config: true,
    type: String,
    default: "hologrounds_maps",
  });

  game.settings.register(MODULE_ID, SETTINGS.SHOW_SIDEBAR_BUTTON, {
    name: "HOLO.Settings.ShowSidebarButtonName",
    hint: "HOLO.Settings.ShowSidebarButtonHint",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => ui.scenes?.render(),
  });

  game.settings.register(MODULE_ID, SETTINGS.PREFERRED_FORMAT, {
    name: "HOLO.Settings.PreferredFormatName",
    hint: "HOLO.Settings.PreferredFormatHint",
    scope: "client",
    config: true,
    type: String,
    choices: {
      animated: "HOLO.Settings.PreferredFormatAnimated",
      static: "HOLO.Settings.PreferredFormatStatic",
    },
    default: "animated",
  });

  game.settings.register(MODULE_ID, SETTINGS.AUTO_IMPORT_ROLLTABLES, {
    name: "HOLO.Settings.AutoRollTableName",
    hint: "HOLO.Settings.AutoRollTableHint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
  });

  game.settings.register(MODULE_ID, SETTINGS.SEND_ANALYTICS, {
    name: "HOLO.Settings.SendAnalyticsName",
    hint: "HOLO.Settings.SendAnalyticsHint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true,
  });

  game.settings.register(MODULE_ID, SETTINGS.CLIENT_UUID, {
    scope: "client",
    config: false,
    type: String,
    default: "",
  });

  game.settings.register(MODULE_ID, SETTINGS.CACHED_AUTH, {
    scope: "client",
    config: false,
    type: Object,
    default: {
      connected: false,
      accessLevel: 0,
      fullName: null,
      tierDetails: [],
      checkedAt: 0,
    },
  });
}
