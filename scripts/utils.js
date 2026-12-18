/**
 * Utility functions for Necrologist Horde Sync
 * @module utils
 */

export const MODULE_ID = "necrologist-horde-sync";
export const EFFECT_SLUG = "necrologist-bond";
export const EFFECT_LABEL = "Necrologist Bond";
export const EFFECT_ICON = "icons/magic/unholy/strike-body-explode-disintegrate.webp";

export const DEATHGUARD_FEAT_SLUG = "deathguard";
export const DEATHGUARD_FLAG = "deathguard";
export const DEATHGUARD_SOURCE_FLAG = "deathguardSource";
export const DEATHGUARD_EFFECT_UUID_DEFAULT =
  "Compendium.necrologist-horde-sync.items.Item.nhsdeathguard001";

export const GHOSTSONG_FEAT_SLUG = "ghostsong";
export const GHOSTSONG_HORDE_FLAG = "ghostsongGrant";
export const GHOSTSONG_TOGGLE_FLAG = "ghostsongToggle";
export const SPIRIT_HORDE_ROLL_OPTION = "spirit-horde";
export const SPIRIT_HORDE_EFFECT_UUID_DEFAULT =
  "Compendium.necrologist-horde-sync.items.Item.nhsspirithorde01";
export const SPIRIT_HORDE_TOGGLE_EFFECT_UUID_DEFAULT =
  "Compendium.necrologist-horde-sync.items.Item.nhsspirithordet1";

/** @type {string[]} PF2e core skills */
export const SKILLS = [
  "acrobatics", "arcana", "athletics", "crafting", "deception", "diplomacy",
  "intimidation", "medicine", "nature", "occultism", "performance", "religion",
  "society", "stealth", "survival", "thievery"
];

/**
 * Escape HTML entities to prevent XSS
 * @param {string} str - String to escape
 * @returns {string} Escaped string
 */
export function escapeHtml(str) {
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

/**
 * Log a message if logging is enabled
 * @param {...unknown} args - Arguments to log
 */
export function log(...args) {
  try {
    if (game.settings.get(MODULE_ID, "enableLogging")) {
      console.log(`[${MODULE_ID}]`, ...args);
    }
  } catch {
    // Settings not yet registered, ignore
  }
}

/**
 * Log an error (always shown)
 * @param {...unknown} args - Arguments to log
 */
export function logError(...args) {
  console.error(`[${MODULE_ID}]`, ...args);
}

/**
 * Check if user can modify an actor (owns it or is GM)
 * @param {Actor} actor - The actor to check
 * @returns {boolean}
 */
export function canModifyActor(actor) {
  if (!actor) return false;
  return game.user?.isGM || actor.isOwner;
}

/**
 * The one client that handles events any user can cause (token moves).
 * @returns {boolean}
 */
export function isActiveGM() {
  return game.users.activeGM?.isSelf === true;
}

/**
 * The one client that runs world-load syncs. Falls back to every client when
 * no GM is connected; callers still check ownership, so only owners write.
 * @returns {boolean}
 */
export function isDesignatedClient() {
  const gm = game.users.activeGM;
  return gm ? gm.isSelf : true;
}
