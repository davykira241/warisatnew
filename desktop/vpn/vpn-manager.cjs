const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { parseWireGuardConfig } = require('./wireguard-config.cjs');

const SERVER_ID = /^[a-f0-9]{16}$/;

class VpnManager {
    constructor({ app, onStatusChange = () => {}, helperPath = null }) {
        this.app = app;
        this.directory = path.join(app.getPath('userData'), 'vpn');
        this.serversFile = path.join(this.directory, 'servers.json');
        this.helperPath = helperPath || (app.isPackaged
            ? path.join(process.resourcesPath, 'scripts', 'warisat-vpn-helper.ps1')
            : path.join(app.getAppPath(), 'scripts', 'warisat-vpn-helper.ps1'));
        this.onStatusChange = onStatusChange;
        this.servers = [];
        this.activeServerId = null;
        this.error = null;
        this.killSwitch = false;
        this.state = 'disconnected';
        this.publicIp = null;
    }

    async initialize() {
        await fs.mkdir(this.directory, { recursive: true });
        await this.loadServers();
        if (process.platform === 'win32') {
            await this.refreshStatus();
        } else {
            this.error = 'Le tunnel VPN WireGuard nécessite Windows.';
            this.onStatusChange(this.getStatus());
        }
        return this.getStatus();
    }

