/**
 * Necrologist Horde Sync Module for Foundry VTT + PF2e
 *
 * Syncs stats between a Necrologist summoner and their zombie horde using Active Effects.
 *
 * Game Rules (Necrologist's horde):
 * - Uses summoner's AC and saves
 * - Shares HP pool (damage to horde is dealt to summoner instead)
 * - Has resistance equal to level to physical damage
 * - Has weakness equal to level to area/splash damage
 *
 * @module necrologist-horde-sync
 */

import { MODULE_ID, log, logError, canModifyActor, isDesignatedClient } from "./utils.js";
import { findLinkedSummoner, findLinkedHordes, getSyncOptions } from "./effects.js";
import {
  syncingActors,
  syncSummonerToHorde,
  syncHordeToSummoner,
  syncAll,
  linkHorde,
  unlinkHorde,
  performInitialSync,
} from "./sync.js";
import { showLinkDialog, showUnlinkDialog } from "./dialogs.js";
import { initDeathguard } from "./deathguard.js";
import { initGhostsong } from "./ghostsong.js";

/** @type {number|null} */
let updateActorHookId = null;

/** @type {Map<string, number>} Debounce timers keyed by actor ID */
const debounceTimers = new Map();

/**
 * Debounced sync handler
 * @param {Actor} actor - The actor that changed
 */
function debouncedSync(actor) {
  if (syncingActors.has(actor.id)) {
    log("Actor already syncing, skipping debounced sync");
    return;
  }

  const debounceMs = game.settings.get(MODULE_ID, "debounceMs") || 250;

  if (debounceTimers.has(actor.id)) {
    clearTimeout(debounceTimers.get(actor.id));
  }

  debounceTimers.set(actor.id, setTimeout(() => {
    debounceTimers.delete(actor.id);
    handleActorUpdate(actor).catch((e) => logError("Sync failed:", e));
  }, debounceMs));
}

/**
 * Trigger sync from summoner to hordes (used when effects/conditions change)
 * @param {Actor} actor - The actor that may be a summoner
 */
function triggerSyncFromSummoner(actor) {
  const linkedHordes = findLinkedHordes(actor);
  if (linkedHordes.length > 0) {
    debouncedSync(actor);
  }
}

/**
 * Handle actor updates and trigger appropriate sync.
 * Compares HP directly instead of reading the update diff: the debounce keeps
 * only the last update, which may not be the one that changed HP.
 * @param {Actor} actor - The actor that changed
 */
async function handleActorUpdate(actor) {
  const linkedHordes = findLinkedHordes(actor);
  if (linkedHordes.length > 0) {
    if (!canModifyActor(actor)) return;
    log(`Summoner "${actor.name}" changed, syncing to ${linkedHordes.length} horde(s)`);
    for (const horde of linkedHordes) {
      if (!canModifyActor(horde)) continue;
      await syncSummonerToHorde(actor, horde);
    }
    return;
  }

  const summonerId = findLinkedSummoner(actor);
  if (!summonerId) return;
  const summoner = game.actors.get(summonerId);
  const hp = actor.system.attributes?.hp;
  const shp = summoner?.system.attributes?.hp;
  if (hp && shp && (hp.value !== shp.value || hp.temp !== shp.temp)) {
    if (canModifyActor(summoner)) {
      log(`Horde "${actor.name}" HP changed, syncing to summoner`);
      await syncHordeToSummoner(actor, summoner);
    }
  }
}

/**
 * Register module settings
 */
function registerSettings() {
  game.settings.register(MODULE_ID, "debounceMs", {
    name: "Debounce Delay (ms)",
    hint: "How long to wait after changes before syncing. Prevents rapid-fire updates.",
    scope: "world",
    config: true,
    type: Number,
    default: 250,
    range: { min: 50, max: 1000, step: 50 },
  });

  game.settings.register(MODULE_ID, "enableLogging", {
    name: "Enable Verbose Logging",
    hint: "Log detailed sync information to the console for debugging.",
    scope: "world",
    config: true,
    type: Boolean,
    default: false,
  });
}

