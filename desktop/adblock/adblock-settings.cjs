const fs = require('node:fs/promises');
const path = require('node:path');

const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    ads: true,
    trackers: true,
    popups: true
});

const SETTING_KEYS = new Set(Object.keys(DEFAULT_SETTINGS));

function normalizeSettings(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error('Le fichier des réglages Adblock est invalide.');
    }
    const settings = {};
    for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
        const setting = value[key] ?? fallback;
        if (typeof setting !== 'boolean') {
            throw new Error(`Le réglage Adblock « ${key} » est invalide.`);
        }
        settings[key] = setting;
    }
    return settings;
}

class AdblockSettings {
    constructor(filePath) {
        this.filePath = filePath;
        this.value = { ...DEFAULT_SETTINGS };
    }

    async load() {
        try {
            this.value = normalizeSettings(JSON.parse(await fs.readFile(this.filePath, 'utf8')));
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
            await this.save();
        }
        return this.get();
    }

    async set(key, enabled) {
        if (!SETTING_KEYS.has(key) || typeof enabled !== 'boolean') {
            throw new Error('Option Adblock invalide.');
        }
        const next = { ...this.value, [key]: enabled };
        this.value = normalizeSettings(next);
        await this.save();
        return this.get();
    }

    get() {
        return { ...this.value };
    }

    async save() {
        await fs.mkdir(path.dirname(this.filePath), { recursive: true });
        const temporaryPath = `${this.filePath}.tmp-${process.pid}`;
        await fs.writeFile(temporaryPath, JSON.stringify(this.value), { mode: 0o600 });
        await fs.rename(temporaryPath, this.filePath);
    }
}

module.exports = { AdblockSettings, DEFAULT_SETTINGS };
