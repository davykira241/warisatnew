const net = require('node:net');
const { EventEmitter } = require('node:events');

const COMMANDS = new Map([
    ['pause', ['cycle', 'pause']],
    ['resume', ['set_property', 'pause', false]],
    ['toggle-pause', ['cycle', 'pause']],
    ['stop', ['quit']]
]);

class MpvIpc extends EventEmitter {
    constructor(socket) {
        super();
        this.socket = socket;
        this.nextRequestId = 1;
        this.pending = new Map();
        this.buffer = '';
        this.socket.setEncoding('utf8');
        this.socket.on('data', chunk => this.handleData(chunk));
        this.socket.on('close', () => this.rejectPending(new Error('La connexion au lecteur MPV est fermée.')));
        this.socket.on('error', error => this.rejectPending(error));
    }

    static connect(address, { timeoutMs = 4000 } = {}) {
        return new Promise((resolve, reject) => {
            const socket = net.createConnection(address);
            const timeout = setTimeout(() => {
                socket.destroy();
                reject(new Error('Le contrôle du lecteur MPV n’a pas pu être initialisé.'));
            }, timeoutMs);
            socket.once('connect', () => {
                clearTimeout(timeout);
                resolve(new MpvIpc(socket));
            });
            socket.once('error', error => {
                clearTimeout(timeout);
                reject(error);
            });
        });
    }

    command(name) {
        const command = COMMANDS.get(name);
        if (!command) return Promise.reject(new Error('Commande MPV non autorisée.'));
        return this.sendCommand(command);
    }

    sendCommand(command) {
        if (!Array.isArray(command) || command.length === 0 || !this.socket || this.socket.destroyed) {
            return Promise.reject(new Error('La connexion au lecteur MPV est indisponible.'));
        }
        const requestId = this.nextRequestId++;
        return new Promise((resolve, reject) => {
            this.pending.set(requestId, { resolve, reject });
            this.socket.write(JSON.stringify({ command, request_id: requestId }) + '\n', error => {
                if (!error) return;
                this.pending.delete(requestId);
                reject(error);
            });
        });
    }

    handleData(chunk) {
        this.buffer += chunk;
        let lineEnd;
        while ((lineEnd = this.buffer.indexOf('\n')) !== -1) {
            const line = this.buffer.slice(0, lineEnd);
            this.buffer = this.buffer.slice(lineEnd + 1);
            let response;
            try {
                response = JSON.parse(line);
            } catch {
                continue;
            }
            if (typeof response.event === 'string') {
                this.emit('event', response);
                this.emit(response.event, response);
                continue;
            }
            const pending = this.pending.get(response.request_id);
            if (!pending) continue;
            this.pending.delete(response.request_id);
            if (response.error === 'success') pending.resolve({ success: true, data: response.data });
            else pending.reject(new Error('MPV n’a pas accepté cette commande.'));
        }
    }

    rejectPending(error) {
        for (const pending of this.pending.values()) pending.reject(error);
        this.pending.clear();
    }

    close() {
        this.socket.destroy();
        this.rejectPending(new Error('La connexion au lecteur MPV est fermée.'));
    }
}

module.exports = { MpvIpc, COMMANDS };
