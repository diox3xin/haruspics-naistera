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
    const end = source.slice(start).search(/\r?\n\}\);\r?\n|\r?\n\]\);\r?\n|;\r?\n/);
    const tail = source.slice(start + end);
    const closeLen = tail.startsWith('\r\n});') ? 5 : tail.startsWith('\n});') ? 4 : tail.startsWith('\r\n]);') ? 5 : tail.startsWith('\n]);') ? 4 : tail.indexOf(';') + 1;
    return source.slice(start, start + end + closeLen);
}

function createCoreContext({ settings = {}, stContext = {}, profiles = {} } = {}) {
    const extensionSettings = { inline_image_gen: settings };
    const ctxObj = {
        extensionSettings,
        saveSettingsDebounced() {},
        chat: [{ mes: 'Helena, Ivan and Romeo meet at the rain-soaked station.' }],
        characters: [{ name: 'Ivan', avatar: 'ivan.png' }],
        characterId: 0,
        name1: 'Helena',
        powerUserSettings: { personas: {}, persona_descriptions: {} },
        chatMetadata: {},
        chatCompletionSettings: {},
        ...stContext,
    };
    const context = vm.createContext({
        MODULE_NAME: 'inline_image_gen',
        structuredClone,
        SillyTavern: { getContext: () => ctxObj },
        syncActivePresetFromSettings: () => {},
        iigLog: () => {},
        document: undefined,
        fetch: async () => { throw new Error('unexpected fetch'); },
        getExtensionPersona: () => ({ name: 'Helena', description: '' }),
        getExtensionCharacter: () => null,
        getCharacterProfile: kind => profiles[kind] || null,
        getCurrentLibraryEntity: kind => ({ key: kind, title: kind === 'user' ? 'Helena' : 'Ivan' }),
        collectRpgCharacterReferences: async () => ({ refs: [], descriptions: [], outfits: [], people: [] }),
        detectMimeType: () => 'image/png',
        MAX_IMAGE_REFS: 4,
        NOVELAI_MAX_CHARACTERS: 6,
        ensureWardrobeImagesLoaded: async () => {},
        ensureNpcDefaults: npc => npc,
        escapeHtml: v => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
        getCharacterAvatarBase64: async () => null,
        getUserAvatarBase64: async () => null,
        resizeImageBase64: async d => d,
        updateWardrobeInjection: () => {},
        deleteWardrobeFilesOf: () => {},
        setItemImage: () => {},
        saveChat: async () => {},
        Uint8Array, DataView, TextDecoder, Response, Blob, btoa,
        setTimeout, clearTimeout,
    });

    const defaultsStart = source.indexOf('const defaultSettings');
    const defaultsEnd = source.indexOf('const VIDEO_MODEL_KEYWORDS', defaultsStart);
    const settingsStart = source.indexOf('function getSettings(');
    const settingsEnd = source.indexOf('function ensureNpcDefaults(', settingsStart);
    assert.ok(defaultsStart >= 0 && defaultsEnd > defaultsStart);
    assert.ok(settingsStart >= 0 && settingsEnd > settingsStart);

    const namesStart = source.indexOf('const NAME_IGNORED_WORDS');
    const namesEnd = source.indexOf('// 4-SLOT', namesStart);
    assert.ok(namesStart >= 0 && namesEnd > namesStart);

    vm.runInContext(source.slice(defaultsStart, defaultsEnd), context);
    vm.runInContext([
        'const NOVELAI_API_TYPES = Object.freeze(["novelai", "novelai-direct"]);',
        source.slice(namesStart, namesEnd),
        'function saveSettings() { SillyTavern.getContext().saveSettingsDebounced(); }',
        source.slice(settingsStart, settingsEnd),
        grab('getActiveNpcOutfit'),
        grab('collectCharacterProfileReferences', 'async function'),
        grab('collectReferenceImages', 'async function'),
        source.slice(source.indexOf('const NOVELAI_GARMENT_PATTERN'), source.indexOf('async function generateImageOpenAI(')),
    ].join('\n'), context);

    return { context, ctxObj };
}

