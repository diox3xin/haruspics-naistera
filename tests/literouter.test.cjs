const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

function grab(name, prefix = 'function') {
    const start = source.indexOf(prefix + ' ' + name + '(');
    assert.ok(start >= 0, name + ' must exist');
    const end = source.slice(start).search(/\r?\n\}\r?\n/);
    assert.ok(end > 0, 'unterminated ' + name);
    return source.slice(start, start + end + source.slice(start + end).indexOf('}') + 1);
}

const PNG = 'iVBORw0KGgo' + 'A'.repeat(300);
let settings;
let calls;
let nextResponse;

const context = vm.createContext({
    URL,
    RANDOM_ASPECT_RATIO: 'random',
    getSettings: () => settings,
    getActiveNegativePrompt: () => settings.negative || '',
    iigLog: () => {},
    buildReferenceLegend: refs => refs.map((ref, i) => 'Image ' + (i + 1) + ' = ' + ref.type + ' of "' + ref.name + '"').join('\n'),
    resolveOpenAISize: (_model, _ratio, configuredSize) => configuredSize || '',
    fetch: async (url, init = {}) => {
        calls.push({
            url,
            method: init.method,
            headers: init.headers,
            body: init.body ? JSON.parse(init.body) : null,
        });
        const [status, payload] = nextResponse;
        const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
        return {
            ok: status >= 200 && status < 300,
            status,
            text: async () => text,
            json: async () => JSON.parse(text),
        };
    },
});

vm.runInContext([
    grab('isLiteRouterEndpoint'),
    grab('normalizeOpenAIBaseUrl'),
    grab('buildOpenAIUrl'),
    grab('normalizeApiKey'),
    grab('buildAuthHeaders'),
    grab('buildOpenAIPrompt'),
    grab('extractOpenAIImageResult'),
    grab('generateImageLiteRouter', 'async function'),
].join('\n'), context);

function reset(extra = {}) {
    settings = {
        endpoint: 'https://api.literouter.com/v1',
        apiKey: ' Bearer lr_test_key ',
        model: 'nano-banana-2-lite',
        size: '1024x1024',
        negative: '',
        ...extra,
    };
    calls = [];
    nextResponse = [200, { data: [{ b64_json: PNG }] }];
}

test('recognizes LiteRouter hosts and rejects lookalikes', () => {
    assert.equal(context.isLiteRouterEndpoint('https://api.literouter.com/v1'), true);
    assert.equal(context.isLiteRouterEndpoint('https://literouter.com'), true);
    assert.equal(context.isLiteRouterEndpoint('https://evil-literouter.com.example.org'), false);
});

test('text-to-image uses LiteRouter media endpoint without requiring an input image', async () => {
    reset();
    const result = await context.generateImageLiteRouter('a cat in a greenhouse', 'cinematic', {}, { aspectRatio: '1:1' });
    assert.equal(result, 'data:image/png;base64,' + PNG);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.literouter.com/v1/images/generations');
    assert.equal(calls[0].headers.Authorization, 'Bearer lr_test_key');
    assert.equal(calls[0].body.model, 'nano-banana-2-lite');
    assert.equal(calls[0].body.n, 1);
    assert.equal(calls[0].body.aspect_ratio, '1:1');
    assert.equal(calls[0].body.input_images, undefined);
    assert.equal(calls[0].body.image, undefined);
    assert.match(calls[0].body.prompt, /a cat in a greenhouse/);
});

test('Nano Banana 2 Lite skips unsupported image references and keeps text directives', async () => {
    reset({ model: 'venice-nano-banana-2-lite' });
    const refs = [
        { type: 'face', name: 'Ethan', mimeType: 'image/jpeg', data: '/9j/AAAA' },
        { type: 'face', name: 'Eva', mimeType: 'image/png', data: PNG },
    ];
    await context.generateImageLiteRouter(
        'two people in a cafe',
        '',
        { imageRefs: refs, textDirectives: ['[APPEARANCE: Ethan has dark hair.]'] },
        { aspectRatio: '3:2' },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.literouter.com/v1/images/generations');
    assert.equal(calls[0].body.input_images, undefined);
    assert.equal(calls[0].body.image, undefined);
    assert.equal(calls[0].body.aspect_ratio, '3:2');
    assert.match(calls[0].body.prompt, /two people in a cafe/);
    assert.match(calls[0].body.prompt, /Ethan has dark hair/);
    assert.doesNotMatch(calls[0].body.prompt, /Image 1 = face/);
});

test('other LiteRouter image models can still receive input_images references', async () => {
    reset({ model: 'some-other-image-model' });
    const refs = [{ type: 'face', name: 'Eva', mimeType: 'image/png', data: PNG }];
    await context.generateImageLiteRouter('portrait', '', { imageRefs: refs }, {});
    assert.deepEqual(calls[0].body.input_images, ['data:image/png;base64,' + PNG]);
});

test('LiteRouter API errors are surfaced without losing the response body', async () => {
    reset();
    nextResponse = [400, { error: { message: 'invalid input_images' } }];
    await assert.rejects(
        context.generateImageLiteRouter('scene', '', {}, {}),
        /LiteRouter API Error \(400\).*invalid input_images/,
    );
});

test('main generation dispatch selects the LiteRouter media adapter before chat or Gemini routing', () => {
    const start = source.indexOf('async function generateImageWithRetry(');
    const end = source.indexOf('// ============================================================\n// TAG PARSING', start);
    const body = source.slice(start, end);
    assert.match(body, /isLiteRouterEndpoint\(settings\.endpoint\)[\s\S]{0,250}generateImageLiteRouter\(/);
});
