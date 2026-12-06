const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const zlib = require('node:zlib');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');
const start = source.indexOf('async function extractNovelAIPng(');
const end = source.indexOf('async function generateImageOpenAI(', start);
assert.ok(start >= 0 && end > start, 'NovelAI provider must exist');

function setup(response, settings = {}) {
    const requests = [];
    const config = {
        novelaiModel: 'nai-diffusion-5-full', novelaiWidth: 832, novelaiHeight: 1216,
        novelaiSteps: 28, novelaiScale: 5, novelaiSampler: 'k_dpmpp_2m',
        novelaiScheduler: 'karras', novelaiNegativePrompt: 'blurry', novelaiSeed: -1,
        novelaiSm: false, novelaiSmDyn: false, novelaiDecrisper: false,
        novelaiVarietyBoost: false, apiKey: 'not-sent-to-novelai', ...settings,
    };
    const context = vm.createContext({
        getSettings: () => config,
        iigLog: () => {},
        normalizeApiKey: key => String(key || '').trim().replace(/^Bearer\s+/i, ''),
        Uint8Array, DataView, TextDecoder, Response, Blob, DecompressionStream, btoa,
        SillyTavern: { getContext: () => ({ getRequestHeaders: () => ({ 'Content-Type': 'application/json', 'X-CSRF-Token': 'test' }) }) },
        fetch: async (url, init) => { requests.push({ url, init }); return response; },
        namesAppearInPrompt: (names, text) => names.some(name => String(text).toLowerCase().includes(String(name).toLowerCase())),
        nameLeadsTagIndex: (names, text) => String(text).split(',').findIndex(tag => names.some(name => tag.trim().toLowerCase().startsWith(String(name).toLowerCase()))),
    });
    vm.runInContext(source.slice(source.indexOf('const NOVELAI_MODELS = ['), source.indexOf('const VIDEO_MODEL_KEYWORDS')), context);
    vm.runInContext(source.slice(source.indexOf('function otherDescFormat('), source.indexOf('/** Format for describing the bot')), context);
    vm.runInContext(source.slice(start, end), context);
    return { generate: context.generateImageNovelAI, requests, samplers: vm.runInContext('NOVELAI_SAMPLERS', context) };
}

test('sends text only via SillyTavern and converts its base64 PNG response', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9pZHjTQAAAAASUVORK5CYII=';
    const { generate, requests } = setup({ ok: true, text: async () => png });
    const result = await generate('forest', 'anime', {
        textDirectives: ['[CHARACTER APPEARANCE]: red hair'],
        imageRefs: [{ data: 'SECRET_IMAGE_DATA', description: 'red hair', name: 'Hero', type: 'face' }],
        textOnlyClothing: [{ charName: 'Hero', description: 'blue coat' }],
    }, { negativePrompt: 'low quality', aspectRatio: '1:1' });
    assert.equal(result, `data:image/png;base64,${png}`);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/api/novelai/generate-image');
    assert.equal(requests[0].init.headers['X-CSRF-Token'], 'test');
    const body = JSON.parse(requests[0].init.body);
    assert.equal(body.model, 'nai-diffusion-5-full');
    assert.equal(body.negative_prompt, 'low quality');
    assert.equal(body.width, body.height);
    assert.match(body.prompt, /anime.*red hair.*blue coat.*forest/);
    assert.doesNotMatch(requests[0].init.body, /SECRET_IMAGE_DATA|not-sent-to-novelai|reference_image_multiple/);
    assert.equal(body.seed, -1);
});

test('missing token gives actionable error', async () => {
    const { generate } = setup({ ok: false, status: 400 });
    await assert.rejects(generate('cat', '', {}), /Access Token.*SillyTavern/);
});

test('rejects invalid image response instead of uploading it', async () => {
    const { generate } = setup({ ok: true, text: async () => '<html>not an image</html>' });
    await assert.rejects(generate('cat', '', {}), /некорректное изображение/);
});

test('uses default negative prompt and ignores malformed aspect ratio', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9pZHjTQAAAAASUVORK5CYII=';
    const { generate, requests } = setup({ ok: true, text: async () => png });
    await generate('cat', '', {}, { aspectRatio: '100:1', negativePrompt: null });
    const body = JSON.parse(requests[0].init.body);
    assert.equal(body.width, 832);
    assert.equal(body.height, 1216);
    assert.equal(body.negative_prompt, 'blurry');
});

