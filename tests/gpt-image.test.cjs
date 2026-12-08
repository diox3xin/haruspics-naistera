const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

function grab(name, prefix = 'function') {
    const start = source.indexOf(`${prefix} ${name}(`);
    assert.ok(start >= 0, `${name} must exist`);
    const end = source.slice(start).search(/\r?\n\}\r?\n/);
    assert.ok(end > 0, `unterminated ${name}`);
    return source.slice(start, start + end + source.slice(start + end).indexOf('}') + 1);
}

function grabConst(name) {
    const start = source.indexOf(`const ${name} =`);
    assert.ok(start >= 0, `${name} must exist`);
    const end = source.slice(start).search(/\r?\n\];\r?\n|;\r?\n/);
    const tail = source.slice(start + end);
    const closeLen = tail.startsWith('\r\n];') ? 4 : tail.startsWith('\n];') ? 3 : tail.indexOf(';') + 1;
    return source.slice(start, start + end + closeLen);
}

const PNG_1X1 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9pZHjTQAAAAASUVORK5CYII=';
const JPEG_SAMPLE = '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

function createOpenAIContext(initialSettings = {}) {
    let settings = {
        apiType: 'openai',
        endpoint: 'https://api.openai.com',
        apiKey: 'sk-test',
        model: 'gpt-image-1',
        size: '1024x1024',
        quality: 'standard',
        aspectRatio: '1:1',
        imageSize: '1K',
        maxRetries: 0,
        retryDelay: 1,
        requestTimeout: 30,
        negativeGalleryItems: [],
        activeNegativeId: '',
        ...initialSettings,
    };
    const calls = [];
    let answers = [];
    const toasts = [];
    const naisteraCatalog = new Map([
        ['nano-banana-2', { id: 'nano-banana-2', name: 'Nano Banana 2', references: true }],
        ['novelai-v5', { id: 'novelai-v5', name: 'NovelAI V5', references: false }],
        ['no-ref-model', { id: 'no-ref-model', name: 'NoRef', references: false }],
    ]);

    const context = vm.createContext({
        getSettings: () => settings,
        getActiveNegativePrompt: () => settings.negative || '',
        iigLog: () => {},
        toastr: { info: t => toasts.push(t), warning: t => toasts.push(t), error: t => toasts.push(t) },
        RANDOM_ASPECT_RATIO: 'random',
        NOVELAI_API_TYPES: ['novelai', 'novelai-direct'],
        NAISTERA_ASPECT_RATIOS: ['1:1', '16:9', '9:16', '3:2', '2:3', '4:3', '3:4'],
        NOVELAI_ASPECT_RATIOS: ['2:3', '3:2', '1:1', '3:4', '4:3', '9:16', '16:9'],
        FormData,
        Blob,
        Uint8Array,
        atob,
        btoa,
        DOMException,
        AbortController,
        setTimeout,
        clearTimeout,
        normalizeNaisteraModel: m => String(m || '').trim(),
        isNaisteraNovelAIModel: m => /^novelai/i.test(String(m || '')),
        getNaisteraModelInfo: m => naisteraCatalog.get(m) || null,
        fetch: async (url, init = {}) => {
            const isFormData = init.body instanceof FormData;
            const formEntries = isFormData ? Array.from(init.body.entries()).map(([k, v]) => ({
                key: k,
                isBlob: v instanceof Blob,
                type: v instanceof Blob ? v.type : null,
                size: v instanceof Blob ? v.size : null,
                name: v instanceof Blob ? v.name : null,
                value: v instanceof Blob ? null : String(v),
            })) : null;
            calls.push({
                url,
                method: init.method || 'GET',
                headers: init.headers || {},
                isFormData,
                formEntries,
                body: isFormData ? null : (init.body ? JSON.parse(init.body) : null),
            });
            const next = answers.shift();
            assert.ok(next, `Unexpected fetch call to ${url}`);
            const [status, payload] = next;
            const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
            return {
                ok: status >= 200 && status < 300,
                status,
                text: async () => text,
                json: async () => JSON.parse(text),
                clone() { return this; },
            };
        },
    });

    vm.runInContext([
        grabConst('IMAGE_MODEL_KEYWORDS'),
        grabConst('VIDEO_MODEL_KEYWORDS'),
        grabConst('VALID_ASPECT_RATIOS'),
        grabConst('VALID_IMAGE_SIZES'),
        grab('isImageModel'),
        grab('isGeminiModel'),
        grab('isGptImageModel'),
        grab('isDallEModel'),
        grab('resolveOpenAIQuality'),
        grab('resolveOpenAISize'),
        grab('imageMimeExtension'),
        grab('base64ToImageBlob'),
        grab('isNonRetryableOpenAIRefusal'),
        grab('isEndpointFallbackError'),
        grab('providerSupportsImageRefs'),
        grab('normalizeOpenAIBaseUrl'),
        grab('buildOpenAIUrl'),
        grab('isRouterEndpoint'),
        grab('normalizeApiKey'),
        grab('buildAuthHeaders'),
        grab('isCloseRouterEndpoint'),
        grab('closeRouterBaseUrl'),
        grab('closeRouterModelId'),
        grab('closeRouterSizeFor'),
        'const closeRouterTextOnlyModels = new Set(); globalThis.closeRouterTextOnlyModels = closeRouterTextOnlyModels;',
        'const naisteraNoRefModels = new Set(); globalThis.naisteraNoRefModels = naisteraNoRefModels;',
        grab('closeRouterTakesImages'),
        grab('closeRouterErrorText'),
        grab('buildCloseRouterPrompt'),
        grab('sleepWithSignal'),
        grab('parseCloseRouterImage'),
        grab('waitCloseRouterRequest', 'async function'),
        grab('buildOpenAIPrompt'),
        grab('extractOpenAIImageResult'),
        grab('normalizeReturnedImage'),
        grab('extractImageFromText'),
        grab('parseImageFromApiResponse'),
        grab('buildReferenceLegend'),
        grab('isUnsupportedParamsError'),
        grab('imageConfigFallbacks'),
        grab('generateImageOpenAI', 'async function'),
        grab('generateImageOpenAIChat', 'async function'),
        grab('generateImageCloseRouter', 'async function'),
    ].join('\n'), context);

    return {
        context,
        calls,
        toasts,
        setSettings(patch) { Object.assign(settings, patch); },
        setAnswers(list) { answers = list.slice(); },
    };
}

