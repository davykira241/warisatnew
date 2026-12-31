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
        ) || { selectors: [], injectedScript: '', proceduralActions: [] };
    } catch {
        return { selectors: [], injectedScript: '', proceduralActions: [] };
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
                        const nonceSource = document.querySelector('script[nonce]');
                        if (nonceSource) script.nonce = nonceSource.nonce;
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

function queryElements(root, selector) {
    if (!selector || typeof selector !== 'string' || selector.length > 1000) return [];
    try {
        return Array.from(root.querySelectorAll(selector)).slice(0, 1000);
    } catch {
        return [];
    }
}

function matchesAttribute(element, expression) {
    if (typeof expression !== 'string' || expression.length > 500) return false;
    const match = expression.match(/^([A-Za-z_:][\w:.-]*)(?:\s*([~|^$*]?=)\s*["']?([^"']*)["']?)?$/);
    if (!match) return false;
    const [, name, operator, expected = ''] = match;
    if (!element.hasAttribute(name)) return false;
    if (!operator) return true;
    const actual = element.getAttribute(name) || '';
    switch (operator) {
        case '=': return actual === expected;
        case '^=': return actual.startsWith(expected);
        case '$=': return actual.endsWith(expected);
        case '*=': return actual.includes(expected);
        case '~=': return actual.split(/\s+/).includes(expected);
        case '|=': return actual === expected || actual.startsWith(expected + '-');
        default: return false;
    }
}

function matchesCss(element, expression, pseudo = '') {
    if (typeof expression !== 'string' || expression.length > 500) return false;
    const match = expression.match(/^([\w-]+)\s*:\s*(.+)$/);
    if (!match) return false;
    try {
        const value = getComputedStyle(element, pseudo).getPropertyValue(match[1]).trim();
        return value === match[2].trim();
    } catch {
        return false;
    }
}

function applyProceduralActionFilters(actions) {
    if (!Array.isArray(actions) || actions.length === 0) return;
    for (const encoded of actions.slice(0, 500)) {
        let filter;
        try {
            filter = typeof encoded === 'string' ? JSON.parse(encoded) : encoded;
        } catch {
            continue;
        }
        const operators = Array.isArray(filter?.selector) ? filter.selector : [];
        if (operators.length === 0) continue;

        let candidates = [];
        for (const operator of operators) {
            const type = operator?.type;
            const arg = operator?.arg;
            switch (type) {
                case 'css-selector':
                    candidates = candidates.length === 0
                        ? queryElements(document, arg)
                        : candidates.flatMap(element => queryElements(element, arg));
                    break;
                case 'has-text': {
                    const needle = String(arg || '').toLocaleLowerCase();
                    candidates = candidates.filter(element =>
                        String(element.textContent || '').toLocaleLowerCase().includes(needle)
                    );
                    break;
                }
                case 'min-text-length': {
                    const minimum = Number.parseInt(arg, 10);
                    if (Number.isFinite(minimum)) {
                        candidates = candidates.filter(element =>
                            String(element.textContent || '').trim().length >= minimum
                        );
                    }
                    break;
                }
                case 'matches-attr':
                    candidates = candidates.filter(element => matchesAttribute(element, arg));
                    break;
                case 'matches-css':
                    candidates = candidates.filter(element => matchesCss(element, arg));
                    break;
                case 'matches-css-before':
                    candidates = candidates.filter(element => matchesCss(element, arg, '::before'));
                    break;
                case 'matches-css-after':
                    candidates = candidates.filter(element => matchesCss(element, arg, '::after'));
                    break;
                case 'matches-path': {
                    let expression;
                    try { expression = new RegExp(String(arg || '')); } catch { expression = null; }
                    if (expression) candidates = expression.test(window.location.pathname) ? candidates : [];
                    break;
                }
                case 'upward': {
                    const depth = Number.parseInt(arg, 10);
                    if (Number.isFinite(depth)) {
                        candidates = candidates.map(element => {
                            let current = element;
                            for (let index = 0; index < Math.min(depth, 20) && current; index += 1) {
                                current = current.parentElement;
                            }
                            return current;
                        }).filter(Boolean);
                    } else if (typeof arg === 'string' && arg.length < 500) {
                        candidates = candidates.map(element => {
                            try { return element.closest(arg); } catch { return null; }
                        }).filter(Boolean);
                    }
                    break;
                }
                case 'xpath': {
                    try {
                        const snapshot = document.evaluate(
                            String(arg || ''),
                            document,
                            null,
                            7,
                            null
                        );
                        const matches = [];
                        for (let index = 0; index < snapshot.snapshotLength && index < 1000; index += 1) {
                            const node = snapshot.snapshotItem(index);
                            if (node?.nodeType === 1) matches.push(node);
                        }
                        candidates = matches;
                    } catch {
                        candidates = [];
                    }
                    break;
                }
                default:
                    // Operators non implémentés sont ignorés sans supprimer
                    // arbitrairement le contenu de la page.
                    candidates = [];
                    break;
            }
            if (candidates.length === 0) break;
        }

        const action = filter?.action;
        for (const element of candidates) {
            if (!element || !element.isConnected) continue;
            if (!action) {
                element.style.setProperty('display', 'none', 'important');
                continue;
            }
            switch (action.type) {
                case 'remove':
                    element.remove();
                    break;
                case 'style':
                    if (typeof action.arg === 'string') element.style.cssText += ';' + action.arg;
                    break;
                case 'remove-attr':
                    if (typeof action.arg === 'string') element.removeAttribute(action.arg);
                    break;
                case 'remove-class':
                    if (typeof action.arg === 'string') element.classList.remove(action.arg);
                    break;
                default:
                    break;
            }
        }
    }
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
    applyProceduralActionFilters(base.proceduralActions);
    injectMainWorldScript(base.injectedScript);

    const applyGenericFilters = () => {
        const names = collectClassNamesAndIds();
        const generic = requestCosmeticResources(names.classes, names.ids);
        applyCosmeticSelectors(generic.selectors);
        applyProceduralActionFilters(generic.proceduralActions);
    };

    const observeChanges = () => {
        applyGenericFilters();
        const observer = new MutationObserver(() => {
            applyProceduralActionFilters(base.proceduralActions);
        });
        observer.observe(document.documentElement, { childList: true, subtree: true });
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', observeChanges, { once: true });
    } else {
        observeChanges();
    }
}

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

    const isSignedFilmDownload = value => {
        if (typeof value !== 'string' || value.length > 8192 || /[\r\n]/.test(value)) return false;
        try {
            const url = new URL(value, pageWindow.location.href);
            const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
            const trustedHost = hostname === 'vidzy.org' || hostname.endsWith('.vidzy.org');
            const videoPath = /\.(?:mp4|m4v|mkv|webm|mov|avi|ts|m2ts)$/i.test(url.pathname);
            const expires = url.searchParams.get('e') || '';
            const signature = url.searchParams.get('s') || '';
            return url.protocol === 'https:' && !url.username && !url.password &&
                trustedHost && url.pathname.startsWith('/dl/') && videoPath &&
                /^\d{9,12}$/.test(expires) && signature.length > 0 && signature.length <= 2048;
        } catch {
            return false;
        }
    };

    const originalWindowOpen = typeof pageWindow.open === 'function'
        ? pageWindow.open.bind(pageWindow)
        : null;
    const guardedWindowOpen = (value, target, features) => {
        if (!isSignedFilmDownload(value) || !originalWindowOpen) return null;
        try {
            return originalWindowOpen(value, target || '_blank', features);
        } catch {
            return null;
        }
    };
    try {
        Object.defineProperty(pageWindow, 'open', {
            configurable: false,
            enumerable: true,
            writable: false,
            value: guardedWindowOpen
        });
    } catch {
        try { pageWindow.open = guardedWindowOpen; } catch {}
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
        if (isSignedFilmDownload(anchor.href || anchor.getAttribute?.('href') || '')) return;

        event.preventDefault();
        event.stopImmediatePropagation();
    };

    const cancelNewContextForm = event => {
        const form = event.target;
        if (!form || String(form.tagName).toUpperCase() !== 'FORM') return;
        if (String(form.target || '').toLowerCase() !== '_blank') return;
        const method = String(form.method || 'get').toLowerCase();
        if (method === 'get' && isSignedFilmDownload(form.action || '')) return;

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
