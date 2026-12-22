const DIRECTION_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']);
const REMOTE_KEYS = new Set([...DIRECTION_KEYS, 'Enter', 'Escape', 'MediaPlayPause', 'MediaPlay', 'MediaPause', 'MediaStop', 'MediaNextTrack', 'MediaPreviousTrack']);
const FOCUSABLE_SELECTOR = ['a[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])', 'select:not([disabled])', 'textarea:not([disabled])', '[tabindex]:not([tabindex="-1"])', 'video[controls]'].join(',');

function viewFor(root) { return root?.defaultView || globalThis; }
function rectCenter(rect) { return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; }

export function chooseDirectionalCandidate(currentRect, candidates, key) {
    if (!currentRect || !DIRECTION_KEYS.has(key) || !Array.isArray(candidates)) return null;
    const origin = rectCenter(currentRect);
    let best = null, bestScore = Infinity;
    for (const candidate of candidates) {
        const rect = candidate?.rect || candidate;
        if (!rect || !['left', 'top', 'width', 'height'].every(name => Number.isFinite(rect[name]))) continue;
        const center = rectCenter(rect);
        const dx = center.x - origin.x, dy = center.y - origin.y;
        const primary = key === 'ArrowRight' ? dx : key === 'ArrowLeft' ? -dx : key === 'ArrowDown' ? dy : -dy;
        if (primary <= 1) continue;
        const secondary = key === 'ArrowRight' || key === 'ArrowLeft' ? Math.abs(dy) : Math.abs(dx);
        const score = primary + secondary * 1.45 + Math.hypot(dx, dy) * 0.035;
        if (score < bestScore) { best = candidate; bestScore = score; }
    }
    return best;
}