test('reports an outdated SillyTavern server', async () => {
    const { generate } = setup({ ok: false, status: 404 });
    await assert.rejects(generate('cat', '', {}), /Обновите SillyTavern/);
});

function zipPng(png, deflate = true) {
    const file = Buffer.from('image_0.png');
    const compressed = deflate ? zlib.deflateRawSync(png) : png;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(deflate ? 8 : 0, 8);
    local.writeUInt32LE(compressed.length, 18); local.writeUInt32LE(png.length, 22); local.writeUInt16LE(file.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(deflate ? 8 : 0, 10);
    central.writeUInt32LE(compressed.length, 20); central.writeUInt32LE(png.length, 24); central.writeUInt16LE(file.length, 28);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
    end.writeUInt32LE(central.length + file.length, 12);
    end.writeUInt32LE(local.length + file.length + compressed.length, 16);
    const zip = Buffer.concat([local, file, compressed, central, file, end]);
    return zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength);
}

test('direct NovelAI sends own token only to image.novelai.net and extracts stored and deflated PNG', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9pZHjTQAAAAASUVORK5CYII=', 'base64');
    for (const deflate of [false, true]) {
        const { generate, requests } = setup({ ok: true, arrayBuffer: async () => zipPng(png, deflate) }, { apiType: 'novelai-direct', novelaiApiKey: 'own-token' });
        assert.equal(await generate('cat', '', {}), `data:image/png;base64,${png.toString('base64')}`);
        assert.equal(requests[0].url, 'https://image.novelai.net/ai/generate-image');
        assert.equal(requests[0].init.headers.Authorization, 'Bearer own-token');
        assert.doesNotMatch(requests[0].init.body, /own-token|not-sent-to-novelai/);
        const body = JSON.parse(requests[0].init.body);
        assert.equal(body.parameters.params_version, 4);
        assert.equal(body.parameters.v4_prompt.caption.base_caption, 'cat');
    }
});

test('direct NovelAI exposes upstream error without leaking the token and rejects invalid ZIP', async () => {
    const settings = { apiType: 'novelai-direct', novelaiApiKey: 'private-key' };
    const failed = setup({ ok: false, status: 400, text: async () => 'Bad Request private-key' }, settings);
    await assert.rejects(failed.generate('cat', '', {}), /Bad Request \[redacted\]/);
    const missingImage = setup({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }, settings);
    await assert.rejects(missingImage.generate('cat', '', {}), /ZIP/);
});

