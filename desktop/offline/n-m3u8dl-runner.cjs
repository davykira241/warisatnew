'use strict';

const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const { existsSync } = require('node:fs');
const path = require('node:path');

const SUPPORTED_VIDEO_EXTENSIONS = new Set(['.mkv', '.mp4', '.m4v', '.webm', '.mov', '.ts']);
const MAX_CAPTURED_OUTPUT = 16000;

function assertLocalProxyManifestUrl(value) {
    let url;
    try {
        url = new URL(value);
    } catch {
        throw new Error('Adresse HLS locale invalide.');
    }

    const token = url.pathname.split('/').filter(Boolean)[1] || '';
    if (
        url.protocol !== 'http:' ||
        url.hostname !== '127.0.0.1' ||
        !Number.isInteger(Number(url.port)) ||
        Number(url.port) < 1 ||
        !/^\/s\/[A-Za-z0-9_-]{32,64}$/.test(url.pathname) ||
        url.username ||
        url.password ||
        url.search ||
        url.hash ||
        !token
    ) {
        throw new Error('Le moteur HLS accepte uniquement une playlist préparée par le proxy local WariSat.');
    }
    return url.href;
}

function buildDownloadArguments({
    url,
    outputDirectory,
    temporaryDirectory,
    ffmpegBinaryPath
} = {}) {
    const inputUrl = assertLocalProxyManifestUrl(url);
    if (!outputDirectory || !temporaryDirectory || !ffmpegBinaryPath) {
        throw new Error('La configuration du moteur HLS est incomplète.');
    }

    return [
        inputUrl,
        '--no-config',
        '--save-dir', path.resolve(outputDirectory),
        '--tmp-dir', path.resolve(temporaryDirectory),
        '--save-name', 'video',
        '--auto-select',
        '--thread-count', '12',
        '--download-retry-count', '7',
        '--http-request-timeout', '60',
        '--concurrent-download',
        '--ffmpeg-binary-path', path.resolve(ffmpegBinaryPath),
        '--no-log',
        '--no-ansi-color',
        '--mux-after-done', 'format=mkv'
    ];
}

function trimCapturedOutput(value) {
    return String(value || '')
        .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '')
        .replace(/http:\/\/127\.0\.0\.1:\d+\/s\/[A-Za-z0-9_-]{16,}/g, 'http://127.0.0.1/[session-masquee]')
        .slice(-MAX_CAPTURED_OUTPUT)
        .trim();
}

function runProcess(executablePath, args, {
    signal,
    spawnImpl = spawn,
    platform = process.platform,
    cwd
} = {}) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) {
            const error = new Error('Téléchargement annulé.');
            error.code = 'ABORT_ERR';
            reject(error);
            return;
        }

        let child;
        try {
            child = spawnImpl(executablePath, args, {
                cwd,
                windowsHide: true,
                shell: false,
                stdio: ['ignore', 'pipe', 'pipe']
            });
        } catch (error) {
            reject(error);
            return;
        }

        let stdout = '';
        let stderr = '';
        let settled = false;

        const append = (current, chunk) => {
            const next = current + chunk.toString('utf8');
            return next.length > MAX_CAPTURED_OUTPUT
                ? next.slice(-MAX_CAPTURED_OUTPUT)
                : next;
        };

        child.stdout?.on('data', chunk => { stdout = append(stdout, chunk); });
        child.stderr?.on('data', chunk => { stderr = append(stderr, chunk); });

        const cleanup = () => {
            signal?.removeEventListener('abort', onAbort);
        };
        const finish = (callback, value) => {
            if (settled) return;
            settled = true;
            cleanup();
            callback(value);
        };

        const onAbort = () => {
            if (!child || child.killed) return;
            if (platform === 'win32' && Number.isInteger(child.pid)) {
                try {
                    const killer = spawnImpl('taskkill.exe', [
                        '/PID', String(child.pid), '/T', '/F'
                    ], {
                        windowsHide: true,
                        shell: false,
                        stdio: 'ignore'
                    });
                    killer?.unref?.();
                } catch {
                    try { child.kill(); } catch {}
                }
            } else {
                try { child.kill('SIGTERM'); } catch {}
            }
        };

        child.once('error', error => finish(reject, error));
        child.once('close', (code, exitSignal) => {
            if (signal?.aborted) {
                const error = new Error('Téléchargement annulé.');
                error.code = 'ABORT_ERR';
                finish(reject, error);
                return;
            }
            finish(resolve, {
                code: Number.isInteger(code) ? code : 1,
                signal: exitSignal || null,
                stdout: trimCapturedOutput(stdout),
                stderr: trimCapturedOutput(stderr)
            });
        });

        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) onAbort();
    });
}

