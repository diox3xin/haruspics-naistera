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
    const semi = source.indexOf(';\n', start);
    const semiCr = source.indexOf(';\r\n', start);
    const end = semi >= 0 && semiCr >= 0 ? Math.min(semi, semiCr) + 1 : Math.max(semi, semiCr) + 1;
    return source.slice(start, end);
}

function setupCore({ settings = {}, stContext = {}, fetchImpl = null } = {}) {
    const extensionSettings = { inline_image_gen: settings };
    const ctxObj = {
        extensionSettings,
        saveSettingsDebounced() {},
        chat: [{ mes: 'A knight and a small dog walk in the rain.' }],
        characters: [{ name: 'Knight', avatar: 'knight.png' }],
        characterId: 0,
        name1: 'Slopi',
        powerUserSettings: { personas: {}, persona_descriptions: {} },
        chatMetadata: {},
        saveChat: async () => {},
        ...stContext,
    };
    const context = vm.createContext({
        MODULE_NAME: 'inline_image_gen',
        structuredClone,
        SillyTavern: { getContext: () => ctxObj },
        syncActivePresetFromSettings: () => {},
        iigLog: () => {},
        document: undefined,
        fetch: fetchImpl || (async () => { throw new Error('unexpected fetch'); }),
        getExtensionPersona: () => ({ name: 'Slopi', description: '' }),
        getExtensionCharacter: () => null,
        getFixedAppearances: () => [],
        getNpcAliases: () => [],
        namesAppearInPrompt: (names, text) => names.some(n => String(text).toLowerCase().includes(String(n).toLowerCase())),
        parseImageTags: async () => [],
        getActiveNegativePrompt: () => '',
        buildEffectiveStyle: s => s || '',
        checkFileExists: async () => true,
        setTimeout, clearTimeout,
    });

    const defaultsStart = source.indexOf('const defaultSettings');
    const defaultsEnd = source.indexOf('const VIDEO_MODEL_KEYWORDS', defaultsStart);
    const settingsStart = source.indexOf('function getSettings(');
    const settingsEnd = source.indexOf('function ensureNpcDefaults(', settingsStart);
    assert.ok(defaultsStart >= 0 && defaultsEnd > defaultsStart);
    assert.ok(settingsStart >= 0 && settingsEnd > settingsStart);

    vm.runInContext(source.slice(defaultsStart, defaultsEnd), context);
    vm.runInContext([
        'const NOVELAI_API_TYPES = Object.freeze(["novelai", "novelai-direct"]);',
        grabConst('FULL_PRESET_EXCLUDED_KEYS'),
        'function saveSettings() { SillyTavern.getContext().saveSettingsDebounced(); }',
        source.slice(settingsStart, settingsEnd),
        grab('normalizeOpenAIBaseUrl'),
        grab('buildOpenAIUrl'),
        grab('normalizeApiKey'),
        grab('buildAuthHeaders'),
        grab('getFullPresetKeys'),
        grab('snapshotFullPresetValues'),
        grab('normalizeNaisteraModel'),
        grab('isNaisteraNovelAIModel'),
        grab('getBoundChatPersona'),
        grab('syncUserPersonaFromChat'),
    ].join('\n'), context);

    return { context, stContext: ctxObj };
}