test('per-model auto-temperature sets research-backed defaults and preserves manual overrides per model', () => {
    const { context } = createCoreContext({ settings: { promptGenAutoTemperature: true } });
    const s = context.getSettings();

    assert.equal(context.resolvePromptGenTemperature('google/gemini-3.1-pro-preview', s).temperature, 1.0);
    assert.equal(context.resolvePromptGenTemperature('gemini-3.8-flash', s).temperature, 1.0);
    assert.equal(context.resolvePromptGenTemperature('google/gemini-2.5-pro', s).temperature, 0.7);
    assert.equal(context.resolvePromptGenTemperature('openai/gpt-4o', s).temperature, 0.6);
    assert.equal(context.resolvePromptGenTemperature('anthropic/claude-sonnet-4-5', s).temperature, 0.6);
    assert.equal(context.resolvePromptGenTemperature('deepseek/deepseek-r1', s).temperature, 0.6);
    assert.equal(context.resolvePromptGenTemperature('openai/o3-mini', s).temperature, 1.0);
    assert.equal(context.resolvePromptGenTemperature('x-ai/grok-3', s).temperature, 0.65);

    // User manually changes temperature for Gemini 3.1 Pro -> remembered across switches
    context.recordManualPromptGenTemperature('google/gemini-3.1-pro-preview', 0.55, s);
    const manualRes = context.resolvePromptGenTemperature('google/gemini-3.1-pro-preview', s);
    assert.equal(manualRes.source, 'manual');
    assert.equal(manualRes.temperature, 0.55);

    // Switching to another untouched model still uses auto-recommended value
    const otherRes = context.resolvePromptGenTemperature('anthropic/claude-sonnet-4-5', s);
    assert.equal(otherRes.source, 'auto');
    assert.equal(otherRes.temperature, 0.6);

    // Switching back restores manual 0.55 without resetting
    assert.equal(context.resolvePromptGenTemperature('google/gemini-3.1-pro-preview', s).temperature, 0.55);

    // Reset clears only manual override for that model
    const resetRes = context.resetManualPromptGenTemperature('google/gemini-3.1-pro-preview', s);
    assert.equal(resetRes.source, 'auto');
    assert.equal(resetRes.temperature, 1.0);
});

test('applyAppearanceOverrides replaces hairstyle and makeup while preserving hair color, eye color, skin, and facial marks', () => {
    const { context } = createCoreContext();
    const base = 'slim, pale skin, freckles, mole under eye, 1.2::long straight light pink hair::, parted bangs, green eyes, white eyelashes, natural makeup, red lipstick';

    // Hairstyle override strips old hair length/texture ("long straight") but keeps weighted "light pink hair" + green eyes + marks
    const hairOnly = context.applyAppearanceOverrides(base, {
        hairstyle: 'messy hair bun, wavy hair, wispy bangs',
        format: 'novelai',
    });
    assert.match(hairOnly, /1\.2::light pink hair::/);
    assert.doesNotMatch(hairOnly, /long straight|parted bangs/);
    assert.match(hairOnly, /messy hair bun, wavy hair, wispy bangs/);
    assert.match(hairOnly, /green eyes/);
    assert.match(hairOnly, /white eyelashes/);
    assert.match(hairOnly, /freckles/);
    assert.match(hairOnly, /mole under eye/);

    // Makeup override removes natural makeup + red lipstick but never touches green eyes or white eyelashes
    const both = context.applyAppearanceOverrides(base, {
        hairstyle: 'twin braids',
        makeup: 'smoky eyes, dark eyeshadow, winged eyeliner, matte nude lips',
        format: 'novelai',
    });
    assert.doesNotMatch(both, /natural makeup|red lipstick/);
    assert.match(both, /1\.2::light pink hair::/);
    assert.match(both, /green eyes/);
    assert.match(both, /white eyelashes/);
    assert.match(both, /twin braids/);
    assert.match(both, /smoky eyes, dark eyeshadow, winged eyeliner, matte nude lips/);

    // Prose (Nano Banana) mode preserves natural traits and appends inline override clause
    const prose = context.applyAppearanceOverrides('Tall woman with dark brown hair, hazel eyes, pale skin.', {
        hairstyle: 'High messy bun with loose strands.',
        makeup: 'Soft nude gloss and thin eyeliner.',
        format: 'banana',
    });
    assert.match(prose, /dark brown hair, hazel eyes/);
    assert.match(prose, /Hairstyle override.*High messy bun/);
    assert.match(prose, /Makeup override.*Soft nude gloss/);
});