test('collector forwards library and wardrobe descriptions, not images, to official NovelAI', async () => {
    const collectorStart = source.indexOf('async function collectReferenceImages(');
    const collectorEnd = source.indexOf('// IMAGE GENERATION: OpenAI', collectorStart);
    assert.ok(collectorStart >= 0 && collectorEnd > collectorStart);
    // «Всегда отправлять» is ignored for NovelAI: only people named in the prompt are included.
    const settings = { apiType: 'novelai', npcReferences: [], autoDetectNames: true, sendCharAvatar: true, sendUserAvatar: true };
    const context = vm.createContext({
        getSettings: () => settings,
        SillyTavern: { getContext: () => ({ characters: [{ name: 'Hero' }], characterId: 0, name1: 'User' }) },
        getExtensionPersona: () => ({ name: 'User', description: '' }),
        getExtensionCharacter: () => null,
        collectCharacterProfileReferences: async (kind) => ({
            descriptions: [`${kind} library description`],
            appearance: `${kind} appearance tags`,
            refs: [{ data: 'LIBRARY_IMAGE', type: 'face' }],
            names: [],
            hasPrimary: true,
        }),
        namesAppearInPrompt: (names, prompt) => names.some(name => name && String(prompt).toLowerCase().includes(String(name).toLowerCase())),
        getNpcAliases: () => [], splitNameList: value => (Array.isArray(value) ? value : [value]).filter(Boolean),
        collectRpgCharacterReferences: async () => ({ descriptions: [], refs: [] }),
        getActiveWardrobeItem: (kind) => kind === 'char'
            ? { imageData: 'WARDROBE_IMAGE', description: 'green jacket', name: 'Jacket' }
            : null,
        getActiveHairstyleItem: () => null,
        detectMimeType: () => 'image/png', ensureWardrobeImagesLoaded: async () => {}, 
        iigLog: () => {},
        MAX_IMAGE_REFS: 4,
    });
    vm.runInContext(source.slice(source.indexOf('function otherDescFormat('), source.indexOf('/** Format for describing the bot')), context);
    vm.runInContext(source.slice(collectorStart, collectorEnd), context);
    const result = await context.collectReferenceImages('Hero in a forest');
    assert.equal(result.imageRefs.length, 0);
    assert.equal(result.textOnlyClothing.length, 1);
    assert.equal(result.textOnlyClothing[0].description, 'green jacket');
    // Appearance travels per person (for separate character prompts), not as a generic directive.
    assert.deepEqual(Array.from(result.people, p => `${p.name}: ${p.appearance}`), ['Hero: char appearance tags']);
    assert.doesNotMatch(result.textDirectives.join(' '), /library description/);
    settings.apiType = 'novelai-direct';
    const custom = await context.collectReferenceImages('Hero in a forest');
    assert.equal(custom.imageRefs.length, 0);
    assert.deepEqual(Array.from(custom.people, p => p.name), ['Hero']);
});
test('"|" prompts become separate NovelAI character prompts with each person\'s own tags', async () => {
    const { generate, requests } = setup({ ok: false, status: 500, text: async () => '' }, { apiType: 'novelai-direct', novelaiApiKey: 'tok' });
    await assert.rejects(generate.call(null, '2girls, cafe | Marta, laughing | Eveline, reading', 'gouache', {
        people: [
            { name: 'Eveline', names: ['Eveline'], appearance: 'pink hair, freckles' },
            { name: 'Marta', names: ['Marta'], appearance: 'black bob' },
        ],
        textOnlyClothing: [{ charName: 'Eveline', description: 'lace gloves' }],
        textDirectives: [],
    }));
    const body = JSON.parse(requests[0].init.body);
    const chars = body.parameters.v4_prompt.caption.char_captions.map(c => c.char_caption);
    assert.deepEqual(chars, ['Marta, laughing, black bob', 'Eveline, reading, pink hair, freckles, lace gloves']);
    assert.equal(body.parameters.characterPrompts.length, 2);
    assert.equal(body.parameters.v4_negative_prompt.caption.char_captions.length, 2);
    assert.equal(body.input, 'gouache, 2girls, cafe');
    assert.doesNotMatch(body.input, /pink hair|black bob|\|/);
});

test('SillyTavern route has no character prompts: tags follow their own segment in one string', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9pZHjTQAAAAASUVORK5CYII=';
    const { generate, requests } = setup({ ok: true, text: async () => png });
    await generate('2girls | Marta | Eveline', '', {
        people: [{ name: 'Eveline', names: ['Eveline'], appearance: 'pink hair' }, { name: 'Marta', names: ['Marta'], appearance: 'black bob' }],
    });
    const body = JSON.parse(requests[0].init.body);
    assert.equal(body.prompt, '2girls, Marta, black bob, Eveline, pink hair');
});

test('without "|" every person in the scene still gets an own character prompt with outfit and hairstyle', async () => {
    const { generate, requests } = setup({ ok: false, status: 500, text: async () => '' }, { apiType: 'novelai-direct', novelaiApiKey: 'tok' });
    await assert.rejects(generate.call(null, '2girls, Eveline and Marta in a sewing room', '', {
        people: [
            { name: 'Eveline', names: ['Eveline'], appearance: 'pink hair' },
            { name: 'Marta', names: ['Marta'], appearance: 'red hair, freckles' },
        ],
        textOnlyClothing: [{ charName: 'Eveline', description: 'grey dress, lace gloves' }],
        personTags: [{ charName: 'Marta', description: 'braided bun' }, { charName: 'Marta', description: 'brown work dress, white apron' }],
        textDirectives: [],
    }));
    const body = JSON.parse(requests[0].init.body);
    const chars = body.parameters.v4_prompt.caption.char_captions.map(c => c.char_caption);
    assert.deepEqual(chars, ['Eveline, pink hair, grey dress, lace gloves', 'Marta, red hair, freckles, braided bun, brown work dress, white apron']);
    assert.equal(body.input, '2girls, Eveline and Marta in a sewing room');
});

