const { randomUUID } = require('node:crypto');

function sanitizeDownloadTitle(value, fallback = 'Vidéo WariSat') {
    const cleaned = String(value || '')
        .normalize('NFKC')
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .replace(/^[. ]+|[. ]+$/g, '')
        .slice(0, 100);
    return cleaned || fallback;
}

function suggestMediaTitle(urlValue, pageUrl = '') {
    for (const candidate of [urlValue, pageUrl]) {
        try {
            const url = new URL(candidate);
            const leaf = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() || '');
            const title = leaf.replace(/\.(?:m3u8|mp4|m4v|webm|mov|mkv)$/i, '');
            if (title && !/^(?:master|index|playlist|stream|video)$/i.test(title)) {
                return sanitizeDownloadTitle(title);
            }
        } catch {}
    }
    return 'Vidéo WariSat';
}

function createDownloadAssistantToken() {
    return randomUUID();
}

function parseDownloadAssistantUrl(rawUrl) {
    let url;
    try {
        url = new URL(String(rawUrl || ''));
    } catch {
        return null;
    }
    if (url.protocol !== 'warisat-download:' || url.hostname !== 'request') return null;
    const token = url.pathname.replace(/^\/+/, '');
    if (!/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(token)) {
        return null;
    }
    return {
        token,
        title: sanitizeDownloadTitle(url.searchParams.get('title'), '')
    };
}