test('isGptImageModel, isDallEModel and isImageModel recognize GPT Image family and DALL-E models', () => {
    const { context } = createOpenAIContext();
    for (const model of [
        'gpt-image-1',
        'gpt-image-1.5',
        'gpt-image-1-mini',
        'gpt-image-1-2025-04-23',
        'openai/gpt-image-1',
        'openai/gpt-image-1.5',
        'openai/gpt-image-1-mini',
        'chatgpt-image-latest',
        'openai/chatgpt-image-latest',
    ]) {
        assert.equal(context.isGptImageModel(model), true, `${model} must be GPT Image`);
        assert.equal(context.isImageModel(model), true, `${model} must be image model`);
        assert.equal(context.isDallEModel(model), false, `${model} is not DALL-E`);
    }

    for (const model of ['dall-e-3', 'dall-e-2', 'openai/dall-e-3']) {
        assert.equal(context.isGptImageModel(model), false, `${model} is not GPT Image`);
        assert.equal(context.isDallEModel(model), true, `${model} is DALL-E`);
    }

    for (const model of ['gpt-4o', 'gemini-2.5-flash-image', 'flux-pro', '']) {
        assert.equal(context.isGptImageModel(model), false, `${model} is not GPT Image`);
        assert.equal(context.isDallEModel(model), false, `${model} is not DALL-E`);
    }
});