test('a hairstyle or NPC outfit goes into its owner\'s "|" part, not the scene', async () => {
    const { generate, requests } = setup({ ok: false, status: 500, text: async () => '' }, { apiType: 'novelai-direct', novelaiApiKey: 'tok' });
    await assert.rejects(generate.call(null, 'workroom | Marta, smiling | Eveline, frozen', '', {
        people: [{ name: 'Eveline', names: ['Eveline'], appearance: '' }, { name: 'Marta', names: ['Marta'], appearance: '' }],
        personTags: [{ charName: 'Eveline', description: 'messy bob' }, { charName: 'Marta', description: 'apron' }],
        textDirectives: [],
    }));
    const body = JSON.parse(requests[0].init.body);
    const chars = body.parameters.v4_prompt.caption.char_captions.map(c => c.char_caption);
    assert.deepEqual(chars, ['Marta, smiling, apron', 'Eveline, frozen, messy bob']);
    assert.equal(body.input, 'workroom');
});

test('speech texts from character parts move to one "Text:" at the very end, and the negative stops banning text', async () => {
    const { generate, requests } = setup({ ok: false, status: 500, text: async () => '' }, {
        apiType: 'novelai-direct', novelaiApiKey: 'tok',
        novelaiNegativePrompt: 'low quality, signature, watermark, text, letters, blurry',
    });
    const prompt = 'comic page, workroom, speech bubble | Marta, smiling, text: «Боже мой, мисс Новак!» | Eveline, blushing, text: Пустяки, Марта, всё в порядке';
    await assert.rejects(generate.call(null, prompt, 'style tags', { people: [], textDirectives: [] }));
    const body = JSON.parse(requests[0].init.body);
    assert.equal(body.input, 'style tags, comic page, workroom, speech bubble, text, Text: Боже мой, мисс Новак!\n\nПустяки, Марта, всё в порядке');
    assert.deepEqual(body.parameters.v4_prompt.caption.char_captions.map(c => c.char_caption), ['Marta, smiling', 'Eveline, blushing']);
    assert.equal(body.parameters.negative_prompt, 'low quality, signature, watermark, blurry');
});

test('English text gets the "english text" tag; prompts without text keep the negative as is', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9pZHjTQAAAAASUVORK5CYII=';
    const first = setup({ ok: true, text: async () => png }, { novelaiNegativePrompt: 'text, blurry' });
    await first.generate('1girl, sign, text: OPEN', '', {});
    const withText = JSON.parse(first.requests[0].init.body);
    assert.equal(withText.prompt, '1girl, sign, text, english text, Text: OPEN');
    assert.equal(withText.negative_prompt, 'blurry');
    const second = setup({ ok: true, text: async () => png }, { novelaiNegativePrompt: 'text, blurry' });
    await second.generate('1girl, context: none', '', {});
    const plain = JSON.parse(second.requests[0].init.body);
    assert.equal(plain.prompt, '1girl, context: none');
    assert.equal(plain.negative_prompt, 'text, blurry');
});

test('a character already dressed by the prompt does not get the wardrobe text again; appearance still goes in', async () => {
    const { generate, requests } = setup({ ok: false, status: 500, text: async () => '' }, { apiType: 'novelai-direct', novelaiApiKey: 'tok' });
    await assert.rejects(generate.call(null, 'comic page | girl, Marta, red hair, apron | girl, Eveline, cream blouse, long black skirt, frightened', '', {
        people: [{ name: 'Eveline', names: ['Eveline'], appearance: 'pink hair, blue eyes' }],
        textOnlyClothing: [{ charName: 'Eveline', description: 'This elegant ensemble features a cream silken blouse and a floor-length black skirt.' }],
        personTags: [{ charName: 'Eveline', description: 'twin braids', kind: 'hairstyle' }],
        textDirectives: [],
    }));
    const body = JSON.parse(requests[0].init.body);
    const chars = body.parameters.v4_prompt.caption.char_captions.map(c => c.char_caption);
    assert.deepEqual(chars, ['girl, Marta, red hair, apron', 'girl, Eveline, cream blouse, long black skirt, frightened, pink hair, blue eyes, twin braids']);
    assert.doesNotMatch(body.input, /ensemble/);
});

