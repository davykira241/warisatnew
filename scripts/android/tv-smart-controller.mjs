export function resolveTvSmartPolicy(profile = {}) {
  const isTV = profile?.isTV === true;
  const lowMemoryTV = isTV && profile?.lowMemoryTV === true;
  const declaredPressure = String(profile?.memoryPressure || "").toLowerCase();
  const memoryPressure = !isTV
    ? "normal"
    : (declaredPressure === "critical" || profile?.memoryLow === true
      ? "critical"
      : (declaredPressure === "constrained" || lowMemoryTV ? "constrained" : "normal"));

  return Object.freeze({
    supported: isTV,
    lowMemoryTV,
    memoryPressure,
    availableRamMb: Math.max(0, Number(profile?.availableRamMb) || 0),
    fetchConcurrency: isTV ? (memoryPressure === "critical" ? 1 : (lowMemoryTV ? 2 : 6)) : 6,
    cosmeticInventoryNodeLimit: memoryPressure === "critical" ? 800 : (lowMemoryTV ? 2000 : 5000),
    cosmeticInventoryDelayMs: memoryPressure === "critical" ? 1800 : (lowMemoryTV ? 1200 : 200),
    cosmeticMutationDelayMs: memoryPressure === "critical" ? 900 : (lowMemoryTV ? 450 : 0),
    requestFilteringPreserved: true,
    dnsAiEnabled: isTV,
    dnsGuardPrimaryResolver: isTV,
    dnsAiEvidenceThreshold: isTV ? Object.freeze({ signals: 4, distinctSites: 2 }) : null
  });
}