test('resolveOpenAIQuality and resolveOpenAISize map GPT Image, DALL-E 3 and DALL-E 2 accurately', () => {
    const { context } = createOpenAIContext();

    // GPT Image quality mapping
    assert.equal(context.resolveOpenAIQuality('gpt-image-1', 'hd'), 'high');
    assert.equal(context.resolveOpenAIQuality('gpt-image-1.5', 'standard'), 'medium');
    assert.equal(context.resolveOpenAIQuality('gpt-image-1-mini', 'low'), 'low');
    assert.equal(context.resolveOpenAIQuality('chatgpt-image-latest', 'high'), 'high');
    assert.equal(context.resolveOpenAIQuality('openai/gpt-image-1', 'auto'), 'auto');

    // DALL-E 3 & DALL-E 2 quality mapping
    assert.equal(context.resolveOpenAIQuality('dall-e-3', 'hd'), 'hd');
    assert.equal(context.resolveOpenAIQuality('dall-e-3', 'high'), 'hd');
    assert.equal(context.resolveOpenAIQuality('dall-e-3', 'standard'), 'standard');
    assert.equal(context.resolveOpenAIQuality('dall-e-3', 'medium'), 'standard');
    assert.equal(context.resolveOpenAIQuality('dall-e-2', 'hd'), null);
    assert.equal(context.resolveOpenAIQuality('flux-pro', 'hd'), null);

    // GPT Image sizes
    assert.equal(context.resolveOpenAISize('gpt-image-1', '16:9', '1024x1024'), '1536x1024');
    assert.equal(context.resolveOpenAISize('gpt-image-1', '2:3', '1024x1024'), '1024x1536');
    assert.equal(context.resolveOpenAISize('gpt-image-1', '1:1', '1536x1024'), '1024x1024');
    assert.equal(context.resolveOpenAISize('gpt-image-1', 'auto', '1024x1024'), 'auto');
    assert.equal(context.resolveOpenAISize('gpt-image-1', '', 'auto'), 'auto');
    assert.equal(context.resolveOpenAISize('gpt-image-1', '', '1792x1024'), '1536x1024');
    assert.equal(context.resolveOpenAISize('gpt-image-1', '', '1024x1792'), '1024x1536');

    // DALL-E 3 sizes
    assert.equal(context.resolveOpenAISize('dall-e-3', '16:9', '1024x1024'), '1792x1024');
    assert.equal(context.resolveOpenAISize('dall-e-3', '9:16', '1024x1024'), '1024x1792');
    assert.equal(context.resolveOpenAISize('dall-e-3', '1:1', '1792x1024'), '1024x1024');
    assert.equal(context.resolveOpenAISize('dall-e-3', '', '1536x1024'), '1792x1024');
    assert.equal(context.resolveOpenAISize('dall-e-3', '', '1024x1536'), '1024x1792');

    // DALL-E 2 sizes
    assert.equal(context.resolveOpenAISize('dall-e-2', '16:9', '512x512'), '1024x1024');
    assert.equal(context.resolveOpenAISize('dall-e-2', '', '512x512'), '512x512');
});

test('generateImageOpenAI text-to-image for GPT Image omits response_format and negative_prompt, folds Avoid, maps quality & size, reads b64_json and url', async () => {
    const { context, calls, setSettings, setAnswers } = createOpenAIContext({
        model: 'gpt-image-1.5',
        quality: 'hd',
        size: '1024x1024',
        negative: 'blurry, extra fingers',
    });

    setAnswers([[200, { data: [{ b64_json: PNG_1X1 }] }]]);
    const imgB64 = await context.generateImageOpenAI('a lighthouse at dusk', 'oil painting', {}, { aspectRatio: '16:9' });
    assert.equal(imgB64, `data:image/png;base64,${PNG_1X1}`);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.openai.com/v1/images/generations');
    assert.equal(calls[0].body.model, 'gpt-image-1.5');
    assert.equal(calls[0].body.response_format, undefined, 'must never send response_format to GPT Image');
    assert.equal(calls[0].body.negative_prompt, undefined, 'must never send negative_prompt to GPT Image');
    assert.equal(calls[0].body.quality, 'high', 'hd must map to high');
    assert.equal(calls[0].body.size, '1536x1024', 'landscape aspectRatio must map to 1536x1024');
    assert.match(calls[0].body.prompt, /\[Style: oil painting\]/);
    assert.match(calls[0].body.prompt, /a lighthouse at dusk/);
    assert.match(calls[0].body.prompt, /Avoid: blurry, extra fingers$/);

    // URL response + options.quality override + auto size omitted
    setSettings({ model: 'chatgpt-image-latest', size: 'auto', quality: 'standard' });
    setAnswers([[200, { data: [{ url: 'https://cdn.openai.example/img.png' }] }]]);
    const imgUrl = await context.generateImageOpenAI('tea cup', '', {}, { quality: 'low', negativePrompt: '' });
    assert.equal(imgUrl, 'https://cdn.openai.example/img.png');
    assert.equal(calls[1].body.quality, 'low');
    assert.equal(calls[1].body.size, undefined, 'auto size omitted for broad compatibility');
    assert.equal(calls[1].body.response_format, undefined);
    assert.doesNotMatch(calls[1].body.prompt, /Avoid:/);
});

