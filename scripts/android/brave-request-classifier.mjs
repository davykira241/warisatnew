const RESOURCE_TYPES = new Map([
  ["document", "document"],
  ["iframe", "subdocument"],
  ["frame", "subdocument"],
  ["script", "script"],
  ["style", "stylesheet"],
  ["stylesheet", "stylesheet"],
  ["image", "image"],
  ["font", "font"],
  ["audio", "media"],
  ["video", "media"],
  ["track", "media"],
  ["object", "object"],
  ["embed", "object"],
  ["report", "csp_report"],
  ["manifest", "other"],
  ["worker", "script"],
  ["sharedworker", "script"],
  ["serviceworker", "script"]
]);

export function getBraveRequestHeader(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const key = Object.keys(headers).find(candidate => candidate.toLowerCase() === name.toLowerCase());
  const value = key ? headers[key] : "";
  return typeof value === "string" ? value.trim() : "";
}

export function classifyBraveRequestType(request = {}) {
  const headers = request.headers || {};
  const destination = getBraveRequestHeader(headers, "sec-fetch-dest").toLowerCase();
  if (RESOURCE_TYPES.has(destination)) return RESOURCE_TYPES.get(destination);

  const mode = getBraveRequestHeader(headers, "sec-fetch-mode").toLowerCase();
  if (mode === "navigate") return "document";

  const accept = getBraveRequestHeader(headers, "accept").toLowerCase();
  if (accept.includes("text/css")) return "stylesheet";
  if (accept.startsWith("image/")) return "image";
  if (accept.startsWith("font/")) return "font";
  if (accept.startsWith("audio/") || accept.startsWith("video/")) return "media";
  if (accept.includes("text/html") && String(request.method || "GET").toUpperCase() === "GET") {
    return "document";
  }

  return "xmlhttprequest";
}

export function getBraveRequestSource(request = {}, fallbackUrl = "") {
  return getBraveRequestHeader(request.headers, "referer") || fallbackUrl || "";
}