function isVisible(element, root) {
    if (!element?.getClientRects?.().length || element.disabled) return false;
    if (element.getAttribute?.('aria-disabled') === 'true' || element.closest?.('[hidden], [inert], [aria-hidden="true"], .hidden')) return false;
    const style = viewFor(root).getComputedStyle?.(element);
    return !style || (style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0' && style.pointerEvents !== 'none');
}
function visibleFocusableElements(root) {
    const view = viewFor(root);
    return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter(element => {
        if (!isVisible(element, root)) return false;
        const rect = element.getBoundingClientRect();
        const height = view.innerHeight || 0;
        const width = view.innerWidth || 0;
        return rect.bottom >= -height && rect.top <= height * 1.5
            && rect.right >= -width && rect.left <= width * 1.5;
    });
}
function initialCandidate(elements, root, key) {
    if (!elements.length) return null;
    const view = viewFor(root), cx = (view.innerWidth || 0) / 2, cy = (view.innerHeight || 0) / 2;
    return elements.reduce((best, element) => {
        const center = rectCenter(element.getBoundingClientRect());
        const primary = key === 'ArrowUp' ? -center.y : key === 'ArrowLeft' ? center.x : key === 'ArrowRight' ? -center.x : center.y;
        const secondary = key === 'ArrowLeft' || key === 'ArrowRight' ? Math.abs(center.y - cy) : Math.abs(center.x - cx);
        const score = primary + secondary * 0.8;
        return !best || score < best.score ? { element, score } : best;
    }, null)?.element || elements[0];
}
function canScroll(element, key) {
    if (!element) return false;
    const vertical = key === 'ArrowUp' || key === 'ArrowDown';
    const position = vertical ? element.scrollTop : element.scrollLeft;
    const client = vertical ? element.clientHeight : element.clientWidth;
    const total = vertical ? element.scrollHeight : element.scrollWidth;
    const max = Math.max(0, total - client);
    if (max <= 2) return false;
    return key === 'ArrowDown' || key === 'ArrowRight' ? position < max - 1 : position > 1;
}
function scrollableAncestors(root, active, key) {
    const vertical = key === 'ArrowUp' || key === 'ArrowDown', view = viewFor(root), result = [];
    let node = active && active !== root.body ? active.parentElement : null;
    while (node && node !== root.documentElement) {
        const style = view.getComputedStyle?.(node), overflow = vertical ? style?.overflowY : style?.overflowX;
        const total = vertical ? node.scrollHeight : node.scrollWidth, client = vertical ? node.clientHeight : node.clientWidth;
        if (total > client + 2 && /auto|scroll|overlay/.test(overflow || '')) result.push(node);
        node = node.parentElement;
    }
    if (!result.length) {
        for (const candidate of root.querySelectorAll('[data-tv-scroll], main, section, article, div')) {
            if (!isVisible(candidate, root)) continue;
            const style = view.getComputedStyle?.(candidate), overflow = vertical ? style?.overflowY : style?.overflowX;
            const total = vertical ? candidate.scrollHeight : candidate.scrollWidth, client = vertical ? candidate.clientHeight : candidate.clientWidth;
            if (total > client + 2 && /auto|scroll|overlay/.test(overflow || '')) result.push(candidate);
        }
    }
    const documentScroller = root.scrollingElement || root.documentElement;
    if (documentScroller && !result.includes(documentScroller)) result.push(documentScroller);
    return result;
}
function scrollForDirection(root, active, key, repeatCount = 0) {
    const target = scrollableAncestors(root, active, key).find(candidate => canScroll(candidate, key));
    if (!target?.scrollBy) return false;
    const vertical = key === 'ArrowUp' || key === 'ArrowDown', extent = vertical ? target.clientHeight : target.clientWidth;
    const fraction = repeatCount > 0 ? 0.075 : 0.14;
    const distance = Math.max(36, Math.min(112, Math.round((extent || 240) * fraction)));
    const sign = key === 'ArrowDown' || key === 'ArrowRight' ? 1 : -1;
    target.scrollBy({ top: vertical ? distance * sign : 0, left: vertical ? 0 : distance * sign, behavior: 'auto' });
    return true;
}
function resolveFocusScope(root, active) {
    const selector = '[data-tv-focus-scope], [role="dialog"], [aria-modal="true"]';
    const activeScope = active?.closest?.(selector);
    if (activeScope && isVisible(activeScope, root)) return activeScope;
    const modal = root.querySelector?.(
        '#tv-settings-drawer:not(.hidden), #vypn-drawer:not(.hidden), #auth-screen:not(.hidden), #subscription-screen:not(.hidden), #device-limit-screen:not(.hidden), #admin-panel:not(.hidden), #admin-choice-modal:not(.hidden), [role="dialog"][aria-modal="true"]'
    );
    return modal && isVisible(modal, root) ? modal : root;
}

function focusElement(element) {
    if (!element?.focus) return false;
    element.focus({ preventScroll: true });
    element.scrollIntoView?.({ behavior: 'auto', block: 'nearest', inline: 'nearest' });
    return true;
}

const ZONE_SELECTOR = [
    '[data-tv-zone]', '[data-tv-focus-scope]', '[role="dialog"]', '[aria-modal="true"]',
    '#tv-top-bar', 'nav', 'aside', '[role="navigation"]', '[role="tablist"]',
    '[data-tv-carousel]', '[data-tv-scroll]', 'main', 'section', 'article'
].join(',');
const focusMemory = new WeakMap();

export function getTVFocusZone(element, root = element?.ownerDocument) {
    const zone = element?.closest?.(ZONE_SELECTOR);
    if (!zone || zone === root?.documentElement || zone === root?.body) return root || null;
    return zone;
}

function rememberFocus(element, root) {
    if (!element || !root) return;
    const zone = getTVFocusZone(element, root);
    if (zone && typeof zone === 'object') focusMemory.set(zone, element);
}

function rememberedInZone(zone, root) {
    const remembered = zone && typeof zone === 'object' ? focusMemory.get(zone) : null;
    return remembered && root.contains(remembered) && isVisible(remembered, root) ? remembered : null;
}

function focusTargetFor(element) {
    return element?.closest?.('[data-tv-focus-item], [role="option"], [role="listitem"], li, article, [class*="channel-item"], [class*="channel-row"]') || element;
}

export function navigateDocument(root, key, repeatCount = 0) {
    if (!root?.querySelectorAll || !REMOTE_KEYS.has(key) || key.startsWith('Media')) return false;
    const active = root.activeElement || root.body;
    const editing = active && (active.matches?.('input, textarea, select, [contenteditable="true"]') || active.isContentEditable);
    if (editing) return false;
    const scope = resolveFocusScope(root, active);
    const elements = visibleFocusableElements(scope);
    const current = elements.includes(active) ? active : null;
    const activeZone = current ? getTVFocusZone(current, root) : scope;

    if (key === 'Enter') {
        if (current && typeof current.click === 'function') { current.click(); return true; }
        const remembered = rememberedInZone(activeZone, root);
        return focusElement(remembered || initialCandidate(elements, root, 'ArrowDown'));
    }
    if (key === 'Escape') return false;
    if (!DIRECTION_KEYS.has(key)) return false;

    if (!current) {
        const remembered = rememberedInZone(activeZone, root);
        const first = remembered || initialCandidate(elements, root, key);
        return first ? focusElement(first) : scrollForDirection(root, active, key, repeatCount);
    }

    const directional = elements.filter(element => element !== current).map(element => ({
        element, rect: element.getBoundingClientRect()
    }));
    const sameZone = directional.filter(candidate => getTVFocusZone(candidate.element, root) === activeZone);
    let next = chooseDirectionalCandidate(current.getBoundingClientRect(), sameZone, key);

    // Stay inside the current zone whenever a directional destination exists.
    // Only cross into another zone when the current zone has no valid target.
    if (!next) {
        const otherZones = directional.filter(candidate => getTVFocusZone(candidate.element, root) !== activeZone);
        next = chooseDirectionalCandidate(current.getBoundingClientRect(), otherZones, key);
        if (next) {
            const targetZone = getTVFocusZone(next.element, root);
            const remembered = rememberedInZone(targetZone, root);
            if (remembered) {
                const rememberedCandidate = { element: remembered, rect: remembered.getBoundingClientRect() };
                if (chooseDirectionalCandidate(current.getBoundingClientRect(), [rememberedCandidate], key)) {
                    next = rememberedCandidate;
                }
            }
        }
    }

    if (next?.element) {
        rememberFocus(current, root);
        return focusElement(next.element);
    }
    return scrollForDirection(root, current, key, repeatCount);
}

export function buildMouseMoveScript(x, y) {
    const px = Math.max(0, Math.round(Number.isFinite(Number(x)) ? Number(x) : 0));
    const py = Math.max(0, Math.round(Number.isFinite(Number(y)) ? Number(y) : 0));
    return [
        '(() => {',
        '  const x = ' + px + ', y = ' + py + ';',
        '  const target = document.elementFromPoint(x, y) || document.body || document.documentElement;',
        '  if (!target) return false;',
        '  let cursor = document.getElementById("__warisat-tv-mouse-cursor");',
        '  if (!cursor) {',
        '    cursor = document.createElement("div");',
        '    cursor.id = "__warisat-tv-mouse-cursor";',
        '    cursor.setAttribute("aria-hidden", "true");',
        '    cursor.style.cssText = "position:fixed;left:0;top:0;width:19px;height:25px;z-index:2147483647;pointer-events:none;clip-path:polygon(0 0,0 100%,29% 74%,46% 100%,59% 94%,42% 68%,78% 68%);background:#fff;filter:drop-shadow(1px 1px 1px #000);transform:translate3d(" + x + "px," + y + "px,0);will-change:transform";',
        '    (document.documentElement || document.body).appendChild(cursor);',
        '  } else { cursor.style.transform = "translate3d(" + x + "px," + y + "px,0)"; }',
        '  const state = window.__warisatTVMouseState || (window.__warisatTVMouseState = { target: null });',
        '  const previous = state.target && state.target.isConnected ? state.target : null;',
        '  const pointerInit = { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: "mouse", isPrimary: true, clientX: x, clientY: y, screenX: x, screenY: y, buttons: 0 };',
        '  const mouseInit = { bubbles: true, cancelable: true, composed: true, view: window, clientX: x, clientY: y, screenX: x, screenY: y, button: 0, buttons: 0 };',
        '  if (previous && previous !== target) {',
        '    previous.dispatchEvent(new PointerEvent("pointerout", { ...pointerInit, relatedTarget: target }));',
        '    previous.dispatchEvent(new MouseEvent("mouseout", { ...mouseInit, relatedTarget: target }));',
        '  }',
        '  if (previous !== target) {',
        '    const oldPath = []; const newPath = [];',
        '    for (let node = previous; node && node.nodeType === 1; node = node.parentElement) oldPath.push(node);',
        '    for (let node = target; node && node.nodeType === 1; node = node.parentElement) newPath.push(node);',
        '    const common = oldPath.find(node => newPath.includes(node)) || null;',
        '    for (const node of oldPath) { if (node === common) break; node.dispatchEvent(new PointerEvent("pointerleave", { ...pointerInit, bubbles: false, relatedTarget: target })); node.dispatchEvent(new MouseEvent("mouseleave", { ...mouseInit, bubbles: false, relatedTarget: target })); }',
        '    for (const node of newPath.slice().reverse()) { if (node === common) continue; node.dispatchEvent(new PointerEvent("pointerenter", { ...pointerInit, bubbles: false, relatedTarget: previous })); node.dispatchEvent(new MouseEvent("mouseenter", { ...mouseInit, bubbles: false, relatedTarget: previous })); }',
        '    target.dispatchEvent(new PointerEvent("pointerover", { ...pointerInit, relatedTarget: previous }));',
        '    target.dispatchEvent(new MouseEvent("mouseover", { ...mouseInit, relatedTarget: previous }));',
        '  }',
        '  target.dispatchEvent(new PointerEvent("pointermove", pointerInit));',
        '  target.dispatchEvent(new MouseEvent("mousemove", mouseInit));',
        '  state.target = target;',
        '  state.x = x; state.y = y;',
        '  return true;',
        '})();'
    ].join("\n");
}

export function buildRemoteKeyScript(key, repeatCount = 0, action = 'down') {
    if (!REMOTE_KEYS.has(key)) throw new TypeError('Touche télécommande non prise en charge.');
    const lines = [
        '(() => {',
        '  const key = ' + JSON.stringify(key) + ';',
        '  const repeatCount = ' + Math.max(0, Math.min(100, Number(repeatCount) || 0)) + ';',
        '  const action = ' + JSON.stringify(action === 'up' ? 'up' : 'down') + ';',
        '  const map = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 27, MediaPlayPause: 179, MediaPlay: 179, MediaPause: 179, MediaStop: 178, MediaNextTrack: 176, MediaPreviousTrack: 177 };',
        '  const event = new KeyboardEvent(action === "up" ? "keyup" : "keydown", { key, code: key, bubbles: true, cancelable: true, composed: true, repeat: repeatCount > 0 });',
        '  try { Object.defineProperty(event, "keyCode", { get: () => map[key] || 0 }); Object.defineProperty(event, "which", { get: () => map[key] || 0 }); } catch (_) {}',
        '  (document.activeElement || document.body || document).dispatchEvent(event);',
        '  if (action === "up" || event.defaultPrevented) return true;',
        '  const focusStyleId = "warisat-tv-navigation-focus-style";',
        '  if (!document.getElementById(focusStyleId)) { const style = document.createElement("style"); style.id = focusStyleId; style.textContent = ".warisat-tv-focused{outline:3px solid #f4c95d!important;outline-offset:3px!important;border-radius:7px!important;box-shadow:0 0 0 4px rgba(244,201,93,.18)!important}"; (document.head || document.documentElement).appendChild(style); }',
        '  const markFocus = element => { document.querySelector(".warisat-tv-focused")?.classList.remove("warisat-tv-focused"); element?.classList?.add("warisat-tv-focused"); };',
        '  const active = document.activeElement || document.body;',
        '  const editing = active?.matches?.("input, textarea, select, [contenteditable=true]") || active?.isContentEditable;',
        '  if (editing) return true;',
        '  if (key.startsWith("Media")) { const video = document.querySelector("video"); if (video) { if (key === "MediaPlay" || (key === "MediaPlayPause" && video.paused)) void video.play().catch(() => {}); else if (key === "MediaPause" || key === "MediaStop" || key === "MediaPlayPause") video.pause(); if (key === "MediaStop") { try { video.currentTime = 0; } catch (_) {} } } return true; }',
        '  const selector = "a[href], button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), [role=button]:not([aria-disabled=true]), [role=link], [onclick], [data-tv-focus-item], [data-focusable=true], [tabindex]:not([tabindex=\"-1\"]), video[controls]";',
        '  const visible = e => { if (!e.getClientRects().length || e.disabled || e.getAttribute("aria-disabled") === "true" || e.closest("[hidden], [inert], [aria-hidden=\"true\"], .hidden")) return false; const style = getComputedStyle(e); if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none" || style.opacity === "0") return false; const r = e.getBoundingClientRect(); return r.bottom >= -innerHeight && r.top <= innerHeight * 1.5 && r.right >= -innerWidth && r.left <= innerWidth * 1.5; };',
        '  const focusable = Array.from(document.querySelectorAll(selector)).filter(visible);',
        '  if (key === "Enter") { if (active && active !== document.body && active !== document.documentElement && typeof active.click === "function") { active.click(); return true; } const first = focusable.filter(visible).sort((a, b) => { const ar = a.getBoundingClientRect(), br = b.getBoundingClientRect(); const ac = Math.hypot(ar.left + ar.width / 2 - innerWidth / 2, ar.top + ar.height / 2 - innerHeight / 2); const bc = Math.hypot(br.left + br.width / 2 - innerWidth / 2, br.top + br.height / 2 - innerHeight / 2); return ac - bc; })[0]; if (first) { first.focus({ preventScroll: true }); markFocus(first.closest("[data-tv-focus-item], [role=button], [role=link], article, li") || first); first.scrollIntoView({ behavior: "auto", block: "nearest", inline: "nearest" }); return true; } return false; }',
        '  const zoneSelector = "[data-tv-zone], [data-tv-focus-scope], [role=dialog], [aria-modal=true], #tv-top-bar, nav, aside, [role=navigation], [role=tablist], [data-tv-carousel], [data-tv-scroll], main, section, article";',
        '  const zoneOf = element => element?.closest?.(zoneSelector) || document.documentElement;',
        '  const zoneId = zone => { if (zone === document.documentElement) return "root"; if (!zone.dataset.tvFocusZoneId) zone.dataset.tvFocusZoneId = "zone-" + Math.random().toString(36).slice(2); return zone.dataset.tvFocusZoneId; };',
        '  const focusMemory = window.__warisatTVFocusMemory || (window.__warisatTVFocusMemory = Object.create(null));',
        '  const current = focusable.includes(active) ? active : null;',
        '  const activeZone = zoneOf(current || active);',
        '  const from = current ? current.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };',
        '  const cx = from.left + from.width / 2, cy = from.top + from.height / 2;',
        '  let best = null, bestScore = Infinity;',
        '  for (const element of focusable) { if (element === current) continue; const rect = element.getBoundingClientRect(); const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2; const dx = x - cx, dy = y - cy; const primary = key === "ArrowRight" ? dx : key === "ArrowLeft" ? -dx : key === "ArrowDown" ? dy : -dy; if (primary <= 1) continue; const secondary = key === "ArrowRight" || key === "ArrowLeft" ? Math.abs(dy) : Math.abs(dx); const sameZone = zoneOf(element) === activeZone; const score = primary + secondary * 1.45 + Math.hypot(dx, dy) * 0.035 + (sameZone ? 0 : 100000); if (score < bestScore) { best = element; bestScore = score; } }',
        '  if (best) { if (current) focusMemory[zoneId(activeZone)] = current; const targetZone = zoneOf(best); if (targetZone !== activeZone) { const remembered = focusMemory[zoneId(targetZone)]; if (remembered && document.contains(remembered) && visible(remembered)) { const rect = remembered.getBoundingClientRect(); const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2; const dx = x - cx, dy = y - cy; const primary = key === "ArrowRight" ? dx : key === "ArrowLeft" ? -dx : key === "ArrowDown" ? dy : -dy; if (primary > 1) best = remembered; } } best.focus({ preventScroll: true }); markFocus(best.closest("[data-tv-focus-item], [role=option], [role=listitem], li, article, [class*=\"channel-item\"], [class*=\"channel-row\"]") || best); best.scrollIntoView({ behavior: "auto", block: "nearest", inline: "nearest" }); focusMemory[zoneId(zoneOf(best))] = best; return true; }',
        '  const vertical = key === "ArrowUp" || key === "ArrowDown"; let node = current ? current.parentElement : null, scroller = null;',
        '  while (node && node !== document.documentElement) { const style = getComputedStyle(node); const overflow = vertical ? style.overflowY : style.overflowX; const total = vertical ? node.scrollHeight : node.scrollWidth; const client = vertical ? node.clientHeight : node.clientWidth; if (total > client + 2 && /auto|scroll|overlay/.test(overflow)) { const pos = vertical ? node.scrollTop : node.scrollLeft; const max = Math.max(0, total - client); const canMove = key === "ArrowDown" || key === "ArrowRight" ? pos < max - 1 : pos > 1; if (canMove) { scroller = node; break; } } node = node.parentElement; }',
        '  if (!scroller) scroller = document.scrollingElement || document.documentElement;',
        '  const extent = vertical ? scroller.clientHeight : scroller.clientWidth;',
        '  const distance = Math.max(36, Math.min(112, Math.round((extent || 240) * (repeatCount > 0 ? 0.075 : 0.14))));',
        '  const sign = key === "ArrowDown" || key === "ArrowRight" ? 1 : -1;',
        '  scroller.scrollBy({ top: vertical ? distance * sign : 0, left: vertical ? 0 : distance * sign, behavior: "auto" });',
        '  return true;',
        '})();'
    ];
    return lines.join('\n');
}

export function installTVNavigation(target) {
    if (!target?.document) return false;
    const root = target.document;
    let lastFocusTarget = null;
    root.addEventListener?.('focusin', event => {
        const element = event.target;
        if (!element || element === root.body || element === root.documentElement) return;
        if (lastFocusTarget && lastFocusTarget !== element) {
            lastFocusTarget.classList?.remove('warisat-tv-focused');
        }
        const targetElement = focusTargetFor(element);
        targetElement?.classList?.add('warisat-tv-focused');
        rememberFocus(element, root);
        lastFocusTarget = targetElement;
    }, true);
    root.addEventListener?.('focusout', event => {
        const targetElement = focusTargetFor(event.target);
        targetElement?.classList?.remove('warisat-tv-focused');
    }, true);
    target.WarisatTVNavigation = Object.freeze({
        navigateDocument: (key, repeatCount = 0) => navigateDocument(root, key, repeatCount),
        focusFirst: () => {
            const elements = visibleFocusableElements(root);
            return focusElement(initialCandidate(elements, root, 'ArrowDown'));
        },
        getFocusZone: element => getTVFocusZone(element, root)
    });
    root.documentElement?.classList?.add('android-tv-navigation-ready');
    return true;
}