test('generateImageOpenAI uses multipart/form-data POST /v1/images/edits for GPT Image with 1 ref (Studio edit) and multiple refs', async () => {
    const { context, calls, setAnswers } = createOpenAIContext({
        model: 'gpt-image-1',
        quality: 'standard',
        negative: 'watermark',
    });

    // Single ref (Studio "Правка"): field name `image`, no Content-Type header override
    setAnswers([[200, { data: [{ b64_json: PNG_1X1 }] }]]);
    const editRes = await context.generateImageOpenAI(
        'make the sky sunset orange',
        '',
        { imageRefs: [{ type: 'edit', name: 'Source', data: PNG_1X1, mimeType: 'image/png' }] },
        { aspectRatio: '3:4', quality: 'hd' },
    );
    assert.equal(editRes, `data:image/png;base64,${PNG_1X1}`);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.openai.com/v1/images/edits');
    assert.equal(calls[0].isFormData, true);
    assert.equal(calls[0].headers['Content-Type'], undefined, 'multipart FormData must not set Content-Type manually');
    assert.equal(calls[0].headers.Authorization, 'Bearer sk-test');

    const byKey1 = Object.fromEntries(calls[0].formEntries.map(e => [e.key, e]));
    assert.equal(byKey1.model.value, 'gpt-image-1');
    assert.equal(byKey1.size.value, '1024x1536');
    assert.equal(byKey1.quality.value, 'high');
    assert.equal(byKey1.response_format, undefined);
    assert.equal(byKey1.negative_prompt, undefined);
    assert.match(byKey1.prompt.value, /SOURCE IMAGE TO EDIT/);
    assert.match(byKey1.prompt.value, /Avoid: watermark$/);
    assert.equal(byKey1.image.isBlob, true);
    assert.equal(byKey1.image.type, 'image/png');
    assert.equal(byKey1.image.name, 'ref_1.png');

    // Multiple refs: field name `image[]`
    setAnswers([[200, { data: [{ b64_json: JPEG_SAMPLE }] }]]);
    const multiRes = await context.generateImageOpenAI(
        'Hero wearing red coat in snow',
        'cinematic',
        {
            imageRefs: [
                { type: 'face', name: 'Hero', data: PNG_1X1, mimeType: 'image/png' },
                { type: 'clothing', name: 'Hero', outfitName: 'Red Coat', description: 'long crimson wool coat', data: JPEG_SAMPLE, mimeType: 'image/jpeg' },
            ],
        },
        { aspectRatio: '16:9' },
    );
    assert.equal(multiRes, `data:image/jpeg;base64,${JPEG_SAMPLE}`);
    assert.equal(calls[1].url, 'https://api.openai.com/v1/images/edits');
    assert.equal(calls[1].isFormData, true);
    const imgParts = calls[1].formEntries.filter(e => e.key === 'image[]');
    assert.equal(imgParts.length, 2);
    assert.equal(imgParts[0].type, 'image/png');
    assert.equal(imgParts[0].name, 'ref_1.png');
    assert.equal(imgParts[1].type, 'image/jpeg');
    assert.equal(imgParts[1].name, 'ref_2.jpg');
    const promptPart = calls[1].formEntries.find(e => e.key === 'prompt');
    assert.match(promptPart.value, /Image 1 = FACE of "Hero"/);
    assert.match(promptPart.value, /Image 2 = OUTFIT of "Hero"/);
});