test('vision prompts & cleanVisionAnswer enforce zero hair-color in hairstyles, zero eye/skin in makeup, and zero textures in outfits/accessories', () => {
    const { context } = createCoreContext({ settings: { wardrobeDescFormat: 'novelai' } });
    const s = context.getSettings();

    assert.match(context.getVisionPrompt('hairstyle', s, 'novelai'), /NEVER tag or mention hair color/i);
    assert.match(context.getVisionPrompt('makeup', s, 'novelai'), /NEVER tag eye color/i);
    assert.match(context.getVisionPrompt('accessory', s, 'novelai'), /NEVER tag fabric or material textures/i);

    assert.equal(
        context.cleanVisionAnswer('blonde hair, messy hair bun, wavy hair, two-tone hair, wispy bangs', s, 'novelai', 'hairstyle'),
        'messy hair bun, wavy hair, wispy bangs'
    );
    assert.equal(
        context.cleanVisionAnswer('blue eyes, pale skin, freckles, smoky eyes, black eyeliner, nude lips', s, 'novelai', 'makeup'),
        'smoky eyes, black eyeliner, nude lips'
    );
    assert.equal(
        context.cleanVisionAnswer('ribbed white sweater, velvet black skirt, cotton, pleated skirt, silk', s, 'novelai', 'outfit'),
        'white sweater, black skirt, pleated skirt'
    );
});

