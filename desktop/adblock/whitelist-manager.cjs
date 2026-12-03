const fs = require('node:fs/promises');
const path = require('node:path');

function normalizeDomain(value) {
    if (typeof value !== 'string' || value.length > 255) {
        throw new Error('Le domaine de la liste blanche est invalide.');
    }
    const candidate = value.includes('://') ? value : `https://${value}`;
    let url;
    try {
        url = new URL(candidate);
    } catch {
        throw new Error('Le domaine de la liste blanche est invalide.');
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
        throw new Error('La liste blanche accepte uniquement les domaines HTTP ou HTTPS.');
    }
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    if (!hostname || hostname.includes('..')) throw new Error('Le domaine de la liste blanche est invalide.');
    return hostname;
}

class WhitelistManager {
    constructor(filePath) {
        this.filePath = filePath;
        this.domains = new Set();
    }

    async load() {
        try {
            const stored = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
            if (!Array.isArray(stored) || stored.some(domain => typeof domain !== 'string')) {
                throw new Error('Le fichier de liste blanche est invalide.');
            }
            this.domains = new Set(stored.map(normalizeDomain));
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            await this.save();
        }
        return this.list();
    }

    async set(value, allowed) {
        if (typeof allowed !== 'boolean') throw new Error('L’état de la liste blanche doit être booléen.');
        const domain = normalizeDomain(value);
        if (allowed) this.domains.add(domain);
        else this.domains.delete(domain);
        await this.save();
        return this.list();
    }

    has(value) {
        let hostname;
        try {
            hostname = normalizeDomain(value);
        } catch {
            return false;
        }
        return [...this.domains].some(domain => hostname === domain || hostname.endsWith(`.${domain}`));
    }

    list() {
        return [...this.domains].sort();
    }

    async save() {
        await fs.mkdir(path.dirname(this.filePath), { recursive: true });
        const temporaryPath = `${this.filePath}.tmp-${process.pid}`;
        await fs.writeFile(temporaryPath, JSON.stringify(this.list()), { mode: 0o600 });
        await fs.rename(temporaryPath, this.filePath);
    }
}

module.exports = { WhitelistManager, normalizeDomain };