test('generateImageOpenAI falls back gracefully when a third-party proxy rejects /images/edits (JSON with image -> text-only), but never on moderation/401', async () => {
    const { context, calls, setSettings, setAnswers } = createOpenAIContext({
        endpoint: 'https://my-proxy.example.com',
        model: 'gpt-image-1',
        quality: 'medium',
    });
    const refs = {
        imageRefs: [
            { type: 'face', name: 'Eva', data: PNG_1X1, mimeType: 'image/png' },
            { type: 'clothing', name: 'Eva', description: 'emerald silk dress', data: PNG_1X1, mimeType: 'image/png' },
        ],
    };

    // Case 1: /images/edits returns 404 -> JSON /images/generations with `image` succeeds
    setAnswers([
        [404, { error: { message: 'edits endpoint not found' } }],
        [200, { data: [{ b64_json: PNG_1X1 }] }],
    ]);
    const res1 = await context.generateImageOpenAI('Eva in a garden', '', refs, { aspectRatio: '1:1' });
    assert.equal(res1, `data:image/png;base64,${PNG_1X1}`);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://my-proxy.example.com/v1/images/edits');
    assert.equal(calls[0].isFormData, true);
    assert.equal(calls[1].url, 'https://my-proxy.example.com/v1/images/generations');
    assert.equal(calls[1].isFormData, false);
    assert.equal(Array.isArray(calls[1].body.image), true);
    assert.equal(calls[1].body.image.length, 2);
    assert.equal(calls[1].body.response_format, undefined);

    // Case 2: Both /images/edits (405) AND JSON /images/generations with image (400) fail -> text-only /images/generations succeeds
    calls.length = 0;
    setAnswers([
        [405, 'Method Not Allowed'],
        [400, { error: { message: 'Unknown parameter: image' } }],
        [200, { data: [{ url: 'https://proxy.example.com/out.png' }] }],
    ]);
    const res2 = await context.generateImageOpenAI('Eva in a garden', '', refs, { aspectRatio: '1:1' });
    assert.equal(res2, 'https://proxy.example.com/out.png');
    assert.equal(calls.length, 3);
    assert.equal(calls[2].url, 'https://my-proxy.example.com/v1/images/generations');
    assert.equal(calls[2].body.image, undefined);
    assert.match(calls[2].body.prompt, /\[CLOTHING for Eva: emerald silk dress\]/);

    // Case 3: Moderation 400 does NOT fall back
    calls.length = 0;
    setSettings({ endpoint: 'https://api.openai.com' });
    setAnswers([[400, { error: { code: 'content_policy_violation', message: 'Rejected by safety system' } }]]);
    await assert.rejects(
        () => context.generateImageOpenAI('forbidden', '', refs, {}),
        /API Error \(400\).*safety system/,
    );
    assert.equal(calls.length, 1);

    // Case 4: 401 auth error does NOT fall back
    calls.length = 0;
    setAnswers([[401, { error: { message: 'Invalid API key' } }]]);
    await assert.rejects(
        () => context.generateImageOpenAI('garden', '', refs, {}),
        /API Error \(401\)/,
    );
    assert.equal(calls.length, 1);
});

test('generateImageOpenAI handles DALL-E 3 and DALL-E 2 cleanly (response_format kept, no negative_prompt, no image refs)', async () => {
    const { context, calls, setSettings, setAnswers } = createOpenAIContext({
        model: 'dall-e-3',
        quality: 'hd',
        size: '1536x1024',
        negative: 'text, watermark',
    });

    setAnswers([[200, { data: [{ b64_json: PNG_1X1 }] }]]);
    await context.generateImageOpenAI(
        'mountain lake',
        'watercolor',
        { imageRefs: [{ type: 'face', name: 'Hero', data: PNG_1X1, mimeType: 'image/png' }] },
        { aspectRatio: '16:9' },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.openai.com/v1/images/generations');
    assert.equal(calls[0].body.response_format, 'b64_json');
    assert.equal(calls[0].body.negative_prompt, undefined);
    assert.equal(calls[0].body.image, undefined, 'DALL-E 3 must not send image refs');
    assert.equal(calls[0].body.size, '1792x1024');
    assert.equal(calls[0].body.quality, 'hd');
    assert.match(calls[0].body.prompt, /Avoid: text, watermark$/);

    // DALL-E 2 omits quality and uses 1024x1024
    calls.length = 0;
    setSettings({ model: 'dall-e-2', quality: 'hd', size: '512x512' });
    setAnswers([[200, { data: [{ b64_json: PNG_1X1 }] }]]);
    await context.generateImageOpenAI('sunset', '', {}, {});
    assert.equal(calls[0].body.response_format, 'b64_json');
    assert.equal(calls[0].body.quality, undefined);
    assert.equal(calls[0].body.size, '512x512');
});

test('generateImageCloseRouter handles openai/gpt-image-* and chatgpt-image-latest sizes and response_format refusal', async () => {
    const { context, calls, setSettings, setAnswers } = createOpenAIContext({
        endpoint: 'https://closerouter.dev',
        apiType: 'openai',
        model: 'chatgpt-image-latest',
        aspectRatio: '16:9',
        size: '1024x1024',
    });

    assert.equal(context.closeRouterModelId('chatgpt-image-latest'), 'openai/chatgpt-image-latest');
    assert.equal(context.closeRouterSizeFor('16:9', '1024x1024', 'openai/gpt-image-1.5'), '1536x1024');
    assert.equal(context.closeRouterSizeFor('2:3', '1024x1024', 'openai/gpt-image-1'), '1024x1536');
    assert.equal(context.closeRouterSizeFor('1:1', '1024x1024', 'openai/gpt-image-1'), '1024x1024');

    setAnswers([
        [400, { error: { message: 'Unknown parameter: response_format' } }],
        [200, { data: [{ url: 'https://cdn.closerouter.dev/gpt.png' }] }],
    ]);
    const res = await context.generateImageCloseRouter('neon alley', '', {}, { aspectRatio: '16:9' });
    assert.equal(res, 'https://cdn.closerouter.dev/gpt.png');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].body.model, 'openai/chatgpt-image-latest');
    assert.equal(calls[0].body.size, '1536x1024');
    assert.equal(calls[0].body.response_format, 'b64_json');
    assert.equal(calls[1].body.response_format, undefined);

    // Ensure b64_json also works directly
    calls.length = 0;
    setSettings({ model: 'openai/gpt-image-1-mini' });
    setAnswers([[200, { data: [{ b64_json: PNG_1X1 }] }]]);
    const res2 = await context.generateImageCloseRouter('forest', '', {}, { aspectRatio: '3:4' });
    assert.equal(res2, `data:image/png;base64,${PNG_1X1}`);
    assert.equal(calls[0].body.size, '1024x1536');
});

