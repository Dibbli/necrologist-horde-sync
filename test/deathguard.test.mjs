// Run: node test/deathguard.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";

const MOD = "necrologist-horde-sync";
const SRC = "deathguardSource";
let nextId = 0;

function makeActor(name, alliance, { deathguard = false } = {}) {
  const items = [];
  const actor = {
    name, alliance, id: name, uuid: `Actor.${name}`,
    get itemTypes() { return { effect: items.filter((i) => i.type === "effect") }; },
    isAllyOf(o) { return this.alliance === o.alliance; },
    items,
    async createEmbeddedDocuments(_t, data) { for (const d of data) items.push(makeItem(d)); },
    async deleteEmbeddedDocuments(_t, ids) { for (const id of ids) items.splice(items.findIndex((i) => i.id === id), 1); },
  };
  if (deathguard) items.push(makeItem({ type: "effect", system: { slug: "necrologist-bond" }, flags: { [MOD]: { deathguard: true } } }));
  return actor;
}
function makeItem(d) {
  return { ...d, id: `i${nextId++}`, getFlag: (m, k) => d.flags?.[m]?.[k] };
}
function tok(actor, x, y, w = 1, h = 1, level = "L0") {
  return { actor, _source: { x, y, width: w, height: h, level } };
}
function veils(actor) { return actor.itemTypes.effect.filter((e) => e.getFlag(MOD, SRC)).map((e) => e.getFlag(MOD, SRC)); }

const horde = makeActor("horde", "party", { deathguard: true });
const inside = makeActor("inside", "party");
const outside = makeActor("outside", "party");
const large = makeActor("large", "party");
const enemy = makeActor("enemy", "opposition");
const upstairs = makeActor("upstairs", "party");
const offscene = makeActor("offscene", "party");
await offscene.createEmbeddedDocuments("Item", [{ type: "effect", flags: { [MOD]: { [SRC]: "horde" } } }]);

const scene = { grid: { size: 100 }, tokens: [] };
const tokens = [
  tok(horde, 0, 0, 2, 2),
  tok(inside, 100, 100),
  tok(outside, 200, 0),
  tok(large, -100, -100, 2, 2), // overlaps one horde cell only
  tok(enemy, 0, 0),
  tok(upstairs, 0, 0, 1, 1, "L1"),
];
for (const t of tokens) t.parent = scene;
scene.tokens = tokens;

globalThis.game = {
  actors: [horde, inside, outside, large, enemy, upstairs, offscene],
  settings: { get: () => "" },
};
globalThis.foundry = { utils: { setProperty(o, path, v) { const k = path.split("."); let c = o; for (const p of k.slice(0, -1)) c = c[p] ??= {}; c[k.at(-1)] = v; } } };
globalThis.fromUuid = async () => ({ toObject: () => ({ type: "effect", flags: {} }) });

const { reconcileScene } = await import("../scripts/deathguard.js");

test("veils exactly the allies that share a horde cell on the same level", async () => {
  await reconcileScene(scene);
  assert.deepEqual(veils(inside), ["horde"]);
  assert.deepEqual(veils(large), ["horde"]);
  assert.deepEqual(veils(outside), []);
  assert.deepEqual(veils(enemy), []);
  assert.deepEqual(veils(upstairs), []);
  assert.deepEqual(veils(horde), []);
  assert.deepEqual(veils(offscene), [], "stale grant from another scene is removed");
});

test("is idempotent and follows moves", async () => {
  await reconcileScene(scene);
  assert.deepEqual(veils(inside), ["horde"], "no duplicate on second run");
  tokens[1]._source.x = 300; // inside walks out
  tokens[2]._source.x = 100; // outside walks in
  await reconcileScene(scene);
  assert.deepEqual(veils(inside), []);
  assert.deepEqual(veils(outside), ["horde"]);
});
