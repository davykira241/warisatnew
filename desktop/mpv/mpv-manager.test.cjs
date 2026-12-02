const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MpvManager, findMpvExecutable } = require('./mpv-manager.cjs');
const { COMMANDS } = require('./mpv-ipc.cjs');

class FakeChild extends EventEmitter {
    constructor() {
        super();
        this.exitCode = null;
        this.signalCode = null;
        this.killed = false;
        queueMicrotask(() => this.emit('spawn'));
    }

    kill() {
        this.killed = true;
        this.exitCode = 0;
        this.emit('exit', 0, null);
    }
}

test('finds a bundled Windows MPV executable and reports missing bundles', async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'warisat-mpv-test-'));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const bundled = path.join(root, 'build', 'mpv', 'win-x64', 'mpv.exe');
    await fs.mkdir(path.dirname(bundled), { recursive: true });
    await fs.writeFile(bundled, 'test executable');
    assert.equal(findMpvExecutable({ platform: 'win32', projectRoot: root, envPath: '' }), bundled);
    assert.equal(findMpvExecutable({
        platform: 'win32',
        projectRoot: path.join(root, 'missing'),
        envPath: ''
    }), null);

    const packagedPath = path.join(root, 'resources', 'mpv', 'mpv.exe');
    await fs.mkdir(path.dirname(packagedPath), { recursive: true });
    await fs.writeFile(packagedPath, 'packaged executable');
    assert.equal(findMpvExecutable({
        platform: 'win32',
        isPackaged: true,
        resourcesPath: path.join(root, 'resources'),
        envPath: ''
    }), packagedPath);
    assert.equal(findMpvExecutable({
        platform: 'linux',
        isPackaged: true,
        resourcesPath: path.join(root, 'resources'),
        envPath: ''
    }), 'mpv');
    assert.equal(findMpvExecutable({
        platform: 'win32',
        isPackaged: true,
        resourcesPath: path.join(root, 'missing-resources'),
        envPath: ''
    }), null);
});

test('starts a player without a shell and removes temporary session files on stop', async () => {
    let child;
    let call;
    const manager = new MpvManager({
        executable: '/bundled/mpv.exe',
        spawnProcess: (executable, args, options) => {
            call = { executable, args, options };
            child = new FakeChild();
            return child;
        }
    });
    const signedUrl = 'https://media.example/video.mp4?signature=a%2Fb';
    await manager.play({
        url: signedUrl,
        cookies: [{ domain: 'media.example', path: '/', name: 'sid', value: 'secret-cookie' }]
    });
    assert.equal(call.executable, '/bundled/mpv.exe');
    assert.equal(call.options.shell, false);
    assert.equal(call.args.at(-1), signedUrl);
    assert.equal(call.args.some(arg => arg.startsWith('--wid=')), false);
    assert.equal(manager.current !== null, true);
    const tempDirectory = manager.current.tempDirectory;
    const cookieFile = await fs.readFile(path.join(tempDirectory, 'cookies.txt'), 'utf8');
    const configFile = await fs.readFile(path.join(tempDirectory, 'playback.conf'), 'utf8');
    assert.match(cookieFile, /sid\tsecret-cookie/);
    assert.equal(configFile.includes('secret-cookie'), false);
    assert.equal(JSON.stringify(call.args).includes('secret-cookie'), false);
    await assert.rejects(manager.command('run'), /non autorisée/);
    await manager.stop();
    assert.equal(child.killed, true);
    assert.equal(manager.current, null);
    await assert.rejects(fs.access(tempDirectory));
});

test('embeds Windows playback in the supplied native window', async () => {
    let call;
    const nativeHandle = Buffer.alloc(8);
    nativeHandle.writeBigUInt64LE(0x1234n);
    const manager = new MpvManager({
        executable: '/bundled/mpv.exe',
        platform: 'win32',
        getWindowHandle: () => nativeHandle,
        spawnProcess: (executable, args, options) => {
            call = { executable, args, options };
            return new FakeChild();
        }
    });

    await manager.play({ url: 'https://media.example/video.mp4' });
    assert.ok(call.args.includes('--wid=4660'));
    await manager.stop();
});

test('rejects invalid Windows window handles before spawning MPV', async () => {
    let spawned = false;
    for (const handle of [Buffer.alloc(3), Buffer.alloc(8)]) {
        const manager = new MpvManager({
            executable: '/bundled/mpv.exe',
            platform: 'win32',
            getWindowHandle: () => handle,
            spawnProcess: () => {
                spawned = true;
                return new FakeChild();
            }
        });
        await assert.rejects(
            manager.play({ url: 'https://media.example/video.mp4' }),
            /handle natif.*(?:invalide|nul)/
        );
    }
    assert.equal(spawned, false);
});

test('reports absent MPV and process-launch errors explicitly', async () => {
    const missing = new MpvManager({ executable: null });
    await assert.rejects(missing.play({ url: 'https://media.example/video.mp4' }), /introuvable/);

    const launchFailure = new MpvManager({
        executable: '/broken/mpv',
        spawnProcess: () => { throw new Error('spawn failure'); }
    });
    await assert.rejects(launchFailure.play({ url: 'https://media.example/video.mp4' }), /n’a pas pu être démarré/);

    const processFailure = new MpvManager({
        executable: '/broken/mpv',
        spawnProcess: () => {
            const child = new EventEmitter();
            child.exitCode = null;
            child.signalCode = null;
            child.killed = false;
            queueMicrotask(() => child.emit('error', new Error('spawn failure')));
            return child;
        }
    });
    await assert.rejects(processFailure.play({ url: 'https://media.example/video.mp4' }), /Vérifiez ses bibliothèques/);
});

test('replaces an active player before starting another request', async () => {
    const children = [];
    const manager = new MpvManager({
        executable: '/bundled/mpv.exe',
        spawnProcess: () => {
            const child = new FakeChild();
            children.push(child);
            return child;
        }
    });
    await manager.play({ url: 'https://media.example/first.mp4' });
    await manager.play({ url: 'https://media.example/second.mp4' });
    assert.equal(children.length, 2);
    assert.equal(children[0].killed, true);
    assert.equal(manager.current.child, children[1]);
    await manager.stop();
    assert.equal(children[1].killed, true);
});

test('exposes only the fixed MPV IPC command set', () => {
    assert.deepEqual([...COMMANDS.keys()], ['pause', 'resume', 'toggle-pause', 'stop']);
});
