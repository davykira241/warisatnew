const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MpvIpc } = require('./mpv-ipc.cjs');
const { normalizeHttpUrl } = require('../security/url-validator.cjs');
const { createMpvConfig } = require('../streaming/stream-headers.cjs');
const { serializeNetscapeCookies } = require('../streaming/cookie-manager.cjs');
const { classifyFailure } = require('../media-ai/media-ai-engine.cjs');

function hasExited(child) {
    return (child.exitCode !== null && child.exitCode !== undefined) ||
        (child.signalCode !== null && child.signalCode !== undefined);
}

function waitForExit(child, timeoutMs) {
    if (hasExited(child)) return Promise.resolve(true);
    return new Promise(resolve => {
        const onExit = () => {
            clearTimeout(timeout);
            resolve(true);
        };
        const timeout = setTimeout(() => {
            child.removeListener('exit', onExit);
            resolve(hasExited(child));
        }, timeoutMs);
        child.once('exit', onExit);
    });
}

function findMpvExecutable({
    platform = process.platform,
    isPackaged = false,
    resourcesPath = process.resourcesPath,
    projectRoot = path.resolve(__dirname, '../..'),
    envPath = process.env.MPV_PATH
} = {}) {
    const executableName = platform === 'win32' ? 'mpv.exe' : 'mpv';
    const bundledPath = isPackaged
        ? path.join(resourcesPath, 'mpv', executableName)
        : path.join(projectRoot, 'build', 'mpv', platform === 'win32' ? 'win-x64' : platform, executableName);
    if (existsSync(bundledPath)) return bundledPath;

    if (envPath && existsSync(envPath)) return envPath;
    if (platform !== 'win32') return executableName;
    return null;
}

function formatNativeWindowHandle(handle) {
    if (!Buffer.isBuffer(handle) || ![4, 8].includes(handle.length)) {
        throw new Error('Le handle natif de la fenêtre MPV est invalide.');
    }
    const windowId = handle.length === 8
        ? handle.readBigUInt64LE(0)
        : BigInt(handle.readUInt32LE(0));
    if (windowId === 0n) throw new Error('Le handle natif de la fenêtre MPV est nul.');
    return windowId.toString();
}

class MpvManager {
    constructor({
        executable = findMpvExecutable(),
        spawnProcess = spawn,
        onStateChange = () => {},
        platform = process.platform,
        getWindowHandle = () => null
    } = {}) {
        this.executable = executable;
        this.spawnProcess = spawnProcess;
        this.onStateChange = onStateChange;
        this.platform = platform;
        this.getWindowHandle = getWindowHandle;
        this.current = null;
        this.sequence = 0;
    }

    async play({ url: value, headers = {}, cookies = [] } = {}) {
        const url = normalizeHttpUrl(value);
        if (!url) throw new Error('Seules les URL vidéo HTTP ou HTTPS peuvent être lues.');
        if (!this.executable) {
            throw new Error('MPV intégré est introuvable. Vérifiez la distribution Windows de Warisat.');
        }

        await this.stop();
        const handle = this.platform === 'win32' ? this.getWindowHandle() : null;
        const windowId = handle === null || handle === undefined
            ? null
            : formatNativeWindowHandle(handle);
        const tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-mpv-'));
        const ipcAddress = this.platform === 'win32'
            ? `\\\\.\\pipe\\warisat-mpv-${process.pid}-${++this.sequence}`
            : path.join(tempDirectory, 'mpv.sock');
        const cookieFile = cookies.length ? path.join(tempDirectory, 'cookies.txt') : null;
        const configFile = path.join(tempDirectory, 'playback.conf');
        try {
            if (cookieFile) {
                await fs.writeFile(cookieFile, serializeNetscapeCookies(cookies), { mode: 0o600, flag: 'wx' });
            }
            await fs.writeFile(configFile, createMpvConfig(headers, cookieFile), { mode: 0o600, flag: 'wx' });
        } catch (error) {
            await fs.rm(tempDirectory, { recursive: true, force: true });
            throw new Error('Les informations temporaires de lecture n’ont pas pu être préparées.', { cause: error });
        }

        const args = [
            ...(windowId ? [`--wid=${windowId}`] : []),
            '--force-window=no',
            `--input-ipc-server=${ipcAddress}`,
            `--include=${configFile}`,
            url
        ];
        let child;
        try {
            child = this.spawnProcess(this.executable, args, {
                shell: false,
                detached: false,
                stdio: 'ignore',
                windowsHide: true
            });
        } catch (error) {
            await fs.rm(tempDirectory, { recursive: true, force: true });
            throw new Error('MPV n’a pas pu être démarré.', { cause: error });
        }

        const player = { child, tempDirectory, ipcAddress, ipc: null, cleaning: null, playbackStarted: false };
        this.current = player;
        child.once('error', error => {
            void this.cleanup(player).catch(cleanupError => {
                this.onStateChange({ state: 'error', message: cleanupError.message, failureCategory: 'crash', engine: 'mpv' });
            });
            this.onStateChange({
                state: 'error',
                engine: 'mpv',
                failureCategory: classifyFailure(error),
                message: 'Le processus MPV n’a pas pu être lancé.'
            });
        });
        child.once('exit', (code, signal) => {
            void this.cleanup(player).catch(error => {
                this.onStateChange({ state: 'error', message: error.message, failureCategory: 'crash', engine: 'mpv' });
            });
            if (code !== 0 && !player.playbackStarted) {
                this.onStateChange({
                    state: 'error',
                    engine: 'mpv',
                    failureCategory: 'crash',
                    message: 'MPV s’est arrêté avant le début de la lecture.'
                });
            } else {
                this.onStateChange({ state: 'stopped', code, signal, engine: 'mpv' });
            }
        });
        try {
            await new Promise((resolve, reject) => {
                child.once('spawn', resolve);
                child.once('error', reject);
            });
        } catch (error) {
            await this.cleanup(player);
            throw new Error('MPV n’a pas pu être démarré. Vérifiez ses bibliothèques et sa compatibilité.', { cause: error });
        }

        this.onStateChange({ state: 'starting', engine: 'mpv' });
        void this.connectIpc(player);
        return { success: true };
    }

