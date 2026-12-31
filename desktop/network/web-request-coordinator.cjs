const EVENTS = {
    beforeRequest: 'onBeforeRequest',
    beforeSendHeaders: 'onBeforeSendHeaders',
    headersReceived: 'onHeadersReceived',
    completed: 'onCompleted',
    errorOccurred: 'onErrorOccurred'
};

const CALLBACK_EVENTS = new Set(['beforeRequest', 'beforeSendHeaders', 'headersReceived']);

class WebRequestCoordinator {
    constructor(electronSession, { onError = console.error } = {}) {
        this.session = electronSession;
        this.onError = onError;
        this.handlers = new Map(Object.keys(EVENTS).map(event => [event, new Map()]));
        this.listeners = new Map();
        this.attach();
    }

    attach() {
        for (const [event, method] of Object.entries(EVENTS)) {
            const listener = (details, callback) => {
                if (!CALLBACK_EVENTS.has(event)) {
                    void this.dispatch(event, details).catch(error => this.onError(error, event));
                    return;
                }
                let called = false;
                const finish = response => {
                    if (called) return;
                    called = true;
                    callback(response);
                };
                void this.dispatch(event, details).then(finish, error => {
                    this.onError(error, event);
                    finish({});
                });
            };
            this.session.webRequest[method]({ urls: ['<all_urls>'] }, listener);
            this.listeners.set(event, listener);
        }
    }

    addHandler(event, name, handler) {
        const handlers = this.handlers.get(event);
        if (!handlers || typeof name !== 'string' || typeof handler !== 'function') {
            throw new Error('Gestionnaire webRequest invalide.');
        }
        if (handlers.has(name)) throw new Error(`Le gestionnaire webRequest « ${name} » existe déjà.`);
        handlers.set(name, handler);
        return () => handlers.delete(name);
    }

    async dispatch(event, details) {
        const results = {};
        const currentDetails = { ...details };

        for (const handler of this.handlers.get(event).values()) {
            const result = await handler(currentDetails) || {};
            Object.assign(results, result);
            if (event === 'beforeRequest' && (result.cancel || result.redirectURL)) return results;
            if (event === 'beforeSendHeaders' && result.requestHeaders) {
                currentDetails.requestHeaders = result.requestHeaders;
            }
            if (event === 'headersReceived' && result.responseHeaders) {
                currentDetails.responseHeaders = result.responseHeaders;
            }
        }

        return results;
    }

    detach() {
        for (const [event, method] of Object.entries(EVENTS)) {
            if (this.listeners.has(event)) this.session.webRequest[method](null);
        }
        this.listeners.clear();
        for (const handlers of this.handlers.values()) handlers.clear();
    }
}

module.exports = { WebRequestCoordinator };
