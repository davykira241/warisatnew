const crypto = require('node:crypto');

const MAX_CONFIG_BYTES = 128 * 1024;
const BASE64_KEY = /^[A-Za-z0-9+/]{42,44}[A-Za-z0-9+/]?={0,2}$/;

function parseKeyValueLines(content, section) {
    const lines = content.split(/\r?\n/);
    let inSection = false;
    const values = {};

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        if (/^\[[^\]]+\]$/.test(line)) {
            inSection = line.toLowerCase() === `[${section.toLowerCase()}]`;
            continue;
        }
        if (!inSection) continue;
        const match = /^([A-Za-z][A-Za-z0-9]*)\s*=\s*(.+)$/.exec(line);
        if (match) values[match[1].toLowerCase()] = match[2].trim();
    }
    return values;
}

function parseList(value) {
    return String(value || '')
        .split(',')
        .map(item => item.trim())
        .filter(Boolean);
}

function validateBase64Key(value, fieldName) {
    if (!BASE64_KEY.test(value)) throw new Error(`${fieldName} est invalide.`);
    try {
        const decoded = Buffer.from(value, 'base64');
        if (decoded.length !== 32) throw new Error(`${fieldName} est invalide.`);
    } catch {
        throw new Error(`${fieldName} est invalide.`);
    }
}

function validateEndpoint(value) {
    if (value.length > 253) throw new Error('Endpoint invalide.');
    const match = /^(?:\[([0-9A-Fa-f:.]+)\]|([^:\s]+)):(\d{1,5})$/.exec(value);
    if (!match) throw new Error('Endpoint invalide.');
    const port = Number(match[3]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error('Endpoint invalide.');
    }
}

function validateAllowedIps(values) {
    if (!values.length) throw new Error('AllowedIPs est requis.');
    for (const cidr of values) {
        if (!/^((?:\d{1,3}\.){3}\d{1,3}|[0-9A-Fa-f:.]+)\/(?:\d{1,3})$/.test(cidr)) {
            throw new Error('AllowedIPs contient une valeur invalide.');
        }
    }
}

function parseWireGuardConfig(content) {
    if (typeof content !== 'string') throw new Error('La configuration VPN doit être du texte.');
    if (Buffer.byteLength(content, 'utf8') > MAX_CONFIG_BYTES) {
        throw new Error('La configuration VPN dépasse la taille autorisée.');
    }
    if (/^\s*\{/m.test(content) || /[<>{}]/.test(content)) {
        throw new Error('La configuration VPN contient des caractères interdits.');
    }

    const interfaceValues = parseKeyValueLines(content, 'interface');
    const peerValues = parseKeyValueLines(content, 'peer');
    if (!interfaceValues.privatekey) throw new Error('PrivateKey est requis.');
    if (!interfaceValues.address) throw new Error('Address est requis.');
    if (!peerValues.publickey) throw new Error('PublicKey du peer est requis.');
    if (!peerValues.endpoint) throw new Error('Endpoint du peer est requis.');

    validateBase64Key(interfaceValues.privatekey, 'PrivateKey');
    validateBase64Key(peerValues.publickey, 'PublicKey');
    validateEndpoint(peerValues.endpoint);

    const addresses = parseList(interfaceValues.address);
    if (!addresses.length) throw new Error('Address est requis.');
    const dns = parseList(interfaceValues.dns);
    const allowedIps = parseList(peerValues.allowedips);
    validateAllowedIps(allowedIps);

    for (const address of addresses) {
        if (!/^(?:(?:\d{1,3}\.){3}\d{1,3}(?:\/\d{1,2})?|[0-9A-Fa-f:.]+\/\d{1,3})$/.test(address)) {
            throw new Error('Address contient une valeur invalide.');
        }
    }

    const keepalive = peerValues.persistentkeepalive
        ? Number(peerValues.persistentkeepalive)
        : null;
    if (keepalive !== null && (!Number.isInteger(keepalive) || keepalive < 0 || keepalive > 65535)) {
        throw new Error('PersistentKeepalive est invalide.');
    }

    const nameSource = peerValues.endpoint.split(':')[0].replace(/[\[\]]/g, '');
    const id = crypto.createHash('sha256')
        .update(`${peerValues.publickey}\n${peerValues.endpoint}`)
        .digest('hex')
        .slice(0, 16);

    return {
        content,
        server: {
            id,
            name: `Serveur WireGuard ${nameSource}`,
            country: null,
            city: null,
            endpoint: peerValues.endpoint,
            publicKey: peerValues.publickey,
            address: addresses,
            dns,
            allowedIps,
            persistentKeepalive: keepalive,
            status: 'available'
        }
    };
}

module.exports = { parseWireGuardConfig, MAX_CONFIG_BYTES };
