export function buildBraveCosmeticScript(resources = {}, options = {}) {
  const criticalMemoryMode = options.criticalMemory === true;
  const lowMemoryMode = options.lowMemory === true || criticalMemoryMode;
  const inventoryNodeLimit = criticalMemoryMode ? 800 : (lowMemoryMode ? 2000 : 3000);
  const inventoryDelayMs = criticalMemoryMode ? 1800 : (lowMemoryMode ? 1200 : 500);
  const mutationWorkDelayMs = criticalMemoryMode ? 900 : (lowMemoryMode ? 450 : 120);
  const proceduralActionLimit = criticalMemoryMode ? 500 : (lowMemoryMode ? 600 : 750);
  const selectors = Array.isArray(resources.hideSelectors)
    ? resources.hideSelectors.filter(value => typeof value === "string" && value.length > 0 && value.length < 1000).slice(0, 3000)
    : [];
  const proceduralActions = Array.isArray(resources.proceduralActions)
    ? resources.proceduralActions.filter(value => typeof value === "string" && value.length > 0).slice(0, proceduralActionLimit)
    : [];
  const exceptions = Array.isArray(resources.exceptions)
    ? resources.exceptions.filter(value => typeof value === "string").slice(0, 5000)
    : [];
  const injectedScript = typeof resources.injectedScript === "string" ? resources.injectedScript : "";
  const css = selectors.map(selector => selector + " { display:none!important; visibility:hidden!important; }").join("\n");

  return `(function(){
    "use strict";
    var lowMemoryMode = ${JSON.stringify(lowMemoryMode)};
    var criticalMemoryMode = ${JSON.stringify(criticalMemoryMode)};
    var inventoryNodeLimit = ${inventoryNodeLimit};
    var inventoryDelayMs = ${inventoryDelayMs};
    var mutationWorkDelayMs = ${mutationWorkDelayMs};
    var styleId = "warisat-brave-cosmetic-filters";
    var cssText = ${JSON.stringify(css)};
    try {
      var style = document.getElementById(styleId);
      if (!cssText) {
        if (style) style.remove();
      } else {
        if (!style) {
          style = document.createElement("style");
          style.id = styleId;
          (document.head || document.documentElement).appendChild(style);
        }
        style.textContent = cssText;
      }
    } catch (_) {}

    var encodedRules = ${JSON.stringify(proceduralActions)};
    var cosmeticExceptions = ${JSON.stringify(exceptions)};
    function parseRule(value) {
      try { return JSON.parse(value); } catch (_) { return null; }
    }
    function queryElements(root, selector) {
      if (!selector || typeof selector !== "string" || selector.length > 1000) return [];
      try { return Array.from(root.querySelectorAll(selector)).slice(0, 1000); }
      catch (_) { return []; }
    }
    function matchesAttribute(element, expression) {
      if (typeof expression !== "string" || expression.length > 500) return false;
      var match = expression.match(/^([A-Za-z_:][\\w:.-]*)(?:\\s*([~|^$*]?=)\\s*["']?([^"']*)["']?)?$/);
      if (!match) return false;
      var name = match[1], operator = match[2], expected = match[3] || "";
      if (!element.hasAttribute(name)) return false;
      if (!operator) return true;
      var actual = element.getAttribute(name) || "";
      switch (operator) {
        case "=": return actual === expected;
        case "^=": return actual.startsWith(expected);
        case "$=": return actual.endsWith(expected);
        case "*=": return actual.includes(expected);
        case "~=": return actual.split(/\\s+/).includes(expected);
        case "|=": return actual === expected || actual.startsWith(expected + "-");
        default: return false;
      }
    }
    function matchesCss(element, expression, pseudo) {
      if (typeof expression !== "string" || expression.length > 500) return false;
      var match = expression.match(/^([\\w-]+)\\s*:\\s*(.+)$/);
      if (!match) return false;
      try {
        return getComputedStyle(element, pseudo || "").getPropertyValue(match[1]).trim() === match[2].trim();
      } catch (_) { return false; }
    }
    function applyOperator(elements, operator) {
      if (!operator || typeof operator.arg !== "string") return [];
      var arg = operator.arg;
      try {
        switch (operator.type) {
          case "has-text": {
            var needle = arg.toLocaleLowerCase();
            return elements.filter(function(element) {
              return String(element.textContent || "").toLocaleLowerCase().includes(needle);
            });
          }
          case "matches-attr":
            return elements.filter(function(element) { return matchesAttribute(element, arg); });
          case "matches-path": {
            var expression = new RegExp(arg);
            return expression.test(location.pathname + location.search) ? elements : [];
          }
          case "min-text-length": {
            var minimum = Number.parseInt(arg, 10);
            if (!Number.isFinite(minimum)) return [];
            return elements.filter(function(element) {
              return String(element.textContent || "").trim().length >= minimum;
            });
          }
          case "matches-css":
            return elements.filter(function(element) { return matchesCss(element, arg, ""); });
          case "matches-css-before":
            return elements.filter(function(element) { return matchesCss(element, arg, "::before"); });
          case "matches-css-after":
            return elements.filter(function(element) { return matchesCss(element, arg, "::after"); });
          case "upward": {
            var depth = Number.parseInt(arg, 10);
            if (Number.isFinite(depth)) {
              return elements.map(function(element) {
                var current = element;
                for (var index = 0; index < Math.min(Math.max(depth, 0), 20) && current; index++) {
                  current = current.parentElement;
                }
                return current;
              }).filter(Boolean);
            }
            if (arg.length > 500) return [];
            return elements.map(function(element) {
              try { return element.closest(arg); } catch (_) { return null; }
            }).filter(Boolean);
          }
          default:
            // Un opérateur non pris en charge ne doit jamais masquer un élément par approximation.
            return [];
        }
      } catch (_) { return []; }
    }
    function getCandidates(operators) {
      var candidates = [];
      for (var index = 0; index < operators.length; index++) {
        var operator = operators[index];
        if (!operator || typeof operator.type !== "string") return [];
        if (operator.type === "css-selector") {
          candidates = candidates.length === 0
            ? queryElements(document, operator.arg)
            : candidates.flatMap(function(element) { return queryElements(element, operator.arg); });
        } else if (operator.type === "xpath") {
          try {
            var snapshot = document.evaluate(String(operator.arg || ""), document, null, XPathResult.ORDERED_NODE_SNAPSHOT_TYPE, null);
            var matches = [];
            for (var i = 0; i < snapshot.snapshotLength && i < 1000; i++) {
              var node = snapshot.snapshotItem(i);
              if (node && node.nodeType === 1) matches.push(node);
            }
            candidates = matches;
          } catch (_) { candidates = []; }
        } else {
          candidates = applyOperator(candidates, operator);
        }
        if (candidates.length === 0) break;
        if (candidates.length > 1000) candidates = candidates.slice(0, 1000);
      }
      return candidates;
    }
    function applyAction(element, action) {
      if (!element || !element.isConnected) return;
      if (!action) {
        element.style.setProperty("display", "none", "important");
        return;
      }
      var arg = typeof action.arg === "string" ? action.arg : "";
      switch (action.type) {
        case "remove":
          element.remove();
          break;
        case "style":
          if (arg.length <= 2000) element.style.cssText += ";" + arg;
          break;
        case "remove-attr":
          if (/^[A-Za-z_:][\\w:.-]*$/.test(arg)) element.removeAttribute(arg);
          break;
        case "remove-class":
          if (arg && !/[\\s"'<>]/.test(arg)) element.classList.remove(arg);
          break;
        default:
          element.style.setProperty("display", "none", "important");
          break;
      }
    }
    function runProcedural() {
      for (var index = 0; index < encodedRules.length; index++) {
        var rule = parseRule(encodedRules[index]);
        if (!rule || !Array.isArray(rule.selector) || rule.selector.length === 0) continue;
        var candidates = getCandidates(rule.selector);
        candidates.slice(0, 1000).forEach(function(element) { applyAction(element, rule.action); });
      }
    }
    function collectInventory() {
      var classes = new Set(), ids = new Set();
      var nodes = document.querySelectorAll("[class], [id]");
      for (var index = 0; index < nodes.length && index < inventoryNodeLimit; index++) {
        var node = nodes[index];
        if (node.id) ids.add(node.id);
        if (node.classList) node.classList.forEach(function(name) { if (name) classes.add(name); });
      }
      return { classes: Array.from(classes), ids: Array.from(ids) };
    }
    var lastInventorySignature = "";
    var inventoryQueued = false;
    function sendInventory() {
      if (inventoryQueued) return;
      inventoryQueued = true;
      setTimeout(function() {
        inventoryQueued = false;
        try {
          if (!window.mobileApp || typeof window.mobileApp.postMessage !== "function") return;
          var inventory = collectInventory();
          var signature = JSON.stringify([inventory.classes, inventory.ids]);
          if (signature === lastInventorySignature) return;
          lastInventorySignature = signature;
          window.mobileApp.postMessage({ detail: {
            message: "warisatBraveDomInventory",
            pageUrl: location.href,
            classes: inventory.classes,
            ids: inventory.ids,
            exceptions: cosmeticExceptions
          }});
        } catch (_) {}
      }, inventoryDelayMs);
    }
    var mutationWorkQueued = false;
    function scheduleMutationWork() {
      if (mutationWorkQueued) return;
      mutationWorkQueued = true;
      setTimeout(function() {
        mutationWorkQueued = false;
        try { runProcedural(); } catch (_) {}
        sendInventory();
      }, mutationWorkDelayMs);
    }
    try { runProcedural(); } catch (_) {}
    try {
      if (window.__warisatBraveCosmeticObserver) window.__warisatBraveCosmeticObserver.disconnect();
      window.__warisatBraveCosmeticObserver = new MutationObserver(function(records) {
        if (!records.some(function(record) {
          return (record.addedNodes && record.addedNodes.length) ||
            (record.type === "attributes" && (record.attributeName === "class" || record.attributeName === "id"));
        })) return;
        scheduleMutationWork();
      });
      window.__warisatBraveCosmeticObserver.observe(document.documentElement, {
        childList: true, subtree: true, attributes: true, attributeFilter: ["class", "id"]
      });
      sendInventory();
    } catch (_) {}
    try {
      if (${JSON.stringify(injectedScript)}.trim()) {
        var script = document.createElement("script");
        script.textContent = ${JSON.stringify(injectedScript)};
        var nonceSource = document.querySelector("script[nonce]");
        if (nonceSource) script.nonce = nonceSource.nonce;
        (document.head || document.documentElement).appendChild(script);
        script.remove();
      }
    } catch (_) {}
  })();`;
}


export function buildBraveGenericCosmeticScript(selectors = []) {
  const safeSelectors = Array.isArray(selectors)
    ? selectors.filter(value => typeof value === "string" && value.length > 0 && value.length < 1000).slice(0, 3000)
    : [];
  const css = safeSelectors.map(selector => selector + " { display:none!important; visibility:hidden!important; }").join("\\n");
  return `(function(){
    var id = "warisat-brave-generic-cosmetic-filters";
    var css = ${JSON.stringify(css)};
    try {
      var style = document.getElementById(id);
      if (!css) { if (style) style.remove(); return; }
      if (!style) {
        style = document.createElement("style");
        style.id = id;
        (document.head || document.documentElement).appendChild(style);
      }
      style.textContent = css;
    } catch (_) {}
  })();`;
}