/**
 * Register hooks
 */
function registerHooks() {
  updateActorHookId = Hooks.on("updateActor", (actor, changes, options, userId) => {
    try {
      if (userId !== game.user?.id) return;

      const isHorde = findLinkedSummoner(actor) !== null;
      const isSummoner = findLinkedHordes(actor).length > 0;

      if (isHorde || isSummoner) {
        debouncedSync(actor);
      }
    } catch (error) {
      logError("Error in updateActor hook:", error);
    }
  });

  // Sync imported hordes that reference an existing summoner
  Hooks.on("createActor", async (actor, options, userId) => {
    try {
      if (userId !== game.user?.id) return;

      const summonerId = findLinkedSummoner(actor);
      if (summonerId && canModifyActor(actor)) {
        const summoner = game.actors.get(summonerId);
        if (summoner && canModifyActor(summoner)) {
          log(`Imported horde "${actor.name}", syncing from summoner`);
          await syncSummonerToHorde(summoner, actor);
        }
      }
    } catch (error) {
      logError("Error in createActor hook:", error);
    }
  });

  // Sync when effects/conditions are added to a summoner (e.g., sickened)
  Hooks.on("createItem", (item, options, userId) => {
    try {
      if (userId !== game.user?.id) return;
      if (item.type !== "effect" && item.type !== "condition") return;
      const actor = item.parent;
      if (actor?.documentName !== "Actor") return;
      triggerSyncFromSummoner(actor);
    } catch (error) {
      logError("Error in createItem hook:", error);
    }
  });

  Hooks.on("updateItem", (item, changes, options, userId) => {
    try {
      if (userId !== game.user?.id) return;
      if (item.type !== "effect" && item.type !== "condition") return;
      const actor = item.parent;
      if (actor?.documentName !== "Actor") return;
      triggerSyncFromSummoner(actor);
    } catch (error) {
      logError("Error in updateItem hook:", error);
    }
  });

  Hooks.on("deleteItem", (item, options, userId) => {
    try {
      if (userId !== game.user?.id) return;
      if (item.type !== "effect" && item.type !== "condition") return;
      const actor = item.parent;
      if (actor?.documentName !== "Actor") return;
      triggerSyncFromSummoner(actor);
    } catch (error) {
      logError("Error in deleteItem hook:", error);
    }
  });

  Hooks.on("closeGame", () => {
    for (const timer of debounceTimers.values()) {
      clearTimeout(timer);
    }
    debounceTimers.clear();
  });

  log("Hooks registered");
}

/**
 * Expose module API
 */
function exposeApi() {
  const module = game.modules.get(MODULE_ID);
  if (!module) {
    logError("Module not found, cannot expose API");
    return;
  }

  module.api = {
    linkHorde,
    unlinkHorde,
    sync: syncAll,
    showLinkDialog,
    showUnlinkDialog,
    findLinkedHordes: (summonerId) => {
      const summoner = game.actors.get(summonerId);
      return summoner ? findLinkedHordes(summoner) : [];
    },
    findLinkedSummoner: (hordeId) => {
      const horde = game.actors.get(hordeId);
      if (!horde) return null;
      const summonerId = findLinkedSummoner(horde);
      return summonerId ? game.actors.get(summonerId) : null;
    },
    getSyncOptions: (hordeId) => {
      const horde = game.actors.get(hordeId);
      return horde ? getSyncOptions(horde) : null;
    },
  };

  log("Module API ready");
}

Hooks.once("init", () => {
  console.log(`[${MODULE_ID}] Initializing`);
  registerSettings();
  initDeathguard();
  initGhostsong();
});

Hooks.once("ready", () => {
  console.log(`[${MODULE_ID}] Ready`);
  registerHooks();
  exposeApi();
  if (isDesignatedClient()) performInitialSync();
});
