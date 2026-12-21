const assert = require('node:assert/strict');
const test = require('node:test');

const plugin = require('../server-plugin/harupics-mixmedia');

function makeRouter() {
    const handlers = {};
    return {
        handlers,
        use(fn) { handlers.use = fn; },
        post(path, fn) { handlers[path] = fn; },
    };
}

function makeResponse() {
    return {
        statusCode: 200,
        payload: null,
        status(code) { this.statusCode = code; return this; },
        json(value) { this.payload = value; return this; },
    };
}

async function invoke(router, route, body, origin = 'https://st.example', host = 'st.example') {
    const req = { body, headers: { origin, host } };
    const res = makeResponse();
    let nextCalled = false;
    router.handlers.use(req, res, () => { nextCalled = true; });
    if (nextCalled) await router.handlers[route](req, res);
    return res;
}

test('registers the four same-origin bridge routes', async () => {
    const router = makeRouter();
    await plugin.init(router);
    for (const route of ['/upload', '/create-task', '/task-info', '/download-result']) {
        assert.equal(typeof router.handlers[route], 'function');
    }
});

test('rejects cross-origin calls before contacting MixMedia', async () => {
    const router = makeRouter();
    await plugin.init(router);
    const oldFetch = global.fetch;
    let called = false;
    global.fetch = async () => { called = true; throw new Error('must not fetch'); };
    try {
        const res = await invoke(router, '/upload', { apiKey: 'secret' }, 'https://evil.example', 'st.example');
        assert.equal(res.statusCode, 403);
        assert.equal(called, false);
    } finally { global.fetch = oldFetch; }
});

test('uploads image bytes to MixMedia using multipart form data', async () => {
    const router = makeRouter();
    await plugin.init(router);
    const oldFetch = global.fetch;
    let request;
    global.fetch = async (url, init) => {
        request = { url, init };
        return new Response(JSON.stringify({ code: 200, data: { url: 'https://mixmedia.tech/files/ref.png' } }), { status: 200 });
    };
    try {
        const res = await invoke(router, '/upload', {
            apiKey: 'test-key', mimeType: 'image/png',
            base64: Buffer.from('fake-png').toString('base64'),
        });
        assert.equal(res.statusCode, 200);
        assert.equal(res.payload.data.url, 'https://mixmedia.tech/files/ref.png');
        assert.equal(request.url, 'https://mixmedia.tech/api/v1/files/upload');
        assert.equal(request.init.headers.Authorization, 'Bearer test-key');
        assert.ok(request.init.body instanceof FormData);
    } finally { global.fetch = oldFetch; }
});

test('validates task models and blocks arbitrary result URLs', async () => {
    const router = makeRouter();
    await plugin.init(router);
    const res1 = await invoke(router, '/create-task', {
        apiKey: 'test-key', model: 'arbitrary-model', input: { prompt: 'x' },
    });
    assert.equal(res1.statusCode, 400);

    const res2 = await invoke(router, '/download-result', { url: 'https://evil.example/image.png' });
    assert.equal(res2.statusCode, 400);
});
