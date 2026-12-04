'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const COSMETIC_FILTERS_CHANNEL = 'warisat:brave-adblock:get-cosmetic-resources';

function requestCosmeticResources(classes = [], ids = []) {
    try {
        return ipcRenderer.sendSync(
            COSMETIC_FILTERS_CHANNEL,
            window.location.href,
            classes,
            ids
        ) || { selectors: [], injectedScript: '' };
    } catch {
        return { selectors: [], injectedScript: '' };
    }
}

function withDocumentRoot(callback) {
    const root = document.head || document.documentElement;
    if (root) {
        callback(root);
        return;
    }

    const observer = new MutationObserver(() => {
        const readyRoot = document.head || document.documentElement;
        if (!readyRoot) return;
        observer.disconnect();
        callback(readyRoot);
    });
    observer.observe(document, { childList: true, subtree: true });
}

function applyCosmeticSelectors(selectors) {
    if (!Array.isArray(selectors) || selectors.length === 0) return;
    withDocumentRoot(root => {
        const style = document.createElement('style');
        style.setAttribute('data-warisat-brave-cosmetics', 'true');
        style.textContent = selectors
            .filter(selector => typeof selector === 'string' && selector.length > 0 && selector.length < 1000)
            .slice(0, 3000)
            .map(selector => selector + ' { display: none !important; }')
            .join('\n');
        root.appendChild(style);
    });
}

function injectMainWorldScript(source) {
    if (typeof source !== 'string' || !source.trim()) return;
    withDocumentRoot(() => {
        try {
            contextBridge.executeInMainWorld({
                func: scriptSource => {
                    try {
                        const script = document.createElement('script');
                        script.textContent = scriptSource;
                        const root = document.head || document.documentElement;
                        if (!root) return;
                        root.appendChild(script);
                        script.remove();
                    } catch {}
                },
                args: [source]
            });
        } catch (error) {
            console.warn('[WariSat] Injection d’une ressource Brave impossible :', error.message);
        }
    });
}

function collectClassNamesAndIds() {
    const classes = new Set();
    const ids = new Set();
    const nodes = document.querySelectorAll('[class], [id]');

    for (let index = 0; index < nodes.length && index < 5000; index += 1) {
        const node = nodes[index];
        if (node.id) ids.add(node.id);
        if (node.classList) {
            for (const className of node.classList) {
                if (className) classes.add(className);
            }
        }
    }
    return { classes: Array.from(classes), ids: Array.from(ids) };
}

function installCosmeticFilters() {
    const base = requestCosmeticResources();
    applyCosmeticSelectors(base.selectors);
    injectMainWorldScript(base.injectedScript);

    const applyGenericFilters = () => {
        const names = collectClassNamesAndIds();
        const generic = requestCosmeticResources(names.classes, names.ids);
        applyCosmeticSelectors(generic.selectors);
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', applyGenericFilters, { once: true });
    } else {
        applyGenericFilters();
    }
}

// This function is executed in the page's main world; it intentionally contains
// no references to preload-only variables.
function installWarisatPopupProtection() {
    const pageWindow = window;
    if (!['http:', 'https:'].includes(pageWindow.location?.protocol)) return;
    const guardKey = '__warisatPopupGuardV1';
    if (pageWindow[guardKey]) return;

    try {
        Object.defineProperty(pageWindow, guardKey, {
            value: true,
            configurable: false,
            enumerable: false,
            writable: false
        });
    } catch {
        pageWindow[guardKey] = true;
    }

    const denyWindowOpen = () => null;
    try {
        Object.defineProperty(pageWindow, 'open', {
            configurable: false,
            enumerable: true,
            writable: false,
            value: denyWindowOpen
        });
    } catch {
        try { pageWindow.open = denyWindowOpen; } catch {}
    }

    const cancelNewContext = event => {
        const nodes = typeof event.composedPath === 'function'
            ? event.composedPath()
            : [event.target];
        const anchor = nodes.find(node =>
            node && node.nodeType === 1 && String(node.tagName).toUpperCase() === 'A'
        );
        if (!anchor) return;

        const target = String(anchor.target || anchor.getAttribute?.('target') || '').toLowerCase();
        const modifiedClick = event.button === 1 || event.ctrlKey || event.metaKey || event.shiftKey;
        if (target !== '_blank' && !modifiedClick) return;

        event.preventDefault();
        event.stopImmediatePropagation();
    };

    const cancelNewContextForm = event => {
        const form = event.target;
        if (!form || String(form.tagName).toUpperCase() !== 'FORM') return;
        if (String(form.target || '').toLowerCase() !== '_blank') return;

        event.preventDefault();
        event.stopImmediatePropagation();
    };

    document.addEventListener('click', cancelNewContext, true);
    document.addEventListener('auxclick', cancelNewContext, true);
    document.addEventListener('submit', cancelNewContextForm, true);
}

if (typeof contextBridge.executeInMainWorld === 'function') {
    if (window.location && ['http:', 'https:'].includes(window.location.protocol)) {
        installCosmeticFilters();
        try {
            contextBridge.executeInMainWorld({ func: installWarisatPopupProtection });
        } catch (error) {
            console.warn('[WariSat] Impossible d’installer la protection anti-popup :', error);
        }
    }
}
