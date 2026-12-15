import {
  fetchAuthStatus,
  fetchCatalog,
  getCachedAuth,
  getOrCreateClientUuid,
  getPatreonStartUrl,
  resetSessionClient,
} from "./api.js";
import { getTierMeta } from "./constants.js";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const POLL_INTERVAL_MS = 2000;
const POLL_TIMEOUT_MS = 180_000;

/**
 * Patreon authentication & account status window (ApplicationV2).
 */
export class HoloAuthApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: "hologrounds-auth",
    classes: ["hologrounds-app", "hologrounds-auth"],
    tag: "div",
    window: {
      title: "HOLO.AuthTitle",
      icon: "fa-brands fa-patreon",
      resizable: false,
    },
    position: {
      width: 480,
      height: "auto",
    },
    actions: {
      loginPatreon: HoloAuthApp.#onLoginPatreon,
      openLoginUrl: HoloAuthApp.#onOpenLoginUrl,
      copyLoginUrl: HoloAuthApp.#onCopyLoginUrl,
      cancelWaiting: HoloAuthApp.#onCancelWaiting,
      refreshStatus: HoloAuthApp.#onRefreshStatus,
      logout: HoloAuthApp.#onLogout,
      testCatalog: HoloAuthApp.#onTestCatalog,
    },
  };

  static PARTS = {
    main: {
      template: "modules/hologrounds-battlemaps/templates/auth-window.hbs",
    },
  };

  #polling = false;
  #pollTimer = null;
  #pollStartedAt = 0;
  #loginUrl = "";
  #catalogCheckResult = null;
  #busy = false;

  /**
   * Open or focus the singleton Patreon Auth window.
   */
  static open() {
    const existing = foundry.applications.instances.get("hologrounds-auth");
    if (existing) {
      return existing.render({ force: true });
    }
    return new HoloAuthApp().render({ force: true });
  }

  /** @override */
  async _prepareContext() {
    const auth = getCachedAuth();
    const tier = getTierMeta(auth.accessLevel);
    const tierBadges = (auth.tierDetails || []).map((t) => ({
      name: t.title || `Tier ${t.id}`,
      price: typeof t.amount_cents === "number" ? `$${(t.amount_cents / 100).toFixed(0)}` : "",
    }));

    return {
      connected: auth.connected,
      fullName: auth.fullName || "Patron",
      accessLevel: auth.accessLevel,
      tierLabel: `${tier.name} (${tier.price})`,
      tierShort: tier.shortName,
      tierBadges,
      hasPaidTiers: tierBadges.length > 0,
      isCreatorAccess: auth.connected && auth.accessLevel >= 4 && tierBadges.length === 0,
      polling: this.#polling,
      loginUrl: this.#loginUrl,
      busy: this.#busy,
      catalogCheckResult: this.#catalogCheckResult,
    };
  }

  /** @override */
  _onClose(options) {
    this.#stopPolling();
    super._onClose(options);
  }

  #stopPolling() {
    this.#polling = false;
    if (this.#pollTimer) {
      clearInterval(this.#pollTimer);
      this.#pollTimer = null;
    }
  }

  #startPolling() {
    this.#stopPolling();
    this.#polling = true;
    this.#pollStartedAt = Date.now();

    this.#pollTimer = setInterval(async () => {
      if (!this.#polling) return;
      if (Date.now() - this.#pollStartedAt > POLL_TIMEOUT_MS) {
        this.#stopPolling();
        ui.notifications.warn(game.i18n.localize("HOLO.Auth.PollTimeoutNotice"));
        this.render({ force: true });
        return;
      }
      try {
        const status = await fetchAuthStatus();
        if (status?.connected) {
          this.#stopPolling();
          const tier = getTierMeta(status.accessLevel);
          ui.notifications.info(
            game.i18n.format("HOLO.Auth.ConnectedNotice", {
              name: status.fullName || "Patron",
              tier: `${tier.name} (${tier.price})`,
            }),
          );
          ui.scenes?.render();
          foundry.applications.instances.get("hologrounds-gallery")?.ensureCatalogLoaded(true);
          this.render({ force: true });
        }
      } catch {
        // Ignore transient network hiccups while waiting for user in browser
      }
    }, POLL_INTERVAL_MS);
  }

  static async #onLoginPatreon() {
    const uuid = await getOrCreateClientUuid();
    this.#loginUrl = getPatreonStartUrl(uuid);
    this.#catalogCheckResult = null;
    window.open(this.#loginUrl, "_blank", "noopener");
    this.#startPolling();
    await this.render({ force: true });
  }

  static #onOpenLoginUrl() {
    if (this.#loginUrl) {
      window.open(this.#loginUrl, "_blank", "noopener");
    }
  }

  static async #onCopyLoginUrl() {
    if (!this.#loginUrl) return;
    try {
      await navigator.clipboard.writeText(this.#loginUrl);
      ui.notifications.info(game.i18n.localize("HOLO.Auth.LinkCopiedNotice"));
    } catch {
      const input = this.element?.querySelector(".hg-login-url-input");
      if (input) {
        input.select();
        document.execCommand?.("copy");
        ui.notifications.info(game.i18n.localize("HOLO.Auth.LinkCopiedNotice"));
      }
    }
  }

  static async #onCancelWaiting() {
    this.#stopPolling();
    await this.render({ force: true });
  }

  static async #onRefreshStatus() {
    if (this.#busy) return;
    this.#busy = true;
    await this.render({ force: true });
    try {
      const status = await fetchAuthStatus();
      const tier = getTierMeta(status.accessLevel);
      ui.notifications.info(
        game.i18n.format("HOLO.Auth.RefreshedNotice", {
          tier: `${tier.name} (${tier.price})`,
        }),
      );
      ui.scenes?.render();
      foundry.applications.instances.get("hologrounds-gallery")?.ensureCatalogLoaded(true);
    } catch (err) {
      ui.notifications.error(`HoloGrounds: ${err.message}`);
    } finally {
      this.#busy = false;
      await this.render({ force: true });
    }
  }

  static async #onLogout() {
    this.#stopPolling();
    this.#loginUrl = "";
    this.#catalogCheckResult = null;
    await resetSessionClient();
    ui.notifications.info(game.i18n.localize("HOLO.Auth.LoggedOutNotice"));
    ui.scenes?.render();
    foundry.applications.instances.get("hologrounds-gallery")?.ensureCatalogLoaded(true);
    await this.render({ force: true });
  }

  static async #onTestCatalog() {
    if (this.#busy) return;
    this.#busy = true;
    await this.render({ force: true });
    try {
      const data = await fetchCatalog();
      const count = data?.catalog?.maps?.length || 0;
      this.#catalogCheckResult = game.i18n.format("HOLO.Auth.CatalogOkNotice", { count });
      ui.notifications.info(this.#catalogCheckResult);
      ui.scenes?.render();
    } catch (err) {
      this.#catalogCheckResult = game.i18n.localize("HOLO.Auth.CatalogErrorNotice");
      ui.notifications.error(`HoloGrounds: ${err.message}`);
    } finally {
      this.#busy = false;
      await this.render({ force: true });
    }
  }
}
