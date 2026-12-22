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

test("le contrôle souris conserve le pointeur natif et relaie le survol DOM", () => {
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
  assert.match(script, /Android\/WebView affiche déjà le curseur matériel/);
  assert.match(script, /state\.target = target/);
  assert.match(script, /const x = 320, y = 181/);
  assert.doesNotThrow(() => new Function(script));
  assert.match(buildMouseMoveScript(-5, Number.NaN), /const x = 0, y = 0/);
});

test("le défilement de molette normalise les unités et regroupe les mouvements par image", async () => {
  const source = await import("node:fs/promises").then(fs => fs.readFile(new URL("../../index.html", import.meta.url), "utf8"));
  assert.match(source, /event\.deltaMode === 1 \? 16/);
  assert.match(source, /event\.deltaMode === 2 \? Math\.max\(120, rect\.height\)/);
  assert.match(source, /pendingWheel\.deltaY \+ deltaY/);
  assert.match(source, /requestAnimationFrame\(flushWheel\)/);
  assert.match(source, /type: 'scroll'/);
  assert.match(source, /mouseMoveLastSentAt > 0 && now - mouseMoveLastSentAt < 33/);
  assert.match(source, /mouseMoveLastSentAt = now/);
  const bridge = await import("node:fs/promises").then(fs => fs.readFile(new URL("../android-native-browser-entry.js", import.meta.url), "utf8"));
  assert.match(bridge, /last\?\.type === 'scroll'/);
  assert.match(bridge, /\(last\.deltaY \|\| 0\) \+ \(payload\.deltaY \|\| 0\)/);
});