function buildDownloadAssistantScript({ token, title, type }) {
    const payload = JSON.stringify({
        token: String(token),
        title: sanitizeDownloadTitle(title),
        type: String(type || 'vidéo').slice(0, 30)
    });

    return \`(() => {
        const data = \${payload};
        if (!document.documentElement) return false;
        let host = document.getElementById('__warisat_download_assistant');
        if (!host) {
            host = document.createElement('div');
            host.id = '__warisat_download_assistant';
            host.style.cssText = 'all:initial;position:fixed;z-index:2147483647;top:72px;right:18px;width:286px;max-width:calc(100vw - 28px);font-family:Arial,sans-serif;pointer-events:auto;';
            document.documentElement.appendChild(host);
        }
        if (!host.shadowRoot) host.attachShadow({ mode: 'open' });
        const root = host.shadowRoot;
        root.innerHTML = '<style>' +
            ':host{all:initial}*{box-sizing:border-box}' +
            '.launcher{display:flex;align-items:center;gap:9px;margin-left:auto;border:1px solid rgba(255,190,70,.45);border-radius:999px;background:rgba(16,17,21,.96);color:#fff;padding:9px 14px;box-shadow:0 10px 30px rgba(0,0,0,.38);font:700 13px Arial,sans-serif;cursor:pointer}' +
            '.launcher:hover{background:#25211b;border-color:#ffc05a}' +
            '.arrow{display:grid;place-items:center;width:25px;height:25px;border-radius:50%;background:#f6ad35;color:#18120a;font-size:17px;font-weight:900}' +
            '.panel{display:none;margin-top:9px;padding:14px;border:1px solid rgba(255,190,70,.28);border-radius:16px;background:rgba(15,16,20,.98);color:#f5f5f5;box-shadow:0 16px 42px rgba(0,0,0,.48);backdrop-filter:blur(14px)}' +
            '.panel.open{display:block}' +
            '.heading{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px;font-size:13px;font-weight:800}' +
            '.close{border:0;background:transparent;color:#a5a5a5;font-size:20px;cursor:pointer;line-height:1}' +
            '.sub{margin-bottom:10px;color:#a3a3a3;font-size:11px;line-height:1.4}' +
            '.title{width:100%;height:36px;padding:0 10px;border:1px solid #3b3b40;border-radius:9px;background:#08090c;color:#fff;font:12px Arial,sans-serif;outline:none}' +
            '.title:focus{border-color:#f6ad35}' +
            '.download{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:38px;margin-top:10px;border:0;border-radius:9px;background:linear-gradient(100deg,#f5ad35,#ffd16c);color:#18120a;font:800 12px Arial,sans-serif;cursor:pointer}' +
            '.download:disabled{opacity:.55;cursor:wait}' +
            '.status{min-height:15px;margin-top:9px;color:#c7c7c7;font-size:11px;line-height:1.35;overflow-wrap:anywhere}' +
            '.progress{display:none;width:100%;height:4px;margin-top:7px;overflow:hidden;border-radius:9px;background:#333}' +
            '.progress>i{display:block;width:0;height:100%;background:#f6ad35;transition:width .2s}' +
            '.branding{margin-top:8px;color:#767676;font-size:9px;letter-spacing:.1em;text-transform:uppercase}' +
            '</style>' +
            '<button class="launcher" id="launcher" type="button"><span class="arrow">↓</span><span>WariSat · Télécharger</span></button>' +
            '<section class="panel" id="panel"><div class="heading"><span>Flux vidéo détecté</span><button class="close" id="close" type="button" aria-label="Fermer">×</button></div>' +
            '<div class="sub" id="type"></div><input class="title" id="title" maxlength="100" autocomplete="off" />' +
            '<button class="download" id="download" type="button">↓ Télécharger ce flux</button>' +
            '<div class="status" id="status" role="status" aria-live="polite"></div><div class="progress" id="progress"><i id="progress-fill"></i></div>' +
            '<div class="branding">Téléchargement local · WariSat</div></section>';
        const launcher = root.getElementById('launcher');
        const panel = root.getElementById('panel');
        const input = root.getElementById('title');
        const action = root.getElementById('download');
        const status = root.getElementById('status');
        const close = root.getElementById('close');
        root.getElementById('type').textContent = 'Format détecté : ' + data.type;
        input.value = data.title;
        host.dataset.requestToken = data.token;
        launcher.addEventListener('click', () => panel.classList.toggle('open'));
        close.addEventListener('click', () => panel.classList.remove('open'));
        action.addEventListener('click', () => {
            const chosenTitle = input.value.trim().slice(0, 100) || data.title;
            action.disabled = true;
            status.textContent = 'Transmission de la demande…';
            const target = 'warisat-download://request/' + encodeURIComponent(data.token) + '?title=' + encodeURIComponent(chosenTitle);
            window.open(target, '_blank', 'noopener');
            window.setTimeout(() => { action.disabled = false; }, 1200);
        });
        return true;
    })();\`;
}

function buildDownloadAssistantUpdateScript({ token, state, message, downloadedBytes = 0, totalBytes = 0 }) {
    const payload = JSON.stringify({
        token: String(token || ''),
        state: String(state || ''),
        message: String(message || '').slice(0, 180),
        downloadedBytes: Math.max(0, Number(downloadedBytes) || 0),
        totalBytes: Math.max(0, Number(totalBytes) || 0)
    });
    return \`(() => {
        const data = \${payload};
        const host = document.getElementById('__warisat_download_assistant');
        if (!host || host.dataset.requestToken !== data.token || !host.shadowRoot) return false;
        const root = host.shadowRoot;
        const status = root.getElementById('status');
        const action = root.getElementById('download');
        const progress = root.getElementById('progress');
        const fill = root.getElementById('progress-fill');
        if (status) status.textContent = data.message;
        if (action && (data.state === 'started' || data.state === 'downloading')) {
            action.disabled = data.state === 'downloading';
            action.textContent = data.state === 'started' ? 'Téléchargement lancé' : 'Téléchargement en cours…';
        }
        if (data.state === 'completed' || data.state === 'error' || data.state === 'cancelled') {
            if (action) {
                action.disabled = false;
                action.textContent = data.state === 'completed' ? 'Téléchargement terminé' : 'Réessayer';
            }
        }
        if (progress && fill && data.totalBytes > 0) {
            progress.style.display = 'block';
            fill.style.width = Math.min(100, data.downloadedBytes / data.totalBytes * 100) + '%';
        }
        return true;
    })();\`;
}

module.exports = {
    sanitizeDownloadTitle,
    suggestMediaTitle,
    createDownloadAssistantToken,
    parseDownloadAssistantUrl,
    buildDownloadAssistantScript,
    buildDownloadAssistantUpdateScript
};