test('generateImageWithRetry routes GPT Image smartly on routers with automatic fallback between /images and /chat/completions', async () => {
    let settings;
    const routeLog = [];
    let openAIBehavior;
    let chatBehavior;
    let closeRouterBehavior;

    const retryContext = vm.createContext({
        getSettings: () => settings,
        validateSettings: () => {},
        usesRandomAspectRatio: () => false,
        pickRandomAspectRatio: () => '1:1',
        collectReferenceImages: async () => ({ imageRefs: [], textOnlyClothing: [], textDirectives: [], warnings: [] }),
        normalizeReferenceImages: async refData => refData,
        iigLog: () => {},
        toastr: { warning: () => {}, info: () => {} },
        AbortController,
        DOMException,
        setTimeout,
        clearTimeout,
        NAISTERA_ASPECT_RATIOS: ['1:1'],
        NOVELAI_ASPECT_RATIOS: ['2:3'],
        generateImageNaistera: async () => { routeLog.push('naistera'); return 'naistera'; },
        generateImageNovelAI: async () => { routeLog.push('novelai'); return 'novelai'; },
        generateImageGemini: async () => { routeLog.push('gemini'); return 'gemini'; },
        generateImageCloseRouter: async () => { routeLog.push('closerouter'); return closeRouterBehavior(); },
        generateImageOpenAI: async () => { routeLog.push('openai-images'); return openAIBehavior(); },
        generateImageOpenAIChat: async () => { routeLog.push('openai-chat'); return chatBehavior(); },
    });

    vm.runInContext([
        grab('isGptImageModel'),
        grab('isNonRetryableOpenAIRefusal'),
        grab('isEndpointFallbackError'),
        grab('isRouterEndpoint'),
        grab('isCloseRouterEndpoint'),
        grab('generateImageWithRetry', 'async function'),
    ].join('\n'), retryContext);

    const base = { apiKey: 'k', maxRetries: 0, retryDelay: 1, requestTimeout: 30 };

    // 1. Router (rout.my) + apiType='openai' + gpt-image-1 -> tries /images API FIRST (succeeds directly)
    routeLog.length = 0;
    settings = { ...base, apiType: 'openai', endpoint: 'https://api.rout.my', model: 'gpt-image-1' };
    openAIBehavior = async () => 'IMG_FROM_IMAGES';
    chatBehavior = async () => 'IMG_FROM_CHAT';
    assert.equal(await retryContext.generateImageWithRetry('cat', ''), 'IMG_FROM_IMAGES');
    assert.deepEqual(routeLog, ['openai-images']);

    // 2. Chat-only router (openrouter.ai) + apiType='openai' + openai/gpt-image-1 -> /images 404 -> falls back to /chat/completions
    routeLog.length = 0;
    settings = { ...base, apiType: 'openai', endpoint: 'https://openrouter.ai/api', model: 'openai/gpt-image-1' };
    openAIBehavior = async () => { throw new Error('API Error (404): Not Found'); };
    chatBehavior = async () => 'IMG_FROM_CHAT';
    assert.equal(await retryContext.generateImageWithRetry('cat', ''), 'IMG_FROM_CHAT');
    assert.deepEqual(routeLog, ['openai-images', 'openai-chat']);

    // 3. Router + apiType='openai-chat' + gpt-image-1 -> /chat/completions 400/404 -> falls back to /images API
    routeLog.length = 0;
    settings = { ...base, apiType: 'openai-chat', endpoint: 'https://api.rout.my', model: 'gpt-image-1.5' };
    chatBehavior = async () => { throw new Error('API Error (400): model only supports images endpoint'); };
    openAIBehavior = async () => 'IMG_FROM_IMAGES';
    assert.equal(await retryContext.generateImageWithRetry('cat', ''), 'IMG_FROM_IMAGES');
    assert.deepEqual(routeLog, ['openai-chat', 'openai-images']);

    // 4. Official api.openai.com + apiType='openai' + gpt-image-1 -> does NOT fall back to chat/completions
    routeLog.length = 0;
    settings = { ...base, apiType: 'openai', endpoint: 'https://api.openai.com', model: 'gpt-image-1' };
    openAIBehavior = async () => { throw new Error('API Error (400): invalid prompt'); };
    await assert.rejects(() => retryContext.generateImageWithRetry('cat', ''), /API Error \(400\)/);
    assert.deepEqual(routeLog, ['openai-images']);

    // 5. CloseRouter + openai + gpt-image-1 -> goes straight to generateImageCloseRouter
    routeLog.length = 0;
    settings = { ...base, apiType: 'openai', endpoint: 'https://api.closerouter.dev', model: 'gpt-image-1' };
    closeRouterBehavior = async () => 'IMG_FROM_CR';
    assert.equal(await retryContext.generateImageWithRetry('cat', ''), 'IMG_FROM_CR');
    assert.deepEqual(routeLog, ['closerouter']);

    // 6. Router + apiType='openai' + non-GPT Gemini model -> still uses chat/completions
    routeLog.length = 0;
    settings = { ...base, apiType: 'openai', endpoint: 'https://openrouter.ai/api', model: 'google/gemini-2.5-flash-image' };
    chatBehavior = async () => 'IMG_GEMINI_CHAT';
    assert.equal(await retryContext.generateImageWithRetry('cat', ''), 'IMG_GEMINI_CHAT');
    assert.deepEqual(routeLog, ['openai-chat']);

    // 7. Moderation error on router does NOT fall back
    routeLog.length = 0;
    settings = { ...base, apiType: 'openai', endpoint: 'https://openrouter.ai/api', model: 'openai/gpt-image-1' };
    openAIBehavior = async () => { throw new Error('API Error (400): content_policy violation'); };
    await assert.rejects(() => retryContext.generateImageWithRetry('cat', ''), /content_policy/);
    assert.deepEqual(routeLog, ['openai-images']);
});

