'use strict';

const { contextBridge } = require('electron');

// Ce preload s'exécute dans chaque frame. executeInMainWorld applique les
// protections dans le contexte JavaScript de la page, avant ses scripts.
function installWarisatPopupProtection() {
    const pageWindow = window;
    // Ne jamais toucher à l'interface locale de WariSat : la protection ne vise
    // que les pages web distantes et leurs sous-frames HTTP(S).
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
    try {
        contextBridge.executeInMainWorld({ func: installWarisatPopupProtection });
    } catch (error) {
        console.warn('[WariSat] Impossible d’installer la protection anti-popup :', error);
    }
}