test('image-less card renderer supports emoji, drawn SVG symbol, and centered-title fallback; UI hides AI generate button without photo', () => {
    const { context } = createCoreContext();

    const emojiHtml = context.renderItemCardMedia({ id: 'a1', name: 'Вечернее', cardVisual: { emoji: '👗' } }, 'outfit');
    assert.match(emojiHtml, /iig-emoji-card/);
    assert.match(emojiHtml, /👗/);

    const svgHtml = context.renderItemCardMedia({ id: 'a2', name: 'Готика', cardVisual: { kind: 'outfit', slug: 'gothic', palette: ['#cf3e5f', '#72233b', '#17111a'] } }, 'outfit');
    assert.match(svgHtml, /iig-visual-card/);
    assert.match(svgHtml, /<svg/);

    const titleHtml = context.renderItemCardMedia({ id: 'a3', name: 'Строгое чёрное пальто' }, 'outfit');
    assert.match(titleHtml, /iig-title-card/);
    assert.match(titleHtml, /Строгое чёрное пальто/);

    // Verify description panels explicitly gate AI Generate button by hasItemImage(activeItem)
    assert.match(source, /\$\{hasItemImage\(activeItem\)\s*\?\s*`<div class="menu_button iig-ward-desc-generate"/);
    assert.match(source, /\$\{hasItemImage\(activeItem\)\s*\?\s*`<div class="menu_button iig-hair-desc-generate"/);
    assert.match(source, /\$\{hasItemImage\(activeItem\)\s*\?\s*`<div class="menu_button iig-cosmetic-desc-generate"/);
});

test('combinatorial isolation matrix: solo/combined cosmetics & 3-character Bot + User + NPC stay strictly isolated in NovelAI Direct and Gemini', async () => {
    // 1) NovelAI Direct: Bot + User + NPC all have distinct outfits, hairstyles, makeups, and multi-select accessories
    const baseSettings = {
        apiType: 'novelai-direct',
        novelaiModel: 'nai-diffusion-5-full',
        novelaiApiKey: 'test-token',
        autoDetectNames: true,
        wardrobeDescFormat: 'novelai',
        userAvatarFile: 'helena.png',
        characterProfiles: {
            characters: { 'avatar:ivan.png': { appearance: 'long straight black hair, brown eyes' } },
            users: { 'avatar:helena.png': { appearance: 'long straight pink hair, green eyes, natural makeup, freckles' } },
        },
        wardrobeItems: [
            { id: 'w_char', name: 'Bot Suit', target: 'char', imageData: null, descriptions: { novelai: 'black suit, white shirt, necktie', banana: '' } },
            { id: 'w_user', name: 'User Dress', target: 'user', imageData: null, descriptions: { novelai: 'red sundress, straw hat', banana: '' } },
        ],
        hairstyleItems: [
            { id: 'h_char', name: 'Slicked', target: 'char', imageData: null, descriptions: { novelai: 'slicked back hair, short hair', banana: '' } },
            { id: 'h_user', name: 'Messy Bun', target: 'user', imageData: null, descriptions: { novelai: 'messy hair bun, wavy hair', banana: '' } },
        ],
        makeupItems: [
            { id: 'm_user', name: 'Smoky', target: 'user', imageData: null, descriptions: { novelai: 'smoky eyes, matte nude lips', banana: '' } },
        ],
        accessoryItems: [
            { id: 'acc_char_1', name: 'Watch', target: 'char', imageData: null, descriptions: { novelai: 'wristwatch', banana: '' } },
            { id: 'acc_user_1', name: 'Glasses', target: 'user', imageData: null, descriptions: { novelai: 'glasses, round eyewear', banana: '' } },
            { id: 'acc_user_2', name: 'Choker', target: 'user', imageData: null, descriptions: { novelai: 'black choker', banana: '' } },
        ],
        npcReferences: [
            {
                name: 'Romeo',
                aliases: ['Ромео'],
                enabled: true,
                appearance: 'blonde hair, blue eyes, scar on cheek',
                outfits: [{ id: 'npc_o1', name: 'Coat', description: 'brown trench coat, leather gloves', imageData: null }],
                activeOutfitId: 'npc_o1',
            },
        ],
        activeWardrobeChar: 'w_char',
        activeWardrobeUser: 'w_user',
        activeHairstyleChar: 'h_char',
        activeHairstyleUser: 'h_user',
        activeMakeupChar: null,
        activeMakeupUser: 'm_user',
        activeAccessoriesChar: ['acc_char_1'],
        activeAccessoriesUser: ['acc_user_1', 'acc_user_2'],
    };

    const { context } = createCoreContext({
        settings: baseSettings,
    });

    const naiPrompt = 'train station, rain | 1boy, Ivan, holding umbrella | 1girl, Helena, smiling | 1boy, Romeo, standing nearby';
    const refData = await context.collectReferenceImages(naiPrompt);
    const captions = context.buildNovelAICaptions(naiPrompt, refData);

    assert.equal(captions.characters.length, 3);
    const [ivanCap, helenaCap, romeoCap] = captions.characters;

    // Ivan: kept black hair & brown eyes, replaced long straight hair with slicked back hair + short hair, got wristwatch + suit, NO pink hair / smoky eyes / glasses / Romeo coat
    assert.match(ivanCap, /black hair/);
    assert.doesNotMatch(ivanCap, /long straight/);
    assert.match(ivanCap, /slicked back hair, short hair/);
    assert.match(ivanCap, /wristwatch/);
    assert.match(ivanCap, /black suit, white shirt, necktie/);
    assert.doesNotMatch(ivanCap, /pink hair|smoky eyes|round eyewear|red sundress|trench coat/);

    // Helena: kept pink hair, green eyes, freckles; replaced natural makeup + long straight; got messy bun + smoky + glasses + choker + red sundress
    assert.match(helenaCap, /pink hair/);
    assert.match(helenaCap, /green eyes/);
    assert.match(helenaCap, /freckles/);
    assert.doesNotMatch(helenaCap, /long straight|natural makeup/);
    assert.match(helenaCap, /messy hair bun, wavy hair/);
    assert.match(helenaCap, /smoky eyes, matte nude lips/);
    assert.match(helenaCap, /glasses, round eyewear/);
    assert.match(helenaCap, /black choker/);
    assert.match(helenaCap, /red sundress/);
    assert.doesNotMatch(helenaCap, /slicked back hair|black suit|trench coat/);

    // Romeo (NPC): kept blonde hair, blue eyes, trench coat; ZERO contamination from Ivan or Helena
    assert.match(romeoCap, /blonde hair, blue eyes, scar on cheek/);
    assert.match(romeoCap, /brown trench coat, leather gloves/);
    assert.doesNotMatch(romeoCap, /pink hair|smoky eyes|wristwatch|red sundress|black suit/);

    // getFixedAppearances reflects active hair/makeup overrides for prompt model too
    const fixed = context.getFixedAppearances('Ivan and Helena');
    assert.match(fixed.find(f => f.name === 'Helena').appearance, /messy hair bun.*smoky eyes/);
    assert.doesNotMatch(fixed.find(f => f.name === 'Helena').appearance, /natural makeup/);

    // 2) Solo toggles: hairstyle-only, makeup-only, accessories-only work cleanly
    baseSettings.activeWardrobeUser = null;
    baseSettings.activeMakeupUser = null;
    baseSettings.activeAccessoriesUser = [];
    const hairSoloRef = await context.collectReferenceImages('1girl, Helena, smiling');
    const hairSolo = context.buildNovelAICaptions('1girl, Helena, smiling', { ...hairSoloRef, people: [{ name: 'Helena', names: ['Helena'], appearance: 'long straight pink hair, natural makeup' }] });
    assert.match(hairSolo.characters[0], /pink hair, natural makeup, messy hair bun, wavy hair/);
    assert.doesNotMatch(hairSolo.characters[0], /smoky eyes|red sundress|glasses/);

    // 3) Gemini (non-NovelAI): in-place merged appearance directives + starter SVG/emoji cards consume 0 image ref slots
    const gemSettings = {
        ...structuredClone(baseSettings),
        apiType: 'gemini',
        activeWardrobeUser: 'w_user',
        activeMakeupUser: 'm_user',
        activeAccessoriesUser: ['acc_user_1', 'acc_user_2'],
        characterProfiles: {
            characters: { 'avatar:ivan.png': { appearance: 'Short black hair, brown eyes' } },
            users: { 'avatar:helena.png': { appearance: 'long straight pink hair, green eyes, natural makeup, freckles' } },
        },
    };
    const { context: gemCtx } = createCoreContext({
        settings: gemSettings,
    });
    const gemRef = await gemCtx.collectReferenceImages('Ivan, Helena and Romeo talking');
    assert.equal(gemRef.imageRefs.length, 0);
    const userAppDir = gemRef.textDirectives.find(d => d.startsWith('[USER APPEARANCE]:'));
    assert.ok(userAppDir);
    assert.match(userAppDir, /pink hair, green eyes, freckles, messy hair bun, wavy hair, smoky eyes/);
    assert.doesNotMatch(userAppDir, /natural makeup|long straight/);
    assert.ok(!gemRef.textDirectives.some(d => d.startsWith('[HAIRSTYLE INSTRUCTION for "Helena"]')));
    assert.ok(!gemRef.textDirectives.some(d => d.startsWith('[MAKEUP INSTRUCTION for "Helena"]')));
    assert.ok(gemRef.textDirectives.some(d => d.includes('[ACCESSORY for "Helena"]: glasses, round eyewear')));
    assert.ok(gemRef.textDirectives.some(d => d.includes('[ACCESSORY for "Helena"]: black choker')));
});

test('seedStarterCosmetics seeds 6+6+6 per target once and never resurrects deleted items', () => {
    const { context } = createCoreContext();
    const s = context.getSettings();
    const added = context.seedStarterCosmetics(s);
    assert.equal(added, 36); // 6*2 + 6*2 + 6*2
    assert.equal(s.starterCosmeticsSeeded, true);
    assert.equal(s.makeupItems.filter(i => i.target === 'user').length, 6);
    assert.equal(s.hairstyleItems.filter(i => i.target === 'user').length, 6);
    assert.equal(s.accessoryItems.filter(i => i.target === 'user').length, 6);

    // Every starter hairstyle has zero hair color tags; starter makeup has zero eye colors
    for (const h of s.hairstyleItems) {
        assert.doesNotMatch(h.descriptions.novelai, /\b(?:pink|black|blonde|brown|red|blue|white)\s+hair\b/i);
    }
    for (const m of s.makeupItems) {
        assert.doesNotMatch(m.descriptions.novelai, /\b(?:blue|green|brown|hazel|grey)\s+eyes\b/i);
    }

    // Delete one makeup item and re-run normal seedStarterCosmetics -> deleted item stays gone
    s.makeupItems = s.makeupItems.filter(i => !i.id.endsWith('_smoky'));
    const secondRun = context.seedStarterCosmetics(s);
    assert.equal(secondRun, 0);
    assert.equal(s.makeupItems.some(i => i.id.endsWith('_smoky')), false);
});

test('naistera + novelai-v4.5 collects outfits & cosmetics as clean NovelAI | captions with zero imageRefs', async () => {
    const naisteraSettings = {
        apiType: 'naistera',
        naisteraModel: 'novelai-v4.5',
        wardrobeSendMode: 'both',
        autoDetectNames: true,
        wardrobeDescFormat: 'novelai',
        userAvatarFile: 'helena.png',
        characterProfiles: {
            characters: { 'avatar:ivan.png': { appearance: 'short black hair, brown eyes' } },
            users: { 'avatar:helena.png': { appearance: 'long pink hair, green eyes' } },
        },
        wardrobeItems: [
            { id: 'w_ivan', name: 'Coat', target: 'char', imageData: 'iVBORw0KGgoAAA=', descriptions: { novelai: 'black trench coat', banana: 'coat' } },
            { id: 'w_hel', name: 'Dress', target: 'user', imageData: 'iVBORw0KGgoAAA=', descriptions: { novelai: 'blue summer dress', banana: 'dress' } },
        ],
        hairstyleItems: [
            { id: 'h_hel', name: 'Bun', target: 'user', imageData: null, descriptions: { novelai: 'messy hair bun', banana: 'bun' } },
        ],
        accessoryItems: [
            { id: 'a_hel', name: 'Choker', target: 'user', imageData: null, descriptions: { novelai: 'black choker', banana: 'choker' } },
        ],
        activeWardrobeChar: 'w_ivan',
        activeWardrobeUser: 'w_hel',
        activeHairstyleUser: 'h_hel',
        activeAccessoriesUser: ['a_hel'],
    };
    const { context } = createCoreContext({ settings: naisteraSettings });
    const prompt = 'night street | 1boy, Ivan, walking | 1girl, Helena, smiling';
    const refData = await context.collectReferenceImages(prompt);
    assert.equal(refData.imageRefs.length, 0);
    assert.equal(refData.textOnlyClothing.length, 2);
    assert.equal(refData.people.length, 2);

    const captions = context.buildNovelAICaptions(prompt, refData);
    assert.equal(captions.characters.length, 2);
    assert.match(captions.characters[0], /black trench coat/);
    assert.match(captions.characters[1], /pink hair, green eyes, messy hair bun, black choker, blue summer dress/);
    assert.doesNotMatch(captions.characters[1], /\[CLOTHING:|\[USER APPEARANCE\]/);
});