    async connectIpc(player) {
        for (let attempt = 0; attempt < 10 && this.current === player; attempt += 1) {
            try {
                player.ipc = await MpvIpc.connect(player.ipcAddress, { timeoutMs: 500 });
                player.ipc.on('event', event => {
                    if (this.current !== player) return;
                    if (event.event === 'playback-restart') {
                        player.playbackStarted = true;
                        this.onStateChange({ state: 'playing', engine: 'mpv', signal: 'playback-restart' });
                        return;
                    }
                    if (event.event === 'end-file' && event.reason === 'error') {
                        const message = String(event.file_error || event.error || 'MPV a rencontré une erreur de lecture.');
                        this.onStateChange({
                            state: 'error',
                            engine: 'mpv',
                            failureCategory: classifyFailure(message),
                            message: 'MPV n’a pas pu décoder ou lire ce flux.'
                        });
                        return;
                    }
                    if (event.event === 'log-message' && event.level === 'error' && !player.playbackStarted) {
                        const category = classifyFailure(String(event.text || ''));
                        if (category !== 'unknown') {
                            this.onStateChange({
                                state: 'error',
                                engine: 'mpv',
                                failureCategory: category,
                                message: 'MPV a signalé une erreur avant le début de la lecture.'
                            });
                        }
                    }
                });
                void player.ipc.sendCommand(['request_log_messages', 'warn']).catch(() => {});
                return;
            } catch {
                await new Promise(resolve => setTimeout(resolve, 200));
            }
        }
    }

    async command(command) {
        if (!['pause', 'resume', 'toggle-pause', 'stop'].includes(command)) {
            throw new Error('Commande de lecture non autorisée.');
        }
        if (!this.current) throw new Error('Aucun lecteur MPV n’est en cours.');
        if (command === 'stop') {
            await this.stop();
            return { success: true };
        }
        if (!this.current.ipc) throw new Error('Le contrôle de lecture MPV n’est pas encore disponible.');
        return this.current.ipc.command(command);
    }

    async cleanup(player) {
        if (player.cleaning) return player.cleaning;
        player.cleaning = (async () => {
            if (player.startupTimer) clearTimeout(player.startupTimer);
            player.ipc?.close();
            player.ipc = null;
            try {
                await fs.rm(player.tempDirectory, { recursive: true, force: true });
            } catch (error) {
                throw new Error('Les fichiers temporaires de lecture n’ont pas pu être supprimés.', { cause: error });
            } finally {
                if (this.current === player) this.current = null;
            }
        })();
        return player.cleaning;
    }

    async stop() {
        const player = this.current;
        if (!player) return;
        if (player.stopping) return player.stopping;
        player.stopping = this.stopPlayer(player);
        return player.stopping;
    }

    async stopPlayer(player) {
        if (player.ipc) {
            try {
                await player.ipc.command('stop');
            } catch (error) {
                this.onStateChange({ state: 'error', message: 'La fermeture contrôlée de MPV a échoué.' });
            }
        }
        if (!await waitForExit(player.child, 1200) && !player.child.killed) {
            player.child.kill();
        }
        if (!await waitForExit(player.child, 1200)) {
            player.child.kill('SIGKILL');
            if (!await waitForExit(player.child, 1000)) {
                throw new Error('MPV ne s’est pas arrêté; le nettoyage de sa session est suspendu.');
            }
        }
        await this.cleanup(player);
        this.onStateChange({ state: 'stopped' });
    }
}

module.exports = { MpvManager, findMpvExecutable };