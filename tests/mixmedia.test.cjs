const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

function grab(name, prefix = 'async function') {
    const start = source.indexOf(prefix + ' ' + name + '(');
    assert.ok(start >= 0, name + ' must exist');
    const end = source.slice(start).search(/\r?\n\}\r?\n/);
    assert.ok(end > 0, 'unterminated ' + name);
    return source.slice(start, start + end + source.slice(start + end).indexOf('}') + 1);
}

const PNG = 'iVBORw0KGgo' + 'A'.repeat(40);
let settings;
let calls;
let mode;

class MockFileReader {
    readAsDataURL(blob) {
        this.result = 'data:image/png;base64,RESULT';
        queueMicrotask(() => this.onload?.());
    }
}

const context = vm.createContext({
    URL, Blob, FormData, Uint8Array, atob, DOMException, FileReader: MockFileReader,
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
        calls.push({ url, method: init.method, headers: init.headers, body: init.body });
        const json = (payload, status = 200) => ({
            ok: status >= 200 && status < 300, status,
            text: async () => JSON.stringify(payload),
            blob: async () => new Blob(['image'], { type: 'image/png' }),
        });
        if (url.endsWith('/files/upload')) return json({ code: 200, data: { url: 'https://mixmedia.tech/files/ref.png' } });
        if (url.endsWith('/jobs/createTask')) {
            const payload = JSON.parse(init.body);
            mode = payload;
            return json({ code: 200, data: { taskId: 'task-123' } });
        }
        if (url.includes('/jobs/recordInfo')) {
            return json({ code: 200, data: { state: 'success', resultJson: JSON.stringify({ resultUrls: ['https://mixmedia.tech/files/out.png'] }) } });
        }
        if (url === 'https://mixmedia.tech/files/out.png') return json({});
        throw new Error('Unexpected URL: ' + url);
    },
});

vm.runInContext(grab('generateImageMixMedia'), context);

function reset(extra = {}) {
    settings = { endpoint: 'https://mixmedia.tech', apiKey: 'mm_test_key', model: 'nano-banana-2-lite-edit', requestTimeout: 120, ...extra };
    calls = [];
    mode = null;
}

test('MixMedia uploads references and passes their HTTPS URLs to Nano Banana Lite edit', async () => {
    reset();
    const result = await context.generateImageMixMedia(
        'portrait of Eva', '', { imageRefs: [{ name: 'Eva', mimeType: 'image/png', data: PNG }] },
        { aspectRatio: '3:2', imageSize: '2K' },
    );
    assert.equal(result, 'data:image/png;base64,RESULT');
    assert.equal(calls[0].url, 'https://mixmedia.tech/api/v1/files/upload');
    assert.equal(calls[0].headers.Authorization, 'Bearer mm_test_key');
    assert.equal(calls[1].url, 'https://mixmedia.tech/api/v1/jobs/createTask');
    assert.equal(mode.model, 'nano-banana-lite-edit');
    assert.deepEqual(Array.from(mode.input.image_urls), ['https://mixmedia.tech/files/ref.png']);
    assert.equal(mode.input.aspect_ratio, '3:2');
    assert.equal(mode.input.resolution, '2K');
    assert.equal(calls[2].url, 'https://mixmedia.tech/api/v1/jobs/recordInfo?taskId=task-123');
});

test('MixMedia text-only generation does not upload or send image_urls', async () => {
    reset();
    await context.generateImageMixMedia('a cat', '', { imageRefs: [] }, {});
    assert.equal(mode.model, 'nano-banana-lite');
    assert.equal(calls.some(call => call.url.endsWith('/files/upload')), false);
    assert.equal(mode.input.image_urls, undefined);
});

test('MixMedia API key is required before any request', async () => {
    reset({ apiKey: '' });
    await assert.rejects(context.generateImageMixMedia('a cat', '', {}, {}), /не указан API-ключ/);
    assert.equal(calls.length, 0);
});
