const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

function setup(initialSettings = {}) {
    const extensionSettings = { inline_image_gen: initialSettings };
    const context = vm.createContext({
        MODULE_NAME: 'inline_image_gen',
        structuredClone,
        SillyTavern: {
            getContext: () => ({
                extensionSettings,
                saveSettingsDebounced() {},
            }),
        },
        syncActivePresetFromSettings: () => {},
        document: undefined,
    });
    const defaultsStart = source.indexOf('const defaultSettings');
    const wardrobeStart = source.indexOf('// WARDROBE SYSTEM', defaultsStart);
    const presetsStart = source.indexOf('const PRESET_FIELDS = [');
    const presetsEnd = source.indexOf('function updatePresetFromCurrent(', presetsStart);
    assert.ok(defaultsStart >= 0 && wardrobeStart > defaultsStart);
    assert.ok(presetsStart >= 0 && presetsEnd > presetsStart);
    vm.runInContext(source.slice(defaultsStart, wardrobeStart), context);
    vm.runInContext(source.slice(presetsStart, presetsEnd), context);
    return { context, settings: context.getSettings() };
}

test('style items support optional negativePrompt and presetId without breaking legacy styles', () => {
    const { context, settings } = setup({
        styleGalleryItems: [{ id: 'legacy', name: 'Legacy', prompt: 'oil painting' }],
    });
    assert.equal(settings.styleGalleryItems[0].negativePrompt, '');
    assert.equal(settings.styleGalleryItems[0].presetId, '');

    const plain = context.addStyleGalleryItem('Clean', 'watercolor', null);
    assert.equal(plain.negativePrompt, '');
    assert.equal(plain.presetId, '');

    const linked = context.addStyleGalleryItem('Anime', 'anime cel', null, {
        negativePrompt: '  3d, realistic  ',
        presetId: 'preset_1',
    });
    assert.equal(linked.negativePrompt, '3d, realistic');
    assert.equal(linked.presetId, 'preset_1');

    context.updateStyleGalleryItem(linked.id, { negativePrompt: '', presetId: 'preset_2' });
    assert.equal(linked.negativePrompt, '');
    assert.equal(linked.presetId, 'preset_2');
});

test('optional style negative applies when style is active, does nothing when empty, and merges with global negative without duplicates', () => {
    const { context, settings } = setup({
        negativeGalleryItems: [{ id: 'neg_global', name: 'Global', prompt: 'blurry, low quality' }],
        activeNegativeId: '',
    });
    const noNeg = context.addStyleGalleryItem('NoNeg', 'gouache', null, { negativePrompt: '' });
    const withNeg = context.addStyleGalleryItem('WithNeg', 'anime', null, { negativePrompt: '3d, photorealistic' });
    const dupNeg = context.addStyleGalleryItem('DupNeg', 'sketch', null, { negativePrompt: 'blurry, low quality' });

    // Style without negative -> no negative applied at all
    context.toggleActiveStyle(noNeg.id);
    assert.equal(context.getActiveNegativePrompt(), '');
    assert.equal(context.getEffectiveNegativePrompt(''), '');

    // Style with negative -> applies automatically when toggled on, stops when toggled off
    context.toggleActiveStyle(withNeg.id);
    assert.equal(context.getActiveNegativePrompt(), '3d, photorealistic');

    context.toggleActiveStyle(withNeg.id);
    assert.equal(context.getActiveNegativePrompt(), '');

    // Combines active style negative + global negative without duplicating exact matches
    context.toggleActiveStyle(withNeg.id);
    context.toggleActiveStyle(dupNeg.id);
    settings.activeNegativeId = 'neg_global';
    assert.equal(context.getActiveNegativePrompt(), '3d, photorealistic, blurry, low quality');
});