test('providerSupportsImageRefs accurately reports reference / edit support per provider and model', () => {
    const { context } = createOpenAIContext();
    const check = s => context.providerSupportsImageRefs(s);

    // Supported
    assert.equal(check({ apiType: 'gemini', endpoint: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash-image' }), true);
    assert.equal(check({ apiType: 'openai-chat', endpoint: 'https://openrouter.ai/api', model: 'openai/gpt-image-1' }), true);
    assert.equal(check({ apiType: 'openai', endpoint: 'https://api.closerouter.dev', model: 'openai/gpt-image-1' }), true);
    assert.equal(check({ apiType: 'closerouter', endpoint: 'https://api.closerouter.dev', model: 'google/gemini-3-pro-image' }), true);
    assert.equal(check({ apiType: 'naistera', naisteraModel: 'nano-banana-2' }), true);
    assert.equal(check({ apiType: 'openai', endpoint: 'https://api.openai.com', model: 'gpt-image-1' }), true);
    assert.equal(check({ apiType: 'openai', endpoint: 'https://api.openai.com', model: 'gpt-image-1.5' }), true);
    assert.equal(check({ apiType: 'openai', endpoint: 'https://api.openai.com', model: 'gpt-image-1-mini' }), true);
    assert.equal(check({ apiType: 'openai', endpoint: 'https://api.openai.com', model: 'chatgpt-image-latest' }), true);

    // Not supported
    assert.equal(check({ apiType: 'novelai', novelaiModel: 'nai-diffusion-5-full' }), false);
    assert.equal(check({ apiType: 'novelai-direct', novelaiModel: 'nai-diffusion-5-full' }), false);
    assert.equal(check({ apiType: 'openai', endpoint: 'https://api.openai.com', model: 'dall-e-3' }), false);
    assert.equal(check({ apiType: 'openai', endpoint: 'https://api.openai.com', model: 'dall-e-2' }), false);
    assert.equal(check({ apiType: 'naistera', naisteraModel: 'novelai-v5' }), false);
    assert.equal(check({ apiType: 'naistera', naisteraModel: 'no-ref-model' }), false);
    assert.equal(check({ apiType: 'openai', endpoint: 'https://api.closerouter.dev', model: 'dall-e-3' }), false);

    // Dynamic session text-only sets
    context.closeRouterTextOnlyModels.add('black-forest-labs/flux-2-pro');
    assert.equal(check({ apiType: 'openai', endpoint: 'https://api.closerouter.dev', model: 'black-forest-labs/flux-2-pro' }), false);
    context.naisteraNoRefModels.add('nano-banana-2');
    assert.equal(check({ apiType: 'naistera', naisteraModel: 'nano-banana-2' }), false);
});

test('generateImageNovelAI supports backward-compatible options.seed, options.steps, options.scale, options.width and options.height', async () => {
    const start = source.indexOf('async function extractNovelAIPng(');
    const end = source.indexOf('async function generateImageOpenAI(', start);
    const requests = [];
    const config = {
        apiType: 'novelai',
        novelaiModel: 'nai-diffusion-5-full',
        novelaiSize: 'normal',
        novelaiAspectRatio: '2:3',
        novelaiWidth: 832,
        novelaiHeight: 1216,
        novelaiSteps: 28,
        novelaiScale: 5,
        novelaiCfgRescale: 0,
        novelaiSampler: 'k_dpmpp_2m',
        novelaiScheduler: 'karras',
        novelaiNegativePrompt: '',
        novelaiSeed: -1,
        novelaiSm: false,
        novelaiSmDyn: false,
        novelaiDecrisper: false,
        novelaiVarietyBoost: false,
    };
    const ctx = vm.createContext({
        getSettings: () => config,
        iigLog: () => {},
        normalizeApiKey: key => String(key || '').trim(),
        Uint8Array, DataView, TextDecoder, Response, Blob, DecompressionStream, btoa,
        SillyTavern: { getContext: () => ({ getRequestHeaders: () => ({ 'Content-Type': 'application/json' }) }) },
        fetch: async (url, init) => { requests.push(JSON.parse(init.body)); return { ok: true, text: async () => PNG_1X1 }; },
        namesAppearInPrompt: () => false,
        nameLeadsTagIndex: () => -1,
    });
    vm.runInContext(source.slice(source.indexOf('const NOVELAI_MODELS = ['), source.indexOf('const VIDEO_MODEL_KEYWORDS')), ctx);
    vm.runInContext(source.slice(source.indexOf('function otherDescFormat('), source.indexOf('/** Format for describing the bot')), ctx);
    vm.runInContext(source.slice(start, end), ctx);

    await ctx.generateImageNovelAI('castle', '', {}, { seed: 0, steps: 22, scale: 6.5, width: 1024, height: 1024 });
    assert.equal(requests[0].seed, 0);
    assert.equal(requests[0].steps, 22);
    assert.equal(requests[0].scale, 6.5);
    assert.equal(requests[0].width, 1024);
    assert.equal(requests[0].height, 1024);

    // Medium model still locks steps to 14
    config.novelaiModel = 'nai-diffusion-5-full-medium';
    await ctx.generateImageNovelAI('castle', '', {}, { steps: 40, seed: 12345 });
    assert.equal(requests[1].steps, 14);
    assert.equal(requests[1].seed, 12345);
});