test('panel and side words become character positions; body parts and gaze do not', async () => {
    const { generate, requests } = setup({ ok: false, status: 500, text: async () => '' }, { apiType: 'novelai-direct', novelaiApiKey: 'tok' });
    await assert.rejects(generate.call(null, 'comic page | girl, top left focus frame, Marta, raising right hand | girl, main frame, top left focus frame, Eveline | boy, on the right, Novak | girl, looking to the left, holding cup in left hand, Ivy', '', { people: [], textDirectives: [] }));
    const body = JSON.parse(requests[0].init.body);
    assert.equal(body.parameters.use_coords, true);
    assert.equal(body.parameters.v4_prompt.use_coords, true);
    const centers = body.parameters.v4_prompt.caption.char_captions.map(c => `${c.centers[0].x},${c.centers[0].y}`);
    assert.deepEqual(centers, ['0.3,0.3', '0.5,0.5', '0.7,0.5', '0.5,0.5']);
    assert.deepEqual(body.parameters.characterPrompts.map(c => `${c.center.x},${c.center.y}`), centers);
});

test('without position words the coordinates stay off', async () => {
    const { generate, requests } = setup({ ok: false, status: 500, text: async () => '' }, { apiType: 'novelai-direct', novelaiApiKey: 'tok' });
    await assert.rejects(generate.call(null, 'cafe | girl, Marta | girl, Eveline', '', { people: [], textDirectives: [] }));
    const body = JSON.parse(requests[0].init.body);
    assert.equal(body.parameters.use_coords, false);
});

test('a part that only looks at someone does not get their appearance', async () => {
    const { generate, requests } = setup({ ok: false, status: 500, text: async () => '' }, { apiType: 'novelai-direct', novelaiApiKey: 'tok' });
    await assert.rejects(generate.call(null, 'comic page | girl, top left focus frame, Marta, red hair, looking at Eveline | girl, main frame, Eveline, frightened', '', {
        people: [{ name: 'Eveline', names: ['Eveline'], appearance: 'pink hair' }],
        textDirectives: [],
    }));
    const body = JSON.parse(requests[0].init.body);
    const chars = body.parameters.v4_prompt.caption.char_captions.map(c => c.char_caption);
    assert.deepEqual(chars, ['girl, top left focus frame, Marta, red hair, looking at Eveline', 'girl, main frame, Eveline, frightened, pink hair']);
});

test('NovelAI V5 Full Medium locks steps=14, sampler=k_euler_ancestral, cfg_rescale=0, params_version=4', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9pZHjTQAAAAASUVORK5CYII=', 'base64');
    const { generate, requests } = setup({ ok: true, arrayBuffer: async () => zipPng(png) }, {
        apiType: 'novelai-direct',
        novelaiApiKey: 'tok',
        novelaiModel: 'nai-diffusion-5-full-medium',
        novelaiSteps: 28,
        novelaiSampler: 'k_dpmpp_2m_sde',
        novelaiCfgRescale: 0.45,
    });
    await generate('cat', '', {});
    const body = JSON.parse(requests[0].init.body);
    assert.equal(body.model, 'nai-diffusion-5-full-medium');
    assert.equal(body.parameters.params_version, 4);
    assert.equal(body.parameters.steps, 14);
    assert.equal(body.parameters.sampler, 'k_euler_ancestral');
    assert.equal(body.parameters.cfg_rescale, 0);
});