test('enabling a style with a linked connection profile loads its preset; disabling style keeps current preset; deleting preset unlinks styles', () => {
    const { context, settings } = setup({
        apiType: 'openai',
        model: 'old-model',
        apiPresets: [
            { id: 'p_nai', name: 'NovelAI', apiType: 'novelai', novelaiModel: 'nai-diffusion-5-full-medium', novelaiScale: 6 },
        ],
    });
    const styleWithPreset = context.addStyleGalleryItem('NAI Style', 'anime', null, {
        negativePrompt: 'lowres',
        presetId: 'p_nai',
    });
    const styleWithoutPreset = context.addStyleGalleryItem('Plain', 'pastel', null);

    // Enabling style without preset leaves current API untouched
    const plainRes = context.toggleActiveStyle(styleWithoutPreset.id);
    assert.equal(plainRes.active, true);
    assert.equal(plainRes.appliedPreset, null);
    assert.equal(settings.apiType, 'openai');

    // Enabling style with preset automatically switches connection profile
    const linkedRes = context.toggleActiveStyle(styleWithPreset.id);
    assert.equal(linkedRes.active, true);
    assert.equal(linkedRes.appliedPreset?.id, 'p_nai');
    assert.equal(settings.activePresetId, 'p_nai');
    assert.equal(settings.apiType, 'novelai');
    assert.equal(settings.novelaiModel, 'nai-diffusion-5-full-medium');
    assert.equal(settings.novelaiScale, 6);

    // Turning the style off removes its negative, without wiping connection profile
    const offRes = context.toggleActiveStyle(styleWithPreset.id);
    assert.equal(offRes.active, false);
    assert.equal(offRes.appliedPreset, null);
    assert.equal(settings.apiType, 'novelai');
    assert.equal(context.getActiveNegativePrompt(), '');

    // Deleting a connection profile clears presetId on linked styles
    context.deletePreset('p_nai');
    assert.equal(styleWithPreset.presetId, '');
    assert.equal(settings.activePresetId, null);
});

test('NovelAI generation picks up active style negative when set and skips when style negative is empty', async () => {
    const requests = [];
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9pZHjTQAAAAASUVORK5CYII=';
    const settings = {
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
        styleGalleryItems: [
            { id: 's_empty', name: 'EmptyNeg', prompt: 'watercolor', negativePrompt: '' },
            { id: 's_with', name: 'WithNeg', prompt: 'anime', negativePrompt: 'bad hands, ugly' },
        ],
        activeStyleIds: ['s_empty'],
        negativeGalleryItems: [],
        activeNegativeId: '',
    };
    const context = vm.createContext({
        getSettings: () => settings,
        iigLog: () => {},
        normalizeApiKey: key => String(key || '').trim(),
        Uint8Array, DataView, TextDecoder, Response, Blob, DecompressionStream, btoa,
        SillyTavern: { getContext: () => ({ getRequestHeaders: () => ({ 'Content-Type': 'application/json' }) }) },
        fetch: async (url, init) => { requests.push({ url, init }); return { ok: true, text: async () => png }; },
        namesAppearInPrompt: () => false,
        nameLeadsTagIndex: () => -1,
    });
    vm.runInContext(source.slice(source.indexOf('const NOVELAI_MODELS = ['), source.indexOf('const VIDEO_MODEL_KEYWORDS')), context);
    vm.runInContext(source.slice(source.indexOf('function otherDescFormat('), source.indexOf('/** Format for describing the bot')), context);
    vm.runInContext(source.slice(source.indexOf('function getActiveStyleNegativePrompts('), source.indexOf('function getEffectiveNegativePrompt(')), context);
    vm.runInContext(source.slice(source.indexOf('async function extractNovelAIPng('), source.indexOf('async function generateImageOpenAI(')), context);

    await context.generateImageNovelAI('forest', 'watercolor', {}, { negativePrompt: null });
    assert.equal(JSON.parse(requests[0].init.body).negative_prompt, '');

    settings.activeStyleIds = ['s_with'];
    await context.generateImageNovelAI('forest', 'anime', {}, { negativePrompt: null });
    assert.equal(JSON.parse(requests[1].init.body).negative_prompt, 'bad hands, ugly');
});