test('sortModelsLogically orders models from oldest/simplest to newest/most capable across families', () => {
    const { context } = setupCore();

    const gemini = context.sortModelsLogically([
        'google/gemini-3.0-pro',
        'google/gemini-2.5-pro',
        'google/gemini-2.0-flash',
        'google/gemini-2.5-flash',
        'google/gemini-2.5-flash-lite',
        'google/gemini-1.5-flash',
    ]);
    assert.deepEqual([...gemini], [
        'google/gemini-1.5-flash',
        'google/gemini-2.0-flash',
        'google/gemini-2.5-flash-lite',
        'google/gemini-2.5-flash',
        'google/gemini-2.5-pro',
        'google/gemini-3.0-pro',
    ]);

    const gpt = context.sortModelsLogically([
        'gpt-5-pro', 'gpt-4o', 'gpt-5-nano', 'gpt-4.1', 'gpt-4o-mini', 'gpt-5', 'gpt-4.1-mini', 'gpt-5-mini',
    ]);
    assert.deepEqual([...gpt], [
        'gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini', 'gpt-4.1', 'gpt-5-nano', 'gpt-5-mini', 'gpt-5', 'gpt-5-pro',
    ]);

    const claude = context.sortModelsLogically([
        'claude-opus-4-5', 'claude-3-5-sonnet-20241022', 'claude-haiku-4-5', 'claude-3-5-haiku-20241022', 'claude-sonnet-4-5',
    ]);
    assert.deepEqual([...claude], [
        'claude-3-5-haiku-20241022',
        'claude-3-5-sonnet-20241022',
        'claude-haiku-4-5',
        'claude-sonnet-4-5',
        'claude-opus-4-5',
    ]);

    const novelai = context.sortModelsLogically([
        'nai-diffusion-5-full',
        'nai-diffusion-3',
        'nai-diffusion-5-full-medium',
        'nai-diffusion-4-full',
        'nai-diffusion-4-5-curated',
        'nai-diffusion-2',
        'nai-diffusion-5-curated',
        'nai-diffusion-4-curated-preview',
        'nai-diffusion-4-5-full',
        'nai-diffusion-furry-3',
    ]);
    assert.deepEqual([...novelai], [
        'nai-diffusion-2',
        'nai-diffusion-3',
        'nai-diffusion-furry-3',
        'nai-diffusion-4-curated-preview',
        'nai-diffusion-4-full',
        'nai-diffusion-4-5-curated',
        'nai-diffusion-4-5-full',
        'nai-diffusion-5-curated',
        'nai-diffusion-5-full-medium',
        'nai-diffusion-5-full',
    ]);

    const banana = context.sortModelsLogically([
        'nano-banana-pro', 'nano-banana-2', 'nano-banana', 'nano-banana-2-lite',
    ]);
    assert.deepEqual([...banana], [
        'nano-banana', 'nano-banana-2-lite', 'nano-banana-2', 'nano-banana-pro',
    ]);
});

test('recordRecentModel deduplicates, caps at 5, isolates buckets, and is excluded from full presets', () => {
    const { context } = setupCore();
    for (const id of ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm2']) {
        context.recordRecentModel('image', id);
    }
    context.recordRecentModel('promptGen', 'gemini-2.5-flash');
    const s = context.getSettings();
    assert.deepEqual([...s.recentModels.image], ['m2', 'm6', 'm5', 'm4', 'm3']);
    assert.deepEqual([...s.recentModels.promptGen], ['gemini-2.5-flash']);
    assert.ok(!context.getFullPresetKeys().includes('recentModels'));
});

test('promptGenSource migrates cleanly, routes via ST / profile without touching secrets, and sanitizes custom errors', async () => {
    // 1. Existing custom endpoint migrates to 'custom', clean settings default to 'tavern'
    const cleanSetup = setupCore({ settings: {} });
    assert.equal(cleanSetup.context.getSettings().promptGenSource, 'tavern');
    const customMigrated = setupCore({ settings: { promptGenEndpoint: 'https://api.example.com/v1' } });
    assert.equal(customMigrated.context.getSettings().promptGenSource, 'custom');

    // 2. tavern-profile uses ConnectionManagerRequestService.sendRequest with model override
    const profileCalls = [];
    const profileSetup = setupCore({
        settings: { promptGenSource: 'tavern-profile', promptGenProfileId: 'prof_1', promptGenModel: 'gemini-3-flash', promptGenMaxTokens: 1500 },
        stContext: {
            ConnectionManagerRequestService: {
                getSupportedProfiles: () => [{ id: 'prof_1', name: 'Work Gemini', api: 'makersuite', model: 'gemini-2.5-pro' }],
                sendRequest: async (profileId, messages, maxTokens, custom, overridePayload) => {
                    profileCalls.push({ profileId, messages, maxTokens, custom, overridePayload });
                    return { content: 'rainy street, knight, small anime dog' };
                },
            },
            getActivePromptInstruction: () => ({ id: 'builtin-image', prompt: 'Describe scene' }),
        },
    });
    profileSetup.context.getActivePromptInstruction = () => ({ id: 'builtin-image', prompt: 'Describe scene' });
    profileSetup.context.promptSourceHash = () => 'hash1';
    const profileBlock = await profileSetup.context.generateImagePromptForMessage(0);
    assert.equal(profileBlock.prompt, 'rainy street, knight, small anime dog');
    assert.equal(profileCalls.length, 1);
    assert.equal(profileCalls[0].profileId, 'prof_1');
    assert.equal(profileCalls[0].overridePayload.model, 'gemini-3-flash');
    assert.equal(profileCalls[0].custom.includePreset, false);

    // 3. tavern uses ChatCompletionService.processRequest with selected model override
    const chatCalls = [];
    const tavernSetup = setupCore({
        settings: { promptGenSource: 'tavern', promptGenModel: 'claude-sonnet-4-5', promptGenMaxTokens: 2000 },
        stContext: {
            mainApi: 'openai',
            chatCompletionSettings: { chat_completion_source: 'openrouter', temp_openai: 0.7 },
            getChatCompletionModel: () => 'default-chat-model',
            ChatCompletionService: {
                processRequest: async (payload) => { chatCalls.push(payload); return { content: 'knight in rain' }; },
            },
        },
    });
    tavernSetup.context.getActivePromptInstruction = () => ({ id: 'builtin-image', prompt: 'Describe scene' });
    tavernSetup.context.promptSourceHash = () => 'hash2';
    const tavernBlock = await tavernSetup.context.generateImagePromptForMessage(0);
    assert.equal(tavernBlock.prompt, 'knight in rain');
    assert.equal(chatCalls[0].model, 'claude-sonnet-4-5');
    assert.equal(chatCalls[0].max_tokens, 2000);

    // 4. custom redacts API key in errors
    const errSetup = setupCore({
        settings: { promptGenSource: 'custom', promptGenEndpoint: 'https://api.test/v1', promptGenApiKey: 'sk-secret-key-999', promptGenModel: 'gpt-4o-mini' },
        fetchImpl: async () => ({ ok: false, status: 401, text: async () => 'Invalid key sk-secret-key-999' }),
    });
    errSetup.context.getActivePromptInstruction = () => ({ id: 'builtin-image', prompt: 'Describe scene' });
    await assert.rejects(errSetup.context.generateImagePromptForMessage(0), err => !err.message.includes('sk-secret-key-999') && err.message.includes('[redacted]'));

    // 5. HTML no longer has redundant iig_prompt_instruction_kind
    assert.ok(!source.includes('id="iig_prompt_instruction_kind"'));
});

