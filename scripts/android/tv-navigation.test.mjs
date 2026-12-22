import test from "node:test";
import assert from "node:assert/strict";
import { buildMouseMoveScript, buildRemoteKeyScript, chooseDirectionalCandidate, getTVFocusZone } from "./tv-navigation.mjs";

test("le D-pad choisit le contrôle situé dans la direction demandée", () => {
  const current = { left: 100, top: 100, width: 40, height: 40 };
  const right = { id: "right", rect: { left: 180, top: 100, width: 40, height: 40 } };
  const down = { id: "down", rect: { left: 100, top: 190, width: 40, height: 40 } };
  const left = { id: "left", rect: { left: 20, top: 100, width: 40, height: 40 } };
  assert.equal(chooseDirectionalCandidate(current, [right, down, left], "ArrowRight"), right);
  assert.equal(chooseDirectionalCandidate(current, [right, down, left], "ArrowDown"), down);
});

test("le D-pad écarte les contrôles placés dans le sens inverse", () => {
  const current = { left: 100, top: 100, width: 40, height: 40 };
  const above = { id: "above", rect: { left: 100, top: 20, width: 40, height: 40 } };
  const below = { id: "below", rect: { left: 100, top: 200, width: 40, height: 40 } };
  assert.equal(chooseDirectionalCandidate(current, [above], "ArrowDown"), null);
  assert.equal(chooseDirectionalCandidate(current, [above, below], "ArrowDown"), below);
});

test("le script navigateur gère le maintien, la répétition et la relâche", () => {
  const down = buildRemoteKeyScript("ArrowDown", 3, "down");
  const up = buildRemoteKeyScript("ArrowDown", 0, "up");
  assert.match(down, /repeat: repeatCount > 0/);
  assert.match(down, /scroller\.scrollBy/);
  assert.match(down, /best\.scrollIntoView/);
  assert.match(up, /keyup/);
  assert.doesNotThrow(() => buildRemoteKeyScript("Escape", 0, "up"));
});

test("le script refuse les touches non prévues", () => {
  assert.throws(() => buildRemoteKeyScript("A"), /Touche télécommande non prise en charge/);
});


test("les zones de focus explicites sont prioritaires sur les conteneurs génériques", () => {
  const zone = { id: "channel-list" };
  const element = { closest: selector => selector.includes("[data-tv-zone]") ? zone : null };
  assert.equal(getTVFocusZone(element, {}), zone);
});

test("le script des pages serveur conserve une mémoire de focus par zone", () => {
  const script = buildRemoteKeyScript("ArrowRight", 0, "down");
  assert.match(script, /__warisatTVFocusMemory/);
  assert.match(script, /data-tv-focus-item/);
  assert.match(script, /sameZone/);
});

test("le contrôle souris produit un pointeur visible et relaie le survol DOM", () => {
  const script = buildMouseMoveScript(320.4, 180.7);
  assert.match(script, /elementFromPoint/);
  assert.match(script, /__warisat-tv-mouse-cursor/);
  assert.match(script, /new PointerEvent\("pointermove"/);
  assert.match(script, /new MouseEvent\("mousemove"/);
  assert.match(script, /pointerover/);
  assert.match(script, /pointerenter/);
  assert.match(script, /mouseout/);
  assert.match(script, /mouseenter/);
  assert.doesNotThrow(() => new Function(script));
  assert.match(buildMouseMoveScript(-5, Number.NaN), /const x = 0, y = 0/);
});

test("le serveur Films expose les cartes cliquables au D-pad et active la sélection avec OK", () => {
  const script = buildRemoteKeyScript("Enter", 0, "down");
  assert.match(script, /\[role=button\]/);
  assert.match(script, /\[role=link\]/);
  assert.match(script, /\[onclick\]/);
  assert.match(script, /active\.click\(\)/);
  assert.ok(script.indexOf("const focusable =") < script.indexOf('if (key === "Enter")'));
  assert.doesNotThrow(() => new Function(script));
});
