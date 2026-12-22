import test from "node:test";
import assert from "node:assert/strict";
import { buildMouseMoveScript, buildRemoteKeyScript } from "./tv-navigation.mjs";

test("la navigation D-pad n'est plus exposée par le pont navigateur", () => {
  for (const key of ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Enter", "Escape"]) {
    assert.throws(() => buildRemoteKeyScript(key), /commandes multimédias/);
  }
});

test("les commandes multimédias restent prises en charge sans calcul de focus", () => {
  const script = buildRemoteKeyScript("MediaPlayPause");
  assert.match(script, /MediaPlayPause/);
  assert.match(script, /video\.play\(\)/);
  assert.match(script, /video\.pause\(\)/);
  assert.doesNotMatch(script, /focusable|scrollIntoView|warisat-tv-focused/);
  assert.doesNotThrow(() => new Function(script));
});

test("le contrôle souris produit un pointeur visible et relaie le survol DOM", () => {
  const script = buildMouseMoveScript(320.4, 180.7);
  assert.match(script, /elementFromPoint/);
  assert.doesNotMatch(script, /__warisat-tv-mouse-cursor|createElement\("div"\)/);
  assert.match(script, /new PointerEvent\("pointermove"/);
  assert.match(script, /new MouseEvent\("mousemove"/);
  assert.match(script, /pointerover/);
  assert.match(script, /pointerenter/);
  assert.match(script, /mouseout/);
  assert.match(script, /mouseenter/);
  assert.match(script, /new Set\(newPath\)/);
  assert.match(buildMouseMoveScript(-5, Number.NaN), /const x = 0, y = 0/);
});