test('getBoundChatPersona and syncUserPersonaFromChat auto-select chat-locked or character-locked persona without clearing unbound chats', () => {
    const { context, stContext } = setupCore({
        settings: { userAvatarFile: 'other_persona.png' },
        stContext: {
            powerUserSettings: {
                personas: {
                    'eva.png': 'Eva',
                    'other_persona.png': 'Other',
                    'bot_persona.png': 'BotBound',
                },
                persona_descriptions: {
                    'bot_persona.png': {
                        connections: [{ type: 'character', id: 'knight.png' }],
                    },
                },
            },
            chatMetadata: { persona: 'eva.png' },
        },
    });

    // Chat-locked persona overrides previous selection
    assert.equal(context.getBoundChatPersona(stContext), 'eva.png');
    assert.equal(context.syncUserPersonaFromChat(stContext), true);
    assert.equal(context.getSettings().userAvatarFile, 'eva.png');

    // Without chat lock, falls back to character-connected persona
    stContext.chatMetadata = {};
    assert.equal(context.getBoundChatPersona(stContext), 'bot_persona.png');
    assert.equal(context.syncUserPersonaFromChat(stContext), true);
    assert.equal(context.getSettings().userAvatarFile, 'bot_persona.png');

    // Unbound chat keeps current userAvatarFile intact
    stContext.characters = [{ name: 'Stranger', avatar: 'stranger.png' }];
    assert.equal(context.getBoundChatPersona(stContext), '');
    assert.equal(context.syncUserPersonaFromChat(stContext), false);
    assert.equal(context.getSettings().userAvatarFile, 'bot_persona.png');
});

test('vision prompts ban textures, cleanVisionAnswer strips <think> and texture tags, max_tokens raised to 2048, and NovelAI hints protect dogs and NPCs', () => {
    const { context } = setupCore({ settings: { wardrobeDescFormat: 'novelai' } });
    const outfitPrompt = context.getVisionPrompt('outfit', context.getSettings(), 'novelai');
    assert.match(outfitPrompt, /NEVER tag fabric, material, or surface textures/);
    assert.doesNotMatch(outfitPrompt, /ribbed sweater|leather jacket|fur trim/);

    const cleaned = context.cleanVisionAnswer('<think>analyzing outfit...</think>\nwhite blouse, fabric texture, textured, pleated skirt, knitted texture', context.getSettings(), 'novelai');
    assert.equal(cleaned, 'white blouse, pleated skirt');

    assert.doesNotMatch(source, /max_tokens:\s*500\b/);
    assert.match(source, /max_tokens:\s*2048\b/);
    assert.match(source, /maxTokens = 2048/);

    const naiHint = context.imagePromptTargetHint({ apiType: 'novelai-direct' });
    assert.match(naiHint, /NEVER use realistic, photorealistic, photo, detailed fur, realistic fur or 3d/i);
    assert.match(naiHint, /bleed onto other characters and NPCs/i);
});