function isSupportedVideoFile(fileName) {
    return SUPPORTED_VIDEO_EXTENSIONS.has(path.extname(String(fileName || '')).toLowerCase());
}

class N_m3u8DlRunner {
    constructor({
        executablePath,
        ffmpegPath,
        ffprobePath,
        spawnImpl = spawn,
        platform = process.platform
    } = {}) {
        this.executablePath = executablePath || '';
        this.ffmpegPath = ffmpegPath || '';
        this.ffprobePath = ffprobePath || '';
        this.spawnImpl = spawnImpl;
        this.platform = platform;
    }

    assertAvailable() {
        if (this.platform !== 'win32') {
            throw new Error('Le moteur HLS intégré est actuellement disponible sur WariSat Desktop Windows x64.');
        }
        if (!this.executablePath || !existsSync(this.executablePath)) {
            throw new Error('Le moteur N_m3u8DL-RE est absent de cette installation. Réinstallez la version complète de WariSat.');
        }
        if (!this.ffmpegPath || !existsSync(this.ffmpegPath)) {
            throw new Error('Le composant FFmpeg requis pour assembler les pistes audio et vidéo est absent.');
        }
        if (!this.ffprobePath || !existsSync(this.ffprobePath)) {
            throw new Error('Le composant FFprobe requis pour vérifier le fichier vidéo est absent.');
        }
        return true;
    }

    async download({
        url,
        outputDirectory,
        temporaryDirectory,
        signal
    } = {}) {
        this.assertAvailable();
        const args = buildDownloadArguments({
            url,
            outputDirectory,
            temporaryDirectory,
            ffmpegBinaryPath: this.ffmpegPath
        });

        await fs.mkdir(outputDirectory, { recursive: true });
        await fs.mkdir(temporaryDirectory, { recursive: true });

        const result = await runProcess(this.executablePath, args, {
            signal,
            spawnImpl: this.spawnImpl,
            platform: this.platform,
            cwd: outputDirectory
        });
        if (result.code !== 0) {
            const detail = result.stderr || result.stdout;
            throw new Error(
                'N_m3u8DL-RE n’a pas pu terminer le téléchargement' +
                ' (code ' + result.code + ')' +
                (detail ? ' : ' + detail.slice(-700) : '.')
            );
        }

        const entries = await fs.readdir(outputDirectory, { withFileTypes: true });
        const candidates = entries
            .filter(entry => entry.isFile() && isSupportedVideoFile(entry.name))
            .map(entry => entry.name);
        const preferred = candidates.find(name => /^video\.(?:mkv|mp4|m4v|webm|mov|ts)$/i.test(name));
        const selected = preferred || (candidates.length === 1 ? candidates[0] : null);
        if (!selected) {
            throw new Error('Le moteur HLS n’a généré aucun fichier vidéo final. Vérifiez que la source sélectionnée est la playlist principale du film.');
        }

        const filePath = path.join(outputDirectory, selected);
        const probe = await runProcess(this.ffprobePath, [
            '-v', 'error',
            '-show_entries', 'stream=codec_type',
            '-of', 'csv=p=0',
            filePath
        ], {
            signal,
            spawnImpl: this.spawnImpl,
            platform: this.platform,
            cwd: outputDirectory
        });
        const streamTypes = new Set(
            probe.stdout.split(/\r?\n/).map(line => line.trim().toLowerCase()).filter(Boolean)
        );
        if (probe.code !== 0 || !streamTypes.has('video') || !streamTypes.has('audio')) {
            throw new Error('Cette source ne contient pas un film complet avec piste vidéo et audio (piste audio seule ou variante vidéo isolée). Sélectionnez la playlist principale qui réunit les deux pistes.');
        }

        const stat = await fs.stat(filePath);
        if (!stat.isFile() || stat.size <= 0) {
            throw new Error('Le fichier vidéo généré est vide ou invalide.');
        }

        return {
            filePath,
            fileName: selected,
            size: stat.size
        };
    }
}

module.exports = {
    N_m3u8DlRunner,
    assertLocalProxyManifestUrl,
    buildDownloadArguments,
    isSupportedVideoFile,
    runProcess
};
