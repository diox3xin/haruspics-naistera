const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

function grab(name) {
    const start = source.indexOf('async function ' + name + '(');
    assert.ok(start >= 0, name + ' must exist');
    const end = source.slice(start).search(/\r?\n\}\r?\n/);
    assert.ok(end > 0, 'unterminated ' + name);
    return source.slice(start, start + end + source.slice(start + end).indexOf('}') + 1);
}

const PNG = 'iVBORw0KGgo' + 'A'.repeat(40);
let settings;
let calls;
let mode;

const context = vm.createContext({
    URL, Uint8Array, atob, DOMException,
    setTimeout: fn => { queueMicrotask(fn); return 1; },
    clearTimeout: () => {},
    RANDOM_ASPECT_RATIO: 'random',
    getSettings: () => settings,
    getActiveNegativePrompt: () => '',
    iigLog: () => {},
    buildOpenAIPrompt: (prompt, style, refs, negative, opts) => {
        assert.equal(opts.withImages, (refs.imageRefs || []).length > 0);
        return prompt + (negative ? ' NEG:' + negative : '');
    },
    fetch: async (url, init = {}) => {
        const payload = init.body ? JSON.parse(init.body) : {};
        calls.push({ url, method: init.method, payload });
        const json = (body, status = 200) => ({
            ok: status >= 200 && status < 300,
            status,
            headers: { get: () => 'application/json' },
            text: async () => JSON.stringify(body),
        });
        if (url.endsWith('/upload')) return json({ code: 200, data: { url: 'https://mixmedia.tech/files/ref.png' } });
        if (url.endsWith('/create-task')) {
            mode = payload;
            return json({ code: 200, data: { taskId: 'task-123' } });
        }
        if (url.endsWith('/task-info')) {
            return json({ code: 200, data: { state: 'success', resultJson: JSON.stringify({ resultUrls: ['https://mixmedia.tech/files/out.png'] }) } });
        }
        if (url.endsWith('/download-result')) {
            return json({ code: 200, data: { dataUrl: 'data:image/png;base64,RESULT' } });
        }
        throw new Error('Unexpected URL: ' + url);
    },
});

vm.runInContext(grab('mixMediaBridgeRequest'), context);
vm.runInContext(grab('generateImageMixMedia'), context);

function reset(extra = {}) {
    settings = { apiKey: 'mm_test_key', requestTimeout: 120, imageSize: '1K', ...extra };
    calls = [];
    mode = null;
}

test('MixMedia sends references through the same-origin ST bridge and selects edit model', async () => {
    reset();
    const result = await context.generateImageMixMedia(
        'portrait of Eva', '', { imageRefs: [{ name: 'Eva', mimeType: 'image/png', data: PNG }] },
        { aspectRatio: '3:2', imageSize: '2K' },
    );
    assert.equal(result, 'data:image/png;base64,RESULT');
    assert.equal(calls[0].url, '/api/plugins/harupics-mixmedia/upload');
    assert.equal(calls[0].payload.apiKey, 'mm_test_key');
    assert.equal(calls[0].payload.mimeType, 'image/png');
    assert.equal(calls[1].url, '/api/plugins/harupics-mixmedia/create-task');
    assert.equal(mode.model, 'nano-banana-lite-edit');
    assert.deepEqual(Array.from(mode.input.image_urls), ['https://mixmedia.tech/files/ref.png']);
    assert.equal(mode.input.aspect_ratio, '3:2');
    assert.equal(mode.input.resolution, '2K');
    assert.equal(calls[2].url, '/api/plugins/harupics-mixmedia/task-info');
    assert.equal(calls[3].url, '/api/plugins/harupics-mixmedia/download-result');
});

test('MixMedia text-only generation uses text model without uploading refs', async () => {
    reset();
    await context.generateImageMixMedia('a cat', '', { imageRefs: [] }, {});
    assert.equal(mode.model, 'nano-banana-lite');
    assert.equal(calls.some(call => call.url.endsWith('/upload')), false);
    assert.equal(mode.input.image_urls, undefined);
});

test('MixMedia API key is required before any bridge request', async () => {
    reset({ apiKey: '' });
    await assert.rejects(context.generateImageMixMedia('a cat', '', {}, {}), /не указан API-ключ/);
    assert.equal(calls.length, 0);
});
