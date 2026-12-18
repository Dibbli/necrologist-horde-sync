/**
 * Deathguard: allies sharing the horde's space get Deathguard's Veil (Concealed).
 *
 * The PF2e Aura RE cannot express "shared-square only" (radius 0 still bleeds
 * 5 ft cardinally), and a token-attached Region only tests the other token's
 * center, so a Large ally overlapping one horde square would be missed.
 * Instead the active GM reconciles the whole active scene on every relevant
 * change: compute who should hold a Veil, then add or remove grants to match.
 *
 * Foundry v13+ splits a multi-waypoint drag into one token update per
 * checkpoint, so events arrive in bursts. Runs are queued per scene and each
 * run reads current state, so the last run always matches the final positions.
 *
 * @module deathguard
 */

import {
  MODULE_ID,
  EFFECT_SLUG,
  DEATHGUARD_FEAT_SLUG,
  DEATHGUARD_SOURCE_FLAG,
  DEATHGUARD_EFFECT_UUID_DEFAULT,
  log,
  logError,
  isActiveGM,
  isDesignatedClient,
} from "./utils.js";
import {
  findLinkedHordes,
  getDeathguardFlag,
  hasDeathguardFeat,
  setDeathguardFlag,
} from "./effects.js";

const SETTING_EFFECT_UUID = "deathguardEffectUuid";
const GEOMETRY_KEYS = ["x", "y", "width", "height", "level"];

/** @type {Map<string, Promise<void>>} sceneId -> tail of the reconcile queue */
const queues = new Map();
/** @type {Set<string>} scenes with a run queued but not yet started */
const queued = new Set();

function getEffectUuid() {
  return game.settings.get(MODULE_ID, SETTING_EFFECT_UUID) || DEATHGUARD_EFFECT_UUID_DEFAULT;
}

/**
 * Grid cells a token covers. Reads `_source`: prepared x/y are animated in
 * v13+ and lag behind the destination while the token is still moving.
 * @param {TokenDocument} token
 * @returns {Set<string>}
 */
function occupiedCells(token) {
  const size = token.parent.grid.size;
  const { x, y, width, height } = token._source;
  const gx = Math.round(x / size);
  const gy = Math.round(y / size);
  const cells = new Set();
  for (let dx = 0; dx < Math.max(1, Math.round(width)); dx++) {
    for (let dy = 0; dy < Math.max(1, Math.round(height)); dy++) cells.add(`${gx + dx},${gy + dy}`);
  }
  return cells;
}

function sharesSpace(a, b) {
  if (a._source.level !== b._source.level) return false;
  const cells = occupiedCells(a);
  for (const c of occupiedCells(b)) if (cells.has(c)) return true;
  return false;
}

function isAlly(hordeActor, otherActor) {
  if (hordeActor === otherActor) return false;
  if (typeof hordeActor.isAllyOf === "function") return hordeActor.isAllyOf(otherActor);
  return !!hordeActor.alliance && hordeActor.alliance === otherActor.alliance;
}

function grantsOf(actor) {
  return actor.itemTypes.effect.filter((e) => e.getFlag(MODULE_ID, DEATHGUARD_SOURCE_FLAG));
}

/**
 * Make Veil grants match token positions in one scene.
 * World actors that hold a grant but have no token here are included, so a
 * grant left over from an earlier scene is removed.
 * @param {Scene} scene
 */
export async function reconcileScene(scene) {
  const tokens = scene.tokens.filter((t) => t.actor);
  const hordes = tokens.filter((t) => getDeathguardFlag(t.actor));

  /** @type {Map<string, {actor: Actor, want: Set<string>}>} keyed by actor uuid */
  const targets = new Map();
  for (const actor of game.actors) {
    if (grantsOf(actor).length) targets.set(actor.uuid, { actor, want: new Set() });
  }
  for (const t of tokens) {
    const entry = targets.get(t.actor.uuid) ?? { actor: t.actor, want: new Set() };
    targets.set(t.actor.uuid, entry);
    for (const h of hordes) {
      if (h !== t && isAlly(h.actor, t.actor) && sharesSpace(h, t)) entry.want.add(h.actor.id);
    }
  }

  let source = null;
  for (const { actor, want } of targets.values()) {
    const have = grantsOf(actor);
    const toDelete = have
      .filter((e) => !want.has(e.getFlag(MODULE_ID, DEATHGUARD_SOURCE_FLAG)))
      .map((e) => e.id);
    const haveIds = new Set(have.map((e) => e.getFlag(MODULE_ID, DEATHGUARD_SOURCE_FLAG)));
    const toCreate = [...want].filter((id) => !haveIds.has(id));

    if (toDelete.length) {
      await actor.deleteEmbeddedDocuments("Item", toDelete);
      log(`Deathguard: removed ${toDelete.length} veil(s) from "${actor.name}"`);
    }
    if (!toCreate.length) continue;
    source ??= await fromUuid(getEffectUuid());
    if (!source) {
      logError(`Deathguard effect not found at UUID: ${getEffectUuid()}`);
      return;
    }
    const data = toCreate.map((hordeId) => {
      const d = source.toObject();
      foundry.utils.setProperty(d, `flags.${MODULE_ID}.${DEATHGUARD_SOURCE_FLAG}`, hordeId);
      return d;
    });
    await actor.createEmbeddedDocuments("Item", data);
    log(`Deathguard: veiled "${actor.name}" from horde(s) ${toCreate.join(", ")}`);
  }
}