test('DPM++ 2M SDE and cfg_rescale are supported and sent for non-medium models', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9pZHjTQAAAAASUVORK5CYII=', 'base64');
    const { generate, requests, samplers } = setup({ ok: true, arrayBuffer: async () => zipPng(png) }, {
        apiType: 'novelai-direct',
        novelaiApiKey: 'tok',
        novelaiModel: 'nai-diffusion-5-full',
        novelaiSampler: 'k_dpmpp_2m_sde',
        novelaiCfgRescale: 0.35,
    });
    assert.ok(samplers.some(([id]) => id === 'k_dpmpp_2m_sde'));
    await generate('cat', '', {});
    const body = JSON.parse(requests[0].init.body);
    assert.equal(body.parameters.sampler, 'k_dpmpp_2m_sde');
    assert.equal(body.parameters.cfg_rescale, 0.35);
});

test('Size tier + Aspect ratio resolve exact NovelAI preset resolutions and custom overrides', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9pZHjTQAAAAASUVORK5CYII=';
    const cases = [
        [{ novelaiSize: 'normal', novelaiAspectRatio: '2:3' }, 832, 1216],
        [{ novelaiSize: 'normal', novelaiAspectRatio: '1:1' }, 1024, 1024],
        [{ novelaiSize: 'normal', novelaiAspectRatio: '9:16' }, 768, 1344],
        [{ novelaiSize: 'wallpaper', novelaiAspectRatio: '16:9' }, 1920, 1088],
        [{ novelaiSize: 'small', novelaiAspectRatio: '3:4' }, 576, 768],
        [{ novelaiSize: 'custom', novelaiWidth: 704, novelaiHeight: 1152, novelaiAspectRatio: '1:1' }, 704, 1152],
    ];
    for (const [cfg, w, h] of cases) {
        const { generate, requests } = setup({ ok: true, text: async () => png }, cfg);
        await generate('cat', '', {});
        const body = JSON.parse(requests[0].init.body);
        assert.equal(body.width, w);
        assert.equal(body.height, h);
    }
});

test('Variety Boost in direct mode sets skip_cfg_above_sigma (58 for V4.5/V5, 19 for V3/V4) and disables SMEA on V4+', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9pZHjTQAAAAASUVORK5CYII=', 'base64');
    const v5 = setup({ ok: true, arrayBuffer: async () => zipPng(png) }, {
        apiType: 'novelai-direct', novelaiApiKey: 'tok', novelaiModel: 'nai-diffusion-5-full',
        novelaiSize: 'normal', novelaiAspectRatio: '2:3',
        novelaiVarietyBoost: true, novelaiSm: true, novelaiSmDyn: true,
    });
    await v5.generate('cat', '', {});
    const v5Body = JSON.parse(v5.requests[0].init.body);
    assert.equal(Math.round(v5Body.parameters.skip_cfg_above_sigma), 58);
    assert.equal(v5Body.parameters.sm, false);
    assert.equal(v5Body.parameters.sm_dyn, false);

    const v3 = setup({ ok: true, arrayBuffer: async () => zipPng(png) }, {
        apiType: 'novelai-direct', novelaiApiKey: 'tok', novelaiModel: 'nai-diffusion-3',
        novelaiSize: 'normal', novelaiAspectRatio: '2:3',
        novelaiVarietyBoost: true, novelaiSm: true, novelaiSmDyn: true,
    });
    await v3.generate('cat', '', {});
    const v3Body = JSON.parse(v3.requests[0].init.body);
    assert.equal(Math.round(v3Body.parameters.skip_cfg_above_sigma), 19);
    assert.equal(v3Body.parameters.sm, true);
    assert.equal(v3Body.parameters.sm_dyn, true);
});

test('NovelAI direct preserves weighted style tags verbatim without emitting double commas from trailing-comma styles', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9pZHjTQAAAAASUVORK5CYII=', 'base64');
    const med = setup({ ok: true, arrayBuffer: async () => zipPng(png) }, {
        apiType: 'novelai-direct', novelaiApiKey: 'tok', novelaiModel: 'nai-diffusion-5-full-medium',
    });
    const rawStyle = '0.9::artist:smewed::, 0.8::artist:baichuan baichuan::, clear facial features,';
    await med.generate('forest, night', rawStyle, {});
    const body = JSON.parse(med.requests[0].init.body);
    assert.equal(body.input, '0.9::artist:smewed::, 0.8::artist:baichuan baichuan::, clear facial features, forest, night');
    assert.doesNotMatch(body.input, /,,/);
});
