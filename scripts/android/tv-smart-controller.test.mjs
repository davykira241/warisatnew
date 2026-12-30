import test from "node:test";
import assert from "node:assert/strict";
import { resolveTvSmartPolicy } from "./tv-smart-controller.mjs";

test("TV Smart AI keeps native ad and tracker request filtering enabled in every memory profile", () => {
  for (const profile of [
    { isTV: true, lowMemoryTV: true, memoryPressure: "critical", availableRamMb: 64 },
    { isTV: true, lowMemoryTV: true, memoryPressure: "constrained", availableRamMb: 180 },
    { isTV: true, lowMemoryTV: false, memoryPressure: "normal", availableRamMb: 1200 }
  ]) {
    const policy = resolveTvSmartPolicy(profile);
    assert.equal(policy.requestFilteringPreserved, true);
    assert.equal(policy.supported, true);
  }
});

test("TV Smart AI drops filter refresh concurrency to one worker under critical memory pressure", () => {
  const policy = resolveTvSmartPolicy({
    isTV: true,
    lowMemoryTV: true,
    memoryPressure: "critical",
    availableRamMb: 72
  });
  assert.equal(policy.memoryPressure, "critical");
  assert.equal(policy.fetchConcurrency, 1);
  assert.equal(policy.cosmeticInventoryNodeLimit, 800);
  assert.equal(policy.cosmeticInventoryDelayMs, 1800);
  assert.equal(policy.cosmeticMutationDelayMs, 900);
});

test("low-memory TV uses a bounded two-worker profile while normal devices remain unchanged", () => {
  const tvPolicy = resolveTvSmartPolicy({ isTV: true, lowMemoryTV: true, availableRamMb: 320 });
  const normalPolicy = resolveTvSmartPolicy({ isTV: false, lowMemoryTV: false });
  assert.equal(tvPolicy.memoryPressure, "constrained");
  assert.equal(tvPolicy.fetchConcurrency, 2);
  assert.equal(normalPolicy.fetchConcurrency, 6);
  assert.equal(normalPolicy.cosmeticInventoryNodeLimit, 5000);
});

test("DNSGuard-first adaptive domain actions are exposed only for Smart TV profiles", () => {
  const tv = resolveTvSmartPolicy({ isTV: true, lowMemoryTV: true });
  const phone = resolveTvSmartPolicy({ isTV: false, lowMemoryTV: false });
  assert.equal(tv.dnsAiEnabled, true);
  assert.equal(tv.dnsGuardPrimaryResolver, true);
  assert.deepEqual(tv.dnsAiEvidenceThreshold, { signals: 4, distinctSites: 2 });
  assert.equal(phone.dnsAiEnabled, false);
  assert.equal(phone.dnsGuardPrimaryResolver, false);
  assert.equal(phone.dnsAiEvidenceThreshold, null);
});