/**
 * Queue a reconcile of the active scene. At most one run waits behind the
 * current one; it reads state when it starts, so bursts collapse into it.
 */
function scheduleReconcile() {
  // ponytail: active scene only; a party split across scenes needs per-scene runs and per-scene grant ownership
  const scene = game.scenes.active;
  if (!scene || !isActiveGM()) return;
  if (queued.has(scene.id)) return;
  queued.add(scene.id);
  const tail = (queues.get(scene.id) ?? Promise.resolve()).then(() => {
    queued.delete(scene.id);
    return reconcileScene(scene);
  }).catch((e) => logError("Deathguard reconcile failed:", e));
  queues.set(scene.id, tail);
}

/**
 * Push the deathguard flag onto every horde linked to a summoner.
 * The bond-effect update it causes triggers a reconcile.
 * @param {Actor} summoner
 */
export async function syncDeathguardFlag(summoner) {
  const value = hasDeathguardFeat(summoner);
  for (const horde of findLinkedHordes(summoner)) {
    if (horde.isOwner) await setDeathguardFlag(horde, value);
  }
}

function registerSettings() {
  game.settings.register(MODULE_ID, SETTING_EFFECT_UUID, {
    name: "Deathguard Effect UUID",
    hint:
      "UUID of the effect granted to allies sharing the horde's space. Default is the Deathguard's Veil effect bundled with this module.",
    scope: "world",
    config: true,
    type: String,
    default: DEATHGUARD_EFFECT_UUID_DEFAULT,
  });
}

function registerHooks() {
  Hooks.on("updateToken", (tokenDoc, changes) => {
    if (tokenDoc.parent !== game.scenes.active) return;
    if (GEOMETRY_KEYS.some((k) => k in changes)) scheduleReconcile();
  });
  Hooks.on("createToken", (tokenDoc) => {
    if (tokenDoc.parent === game.scenes.active) scheduleReconcile();
  });
  Hooks.on("deleteToken", (tokenDoc) => {
    if (tokenDoc.parent === game.scenes.active) scheduleReconcile();
  });
  Hooks.on("updateScene", (scene, changes) => {
    if (changes.active) scheduleReconcile();
  });

  // Bond effect add/remove or deathguard flag flip
  const onBondChange = (item) => {
    if (item.type === "effect" && item.slug === EFFECT_SLUG) scheduleReconcile();
  };
  Hooks.on("createItem", onBondChange);
  Hooks.on("updateItem", onBondChange);
  Hooks.on("deleteItem", onBondChange);

  // Summoner gains or loses the Deathguard feat: push the flag to linked hordes
  const onFeatChange = (item, _options, userId) => {
    if (userId !== game.user.id) return;
    if (item.type !== "feat" || item.slug !== DEATHGUARD_FEAT_SLUG) return;
    if (item.parent?.documentName !== "Actor") return;
    syncDeathguardFlag(item.parent).catch((e) => logError("syncDeathguardFlag:", e));
  };
  Hooks.on("createItem", onFeatChange);
  Hooks.on("deleteItem", onFeatChange);
}

/**
 * Init entry point: call from main `init` hook.
 */
export function initDeathguard() {
  registerSettings();
  Hooks.once("ready", async () => {
    registerHooks();
    if (!isDesignatedClient()) return;
    // Covers worlds where the feat changed while the module was off
    for (const actor of game.actors) {
      try {
        if (findLinkedHordes(actor).length) await syncDeathguardFlag(actor);
      } catch (e) {
        logError("initial syncDeathguardFlag:", e);
      }
    }
    scheduleReconcile();
  });
}
