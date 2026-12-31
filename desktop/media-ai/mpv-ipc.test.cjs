const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { MpvIpc } = require('../mpv/mpv-ipc.cjs');

class FakeSocket extends EventEmitter {
    constructor() {
        super();
        this.destroyed = false;
        this.writes = [];
    }

    setEncoding() {}

    write(value, callback) {
        this.writes.push(value);
        callback?.();
        return true;
    }

    destroy() {
        this.destroyed = true;
        this.emit('close');
    }
}

test('forwards asynchronous MPV playback events separately from command responses', () => {
    const socket = new FakeSocket();
    const ipc = new MpvIpc(socket);
    let eventPayload = null;
    ipc.once('playback-restart', payload => { eventPayload = payload; });

    socket.emit('data', JSON.stringify({ event: 'playback-restart' }) + '\n');
    assert.deepEqual(eventPayload, { event: 'playback-restart' });
    assert.equal(ipc.pending.size, 0);
    ipc.close();
});

test('sends internal observation commands and resolves their request IDs', async () => {
    const socket = new FakeSocket();
    const ipc = new MpvIpc(socket);
    const pending = ipc.sendCommand(['observe_property', 1, 'time-pos']);
    const request = JSON.parse(socket.writes[0]);
    assert.deepEqual(request.command, ['observe_property', 1, 'time-pos']);

    socket.emit('data', JSON.stringify({
        request_id: request.request_id,
        error: 'success',
        data: null
    }) + '\n');
    assert.deepEqual(await pending, { success: true, data: null });
    ipc.close();
});

test('continues rejecting arbitrary user-facing MPV commands', async () => {
    const socket = new FakeSocket();
    const ipc = new MpvIpc(socket);
    await assert.rejects(ipc.command('loadfile'), /non autorisée/);
    assert.equal(socket.writes.length, 0);
    ipc.close();
});