    async loadServers() {
        try {
            const raw = await fs.readFile(this.serversFile, 'utf8');
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) throw new Error('Index VPN invalide.');
            this.servers = parsed.filter(server =>
                server && SERVER_ID.test(server.id) &&
                typeof server.name === 'string' &&
                typeof server.endpoint === 'string'
            );
        } catch (error) {
            if (error.code !== 'ENOENT') this.error = 'Les serveurs VPN enregistrés sont illisibles.';
            this.servers = [];
        }
    }

    async saveServers() {
        await fs.writeFile(
            this.serversFile,
            JSON.stringify(this.servers, null, 2),
            { mode: 0o600 }
        );
    }

    runHelper(action, serverId = null) {
        if (process.platform !== 'win32') {
            return Promise.reject(new Error('Le VPN WireGuard est disponible uniquement sur Windows.'));
        }
        if (!['check', 'connect', 'disconnect', 'status', 'remove', 'import'].includes(action)) {
            return Promise.reject(new Error('Action VPN invalide.'));
        }
        if (serverId !== null && !SERVER_ID.test(serverId)) {
            return Promise.reject(new Error('Identifiant de serveur invalide.'));
        }

        return new Promise((resolve, reject) => {
            const args = [
                '-NoProfile',
                '-ExecutionPolicy', 'Bypass',
                '-File', this.helperPath,
                '-Action', action,
                '-VpnDirectory', this.directory
            ];
            if (serverId) args.push('-ServerId', serverId);
            const child = spawn('powershell.exe', args, {
                windowsHide: true,
                stdio: ['ignore', 'pipe', 'pipe']
            });
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', chunk => { stdout += chunk.toString(); });
            child.stderr.on('data', chunk => { stderr += chunk.toString(); });
            child.on('error', reject);
            child.on('close', code => {
                if (code !== 0) {
                    const message = stderr.trim().split(/\r?\n/).at(-1) || 'La commande VPN a échoué.';
                    reject(new Error(message.slice(0, 300)));
                    return;
                }
                const resultPath = path.join(this.directory, '.vpn-helper-result.json');
                fs.readFile(resultPath, 'utf8')
                    .then(raw => JSON.parse(raw))
                    .then(result => {
                        void fs.rm(resultPath, { force: true });
                        resolve(result);
                    })
                    .catch(() => {
                        try {
                            resolve(stdout.trim() ? JSON.parse(stdout.trim()) : {});
                        } catch {
                            reject(new Error('Réponse du service VPN invalide.'));
                        }
                    });
            });
        });
    }

    async importConfiguration(filePath) {
        if (typeof filePath !== 'string' || !filePath.toLowerCase().endsWith('.conf')) {
            throw new Error('Sélectionnez un fichier .conf WireGuard.');
        }
        const content = await fs.readFile(filePath, 'utf8');
        const parsed = parseWireGuardConfig(content);
        const existing = this.servers.find(server => server.id === parsed.server.id);
        if (existing) throw new Error('Cette configuration VPN est déjà importée.');

        await fs.mkdir(this.directory, { recursive: true });
        const incomingPath = path.join(this.directory, '.incoming.conf');
        await fs.writeFile(incomingPath, content, { mode: 0o600 });
        let result;
        try {
            result = await this.runHelper('import', parsed.server.id);
        } finally {
            await fs.rm(incomingPath, { force: true });
        }
        if (!result.accepted) throw new Error('Le stockage sécurisé VPN a refusé la configuration.');

        this.servers.push(parsed.server);
        await this.saveServers();
        this.error = null;
        this.onStatusChange(this.getStatus());
        return parsed.server;
    }

    async removeConfiguration(serverId) {
        if (!SERVER_ID.test(serverId)) throw new Error('Identifiant de serveur invalide.');
        await this.runHelper('remove', serverId);
        this.servers = this.servers.filter(server => server.id !== serverId);
        await Promise.all([
            fs.rm(path.join(this.directory, `${serverId}.conf.enc`), { force: true }),
            fs.rm(path.join(this.directory, `${serverId}.conf`), { force: true }),
            this.saveServers()
        ]);
        if (this.activeServerId === serverId) {
            this.activeServerId = null;
            this.publicIp = null;
        }
        this.onStatusChange(this.getStatus());
        return { success: true };
    }

    async connect(serverId) {
        if (!SERVER_ID.test(serverId)) throw new Error('Sélectionnez un serveur VPN.');
        if (!this.servers.some(server => server.id === serverId)) {
            throw new Error('Ce serveur VPN n’est pas enregistré.');
        }
        this.state = 'connecting';
        this.onStatusChange(this.getStatus());
        let result;
        try {
            result = await this.runHelper('connect', serverId);
        } catch (error) {
            await this.refreshStatus();
            throw error;
        }
        await this.refreshStatus();
        return result;
    }

    async disconnect(serverId = this.activeServerId) {
        if (serverId && !SERVER_ID.test(serverId)) throw new Error('Identifiant de serveur invalide.');
        this.state = 'disconnecting';
        this.onStatusChange(this.getStatus());
        try {
            await this.runHelper('disconnect', serverId);
        } catch (error) {
            await this.refreshStatus();
            throw error;
        }
        this.activeServerId = null;
        this.publicIp = null;
        await this.refreshStatus();
        return { success: true };
    }

    async refreshStatus() {
        try {
            const result = await this.runHelper('status');
            const active = this.servers.find(server =>
                result.services?.some(service =>
                    service.id === server.id && service.state === 'running'
                )
            );
            this.activeServerId = active?.id || null;
            this.state = this.activeServerId ? 'connected' : 'disconnected';
            this.error = result.error || null;
            if (this.activeServerId) {
                await this.refreshPublicIp();
            } else {
                this.publicIp = null;
            }
            this.onStatusChange(this.getStatus());
            return result;
        } catch (error) {
            this.error = error.message;
            this.state = 'error';
            this.publicIp = null;
            this.onStatusChange(this.getStatus());
            return { state: 'error', error: error.message };
        }
    }

    async refreshPublicIp() {
        if (typeof fetch !== 'function') return;
        try {
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 3000);
            const response = await fetch('https://api.ipify.org?format=json', { signal: controller.signal });
            clearTimeout(timeout);
            if (!response.ok) return;
            const payload = await response.json();
            if (typeof payload.ip === 'string' && /^([0-9]{1,3}\.){3}[0-9]{1,3}$/.test(payload.ip)) {
                this.publicIp = payload.ip;
            }
        } catch {
            this.publicIp = null;
        }
    }

    getStatus() {
        const active = this.servers.find(server => server.id === this.activeServerId);
        return {
            state: this.error && this.state === 'disconnected' ? 'error' : this.state,
            activeServerId: this.activeServerId,
            publicIp: this.publicIp,
            dns: active?.dns || [],
            killSwitch: this.killSwitch,
            error: this.error,
            reconnecting: false
        };
    }

    getServers() {
        return this.servers.map(server => ({ ...server }));
    }
}

module.exports = { VpnManager };
