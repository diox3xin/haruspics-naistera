/**
 * Inline Image Generation Extension for SillyTavern
 *
 * Catches [IMG:GEN:{json}] tags in AI messages and generates images via configured API.
 * Supports OpenAI-compatible, Gemini-compatible (nano-banana), Naistera,
 * and official NovelAI via the SillyTavern server endpoint.
 *
 * v3.0: Wardrobe system, 4-slot priority refs, Vision API descriptions,
 *       AbortController, request timeout, sequential generation, TreeWalker fix
 */

import { createStudioController } from './studio.js';

const MODULE_NAME = 'inline_image_gen';

// Keeps the NPC search field stable while cards are re-rendered after edits.
let npcSearchQuery = '';

const processingMessages = new Set();
const activeAbortControllers = new Map();
const activePromptAbortControllers = new Map();
// Prompt panels the user opened (others stay a one-line card).
const expandedPromptPanels = new Set();
// Bot replies that have just been generated: «Авто» writes their image prompt once they are rendered.
const pendingAutoPrompts = new Set();
// messageId → { panel, mesEl }: the panel lives inside the reply text and is put back when SillyTavern re-renders it.
const promptPanels = new Map();
let promptPanelObserver = null;
let refreshApiPresetUIFromSettings = null;
let studioController = null;
let iigStudioBtn = null;

const logBuffer = [];
const MAX_LOG_ENTRIES = 200;

function redactSecrets(text) {
    let out = String(text ?? '').replace(/([?&]key=)[^&\s'"<>]+/gi, '$1[redacted]');
    try {
        const s = typeof getSettings === 'function' ? getSettings() : null;
        if (s && typeof s === 'object') {
            for (const field of ['apiKey', 'novelaiApiKey', 'promptGenApiKey', 'wardrobeDescApiKey', 'refGenApiKey']) {
                const secret = typeof s[field] === 'string' ? s[field].trim() : '';
                if (secret.length >= 8) out = out.replaceAll(secret, '[redacted]');
            }
        }
    } catch (_) { /* ignore when called before settings init */ }
    return out;
}

function iigLog(level, ...args) {
    const timestamp = new Date().toISOString();
    const message = redactSecrets(args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' '));
    const entry = `[${timestamp}] [${level}] ${message}`;
    logBuffer.push(entry);
    if (logBuffer.length > MAX_LOG_ENTRIES) logBuffer.shift();
    if (level === 'ERROR') console.error('[IIG]', message);
    else if (level === 'WARN') console.warn('[IIG]', message);
    else console.log('[IIG]', message);
}

function exportLogs() {
    const logsText = logBuffer.join('\n');
    const blob = new Blob([logsText], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `iig-logs-${new Date().toISOString().replace(/[:.]/g, '-')}.txt`;
    a.click();
    URL.revokeObjectURL(url);
    toastr.success('Логи экспортированы', 'Генерация картинок');
}

// ============================================================
// DEFAULT SETTINGS
// ============================================================

const defaultSettings = Object.freeze({
    enabled: true,
    apiType: 'openai',
    endpoint: '',
    apiKey: '',
    model: '',
    naisteraModel: '',
    naisteraAspectRatio: '1:1',
    naisteraNegativePrompt: '',
    naisteraPreset: '',
    naisteraCharacterDescriptionsMode: 'as-is',
    naisteraSendCharAvatar: false,
    naisteraSendUserAvatar: false,
    naisteraPolling: false,
    naisteraPollIntervalMs: 3000,
    naisteraPollTimeoutMs: 600000,
    novelaiModel: 'nai-diffusion-5-full',
    novelaiApiKey: '',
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
    size: '1024x1024',
    quality: 'standard',
    maxRetries: 0,
    retryDelay: 1000,
    requestTimeout: 120,
    sendCharAvatar: false,
    sendUserAvatar: false,
    userAvatarFile: '',
    autoDetectNames: true,
    defaultStyle: '',
    aspectRatio: '1:1',
    imageSize: '1K',
    npcReferences: [],
    npcFolders: [],
    npcFolderCollapsed: {},
    npcUnfiledCollapsed: false,
    // Character profiles v2 (replace characterReferenceLibrary), keyed per bot / per persona.
    // Profile: { avatarSource: 'card'|'custom', customAvatarData, appearance, rpgMode, rpgCharacters: [{ id, name, avatarData, appearance }] }
    characterProfiles: {
        characters: {},
        users: {},
    },
    // Image display mode: 'inline' (plain image tag right in the text) or 'extblocks' (images inside HTML/CSS artifacts)
    imageDisplayMode: 'inline',
    // Inject the mode instruction into the chat prompt (off by default: many users keep prompt.md in their preset)
    injectImageModeInstruction: false,
    imageModeInjectionDepth: 1,
    // DEPRECATED: old library, migrated into characterProfiles on load
    characterReferenceLibrary: {
        characters: {},
        users: {},
    },
    characterLibraryEnabled: true,
    characterLibrarySelectedKind: 'char',
    characterLibrarySelectedKey: '',
    wardrobeItems: [],
    wardrobeFolders: [],
    wardrobeSort: 'added',
    wardrobeDockCollapsed: false,
    // «Авто» in the wardrobe: a newly added outfit picture is described by the description model right away.
    wardrobeAutoDescribe: false,
    // Tags on the outfit cards and the tag filter row are shown (the «Теги» button hides them).
    wardrobeTagsVisible: true,
    wardrobeHiddenTags: [],
    wardrobeCardSize: 112,
    wardrobeViewMode: 'grid',
    wardrobeSendMode: 'both', // 'both', 'text', 'none'
    activeWardrobeChar: null,
    activeWardrobeUser: null,
    // Active outfit per RPG character: { [rpgCharacterId]: wardrobeItemId }
    activeWardrobeRpg: {},
    injectWardrobeToChat: true,
    wardrobeInjectionDepth: 1,
    wardrobeDescEndpoint: '',
    wardrobeDescApiKey: '',
    wardrobeDescModel: '',
    wardrobeDescPrompt: 'Describe this clothing outfit in detail for a character in a roleplay. Focus on: type of garment, color, material/texture, style, notable features, accessories. Be concise but thorough (2-4 sentences). Write in English.',
    // 'banana' — text descriptions (Nano Banana / Gemini / GPT), 'novelai' — Danbooru tags that do not override the art style.
    wardrobeDescFormat: 'banana',
    wardrobeDescPromptNovelAI: "You tag pictures for NovelAI Diffusion. List ONLY the clothing and accessories worn in this picture. Write tags exactly the way NovelAI expects them: real Danbooru tag names only, lowercase, words separated by spaces (never underscores: \"pleated skirt\", not \"pleated_skirt\"), one concept per tag, comma-separated. No sentences, no articles, no invented phrases (\"cozy autumn ensemble\" is not a tag), no weights or brackets. Colors follow Danbooru: a color + item tag (white shirt, black skirt, grey cardigan, black pantyhose; for shoes black footwear, brown footwear) plus the item type tag (boots, ankle boots, high heels, loafers). Typical tags: shirt, collared shirt, blouse, sweater, turtleneck, cardigan, jacket, coat, dress, skirt, pleated skirt, plaid skirt, pencil skirt, long skirt, miniskirt, shorts, pants, jeans, corset, apron, long sleeves, short sleeves, sleeveless, puffy sleeves, juliet sleeves, wide sleeves, off shoulder, high collar, frills, lace trim, see-through, bow, ribbon, buttons, belt, brooch, choker, necklace, earrings, gloves, fingerless gloves, thighhighs, pantyhose, socks. NEVER tag fabric, material, or surface textures (no cotton, wool, silk, satin, velvet, denim, knit, knitted, ribbed, leather, suede, linen, tweed, mesh, nylon, glossy, matte, fabric texture, textured or woven — tag ONLY garment type, cut, color, simple pattern like plaid or striped, and accessories). Do NOT tag the person, hair, face, body, pose, background, lighting, art style or quality, and never use photo, realistic, photorealistic, 3d, model, mannequin or studio. Output one line of 8-25 tags and nothing else.",
    // ===== NEW: Hairstyles =====
    hairstyleItems: [],
    activeHairstyleChar: null,
    activeHairstyleUser: null,
    hairstyleSendMode: 'both', // 'both', 'text', 'none'
    // ===== NEW: Makeup & Accessories =====
    makeupItems: [],
    activeMakeupChar: null,
    activeMakeupUser: null,
    makeupSendMode: 'both', // 'both', 'text', 'none'
    accessoryItems: [],
    activeAccessoriesChar: [],
    activeAccessoriesUser: [],
    accessorySendMode: 'both', // 'both', 'text', 'none'
    starterCosmeticsSeeded: false,
    // ===== NEW: Presets =====
    apiPresets: [],
    activePresetId: null,
    // ===== Full presets: snapshot of every setting except wardrobe & libraries =====
    fullPresets: [],
    activeFullPresetId: null,
    // ===== NEW: Style Gallery =====
    styleGalleryItems: [],
    activeStyleIds: [],
    negativeGalleryItems: [],
    activeNegativeId: '',
    // ===== Image prompt generation =====
    promptInstructionItems: [],
    activePromptInstructionId: 'builtin-image',
    dualPromptEnabled: false,
    secondPromptInstructionId: '',
    promptGenSource: 'tavern', // 'tavern' | 'tavern-profile' | 'custom'
    promptGenProfileId: '',
    promptGenEndpoint: '',
    promptGenApiKey: '',
    promptGenModel: '',
    promptGenMaxTokens: 4000,
    promptGenTemperature: 0.7,
    promptGenAutoTemperature: true,
    promptGenModelTemperatures: {},
    // Stream the image prompt token by token into the message panel
    promptGenStream: false,
    // Prompt panel collapsed by default (extblocks mode only)
    promptPanelCollapsed: false,
    // «Авто»: after every new bot reply write the image prompt and then draw the picture by itself.
    promptAutoGenerate: true,
    // Where the picture / prompt block sits in a bot reply: 'middle' of the text or the 'end'.
    promptPanelPosition: 'middle',
    // Meta (style/negative) collapsed by default (extblocks mode only)
    promptMetaCollapsed: false,
    promptAppearanceOpen: false,
    // Format of «Описать по аватарке» in profiles: '' = same as «Формат описаний», or 'banana' / 'novelai'.
    profileDescFormat: '',
    // «Описать по аватарке» also reads the card / persona description (one switch for both profiles).
    profileDescribeWithCard: false,
    // Format for NPC appearance / outfit descriptions: '' = same as «Формат описаний».
    npcDescFormat: '',
    // Random Gemini format per request (aspect+size picked by the model)
    geminiRandomFormat: false,
    // ===== Reference Generator =====
    refGenSource: 'main', // 'main' | 'custom'
    refGenUseSettingsStyle: false, // optionally append the active style gallery prompt to reference generation
    refGenEndpoint: '',
    refGenApiKey: '',
    refGenModel: '',
    // ===== Image Studio =====
    studioButtonVisible: true,
    studioShowMetaBadge: true,
    studioConfirmDelete: true,
    studioCustomTemplates: [],
    studioRewriteContext: {},
    studioRewriteBackend: 'chat',
    studioRewriteModel: '',
    studioPresetRuleByName: {},
    // ===== Recent models per dropdown bucket =====
    recentModels: {},
    // ===== NEW: Collapsed sections state =====
    collapsedSections: {},
    // Remembered tab / sub-tab / Персонаж-Юзер switch of the tabbed settings panel.
    settingsUiState: { tab: 'main', sub: {}, target: 'char' },
});

// ============================================================
// MODEL DETECTION
// ============================================================

const IMAGE_MODEL_KEYWORDS = [
    'dall-e', 'midjourney', 'mj', 'journey', 'stable-diffusion', 'sdxl', 'flux',
    'imagen', 'drawing', 'paint', 'image', 'seedream', 'hidream', 'dreamshaper',
    'ideogram', 'nano-banana', 'gpt-image', 'wanx', 'qwen'
];

const NOVELAI_MODELS = [
    ['nai-diffusion-5-full', 'NovelAI V5 Full'],
    ['nai-diffusion-5-full-medium', 'NovelAI V5 Full Medium'],
    ['nai-diffusion-5-curated', 'NovelAI V5 Curated'],
    ['nai-diffusion-4-5-full', 'NovelAI V4.5 Full'],
    ['nai-diffusion-4-5-curated', 'NovelAI V4.5 Curated'],
    ['nai-diffusion-4-full', 'NovelAI V4 Full'],
    ['nai-diffusion-4-curated-preview', 'NovelAI V4 Curated'],
    ['nai-diffusion-3', 'NovelAI V3'],
    ['nai-diffusion-2', 'NovelAI V2'],
    ['nai-diffusion-furry-3', 'NovelAI Furry V3'],
];

const NOVELAI_SAMPLERS = [
    ['k_euler_ancestral', 'Euler Ancestral'],
    ['k_euler', 'Euler'],
    ['k_dpmpp_2m', 'DPM++ 2M'],
    ['k_dpmpp_2m_sde', 'DPM++ 2M SDE'],
    ['k_dpmpp_2s_ancestral', 'DPM++ 2S Ancestral'],
    ['k_dpmpp_sde', 'DPM++ SDE'],
    ['ddim', 'DDIM'],
];

const NOVELAI_SCHEDULERS = [
    ['karras', 'Karras'],
    ['native', 'Native'],
    ['exponential', 'Exponential'],
    ['polyexponential', 'Polyexponential'],
];

const NOVELAI_SIZE_TIERS = [
    ['small', 'Small'],
    ['normal', 'Normal'],
    ['large', 'Large'],
    ['wallpaper', 'Wallpaper'],
    ['custom', 'Свой размер (px)'],
];

const NOVELAI_ASPECT_RATIOS = ['2:3', '3:2', '1:1', '3:4', '4:3', '9:16', '16:9'];

const NOVELAI_RESOLUTION_PRESETS = Object.freeze({
    small: Object.freeze({
        '2:3': [512, 768],
        '3:2': [768, 512],
        '1:1': [640, 640],
        '3:4': [576, 768],
        '4:3': [768, 576],
        '9:16': [512, 896],
        '16:9': [896, 512],
    }),
    normal: Object.freeze({
        '2:3': [832, 1216],
        '3:2': [1216, 832],
        '1:1': [1024, 1024],
        '3:4': [896, 1152],
        '4:3': [1152, 896],
        '9:16': [768, 1344],
        '16:9': [1344, 768],
    }),
    large: Object.freeze({
        '2:3': [1024, 1536],
        '3:2': [1536, 1024],
        '1:1': [1472, 1472],
        '3:4': [1152, 1536],
        '4:3': [1536, 1152],
        '9:16': [1024, 1792],
        '16:9': [1792, 1024],
    }),
    wallpaper: Object.freeze({
        '2:3': [1152, 1728],
        '3:2': [1728, 1152],
        '1:1': [1472, 1472],
        '3:4': [1216, 1600],
        '4:3': [1600, 1216],
        '9:16': [1088, 1920],
        '16:9': [1920, 1088],
    }),
});

function findNovelAIPresetForDimensions(width, height) {
    const w = Number(width);
    const h = Number(height);
    for (const tier of ['normal', 'small', 'large', 'wallpaper']) {
        const map = NOVELAI_RESOLUTION_PRESETS[tier];
        for (const [ratio, [pw, ph]] of Object.entries(map)) {
            if (pw === w && ph === h) return { size: tier, aspectRatio: ratio };
        }
    }
    return null;
}

const MODEL_SORT_TIER_RULES = [
    [10, /\b(?:nano|tiny|micro)\b/],
    [20, /\b(?:mini|lite|small|schnell|fast|haiku|air|curated)\b/],
    [25, /\bmedium\b/],
    [30, /\b(?:flash|dev|base|standard|chat|sonnet|regular)\b/],
    [40, /\b(?:plus|pro|full|large|reasoner|thinking)\b/],
    [50, /\b(?:max|ultra|opus|heavy|hd|kontext)\b/],
];

function parseModelSortKey(id, label = '') {
    const raw = String(id || '');
    const stripped = raw
        .replace(/^accounts\/[^/]+\/models\//i, '')
        .replace(/^(?:openai|google|anthropic|deepseek|meta-llama|qwen|x-ai|mistralai|black-forest-labs|bytedance|cohere|groq|perplexity|moonshotai|z-ai|minimax)\//i, '')
        .toLowerCase();
    const combined = `${stripped} ${String(label || '').toLowerCase()}`;

    let date = /\blatest\b/.test(stripped) ? 99999999 : 50000000;
    const withoutDate = stripped.replace(/(?:^|[-_])(20\d{2})[-_]?(\d{2})[-_]?(\d{2})(?=$|[-_])/, (_, y, m, d) => {
        date = Number(`${y}${m}${d}`);
        return '';
    });

    let family = '';
    let major = 0, minor = 0, patch = 0;

    if (withoutDate.startsWith('nai-diffusion-')) {
        family = 'novelai';
        const furry = withoutDate.includes('furry') ? 1 : 0;
        const verMatch = withoutDate.match(/(\d+)(?:-(\d+))?/);
        major = verMatch ? Number(verMatch[1]) : 0;
        minor = verMatch && verMatch[2] ? Number(verMatch[2]) : 0;
        patch = furry;
    } else if (/^nano-banana\b/.test(withoutDate)) {
        family = 'nano-banana';
        if (/\bpro\b/.test(withoutDate) && !/\d/.test(withoutDate)) {
            major = 2;
        } else {
            const verMatch = withoutDate.match(/nano-banana-(\d+)(?:[.-](\d+))?/);
            major = verMatch ? Number(verMatch[1]) : 1;
            minor = verMatch && verMatch[2] ? Number(verMatch[2]) : 0;
        }
    } else {
        const famMatch = withoutDate.match(/^(claude|deepseek|flux|gemini|gpt|grok|imagen|llama|mistral|qwen|seedream|dall-e|midjourney|o\d)\b/);
        if (famMatch) {
            family = /^o\d$/.test(famMatch[1]) ? 'o-series' : famMatch[1];
        } else {
            family = withoutDate.replace(/[-_].*$/, '') || stripped;
        }
        // Extract version numbers like 4.5, 4-5, 3-5, 4o, v3, r1, o3.
        const gpt4o = withoutDate.match(/\b4o\b/);
        if (gpt4o) {
            major = 4; minor = 0; patch = 1;
        } else if (family === 'deepseek') {
            if (/\br1\b/.test(withoutDate)) { major = 4; minor = 0; }
            else {
                const verMatch = withoutDate.match(/(?:^|[-_v])(\d+)(?:[.-](\d+))?(?:[.-](\d+))?/);
                if (verMatch) {
                    major = Number(verMatch[1]);
                    minor = verMatch[2] ? Number(verMatch[2]) : 0;
                    patch = verMatch[3] ? Number(verMatch[3]) : 0;
                } else {
                    major = 3;
                }
            }
        } else {
            const verMatch = withoutDate.match(/(?:^|[-_v]|claude-|gemini-|gpt-|flux-?|grok-|imagen-|llama-?|qwen-?|seedream-?|o)(\d+)(?:[.-](\d+))?(?:[.-](\d+))?/);
            if (verMatch) {
                major = Number(verMatch[1]);
                minor = verMatch[2] ? Number(verMatch[2]) : 0;
                patch = verMatch[3] ? Number(verMatch[3]) : 0;
            }
        }
    }

    let tier = 30;
    const normalizedForTier = combined.replace(/\bnano[-_\s]*banana\b/g, '').replace(/[-_]+/g, ' ');
    for (const [rank, pattern] of MODEL_SORT_TIER_RULES) {
        if (pattern.test(normalizedForTier)) {
            tier = rank;
            break;
        }
    }

    return { family, major, minor, patch, tier, date, raw };
}

function compareModelsLogically(a, b) {
    const itemA = typeof a === 'string' ? { id: a, label: a } : (a || { id: '', label: '' });
    const itemB = typeof b === 'string' ? { id: b, label: b } : (b || { id: '', label: '' });
    const ka = parseModelSortKey(itemA.id, itemA.label);
    const kb = parseModelSortKey(itemB.id, itemB.label);
    const famCmp = ka.family.localeCompare(kb.family, undefined, { numeric: true, sensitivity: 'base' });
    if (famCmp !== 0) return famCmp;
    if (ka.major !== kb.major) return ka.major - kb.major;
    if (ka.minor !== kb.minor) return ka.minor - kb.minor;
    if (ka.patch !== kb.patch) return ka.patch - kb.patch;
    if (ka.tier !== kb.tier) return ka.tier - kb.tier;
    if (ka.date !== kb.date) return ka.date - kb.date;
    return ka.raw.localeCompare(kb.raw, undefined, { numeric: true, sensitivity: 'base' });
}

function sortModelsLogically(items = []) {
    return [...(items || [])].sort(compareModelsLogically);
}

function recordRecentModel(bucket, modelId, limit = 5) {
    const id = String(modelId || '').trim();
    if (!bucket || !id) return;
    const settings = getSettings();
    if (!settings.recentModels || typeof settings.recentModels !== 'object' || Array.isArray(settings.recentModels)) {
        settings.recentModels = {};
    }
    const prev = Array.isArray(settings.recentModels[bucket]) ? settings.recentModels[bucket] : [];
    settings.recentModels[bucket] = [id, ...prev.filter(item => item !== id)].slice(0, limit);
    saveSettings();
}

function populateModelSelect(selectEl, items, { bucket, selectedValue = '', placeholder = '', getLabel = null } = {}) {
    if (!selectEl) return;
    const rawList = Array.isArray(items) ? items : [];
    const normalized = [];
    const seen = new Set();
    for (const entry of rawList) {
        const id = Array.isArray(entry) ? String(entry[0] || '') : typeof entry === 'string' ? entry : String(entry?.id || '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const label = Array.isArray(entry)
            ? String(entry[1] || id)
            : typeof entry === 'object' && entry?.label
                ? String(entry.label)
                : (typeof getLabel === 'function' ? String(getLabel(id) || id) : id);
        normalized.push({ id, label });
    }
    const selected = String(selectedValue || '').trim();
    if (selected && !seen.has(selected)) {
        seen.add(selected);
        normalized.push({ id: selected, label: typeof getLabel === 'function' ? String(getLabel(selected) || selected) : selected });
    }
    const sorted = sortModelsLogically(normalized);
    selectEl._iigModelItems = sorted;
    const byId = new Map(sorted.map(item => [item.id, item]));
    const recentRaw = bucket ? (getSettings().recentModels?.[bucket] || []) : [];
    const recentItems = recentRaw.map(id => byId.get(id)).filter(Boolean);
    const recentSet = new Set(recentItems.map(item => item.id));
    const restItems = sorted.filter(item => !recentSet.has(item.id));

    selectEl.innerHTML = '';
    if (placeholder !== null) {
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = placeholder;
        selectEl.appendChild(emptyOpt);
    }
    const appendOptions = (parent, list) => {
        for (const item of list) {
            const opt = document.createElement('option');
            opt.value = item.id;
            opt.textContent = item.label;
            parent.appendChild(opt);
        }
    };
    if (recentItems.length > 0) {
        const recentGroup = document.createElement('optgroup');
        recentGroup.label = '★ Недавние';
        appendOptions(recentGroup, recentItems);
        selectEl.appendChild(recentGroup);

        if (restItems.length > 0) {
            const allGroup = document.createElement('optgroup');
            allGroup.label = 'Все модели';
            appendOptions(allGroup, restItems);
            selectEl.appendChild(allGroup);
        }
    } else {
        appendOptions(selectEl, sorted);
    }
    selectEl.value = selected && byId.has(selected) ? selected : '';
}

const VIDEO_MODEL_KEYWORDS = [
    'sora', 'kling', 'jimeng', 'veo', 'pika', 'runway', 'luma',
    'video', 'gen-3', 'minimax', 'cogvideo', 'mochi', 'seedance',
    'vidu', 'wan-ai', 'hunyuan', 'hailuo'
];

function isImageModel(modelId) {
    const mid = modelId.toLowerCase();
    for (const kw of VIDEO_MODEL_KEYWORDS) { if (mid.includes(kw)) return false; }
    if (mid.includes('vision') && mid.includes('preview')) return false;
    for (const kw of IMAGE_MODEL_KEYWORDS) { if (mid.includes(kw)) return true; }
    return false;
}

function isGeminiModel(modelId) {
    return /nano-banana|gemini|flash-image|imagen/i.test(String(modelId || ''));
}

function isGptImageModel(modelId) {
    return /(?:^|[/:_-])(?:gpt-image|chatgpt-image)(?:$|[-_./:\d])/i.test(String(modelId || '').trim());
}

function isDallEModel(modelId) {
    return /dall-e/i.test(String(modelId || ''));
}

function resolveOpenAIQuality(modelId, requestedQuality) {
    const model = String(modelId || '').trim();
    const q = String(requestedQuality || '').trim().toLowerCase();
    if (!q) return null;
    if (isGptImageModel(model)) {
        if (q === 'hd') return 'high';
        if (q === 'standard') return 'medium';
        if (['low', 'medium', 'high', 'auto'].includes(q)) return q;
        return null;
    }
    if (/dall-e-3/i.test(model)) {
        if (q === 'high' || q === 'hd') return 'hd';
        if (['standard', 'medium', 'low', 'auto'].includes(q)) return 'standard';
        return null;
    }
    if (/dall-e-2/i.test(model)) return null;
    return null;
}

function resolveOpenAISize(modelId, aspectRatio, configuredSize) {
    const model = String(modelId || '').trim();
    const isGpt = isGptImageModel(model);
    const isDallE3 = /dall-e-3/i.test(model);
    const isDallE2 = /dall-e-2/i.test(model);
    const ratioStr = String(aspectRatio || '').trim().toLowerCase();
    if (ratioStr === 'auto') return isGpt ? 'auto' : null;
    if (ratioStr && ratioStr !== 'random') {
        const [w, h] = ratioStr.split(':').map(Number);
        if (w > 0 && h > 0) {
            if (isDallE2) return '1024x1024';
            if (isDallE3) {
                if (w > h) return '1792x1024';
                if (w < h) return '1024x1792';
                return '1024x1024';
            }
            if (w > h) return '1536x1024';
            if (w < h) return '1024x1536';
            return '1024x1024';
        }
    }
    const size = String(configuredSize || '').trim().toLowerCase();
    if (isGpt) {
        if (size === '1792x1024') return '1536x1024';
        if (size === '1024x1792') return '1024x1536';
        if (['1024x1024', '1536x1024', '1024x1536', 'auto'].includes(size)) return size;
        if (!size || size === 'random') return 'auto';
        return '1024x1024';
    }
    if (isDallE3) {
        if (size === '1536x1024') return '1792x1024';
        if (size === '1024x1536') return '1024x1792';
        if (['1024x1024', '1792x1024', '1024x1792'].includes(size)) return size;
        return '1024x1024';
    }
    if (isDallE2) {
        if (['256x256', '512x512', '1024x1024'].includes(size)) return size;
        return '1024x1024';
    }
    return configuredSize || '';
}

function imageMimeExtension(mimeType = 'image/png') {
    const lower = String(mimeType || '').toLowerCase();
    if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
    if (lower.includes('webp')) return 'webp';
    return 'png';
}

function base64ToImageBlob(base64, mimeType = 'image/png') {
    const clean = String(base64 || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
    const bin = atob(clean);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mimeType || 'image/png' });
}

function isNonRetryableOpenAIRefusal(text) {
    return /content_policy|safety|moderation|billing|insufficient_quota|invalid_api_key|unauthorized/i.test(String(text || ''));
}

function isEndpointFallbackError(error, statuses = [400, 404, 405, 422]) {
    const msg = String(error?.message || error || '');
    if (isNonRetryableOpenAIRefusal(msg)) return false;
    if (/No image data in chat\/completions response/i.test(msg)) return true;
    const match = msg.match(/API Error \((\d{3})\)/i);
    if (!match) return false;
    return statuses.includes(Number(match[1]));
}

function providerSupportsImageRefs(settings = null) {
    const s = settings || (typeof getSettings === 'function' ? getSettings() : {});
    const apiType = String(s?.apiType || '').trim();
    if (!apiType) return false;
    if (apiType === 'novelai' || apiType === 'novelai-direct') return false;
    if (apiType === 'naistera') {
        const model = typeof normalizeNaisteraModel === 'function'
            ? normalizeNaisteraModel(s.naisteraModel)
            : String(s.naisteraModel || '').trim();
        if (!model) return true;
        if (typeof isNaisteraNovelAIModel === 'function' ? isNaisteraNovelAIModel(model) : /novelai/i.test(model)) return false;
        const info = typeof getNaisteraModelInfo === 'function' ? getNaisteraModelInfo(model) : null;
        if (info && info.references === false) return false;
        if (typeof naisteraNoRefModels !== 'undefined' && naisteraNoRefModels.has(model)) return false;
        return true;
    }
    const isCloseRouter = apiType === 'closerouter'
        || (typeof isCloseRouterEndpoint === 'function' && isCloseRouterEndpoint(s.endpoint) && ['openai', 'openai-chat', 'gemini'].includes(apiType));
    if (isCloseRouter) {
        const model = typeof closeRouterModelId === 'function' ? closeRouterModelId(s.model) : String(s.model || '').trim();
        if (isDallEModel(model)) return false;
        if (typeof closeRouterTextOnlyModels !== 'undefined' && closeRouterTextOnlyModels.has(model)) return false;
        return true;
    }
    if (apiType === 'gemini' || apiType === 'openai-chat') return true;
    if (apiType === 'openai') {
        const model = String(s.model || '').trim();
        if (isDallEModel(model)) return false;
        if (isGptImageModel(model)) return true;
        if (isGeminiModel(model)) return true;
        if (typeof isRouterEndpoint === 'function' && isRouterEndpoint(s.endpoint)) return true;
        return false;
    }
    return false;
}

function buildGeminiRequestCandidates(baseUrl, model, apiKey) {
    const clean = baseUrl.replace(/\/$/, '');
    const lower = clean.toLowerCase();
    const cleanApiKey = normalizeApiKey(apiKey);

    if (lower.includes('googleapis.com')) {
        return [{
            url: `${clean}/v1beta/models/${model}:generateContent`,
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': cleanApiKey,
            }
        }];
    }

    const candidates = [];
    const pushCandidate = (url) => {
        if (!candidates.some(candidate => candidate.url === url)) {
            candidates.push({
                url,
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${cleanApiKey}`
                }
            });
        }
    };

    if (/\/v1beta$/i.test(clean)) {
        pushCandidate(`${clean}/models/${model}:generateContent`);
        pushCandidate(`${clean.replace(/\/v1beta$/i, '')}/v1/models/${model}:generateContent`);
    } else if (/\/v1$/i.test(clean)) {
        pushCandidate(`${clean.replace(/\/v1$/i, '')}/v1beta/models/${model}:generateContent`);
        pushCandidate(`${clean}/models/${model}:generateContent`);
    } else {
        pushCandidate(`${clean}/v1beta/models/${model}:generateContent`);
        pushCandidate(`${clean}/v1/models/${model}:generateContent`);
        pushCandidate(`${clean}/models/${model}:generateContent`);
    }

    return candidates;
}

function normalizeOpenAIBaseUrl(endpoint) {
    return (endpoint || '').trim().replace(/\/+$/, '').replace(/\/v1$/i, '');
}

function buildOpenAIUrl(endpoint, path) {
    const cleanPath = String(path || '').replace(/^\/+/, '');
    return `${normalizeOpenAIBaseUrl(endpoint)}/v1/${cleanPath}`;
}

function isRouterEndpoint(endpoint) {
    const lower = (endpoint || '').toLowerCase();
    return lower.includes('closerouter') || lower.includes('openrouter') || lower.includes('rout.my');
}

function isLiteRouterEndpoint(endpoint) {
    try {
        const hostname = new URL(String(endpoint || '').trim()).hostname.toLowerCase();
        return hostname === 'literouter.com' || hostname.endsWith('.literouter.com');
    } catch (_) {
        return /literouter[.]com/i.test(String(endpoint || '').trim());
    }
}

function normalizeApiKey(apiKey) {
    return String(apiKey ?? '')
        .trim()
        .replace(/^['"]|['"]$/g, '')
        .replace(/^Bearer\s+/i, '')
        .replace(/\s+/g, '')
        .trim();
}

function buildAuthHeaders(apiKey, extra = {}) {
    return {
        ...extra,
        'Authorization': `Bearer ${normalizeApiKey(apiKey)}`
    };
}

function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
}

// ============================================================
// SETTINGS
// ============================================================

function getSettings() {
    const context = SillyTavern.getContext();
    if (!context.extensionSettings[MODULE_NAME]) {
        context.extensionSettings[MODULE_NAME] = structuredClone(defaultSettings);
    }
    const s = context.extensionSettings[MODULE_NAME];
    if (s.apiType === 'novelai-custom') s.apiType = 'novelai-direct';
    if (!Object.hasOwn(s, 'promptGenSource')) {
        s.promptGenSource = (String(s.promptGenEndpoint || '').trim() || String(s.promptGenApiKey || '').trim()) ? 'custom' : 'tavern';
    }
    if (!Object.hasOwn(s, 'novelaiSize') && (Object.hasOwn(s, 'novelaiWidth') || Object.hasOwn(s, 'novelaiHeight'))) {
        const matched = findNovelAIPresetForDimensions(s.novelaiWidth, s.novelaiHeight);
        s.novelaiSize = matched ? matched.size : 'custom';
        s.novelaiAspectRatio = matched ? matched.aspectRatio : '2:3';
    }
    for (const key of Object.keys(defaultSettings)) {
        if (!Object.hasOwn(s, key)) {
            s[key] = defaultSettings[key];
        }
    }
    if (!['tavern', 'tavern-profile', 'custom'].includes(s.promptGenSource)) s.promptGenSource = 'tavern';
    s.promptGenProfileId = String(s.promptGenProfileId || '');
    if (!s.recentModels || typeof s.recentModels !== 'object' || Array.isArray(s.recentModels)) s.recentModels = {};
    if (!NOVELAI_SIZE_TIERS.some(([id]) => id === s.novelaiSize)) s.novelaiSize = 'normal';
    if (s.novelaiAspectRatio !== 'random' && !NOVELAI_ASPECT_RATIOS.includes(s.novelaiAspectRatio)) s.novelaiAspectRatio = '2:3';
    const rescaleNum = Number(s.novelaiCfgRescale);
    s.novelaiCfgRescale = Number.isFinite(rescaleNum) ? Math.min(1, Math.max(0, rescaleNum)) : 0;
    if (!s.characterReferenceLibrary || typeof s.characterReferenceLibrary !== 'object') {
        s.characterReferenceLibrary = { characters: {}, users: {} };
    }
    if (!s.characterReferenceLibrary.characters || typeof s.characterReferenceLibrary.characters !== 'object') {
        s.characterReferenceLibrary.characters = {};
    }
    if (!s.characterReferenceLibrary.users || typeof s.characterReferenceLibrary.users !== 'object') {
        s.characterReferenceLibrary.users = {};
    }
    // Migrate wardrobe items without description or category
    for (const item of (s.wardrobeItems || [])) {
        if (!Object.hasOwn(item, 'description')) item.description = '';
        if (!Object.hasOwn(item, 'category')) item.category = 'full';
    }
    if (!Array.isArray(s.makeupItems)) s.makeupItems = [];
    if (!Array.isArray(s.accessoryItems)) s.accessoryItems = [];
    if (!Array.isArray(s.activeAccessoriesChar)) s.activeAccessoriesChar = [];
    if (!Array.isArray(s.activeAccessoriesUser)) s.activeAccessoriesUser = [];
    if (s.activeMakeupChar && !s.makeupItems.some(i => i?.id === s.activeMakeupChar && i.target === 'char')) s.activeMakeupChar = null;
    if (s.activeMakeupUser && !s.makeupItems.some(i => i?.id === s.activeMakeupUser && i.target === 'user')) s.activeMakeupUser = null;
    s.activeAccessoriesChar = s.activeAccessoriesChar.filter(id => s.accessoryItems.some(i => i?.id === id && i.target === 'char'));
    s.activeAccessoriesUser = s.activeAccessoriesUser.filter(id => s.accessoryItems.some(i => i?.id === id && i.target === 'user'));
    if (typeof s.promptGenAutoTemperature !== 'boolean') s.promptGenAutoTemperature = true;
    if (!s.promptGenModelTemperatures || typeof s.promptGenModelTemperatures !== 'object' || Array.isArray(s.promptGenModelTemperatures)) {
        s.promptGenModelTemperatures = {};
    }
    if (!s.activeWardrobeRpg || typeof s.activeWardrobeRpg !== 'object' || Array.isArray(s.activeWardrobeRpg)) s.activeWardrobeRpg = {};
    if (!Array.isArray(s.npcFolders)) s.npcFolders = [];
    s.npcFolders = s.npcFolders.filter(folder => folder && typeof folder.id === 'string' && typeof folder.name === 'string');
    if (typeof s.studioButtonVisible !== 'boolean') s.studioButtonVisible = true;
    if (typeof s.studioShowMetaBadge !== 'boolean') s.studioShowMetaBadge = true;
    if (typeof s.studioConfirmDelete !== 'boolean') s.studioConfirmDelete = true;
    if (!Array.isArray(s.studioCustomTemplates) || s.studioCustomTemplates === defaultSettings.studioCustomTemplates) s.studioCustomTemplates = [];
    if (!s.studioRewriteContext || typeof s.studioRewriteContext !== 'object' || Array.isArray(s.studioRewriteContext) || s.studioRewriteContext === defaultSettings.studioRewriteContext) s.studioRewriteContext = {};
    if (!['chat', 'custom'].includes(s.studioRewriteBackend)) s.studioRewriteBackend = 'chat';
    s.studioRewriteModel = String(s.studioRewriteModel || '');
    if (!s.studioPresetRuleByName || typeof s.studioPresetRuleByName !== 'object' || Array.isArray(s.studioPresetRuleByName) || s.studioPresetRuleByName === defaultSettings.studioPresetRuleByName) s.studioPresetRuleByName = {};
    if (!s.npcFolderCollapsed || typeof s.npcFolderCollapsed !== 'object' || Array.isArray(s.npcFolderCollapsed)) s.npcFolderCollapsed = {};
    if (typeof s.npcUnfiledCollapsed !== 'boolean') s.npcUnfiledCollapsed = false;
    if (!Array.isArray(s.fullPresets)) s.fullPresets = [];
    if (s.activeFullPresetId && !s.fullPresets.some(p => p.id === s.activeFullPresetId)) s.activeFullPresetId = null;
    if (!Array.isArray(s.styleGalleryItems)) s.styleGalleryItems = [];
    if (!Array.isArray(s.activeStyleIds)) s.activeStyleIds = [];
    for (const item of s.styleGalleryItems) {
        ensureStyleGalleryItemDefaults(item);
    }
    s.activeStyleIds = s.activeStyleIds.filter(id => s.styleGalleryItems.some(item => item.id === id));
    if (!Array.isArray(s.negativeGalleryItems)) s.negativeGalleryItems = [];
    for (const item of s.negativeGalleryItems) ensureNegativeGalleryItemDefaults(item);
    if (s.activeNegativeId && !s.negativeGalleryItems.some(item => item.id === s.activeNegativeId)) s.activeNegativeId = '';
    if (!Array.isArray(s.promptInstructionItems)) s.promptInstructionItems = [];
    for (const item of s.promptInstructionItems) ensurePromptInstructionDefaults(item);
    if (!s.promptInstructionItems.some(item => item.id === s.activePromptInstructionId)) s.activePromptInstructionId = 'builtin-image';
    if (!Number.isFinite(Number(s.promptGenMaxTokens))) s.promptGenMaxTokens = 4000;
    if (!Number.isFinite(Number(s.promptGenTemperature))) s.promptGenTemperature = 0.7;
    // «Авто» became on by default (prompt + picture after every reply): switch it on once for existing settings too.
    if (!s.promptAutoDefaultApplied) { s.promptAutoGenerate = true; s.promptAutoDefaultApplied = true; }
    // Move previous default NovelAI outfit prompts (that still allowed fabric/texture tags) to the texture-free default.
    if (String(s.wardrobeDescPromptNovelAI || '').startsWith('List ONLY the clothing in this picture as Danbooru-style tags')
        || String(s.wardrobeDescPromptNovelAI || '').includes('ribbed sweater, cardigan, jacket, leather jacket')) {
        s.wardrobeDescPromptNovelAI = defaultSettings.wardrobeDescPromptNovelAI;
    }
        for (const npc of (s.npcReferences || [])) {
        ensureNpcDefaults(npc);

        // миграция старого одиночного outfit -> новый массив outfits
        if (npc.outfit && npc.outfits.length === 0) {
            npc.outfits.push({
                id: 'npc_outfit_legacy_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8),
                name: 'Current Outfit',
                imageData: null,
                description: npc.outfit,
                createdAt: Date.now()
            });
            npc.activeOutfitId = npc.outfits[0].id;
        }
    }
    return s;
}

function saveSettings() {
    const context = SillyTavern.getContext();
    syncActivePresetFromSettings(context.extensionSettings?.[MODULE_NAME]);
    context.saveSettingsDebounced();
    // Switching between NovelAI and Nano Banana (API, model or preset) shows / hides the prompt blocks.
    if (typeof checkPromptPanelMode === 'function') checkPromptPanelMode();
}

function normalizeNaisteraModel(model) {
    return String(model || '').trim();
}

function isNaisteraNovelAIModel(model) {
    return /^novelai(?:-|$)/i.test(normalizeNaisteraModel(model));
}

function normalizeNaisteraCharacterDescriptionsMode(value) {
    return ['none', 'as-is', 'character-prompt'].includes(value) ? value : 'as-is';
}

function normalizeNaisteraEndpoint(endpoint) {
    const value = String(endpoint || '').trim().replace(/\/+$/, '');
    if (!value) return 'https://naistera.org';
    return value.replace(/\/api\/(?:generate|models)$/i, '');
}

function normalizeEndpointForProviderSwitch(apiType, endpoint) {
    const current = String(endpoint || '').trim().replace(/\/+$/, '').toLowerCase();
    const knownDefaults = new Set([
        'https://api.openai.com',
        'https://generativelanguage.googleapis.com',
        'https://naistera.org',
    ]);
    if (apiType === 'naistera' && (!current || knownDefaults.has(current))) {
        return 'https://naistera.org';
    }
    if (apiType !== 'naistera' && current === 'https://naistera.org') {
        return '';
    }
    return endpoint;
}

function formatNaisteraDescription(value) {
    if (!value) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'object') {
        if (value.charName || value.description) {
            return `[CLOTHING: ${value.charName || 'Character'} is wearing: ${value.description || ''}]`;
        }
        return Object.values(value).filter(Boolean).join(' ');
    }
    return String(value);
}

// ============================================================
// CHARACTER PROFILES V2 (replaces characterReferenceLibrary)
// ============================================================

function makeProfileRefId() {
    return `ref_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function makeCharacterProfile(raw = {}) {
    const rpgCharacters = Array.isArray(raw.rpgCharacters) ? raw.rpgCharacters : [];
    const appearances = descriptionPair(raw.appearances, raw.appearance);
    // Own refs uploaded for this bot / persona: a list to pick from. The chosen one replaces the main avatar.
    const customAvatars = (Array.isArray(raw.customAvatars) ? raw.customAvatars : [])
        .map(item => ({
            id: String(item?.id || makeProfileRefId()),
            name: String(item?.name || '').trim().slice(0, 60),
            data: String(item?.data || ''),
        }))
        .filter(item => item.data);
    const customAvatarData = String(raw.customAvatarData || '');
    // Bot only: the card whose picture was picked in the list of characters (its name and card text are used too).
    const pickedCharacter = String(raw.pickedCharacter || '').trim();
    let customAvatarId = String(raw.customAvatarId || '');
    // Older profiles kept a single uploaded ref: it becomes the first item of the list.
    if (customAvatarData && !pickedCharacter && !customAvatars.some(item => item.data === customAvatarData)) {
        customAvatarId = makeProfileRefId();
        customAvatars.unshift({ id: customAvatarId, name: 'Реф', data: customAvatarData });
    }
    if (customAvatarId && !customAvatars.some(item => item.id === customAvatarId)) {
        customAvatarId = customAvatars.find(item => item.data === customAvatarData)?.id || '';
    }
    return {
        avatarSource: raw.avatarSource === 'custom' ? 'custom' : 'card',
        customAvatarData,
        customAvatars,
        customAvatarId,
        pickedCharacter,
        // Two appearances (text / NovelAI tags); `appearance` is the one for the current image API.
        appearances,
        appearance: pickDescription(appearances, imageApiDescFormat()),
        // Extra names to look for in the image prompt (e.g. "Ivan, Vanya, Petrov"), comma-separated.
        aliases: String(raw.aliases || '').trim(),
        // «Описать по аватарке» also reads the card / persona description.
        describeWithCard: Boolean(raw.describeWithCard),
        rpgMode: Boolean(raw.rpgMode),
        rpgCharacters: rpgCharacters.map(char => ({
            id: String(char?.id || `rpg_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`),
            name: String(char?.name || '').trim(),
            avatarData: String(char?.avatarData || ''),
            appearance: String(char?.appearance || '').trim(),
        })).filter(char => char.name),
    };
}

function getCharacterProfile(kind, key, settings = getSettings(), create = false) {
    if (!settings.characterProfiles || typeof settings.characterProfiles !== 'object') {
        settings.characterProfiles = { characters: {}, users: {} };
    }
    const bucket = kind === 'user' ? settings.characterProfiles.users : settings.characterProfiles.characters;
    const normalizedKey = String(key || '').trim();
    if (!normalizedKey) return null;
    
    if (!bucket[normalizedKey] && create) {
        bucket[normalizedKey] = makeCharacterProfile();
    }
    if (!bucket[normalizedKey]) return null;
    // Normalize in place: the settings UI keeps a reference to this object, a fresh copy would drop its edits.
    const stored = bucket[normalizedKey];
    return Object.assign(stored, makeCharacterProfile(stored));
}

function migrateOldCharacterLibrary(settings = getSettings()) {
    if (settings._characterProfilesMigrated) return;
    
    const oldLib = settings.characterReferenceLibrary;
    if (!oldLib || typeof oldLib !== 'object') {
        settings._characterProfilesMigrated = true;
        return;
    }
    
    if (!settings.characterProfiles) settings.characterProfiles = { characters: {}, users: {} };
    
    // Migrate all user entries
    for (const [key, entry] of Object.entries(oldLib.users || {})) {
        if (!settings.characterProfiles.users[key]) {
            settings.characterProfiles.users[key] = {
                avatarSource: entry?.primary?.imageData ? 'custom' : 'card',
                customAvatarData: String(entry?.primary?.imageData || ''),
                appearance: String(entry?.primary?.description || '').trim(),
                rpgMode: false,
                rpgCharacters: [],
            };
        }
    }
    
    // Migrate all character entries
    for (const [key, entry] of Object.entries(oldLib.characters || {})) {
        if (!settings.characterProfiles.characters[key]) {
            settings.characterProfiles.characters[key] = {
                avatarSource: entry?.primary?.imageData ? 'custom' : 'card',
                customAvatarData: String(entry?.primary?.imageData || ''),
                appearance: String(entry?.primary?.description || '').trim(),
                rpgMode: false,
                rpgCharacters: [],
            };
        }
    }
    
    settings._characterProfilesMigrated = true;
    saveSettings();
    iigLog('INFO', 'Migrated old character library to profiles v2');
}


function addRpgCharacter(name, avatarData = '', appearance = '') {
    const settings = getSettings();
    const context = SillyTavern.getContext();
    const key = getCurrentCharacterLibraryKey();
    const profile = getCharacterProfile('char', key, settings, true);
    
    const normalized = String(name || '').trim();
    if (!normalized) throw new Error('Имя персонажа не может быть пустым');
    
    const exists = profile.rpgCharacters.some(
        char => char.name.toLowerCase() === normalized.toLowerCase()
    );
    if (exists) throw new Error(`Персонаж "${normalized}" уже существует`);
    
    const newChar = {
        id: `rpg_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
        name: normalized,
        avatarData: String(avatarData || ''),
        appearance: String(appearance || '').trim(),
    };
    
    profile.rpgCharacters.push(newChar);
    saveSettings();
    return newChar.id;
}

function removeRpgCharacter(charId) {
    const settings = getSettings();
    const key = getCurrentCharacterLibraryKey();
    const profile = getCharacterProfile('char', key, settings, false);
    if (!profile) return;
    
    profile.rpgCharacters = profile.rpgCharacters.filter(char => char.id !== charId);
    // Outfits of a removed RPG character are unreachable from any tab, so drop them with it.
    if (settings.activeWardrobeRpg) delete settings.activeWardrobeRpg[charId];
    if (Array.isArray(settings.wardrobeItems)) {
        const removed = settings.wardrobeItems.filter(item => item.target === `rpg:${charId}`);
        settings.wardrobeItems = settings.wardrobeItems.filter(item => item.target !== `rpg:${charId}`);
        if (typeof deleteWardrobeFilesOf === 'function') deleteWardrobeFilesOf(removed, settings);
    }
    saveSettings();
    if (typeof updateWardrobeInjection === 'function') updateWardrobeInjection();
}

function updateRpgCharacter(charId, updates = {}) {
    const settings = getSettings();
    const key = getCurrentCharacterLibraryKey();
    const profile = getCharacterProfile('char', key, settings, false);
    if (!profile) throw new Error('Профиль не найден');
    
    const char = profile.rpgCharacters.find(c => c.id === charId);
    if (!char) throw new Error('Персонаж не найден');
    
    if (updates.name !== undefined) char.name = String(updates.name || '').trim();
    if (updates.avatarData !== undefined) char.avatarData = String(updates.avatarData || '');
    if (updates.appearance !== undefined) char.appearance = String(updates.appearance || '').trim();
    
    saveSettings();
}

async function collectCharacterProfileReferences(kind, settings = getSettings()) {
    migrateOldCharacterLibrary(settings);
    
    const entity = getCurrentLibraryEntity(kind, settings);
    const profile = getCharacterProfile(kind, entity.key, settings, false);
    
    if (!profile) return { refs: [], descriptions: [], names: [], appearance: '', hasPrimary: false };
    
    const refs = [];
    const descriptions = [];
    
    // Add appearance description
    if (profile.appearance) {
        const label = kind === 'user' ? 'USER' : `CHARACTER "${entity.title}"`;
        descriptions.push(`[${label} APPEARANCE]: ${profile.appearance}`);
    }
    
    // Add custom avatar if selected
    if (profile.avatarSource === 'custom' && profile.customAvatarData) {
        refs.push({
            data: profile.customAvatarData,
            mimeType: detectMimeType(profile.customAvatarData),
            name: entity.title,
            description: profile.appearance,
            type: 'face',
        });
    }
    
    return {
        refs,
        descriptions,
        names: splitNameList(profile.aliases),
        appearance: profile.appearance || '',
        hasPrimary: profile.avatarSource === 'custom' && Boolean(profile.customAvatarData),
    };
}

async function collectRpgCharacterReferences(prompt, settings = getSettings()) {
    migrateOldCharacterLibrary(settings);
    
    const context = SillyTavern.getContext();
    const key = getCurrentCharacterLibraryKey();
    const profile = getCharacterProfile('char', key, settings, false);
    
    if (!profile || !profile.rpgMode || profile.rpgCharacters.length === 0) {
        return { refs: [], descriptions: [], outfits: [], people: [] };
    }
    
    const refs = [];
    const descriptions = [];
    const people = [];
    // Active wardrobe outfits of RPG characters mentioned in the prompt
    const outfits = [];
    
    for (const char of profile.rpgCharacters) {
        if (!char.name) continue;
        if (!namesAppearInPrompt([char.name], prompt)) continue;
        
        const outfitId = settings.activeWardrobeRpg?.[char.id];
        const outfit = outfitId ? (settings.wardrobeItems || []).find(i => i.id === outfitId) : null;
        if (outfit) outfits.push({ name: char.name, outfit });
        
        if (char.appearance) {
            descriptions.push(`[RPG CHARACTER "${char.name}" APPEARANCE]: ${char.appearance}`);
        }
        people.push({ name: char.name, names: [char.name], appearance: char.appearance || '' });
        
        if (char.avatarData) {
            refs.push({
                data: char.avatarData,
                mimeType: detectMimeType(char.avatarData),
                name: char.name,
                description: char.appearance,
                type: 'face',
            });
        }
    }
    
    return { refs, descriptions, outfits, people };
}

function getCharacterLibraryKey(character, index = 0) {
    const avatar = String(character?.avatar || '').trim();
    if (avatar) return `avatar:${avatar}`;
    const name = String(character?.name || '').trim();
    return name ? `name:${name}` : `character:${index}`;
}

function getCurrentCharacterLibraryKey() {
    const context = SillyTavern.getContext();
    const id = context.characterId;
    return getCharacterLibraryKey(context.characters?.[id], id);
}

function getCurrentUserLibraryKey(settings = getSettings()) {
    return `avatar:${String(settings.userAvatarFile || 'default').trim() || 'default'}`;
}

function makeCharacterLibraryEntry(raw = {}) {
    const primary = raw.primary && typeof raw.primary === 'object' ? raw.primary : {};
    const appearanceItems = Array.isArray(raw.appearanceItems) ? raw.appearanceItems : [];
    return {
        displayName: String(raw.displayName || '').trim(),
        primary: {
            enabled: primary.enabled !== false,
            imageData: String(primary.imageData || ''),
            description: String(primary.description || '').trim(),
        },
        appearanceItems: appearanceItems.map((item, index) => ({
            id: String(item?.id || `appearance_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 7)}`),
            type: item?.type === 'image' ? 'image' : 'text',
            enabled: item?.enabled !== false,
            imageData: String(item?.imageData || ''),
            description: String(item?.description || '').trim(),
        })).filter(item => item.type === 'text' || item.imageData),
    };
}

function getCharacterLibraryEntry(kind, key, settings = getSettings(), create = false) {
    const bucket = kind === 'user'
        ? settings.characterReferenceLibrary.users
        : settings.characterReferenceLibrary.characters;
    const normalizedKey = String(key || '').trim();
    if (!normalizedKey) return null;
    if (!bucket[normalizedKey] && create) {
        bucket[normalizedKey] = makeCharacterLibraryEntry();
    }
    if (!bucket[normalizedKey]) return null;
    bucket[normalizedKey] = makeCharacterLibraryEntry(bucket[normalizedKey]);
    return bucket[normalizedKey];
}

/**
 * The persona chosen in the extension (Персонажи → Профили), not the one active in SillyTavern:
 * its name and description are used for names, «+ описание карточки», the prompt model and name search.
 */
function getExtensionPersona(settings = getSettings()) {
    const context = SillyTavern.getContext();
    const power = context.powerUserSettings || {};
    const file = String(settings.userAvatarFile || '').trim();
    const name = String((file && power.personas?.[file]) || context.name1 || 'User').trim();
    let description = '';
    if (file && power.persona_descriptions?.[file]) description = String(power.persona_descriptions[file]?.description || '');
    else if (!file) description = String(power.persona_description || '');
    return { file, name, description };
}

/**
 * The bot as set up in the extension: the chat's character, or the card whose picture was picked for it
 * in the profile (then that card's name and description are used for names and «+ описание карточки»).
 */
function getExtensionCharacter(settings = getSettings()) {
    const context = SillyTavern.getContext();
    const current = context.characters?.[context.characterId];
    if (!current) return null;
    const profile = getCharacterProfile('char', getCurrentCharacterLibraryKey(), settings);
    const pickedFile = profile?.avatarSource === 'custom' ? profile.pickedCharacter : '';
    const picked = pickedFile ? (context.characters || []).find(character => character?.avatar === pickedFile) : null;
    const owner = picked || current;
    return {
        name: String(owner.name || owner.avatar || 'Character').trim(),
        chatName: String(current.name || '').trim(),
        description: String(owner.description || ''),
        picked: Boolean(picked),
    };
}

/** {{user}} / {{char}} in a card text, filled with the extension's persona and bot. */
function fillCardMacros(raw, settings = getSettings()) {
    const context = SillyTavern.getContext();
    let text = String(raw || '').replace(/\{\{user\}\}/gi, getExtensionPersona(settings).name);
    const owner = getExtensionCharacter(settings);
    if (owner) text = text.replace(/\{\{char\}\}/gi, owner.name);
    return typeof context.substituteParams === 'function' ? context.substituteParams(text) : text;
}

function getCurrentLibraryEntity(kind, settings = getSettings()) {
    if (kind === 'user') {
        const key = getCurrentUserLibraryKey(settings);
        return { key, title: getExtensionPersona(settings).name || settings.userAvatarFile || 'User' };
    }
    const context = SillyTavern.getContext();
    const character = context.characters?.[context.characterId];
    return {
        key: getCurrentCharacterLibraryKey(),
        title: character?.name || character?.avatar || 'Character',
    };
}

function readLibraryFileAsBase64(file) {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
        reader.onerror = reject;
        reader.readAsDataURL(file);
    });
}

// ============================================================
// FETCH FUNCTIONS
// ============================================================

async function fetchModels() {
    const settings = getSettings();
    if (['novelai', 'novelai-direct'].includes(settings.apiType)) return NOVELAI_MODELS.map(([id]) => id);
    if (settings.apiType === 'naistera') {
        return await fetchNaisteraModels();
    }
    if (!settings.endpoint || !settings.apiKey) return [];
    const url = buildOpenAIUrl(settings.endpoint, 'models');
    try {
        const response = await fetch(url, {
            method: 'GET',
            headers: buildAuthHeaders(settings.apiKey)
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        const ids = (data.data || []).map(m => m.id).filter(Boolean);
        if (settings.apiType === 'openai-chat' || isRouterEndpoint(settings.endpoint)) {
            const filtered = ids.filter(id => isImageModel(id) || /vision|gemini|imagen|flux|image|draw|paint|gpt-4o/i.test(id));
            return filtered.length > 0 ? filtered : ids;
        }
        const filtered = ids.filter(id => isImageModel(id));
        return filtered.length > 0 ? filtered : ids;
    } catch (error) {
        toastr.error(`Ошибка загрузки моделей: ${error.message}`, 'Генерация картинок');
        return [];
    }
}

let naisteraModelCatalog = new Map();

async function fetchNaisteraModels() {
    const settings = getSettings();
    const endpoint = normalizeNaisteraEndpoint(settings.endpoint);
    const headers = { Accept: 'application/json' };
    if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;

    const response = await fetch(`${endpoint}/api/models`, { method: 'GET', headers });
    if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(`Naistera /api/models ${response.status}: ${String(detail).slice(0, 500)}`);
    }

    const payload = await response.json();
    const models = (Array.isArray(payload?.models) ? payload.models : [])
        .filter(model => model?.id && model.visible !== false && model.deprecated !== true)
        .map(model => ({
            id: String(model.id),
            name: String(model.name || model.id),
            references: model.references !== false,
            negativePrompt: model.negative_prompt === true,
            available: model.available !== false,
            quota: model.quota && typeof model.quota === 'object' ? model.quota : null,
            parameters: model.parameters && typeof model.parameters === 'object' ? model.parameters : null,
        }));

    naisteraModelCatalog = new Map(models.map(model => [model.id, model]));
    iigLog('INFO', `Naistera models loaded: ${models.length}`);
    return models.map(model => model.id);
}

function formatNaisteraModelLabel(id) {
    const info = naisteraModelCatalog.get(id);
    if (!info) return id;
    const base = String(info.name || id);
    if (info.available === false) return `${base} (нет доступа)`;
    const q = info.quota;
    if (q && Number.isFinite(Number(q.remaining)) && Number.isFinite(Number(q.limit)) && Number(q.limit) > 0) {
        return `${base} (${Number(q.remaining)}/${Number(q.limit)})`;
    }
    return base;
}

async function fetchUserAvatars() {
    try {
        const context = SillyTavern.getContext();
        const response = await fetch('/api/avatars/get', {
            method: 'POST',
            headers: context.getRequestHeaders(),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const payload = await response.json();
        const avatars = Array.isArray(payload)
            ? payload
            : Array.isArray(payload?.avatars)
                ? payload.avatars
                : Array.isArray(payload?.files)
                    ? payload.files
                    : [];
        return avatars.map(avatar => String(avatar || '').trim()).filter(Boolean);
    } catch (error) {
        console.error('[IIG] Failed to fetch user avatars:', error);
        return [];
    }
}

async function fetchDescriptionModels() {
    const settings = getSettings();
    const endpoint = settings.wardrobeDescEndpoint || settings.endpoint;
    const apiKey = settings.wardrobeDescApiKey || settings.apiKey;
    if (!endpoint || !apiKey) return [];
    const url = buildOpenAIUrl(endpoint, 'models');
    try {
        const response = await fetch(url, {
            method: 'GET',
            headers: buildAuthHeaders(apiKey)
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        return (data.data || []).filter(m => !isImageModel(m.id)).map(m => m.id);
    } catch (error) {
        toastr.error(`Ошибка загрузки текстовых моделей: ${error.message}`, 'Генерация картинок');
        return [];
    }
}

function extractChatCompletionText(result, label = 'Model') {
    const choice = result?.choices?.[0];
    if (choice?.finish_reason === 'length') {
        iigLog('WARN', `${label}: ответ оборван по лимиту max_tokens (finish_reason=length)`);
    }
    const content = choice?.message?.content;
    if (Array.isArray(content)) {
        return content.map(part => (typeof part === 'string' ? part : part?.text || '')).join('').trim();
    }
    return String(content || '').trim();
}

function getSillyTavernConnectionProfiles(context = SillyTavern.getContext()) {
    try {
        const supported = context?.ConnectionManagerRequestService?.getSupportedProfiles?.();
        if (Array.isArray(supported) && supported.length > 0) {
            return supported.filter(p => p && p.id && p.name);
        }
    } catch (_) { /* Connection Manager disabled or unavailable */ }
    const raw = context?.extensionSettings?.connectionManager?.profiles;
    return Array.isArray(raw) ? raw.filter(p => p && p.id && p.name) : [];
}

function buildTavernStatusRequestBody(context, profile = null) {
    if (!profile) {
        const o = context?.chatCompletionSettings || {};
        if (!o.chat_completion_source) return null;
        return {
            chat_completion_source: o.chat_completion_source,
            custom_url: o.custom_url,
            custom_include_headers: o.custom_include_headers,
            reverse_proxy: o.reverse_proxy,
            proxy_password: o.proxy_password,
            pollinations_endpoint: o.pollinations_endpoint,
            azure_base_url: o.azure_base_url,
            azure_deployment_name: o.azure_deployment_name,
            azure_api_version: o.azure_api_version,
        };
    }
    const apiMap = context?.CONNECT_API_MAP?.[profile.api];
    if (!apiMap || apiMap.selected !== 'openai' || !apiMap.source) return null;
    const body = {
        chat_completion_source: apiMap.source,
        secret_id: profile['secret-id'],
        custom_url: profile['api-url'],
    };
    const proxies = context?.chatCompletionSettings?.proxies;
    if (profile.proxy && Array.isArray(proxies)) {
        const proxyPreset = proxies.find(p => p && p.name === profile.proxy);
        if (proxyPreset?.url) {
            body.reverse_proxy = proxyPreset.url;
            if (proxyPreset.password) body.proxy_password = proxyPreset.password;
        }
    }
    return body;
}

function extractModelIdsFromStatusPayload(payload) {
    const rawList = Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.data?.data)
            ? payload.data.data
            : Array.isArray(payload?.models)
                ? payload.models
                : [];
    const ids = [];
    const seen = new Set();
    for (const entry of rawList) {
        const id = typeof entry === 'string' ? entry : String(entry?.id || entry?.name || '').trim();
        if (!id || seen.has(id) || isImageModel(id)) continue;
        seen.add(id);
        ids.push(id);
    }
    return ids;
}

async function fetchPromptGenerationModels() {
    const settings = getSettings();
    const source = settings.promptGenSource || 'tavern';
    if (source === 'custom') {
        const endpoint = settings.promptGenEndpoint || settings.endpoint;
        const apiKey = settings.promptGenApiKey || settings.apiKey;
        if (!endpoint || !apiKey) return [];
        const response = await fetch(buildOpenAIUrl(endpoint, 'models'), {
            method: 'GET',
            headers: buildAuthHeaders(apiKey),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        return extractModelIdsFromStatusPayload(data);
    }

    const context = SillyTavern.getContext();
    let profile = null;
    if (source === 'tavern-profile') {
        const profileId = String(settings.promptGenProfileId || '').trim();
        if (!profileId) throw new Error('Выберите профиль подключения SillyTavern');
        profile = getSillyTavernConnectionProfiles(context).find(p => p.id === profileId) || null;
        if (!profile) throw new Error('Выбранный профиль подключения SillyTavern не найден');
    }

    const statusBody = buildTavernStatusRequestBody(context, profile);
    let ids = [];
    if (statusBody) {
        const headers = typeof context?.getRequestHeaders === 'function'
            ? context.getRequestHeaders()
            : { 'Content-Type': 'application/json' };
        const response = await fetch('/api/backends/chat-completions/status', {
            method: 'POST',
            headers,
            body: JSON.stringify(statusBody),
        });
        if (response.ok) {
            const data = await response.json().catch(() => null);
            ids = extractModelIdsFromStatusPayload(data);
        }
    }

    if (ids.length === 0 && source === 'tavern' && typeof document !== 'undefined') {
        const src = context?.chatCompletionSettings?.chat_completion_source || '';
        const domSelect = document.querySelector(`#model_${src}_select, #custom_model_id`);
        if (domSelect && domSelect.options) {
            ids = Array.from(domSelect.options).map(opt => String(opt.value || '').trim()).filter(id => id && !isImageModel(id));
        }
    }
    if (ids.length === 0) {
        const fallbackModel = profile?.model || context?.getChatCompletionModel?.() || '';
        if (fallbackModel) ids = [String(fallbackModel)];
    }
    return ids;
}

const PROMPT_GEN_SYSTEM = [
    'You write prompts for an image generator. You are NOT a roleplay participant.',
    'The chat is only source material: never continue the story, never write the character\'s reply, dialogue, plans, timestamps, status or info blocks.',
    'The prompt instruction may have been written for the chat model (story + image tag). Use it only for what the picture shows and how the prompt is formatted.',
    'Output only the image prompt — or, if the instruction requires an image tag, only that one tag.',
].join(' ');

/** Is the picture going to NovelAI (directly, through SillyTavern or a NovelAI model on Naistera)? */
function isNovelAIPromptTarget(settings = getSettings()) {
    return NOVELAI_API_TYPES.includes(settings.apiType)
        || (settings.apiType === 'naistera' && isNaisteraNovelAIModel(settings.naisteraModel));
}

/** What the prompt model must write for the selected image API: tags for NovelAI, a text description for the rest. */
function imagePromptTargetHint(settings = getSettings()) {
    if (isNovelAIPromptTarget(settings)) {
        return [
            'Target image model: NovelAI (tag-based). Write comma-separated English tags. Do NOT add art style, artist, rendering, or quality tags (such as anime, painterly, realistic, masterpiece, best quality) — the active style preset controls the visual style. If several characters are in the picture, write the shared scene first, then one block per character, separated by " | ".',
            'Put ONLY shared composition, setting, lighting and camera in the base part before "|"; NEVER put one person\'s clothes, accessories or hair/eye details into the base part, or they will bleed onto other characters and NPCs.',
            'Start every "|" character block with the count tag (1girl/1boy) and that character\'s exact name, followed by their pose, expression and action; do not invent new clothes if their outfit is already managed by the extension.',
            'If a dog or other animal appears in the scene, keep it matching the artwork style — NEVER use realistic, photorealistic, photo, detailed fur, realistic fur or 3d.',
        ].join(' ');
    }
    const model = String((settings.apiType === 'naistera' ? settings.naisteraModel : settings.model) || '').toLowerCase();
    const name = /gpt-image|dall-e|gpt-4o|gpt-5/.test(model) ? 'GPT Image'
        : (/gemini|banana|imagen/.test(model) || settings.apiType === 'gemini') ? 'Nano Banana (Gemini)'
        : 'a natural-language image model';
    return `Target image model: ${name}. Write the prompt as a vivid natural-language description in English (full sentences, not tags): who is in the picture, pose, expression, clothing, action, setting, lighting, camera angle and mood. Refer to every character by their exact name — reference images are attached by name.`;
}

/**
 * Profile appearances of the people who can be in the picture: the bot, the persona, RPG characters and NPCs
 * mentioned in `text`. The prompt model gets them so it stops inventing a new look on every reroll —
 * the exact appearance is added to the image request anyway.
 */
function getFixedAppearances(text = '', settings = getSettings()) {
    const context = SillyTavern.getContext();
    const fmt = typeof imageApiDescFormat === 'function' ? imageApiDescFormat(settings) : 'banana';
    const mergeForTarget = (target, baseAppearance) => {
        const base = String(baseAppearance || '').trim();
        if (target !== 'char' && target !== 'user') return base;
        const hairItem = typeof getActiveHairstyleItem === 'function' ? getActiveHairstyleItem(target) : null;
        const makeupItem = typeof getActiveMakeupItem === 'function' ? getActiveMakeupItem(target, settings) : null;
        const hairDesc = hairItem && (settings.hairstyleSendMode || 'both') !== 'none' && typeof getItemDescription === 'function'
            ? getItemDescription(hairItem, fmt)
            : '';
        const makeupDesc = makeupItem && (settings.makeupSendMode || 'both') !== 'none' && typeof getItemDescription === 'function'
            ? getItemDescription(makeupItem, fmt)
            : '';
        if ((!hairDesc && !makeupDesc) || typeof applyAppearanceOverrides !== 'function') return base;
        return base ? applyAppearanceOverrides(base, { hairstyle: hairDesc, makeup: makeupDesc, format: fmt }) : '';
    };
    const list = [];
    const add = (name, appearance) => {
        const value = String(appearance || '').trim();
        if (name && value && !list.some(item => item.name === name)) list.push({ name: String(name), appearance: value });
    };
    const character = context.characters?.[context.characterId];
    const charProfile = character ? getCharacterProfile('char', getCurrentLibraryEntity('char', settings).key, settings) : null;
    if (character && charProfile) add(character.name, mergeForTarget('char', charProfile.appearance));
    const userProfile = getCharacterProfile('user', getCurrentLibraryEntity('user', settings).key, settings);
    if (userProfile) add(getExtensionPersona(settings).name, mergeForTarget('user', userProfile.appearance));
    if (charProfile?.rpgMode) {
        for (const rpg of charProfile.rpgCharacters || []) if (namesAppearInPrompt([rpg.name], text)) add(rpg.name, rpg.appearance);
    }
    for (const npc of settings.npcReferences || []) {
        if (npc?.enabled && npc.name && namesAppearInPrompt([npc.name, ...getNpcAliases(npc)], text)) {
            ensureNpcDefaults(npc);
            const npcFormat = imageApiDescFormat(settings);
            add(npc.name, pickDescription(npc.appearances, npcFormat, true) || npc.appearance);
        }
    }
    return list;
}

function getPromptGenerationContext(message, instruction, settings = getSettings(), options = {}) {
    const context = SillyTavern.getContext();
    const character = context.characters?.[context.characterId];
    const chat = context.chat || [];
    const index = chat.indexOf(message);
    const history = (index >= 0 ? chat.slice(Math.max(0, index - 7), index) : chat.slice(-8).filter(item => item !== message));
    const recentMessages = history.map(item => {
        const role = item.is_user ? 'User' : item.is_system ? 'System' : (item.name || 'Character');
        return `${role}: ${String(item.mes || '').trim()}`;
    }).filter(Boolean).join('\n\n');
    const targetHint = imagePromptTargetHint(settings);
    const sceneText = `${recentMessages}\n${String(message?.mes || '')}`;
    const fixed = getFixedAppearances(sceneText, settings);
    const fixedBlock = fixed.length
        ? `<fixed_appearance>\n${fixed.map(item => `${item.name}: ${item.appearance}`).join('\n')}\n</fixed_appearance>\n`
            + 'The look of these characters (including any active hairstyle, makeup or accessories managed by the extension) is added to the image automatically and must stay the same in every picture. When one of them is in the picture, write their name exactly as listed (as its own tag in tag prompts), then pose, expression, outfit and action. Do NOT describe or change their hair, eyes, skin, face or body.'
        : '';
    const knownNames = [];
    for (const npc of settings.npcReferences || []) {
        if (!npc?.enabled || !npc.name) continue;
        const aliases = typeof getNpcAliases === 'function' ? getNpcAliases(npc) : [];
        if (typeof namesAppearInPrompt === 'function' ? namesAppearInPrompt([npc.name, ...aliases], sceneText) : sceneText.toLowerCase().includes(npc.name.toLowerCase())) {
            if (!fixed.some(f => f.name === npc.name)) knownNames.push(npc.name);
        }
    }
    const knownBlock = knownNames.length
        ? `<known_characters>\n${knownNames.join(', ')}\n</known_characters>\nUse these exact character/NPC names in the prompt when they appear in the scene so their visual references and saved outfits attach properly; do not rename them or invent conflicting clothes/accessories.`
        : '';
    const slotNote = options?.slotIndex === 2
        ? 'This is a second simultaneous visual slot for the same reply. Choose a distinct composition, framing, or narrative moment from the primary slot so both images complement each other without repeating the exact same shot.'
        : '';
    const targetAspect = String(options?.aspectRatio || '').trim();
    const formatHint = !targetAspect
        ? ''
        : ['16:9', '3:2', '4:3'].includes(targetAspect)
            ? `Target canvas format: ${targetAspect} (horizontal widescreen — build layout/framing for wide horizontal canvas).`
            : ['2:3', '9:16', '3:4'].includes(targetAspect)
                ? `Target canvas format: ${targetAspect} (vertical portrait — build layout/framing for tall vertical canvas).`
                : `Target canvas format: ${targetAspect} (square).`;
    return [
        `Character: ${character?.name || 'Unknown'}`,
        `User: ${getExtensionPersona(settings).name}`,
        `<chat_history>\n${recentMessages}\n</chat_history>`,
        `<message_to_illustrate>\n${String(message?.mes || '').trim()}\n</message_to_illustrate>`,
        `<prompt_instruction>\n${instruction.prompt}\n</prompt_instruction>`,
        fixedBlock,
        knownBlock,
        targetHint,
        formatHint,
        slotNote,
        'Do not continue the roleplay. Write ONLY the image-generation prompt for <message_to_illustrate> now.',
    ].filter(Boolean).join('\n\n');
}

/**
 * The prompt model sometimes answers like the chat model: story + <img data-iig-instruction='{"prompt":…}'>.
 * Take the prompt out of the tag; otherwise strip reasoning, plans, code fences and a leading "Prompt:" label.
 */
async function cleanGeneratedImagePrompt(text) {
    const raw = String(text || '');
    const tags = await parseImageTags(raw, { forceAll: true }).catch(() => []);
    const fromTags = tags.filter(tag => String(tag.prompt || '').trim());
    if (fromTags.length) {
        return { prompt: fromTags.map(tag => tag.prompt.trim()).join('\n\n'), style: fromTags[0].style || '', fromTag: true };
    }
    if (/data-iig-instruction|<naicom\b/i.test(raw)) {
        const cleanJsonStr = value => String(value || '')
            .replace(/\\"/g, '"')
            .replace(/\\n/g, ' ')
            .replace(/\\\\/g, '\\')
            .replace(/^[\s"']+|[\s"']+$/g, '')
            .trim();
        const promptMatch = raw.match(/"prompt"\s*:\s*"((?:[^"\\]|\\.)*?)"\s*(?:,\s*"(?:aspect_ratio|aspectRatio|image_size|imageSize|style|negative_prompt|negativePrompt|quality|preset)|})/i)
            || raw.match(/"prompt"\s*:\s*"((?:[^"\\]|\\.)*)/i);
        if (promptMatch && cleanJsonStr(promptMatch[1])) {
            const styleMatch = raw.match(/"style"\s*:\s*"((?:[^"\\]|\\.)*)"/i);
            const extractedPrompt = decodeNumericEntities(cleanJsonStr(promptMatch[1]));
            const extractedStyle = styleMatch ? decodeNumericEntities(cleanJsonStr(styleMatch[1])) : '';
            if (extractedPrompt) return { prompt: extractedPrompt, style: extractedStyle, fromTag: true };
        }
    }
    const prompt = raw
        .replace(/<(think|thinking|thought|rp_plan|plan)>[\s\S]*?<\/\1>/gi, '')
        .replace(/<\/?naicom\b[^>]*>/gi, '')
        .replace(/<img\b[^>]*data-iig-instruction\s*=[^>]*>?/gi, '')
        .replace(/^```[a-z]*\s*|```\s*$/gim, '')
        .trim()
        .replace(/^\**(?:image\s+)?prompt\**\s*:\s*/i, '')
        .trim();
    return { prompt, style: '', fromTag: false };
}

/**
 * Reads an OpenAI-compatible SSE stream (data: {...choices[0].delta.content}).
 * Calls onChunk(fullTextSoFar) on every delta; returns the full text.
 */
async function readChatCompletionStream(response, onChunk) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let text = '';
    while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop();
        for (const raw of lines) {
            const line = raw.trim();
            if (!line.startsWith('data:')) continue;
            const data = line.slice(5).trim();
            if (data === '[DONE]') return text;
            try {
                const delta = JSON.parse(data).choices?.[0]?.delta?.content;
                if (delta) { text += delta; onChunk?.(text); }
            } catch { /* partial or keep-alive line */ }
        }
    }
    return text;
}

async function drainTavernStream(gen, onChunk) {
    let text = '';
    for await (const chunk of gen()) {
        text = String(chunk?.text || text);
        onChunk?.(text);
    }
    return text.trim();
}

function buildTavernChatPayload(context, messages, maxTokens, temperature, modelOverride = '', stream = false) {
    const o = context?.chatCompletionSettings || {};
    const num = v => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? undefined : Number(v));
    const selectedModel = String(modelOverride || '').trim();
    return {
        stream,
        messages,
        max_tokens: maxTokens,
        model: selectedModel || (typeof context?.getChatCompletionModel === 'function' ? context.getChatCompletionModel() : undefined),
        chat_completion_source: o.chat_completion_source,
        temperature: Number.isFinite(temperature) ? temperature : num(o.temp_openai),
        top_p: num(o.top_p_openai),
        custom_url: o.custom_url,
        custom_include_body: o.custom_include_body,
        custom_exclude_body: o.custom_exclude_body,
        custom_include_headers: o.custom_include_headers,
        custom_prompt_post_processing: o.custom_prompt_post_processing,
        reverse_proxy: o.reverse_proxy,
        proxy_password: o.proxy_password,
        vertexai_auth_mode: o.vertexai_auth_mode,
        vertexai_region: o.vertexai_region,
        vertexai_express_project_id: o.vertexai_express_project_id,
    };
}

function normalizePromptGenModelKey(modelId) {
    return String(modelId || '')
        .trim()
        .replace(/^accounts\/[^/]+\/models\//i, '')
        .replace(/^(?:google|openai|anthropic|deepseek|x-ai|meta-llama|qwen|mistralai|moonshotai|z-ai|minimax|cohere|perplexity|groq)\//i, '')
        .toLowerCase();
}

function getEffectivePromptGenModel(settings = getSettings(), context = SillyTavern.getContext()) {
    const selected = String(settings?.promptGenModel || '').trim();
    if (selected) return selected;
    const source = settings?.promptGenSource || 'tavern';
    if (source === 'tavern-profile') {
        const profileId = String(settings?.promptGenProfileId || '').trim();
        const profile = profileId ? getSillyTavernConnectionProfiles(context).find(p => p.id === profileId) : null;
        return String(profile?.model || '').trim();
    }
    if (source === 'tavern') {
        const o = context?.chatCompletionSettings || {};
        const bySource = {
            openai: o.openai_model,
            claude: o.claude_model,
            makersuite: o.google_model,
            vertexai: o.vertexai_model,
            openrouter: o.openrouter_model,
            deepseek: o.deepseek_model,
            custom: o.custom_model,
            xai: o.xai_model,
            mistralai: o.mistralai_model,
            groq: o.groq_model,
            cohere: o.cohere_model,
            perplexity: o.perplexity_model,
        };
        return String(bySource[o.chat_completion_source] || (typeof context?.getChatCompletionModel === 'function' ? context.getChatCompletionModel() : '') || '').trim();
    }
    return '';
}

function getRecommendedPromptGenTemperature(modelId) {
    const key = normalizePromptGenModelKey(modelId);
    if (!key) return { temperature: 0.65, label: 'По умолчанию' };
    if (/\bgemini[-_ ]?(?:3(?:\.\d+)?|4(?:\.\d+)?)\b/i.test(key)) return { temperature: 1.0, label: 'Gemini 3/4 (офиц. 1.0)' };
    if (/\bgemini[-_ ]?2\.5\b/i.test(key)) return { temperature: 0.7, label: 'Gemini 2.5' };
    if (/\bgemini\b/i.test(key)) return { temperature: 0.6, label: 'Gemini' };
    if (/(?:^|[-_/])o[134](?:[-_ ]|$)|\bgpt[-_ ]?5\b/i.test(key)) return { temperature: 1.0, label: 'OpenAI Reasoning (требует 1.0)' };
    if (/\bgpt[-_ ]?4/i.test(key)) return { temperature: 0.6, label: 'GPT-4' };
    if (/\bclaude\b.*thinking/i.test(key)) return { temperature: 1.0, label: 'Claude Thinking (требует 1.0)' };
    if (/\bclaude\b/i.test(key)) return { temperature: 0.6, label: 'Claude' };
    if (/\bdeepseek[-_ ]?(?:r1|reasoner)\b/i.test(key)) return { temperature: 0.6, label: 'DeepSeek R1' };
    if (/\bdeepseek\b/i.test(key)) return { temperature: 0.65, label: 'DeepSeek' };
    if (/\b(?:qwen|qwq)/i.test(key)) return { temperature: 0.6, label: 'Qwen / QwQ' };
    if (/\bgrok\b/i.test(key)) return { temperature: 0.65, label: 'Grok' };
    if (/\b(?:llama|mistral|mixtral|kimi|moonshot|glm|minimax|command)\b/i.test(key)) return { temperature: 0.6, label: 'Structured LLM' };
    return { temperature: 0.65, label: 'По умолчанию' };
}

function resolvePromptGenTemperature(modelId, settings = getSettings()) {
    const key = normalizePromptGenModelKey(modelId);
    const manualRaw = key ? settings?.promptGenModelTemperatures?.[key] : undefined;
    if (manualRaw !== undefined && manualRaw !== null && manualRaw !== '' && Number.isFinite(Number(manualRaw))) {
        const clamped = Math.round(Math.max(0, Math.min(2, Number(manualRaw))) * 100) / 100;
        return { temperature: clamped, source: 'manual', label: 'Вручную' };
    }
    if (settings?.promptGenAutoTemperature !== false && key) {
        return { ...getRecommendedPromptGenTemperature(modelId), source: 'auto' };
    }
    const saved = Number(settings?.promptGenTemperature);
    return {
        temperature: Number.isFinite(saved) ? Math.round(Math.max(0, Math.min(2, saved)) * 100) / 100 : 0.65,
        source: 'saved',
        label: 'Текущая',
    };
}

function recordManualPromptGenTemperature(modelId, value, settings = getSettings()) {
    const num = Number(value);
    const fallback = resolvePromptGenTemperature(modelId, settings).temperature;
    const clamped = Math.round(Math.max(0, Math.min(2, Number.isFinite(num) ? num : fallback)) * 100) / 100;
    settings.promptGenTemperature = clamped;
    const key = normalizePromptGenModelKey(modelId);
    if (key) {
        if (!settings.promptGenModelTemperatures || typeof settings.promptGenModelTemperatures !== 'object' || Array.isArray(settings.promptGenModelTemperatures)) {
            settings.promptGenModelTemperatures = {};
        }
        settings.promptGenModelTemperatures[key] = clamped;
    }
    return clamped;
}

function resetManualPromptGenTemperature(modelId, settings = getSettings()) {
    const key = normalizePromptGenModelKey(modelId);
    if (key && settings?.promptGenModelTemperatures && Object.hasOwn(settings.promptGenModelTemperatures, key)) {
        delete settings.promptGenModelTemperatures[key];
    }
    const resolved = resolvePromptGenTemperature(modelId, settings);
    settings.promptGenTemperature = resolved.temperature;
    return resolved;
}

async function generateImagePromptForMessage(messageId, signal, onChunk = null, options = {}) {
    const context = SillyTavern.getContext();
    const message = context.chat?.[messageId];
    if (!message) throw new Error('Сообщение не найдено');
    const settings = getSettings();
    const slotIndex = options?.slotIndex === 2 ? 2 : 1;
    const blockKey = getPromptBlockKey(slotIndex);
    const instruction = options?.instructionId
        ? getPromptInstructionById(options.instructionId, settings)
        : slotIndex === 2 && settings.secondPromptInstructionId
            ? getPromptInstructionById(settings.secondPromptInstructionId, settings)
            : getActivePromptInstruction();
    const source = settings.promptGenSource || 'tavern';
    const effectiveModel = getEffectivePromptGenModel(settings, context);
    const resolvedTemp = resolvePromptGenTemperature(effectiveModel, settings);
    const temperature = Math.max(0, Math.min(2, Number.isFinite(resolvedTemp.temperature) ? resolvedTemp.temperature : 0.7));
    const maxTokens = Math.max(64, Math.min(8192, Number(settings.promptGenMaxTokens) || 4000));
    const selectedModel = String(settings.promptGenModel || '').trim();
    const prevRatio = getPreviousSlotAspectRatio(messageId, slotIndex);
    const aspectRatio = pickInstructionAspectRatio(instruction, settings, prevRatio);
    const messages = [
        { role: 'system', content: PROMPT_GEN_SYSTEM },
        { role: 'user', content: getPromptGenerationContext(message, instruction, settings, { slotIndex, aspectRatio }) },
    ];

    let answer = '';
    let gotChunk = false;
    const watch = onChunk ? (text => { if (text) gotChunk = true; onChunk(text); }) : null;

    if (source === 'tavern-profile') {
        const profileId = String(settings.promptGenProfileId || '').trim();
        if (!profileId) throw new Error('Выберите профиль подключения SillyTavern');
        if (!context.ConnectionManagerRequestService?.sendRequest) {
            throw new Error('Менеджер подключений SillyTavern недоступен');
        }
        const overridePayload = { temperature, ...(selectedModel ? { model: selectedModel } : {}) };
        if (watch) {
            try {
                const res = await context.ConnectionManagerRequestService.sendRequest(
                    profileId, messages, maxTokens,
                    { stream: true, signal, extractData: true, includePreset: false, includeInstruct: true },
                    overridePayload,
                );
                answer = typeof res === 'function'
                    ? await drainTavernStream(res, watch)
                    : String(typeof res === 'string' ? res : res?.content || '').trim();
            } catch (error) {
                if (signal?.aborted || gotChunk) throw error;
                iigLog('WARN', `Prompt gen profile stream failed, retrying non-stream: ${error.message}`);
            }
        }
        if (!answer) {
            const res = await context.ConnectionManagerRequestService.sendRequest(
                profileId, messages, maxTokens,
                { stream: false, signal, extractData: true, includePreset: false, includeInstruct: true },
                overridePayload,
            );
            answer = String(typeof res === 'string' ? res : res?.content || '').trim();
        }
    } else if (source === 'tavern') {
        if (context.mainApi === 'openai' && context.ChatCompletionService?.processRequest && context.chatCompletionSettings) {
            if (watch) {
                try {
                    const res = await context.ChatCompletionService.processRequest(
                        buildTavernChatPayload(context, messages, maxTokens, temperature, selectedModel, true),
                        {}, true, signal,
                    );
                    answer = typeof res === 'function'
                        ? await drainTavernStream(res, watch)
                        : String(typeof res === 'string' ? res : res?.content || '').trim();
                } catch (error) {
                    if (signal?.aborted || gotChunk) throw error;
                    iigLog('WARN', `Prompt gen tavern stream failed, retrying non-stream: ${error.message}`);
                }
            }
            if (!answer) {
                const res = await context.ChatCompletionService.processRequest(
                    buildTavernChatPayload(context, messages, maxTokens, temperature, selectedModel, false),
                    {}, true, signal,
                );
                answer = String(typeof res === 'string' ? res : res?.content || '').trim();
            }
        } else if (typeof context.generateRaw === 'function') {
            answer = String(await context.generateRaw({
                systemPrompt: PROMPT_GEN_SYSTEM,
                prompt: messages[1].content,
                responseLength: maxTokens,
                trimNames: false,
            }) || '').trim();
        } else {
            throw new Error('Подключите модель чата в SillyTavern или выберите свой API');
        }
    } else {
        const endpoint = settings.promptGenEndpoint || settings.endpoint;
        const apiKey = settings.promptGenApiKey || settings.apiKey;
        if (!endpoint) throw new Error('Не настроен endpoint модели промпта');
        if (!apiKey) throw new Error('Не настроен API ключ модели промпта');
        if (!selectedModel) throw new Error('Не выбрана модель промпта');

        const response = await fetch(buildOpenAIUrl(endpoint, 'chat/completions'), {
            method: 'POST',
            headers: buildAuthHeaders(apiKey, { 'Content-Type': 'application/json' }),
            body: JSON.stringify({
                model: selectedModel,
                temperature,
                max_tokens: maxTokens,
                messages,
                ...(onChunk ? { stream: true } : {}),
            }),
            signal,
        });
        if (!response.ok) {
            const detail = (await response.text().catch(() => '')).slice(0, 500).replaceAll(apiKey, '[redacted]');
            throw new Error(`Prompt API (${response.status}): ${detail}`);
        }
        // Some proxies ignore stream:true and answer with plain JSON
        const isStream = onChunk && response.body && /event-stream/i.test(response.headers.get('content-type') || '');
        answer = isStream
            ? (await readChatCompletionStream(response, onChunk)).trim()
            : extractChatCompletionText(await response.json(), 'Генератор промпта');
    }

    const cleaned = await cleanGeneratedImagePrompt(answer);
    const prompt = cleaned.prompt;
    if (!prompt) throw new Error('Модель промпта вернула пустой ответ');
    if (cleaned.fromTag) iigLog('INFO', 'Prompt model answered with an image tag — took the prompt from it');

    if (!message.extra || typeof message.extra !== 'object') message.extra = {};
    message.extra[blockKey] = {
        ...(message.extra[blockKey] || {}),
        instructionId: instruction.id,
        sourceHash: promptSourceHash(message.mes),
        aspectRatio,
        prompt,
        tagStyle: cleaned.style || '',
        style: buildEffectiveStyle(cleaned.style),
        negativePrompt: getActiveNegativePrompt(),
        updatedAt: Date.now(),
    };
    await context.saveChat();
    return message.extra[blockKey];
}

async function generateImageFromPromptBlock(messageId, panel, signal, options = {}) {
    const context = SillyTavern.getContext();
    const message = context.chat?.[messageId];
    const slotIndex = options?.slotIndex === 2 ? 2 : 1;
    const blockKey = getPromptBlockKey(slotIndex);
    const state = message?.extra?.[blockKey];
    if (!message || !state?.prompt) throw new Error('Сначала сгенерируйте или введите промпт');
    const status = panel?.querySelector(slotIndex === 2 ? '.iig-prompt-status-2' : '.iig-prompt-status');
    const settings = getSettings();
    const instruction = getPromptInstructionById(
        state.instructionId || (slotIndex === 2 ? settings.secondPromptInstructionId : settings.activePromptInstructionId),
        settings,
    );
    let requestedRatio = String(state.aspectRatio || '').trim();
    if (!requestedRatio) {
        const picked = pickInstructionAspectRatio(instruction, settings, getPreviousSlotAspectRatio(messageId, slotIndex));
        if (picked) {
            requestedRatio = picked;
            state.aspectRatio = picked;
        }
    }
    const effectiveStyle = buildEffectiveStyle(state.tagStyle || '');
    const effectiveNegative = getActiveNegativePrompt();
    state.style = effectiveStyle;
    state.negativePrompt = effectiveNegative;
    const refs = await collectReferenceImages(state.prompt).catch(() => ({ imageRefs: [], textOnlyClothing: [], warnings: [] }));
    const retryOptions = { negativePrompt: effectiveNegative, refData: refs, signal };
    if (requestedRatio) {
        retryOptions.aspectRatio = requestedRatio;
        retryOptions.keepAspectRatio = true;
    }
    const dataUrl = await generateImageWithRetry(state.prompt, effectiveStyle, text => {
        if (status) status.textContent = text;
    }, retryOptions);
    if (status) status.textContent = 'Сохранение...';
    state.imagePath = await saveImageToFile(dataUrl);
    state.updatedAt = Date.now();
    await context.saveChat();
    return state;
}

// ============================================================
// IMAGE UTILITIES
// ============================================================

async function imageUrlToBase64(url) {
    try {
        const response = await fetch(url);
        // A missing avatar answers with an HTML page: its bytes must not be sent as a "picture".
        if (!response.ok) { iigLog('WARN', `Image not loaded (${response.status}): ${url}`); return null; }
        const blob = await response.blob();
        if (blob.type && !blob.type.startsWith('image/')) { iigLog('WARN', `Not an image (${blob.type}): ${url}`); return null; }
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result.split(',')[1]);
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    } catch (error) {
        console.error('[IIG] Failed to convert image to base64:', error);
        return null;
    }
}

/** Base64 longer than this (~300 KB of image) is re-encoded even when the picture is already small enough. */
const REF_IMAGE_MAX_BASE64 = 400000;

/**
 * References are shrunk to maxSize and saved as JPEG (~100 KB instead of ~1 MB PNG): heavy requests are slow,
 * time out on phones and some routers reject them. Transparent parts get a white background.
 */
async function resizeImageBase64(base64, maxSize = 512) {
    return new Promise((resolve) => {
        const img = new Image();
        img.onload = () => {
            let { width, height } = img;
            const fits = width <= maxSize && height <= maxSize;
            if (fits && String(base64).length <= REF_IMAGE_MAX_BASE64) { resolve(base64); return; }
            const ratio = fits ? 1 : Math.min(maxSize / width, maxSize / height);
            width = Math.round(width * ratio);
            height = Math.round(height * ratio);
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const g = canvas.getContext('2d');
            g.fillStyle = '#ffffff';
            g.fillRect(0, 0, width, height);
            g.drawImage(img, 0, 0, width, height);
            resolve(canvas.toDataURL('image/jpeg', 0.9).split(',')[1]);
        };
        img.onerror = () => resolve(base64);
        img.src = `data:image/png;base64,${base64}`;
    });
}

function detectMimeType(base64Data) {
    if (!base64Data || base64Data.length < 4) return 'image/png';
    if (base64Data.startsWith('/9j/')) return 'image/jpeg';
    if (base64Data.startsWith('iVBOR')) return 'image/png';
    if (base64Data.startsWith('UklGR')) return 'image/webp';
    if (base64Data.startsWith('R0lGOD')) return 'image/gif';
    return 'image/png';
}

// ============================================================
// FILE SAVE
// ============================================================

async function saveImageToFile(dataUrl) {
    const context = SillyTavern.getContext();

    if (dataUrl && !dataUrl.startsWith('data:') && (dataUrl.startsWith('http://') || dataUrl.startsWith('https://'))) {
        try {
            const response = await fetch(dataUrl);
            const blob = await response.blob();
            dataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });
        } catch (err) {
            throw new Error('Failed to download image from URL');
        }
    }

    const match = dataUrl.match(/^data:image\/(\w+);base64,(.+)$/);
    if (!match) throw new Error('Invalid data URL format');

    const format = match[1];
    const base64Data = match[2];

    let charName = 'generated';
    if (context.characterId !== undefined && context.characters?.[context.characterId]) {
        charName = context.characters[context.characterId].name || 'generated';
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `iig_${timestamp}`;

    const response = await fetch('/api/images/upload', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        body: JSON.stringify({ image: base64Data, format, ch_name: charName, filename })
    });

    if (!response.ok) {
        const error = await response.json().catch(() => ({ error: 'Unknown error' }));
        throw new Error(error.error || `Upload failed: ${response.status}`);
    }

    const result = await response.json();
    return result.path;
}

// ============================================================
// AVATAR RETRIEVAL
// ============================================================

async function getCharacterAvatarBase64() {
    try {
        const context = SillyTavern.getContext();
        if (context.characterId === undefined || context.characterId === null) return null;
        if (typeof context.getCharacterAvatar === 'function') {
            const avatarUrl = context.getCharacterAvatar(context.characterId);
            if (avatarUrl) return await imageUrlToBase64(avatarUrl);
        }
        const character = context.characters?.[context.characterId];
        if (character?.avatar) {
            return await imageUrlToBase64(`/characters/${encodeURIComponent(character.avatar)}`);
        }
        return null;
    } catch (error) {
        console.error('[IIG] Error getting character avatar:', error);
        return null;
    }
}

async function getUserAvatarBase64() {
    try {
        const settings = getSettings();
        if (!settings.userAvatarFile) return null;
        return await imageUrlToBase64(`/User Avatars/${encodeURIComponent(settings.userAvatarFile)}`);
    } catch (error) {
        console.error('[IIG] Error getting user avatar:', error);
        return null;
    }
}

// ============================================================
// STYLE GALLERY SYSTEM
// ============================================================

function ensureStyleGalleryItemDefaults(item) {
    if (!item) return;
    if (!item.id) item.id = 'style_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8);
    if (!Object.hasOwn(item, 'name')) item.name = 'Style';
    if (!Object.hasOwn(item, 'prompt')) item.prompt = '';
    if (!Object.hasOwn(item, 'negativePrompt')) item.negativePrompt = '';
    if (!Object.hasOwn(item, 'presetId')) item.presetId = '';
    if (!Object.hasOwn(item, 'previewData')) item.previewData = null;
    if (!Object.hasOwn(item, 'createdAt')) item.createdAt = Date.now();
}

function addStyleGalleryItem(name, promptText, previewData = null, options = {}) {
    const settings = getSettings();
    const item = {
        id: 'style_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8),
        name: name || 'Style',
        prompt: promptText || '',
        negativePrompt: String(options?.negativePrompt || '').trim(),
        presetId: String(options?.presetId || '').trim(),
        previewData,
        createdAt: Date.now()
    };
    settings.styleGalleryItems.push(item);
    saveSettings();
    return item;
}

function updateStyleGalleryItem(itemId, patch = {}) {
    const settings = getSettings();
    const item = settings.styleGalleryItems.find(i => i.id === itemId);
    if (!item) return null;
    if (Object.hasOwn(patch, 'name')) item.name = patch.name || 'Style';
    if (Object.hasOwn(patch, 'prompt')) item.prompt = patch.prompt || '';
    if (Object.hasOwn(patch, 'negativePrompt')) item.negativePrompt = String(patch.negativePrompt || '').trim();
    if (Object.hasOwn(patch, 'presetId')) item.presetId = String(patch.presetId || '').trim();
    if (Object.hasOwn(patch, 'previewData')) item.previewData = patch.previewData || null;
    saveSettings();
    return item;
}

function removeStyleGalleryItem(itemId) {
    const settings = getSettings();
    settings.styleGalleryItems = settings.styleGalleryItems.filter(i => i.id !== itemId);
    settings.activeStyleIds = settings.activeStyleIds.filter(id => id !== itemId);
    saveSettings();
}

function toggleActiveStyle(itemId) {
    const settings = getSettings();
    const item = (settings.styleGalleryItems || []).find(entry => entry.id === itemId) || null;
    const turningOn = !settings.activeStyleIds.includes(itemId);
    if (turningOn) settings.activeStyleIds.push(itemId);
    else settings.activeStyleIds = settings.activeStyleIds.filter(id => id !== itemId);
    saveSettings();
    let appliedPreset = null;
    if (turningOn && item?.presetId && Array.isArray(settings.apiPresets)) {
        const preset = settings.apiPresets.find(p => p.id === item.presetId);
        if (preset && loadPreset(preset.id)) appliedPreset = preset;
    }
    return { active: turningOn, item, appliedPreset };
}

function getActiveStylePrompts() {
    const settings = getSettings();
    return settings.activeStyleIds
        .map(id => settings.styleGalleryItems.find(item => item.id === id))
        .filter(item => item?.prompt?.trim())
        .map(item => item.prompt.trim());
}

/**
 * A tag's "style" is often a short key written by the chat preset (e.g. "milkpic_gouache").
 * If a style-gallery item is named exactly like that key (or ends with "(key)"), use that item's full prompt,
 * so the preset's style works even when the model forgets to append the long STYLE paragraph.
 * Returns { text, itemId } — itemId is set when the key resolved to a gallery item.
 */
function resolveTagStyle(tagStyle = '') {
    const key = String(tagStyle || '').trim();
    if (!key) return { text: '', itemId: null };
    const norm = value => String(value || '').trim().toLowerCase();
    const wanted = norm(key);
    const item = (getSettings().styleGalleryItems || []).find(entry => {
        const name = norm(entry?.name);
        return entry?.prompt?.trim() && (name === wanted || name.endsWith(`(${wanted})`));
    });
    return item ? { text: item.prompt.trim(), itemId: item.id } : { text: key, itemId: null };
}

function buildEffectiveStyle(tagStyle = '') {
    const settings = getSettings();
    const resolved = resolveTagStyle(tagStyle);
    // Styles switched on in the gallery + the style named by the tag (not twice if it is also switched on).
    const active = settings.activeStyleIds
        .filter(id => id !== resolved.itemId)
        .map(id => settings.styleGalleryItems.find(item => item.id === id))
        .filter(item => item?.prompt?.trim())
        .map(item => item.prompt.trim());
    const cleanPart = part => {
        const normalized = String(part || '').replace(/\r\n/g, '\n').trim();
        if (!normalized) return '';
        if (/\n\s*\n/.test(normalized)) {
            return normalized
                .split(/\n\s*\n+/)
                .map(para => para.replace(/[\r\n]+/g, ' ').replace(/,\s*,+/g, ', ').trim())
                .filter(Boolean)
                .join('\n\n')
                .replace(/^[\s,]+|[\s,]+$/g, '');
        }
        return normalized.replace(/[\r\n]+/g, ' ').replace(/,\s*,+/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '');
    };
    const parts = [settings.defaultStyle, ...active, resolved.text].map(cleanPart).filter(Boolean);
    const hasParagraphs = parts.some(part => part.includes('\n\n'));
    return parts.join(hasParagraphs ? '\n\n' : ', ');
}

function ensureNegativeGalleryItemDefaults(item) {
    if (!item) return;
    if (!item.id) item.id = `negative_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    if (!Object.hasOwn(item, 'name')) item.name = 'Negative prompt';
    if (!Object.hasOwn(item, 'prompt')) item.prompt = '';
    if (!Object.hasOwn(item, 'createdAt')) item.createdAt = Date.now();
}

function addNegativeGalleryItem(name, promptText) {
    const settings = getSettings();
    const item = {
        id: `negative_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        name: String(name || 'Negative prompt').trim() || 'Negative prompt',
        prompt: String(promptText || '').trim(),
        createdAt: Date.now(),
    };
    settings.negativeGalleryItems.push(item);
    saveSettings();
    return item;
}

function getActiveStyleNegativePrompts(settings = getSettings()) {
    const items = Array.isArray(settings?.styleGalleryItems) ? settings.styleGalleryItems : [];
    const activeIds = Array.isArray(settings?.activeStyleIds) ? settings.activeStyleIds : [];
    return activeIds
        .map(id => items.find(item => item.id === id))
        .map(item => String(item?.negativePrompt || '').trim())
        .filter(Boolean);
}

function getActiveNegativePrompt(settings = getSettings()) {
    const styleNegatives = getActiveStyleNegativePrompts(settings);
    const items = Array.isArray(settings?.negativeGalleryItems) ? settings.negativeGalleryItems : [];
    const globalItem = items.find(candidate => candidate.id === settings?.activeNegativeId);
    const globalNegative = String(globalItem?.prompt || '').trim();
    const parts = [];
    for (const part of [...styleNegatives, globalNegative]) {
        if (part && !parts.includes(part)) parts.push(part);
    }
    return parts.join(', ');
}

function getEffectiveNegativePrompt(tagNegativePrompt = '') {
    // The gallery is intentionally independent from image/API presets. A tag
    // value remains a per-image override, while the selected gallery item is
    // the extension-wide default for all providers that support negatives.
    return String(tagNegativePrompt || '').trim() || getActiveNegativePrompt();
}

const INSTRUCTION_ASPECT_RATIO_MODES = Object.freeze(['inherit', 'random', 'random_23_169', '2:3', '3:2', '1:1', '9:16', '16:9']);
const RANDOM_INSTRUCTION_ASPECT_RATIOS = Object.freeze(['2:3', '3:2', '1:1', '9:16', '16:9']);

function normalizeInstructionAspectRatioMode(mode) {
    const value = String(mode || '').trim();
    return INSTRUCTION_ASPECT_RATIO_MODES.includes(value) ? value : 'inherit';
}

function pickInstructionAspectRatio(instruction, settings = null, previousRatio = '') {
    const mode = normalizeInstructionAspectRatioMode(instruction?.aspectRatioMode);
    if (mode === 'inherit') return '';
    if (mode === 'random_23_169') {
        const pair = ['2:3', '16:9'];
        return pair[Math.floor(Math.random() * pair.length)];
    }
    if (mode !== 'random') return mode;
    const pool = RANDOM_INSTRUCTION_ASPECT_RATIOS.filter(r => r !== previousRatio);
    const list = pool.length ? pool : RANDOM_INSTRUCTION_ASPECT_RATIOS;
    return list[Math.floor(Math.random() * list.length)];
}

function getPromptBlockKey(slotIndex = 1) {
    return slotIndex === 2 ? 'iig_prompt_block_2' : 'iig_prompt_block';
}

function getPromptSlotControllerKey(messageId, slotIndex = 1) {
    return slotIndex === 2 ? `${messageId}:2` : messageId;
}

function getPreviousSlotAspectRatio(messageId, slotIndex = 1) {
    const chat = typeof SillyTavern !== 'undefined' ? (SillyTavern.getContext?.()?.chat || []) : [];
    const blockKey = getPromptBlockKey(slotIndex);
    for (let i = Number(messageId) - 1; i >= 0; i--) {
        const ratio = String(chat[i]?.extra?.[blockKey]?.aspectRatio || '').trim();
        if (ratio) return ratio;
    }
    return '';
}

function getPromptInstructionById(instructionId, settings = getSettings()) {
    const items = getPromptInstructions(settings);
    return items.find(item => item.id === instructionId) || items[0] || BUILTIN_PROMPT_INSTRUCTIONS[0];
}

const BUILTIN_PROMPT_INSTRUCTIONS = Object.freeze([
    {
        id: 'builtin-image',
        name: 'Обычная картинка',
        kind: 'image',
        builtin: true,
        prompt: 'Create one detailed image-generation prompt from the scene. Describe the characters, appearance, clothing, pose, action, environment, lighting, camera angle, composition, and mood. Preserve named character identities and concrete visual facts. Do not add story, dialogue, explanations, or markdown. Return only the final prompt in English.',
    },
    {
        id: 'builtin-comic',
        name: 'Комикс',
        kind: 'comic',
        builtin: true,
        prompt: 'Create one detailed image-generation prompt for a comic page based on the scene. Specify the number and layout of panels, reading order, continuity of characters and clothing, camera angle in each panel, actions, expressions, environment, lighting, speech bubbles or captions only when explicitly present, and clear separation between panels. Preserve all named character identities. Return only one final prompt in English, with no explanations or markdown.',
    },
]);

function ensurePromptInstructionDefaults(item) {
    if (!item) return;
    if (!item.id) item.id = `instruction_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    if (!Object.hasOwn(item, 'name')) item.name = 'Image prompt instruction';
    if (!Object.hasOwn(item, 'kind')) item.kind = 'custom';
    if (!Object.hasOwn(item, 'prompt')) item.prompt = '';
    if (!Object.hasOwn(item, 'aspectRatioMode')) item.aspectRatioMode = 'inherit';
    else item.aspectRatioMode = normalizeInstructionAspectRatioMode(item.aspectRatioMode);
    if (!Object.hasOwn(item, 'builtin')) item.builtin = false;
    if (!Object.hasOwn(item, 'createdAt')) item.createdAt = Date.now();
}

function getPromptInstructions(settings = getSettings()) {
    const custom = settings.promptInstructionItems || [];
    const customById = new Map(custom.map(item => [item.id, item]));
    const all = BUILTIN_PROMPT_INSTRUCTIONS.map(item => customById.get(item.id) || item);
    all.push(...custom.filter(item => !BUILTIN_PROMPT_INSTRUCTIONS.some(builtin => builtin.id === item.id)));
    return all.map(item => ({ ...item }));
}

function getActivePromptInstruction() {
    const settings = getSettings();
    return getPromptInstructions(settings).find(item => item.id === settings.activePromptInstructionId)
        || BUILTIN_PROMPT_INSTRUCTIONS[0];
}

function addPromptInstruction(name, promptText, kind = 'custom', aspectRatioMode = 'inherit') {
    const settings = getSettings();
    const item = {
        id: `instruction_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        name: String(name || 'Моя инструкция').trim() || 'Моя инструкция',
        kind: kind === 'comic' ? 'comic' : 'custom',
        aspectRatioMode: normalizeInstructionAspectRatioMode(aspectRatioMode),
        prompt: String(promptText || '').trim(),
        builtin: false,
        createdAt: Date.now(),
    };
    settings.promptInstructionItems.push(item);
    settings.activePromptInstructionId = item.id;
    saveSettings();
    return item;
}

function updatePromptInstruction(itemId, patch = {}) {
    const settings = getSettings();
    const builtin = BUILTIN_PROMPT_INSTRUCTIONS.find(item => item.id === itemId);
    const item = settings.promptInstructionItems.find(candidate => candidate.id === itemId);
    if (!item && !builtin) return null;
    if (builtin) {
        // Built-ins are editable through a per-user override, preserving the
        // shipped defaults for the Restore button.
        const override = {
            ...builtin,
            ...patch,
            ...(Object.hasOwn(patch, 'aspectRatioMode') ? { aspectRatioMode: normalizeInstructionAspectRatioMode(patch.aspectRatioMode) } : {}),
            id: builtin.id,
            builtin: true,
            overridden: true,
        };
        settings.promptInstructionItems = settings.promptInstructionItems.filter(candidate => candidate.id !== itemId);
        settings.promptInstructionItems.push(override);
        saveSettings();
        return override;
    }
    if (Object.hasOwn(patch, 'name')) item.name = String(patch.name || item.name).trim() || item.name;
    if (Object.hasOwn(patch, 'prompt')) item.prompt = String(patch.prompt || '').trim();
    if (Object.hasOwn(patch, 'kind')) item.kind = patch.kind === 'comic' ? 'comic' : 'custom';
    if (Object.hasOwn(patch, 'aspectRatioMode')) item.aspectRatioMode = normalizeInstructionAspectRatioMode(patch.aspectRatioMode);
    saveSettings();
    return item;
}

function removePromptInstruction(itemId) {
    const settings = getSettings();
    settings.promptInstructionItems = settings.promptInstructionItems.filter(item => item.id !== itemId);
    if (settings.activePromptInstructionId === itemId) settings.activePromptInstructionId = 'builtin-image';
    if (settings.secondPromptInstructionId === itemId) settings.secondPromptInstructionId = '';
    saveSettings();
}

function restorePromptInstruction(itemId) {
    const settings = getSettings();
    settings.promptInstructionItems = settings.promptInstructionItems.filter(item => item.id !== itemId);
    saveSettings();
}

// ============================================================
// WARDROBE SYSTEM
// ============================================================

const WARDROBE_CATEGORIES = Object.freeze({
    full: 'Полный образ',
    top: 'Верх',
    bottom: 'Низ',
    shoes: 'Обувь',
    accessories: 'Аксессуары',
    other: 'Другое',
});

function addWardrobeItem(name, imageData, target = 'char', category = 'full', extra = {}) {
    const settings = getSettings();
    const item = {
        id: extra.id || ('ward_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8)),
        name: name || 'Outfit',
        imageData: imageData || null,
        description: '',
        target,
        category: category in WARDROBE_CATEGORIES ? category : 'full',
        tags: [],
        createdAt: Date.now(),
        ...(extra.cardVisual ? { cardVisual: extra.cardVisual } : {}),
    };
    if (extra.descriptions && typeof extra.descriptions === 'object') {
        item.descriptions = { banana: String(extra.descriptions.banana || ''), novelai: String(extra.descriptions.novelai || '') };
        item.description = pickDescription(item.descriptions, imageApiDescFormat(settings));
    }
    settings.wardrobeItems.push(item);
    if (imageData) setItemImage(item, imageData);
    // Don't call saveSettings() here to prevent panel collapse - caller will save after render
    return item;
}

/** «лето, Casual; вечернее» → ['лето', 'Casual', 'вечернее']: trimmed, no duplicates (case-insensitive), at most 20. */
function normalizeWardrobeTags(value) {
    const list = Array.isArray(value) ? value : String(value || '').split(/[,;\n]/);
    const tags = [];
    for (const raw of list) {
        const tag = String(raw || '').replace(/\s+/g, ' ').trim().replace(/^#+\s*/, '').slice(0, 40);
        if (tag && !tags.some(item => item.toLowerCase() === tag.toLowerCase())) tags.push(tag);
    }
    return tags.slice(0, 20);
}

function getWardrobeTags(item) {
    return Array.isArray(item?.tags) ? item.tags : [];
}

/** All tags of these outfits, each once, sorted. */
function collectWardrobeTags(items) {
    const tags = [];
    for (const item of items) {
        for (const tag of getWardrobeTags(item)) {
            if (!tags.some(known => known.toLowerCase() === tag.toLowerCase())) tags.push(tag);
        }
    }
    return tags.sort((a, b) => a.localeCompare(b, 'ru'));
}

/** Outfits being described by «Авто» right now: their cards show a spinner. */
const wardrobeDescribing = new Set();

/**
 * «Авто»: describes freshly added outfits one after another with the outfit description model.
 * Does nothing when the switch is off; without a model it says so once instead of failing on every picture.
 */
async function autoDescribeWardrobeItems(items) {
    if (!getSettings().wardrobeAutoDescribe) return 0;
    return describeWardrobeItems(items, { auto: true });
}

/** Describes these outfits one after another (cards show a spinner). Used by «Авто» and by «Описать» for selected outfits. */
async function describeWardrobeItems(items, { auto = false } = {}) {
    const settings = getSettings();
    const queue = (items || []).filter(item => hasItemImage(item) && !wardrobeDescribing.has(item.id));
    if (queue.length === 0) return 0;
    if (!settings.wardrobeDescModel) {
        toastr.warning(`${auto ? '«Авто»: н' : 'Н'}е выбрана модель для описаний одежды (Настройки → Гардероб)`, 'Гардероб');
        return 0;
    }
    const rerender = () => {
        renderQuickWardrobeList();
        for (const target of ['char', 'user']) renderWardrobeGrid(target);
    };
    queue.forEach(item => wardrobeDescribing.add(item.id));
    rerender();
    let done = 0;
    for (const item of queue) {
        try {
            if (!settings.wardrobeItems.some(known => known.id === item.id)) continue; // deleted meanwhile
            updateWardrobeItemDescription(item.id, await generateWardrobeDescription(item.id));
            done++;
            saveSettings();
        } catch (error) {
            iigLog('ERROR', `Auto description failed for "${item.name}": ${error.message}`);
            toastr.error(`Описание «${item.name}»: ${error.message}`, 'Гардероб');
        } finally {
            wardrobeDescribing.delete(item.id);
            rerender();
        }
    }
    if (done) toastr.success(queue.length > 1 ? `${auto ? 'Описано автоматически' : 'Описано'}: ${done} из ${queue.length}` : `Описание готово: ${queue[0].name}`, 'Гардероб', { timeOut: 4000 });
    return done;
}

// ============================================================
// WARDROBE IMAGE FILES
// ============================================================
//
// Outfit and hairstyle pictures used to live as base64 inside the extension settings, so settings.json grew by
// hundreds of KB per outfit and SillyTavern rewrote all of it on every click. Now each picture is a file in
// user/images/haruspics-wardrobe/ and the item keeps only its path (`imageFile`).
//
// The base64 still sits on `item.imageData` in memory, so every reader (references, AI descriptions, crop editor)
// works as before — the bytes sent to the image model are exactly the file's bytes. Once the file is written the
// property becomes non-enumerable: JSON.stringify (= saving settings) skips it.
//
// Safety rule: a picture is always stored somewhere. It leaves settings.json only after the upload succeeded;
// if the upload fails (old SillyTavern, no access) it simply stays in settings as before.

const WARDROBE_FILES_FOLDER = 'haruspics-wardrobe';
/** Files that could not be read this session (deleted by hand?): not requested again on every generation. */
const wardrobeMissingFiles = new Set();
const wardrobeFileLoads = new Map();
let wardrobeMigrationRunning = false;
let wardrobeMigrationAgain = false;

function getWardrobeImageItems(settings = getSettings()) {
    return [
        ...(settings.wardrobeItems || []),
        ...(settings.hairstyleItems || []),
        ...(settings.makeupItems || []),
        ...(settings.accessoryItems || []),
    ];
}

/** The picture is in memory only (saved as a file), not in settings.json. */
function hideItemImageFromSettings(item, data = item.imageData) {
    Object.defineProperty(item, 'imageData', { value: data, writable: true, enumerable: false, configurable: true });
}

/** The picture is (still) stored inside settings.json. */
function isItemImageInSettings(item) {
    const own = Object.getOwnPropertyDescriptor(item || {}, 'imageData');
    return Boolean(own?.enumerable && own.value);
}

function hasItemImage(item) {
    return Boolean(item?.imageData || item?.imageFile);
}

function wardrobeFileUrl(filePath) {
    const clean = String(filePath || '').replace(/\\/g, '/');
    return clean.startsWith('/') ? clean : `/${clean}`;
}

/** <img src> for a card: the base64 when it is loaded, otherwise the file itself (no need to wait). */
function itemImageSrc(item) {
    if (item?.imageData) return `data:${detectMimeType(item.imageData)};base64,${item.imageData}`;
    return item?.imageFile ? wardrobeFileUrl(item.imageFile) : '';
}

async function uploadWardrobeImageFile(item) {
    const data = String(item?.imageData || '');
    if (!data) throw new Error('Нет данных изображения');
    const format = detectMimeType(data).split('/')[1] || 'png';
    const context = SillyTavern.getContext();
    const safeId = String(item.id || 'item').replace(/[^\w-]/g, '_');
    const response = await fetch('/api/images/upload', {
        method: 'POST',
        headers: context.getRequestHeaders(),
        body: JSON.stringify({ image: data, format, ch_name: WARDROBE_FILES_FOLDER, filename: `${safeId}_${Date.now()}` }),
    });
    if (!response.ok) throw new Error(`upload ${response.status}`);
    const result = await response.json().catch(() => ({}));
    if (!result?.path) throw new Error('upload: no path');
    return String(result.path);
}

/** Best effort: a file left behind only costs disk space, so failures are just logged. */
async function deleteWardrobeImageFile(filePath) {
    if (!filePath) return;
    try {
        const context = SillyTavern.getContext();
        const response = await fetch('/api/images/delete', {
            method: 'POST',
            headers: context.getRequestHeaders(),
            body: JSON.stringify({ path: String(filePath).replace(/\\/g, '/').replace(/^\//, '') }),
        });
        if (!response.ok) iigLog('WARN', `Wardrobe file not deleted (${response.status}): ${filePath}`);
    } catch (error) {
        iigLog('WARN', `Wardrobe file not deleted: ${filePath}: ${error.message}`);
    }
}

/** Items removed from the wardrobe: their files go too, unless another item still uses the same file. */
function deleteWardrobeFilesOf(removedItems, settings = getSettings()) {
    const stillUsed = new Set(getWardrobeImageItems(settings).map(item => item.imageFile).filter(Boolean));
    for (const item of removedItems || []) {
        if (item?.imageFile && !stillUsed.has(item.imageFile)) deleteWardrobeImageFile(item.imageFile);
    }
}

/**
 * Saves the item's in-memory picture as a file. On success the base64 leaves settings.json (and an older
 * file of the same item is deleted); on failure nothing changes. Returns true when the file was written.
 */
async function storeItemImageAsFile(item) {
    if (!item?.imageData) return false;
    const data = item.imageData;
    const oldFile = item.imageFile || '';
    try {
        const filePath = await uploadWardrobeImageFile(item);
        // The picture was replaced again while uploading: that newer upload will win.
        if (item.imageData !== data) { deleteWardrobeImageFile(filePath); return false; }
        // Deleted from the wardrobe while uploading: don't leave the file behind.
        if (!getWardrobeImageItems().includes(item)) { deleteWardrobeImageFile(filePath); return false; }
        item.imageFile = filePath;
        hideItemImageFromSettings(item, data);
        wardrobeMissingFiles.delete(filePath);
        if (oldFile && oldFile !== filePath) deleteWardrobeFilesOf([{ imageFile: oldFile }]);
        return true;
    } catch (error) {
        iigLog('WARN', `Wardrobe picture "${item.name}" stays in settings: ${error.message}`);
        return false;
    }
}

/**
 * New or edited picture: kept in settings.json right away (so nothing is lost if the page closes),
 * then moved into a file in the background. Saves settings when the move is done.
 */
function setItemImage(item, data) {
    Object.defineProperty(item, 'imageData', { value: data || null, writable: true, enumerable: true, configurable: true });
    if (!data) return Promise.resolve(false);
    return storeItemImageAsFile(item).then(stored => {
        if (stored) saveSettings();
        return stored;
    });
}

async function readWardrobeImageFile(filePath) {
    const response = await fetch(wardrobeFileUrl(filePath), { cache: 'no-cache' });
    if (!response.ok) throw new Error(`${response.status}`);
    const blob = await response.blob();
    const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
    });
    const base64 = String(dataUrl).split(',')[1] || '';
    if (!base64) throw new Error('empty file');
    return base64;
}

/** Puts the file's picture into item.imageData (memory only). Resolves to true when the picture is available. */
function ensureItemImageLoaded(item) {
    if (!item) return Promise.resolve(false);
    if (item.imageData) return Promise.resolve(true);
    const filePath = item.imageFile;
    if (!filePath || wardrobeMissingFiles.has(filePath)) return Promise.resolve(false);
    if (!wardrobeFileLoads.has(filePath)) {
        wardrobeFileLoads.set(filePath, readWardrobeImageFile(filePath)
            .then(data => data)
            .catch(error => {
                wardrobeMissingFiles.add(filePath);
                iigLog('WARN', `Wardrobe picture file is missing: ${filePath} (${error.message})`);
                return null;
            })
            .finally(() => wardrobeFileLoads.delete(filePath)));
    }
    return wardrobeFileLoads.get(filePath).then(data => {
        if (!data) return false;
        if (!item.imageData && item.imageFile === filePath) hideItemImageFromSettings(item, data);
        return Boolean(item.imageData);
    });
}

/** All wardrobe pictures (outfits + hairstyles) in memory: called before collecting references for a picture. */
async function ensureWardrobeImagesLoaded(settings = getSettings()) {
    await Promise.all(getWardrobeImageItems(settings).map(item => ensureItemImageLoaded(item)));
}

/**
 * One-time move of the old base64 pictures out of settings.json into files. Runs in the background after
 * start-up, one picture at a time; stops at the first failed upload (the endpoint is missing or refuses) and
 * tries again on the next start. Nothing is removed from settings before its file exists.
 */
async function migrateWardrobeImagesToFiles() {
    if (wardrobeMigrationRunning) { wardrobeMigrationAgain = true; return 0; }
    wardrobeMigrationRunning = true;
    let moved = 0;
    try {
        const pending = getWardrobeImageItems().filter(isItemImageInSettings);
        for (const item of pending) {
            if (!isItemImageInSettings(item)) continue;
            if (!await storeItemImageAsFile(item)) break;
            moved++;
        }
        if (moved) {
            saveSettings();
            iigLog('INFO', `Wardrobe: ${moved} picture(s) moved from settings.json into files`);
        }
    } catch (error) {
        iigLog('WARN', `Wardrobe picture migration stopped: ${error.message}`);
    } finally {
        wardrobeMigrationRunning = false;
        if (wardrobeMigrationAgain) { wardrobeMigrationAgain = false; setTimeout(() => migrateWardrobeImagesToFiles(), 0); }
    }
    return moved;
}

// ============================================================
// HAIRSTYLE SYSTEM
// ============================================================

function addHairstyleItem(name, imageData, target = 'char', extra = {}) {
    const settings = getSettings();
    const item = {
        id: extra.id || ('hair_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8)),
        name: name || 'Hairstyle',
        imageData: imageData || null,
        description: '',
        target,
        createdAt: Date.now(),
        ...(extra.cardVisual ? { cardVisual: extra.cardVisual } : {}),
    };
    if (extra.descriptions && typeof extra.descriptions === 'object') {
        item.descriptions = { banana: String(extra.descriptions.banana || ''), novelai: String(extra.descriptions.novelai || '') };
        item.description = pickDescription(item.descriptions, imageApiDescFormat(settings));
    }
    if (!settings.hairstyleItems) settings.hairstyleItems = [];
    settings.hairstyleItems.push(item);
    if (imageData) setItemImage(item, imageData);
    saveSettings();
    return item;
}

function removeHairstyleItem(itemId) {
    const settings = getSettings();
    if (settings.activeHairstyleChar === itemId) settings.activeHairstyleChar = null;
    if (settings.activeHairstyleUser === itemId) settings.activeHairstyleUser = null;
    const removed = settings.hairstyleItems.filter(i => i.id === itemId);
    settings.hairstyleItems = settings.hairstyleItems.filter(i => i.id !== itemId);
    deleteWardrobeFilesOf(removed, settings);
    saveSettings();
}

function setActiveHairstyle(itemId, target) {
    const settings = getSettings();
    const key = target === 'char' ? 'activeHairstyleChar' : 'activeHairstyleUser';
    settings[key] = settings[key] === itemId ? null : itemId;
    saveSettings();
}

function getActiveHairstyleItem(target) {
    const settings = getSettings();
    const activeId = settings[target === 'char' ? 'activeHairstyleChar' : 'activeHairstyleUser'];
    return activeId ? (settings.hairstyleItems?.find(i => i.id === activeId) || null) : null;
}

function updateHairstyleItemDescription(itemId, description, format = getVisionDescFormat()) {
    const settings = getSettings();
    const item = settings.hairstyleItems?.find(i => i.id === itemId);
    if (item) {
        setItemDescription(item, format, description);
        saveSettings();
    }
}

// ============================================================
// MAKEUP & ACCESSORIES + STARTER VISUAL PRESETS
// ============================================================

function addMakeupItem(name, imageData, target = 'char', extra = {}) {
    const settings = getSettings();
    const item = {
        id: extra.id || ('makeup_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8)),
        name: name || 'Макияж',
        imageData: imageData || null,
        description: '',
        target,
        createdAt: Date.now(),
        ...(extra.cardVisual ? { cardVisual: extra.cardVisual } : {}),
        ...(extra.isStarter ? { isStarter: true } : {}),
    };
    if (extra.descriptions && typeof extra.descriptions === 'object') {
        item.descriptions = { banana: String(extra.descriptions.banana || ''), novelai: String(extra.descriptions.novelai || '') };
        item.description = pickDescription(item.descriptions, imageApiDescFormat(settings));
    }
    if (!Array.isArray(settings.makeupItems)) settings.makeupItems = [];
    settings.makeupItems.push(item);
    if (imageData) setItemImage(item, imageData);
    saveSettings();
    return item;
}

function removeMakeupItem(itemId) {
    const settings = getSettings();
    if (settings.activeMakeupChar === itemId) settings.activeMakeupChar = null;
    if (settings.activeMakeupUser === itemId) settings.activeMakeupUser = null;
    const removed = (settings.makeupItems || []).filter(i => i.id === itemId);
    settings.makeupItems = (settings.makeupItems || []).filter(i => i.id !== itemId);
    deleteWardrobeFilesOf(removed, settings);
    saveSettings();
}

function setActiveMakeup(itemId, target) {
    const settings = getSettings();
    const key = target === 'char' ? 'activeMakeupChar' : 'activeMakeupUser';
    settings[key] = settings[key] === itemId ? null : itemId;
    saveSettings();
}

function getActiveMakeupItem(target, settings = getSettings()) {
    const activeId = settings?.[target === 'char' ? 'activeMakeupChar' : 'activeMakeupUser'];
    return activeId ? ((settings.makeupItems || []).find(i => i.id === activeId) || null) : null;
}

function updateMakeupItemDescription(itemId, description, format = getVisionDescFormat()) {
    const settings = getSettings();
    const item = settings.makeupItems?.find(i => i.id === itemId);
    if (item) {
        setItemDescription(item, format, description);
        saveSettings();
    }
}

function addAccessoryItem(name, imageData, target = 'char', extra = {}) {
    const settings = getSettings();
    const item = {
        id: extra.id || ('acc_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8)),
        name: name || 'Аксессуар',
        imageData: imageData || null,
        description: '',
        target,
        createdAt: Date.now(),
        ...(extra.cardVisual ? { cardVisual: extra.cardVisual } : {}),
        ...(extra.isStarter ? { isStarter: true } : {}),
    };
    if (extra.descriptions && typeof extra.descriptions === 'object') {
        item.descriptions = { banana: String(extra.descriptions.banana || ''), novelai: String(extra.descriptions.novelai || '') };
        item.description = pickDescription(item.descriptions, imageApiDescFormat(settings));
    }
    if (!Array.isArray(settings.accessoryItems)) settings.accessoryItems = [];
    settings.accessoryItems.push(item);
    if (imageData) setItemImage(item, imageData);
    saveSettings();
    return item;
}

function removeAccessoryItem(itemId) {
    const settings = getSettings();
    if (Array.isArray(settings.activeAccessoriesChar)) {
        settings.activeAccessoriesChar = settings.activeAccessoriesChar.filter(id => id !== itemId);
    }
    if (Array.isArray(settings.activeAccessoriesUser)) {
        settings.activeAccessoriesUser = settings.activeAccessoriesUser.filter(id => id !== itemId);
    }
    const removed = (settings.accessoryItems || []).filter(i => i.id === itemId);
    settings.accessoryItems = (settings.accessoryItems || []).filter(i => i.id !== itemId);
    deleteWardrobeFilesOf(removed, settings);
    saveSettings();
}

function toggleActiveAccessory(itemId, target) {
    const settings = getSettings();
    const key = target === 'char' ? 'activeAccessoriesChar' : 'activeAccessoriesUser';
    const current = Array.isArray(settings[key]) ? [...settings[key]] : [];
    const idx = current.indexOf(itemId);
    if (idx >= 0) current.splice(idx, 1);
    else current.push(itemId);
    settings[key] = current;
    saveSettings();
    return idx < 0;
}

function clearActiveAccessories(target) {
    const settings = getSettings();
    const key = target === 'char' ? 'activeAccessoriesChar' : 'activeAccessoriesUser';
    settings[key] = [];
    saveSettings();
}

function getActiveAccessoryItems(target, settings = getSettings()) {
    const activeIds = settings?.[target === 'char' ? 'activeAccessoriesChar' : 'activeAccessoriesUser'];
    if (!Array.isArray(activeIds) || activeIds.length === 0) return [];
    const byId = new Map((settings.accessoryItems || []).map(i => [i.id, i]));
    return activeIds.map(id => byId.get(id)).filter(Boolean);
}

function updateAccessoryItemDescription(itemId, description, format = getVisionDescFormat()) {
    const settings = getSettings();
    const item = settings.accessoryItems?.find(i => i.id === itemId);
    if (item) {
        setItemDescription(item, format, description);
        saveSettings();
    }
}

const STARTER_COSMETIC_PRESETS = Object.freeze({
    makeup: [
        {
            slug: 'smoky',
            name: 'Смоки',
            subtitle: 'дымка + нюд губы',
            palette: ['#24202b', '#52495e', '#c99c8c'],
            svg: 'smoky',
            descriptions: {
                novelai: 'smoky eyes, dark eyeshadow, winged eyeliner, mascara, matte nude lips, soft blush',
                banana: 'Full smoky eye makeup with dark blended eyeshadow, sharp winged eyeliner, curled dark lashes, matte nude-beige lips, and subtle sculpted blush.',
            },
        },
        {
            slug: 'gothic',
            name: 'Готический',
            subtitle: 'стрелки + тёмные губы',
            palette: ['#181218', '#5e1726', '#d8c9d8'],
            svg: 'gothic',
            descriptions: {
                novelai: 'gothic makeup, dark eyeshadow, thick black eyeliner, winged eyeliner, dark lipstick, black lips, pale highlighter',
                banana: 'Dramatic gothic makeup with deep dark smudged eyeshadow, bold black winged eyeliner, matte dark burgundy-black lipstick, and cool luminous highlighter.',
            },
        },
        {
            slug: 'nude',
            name: 'Нюд',
            subtitle: 'естественный + блеск',
            palette: ['#c89e86', '#dfb8a6', '#e9c5be'],
            svg: 'nude',
            descriptions: {
                novelai: 'natural makeup, soft brown eyeshadow, thin eyeliner, glossy lips, nude lips, soft peach blush',
                banana: 'Soft everyday nude makeup with warm neutral eyeshadow, delicate thin eyeliner, hydrated natural glossy lips, and gentle peach blush.',
            },
        },
        {
            slug: 'party',
            name: 'Вечерний',
            subtitle: 'шиммер + красные губы',
            palette: ['#d6a64c', '#c8233a', '#f2dce2'],
            svg: 'party',
            descriptions: {
                novelai: 'glam makeup, shimmer eyeshadow, glitter makeup, winged eyeliner, glossy red lips, bright highlighter',
                banana: 'Glamorous evening party makeup with shimmering metallic eyeshadow, sleek winged eyeliner, glossy rich red lips, and glowing cheek highlighter.',
            },
        },
        {
            slug: 'bright',
            name: 'Яркий',
            subtitle: 'акцент глаз + ягода',
            palette: ['#e24e9a', '#8c3bf5', '#d92f6c'],
            svg: 'bright',
            descriptions: {
                novelai: 'colorful makeup, pink eyeshadow, colored eyeliner, glossy pink lips, berry lip tint, rosy blush',
                banana: 'Vibrant editorial makeup with bright pink-berry eyeshadow blend, playful graphic eyeliner, glossy vivid pink-berry lips, and fresh rosy blush.',
            },
        },
        {
            slug: 'cute',
            name: 'Милый',
            subtitle: 'румянец + тинт',
            palette: ['#f598b5', '#fbc2d4', '#ff7da8'],
            svg: 'cute',
            descriptions: {
                novelai: 'soft makeup, light pink eyeshadow, thin eyeliner, gradient lips, pink lip gloss, rosy blush, aegyo sal',
                banana: 'Cute soft makeup with pastel pink shimmer eyeshadow, delicate thin eyeliner, glossy gradient pink-tint lips, and sweet rosy blush across the cheeks.',
            },
        },
    ],
    hairstyle: [
        {
            slug: 'messy_bun',
            name: 'Небрежный пучок',
            subtitle: 'пучок + прядки',
            palette: ['#f3b8c8', '#a08496', '#332830'],
            svg: 'messy_bun',
            descriptions: {
                novelai: 'messy hair bun, high hair bun, loose strands, wispy bangs, hair ornament',
                banana: 'High messy hair bun with soft loose face-framing tendrils and light wispy bangs.',
            },
        },
        {
            slug: 'high_ponytail',
            name: 'Высокий хвост',
            subtitle: 'хвост + чёлка',
            palette: ['#b5d3f8', '#7898c0', '#252d3a'],
            svg: 'high_ponytail',
            descriptions: {
                novelai: 'high ponytail, sleek hair, swept bangs, long hair',
                banana: 'Sleek high ponytail pulled neatly back with soft side-swept bangs.',
            },
        },
        {
            slug: 'soft_waves',
            name: 'Мягкие локоны',
            subtitle: 'волны на пробор',
            palette: ['#f6cfa6', '#b88f6d', '#35271f'],
            svg: 'soft_waves',
            descriptions: {
                novelai: 'long hair, wavy hair, soft curls, parted bangs, sidelocks',
                banana: 'Long flowing hair styled into soft voluminous waves with center-parted bangs.',
            },
        },
        {
            slug: 'twin_braids',
            name: 'Две косы',
            subtitle: 'две косички',
            palette: ['#c8e4b6', '#7ba46c', '#263322'],
            svg: 'twin_braids',
            descriptions: {
                novelai: 'twin braids, braided hair, parted bangs, sidelocks',
                banana: 'Neat twin braids resting forward over the shoulders with soft parted bangs.',
            },
        },
        {
            slug: 'bob_cut',
            name: 'Каре',
            subtitle: 'короткое + прямая чёлка',
            palette: ['#d8c4f4', '#8b76b0', '#2b2436'],
            svg: 'bob_cut',
            descriptions: {
                novelai: 'short hair, bob cut, tucked hair, blunt bangs',
                banana: 'Classic chin-length bob cut with clean blunt bangs and smooth inward ends.',
            },
        },
        {
            slug: 'half_updo',
            name: 'Мальвинка',
            subtitle: 'полураспущенные',
            palette: ['#f5b8a8', '#b8766a', '#352220'],
            svg: 'half_updo',
            descriptions: {
                novelai: 'medium hair, half updo, wavy hair, hair ribbon, face framing hair',
                banana: 'Medium-length wavy half-updo hairstyle gathered cleanly at the back with soft face-framing strands.',
            },
        },
    ],
    accessory: [
        {
            slug: 'glasses',
            name: 'Тонкие очки',
            subtitle: 'круглая оправа',
            palette: ['#e4c580', '#9ab2c8', '#22262e'],
            svg: 'glasses',
            descriptions: {
                novelai: 'glasses, round eyewear, thin frame glasses',
                banana: 'Delicate thin-rimmed round glasses.',
            },
        },
        {
            slug: 'choker',
            name: 'Чёрный чокер',
            subtitle: 'чокер + подвеска',
            palette: ['#d4d8e0', '#6c6874', '#16141a'],
            svg: 'choker',
            descriptions: {
                novelai: 'black choker, silver pendant, thin necklace',
                banana: 'Minimalist black choker with a small silver pendant.',
            },
        },
        {
            slug: 'hoops',
            name: 'Серьги-кольца и цепочка',
            subtitle: 'золотой сет',
            palette: ['#f2cf78', '#b99346', '#2a2216'],
            svg: 'hoops',
            descriptions: {
                novelai: 'hoop earrings, gold earrings, layered necklace',
                banana: 'Classic gold hoop earrings paired with a fine layered chain necklace.',
            },
        },
        {
            slug: 'pearl',
            name: 'Жемчужный сет',
            subtitle: 'серьги + нить + заколка',
            palette: ['#faf2ea', '#dfcab8', '#302729'],
            svg: 'pearl',
            descriptions: {
                novelai: 'pearl necklace, pearl earrings, hairclip',
                banana: 'Elegant pearl drop earrings, delicate pearl necklace, and a small decorative hairclip.',
            },
        },
        {
            slug: 'beret',
            name: 'Берет',
            subtitle: 'классический акцент',
            palette: ['#3d3846', '#9a8ca2', '#1b1820'],
            svg: 'beret',
            descriptions: {
                novelai: 'beret, black beret, earrings',
                banana: 'Classic slanted black beret hat with subtle small earrings.',
            },
        },
        {
            slug: 'sunglasses',
            name: 'Солнцезащитные очки',
            subtitle: 'тёмные линзы',
            palette: ['#9ac8f0', '#2b3240', '#12151c'],
            svg: 'sunglasses',
            descriptions: {
                novelai: 'sunglasses, tinted eyewear, earrings',
                banana: 'Stylish dark tinted sunglasses with sleek frames.',
            },
        },
    ],
});

function sanitizeVisualSlug(slug) {
    const clean = String(slug ?? '').trim().toLowerCase();
    return /^[a-z0-9_-]{1,32}$/.test(clean) ? clean : '';
}

function sanitizeHexColor(color, fallback = '#ffb6c1') {
    const clean = String(color ?? '').trim();
    return /^#[0-9a-fA-F]{3,8}$/.test(clean) ? clean : fallback;
}

function presetSvgArtwork(kind, slug, palette = ['#ffb6c1', '#a8687a', '#241a1e']) {
    const safeSlug = sanitizeVisualSlug(slug);
    const arr = Array.isArray(palette) ? palette : [];
    const c1 = sanitizeHexColor(arr[0], '#ffb6c1');
    const c2 = sanitizeHexColor(arr[1], '#a8687a');
    const bg = sanitizeHexColor(arr[2], '#241a1e');
    if (kind === 'makeup') {
        const glitter = safeSlug === 'party' ? '<circle cx="28" cy="24" r="1.4" fill="#ffe694"/><circle cx="72" cy="26" r="1.3" fill="#ffe694"/><circle cx="50" cy="18" r="1.2" fill="#fff"/>' : '';
        const blush = (safeSlug === 'cute' || safeSlug === 'nude' || safeSlug === 'bright')
            ? `<ellipse cx="24" cy="49" rx="9" ry="4.5" fill="${c1}" opacity="0.48"/><ellipse cx="76" cy="49" rx="9" ry="4.5" fill="${c1}" opacity="0.48"/>`
            : `<ellipse cx="22" cy="49" rx="8" ry="3.5" fill="${c2}" opacity="0.32"/><ellipse cx="78" cy="49" rx="8" ry="3.5" fill="${c2}" opacity="0.32"/>`;
        return `<svg viewBox="0 0 100 84" class="iig-visual-svg" aria-hidden="true">
            <defs><linearGradient id="mk_${safeSlug}" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${c1}" stop-opacity="0.35"/><stop offset="100%" stop-color="${bg}" stop-opacity="0.9"/></linearGradient></defs>
            <rect width="100" height="84" rx="10" fill="url(#mk_${safeSlug})"/>
            ${glitter}
            <path d="M16 32 Q29 22 42 32 Q29 37 16 32 Z" fill="${c1}" opacity="0.65"/>
            <path d="M58 32 Q71 22 84 32 Q71 37 58 32 Z" fill="${c1}" opacity="0.65"/>
            <path d="M14 31 Q29 24 42 32 M13 28 L17 31" stroke="#f5eff2" stroke-width="2" fill="none" stroke-linecap="round"/>
            <path d="M58 32 Q71 24 86 31 M87 28 L83 31" stroke="#f5eff2" stroke-width="2" fill="none" stroke-linecap="round"/>
            <ellipse cx="29" cy="31" rx="3.5" ry="3.8" fill="#18131a"/>
            <ellipse cx="71" cy="31" rx="3.5" ry="3.8" fill="#18131a"/>
            <circle cx="30" cy="29.5" r="1.2" fill="#fff"/>
            <circle cx="72" cy="29.5" r="1.2" fill="#fff"/>
            ${blush}
            <path d="M35 61 Q44 55 50 58 Q56 55 65 61 Q50 71 35 61 Z" fill="${c2}"/>
            <path d="M37 61 Q50 64 63 61" stroke="rgba(255,255,255,0.45)" stroke-width="1.3" fill="none"/>
        </svg>`;
    }
    if (kind === 'hairstyle') {
        const shapes = {
            messy_bun: `<circle cx="50" cy="18" r="11" fill="${c1}" opacity="0.92"/><ellipse cx="50" cy="38" rx="18" ry="16" fill="${c1}" opacity="0.88"/><path d="M31 32 Q36 22 50 22 Q64 22 69 32 Q62 28 50 30 Q38 28 31 32 Z" fill="${c2}"/><path d="M29 36 Q26 52 30 62 M71 36 Q74 52 70 62" stroke="${c1}" stroke-width="2.6" fill="none" stroke-linecap="round"/>`,
            high_ponytail: `<path d="M55 18 Q79 20 81 56 Q72 48 67 66 Q61 48 56 26 Z" fill="${c2}"/><ellipse cx="50" cy="37" rx="17" ry="15" fill="${c1}" opacity="0.9"/><rect x="47" y="19" width="8" height="4" rx="2" fill="#fff" opacity="0.8"/><path d="M34 32 Q45 24 65 30 Q54 34 34 32 Z" fill="${c2}"/>`,
            soft_waves: `<path d="M24 38 Q22 54 27 72 L73 72 Q78 54 76 38 Q74 17 50 17 Q26 17 24 38 Z" fill="${c2}"/><path d="M28 40 Q32 54 27 68 M72 40 Q68 54 73 68" stroke="${c1}" stroke-width="3" fill="none" stroke-linecap="round"/><ellipse cx="50" cy="40" rx="15" ry="17" fill="${c1}" opacity="0.35"/><path d="M34 29 Q45 22 50 31 Q55 22 66 29" stroke="${c1}" stroke-width="3" fill="none" stroke-linecap="round"/>`,
            twin_braids: `<ellipse cx="50" cy="33" rx="17" ry="15" fill="${c1}" opacity="0.9"/><circle cx="31" cy="48" r="5" fill="${c2}"/><circle cx="31" cy="57" r="4.5" fill="${c1}"/><circle cx="31" cy="65" r="4" fill="${c2}"/><circle cx="69" cy="48" r="5" fill="${c2}"/><circle cx="69" cy="57" r="4.5" fill="${c1}"/><circle cx="69" cy="65" r="4" fill="${c2}"/>`,
            bob_cut: `<path d="M27 36 Q26 57 34 61 L66 61 Q74 57 73 36 Q71 17 50 17 Q29 17 27 36 Z" fill="${c1}" opacity="0.9"/><path d="M34 26 L66 26 L66 34 L34 34 Z" fill="${c2}" opacity="0.9"/>`,
            half_updo: `<path d="M26 37 Q24 58 29 70 L71 70 Q76 58 74 37 Q72 17 50 17 Q28 17 26 37 Z" fill="${c2}" opacity="0.88"/><path d="M36 27 Q50 20 64 27" stroke="${c1}" stroke-width="3.5" fill="none"/><path d="M44 26 L56 26 L50 31 Z" fill="#fff" opacity="0.85"/><path d="M30 42 Q26 55 32 67 M70 42 Q74 55 68 67" stroke="${c1}" stroke-width="2.5" fill="none"/>`,
        };
        return `<svg viewBox="0 0 100 84" class="iig-visual-svg" aria-hidden="true">
            <rect width="100" height="84" rx="10" fill="${bg}"/>
            ${shapes[safeSlug] || shapes.messy_bun}
            <circle cx="50" cy="44" r="12" fill="rgba(255,244,240,0.16)" stroke="rgba(255,255,255,0.22)" stroke-width="1"/>
        </svg>`;
    }
    if (kind === 'outfit' || kind === 'wardrobe') {
        const outfitShapes = {
            dress: `<path d="M38 18 L44 26 L56 26 L62 18 L66 28 L58 38 L74 68 Q50 75 26 68 L42 38 L34 28 Z" fill="${c1}" stroke="${c2}" stroke-width="1.6"/>`,
            coat: `<path d="M34 18 L44 23 L50 32 L56 23 L66 18 L76 32 L71 69 H29 L24 32 Z" fill="${c2}" stroke="${c1}" stroke-width="1.6"/><line x1="50" y1="32" x2="50" y2="69" stroke="${c1}" stroke-width="1.5"/>`,
            casual: `<path d="M34 18 L43 23 Q50 26 57 23 L66 18 L76 30 L68 38 L62 34 L63 50 H37 L38 34 L32 38 L24 30 Z" fill="${c1}"/><path d="M37 50 H63 L67 70 H54 L50 57 L46 70 H33 Z" fill="${c2}"/>`,
            gothic: `<path d="M39 17 L50 24 L61 17 L64 31 L56 41 L76 69 Q50 74 24 69 L44 41 L36 31 Z" fill="#18121c" stroke="${c1}" stroke-width="1.7"/><path d="M44 41 H56" stroke="${c2}" stroke-width="2.2"/>`,
            evening: `<path d="M40 20 Q50 26 60 20 L58 38 L73 70 Q58 75 50 56 Q42 75 27 70 L42 38 Z" fill="${c1}" stroke="${c2}" stroke-width="1.5"/><circle cx="30" cy="24" r="1.4" fill="#fff"/><circle cx="70" cy="25" r="1.2" fill="#fff"/>`,
            cozy: `<path d="M32 20 Q50 28 68 20 L78 36 L70 43 L64 36 L65 65 H35 L36 36 L30 43 L22 36 Z" fill="${c1}" stroke="${c2}" stroke-width="1.6"/><path d="M40 22 Q50 31 60 22" fill="none" stroke="#fff" stroke-width="2" opacity="0.65"/>`,
        };
        return `<svg viewBox="0 0 100 84" class="iig-visual-svg" aria-hidden="true">
            <rect width="100" height="84" rx="10" fill="${bg}"/>
            ${outfitShapes[safeSlug] || outfitShapes.dress}
        </svg>`;
    }
    const accShapes = {
        glasses: `<circle cx="33" cy="42" r="14" fill="rgba(255,255,255,0.08)" stroke="${c1}" stroke-width="2.6"/><circle cx="67" cy="42" r="14" fill="rgba(255,255,255,0.08)" stroke="${c1}" stroke-width="2.6"/><path d="M47 42 Q50 39 53 42 M14 39 L19 42 M81 42 L86 39" stroke="${c1}" stroke-width="2.4" fill="none" stroke-linecap="round"/>`,
        choker: `<path d="M24 34 Q50 45 76 34 L76 43 Q50 54 24 43 Z" fill="#101014" stroke="${c2}" stroke-width="1.2"/><line x1="50" y1="48" x2="50" y2="56" stroke="${c1}" stroke-width="1.8"/><polygon points="50,55 55,62 50,69 45,62" fill="${c1}"/>`,
        hoops: `<circle cx="29" cy="44" r="11" fill="none" stroke="${c1}" stroke-width="3"/><circle cx="71" cy="44" r="11" fill="none" stroke="${c1}" stroke-width="3"/><path d="M35 55 Q50 69 65 55" fill="none" stroke="${c2}" stroke-width="1.8"/><circle cx="50" cy="64" r="2.6" fill="${c1}"/>`,
        pearl: `<path d="M28 45 Q50 63 72 45" fill="none" stroke="${c2}" stroke-width="1.5"/><circle cx="34" cy="51" r="3.4" fill="${c1}"/><circle cx="42" cy="56" r="3.6" fill="${c1}"/><circle cx="50" cy="58" r="4" fill="${c1}"/><circle cx="58" cy="56" r="3.6" fill="${c1}"/><circle cx="66" cy="51" r="3.4" fill="${c1}"/><circle cx="24" cy="30" r="3.5" fill="${c1}"/><circle cx="76" cy="30" r="3.5" fill="${c1}"/>`,
        beret: `<ellipse cx="50" cy="43" rx="28" ry="15" transform="rotate(-10 50 43)" fill="${c1}" stroke="${c2}" stroke-width="1.6"/><path d="M52 24 L54 29" stroke="${c2}" stroke-width="2.4" stroke-linecap="round"/><path d="M26 49 Q50 56 74 47" stroke="${c2}" stroke-width="3" fill="none" stroke-linecap="round"/>`,
        sunglasses: `<path d="M17 33 H45 L42 51 Q30 55 20 49 Z" fill="${c2}" stroke="${c1}" stroke-width="2"/><path d="M55 33 H83 L80 49 Q70 55 58 51 Z" fill="${c2}" stroke="${c1}" stroke-width="2"/><line x1="45" y1="36" x2="55" y2="36" stroke="${c1}" stroke-width="2.2"/><line x1="23" y1="38" x2="31" y2="46" stroke="rgba(255,255,255,0.45)" stroke-width="1.8" stroke-linecap="round"/>`,
    };
    return `<svg viewBox="0 0 100 84" class="iig-visual-svg" aria-hidden="true">
        <rect width="100" height="84" rx="10" fill="${bg}"/>
        ${accShapes[safeSlug] || accShapes.glasses}
    </svg>`;
}

function renderPresetCardVisual(visual, compact = false) {
    if (!visual || typeof visual !== 'object') return '';
    const palette = (Array.isArray(visual.palette) ? visual.palette : ['#ffb6c1', '#a8687a', '#241a1e'])
        .map((color, idx) => sanitizeHexColor(color, idx === 2 ? '#241a1e' : idx === 1 ? '#a8687a' : '#ffb6c1'));
    const dots = palette.map(color => `<span class="iig-visual-swatch" style="background:${color}"></span>`).join('');
    return `<div class="iig-wardrobe-card-img iig-visual-card${compact ? ' is-compact' : ''}">
        ${presetSvgArtwork(visual.kind, visual.slug, palette)}
        ${visual.subtitle ? `<div class="iig-visual-caption"><span>${escapeHtml(visual.subtitle)}</span><span class="iig-visual-swatches">${dots}</span></div>` : ''}
    </div>`;
}

function renderItemCardMedia(item, kind = 'outfit', compact = false) {
    if (hasItemImage(item)) {
        const cls = compact ? '' : ' class="iig-wardrobe-card-img" draggable="false"';
        return `<img${cls} src="${itemImageSrc(item)}" alt="${escapeHtml(item?.name || '')}">`;
    }
    const visual = item?.cardVisual;
    if (visual?.emoji) {
        return `<div class="iig-wardrobe-card-img iig-visual-card iig-emoji-card${compact ? ' is-compact' : ''}">
            <span class="iig-emoji-glyph" aria-hidden="true">${escapeHtml(visual.emoji)}</span>
        </div>`;
    }
    if (visual?.slug) {
        return renderPresetCardVisual({ kind: visual.kind || kind, ...visual }, compact);
    }
    return `<div class="iig-wardrobe-card-img iig-title-card${compact ? ' is-compact' : ''}">
        <span class="iig-title-card-label">${escapeHtml(item?.name || '')}</span>
    </div>`;
}

const TEXT_ITEM_EMOJIS = Object.freeze({
    outfit: ['👗', '🧥', '👚', '🖤', '🎀', '🩰', '👔', '🌙', '❄️', '🌸'],
    hairstyle: ['💇‍♀️', '🎀', '✨', '🌊', '🌀', '🍒', '👑', '🌸', '🖤', '💫'],
    makeup: ['💄', '💋', '✨', '🖤', '🌸', '🔥', '💎', '🦋', '🌙', '🌹'],
    accessory: ['👓', '🕶️', '📿', '💎', '💍', '🎩', '🧣', '🧤', '🎀', '⌚'],
});

const TEXT_ITEM_SYMBOLS = Object.freeze({
    outfit: [
        { slug: 'dress', label: 'Платье', palette: ['#f3b8c8', '#a85f77', '#271a22'] },
        { slug: 'coat', label: 'Пальто', palette: ['#cbb49d', '#6e5848', '#221b18'] },
        { slug: 'casual', label: 'Повседнев.', palette: ['#9ec2ec', '#4b6c94', '#1a2330'] },
        { slug: 'gothic', label: 'Готика', palette: ['#cf3e5f', '#72233b', '#17111a'] },
        { slug: 'evening', label: 'Вечернее', palette: ['#ecc66d', '#9e7428', '#241c13'] },
        { slug: 'cozy', label: 'Свитер', palette: ['#f5c2be', '#b87a7a', '#2b1e20'] },
    ],
    hairstyle: STARTER_COSMETIC_PRESETS.hairstyle.map(s => ({ slug: s.slug, label: s.name, palette: s.palette })),
    makeup: STARTER_COSMETIC_PRESETS.makeup.map(s => ({ slug: s.slug, label: s.name, palette: s.palette })),
    accessory: STARTER_COSMETIC_PRESETS.accessory.map(s => ({ slug: s.slug, label: s.name, palette: s.palette })),
});

function openTextWardrobeItemDialog(kind, { defaultName = '' } = {}) {
    const normalizedKind = kind === 'wardrobe' ? 'outfit' : (kind === 'hair' ? 'hairstyle' : kind);
    const titleMap = {
        outfit: 'Новый наряд без фото',
        hairstyle: 'Новая причёска без фото',
        makeup: 'Новый макияж без фото',
        accessory: 'Новый аксессуар без фото',
    };
    const emojis = TEXT_ITEM_EMOJIS[normalizedKind] || TEXT_ITEM_EMOJIS.outfit;
    const symbols = TEXT_ITEM_SYMBOLS[normalizedKind] || TEXT_ITEM_SYMBOLS.outfit;
    return new Promise(resolve => {
        if (typeof document === 'undefined' || !document.body) { resolve(null); return; }
        const dialog = document.createElement('dialog');
        dialog.className = 'iig-style-dialog iig-text-item-dialog';
        let selectedVisual = null; // null = centered title card

        dialog.innerHTML = `
            <div class="iig-style-dialog-box">
                <h4><i class="fa-solid fa-font" aria-hidden="true"></i> ${escapeHtml(titleMap[normalizedKind] || 'Новый элемент')}</h4>
                <label class="iig-style-dialog-field">
                    <span>Название</span>
                    <input type="text" class="text_pole iig-ti-name" value="${escapeHtml(defaultName)}" placeholder="Например: Чёрное пальто / Смоки / Очки...">
                </label>
                <div class="iig-style-dialog-field">
                    <span>Оформление карточки <small>(по умолчанию — название по центру)</small></span>
                    <div class="iig-ti-visual-modes">
                        <button type="button" class="menu_button iig-ti-none is-selected">Только название</button>
                    </div>
                    <div class="iig-ti-emoji-grid">
                        ${emojis.map(em => `<button type="button" class="iig-ti-pick-emoji" data-emoji="${escapeHtml(em)}" title="Выбрать эмодзи">${escapeHtml(em)}</button>`).join('')}
                    </div>
                    <div class="iig-ti-svg-grid">
                        ${symbols.map(sym => `<button type="button" class="iig-ti-pick-svg" data-slug="${escapeHtml(sym.slug)}" title="${escapeHtml(sym.label)}">${presetSvgArtwork(normalizedKind, sym.slug, sym.palette)}</button>`).join('')}
                    </div>
                </div>
                <label class="iig-style-dialog-field">
                    <span>Описание для промпта <small>(необязательно, вводится вручную)</small></span>
                    <textarea class="text_pole iig-ti-desc" rows="3" placeholder="Теги или текстовое описание..."></textarea>
                </label>
                <div class="iig-style-dialog-actions">
                    <button type="button" class="menu_button iig-ti-cancel">Отмена</button>
                    <button type="button" class="menu_button iig-style-dialog-primary iig-ti-save">Создать</button>
                </div>
            </div>
        `;

        const host = (typeof iigWardrobeModal !== 'undefined' && iigWardrobeModal?.isConnected)
            ? (iigWardrobeModal.querySelector('#iig-wardrobe-modal') || iigWardrobeModal)
            : document.body;
        host.appendChild(dialog);

        const clearSelected = () => dialog.querySelectorAll('.iig-ti-none, .iig-ti-pick-emoji, .iig-ti-pick-svg').forEach(el => el.classList.remove('is-selected'));
        dialog.querySelector('.iig-ti-none')?.addEventListener('click', e => {
            clearSelected();
            e.currentTarget.classList.add('is-selected');
            selectedVisual = null;
        });
        dialog.querySelectorAll('.iig-ti-pick-emoji').forEach(btn => btn.addEventListener('click', () => {
            clearSelected();
            btn.classList.add('is-selected');
            selectedVisual = { kind: normalizedKind, emoji: btn.dataset.emoji };
        }));
        dialog.querySelectorAll('.iig-ti-pick-svg').forEach(btn => btn.addEventListener('click', () => {
            clearSelected();
            btn.classList.add('is-selected');
            const sym = symbols.find(s => s.slug === btn.dataset.slug);
            selectedVisual = sym ? { kind: normalizedKind, slug: sym.slug, palette: sym.palette } : null;
        }));

        let settled = false;
        const finish = value => {
            if (settled) return;
            settled = true;
            try { if (dialog.open) dialog.close(); } catch (_) { /* ignore */ }
            dialog.remove();
            resolve(value);
        };
        dialog.addEventListener('close', () => finish(null));
        dialog.querySelector('.iig-ti-cancel')?.addEventListener('click', () => finish(null));
        dialog.querySelector('.iig-ti-save')?.addEventListener('click', () => {
            const name = String(dialog.querySelector('.iig-ti-name')?.value || '').trim();
            if (!name) {
                toastr?.warning?.('Введите название');
                dialog.querySelector('.iig-ti-name')?.focus();
                return;
            }
            const description = String(dialog.querySelector('.iig-ti-desc')?.value || '').trim();
            finish({ name, cardVisual: selectedVisual, description });
        });
        const shield = typeof shieldDrawerDialog === 'function' ? shieldDrawerDialog(dialog) : () => {};
        dialog.addEventListener('close', shield, { once: true });
        if (typeof dialog.showModal === 'function') dialog.showModal();
        dialog.querySelector('.iig-ti-name')?.focus();
    });
}

function seedStarterCosmetics(settings = getSettings(), { force = false } = {}) {
    if (settings.starterCosmeticsSeeded && !force) return 0;
    if (!Array.isArray(settings.hairstyleItems)) settings.hairstyleItems = [];
    if (!Array.isArray(settings.makeupItems)) settings.makeupItems = [];
    if (!Array.isArray(settings.accessoryItems)) settings.accessoryItems = [];

    const fmt = imageApiDescFormat(settings);
    let added = 0;
    const ensureList = (list, kind, prefix) => {
        const specs = STARTER_COSMETIC_PRESETS[kind] || [];
        for (const target of ['user', 'char']) {
            for (const spec of specs) {
                const id = `${prefix}_${target}_${spec.slug}`;
                if (list.some(i => i?.id === id)) continue;
                const descriptions = { banana: spec.descriptions.banana, novelai: spec.descriptions.novelai };
                list.push({
                    id,
                    name: spec.name,
                    imageData: null,
                    description: pickDescription(descriptions, fmt),
                    descriptions,
                    target,
                    isStarter: true,
                    cardVisual: { kind, slug: spec.slug, palette: spec.palette, subtitle: spec.subtitle },
                    createdAt: Date.now(),
                });
                added++;
            }
        }
    };

    ensureList(settings.makeupItems, 'makeup', 'starter_makeup');
    ensureList(settings.hairstyleItems, 'hairstyle', 'starter_hair');
    ensureList(settings.accessoryItems, 'accessory', 'starter_acc');
    settings.starterCosmeticsSeeded = true;
    return added;
}

const VISION_PROMPTS = Object.freeze({
    hairstyle: {
        banana: 'Describe ONLY the hairstyle cut, length, shape, waves/curls, bangs, and hair ornaments in detail for a character in a roleplay. Do NOT mention hair color, eye color, face, skin, or clothing — hair color comes from the character profile. Be concise (1-2 sentences). Write in English.',
        novelai: "You tag pictures for NovelAI Diffusion. List ONLY the hairstyle cut, length, texture, bangs and hair ornaments in this picture. NEVER tag or mention hair color (do NOT write blonde hair, pink hair, black hair, brown hair, streaked hair, two-tone hair or any color — natural hair color comes from the character's base profile). Write tags exactly the way NovelAI expects them: real Danbooru tag names only, lowercase, words separated by spaces (never underscores: \"messy hair bun\", not \"messy_hair_bun\"), one concept per tag, comma-separated. No sentences, no articles, no weights or brackets. Typical tags: short hair, medium hair, long hair, very long hair, straight hair, wavy hair, curly hair, messy hair, drill hair, ponytail, high ponytail, low ponytail, twintails, braid, twin braids, french braid, hair bun, messy hair bun, double bun, bob cut, hime cut, half updo, blunt bangs, swept bangs, parted bangs, wispy bangs, sidelocks, hair over one eye, ahoge, hair ribbon, hairclip. Do NOT tag hair color, face, eyes, clothes, pose, background, lighting or art style, and never photo or realistic. Output one line of 3-10 tags and nothing else.",
    },
    makeup: {
        banana: 'Describe ONLY the cosmetic makeup visible in this picture (eyeshadow, eyeliner, lashes/mascara, lipstick/lip gloss color and finish, blush, highlighter, face shimmer). Do NOT mention natural eye color, hair, face shape, skin tone, freckles, clothing, or art style. Be concise (1-2 sentences). Write in English.',
        novelai: "You tag pictures for NovelAI Diffusion. List ONLY the cosmetic makeup worn in this picture (eyes, lips, cheeks). NEVER tag eye color (no blue eyes, brown eyes, green eyes), hair, face shape, skin tone, freckles, moles, clothing, pose, background or art style, and never photo or realistic. Write real Danbooru tag names only, lowercase, words separated by spaces (never underscores), comma-separated, no sentences, no weights or brackets. Typical tags: natural makeup, light makeup, heavy makeup, gothic makeup, glam makeup, smoky eyes, dark eyeshadow, pink eyeshadow, shimmer eyeshadow, winged eyeliner, black eyeliner, mascara, glossy lips, matte lips, red lipstick, nude lips, dark lipstick, pink lip gloss, gradient lips, soft blush, rosy blush, highlighter, glitter makeup. Output one line of 3-10 tags and nothing else.",
    },
    accessory: {
        banana: 'Describe ONLY the wearable accessories visible in this picture (glasses, sunglasses, chokers, necklaces, earrings, hats, berets, hairclips, brooches, scarves, gloves, watches, bracelets). Do NOT mention fabric or material textures, the person, hair, face, or main outfit. Be concise (1-2 sentences). Write in English.',
        novelai: "You tag pictures for NovelAI Diffusion. List ONLY the wearable accessories visible in this picture. NEVER tag fabric or material textures (no metal texture, leather texture, silk, velvet, wool, cotton, denim, ribbed, knitted, glossy texture, textured), NEVER tag the person, hair, face, skin, clothing, pose or background, and never photo or realistic. Write real Danbooru tag names only, lowercase, words separated by spaces (never underscores), comma-separated, no sentences, no weights or brackets. Typical tags: glasses, round eyewear, sunglasses, choker, black choker, necklace, pearl necklace, pendant, earrings, hoop earrings, stud earrings, beret, hat, hairclip, hair bow, hair ribbon, scarf, fingerless gloves, bracelet, wristwatch. Output one line of 2-10 tags and nothing else.",
    },
    appearance: {
        banana: 'Describe this character\'s physical appearance for a roleplay image prompt. Focus on face, hair, eyes, body type, age impression, skin tone and distinctive features (freckles, scars, tattoos, ears, horns). Do not describe the clothing, pose, background, lighting or the art style of the picture. Be concise but detailed in 2-4 sentences. Write in English.',
        novelai: "You tag pictures for NovelAI Diffusion. List this character's physical appearance. Write tags exactly the way NovelAI expects them: real Danbooru tag names only, lowercase, words separated by spaces (never underscores: \"pleated skirt\", not \"pleated_skirt\"), one concept per tag, comma-separated. No sentences, no articles, no invented phrases (\"cozy autumn ensemble\" is not a tag), no weights or brackets. Tag hair color, hair length, hairstyle and bangs, eye color, skin (pale skin, dark skin, tan), body (slim, muscular, muscular male, petite, tall), age look (mature male, mature female, old man), facial hair (stubble, beard, mustache) and distinctive features (freckles, mole under eye, scar, scar on face, tattoo, pointy ears, horns, glasses). Do NOT tag clothing, pose, expression, background, lighting, art style or quality, no 1girl/1boy, and never photo or realistic. Output one line of 8-20 tags and nothing else.",
    },
});

/** Format of vision descriptions: 'banana' (sentences) or 'novelai' (tags). */
function getVisionDescFormat(settings = getSettings()) {
    return settings.wardrobeDescFormat === 'novelai' ? 'novelai' : 'banana';
}

/** Format for NPC appearance and outfit descriptions. */
function getNpcDescFormat(settings = getSettings()) {
    if (settings.npcDescFormat === 'novelai' || settings.npcDescFormat === 'banana') return settings.npcDescFormat;
    return getVisionDescFormat(settings);
}

// ============================================================
// TWO DESCRIPTIONS: TEXT (Nano Banana) AND TAGS (NovelAI)
// ============================================================
// Appearance, outfits and hairstyles keep one description per format. The switch next to a field shows / edits
// one of them; the picture gets the one that fits the image API (tags for NovelAI, text for the others) and
// falls back to the other one when it is empty.

function otherDescFormat(format) {
    return format === 'novelai' ? 'banana' : 'novelai';
}

/** Which description goes into the picture: NovelAI tags for NovelAI, text for every other API. */
function imageApiDescFormat(settings) {
    try {
        return isNovelAIPromptTarget(settings || getSettings()) ? 'novelai' : 'banana';
    } catch (_) {
        return 'banana';
    }
}

/** Old single descriptions are sorted into a format: a short comma list is NovelAI tags, sentences are text. */
function looksLikeTagList(text) {
    const value = String(text || '').trim();
    if (!value) return false;
    if (/[.!?](?:\s|$)/.test(value.replace(/\d\.\d/g, ''))) return false;
    const parts = value.split(',').map(part => part.trim()).filter(Boolean);
    if (parts.length < 2) return value.split(/\s+/).length <= 4;
    return parts.reduce((sum, part) => sum + part.split(/\s+/).length, 0) / parts.length <= 4;
}

/** { banana, novelai }; without a stored pair the old single description goes into the matching slot. */
function descriptionPair(raw, legacy = '') {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        return { banana: String(raw.banana || ''), novelai: String(raw.novelai || '') };
    }
    const pair = { banana: '', novelai: '' };
    const old = String(legacy || '').trim();
    if (old) pair[looksLikeTagList(old) ? 'novelai' : 'banana'] = old;
    return pair;
}

function pickDescription(pair, format, fallback = true) {
    const own = String(pair?.[format] || '').trim();
    return own || !fallback ? own : String(pair?.[otherDescFormat(format)] || '').trim();
}

/** Wardrobe / hairstyle item: makes sure it has both descriptions (old items are migrated on first use). */
function ensureItemDescriptions(item) {
    if (item) item.descriptions = descriptionPair(item.descriptions, item.description);
    return item;
}

function getItemDescription(item, format, fallback = true) {
    if (!item) return '';
    return pickDescription(ensureItemDescriptions(item).descriptions, format, fallback);
}

function setItemDescription(item, format, value) {
    if (!item) return;
    ensureItemDescriptions(item).descriptions[format === 'novelai' ? 'novelai' : 'banana'] = String(value || '');
    // `description` stays as the one for the current image API (search, «с описанием» labels, older code).
    item.description = getItemDescription(item, imageApiDescFormat());
}

/** Profile appearance in one format, without falling back to the other one (what the switch shows). */
function getProfileAppearanceText(profile, format) {
    return pickDescription(descriptionPair(profile?.appearances, profile?.appearance), format, false);
}

function setProfileAppearance(profile, format, value) {
    if (!profile) return;
    profile.appearances = descriptionPair(profile.appearances, profile.appearance);
    profile.appearances[format === 'novelai' ? 'novelai' : 'banana'] = String(value || '');
    profile.appearance = pickDescription(profile.appearances, imageApiDescFormat());
}

// ---------- Smart hairstyle & makeup override engine (keeps identity intact) ----------

function splitNovelAITagsPreservingWeights(text) {
    const input = String(text || '').trim();
    if (!input) return [];
    const tokens = [];
    let current = '';
    let inWeight = false;
    for (let i = 0; i < input.length; i++) {
        if (input[i] === ':' && input[i + 1] === ':') {
            current += '::';
            inWeight = !inWeight;
            i++;
            continue;
        }
        if (input[i] === ',' && !inWeight) {
            const trimmed = current.trim();
            if (trimmed) tokens.push(trimmed);
            current = '';
            continue;
        }
        current += input[i];
    }
    const tail = current.trim();
    if (tail) tokens.push(tail);
    return tokens;
}

function getAppearanceOverrideRules() {
    return getAppearanceOverrideRules._cached || (getAppearanceOverrideRules._cached = {
        hairStyleExactRe: /^(?:(?:absurdly |very )?(?:short|medium|long)|shoulder[- ]length|waist[- ]length|floor[- ]length|chin[- ]length|pixie cut|cropped|straight|wavy|curly|messy|fluffy|spiky|slicked[- ]back|wet|tousled|frizzy|voluminous|floating|flipped|drill|ringlets|loose|tied|low tied long|layered|flowing|sleek)\s+hair$|^hair\s+(?:down|bun|buns|rings|flaps)$|^(?:(?:high|low|side|short|long|braided|twin)\s+)?ponytail$|^(?:(?:low|short|high)\s+)?twintails$|^(?:(?:single|twin|french|side|crown|long|short|loose)\s+)?braids?$|^(?:(?:single|double|messy|high|low|braided)\s+)?(?:hair\s+)?bun$|^(?:topknot|chignon|half updo|updo|dreadlocks|afro|mullet|undercut|buzz cut|crew cut|bald|ringlets)$|^(?:(?:short|messy|long|french)\s+)?bob(?:\s+cut)?$|^(?:hime|wolf)\s+cut$/i,
        hairBangsExactRe: /^(?:(?:blunt|swept|parted|side|choppy|crossed|asymmetrical|wispy|curtain|see-through|straight|thick)\s+)?bangs$|^no bangs$|^hair (?:between eyes|over one eye|over eyes)$|^(?:forehead|sidelocks|face framing hair)$/i,
        hairModifiers: new Set([
            'absurdly', 'very', 'shoulder-length', 'shoulder', 'waist-length', 'waist',
            'floor-length', 'floor', 'chin-length', 'chin', 'length', 'long', 'medium',
            'short', 'straight', 'wavy', 'curly', 'messy', 'fluffy', 'spiky', 'slicked',
            'slicked-back', 'back', 'tousled', 'frizzy', 'voluminous', 'layered',
            'flowing', 'sleek', 'braided', 'silky', 'glossy', 'loose', 'tied', 'wet',
            'flipped', 'cropped',
        ]),
        hairPreserveSpecialRe: /^(?:multicolored|two-tone|gradient|streaked|ombre|split-color|colored inner)\s+hair$/i,
        makeupConflictRe: /^(?:(?:no|natural|light|heavy|gothic|glam|soft|colorful|bold|subtle|editorial|party|dark)\s+)?makeup$|^(?:smoky|smokey)\s+eyes?$|^(?:[\w-]+\s+){0,2}eyeshadow$|^(?:[\w-]+\s+){0,2}eyeliner$|^(?:kohl|mascara)$|^(?:[\w-]+\s+){0,2}(?:lipstick|lip gloss|lip tint)$|^(?:glossy|matte|tinted|red|pink|nude|dark|black|burgundy|berry|coral|peach|rose|plum|brown|crimson|wine|cherry)\s+lips$|^(?:rouge|highlighter|glitter makeup|face gems|rhinestones)$|^(?:soft|rosy|pink|peach|bright|subtle|cosmetic|light|heavy)\s+blush$/i,
    });
}

function stripHairStyleFromTag(tag, overrideHasBangs = false) {
    const clean = String(tag || '').trim();
    if (!clean) return '';
    const rules = getAppearanceOverrideRules();
    const weightMatch = clean.match(/^(-?\d+(?:\.\d+)?)::\s*([\s\S]*?)\s*::$/);
    if (weightMatch) {
        const inner = weightMatch[2].split(',').map(part => stripHairStyleFromTag(part, overrideHasBangs)).filter(Boolean);
        return inner.length ? `${weightMatch[1]}::${inner.join(', ')}::` : '';
    }
    const lower = clean.toLowerCase().replace(/\s+/g, ' ');
    if (rules.hairPreserveSpecialRe.test(lower)) return clean;
    if (rules.hairStyleExactRe.test(lower)) return '';
    if (overrideHasBangs && rules.hairBangsExactRe.test(lower)) return '';
    if (/\bhair$/i.test(lower)) {
        const words = lower.split(' ');
        const tail = words.pop();
        const remaining = [];
        let stripping = true;
        for (const word of words) {
            if (stripping && rules.hairModifiers.has(word)) continue;
            stripping = false;
            remaining.push(word);
        }
        if (words.length > 0 && remaining.length === 0) return '';
        if (remaining.length > 0 && remaining.length < words.length) {
            return `${remaining.join(' ')} ${tail}`;
        }
    }
    return clean;
}

function stripMakeupFromTag(tag) {
    const clean = String(tag || '').trim();
    if (!clean) return '';
    const weightMatch = clean.match(/^(-?\d+(?:\.\d+)?)::\s*([\s\S]*?)\s*::$/);
    if (weightMatch) {
        const inner = weightMatch[2].split(',').map(stripMakeupFromTag).filter(Boolean);
        return inner.length ? `${weightMatch[1]}::${inner.join(', ')}::` : '';
    }
    const lower = clean.toLowerCase().replace(/\s+/g, ' ');
    return getAppearanceOverrideRules().makeupConflictRe.test(lower) ? '' : clean;
}

function isMakeupConflictTag(tag) {
    const clean = String(tag || '').trim().replace(/^-?\d+(?:\.\d+)?::\s*|\s*::$/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
    return Boolean(clean) && getAppearanceOverrideRules().makeupConflictRe.test(clean);
}

function normalizedNovelAITagKey(tag) {
    return String(tag || '').trim().replace(/^-?\d+(?:\.\d+)?::\s*|\s*::$/g, '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function applyAppearanceOverrides(baseAppearance, { hairstyle = '', makeup = '', format = 'novelai' } = {}) {
    const base = String(baseAppearance || '').trim();
    const hair = String(hairstyle || '').trim();
    const make = String(makeup || '').trim();
    if (!hair && !make) return base;

    const isTags = format === 'novelai' || (base ? looksLikeTagList(base) : looksLikeTagList(hair || make));
    if (isTags) {
        let baseTokens = splitNovelAITagsPreservingWeights(base);
        if (hair) {
            const overrideHasBangs = /\b(?:bangs|forehead|pulled back|slicked back|bob cut|hime cut|hair over|sidelocks|face framing)\b/i.test(hair);
            baseTokens = baseTokens.map(tok => stripHairStyleFromTag(tok, overrideHasBangs)).filter(Boolean);
        }
        if (make) {
            baseTokens = baseTokens.map(stripMakeupFromTag).filter(Boolean);
        }
        const incomingTokens = [
            ...(hair ? splitNovelAITagsPreservingWeights(hair) : []),
            ...(make ? splitNovelAITagsPreservingWeights(make) : []),
        ];
        const out = [];
        const seen = new Set();
        for (const tok of [...baseTokens, ...incomingTokens]) {
            const key = normalizedNovelAITagKey(tok);
            if (!key || seen.has(key)) continue;
            seen.add(key);
            out.push(tok);
        }
        return out.join(', ');
    }

    const parts = [];
    if (base) parts.push(base);
    if (hair) parts.push(`[Hairstyle override — keep natural hair color, face and eyes unchanged, replace only hair styling/cut/length: ${hair}]`);
    if (make) parts.push(`[Makeup override — keep eye color, face shape, skin tone and facial identity unchanged, apply only makeup: ${make}]`);
    return parts.join(' ');
}

/** «Текст · Banana | Теги · NovelAI» switch; a dot marks the format that already has a description. */
function descFormatSwitchHtml(format, pair = null) {
    const button = (value, label) => `<button type="button" class="iig-desc-switch-btn${format === value ? ' is-active' : ''}" data-format="${value}" aria-pressed="${format === value}">${label}${String(pair?.[value] || '').trim() ? '<span class="iig-desc-switch-dot" title="Есть описание" aria-label="есть описание"></span>' : ''}</button>`;
    return `<span class="iig-desc-switch" role="group" aria-label="Какое описание показать">${button('banana', 'Текст · Banana')}${button('novelai', 'Теги · NovelAI')}</span>`;
}

function bindDescFormatSwitch(root, onPick) {
    root?.querySelectorAll('.iig-desc-switch-btn').forEach(button => button.addEventListener('click', event => {
        event.preventDefault();
        event.stopPropagation();
        if (button.classList.contains('is-active')) return;
        onPick(button.dataset.format === 'novelai' ? 'novelai' : 'banana');
    }));
}

/** Wardrobe and hairstyles share one switch (the same setting as «Формат описания» of the wardrobe model). */
function setWardrobeDescFormat(format) {
    const settings = getSettings();
    settings.wardrobeDescFormat = format === 'novelai' ? 'novelai' : 'banana';
    const select = document.getElementById('iig_wardrobe_desc_format');
    if (select) select.value = settings.wardrobeDescFormat;
    document.getElementById('iig_wardrobe_desc_prompt_row')?.classList.toggle('hidden', settings.wardrobeDescFormat !== 'banana');
    document.getElementById('iig_wardrobe_desc_prompt_novelai_row')?.classList.toggle('hidden', settings.wardrobeDescFormat !== 'novelai');
    saveSettings();
}

/** Format for describing the bot / persona appearance in profiles. */
function getProfileDescFormat(settings = getSettings()) {
    if (settings.profileDescFormat === 'novelai' || settings.profileDescFormat === 'banana') return settings.profileDescFormat;
    return getVisionDescFormat(settings);
}

/** Instruction for the vision model: kind = 'outfit' | 'hairstyle' | 'appearance'. */
function getVisionPrompt(kind, settings = getSettings(), format = getVisionDescFormat(settings)) {
    if (kind === 'outfit') {
        return format === 'novelai'
            ? (String(settings.wardrobeDescPromptNovelAI || '').trim() || defaultSettings.wardrobeDescPromptNovelAI)
            : (String(settings.wardrobeDescPrompt || '').trim() || defaultSettings.wardrobeDescPrompt);
    }
    return VISION_PROMPTS[kind]?.[format] || VISION_PROMPTS.appearance[format];
}

/** NovelAI tags come back as one clean comma-separated line (no "Tags:" label, numbering, line breaks or final dot). */
function cleanVisionAnswer(text, settings = getSettings(), format = getVisionDescFormat(settings), kind = '') {
    const answer = String(text || '')
        .replace(/<(think|thinking|thought)>[\s\S]*?<\/\1>/gi, '')
        .trim();
    if (format !== 'novelai') return answer;
    const textureTagPattern = /\b(?:fabric|cloth|knit|knitted|woven|surface|detailed|realistic)?\s*textures?\b|\btextured\b/i;
    const materialStripPattern = /\b(?:faux\s+fur|fur\s+trim|cotton|woolen|wool|silken|silk|satin|velvet|denim|knitted|knit|ribbed|linen|tweed|suede|nylon|mesh|woven|fleece|cashmere|polyester)\b/gi;
    const hairColorTagPattern = /^(?:(?:light|dark|pastel|bright|pale|deep|ash|strawberry|platinum|golden|honey|sandy|raven|jet|copper|auburn|chestnut|mahogany)\s+)?(?:black|blonde|blond|brown|brunette|red|ginger|auburn|pink|blue|white|silver|grey|gray|purple|violet|green|orange|golden|lavender|lilac)\s+hair$|^(?:multicolored|two-tone|gradient|streaked|ombre|split-color|colored inner)\s+hair$/i;
    const makeupForbiddenPattern = /^(?:(?:light|dark|pale|bright|deep)\s+)?(?:blue|green|brown|red|yellow|amber|hazel|grey|gray|purple|violet|pink|black|white|aqua|cyan|orange|golden)\s+eyes?$|^heterochromia$|\bhair\b|\b(?:pale|dark|fair|tanned|olive|porcelain)\s+skin$|^tan$|\b(?:freckles|scar|mole)\b/i;
    return answer
        .replace(/```[a-z]*|```/gi, '')
        .replace(/^\s*(?:tags?|outfit|hairstyle|makeup|accessory|accessories|appearance)\s*:\s*/i, '')
        .split(/\n+/).map(line => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean).join(', ')
        .split(',')
        // NovelAI style: lowercase, spaces instead of Danbooru underscores ("pleated_skirt" → "pleated skirt"), no duplicates or texture tags.
        .map(tag => {
            let clean = tag.trim().replace(/[.;]+$/, '').replace(/(\p{L})_(?=\p{L})/gu, '$1 ').replace(/\s+/g, ' ').toLowerCase();
            if ((kind === 'outfit' || kind === 'accessory') && clean && !textureTagPattern.test(clean)) {
                clean = clean.replace(materialStripPattern, '').replace(/\s+/g, ' ').trim();
            }
            return clean;
        })
        .filter((tag, index, all) => {
            if (!tag || textureTagPattern.test(tag)) return false;
            if (kind === 'hairstyle' && hairColorTagPattern.test(tag)) return false;
            if (kind === 'makeup' && makeupForbiddenPattern.test(tag)) return false;
            return all.indexOf(tag) === index;
        })
        .join(', ');
}

/**
 * «Уточнить внешность»: the request for the text model. It rewrites the NovelAI tag appearance with the user's wishes
 * (any language) — keeps what is not changed, replaces what is contradicted, adds exact tags and NovelAI emphasis.
 */
function buildAppearanceRefineRequest(current, wishes) {
    return [
        'You edit the appearance of ONE character for the NovelAI anime image model (V4/V4.5). The appearance is a list of Danbooru-style tags.',
        `<current_appearance>\n${String(current || '').trim()}\n</current_appearance>`,
        `<requested_changes>\n${String(wishes || '').trim()}\n</requested_changes>`,
        'The requested changes are written by the user in their own words, possibly in Russian. Apply ALL of them to the current appearance.',
        'Rules:',
        '1. Output ONLY the new appearance: one line of comma-separated tags in English. No sentences, no explanations, no headings, no quotes, no line breaks, no final period.',
        '2. Tags are lowercase, words separated by spaces (not underscores). Use real Danbooru tags wherever one exists (e.g. "long hair", "wavy hair", "hair over one eye", "streaked hair", "multicolored hair", "colored inner hair", "white eyelashes", "mole under eye", "freckles", "pale skin", "tall female", "mature female", "long fingernails", "pink nails", "arm tattoo", "ear piercing"). Only when no tag exists, write a short tag-like phrase NovelAI understands (e.g. "pastel pink hair", "single white streak", "white tattoo").',
        '3. Keep every current tag the request does not touch. When the request changes a trait (hair color, length, age look, eye color…), REPLACE the old tag — never keep two contradicting tags.',
        '4. Be specific: split a vague wish into the exact visual tags (e.g. "softer, cuter face" → "soft features, round face, gentle eyes"; "one white strand at the face" → "streaked hair, white streak, hair strand"). Do not invent traits that were not asked for and are not in the current list.',
        '5. Order the tags by category: body and age look (adult only) → skin → face (shape, eyelashes, makeup, lips, moles, freckles) → eyes → hair (length, color, multicolor/streaks, texture, style, bangs) → permanent marks and body details (tattoos with place and color, piercings, scars, nails).',
        '6. Appearance only: NO clothing, accessories that are not part of the body, pose, expression, action, background, lighting, camera, art style or quality tags, and NO character names.',
        '7. Emphasis: the traits the user stresses or newly asked for, which must not get lost, are wrapped in NovelAI weight syntax "1.2::tag, tag::" — weight 1.1 to 1.5 (never above 1.6); to tone a trait down use 0.8::tag::. Use it sparingly: at most 4 weighted groups, never the whole line, never nested.',
        '8. The character is an adult. Never use tags that make someone a child (loli, shota, child, kid, toddler, aged down, underage). "Younger" means a younger-looking adult: use tags like "young adult", "youthful face". "Older" means tags like "mature female" / "mature male".',
        'Output the edited tag line now.',
    ].join('\n\n');
}

/** Tags that would turn the character into a child are never kept in a refined appearance. */
const REFINE_FORBIDDEN_TAG = /\b(?:loli|lolicon|shota|shotacon|child|children|kid|kids|toddler|underage|aged down|minor)\b/i;

/**
 * Cleans the model's answer into one NovelAI tag line: no labels / fences / numbering, lowercase, spaces instead
 * of underscores, no duplicates; "weight::tags::" groups are kept as one piece with the weight limited to 0.5–1.6.
 */
function cleanRefinedAppearance(text) {
    const groups = [];
    let line = String(text || '')
        .replace(/```[a-z]*|```/gi, '')
        .replace(/^\s*(?:new\s+)?(?:tags?|appearance|output)\s*:\s*/i, '')
        .split(/\n+/).map(row => row.replace(/^\s*(?:[-*•]\s*|\d+[.)]\s+)/, '').trim()).filter(Boolean).join(', ');
    const normalizeTag = tag => tag.trim().replace(/^["'«»]+|["'«»]+$/g, '').replace(/[.;]+$/, '')
        .replace(/(\p{L})_(?=\p{L})/gu, '$1 ').replace(/\s+/g, ' ').toLowerCase();
    const normalizeList = list => list.split(',').map(normalizeTag)
        .filter((tag, index, all) => tag && !REFINE_FORBIDDEN_TAG.test(tag) && all.indexOf(tag) === index);
    line = line.replace(/(-?\d+(?:\.\d+)?)\s*::([^:]+?)::/g, (match, weight, inner) => {
        const tags = normalizeList(inner);
        if (!tags.length) return '';
        const value = Math.min(1.6, Math.max(0.5, Number(weight) || 1));
        groups.push(`${Number(value.toFixed(2))}::${tags.join(', ')}::`);
        return `,\u0000${groups.length - 1}\u0000,`;
    });
    const seen = new Set(groups.flatMap(group => group.replace(/^[\d.-]+::|::$/g, '').split(', ')));
    return line.split(',').map(part => part.trim()).filter(Boolean).map(part => {
        const group = part.match(/^\u0000(\d+)\u0000$/);
        if (group) return groups[Number(group[1])];
        const tag = normalizeTag(part.replace(/::/g, ''));
        if (!tag || REFINE_FORBIDDEN_TAG.test(tag) || seen.has(tag)) return '';
        seen.add(tag);
        return tag;
    }).filter(Boolean).join(', ');
}

async function refineAppearanceTags(current, wishes) {
    const base = String(current || '').trim();
    const request = String(wishes || '').trim();
    if (!base) throw new Error('Сначала заполните внешность или нажмите «Описать по аватарке»');
    if (!request) throw new Error('Напишите, что уточнить');
    const answer = await generateShortTextWithModel(buildAppearanceRefineRequest(base, request), { maxTokens: 2048 });
    const refined = cleanRefinedAppearance(answer);
    if (!refined) throw new Error('Модель не вернула теги');
    iigLog('INFO', `Appearance refined: ${refined}`);
    return refined;
}

/** Card text of the current bot, or the persona description, with {{char}}/{{user}} filled in. */
function getCardAppearanceSource(kind, settings = getSettings()) {
    const raw = kind === 'user'
        ? getExtensionPersona(settings).description
        : (getExtensionCharacter(settings)?.description || '');
    return fillCardMacros(raw, settings).trim().slice(0, 6000);
}

/**
 * Appearance from the avatar picture, optionally together with the card text («+ описание карточки»).
 * Without a picture but with card text the appearance is taken from the text alone.
 */
async function describeAppearance({ image = '', cardText = '', format = getProfileDescFormat() } = {}) {
    const settings = getSettings();
    const card = String(cardText || '').trim();
    if (!image && !card) throw new Error('Нет ни картинки, ни описания карточки');
    let instruction = getVisionPrompt('appearance', settings, format);
    if (card) {
        instruction += image
            ? '\n\nThe text below describes the SAME character. Also use the physical appearance it states (hair, eyes, skin, height, body, scars, tattoos, ears, horns and similar permanent traits), even where the picture does not show them clearly; when the picture and the text disagree about a permanent trait, follow the text. Ignore personality, backstory, clothing and everything that is not physical appearance.'
            : '\n\nThere is no picture: take the physical appearance only from the character text below (hair, eyes, skin, height, body, scars, tattoos, ears, horns and similar permanent traits). Ignore personality, backstory, clothing and everything that is not physical appearance.';
        instruction += `\n<character_text>\n${card}\n</character_text>`;
    }
    if (image) return await generateVisionDescriptionFromImage(image, instruction, format, 'appearance');

    const endpoint = settings.wardrobeDescEndpoint || settings.endpoint;
    const apiKey = settings.wardrobeDescApiKey || settings.apiKey;
    const model = settings.wardrobeDescModel;
    if (!endpoint || !apiKey || !model) throw new Error('Настройте модель в «Vision API для описаний»');
    const response = await fetch(buildOpenAIUrl(endpoint, 'chat/completions'), {
        method: 'POST',
        headers: buildAuthHeaders(apiKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ model, max_tokens: 2048, temperature: 0.3, messages: [{ role: 'user', content: instruction }] }),
    });
    if (!response.ok) throw new Error(`API ошибка (${response.status}): ${(await response.text().catch(() => '?')).slice(0, 300)}`);
    const result = await response.json();
    const description = cleanVisionAnswer(extractChatCompletionText(result, 'Описание внешности'), settings, format, 'appearance');
    if (!description) throw new Error('Модель вернула пустой ответ');
    return description;
}

async function requestVisionDescriptionForItem(item, kind, label) {
    const settings = getSettings();
    await ensureItemImageLoaded(item);
    if (!item?.imageData) throw new Error(item?.imageFile ? 'Файл картинки не найден' : 'Нет данных изображения');
    const format = getVisionDescFormat(settings);
    const promptText = getVisionPrompt(kind, settings, format);
    const description = await generateVisionDescriptionFromImage(item.imageData, promptText, format, kind);
    iigLog('INFO', `Generated ${label} description for "${item.name}": ${description.substring(0, 100)}...`);
    return description;
}

async function generateHairstyleDescription(itemId) {
    const item = getSettings().hairstyleItems?.find(i => i.id === itemId);
    return await requestVisionDescriptionForItem(item, 'hairstyle', 'hairstyle');
}

async function generateMakeupDescription(itemId) {
    const item = getSettings().makeupItems?.find(i => i.id === itemId);
    return await requestVisionDescriptionForItem(item, 'makeup', 'makeup');
}

async function generateAccessoryDescription(itemId) {
    const item = getSettings().accessoryItems?.find(i => i.id === itemId);
    return await requestVisionDescriptionForItem(item, 'accessory', 'accessory');
}

// Wardrobe targets: 'char', 'user' or 'rpg:<rpgCharacterId>' (RPG characters of the current bot).
function isRpgWardrobeTarget(target) {
    return typeof target === 'string' && target.startsWith('rpg:') && target.length > 4;
}

function getActiveWardrobeId(target, settings = getSettings()) {
    if (isRpgWardrobeTarget(target)) return settings.activeWardrobeRpg?.[target.slice(4)] || null;
    return settings[target === 'char' ? 'activeWardrobeChar' : 'activeWardrobeUser'] || null;
}

function removeWardrobeItem(itemId) {
    const settings = getSettings();
    if (settings.activeWardrobeChar === itemId) settings.activeWardrobeChar = null;
    if (settings.activeWardrobeUser === itemId) settings.activeWardrobeUser = null;
    for (const [rpgId, activeId] of Object.entries(settings.activeWardrobeRpg || {})) {
        if (activeId === itemId) delete settings.activeWardrobeRpg[rpgId];
    }
    const removed = settings.wardrobeItems.filter(i => i.id === itemId);
    settings.wardrobeItems = settings.wardrobeItems.filter(i => i.id !== itemId);
    deleteWardrobeFilesOf(removed, settings);
    // Don't call saveSettings() here to prevent panel collapse - caller will save after render
    updateWardrobeInjection();
}

function setActiveWardrobe(itemId, target) {
    const settings = getSettings();
    if (isRpgWardrobeTarget(target)) {
        const rpgId = target.slice(4);
        if (!settings.activeWardrobeRpg || typeof settings.activeWardrobeRpg !== 'object') settings.activeWardrobeRpg = {};
        if (settings.activeWardrobeRpg[rpgId] === itemId || !itemId) delete settings.activeWardrobeRpg[rpgId];
        else settings.activeWardrobeRpg[rpgId] = itemId;
    } else {
        const key = target === 'char' ? 'activeWardrobeChar' : 'activeWardrobeUser';
        settings[key] = settings[key] === itemId ? null : itemId;
    }
    // Put on (not taken off): remembered for «Недавно надетые».
    const worn = itemId && getActiveWardrobeId(target, settings) === itemId ? settings.wardrobeItems.find(i => i.id === itemId) : null;
    if (worn) worn.lastWornAt = Date.now();
    saveSettings();
    updateWardrobeInjection();
}

function getActiveWardrobeItem(target) {
    const settings = getSettings();
    const activeId = getActiveWardrobeId(target, settings);
    return activeId ? (settings.wardrobeItems.find(i => i.id === activeId) || null) : null;
}

/** RPG characters of the current bot that can wear wardrobe items (RPG mode on, named). */
function getCurrentRpgWardrobeTargets(settings = getSettings()) {
    const profile = getCharacterProfile('char', getCurrentCharacterLibraryKey(), settings, false);
    if (!profile?.rpgMode || !Array.isArray(profile.rpgCharacters)) return [];
    return profile.rpgCharacters
        .filter(c => c?.id && String(c.name || '').trim())
        .map(c => ({ target: `rpg:${c.id}`, id: c.id, name: String(c.name).trim() }));
}

function updateWardrobeItemDescription(itemId, description, format = getVisionDescFormat()) {
    const settings = getSettings();
    const item = settings.wardrobeItems.find(i => i.id === itemId);
    if (item) {
        setItemDescription(item, format, description);
        // Don't call saveSettings() here to prevent panel collapse - caller will save after render
        updateWardrobeInjection();
    }
}

async function generateWardrobeDescription(itemId) {
    const item = getSettings().wardrobeItems?.find(i => i.id === itemId);
    return await requestVisionDescriptionForItem(item, 'outfit', 'wardrobe');
}

function ensureNpcDefaults(npc) {
    if (!npc) return;
    // Keep both text and NovelAI tag descriptions; migrate the legacy single field without losing it.
    npc.appearances = descriptionPair(npc.appearances, npc.appearance);
    if (!Object.hasOwn(npc, 'appearance')) npc.appearance = '';
    if (!Object.hasOwn(npc, 'appearanceFormat')) npc.appearanceFormat = '';
    if (!Object.hasOwn(npc, 'outfit')) npc.outfit = '';
    if (!Array.isArray(npc.outfits)) npc.outfits = [];
    if (!Object.hasOwn(npc, 'activeOutfitId')) npc.activeOutfitId = null;

    for (const outfit of npc.outfits) {
        if (!Object.hasOwn(outfit, 'description')) outfit.description = '';
        if (!Object.hasOwn(outfit, 'imageData')) outfit.imageData = null;
    }
}

async function generateVisionDescriptionFromImage(imageData, promptText, format = getVisionDescFormat(), kind = '') {
    const settings = getSettings();
    if (!imageData) throw new Error('Нет данных изображения');

    const endpoint = settings.wardrobeDescEndpoint || settings.endpoint;
    const apiKey = settings.wardrobeDescApiKey || settings.apiKey;
    const model = settings.wardrobeDescModel;

    if (!endpoint) throw new Error('Не настроен эндпоинт для генерации описаний');
    if (!apiKey) throw new Error('Не настроен API ключ');
    if (!model) throw new Error('Не выбрана модель для описаний');

    const response = await fetch(buildOpenAIUrl(endpoint, 'chat/completions'), {
        method: 'POST',
        headers: buildAuthHeaders(apiKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
            model,
            max_tokens: 2048,
            temperature: 0.3,
            messages: [{
                role: 'user',
                content: [
                    { type: 'image_url', image_url: { url: `data:image/png;base64,${imageData}` } },
                    { type: 'text', text: promptText }
                ]
            }],
        })
    });

    if (!response.ok) {
        throw new Error(`API ошибка (${response.status}): ${await response.text().catch(() => '?')}`);
    }

    const result = await response.json();
    const description = cleanVisionAnswer(extractChatCompletionText(result, 'Vision-описание'), settings, format, kind);
    if (!description) throw new Error('Модель вернула пустой ответ');
    return description;
}

async function generateNpcAppearanceDescription(npcIndex, format = '') {
    const settings = getSettings();
    const npc = settings.npcReferences?.[npcIndex];
    if (!npc?.imageData) throw new Error('Сначала загрузите картинку NPC');

    const targetFormat = format === 'novelai' || format === 'banana' ? format : getNpcDescFormat(settings);
    const promptText = getVisionPrompt('appearance', settings, targetFormat);
    const description = await generateVisionDescriptionFromImage(npc.imageData, promptText, targetFormat, 'appearance');
    iigLog('INFO', `Generated NPC appearance (${targetFormat}) for "${npc.name}": ${description.substring(0, 100)}...`);
    return description;
}

function addNpcOutfit(npcIndex, name, imageData) {
    const settings = getSettings();
    const npc = settings.npcReferences?.[npcIndex];
    if (!npc) return null;

    ensureNpcDefaults(npc);

    const item = {
        id: 'npc_outfit_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8),
        name: name || 'Outfit',
        imageData,
        description: '',
        createdAt: Date.now()
    };

    npc.outfits.push(item);
    if (!npc.activeOutfitId) npc.activeOutfitId = item.id;
    saveSettings();
    return item;
}

function getActiveNpcOutfit(npc) {
    ensureNpcDefaults(npc);
    return npc.activeOutfitId ? (npc.outfits.find(i => i.id === npc.activeOutfitId) || null) : null;
}

function setActiveNpcOutfit(npcIndex, outfitId) {
    const settings = getSettings();
    const npc = settings.npcReferences?.[npcIndex];
    if (!npc) return;

    ensureNpcDefaults(npc);
    npc.activeOutfitId = npc.activeOutfitId === outfitId ? null : outfitId;
    saveSettings();
}

function removeNpcOutfit(npcIndex, outfitId) {
    const settings = getSettings();
    const npc = settings.npcReferences?.[npcIndex];
    if (!npc) return;

    ensureNpcDefaults(npc);
    if (npc.activeOutfitId === outfitId) npc.activeOutfitId = null;
    npc.outfits = npc.outfits.filter(i => i.id !== outfitId);
    if (!npc.activeOutfitId && npc.outfits.length > 0) npc.activeOutfitId = npc.outfits[0].id;
    saveSettings();
}

function updateNpcOutfitDescription(npcIndex, outfitId, description) {
    const settings = getSettings();
    const npc = settings.npcReferences?.[npcIndex];
    if (!npc) return;

    ensureNpcDefaults(npc);
    const outfit = npc.outfits.find(i => i.id === outfitId);
    if (outfit) {
        outfit.description = description;
        saveSettings();
    }
}

async function generateNpcOutfitDescription(npcIndex, outfitId) {
    const settings = getSettings();
    const npc = settings.npcReferences?.[npcIndex];
    if (!npc) throw new Error('NPC не найден');

    ensureNpcDefaults(npc);
    const outfit = npc.outfits.find(i => i.id === outfitId);
    if (!outfit?.imageData) throw new Error('Нет данных изображения');

    const format = getNpcDescFormat(settings);
    const promptText = getVisionPrompt('outfit', settings, format);
    const description = await generateVisionDescriptionFromImage(outfit.imageData, promptText, format, 'outfit');

    iigLog('INFO', `Generated NPC outfit for "${npc.name}" / "${outfit.name}": ${description.substring(0, 100)}...`);
    return description;
}
const IMAGE_TAG_FORMAT = `<img data-iig-instruction='{"style":"[STYLE]","prompt":"[DESC]","aspect_ratio":"[RATIO]","image_size":"[SIZE]"}' src="[IMG:GEN]">`;

const IMAGE_TAG_RULES = [
    'Single quotes wrap the attribute, double quotes inside JSON. Never reverse this.',
    '[DESC]: detailed English prompt (characters, action, environment, lighting, camera). ALWAYS start each character description with the character\'s name, exactly as it is spelled in the character list.',
    '[RATIO]: one of 1:1, 2:3, 3:2, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9. [SIZE]: 1K, 2K or 4K.',
    'src="[IMG:GEN]" marks a NEW image. Never copy paths of already generated images.',
].join('\n- ');

/**
 * Names the chat model must use in image prompts: references and appearance are attached only to people
 * whose name is in the prompt. The bot, the persona (chat and extension) and the enabled NPCs.
 */
function imagePromptCharacterNames() {
    const context = SillyTavern.getContext();
    const settings = getSettings();
    const names = [];
    const add = name => {
        const value = String(name || '').trim();
        if (value && !names.some(item => item.toLowerCase() === value.toLowerCase())) names.push(value);
    };
    add(context.characters?.[context.characterId]?.name);
    add(context.name1);
    if (typeof getExtensionPersona === 'function') add(getExtensionPersona(settings).name);
    for (const npc of settings.npcReferences || []) if (npc?.enabled) add(npc.name);
    return names.slice(0, 20);
}

function normalizeImageDisplayMode(mode) {
    return mode === 'extblocks' ? 'extblocks' : 'inline';
}

function buildImageModeInstruction(mode, names = []) {
    const nameRule = names.length
        ? `\n- Character list (write these names exactly, at the start of each person's description — face references are attached by name): ${names.join(', ')}.`
        : '';
    if (normalizeImageDisplayMode(mode) === 'extblocks') {
        return `[Image generation — external blocks mode]
Embed a visual HTML/CSS artifact (no JavaScript, no markdown code blocks) into the response, thematically tied to the scene. Use a unique wrapper id, mobile-first sizing. Place 1-5 generated images inside the artifact using this exact tag:
${IMAGE_TAG_FORMAT}
- ${IMAGE_TAG_RULES}${nameRule}`;
    }
    return `[Image generation — inline mode]
When a scene deserves an illustration, insert the image tag directly into the narrative text, on its own line, between paragraphs. Do NOT wrap it in HTML blocks, artifacts, tables or code blocks. Use this exact tag:
${IMAGE_TAG_FORMAT}
- ${IMAGE_TAG_RULES}${nameRule}`;
}

function updateImageModeInjection() {
    try {
        const context = SillyTavern.getContext();
        const settings = getSettings();
        if (typeof context.setExtensionPrompt !== 'function') return;
        const key = MODULE_NAME + '_image_mode';
        if (!settings.enabled || !settings.injectImageModeInstruction) {
            context.setExtensionPrompt(key, '', 0, 0);
            return;
        }
        const depth = Math.max(0, Math.min(100, parseInt(settings.imageModeInjectionDepth, 10) || 1));
        let names = [];
        try { names = imagePromptCharacterNames(); } catch (_) { names = []; }
        context.setExtensionPrompt(key, buildImageModeInstruction(settings.imageDisplayMode, names), 1, depth);
    } catch (error) {
        iigLog('ERROR', 'Error updating image mode injection:', error);
    }
}

function applyImageDisplayMode(mode = getSettings().imageDisplayMode) {
    const normalized = normalizeImageDisplayMode(mode);
    document.body?.classList.toggle('iig-mode-inline', normalized === 'inline');
    document.body?.classList.toggle('iig-mode-extblocks', normalized === 'extblocks');
}

function updateWardrobeInjection() {
    try {
        const context = SillyTavern.getContext();
        const settings = getSettings();
        const INJECTION_KEY = MODULE_NAME + '_wardrobe';

        if (!settings.injectWardrobeToChat) {
            if (typeof context.setExtensionPrompt === 'function') {
                context.setExtensionPrompt(INJECTION_KEY, '', 0, 0);
            }
            return;
        }

        const parts = [];

        const charItem = getActiveWardrobeItem('char');
        // The chat model reads prose better than tags: the text description first.
        const charText = getItemDescription(charItem, 'banana');
        if (charText) {
            const charName = context.characters?.[context.characterId]?.name || 'Character';
            parts.push(`[${charName} is currently wearing: ${charText}]`);
        }

        const userItem = getActiveWardrobeItem('user');
        const userText = getItemDescription(userItem, 'banana');
        if (userText) {
            const userName = getExtensionPersona(settings).name;
            parts.push(`[${userName} is currently wearing: ${userText}]`);
        }

        for (const rpg of getCurrentRpgWardrobeTargets(settings)) {
            const rpgItem = getActiveWardrobeItem(rpg.target);
            const rpgText = getItemDescription(rpgItem, 'banana');
            if (rpgText) parts.push(`[${rpg.name} is currently wearing: ${rpgText}]`);
        }

        const depth = settings.wardrobeInjectionDepth || 1;
        if (typeof context.setExtensionPrompt === 'function') {
            context.setExtensionPrompt(INJECTION_KEY, parts.join('\n'), 1, depth);
        }
    } catch (error) {
        iigLog('ERROR', 'Error updating wardrobe injection:', error);
    }
}

// ============================================================
// REFERENCE GENERATOR (body-type / outfit reference sheets)
// ============================================================

const REF_GEN_FLAG_DEFAULTS = Object.freeze({
    ignoreTattoos: true,
    bodyFromDescription: true,
    noHairTransfer: false,
    noAccessoriesTransfer: false,
});

function normalizeRefGenFlags(flags = {}) {
    const out = {};
    for (const key of Object.keys(REF_GEN_FLAG_DEFAULTS)) {
        out[key] = typeof flags?.[key] === 'boolean' ? flags[key] : REF_GEN_FLAG_DEFAULTS[key];
    }
    return out;
}

/** Builds the final editable prompt from the generator state. Pure: no settings or DOM access. */
function buildReferenceGenPrompt(state = {}) {
    const flags = normalizeRefGenFlags(state.flags);
    const name = String(state.name || '').trim() || 'the character';
    const description = String(state.refinedDescription || state.description || '').trim();
    const lines = [
        `Full-body character reference sheet of ${name}: single figure, front view, neutral standing A-pose, plain light-grey background, even studio lighting, no props, no text.`,
    ];
    if (state.hasCharacterRef) lines.push('Keep the face and identity from the CHARACTER reference image.');
    if (state.hasOutfitRef) lines.push('Dress the character in the outfit from the OUTFIT reference image. Copy only the clothing, not the face or body of the person wearing it.');
    if (description) lines.push(`Appearance and body: ${description}`);
    if (flags.bodyFromDescription) lines.push('Body type, height and proportions MUST follow the text description, not the reference images.');
    if (flags.ignoreTattoos) lines.push('Do NOT transfer tattoos, piercings, scars or body markings from any reference image.');
    if (flags.noHairTransfer) lines.push('Do NOT copy the hairstyle or hair color from the outfit reference.');
    if (flags.noAccessoriesTransfer) lines.push('Do NOT copy jewelry, bags, hats, glasses or other accessories from the outfit reference.');
    return lines.join('\n');
}

/** Adds the currently selected settings style only to the request sent to the image API. */
function buildRefGenEffectivePrompt(state = {}) {
    const basePrompt = String(state.finalPrompt || '').trim() || buildReferenceGenPrompt(state);
    const stylePrompt = state.useSettingsStyle
        ? String(state.settingsStylePrompt || buildEffectiveStyle('') || '').trim()
        : '';
    if (!stylePrompt) return basePrompt;
    return `${basePrompt}\n\nArt style (selected in extension settings):\n${stylePrompt}`;
}

async function refineReferenceDescription(text, signal) {
    const settings = getSettings();
    const source = String(text || '').trim();
    if (!source) throw new Error('Сначала введите описание');
    const endpoint = settings.promptGenEndpoint || settings.endpoint;
    const apiKey = settings.promptGenApiKey || settings.apiKey;
    const model = settings.promptGenModel;
    if (!endpoint || !apiKey || !model) throw new Error('Для AI-уточнения настройте модель промпта (раздел «Генерация промпта»)');
    const response = await fetch(buildOpenAIUrl(endpoint, 'chat/completions'), {
        method: 'POST',
        headers: buildAuthHeaders(apiKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
            model,
            temperature: 0.4,
            max_tokens: 400,
            messages: [{
                role: 'user',
                content: 'Rewrite the following character appearance notes into a concise English description for an image model. Focus on body type, height, proportions, skin tone, face, hair and clothing details if present. 2-5 sentences, no preamble, no markdown.\n\n' + source,
            }],
        }),
        signal,
    });
    if (!response.ok) throw new Error(`Prompt API (${response.status}): ${(await response.text().catch(() => '')).slice(0, 300)}`);
    const result = await response.json();
    const refined = result.choices?.[0]?.message?.content?.trim();
    if (!refined) throw new Error('Модель вернула пустой ответ');
    return refined;
}

function buildRefGenImageRefs(state = {}) {
    const refs = [];
    const name = String(state.name || '').trim() || 'Character';
    if (state.characterImage) refs.push({ type: 'face', name, data: state.characterImage, mimeType: detectMimeType(state.characterImage) });
    if (state.outfitImage) refs.push({ type: 'clothing', name, outfitName: 'outfit', description: 'copy the outfit only, not the face or body', data: state.outfitImage, mimeType: detectMimeType(state.outfitImage) });
    return refs;
}

async function imageResultToBase64(result) {
    let value = String(result || '');
    if (/^https?:\/\//i.test(value)) {
        const blob = await (await fetch(value)).blob();
        value = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(String(reader.result || ''));
            reader.onerror = reject;
            reader.readAsDataURL(blob);
        });
    }
    const base64 = value.startsWith('data:') ? value.split(',')[1] : value;
    if (!base64) throw new Error('Не удалось прочитать картинку из ответа');
    return base64;
}

/** Generates the reference via the main image API or the custom one. Returns raw base64. */
async function generateReferenceImage(state, onStatus, signal) {
    const settings = getSettings();
    const prompt = String(state.generatedPrompt || '').trim() || buildRefGenEffectivePrompt(state);
    // Same format rules as every other picture request (AVIF / GIF / BMP → JPEG, non-pictures dropped).
    const imageRefs = (await normalizeReferenceImages({ imageRefs: buildRefGenImageRefs(state), warnings: [] })).imageRefs;

    if (settings.refGenSource === 'custom') {
        if (!settings.refGenEndpoint || !settings.refGenApiKey || !settings.refGenModel) {
            throw new Error('Заполните endpoint, ключ и модель генератора референсов');
        }
        onStatus?.('Генерация (свой API)...');
        if (isCloseRouterEndpoint(settings.refGenEndpoint)) {
            const api = { endpoint: settings.refGenEndpoint, apiKey: settings.refGenApiKey, model: settings.refGenModel };
            const refData = { imageRefs, textOnlyClothing: [], textDirectives: [] };
            return imageResultToBase64(await generateImageCloseRouter(prompt, '', refData, { api, aspectRatio: '2:3', negativePrompt: '', signal }));
        }
        const content = [{ type: 'text', text: prompt }];
        for (const ref of imageRefs) content.push({ type: 'image_url', image_url: { url: `data:${ref.mimeType};base64,${ref.data}` } });
        const response = await fetch(buildOpenAIUrl(settings.refGenEndpoint, 'chat/completions'), {
            method: 'POST',
            headers: buildAuthHeaders(settings.refGenApiKey, { 'Content-Type': 'application/json' }),
            body: JSON.stringify({ model: settings.refGenModel, messages: [{ role: 'user', content }], modalities: ['image', 'text'] }),
            signal,
        });
        if (!response.ok) throw new Error(`API (${response.status}): ${(await response.text().catch(() => '')).slice(0, 300)}`);
        const image = parseImageFromApiResponse(await response.json());
        if (!image) throw new Error('В ответе нет картинки');
        return imageResultToBase64(image);
    }

    if (['novelai', 'novelai-direct'].includes(settings.apiType) && imageRefs.length) {
        toastr.warning('NovelAI не принимает картинки-референсы: будет использован только текст', 'Генератор');
    }
    const refData = { imageRefs, textOnlyClothing: [], textDirectives: [], warnings: [] };
    const result = await generateImageWithRetry(prompt, '', onStatus, { refData, negativePrompt: '', aspectRatio: '2:3', keepAspectRatio: true, signal });
    return imageResultToBase64(result);
}

/** Saves the generated reference as a wardrobe item, keeping description and prompt for later edits. */
function saveGeneratedReference(state, resizedImage) {
    if (!resizedImage) throw new Error('Сначала сгенерируйте картинку');
    const target = state.target === 'user' || isRpgWardrobeTarget(state.target) ? state.target : 'char';
    const name = String(state.itemName || '').trim() || `Референс ${String(state.name || '').trim() || ''}`.trim();
    const item = addWardrobeItem(name, resizedImage, target, state.category || 'full');
    item.description = String(state.refinedDescription || state.description || '').trim();
    item.refGen = {
        sourceDescription: String(state.description || ''),
        refinedDescription: String(state.refinedDescription || ''),
        finalPrompt: String(state.generatedPrompt || state.finalPrompt || ''),
        flags: normalizeRefGenFlags(state.flags),
        createdAt: Date.now(),
    };
    saveSettings();
    return item;
}

// ============================================================
// API PRESETS SYSTEM
// ============================================================

const PRESET_FIELDS = [
    'apiType', 'endpoint', 'apiKey', 'model',
    'size', 'quality', 'aspectRatio', 'imageSize',
    'naisteraModel', 'naisteraAspectRatio', 'naisteraNegativePrompt',
    'naisteraPreset', 'naisteraCharacterDescriptionsMode',
    'naisteraSendCharAvatar', 'naisteraSendUserAvatar',
    'naisteraPolling', 'naisteraPollIntervalMs', 'naisteraPollTimeoutMs',
    'novelaiModel', 'novelaiSize', 'novelaiAspectRatio', 'novelaiWidth', 'novelaiHeight', 'novelaiSteps',
    'novelaiScale', 'novelaiCfgRescale', 'novelaiSampler', 'novelaiScheduler', 'novelaiNegativePrompt',
    'novelaiSeed', 'novelaiSm', 'novelaiSmDyn', 'novelaiDecrisper', 'novelaiVarietyBoost'
];

function saveCurrentAsPreset(name) {
    const settings = getSettings();
    const preset = {
        id: 'preset_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
        name: name || 'Preset',
        createdAt: Date.now(),
    };
    for (const field of PRESET_FIELDS) {
        preset[field] = settings[field];
    }
    settings.apiPresets.push(preset);
    settings.activePresetId = preset.id;
    saveSettings();
    return preset;
}

const NOVELAI_API_TYPES = Object.freeze(['novelai', 'novelai-direct']);

/**
 * A preset only owns the provider fields of its own API type: choosing a Gemini/router preset must not touch the
 * NovelAI negative, size or steps (and the other way round). Common fields (API type, endpoint, key, model…) always apply.
 */
function presetFieldApplies(field, apiType) {
    if (field.startsWith('novelai')) return NOVELAI_API_TYPES.includes(apiType);
    if (field.startsWith('naistera')) return apiType === 'naistera';
    return true;
}

function loadPreset(presetId) {
    const settings = getSettings();
    const preset = settings.apiPresets.find(p => p.id === presetId);
    if (!preset) return false;
    for (const field of PRESET_FIELDS) {
        if (Object.hasOwn(preset, field) && presetFieldApplies(field, preset.apiType)) {
            settings[field] = preset[field];
        }
    }
    settings.activePresetId = presetId;
    saveSettings();
    return true;
}

/**
 * Live presets: while a preset is selected, every edit of its fields is written into it, so nothing «resets»
 * the next time the preset is chosen (no need to press «Обновить пресет»). Switching to another API type while a
 * preset is selected detaches the preset instead of rewriting it.
 */
function syncActivePresetFromSettings(settings) {
    if (!settings?.activePresetId || !Array.isArray(settings.apiPresets)) return;
    const preset = settings.apiPresets.find(p => p.id === settings.activePresetId);
    if (!preset) { settings.activePresetId = null; return; }
    if (preset.apiType && settings.apiType !== preset.apiType) {
        settings.activePresetId = null;
        const select = typeof document !== 'undefined' ? document.getElementById('iig_preset_select') : null;
        if (select) select.value = '';
        return;
    }
    for (const field of PRESET_FIELDS) {
        if (presetFieldApplies(field, preset.apiType)) preset[field] = settings[field];
    }
}

function deletePreset(presetId) {
    const settings = getSettings();
    settings.apiPresets = settings.apiPresets.filter(p => p.id !== presetId);
    if (settings.activePresetId === presetId) settings.activePresetId = null;
    if (Array.isArray(settings.styleGalleryItems)) {
        for (const item of settings.styleGalleryItems) {
            if (item && item.presetId === presetId) item.presetId = '';
        }
    }
    saveSettings();
}

function updatePresetFromCurrent(presetId) {
    const settings = getSettings();
    const preset = settings.apiPresets.find(p => p.id === presetId);
    if (!preset) return;
    for (const field of PRESET_FIELDS) {
        preset[field] = settings[field];
    }
    saveSettings();
}

function renderPresetSelect() {
    const settings = getSettings();
    const select = document.getElementById('iig_preset_select');
    if (!select) return;
    const currentVal = settings.activePresetId || '';
    select.innerHTML = '<option value="">-- без пресета --</option>';
    for (const p of settings.apiPresets) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        opt.selected = p.id === currentVal;
        select.appendChild(opt);
    }
}

// ============================================================
// FULL SETTINGS PRESETS
// Snapshot of every setting (API, style/negative/prompt selection,
// display mode, avatars, injection, retries...). Libraries and
// per-character data stay shared and are NOT stored in a preset.
// ============================================================

const FULL_PRESET_EXCLUDED_KEYS = new Set([
    // Wardrobe, hairstyles, makeup & accessories (items and which item is worn)
    'wardrobeItems', 'activeWardrobeChar', 'activeWardrobeUser', 'activeWardrobeRpg',
    'hairstyleItems', 'activeHairstyleChar', 'activeHairstyleUser',
    'makeupItems', 'activeMakeupChar', 'activeMakeupUser',
    'accessoryItems', 'activeAccessoriesChar', 'activeAccessoriesUser',
    'starterCosmeticsSeeded',
    // Per-character data
    'characterProfiles', 'characterReferenceLibrary', '_characterProfilesMigrated',
    'characterLibrarySelectedKind', 'characterLibrarySelectedKey', 'npcReferences',
    'npcFolders', 'npcFolderCollapsed', 'npcUnfiledCollapsed',
    // Shared libraries: a preset stores which items are selected, not the items
    'styleGalleryItems', 'negativeGalleryItems', 'promptInstructionItems',
    // Preset storage itself and pure UI state
    'apiPresets', 'fullPresets', 'activeFullPresetId', 'collapsedSections',
    'settingsUiState', 'wardrobeSort', 'wardrobeDockCollapsed', 'wardrobeTagsVisible', 'wardrobeHiddenTags', 'wardrobeCardSize', 'wardrobeViewMode', 'promptAppearanceOpen',
    'recentModels', 'promptGenModelTemperatures',
    // Image Studio UI preferences & per-user templates/rules
    'studioButtonVisible', 'studioShowMetaBadge', 'studioConfirmDelete',
    'studioCustomTemplates', 'studioRewriteContext', 'studioRewriteBackend',
    'studioRewriteModel', 'studioPresetRuleByName',
]);

function getFullPresetKeys() {
    return Object.keys(defaultSettings).filter(key => !FULL_PRESET_EXCLUDED_KEYS.has(key));
}

function snapshotFullPresetValues(settings = getSettings()) {
    const values = {};
    for (const key of getFullPresetKeys()) {
        if (Object.hasOwn(settings, key)) values[key] = structuredClone(settings[key]);
    }
    return values;
}

function saveCurrentAsFullPreset(name) {
    const settings = getSettings();
    const preset = {
        id: 'fullpreset_' + Date.now() + '_' + Math.random().toString(36).substring(2, 6),
        name: String(name || '').trim() || 'Пресет',
        createdAt: Date.now(),
        updatedAt: Date.now(),
        values: snapshotFullPresetValues(settings),
    };
    settings.fullPresets.push(preset);
    settings.activeFullPresetId = preset.id;
    saveSettings();
    return preset;
}

function updateFullPresetFromCurrent(presetId) {
    const settings = getSettings();
    const preset = settings.fullPresets.find(p => p.id === presetId);
    if (!preset) return null;
    preset.values = snapshotFullPresetValues(settings);
    preset.updatedAt = Date.now();
    saveSettings();
    return preset;
}

function applyFullPreset(presetId) {
    const settings = getSettings();
    const preset = settings.fullPresets.find(p => p.id === presetId);
    if (!preset || !preset.values || typeof preset.values !== 'object') return null;
    const allowed = new Set(getFullPresetKeys());
    for (const [key, value] of Object.entries(preset.values)) {
        // Keys missing from an older preset keep their current value.
        if (allowed.has(key)) settings[key] = structuredClone(value);
    }
    settings.activeFullPresetId = presetId;
    getSettings(); // re-run normalization (drops selections of deleted styles etc.)
    saveSettings();
    return preset;
}

function renameFullPreset(presetId, name) {
    const settings = getSettings();
    const preset = settings.fullPresets.find(p => p.id === presetId);
    const clean = String(name || '').trim();
    if (!preset || !clean) return null;
    preset.name = clean;
    saveSettings();
    return preset;
}

function deleteFullPreset(presetId) {
    const settings = getSettings();
    settings.fullPresets = settings.fullPresets.filter(p => p.id !== presetId);
    if (settings.activeFullPresetId === presetId) settings.activeFullPresetId = null;
    saveSettings();
}

function renderFullPresetSelect() {
    const settings = getSettings();
    const select = document.getElementById('iig_full_preset_select');
    if (!select) return;
    const currentVal = settings.activeFullPresetId || '';
    select.innerHTML = '<option value="">-- без пресета --</option>';
    for (const p of settings.fullPresets) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.name;
        opt.selected = p.id === currentVal;
        select.appendChild(opt);
    }
}

// Re-render the whole settings panel in place so every control shows the loaded values.
function rebuildSettingsUI() {
    const oldRoot = document.getElementById('iig_settings_root');
    if (!oldRoot) return;
    closeFaqHints();
    const oldContent = oldRoot.querySelector('.inline-drawer-content');
    const wasOpen = !!oldContent && getComputedStyle(oldContent).display !== 'none';
    createSettingsUI(oldRoot);
    if (!wasOpen) return;
    const root = document.getElementById('iig_settings_root');
    const content = root?.querySelector('.inline-drawer-content');
    if (content) content.style.display = 'block';
    root?.querySelector('.inline-drawer-icon')?.classList.replace('down', 'up');
}

function bindFullPresetEvents() {
    const getSelectedPreset = () => {
        const presetId = document.getElementById('iig_full_preset_select')?.value;
        if (!presetId) { toastr.warning('Сначала выберите пресет', 'Пресеты настроек'); return null; }
        return getSettings().fullPresets.find(p => p.id === presetId) || null;
    };

    document.getElementById('iig_full_preset_select')?.addEventListener('change', (e) => {
        const presetId = e.target.value;
        if (!presetId) {
            getSettings().activeFullPresetId = null;
            saveSettings();
            return;
        }
        const preset = applyFullPreset(presetId);
        if (!preset) { toastr.error('Пресет не найден', 'Пресеты настроек'); return; }
        rebuildSettingsUI();
        applyImageDisplayMode();
        updateWardrobeInjection();
        updateImageModeInjection();
        toastr.success(`Пресет "${preset.name}" загружен`, 'Пресеты настроек');
    });

    document.getElementById('iig_full_preset_save')?.addEventListener('click', () => {
        const name = prompt('Название пресета настроек:');
        if (!name?.trim()) return;
        const preset = saveCurrentAsFullPreset(name);
        renderFullPresetSelect();
        toastr.success(`Пресет "${preset.name}" сохранён`, 'Пресеты настроек');
    });

    document.getElementById('iig_full_preset_update')?.addEventListener('click', () => {
        const preset = getSelectedPreset();
        if (!preset) return;
        if (!confirm(`Перезаписать пресет "${preset.name}" текущими настройками?`)) return;
        updateFullPresetFromCurrent(preset.id);
        toastr.success(`Пресет "${preset.name}" обновлён`, 'Пресеты настроек');
    });

    document.getElementById('iig_full_preset_rename')?.addEventListener('click', () => {
        const preset = getSelectedPreset();
        if (!preset) return;
        const name = prompt('Новое название:', preset.name);
        if (!name?.trim()) return;
        renameFullPreset(preset.id, name);
        renderFullPresetSelect();
    });

    document.getElementById('iig_full_preset_delete')?.addEventListener('click', () => {
        const preset = getSelectedPreset();
        if (!preset) return;
        if (!confirm(`Удалить пресет "${preset.name}"?`)) return;
        deleteFullPreset(preset.id);
        renderFullPresetSelect();
        toastr.info(`Пресет "${preset.name}" удалён`, 'Пресеты настроек');
    });
}

// ============================================================
// FAQ / HELP HINTS
// ============================================================

const FAQ_HINTS = Object.freeze({
    display_mode: {
        '#iig_image_display_mode': 'Инлайн: картинка между абзацами. Внешние блоки: картинки внутри HTML-артефактов.',
        '#iig_inject_image_mode': 'Если prompt.md уже в пресете — выключите, чтобы не дублировать инструкцию.',
        '#iig_image_mode_depth': 'На сколько сообщений от конца чата вставлять инструкцию (0 = после последнего).',
    },
    studio: {
        _section: 'Студия картинок: ручная генерация, переделка идеи через модель чата или свой API, референсы, пакеты и правка готовых изображений.',
        '#iig_studio_button_visible': 'Показывать кнопку палитры для быстрого открытия Студии в панели ввода чата.',
        '#iig_studio_show_meta_badge': 'Показывать на карточках Студии бейдж модели, качества и формата.',
        '#iig_studio_confirm_delete': 'Спрашивать подтверждение перед удалением картинок и файлов Студии.',
        '#iig_open_studio_btn': 'Открыть окно Студии прямо сейчас.',
    },
    api: {
        '#iig_api_type': 'OpenAI-совместимые, Gemini (через nano-banana), Naistera, NovelAI.',
        '#iig_endpoint': 'URL API (например, https://api.openai.com/v1 или локальный прокси).',
        '#iig_model': 'Имя модели (dall-e-3, flux-1.1-pro и т.д.).',
        '#iig_aspect_ratio': 'Соотношение сторон. Тег в промпте имеет приоритет.',
        '#iig_image_size': 'Разрешение. 1K, 2K или 4K (поддержка зависит от модели).',
    },
    prompt_generator: {
        '#iig_prompt_gen_source': 'Откуда брать подключение: текущее подключение SillyTavern, сохранённый профиль SillyTavern (без передачи ключей наружу) или свой API.',
        '#iig_prompt_gen_profile': 'Профиль подключения из Connection Manager SillyTavern. Ключи остаются в секретах сервера SillyTavern.',
        '#iig_prompt_gen_endpoint': 'Endpoint модели, которая генерирует prompt картинки из сообщения (для режима «Свой API»).',
        '#iig_prompt_instruction_select': 'Шаблон инструкции (обычная картинка, комикс и т.д.).',
        '#iig_prompt_gen_max_tokens': 'Максимальная длина prompt (64–8192).',
    },
    style: {
        '#iig_default_style': 'Стиль по умолчанию (например, "anime", "3d render"). Можно оставить пустым.',
        '#iig_style_prompt': 'Текст, который добавится к prompt при выборе этого стиля.',
        '#iig_style_negative_prompt': 'Необязательный негатив, который включается автоматически вместе с этим стилем. Оставьте пустым, если стилю негатив не нужен.',
    },
    avatars: {
        '#iig_auto_detect_names': 'Авто-поиск имён в промпте и отправка их лиц как референсов.',
        '#iig_send_char_avatar': 'Отправлять лицо персонажа как референс во все промпты (даже если имя не упомянуто).',
        '#iig_send_user_avatar': 'Отправлять лицо юзера как референс во все промпты.',
    },
    wardrobe_char: {
        '#iig_wardrobe_char_name': 'Название outfit (пальто, летнее платье и т.д.).',
        '#iig_wardrobe_char_file': 'Загрузить картинку outfit. Система опишет её через vision API.',
    },
    wardrobe_inject: {
        '#iig_inject_wardrobe': 'Вставлять описание активной одежды в промпт чата.',
        '#iig_wardrobe_send_mode': 'Что отправлять в генерацию картинок: фото одежды с текстом или только текст.',
        '#iig_wardrobe_injection_depth': 'На сколько сообщений от конца чата вставлять описание одежды.',
    },
    vision: {
        '#iig_wardrobe_desc_endpoint': 'API для vision-описаний (GPT-4o, Claude 3.5 Sonnet и т.д.).',
        '#iig_wardrobe_desc_prompt': 'Инструкция для vision модели: что описывать на картинке outfit.',
    },
    refgen: {
        _section: 'Отдельный API для вкладки «Генератор» в гардеробе. Если поля пустые, используется основной API. В самой вкладке источник переключается между «основной» и «этот».',
        '#iig_refgen_endpoint': 'URL OpenAI-совместимого API для референсов (например, https://api.example.com/v1).',
        '#iig_refgen_api_key': 'Ключ этого API. Хранится в настройках SillyTavern, кнопка с глазом показывает его.',
        '#iig_refgen_model': 'Модель для картинок-референсов. AI-уточнение описания идёт через модель из «Генерации промпта».',
    },
    wardrobe_user: {
        _section: 'Одежда юзера. Для RPG-персонажей наряды добавляются кнопкой «+» прямо в гардеробе, на их вкладке.',
    },
    hairstyle_mode: {
        _section: 'Что отправлять в генерацию для причёсок, макияжа и аксессуаров: картинку с текстом, только текст или ничего.',
    },
    makeup_char: {
        _section: 'Макияж персонажа: заменяет макияж в базовом описании внешности, не трогая цвет глаз и черты лица.',
    },
    makeup_user: {
        _section: 'Макияж юзера: можно выбрать готовый набор или добавить свой текстом / фото.',
    },
    accessory_char: {
        _section: 'Аксессуары персонажа: можно выбрать сразу несколько (очки, чокер, серьги и т.д.).',
    },
    accessory_user: {
        _section: 'Аксессуары юзера: можно надеть несколько аксессуаров одновременно.',
    },
    npc: {
        _section: 'Дополнительные персонажи (NPC). Если их имя упомянуто в промпте, система отправит их лица как референсы.',
    },
    character_library: {
        _section: 'Профили персонажей и юзера. Включают лицо, описание внешности и RPG-режим с несколькими телами.',
    },
    errors: {
        '#iig_max_retries': 'Сколько раз повторять запрос при ошибке сети (0 = не повторять).',
        '#iig_retry_delay': 'Задержка между попытками (мс).',
        '#iig_request_timeout': 'Таймаут запроса (сек). Увеличьте для медленных моделей.',
    },
});

let activeFaqSection = null;

function clearFaqHints() {
    document.querySelectorAll('.iig-faq-hint').forEach(hint => hint.remove());
    document.querySelectorAll('.iig-collapsible.iig-hints-open').forEach(section => section.classList.remove('iig-hints-open'));
    document.querySelectorAll('.iig-faq-highlight').forEach(el => el.classList.remove('iig-faq-highlight'));
    document.querySelectorAll('.iig-faq-btn.iig-faq-active').forEach(btn => {
        btn.classList.remove('iig-faq-active');
        btn.setAttribute('aria-pressed', 'false');
    });
}

function toggleFaqHints(sectionId, button) {
    const section = button?.closest('.iig-collapsible');
    const wasActive = activeFaqSection === sectionId;
    clearFaqHints();
    activeFaqSection = null;
    if (wasActive || !section) return;

    // The section's own hint texts (p.hint) are hidden until «?» is pressed.
    const hints = FAQ_HINTS[sectionId] || {};
    activeFaqSection = sectionId;
    section.classList.add('iig-hints-open');
    button.classList.add('iig-faq-active');
    button.setAttribute('aria-pressed', 'true');

    // Hints are only visible inside an expanded section.
    if (section.classList.contains('collapsed')) section.classList.remove('collapsed');

    const content = section.querySelector('.iig-collapsible-content');
    // A section with its own hint text does not need the short FAQ line on top as well.
    if (hints._section && content && !content.querySelector('p.hint')) {
        const badge = document.createElement('div');
        badge.className = 'iig-faq-hint iig-faq-section-hint';
        badge.setAttribute('role', 'note');
        badge.textContent = hints._section;
        content.insertBefore(badge, content.firstChild);
    }

    for (const [selector, text] of Object.entries(hints)) {
        if (selector === '_section') continue;
        const target = section.querySelector(selector);
        if (!target) continue;
        target.classList.add('iig-faq-highlight');
        const badge = document.createElement('div');
        badge.className = 'iig-faq-hint';
        badge.setAttribute('role', 'note');
        badge.textContent = text;
        const row = target.closest('.flex-row, .checkbox_label') || target;
        row.insertAdjacentElement('afterend', badge);
    }
}

function closeFaqHints() {
    if (!activeFaqSection) return false;
    clearFaqHints();
    activeFaqSection = null;
    return true;
}

let faqEscBound = false;

function initFaqButtons() {
    document.querySelectorAll('#extensions_settings .iig-collapsible-header, #iig-fusion-overlay .iig-collapsible-header').forEach(header => {
        const section = header.closest('.iig-collapsible');
        const sectionId = section?.dataset.sectionId;
        // «?» for every section with hints: FAQ lines or its own hint texts, which stay hidden until it is pressed.
        if (!sectionId || header.querySelector('.iig-faq-btn')) return;
        if (!FAQ_HINTS[sectionId] && !section.querySelector('p.hint')) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'iig-faq-btn';
        button.dataset.sectionId = sectionId;
        button.title = 'Подсказки по разделу';
        button.setAttribute('aria-label', button.title);
        button.setAttribute('aria-pressed', 'false');
        button.innerHTML = '<i class="fa-solid fa-circle-question" aria-hidden="true"></i>';
        // Do not let the click (or Enter/Space) toggle the section collapse.
        button.addEventListener('click', event => {
            event.stopPropagation();
            toggleFaqHints(sectionId, button);
        });
        header.appendChild(button);
    });
    if (faqEscBound) return;
    faqEscBound = true;
    document.addEventListener('keydown', event => {
        if (event.key === 'Escape' && closeFaqHints()) event.stopPropagation();
    });
}

// ============================================================
// TABBED SETTINGS LAYOUT
// ============================================================
// The settings markup is still a flat list of .iig-collapsible sections (all ids and bindings stay the
// same). organizeSettingsTabs() moves those sections into tabs → sub-tabs so only one block is visible
// at a time instead of a long column of collapsible rows.
// A sub-tab either lists `sections`, or has `byTarget` — then a Персонаж / Юзер switch picks the section.

const SETTINGS_TABS = Object.freeze([
    { id: 'main', label: 'Основное', icon: 'fa-sliders', subs: [
        { id: 'api', label: 'API', icon: 'fa-plug', sections: ['api'] },
        { id: 'display', label: 'Отображение', icon: 'fa-image', sections: ['display_mode'] },
        { id: 'studio', label: 'Студия', icon: 'fa-palette', sections: ['studio'] },
        { id: 'errors', label: 'Повторы и логи', icon: 'fa-gear', sections: ['errors'] },
    ] },
    { id: 'people', label: 'Персонажи', icon: 'fa-users', subs: [
        { id: 'profiles', label: 'Профили персонажей', icon: 'fa-id-card', sections: ['character_library'] },
        { id: 'npc', label: 'NPC', icon: 'fa-masks-theater', sections: ['npc'] },
        { id: 'refgen', label: 'API рефов', icon: 'fa-dna', sections: ['refgen'] },
    ] },
    { id: 'prompt', label: 'Промпт и стиль', icon: 'fa-wand-magic-sparkles', subs: [
        { id: 'generator', label: 'Генератор промпта', icon: 'fa-wand-magic-sparkles', sections: ['prompt_generator'] },
        { id: 'style', label: 'Стили и негативы', icon: 'fa-palette', sections: ['style'] },
    ] },
    { id: 'wardrobe', label: 'Гардероб', icon: 'fa-shirt', subs: [
        { id: 'outfits', label: 'Наряды', icon: 'fa-shirt', byTarget: { char: 'wardrobe_char', user: 'wardrobe_user' } },
        { id: 'accessories', label: 'Аксессуары', icon: 'fa-gem', byTarget: { char: 'accessory_char', user: 'accessory_user' } },
        { id: 'hair', label: 'Причёски', icon: 'fa-scissors', byTarget: { char: 'hairstyle_char', user: 'hairstyle_user' } },
        { id: 'makeup', label: 'Макияж', icon: 'fa-paintbrush', byTarget: { char: 'makeup_char', user: 'makeup_user' } },
        { id: 'send', label: 'Отправка', icon: 'fa-paper-plane', sections: ['wardrobe_inject', 'hairstyle_mode'] },
        { id: 'vision', label: 'Описание по фото', icon: 'fa-eye', sections: ['vision'] },
    ] },
]);

const SETTINGS_TARGETS = Object.freeze([
    { id: 'char', label: 'Персонаж', icon: 'fa-user' },
    { id: 'user', label: 'Юзер', icon: 'fa-user-pen' },
]);

function getSettingsUiState(settings = getSettings()) {
    const state = settings.settingsUiState && typeof settings.settingsUiState === 'object' ? settings.settingsUiState : {};
    if (!SETTINGS_TABS.some(tab => tab.id === state.tab)) state.tab = SETTINGS_TABS[0].id;
    if (!state.sub || typeof state.sub !== 'object') state.sub = {};
    if (!SETTINGS_TARGETS.some(t => t.id === state.target)) state.target = 'char';
    settings.settingsUiState = state;
    return state;
}

function buildSettingsTabButton(cls, id, label, icon, active) {
    return `<button type="button" class="${cls}${active ? ' iig-active' : ''}" data-id="${escapeHtml(id)}" role="tab" aria-selected="${active}"><i class="fa-solid ${icon}" aria-hidden="true"></i><span>${escapeHtml(label)}</span></button>`;
}

function organizeSettingsTabs() {
    const root = document.querySelector('#iig_settings_root .inline-drawer-content');
    if (!root || root.querySelector('.iig-settings-tabs')) return;

    const sectionById = new Map();
    root.querySelectorAll(':scope > .iig-collapsible').forEach(section => sectionById.set(section.dataset.sectionId, section));

    const nav = document.createElement('div');
    nav.className = 'iig-settings-tabs';
    nav.setAttribute('role', 'tablist');
    const panes = document.createElement('div');
    panes.className = 'iig-settings-panes';

    for (const tab of SETTINGS_TABS) {
        nav.insertAdjacentHTML('beforeend', buildSettingsTabButton('iig-settings-tab', tab.id, tab.label, tab.icon, false));
        const pane = document.createElement('div');
        pane.className = 'iig-settings-pane';
        pane.dataset.tab = tab.id;
        pane.innerHTML = `
            <div class="iig-settings-subtabs" role="tablist">${tab.subs.map(sub => buildSettingsTabButton('iig-settings-subtab', sub.id, sub.label, sub.icon, false)).join('')}</div>
            ${tab.subs.some(sub => sub.byTarget) ? `<div class="iig-settings-target" role="tablist" aria-label="Чей">${SETTINGS_TARGETS.map(t => buildSettingsTabButton('iig-settings-target-btn', t.id, t.label, t.icon, false)).join('')}</div>` : ''}
            <div class="iig-settings-pane-body"></div>`;
        const body = pane.querySelector('.iig-settings-pane-body');
        for (const sub of tab.subs) {
            const ids = sub.byTarget ? Object.values(sub.byTarget) : sub.sections;
            for (const id of ids) {
                const section = sectionById.get(id);
                if (!section) continue;
                section.classList.add('iig-in-tab');
                section.classList.remove('collapsed');
                section.dataset.tabSub = sub.id;
                body.appendChild(section);
                sectionById.delete(id);
            }
        }
        panes.appendChild(pane);
    }

    // Anything not mapped to a tab (e.g. a section added later) stays visible in «Основное».
    const leftovers = [...sectionById.values()];
    root.appendChild(nav);
    root.appendChild(panes);
    const mainBody = panes.querySelector('.iig-settings-pane[data-tab="main"] .iig-settings-pane-body');
    leftovers.forEach(section => mainBody?.appendChild(section));

    nav.addEventListener('click', event => {
        const button = event.target.closest('.iig-settings-tab');
        if (!button) return;
        getSettingsUiState().tab = button.dataset.id;
        applySettingsTabs();
        saveSettings();
    });
    panes.addEventListener('click', event => {
        const subButton = event.target.closest('.iig-settings-subtab');
        const targetButton = event.target.closest('.iig-settings-target-btn');
        if (!subButton && !targetButton) return;
        const state = getSettingsUiState();
        if (subButton) state.sub[subButton.closest('.iig-settings-pane').dataset.tab] = subButton.dataset.id;
        if (targetButton) state.target = targetButton.dataset.id;
        applySettingsTabs();
        saveSettings();
    });

    applySettingsTabs();
}

function applySettingsTabs() {
    const root = document.querySelector('#iig-fusion-overlay') || document.querySelector('#iig_settings_root');
    if (!root) return;
    root.classList.remove('iig-fusion-home-open');
    const homeButton = root.querySelector('.iig-fusion-home-button');
    homeButton?.classList.remove('is-active');
    homeButton?.removeAttribute('aria-current');
    const state = getSettingsUiState();
    const setActive = (button, active) => {
        button.classList.toggle('iig-active', active);
        button.setAttribute('aria-selected', String(active));
    };

    for (const tab of SETTINGS_TABS) {
        const pane = root.querySelector(`.iig-settings-pane[data-tab="${tab.id}"]`);
        if (!pane) continue;
        const tabActive = state.tab === tab.id;
        pane.hidden = !tabActive;
        const tabButton = root.querySelector(`.iig-settings-tab[data-id="${tab.id}"]`);
        if (tabButton) setActive(tabButton, tabActive);

        const sub = tab.subs.find(s => s.id === state.sub[tab.id]) || tab.subs[0];
        pane.querySelectorAll('.iig-settings-subtab').forEach(b => setActive(b, b.dataset.id === sub.id));
        const targetRow = pane.querySelector('.iig-settings-target');
        if (targetRow) {
            targetRow.hidden = !sub.byTarget;
            targetRow.querySelectorAll('.iig-settings-target-btn').forEach(b => setActive(b, b.dataset.id === state.target));
        }
        const visible = new Set(sub.byTarget ? [sub.byTarget[state.target]] : sub.sections);
        pane.querySelectorAll('.iig-settings-pane-body > .iig-collapsible').forEach(section => {
            const known = section.classList.contains('iig-in-tab');
            section.hidden = known ? !visible.has(section.dataset.sectionId) : false;
        });
    }
    refreshFusionWindowHeader(root);
}

// ============================================================
// COLLAPSIBLE SECTIONS
// ============================================================

function initCollapsibleSections() {
    const settings = getSettings();
    document.querySelectorAll('.iig-collapsible-header').forEach(header => {
        const section = header.closest('.iig-collapsible');
        if (!section) return;
        // Sections inside the tabbed layout are always expanded; the header is just a title + FAQ button.
        if (section.classList.contains('iig-in-tab')) return;
        const sectionId = section.dataset.sectionId;

        // Restore saved state
        if (sectionId && settings.collapsedSections[sectionId]) {
            section.classList.add('collapsed');
        }

        header.addEventListener('click', () => {
            section.classList.toggle('collapsed');
            if (sectionId) {
                settings.collapsedSections[sectionId] = section.classList.contains('collapsed');
                saveSettings();
            }
        });
    });
}

// ============================================================
// NAME DETECTION
// ============================================================

// ============================================================
// NAME MATCHING (who is in the picture?)
// ============================================================
// A reference (face / outfit / appearance text) is sent only for people the image prompt actually mentions.
// - A name field may hold several names: "Иван Петров, Ваня, Ivan" (separators: , ; | / or new line).
// - Every name also counts by its separate words ("Петров" alone matches "Иван Петров"), except titles and
//   generic placeholders ("user", "персонаж", "Lord", "капитан"…), which never trigger on their own.
// - Cyrillic names are also searched in Latin transliteration, because chat models write image prompts in English.
// - Russian case endings are tolerated ("Ева" also finds "Еву", "Евой").
// - Word boundaries are Unicode-aware (plain \b only knows Latin letters).

const NAME_IGNORED_WORDS = new Set([
    'user', 'char', 'character', 'persona', 'you', 'me', 'npc', 'bot', 'the', 'and', 'of', 'man', 'woman', 'girl', 'boy',
    'mr', 'mrs', 'ms', 'miss', 'sir', 'lady', 'lord', 'king', 'queen', 'prince', 'princess', 'captain', 'capt', 'major',
    'colonel', 'lt', 'lieutenant', 'sergeant', 'doctor', 'dr', 'professor', 'prof', 'officer', 'detective', 'agent',
    'юзер', 'пользователь', 'персонаж', 'персона', 'бот', 'нпс', 'господин', 'госпожа', 'капитан', 'майор', 'полковник',
    'лейтенант', 'сержант', 'доктор', 'профессор', 'король', 'королева', 'принц', 'принцесса', 'лорд', 'леди',
]);

const RU_TO_LATIN = Object.freeze({
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
    н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch',
    ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
});

/** SillyTavern can store Cyrillic inside the image tag attribute as &#1040;… — turn it back into letters. */
function decodeNumericEntities(text) {
    const value = String(text ?? '');
    if (!value.includes('&#')) return value;
    return value
        .replace(/&#x([0-9a-f]+);/gi, (match, hex) => { try { return String.fromCodePoint(parseInt(hex, 16)); } catch (_) { return match; } })
        .replace(/&#(\d+);/g, (match, dec) => { try { return String.fromCodePoint(parseInt(dec, 10)); } catch (_) { return match; } });
}

function transliterateRu(text) {
    return String(text || '').toLowerCase().replace(/[а-яё]/g, letter => RU_TO_LATIN[letter] ?? letter);
}

/** "Иван Петров, Ваня; Ivan" → ['Иван Петров', 'Ваня', 'Ivan'] */
function splitNameList(value) {
    const list = Array.isArray(value) ? value : [value];
    return list.flatMap(item => String(item ?? '').split(/[,;|/\n]+/)).map(name => name.trim()).filter(Boolean);
}

/**
 * All strings that should count as a mention of this person: Map<text, isTransliteration>.
 * Transliterations are matched loosely (see latinSpellingPattern), because «Эвелин Гринвелл» is written
 * "Eveline Grinwell" in English, «Андрей» — "Andrei", «Ксения» — "Xenia", «Орехов» — "Orehov" or "Orekhov".
 */
function buildNameVariants(names) {
    const variants = new Map();
    const add = raw => {
        const value = String(raw || '').trim().toLowerCase();
        if (value.length < 2 || NAME_IGNORED_WORDS.has(value) || /^\{\{.*\}\}$/.test(value)) return;
        if (!variants.has(value)) variants.set(value, false);
        if (/[а-яё]/.test(value)) {
            const latin = transliterateRu(value);
            if (latin.length >= 2 && !NAME_IGNORED_WORDS.has(latin) && !variants.has(latin)) variants.set(latin, true);
        }
    };
    for (const name of splitNameList(names)) {
        add(name);
        const words = name.split(/\s+/).filter(Boolean);
        if (words.length > 1) for (const word of words) if (word.replace(/[^\p{L}]/gu, '').length >= 3) add(word);
    }
    return variants;
}

const LATIN_SPELLING_ALTERNATIVES = Object.freeze({
    shch: '(?:shch|sch|sh)', kh: '(?:kh|h)', ks: '(?:ks|x)', ts: '(?:ts|tz|c)', iya: '(?:iya|ia|ija)',
    yu: '(?:yu|iu|ju|u)', ya: '(?:ya|ia|ja)', ey: '(?:ey|ei|ej|y)', v: '[vw]', y: '[yij]',
});

/** Loose pattern for an automatic transliteration: v/w, kh/h, ks/x…, plus up to 2 extra letters at the end (Evelin → Eveline). */
function latinSpellingPattern(latin) {
    return latin.split(/\s+/).map((word, index, words) => {
        const body = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
            .replace(/shch|kh|ks|ts|iya|yu|ya|ey|v|y/g, match => LATIN_SPELLING_ALTERNATIVES[match]);
        return index === words.length - 1 && word.length >= 4 ? `${body}[a-z]{0,2}` : body;
    }).join('\\s+');
}

function nameVariantPattern(variant, isTransliteration = false) {
    if (isTransliteration && /^[a-z\s]+$/.test(variant)) return latinSpellingPattern(variant);
    const escaped = variant.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    // Russian declension: a single Cyrillic word ending in a vowel/й/ь may change that ending (Ева → Еву, Евой).
    if (/^[а-яё]{3,}$/.test(variant) && /[аеёиоуыэюяйь]$/.test(variant)) {
        return `${escaped.slice(0, -1)}[а-яё]{0,3}`;
    }
    if (/^[а-яё]{4,}$/.test(variant)) return `${escaped}[а-яё]{0,3}`;
    return escaped;
}

/**
 * Names that are also ordinary words or image tags ("messy bob" haircut, "rose", "ivy", "will").
 * Such a name counts only when it is written with a capital letter: "Bob" is a person, "bob" is a haircut.
 */
const NAME_COMMON_WORDS = new Set([
    'bob', 'rob', 'bill', 'will', 'mark', 'jack', 'max', 'ray', 'art', 'frank', 'dean', 'drew', 'guy', 'gene', 'pat', 'rich',
    'nick', 'miles', 'chase', 'hunter', 'archer', 'mason', 'cooper', 'cliff', 'chip', 'bud', 'buddy', 'buck', 'colt', 'rex',
    'rocky', 'rusty', 'dusty', 'sandy', 'penny', 'sunny', 'misty', 'sky', 'skye', 'rain', 'storm', 'snow', 'river', 'reed',
    'stone', 'dawn', 'eve', 'may', 'june', 'april', 'august', 'summer', 'autumn', 'winter', 'faith', 'hope', 'grace', 'joy',
    'rose', 'lily', 'iris', 'violet', 'daisy', 'ivy', 'holly', 'hazel', 'amber', 'ruby', 'pearl', 'jade', 'coral', 'crystal',
    'ginger', 'honey', 'candy', 'cherry', 'olive', 'sage', 'fern', 'willow', 'ash', 'robin', 'wren', 'jay', 'raven', 'kitty',
    'bunny', 'angel', 'baby', 'doll', 'star', 'scarlet', 'scarlett', 'blue', 'red', 'silver', 'ebony', 'coco', 'sugar',
    'cookie', 'pepper', 'page', 'bambi', 'goldie', 'brandy', 'destiny', 'dot', 'flora', 'fawn',
    'роза', 'лилия', 'вера', 'надежда', 'любовь', 'лев', 'слава', 'мир', 'роман', 'заря', 'звезда',
]);

/** Regexps for every spelling of the names. `atStart` — only at the very beginning of the text (one tag). */
function nameRegexps(names, atStart = false) {
    const before = atStart ? '^\\s*' : '(?<![\\p{L}\\p{N}_])';
    return [...buildNameVariants(names)].map(([variant, isTransliteration]) => {
        const pattern = nameVariantPattern(variant, isTransliteration);
        if (NAME_COMMON_WORDS.has(variant)) {
            const capitalized = pattern.charAt(0).toUpperCase() + pattern.slice(1);
            return new RegExp(`${before}(?:${capitalized}|${variant.toUpperCase()})(?![\\p{L}\\p{N}_])`, 'u');
        }
        return new RegExp(`${before}${pattern}(?![\\p{L}\\p{N}_])`, 'iu');
    });
}

/** True when any of the names (or their words / transliterations) is mentioned in the prompt. */
function namesAppearInPrompt(names, prompt) {
    const text = decodeNumericEntities(prompt);
    if (!text) return false;
    return nameRegexps(names).some(regexp => regexp.test(text));
}

/**
 * Index of the first comma-separated tag that STARTS with one of the names ("Eveline", "Eveline smiling"), or -1.
 * "looking at Eveline" only mentions her — such a part of the prompt is about somebody else.
 */
function nameLeadsTagIndex(names, prompt) {
    const tags = decodeNumericEntities(prompt).split(',');
    const regexps = nameRegexps(names, true);
    const subjectPrefixRe = /^(?:(?:(?:\d+\+?|multiple\s+)?(?:boy|boys|girl|girls|other|others|person|people|solo)|(?:on\s+the\s+|in\s+the\s+)?(?:(?:top|upper|bottom|lower)\s+)?(?:left|right)(?:\s+side)?|(?:in\s+the\s+)?(?:center|centre|middle|foreground|midground|background))\b[\s:]+)+/i;
    return tags.findIndex(tag => {
        const clean = String(tag || '').trim();
        const stripped = clean.replace(subjectPrefixRe, '');
        return regexps.some(regexp => regexp.test(clean) || (stripped !== clean && regexp.test(stripped)));
    });
}

function nameAppearsInPrompt(name, prompt) {
    return namesAppearInPrompt([name], prompt);
}

/** NPC name + its «Другие имена» (array in old data, or a comma-separated string). */
function getNpcAliases(npc) {
    return splitNameList(npc?.aliases || []);
}

const NAME_VARIANTS_MAX = 20;

/** Request text for the «Сгенерировать имена» button: how this person's name can be written in RU/EN image prompts. */
function buildNameVariantsRequest(name, existing = [], context = '') {
    const known = splitNameList(existing);
    const notes = String(context || '').replace(/\s+/g, ' ').trim().slice(0, 1500);
    return [
        `Character name: ${String(name || '').trim()}`,
        known.length ? `Already known variants: ${known.join(', ')}` : null,
        notes ? `Character notes (look only for nicknames of THIS character): ${notes}` : null,
        '',
        'List how this character can be named in an image prompt written in English or in Russian:',
        '- full name, first name and surname, in the original script;',
        '- the same in English (Latin) spelling and in Russian (Cyrillic) spelling, with the usual transliteration;',
        '- common short forms of the first name (e.g. Aleksey → Alyosha, Lyosha; Алексей → Лёша) and nicknames from the notes.',
        'Do not add other characters, titles, roles, pronouns or generic words (girl, man, boss).',
        `Answer with ONE comma-separated line, at most ${NAME_VARIANTS_MAX} items, no numbering, no explanation.`,
    ].filter(line => line !== null).join('\n');
}

/** Model answer → name list, merged after the existing names (no duplicates, no repeat of the main name). */
function parseGeneratedNameList(text, existing = [], mainName = '') {
    const body = String(text || '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/```[a-z]*\n?|```/gi, '');
    const lines = body.split('\n').map(line => line.trim()).filter(Boolean);
    const listLines = lines.filter(line => line.includes(','));
    const candidates = splitNameList(listLines.length ? listLines.join(',') : lines.join(','))
        .map(item => item
            .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '')
            .replace(/^[^:]{0,40}:\s*/, '')
            .replace(/^["'«“„]+|["'»”.!]+$/g, '')
            .trim())
        .filter(item => item.length >= 2 && item.length <= 40 && item.split(/\s+/).length <= 4)
        .filter(item => /\p{L}/u.test(item) && !/[<>{}[\]=]/.test(item))
        .filter(item => !NAME_IGNORED_WORDS.has(item.toLowerCase()));
    const seen = new Set([String(mainName || '').trim().toLowerCase()]);
    const result = [];
    for (const item of [...splitNameList(existing), ...candidates]) {
        const key = item.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(item);
    }
    return result.slice(0, Math.max(NAME_VARIANTS_MAX, splitNameList(existing).length));
}

/** Short text answer: the wardrobe-description model if it is set up, otherwise the main chat model of SillyTavern. */
async function generateShortTextWithModel(promptText, { maxTokens = 2048 } = {}) {
    const settings = getSettings();
    const endpoint = settings.wardrobeDescEndpoint || settings.endpoint;
    const apiKey = settings.wardrobeDescApiKey || settings.apiKey;
    const model = settings.wardrobeDescModel;
    if (endpoint && apiKey && model) {
        const response = await fetch(buildOpenAIUrl(endpoint, 'chat/completions'), {
            method: 'POST',
            headers: buildAuthHeaders(apiKey, { 'Content-Type': 'application/json' }),
            body: JSON.stringify({ model, max_tokens: maxTokens, temperature: 0.2, messages: [{ role: 'user', content: promptText }] }),
        });
        if (!response.ok) throw new Error(`API ошибка (${response.status}): ${(await response.text().catch(() => '?')).slice(0, 300)}`);
        const result = await response.json();
        const answer = extractChatCompletionText(result, 'Короткий текст');
        if (!answer) throw new Error('Модель вернула пустой ответ');
        return answer;
    }
    const context = SillyTavern.getContext();
    if (typeof context.generateRaw !== 'function') {
        throw new Error('Выберите модель в «Описание гардероба» или подключите модель чата в SillyTavern');
    }
    const systemPrompt = 'You are a precise assistant. Follow the output format exactly.';
    // Newer SillyTavern takes one options object, older versions take positional arguments.
    const answer = context.generateRaw.length >= 2
        ? await context.generateRaw(promptText, null, false, false, systemPrompt, maxTokens)
        : await context.generateRaw({ prompt: promptText, systemPrompt, responseLength: maxTokens });
    if (!String(answer || '').trim()) throw new Error('Модель чата вернула пустой ответ');
    return String(answer).trim();
}

/** Asks the model for RU/EN spellings and short forms of a name; returns the merged list. */
async function generateNameVariants(name, existing = [], context = '') {
    const mainName = String(name || '').trim();
    if (!mainName) throw new Error('Сначала укажите имя');
    const answer = await generateShortTextWithModel(buildNameVariantsRequest(mainName, existing, context));
    const names = parseGeneratedNameList(answer, existing, mainName);
    iigLog('INFO', `Generated name variants for "${mainName}": ${names.join(', ')}`);
    return names;
}

/** Spinner on a «generate names» button while the request runs. */
async function runNameGenerationButton(button, task) {
    if (!button || button.disabled || button.classList.contains('disabled')) return;
    const html = button.innerHTML;
    button.disabled = true;
    button.classList.add('disabled');
    button.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>';
    try {
        await task();
    } catch (error) {
        iigLog('ERROR', `Name generation failed: ${error.message}`);
        toastr.error(`Ошибка: ${error.message}`, 'Имена');
    } finally {
        if (button.isConnected) {
            button.disabled = false;
            button.classList.remove('disabled');
            button.innerHTML = html;
        }
    }
}

// ============================================================
// 4-SLOT REFERENCE COLLECTOR
// ============================================================

const MAX_IMAGE_REFS = 4;

/**
 * Collects reference images with 4-slot priority system.
 * Priority: faces (char > user > NPCs) > clothing.
 * If clothing doesn't fit into 4 slots, it's returned as text-only.
 *
 * @param {string} prompt - Combined prompt text for name detection
 * @returns {{ imageRefs: Array, textOnlyClothing: Array, warnings: Array }}
 */
async function collectReferenceImages(prompt) {
    const settings = getSettings();
    const context = SillyTavern.getContext();
    // Outfit / hairstyle pictures stored as files are read into memory first (same bytes as before).
    await ensureWardrobeImagesLoaded(settings);

    const faceRefs = [];
    const clothingRefs = [];
    const textOnlyClothing = [];
    const textDirectives = [];
    const warnings = [];
    // Hairstyles and NPC outfits that belong to one person. NovelAI gets them inside that person's own prompt,
    // otherwise they are general tags and every figure in the picture wears them.
    const personTags = [];
    const personDirectives = new Set();
    const addPersonDirective = (name, description, directive, kind = 'outfit') => {
        textDirectives.push(directive);
        personDirectives.add(directive);
        personTags.push({ charName: name, description: String(description || '').trim(), kind });
    };

    const charName = context.characters?.[context.characterId]?.name || null;
    // The persona chosen in the extension, not the one active in SillyTavern; the chat model writes the chat persona
    // name, so that one finds her too.
    const userName = getExtensionPersona(settings).name || null;
    const userExtraNames = context.name1 && String(context.name1).trim() !== userName ? [String(context.name1).trim()] : [];
    // A bot whose picture was taken from another card is also found by that card's name.
    const charOwner = getExtensionCharacter(settings);
    const charExtraNames = charOwner?.picked && charOwner.name !== charName ? [charOwner.name] : [];

    const characterLibrary = await collectCharacterProfileReferences('char', settings);
    const userLibrary = await collectCharacterProfileReferences('user', settings);

    // Who is in the picture? A bot/persona is included when its name (or one of its profile names) is mentioned
    // in the prompt, or when «Всегда отправлять» is on. Their face, appearance text, outfit and hairstyle all follow
    // this decision, so people who are not in the scene do not take reference slots.
    const isNaisteraNovelAI = settings.apiType === 'naistera'
        && (typeof isNaisteraNovelAIModel === 'function'
            ? isNaisteraNovelAIModel(settings.naisteraModel)
            : /^novelai(?:-|$)/i.test(String(settings.naisteraModel || '').trim()));
    const textOnly = ['novelai', 'novelai-direct'].includes(settings.apiType) || isNaisteraNovelAI;
    const useNaisteraRefs = settings.apiType === 'naistera';
    // «Всегда отправлять аватар» is about pictures; NovelAI gets no pictures, so there a bot/persona is added
    // only when the prompt mentions them (otherwise e.g. the bot's tags leak into a "2girls" scene without him).
    const charAlways = !textOnly && Boolean(useNaisteraRefs ? settings.naisteraSendCharAvatar : settings.sendCharAvatar);
    const userAlways = !textOnly && Boolean(useNaisteraRefs ? settings.naisteraSendUserAvatar : settings.sendUserAvatar);
    const charMentioned = Boolean(charName) && namesAppearInPrompt([charName, ...charExtraNames, ...characterLibrary.names], prompt);
    const userMentioned = Boolean(userName) && namesAppearInPrompt([userName, ...userExtraNames, ...userLibrary.names], prompt);
    const includeChar = Boolean(charName) && (charAlways || (settings.autoDetectNames && charMentioned));
    const includeUser = Boolean(userName) && (userAlways || (settings.autoDetectNames && userMentioned));
    iigLog('INFO', `In scene: char "${charName}" ${includeChar ? 'yes' : 'no'} (mentioned: ${charMentioned}), user "${userName}" ${includeUser ? 'yes' : 'no'} (mentioned: ${userMentioned})`);

    const apiDescFormat = imageApiDescFormat(settings);
    const mergedAppearanceFlags = { char: { hair: false, makeup: false }, user: { hair: false, makeup: false } };
    const pushProfileAppearance = (libResult, target) => {
        const rawDescriptions = [...(libResult?.descriptions || [])];
        const baseApp = String(libResult?.appearance || '').trim();
        const hairItem = typeof getActiveHairstyleItem === 'function' ? getActiveHairstyleItem(target) : null;
        const makeupItem = typeof getActiveMakeupItem === 'function' ? getActiveMakeupItem(target, settings) : null;
        const hairDesc = hairItem && (settings.hairstyleSendMode || 'both') !== 'none' ? getItemDescription(hairItem, apiDescFormat) : '';
        const makeupDesc = makeupItem && (settings.makeupSendMode || 'both') !== 'none' ? getItemDescription(makeupItem, apiDescFormat) : '';
        if (baseApp && (hairDesc || makeupDesc) && typeof applyAppearanceOverrides === 'function') {
            const merged = applyAppearanceOverrides(baseApp, { hairstyle: hairDesc, makeup: makeupDesc, format: apiDescFormat });
            if (hairDesc) mergedAppearanceFlags[target].hair = true;
            if (makeupDesc) mergedAppearanceFlags[target].makeup = true;
            for (const directive of rawDescriptions) {
                const updated = directive.replace(baseApp, merged);
                textDirectives.push(updated);
                appearanceDirectives.add(updated);
            }
            return;
        }
        textDirectives.push(...rawDescriptions);
        for (const directive of rawDescriptions) appearanceDirectives.add(directive);
    };

    const appearanceDirectives = new Set();
    if (includeChar) pushProfileAppearance(characterLibrary, 'char');
    if (includeUser) pushProfileAppearance(userLibrary, 'user');

    // People in the picture with their own appearance text — NovelAI puts each of them into a separate character prompt.
    // appearanceDirectives marks the generic "[... APPEARANCE]" lines so NovelAI can drop them in favour of `people`.
    const people = [];
    if (includeChar) people.push({ name: charName, names: [charName, ...charExtraNames, ...characterLibrary.names], appearance: characterLibrary.appearance || '' });
    if (includeUser) people.push({ name: userName, names: [userName, ...userExtraNames, ...userLibrary.names], appearance: userLibrary.appearance || '' });

    // RPG characters (multi-character bots)
    const rpgRefs = await collectRpgCharacterReferences(prompt, settings);
    textDirectives.push(...rpgRefs.descriptions);
    for (const directive of rpgRefs.descriptions || []) appearanceDirectives.add(directive);
    people.push(...(rpgRefs.people || []));

    // ===== STEP 1: Collect face references (HIGHEST PRIORITY) =====

    const needCharAvatar = !textOnly && includeChar && !characterLibrary.hasPrimary;
    if (includeChar && characterLibrary.refs.length > 0) faceRefs.push(...characterLibrary.refs);

    if (needCharAvatar) {
        const charAvatar = await getCharacterAvatarBase64();
        if (charAvatar) {
            const resized = await resizeImageBase64(charAvatar, 768);
            faceRefs.push({
                data: resized,
                mimeType: detectMimeType(resized),
                name: charName || 'Character',
                type: 'face'
            });
            iigLog('INFO', `Face ref: "${charName}" added (${Math.round(resized.length / 1024)}KB)`);
        }
    }

    const needUserAvatar = !textOnly && includeUser && !userLibrary.hasPrimary;
    if (includeUser && userLibrary.refs.length > 0) faceRefs.push(...userLibrary.refs);

    // RPG character face refs (NovelAI receives text descriptions only)
    if (!textOnly && rpgRefs.refs.length > 0) {
        faceRefs.push(...rpgRefs.refs);
        iigLog('INFO', `Face refs: ${rpgRefs.refs.length} RPG character(s) added`);
    }

    if (needUserAvatar) {
        const userAvatar = await getUserAvatarBase64();
        if (userAvatar) {
            const resized = await resizeImageBase64(userAvatar, 768);
            faceRefs.push({
                data: resized,
                mimeType: detectMimeType(resized),
                name: userName || 'User',
                type: 'face'
            });
            iigLog('INFO', `Face ref: "${userName}" added (${Math.round(resized.length / 1024)}KB)`);
        }
    }

    // NPC faces + appearance + NPC outfits
    if (settings.npcReferences && settings.npcReferences.length > 0) {
        for (const npc of settings.npcReferences) {
            ensureNpcDefaults(npc);
            if (!npc.enabled || !npc.name) continue;
            if (!namesAppearInPrompt([npc.name, ...getNpcAliases(npc)], prompt)) continue;

            if (npc.imageData) {
                faceRefs.push({
                    data: npc.imageData,
                    mimeType: detectMimeType(npc.imageData),
                    name: npc.name,
                    type: 'face'
                });
                iigLog('INFO', `Face ref: NPC "${npc.name}" added (${Math.round(npc.imageData.length / 1024)}KB)`);
            }

            const npcAppearance = (npc.appearances && typeof pickDescription === 'function')
                ? pickDescription(descriptionPair(npc.appearances, npc.appearance), apiDescFormat)
                : (npc.appearance || '');
            if (npcAppearance) {
                const directive = `[CHARACTER APPEARANCE for "${npc.name}"]: ${npcAppearance}`;
                textDirectives.push(directive);
                appearanceDirectives.add(directive);
            }
            people.push({ name: npc.name, names: [npc.name, ...getNpcAliases(npc)], appearance: npcAppearance });

            const activeNpcOutfit = getActiveNpcOutfit(npc);
            const npcOutfitDesc = activeNpcOutfit ? getItemDescription(activeNpcOutfit, apiDescFormat) : '';
            if (activeNpcOutfit?.imageData) {
                clothingRefs.push({
                    data: activeNpcOutfit.imageData,
                    mimeType: detectMimeType(activeNpcOutfit.imageData),
                    name: npc.name,
                    outfitName: activeNpcOutfit.name,
                    description: npcOutfitDesc,
                    type: 'clothing'
                });
            } else if (npcOutfitDesc) {
                addPersonDirective(npc.name, npcOutfitDesc, `[CLOTHING INSTRUCTION for "${npc.name}"]: ${npc.name} is wearing: ${npcOutfitDesc}`);
            } else if (npc.outfit) {
                addPersonDirective(npc.name, npc.outfit, `[CLOTHING INSTRUCTION for "${npc.name}"]: ${npc.name} is wearing: ${npc.outfit}`);
            }
        }
    }

    // ===== STEP 2: Collect clothing references =====

    const textOnlyProvider = textOnly;
    const wardrobeMode = settings.wardrobeSendMode || 'both';
    // Tags for NovelAI, text for the other APIs (the other one when that one is empty).
    const pushOutfit = (name, outfit) => {
        if (!outfit || wardrobeMode === 'none') return;
        const outfitDescription = getItemDescription(outfit, apiDescFormat);
        if (outfit.imageData && wardrobeMode === 'both' && !textOnlyProvider) {
            clothingRefs.push({
                data: outfit.imageData, mimeType: detectMimeType(outfit.imageData),
                name, outfitName: outfit.name, description: outfitDescription, type: 'clothing'
            });
        } else if (outfitDescription) {
            textOnlyClothing.push({ charName: name, outfitName: outfit.name, description: outfitDescription });
        } else {
            warnings.push(`Одежда "${outfit.name}" для ${name} не отправлена: добавьте текстовое описание.`);
        }
    };
    // RPG characters mentioned in the prompt wear their own active outfits
    for (const { name, outfit } of (rpgRefs.outfits || [])) pushOutfit(name, outfit);

    for (const target of ['char', 'user']) {
        if (target === 'char' ? !includeChar : !includeUser) continue;
        const name = target === 'char' ? (charName || 'Character') : (userName || 'User');
        pushOutfit(name, getActiveWardrobeItem(target));

        const hairstyle = getActiveHairstyleItem(target);
        const hairMode = settings.hairstyleSendMode || 'both';
        if (hairstyle && hairMode !== 'none') {
            const hairDescription = getItemDescription(hairstyle, apiDescFormat);
            if (hairDescription) {
                if (mergedAppearanceFlags[target].hair) {
                    personTags.push({ charName: name, description: hairDescription, kind: 'hairstyle' });
                } else {
                    addPersonDirective(name, hairDescription, `[HAIRSTYLE INSTRUCTION for "${name}"]: ${hairDescription}`, 'hairstyle');
                }
            }
            if (hairstyle.imageData && hairMode === 'both' && !textOnlyProvider) {
                clothingRefs.push({
                    data: hairstyle.imageData, mimeType: detectMimeType(hairstyle.imageData),
                    name, outfitName: hairstyle.name, description: `Hairstyle for ${name}: ${hairDescription || hairstyle.name}`, type: 'hairstyle'
                });
            } else if (!hairDescription) {
                warnings.push(`Причёска "${hairstyle.name}" для ${name} не отправлена: добавьте текстовое описание.`);
            }
        }

        const makeup = typeof getActiveMakeupItem === 'function' ? getActiveMakeupItem(target, settings) : null;
        const makeupMode = settings.makeupSendMode || 'both';
        if (makeup && makeupMode !== 'none') {
            const makeupDescription = getItemDescription(makeup, apiDescFormat);
            if (makeupDescription) {
                if (mergedAppearanceFlags[target].makeup) {
                    personTags.push({ charName: name, description: makeupDescription, kind: 'makeup' });
                } else {
                    addPersonDirective(name, makeupDescription, `[MAKEUP INSTRUCTION for "${name}"]: ${makeupDescription}`, 'makeup');
                }
            }
            if (makeup.imageData && makeupMode === 'both' && !textOnlyProvider) {
                clothingRefs.push({
                    data: makeup.imageData, mimeType: detectMimeType(makeup.imageData),
                    name, outfitName: makeup.name, description: `Makeup for ${name}: ${makeupDescription || makeup.name}`, type: 'makeup'
                });
            } else if (!makeupDescription) {
                warnings.push(`Макияж "${makeup.name}" для ${name} не отправлен: добавьте текстовое описание.`);
            }
        }

        const accessories = typeof getActiveAccessoryItems === 'function' ? getActiveAccessoryItems(target, settings) : [];
        const accMode = settings.accessorySendMode || 'both';
        if (accessories.length > 0 && accMode !== 'none') {
            for (const acc of accessories) {
                const accDescription = getItemDescription(acc, apiDescFormat);
                if (accDescription) {
                    addPersonDirective(name, accDescription, `[ACCESSORY for "${name}"]: ${accDescription}`, 'accessory');
                }
                if (acc.imageData && accMode === 'both' && !textOnlyProvider) {
                    clothingRefs.push({
                        data: acc.imageData, mimeType: detectMimeType(acc.imageData),
                        name, outfitName: acc.name, description: `Accessory for ${name}: ${accDescription || acc.name}`, type: 'accessory'
                    });
                } else if (!accDescription) {
                    warnings.push(`Аксессуар "${acc.name}" для ${name} не отправлен: добавьте текстовое описание.`);
                }
            }
        }
    }

    // Both NovelAI routes are text-only. Do not drop outfit
    // descriptions just because the four image slots are already full.
    if (textOnly) {
        return {
            imageRefs: [],
            textOnlyClothing: [...textOnlyClothing, ...clothingRefs.filter(ref => ref.description && ref.type === 'clothing').map(ref => ({
                charName: ref.name,
                description: ref.description,
            }))],
            // Appearance, outfits, hairstyles, makeup and accessories go per person (`people`, `textOnlyClothing`, `personTags`).
            textDirectives: textDirectives.filter(directive => !appearanceDirectives.has(directive) && !personDirectives.has(directive)),
            personTags,
            people,
            warnings,
        };
    }

    // ===== STEP 3: Apply 4-slot priority =====

    // If faces alone exceed the limit, trim them (char > user > NPCs in order)
    if (faceRefs.length > MAX_IMAGE_REFS) {
        const trimmed = faceRefs.length - MAX_IMAGE_REFS;
        const removed = faceRefs.splice(MAX_IMAGE_REFS);
        for (const r of removed) {
            iigLog('WARN', `Face ref "${r.name}" trimmed: exceeds ${MAX_IMAGE_REFS}-slot limit`);
        }
        warnings.push(`Слишком много лиц (${faceRefs.length + trimmed}). Последние ${trimmed} NPC не отправлены как рефы.`);
    }

    const freeSlots = Math.max(0, MAX_IMAGE_REFS - faceRefs.length);
    const clothingAsImage = clothingRefs.slice(0, freeSlots);
    const clothingAsTextOnly = clothingRefs.slice(freeSlots);

    // Process text-only clothing
    for (const c of clothingAsTextOnly) {
        if (c.type === 'hairstyle' || c.type === 'makeup' || c.type === 'accessory') continue; // Already in textDirectives.
        if (c.description) {
            textOnlyClothing.push({
                charName: c.name,
                outfitName: c.outfitName,
                description: c.description
            });
            iigLog('INFO', `Clothing for "${c.name}" sent as TEXT (no image slot available): "${c.description.substring(0, 60)}..."`);
        } else {
            const warn = `Одежда "${c.outfitName}" для ${c.name} не отправлена: нет свободного слота и нет текстового описания.`;
            warnings.push(warn);
            iigLog('WARN', warn);
        }
    }

    // Final array: faces first, then clothing images
    const imageRefs = [...faceRefs, ...clothingAsImage];

    iigLog('INFO', `Reference collection: ${faceRefs.length} face(s), ${clothingAsImage.length} clothing image(s), ${textOnlyClothing.length} clothing text(s), ${warnings.length} warning(s). Total image refs: ${imageRefs.length}/${MAX_IMAGE_REFS}`);

    return { imageRefs, textOnlyClothing, textDirectives, warnings };
}

// ============================================================
// IMAGE GENERATION: OpenAI
// ============================================================

function getNaisteraModelInfo(model) {
    return naisteraModelCatalog.get(normalizeNaisteraModel(model)) || null;
}

function extractNaisteraDataUrl(result) {
    const candidates = [];
    const push = value => {
        if (value == null) return;
        if (typeof value === 'string') candidates.push(value);
        if (typeof value === 'object') {
            candidates.push(value.data_url, value.url, value.uri, value.image,
                value.b64_json, value.b64, value.base64);
        }
    };

    push(result?.data_url);
    push(result?.image);
    push(result?.url);
    push(result?.images?.[0]);
    push(result?.data?.[0]);
    push(result?.result);

    for (const candidate of candidates) {
        const normalized = normalizeReturnedImage(candidate);
        if (normalized) return normalized;
        if (typeof candidate === 'string' && /^[A-Za-z0-9+/=\r\n]+$/.test(candidate) && candidate.length > 100) {
            return `data:image/png;base64,${candidate.replace(/\s+/g, '')}`;
        }
    }
    return null;
}

function naisteraAbortError() {
    return new Error('Генерация отменена пользователем');
}

async function pollNaisteraJob(endpoint, jobId, settings, signal) {
    const base = normalizeNaisteraEndpoint(endpoint);
    const url = `${base}/api/generate/jobs/${encodeURIComponent(jobId)}`;
    const intervalMs = Math.max(1000, Math.min(30000, Number(settings.naisteraPollIntervalMs) || 3000));
    const timeoutMs = Math.max(30000, Math.min(900000, Number(settings.naisteraPollTimeoutMs) || 600000));
    const started = Date.now();

    while (Date.now() - started < timeoutMs) {
        if (signal?.aborted) throw naisteraAbortError();
        const response = await fetch(url, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${settings.apiKey}`,
                Accept: 'application/json',
            },
            signal,
        });
        const text = await response.text().catch(() => '');
        let result = null;
        try { result = text ? JSON.parse(text) : null; } catch (_) { /* handled below */ }

        if (!response.ok) {
            throw new Error(`Naistera polling error (${response.status}): ${text.slice(0, 800)}`);
        }
        if (extractNaisteraDataUrl(result)) return result;

        const status = String(result?.status || '').toLowerCase();
        if (status === 'failed' || result?.error) {
            throw new Error(`Naistera generation failed: ${result?.detail || result?.error?.detail || result?.error || 'Unknown error'}`);
        }

        await new Promise(resolve => {
            const timer = setTimeout(resolve, intervalMs);
            signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
        });
    }
    throw new Error(`Naistera polling timed out after ${Math.round(timeoutMs / 1000)}s`);
}

/** What was sent, without the pictures themselves: goes into the error so a failure can be told apart. */
function describeNaisteraRequest(body) {
    const kind = image => {
        const data = String(image || '').split(',')[1] || '';
        const format = /^\/9j\//.test(data) ? 'jpeg' : /^iVBOR/.test(data) ? 'png' : /^UklGR/.test(data) ? 'webp' : /^R0lGOD/.test(data) ? 'gif' : 'unknown';
        return `${format} ${Math.round(data.length * 0.75 / 1024)}KB`;
    };
    const refs = body.reference_objects || [];
    const parts = [
        `model ${body.model || '(none)'}`,
        `format ${body.aspect_ratio}`,
        `prompt ${String(body.prompt || '').length} chars`,
        refs.length ? `refs ${refs.length}: ${refs.map(ref => kind(ref.image)).join(', ')}` : 'no refs',
    ];
    if (body.preset) parts.push(`preset ${body.preset}`);
    if (body.negative_prompt) parts.push('negative');
    if (body.sync === false) parts.push('polling');
    return parts.join(' | ');
}

/** Naistera presets (its 400 says: «invalid preset (use digital or realism)»). */
const NAISTERA_PRESETS = ['digital', 'realism'];

/** The last Naistera request that failed (text only, no pictures): what «Проверить Naistera» takes apart. */
let lastNaisteraFailure = null;

/** One test request to Naistera with the extension's token. Resolves to { ok, status, detail, ms }. */
async function naisteraProbe(body, signal) {
    const settings = getSettings();
    const endpoint = normalizeNaisteraEndpoint(settings.endpoint);
    const started = Date.now();
    try {
        const response = await fetch(`${endpoint}/api/generate`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${settings.apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
            signal,
        });
        const text = await response.text().catch(() => '');
        let data = null;
        try { data = text ? JSON.parse(text) : null; } catch (_) { /* not JSON */ }
        if (!response.ok) {
            return { ok: false, status: response.status, detail: String(data?.detail ? (typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail)) : text).slice(0, 300), ms: Date.now() - started };
        }
        if (data?.job_id && !extractNaisteraDataUrl(data)) data = await pollNaisteraJob(endpoint, data.job_id, settings, signal);
        const image = extractNaisteraDataUrl(data);
        return image ? { ok: true, status: response.status, image, ms: Date.now() - started } : { ok: false, status: response.status, detail: 'в ответе нет картинки', ms: Date.now() - started };
    } catch (error) {
        return { ok: false, status: 0, detail: error?.message || String(error), ms: Date.now() - started };
    }
}

const NAISTERA_TEST_PROMPT = 'A red apple on a wooden table, soft daylight, simple background';

/**
 * «Проверить Naistera»: finds what Naistera refuses, one change at a time, with the user's own token.
 *   1. a plain test prompt, 1:1, the selected model (no → the model / token / server, not the extension's text);
 *   2. the last failed prompt as it was, but 1:1 (yes → the format);
 *   3. only the scene of that prompt, without character descriptions and style (yes → those; no → the scene text).
 * Stops as soon as the answer is clear. Successful steps are real generations (they use the quota).
 */
async function runNaisteraDiagnostics(onLine = () => {}, signal) {
    const settings = getSettings();
    const model = normalizeNaisteraModel(settings.naisteraModel);
    const lines = [];
    const say = (text, kind = 'info') => { lines.push({ text, kind }); onLine(text, kind); };
    const result = probe => probe.ok ? `OK (${Math.round(probe.ms / 1000)} с)` : `ошибка ${probe.status || ''}: ${probe.detail}`;
    if (!settings.apiKey) { say('Не указан токен Naistera.', 'error'); return { verdict: 'no-token', lines }; }
    if (!model) { say('Не выбрана модель Naistera.', 'error'); return { verdict: 'no-model', lines }; }

    say(`1. Простой тестовый промпт, 1:1, ${model}…`);
    const plain = await naisteraProbe({ prompt: NAISTERA_TEST_PROMPT, aspect_ratio: '1:1', model }, signal);
    say(`   → ${result(plain)}`, plain.ok ? 'ok' : 'error');
    if (!plain.ok) {
        say(`Naistera не рисует даже простой запрос моделью ${model}. Текст и настройки расширения тут ни при чём: дело в модели, токене (квота, тариф) или сервере Naistera. Попробуйте другую модель или напишите в поддержку Naistera.`, 'verdict');
        return { verdict: 'model-or-server', lines };
    }
    const last = lastNaisteraFailure;
    if (!last) {
        say('Простой запрос работает. Упавших запросов в этой сессии нет: сгенерируйте картинку, которая падает, и запустите проверку ещё раз.', 'verdict');
        return { verdict: 'plain-ok', lines };
    }
    if (last.model !== model) say(`Последний упавший запрос был моделью ${last.model}, проверяю моделью ${model}.`);

    if (last.aspect_ratio !== '1:1') {
        say(`2. Последний упавший промпт (${last.prompt.length} символов) в формате 1:1 вместо ${last.aspect_ratio}…`);
        const square = await naisteraProbe({ prompt: last.prompt, aspect_ratio: '1:1', model }, signal);
        say(`   → ${result(square)}`, square.ok ? 'ok' : 'error');
        if (square.ok) {
            say(`В 1:1 этот же промпт рисуется, а в ${last.aspect_ratio} нет: ${model} на Naistera не справляется с форматом ${last.aspect_ratio}. Выберите другой формат.`, 'verdict');
            return { verdict: 'format', lines };
        }
    } else {
        say('2. Формат последнего запроса уже 1:1, этот шаг пропущен.');
    }

    if (last.scene && last.scene.trim() && last.scene.trim() !== last.prompt.trim()) {
        say(`3. Только сцена (${last.scene.length} символов), без описаний персонажей и стиля…`);
        const scene = await naisteraProbe({ prompt: last.scene, aspect_ratio: last.aspect_ratio, model }, signal);
        say(`   → ${result(scene)}`, scene.ok ? 'ok' : 'error');
        if (scene.ok) {
            say('Сцена рисуется, а с описаниями персонажей / стилем нет. Причина в этих добавках: попробуйте «Описание персонажей → Не отправлять» или сократите внешность в профиле. Полный текст упавшего промпта записан в логи расширения.', 'verdict');
            return { verdict: 'descriptions', lines };
        }
        say('Не рисуется даже сама сцена. Скорее всего, Naistera (Google) отклоняет её содержание: фильтр контента. Перегенерируйте промпт или смягчите его. Полный текст записан в логи расширения.', 'verdict');
        return { verdict: 'scene', lines };
    }
    say('Простой запрос работает, а последний промпт нет, и отделить сцену от добавок нельзя. Скорее всего, Naistera (Google) отклоняет содержание промпта. Полный текст записан в логи расширения.', 'verdict');
    return { verdict: 'prompt', lines };
}

/** The only formats Naistera takes (its 400 says: «use 1:1, 16:9, 9:16, 3:2, 2:3, 4:3, 3:4»). */
const NAISTERA_ASPECT_RATIOS = ['1:1', '16:9', '9:16', '3:2', '2:3', '4:3', '3:4'];

/** "W:H" → the closest ratio of `allowed` (4:5 → 3:4, 21:9 → 16:9); unknown values → 1:1. */
function nearestAspectRatio(aspectRatio, allowed) {
    if (allowed.includes(aspectRatio)) return aspectRatio;
    const [w, h] = String(aspectRatio || '').split(':').map(Number);
    if (!(w > 0 && h > 0)) return allowed.includes('1:1') ? '1:1' : allowed[0];
    const target = Math.log(w / h);
    let best = allowed[0];
    let bestDistance = Infinity;
    for (const candidate of allowed) {
        const [cw, ch] = candidate.split(':').map(Number);
        const distance = Math.abs(Math.log(cw / ch) - target);
        if (distance < bestDistance) { best = candidate; bestDistance = distance; }
    }
    return best;
}

/**
 * Naistera models that answered 503 with reference pictures but drew fine without them (this session).
 * They get their references as text from then on, until the page reloads.
 */
const naisteraNoRefModels = new Set();

async function generateImageNaistera(prompt, style, refData, options = {}) {
    const settings = getSettings();
    const endpoint = normalizeNaisteraEndpoint(settings.endpoint);
    const model = normalizeNaisteraModel(settings.naisteraModel);
    if (!getNaisteraModelInfo(model)) {
        try {
            await fetchNaisteraModels();
        } catch (error) {
            iigLog('WARN', `Naistera model metadata unavailable: ${error?.message || error}`);
        }
    }
    const modelInfo = getNaisteraModelInfo(model);
    const descriptionMode = normalizeNaisteraCharacterDescriptionsMode(settings.naisteraCharacterDescriptionsMode);
    const { imageRefs = [], textOnlyClothing = [], textDirectives = [] } = refData || {};

    const promptParts = [];
    const cleanTagPart = value => String(value || '').replace(/[\r\n]+/g, ' ').replace(/,\s*,+/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '');
    const naisteraNovelAI = isNaisteraNovelAIModel(model);
    const useNovelAICaptions = naisteraNovelAI
        && descriptionMode !== 'none'
        && typeof buildNovelAICaptions === 'function'
        && ((refData?.people?.length || 0) > 0 || (refData?.personTags?.length || 0) > 0 || String(prompt || '').includes('|'));
    if (useNovelAICaptions) {
        const captions = buildNovelAICaptions(prompt, refData);
        const baseLine = [style, ...textDirectives, ...captions.base].map(cleanTagPart).filter(Boolean).join(', ');
        const cleanChars = captions.characters.map(cleanTagPart).filter(Boolean);
        const combined = cleanChars.length > 0
            ? [baseLine, ...cleanChars].filter(Boolean).join(' | ')
            : baseLine;
        if (combined) promptParts.push(combined);
    } else if (naisteraNovelAI) {
        if (style) promptParts.push(style);
        if (descriptionMode === 'as-is') {
            promptParts.push(...textDirectives);
            for (const clothing of textOnlyClothing) {
                if (clothing.description) promptParts.push(clothing.description);
            }
        }
        if (descriptionMode === 'character-prompt') {
            const descriptions = [...textDirectives, ...textOnlyClothing]
                .map(formatNaisteraDescription)
                .filter(Boolean);
            if (descriptions.length > 0) promptParts.push(...descriptions);
        }
        promptParts.push(prompt);
    } else {
        // sillyimages sends NovelAI styles as ordinary prompt text, while other
        // Naistera models receive the explicit style marker.
        if (style) promptParts.push(`[Style: ${style}]`);
        if (descriptionMode === 'as-is') {
            promptParts.push(...textDirectives);
            for (const clothing of textOnlyClothing) {
                promptParts.push(`[CLOTHING: ${clothing.charName || 'Character'} is wearing: ${clothing.description || ''}]`);
            }
        }
        if (descriptionMode === 'character-prompt') {
            const descriptions = [...textDirectives, ...textOnlyClothing]
                .map(formatNaisteraDescription)
                .filter(Boolean);
            if (descriptions.length > 0) promptParts.push(`[CHARACTER DESCRIPTIONS]\n${descriptions.join('\n')}`);
        }
        promptParts.push(prompt);
    }


    // «Случайный формат» is already applied in generateImageWithRetry (options.aspectRatio).
    const askedRatio = options.aspectRatio
        || (settings.naisteraAspectRatio && settings.naisteraAspectRatio !== RANDOM_ASPECT_RATIO ? settings.naisteraAspectRatio : '1:1');
    // 4:5, 5:4, 21:9 (old settings, «Случайный», tags) are refused with 400 — send the closest format Naistera has.
    const aspectRatio = nearestAspectRatio(askedRatio, NAISTERA_ASPECT_RATIOS);
    if (aspectRatio !== askedRatio) iigLog('INFO', `Naistera: aspect ratio ${askedRatio} → ${aspectRatio} (Naistera has no ${askedRatio})`);

    const body = {
        prompt: naisteraNovelAI ? promptParts.map(cleanTagPart).filter(Boolean).join(', ') : promptParts.join('\n\n'),
        aspect_ratio: aspectRatio,
        model,
    };

    const selectedGalleryNegative = options.negativePrompt == null
        ? (typeof getActiveNegativePrompt === 'function'
            ? getActiveNegativePrompt(settings)
            : String(settings.negativeGalleryItems?.find(item => item.id === settings.activeNegativeId)?.prompt || '').trim())
        : String(options.negativePrompt || '').trim();
    const negativePrompt = selectedGalleryNegative || String(settings.naisteraNegativePrompt || '').trim();
    if (negativePrompt && modelInfo?.negativePrompt === true) body.negative_prompt = negativePrompt;
    // Naistera takes only «digital» / «realism» (anything else is a 400 «invalid preset»).
    const preset = String(options.preset ?? settings.naisteraPreset ?? '').trim().toLowerCase();
    const skipNovelaiPreset = naisteraNovelAI && !options.preset && Boolean(String(style || '').trim());
    if (skipNovelaiPreset) {
        if (preset) iigLog('INFO', `Naistera: skipping preset "${preset}" for ${model} so it does not override the active NovelAI style`);
    } else if (NAISTERA_PRESETS.includes(preset)) {
        body.preset = preset;
    } else if (preset) {
        iigLog('WARN', `Naistera: preset "${preset}" is not one of ${NAISTERA_PRESETS.join(', ')}, not sent`);
    }

    const sendRefs = imageRefs.length > 0 && modelInfo?.references !== false && !options._noRefs && !naisteraNoRefModels.has(model);
    const refsDropped = imageRefs.length > 0 && (options._noRefs || naisteraNoRefModels.has(model) || modelInfo?.references === false);
    if (refsDropped && descriptionMode !== 'none') {
        // References break this model today: outfit / hairstyle descriptions go into the prompt instead.
        const lines = imageRefs.filter(ref => ref.type !== 'face' && ref.description).map(ref => `[${ref.type === 'hairstyle' ? 'HAIRSTYLE' : 'CLOTHING'} for ${ref.name}: ${ref.description}]`);
        if (lines.length) body.prompt = `${lines.join('\n')}\n\n${body.prompt}`;
    }
    if (sendRefs) {
        body.reference_objects = imageRefs.map(ref => ({
            image: `data:${ref.mimeType || 'image/png'};base64,${ref.data}`,
            // One line, like Naistera's own client (sillyimages) sends it.
            description: descriptionMode === 'none'
                ? ''
                : String(ref.description || ref.outfitName || ref.name || '').replace(/\s+/g, ' ').trim(),
        })).filter(ref => ref.image);
    }
    if (settings.naisteraPolling) body.sync = false;

    iigLog('INFO', `Naistera request: model=${model}, refs=${body.reference_objects?.length || 0}, style=${style ? `${String(style).length} chars` : 'none'}, polling=${!!settings.naisteraPolling}`);
    const sentRequest = { scene: String(prompt || ''), prompt: body.prompt, aspect_ratio: body.aspect_ratio, model, preset: body.preset || '', refs: body.reference_objects?.length || 0, at: Date.now() };

    // Debug: show ref counts on mobile (temporary diagnostic)
    const refCount = body.reference_objects?.length || 0;
    const estimatedSizeKB = refCount > 0 ? Math.round(body.reference_objects.reduce((sum, r) => sum + (r.image?.length || 0), 0) / 1024) : 0;
    toastr.info(
        `Refs: ${refCount} objects | ~${estimatedSizeKB}KB`,
        `Debug Naistera (${model})`,
        { timeOut: 15000, extendedTimeOut: 10000 }
    );

    const response = await fetch(`${endpoint}/api/generate`, {
        method: 'POST',
        headers: {
            Authorization: `Bearer ${settings.apiKey}`,
            'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: options.signal,
    });
    if (!response.ok) {
        const text = await response.text().catch(() => '');
        // 503 «неизвестная ошибка» after the request passed validation: the generation itself failed. With reference
        // pictures, try once without them — if that works, the references are what this model chokes on.
        if (response.status === 503 && body.reference_objects?.length) {
            iigLog('WARN', `Naistera ${model}: 503 with ${body.reference_objects.length} reference(s), retrying without them: ${text.slice(0, 300)}`);
            const image = await generateImageNaistera(prompt, style, refData, { ...options, _noRefs: true });
            naisteraNoRefModels.add(model);
            toastr.warning(`С картинками-референсами Naistera вернула 503, без них картинка получилась. До перезагрузки страницы референсы для ${model} идут текстом. Если так каждый раз, пришлите текст ошибки из логов.`, 'Naistera', { timeOut: 10000 });
            return image;
        }
        lastNaisteraFailure = { ...sentRequest, status: response.status, detail: text.slice(0, 500) };
        iigLog('ERROR', `Naistera ${response.status} for this prompt (${body.prompt.length} chars, ${body.aspect_ratio}, ${model}):\n${body.prompt}`);
        const safeErr = msg => (typeof redactSecrets === 'function' ? redactSecrets(msg) : msg);
        throw new Error(safeErr(`Naistera API error (${response.status}): ${text.slice(0, 800)} [${describeNaisteraRequest(body)}]`));
    }

    let result = await response.json();
    if (result?.job_id && !extractNaisteraDataUrl(result)) {
        result = await pollNaisteraJob(endpoint, result.job_id, settings, options.signal);
    }
    const dataUrl = extractNaisteraDataUrl(result);
    if (!dataUrl) throw new Error('Naistera response does not contain an image');
    return dataUrl;
}

// Direct NovelAI returns a ZIP; extract the first PNG without server access or dependencies.
async function extractNovelAIPng(archive) {
    const bytes = new Uint8Array(archive);
    if (bytes.length < 22 || bytes.length > 60 * 1024 * 1024) throw new Error('NovelAI не вернул ZIP с изображением.');
    const view = new DataView(archive);
    const uint16 = offset => view.getUint16(offset, true);
    const uint32 = offset => view.getUint32(offset, true);
    let end = -1;
    for (let pos = bytes.length - 22; pos >= Math.max(0, bytes.length - 65557); pos--) {
        if (uint32(pos) === 0x06054b50 && pos + 22 + uint16(pos + 20) === bytes.length) { end = pos; break; }
    }
    if (end < 0) throw new Error('NovelAI не вернул ZIP с изображением.');
    const entries = uint16(end + 10);
    let offset = uint32(end + 16);
    if (entries > 100 || offset >= end) throw new Error('Некорректный ZIP-ответ NovelAI.');
    for (let index = 0; index < entries; index++) {
        if (offset + 46 > end || uint32(offset) !== 0x02014b50) break;
        const flags = uint16(offset + 8);
        const method = uint16(offset + 10);
        const length = uint32(offset + 20);
        const nameLength = uint16(offset + 28);
        const extraLength = uint16(offset + 30);
        const commentLength = uint16(offset + 32);
        const localOffset = uint32(offset + 42);
        const next = offset + 46 + nameLength + extraLength + commentLength;
        if (next > end) break;
        const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
        if (name.toLowerCase().endsWith('.png') && !name.startsWith('__MACOSX/')) {
            if (flags & 1 || ![0, 8].includes(method) || localOffset + 30 > bytes.length || uint32(localOffset) !== 0x04034b50) break;
            const start = localOffset + 30 + uint16(localOffset + 26) + uint16(localOffset + 28);
            if (start + length > bytes.length || length > 50 * 1024 * 1024) break;
            const compressed = bytes.subarray(start, start + length);
            const png = method === 0 ? compressed : new Uint8Array(await new Response(
                new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw')),
            ).arrayBuffer());
            if (png.length > 50 * 1024 * 1024 || png.length < 8 || ![137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => png[i] === byte)) {
                throw new Error('NovelAI вернул ZIP без корректного PNG.');
            }
            let base64 = '';
            for (let i = 0; i < png.length; i += 0x6000) {
                base64 += String.fromCharCode(...png.subarray(i, i + 0x6000));
            }
            return btoa(base64);
        }
        offset = next;
    }
    throw new Error('NovelAI вернул ZIP без PNG.');
}

const NOVELAI_MAX_CHARACTERS = 6;

function isNovelAIMediumModel(model) {
    return String(model || '') === 'nai-diffusion-5-full-medium';
}

function isNovelAIV4OrNewer(model) {
    return /^nai-diffusion-(4|5)/.test(String(model || ''));
}

/** V4 / V4.5 / V5 models understand separate per-character prompts. */
function novelAISupportsCharacterPrompts(model) {
    return isNovelAIV4OrNewer(model);
}

function calculateNovelAISkipCfgAboveSigma(width, height, model) {
    const REFERENCE_PIXEL_COUNT = 1011712;
    const magic = /^nai-diffusion-(?:4-5|5)(?:-|$)/.test(String(model || '')) ? 58 : 19;
    return Math.sqrt((width * height) / REFERENCE_PIXEL_COUNT) * magic;
}

function resolveNovelAIDimensions(settings, requestedRatio = '') {
    const ratio = String(requestedRatio || '');
    const sizeTier = settings?.novelaiSize;
    const tierMap = sizeTier && sizeTier !== 'custom' && typeof NOVELAI_RESOLUTION_PRESETS !== 'undefined'
        ? NOVELAI_RESOLUTION_PRESETS[sizeTier]
        : null;
    if (/^\d+:\d+$/.test(ratio)) {
        if (tierMap && tierMap[ratio]) return [...tierMap[ratio]];
        const [w, h] = ratio.split(':').map(Number);
        const baseW = Number(settings?.novelaiWidth) || 832;
        const baseH = Number(settings?.novelaiHeight) || 1216;
        if (w > 0 && h > 0 && w / h >= 0.4 && w / h <= 2.5) {
            const area = baseW * baseH;
            return [
                Math.round(Math.sqrt(area * w / h) / 64) * 64,
                Math.round(Math.sqrt(area * h / w) / 64) * 64,
            ];
        }
    }
    if (tierMap && tierMap[settings?.novelaiAspectRatio]) {
        return [...tierMap[settings.novelaiAspectRatio]];
    }
    return [Number(settings?.novelaiWidth) || 832, Number(settings?.novelaiHeight) || 1216];
}

/** Clothing words: when a character's own "|" part already dresses them, the wardrobe text is not added again. */
const NOVELAI_GARMENT_PATTERN = /\b(?:dress|gown|skirt|blouse|shirt|t-shirt|sweater|jumper|hoodie|jacket|coat|cardigan|vest|waistcoat|suit|uniform|apron|robe|kimono|yukata|pants|trousers|jeans|shorts|leggings|corset|bodice|lingerie|bra|bikini|swimsuit|pajamas|nightgown|negligee|cape|cloak|tunic|overalls|turtleneck|blazer|tank top|crop top|camisole|leotard|armor|armour|naked|nude|topless)\b/i;

/**
 * Where a character stands, from words like "top left focus frame", "on the right", "bottom panel".
 * Returns NovelAI grid coordinates or null. Body parts ("left hand") are not positions.
 */
function novelAICenterFor(caption) {
    const text = String(caption || '').toLowerCase();
    const patterns = [
        /\b(top|upper|bottom|lower)[\s-]+(left|right)\b/,
        /\b(?:on the )(left|right)\b/,
        /\b(main|center|centre|middle)[\s-]+(?:frame|panel)\b/,
        /\b(left|right)(?:[\s-]+side|[\s-]+(?:focus[\s-]+)?(?:frame|panel))\b/,
        /\b(top|upper|bottom|lower)(?:[\s-]+(?:focus[\s-]+)?(?:frame|panel))\b/,
    ];
    let best = null;
    for (const pattern of patterns) {
        const match = pattern.exec(text);
        if (match && (!best || match.index < best.index)) best = match;
    }
    if (!best) return null;
    const words = best.slice(1).filter(Boolean);
    const x = words.includes('left') ? 0.3 : words.includes('right') ? 0.7 : 0.5;
    const y = words.some(word => word === 'top' || word === 'upper') ? 0.3 : words.some(word => word === 'bottom' || word === 'lower') ? 0.7 : 0.5;
    return { x, y };
}

/**
 * Splits a NovelAI prompt written as "scene | character 1 | character 2" and attaches every person's own
 * appearance, hairstyle and outfit to the segment that names them. The outfit is skipped when that segment already
 * describes clothes (the prompt model dressed them from the wardrobe injection) — a second, longer copy made the
 * caption so heavy that NovelAI spread its details over the other figures.
 * People in the scene without a segment of their own get a separate character prompt.
 * Returns { base: string[], characters: string[] } — tag chunks, not yet joined.
 */
function buildNovelAICaptions(prompt, refData = {}) {
    const people = Array.isArray(refData.people) ? refData.people : [];
    const outfits = new Map();
    const hairByPerson = new Map();
    const makeupByPerson = new Map();
    const accessoryByPerson = new Map();
    const add = (map, name, description) => {
        const text = String(description || '').trim();
        if (!text) return;
        const key = String(name || '').trim().toLowerCase();
        map.set(key, [...(map.get(key) || []), text]);
    };
    for (const clothing of (refData.textOnlyClothing || [])) add(outfits, clothing.charName, clothing.description);
    for (const ref of (refData.imageRefs || [])) if (ref.type === 'clothing') add(outfits, ref.name, ref.description);
    for (const tag of (refData.personTags || [])) {
        if (tag.kind === 'hairstyle') add(hairByPerson, tag.charName, tag.description);
        else if (tag.kind === 'makeup') add(makeupByPerson, tag.charName, tag.description);
        else if (tag.kind === 'accessory') add(accessoryByPerson, tag.charName, tag.description);
        else add(outfits, tag.charName, tag.description);
    }

    const keyOf = person => String(person.name || '').trim().toLowerCase();
    const tagsFor = (person, segment = '') => {
        const key = keyOf(person);
        const hairOverride = (hairByPerson.get(key) || []).join(', ');
        const makeupOverride = (makeupByPerson.get(key) || []).join(', ');
        const mergedAppearance = typeof applyAppearanceOverrides === 'function'
            ? applyAppearanceOverrides(person.appearance || '', { hairstyle: hairOverride, makeup: makeupOverride, format: 'novelai' })
            : [String(person.appearance || '').trim(), hairOverride, makeupOverride].filter(Boolean).join(', ');
        return [
            mergedAppearance,
            ...(accessoryByPerson.get(key) || []),
            ...(NOVELAI_GARMENT_PATTERN.test(segment) ? [] : (outfits.get(key) || [])),
        ].filter(Boolean);
    };
    const handled = new Set();

    const segments = String(prompt || '').split('|').map(part => part.trim()).filter(Boolean);
    const characterSegments = segments.slice(1, 1 + NOVELAI_MAX_CHARACTERS);
    // A "|" part belongs to the person whose name starts one of its tags, the earliest such tag wins.
    // A part that only mentions someone ("looking at Eveline") is not theirs.
    const candidates = [];
    people.forEach(person => characterSegments.forEach((segment, index) => {
        const tagIndex = nameLeadsTagIndex(person.names || [person.name], segment);
        if (tagIndex >= 0) candidates.push({ person, index, tagIndex });
    }));
    candidates.sort((a, b) => a.tagIndex - b.tagIndex || a.index - b.index);
    const owners = new Array(characterSegments.length).fill(null);
    const placed = new Set();
    for (const { person, index } of candidates) {
        if (owners[index] || placed.has(person)) continue;
        owners[index] = person;
        placed.add(person);
        handled.add(keyOf(person));
    }
    const characters = characterSegments.map((segment, index) => {
        const person = owners[index];
        return [segment, ...(person ? tagsFor(person, segment) : [])].filter(Boolean).join(', ');
    });
    // More segments than NovelAI allows: keep the extra text in the base prompt instead of losing it.
    const overflow = segments.slice(1 + NOVELAI_MAX_CHARACTERS);

    const base = [];
    for (const person of people) {
        if (placed.has(person)) continue;
        const tags = tagsFor(person);
        handled.add(keyOf(person));
        if (!tags.length) continue;
        if (characters.length < NOVELAI_MAX_CHARACTERS) characters.push([person.name, ...tags].filter(Boolean).join(', '));
        else base.push(...tags);
    }
    // Outfits/hairstyles/makeup/accessories of people without an appearance entry (e.g. only a wardrobe item) are not lost either.
    for (const map of [hairByPerson, makeupByPerson, accessoryByPerson, outfits]) {
        for (const [key, list] of map) if (!handled.has(key)) base.push(...list);
    }
    base.push(segments[0] || '', ...overflow);
    return { base: base.filter(Boolean), characters };
}

/**
 * NovelAI draws lettering only from "Text:" at the very END of the base prompt (several texts — one per paragraph).
 * Prompts often carry "…, text: Hello" inside a character's "|" part, where it lands in the middle of the final string
 * and comes out as gibberish. Takes every ", text: …" (up to the end of its "|" part) out and returns them separately.
 */
function extractNovelAIText(prompt) {
    const texts = [];
    const segments = String(prompt || '').split('|').map(segment => {
        const pieces = segment.split(/(?:^|,)\s*text\s*:\s*/i);
        for (const piece of pieces.slice(1)) {
            const text = piece.trim().replace(/[\s,]+$/, '').replace(/^["'«“„]+|["'»”]+$/g, '').trim();
            if (text && !texts.includes(text)) texts.push(text);
        }
        return pieces[0].trim().replace(/[\s,]+$/, '');
    });
    return { prompt: segments.join(' | '), texts };
}

/** A negative with "text" / "letters" makes NovelAI scribble instead of writing the requested words. */
const NOVELAI_TEXT_BLOCKING_TAGS = new Set(['text', 'letters', 'letter', 'words', 'english text', 'no text', 'speech bubble', 'speech bubbles']);
function negativeWithoutTextBan(negative) {
    return String(negative || '').split(',')
        .filter(tag => !NOVELAI_TEXT_BLOCKING_TAGS.has(tag.trim().toLowerCase().replace(/^[{[(]+|[}\])]+$/g, '')))
        .join(',').replace(/^\s*,|,\s*$/g, '').trim();
}

// Both NovelAI routes use text descriptions only, not image references.
async function generateImageNovelAI(prompt, style, refData = {}, options = {}) {
    const settings = getSettings();
    const lettering = extractNovelAIText(prompt);
    prompt = lettering.prompt;
    const captions = buildNovelAICaptions(prompt, refData);
    const parts = [];
    if (style) parts.push(style);
    parts.push(...(refData.textDirectives || []));
    parts.push(...captions.base);
    // Separate character prompts exist only in the direct API with V4+ models; SillyTavern's endpoint gets one string,
    // where each character's tags at least follow that character's own part of the prompt.
    const useCharacterPrompts = settings.apiType === 'novelai-direct'
        && novelAISupportsCharacterPrompts(settings.novelaiModel) && captions.characters.length > 0;
    if (!useCharacterPrompts) parts.push(...captions.characters);
    if (lettering.texts.length) {
        const latinOnly = lettering.texts.every(text => !/[^\u0000-\u024f\s\p{P}\p{N}]/u.test(text));
        parts.push('text', ...(latinOnly ? ['english text'] : []));
    }

    const ratio = String(options.aspectRatio || '');
    const [resolvedW, resolvedH] = resolveNovelAIDimensions(settings, ratio);
    const optW = Number(options.width);
    const optH = Number(options.height);
    const width = Number.isInteger(optW) && optW >= 64 && optW <= 2048 ? optW : resolvedW;
    const height = Number.isInteger(optH) && optH >= 64 && optH <= 2048 ? optH : resolvedH;
    const isMedium = isNovelAIMediumModel(settings.novelaiModel);
    const v4Plus = isNovelAIV4OrNewer(settings.novelaiModel);
    const rawSteps = options.steps != null && options.steps !== '' ? Number(options.steps) : Number(settings.novelaiSteps);
    const effectiveSteps = isMedium ? 14 : (Number.isFinite(rawSteps) && rawSteps >= 1 ? Math.round(rawSteps) : Number(settings.novelaiSteps));
    const effectiveSampler = isMedium ? 'k_euler_ancestral' : settings.novelaiSampler;
    const rawRescale = Number(settings.novelaiCfgRescale);
    const effectiveCfgRescale = isMedium ? 0 : (Number.isFinite(rawRescale) ? Math.min(1, Math.max(0, rawRescale)) : 0);
    const effectiveSm = v4Plus ? false : !!settings.novelaiSm;
    const effectiveSmDyn = v4Plus ? false : !!settings.novelaiSmDyn;
    const rawScale = options.scale != null && options.scale !== '' ? Number(options.scale) : Number(settings.novelaiScale);
    const effectiveScale = Number.isFinite(rawScale) ? rawScale : Number(settings.novelaiScale);
    const rawSeed = options.seed != null && options.seed !== '' ? Number(options.seed) : Number(settings.novelaiSeed);
    const effectiveSeed = Number.isFinite(rawSeed) ? Math.trunc(rawSeed) : Number(settings.novelaiSeed);
    const negativeSource = (options.negativePrompt == null
        ? (typeof getActiveNegativePrompt === 'function'
            ? getActiveNegativePrompt(settings)
            : String(settings.negativeGalleryItems?.find(item => item.id === settings.activeNegativeId)?.prompt || '').trim())
        : String(options.negativePrompt || '').trim()) || String(settings.novelaiNegativePrompt || '').trim();
    const cleanTagChunk = value => String(value || '').replace(/[\r\n]+/g, ' ').replace(/,\s*,+/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '');
    const body = {
        // "Text:" must be the very last thing in the prompt; several texts go one per paragraph.
        prompt: parts.map(cleanTagChunk).filter(Boolean).join(', ') + (lettering.texts.length ? `, Text: ${lettering.texts.join('\n\n')}` : ''),
        model: settings.novelaiModel,
        negative_prompt: lettering.texts.length ? negativeWithoutTextBan(negativeSource) : negativeSource,
        width,
        height,
        steps: effectiveSteps,
        scale: effectiveScale,
        cfg_rescale: effectiveCfgRescale,
        sampler: effectiveSampler,
        scheduler: settings.novelaiScheduler,
        seed: effectiveSeed,
        sm: effectiveSm,
        sm_dyn: effectiveSmDyn,
        decrisper: settings.novelaiDecrisper,
        variety_boost: settings.novelaiVarietyBoost,
    };
    const direct = settings.apiType === 'novelai-direct';
    const token = direct ? normalizeApiKey(settings.novelaiApiKey) : '';
    if (direct && !token) throw new Error('Введите NovelAI Access Token в настройках haruspics.');
    const characterCaptions = useCharacterPrompts ? captions.characters : [];
    // Positions from the prompt ("top left focus frame", "on the right") keep each person in their own place.
    const centers = characterCaptions.map(text => novelAICenterFor(text));
    const useCoords = centers.some(Boolean);
    const centerOf = index => centers[index] || { x: 0.5, y: 0.5 };
    iigLog('INFO', `NovelAI ${direct ? 'direct' : 'SillyTavern'}: model=${body.model}, size=${width}x${height}, style=${style ? `${String(style).length} chars` : 'none'}, text=${body.prompt.length} chars, character prompts=${characterCaptions.length}`);
    const negative = body.negative_prompt || '';
    const directBody = direct ? {
        action: 'generate', input: body.prompt, model: body.model,
        parameters: {
            params_version: body.model.startsWith('nai-diffusion-5-') ? 4 : 3,
            prefer_brownian: true, negative_prompt: negative,
            width, height, steps: body.steps, scale: body.scale, cfg_rescale: body.cfg_rescale,
            seed: body.seed >= 0 ? body.seed : Math.floor(Math.random() * 9999999999),
            sampler: body.sampler, noise_schedule: body.scheduler, n_samples: 1,
            ucPreset: 0, qualityToggle: false, add_original_image: false,
            controlnet_strength: 1, deliberate_euler_ancestral_bug: false,
            dynamic_thresholding: body.decrisper, legacy: false, legacy_v3_extend: false,
            sm: body.sm, sm_dyn: body.sm_dyn, uncond_scale: 1,
            skip_cfg_above_sigma: body.variety_boost ? calculateNovelAISkipCfgAboveSigma(width, height, body.model) : null,
            use_coords: useCoords,
            characterPrompts: characterCaptions.map((text, index) => ({ prompt: text, uc: '', center: centerOf(index), enabled: true })),
            reference_image_multiple: [], reference_information_extracted_multiple: [], reference_strength_multiple: [],
            v4_negative_prompt: { caption: { base_caption: negative, char_captions: characterCaptions.map((text, index) => ({ char_caption: '', centers: [centerOf(index)] })) }, legacy_uc: false },
            v4_prompt: { caption: { base_caption: body.prompt, char_captions: characterCaptions.map((text, index) => ({ char_caption: text, centers: [centerOf(index)] })) }, use_coords: useCoords, use_order: true },
        },
    } : null;
    const response = await fetch(direct ? 'https://image.novelai.net/ai/generate-image' : '/api/novelai/generate-image', {
        method: 'POST',
        headers: direct ? { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } : SillyTavern.getContext().getRequestHeaders(),
        body: JSON.stringify(direct ? directBody : body),
        signal: options.signal,
    });
    if (!response.ok) {
        if (direct) {
            const detail = (await response.text().catch(() => '')).slice(0, 1000);
            throw new Error(`NovelAI HTTP ${response.status}: ${detail.replaceAll(token, '[redacted]') || response.statusText}`);
        }
        if (response.status === 400) throw new Error('NovelAI: укажите Access Token в секретах SillyTavern.');
        if (response.status === 404) throw new Error('NovelAI: сервер SillyTavern не поддерживает /api/novelai/generate-image. Обновите SillyTavern.');
        throw new Error(`NovelAI через SillyTavern: HTTP ${response.status}. Проверьте токен, модель и журнал сервера.`);
    }
    if (direct) return `data:image/png;base64,${await extractNovelAIPng(await response.arrayBuffer())}`;
    const base64 = (await response.text()).trim();
    if (!base64.startsWith('iVBORw0KGgo') || base64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) {
        throw new Error('NovelAI: SillyTavern вернул некорректное изображение.');
    }
    return `data:image/png;base64,${base64}`;
}

/**
 * PlusVibe's Gemini Flash Lite Image EXT is a Media API model, not a
 * /v1/images or /v1/chat model. It uses asynchronous jobs and returns a URL.
 */
async function generateImagePlusVibeMedia(prompt, style, refData = {}, options = {}) {
    const settings = getSettings();
    const model = String(settings.model || '').trim();
    const endpoint = normalizeOpenAIBaseUrl(settings.endpoint);
    const mediaUrl = `${endpoint}/api/media/generate`;
    const { imageRefs = [] } = refData || {};

    if (imageRefs.length > 0) {
        toastr.warning(
            'Эта модель PlusVibe принимает только текстовый ввод. Изображения-референсы в этот запрос не отправляются; их текстовые описания сохраняются.',
            'PlusVibe Media API',
            { timeOut: 8000 }
        );
    }

    const fullPrompt = buildOpenAIPrompt(prompt, style, refData, options.negativePrompt || '', {
        withImages: false,
        foldNegativeIntoPrompt: true,
    });
    const body = {
        model,
        prompt: fullPrompt,
        opts: { resolution: '1K' },
    };

    iigLog('INFO', `PlusVibe Media API request: model=${model}, prompt=${fullPrompt.length} chars`);

    const response = await fetch(mediaUrl, {
        method: 'POST',
        headers: buildAuthHeaders(settings.apiKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
        signal: options.signal,
    });
    const responseText = await response.text();
    let created;
    try { created = responseText ? JSON.parse(responseText) : {}; }
    catch { throw new Error(`PlusVibe Media API: некорректный JSON ответа (${response.status})`); }
    if (!response.ok) {
        throw new Error(`PlusVibe Media API Error (${response.status}): ${created?.error?.message || responseText}`);
    }
    const jobId = created.jobId || created.id;
    if (!jobId) throw new Error('PlusVibe Media API: в ответе создания задачи отсутствует jobId');

    const pollUrl = `${endpoint}/api/media/jobs/${encodeURIComponent(jobId)}`;
    const deadline = Date.now() + 90000;
    let job = created;
    while (Date.now() < deadline) {
        if (options.signal?.aborted) throw new DOMException('Отменено пользователем', 'AbortError');
        if (job.status === 'success' || job.status === 'completed') break;
        if (job.status === 'fail' || job.status === 'failed' || job.status === 'error') {
            throw new Error(`PlusVibe: ${job.failMsg || job.error?.message || 'Задача генерации завершилась ошибкой'}`);
        }
        await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, 3000);
            options.signal?.addEventListener('abort', () => {
                clearTimeout(timer);
                reject(new DOMException('Отменено пользователем', 'AbortError'));
            }, { once: true });
        });
        const pollResponse = await fetch(pollUrl, {
            method: 'GET',
            headers: buildAuthHeaders(settings.apiKey),
            signal: options.signal,
        });
        const pollText = await pollResponse.text();
        try { job = pollText ? JSON.parse(pollText) : {}; }
        catch { throw new Error('PlusVibe: некорректный JSON при проверке статуса задачи'); }
        if (!pollResponse.ok) {
            throw new Error(`PlusVibe status Error (${pollResponse.status}): ${job?.error?.message || pollText}`);
        }
        options.onStatusUpdate?.('Ожидание результата PlusVibe...');
    }

    if (job.status !== 'success' && job.status !== 'completed') {
        throw new Error('PlusVibe: превышено время ожидания генерации (90 секунд)');
    }
    const resultUrl = Array.isArray(job.resultUrls) ? job.resultUrls[0] : job.resultUrl;
    if (!resultUrl) throw new Error(job.resultText || 'PlusVibe: задача завершилась без ссылки на изображение');

    const imageResponse = await fetch(resultUrl, { signal: options.signal });
    if (!imageResponse.ok) throw new Error(`PlusVibe: не удалось скачать изображение (${imageResponse.status})`);
    const blob = await imageResponse.blob();
    return await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ''));
        reader.onerror = () => reject(new Error('PlusVibe: не удалось прочитать полученное изображение'));
        reader.readAsDataURL(blob);
    });
}


/**
 * MixMedia task API adapter.
 * References are uploaded first, then supplied as HTTPS image_urls to the edit model.
 */
async function mixMediaBridgeRequest(route, payload, options = {}) {
    let response;
    try {
        response = await fetch(`/api/plugins/harupics-mixmedia/${route}`, {
            method: 'POST',
            headers: {
                ...(SillyTavern.getContext()?.getRequestHeaders?.() || {}),
                'Content-Type': 'application/json',
            },
            body: JSON.stringify(payload),
            signal: options.signal,
        });
    } catch (error) {
        throw new Error(`MixMedia bridge connection failed (${error.message}). Проверьте, установлен ли серверный модуль Harupics MixMedia Bridge и включены ли Server Plugins в SillyTavern.`);
    }

    const responseText = await response.text();
    let result;
    try { result = responseText ? JSON.parse(responseText) : {}; }
    catch {
        if (response.status === 404 || /text\/html/i.test(response.headers.get('content-type') || '')) {
            throw new Error('Серверный модуль Harupics MixMedia Bridge не найден. Его нужно установить в папку plugins SillyTavern и включить Server Plugins.');
        }
        throw new Error(`MixMedia bridge вернул некорректный ответ (HTTP ${response.status})`);
    }

    if (!response.ok || result.code !== 200 || !result.data) {
        const message = result.msg || result.error || `HTTP ${response.status}`;
        throw new Error(`MixMedia bridge [${route}] (${response.status}): ${message}`);
    }
    return result.data;
}

/**
 * MixMedia accepts at most 5000 characters in input.prompt.
 * Keep the actual scene prompt intact; compact optional metadata first.
 */
function buildMixMediaPromptWithinLimit(prompt, style, refData, negative, withImages) {
    const LIMIT = 5000;
    const clip = (value, max) => {
        const text = String(value || '').trim();
        if (text.length <= max) return text;
        return text.slice(0, Math.max(0, max - 1)).trimEnd() + '…';
    };
    const build = (currentStyle, currentRefs, currentNegative) => buildOpenAIPrompt(
        prompt,
        currentStyle,
        currentRefs,
        currentNegative,
        { withImages, foldNegativeIntoPrompt: true },
    );

    let compactRefs = {
        ...(refData || {}),
        imageRefs: [...(refData?.imageRefs || [])],
        textOnlyClothing: [...(refData?.textOnlyClothing || [])],
        textDirectives: [...(refData?.textDirectives || [])],
    };
    let compactStyle = style;
    let compactNegative = negative;
    let result = build(compactStyle, compactRefs, compactNegative);
    if (result.length <= LIMIT) return result;

    // Negative prompts are optional and are the first thing to omit.
    compactNegative = '';
    result = build(compactStyle, compactRefs, compactNegative);
    if (result.length <= LIMIT) return result;

    // Keep reference identity and type, but shorten verbose descriptive add-ons.
    compactRefs.imageRefs = compactRefs.imageRefs.map(ref => ({
        ...ref,
        description: clip(ref.description, 240),
    }));
    compactRefs.textOnlyClothing = compactRefs.textOnlyClothing.map(item => ({
        ...item,
        description: clip(item.description, 350),
    }));
    compactRefs.textDirectives = compactRefs.textDirectives.map(item => clip(item, 600));
    compactStyle = clip(compactStyle, 250);
    result = build(compactStyle, compactRefs, compactNegative);
    if (result.length <= LIMIT) {
        iigLog('WARN', 'MixMedia: prompt metadata was compacted to fit the 5000-character limit');
        return result;
    }

    const sceneLength = String(prompt || '').length;
    throw new Error(
        `MixMedia: промпт всё ещё длиннее лимита 5000 символов после сокращения дополнительных описаний (${result.length}). Сам текст сцены занимает ${sceneLength} символов. Сократите текст сцены или часть инструкций персонажей.`
    );
}

async function generateImageMixMedia(prompt, style, refData = {}, options = {}) {
    const settings = getSettings();
    const apiKey = String(settings.apiKey || '').trim();
    if (!apiKey) throw new Error('MixMedia: не указан API-ключ');

    const imageRefs = Array.isArray(refData?.imageRefs) ? refData.imageRefs.slice(0, 10) : [];
    const imageUrls = [];

    for (let index = 0; index < imageRefs.length; index++) {
        if (options.signal?.aborted) throw new DOMException('Отменено пользователем', 'AbortError');
        const ref = imageRefs[index];
        const raw = String(ref?.data || '').replace(/^data:[^;]+;base64,/, '');
        if (!raw) {
            iigLog('WARN', `MixMedia: пропущен пустой референс #${index + 1}`);
            continue;
        }
        const mime = /^image\/(?:jpeg|png|webp)$/i.test(ref.mimeType || '') ? ref.mimeType : 'image/jpeg';
        iigLog('INFO', `MixMedia bridge: uploading reference ${index + 1}/${imageRefs.length} (${ref.name || ref.label || 'image'})`);
        const uploaded = await mixMediaBridgeRequest('upload', {
            apiKey,
            base64: raw,
            mimeType: mime,
        }, options);
        if (!uploaded.url) throw new Error('MixMedia: сервер не вернул ссылку на загруженный референс');
        imageUrls.push(uploaded.url);
    }

    if (imageRefs.length && !imageUrls.length) {
        throw new Error('MixMedia: не удалось загрузить ни одного референса');
    }

    const model = imageUrls.length ? 'nano-banana-lite-edit' : 'nano-banana-lite';
    const negative = options.negativePrompt == null
        ? (typeof getActiveNegativePrompt === 'function'
            ? getActiveNegativePrompt(settings)
            : String(settings.negativeGalleryItems?.find(item => item.id === settings.activeNegativeId)?.prompt || '').trim())
        : String(options.negativePrompt || '').trim();
    const promptRefData = imageRefs.length !== (refData?.imageRefs || []).length ? { ...refData, imageRefs } : refData;
    const fullPrompt = buildMixMediaPromptWithinLimit(
        prompt,
        style,
        promptRefData,
        negative,
        imageUrls.length > 0,
    );

    const input = { prompt: fullPrompt };
    if (imageUrls.length) input.image_urls = imageUrls;
    const ratio = String(options.aspectRatio || '').trim();
    if (ratio && ratio !== 'auto' && ratio !== RANDOM_ASPECT_RATIO) input.aspect_ratio = ratio;
    const requestedSize = String(options.imageSize || settings.imageSize || '1K').toUpperCase();
    input.resolution = requestedSize.includes('2K') ? '2K' : '1K';
    input.output_format = 'png';

    iigLog('INFO', `MixMedia bridge: createTask model=${model}, refs=${imageUrls.length}, ratio=${input.aspect_ratio || 'auto'}, resolution=${input.resolution}`);
    const created = await mixMediaBridgeRequest('create-task', { apiKey, model, input }, options);
    const taskId = created.taskId || created.task_id;
    if (!taskId) throw new Error('MixMedia: createTask не вернул taskId');

    const deadline = Date.now() + Math.max(90000, Math.min(600000, (settings.requestTimeout || 120) * 1000));
    let taskInfo = null;
    while (Date.now() < deadline) {
        if (options.signal?.aborted) throw new DOMException('Отменено пользователем', 'AbortError');
        await new Promise((resolve, reject) => {
            const timer = setTimeout(resolve, 4000);
            options.signal?.addEventListener('abort', () => {
                clearTimeout(timer);
                reject(new DOMException('Отменено пользователем', 'AbortError'));
            }, { once: true });
        });
        taskInfo = await mixMediaBridgeRequest('task-info', { apiKey, taskId }, options);
        const state = String(taskInfo.state || '').toLowerCase();
        if (state === 'success') break;
        if (state === 'fail' || state === 'failed' || state === 'error') {
            throw new Error(`MixMedia: ${taskInfo.failMsg || taskInfo.failCode || 'генерация завершилась ошибкой'}`);
        }
        options.onStatusUpdate?.('MixMedia: генерация изображения...');
    }

    if (String(taskInfo?.state || '').toLowerCase() !== 'success') {
        throw new Error('MixMedia: превышено время ожидания генерации');
    }
    let resultData = taskInfo.resultJson;
    if (typeof resultData === 'string') {
        try { resultData = JSON.parse(resultData); }
        catch { throw new Error('MixMedia: не удалось прочитать resultJson'); }
    }
    const resultUrl = resultData?.resultUrls?.[0] || resultData?.resultUrl;
    if (!resultUrl) throw new Error('MixMedia: задача завершилась без ссылки на изображение');

    const downloaded = await mixMediaBridgeRequest('download-result', { url: resultUrl }, options);
    if (!downloaded.dataUrl) throw new Error('MixMedia: сервер не вернул готовое изображение');
    return downloaded.dataUrl;
}

/**
 * LiteRouter exposes image models through its media endpoint, not the chat router.
 * Its image adapter accepts reference images as input_images data URLs; the legacy
 * OpenAI-compatible "image" property is not recognized and produces an
 * "An image is required" error even when Harupics has collected references.
 */
async function generateImageLiteRouter(prompt, style, refData = {}, options = {}) {
    const settings = getSettings();
    const model = String(settings.model || '').trim();
    const { imageRefs = [] } = refData || {};
    // LiteRouter currently exposes Nano Banana 2 Lite as text-to-image only.
    // Passing input_images makes its router internally select /images/edits,
    // where the Venice-backed model rejects image-to-image requests.
    const supportsReferenceImages = !/nano-banana-2-lite/i.test(model);
    const usableImageRefs = supportsReferenceImages ? imageRefs : [];
    if (imageRefs.length > 0 && !supportsReferenceImages) {
        iigLog('WARN', `LiteRouter model ${model} does not support image-to-image; sending a text-only generation request.`);
        if (typeof toastr !== 'undefined') {
            toastr.warning('Эта модель LiteRouter не принимает изображения-референсы. Генерация продолжится по текстовому промпту и текстовым описаниям персонажей.', 'Референсы');
        }
    }
    const negative = options.negativePrompt == null
        ? (typeof getActiveNegativePrompt === 'function'
            ? getActiveNegativePrompt(settings)
            : String(settings.negativeGalleryItems?.find(item => item.id === settings.activeNegativeId)?.prompt || '').trim())
        : String(options.negativePrompt || '').trim();

    const body = {
        model,
        prompt: buildOpenAIPrompt(prompt, style, refData, negative, {
            withImages: usableImageRefs.length > 0,
            foldNegativeIntoPrompt: true,
        }),
        n: 1,
    };

    // LiteRouter documents size OR aspect_ratio as model-dependent layout controls.
    // Prefer the exact ratio when Harupics supplies one; otherwise keep the configured size.
    const aspectRatio = String(options.aspectRatio || '').trim();
    if (aspectRatio && aspectRatio !== 'auto' && aspectRatio !== RANDOM_ASPECT_RATIO) {
        body.aspect_ratio = aspectRatio;
    } else {
        const size = resolveOpenAISize(model, '', settings.size);
        if (size && size !== 'auto' && size !== RANDOM_ASPECT_RATIO) body.size = size;
    }

    // LiteRouter's image endpoint expects input_images (data URLs), not the legacy
    // OpenAI "image" property. Keep the field absent for genuine text-to-image calls.
    if (usableImageRefs.length > 0) {
        body.input_images = usableImageRefs.map(ref =>
            `data:${ref.mimeType || 'image/png'};base64,${String(ref.data || '').replace(/^data:[^;]+;base64,/, '')}`
        );
    }

    const url = buildOpenAIUrl(settings.endpoint, 'images/generations');
    iigLog('INFO', `LiteRouter Images Request: model=${model}, refs=${usableImageRefs.length}, ratio=${body.aspect_ratio || '-'}, size=${body.size || '-'}, prompt=${body.prompt.length} chars`);

    const response = await fetch(url, {
        method: 'POST',
        headers: buildAuthHeaders(settings.apiKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
        signal: options.signal,
    });

    if (!response.ok) {
        const text = await response.text().catch(() => '');
        const safeErr = msg => (typeof redactSecrets === 'function' ? redactSecrets(msg) : msg);
        throw new Error(safeErr(`LiteRouter API Error (${response.status}): ${text}`));
    }

    const result = await response.json();
    const extracted = extractOpenAIImageResult(result);
    if (!extracted) throw new Error('LiteRouter: в ответе нет данных изображения');
    return extracted;
}

async function generateImageOpenAI(prompt, style, refData, options = {}) {
    const settings = getSettings();
    const model = String(settings.model || '').trim();
    const isGptImage = isGptImageModel(model);
    const isDallE = isDallEModel(model);
    const foldNegativeIntoPrompt = isGptImage || isDallE;
    const { imageRefs = [] } = refData || {};
    const canSendImageRefs = imageRefs.length > 0 && !isDallE;

    const galleryNegative = options.negativePrompt == null
        ? (typeof getActiveNegativePrompt === 'function'
            ? getActiveNegativePrompt(settings)
            : String(settings.negativeGalleryItems?.find(item => item.id === settings.activeNegativeId)?.prompt || '').trim())
        : String(options.negativePrompt || '').trim();

    const size = resolveOpenAISize(model, options.aspectRatio, settings.size);
    const quality = resolveOpenAIQuality(model, options.quality ?? settings.quality);

    const buildJsonBody = (withImages) => {
        const fullPrompt = buildOpenAIPrompt(prompt, style, refData, galleryNegative, {
            withImages,
            foldNegativeIntoPrompt,
        });
        const body = {
            model,
            prompt: fullPrompt,
            n: 1,
        };
        // OpenAI rejects `response_format` with HTTP 400 on gpt-image-1* (GPT Image always returns b64_json by default).
        if (!isGptImage) body.response_format = 'b64_json';
        // OpenAI rejects `negative_prompt` on GPT Image / DALL·E; negative is folded into `fullPrompt` instead.
        if (!foldNegativeIntoPrompt && galleryNegative) body.negative_prompt = galleryNegative;
        if (size && size !== 'auto' && size !== RANDOM_ASPECT_RATIO) body.size = size;
        if (quality) body.quality = quality;
        // Nano Banana / Gemini through an images/generations router ignores `size` and draws 1:1 — give it the ratio too.
        // Not for GPT Image / DALL·E: OpenAI rejects unknown fields.
        if (options.aspectRatio && isGeminiModel(settings.model || '')) body.aspect_ratio = options.aspectRatio;
        if (withImages && imageRefs.length === 1) {
            body.image = `data:${imageRefs[0].mimeType || 'image/png'};base64,${imageRefs[0].data}`;
        } else if (withImages && imageRefs.length > 1) {
            body.image = imageRefs.map(ref => `data:${ref.mimeType || 'image/png'};base64,${ref.data}`);
        }
        return body;
    };

    const parseResponse = async (response) => {
        const result = await response.json();
        const extracted = extractOpenAIImageResult(result);
        if (!extracted) throw new Error('No image data in response');
        return extracted;
    };

    // Official OpenAI GPT Image accepts reference / edit images only via POST /v1/images/edits as multipart/form-data.
    // If a third-party proxy rejects /images/edits (400/404/405/415/422), gracefully fall back to JSON /images/generations
    // (first with `image`, then text-only if that is also rejected).
    if (isGptImage && canSendImageRefs) {
        const editsUrl = buildOpenAIUrl(settings.endpoint, 'images/edits');
        const editsPrompt = buildOpenAIPrompt(prompt, style, refData, galleryNegative, {
            withImages: true,
            foldNegativeIntoPrompt: true,
        });
        const formData = new FormData();
        formData.append('model', model);
        formData.append('prompt', editsPrompt);
        formData.append('n', '1');
        if (size && size !== 'auto' && size !== RANDOM_ASPECT_RATIO) formData.append('size', size);
        if (quality) formData.append('quality', quality);
        const imageField = imageRefs.length > 1 ? 'image[]' : 'image';
        imageRefs.forEach((ref, index) => {
            const mimeType = ref.mimeType || 'image/png';
            const ext = imageMimeExtension(mimeType);
            formData.append(imageField, base64ToImageBlob(ref.data, mimeType), `ref_${index + 1}.${ext}`);
        });

        iigLog('INFO', `OpenAI GPT Image Edits Request: model=${model}, size=${size || 'auto'}, quality=${quality || 'default'}, refs=${imageRefs.length}, prompt=${editsPrompt.length} chars`);

        const editsResponse = await fetch(editsUrl, {
            method: 'POST',
            headers: buildAuthHeaders(settings.apiKey),
            body: formData,
            signal: options.signal,
        });
        if (editsResponse.ok) return await parseResponse(editsResponse);

        const safeErr = msg => (typeof redactSecrets === 'function' ? redactSecrets(msg) : msg);
        const editsText = await editsResponse.text().catch(() => '');
        const canFallbackFromEdits = [400, 404, 405, 415, 422].includes(editsResponse.status) && !isNonRetryableOpenAIRefusal(editsText);
        if (!canFallbackFromEdits) {
            throw new Error(safeErr(`API Error (${editsResponse.status}): ${editsText}`));
        }

        iigLog('WARN', `OpenAI images/edits returned ${editsResponse.status}, falling back to JSON images/generations: ${editsText.slice(0, 200)}`);

        const genUrl = buildOpenAIUrl(settings.endpoint, 'images/generations');
        const jsonWithRefsBody = buildJsonBody(true);
        const genWithRefsResponse = await fetch(genUrl, {
            method: 'POST',
            headers: buildAuthHeaders(settings.apiKey, { 'Content-Type': 'application/json' }),
            body: JSON.stringify(jsonWithRefsBody),
            signal: options.signal,
        });
        if (genWithRefsResponse.ok) return await parseResponse(genWithRefsResponse);

        const genWithRefsText = await genWithRefsResponse.text().catch(() => '');
        const canFallbackToTextOnly = [400, 404, 405, 415, 422].includes(genWithRefsResponse.status) && !isNonRetryableOpenAIRefusal(genWithRefsText);
        if (!canFallbackToTextOnly) {
            throw new Error(safeErr(`API Error (${genWithRefsResponse.status}): ${genWithRefsText}`));
        }

        iigLog('WARN', `OpenAI images/generations with image returned ${genWithRefsResponse.status}, retrying text-only: ${genWithRefsText.slice(0, 200)}`);

        const textOnlyBody = buildJsonBody(false);
        const textOnlyResponse = await fetch(genUrl, {
            method: 'POST',
            headers: buildAuthHeaders(settings.apiKey, { 'Content-Type': 'application/json' }),
            body: JSON.stringify(textOnlyBody),
            signal: options.signal,
        });
        if (!textOnlyResponse.ok) {
            const textOnlyErr = await textOnlyResponse.text().catch(() => '');
            throw new Error(safeErr(`API Error (${textOnlyResponse.status}): ${textOnlyErr}`));
        }
        return await parseResponse(textOnlyResponse);
    }

    const url = buildOpenAIUrl(settings.endpoint, 'images/generations');
    const body = buildJsonBody(canSendImageRefs);

    iigLog('INFO', `OpenAI Request: model=${body.model}, size=${body.size || 'auto'}, quality=${body.quality || 'default'}, refs=${canSendImageRefs ? imageRefs.length : 0}, prompt=${body.prompt.length} chars`);

    const response = await fetch(url, {
        method: 'POST',
        headers: buildAuthHeaders(settings.apiKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
        signal: options.signal,
    });

    if (!response.ok) {
        const text = await response.text();
        const safeErr = msg => (typeof redactSecrets === 'function' ? redactSecrets(msg) : msg);
        throw new Error(safeErr(`API Error (${response.status}): ${text}`));
    }

    return await parseResponse(response);
}

function buildOpenAIPrompt(prompt, style, refData, negative, { withImages = false, foldNegativeIntoPrompt = false } = {}) {
    const { imageRefs = [], textOnlyClothing = [], textDirectives = [] } = refData || {};
    const promptParts = [];

    if (style) promptParts.push(`[Style: ${style}]`);
    for (const directive of textDirectives) {
        promptParts.push(directive);
    }

    for (const c of textOnlyClothing) {
        promptParts.push(`[CLOTHING: ${c.charName} is wearing: ${c.description}]`);
    }

    if (withImages && imageRefs.length && typeof buildReferenceLegend === 'function') {
        promptParts.push(buildReferenceLegend(imageRefs));
    } else {
        for (const ref of imageRefs) {
            if (ref.type === 'clothing' && ref.description) {
                promptParts.push(`[CLOTHING for ${ref.name}: ${ref.description}]`);
            }
        }
    }

    promptParts.push(prompt);
    if (foldNegativeIntoPrompt && negative) {
        promptParts.push(`Avoid: ${negative}`);
    }

    return promptParts.join('\n\n');
}

function extractOpenAIImageResult(result) {
    const dataList = result?.data || result?.images || [];
    if (dataList.length > 0) {
        const imageObj = dataList[0] || {};
        const b64Data = imageObj.b64_json || imageObj.b64 || imageObj.base64 || imageObj.image;
        const urlData = imageObj.url || imageObj.uri;

        if (b64Data) {
            if (b64Data.startsWith('data:')) return b64Data;
            let mimeType = 'image/png';
            if (b64Data.startsWith('/9j/')) mimeType = 'image/jpeg';
            else if (b64Data.startsWith('UklGR')) mimeType = 'image/webp';
            return `data:${mimeType};base64,${b64Data}`;
        }
        if (urlData) return urlData;
    }

    if (result?.url) return result.url;
    if (result?.image) return result.image.startsWith('data:') ? result.image : `data:image/png;base64,${result.image}`;
    if (result?.b64_json) return `data:image/png;base64,${result.b64_json}`;
    if (typeof parseImageFromApiResponse === 'function') {
        const parsed = parseImageFromApiResponse(result);
        if (parsed) return parsed;
    }
    return null;
}

function normalizeReturnedImage(value) {
    if (!value) return null;
    if (typeof value !== 'string') return null;
    const clean = value.trim();
    if (!clean) return null;
    if (clean.startsWith('data:image/')) return clean;
    if (/^https?:\/\//i.test(clean)) return clean;
    if (/^[A-Za-z0-9+/=\r\n]+$/.test(clean) && (clean.length > 100 || /^(?:iVBORw0KGgo|\/9j\/|UklGR)/.test(clean))) {
        const compact = clean.replace(/\s+/g, '');
        let mimeType = 'image/png';
        if (compact.startsWith('/9j/')) mimeType = 'image/jpeg';
        else if (compact.startsWith('UklGR')) mimeType = 'image/webp';
        return `data:${mimeType};base64,${compact}`;
    }
    return null;
}

function extractImageFromText(text) {
    if (!text || typeof text !== 'string') return null;
    const dataUrl = text.match(/data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\r\n]+/);
    if (dataUrl) return normalizeReturnedImage(dataUrl[0]);
    const markdownImage = text.match(/!\[[^\]]*\]\((https?:\/\/[^\s)]+)\)/i);
    if (markdownImage) return markdownImage[1];
    const plainImageUrl = text.match(/https?:\/\/[^\s)"']+\.(?:png|jpe?g|webp|gif)(?:\?[^\s)"']*)?/i);
    if (plainImageUrl) return plainImageUrl[0];
    return null;
}

function parseImageFromApiResponse(result) {
    const candidates = [];
    const push = (value) => {
        if (value == null) return;
        if (typeof value === 'string') candidates.push(value);
        else if (typeof value === 'object') {
            candidates.push(value.url, value.uri, value.b64_json, value.b64, value.base64, value.image);
            candidates.push(value.image_url?.url, value.image_url);
            if (value.data) candidates.push(value.data);
        }
    };

    push(result?.url);
    push(result?.uri);
    push(result?.image);
    push(result?.b64_json);
    for (const item of (result?.data || [])) push(item);
    for (const item of (result?.images || [])) push(item);
    if (Array.isArray(result?.output)) {
        for (const item of result.output) {
            push(item);
            if (item?.result) push(item.result);
        }
    }

    for (const choice of (result?.choices || [])) {
        const message = choice?.message || choice?.delta || {};
        push(message.image);
        push(message.image_url);
        for (const image of (message.images || [])) push(image);
        const content = message.content;
        if (typeof content === 'string') candidates.push(content);
        else if (Array.isArray(content)) {
            for (const part of content) {
                push(part);
                push(part?.image_url);
                push(part?.image);
                if (part?.type === 'text') push(part.text);
            }
        }
    }

    for (const candidate of candidates) {
        const normalized = normalizeReturnedImage(candidate) || extractImageFromText(candidate);
        if (normalized) return normalized;
    }
    return null;
}

/**
 * One numbered list that matches the order the images are attached in, so the model knows exactly which picture is whom:
 * "Image 1 = FACE of "Ivan" …, Image 2 = OUTFIT of "Eva" …".
 */
function buildReferenceLegend(imageRefs) {
    const lines = imageRefs.map((ref, index) => {
        const n = index + 1;
        if (ref.type === 'face') return `Image ${n} = FACE of "${ref.name}": keep this person's face and identity exactly (not the pose, expression, framing or art style of the picture).`;
        if (ref.type === 'clothing') return `Image ${n} = OUTFIT of "${ref.name}"${ref.outfitName ? ` ("${ref.outfitName}")` : ''}: copy only the clothing, not the face, body or pose.${ref.description ? ` ${ref.description}` : ''}`;
        if (ref.type === 'hairstyle') return `Image ${n} = HAIRSTYLE of "${ref.name}": copy only the hair, not the face.`;
        if (ref.type === 'edit') return `Image ${n} = SOURCE IMAGE TO EDIT${ref.name ? ` ("${ref.name}")` : ''}: preserve the composition, subject identity, and details unless the prompt asks to change them.${ref.description ? ` ${ref.description}` : ''}`;
        return `Image ${n} = reference for "${ref.name || 'scene'}".${ref.description ? ` ${ref.description}` : ''}`;
    });
    const hasCharacterRefs = imageRefs.some(ref => ref.type === 'face' || ref.type === 'clothing' || ref.type === 'hairstyle');
    const footer = hasCharacterRefs
        ? 'Use each reference only for its own named person. Draw only the people the scene mentions.'
        : 'Follow the prompt instructions carefully while staying faithful to the attached reference image(s).';
    return `[REFERENCE IMAGES, in the order they are attached]\n${lines.join('\n')}\n${footer}`;
}

/**
 * Not every image model takes every size: e.g. a «lite» Nano Banana answers 400 «Invalid request for this model.
 * Please remove unsupported parameters» to image_size 2K. Such an answer is retried with smaller settings.
 */
function isUnsupportedParamsError(status, text) {
    return status === 400 && /unsupported param|invalid request for this model|image_size|imageSize|image size|aspect/i.test(String(text || ''));
}

/** Image settings to try, from what was asked down to the safest: asked → 1K → aspect ratio only. */
function imageConfigFallbacks(aspectRatio, imageSize) {
    const list = [{ aspectRatio, imageSize }];
    if (imageSize && imageSize !== '1K') list.push({ aspectRatio, imageSize: '1K' });
    list.push({ aspectRatio, imageSize: null });
    return list;
}

async function generateImageOpenAIChat(prompt, style, refData, options = {}) {
    const settings = getSettings();
    const url = buildOpenAIUrl(settings.endpoint, 'chat/completions');
    const { imageRefs = [], textOnlyClothing = [], textDirectives = [] } = refData;

    // Get aspect ratio and image size from options or settings
    let aspectRatio = options.aspectRatio || settings.aspectRatio || '1:1';
    if (!VALID_ASPECT_RATIOS.includes(aspectRatio)) aspectRatio = '1:1';
    let imageSize = options.imageSize || settings.imageSize || '1K';
    if (!VALID_IMAGE_SIZES.includes(imageSize)) imageSize = '1K';


    const promptParts = [];
    promptParts.push('Generate an image from the following instruction. Return the generated image in the response.');
    
    // Add aspect ratio instruction to prevent reference image aspect from being copied
    promptParts.push(`[IMAGE SPECIFICATIONS: aspect ratio ${aspectRatio}, do NOT copy the aspect ratio from reference images, use ${aspectRatio} for the final output]`);
    
    if (style) promptParts.push(`[STYLE: ${style}]`);
    for (const directive of textDirectives) promptParts.push(directive);
    for (const c of textOnlyClothing) promptParts.push(`[CLOTHING: ${c.charName} is wearing: ${c.description}]`);
    if (imageRefs.length) promptParts.push(buildReferenceLegend(imageRefs));
    promptParts.push(`[SCENE TO GENERATE]\n${prompt}`);
    const galleryNegative = options.negativePrompt == null
        ? (typeof getActiveNegativePrompt === 'function'
            ? getActiveNegativePrompt(settings)
            : String(settings.negativeGalleryItems?.find(item => item.id === settings.activeNegativeId)?.prompt || '').trim())
        : String(options.negativePrompt || '').trim();
    if (galleryNegative) promptParts.push(`[NEGATIVE PROMPT: ${galleryNegative}]`);
    const fullPrompt = promptParts.join('\n\n');

    const content = [{ type: 'text', text: fullPrompt }];
    for (const ref of imageRefs) {
        content.push({
            type: 'image_url',
            image_url: { url: `data:${ref.mimeType};base64,${ref.data}` }
        });
    }

    iigLog('INFO', `Router refs: ${imageRefs.map(ref => `${ref.type}:${ref.name}`).join(', ') || 'none'}`);

    const body = {
        model: settings.model,
        messages: [{ role: 'user', content }],
        modalities: ['image', 'text']
    };

    iigLog('INFO', `OpenAI Chat/Router Request: model=${body.model}, refs=${imageRefs.length}, aspect=${aspectRatio}, size=${imageSize}, prompt=${fullPrompt.length} chars`);

    // Add image_config for Gemini models via Router (OpenRouter, CloseRouter, rout.my); a model that rejects the
    // size gets the request again in 1K, then with the aspect ratio only.
    const router = isRouterEndpoint(settings.endpoint);
    const attempts = router ? imageConfigFallbacks(aspectRatio, imageSize) : [null];
    let response = null;
    for (let i = 0; i < attempts.length; i++) {
        const attempt = attempts[i];
        if (attempt) {
            body.image_config = { aspect_ratio: attempt.aspectRatio };
            if (attempt.imageSize) body.image_config.image_size = attempt.imageSize;
        }
        response = await fetch(url, {
            method: 'POST',
            headers: buildAuthHeaders(settings.apiKey, { 'Content-Type': 'application/json' }),
            body: JSON.stringify(body),
            signal: options.signal
        });
        if (response.ok) {
            if (i > 0) {
                iigLog('WARN', `Model ${settings.model} rejected size ${imageSize}; drawn with ${attempt.imageSize || 'its default size'}`);
                toastr.info(`Модель не поддерживает размер ${imageSize} — нарисовано в ${attempt.imageSize || 'размере по умолчанию'}`, 'Генерация картинок', { timeOut: 5000 });
            }
            break;
        }
        const text = await response.text().catch(() => '');
        if (i < attempts.length - 1 && isUnsupportedParamsError(response.status, text)) {
            iigLog('WARN', `Router rejected image_config ${JSON.stringify(body.image_config)}: ${text.slice(0, 200)}`);
            continue;
        }
        throw new Error((typeof redactSecrets === 'function' ? redactSecrets(`API Error (${response.status}): ${text.slice(0, 500)}`) : `API Error (${response.status}): ${text.slice(0, 500)}`));
    }

    const result = await response.json().catch(() => null);
    if (!result) {
        const text = await response.clone().text().catch(() => '');
        throw new Error(`API returned non-JSON response (status ${response.status}): ${text.slice(0, 300) || '(empty body)'}`);
    }
    const image = parseImageFromApiResponse(result);
    if (!image) throw new Error('No image data in chat/completions response');
    return image;
}

// ============================================================
// IMAGE GENERATION: CloseRouter (images API)
// ============================================================
//
// CloseRouter serves every image model (Nano Banana / Gemini image, GPT Image, Imagen, FLUX…) only on
// /v1/images/generations and /v1/images/edits; Gemini image is NOT available on /chat/completions there
// ("endpoint not supported"). Rules from closerouter.dev/docs/image-reference:
// - `size` sets only the proportions; Gemini resolution goes into `input.resolution` (1K/2K/4K, flash-lite: 1K only);
// - fields outside the documented list are rejected, so no negative_prompt / aspect_ratio fields;
// - reference pictures go to /images/edits as JSON `images` (data: URLs). Which models have edits is not hard-coded:
//   the first refusal is remembered for the session and that model then gets its references as text;
// - 200 → data[].b64_json / url; 202 with object=image.request → poll GET /v1/media/requests/{id}.

function isCloseRouterEndpoint(endpoint) {
    return /closerouter/i.test(String(endpoint || ''));
}

/** closerouter.dev (the site) → api.closerouter.dev (the API). Any other address stays as it is. */
function closeRouterBaseUrl(endpoint) {
    return normalizeOpenAIBaseUrl(endpoint).replace(/^(https?:\/\/)(www\.)?closerouter\.dev(?=\/|$)/i, '$1api.closerouter.dev');
}

/** CloseRouter model ids are "provider/model": "gemini-3.1-flash-lite-image" → "google/gemini-3.1-flash-lite-image". */
function closeRouterModelId(model) {
    const id = String(model || '').trim();
    if (!id || id.includes('/')) return id;
    if (/^(gemini|imagen|nano-banana)/i.test(id)) return `google/${id}`;
    if (/^(gpt-image|chatgpt-image|dall-e)/i.test(id)) return `openai/${id}`;
    return id;
}

/** "W:H" → a "WxH" size with the same proportions (CloseRouter reads only the proportions from it; GPT Image uses its 3 fixed sizes). */
function closeRouterSizeFor(aspectRatio, fallbackSize, model = '') {
    const isGpt = typeof isGptImageModel === 'function'
        ? isGptImageModel(model)
        : /(?:^|[/:_-])(?:gpt-image|chatgpt-image)(?:$|[-_./:\d])/i.test(String(model || '').trim());
    const [w, h] = String(aspectRatio || '').split(':').map(Number);
    if (w > 0 && h > 0) {
        if (isGpt) {
            if (w > h) return '1536x1024';
            if (w < h) return '1024x1536';
            return '1024x1024';
        }
        const long = 1024;
        const short = Math.max(64, Math.round((long * Math.min(w, h) / Math.max(w, h)) / 8) * 8);
        return w >= h ? `${long}x${short}` : `${short}x${long}`;
    }
    const size = String(fallbackSize || '');
    if (isGpt) {
        if (size === '1792x1024') return '1536x1024';
        if (size === '1024x1792') return '1024x1536';
        return ['1024x1024', '1536x1024', '1024x1536'].includes(size) ? size : null;
    }
    return /^\d+x\d+$/.test(size) ? size : null;
}

/** Models that turned out to have no /images/edits (text input only) this session. */
const closeRouterTextOnlyModels = new Set();

/**
 * Does this model take reference pictures? Every model is tried with /images/edits first; one that refuses it
 * (no edits on CloseRouter for it today) is remembered until the page reloads and then drawn from text only.
 * Nothing is hard-coded, so a model that gets edits later starts receiving references by itself.
 */
function closeRouterTakesImages(modelId) {
    return !closeRouterTextOnlyModels.has(modelId);
}

/** The error message from CloseRouter's JSON ({error:{message}}), or the raw text. */
function closeRouterErrorText(text) {
    try {
        const data = JSON.parse(text);
        const message = data?.error?.message || data?.message;
        if (message) return String(message);
    } catch (_) { /* not JSON */ }
    return String(text || '').slice(0, 500);
}

function buildCloseRouterPrompt(prompt, style, refData, negative, withImages) {
    const { imageRefs = [], textOnlyClothing = [], textDirectives = [] } = refData || {};
    const parts = [];
    if (style) parts.push(`[Style: ${style}]`);
    parts.push(...textDirectives);
    for (const c of textOnlyClothing) parts.push(`[CLOTHING: ${c.charName} is wearing: ${c.description}]`);
    if (withImages && imageRefs.length) {
        parts.push(buildReferenceLegend(imageRefs));
    } else {
        // No pictures go out: outfit descriptions still reach the model as text (hairstyles are already in the directives).
        for (const ref of imageRefs) {
            if (ref.type === 'clothing' && ref.description) parts.push(`[CLOTHING for ${ref.name}: ${ref.description}]`);
        }
    }
    parts.push(prompt);
    if (negative) parts.push(`Avoid: ${negative}`);
    return parts.join('\n\n');
}

function sleepWithSignal(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); }, { once: true });
    });
}

function parseCloseRouterImage(result) {
    return parseImageFromApiResponse(result)
        || parseImageFromApiResponse(result?.result)
        || parseImageFromApiResponse(result?.response)
        || parseImageFromApiResponse(result?.output)
        || parseImageFromApiResponse({ data: result?.results || result?.outputs || [] });
}

/** 202 «image.request»: the picture is still being made — poll its status (a new POST would pay for a new picture). */
async function waitCloseRouterRequest(base, apiKey, request, signal, pollMs = 3000) {
    const id = request?.id || request?.request_id;
    if (!id) throw new Error('CloseRouter: генерация принята, но без id задачи');
    for (let i = 0; i < 200; i++) {
        await sleepWithSignal(pollMs, signal);
        const response = await fetch(`${base}/v1/media/requests/${encodeURIComponent(id)}`, { headers: buildAuthHeaders(apiKey), signal });
        if (!response.ok) {
            if (response.status === 429 || response.status >= 500) continue;
            throw new Error(`CloseRouter (${response.status}): ${closeRouterErrorText(await response.text())}`);
        }
        const data = await response.json();
        if (parseCloseRouterImage(data)) return data;
        const status = String(data?.status || data?.state || '').toLowerCase();
        if (/fail|error|cancel|expired|outcome_unknown|rejected/.test(status)) {
            const detail = data?.error?.message || data?.error || '';
            throw new Error(`CloseRouter: генерация не удалась (${status})${detail ? `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`);
        }
    }
    throw new Error('CloseRouter: картинка так и не пришла (задача ' + id + ')');
}

async function generateImageCloseRouter(prompt, style, refData, options = {}) {
    const settings = getSettings();
    // options.api: another endpoint / key / model (the reference generator's own API).
    const api = options.api || settings;
    const base = closeRouterBaseUrl(api.endpoint);
    const model = closeRouterModelId(api.model);
    const imageRefs = refData?.imageRefs || [];
    const sendImages = imageRefs.length > 0 && !options._textOnly && closeRouterTakesImages(model);
    if (imageRefs.length > 0 && !sendImages && !options._refsNoticeShown) {
        toastr.info(`${model} не принимает картинки-референсы: лица и одежда переданы только текстом`, 'CloseRouter', { timeOut: 5000 });
    }
    const negative = options.negativePrompt == null ? getActiveNegativePrompt() : String(options.negativePrompt || '').trim();
    const aspectRatio = options.aspectRatio || (settings.aspectRatio !== RANDOM_ASPECT_RATIO ? settings.aspectRatio : '');
    const resolution = options.imageSize || settings.imageSize;

    const body = {
        model,
        prompt: buildCloseRouterPrompt(prompt, style, refData, negative, sendImages),
        n: 1,
        response_format: 'b64_json',
    };
    const size = closeRouterSizeFor(aspectRatio, settings.size, model);
    if (size) body.size = size;
    // Gemini Pro / Flash: 1K, 2K, 4K. flash-lite takes only 1K, which is its default anyway.
    if (isGeminiModel(model) && !/lite-image/i.test(model) && /^[124]K$/.test(String(resolution || ''))) body.input = { resolution };
    if (sendImages) body.images = imageRefs.map(ref => `data:${ref.mimeType};base64,${ref.data}`);

    const path = sendImages ? 'images/edits' : 'images/generations';
    iigLog('INFO', `CloseRouter Request: ${path}, model=${model}, size=${body.size || '-'}, resolution=${body.input?.resolution || '-'}, refs=${sendImages ? imageRefs.length : 0}, prompt=${body.prompt.length} chars`);

    const post = () => fetch(`${base}/v1/${path}`, {
        method: 'POST',
        headers: buildAuthHeaders(api.apiKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(body),
        signal: options.signal,
    });
    let response = await post();
    if (!response.ok) {
        let text = await response.text();
        // A resolution the model does not offer is refused before the run: draw in its default size instead.
        if (response.status === 400 && body.input && /resolution/i.test(text)) {
            iigLog('WARN', `CloseRouter: ${model} refused resolution ${body.input.resolution}, retrying without it`);
            delete body.input;
            response = await post();
            if (!response.ok) text = await response.text();
        }
        // Some upstream models (e.g. openai/gpt-image-*) reject `response_format`: retry cleanly without it.
        if (!response.ok && response.status === 400 && body.response_format && /response_format/i.test(text)) {
            iigLog('WARN', `CloseRouter: ${model} refused response_format, retrying without it`);
            delete body.response_format;
            response = await post();
            if (!response.ok) text = await response.text();
        }
        if (!response.ok) {
            // /images/edits refused (the wording of the refusal is not relied on): one try from text only. The model is
            // remembered as «no references» only when that text-only picture works, so an unrelated error (bad prompt,
            // moderation…) does not switch references off; then the text-only error is the one shown.
            if (sendImages && [400, 404, 405, 422].includes(response.status)) {
                iigLog('WARN', `CloseRouter: ${model} refused images/edits (${response.status}: ${closeRouterErrorText(text)}), retrying text-only`);
                const image = await generateImageCloseRouter(prompt, style, refData, { ...options, _textOnly: true, _refsNoticeShown: true });
                closeRouterTextOnlyModels.add(model);
                toastr.info(`${model} не принимает картинки-референсы: лица и одежда переданы только текстом`, 'CloseRouter', { timeOut: 5000 });
                return image;
            }
            throw new Error(`API Error (${response.status}): ${closeRouterErrorText(text)}`);
        }
    }

    let result = await response.json();
    if (!parseCloseRouterImage(result) && (response.status === 202 || result?.object === 'image.request')) {
        result = await waitCloseRouterRequest(base, api.apiKey, result, options.signal);
    }
    const image = parseCloseRouterImage(result);
    if (!image) throw new Error('CloseRouter: в ответе нет картинки');
    return image;
}

// ============================================================
// IMAGE GENERATION: Gemini (nano-banana)
// ============================================================

/** Value of the «Случайный» option in the Aspect Ratio and Размер lists. */
const RANDOM_ASPECT_RATIO = 'random';

const VALID_ASPECT_RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
const VALID_IMAGE_SIZES = ['1K', '2K', '4K'];

async function generateImageGemini(prompt, style, refData, options = {}) {
    const settings = getSettings();
    const model = settings.model;
    const baseUrl = settings.endpoint.replace(/\/$/, '');
    const requestCandidates = buildGeminiRequestCandidates(baseUrl, model, settings.apiKey);

    let aspectRatio = options.aspectRatio || settings.aspectRatio || '1:1';
    if (!VALID_ASPECT_RATIOS.includes(aspectRatio)) aspectRatio = '1:1';
    let imageSize = options.imageSize || settings.imageSize || '1K';
    if (!VALID_IMAGE_SIZES.includes(imageSize)) imageSize = '1K';


    const { imageRefs = [], textOnlyClothing = [], textDirectives = [] } = refData;

    // Separate face and clothing refs
    const faceRefs = imageRefs.filter(r => r.type === 'face');
    const clothingImageRefs = imageRefs.filter(r => r.type === 'clothing');
    const hairstyleRefs = imageRefs.filter(r => r.type === 'hairstyle');

    // Log reference breakdown for debugging "refs not visible" issues
    iigLog('INFO', `Gemini refs: faces=${faceRefs.length}, clothingImages=${clothingImageRefs.length}, hairstyles=${hairstyleRefs.length}, textClothing=${textOnlyClothing.length}, textDirectives=${textDirectives.length}`);

    // Pictures first (faces, then outfits, then hairstyles), then ONE text with a numbered list that matches that order.
    const orderedRefs = [...faceRefs, ...clothingImageRefs, ...hairstyleRefs];
    const parts = orderedRefs.map(ref => ({ inlineData: { mimeType: ref.mimeType, data: ref.data } }));

    // ===== BUILD MAIN PROMPT =====
    let fullPrompt = '';
    if (orderedRefs.length > 0) {
        fullPrompt += `${buildReferenceLegend(orderedRefs)}\nFaces must match their face references exactly; outfit pictures change only the clothes.\n\n`;
    }

    // Text-only clothing instructions
    if (textOnlyClothing.length > 0) {
        for (const c of textOnlyClothing) {
            fullPrompt += `[CLOTHING INSTRUCTION for "${c.charName}"]: ${c.charName} is wearing: ${c.description}\n\n`;
        }
    }
    
    if (textDirectives.length > 0) {
        for (const directive of textDirectives) {
            fullPrompt += `${directive}\n\n`;
        }
    }

    // Style
    if (style) {
        fullPrompt += `[STYLE: ${style}]\n\n`;
    }
    const galleryNegative = getEffectiveNegativePrompt(options.negativePrompt);
    if (galleryNegative) fullPrompt += `[NEGATIVE PROMPT: ${galleryNegative}]\n\n`;

    // The format in words too: some proxies drop generationConfig.imageConfig, and with square face references
    // the model then copies their 1:1 shape.
    fullPrompt += `[IMAGE SPECIFICATIONS: aspect ratio ${aspectRatio}, do NOT copy the aspect ratio from reference images, use ${aspectRatio} for the final output]\n\n`;

    // Main scene prompt
    fullPrompt += `[SCENE TO GENERATE]\n${prompt}\n[END SCENE]`;

    if (faceRefs.length > 0) {
        fullPrompt += `\n\nKeep every face faithful to its reference image.${aspectRatio !== '1:1' ? ` The final image must be ${aspectRatio}, not square like the references.` : ''}`;
    }

    parts.push({ text: fullPrompt });

    iigLog('INFO', `Gemini request: aspect ${aspectRatio}, size ${imageSize}, ${faceRefs.length} face(s), ${clothingImageRefs.length} clothing img(s), ${textOnlyClothing.length} clothing text(s), prompt ${fullPrompt.length} chars`);

    const body = {
        contents: [{ role: 'user', parts }],
        generationConfig: {
            responseModalities: ['TEXT', 'IMAGE'],
            imageConfig: { aspectRatio, imageSize }
        }
    };
    const sizeFallbacks = imageConfigFallbacks(aspectRatio, imageSize).slice(1);

        // Safety: serialize body and check size
    let bodyString;
    try {
        bodyString = JSON.stringify(body);
    } catch (serializeError) {
        throw new Error(`Failed to serialize request body: ${serializeError.message}. Try reducing the number of reference images.`);
    }

    iigLog('INFO', `Gemini request body size: ${(bodyString.length / 1024 / 1024).toFixed(2)}MB`);

    let response = null;
    let lastStatus = 0;
    let lastText = '';

    for (const candidate of requestCandidates) {
        iigLog('INFO', `Gemini endpoint candidate: ${candidate.url}`);
        const res = await fetch(candidate.url, {
            method: 'POST',
            headers: candidate.headers,
            body: bodyString,
            signal: options.signal
        });

        if (res.ok) {
            response = res;
            break;
        }

        lastStatus = res.status;
        lastText = await res.text().catch(() => '');
        iigLog('WARN', `Gemini endpoint failed (${res.status}) ${candidate.url} :: ${lastText.substring(0, 200)}`);
    }

    // The model does not take this size: again in 1K, then with the aspect ratio only.
    while (!response && sizeFallbacks.length && isUnsupportedParamsError(lastStatus, lastText)) {
        const next = sizeFallbacks.shift();
        body.generationConfig.imageConfig = next.imageSize ? { aspectRatio: next.aspectRatio, imageSize: next.imageSize } : { aspectRatio: next.aspectRatio };
        bodyString = JSON.stringify(body);
        for (const candidate of requestCandidates) {
            const res = await fetch(candidate.url, { method: 'POST', headers: candidate.headers, body: bodyString, signal: options.signal });
            if (res.ok) {
                response = res;
                toastr.info(`Модель не поддерживает размер ${imageSize} — нарисовано в ${next.imageSize || 'размере по умолчанию'}`, 'Генерация картинок', { timeOut: 5000 });
                break;
            }
            lastStatus = res.status;
            lastText = await res.text().catch(() => '');
        }
    }

    if (!response) {
        const msg = `API Error (${lastStatus || '?'}): ${lastText || 'All Gemini endpoints failed'}`;
        throw new Error(typeof redactSecrets === 'function' ? redactSecrets(msg) : msg);
    }

    const result = await response.json();
    const candidates = result.candidates || [];
    if (candidates.length === 0) throw new Error('No candidates in response');

    const responseParts = candidates[0].content?.parts || [];
    for (const part of responseParts) {
        if (part.inlineData) return `data:${part.inlineData.mimeType};base64,${part.inlineData.data}`;
        if (part.inline_data) return `data:${part.inline_data.mime_type};base64,${part.inline_data.data}`;
    }
    throw new Error('No image found in Gemini response');
}

// ============================================================
// GENERATION WITH RETRY
// ============================================================

function validateSettings() {
    const settings = getSettings();
    const errors = [];
    if (!['naistera', 'novelai', 'novelai-direct'].includes(settings.apiType) && !settings.endpoint) errors.push('URL эндпоинта не настроен');
    if (!['novelai', 'novelai-direct'].includes(settings.apiType) && !settings.apiKey) errors.push('API ключ не настроен');
    if (settings.apiType === 'novelai-direct' && !normalizeApiKey(settings.novelaiApiKey)) errors.push('Укажите NovelAI Access Token в расширении');
    const selectedModel = settings.apiType === 'naistera' ? normalizeNaisteraModel(settings.naisteraModel)
        : ['novelai', 'novelai-direct'].includes(settings.apiType) ? settings.novelaiModel : settings.model;
    if (!selectedModel || (['novelai', 'novelai-direct'].includes(settings.apiType) && !NOVELAI_MODELS.some(([id]) => id === selectedModel))) {
        errors.push('Модель не выбрана');
    }
    if (['novelai', 'novelai-direct'].includes(settings.apiType)) {
        const customSize = settings.novelaiSize === 'custom';
        const validSizeTier = NOVELAI_SIZE_TIERS.some(([id]) => id === settings.novelaiSize);
        const validRatio = settings.novelaiAspectRatio === RANDOM_ASPECT_RATIO || NOVELAI_ASPECT_RATIOS.includes(settings.novelaiAspectRatio);
        const validDimensions = customSize
            ? (Number.isInteger(Number(settings.novelaiWidth)) && Number(settings.novelaiWidth) >= 64 && Number(settings.novelaiWidth) <= 2048 &&
               Number.isInteger(Number(settings.novelaiHeight)) && Number(settings.novelaiHeight) >= 64 && Number(settings.novelaiHeight) <= 2048)
            : (validSizeTier && validRatio);
        const isMedium = isNovelAIMediumModel(selectedModel);
        const validSteps = isMedium || (Number.isInteger(Number(settings.novelaiSteps)) && Number(settings.novelaiSteps) >= 1 && Number(settings.novelaiSteps) <= 50);
        const validScale = Number.isFinite(Number(settings.novelaiScale)) && Number(settings.novelaiScale) >= 0 && Number(settings.novelaiScale) <= 30;
        const validRescale = Number.isFinite(Number(settings.novelaiCfgRescale)) && Number(settings.novelaiCfgRescale) >= 0 && Number(settings.novelaiCfgRescale) <= 1;
        if (!validDimensions || !validSteps || !validScale || !validRescale) {
            errors.push('Некорректные размеры или параметры NovelAI');
        }
    }
    if (errors.length > 0) throw new Error(`Ошибка настроек: ${errors.join(', ')}`);
}

/**
 * «Случайный формат»: a new aspect ratio for every picture (image size stays from settings). It wins over the ratio
 * in the image tag — the chat model writes one in every tag, usually the same, so «only when the tag has none»
 * never fired. Works for Nano Banana, GPT Image (mapped to its 3 sizes), Naistera, routers and NovelAI (when not custom).
 * Reference generation passes keepAspectRatio.
 */
function usesRandomAspectRatio(settings, options = {}) {
    if (options.keepAspectRatio) return false;
    if (NOVELAI_API_TYPES.includes(settings.apiType)) {
        return settings.novelaiSize !== 'custom' && settings.novelaiAspectRatio === RANDOM_ASPECT_RATIO;
    }
    if (settings.geminiRandomFormat) return true;
    // «Случайный» chosen in the Aspect Ratio / Размер list of the selected API.
    if (settings.apiType === 'naistera') return settings.naisteraAspectRatio === RANDOM_ASPECT_RATIO;
    if (settings.apiType === 'openai') return settings.size === RANDOM_ASPECT_RATIO || settings.aspectRatio === RANDOM_ASPECT_RATIO;
    return settings.aspectRatio === RANDOM_ASPECT_RATIO;
}

function pickRandomAspectRatio(list = null) {
    // Naistera passes its own, shorter list (it refuses 4:5, 5:4, 21:9).
    if (Array.isArray(list) && list.length) return list[Math.floor(Math.random() * list.length)];
    return VALID_ASPECT_RATIOS[Math.floor(Math.random() * VALID_ASPECT_RATIOS.length)];
}

/**
 * Reference pictures are labelled by their first bytes (detectMimeType), and anything that is not JPEG / PNG / WebP /
 * GIF was labelled "image/png". A small picture is not re-encoded, so an AVIF outfit (what Pinterest and many sites
 * serve), a BMP or a GIF went out as a "PNG" that is not one. Gemini takes only PNG, JPEG, WebP (and HEIC): such a
 * reference makes the generation fail after the request was accepted (Naistera: 503 «неизвестная ошибка»).
 */
function isModelSafeImageBase64(base64) {
    return /^(\/9j\/|iVBORw0KGgo|UklGR)/.test(String(base64 || ''));
}

/** Any picture the browser can open → JPEG base64 (white background, longest side ≤ maxSize); null if it is not a picture. */
function reencodeImageAsJpeg(base64, maxSize = 1024) {
    return new Promise(resolve => {
        const img = new Image();
        img.onload = () => {
            const ratio = Math.min(1, maxSize / Math.max(img.width || 1, img.height || 1));
            const width = Math.max(1, Math.round((img.width || 1) * ratio));
            const height = Math.max(1, Math.round((img.height || 1) * ratio));
            const canvas = document.createElement('canvas');
            canvas.width = width;
            canvas.height = height;
            const g = canvas.getContext('2d');
            g.fillStyle = '#ffffff';
            g.fillRect(0, 0, width, height);
            g.drawImage(img, 0, 0, width, height);
            resolve(canvas.toDataURL('image/jpeg', 0.92).split(',')[1] || null);
        };
        img.onerror = () => resolve(null);
        img.src = `data:image/png;base64,${base64}`;
    });
}

/**
 * Every reference picture goes out as JPEG / PNG / WebP with the right label: other formats are converted to JPEG,
 * things that are not pictures at all (an HTML error page, an empty file) are dropped with a warning.
 * JPEG / PNG / WebP pictures are left byte for byte as they are.
 */
async function normalizeReferenceImages(refData) {
    const imageRefs = refData?.imageRefs || [];
    if (!imageRefs.length || imageRefs.every(ref => isModelSafeImageBase64(ref.data))) return refData;
    const kept = [];
    const warnings = [...(refData.warnings || [])];
    for (const ref of imageRefs) {
        if (isModelSafeImageBase64(ref.data)) { kept.push(ref); continue; }
        const label = ref.outfitName ? `${ref.name} («${ref.outfitName}»)` : ref.name;
        const jpeg = ref.data ? await reencodeImageAsJpeg(ref.data) : null;
        if (jpeg) {
            iigLog('INFO', `Reference "${label}": unsupported format (${String(ref.data).slice(0, 12)}…) converted to JPEG`);
            kept.push({ ...ref, data: jpeg, mimeType: 'image/jpeg' });
        } else {
            iigLog('WARN', `Reference "${label}" is not a readable picture, not sent`);
            warnings.push(`Референс ${label} не открывается как картинка и не отправлен. Загрузите его заново.`);
        }
    }
    return { ...refData, imageRefs: kept, warnings };
}

async function generateImageWithRetry(prompt, style, onStatusUpdate, options = {}) {
    validateSettings();
    const settings = getSettings();
    if (usesRandomAspectRatio(settings, options)) {
        // Chosen once per picture: retries keep the same format.
        options = { ...options, aspectRatio: pickRandomAspectRatio(settings.apiType === 'naistera' ? NAISTERA_ASPECT_RATIOS : settings.apiType === 'novelai' || settings.apiType === 'novelai-direct' ? NOVELAI_ASPECT_RATIOS : null) };
        iigLog('INFO', `Random format: ${options.aspectRatio}`);
    }

    // Use pre-collected refData or collect now
    let refData = options.refData;
    if (!refData) {
        onStatusUpdate?.('Сбор референсов...');
        refData = await collectReferenceImages(prompt);
    }
    refData = await normalizeReferenceImages(refData);

    // Show warnings from ref collection
    if (refData.warnings?.length > 0) {
        for (const w of refData.warnings) {
            toastr.warning(w, 'Референсы', { timeOut: 6000 });
        }
    }

    const timeoutMs = (settings.requestTimeout || 120) * 1000;
    const externalSignal = options.signal;

    let lastError;
    for (let attempt = 0; attempt <= settings.maxRetries; attempt++) {
        const timeoutController = new AbortController();
        const timeoutId = setTimeout(() => timeoutController.abort(), timeoutMs);
        const onExternalAbort = () => timeoutController.abort();
        externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

        try {
            if (externalSignal?.aborted) throw new DOMException('Отменено пользователем', 'AbortError');

            onStatusUpdate?.(`Генерация${attempt > 0 ? ` (повтор ${attempt}/${settings.maxRetries})` : ''}...`);
            const genOptions = { ...options, signal: timeoutController.signal };

            const isRouterApi = isRouterEndpoint(settings.endpoint);
            if (settings.apiType === 'mixmedia') {
                return await generateImageMixMedia(prompt, style, refData, genOptions);
            }
            const isPlusVibeImageExt = /plusvibeapi\.ru$/i.test((() => {
                try { return new URL(settings.endpoint).hostname; } catch { return ''; }
            })()) && /gemini-3\.1-flash-lite-image-ext/i.test(String(settings.model || ''));
            if (isPlusVibeImageExt) {
                return await generateImagePlusVibeMedia(prompt, style, refData, genOptions);
            }
            // LiteRouter's image models use the media /images/generations API for every
            // supported image model, independently of the chat/Gemini API selector.
            if (isLiteRouterEndpoint(settings.endpoint) && ['openai', 'openai-chat', 'gemini'].includes(settings.apiType)) {
                return await generateImageLiteRouter(prompt, style, refData, genOptions);
            }
            const useGeminiApi = settings.apiType === 'gemini' && !isRouterApi;
            if (settings.apiType === 'naistera') {
                return await generateImageNaistera(prompt, style, refData, genOptions);
            }
            if (['novelai', 'novelai-direct'].includes(settings.apiType)) {
                return await generateImageNovelAI(prompt, style, refData, genOptions);
            }
            // CloseRouter has image models only on /images/generations and /images/edits, never on chat/completions.
            if (isCloseRouterEndpoint(settings.endpoint) && ['openai', 'openai-chat', 'gemini'].includes(settings.apiType)) {
                return await generateImageCloseRouter(prompt, style, refData, genOptions);
            }
            const isGptImage = isGptImageModel(settings.model);
            const isOfficialOpenAI = /^https?:\/\/api\.openai\.com(?:\/|$)/i.test(String(settings.endpoint || '').trim());
            const useChatApi = settings.apiType === 'openai-chat' ||
                (isRouterApi && (settings.apiType === 'gemini' || (settings.apiType === 'openai' && !isGptImage)));

            if (useGeminiApi) {
                return await generateImageGemini(prompt, style, refData, genOptions);
            }

            if (useChatApi) {
                try {
                    return await generateImageOpenAIChat(prompt, style, refData, genOptions);
                } catch (chatErr) {
                    if (isGptImage && isEndpointFallbackError(chatErr)) {
                        iigLog('WARN', `GPT Image /chat/completions fallback to /images API: ${chatErr.message}`);
                        return await generateImageOpenAI(prompt, style, refData, genOptions);
                    }
                    throw chatErr;
                }
            }

            try {
                return await generateImageOpenAI(prompt, style, refData, genOptions);
            } catch (imagesErr) {
                const allowChatFallback = isGptImage && !isOfficialOpenAI && isEndpointFallbackError(
                    imagesErr,
                    isRouterApi ? [400, 404, 405, 422] : [404, 405],
                );
                if (allowChatFallback) {
                    iigLog('WARN', `GPT Image /images API fallback to /chat/completions: ${imagesErr.message}`);
                    return await generateImageOpenAIChat(prompt, style, refData, genOptions);
                }
                throw imagesErr;
            }
        } catch (error) {
            lastError = error;
            if (error.name === 'AbortError') {
                lastError = externalSignal?.aborted
                    ? new Error('Отменено пользователем')
                    : new Error(`Таймаут: сервер не ответил за ${settings.requestTimeout}с`);
                break;
            }
            const isRetryable = /429|503|502|504|timeout|network/i.test(error.message);
            if (!isRetryable || attempt === settings.maxRetries) break;
            const delay = settings.retryDelay * Math.pow(2, attempt);
            onStatusUpdate?.(`Повтор через ${delay / 1000}с...`);
            await new Promise(resolve => setTimeout(resolve, delay));
        } finally {
            clearTimeout(timeoutId);
            externalSignal?.removeEventListener('abort', onExternalAbort);
        }
    }
    throw lastError;
}

// ============================================================
// TAG PARSING
// ============================================================

async function checkFileExists(path) {
    try { return (await fetch(path, { method: 'HEAD' })).ok; } catch (e) { return false; }
}

// Resolve error.svg next to this script (the extension folder is haruspics-naistera, not sillyimages).
const ERROR_IMAGE_PATH = (() => {
    try { return new URL('./error.svg', import.meta.url).pathname; } catch (_) { return '/scripts/extensions/third-party/haruspics-naistera/error.svg'; }
})();

async function parseImageTags(text, options = {}) {
    const { checkExistence = false, forceAll = false } = options;
    const tags = [];

    // NEW FORMAT: <img data-iig-instruction='...' src='...'>
    const imgTagMarker = 'data-iig-instruction=';
    let searchPos = 0;
    while (true) {
        const markerPos = text.indexOf(imgTagMarker, searchPos);
        if (markerPos === -1) break;
        let imgStart = text.lastIndexOf('<img', markerPos);
        if (imgStart === -1 || markerPos - imgStart > 500) { searchPos = markerPos + 1; continue; }
        const afterMarker = markerPos + imgTagMarker.length;
        let jsonStart = text.indexOf('{', afterMarker);
        if (jsonStart === -1 || jsonStart > afterMarker + 10) { searchPos = markerPos + 1; continue; }

        let braceCount = 0, jsonEnd = -1, inString = false, escapeNext = false;
        for (let i = jsonStart; i < text.length; i++) {
            const c = text[i];
            if (escapeNext) { escapeNext = false; continue; }
            if (c === '\\' && inString) { escapeNext = true; continue; }
            if (c === '"') { inString = !inString; continue; }
            if (!inString) {
                if (c === '{') braceCount++;
                else if (c === '}') { braceCount--; if (braceCount === 0) { jsonEnd = i + 1; break; } }
            }
        }
        if (jsonEnd === -1) { searchPos = markerPos + 1; continue; }
        let imgEnd = text.indexOf('>', jsonEnd);
        if (imgEnd === -1) { searchPos = markerPos + 1; continue; }
        imgEnd++;

        const fullImgTag = text.substring(imgStart, imgEnd);
        const instructionJson = text.substring(jsonStart, jsonEnd);
        const srcMatch = fullImgTag.match(/src\s*=\s*["']?([^"'\s>]+)/i);
        const srcValue = srcMatch ? srcMatch[1] : '';

        let needsGeneration = false;
        const hasMarker = srcValue.includes('[IMG:GEN]') || srcValue.includes('[IMG:');
        const hasErrorImage = srcValue.includes('error.svg');
        const hasPath = srcValue && srcValue.startsWith('/') && !srcValue.startsWith('//') && srcValue.length > 5;

        if (hasErrorImage && !forceAll) { searchPos = imgEnd; continue; }
        if (forceAll) needsGeneration = true;
        else if (hasMarker || !srcValue) needsGeneration = true;
        else if (hasPath && checkExistence) { if (!(await checkFileExists(srcValue))) needsGeneration = true; }
        else if (hasPath) { searchPos = imgEnd; continue; }

        if (!needsGeneration) { searchPos = imgEnd; continue; }

        try {
            let nj = instructionJson
                .replace(/&quot;/gi, '"').replace(/&#0*39;/g, "'").replace(/&#x0*27;/gi, "'")
                .replace(/&apos;/gi, "'").replace(/&amp;/gi, '&')
                .replace(/\u201c/g, '"').replace(/\u201d/g, '"')
                .replace(/\u2018/g, "'").replace(/\u2019/g, "'");
            const data = JSON.parse(nj);
            tags.push({
                fullMatch: fullImgTag, index: imgStart,
                style: decodeNumericEntities(data.style || ''), prompt: decodeNumericEntities(data.prompt || ''),
                aspectRatio: data.aspect_ratio || data.aspectRatio || null,
                imageSize: data.image_size || data.imageSize || null,
                quality: data.quality || null,
                preset: data.preset || null,
                negativePrompt: data.negative_prompt || data.negativePrompt || null,
                isNewFormat: true, existingSrc: srcValue || null
            });
        } catch (e) {
            iigLog('WARN', `Failed to parse instruction JSON: ${e.message}`);
        }
        searchPos = imgEnd;
    }

    // LEGACY FORMAT: [IMG:GEN:{...}]
    const marker = '[IMG:GEN:';
    let searchStart = 0;
    while (true) {
        const markerIndex = text.indexOf(marker, searchStart);
        if (markerIndex === -1) break;
        const jsonStart = markerIndex + marker.length;
        let braceCount = 0, jsonEnd = -1, inString = false, escapeNext = false;
        for (let i = jsonStart; i < text.length; i++) {
            const c = text[i];
            if (escapeNext) { escapeNext = false; continue; }
            if (c === '\\' && inString) { escapeNext = true; continue; }
            if (c === '"') { inString = !inString; continue; }
            if (!inString) {
                if (c === '{') braceCount++;
                else if (c === '}') { braceCount--; if (braceCount === 0) { jsonEnd = i + 1; break; } }
            }
        }
        if (jsonEnd === -1) { searchStart = jsonStart; continue; }
        if (!text.substring(jsonEnd).startsWith(']')) { searchStart = jsonEnd; continue; }
        const tagOnly = text.substring(markerIndex, jsonEnd + 1);
        const jsonStr = text.substring(jsonStart, jsonEnd);
        try {
            let data;
            try {
                data = JSON.parse(jsonStr);
            } catch (_) {
                try {
                    data = JSON.parse(jsonStr.replace(/'/g, '"'));
                } catch (__) {
                    const relaxed = jsonStr
                        .replace(/(\w+)\s*:/g, '"$1":')
                        .replace(/:\s*'([^']*)'/g, ':"$1"');
                    data = JSON.parse(relaxed);
                }
            }
            tags.push({
                fullMatch: tagOnly, index: markerIndex,
                style: decodeNumericEntities(data.style || ''), prompt: decodeNumericEntities(data.prompt || ''),
                aspectRatio: data.aspect_ratio || data.aspectRatio || null,
                imageSize: data.image_size || data.imageSize || null,
                quality: data.quality || null,
                preset: data.preset || null,
                negativePrompt: data.negative_prompt || data.negativePrompt || null,
                isNewFormat: false
            });
        } catch (e) {
            iigLog('WARN', `Failed to parse legacy tag: ${e.message}`);
        }
        searchStart = jsonEnd + 1;
    }

    return tags;
}

// ============================================================
// DOM HELPERS
// ============================================================

function createLoadingPlaceholder(tagId, onCancel) {
    const el = document.createElement('div');
    el.className = 'iig-loading-placeholder';
    el.dataset.tagId = tagId;
    el.style.cssText = 'position: relative; min-height: 80px;';
    el.innerHTML = `<div class="iig-spinner"></div><div class="iig-status">Генерация картинки...</div>`;

    if (onCancel) {
        const x = document.createElement('div');
        x.title = 'Отменить генерацию';
        x.innerHTML = '<i class="fa-solid fa-xmark"></i>';
        x.style.cssText = 'position:absolute;top:4px;right:4px;width:22px;height:22px;display:flex;align-items:center;justify-content:center;cursor:pointer;opacity:0.5;border-radius:50%;background:rgba(0,0,0,0.4);color:#fff;font-size:13px;z-index:1;';
        x.addEventListener('mouseenter', () => { x.style.opacity = '1'; });
        x.addEventListener('mouseleave', () => { x.style.opacity = '0.5'; });
        x.addEventListener('click', (e) => {
            e.stopPropagation();
            onCancel();
            x.style.pointerEvents = 'none';
            x.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
            const statusEl = el.querySelector('.iig-status');
            if (statusEl) statusEl.textContent = 'Отмена...';
        });
        el.appendChild(x);
    }

    return el;
}

function createErrorPlaceholder(tagId, errorMessage, tagInfo) {
    const img = document.createElement('img');
    img.className = 'iig-error-image';
    img.src = ERROR_IMAGE_PATH;
    img.alt = 'Ошибка генерации';
    img.title = `Ошибка: ${errorMessage}`;
    img.dataset.tagId = tagId;
    if (tagInfo.fullMatch) {
        const m = tagInfo.fullMatch.match(/data-iig-instruction\s*=\s*(['"])([\s\S]*?)\1/i);
        if (m) img.setAttribute('data-iig-instruction', m[2]);
    }
    return img;
}

function wrapImageWithRegen(img, messageId, tagIndex) {
    const wrapper = document.createElement('div');
    wrapper.className = 'iig-image-wrapper';
    wrapper.dataset.tagIndex = tagIndex;
    wrapper.style.cssText = 'position:relative;display:inline-block;';

    const regenBtn = document.createElement('button');
    regenBtn.type = 'button';
    regenBtn.className = 'iig-image-regen';
    regenBtn.dataset.messageId = messageId;
    regenBtn.dataset.tagIndex = tagIndex;
    regenBtn.title = 'Перегенерировать эту картинку';
    regenBtn.innerHTML = '<i class="fa-solid fa-arrows-rotate"></i>';
    regenBtn.setAttribute('aria-label', regenBtn.title);
    regenBtn.style.cssText = 'position:absolute;top:4px;right:4px;width:30px;height:30px;display:flex;align-items:center;justify-content:center;cursor:pointer;border-radius:50%;background:rgba(0,0,0,0.65);color:#fff;font-size:13px;z-index:1;';
    wrapper.appendChild(regenBtn);
    wrapper.appendChild(img);
    return wrapper;
}

function buildGeneratedImageTag(tag, imagePath) {
    const instruction = JSON.stringify({
        prompt: tag.prompt, style: tag.style, aspect_ratio: tag.aspectRatio,
        image_size: tag.imageSize, quality: tag.quality, preset: tag.preset,
        negative_prompt: tag.negativePrompt
    }).replace(/[&'<>]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
    return `<img class="iig-generated-image" data-iig-instruction='${instruction}' src="${escapeHtml(imagePath)}">`;
}

async function restoreImageRegenButtons(messageElement, messageId) {
    const message = SillyTavern.getContext().chat[messageId];
    if (!message || message.is_user || processingMessages.has(messageId)) return;
    const text = message.mes;
    const tags = await parseImageTags(text, { forceAll: true });
    if (message.mes !== text || !messageElement.isConnected || processingMessages.has(messageId)) return;
    const images = Array.from(messageElement.querySelectorAll('.mes_text img'));
    const used = new Set();
    const normalizeSrc = value => {
        try { return new URL(value, document.baseURI).href; } catch (_) { return value; }
    };
    tags.forEach((tag, index) => {
        if (!tag.existingSrc || tag.existingSrc.includes('[IMG:')) return;
        const img = images.find(image => !used.has(image) &&
            normalizeSrc(image.getAttribute('src')) === normalizeSrc(tag.existingSrc));
        if (!img) return;
        used.add(img);
        const existing = img.closest('.iig-image-wrapper');
        const button = existing?.querySelector('.iig-image-regen');
        if (button) {
            existing.dataset.tagIndex = index;
            button.dataset.messageId = messageId;
            button.dataset.tagIndex = index;
            return;
        }
        const marker = document.createElement('span');
        (existing || img).replaceWith(marker);
        marker.replaceWith(wrapImageWithRegen(img, messageId, index));
    });
}

function observeImageRegenButtons() {
    const chat = document.getElementById('chat');
    if (!chat || chat.dataset.iigRegenObserver) return;
    chat.dataset.iigRegenObserver = 'true';
    const pending = new Set();
    let timer;
    const observer = new MutationObserver(records => {
        for (const record of records) {
            const element = record.target.nodeType === 1 ? record.target : record.target.parentElement;
            const message = element?.closest('.mes');
            if (message) pending.add(message);
            for (const node of record.addedNodes || []) {
                if (node.nodeType !== 1) continue;
                if (node.matches('.mes')) pending.add(node);
                node.querySelectorAll('.mes').forEach(mes => pending.add(mes));
            }
        }
        clearTimeout(timer);
        timer = setTimeout(() => {
            for (const message of pending) {
                  const messageId = Number(message.getAttribute('mesid'));
                  if (Number.isInteger(messageId) && typeof ensurePromptPanelForMessage === 'function') ensurePromptPanelForMessage(message, messageId);
                restoreImageRegenButtons(message, Number(message.getAttribute('mesid')))
                    .catch(error => iigLog('WARN', 'Cannot restore image buttons:', error.message));
            }
            pending.clear();
        }, 50);
    });
    observer.observe(chat, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
    // Capture clicks before links/lightboxes and survive cloned/re-rendered buttons.
    chat.addEventListener('click', event => {
        const button = event.target.closest?.('.iig-image-regen');
        if (!button) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        const messageId = Number(button.closest('.mes')?.getAttribute('mesid'));
        regenerateSingleImage(messageId, Number(button.dataset.tagIndex))
            .catch(error => { iigLog('ERROR', error.message); toastr.error(error.message); });
    }, true);
}

// ============================================================
// MESSAGE PROCESSING
// ============================================================

async function processMessageTags(messageId) {
    const context = SillyTavern.getContext();
    const settings = getSettings();
    if (!settings.enabled) return;
    if (processingMessages.has(messageId)) return;

    const message = context.chat[messageId];
    if (!message || message.is_user) return;

    const tags = await parseImageTags(message.mes, { checkExistence: true });
    if (tags.length === 0) return;

    processingMessages.add(messageId);
    toastr.info(`Найдено тегов: ${tags.length}. Генерация...`, 'Генерация картинок', { timeOut: 3000 });

    const messageElement = document.querySelector(`#chat .mes[mesid="${messageId}"]`);
    if (!messageElement) { processingMessages.delete(messageId); return; }
    const mesTextEl = messageElement.querySelector('.mes_text');
    if (!mesTextEl) { processingMessages.delete(messageId); return; }

    const abortController = new AbortController();
    activeAbortControllers.set(messageId, abortController);

    // Collect references ONCE using all prompts
    const allPrompts = tags.map(t => t.prompt).join(' ');
    let sharedRefData;
    try {
        sharedRefData = await collectReferenceImages(allPrompts);
    } catch (e) {
        sharedRefData = { imageRefs: [], textOnlyClothing: [], warnings: [] };
        iigLog('WARN', 'Failed to collect references:', e.message);
    }

    // Prepare legacy tag placeholders via TreeWalker (DOM-safe)
    for (let i = 0; i < tags.length; i++) {
        const tag = tags[i];
        if (!tag.isNewFormat) {
            const walker = document.createTreeWalker(mesTextEl, NodeFilter.SHOW_TEXT, null);
            let textNode;
            while ((textNode = walker.nextNode())) {
                const pos = textNode.textContent.indexOf(tag.fullMatch);
                if (pos !== -1) {
                    const beforeText = textNode.textContent.substring(0, pos);
                    const afterText = textNode.textContent.substring(pos + tag.fullMatch.length);
                    const placeholder = document.createElement('span');
                    placeholder.dataset.iigPlaceholder = `iig-${messageId}-${i}`;
                    const parent = textNode.parentNode;
                    if (beforeText) parent.insertBefore(document.createTextNode(beforeText), textNode);
                    parent.insertBefore(placeholder, textNode);
                    if (afterText) parent.insertBefore(document.createTextNode(afterText), textNode);
                    parent.removeChild(textNode);
                    tag._placeholderEl = placeholder;
                    break;
                }
            }
        }
    }

    // Sequential generation
    for (let index = 0; index < tags.length; index++) {
        if (abortController.signal.aborted) break;

        const tag = tags[index];
        const tagId = `iig-${messageId}-${index}`;

        const tagStyle = buildEffectiveStyle(tag.style);

        const loadingPlaceholder = createLoadingPlaceholder(tagId, () => abortController.abort());

        let targetElement = null;

        if (tag.isNewFormat) {
            const allImgs = mesTextEl.querySelectorAll('img[data-iig-instruction]');
            const searchPrompt = tag.prompt.substring(0, 30);

            for (const img of allImgs) {
                const instr = img.getAttribute('data-iig-instruction');
                if (!instr) continue;
                const decoded = instr.replace(/&quot;/gi, '"').replace(/&#0*39;/g, "'")
                    .replace(/&#x0*27;/gi, "'").replace(/&apos;/gi, "'").replace(/&amp;/gi, '&');
                if (decoded.includes(searchPrompt)) { targetElement = img; break; }
                try {
                    const d = JSON.parse(decoded.replace(/'/g, '"'));
                    if (d.prompt?.substring(0, 30) === tag.prompt.substring(0, 30)) { targetElement = img; break; }
                } catch (_) {}
                if (instr.includes(searchPrompt)) { targetElement = img; break; }
            }

            if (!targetElement) {
                for (const img of allImgs) {
                    const src = img.getAttribute('src') || '';
                    if (src.includes('[IMG:GEN]') || src.includes('[IMG:ERROR]') || src === '' || src === '#') {
                        targetElement = img; break;
                    }
                }
            }

            if (!targetElement) {
                for (const img of mesTextEl.querySelectorAll('img')) {
                    const src = img.getAttribute('src') || '';
                    if (src.includes('[IMG:GEN]') || src.includes('[IMG:ERROR]')) {
                        targetElement = img; break;
                    }
                }
            }
        } else {
            targetElement = tag._placeholderEl || null;
        }

        if (targetElement) targetElement.replaceWith(loadingPlaceholder);
        else mesTextEl.appendChild(loadingPlaceholder);

        const statusEl = loadingPlaceholder.querySelector('.iig-status');

        try {
            const dataUrl = await generateImageWithRetry(
                tag.prompt, tagStyle,
                (s) => { if (statusEl) statusEl.textContent = s; },
                {
                    aspectRatio: tag.aspectRatio, imageSize: tag.imageSize, quality: tag.quality,
                    preset: tag.preset, negativePrompt: tag.negativePrompt,
                    refData: sharedRefData,
                    signal: abortController.signal
                }
            );

            if (statusEl) statusEl.textContent = 'Сохранение...';
            const imagePath = await saveImageToFile(dataUrl);

            const img = document.createElement('img');
            img.className = 'iig-generated-image';
            img.src = imagePath;
            img.alt = tag.prompt;
            img.title = `Style: ${tagStyle}\nPrompt: ${tag.prompt}`;

            if (tag.isNewFormat) {
                const instrMatch = tag.fullMatch.match(/data-iig-instruction\s*=\s*(['"])([\s\S]*?)\1/i);
                if (instrMatch) img.setAttribute('data-iig-instruction', instrMatch[2]);
            }

            const wrapped = wrapImageWithRegen(img, messageId, index);
            loadingPlaceholder.replaceWith(wrapped);

            message.mes = message.mes.replace(tag.fullMatch, buildGeneratedImageTag(tag, imagePath));

            toastr.success(`Картинка ${index + 1}/${tags.length} готова`, 'Генерация картинок', { timeOut: 2000 });
        } catch (error) {
            iigLog('ERROR', `Failed to generate image for tag ${index}:`, error.message);

            const errorPlaceholder = createErrorPlaceholder(tagId, error.message, tag);
            loadingPlaceholder.replaceWith(errorPlaceholder);

            message.mes = message.mes.replace(tag.fullMatch, buildGeneratedImageTag(tag, ERROR_IMAGE_PATH));

            if (abortController.signal.aborted) {
                toastr.warning('Генерация отменена', 'Генерация картинок');
                break;
            }
            toastr.error(`Ошибка генерации: ${error.message}`, 'Генерация картинок');
        }
    }

    processingMessages.delete(messageId);
    activeAbortControllers.delete(messageId);
    await context.saveChat();

    // Do not rebuild .mes_text here. ExtBlocks may expose its generated
    // content through extra.display_text and Horae mounts panels beside it.
    // ST owns message formatting; our MutationObserver restores only image
    // controls after another extension rerenders the message.
    await restoreImageRegenButtons(messageElement, messageId);
}

// ============================================================
// SINGLE IMAGE REGENERATION
// ============================================================

async function regenerateSingleImage(messageId, tagIndex) {
    if (processingMessages.has(messageId)) {
        toastr.info('В этом сообщении уже идёт генерация. Дождитесь завершения или отмените её.');
        return;
    }
    const context = SillyTavern.getContext();
    const message = context.chat[messageId];
    if (!message) { toastr.error('Сообщение не найдено'); return; }

    const tags = await parseImageTags(message.mes, { forceAll: true });
    if (processingMessages.has(messageId)) return;
    if (!tags[tagIndex]) { toastr.error('Тег не найден'); return; }
    const tag = tags[tagIndex];

    const settings = getSettings();
    const tagStyle = buildEffectiveStyle(tag.style);

    const messageElement = document.querySelector(`#chat .mes[mesid="${messageId}"]`);
    if (!messageElement) return;
    const mesTextEl = messageElement.querySelector('.mes_text');
    if (!mesTextEl) return;

    const allWrappers = Array.from(mesTextEl.querySelectorAll('.iig-image-wrapper'));
    const allImgs = Array.from(mesTextEl.querySelectorAll('img.iig-generated-image, img.iig-error-image, img[data-iig-instruction]'));
    const targetEl = allWrappers.find(el => Number(el.dataset.tagIndex) === tagIndex) || allImgs[tagIndex];
    if (!targetEl) { toastr.error('Картинка не найдена в DOM'); return; }
    processingMessages.add(messageId);

    const abortController = new AbortController();
    activeAbortControllers.set(messageId, abortController);
    const lp = createLoadingPlaceholder(`iig-single-${messageId}-${tagIndex}`, () => abortController.abort());
    targetEl.replaceWith(lp);
    const statusEl = lp.querySelector('.iig-status');

    let refData;
    try { refData = await collectReferenceImages(tag.prompt); } catch (_) {
        refData = { imageRefs: [], textOnlyClothing: [], warnings: [] };
    }

    try {
        const dataUrl = await generateImageWithRetry(
            tag.prompt, tagStyle,
            (s) => { if (statusEl) statusEl.textContent = s; },
                { aspectRatio: tag.aspectRatio, imageSize: tag.imageSize, quality: tag.quality, preset: tag.preset, negativePrompt: tag.negativePrompt, refData, signal: abortController.signal }
        );
        if (statusEl) statusEl.textContent = 'Сохранение...';
        const imagePath = await saveImageToFile(dataUrl);

        const img = document.createElement('img');
        img.className = 'iig-generated-image';
        img.src = imagePath;
        img.alt = tag.prompt;
        const instrMatch = tag.fullMatch.match(/data-iig-instruction\s*=\s*(['"])([\s\S]*?)\1/i);
        if (instrMatch) img.setAttribute('data-iig-instruction', instrMatch[2]);

        const wrapped = wrapImageWithRegen(img, messageId, tagIndex);
        lp.replaceWith(wrapped);

        message.mes = message.mes.replace(tag.fullMatch, buildGeneratedImageTag(tag, imagePath));
        await context.saveChat();
        toastr.success('Картинка перегенерирована', 'Генерация картинок', { timeOut: 2000 });
    } catch (error) {
        iigLog('ERROR', `Single regen failed: ${error.message}`);
        lp.replaceWith(targetEl);
        if (abortController.signal.aborted) toastr.warning('Генерация отменена');
        else toastr.error(`Ошибка: ${error.message}`);
    } finally {
        processingMessages.delete(messageId);
        activeAbortControllers.delete(messageId);
        await restoreImageRegenButtons(messageElement, messageId);
    }
}

// ============================================================
// MESSAGE REGENERATION (ALL IMAGES)
// ============================================================

async function regenerateMessageImages(messageId) {
    const context = SillyTavern.getContext();
    const message = context.chat[messageId];
    if (!message) { toastr.error('Сообщение не найдено'); return; }

    const tags = await parseImageTags(message.mes, { forceAll: true });
    if (tags.length === 0) { toastr.warning('Нет тегов для перегенерации'); return; }

    const settings = getSettings();

    processingMessages.add(messageId);
    const messageElement = document.querySelector(`#chat .mes[mesid="${messageId}"]`);
    if (!messageElement) { processingMessages.delete(messageId); return; }
    const mesTextEl = messageElement.querySelector('.mes_text');
    if (!mesTextEl) { processingMessages.delete(messageId); return; }

    const abortController = new AbortController();
    activeAbortControllers.set(messageId, abortController);

    // Shared references
    const allPrompts = tags.map(t => t.prompt).join(' ');
    let sharedRefData;
    try { sharedRefData = await collectReferenceImages(allPrompts); } catch (e) {
        sharedRefData = { imageRefs: [], textOnlyClothing: [], warnings: [] };
    }

    const allWrappers = Array.from(mesTextEl.querySelectorAll('.iig-image-wrapper'));
    const allBareImgs = Array.from(mesTextEl.querySelectorAll('img[data-iig-instruction], img.iig-generated-image, img.iig-error-image'));
    const targetPool = allWrappers.length >= tags.length ? allWrappers :
        allWrappers.length > 0 ? allWrappers : allBareImgs;

    for (let index = 0; index < tags.length; index++) {
        if (abortController.signal.aborted) break;

        const tag = tags[index];
        const tagStyle = buildEffectiveStyle(tag.style);

        const targetEl = targetPool[index] || null;
        if (!targetEl) { iigLog('WARN', `No matching element for tag ${index}`); continue; }

        const innerImg = targetEl.querySelector?.('img[data-iig-instruction]') || targetEl;
        let lp = null;

        try {
            const instruction = innerImg.getAttribute?.('data-iig-instruction');
            lp = createLoadingPlaceholder(`iig-regen-${messageId}-${index}`, () => abortController.abort());
            targetEl.replaceWith(lp);
            const statusEl = lp.querySelector('.iig-status');

            const dataUrl = await generateImageWithRetry(
                tag.prompt, tagStyle,
                (s) => { if (statusEl) statusEl.textContent = s; },
                {
                    aspectRatio: tag.aspectRatio,
                    imageSize: tag.imageSize,
                    quality: tag.quality,
                    preset: tag.preset,
                    negativePrompt: tag.negativePrompt,
                    refData: sharedRefData,
                    signal: abortController.signal
                }
            );

            if (statusEl) statusEl.textContent = 'Сохранение...';
            const imagePath = await saveImageToFile(dataUrl);

            const img = document.createElement('img');
            img.className = 'iig-generated-image';
            img.src = imagePath;
            img.alt = tag.prompt;
            if (instruction) img.setAttribute('data-iig-instruction', instruction);

            const wrapped = wrapImageWithRegen(img, messageId, index);
            lp.replaceWith(wrapped);

            message.mes = message.mes.replace(tag.fullMatch, tag.fullMatch.replace(/src\s*=\s*(['"])[^'"]*\1/i, `src="${imagePath}"`));
            toastr.success(`Картинка ${index + 1}/${tags.length} готова`, 'Генерация картинок', { timeOut: 2000 });
        } catch (error) {
            iigLog('ERROR', `Regen failed for tag ${index}: ${error.message}`);
            // Put the previous picture back; otherwise the «Генерация… / Отмена» placeholder stayed forever.
            if (lp?.isConnected) lp.replaceWith(targetEl);
            if (abortController.signal.aborted) { toastr.warning('Перегенерация отменена'); break; }
            toastr.error(`Ошибка: ${error.message}`);
        }
    }

    processingMessages.delete(messageId);
    activeAbortControllers.delete(messageId);
    await context.saveChat();
}

// ============================================================
// REGEN BUTTONS ON MESSAGES
// ============================================================

function addRegenerateButton(messageElement, messageId) {
    if (messageElement.querySelector('.iig-regenerate-btn')) return;
    const extra = messageElement.querySelector('.extraMesButtons');
    if (!extra) return;
    const btn = document.createElement('div');
    btn.className = 'mes_button iig-regenerate-btn fa-solid fa-images interactable';
    btn.title = 'Перегенерировать картинки';
    btn.tabIndex = 0;
    btn.addEventListener('click', async (e) => { e.stopPropagation(); await regenerateMessageImages(messageId); });
    extra.appendChild(btn);
}

function addButtonsToExistingMessages() {
    const context = SillyTavern.getContext();
    if (!context.chat?.length) return;
    for (const el of document.querySelectorAll('#chat .mes')) {
        const mesId = el.getAttribute('mesid');
        if (mesId === null) continue;
        const mid = parseInt(mesId, 10);
        const msg = context.chat[mid];
        if (msg && !msg.is_user) {
            addRegenerateButton(el, mid);
            restoreImageRegenButtons(el, mid);
        }
    }
}

/**
 * The «Промпт картинки» block (a separate model writes the image prompt after the reply) works with every image API:
 * NovelAI gets comma-separated tags, Nano Banana / GPT Image and the other models get a plain-text description
 * (see imagePromptTargetHint). The image tag the chat model writes inside its reply keeps working alongside.
 */
function usesPromptPanel(settings = getSettings()) {
    return Boolean(settings);
}

let lastPromptPanelMode = null;

/** After switching the API / model / preset: add the blocks for NovelAI, take them away for the others. */
function refreshPromptPanelsForMode() {
    const on = usesPromptPanel();
    lastPromptPanelMode = on;
    if (on) {
        addPromptPanelsToExistingMessages();
        return;
    }
    for (const entry of promptPanels.values()) entry.panel.remove();
    promptPanels.clear();
    pendingAutoPrompts.clear();
    document.querySelectorAll('#chat .iig-prompt-panel').forEach(panel => panel.remove());
}

function checkPromptPanelMode() {
    const on = usesPromptPanel();
    if (lastPromptPanelMode === null) { lastPromptPanelMode = on; return; }
    if (on !== lastPromptPanelMode) setTimeout(refreshPromptPanelsForMode, 0);
}

/** Is this reply being written right now (streaming)? The block waits for the end instead of riding along. */
function isMessageStreaming(messageId) {
    const processor = SillyTavern.getContext().streamingProcessor;
    if (!processor || processor.isFinished || processor.isStopped) return false;
    const streamingId = Number(processor.messageId);
    return !Number.isInteger(streamingId) || streamingId === Number(messageId);
}

function ensurePromptPanelForMessage(messageElement, messageId, { rerender = false } = {}) {
    if (!messageElement || messageId == null) return null;
    const context = SillyTavern.getContext();
    const message = context.chat?.[messageId];
    if (!message || message.is_user) return null;
    const known = promptPanels.get(messageId);
    if (!usesPromptPanel()) {
        known?.panel.remove();
        promptPanels.delete(messageId);
        messageElement.querySelectorAll('.iig-prompt-panel').forEach(panel => panel.remove());
        return null;
    }
    // While the reply streams, the block is not shown: its spot is chosen once the whole text is there
    // (otherwise it lands after the first paragraphs, i.e. at the top, and stays there).
    if (isMessageStreaming(messageId)) {
        if (known) {
            known.panel.remove();
            known.anchor = null;
        }
        messageElement.querySelectorAll('.iig-prompt-panel').forEach(panel => panel.remove());
        return null;
    }
    let panel = known?.mesEl === messageElement ? known.panel : messageElement.querySelector('.iig-prompt-panel');
    const isNew = !panel;
    if (!panel) {
        panel = document.createElement('div');
        panel.className = 'iig-prompt-panel';
    }
    const entry = known?.mesEl === messageElement ? known : { panel, mesEl: messageElement, anchor: null };
    entry.panel = panel;
    promptPanels.set(messageId, entry);
    placePromptPanel(messageElement, panel, entry);
    if (isNew || (rerender && !activePromptAbortControllers.has(messageId))) renderPromptPanel(panel, messageId);
    return panel;
}

/**
 * Puts the block in the middle of the reply (after the middle paragraph) or after the text.
 * ExtBlocks mode always uses the end: there the reply HTML is rebuilt into artifacts.
 */
function placePromptPanel(messageElement, panel, entry = null) {
    const text = messageElement.querySelector('.mes_text');
    const settings = getSettings();
    const middle = settings.promptPanelPosition !== 'end' && normalizeImageDisplayMode(settings.imageDisplayMode) !== 'extblocks';
    if (!text || !middle) {
        const host = text?.parentElement || messageElement;
        if (panel.parentElement !== host || (text && panel.previousElementSibling !== text && host.lastElementChild !== panel)) host.appendChild(panel);
        return;
    }
    const { container, blocks } = promptPanelBlocks(text, panel);
    const lengths = blocks.map(block => block.textContent.replace(/\s+/g, ' ').trim().length);
    const total = lengths.reduce((sum, length) => sum + length, 0);
    if (lengths.filter(Boolean).length < 2) {
        if (panel.parentElement !== text || text.lastElementChild !== panel) text.appendChild(panel);
        return;
    }
    // The spot is chosen once — after the paragraph where the middle of the text is — and kept as a text
    // position, so re-renders and swipes put the block back to the same place instead of moving it around.
    if (entry && entry.anchor == null) entry.anchor = Math.round(total / 2);
    const target = Math.min(entry?.anchor ?? Math.round(total / 2), total);
    let index = 0;
    for (let sum = 0; index < blocks.length; index++) {
        sum += lengths[index];
        if (lengths[index] && sum >= target) break;
    }
    // Never after the last paragraph (that is «в конце») and never after an empty block (a line, a picture).
    const lastText = lengths.map(Boolean).lastIndexOf(true);
    index = Math.min(index, lastText - 1);
    while (index > 0 && !lengths[index]) index--;
    const anchor = blocks[Math.max(0, index)];
    if (panel.previousElementSibling !== anchor || panel.parentElement !== container) anchor.after(panel);
}

/**
 * Paragraph-level blocks of the reply. When the whole text sits inside one plain wrapper
 * (a <div> with the paragraphs inside), the block goes between those paragraphs, not after the wrapper.
 */
function promptPanelBlocks(text, panel) {
    let container = text;
    for (let depth = 0; depth < 3; depth++) {
        const blocks = [...container.children].filter(child => child !== panel && !child.classList.contains('iig-prompt-panel') && !/^(BR|SCRIPT|STYLE)$/.test(child.tagName));
        const withText = blocks.filter(block => block.textContent.trim());
        const only = withText.length === 1 ? withText[0] : null;
        const paragraphs = only ? [...only.children].filter(child => /^(P|BLOCKQUOTE|UL|OL|H[1-6])$/.test(child.tagName)).length : 0;
        if (only && /^(DIV|SECTION|ARTICLE|BLOCKQUOTE)$/.test(only.tagName) && paragraphs >= 2) {
            container = only;
            continue;
        }
        return { container, blocks };
    }
    return { container, blocks: [...container.children].filter(child => child !== panel && !child.classList.contains('iig-prompt-panel')) };
}

/** SillyTavern rebuilds the reply HTML on edits, swipes and streaming — put lost panels back. */
function observePromptPanels() {
    const chat = document.getElementById('chat');
    if (!chat || promptPanelObserver) return;
    let scheduled = false;
    promptPanelObserver = new MutationObserver(() => {
        if (scheduled) return;
        scheduled = true;
        requestAnimationFrame(() => {
            scheduled = false;
            for (const [messageId, entry] of promptPanels) {
                if (!entry.mesEl.isConnected) { promptPanels.delete(messageId); continue; }
                if (!entry.mesEl.contains(entry.panel) && !isMessageStreaming(messageId)) placePromptPanel(entry.mesEl, entry.panel, entry);
            }
        });
    });
    promptPanelObserver.observe(chat, { childList: true, subtree: true });
}

function replaceAllPromptPanels() {
    for (const entry of promptPanels.values()) {
        entry.anchor = null;
        if (entry.mesEl.isConnected) placePromptPanel(entry.mesEl, entry.panel, entry);
    }
}

/** «Внешность» under the prompt: the same profile appearance fields as in Персонажи → Профили. */
function promptAppearanceHtml(settings = getSettings()) {
    const context = SillyTavern.getContext();
    const character = context.characters?.[context.characterId];
    const rows = [];
    if (character) {
        const profile = getCharacterProfile('char', getCurrentLibraryEntity('char', settings).key, settings, true);
        rows.push({ kind: 'char', name: character.name, value: getProfileAppearanceText(profile, imageApiDescFormat(settings)) });
    }
    const userProfile = getCharacterProfile('user', getCurrentLibraryEntity('user', settings).key, settings, true);
    rows.push({ kind: 'user', name: getExtensionPersona(settings).name || 'Персона', value: getProfileAppearanceText(userProfile, imageApiDescFormat(settings)) });
    const formatLabel = imageApiDescFormat(settings) === 'novelai' ? 'теги NovelAI' : 'текст';
    return `<details class="iig-prompt-appearance" ${settings.promptAppearanceOpen ? 'open' : ''}>
            <summary title="Точная внешность: модель промпта не придумывает её заново, расширение само добавляет её в картинку"><i class="fa-solid fa-user-pen" aria-hidden="true"></i> Внешность</summary>
            ${rows.map(row => `<label class="iig-prompt-appearance-row"><span>${row.kind === 'user' ? 'Персона' : 'Бот'}: ${escapeHtml(row.name)} <small>· ${formatLabel}</small></span>
                <textarea class="text_pole iig-prompt-appearance-input" data-kind="${row.kind}" rows="2" placeholder="Пусто — заполните здесь или кнопкой «Описать по аватарке» в Персонажи → Профили">${escapeHtml(row.value)}</textarea></label>`).join('')}
        </details>`;
}

/** The «Внешность» fields under prompts show the appearance that goes into the picture. */
function syncPromptAppearanceInputs(kind, profile) {
    const value = getProfileAppearanceText(profile, imageApiDescFormat());
    document.querySelectorAll(`.iig-prompt-appearance-input[data-kind="${kind}"]`).forEach(input => { input.value = value; });
}

function bindPromptAppearance(panel) {
    panel.querySelector('.iig-prompt-appearance')?.addEventListener('toggle', event => {
        const settings = getSettings();
        if (settings.promptAppearanceOpen === event.currentTarget.open) return;
        settings.promptAppearanceOpen = event.currentTarget.open;
        saveSettings();
    });
    panel.querySelectorAll('.iig-prompt-appearance-input').forEach(input => {
        input.addEventListener('input', () => {
            const settings = getSettings();
            const kind = input.dataset.kind === 'user' ? 'user' : 'char';
            const profile = getCharacterProfile(kind, getCurrentLibraryEntity(kind, settings).key, settings, true);
            if (!profile) return;
            const format = imageApiDescFormat(settings);
            setProfileAppearance(profile, format, input.value);
            saveSettings();
            // Other open panels and the settings card (when it shows the same format) show the same text.
            document.querySelectorAll(`.iig-prompt-appearance-input[data-kind="${kind}"]`).forEach(other => { if (other !== input) other.value = input.value; });
            const settingsField = document.querySelector(`.iig-profile-card[data-profile-kind="${kind}"] .iig-profile-appearance`);
            if (settingsField && getProfileDescFormat(settings) === format) settingsField.value = input.value;
        });
    });
}

function isSafeImageSrc(src) {
    const url = String(src || '').trim();
    if (!url || /[\x00-\x1f\x7f]/.test(url) || url.startsWith('//')) return false;
    if (/^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(url)) return true;
    if (/^blob:/i.test(url)) return true;
    const pathOnly = url.split(/[?#]/)[0];
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url)) return false;
    if (/(?:^|[/\\])\.\.(?:[/\\]|$)/.test(pathOnly)) return false;
    return true;
}

/** Saves a generated picture (same-origin path or data URL) under its own file name. */
function downloadGeneratedImage(src) {
    const url = String(src || '').trim();
    if (!isSafeImageSrc(url)) return;
    const name = decodeURIComponent(url.split('?')[0].split('/').pop() || '') || `image_${Date.now()}.png`;
    const link = document.createElement('a');
    link.href = url;
    link.download = /^data:/.test(url) ? `image_${Date.now()}.png` : name;
    document.body.appendChild(link);
    link.click();
    link.remove();
}

/** Full-screen preview of a generated picture with a download button. Esc, ✕ or a click beside the picture closes it. */
function openImageViewer(src, caption = '') {
    if (!isSafeImageSrc(src)) return;
    document.getElementById('iig-image-viewer')?.remove();
    const previousFocus = document.activeElement;
    const viewer = document.createElement('div');
    viewer.id = 'iig-image-viewer';
    viewer.setAttribute('role', 'dialog');
    viewer.setAttribute('aria-modal', 'true');
    viewer.setAttribute('aria-label', 'Просмотр картинки');
    const canOpenInStudio = Boolean(studioController && providerSupportsImageRefs(getSettings()));
    viewer.innerHTML = `
        <div class="iig-viewer-bar">
            ${canOpenInStudio ? '<button type="button" class="iig-viewer-btn iig-viewer-studio" title="Открыть в Студии для правки"><i class="fa-solid fa-palette" aria-hidden="true"></i><span>Открыть в Студии</span></button>' : ''}
            <button type="button" class="iig-viewer-btn iig-viewer-download"><i class="fa-solid fa-download" aria-hidden="true"></i><span>Скачать</span></button>
            <button type="button" class="iig-viewer-btn iig-viewer-close" aria-label="Закрыть"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </div>
        <img class="iig-viewer-image" src="${escapeHtml(src)}" alt="${escapeHtml(caption || 'Картинка')}">`;
    const close = () => {
        document.removeEventListener('keydown', onKey, true);
        viewer.remove();
        previousFocus?.focus?.();
    };
    const onKey = event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
    };
    viewer.addEventListener('click', event => {
        if (event.target === viewer) close();
    });
    viewer.querySelector('.iig-viewer-close').addEventListener('click', close);
    viewer.querySelector('.iig-viewer-download').addEventListener('click', () => downloadGeneratedImage(src));
    viewer.querySelector('.iig-viewer-studio')?.addEventListener('click', () => {
        close();
        studioController?.openWithImageForEdit?.(src, { idea: caption || '' });
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(viewer);
    viewer.querySelector('.iig-viewer-close').focus();
}

/** Short fingerprint of the reply text: «Авто» does not write a prompt again for a reply that already has one. */
function promptSourceHash(text) {
    let hash = 0;
    for (const char of String(text || '')) hash = (hash * 31 + char.codePointAt(0)) | 0;
    return String(hash);
}

function getPromptPanel(messageId) {
    const known = promptPanels.get(messageId)?.panel;
    if (known?.isConnected) return known;
    return document.querySelector(`#chat .mes[mesid="${messageId}"] .iig-prompt-panel`);
}

/** One line of the prompt for the collapsed card: its start, or — while it is being written — its newest words. */
function promptPreviewText(text, fromEnd = false) {
    const value = String(text || '').replace(/\s+/g, ' ').trim();
    if (value.length <= 220) return value;
    return fromEnd ? `…${value.slice(-220)}` : value.slice(0, 220);
}

/** Status chip, one-line preview, Stop button and the running stripe — without rebuilding the panel. */
function updatePromptPanelChrome(panel, messageId, { status = '', error = false } = {}) {
    if (!panel) return;
    const message = SillyTavern.getContext().chat?.[messageId];
    const prompt = String(message?.extra?.iig_prompt_block?.prompt || '');
    const writing = activePromptAbortControllers.has(messageId);
    const drawing = activeAbortControllers.has(messageId);
    panel.classList.toggle('is-busy', writing || drawing);
    panel.classList.toggle('has-error', Boolean(error));
    const [chipText, chipState] = writing ? ['пишу промпт', 'busy'] : drawing ? ['рисую', 'busy'] : error ? ['ошибка', 'error'] : prompt ? ['готов', 'ready'] : ['пусто', 'empty'];
    panel.querySelectorAll('.iig-prompt-chip').forEach(chip => {
        chip.textContent = chipText;
        chip.dataset.state = chipState;
        chip.title = error ? status : '';
    });
    const preview = panel.querySelector('.iig-pp-preview');
    if (preview && !writing) {
        preview.textContent = error ? status : (promptPreviewText(prompt) || 'Промпта ещё нет — нажмите «Промпт» или напишите свой');
        preview.classList.toggle('is-placeholder', !prompt && !error);
    }
    const statusLine = panel.querySelector('.iig-prompt-status');
    if (statusLine && status) statusLine.textContent = status;
    const badge = panel.querySelector('.iig-pp-busy-badge');
    if (badge) badge.textContent = writing ? 'Пишу промпт…' : drawing ? 'Рисую…' : '';
    panel.querySelectorAll('.iig-prompt-cancel').forEach(cancel => { cancel.hidden = !(writing || drawing); });
    panel.querySelectorAll('.iig-prompt-generate').forEach(generate => { generate.hidden = writing; });
    panel.querySelectorAll('.iig-image-from-prompt').forEach(button => button.classList.toggle('disabled', drawing));
}

function setPromptPanelExpanded(panel, messageId, expanded) {
    if (expanded) expandedPromptPanels.add(messageId); else expandedPromptPanels.delete(messageId);
    panel.classList.toggle('is-expanded', expanded);
    panel.querySelector('.iig-prompt-panel-body')?.classList.toggle('iig-collapsed-hidden', !expanded);
    panel.querySelectorAll('.iig-prompt-panel-toggle').forEach(button => {
        button.setAttribute('aria-expanded', String(expanded));
        button.title = expanded ? 'Свернуть' : (button.classList.contains('iig-pp-details') ? 'Подробнее: промпт и настройки' : 'Развернуть');
    });
    const details = panel.querySelector('.iig-pp-details span');
    if (details) details.textContent = expanded ? 'Свернуть' : 'Подробнее';
}

function updatePromptSlot2Chrome(panel, messageId, { status = '', error = false } = {}) {
    if (!panel) return;
    const message = SillyTavern.getContext().chat?.[messageId];
    const state = message?.extra?.iig_prompt_block_2 || {};
    const prompt = String(state.prompt || '');
    const key = getPromptSlotControllerKey(messageId, 2);
    const writing = activePromptAbortControllers.has(key);
    const drawing = activeAbortControllers.has(key);
    panel.classList.toggle('is-busy-2', writing || drawing);
    const slot = panel.querySelector('.iig-prompt-slot-2');
    if (slot) {
        slot.classList.toggle('is-busy', writing || drawing);
        slot.classList.toggle('has-error', Boolean(error));
    }
    const [chipText, chipState] = writing ? ['пишу промпт', 'busy'] : drawing ? ['рисую', 'busy'] : error ? ['ошибка', 'error'] : prompt ? ['готов', 'ready'] : ['пусто', 'empty'];
    panel.querySelectorAll('.iig-prompt-chip-2').forEach(chip => {
        chip.textContent = chipText;
        chip.dataset.state = chipState;
        chip.title = error ? status : '';
    });
    const statusLine = panel.querySelector('.iig-prompt-status-2');
    if (statusLine && status) statusLine.textContent = status;
    const badge = panel.querySelector('.iig-pp-busy-badge-2');
    if (badge) badge.textContent = writing ? 'Пишу промпт…' : drawing ? 'Рисую…' : '';
    panel.querySelectorAll('.iig-prompt-cancel-2').forEach(cancel => { cancel.hidden = !(writing || drawing); });
    panel.querySelectorAll('.iig-prompt-generate-2').forEach(generate => { generate.hidden = writing; });
    panel.querySelectorAll('.iig-image-from-prompt-2').forEach(button => button.classList.toggle('disabled', drawing));
    const ratioBadge = panel.querySelector('.iig-pp-ratio-badge-2');
    if (ratioBadge && state.aspectRatio) {
        ratioBadge.textContent = state.aspectRatio;
        ratioBadge.hidden = false;
    }
}

/** Writes the image prompt for a reply; used by the «Промпт» button and by «Авто». */
async function runPromptGeneration(messageId, { auto = false, slotIndex = 1 } = {}) {
    const slot = slotIndex === 2 ? 2 : 1;
    const ctrlKey = getPromptSlotControllerKey(messageId, slot);
    const updateChrome = (panel, opts) => slot === 2
        ? updatePromptSlot2Chrome(panel, messageId, opts)
        : updatePromptPanelChrome(panel, messageId, opts);
    if (activePromptAbortControllers.has(ctrlKey)) return false;
    const controller = new AbortController();
    activePromptAbortControllers.set(ctrlKey, controller);
    const startPanel = getPromptPanel(messageId);
    updateChrome(startPanel, { status: 'Пишу промпт…' });
    if (slot === 1) {
        const startPreview = startPanel?.querySelector('.iig-pp-preview');
        if (startPreview) { startPreview.textContent = 'Пишу промпт…'; startPreview.classList.add('is-placeholder'); }
    }
    const onChunk = getSettings().promptGenStream
        ? text => {
            const panel = getPromptPanel(messageId);
            if (!panel) return;
            const textarea = panel.querySelector(slot === 2 ? '.iig-prompt-value-2' : '.iig-prompt-value');
            if (textarea) { textarea.value = text; textarea.scrollTop = textarea.scrollHeight; }
            if (slot === 1) {
                const preview = panel.querySelector('.iig-pp-preview');
                if (preview) { preview.textContent = promptPreviewText(text, true); preview.classList.remove('is-placeholder'); }
            }
        }
        : null;
    try {
        await generateImagePromptForMessage(messageId, controller.signal, onChunk, { slotIndex: slot });
        activePromptAbortControllers.delete(ctrlKey);
        const panel = getPromptPanel(messageId);
        if (panel) renderPromptPanel(panel, messageId);
        if (!auto) toastr.success(slot === 2 ? 'Промпт (слот 2) готов' : 'Промпт картинки готов');
        return true;
    } catch (error) {
        activePromptAbortControllers.delete(ctrlKey);
        const aborted = error?.name === 'AbortError';
        const panel = getPromptPanel(messageId);
        if (panel) {
            renderPromptPanel(panel, messageId);
            updateChrome(panel, aborted ? { status: 'Остановлено' } : { status: error.message, error: true });
        }
        if (aborted) toastr.info('Генерация промпта остановлена');
        else if (!auto) toastr.error(`Промпт: ${error.message}`);
        return false;
    } finally {
        activePromptAbortControllers.delete(ctrlKey);
    }
}

/** «Авто»: a new bot reply gets its image prompt once, unless it already has one for this exact text. */
/** Message types SillyTavern sends with MESSAGE_RECEIVED that are not a reply the bot has just written. */
const NOT_A_FRESH_REPLY = new Set(['first_message', 'command', 'extension', 'impersonate', 'quiet']);

/**
 * «Авто» works only for a reply the bot generated after the user's message: not for the greeting of a new chat
 * (or its alternatives), not for messages added by commands / other extensions, not for old messages of a loaded chat.
 */
function isFreshBotReply(messageId, type) {
    const id = Number(messageId);
    if (!Number.isInteger(id) || id < 0) return false;
    if (type && NOT_A_FRESH_REPLY.has(String(type))) return false;
    const chat = SillyTavern.getContext().chat || [];
    const message = chat[id];
    if (!message || message.is_user || message.is_system) return false;
    // The greeting (and anything before the first user message) is part of the card, not a generated reply.
    return chat.slice(0, id).some(item => item?.is_user && !item.is_system);
}

function maybeAutoGeneratePrompt(messageId) {
    const settings = getSettings();
    if (!settings.promptAutoGenerate || !usesPromptPanel(settings)) return;
    const message = SillyTavern.getContext().chat?.[messageId];
    if (!message || message.is_user || message.is_system || !String(message.mes || '').trim()) return;
    const hash = promptSourceHash(message.mes);
    const jobs = [];
    if (message.extra?.iig_prompt_block?.sourceHash !== hash) {
        jobs.push(runPromptGeneration(messageId, { auto: true }).then(ok => { if (ok) return runImageFromPrompt(messageId, { auto: true }); }));
    }
    if (settings.dualPromptEnabled && settings.secondPromptInstructionId && message.extra?.iig_prompt_block_2?.sourceHash !== hash) {
        jobs.push(runPromptGeneration(messageId, { auto: true, slotIndex: 2 }).then(ok => { if (ok) return runImageFromPrompt(messageId, { auto: true, slotIndex: 2 }); }));
    }
    if (jobs.length) return Promise.allSettled(jobs);
}

async function runImageFromPrompt(messageId, { auto = false, slotIndex = 1 } = {}) {
    const slot = slotIndex === 2 ? 2 : 1;
    const blockKey = getPromptBlockKey(slot);
    const ctrlKey = getPromptSlotControllerKey(messageId, slot);
    const updateChrome = (panel, opts) => slot === 2
        ? updatePromptSlot2Chrome(panel, messageId, opts)
        : updatePromptPanelChrome(panel, messageId, opts);
    if (activeAbortControllers.has(ctrlKey) || activePromptAbortControllers.has(ctrlKey)) return;
    const hasPrompt = () => Boolean(String(SillyTavern.getContext().chat?.[messageId]?.extra?.[blockKey]?.prompt || '').trim());
    // No prompt yet: write it first, then draw.
    if (!hasPrompt() && !(await runPromptGeneration(messageId, { auto: true, slotIndex: slot }))) return;
    if (!hasPrompt()) return;
    const controller = new AbortController();
    activeAbortControllers.set(ctrlKey, controller);
    updateChrome(getPromptPanel(messageId), { status: 'Рисую…' });
    try {
        await generateImageFromPromptBlock(messageId, getPromptPanel(messageId), controller.signal, { slotIndex: slot });
        activeAbortControllers.delete(ctrlKey);
        const panel = getPromptPanel(messageId);
        if (panel) renderPromptPanel(panel, messageId);
        if (!auto) toastr.success(slot === 2 ? 'Картинка (слот 2) готова' : 'Картинка по промпту готова');
    } catch (error) {
        activeAbortControllers.delete(ctrlKey);
        const aborted = error?.name === 'AbortError';
        updateChrome(getPromptPanel(messageId), aborted ? { status: 'Остановлено' } : { status: error.message, error: true });
        if (!aborted && !auto) toastr.error(`Картинка: ${error.message}`);
    } finally {
        activeAbortControllers.delete(ctrlKey);
    }
}

function refreshPromptPanelsStyleMeta() {
    if (typeof document === 'undefined') return;
    const context = typeof SillyTavern !== 'undefined' ? SillyTavern.getContext?.() : null;
    const chat = context?.chat;
    const globalNegative = getActiveNegativePrompt() || 'не выбран';
    document.querySelectorAll('.iig-prompt-panel').forEach(panel => {
        const messageId = Number(panel.closest('.mes')?.getAttribute('mesid'));
        const message = Number.isFinite(messageId) ? chat?.[messageId] : null;
        const state = message?.extra?.iig_prompt_block || {};
        const style = buildEffectiveStyle(state.tagStyle || '') || 'не выбран';
        const dds = panel.querySelectorAll('.iig-pp-meta dl dd');
        if (dds[0]) dds[0].textContent = style;
        if (dds[1]) dds[1].textContent = globalNegative;
    });
}

function renderPromptPanel(panel, messageId) {
    const context = SillyTavern.getContext();
    const message = context.chat?.[messageId];
    if (!panel || !message) return;
    const state = message.extra?.iig_prompt_block || {};
    const settings = getSettings();
    const instruction = getPromptInstructions().find(item => item.id === state.instructionId) || getActivePromptInstruction();
    const expanded = expandedPromptPanels.has(messageId);
    const style = buildEffectiveStyle(state.tagStyle || '') || '';
    const negative = getActiveNegativePrompt() || '';
    const showFormat = !NOVELAI_API_TYPES.includes(settings.apiType);
    const safeImagePath = isSafeImageSrc(state.imagePath) ? state.imagePath : '';
    const image = safeImagePath ? escapeHtml(safeImagePath) : '';

    const state2 = message.extra?.iig_prompt_block_2 || {};
    const showSlot2 = Boolean(settings.dualPromptEnabled || message.extra?.iig_prompt_block_2);
    const instruction2 = getPromptInstructionById(state2.instructionId || settings.secondPromptInstructionId || settings.activePromptInstructionId, settings);
    const safeImagePath2 = isSafeImageSrc(state2.imagePath) ? state2.imagePath : '';
    const image2 = safeImagePath2 ? escapeHtml(safeImagePath2) : '';
    const ratioLabel1 = state.aspectRatio || (instruction.aspectRatioMode && instruction.aspectRatioMode !== 'inherit' ? (instruction.aspectRatioMode === 'random' ? 'rand' : instruction.aspectRatioMode === 'random_23_169' ? '2:3/16:9' : instruction.aspectRatioMode) : '');
    const ratioLabel2 = state2.aspectRatio || (instruction2.aspectRatioMode && instruction2.aspectRatioMode !== 'inherit' ? (instruction2.aspectRatioMode === 'random' ? 'rand' : instruction2.aspectRatioMode === 'random_23_169' ? '2:3/16:9' : instruction2.aspectRatioMode) : '');
    const slot2FigureHtml = showSlot2 && image2 ? `${image ? `<div class="iig-dual-figure-sep" aria-hidden="true"><span>Слот 2 · ${escapeHtml(instruction2.name)}${ratioLabel2 ? ` · ${escapeHtml(ratioLabel2)}` : ''}</span></div>` : ''}<figure class="iig-pp-figure iig-pp-figure-2">
        <button type="button" class="iig-pp-image-open-2" title="Открыть на весь экран"><img class="iig-prompt-result-image" src="${image2}" alt="${escapeHtml(state2.prompt || 'Картинка (слот 2)')}"></button>
        <span class="iig-pp-busy-badge iig-pp-busy-badge-2" aria-live="polite"></span>
        <figcaption class="iig-pp-figure-actions">
            <button type="button" class="iig-pp-image-btn iig-pp-image-download-2" title="Скачать картинку" aria-label="Скачать"><i class="fa-solid fa-download" aria-hidden="true"></i></button>
            <button type="button" class="iig-pp-image-btn iig-image-from-prompt-2" title="Перерисовать слот 2" aria-label="Перерисовать"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i></button>
            <button type="button" class="iig-pp-image-btn iig-prompt-cancel-2" hidden title="Остановить" aria-label="Остановить"><i class="fa-solid fa-stop" aria-hidden="true"></i></button>
            <button type="button" class="iig-pp-image-btn iig-pp-image-full-2" title="Открыть на весь экран" aria-label="На весь экран"><i class="fa-solid fa-expand" aria-hidden="true"></i></button>
            ${image ? '' : `<button type="button" class="iig-pp-image-btn iig-pp-details iig-prompt-panel-toggle" aria-expanded="${expanded}" title="Подробнее: промпт и настройки"><i class="fa-solid fa-sliders" aria-hidden="true"></i><span>Подробнее</span></button>`}
        </figcaption>
    </figure>` : '';
    const slot2DockHtml = showSlot2 ? `<span class="iig-pp-dock-sep" aria-hidden="true"></span><span class="iig-pp-dock-slot-tag" title="Слот 2: ${escapeHtml(instruction2.name)}">2</span><button type="button" class="iig-pp-icon iig-prompt-generate-2" title="Слот 2 (${escapeHtml(instruction2.name)}): написать промпт" aria-label="Написать промпт (слот 2)"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i></button><button type="button" class="iig-pp-icon iig-image-from-prompt-2" title="Слот 2 (${escapeHtml(instruction2.name)}): нарисовать картинку" aria-label="Нарисовать картинку (слот 2)"><i class="fa-solid fa-image" aria-hidden="true"></i></button><button type="button" class="iig-pp-icon iig-pp-icon-stop iig-prompt-cancel-2" hidden title="Остановить слот 2" aria-label="Остановить слот 2"><i class="fa-solid fa-stop" aria-hidden="true"></i></button><span class="iig-pp-dock-status iig-prompt-chip-2" aria-live="polite"></span><span class="iig-pp-dock-sep" aria-hidden="true"></span><button type="button" class="iig-pp-icon iig-prompt-generate-both" title="Переписать оба промпта сразу" aria-label="Оба промпта"><i class="fa-solid fa-layer-group" aria-hidden="true"></i></button><button type="button" class="iig-pp-icon iig-image-from-prompt-both" title="Перерисовать обе картинки сразу" aria-label="Обе картинки"><i class="fa-solid fa-images" aria-hidden="true"></i></button>` : '';
    const dualActionsBarHtml = showSlot2 ? `
            <div class="iig-dual-actions-bar" role="group" aria-label="Действия для обоих слотов">
                <span class="iig-dual-actions-label"><i class="fa-solid fa-layer-group" aria-hidden="true"></i> Оба слота</span>
                <span class="iig-pp-main-actions">
                    <button type="button" class="menu_button iig-pp-pill iig-prompt-generate-both" title="Написать оба промпта одновременно"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Оба промпта</button>
                    <button type="button" class="menu_button iig-pp-pill iig-image-from-prompt-both" title="Перерисовать обе картинки"><i class="fa-solid fa-images" aria-hidden="true"></i> Обе картинки</button>
                </span>
            </div>` : '';
    const slot2Html = showSlot2 ? `
        <div class="iig-prompt-slot-2 iig-slot-card iig-slot-card-2">
            <div class="iig-prompt-slot-2-head">
                <span class="iig-pp-title"><i class="fa-solid fa-layer-group" aria-hidden="true"></i> Слот 2: ${escapeHtml(instruction2.name)} <span class="iig-pp-ratio-badge iig-pp-ratio-badge-2"${ratioLabel2 ? '' : ' hidden'}>${escapeHtml(ratioLabel2)}</span> <span class="iig-pp-chip iig-prompt-chip-2"></span></span>
                <span class="iig-pp-main-actions">
                    <button type="button" class="menu_button iig-pp-pill iig-pp-primary iig-prompt-generate-2" title="Написать промпт (слот 2)"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Промпт</button>
                    <button type="button" class="menu_button iig-pp-pill iig-pp-primary iig-prompt-cancel-2" hidden title="Остановить слот 2"><i class="fa-solid fa-stop" aria-hidden="true"></i> Стоп</button>
                    <button type="button" class="menu_button iig-pp-pill iig-pp-primary iig-image-from-prompt-2" title="Нарисовать картинку (слот 2)"><i class="fa-solid fa-image" aria-hidden="true"></i> ${image2 ? 'Перерисовать' : 'Картинка'}</button>
                </span>
            </div>
            <textarea class="text_pole iig-prompt-value-2" rows="4" placeholder="Промпт второго слота..."></textarea>
            <div class="iig-pp-status iig-prompt-status-2" role="status"></div>
        </div>` : '';

    panel.classList.add('iig-pp');
    panel.classList.toggle('has-image', Boolean(image || image2));
    panel.innerHTML = `
        ${image ? `<figure class="iig-pp-figure">
            <button type="button" class="iig-pp-image-open" title="Открыть на весь экран"><img class="iig-prompt-result-image" src="${image}" alt="${escapeHtml(state.prompt || 'Картинка')}"></button>
            <span class="iig-pp-busy-badge" aria-live="polite"></span>
            <figcaption class="iig-pp-figure-actions">
                <button type="button" class="iig-pp-image-btn iig-pp-image-download" title="Скачать картинку" aria-label="Скачать"><i class="fa-solid fa-download" aria-hidden="true"></i></button>
                <button type="button" class="iig-pp-image-btn iig-image-from-prompt" title="Перерисовать по этому промпту" aria-label="Перерисовать"><i class="fa-solid fa-rotate-right" aria-hidden="true"></i></button>
                <button type="button" class="iig-pp-image-btn iig-prompt-cancel" hidden title="Остановить" aria-label="Остановить"><i class="fa-solid fa-stop" aria-hidden="true"></i></button>
                <button type="button" class="iig-pp-image-btn iig-pp-image-full" title="Открыть на весь экран" aria-label="На весь экран"><i class="fa-solid fa-expand" aria-hidden="true"></i></button>
                <button type="button" class="iig-pp-image-btn iig-pp-details iig-prompt-panel-toggle" aria-expanded="${expanded}" title="Подробнее: промпт и настройки"><i class="fa-solid fa-sliders" aria-hidden="true"></i><span>Подробнее</span></button>
            </figcaption>
        </figure>` : ''}
        ${slot2FigureHtml}
        ${(image || image2) ? '' : `<div class="iig-pp-dock" role="toolbar" aria-label="Картинка к ответу">
            <button type="button" class="iig-pp-icon iig-prompt-generate" title="Написать промпт по этому ответу" aria-label="Написать промпт"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i></button>
            <button type="button" class="iig-pp-icon iig-image-from-prompt" title="Нарисовать картинку (если промпта нет — сначала напишет его)" aria-label="Нарисовать картинку"><i class="fa-solid fa-image" aria-hidden="true"></i></button>
            <button type="button" class="iig-pp-icon iig-pp-icon-stop iig-prompt-cancel" hidden title="Остановить" aria-label="Остановить"><i class="fa-solid fa-stop" aria-hidden="true"></i></button>
            <button type="button" class="iig-pp-icon iig-prompt-auto-toggle${settings.promptAutoGenerate ? ' is-on' : ''}" aria-pressed="${!!settings.promptAutoGenerate}" title="Авто: промпт и картинка сами после каждого нового ответа" aria-label="Авто"><i class="fa-solid fa-robot" aria-hidden="true"></i></button>
            <span class="iig-pp-dock-status iig-prompt-chip" aria-live="polite"></span>
            ${slot2DockHtml}
            <button type="button" class="iig-pp-icon iig-prompt-panel-toggle" aria-expanded="${expanded}" title="Подробнее: промпт и настройки" aria-label="Подробнее"><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></button>
        </div>`}
        <div class="iig-pp-head">
            <button type="button" class="iig-pp-summary iig-prompt-panel-toggle" aria-expanded="${expanded}" title="${expanded ? 'Свернуть' : 'Развернуть'}">
                <span class="iig-pp-thumb"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i></span>
                <span class="iig-pp-text">
                    <span class="iig-pp-title">Промпт картинки <span class="iig-pp-chip iig-prompt-chip"></span></span>
                    <span class="iig-pp-preview"></span>
                </span>
            </button>
            <div class="iig-pp-actions">
                <button type="button" class="menu_button iig-pp-btn iig-prompt-generate" title="Написать промпт по этому ответу"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i><span>Промпт</span></button>
                <button type="button" class="menu_button iig-pp-btn iig-prompt-cancel" hidden title="Остановить"><i class="fa-solid fa-stop" aria-hidden="true"></i><span>Стоп</span></button>
                <button type="button" class="menu_button iig-pp-btn iig-image-from-prompt" title="Нарисовать картинку по промпту"><i class="fa-solid fa-image" aria-hidden="true"></i><span>Картинка</span></button>
                <button type="button" class="iig-pp-chevron iig-prompt-panel-toggle" aria-expanded="${expanded}" title="${expanded ? 'Свернуть' : 'Развернуть'}" aria-label="Развернуть панель промпта"><i class="fa-solid fa-chevron-down" aria-hidden="true"></i></button>
            </div>
        </div>
        <div class="iig-pp-body iig-prompt-panel-body ${expanded ? '' : 'iig-collapsed-hidden'}">
            ${dualActionsBarHtml}
            <div class="${showSlot2 ? 'iig-slot-card iig-slot-card-1' : 'iig-slot-wrap-single'}">
            <div class="iig-pp-toolbar iig-prompt-panel-controls">
                <span class="iig-pp-instruction iig-prompt-selection" title="Инструкция для модели промпта — выбирается в настройках"><i class="fa-solid fa-scroll" aria-hidden="true"></i> ${showSlot2 ? 'Слот 1: ' : ''}${escapeHtml(instruction.name)}${ratioLabel1 ? ` <span class="iig-pp-ratio-badge">${escapeHtml(ratioLabel1)}</span>` : ''}</span>
                <span class="iig-pp-main-actions">
                    <button type="button" class="menu_button iig-pp-pill iig-pp-primary iig-prompt-generate" title="Написать промпт по этому ответу"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Промпт</button>
                    <button type="button" class="menu_button iig-pp-pill iig-pp-primary iig-prompt-cancel" hidden title="Остановить"><i class="fa-solid fa-stop" aria-hidden="true"></i> Стоп</button>
                    <button type="button" class="menu_button iig-pp-pill iig-pp-primary iig-image-from-prompt" title="Нарисовать картинку по промпту"><i class="fa-solid fa-image" aria-hidden="true"></i> ${image ? 'Перерисовать' : 'Картинка'}</button>
                </span>
                <span class="iig-pp-toggles">
                    <button type="button" class="menu_button iig-pp-pill iig-prompt-auto-toggle${settings.promptAutoGenerate ? ' is-on' : ''}" aria-pressed="${!!settings.promptAutoGenerate}" title="Авто: промпт и картинка сами после каждого нового ответа"><i class="fa-solid fa-robot" aria-hidden="true"></i> Авто</button>
                    <button type="button" class="menu_button iig-pp-pill iig-prompt-stream-toggle${settings.promptGenStream ? ' iig-stream-on is-on' : ''}" aria-pressed="${!!settings.promptGenStream}" title="Показывать промпт, пока он пишется"><i class="fa-solid fa-bolt" aria-hidden="true"></i> Стрим</button>
                    ${showFormat ? `<button type="button" class="menu_button iig-pp-pill iig-gemini-format-toggle${settings.geminiRandomFormat ? ' iig-format-on is-on' : ''}" aria-pressed="${!!settings.geminiRandomFormat}" title="Случайный формат (aspect ratio) для каждой картинки, даже если в теге указан свой"><i class="fa-solid fa-dice" aria-hidden="true"></i> Формат</button>` : ''}
                </span>
            </div>
            <textarea class="text_pole iig-prompt-value" rows="5" placeholder="Нажмите «Промпт» или напишите свой — картинка нарисуется по этому тексту"></textarea>
            <div class="iig-pp-status iig-prompt-status" role="status"></div>
            </div>
            ${promptAppearanceHtml(settings)}
            <details class="iig-pp-meta" ${settings.promptMetaCollapsed ? '' : 'open'}>
                <summary class="iig-prompt-meta-toggle">Стиль и негатив</summary>
                <dl>
                    <dt>Стиль</dt><dd>${escapeHtml(style || 'не выбран')}</dd>
                    <dt>Негатив</dt><dd>${escapeHtml(negative || 'не выбран')}</dd>
                </dl>
            </details>
            ${slot2Html}
        </div>
        <div class="iig-pp-progress" aria-hidden="true"></div>`;

    setPromptPanelExpanded(panel, messageId, expanded);
    updatePromptPanelChrome(panel, messageId);
    if (showSlot2) updatePromptSlot2Chrome(panel, messageId);

    const openViewer = () => openImageViewer(safeImagePath, state.prompt);
    panel.querySelector('.iig-pp-image-open')?.addEventListener('click', openViewer);
    panel.querySelector('.iig-pp-image-full')?.addEventListener('click', openViewer);
    panel.querySelector('.iig-pp-image-download')?.addEventListener('click', () => downloadGeneratedImage(safeImagePath));

    panel.querySelectorAll('.iig-prompt-panel-toggle').forEach(button => button.addEventListener('click', () => {
        setPromptPanelExpanded(panel, messageId, !expandedPromptPanels.has(messageId));
    }));
    panel.querySelector('.iig-pp-meta')?.addEventListener('toggle', event => {
        const settings = getSettings();
        const collapsed = !event.currentTarget.open;
        if (settings.promptMetaCollapsed === collapsed) return;
        settings.promptMetaCollapsed = collapsed;
        saveSettings();
    });
    bindPromptAppearance(panel);

    const textarea = panel.querySelector('.iig-prompt-value');
    textarea.value = activePromptAbortControllers.has(messageId) ? textarea.value : (state.prompt || '');
    textarea.addEventListener('change', async () => {
        if (!message.extra || typeof message.extra !== 'object') message.extra = {};
        message.extra.iig_prompt_block = {
            ...(message.extra.iig_prompt_block || {}),
            prompt: textarea.value.trim(),
            style: buildEffectiveStyle(message.extra?.iig_prompt_block?.tagStyle || ''),
            negativePrompt: getActiveNegativePrompt(),
            updatedAt: Date.now(),
        };
        updatePromptPanelChrome(panel, messageId);
        await context.saveChat();
    });

    panel.querySelectorAll('.iig-prompt-cancel').forEach(button => button.addEventListener('click', () => {
        activePromptAbortControllers.get(messageId)?.abort();
        activeAbortControllers.get(messageId)?.abort();
    }));
    panel.querySelectorAll('.iig-prompt-generate').forEach(button => button.addEventListener('click', () => runPromptGeneration(messageId)));
    panel.querySelectorAll('.iig-image-from-prompt').forEach(button => button.addEventListener('click', () => runImageFromPrompt(messageId)));

    const syncToggle = (selector, value, extraClass) => document.querySelectorAll(selector).forEach(button => {
        button.classList.toggle('is-on', value);
        if (extraClass) button.classList.toggle(extraClass, value);
        button.setAttribute('aria-pressed', String(value));
    });
    panel.querySelectorAll('.iig-prompt-auto-toggle').forEach(toggleButton => toggleButton.addEventListener('click', () => {
        const settings = getSettings();
        settings.promptAutoGenerate = !settings.promptAutoGenerate;
        saveSettings();
        syncToggle('.iig-prompt-auto-toggle', settings.promptAutoGenerate);
        toastr.info(settings.promptAutoGenerate ? 'Авто: промпт и картинка будут появляться сами после каждого нового ответа' : 'Авто выключено: нажимайте ✦ (промпт) или 🖼 (картинка) сами');
    }));
    panel.querySelector('.iig-prompt-stream-toggle')?.addEventListener('click', () => {
        const settings = getSettings();
        settings.promptGenStream = !settings.promptGenStream;
        saveSettings();
        syncToggle('.iig-prompt-stream-toggle', settings.promptGenStream, 'iig-stream-on');
        toastr.info(settings.promptGenStream ? 'Стриминг промпта включён' : 'Стриминг промпта выключен');
    });
    panel.querySelector('.iig-gemini-format-toggle')?.addEventListener('click', () => {
        const settings = getSettings();
        settings.geminiRandomFormat = !settings.geminiRandomFormat;
        saveSettings();
        syncToggle('.iig-gemini-format-toggle', settings.geminiRandomFormat, 'iig-format-on');
        toastr.info(settings.geminiRandomFormat ? 'Случайный формат включён' : 'Формат из тега / настроек');
    });

    if (showSlot2) {
        const slot2CtrlKey = getPromptSlotControllerKey(messageId, 2);
        const openViewer2 = () => openImageViewer(safeImagePath2, state2.prompt);
        panel.querySelector('.iig-pp-image-open-2')?.addEventListener('click', openViewer2);
        panel.querySelector('.iig-pp-image-full-2')?.addEventListener('click', openViewer2);
        panel.querySelector('.iig-pp-image-download-2')?.addEventListener('click', () => downloadGeneratedImage(safeImagePath2));
        const textarea2 = panel.querySelector('.iig-prompt-value-2');
        if (textarea2) {
            textarea2.value = activePromptAbortControllers.has(slot2CtrlKey) ? textarea2.value : (state2.prompt || '');
            textarea2.addEventListener('change', async () => {
                if (!message.extra || typeof message.extra !== 'object') message.extra = {};
                message.extra.iig_prompt_block_2 = {
                    ...(message.extra.iig_prompt_block_2 || {}),
                    prompt: textarea2.value.trim(),
                    style: buildEffectiveStyle(message.extra?.iig_prompt_block_2?.tagStyle || ''),
                    negativePrompt: getActiveNegativePrompt(),
                    updatedAt: Date.now(),
                };
                updatePromptSlot2Chrome(panel, messageId);
                await context.saveChat();
            });
        }
        panel.querySelectorAll('.iig-prompt-cancel-2').forEach(button => button.addEventListener('click', () => {
            activePromptAbortControllers.get(slot2CtrlKey)?.abort();
            activeAbortControllers.get(slot2CtrlKey)?.abort();
        }));
        panel.querySelectorAll('.iig-prompt-generate-2').forEach(button => button.addEventListener('click', () => runPromptGeneration(messageId, { slotIndex: 2 })));
        panel.querySelectorAll('.iig-image-from-prompt-2').forEach(button => button.addEventListener('click', () => runImageFromPrompt(messageId, { slotIndex: 2 })));
        panel.querySelectorAll('.iig-prompt-generate-both').forEach(button => button.addEventListener('click', () => {
            Promise.allSettled([
                runPromptGeneration(messageId, { slotIndex: 1 }),
                runPromptGeneration(messageId, { slotIndex: 2 }),
            ]);
        }));
        panel.querySelectorAll('.iig-image-from-prompt-both').forEach(button => button.addEventListener('click', async () => {
            const cur = getSettings();
            const isSequentialApi = cur.apiType === 'novelai-direct' || cur.apiType === 'novelai';
            if (isSequentialApi) {
                await runImageFromPrompt(messageId, { slotIndex: 1 });
                await runImageFromPrompt(messageId, { slotIndex: 2 });
            } else {
                await Promise.allSettled([
                    runImageFromPrompt(messageId, { slotIndex: 1 }),
                    runImageFromPrompt(messageId, { slotIndex: 2 }),
                ]);
            }
        }));
    }
}

function addPromptPanelsToExistingMessages() {
    const context = SillyTavern.getContext();
    for (const element of document.querySelectorAll('#chat .mes')) {
        const id = element.getAttribute('mesid');
        if (id !== null && context.chat?.[Number(id)] && !context.chat[Number(id)].is_user) ensurePromptPanelForMessage(element, Number(id));
    }
}

async function onMessageReceived(messageId) {
    const settings = getSettings();
    if (!settings.enabled) return;
    const el = document.querySelector(`#chat .mes[mesid="${messageId}"]`);
    if (!el) return;
    addRegenerateButton(el, messageId);
    ensurePromptPanelForMessage(el, Number(messageId), { rerender: true });
    if (pendingAutoPrompts.delete(Number(messageId))) maybeAutoGeneratePrompt(Number(messageId));
    await processMessageTags(messageId);
    await restoreImageRegenButtons(el, messageId);
}

// ============================================================
// UI: NPC LIST
// ============================================================

function openNpcFolderDialog() {
    return openStyleDialog((dialog, finish) => {
        dialog.innerHTML = `
            <div class="iig-style-dialog-box">
                <h4><i class="fa-solid fa-folder-plus"></i> Новая папка NPC</h4>
                <label class="iig-style-dialog-field">
                    <span>Название папки</span>
                    <input type="text" class="text_pole" data-folder-name placeholder="Например: Ученики" maxlength="80">
                </label>
                <div class="iig-style-dialog-actions">
                    <button type="button" class="menu_button" data-action="cancel">Отмена</button>
                    <button type="button" class="menu_button iig-style-dialog-primary" data-action="create">Создать папку</button>
                </div>
            </div>`;
        const input = dialog.querySelector('[data-folder-name]');
        dialog.querySelector('[data-action="cancel"]').addEventListener('click', () => finish(null));
        dialog.querySelector('[data-action="create"]').addEventListener('click', () => {
            const name = input.value.trim();
            if (!name) { toastr.warning('Введите название папки'); input.focus(); return; }
            const settings = getSettings();
            if (!Array.isArray(settings.npcFolders)) settings.npcFolders = [];
            if (settings.npcFolders.some(folder => folder.name.toLowerCase() === name.toLowerCase())) {
                toastr.warning('Папка с таким названием уже существует'); return;
            }
            settings.npcFolders.push({ id: 'npc_folder_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8), name });
            saveSettings();
            finish(true);
            renderNpcList();
        });
        input.focus();
    });
}

function openNpcCreateDialog() {
    return openStyleDialog((dialog, finish) => {
        const settings = getSettings();
        if (!Array.isArray(settings.npcFolders)) settings.npcFolders = [];
        let imageData = null;
        dialog.innerHTML = `
            <div class="iig-style-dialog-box">
                <h4><i class="fa-solid fa-user-plus"></i> Новый NPC</h4>
                <label class="iig-style-dialog-field">
                    <span>Имя персонажа</span>
                    <input type="text" class="text_pole" data-field="name" placeholder="Имя NPC" maxlength="100">
                </label>
                <div class="iig-style-dialog-field">
                    <span>Изображение</span>
                    <div class="iig-npc-create-image">
                        <img data-preview alt="Предпросмотр" hidden>
                        <button type="button" class="menu_button" data-action="image"><i class="fa-solid fa-image"></i> Выбрать изображение</button>
                        <small data-image-name>Изображение не выбрано</small>
                    </div>
                    <input type="file" accept="image/*" data-file hidden>
                </div>
                <label class="iig-style-dialog-field">
                    <span>Папка</span>
                    <select class="text_pole" data-field="folder">
                        <option value="">Без папки</option>
                        ${settings.npcFolders.map(folder => `<option value="${escapeHtml(folder.id)}">${escapeHtml(folder.name)}</option>`).join('')}
                        <option value="__create__">＋ Создать новую папку…</option>
                    </select>
                </label>
                <label class="iig-style-dialog-field" data-new-folder-wrap hidden>
                    <span>Название новой папки</span>
                    <input type="text" class="text_pole" data-field="new-folder" placeholder="Название папки" maxlength="80">
                </label>
                <div class="iig-style-dialog-actions">
                    <button type="button" class="menu_button" data-action="cancel">Отмена</button>
                    <button type="button" class="menu_button iig-style-dialog-primary" data-action="create"><i class="fa-solid fa-plus"></i> Создать NPC</button>
                </div>
            </div>`;
        const nameInput = dialog.querySelector('[data-field="name"]');
        const folderSelect = dialog.querySelector('[data-field="folder"]');
        const newFolderWrap = dialog.querySelector('[data-new-folder-wrap]');
        const newFolderInput = dialog.querySelector('[data-field="new-folder"]');
        const fileInput = dialog.querySelector('[data-file]');
        const preview = dialog.querySelector('[data-preview]');
        const imageName = dialog.querySelector('[data-image-name]');
        dialog.querySelector('[data-action="cancel"]').addEventListener('click', () => finish(null));
        dialog.querySelector('[data-action="image"]').addEventListener('click', () => fileInput.click());
        folderSelect.addEventListener('change', () => {
            newFolderWrap.hidden = folderSelect.value !== '__create__';
            if (folderSelect.value === '__create__') newFolderInput.focus();
        });
        fileInput.addEventListener('change', async () => {
            const file = fileInput.files?.[0];
            if (!file) return;
            if (!file.type.startsWith('image/')) { toastr.warning('Выберите файл изображения'); return; }
            try {
                const raw = await new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result).split(',')[1]);
                    reader.onerror = () => reject(new Error('Не удалось прочитать изображение'));
                    reader.readAsDataURL(file);
                });
                imageData = await resizeImageBase64(raw, 768);
                preview.src = `data:image/jpeg;base64,${imageData}`;
                preview.hidden = false;
                imageName.textContent = file.name;
            } catch (error) {
                imageData = null;
                toastr.error(error.message || 'Не удалось обработать изображение');
            }
        });
        dialog.querySelector('[data-action="create"]').addEventListener('click', () => {
            const name = nameInput.value.trim();
            if (!name) { toastr.warning('Введите имя NPC'); nameInput.focus(); return; }
            if (!Array.isArray(settings.npcReferences)) settings.npcReferences = [];
            if (settings.npcReferences.some(npc => npc.name?.toLowerCase() === name.toLowerCase())) {
                toastr.warning(`NPC "${name}" уже существует`); return;
            }
            let folderId = folderSelect.value;
            if (folderId === '__create__') {
                const folderName = newFolderInput.value.trim();
                if (!folderName) { toastr.warning('Введите название новой папки'); newFolderInput.focus(); return; }
                const duplicate = settings.npcFolders.find(folder => folder.name.toLowerCase() === folderName.toLowerCase());
                if (duplicate) folderId = duplicate.id;
                else {
                    folderId = 'npc_folder_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);
                    settings.npcFolders.push({ id: folderId, name: folderName });
                }
            }
            settings.npcReferences.push({
                name, imageData, enabled: true, appearance: '', outfit: '',
                outfits: [], activeOutfitId: null, folderId: folderId || ''
            });
            saveSettings();
            finish(true);
            renderNpcList();
            toastr.success(`NPC "${name}" добавлен`);
        });
        nameInput.focus();
    });
}

function applyNpcListSearch(container, query) {
    const normalized = String(query || '').trim().toLocaleLowerCase();
    const cards = [...container.querySelectorAll('.iig-npc-card')];
    let visibleCount = 0;
    for (const card of cards) {
        const matches = !normalized || (card.dataset.npcSearchText || '').includes(normalized);
        card.hidden = !matches;
        if (matches) visibleCount++;
    }
    for (const section of container.querySelectorAll('.iig-npc-folder-section')) {
        const hasVisibleNpc = section.querySelector('.iig-npc-card:not([hidden])') !== null;
        section.hidden = Boolean(normalized) && !hasVisibleNpc;
    }
    const count = container.querySelector('.iig-npc-count');
    if (count) count.textContent = normalized ? `${visibleCount} из ${cards.length} NPC` : `${cards.length} NPC`;
    const empty = container.querySelector('.iig-npc-no-results');
    if (empty) empty.hidden = !normalized || visibleCount > 0;
}

function renderNpcList() {
    const settings = getSettings();
    const container = document.getElementById('iig_npc_list');
    if (!container) return;
    container.innerHTML = '';
    if (!Array.isArray(settings.npcFolders)) settings.npcFolders = [];
    if (!settings.npcFolderCollapsed || typeof settings.npcFolderCollapsed !== 'object') settings.npcFolderCollapsed = {};
    const toolbar = document.createElement('div');
    toolbar.className = 'iig-npc-toolbar';
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'text_pole iig-npc-search';
    search.placeholder = 'Найти NPC по имени…';
    search.setAttribute('aria-label', 'Поиск NPC по имени');
    search.autocomplete = 'off';
    search.value = npcSearchQuery;
    search.addEventListener('input', () => {
        npcSearchQuery = search.value;
        applyNpcListSearch(container, npcSearchQuery);
    });
    const createFolderBtn = document.createElement('div');
    createFolderBtn.className = 'menu_button iig-npc-folder-create';
    createFolderBtn.innerHTML = '<i class="fa-solid fa-folder-plus"></i> Новая папка';
    createFolderBtn.addEventListener('click', () => openNpcFolderDialog());
    const count = document.createElement('small');
    count.className = 'iig-npc-count';
    count.textContent = `${settings.npcReferences?.length || 0} NPC`;
    toolbar.append(search, createFolderBtn, count);
    container.appendChild(toolbar);
    const noResults = document.createElement('p');
    noResults.className = 'iig-npc-no-results';
    noResults.hidden = true;
    noResults.textContent = 'По этому запросу NPC не найдены.';
    container.appendChild(noResults);
    const groups = new Map();
    for (const folder of settings.npcFolders) {
        const section = document.createElement('div');
        section.className = 'iig-npc-folder-section';
        section.dataset.npcFolderId = folder.id;
        section.style.cssText = 'margin-bottom:10px;border:1px solid rgba(255,255,255,.08);border-radius:8px;overflow:hidden;';
        const header = document.createElement('div');
        header.style.cssText = 'display:flex;align-items:center;gap:7px;padding:8px;background:rgba(255,255,255,.035);';
        const toggle = document.createElement('div'); toggle.className = 'menu_button iig-npc-icon-btn';
        const body = document.createElement('div');
        const collapsed = settings.npcFolderCollapsed[folder.id] === true;
        body.style.display = collapsed ? 'none' : 'block';
        toggle.innerHTML = `<i class="fa-solid ${collapsed ? 'fa-chevron-right' : 'fa-chevron-down'}"></i>`;
        toggle.addEventListener('click', () => { settings.npcFolderCollapsed[folder.id] = !settings.npcFolderCollapsed[folder.id]; saveSettings(); renderNpcList(); });
        const title = document.createElement('strong'); title.textContent = folder.name;
        title.style.cssText = 'flex:1;min-width:0;color:#e8e0e0;font-size:12px;';
        const folderCount = document.createElement('small'); folderCount.style.cssText = 'color:#888;font-size:10px;';
        const rename = document.createElement('div'); rename.className = 'menu_button iig-npc-icon-btn'; rename.title = 'Переименовать папку';
        rename.innerHTML = '<i class="fa-solid fa-pen"></i>';
        rename.addEventListener('click', () => {
            const name = prompt('Новое название папки:', folder.name)?.trim();
            if (!name || name === folder.name) return;
            if (settings.npcFolders.some(item => item.id !== folder.id && item.name.toLowerCase() === name.toLowerCase())) { toastr.warning('Папка с таким названием уже существует'); return; }
            folder.name = name; saveSettings(); renderNpcList();
        });
        const remove = document.createElement('div'); remove.className = 'menu_button iig-npc-icon-btn';
        remove.title = 'Удалить папку (NPC останутся без папки)'; remove.style.color = '#cc7777';
        remove.innerHTML = '<i class="fa-solid fa-trash"></i>';
        remove.addEventListener('click', () => {
            if (!confirm(`Удалить папку "${folder.name}"? NPC из неё не будут удалены.`)) return;
            for (const npc of settings.npcReferences || []) if (npc.folderId === folder.id) npc.folderId = '';
            settings.npcFolders = settings.npcFolders.filter(item => item.id !== folder.id);
            delete settings.npcFolderCollapsed[folder.id]; saveSettings(); renderNpcList();
        });
        header.append(toggle,title,folderCount,rename,remove); section.append(header,body); container.appendChild(section);
        groups.set(folder.id,{body,folderCount});
    }
    const unfiledSection = document.createElement('div'); unfiledSection.className = 'iig-npc-folder-section'; unfiledSection.dataset.npcFolderId = ''; unfiledSection.style.cssText = 'margin-bottom:10px;border:1px solid rgba(255,255,255,.08);border-radius:8px;overflow:hidden;';
    const unfiledHeader = document.createElement('div');
    unfiledHeader.style.cssText = 'display:flex;align-items:center;gap:7px;padding:8px;background:rgba(255,255,255,.035);';
    const unfiledToggle = document.createElement('div'); unfiledToggle.className = 'menu_button iig-npc-icon-btn';
    const unfiledCollapsed = settings.npcUnfiledCollapsed === true;
    const unfiledBody = document.createElement('div'); unfiledBody.style.display = unfiledCollapsed ? 'none' : 'block';
    unfiledToggle.innerHTML = `<i class="fa-solid ${unfiledCollapsed ? 'fa-chevron-right' : 'fa-chevron-down'}"></i>`;
    unfiledToggle.title = 'Свернуть/развернуть NPC без папки';
    unfiledToggle.addEventListener('click', () => {
        settings.npcUnfiledCollapsed = !settings.npcUnfiledCollapsed;
        saveSettings(); renderNpcList();
    });
    const unfiledTitle = document.createElement('strong');
    unfiledTitle.textContent = 'Без папки';
    unfiledTitle.style.cssText = 'flex:1;min-width:0;color:#e8e0e0;font-size:12px;';
    const unfiledCountLabel = document.createElement('small');
    unfiledCountLabel.style.cssText = 'color:#888;font-size:10px;';
    unfiledHeader.append(unfiledToggle,unfiledTitle,unfiledCountLabel);
    unfiledSection.append(unfiledHeader,unfiledBody); container.appendChild(unfiledSection);
    groups.set('',{body:unfiledBody,folderCount:null});
    if (!settings.npcReferences || settings.npcReferences.length === 0) {
        if (!settings.npcFolders.length) { const empty=document.createElement('p'); empty.style.cssText='color:#5a5252;font-size:13px;'; empty.textContent='Нет добавленных NPC. Создайте NPC или папку.'; container.appendChild(empty); }
        unfiledSection.style.display='none'; return;
    }
    for (let i = 0; i < settings.npcReferences.length; i++) {
        const npc = settings.npcReferences[i];
        ensureNpcDefaults(npc);

        const card = document.createElement('div');
        card.className = 'iig-npc-card';
        card.style.cssText = 'border:1px solid rgba(255,255,255,0.08);border-radius:8px;padding:8px;margin-bottom:8px;background:rgba(0,0,0,0.1);';
        card.dataset.npcSearchText = [npc.name, ...getNpcAliases(npc)].filter(Boolean).join(' ').toLocaleLowerCase();

        const headerRow = document.createElement('div');
        headerRow.className = 'iig-npc-card-head';
        headerRow.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:8px;';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = npc.enabled !== false;
        checkbox.addEventListener('change', (e) => {
            settings.npcReferences[i].enabled = e.target.checked;
            saveSettings();
        });

        const preview = document.createElement('div');
        preview.className = 'iig-npc-preview';
        preview.style.cssText = 'width:40px;height:40px;border-radius:6px;overflow:hidden;flex-shrink:0;cursor:pointer;';
        if (npc.imageData) {
            const img = document.createElement('img');
            img.src = `data:image/jpeg;base64,${npc.imageData}`;
            img.style.cssText = 'width:100%;height:100%;object-fit:cover;';
            preview.appendChild(img);
        } else {
            preview.style.cssText += 'background:#2a2a2a;display:flex;align-items:center;justify-content:center;';
            preview.innerHTML = '<i class="fa-solid fa-user" style="color:#5a5252;font-size:16px;"></i>';
        }

        preview.addEventListener('click', () => {
            const fileInput = document.createElement('input');
            fileInput.type = 'file';
            fileInput.accept = 'image/*';
            fileInput.addEventListener('change', async (e) => {
                const file = e.target.files[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onload = async (ev) => {
                    const rawBase64 = ev.target.result.split(',')[1];
                    try {
                        const resized = await resizeImageBase64(rawBase64, 768);
                        settings.npcReferences[i].imageData = resized;
                        saveSettings();
                        renderNpcList();
                        toastr.success(`Картинка для ${npc.name} загружена`, 'NPC');
                    } catch (err) {
                        toastr.error('Ошибка сжатия картинки', 'NPC');
                    }
                };
                reader.readAsDataURL(file);
            });
            fileInput.click();
        });

        const nameSpan = document.createElement('span');
        nameSpan.className = 'iig-npc-name';
        nameSpan.textContent = npc.name;
        nameSpan.style.cssText = 'flex:1;min-width:0;color:#e8e0e0;font-size:13px;font-weight:500;overflow:hidden;text-overflow:ellipsis;';
        const aliasList = getNpcAliases(npc);
        if (aliasList.length) {
            const aliasHint = document.createElement('small');
            aliasHint.textContent = aliasList.join(', ');
            aliasHint.style.cssText = 'display:block;color:#7a7272;font-size:12px;font-weight:400;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;';
            nameSpan.appendChild(aliasHint);
        }
        const folderSelect = document.createElement('select');
        folderSelect.className = 'text_pole iig-npc-folder-select'; folderSelect.title = 'Переместить NPC в папку';
        folderSelect.style.cssText = 'max-width:112px;min-width:75px;font-size:10px;padding:3px;';
        folderSelect.add(new Option('Без папки', ''));
        for (const folder of settings.npcFolders) folderSelect.add(new Option(folder.name, folder.id));
        folderSelect.value = settings.npcFolders.some(folder => folder.id === npc.folderId) ? npc.folderId : '';
        folderSelect.addEventListener('change', () => { npc.folderId = folderSelect.value || ''; saveSettings(); renderNpcList(); });

        const expandBtn = document.createElement('div');
        expandBtn.className = 'menu_button iig-npc-icon-btn iig-npc-expand-btn';
        expandBtn.title = 'Развернуть/свернуть';
        expandBtn.innerHTML = '<i class="fa-solid fa-chevron-down"></i>';
        expandBtn.dataset.expanded = 'false';

        const deleteBtn = document.createElement('div');
        deleteBtn.className = 'menu_button iig-npc-icon-btn iig-npc-delete-btn';
        deleteBtn.title = 'Удалить NPC';
        deleteBtn.innerHTML = '<i class="fa-solid fa-trash"></i>';
        deleteBtn.style.color = '#cc5555';
        deleteBtn.addEventListener('click', () => {
            if (!confirm(`Удалить NPC "${npc.name}"?`)) return;
            settings.npcReferences.splice(i, 1);
            saveSettings();
            renderNpcList();
            toastr.info(`NPC "${npc.name}" удалён`, 'NPC');
        });

        headerRow.appendChild(checkbox);
        headerRow.appendChild(preview);
        headerRow.appendChild(nameSpan);
        headerRow.appendChild(folderSelect);
        headerRow.appendChild(expandBtn);
        headerRow.appendChild(deleteBtn);

        const activeNpcOutfit = getActiveNpcOutfit(npc);

        const outfitsHtml = npc.outfits.map(outfit => {
            const active = outfit.id === npc.activeOutfitId;
            const safeImageData = typeof outfit.imageData === 'string' && /^[A-Za-z0-9+/=\s]+$/.test(outfit.imageData)
                ? outfit.imageData.trim()
                : '';
            return `
                <div class="npc-outfit-card" data-npc-index="${i}" data-outfit-id="${escapeHtml(outfit.id)}" style="position:relative;width:72px;border:2px solid ${active ? '#ffb6c1' : 'rgba(255,255,255,0.08)'};border-radius:8px;overflow:hidden;cursor:pointer;background:rgba(255,255,255,0.02);">
                    <div style="width:100%;height:72px;background:rgba(255,255,255,0.03);display:flex;align-items:center;justify-content:center;overflow:hidden;">
                        ${safeImageData
                            ? `<img src="data:image/png;base64,${safeImageData}" style="width:100%;height:100%;object-fit:cover;">`
                            : `<i class="fa-solid fa-shirt" style="color:#666;"></i>`}
                    </div>
                    <div style="padding:4px;font-size:11px;color:#fff;text-align:center;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(outfit.name)}</div>
                </div>
            `;
        }).join('');

        const detailsPanel = document.createElement('div');
        detailsPanel.style.cssText = 'display:none;padding-top:8px;border-top:1px solid rgba(255,255,255,0.05);';
        detailsPanel.innerHTML = `
            <div style="margin-bottom:8px;">
                <label style="font-size:13px;color:#9a9292;display:block;margin-bottom:3px;">Другие имена (через запятую):</label>
                <div class="iig-names-row">
                    <input type="text" class="text_pole npc-aliases-input" data-npc-index="${i}" style="font-size:13px;"
                        placeholder="Misha, Orekhov, Миша…" value="${escapeHtml(getNpcAliases(npc).join(', '))}">
                    <button type="button" class="menu_button iig-names-generate npc-aliases-generate" title="Сгенерировать варианты имени и фамилии на русском и английском (модель описаний гардероба или модель чата)" aria-label="Сгенерировать имена"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i></button>
                </div>
                <div style="font-size:12px;color:#7a7272;margin-top:2px;">Реф уходит, если в промпте есть имя, любое из этих слов или их транслит (Орехов → Orekhov).</div>
            </div>
            <div style="margin-bottom:8px;">
                <label style="font-size:13px;color:#9a9292;display:block;margin-bottom:3px;">Описание внешности:</label>
                <div class="iig-npc-appearance-format" style="display:flex;gap:6px;margin:0 0 5px;">
                    <button type="button" class="menu_button iig-npc-text-btn npc-appearance-format" data-format="banana" style="font-size:11px;opacity:${(npc.appearanceFormat || getNpcDescFormat(settings)) === 'banana' ? '1' : '.55'};">Текст · Banana</button>
                    <button type="button" class="menu_button npc-appearance-format" data-format="novelai" style="font-size:11px;opacity:${(npc.appearanceFormat || getNpcDescFormat(settings)) === 'novelai' ? '1' : '.55'};">Теги · NovelAI</button>
                </div>
                <textarea class="text_pole npc-appearance-input" rows="3" style="width:100%;font-size:13px;resize:vertical;"
                    placeholder="Опишите внешность NPC..."
                    data-npc-index="${i}">${escapeHtml(pickDescription(npc.appearances, npc.appearanceFormat || getNpcDescFormat(settings), true) || npc.appearance || '')}</textarea>
                <div style="display:flex;gap:6px;margin-top:4px;flex-wrap:wrap;">
                    <div class="menu_button iig-npc-text-btn npc-appearance-generate" data-npc-index="${i}" style="font-size:13px;">
                        <i class="fa-solid fa-eye"></i> Описать по фото
                    </div>
                    <div class="menu_button iig-npc-text-btn npc-appearance-save" data-npc-index="${i}" style="font-size:13px;">
                        <i class="fa-solid fa-floppy-disk"></i> Сохранить
                    </div>
                </div>
                <div id="npc_appearance_status_${i}" style="display:none;font-size:12px;margin-top:4px;"></div>
            </div>

            <div style="margin-bottom:8px;">
                <label style="font-size:13px;color:#9a9292;display:block;margin-bottom:3px;">Наряды NPC:</label>
                <div style="display:flex;gap:6px;margin-bottom:6px;align-items:center;">
                    <input type="text" class="text_pole npc-outfit-name" data-npc-index="${i}" placeholder="Название наряда..." style="flex:1;font-size:13px;">
                    <div class="menu_button iig-npc-text-btn npc-outfit-add" data-npc-index="${i}" style="font-size:13px;">
                        <i class="fa-solid fa-plus"></i> Добавить
                    </div>
                </div>
                <div class="npc-outfits-grid" style="display:flex;flex-wrap:wrap;gap:8px;max-height:180px;overflow-y:auto;margin-bottom:8px;">
                    ${outfitsHtml || '<div style="color:#666;font-size:13px;">Нарядов пока нет</div>'}
                </div>
            </div>

            ${activeNpcOutfit ? `
                <div>
                    <label style="font-size:13px;color:#9a9292;display:block;margin-bottom:3px;">Описание активного наряда: <b>${escapeHtml(activeNpcOutfit.name)}</b></label>
                    <textarea class="text_pole npc-outfit-description" rows="3" style="width:100%;font-size:13px;resize:vertical;"
                        data-npc-index="${i}" data-outfit-id="${escapeHtml(activeNpcOutfit.id)}"
                        placeholder="Введите описание наряда вручную или сгенерируйте...">${escapeHtml(activeNpcOutfit.description || '')}</textarea>
                    <div style="display:flex;gap:6px;margin-top:4px;flex-wrap:wrap;">
                        <div class="menu_button iig-npc-text-btn npc-outfit-generate" data-npc-index="${i}" data-outfit-id="${escapeHtml(activeNpcOutfit.id)}" style="font-size:13px;">
                            <i class="fa-solid fa-robot"></i> Сгенерировать
                        </div>
                        <div class="menu_button iig-npc-text-btn npc-outfit-save" data-npc-index="${i}" data-outfit-id="${escapeHtml(activeNpcOutfit.id)}" style="font-size:13px;">
                            <i class="fa-solid fa-floppy-disk"></i> Сохранить
                        </div>
                        <div class="menu_button iig-npc-text-btn npc-outfit-clear" data-npc-index="${i}" data-outfit-id="${escapeHtml(activeNpcOutfit.id)}" style="font-size:13px;">
                            <i class="fa-solid fa-eraser"></i>
                        </div>
                        <div class="menu_button iig-npc-text-btn npc-outfit-delete" data-npc-index="${i}" data-outfit-id="${escapeHtml(activeNpcOutfit.id)}" style="font-size:13px;color:#cc5555;">
                            <i class="fa-solid fa-trash"></i>
                        </div>
                    </div>
                    <div id="npc_outfit_status_${i}" style="display:none;font-size:12px;margin-top:4px;"></div>
                </div>
            ` : ''}
        `;

        expandBtn.addEventListener('click', () => {
            const isExpanded = expandBtn.dataset.expanded === 'true';
            expandBtn.dataset.expanded = !isExpanded;
            detailsPanel.style.display = isExpanded ? 'none' : 'block';
            expandBtn.querySelector('i').classList.toggle('fa-chevron-down', isExpanded);
            expandBtn.querySelector('i').classList.toggle('fa-chevron-up', !isExpanded);
        });

        detailsPanel.querySelector('.npc-aliases-input')?.addEventListener('change', (e) => {
            settings.npcReferences[i].aliases = splitNameList(e.target.value);
            saveSettings();
            renderNpcList();
        });

        detailsPanel.querySelector('.npc-aliases-generate')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const target = settings.npcReferences[i];
            const input = detailsPanel.querySelector('.npc-aliases-input');
            runNameGenerationButton(e.currentTarget, async () => {
                const names = await generateNameVariants(target?.name, splitNameList(input?.value || ''), '');
                target.aliases = names;
                if (input) input.value = names.join(', ');
                saveSettings();
                toastr.success(names.join(', ') || 'Новых вариантов нет', `Имена: ${target.name}`, { timeOut: 6000 });
            });
        });

        const npcAppearanceFormat = () => {
            ensureNpcDefaults(npc);
            return npc.appearanceFormat || getNpcDescFormat(settings);
        };
        const npcAppearanceInput = detailsPanel.querySelector('.npc-appearance-input');
        detailsPanel.querySelectorAll('.npc-appearance-format').forEach(button => button.addEventListener('click', () => {
            const nextFormat = button.dataset.format === 'novelai' ? 'novelai' : 'banana';
            const currentFormat = npcAppearanceFormat();
            if (npcAppearanceInput) {
                npc.appearances[currentFormat] = npcAppearanceInput.value;
                npc.appearance = pickDescription(npc.appearances, imageApiDescFormat(settings), true);
            }
            npc.appearanceFormat = nextFormat;
            if (npcAppearanceInput) npcAppearanceInput.value = pickDescription(npc.appearances, nextFormat, true);
            detailsPanel.querySelectorAll('.npc-appearance-format').forEach(item => {
                item.style.opacity = item.dataset.format === nextFormat ? '1' : '.55';
            });
            saveSettings();
        }));
        npcAppearanceInput?.addEventListener('blur', (e) => {
            const format = npcAppearanceFormat();
            npc.appearances[format] = e.target.value;
            npc.appearance = pickDescription(npc.appearances, imageApiDescFormat(settings), true);
            saveSettings();
        });

        detailsPanel.querySelector('.npc-appearance-save')?.addEventListener('click', () => {
            const textarea = detailsPanel.querySelector('.npc-appearance-input');
            const format = npcAppearanceFormat();
            npc.appearances[format] = textarea?.value || '';
            npc.appearance = pickDescription(npc.appearances, imageApiDescFormat(settings), true);
            saveSettings();
            toastr.success('Описание внешности сохранено');
        });

        detailsPanel.querySelector('.npc-appearance-generate')?.addEventListener('click', async (e) => {
            const btn = e.currentTarget;
            const statusEl = document.getElementById(`npc_appearance_status_${i}`);
            const textarea = detailsPanel.querySelector('.npc-appearance-input');

            btn.classList.add('disabled');
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Генерация...';
            if (statusEl) {
                statusEl.style.display = 'block';
                statusEl.textContent = 'Анализ изображения NPC...';
                statusEl.style.color = '#aaa';
            }

            try {
                const format = npcAppearanceFormat();
                const desc = await generateNpcAppearanceDescription(i, format);
                textarea.value = desc;
                npc.appearances[format] = desc;
                npc.appearance = pickDescription(npc.appearances, imageApiDescFormat(settings), true);
                saveSettings();
                if (statusEl) {
                    statusEl.textContent = 'Описание внешности сгенерировано!';
                    statusEl.style.color = '#8f8';
                }
                toastr.success('Внешность NPC сгенерирована');
            } catch (error) {
                if (statusEl) {
                    statusEl.textContent = `Ошибка: ${error.message}`;
                    statusEl.style.color = '#f88';
                }
                toastr.error(`Ошибка: ${error.message}`);
            } finally {
                btn.classList.remove('disabled');
                btn.innerHTML = '<i class="fa-solid fa-robot"></i> Сгенерировать';
                setTimeout(() => { if (statusEl) statusEl.style.display = 'none'; }, 5000);
            }
        });

        detailsPanel.querySelector('.npc-outfit-add')?.addEventListener('click', () => {
            const fileInput = document.createElement('input');
            fileInput.type = 'file';
            fileInput.accept = 'image/*';
            fileInput.addEventListener('change', async (e) => {
                const file = e.target.files[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onloadend = async () => {
                    const resized = await resizeImageBase64(reader.result.split(',')[1], 512);
                    const nameInput = detailsPanel.querySelector('.npc-outfit-name');
                    const name = nameInput?.value?.trim() || file.name.replace(/\.[^.]+$/, '') || 'Outfit';
                    addNpcOutfit(i, name, resized);
                    renderNpcList();
                    toastr.success(`Наряд "${name}" добавлен для ${npc.name}`);
                };
                reader.readAsDataURL(file);
            });
            fileInput.click();
        });

        detailsPanel.querySelectorAll('.npc-outfit-card').forEach(el => {
            el.addEventListener('click', () => {
                setActiveNpcOutfit(i, el.dataset.outfitId);
                renderNpcList();
            });
        });

        detailsPanel.querySelector('.npc-outfit-description')?.addEventListener('blur', (e) => {
            updateNpcOutfitDescription(i, e.target.dataset.outfitId, e.target.value);
        });

        detailsPanel.querySelector('.npc-outfit-save')?.addEventListener('click', () => {
            const textarea = detailsPanel.querySelector('.npc-outfit-description');
            if (!textarea) return;
            updateNpcOutfitDescription(i, textarea.dataset.outfitId, textarea.value);
            toastr.success('Описание наряда сохранено');
        });

        detailsPanel.querySelector('.npc-outfit-clear')?.addEventListener('click', () => {
            const textarea = detailsPanel.querySelector('.npc-outfit-description');
            if (!textarea) return;
            textarea.value = '';
            updateNpcOutfitDescription(i, textarea.dataset.outfitId, '');
            toastr.info('Описание наряда очищено');
            renderNpcList();
        });

        detailsPanel.querySelector('.npc-outfit-delete')?.addEventListener('click', () => {
            const outfitId = detailsPanel.querySelector('.npc-outfit-description')?.dataset.outfitId;
            if (!outfitId) return;
            removeNpcOutfit(i, outfitId);
            renderNpcList();
            toastr.info('Наряд удалён');
        });

        detailsPanel.querySelector('.npc-outfit-generate')?.addEventListener('click', async (e) => {
            const btn = e.currentTarget;
            const outfitId = btn.dataset.outfitId;
            const statusEl = document.getElementById(`npc_outfit_status_${i}`);
            const textarea = detailsPanel.querySelector('.npc-outfit-description');

            btn.classList.add('disabled');
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Генерация...';
            if (statusEl) {
                statusEl.style.display = 'block';
                statusEl.textContent = 'Анализ изображения наряда...';
                statusEl.style.color = '#aaa';
            }

            try {
                const desc = await generateNpcOutfitDescription(i, outfitId);
                if (textarea) textarea.value = desc;
                updateNpcOutfitDescription(i, outfitId, desc);
                if (statusEl) {
                    statusEl.textContent = 'Описание наряда сгенерировано!';
                    statusEl.style.color = '#8f8';
                }
                toastr.success('Описание наряда NPC сгенерировано');
                renderNpcList();
            } catch (error) {
                if (statusEl) {
                    statusEl.textContent = `Ошибка: ${error.message}`;
                    statusEl.style.color = '#f88';
                }
                toastr.error(`Ошибка: ${error.message}`);
            } finally {
                btn.classList.remove('disabled');
                btn.innerHTML = '<i class="fa-solid fa-robot"></i> Сгенерировать';
                setTimeout(() => { if (statusEl) statusEl.style.display = 'none'; }, 5000);
            }
        });

        card.appendChild(headerRow);
        card.appendChild(detailsPanel);
        const groupId = settings.npcFolders.some(folder => folder.id === npc.folderId) ? npc.folderId : '';
        const group = groups.get(groupId);
        if (group) group.body.appendChild(card);
    }
    for (const folder of settings.npcFolders) {
        const group = groups.get(folder.id);
        const folderNpcs = settings.npcReferences.filter(npc => npc.folderId === folder.id);
        if (group?.folderCount) group.folderCount.textContent = `${folderNpcs.length}`;
    }
    const unfiledCount = settings.npcReferences.filter(npc => !settings.npcFolders.some(folder => folder.id === npc.folderId)).length;
    unfiledCountLabel.textContent = `${unfiledCount}`;
    unfiledSection.style.display = unfiledCount ? 'block' : 'none';
    applyNpcListSearch(container, npcSearchQuery);
}

// ============================================================
// UI: WARDROBE GRID & DESCRIPTION PANEL
// ============================================================

function getCropRectangle(start, end, width, height) {
    const clamp = (value, max) => Math.max(0, Math.min(max, Math.round(value)));
    const x1 = clamp(start.x, width), y1 = clamp(start.y, height);
    const x2 = clamp(end.x, width), y2 = clamp(end.y, height);
    return { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) };
}

/** Keep clicks inside our own popups from reaching SillyTavern's "click outside closes drawer" handler. */
function shieldFromDrawerAutoClose(element) {
    for (const type of ['mousedown', 'mouseup', 'click', 'touchstart', 'touchend', 'pointerup']) {
        element.addEventListener(type, event => event.stopPropagation());
    }
}

// Returns null on cancel; the caller saves only after explicit confirmation.
function openReferenceImageEditor(imageData, title = 'Просмотр и обрезка') {
    return new Promise(resolve => {
        const previousFocus = document.activeElement;
        const dialog = document.createElement('dialog');
        dialog.className = 'iig-image-editor';
        dialog.innerHTML = `
            <h3></h3>
            <p>Выделите область мышью или пальцем. Без выделения сохранится всё изображение.</p>
            <div class="iig-crop-stage"><img alt="Изображение для обрезки" draggable="false"><div class="iig-crop-selection" hidden></div></div>
            <p class="iig-crop-status" role="status">Загрузка изображения…</p>
            <div class="iig-image-editor-actions">
                <button type="button" class="menu_button" data-action="reset">Сбросить область</button>
                <button type="button" class="menu_button" data-action="save" disabled>Сохранить</button>
                <button type="button" class="menu_button" data-action="cancel">Закрыть без сохранения</button>
            </div>`;
        dialog.querySelector('h3').textContent = title;
        const img = dialog.querySelector('img');
        const stage = dialog.querySelector('.iig-crop-stage');
        const selection = dialog.querySelector('.iig-crop-selection');
        const status = dialog.querySelector('.iig-crop-status');
        const save = dialog.querySelector('[data-action="save"]');
        let start = null, crop = null, pointerId = null;
        const finish = result => {
            dialog.close();
            dialog.remove();
            previousFocus?.focus();
            resolve(result);
        };
        const reset = () => {
            crop = null;
            selection.hidden = true;
            status.textContent = `${img.naturalWidth} × ${img.naturalHeight} — всё изображение`;
            save.textContent = 'Сохранить без обрезки';
        };
        const point = event => {
            const rect = img.getBoundingClientRect();
            return {
                x: (event.clientX - rect.left) * img.naturalWidth / rect.width,
                y: (event.clientY - rect.top) * img.naturalHeight / rect.height
            };
        };
        const update = event => {
            crop = getCropRectangle(start, point(event), img.naturalWidth, img.naturalHeight);
            selection.hidden = false;
            selection.style.left = `${crop.x / img.naturalWidth * 100}%`;
            selection.style.top = `${crop.y / img.naturalHeight * 100}%`;
            selection.style.width = `${crop.width / img.naturalWidth * 100}%`;
            selection.style.height = `${crop.height / img.naturalHeight * 100}%`;
            status.textContent = `${crop.width} × ${crop.height}`;
            save.textContent = 'Обрезать и сохранить';
        };
        stage.addEventListener('pointerdown', event => {
            if (save.disabled || (event.pointerType === 'mouse' && event.button !== 0) || pointerId !== null) return;
            event.preventDefault();
            pointerId = event.pointerId;
            start = point(event);
            stage.setPointerCapture(pointerId);
            update(event);
        });
        stage.addEventListener('pointermove', event => {
            if (event.pointerId === pointerId) update(event);
        });
        stage.addEventListener('pointerup', event => {
            if (event.pointerId !== pointerId) return;
            update(event);
            stage.releasePointerCapture(pointerId);
            pointerId = null;
            if (crop.width < 2 || crop.height < 2) reset();
        });
        stage.addEventListener('pointercancel', () => { pointerId = null; reset(); });
        dialog.querySelector('[data-action="reset"]').addEventListener('click', reset);
        dialog.querySelector('[data-action="cancel"]').addEventListener('click', () => finish(null));
        dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
        dialog.addEventListener('keydown', event => event.stopPropagation());
        // SillyTavern closes an open (unpinned) top drawer — e.g. the Extensions panel — on any
        // mousedown/mouseup/touch outside it. The editor is mounted outside the drawer, so without this
        // pressing «Сохранить» closed the whole extension settings panel.
        shieldFromDrawerAutoClose(dialog);
        save.addEventListener('click', () => {
            try {
                if (!crop) { finish(imageData); return; }
                if (crop.width < 2 || crop.height < 2) return;
                const canvas = document.createElement('canvas');
                canvas.width = crop.width;
                canvas.height = crop.height;
                canvas.getContext('2d').drawImage(img, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
                finish(canvas.toDataURL('image/png').split(',')[1]);
            } catch (error) {
                status.textContent = `Не удалось обрезать изображение: ${error.message}`;
            }
        });
        img.onload = () => { save.disabled = false; reset(); };
        img.onerror = () => { status.textContent = 'Не удалось открыть изображение. Выберите другой файл.'; };
        // Mount inside the wardrobe modal when it is open, so the editor belongs to that window.
        // Overlay click handler checks e.target === overlay, and keydown is stopped above,
        // so interacting with the editor never closes the wardrobe.
        const host = (typeof iigWardrobeModal !== 'undefined' && iigWardrobeModal?.isConnected)
            ? (iigWardrobeModal.querySelector('#iig-wardrobe-modal') || iigWardrobeModal)
            : document.body;
        host.appendChild(dialog);
        dialog.showModal();
        img.src = `data:${detectMimeType(imageData)};base64,${imageData}`;
    });
}

async function editSavedReferenceImage(item, render) {
    if (!await ensureItemImageLoaded(item)) {
        toastr.error('Файл картинки не найден', 'Гардероб');
        return;
    }
    return openReferenceImageEditor(item.imageData, item.name).then(async edited => {
        if (edited === null || edited === item.imageData) return;
        setItemImage(item, await resizeImageBase64(edited, 512));
        saveSettings();
        render();
        renderQuickWardrobeList();
        toastr.success('Изображение обрезано и сохранено');
    });
}

/**
 * Settings-grid card for wardrobe / hairstyle items.
 * Layout: image (click = select/take off) → name → action row (crop, delete).
 * Nothing is overlaid on the image except the "active" check mark.
 */
function buildReferenceCard({ item, isActive, onSelect, onDelete, rerender }) {
    const card = document.createElement('div');
    card.className = `iig-ref-card${isActive ? ' iig-ref-card-active' : ''}`;

    const media = document.createElement('button');
    media.type = 'button';
    media.className = 'iig-ref-card-img';
    const actionLabel = isActive ? 'Снять' : 'Выбрать';
    media.title = actionLabel;
    media.setAttribute('aria-pressed', String(isActive));
    media.setAttribute('aria-label', `${actionLabel}: ${item.name}`);
    if (hasItemImage(item)) {
        const img = document.createElement('img');
        img.src = itemImageSrc(item);
        img.alt = '';
        media.appendChild(img);
    } else {
        media.innerHTML = renderItemCardMedia(item, item?.cardVisual?.kind || 'outfit', true);
    }
    if (isActive) {
        const check = document.createElement('span');
        check.className = 'iig-ref-card-check';
        check.setAttribute('aria-hidden', 'true');
        check.innerHTML = '<i class="fa-solid fa-check"></i>';
        media.appendChild(check);
    }
    media.addEventListener('click', onSelect);
    card.appendChild(media);

    const name = document.createElement('div');
    name.className = 'iig-ref-card-name';
    name.title = item.name;
    if (item.description) {
        const descIcon = document.createElement('i');
        descIcon.className = 'fa-solid fa-file-lines';
        descIcon.title = 'Есть описание';
        name.appendChild(descIcon);
    }
    name.appendChild(document.createTextNode(item.name));
    card.appendChild(name);

    const actions = document.createElement('div');
    actions.className = 'iig-ref-card-actions';
    if (hasItemImage(item)) {
        const crop = document.createElement('button');
        crop.type = 'button';
        crop.className = 'iig-ref-card-btn';
        crop.title = 'Открыть / обрезать';
        crop.setAttribute('aria-label', `Открыть или обрезать: ${item.name}`);
        crop.innerHTML = '<i class="fa-solid fa-crop-simple" aria-hidden="true"></i>';
        crop.addEventListener('click', () => editSavedReferenceImage(item, rerender));
        actions.appendChild(crop);
    }
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'iig-ref-card-btn iig-ref-card-btn-danger';
    del.title = 'Удалить';
    del.setAttribute('aria-label', `Удалить: ${item.name}`);
    del.innerHTML = '<i class="fa-solid fa-trash" aria-hidden="true"></i>';
    del.addEventListener('click', () => {
        if (confirm(`Удалить «${item.name}»?`)) onDelete();
    });
    actions.appendChild(del);
    card.appendChild(actions);

    return card;
}

function bindReferenceUpload(kind, target) {
    const fileInput = document.getElementById(`iig_${kind}_${target}_file`);
    const nameInput = document.getElementById(`iig_${kind}_${target}_name`);
    const render = () => {
        if (kind === 'wardrobe') renderWardrobeGrid(target);
        else if (kind === 'hairstyle') renderHairstyleGrid(target);
        else renderCosmeticGrid(kind, target);
        updateFloatingButtonBadge();
    };
    const defaultTextName = { wardrobe: 'Текстовый наряд', hairstyle: 'Своя причёска', makeup: 'Свой макияж', accessory: 'Свой аксессуар' };
    const defaultImgName = { wardrobe: 'Outfit', hairstyle: 'Hairstyle', makeup: 'Makeup', accessory: 'Accessory' };
    const addFn = (name, img, extra = {}) => {
        if (kind === 'wardrobe') return addWardrobeItem(name, img, target, 'full', extra);
        if (kind === 'hairstyle') return addHairstyleItem(name, img, target, extra);
        if (kind === 'makeup') return addMakeupItem(name, img, target, extra);
        return addAccessoryItem(name, img, target, extra);
    };
    const activateFn = item => {
        if (kind === 'wardrobe') setActiveWardrobe(item.id, target);
        else if (kind === 'hairstyle') setActiveHairstyle(item.id, target);
        else if (kind === 'makeup') setActiveMakeup(item.id, target);
        else toggleActiveAccessory(item.id, target);
    };
    document.getElementById(`iig_${kind}_${target}_add`)?.addEventListener('click', () => fileInput?.click());
    document.getElementById(`iig_${kind}_${target}_text`)?.addEventListener('click', async () => {
        const result = await openTextWardrobeItemDialog(kind, { defaultName: nameInput?.value?.trim() || '' });
        if (!result) return;
        const extra = { ...(result.cardVisual ? { cardVisual: result.cardVisual } : {}) };
        const item = addFn(result.name || defaultTextName[kind] || 'Элемент', null, extra);
        if (result.description) {
            if (kind === 'wardrobe') updateWardrobeItemDescription(item.id, result.description);
            else if (kind === 'hairstyle') updateHairstyleItemDescription(item.id, result.description);
            else if (kind === 'makeup') updateMakeupItemDescription(item.id, result.description);
            else updateAccessoryItemDescription(item.id, result.description);
        }
        activateFn(item);
        if (nameInput) nameInput.value = '';
        render();
        renderQuickWardrobeList();
        saveSettings();
    });
    fileInput?.addEventListener('change', async () => {
        const files = [...(fileInput.files || [])];
        if (!files.length) return;
        const added = [];
        try {
            // One picture: the crop editor first. Several: added as they are (no editor per picture).
            const single = files.length === 1;
            for (const file of files) {
                try {
                    const original = await readLibraryFileAsBase64(file);
                    const edited = single ? await openReferenceImageEditor(original, 'Просмотр и обрезка перед добавлением') : original;
                    if (edited === null) continue;
                    const resized = await resizeImageBase64(edited, 512);
                    const fileName = file.name.replace(/\.[^.]+$/, '').trim();
                    const name = (single && nameInput?.value?.trim()) || fileName || defaultImgName[kind] || 'Item';
                    added.push(addFn(name, resized));
                } catch (error) { toastr.error(`Не удалось добавить «${file.name}»: ${error.message}`); }
            }
            if (!added.length) return;
            if (nameInput) nameInput.value = '';
            render();
            renderQuickWardrobeList();
            saveSettings();
            if (files.length > 1) toastr.success(`Добавлено: ${added.length}`, 'Гардероб');
            if (kind === 'wardrobe') autoDescribeWardrobeItems(added);
        } finally { fileInput.value = ''; }
    });
}

function renderWardrobeGrid(target) {
    const settings = getSettings();
    const containerId = `iig_wardrobe_${target}`;
    const container = document.getElementById(containerId);
    if (!container) return;

    const items = settings.wardrobeItems.filter(i => i.target === target);
    const activeId = settings[target === 'char' ? 'activeWardrobeChar' : 'activeWardrobeUser'];

    if (items.length === 0) {
        container.innerHTML = '<div style="color:#5a5252;font-size:13px;padding:8px 0;">Нет одежды. Нажмите + чтобы добавить.</div>';
        renderWardrobeDescriptionPanel(target);
        return;
    }

    container.innerHTML = '';
    container.style.cssText = '';
    container.classList.add('iig-ref-grid');

    for (const item of items) {
        container.appendChild(buildReferenceCard({
            item,
            isActive: item.id === activeId,
            onSelect: () => { setActiveWardrobe(item.id, target); renderWardrobeGrid(target); updateFloatingButtonBadge(); },
            onDelete: () => { removeWardrobeItem(item.id); renderWardrobeGrid(target); updateFloatingButtonBadge(); saveSettings(); toastr.info('Одежда удалена'); },
            rerender: () => renderWardrobeGrid(target),
        }));
    }

    renderWardrobeDescriptionPanel(target);
}

function renderWardrobeDescriptionPanel(target) {
    const panelId = `iig_wardrobe_desc_${target}`;
    let panel = document.getElementById(panelId);

    if (!panel) {
        const grid = document.getElementById(`iig_wardrobe_${target}`);
        if (!grid) return;
        panel = document.createElement('div');
        panel.id = panelId;
        grid.parentNode.insertBefore(panel, grid.nextSibling);
    }

    const activeItem = getActiveWardrobeItem(target);
    if (!activeItem) {
        panel.innerHTML = '';
        panel.style.display = 'none';
        return;
    }

    panel.style.display = 'block';
    panel.style.cssText = 'margin:8px 0;padding:8px;border:1px solid rgba(255,182,193,0.15);border-radius:8px;background:rgba(255,182,193,0.03);';
    panel.innerHTML = `
        <div class="iig-desc-head" style="font-size:13px;color:#e8e0e0;margin-bottom:4px;">
            <span><i class="fa-solid fa-shirt" style="margin-right:4px;"></i> Описание: <b>${escapeHtml(activeItem.name)}</b></span>
            ${descFormatSwitchHtml(getVisionDescFormat(), ensureItemDescriptions(activeItem).descriptions)}
        </div>
        <div class="flex-row" style="margin-bottom:4px;">
            <label for="iig_ward_category_${target}" style="font-size:13px;">Категория</label>
            <select id="iig_ward_category_${target}" class="flex1 iig-ward-category" data-wardrobe-id="${escapeHtml(activeItem.id)}">
                ${Object.entries(WARDROBE_CATEGORIES).map(([key, label]) => `<option value="${key}" ${(activeItem.category || 'full') === key ? 'selected' : ''}>${escapeHtml(label)}</option>`).join('')}
            </select>
        </div>
        <textarea class="text_pole" rows="3" style="width:100%;font-size:13px;resize:vertical;"
            placeholder="${hasItemImage(activeItem) ? 'Введите описание одежды вручную или сгенерируйте через AI...' : 'Введите описание одежды вручную...'}"
            data-wardrobe-id="${activeItem.id}">${escapeHtml(getItemDescription(activeItem, getVisionDescFormat(), false))}</textarea>
        <div style="display:flex;gap:6px;margin-top:4px;">
            ${hasItemImage(activeItem) ? `<div class="menu_button iig-ward-desc-generate" data-wardrobe-id="${activeItem.id}" style="flex:1;font-size:13px;">
                <i class="fa-solid fa-robot"></i> Сгенерировать
            </div>` : ''}
            <div class="menu_button iig-ward-desc-save" data-wardrobe-id="${activeItem.id}" style="flex:1;font-size:13px;">
                <i class="fa-solid fa-floppy-disk"></i> Сохранить
            </div>
            <div class="menu_button iig-ward-desc-clear" data-wardrobe-id="${activeItem.id}" style="font-size:13px;">
                <i class="fa-solid fa-eraser"></i>
            </div>
        </div>
        ${hasItemImage(activeItem) ? `<div id="iig_ward_desc_status_${target}" style="display:none;font-size:12px;margin-top:4px;"></div>` : ''}
    `;

    const textarea = panel.querySelector('textarea');
    bindDescFormatSwitch(panel, format => {
        setWardrobeDescFormat(format);
        renderWardrobeDescriptionPanel(target);
    });

    panel.querySelector('.iig-ward-category')?.addEventListener('change', event => {
        const settings = getSettings();
        const item = settings.wardrobeItems.find(i => i.id === event.target.dataset.wardrobeId);
        if (!item) return;
        item.category = event.target.value in WARDROBE_CATEGORIES ? event.target.value : 'full';
        saveSettings();
        renderQuickWardrobeList();
    });

    textarea?.addEventListener('blur', () => {
        updateWardrobeItemDescription(textarea.dataset.wardrobeId, textarea.value);
        saveSettings();
    });

    panel.querySelector('.iig-ward-desc-save')?.addEventListener('click', () => {
        updateWardrobeItemDescription(textarea.dataset.wardrobeId, textarea.value);
        toastr.success('Описание сохранено');
        renderWardrobeGrid(target);
        saveSettings();
    });

    panel.querySelector('.iig-ward-desc-clear')?.addEventListener('click', () => {
        textarea.value = '';
        updateWardrobeItemDescription(textarea.dataset.wardrobeId, '');
        toastr.info('Описание очищено');
        renderWardrobeGrid(target);
        saveSettings();
    });

    panel.querySelector('.iig-ward-desc-generate')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const itemId = btn.dataset.wardrobeId;
        const statusEl = document.getElementById(`iig_ward_desc_status_${target}`);

        btn.classList.add('disabled');
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Генерация...';
        if (statusEl) { statusEl.style.display = 'block'; statusEl.textContent = 'Отправка картинки vision-модели...'; statusEl.style.color = '#aaa'; }

        try {
            const desc = await generateWardrobeDescription(itemId);
            textarea.value = desc;
            updateWardrobeItemDescription(itemId, desc);
            if (statusEl) { statusEl.textContent = 'Описание сгенерировано!'; statusEl.style.color = '#8f8'; }
            toastr.success('Описание сгенерировано через AI');
            renderWardrobeGrid(target);
            saveSettings();
        } catch (error) {
            iigLog('ERROR', 'Failed to generate wardrobe description:', error);
            if (statusEl) { statusEl.textContent = `Ошибка: ${error.message}`; statusEl.style.color = '#f88'; }
            toastr.error(`Ошибка: ${error.message}`);
        } finally {
            btn.classList.remove('disabled');
            btn.innerHTML = '<i class="fa-solid fa-robot"></i> Сгенерировать';
            setTimeout(() => { if (statusEl) statusEl.style.display = 'none'; }, 5000);
        }
    });
}

// ============================================================
// UI: HAIRSTYLE GRID & DESCRIPTION PANEL
// ============================================================

function renderHairstyleGrid(target) {
    const settings = getSettings();
    const containerId = `iig_hairstyle_${target}`;
    const container = document.getElementById(containerId);
    if (!container) return;

    const items = (settings.hairstyleItems || []).filter(i => i.target === target);
    const activeId = settings[target === 'char' ? 'activeHairstyleChar' : 'activeHairstyleUser'];

    if (items.length === 0) {
        container.innerHTML = '<div style="color:#5a5252;font-size:13px;padding:8px 0;">Нет причёсок. Нажмите + чтобы добавить.</div>';
        renderHairstyleDescriptionPanel(target);
        return;
    }

    container.innerHTML = '';
    container.style.cssText = '';
    container.classList.add('iig-ref-grid');

    for (const item of items) {
        container.appendChild(buildReferenceCard({
            item,
            isActive: item.id === activeId,
            onSelect: () => { setActiveHairstyle(item.id, target); renderHairstyleGrid(target); },
            onDelete: () => { removeHairstyleItem(item.id); renderHairstyleGrid(target); toastr.info('Причёска удалена'); },
            rerender: () => renderHairstyleGrid(target),
        }));
    }

    renderHairstyleDescriptionPanel(target);
}

function renderHairstyleDescriptionPanel(target) {
    const panelId = `iig_hairstyle_desc_${target}`;
    let panel = document.getElementById(panelId);

    if (!panel) {
        const grid = document.getElementById(`iig_hairstyle_${target}`);
        if (!grid) return;
        panel = document.createElement('div');
        panel.id = panelId;
        grid.parentNode.insertBefore(panel, grid.nextSibling);
    }

    const activeItem = getActiveHairstyleItem(target);
    if (!activeItem) {
        panel.innerHTML = '';
        panel.style.display = 'none';
        return;
    }

    panel.style.display = 'block';
    panel.style.cssText = 'margin:8px 0;padding:8px;border:1px solid rgba(255,182,193,0.15);border-radius:8px;background:rgba(255,182,193,0.03);';
    panel.innerHTML = `
        <div class="iig-desc-head" style="font-size:13px;color:#e8e0e0;margin-bottom:4px;">
            <span><i class="fa-solid fa-scissors" style="margin-right:4px;"></i> Описание: <b>${escapeHtml(activeItem.name)}</b></span>
            ${descFormatSwitchHtml(getVisionDescFormat(), ensureItemDescriptions(activeItem).descriptions)}
        </div>
        <textarea class="text_pole" rows="3" style="width:100%;font-size:13px;resize:vertical;"
            placeholder="${hasItemImage(activeItem) ? 'Введите описание причёски вручную или сгенерируйте через AI...' : 'Введите описание причёски вручную...'}"
            data-hairstyle-id="${activeItem.id}">${escapeHtml(getItemDescription(activeItem, getVisionDescFormat(), false))}</textarea>
        <div style="display:flex;gap:6px;margin-top:4px;">
            ${hasItemImage(activeItem) ? `<div class="menu_button iig-hair-desc-generate" data-hairstyle-id="${activeItem.id}" style="flex:1;font-size:13px;">
                <i class="fa-solid fa-robot"></i> Сгенерировать
            </div>` : ''}
            <div class="menu_button iig-hair-desc-save" data-hairstyle-id="${activeItem.id}" style="flex:1;font-size:13px;">
                <i class="fa-solid fa-floppy-disk"></i> Сохранить
            </div>
            <div class="menu_button iig-hair-desc-clear" data-hairstyle-id="${activeItem.id}" style="font-size:13px;">
                <i class="fa-solid fa-eraser"></i>
            </div>
        </div>
        ${hasItemImage(activeItem) ? `<div id="iig_hair_desc_status_${target}" style="display:none;font-size:12px;margin-top:4px;"></div>` : ''}
    `;

    const textarea = panel.querySelector('textarea');
    bindDescFormatSwitch(panel, format => {
        setWardrobeDescFormat(format);
        renderHairstyleDescriptionPanel(target);
    });

    textarea?.addEventListener('blur', () => {
        updateHairstyleItemDescription(textarea.dataset.hairstyleId, textarea.value);
    });

    panel.querySelector('.iig-hair-desc-save')?.addEventListener('click', () => {
        updateHairstyleItemDescription(textarea.dataset.hairstyleId, textarea.value);
        toastr.success('Описание сохранено');
        renderHairstyleGrid(target);
    });

    panel.querySelector('.iig-hair-desc-clear')?.addEventListener('click', () => {
        textarea.value = '';
        updateHairstyleItemDescription(textarea.dataset.hairstyleId, '');
        toastr.info('Описание очищено');
        renderHairstyleGrid(target);
    });

    panel.querySelector('.iig-hair-desc-generate')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const itemId = btn.dataset.hairstyleId;
        const statusEl = document.getElementById(`iig_hair_desc_status_${target}`);

        btn.classList.add('disabled');
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Генерация...';
        if (statusEl) { statusEl.style.display = 'block'; statusEl.textContent = 'Отправка картинки vision-модели...'; statusEl.style.color = '#aaa'; }

        try {
            const desc = await generateHairstyleDescription(itemId);
            textarea.value = desc;
            updateHairstyleItemDescription(itemId, desc);
            if (statusEl) { statusEl.textContent = 'Описание сгенерировано!'; statusEl.style.color = '#8f8'; }
            toastr.success('Описание сгенерировано через AI');
            renderHairstyleGrid(target);
        } catch (error) {
            iigLog('ERROR', 'Failed to generate hairstyle description:', error);
            if (statusEl) { statusEl.textContent = `Ошибка: ${error.message}`; statusEl.style.color = '#f88'; }
            toastr.error(`Ошибка: ${error.message}`);
        } finally {
            btn.classList.remove('disabled');
            btn.innerHTML = '<i class="fa-solid fa-robot"></i> Сгенерировать';
            setTimeout(() => { if (statusEl) statusEl.style.display = 'none'; }, 5000);
        }
    });
}

// ============================================================
// UI: MAKEUP & ACCESSORY GRIDS & DESCRIPTION PANELS
// ============================================================

const iigSettingsSelectedAccessory = { char: null, user: null };

function renderCosmeticGrid(kind, target) {
    const settings = getSettings();
    const isMakeup = kind === 'makeup';
    const container = document.getElementById(`iig_${kind}_${target}`);
    if (!container) return;

    const list = isMakeup ? (settings.makeupItems || []) : (settings.accessoryItems || []);
    const items = list.filter(i => i.target === target);
    const activeIds = new Set(isMakeup
        ? [settings[target === 'char' ? 'activeMakeupChar' : 'activeMakeupUser']].filter(Boolean)
        : (settings[target === 'char' ? 'activeAccessoriesChar' : 'activeAccessoriesUser'] || []));

    if (items.length === 0) {
        container.innerHTML = `<div style="color:#5a5252;font-size:13px;padding:8px 0;">Нет ${isMakeup ? 'макияжей' : 'аксессуаров'}. Нажмите + чтобы добавить.</div>`;
        renderCosmeticDescriptionPanel(kind, target);
        return;
    }

    container.innerHTML = '';
    container.style.cssText = '';
    container.classList.add('iig-ref-grid');

    for (const item of items) {
        container.appendChild(buildReferenceCard({
            item,
            isActive: activeIds.has(item.id),
            onSelect: () => {
                if (isMakeup) setActiveMakeup(item.id, target);
                else if (toggleActiveAccessory(item.id, target)) iigSettingsSelectedAccessory[target] = item.id;
                renderCosmeticGrid(kind, target);
                updateFloatingButtonBadge();
            },
            onDelete: () => {
                if (isMakeup) removeMakeupItem(item.id);
                else removeAccessoryItem(item.id);
                renderCosmeticGrid(kind, target);
                updateFloatingButtonBadge();
                toastr.info(isMakeup ? 'Макияж удалён' : 'Аксессуар удалён');
            },
            rerender: () => renderCosmeticGrid(kind, target),
        }));
    }

    renderCosmeticDescriptionPanel(kind, target);
}

function renderCosmeticDescriptionPanel(kind, target) {
    const isMakeup = kind === 'makeup';
    const panelId = `iig_${kind}_desc_${target}`;
    let panel = document.getElementById(panelId);

    if (!panel) {
        const grid = document.getElementById(`iig_${kind}_${target}`);
        if (!grid) return;
        panel = document.createElement('div');
        panel.id = panelId;
        grid.parentNode.insertBefore(panel, grid.nextSibling);
    }

    let activeItem = null;
    if (isMakeup) {
        activeItem = getActiveMakeupItem(target);
    } else {
        const activeList = getActiveAccessoryItems(target);
        activeItem = activeList.find(i => i.id === iigSettingsSelectedAccessory[target]) || activeList[activeList.length - 1] || null;
    }
    if (!activeItem) {
        panel.innerHTML = '';
        panel.style.display = 'none';
        return;
    }

    panel.style.display = 'block';
    panel.style.cssText = 'margin:8px 0;padding:8px;border:1px solid rgba(255,182,193,0.15);border-radius:8px;background:rgba(255,182,193,0.03);';
    const icon = isMakeup ? 'fa-paintbrush' : 'fa-gem';
    const descPair = ensureItemDescriptions(activeItem).descriptions;
    const activeChips = !isMakeup ? getActiveAccessoryItems(target) : [];
    panel.innerHTML = `
        ${activeChips.length > 1 ? `<div class="iig-active-chips">${activeChips.map(acc => `<button type="button" class="iig-wardrobe-tag${acc.id === activeItem.id ? ' is-active' : ''} iig-cosmetic-chip" data-id="${escapeHtml(acc.id)}">${escapeHtml(acc.name)}</button>`).join('')}</div>` : ''}
        <div class="iig-desc-head" style="font-size:13px;color:#e8e0e0;margin-bottom:4px;">
            <span><i class="fa-solid ${icon}" style="margin-right:4px;"></i> Описание: <b>${escapeHtml(activeItem.name)}</b></span>
            ${descFormatSwitchHtml(getVisionDescFormat(), descPair)}
        </div>
        <textarea class="text_pole" rows="3" style="width:100%;font-size:13px;resize:vertical;"
            placeholder="${isMakeup ? 'Теги или описание макияжа (без цвета глаз и кожи)...' : 'Теги или описание аксессуара (без текстур)...'}"
            data-cosmetic-id="${escapeHtml(activeItem.id)}">${escapeHtml(getItemDescription(activeItem, getVisionDescFormat(), false))}</textarea>
        <div style="display:flex;gap:6px;margin-top:4px;">
            ${hasItemImage(activeItem) ? `<div class="menu_button iig-cosmetic-desc-generate" data-cosmetic-id="${escapeHtml(activeItem.id)}" style="flex:1;font-size:13px;"><i class="fa-solid fa-robot"></i> Сгенерировать</div>` : ''}
            <div class="menu_button iig-cosmetic-desc-save" data-cosmetic-id="${escapeHtml(activeItem.id)}" style="flex:1;font-size:13px;"><i class="fa-solid fa-floppy-disk"></i> Сохранить</div>
            <div class="menu_button iig-cosmetic-desc-clear" data-cosmetic-id="${escapeHtml(activeItem.id)}" style="font-size:13px;"><i class="fa-solid fa-eraser"></i></div>
        </div>
        <div id="iig_${kind}_desc_status_${target}" style="display:none;font-size:12px;margin-top:4px;"></div>
    `;

    panel.querySelectorAll('.iig-cosmetic-chip').forEach(btn => btn.addEventListener('click', () => {
        iigSettingsSelectedAccessory[target] = btn.dataset.id;
        renderCosmeticDescriptionPanel(kind, target);
    }));

    const updateDesc = (id, val) => isMakeup ? updateMakeupItemDescription(id, val) : updateAccessoryItemDescription(id, val);
    const textarea = panel.querySelector('textarea');
    bindDescFormatSwitch(panel, format => {
        setWardrobeDescFormat(format);
        renderCosmeticDescriptionPanel(kind, target);
    });
    textarea?.addEventListener('blur', () => { updateDesc(textarea.dataset.cosmeticId, textarea.value); });
    panel.querySelector('.iig-cosmetic-desc-save')?.addEventListener('click', () => {
        updateDesc(textarea.dataset.cosmeticId, textarea.value);
        toastr.success('Описание сохранено');
        renderCosmeticGrid(kind, target);
    });
    panel.querySelector('.iig-cosmetic-desc-clear')?.addEventListener('click', () => {
        textarea.value = '';
        updateDesc(textarea.dataset.cosmeticId, '');
        toastr.info('Описание очищено');
        renderCosmeticGrid(kind, target);
    });
    panel.querySelector('.iig-cosmetic-desc-generate')?.addEventListener('click', async e => {
        const btn = e.currentTarget;
        const itemId = btn.dataset.cosmeticId;
        const statusEl = document.getElementById(`iig_${kind}_desc_status_${target}`);
        btn.classList.add('disabled');
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> Генерация...';
        if (statusEl) { statusEl.style.display = 'block'; statusEl.textContent = 'Отправка картинки vision-модели...'; statusEl.style.color = '#aaa'; }
        try {
            const desc = isMakeup ? await generateMakeupDescription(itemId) : await generateAccessoryDescription(itemId);
            textarea.value = desc;
            updateDesc(itemId, desc);
            if (statusEl) { statusEl.textContent = 'Описание сгенерировано!'; statusEl.style.color = '#8f8'; }
            toastr.success('Описание сгенерировано через AI');
            renderCosmeticGrid(kind, target);
        } catch (error) {
            if (statusEl) { statusEl.textContent = `Ошибка: ${error.message}`; statusEl.style.color = '#f88'; }
            toastr.error(`Ошибка: ${error.message}`);
        } finally {
            btn.classList.remove('disabled');
            btn.innerHTML = '<i class="fa-solid fa-robot"></i> Сгенерировать';
            setTimeout(() => { if (statusEl) statusEl.style.display = 'none'; }, 5000);
        }
    });
}

// ============================================================
// UI: AVATAR DROPDOWN
// ============================================================

function formatStylePresetLabel(preset) {
    if (!preset) return '';
    const model = preset.apiType === 'naistera'
        ? preset.naisteraModel
        : ['novelai', 'novelai-direct'].includes(preset.apiType)
            ? preset.novelaiModel
            : preset.model;
    const meta = [preset.apiType, model].filter(Boolean).join(' · ');
    return meta ? `${preset.name} (${meta})` : preset.name;
}

function openStyleDialog(renderContent) {
    return new Promise((resolve) => {
        const dialog = document.createElement('dialog');
        dialog.className = 'iig-style-dialog';
        shieldFromDrawerAutoClose(dialog);
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            if (dialog.open) dialog.close();
            dialog.remove();
            resolve(value);
        };
        dialog.addEventListener('cancel', (e) => {
            e.preventDefault();
            finish(null);
        });
        dialog.addEventListener('click', (e) => {
            if (e.target === dialog) finish(null);
        });
        document.body.appendChild(dialog);
        renderContent(dialog, finish);
        dialog.showModal();
    });
}

function openStylePresetBindDialog(styleName) {
    return openStyleDialog((dialog, finish) => {
        const settings = getSettings();
        const presets = Array.isArray(settings.apiPresets) ? settings.apiPresets : [];
        const renderAsk = () => {
            dialog.innerHTML = `
                <div class="iig-style-dialog-box">
                    <h4><i class="fa-solid fa-plug"></i> Профиль подключения</h4>
                    <p class="iig-style-dialog-text">Привязать к стилю «<b>${escapeHtml(styleName)}</b>» профиль подключения?</p>
                    <div class="iig-style-dialog-actions">
                        <button type="button" class="menu_button iig-style-dialog-primary" data-act="yes">Да</button>
                        <button type="button" class="menu_button" data-act="no">Нет</button>
                    </div>
                </div>
            `;
            dialog.querySelector('[data-act="yes"]')?.addEventListener('click', renderPick);
            dialog.querySelector('[data-act="no"]')?.addEventListener('click', () => finish(''));
        };
        const renderPick = () => {
            if (presets.length > 0) {
                const defaultPresetId = presets.some(p => p.id === settings.activePresetId) ? settings.activePresetId : presets[0].id;
                dialog.innerHTML = `
                    <div class="iig-style-dialog-box">
                        <h4><i class="fa-solid fa-plug"></i> Выберите профиль подключения</h4>
                        <p class="iig-style-dialog-text">При включении стиля «<b>${escapeHtml(styleName)}</b>» выбранный профиль подключения применится автоматически:</p>
                        <select id="iig_style_bind_preset_select" class="text_pole">
                            ${presets.map(p => `<option value="${escapeHtml(p.id)}" ${p.id === defaultPresetId ? 'selected' : ''}>${escapeHtml(formatStylePresetLabel(p))}</option>`).join('')}
                        </select>
                        <div class="iig-style-dialog-actions">
                            <button type="button" class="menu_button iig-style-dialog-primary" data-act="bind">Привязать</button>
                            <button type="button" class="menu_button" data-act="skip">Без профиля</button>
                        </div>
                    </div>
                `;
                dialog.querySelector('[data-act="bind"]')?.addEventListener('click', () => {
                    const selectedId = dialog.querySelector('#iig_style_bind_preset_select')?.value || '';
                    finish(selectedId);
                });
                dialog.querySelector('[data-act="skip"]')?.addEventListener('click', () => finish(''));
            } else {
                dialog.innerHTML = `
                    <div class="iig-style-dialog-box">
                        <h4><i class="fa-solid fa-plug"></i> Нет сохранённых профилей</h4>
                        <p class="iig-style-dialog-text">Сохранённых профилей подключения пока нет. Можно сохранить текущие настройки API как новый профиль и сразу привязать его к стилю «<b>${escapeHtml(styleName)}</b>»:</p>
                        <input type="text" id="iig_style_new_preset_name" class="text_pole" value="${escapeHtml(styleName)}" placeholder="Название профиля подключения...">
                        <div class="iig-style-dialog-actions">
                            <button type="button" class="menu_button iig-style-dialog-primary" data-act="create">Сохранить текущий и привязать</button>
                            <button type="button" class="menu_button" data-act="skip">Без профиля</button>
                        </div>
                    </div>
                `;
                dialog.querySelector('[data-act="create"]')?.addEventListener('click', () => {
                    const presetName = dialog.querySelector('#iig_style_new_preset_name')?.value?.trim() || styleName;
                    const created = saveCurrentAsPreset(presetName);
                    renderPresetSelect();
                    finish(created.id);
                });
                dialog.querySelector('[data-act="skip"]')?.addEventListener('click', () => finish(''));
            }
        };
        renderAsk();
    }).then(result => result || '');
}

function openStyleEditDialog(item) {
    return openStyleDialog((dialog, finish) => {
        const presets = Array.isArray(getSettings().apiPresets) ? getSettings().apiPresets : [];
        dialog.innerHTML = `
            <div class="iig-style-dialog-box">
                <h4><i class="fa-solid fa-pen"></i> Редактировать стиль</h4>
                <label class="iig-style-dialog-field">
                    <span>Название</span>
                    <input type="text" id="iig_style_edit_name" class="text_pole" value="${escapeHtml(item.name || 'Style')}">
                </label>
                <label class="iig-style-dialog-field">
                    <span>Prompt стиля</span>
                    <textarea id="iig_style_edit_prompt" class="text_pole" rows="4">${escapeHtml(item.prompt || '')}</textarea>
                </label>
                <label class="iig-style-dialog-field">
                    <span>Негативный промпт (необязательно)</span>
                    <textarea id="iig_style_edit_negative" class="text_pole" rows="3" placeholder="Оставьте пустым, если стилю не нужен негатив...">${escapeHtml(item.negativePrompt || '')}</textarea>
                </label>
                <label class="iig-style-dialog-field">
                    <span>Профиль подключения</span>
                    <select id="iig_style_edit_preset" class="text_pole">
                        <option value="">— Не привязан —</option>
                        ${presets.map(p => `<option value="${escapeHtml(p.id)}" ${item.presetId === p.id ? 'selected' : ''}>${escapeHtml(formatStylePresetLabel(p))}</option>`).join('')}
                    </select>
                </label>
                <div class="iig-style-dialog-actions">
                    <button type="button" class="menu_button iig-style-dialog-primary" data-act="save">Сохранить</button>
                    <button type="button" class="menu_button" data-act="cancel">Отмена</button>
                </div>
            </div>
        `;
        dialog.querySelector('[data-act="save"]')?.addEventListener('click', () => {
            const name = dialog.querySelector('#iig_style_edit_name')?.value?.trim() || 'Style';
            const promptText = dialog.querySelector('#iig_style_edit_prompt')?.value?.trim() || '';
            const negativePrompt = dialog.querySelector('#iig_style_edit_negative')?.value?.trim() || '';
            const presetId = dialog.querySelector('#iig_style_edit_preset')?.value || '';
            finish({ name, prompt: promptText, negativePrompt, presetId });
        });
        dialog.querySelector('[data-act="cancel"]')?.addEventListener('click', () => finish(null));
    });
}

function renderStyleGallery() {
    const settings = getSettings();
    const container = document.getElementById('iig_style_gallery_grid');
    const activeInfo = document.getElementById('iig_style_gallery_active_info');
    if (!container) return;

    const items = settings.styleGalleryItems || [];
    const activeIds = settings.activeStyleIds || [];
    const presets = Array.isArray(settings.apiPresets) ? settings.apiPresets : [];
    if (activeInfo) {
        const activeItems = activeIds.map(id => items.find(i => i.id === id)).filter(Boolean);
        const hasDefault = Boolean(String(settings.defaultStyle || '').trim());
        activeInfo.textContent = activeItems.length > 0
            ? `Активны (${activeItems.length}): ${activeItems.map(i => i.name || 'Style').join(', ')}${hasDefault ? ' + Общий стиль' : ''}`
            : (hasDefault ? 'Включён только Общий стиль' : 'Активные стили не выбраны');
    }

    if (items.length === 0) {
        container.innerHTML = '<div class="iig-style-empty">Нет стилей. Добавьте карточку с prompt стиля и, при желании, негативом и профилем подключения.</div>';
        return;
    }

    container.innerHTML = items.map(item => {
        ensureStyleGalleryItemDefaults(item);
        const active = activeIds.includes(item.id);
        const hasNeg = Boolean(String(item.negativePrompt || '').trim());
        const linkedPreset = item.presetId ? presets.find(p => p.id === item.presetId) : null;
        const badges = [
            hasNeg ? `<span class="iig-style-badge iig-style-badge-neg" title="${escapeHtml(item.negativePrompt)}"><i class="fa-solid fa-ban"></i> Негатив</span>` : '',
            linkedPreset ? `<span class="iig-style-badge iig-style-badge-preset" title="Профиль подключения: ${escapeHtml(linkedPreset.name)}"><i class="fa-solid fa-plug"></i> ${escapeHtml(linkedPreset.name)}</span>` : '',
        ].filter(Boolean).join('');
        return `
            <div class="iig-style-card ${active ? 'active' : ''}" data-style-id="${escapeHtml(item.id)}" title="Нажмите, чтобы включить/выключить стиль">
                <div class="iig-style-preview">
                    ${item.previewData
                        ? `<img src="data:image/png;base64,${item.previewData}" alt="${escapeHtml(item.name)}">`
                        : `<div class="iig-style-placeholder"><i class="fa-solid fa-palette"></i></div>`}
                    ${active ? '<div class="iig-style-check"><i class="fa-solid fa-check"></i></div>' : ''}
                </div>
                <div class="iig-style-body">
                    <div class="iig-style-name">${escapeHtml(item.name || 'Style')}</div>
                    <div class="iig-style-prompt">${escapeHtml(item.prompt || 'Без prompt')}</div>
                    ${badges ? `<div class="iig-style-meta">${badges}</div>` : ''}
                </div>
                <div class="iig-style-actions">
                    <button type="button" class="menu_button iig-style-edit" title="Редактировать"><i class="fa-solid fa-pen"></i></button>
                    <button type="button" class="menu_button iig-style-preview-replace" title="Заменить preview"><i class="fa-solid fa-image"></i></button>
                    <button type="button" class="menu_button iig-style-delete" title="Удалить"><i class="fa-solid fa-trash"></i></button>
                </div>
            </div>
        `;
    }).join('');

    container.querySelectorAll('.iig-style-card').forEach(card => {
        const itemId = card.dataset.styleId;
        card.addEventListener('click', () => {
            const result = toggleActiveStyle(itemId);
            renderStyleGallery();
            refreshPromptPanelsStyleMeta();
            if (result?.appliedPreset) {
                refreshApiPresetUIFromSettings?.();
                toastr.info(`Профиль подключения «${result.appliedPreset.name}» применён`, 'Галерея стилей', { timeOut: 2500 });
            }
        });

        card.querySelector('.iig-style-edit')?.addEventListener('click', async (e) => {
            e.stopPropagation();
            const item = getSettings().styleGalleryItems.find(i => i.id === itemId);
            if (!item) return;
            const edited = await openStyleEditDialog(item);
            if (!edited) return;
            updateStyleGalleryItem(itemId, edited);
            renderStyleGallery();
            refreshPromptPanelsStyleMeta();
            toastr.success('Стиль обновлён', 'Галерея стилей');
        });

        card.querySelector('.iig-style-preview-replace')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const fileInput = document.createElement('input');
            fileInput.type = 'file';
            fileInput.accept = 'image/*';
            fileInput.addEventListener('change', async (ev) => {
                const file = ev.target.files?.[0];
                if (!file) return;
                const reader = new FileReader();
                reader.onloadend = async () => {
                    const resized = await resizeImageBase64(reader.result.split(',')[1], 512);
                    updateStyleGalleryItem(itemId, { previewData: resized });
                    renderStyleGallery();
                    toastr.success('Preview обновлён', 'Галерея стилей');
                };
                reader.readAsDataURL(file);
            });
            fileInput.click();
        });

        card.querySelector('.iig-style-delete')?.addEventListener('click', (e) => {
            e.stopPropagation();
            const item = getSettings().styleGalleryItems.find(i => i.id === itemId);
            if (!confirm(`Удалить стиль "${item?.name || 'Style'}"?`)) return;
            removeStyleGalleryItem(itemId);
            renderStyleGallery();
            refreshPromptPanelsStyleMeta();
            toastr.info('Стиль удалён', 'Галерея стилей');
        });
    });
}

function renderNegativeGallery() {
    const settings = getSettings();
    const container = document.getElementById('iig_negative_gallery_grid');
    const activeInfo = document.getElementById('iig_negative_gallery_active_info');
    if (!container) return;
    const items = settings.negativeGalleryItems || [];
    const active = items.find(item => item.id === settings.activeNegativeId);
    if (activeInfo) activeInfo.textContent = active ? `Активен: ${active.name}` : 'Негатив не выбран';
    if (items.length === 0) {
        container.innerHTML = '<div class="iig-style-empty">Негативных промптов пока нет.</div>';
        return;
    }
    container.innerHTML = items.map(item => {
        ensureNegativeGalleryItemDefaults(item);
        const selected = item.id === settings.activeNegativeId;
        return `<div class="iig-negative-row ${selected ? 'active' : ''}" data-negative-id="${escapeHtml(item.id)}">
            <div class="iig-negative-row-main"><strong>${escapeHtml(item.name)}</strong><span>${escapeHtml(item.prompt)}</span></div>
            <div class="iig-negative-actions">
                <button type="button" class="menu_button iig-negative-edit" title="Редактировать"><i class="fa-solid fa-pen"></i></button>
                <button type="button" class="menu_button iig-negative-delete" title="Удалить"><i class="fa-solid fa-trash"></i></button>
            </div>
        </div>`;
    }).join('');
    container.querySelectorAll('.iig-negative-row').forEach(row => {
        const id = row.dataset.negativeId;
        row.addEventListener('click', () => {
            settings.activeNegativeId = settings.activeNegativeId === id ? '' : id;
            saveSettings();
            renderNegativeGallery();
            refreshPromptPanelsStyleMeta();
        });
        row.querySelector('.iig-negative-edit')?.addEventListener('click', event => {
            event.stopPropagation();
            const item = settings.negativeGalleryItems.find(candidate => candidate.id === id);
            if (!item) return;
            const name = prompt('Название негативного промпта:', item.name);
            if (name === null) return;
            const value = prompt('Негативный промпт:', item.prompt);
            if (value === null) return;
            item.name = name.trim() || item.name;
            item.prompt = value.trim();
            saveSettings();
            renderNegativeGallery();
            refreshPromptPanelsStyleMeta();
        });
        row.querySelector('.iig-negative-delete')?.addEventListener('click', event => {
            event.stopPropagation();
            if (!confirm('Удалить этот негативный промпт?')) return;
            settings.negativeGalleryItems = settings.negativeGalleryItems.filter(item => item.id !== id);
            if (settings.activeNegativeId === id) settings.activeNegativeId = '';
            saveSettings();
            renderNegativeGallery();
            refreshPromptPanelsStyleMeta();
        });
    });
}

function renderPromptInstructionEditor() {
    const settings = getSettings();
    const select = document.getElementById('iig_prompt_instruction_select');
    const ratioSelect = document.getElementById('iig_prompt_instruction_ratio_mode');
    const dualCheck = document.getElementById('iig_dual_prompt_enabled');
    const secondRow = document.getElementById('iig_second_prompt_row');
    const secondSelect = document.getElementById('iig_second_prompt_instruction_select');
    const name = document.getElementById('iig_prompt_instruction_name');
    const promptText = document.getElementById('iig_prompt_instruction_text');
    const remove = document.getElementById('iig_prompt_instruction_delete');
    const restore = document.getElementById('iig_prompt_instruction_restore');
    if (!select || !promptText) return;
    const items = getPromptInstructions(settings);
    const optionsHtml = items.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)}</option>`).join('');
    select.innerHTML = optionsHtml;
    select.value = settings.activePromptInstructionId;
    if (secondSelect) {
        secondSelect.innerHTML = `<option value="">-- Не выбран --</option>${optionsHtml}`;
        secondSelect.value = settings.secondPromptInstructionId || '';
    }
    if (dualCheck) dualCheck.checked = Boolean(settings.dualPromptEnabled);
    if (secondRow) secondRow.classList.toggle('hidden', !settings.dualPromptEnabled);
    const item = items.find(candidate => candidate.id === settings.activePromptInstructionId) || items[0];
    if (!item) return;
    settings.activePromptInstructionId = item.id;
    if (name) name.value = item.name;
    if (ratioSelect) ratioSelect.value = normalizeInstructionAspectRatioMode(item.aspectRatioMode);
    promptText.value = item.prompt;
    if (remove) remove.disabled = item.builtin;
    if (restore) restore.style.display = item.builtin ? '' : 'none';
}

function savePromptInstructionEditor() {
    const settings = getSettings();
    const id = document.getElementById('iig_prompt_instruction_select')?.value;
    if (!id) return;
    const item = updatePromptInstruction(id, {
        name: document.getElementById('iig_prompt_instruction_name')?.value,
        prompt: document.getElementById('iig_prompt_instruction_text')?.value,
        aspectRatioMode: document.getElementById('iig_prompt_instruction_ratio_mode')?.value,
    });
    settings.activePromptInstructionId = id;
    saveSettings();
    renderPromptInstructionEditor();
    if (item) toastr.success('Инструкция сохранена', 'Генератор image-prompt');
}

function renderAvatarDropdown(avatars = []) {
    const settings = getSettings();
    const list = document.getElementById('iig_avatar_dropdown_list');
    if (!list) return;
    list.innerHTML = '';

    const emptyItem = document.createElement('div');
    emptyItem.className = `iig-avatar-dropdown-item iig-no-avatar ${!settings.userAvatarFile ? 'selected' : ''}`;
    emptyItem.dataset.value = '';
    emptyItem.innerHTML = `
        <div style="width:36px;height:36px;border-radius:5px;background:rgba(255,255,255,0.03);display:flex;align-items:center;justify-content:center;flex-shrink:0;">
            <i class="fa-solid fa-ban" style="color:#5a5252;font-size:13px;"></i>
        </div>
        <span class="iig-item-name">-- Не выбран --</span>
    `;
    emptyItem.addEventListener('click', () => selectAvatar('', null));
    list.appendChild(emptyItem);

    for (const avatarFile of avatars) {
        const item = document.createElement('div');
        item.className = `iig-avatar-dropdown-item ${settings.userAvatarFile === avatarFile ? 'selected' : ''}`;
        item.dataset.value = avatarFile;

        const thumb = document.createElement('img');
        thumb.className = 'iig-item-thumb';
        thumb.src = `/User Avatars/${encodeURIComponent(avatarFile)}`;
        thumb.alt = avatarFile;
        thumb.loading = 'lazy';
        thumb.onerror = function () { this.style.display = 'none'; };

        const name = document.createElement('span');
        name.className = 'iig-item-name';
        name.textContent = avatarFile;

        item.appendChild(thumb);
        item.appendChild(name);
        item.addEventListener('click', () => selectAvatar(avatarFile, thumb.src));
        list.appendChild(item);
    }
}

async function loadAndRenderAvatars() {
    try {
        const avatars = await fetchUserAvatars();
        renderAvatarDropdown(avatars);
    } catch (error) {
        iigLog('ERROR', 'Failed to load avatars:', error.message);
    }
}

function selectAvatar(avatarFile) {
    const settings = getSettings();
    settings.userAvatarFile = avatarFile;
    saveSettings();

    const selected = document.getElementById('iig_avatar_dropdown_selected');
    if (selected) {
        if (avatarFile) {
            selected.innerHTML = `
                <img class="iig-dropdown-thumb" src="/User Avatars/${encodeURIComponent(avatarFile)}" alt="" onerror="this.style.display='none'">
                <span class="iig-dropdown-text">${avatarFile}</span>
                <span class="iig-dropdown-arrow fa-solid fa-chevron-down"></span>
            `;
        } else {
            selected.innerHTML = `
                <div class="iig-dropdown-placeholder"><i class="fa-solid fa-user"></i></div>
                <span class="iig-dropdown-text">-- Не выбран --</span>
                <span class="iig-dropdown-arrow fa-solid fa-chevron-down"></span>
            `;
        }
    }

    const list = document.getElementById('iig_avatar_dropdown_list');
    if (list) {
        list.querySelectorAll('.iig-avatar-dropdown-item').forEach(item => {
            item.classList.toggle('selected', item.dataset.value === avatarFile);
        });
    }

    const dropdown = document.getElementById('iig_avatar_dropdown');
    if (dropdown) dropdown.classList.remove('open');
}

function getBoundChatPersona(context = SillyTavern.getContext()) {
    const power = context?.powerUserSettings || {};
    const personas = power.personas && typeof power.personas === 'object' ? power.personas : null;
    const exists = file => Boolean(file) && (!personas || Object.hasOwn(personas, file));

    const chatLocked = String(context?.chatMetadata?.persona || '').trim();
    if (exists(chatLocked)) return chatLocked;

    const descriptions = power.persona_descriptions && typeof power.persona_descriptions === 'object'
        ? power.persona_descriptions
        : {};
    const groupId = context?.groupId;
    const charAvatar = context?.characters?.[context?.characterId]?.avatar;
    const targetType = groupId ? 'group' : (charAvatar ? 'character' : '');
    const targetId = groupId || charAvatar || '';
    if (!targetType || !targetId) return '';

    const matches = [];
    for (const [file, info] of Object.entries(descriptions)) {
        if (!exists(file)) continue;
        const connections = Array.isArray(info?.connections) ? info.connections : [];
        if (connections.some(conn => conn && conn.type === targetType && conn.id === targetId)) {
            matches.push(file);
        }
    }
    if (matches.length === 1 || (matches.length > 1 && !power.persona_allow_multi_connections)) {
        return matches[0];
    }
    return '';
}

function syncUserPersonaFromChat(context = SillyTavern.getContext()) {
    const bound = getBoundChatPersona(context);
    if (!bound) return false;
    const settings = getSettings();
    if (settings.userAvatarFile === bound) return false;
    if (typeof document !== 'undefined' && typeof selectAvatar === 'function') {
        selectAvatar(bound);
    } else {
        settings.userAvatarFile = bound;
        saveSettings();
    }
    return true;
}

function updateCharAvatarPreview() {
    const context = SillyTavern.getContext();
    const preview = document.getElementById('iig-char-avatar-preview');
    if (!preview) return;
    const character = context.characters?.[context.characterId];
    if (character?.avatar) {
        const img = preview.querySelector('img');
        if (img) img.src = `/characters/${encodeURIComponent(character.avatar)}`;
        preview.style.display = '';
    } else {
        preview.style.display = 'none';
    }
}

// ============================================================
// SETTINGS UI
// ============================================================

function libraryPreviewHtml(src, fallback = 'fa-user') {
    return src
        ? `<img src="${escapeHtml(src)}" alt="" loading="lazy" onerror="this.style.display='none'">`
        : `<span><i class="fa-solid ${fallback}"></i></span>`;
}

/** Dropdown «Текстом · Banana / Тегами · NovelAI» with a visible arrow. */
function describeFormatSelectHtml(id, cls, value) {
    return `<span class="iig-select-wrap">
            <select id="${id}" class="${cls}" aria-label="Формат описания">
                <option value="banana" ${value === 'banana' ? 'selected' : ''}>Текстом · Nano Banana</option>
                <option value="novelai" ${value === 'novelai' ? 'selected' : ''}>Тегами · NovelAI</option>
            </select>
            <i class="fa-solid fa-chevron-down" aria-hidden="true"></i>
        </span>`;
}

/** What the profile sends as the face: «свой реф «…»», «картинка из «…»» or the main avatar. */
function profileAvatarSourceLabel(kind, profile) {
    if (profile.avatarSource === 'custom' && profile.customAvatarData) {
        const ref = profile.customAvatars.find(item => item.id === profile.customAvatarId);
        if (ref) return `свой реф «${ref.name || 'Реф'}»`;
        if (kind === 'char' && profile.pickedCharacter) {
            const picked = (SillyTavern.getContext().characters || []).find(character => character?.avatar === profile.pickedCharacter);
            return `картинка из «${picked?.name || profile.pickedCharacter}»`;
        }
        return 'свой реф';
    }
    return kind === 'user' ? 'основная аватарка' : 'обложка карточки';
}

function profileCardHtml(kind, entity, profile, cardPreview) {
    const settings = getSettings();
    const customPreview = profile.customAvatarData ? `data:${detectMimeType(profile.customAvatarData)};base64,${profile.customAvatarData}` : '';
    const preview = profile.avatarSource === 'custom' && customPreview ? customPreview : cardPreview;
    const label = kind === 'user' ? 'Персона' : 'Бот';
    const always = kind === 'user' ? settings.sendUserAvatar : settings.sendCharAvatar;
    return `
        <div class="iig-profile-card" data-profile-kind="${kind}">
            <div class="iig-profile-head">
                <button type="button" class="iig-profile-avatar-btn" title="${kind === 'user' ? 'Выбрать персону или свой реф' : 'Выбрать картинку бота: свой реф или другой персонаж'}" aria-haspopup="true" aria-expanded="false">
                    ${preview ? `<img src="${escapeHtml(preview)}" alt="" onerror="this.style.display='none'">` : `<span class="iig-profile-avatar-empty"><i class="fa-solid ${kind === 'user' ? 'fa-user' : 'fa-user-pen'}" aria-hidden="true"></i></span>`}
                    <span class="iig-profile-avatar-edit" aria-hidden="true"><i class="fa-solid fa-pen"></i></span>
                </button>
                <div class="iig-profile-head-text">
                    <h4>${escapeHtml(entity.title)}</h4>
                    <small>${label}${kind === 'user' && settings.userAvatarFile ? ` · ${escapeHtml(settings.userAvatarFile)}` : ''}</small>
                    <small class="iig-profile-source-label"><i class="fa-solid fa-image" aria-hidden="true"></i> Реф: ${escapeHtml(profileAvatarSourceLabel(kind, profile))}</small>
                    <div class="iig-profile-head-controls">
                        <label class="checkbox_label iig-profile-always" title="Отправлять ${kind === 'user' ? 'аватар юзера' : 'аватар персонажа'} во все картинки, даже если имени нет в промпте (для NovelAI не действует)"><input type="checkbox" class="iig-profile-always-input" ${always ? 'checked' : ''}><span>Всегда отправлять аватар</span></label>
                        <button type="button" class="menu_button iig-profile-avatar-refresh" title="Обновить аватарку и список" aria-label="Обновить"><i class="fa-solid fa-arrows-rotate" aria-hidden="true"></i></button>
                    </div>
                </div>
            </div>
            <div class="iig-profile-avatar-picker" hidden></div>
            <div class="iig-profile-field">
                <label title="Если имя или любое из этих слов есть в промпте картинки — реф и описание уйдут в генерацию">Имена в промпте</label>
                <div class="iig-names-row">
                    <input type="text" class="text_pole iig-profile-aliases" value="${escapeHtml(profile.aliases)}" placeholder="${kind === 'user' ? 'Eva, Ева, Evie' : 'Ivan, Vanya, Petrov'}">
                    <button type="button" class="menu_button iig-names-generate iig-profile-aliases-generate" title="Сгенерировать варианты имени и фамилии на русском и английском (модель описаний гардероба или модель чата)" aria-label="Сгенерировать имена"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i></button>
                </div>
            </div>
            <div class="iig-profile-field">
                <div class="iig-desc-head iig-profile-appearance-head">
                    <label>Внешность</label>
                    ${descFormatSwitchHtml(getProfileDescFormat(), profile.appearances)}
                </div>
                <textarea class="text_pole iig-profile-appearance" rows="3" placeholder="${getProfileDescFormat() === 'novelai' ? 'Теги: pink hair, long hair, white eyelashes…' : 'Волосы, глаза, кожа, телосложение, приметы...'}">${escapeHtml(getProfileAppearanceText(profile, getProfileDescFormat()))}</textarea>
                <small class="iig-profile-appearance-used">В картинку сейчас идёт: ${imageApiDescFormat(settings) === 'novelai' ? 'теги (NovelAI)' : 'текст'}; если он пуст — другой вариант</small>
                <div class="iig-profile-describe-row">
                    <button type="button" class="menu_button iig-profile-describe" title="Описать внешность по ${profile.avatarSource === 'custom' ? 'загруженному рефу' : 'аватарке'} — формат выбирается вверху"><i class="fa-solid fa-eye" aria-hidden="true"></i> Описать по ${profile.avatarSource === 'custom' ? 'рефу' : 'аватарке'}</button>
                    <button type="button" class="menu_button iig-profile-refine" aria-expanded="false"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Уточнить внешность</button>
                </div>
                <label class="checkbox_label iig-profile-use-card" title="Вместе с картинкой учитывать внешность из описания карточки бота и описания персоны. Выключено — только по картинке."><input type="checkbox" class="iig-profile-use-card-input" ${settings.profileDescribeWithCard ? 'checked' : ''}><span>+ описание внешности из карточки персонажей</span></label>
                <div class="iig-profile-refine-box" hidden>
                    <label class="iig-profile-refine-label">Что уточнить или добавить — своими словами</label>
                    <textarea class="text_pole iig-profile-refine-input" rows="3" placeholder="Например: волосы пастельнее, одна белая прядь у лица, белые тату на руках, длинные розовые ногти, лицо помиловиднее, выглядит чуть старше"></textarea>
                    <div class="iig-profile-refine-actions">
                        <button type="button" class="menu_button iig-profile-refine-run"><i class="fa-solid fa-check" aria-hidden="true"></i> Уточнить</button>
                        <button type="button" class="menu_button iig-profile-refine-undo" hidden><i class="fa-solid fa-rotate-left" aria-hidden="true"></i> Вернуть как было</button>
                        <button type="button" class="menu_button iig-profile-refine-cancel">Закрыть</button>
                    </div>
                    <small class="iig-profile-refine-note">Модель перепишет теги внешности: оставит то, что не просили менять, заменит противоречащее, добавит точные теги NovelAI и усилит главное (1.2::…::).</small>
                </div>
            </div>
        </div>`;
}

function rpgCharactersHtml(profile) {
    const rows = profile.rpgCharacters.map(char => `
        <div class="iig-rpg-row" data-rpg-id="${escapeHtml(char.id)}">
            <div class="iig-library-editor-avatar">${libraryPreviewHtml(char.avatarData ? `data:${detectMimeType(char.avatarData)};base64,${char.avatarData}` : '', 'fa-user')}</div>
            <div class="flex1">
                <input type="text" class="text_pole iig-rpg-name" value="${escapeHtml(char.name)}" placeholder="Имя как в промпте">
                <textarea class="text_pole iig-rpg-appearance" rows="2" placeholder="Описание внешности...">${escapeHtml(char.appearance)}</textarea>
            </div>
            <div class="iig-rpg-actions">
                <input type="file" class="iig-rpg-file" accept="image/*" hidden>
                <button type="button" class="menu_button iig-rpg-upload" title="Загрузить реф"><i class="fa-solid fa-image"></i></button>
                <button type="button" class="menu_button iig-rpg-remove" title="Удалить"><i class="fa-solid fa-trash"></i></button>
            </div>
        </div>`).join('');
    return `
        <div class="iig-profile-card">
            <label class="checkbox_label"><input type="checkbox" id="iig_rpg_mode" ${profile.rpgMode ? 'checked' : ''}><span>RPG-режим: несколько персонажей в одной карточке</span></label>
            <p class="hint">Реф и описание персонажа отправляются, только если его имя встречается в промпте картинки (без учёта регистра, целым словом). Имя должно совпадать с тем, как модель пишет его в промпте.</p>
            <div class="${profile.rpgMode ? '' : 'hidden'}">
                ${rows || '<div class="iig-library-empty">Персонажей пока нет</div>'}
                <div class="flex-row">
                    <input type="text" id="iig_rpg_new_name" class="text_pole flex1" placeholder="Имя нового персонажа">
                    <button type="button" class="menu_button" id="iig_rpg_add"><i class="fa-solid fa-plus"></i> Добавить</button>
                </div>
            </div>
        </div>`;
}

async function readProfileImage(file) {
    const raw = await readLibraryFileAsBase64(file);
    return await resizeImageBase64(raw, 768);
}

function renderCharacterProfiles() {
    const settings = getSettings();
    const container = document.getElementById('iig_character_library');
    if (!container) return;
    migrateOldCharacterLibrary(settings);

    const context = SillyTavern.getContext();
    const character = context.characters?.[context.characterId];
    const charEntity = getCurrentLibraryEntity('char', settings);
    const userEntity = getCurrentLibraryEntity('user', settings);
    const charProfile = character ? getCharacterProfile('char', charEntity.key, settings, true) : null;
    const userProfile = getCharacterProfile('user', userEntity.key, settings, true);
    const persona = getExtensionPersona(settings);
    const charOwner = getExtensionCharacter(settings);

    // «Авто-определение имён» lives in the profiles' top block now: keep its node (and listener) across re-renders.
    const commonPart = document.getElementById('iig_avatar_part_common');
    commonPart?.remove();

    // Full-size pictures: the small thumbnails looked blurry at this size.
    const charPreview = character?.avatar ? `/characters/${encodeURIComponent(character.avatar)}` : '';
    const userPreview = settings.userAvatarFile ? `/User Avatars/${encodeURIComponent(settings.userAvatarFile)}` : '';

    container.innerHTML = `
        <div class="iig-profiles">
            <div class="iig-profiles-describe-settings"></div>
            ${charProfile ? profileCardHtml('char', charEntity, charProfile, charPreview) : '<div class="iig-library-empty">Откройте чат с персонажем, чтобы настроить бота.</div>'}
            ${profileCardHtml('user', userEntity, userProfile, userPreview)}
            ${charProfile ? rpgCharactersHtml(charProfile) : ''}
        </div>`;

    if (commonPart) container.querySelector('.iig-profiles-describe-settings')?.appendChild(commonPart);

    // Names are generated for the persona / bot chosen here, not for the persona active in SillyTavern.
    bindCharacterProfileEvents(container, { char: charProfile, user: userProfile }, {
        char: { name: charOwner?.name || character?.name || charEntity.title, notes: fillCardMacros(charOwner?.description || '', settings) },
        user: { name: persona.name, notes: fillCardMacros(persona.description, settings) },
    });
}

/** Pictures to choose from: the user's personas, or the characters (plus «обложка карточки») for the bot. */
async function profileAvatarChoices(kind, profile) {
    const context = SillyTavern.getContext();
    const settings = getSettings();
    if (kind === 'user') {
        const names = context.powerUserSettings?.personas || {};
        return (await fetchUserAvatars()).map(file => ({
            id: file,
            name: names[file] || file,
            thumb: `/thumbnail?type=persona&file=${encodeURIComponent(file)}`,
            selected: file === settings.userAvatarFile && profile.avatarSource !== 'custom',
        }));
    }
    const current = context.characters?.[context.characterId];
    const picked = profile.avatarSource === 'custom' && !profile.customAvatarId ? profile.pickedCharacter : '';
    return [
        ...(current?.avatar ? [{ id: '__card__', name: 'Обложка карточки', thumb: `/thumbnail?type=avatar&file=${encodeURIComponent(current.avatar)}`, selected: profile.avatarSource !== 'custom' }] : []),
        ...(context.characters || []).filter(character => character?.avatar && character.avatar !== 'none').map(character => ({
            id: character.avatar,
            name: character.name || character.avatar,
            thumb: `/thumbnail?type=avatar&file=${encodeURIComponent(character.avatar)}`,
            selected: Boolean(picked) && character.avatar === picked,
        })),
    ];
}

/** Use the main avatar (persona picture / card cover) again instead of an own ref. */
function useMainProfileAvatar(profile) {
    profile.avatarSource = 'card';
    profile.pickedCharacter = '';
    // A picture taken from another card is not kept; uploaded refs stay in the list.
    if (!profile.customAvatarId) profile.customAvatarData = '';
}

function selectProfileRef(profile, id) {
    const ref = profile.customAvatars.find(item => item.id === id);
    if (!ref) return false;
    profile.avatarSource = 'custom';
    profile.customAvatarId = ref.id;
    profile.customAvatarData = ref.data;
    profile.pickedCharacter = '';
    return true;
}

function removeProfileRef(profile, id) {
    const wasActive = profile.customAvatarId === id;
    profile.customAvatars = profile.customAvatars.filter(item => item.id !== id);
    if (wasActive) {
        profile.customAvatarId = '';
        useMainProfileAvatar(profile);
    }
}

async function addProfileRefs(profile, files) {
    let last = null;
    for (const file of files) {
        if (!String(file?.type || '').startsWith('image/')) continue;
        const data = await readProfileImage(file);
        if (!data) continue;
        last = { id: makeProfileRefId(), name: String(file.name || 'Реф').replace(/\.[^.]+$/, '').slice(0, 60), data };
        profile.customAvatars.push(last);
    }
    if (last) selectProfileRef(profile, last.id);
    return Boolean(last);
}

/** Re-render the profiles and open the same picture list again (after uploading or deleting a ref). */
function reopenProfileAvatarPicker(kind) {
    renderCharacterProfiles();
    document.querySelector(`#iig_character_library .iig-profile-card[data-profile-kind="${kind}"] .iig-profile-avatar-btn`)?.click();
}

function profileRefsHtml(profile) {
    const tiles = profile.customAvatars.map(ref => {
        const selected = profile.avatarSource === 'custom' && profile.customAvatarId === ref.id;
        return `<div class="iig-avatar-ref">
                <button type="button" class="iig-avatar-choice${selected ? ' is-selected' : ''}" data-ref-id="${escapeHtml(ref.id)}" title="${escapeHtml(ref.name || 'Реф')}">
                    <img src="data:${detectMimeType(ref.data)};base64,${ref.data}" alt="">
                    <span>${escapeHtml(ref.name || 'Реф')}</span>
                </button>
                <button type="button" class="iig-avatar-ref-remove" data-ref-id="${escapeHtml(ref.id)}" title="Удалить реф" aria-label="Удалить реф ${escapeHtml(ref.name || '')}"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
            </div>`;
    }).join('');
    return `
        <div class="iig-avatar-picker-label">Свои рефы <small>— выбранный заменяет основную аватарку</small></div>
        <div class="iig-avatar-picker-grid iig-avatar-refs-grid">
            ${tiles}
            <button type="button" class="iig-avatar-choice iig-avatar-upload" title="Загрузить свои рефы (можно несколько)">
                <span class="iig-avatar-upload-icon"><i class="fa-solid fa-plus" aria-hidden="true"></i></span>
                <span>Загрузить</span>
            </button>
            <input type="file" class="iig-avatar-ref-file" accept="image/*" multiple hidden>
        </div>`;
}

async function openProfileAvatarPicker(card, kind, profile) {
    const picker = card.querySelector('.iig-profile-avatar-picker');
    const opener = card.querySelector('.iig-profile-avatar-btn');
    if (!picker) return;
    if (!picker.hidden) { picker.hidden = true; opener?.setAttribute('aria-expanded', 'false'); return; }
    picker.hidden = false;
    opener?.setAttribute('aria-expanded', 'true');
    picker.innerHTML = '<div class="iig-avatar-picker-note">Загрузка…</div>';
    let choices = [];
    try {
        choices = await profileAvatarChoices(kind, profile);
    } catch (error) {
        picker.innerHTML = `<div class="iig-avatar-picker-note">Не удалось загрузить список: ${escapeHtml(error.message)}</div>`;
        return;
    }
    picker.innerHTML = `
        <div class="iig-avatar-picker-head">
            <input type="search" class="text_pole iig-avatar-picker-search" placeholder="${kind === 'user' ? 'Поиск персоны' : 'Поиск персонажа'}" aria-label="Поиск">
            <button type="button" class="menu_button iig-avatar-picker-close" title="Закрыть" aria-label="Закрыть"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
        </div>
        ${profileRefsHtml(profile)}
        <div class="iig-avatar-picker-label">${kind === 'user' ? 'Персоны' : 'Обложка карточки и другие персонажи'}</div>
        <div class="iig-avatar-picker-grid iig-avatar-choices-list">${choices.map(choice => `
            <button type="button" class="iig-avatar-choice${choice.selected ? ' is-selected' : ''}" data-id="${escapeHtml(choice.id)}" title="${escapeHtml(choice.name)}">
                <img src="${escapeHtml(choice.thumb)}" alt="" loading="lazy" onerror="this.style.visibility='hidden'">
                <span>${escapeHtml(choice.name)}</span>
            </button>`).join('') || '<div class="iig-avatar-picker-note">Список пуст</div>'}
        </div>`;
    picker.querySelector('.iig-avatar-picker-close')?.addEventListener('click', () => { picker.hidden = true; opener?.setAttribute('aria-expanded', 'false'); });
    picker.querySelector('.iig-avatar-picker-search')?.addEventListener('input', event => {
        const needle = event.target.value.trim().toLowerCase();
        picker.querySelectorAll('.iig-avatar-choices-list .iig-avatar-choice').forEach(button => {
            button.hidden = Boolean(needle) && !button.title.toLowerCase().includes(needle);
        });
    });
    // Own refs: pick one, delete one, upload new ones.
    picker.querySelectorAll('.iig-avatar-choice[data-ref-id]').forEach(button => button.addEventListener('click', () => {
        if (!selectProfileRef(profile, button.dataset.refId)) return;
        saveSettings();
        renderCharacterProfiles();
    }));
    picker.querySelectorAll('.iig-avatar-ref-remove').forEach(button => button.addEventListener('click', () => {
        const ref = profile.customAvatars.find(item => item.id === button.dataset.refId);
        if (!ref || !confirm(`Удалить реф «${ref.name || 'Реф'}»?`)) return;
        removeProfileRef(profile, ref.id);
        saveSettings();
        reopenProfileAvatarPicker(kind);
    }));
    const refInput = picker.querySelector('.iig-avatar-ref-file');
    picker.querySelector('.iig-avatar-upload')?.addEventListener('click', () => refInput?.click());
    refInput?.addEventListener('change', async event => {
        const files = Array.from(event.target.files || []);
        if (!files.length) return;
        try {
            if (!await addProfileRefs(profile, files)) throw new Error('это не картинка');
            saveSettings();
            reopenProfileAvatarPicker(kind);
        } catch (error) {
            toastr.error(`Не удалось загрузить: ${error.message}`, 'Профили');
        }
    });
    picker.querySelectorAll('.iig-avatar-choice[data-id]').forEach(button => button.addEventListener('click', async () => {
        const id = button.dataset.id;
        try {
            if (kind === 'user') {
                // The same persona again → back to its main avatar; another persona → that persona's profile.
                if (id === getSettings().userAvatarFile) useMainProfileAvatar(profile);
                else selectAvatar(id);
            } else if (id === '__card__') {
                useMainProfileAvatar(profile);
            } else {
                button.classList.add('is-loading');
                const raw = await imageUrlToBase64(`/characters/${encodeURIComponent(id)}`);
                if (!raw) throw new Error('картинка не загрузилась');
                profile.customAvatarData = await resizeImageBase64(raw, 768);
                profile.customAvatarId = '';
                profile.pickedCharacter = id;
                profile.avatarSource = 'custom';
            }
            saveSettings();
            renderCharacterProfiles();
        } catch (error) {
            button.classList.remove('is-loading');
            toastr.error(`Не удалось выбрать: ${error.message}`, 'Профили');
        }
    }));
    picker.querySelector('.iig-avatar-picker-search')?.focus();
}

function bindCharacterProfileEvents(container, profiles, owners = {}) {
    container.querySelectorAll('.iig-profile-card[data-profile-kind]').forEach(card => {
        const kind = card.dataset.profileKind;
        const profile = profiles[kind];
        if (!profile) return;
        card.querySelector('.iig-profile-avatar-btn')?.addEventListener('click', () => openProfileAvatarPicker(card, kind, profile));
        card.querySelector('.iig-profile-always-input')?.addEventListener('change', event => {
            const settings = getSettings();
            const key = kind === 'user' ? 'sendUserAvatar' : 'sendCharAvatar';
            settings[key] = event.target.checked;
            const legacy = document.getElementById(kind === 'user' ? 'iig_send_user_avatar' : 'iig_send_char_avatar');
            if (legacy) legacy.checked = event.target.checked;
            saveSettings();
        });
        card.querySelector('.iig-profile-avatar-refresh')?.addEventListener('click', () => {
            if (kind === 'user') loadAndRenderAvatars();
            renderCharacterProfiles();
            toastr.info('Обновлено', 'Профили');
        });
    });
    container.querySelector('.iig-profile-desc-format')?.addEventListener('change', event => {
        const settings = getSettings();
        settings.profileDescFormat = event.target.value === 'novelai' ? 'novelai' : 'banana';
        saveSettings();
        updateProfileRefineButtons(container);
    });
    // One setting, shown under «Описать по аватарке» in every card.
    container.querySelectorAll('.iig-profile-use-card-input').forEach(input => input.addEventListener('change', event => {
        getSettings().profileDescribeWithCard = event.target.checked;
        container.querySelectorAll('.iig-profile-use-card-input').forEach(other => { other.checked = event.target.checked; });
        saveSettings();
    }));
    bindProfileRefine(container, profiles);
    container.querySelectorAll('.iig-profile-appearance-head').forEach(head => bindDescFormatSwitch(head, format => {
        getSettings().profileDescFormat = format;
        saveSettings();
        renderCharacterProfiles();
    }));
    container.querySelectorAll('.iig-profile-card[data-profile-kind]').forEach(card => {
        const profile = profiles[card.dataset.profileKind];
        if (!profile) return;
        card.querySelector('.iig-profile-appearance')?.addEventListener('input', event => {
            setProfileAppearance(profile, getProfileDescFormat(), event.target.value);
            saveSettings();
            updateProfileRefineButtons(container);
            syncPromptAppearanceInputs(card.dataset.profileKind, profile);
        });
        card.querySelector('.iig-profile-aliases')?.addEventListener('change', event => {
            profile.aliases = String(event.target.value || '').trim();
            saveSettings();
        });
        card.querySelector('.iig-profile-describe')?.addEventListener('click', async event => {
            const kind = card.dataset.profileKind;
            const textarea = card.querySelector('.iig-profile-appearance');
            if (String(textarea?.value || '').trim() && !confirm('Заменить текущее описание внешности новым?')) return;
            const button = event.currentTarget;
            const html = button.innerHTML;
            button.disabled = true;
            button.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Описываю…';
            try {
                const image = profile.avatarSource === 'custom' && profile.customAvatarData
                    ? profile.customAvatarData
                    : (kind === 'user' ? await getUserAvatarBase64() : await getCharacterAvatarBase64());
                const withCard = Boolean(getSettings().profileDescribeWithCard);
                const cardText = withCard ? getCardAppearanceSource(kind) : '';
                if (!image && !cardText) throw new Error(kind === 'user' ? 'Не найдена аватарка персоны — выберите её в «Аватары»' : 'Не найдена аватарка бота');
                if (withCard && !cardText) toastr.info(`Описание ${kind === 'user' ? 'персоны' : 'карточки'} пустое — описываю только по картинке`, 'Профили');
                const description = await describeAppearance({ image: image ? await resizeImageBase64(image, 768) : '', cardText, format: getProfileDescFormat() });
                setProfileAppearance(profile, getProfileDescFormat(), description);
                if (textarea) textarea.value = description;
                updateProfileRefineButtons(container);
                syncPromptAppearanceInputs(kind, profile);
                saveSettings();
                toastr.success('Описание внешности готово', 'Профили');
            } catch (error) {
                iigLog('ERROR', `Avatar description failed: ${error.message}`);
                toastr.error(`Ошибка: ${error.message}`, 'Профили');
            } finally {
                if (button.isConnected) { button.disabled = false; button.innerHTML = html; }
            }
        });
        card.querySelector('.iig-profile-aliases-generate')?.addEventListener('click', event => {
            const owner = owners[card.dataset.profileKind] || {};
            const input = card.querySelector('.iig-profile-aliases');
            runNameGenerationButton(event.currentTarget, async () => {
                const names = await generateNameVariants(owner.name, splitNameList(input?.value || ''), owner.notes);
                profile.aliases = names.join(', ');
                if (input) input.value = profile.aliases;
                saveSettings();
                toastr.success(profile.aliases || 'Новых вариантов нет', `Имена: ${owner.name}`, { timeOut: 6000 });
            });
        });
    });
    bindRpgCharacterEvents(container, profiles.char);
}

/** «Уточнить внешность» is active only with an appearance to refine and the NovelAI tag format. */
function updateProfileRefineButtons(container) {
    const novelAI = getProfileDescFormat() === 'novelai';
    container.querySelectorAll('.iig-profile-card[data-profile-kind]').forEach(card => {
        const button = card.querySelector('.iig-profile-refine');
        if (!button) return;
        const empty = !String(card.querySelector('.iig-profile-appearance')?.value || '').trim();
        button.disabled = empty || !novelAI;
        button.title = !novelAI
            ? 'Только для тегов NovelAI — переключите «Внешность» на «Теги · NovelAI»'
            : empty ? 'Сначала заполните внешность или нажмите «Описать по аватарке»'
                : 'Дописать и усилить теги внешности своими словами';
        if (button.disabled) {
            const box = card.querySelector('.iig-profile-refine-box');
            if (box && !box.hidden && !box.classList.contains('is-busy')) { box.hidden = true; button.setAttribute('aria-expanded', 'false'); }
        }
    });
}

function bindProfileRefine(container, profiles) {
    container.querySelectorAll('.iig-profile-card[data-profile-kind]').forEach(card => {
        const kind = card.dataset.profileKind;
        const profile = profiles[kind];
        const button = card.querySelector('.iig-profile-refine');
        const box = card.querySelector('.iig-profile-refine-box');
        const input = card.querySelector('.iig-profile-refine-input');
        const run = card.querySelector('.iig-profile-refine-run');
        const undo = card.querySelector('.iig-profile-refine-undo');
        const textarea = card.querySelector('.iig-profile-appearance');
        if (!profile || !button || !box || !run) return;
        let previous = null;
        const setAppearance = value => {
            setProfileAppearance(profile, 'novelai', value);
            if (textarea) textarea.value = value;
            syncPromptAppearanceInputs(kind, profile);
            saveSettings();
            updateProfileRefineButtons(container);
        };
        button.addEventListener('click', () => {
            if (button.disabled) return;
            box.hidden = !box.hidden;
            button.setAttribute('aria-expanded', String(!box.hidden));
            if (!box.hidden) input?.focus();
        });
        card.querySelector('.iig-profile-refine-cancel')?.addEventListener('click', () => {
            box.hidden = true;
            button.setAttribute('aria-expanded', 'false');
        });
        undo?.addEventListener('click', () => {
            if (previous == null) return;
            setAppearance(previous);
            previous = null;
            undo.hidden = true;
            toastr.info('Внешность возвращена', 'Профили');
        });
        run.addEventListener('click', async () => {
            if (run.disabled) return;
            const html = run.innerHTML;
            run.disabled = true;
            box.classList.add('is-busy');
            run.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> Уточняю…';
            try {
                const before = String(textarea?.value || getProfileAppearanceText(profile, 'novelai')).trim();
                const refined = await refineAppearanceTags(before, input?.value);
                previous = before;
                setAppearance(refined);
                if (undo) undo.hidden = false;
                toastr.success('Внешность уточнена', 'Профили');
            } catch (error) {
                iigLog('ERROR', `Appearance refine failed: ${error.message}`);
                toastr.error(`Ошибка: ${error.message}`, 'Профили');
            } finally {
                box.classList.remove('is-busy');
                if (run.isConnected) { run.disabled = false; run.innerHTML = html; }
            }
        });
    });
    updateProfileRefineButtons(container);
}

function bindRpgCharacterEvents(container, charProfile) {
    if (!charProfile) return;
    container.querySelector('#iig_rpg_mode')?.addEventListener('change', event => {
        charProfile.rpgMode = event.target.checked;
        saveSettings();
        renderCharacterProfiles();
    });
    container.querySelector('#iig_rpg_add')?.addEventListener('click', () => {
        try {
            addRpgCharacter(container.querySelector('#iig_rpg_new_name')?.value);
            renderCharacterProfiles();
        } catch (error) {
            toastr.warning(error.message);
        }
    });
    container.querySelectorAll('.iig-rpg-row').forEach(row => {
        const id = row.dataset.rpgId;
        row.querySelector('.iig-rpg-name')?.addEventListener('change', event => {
            const name = event.target.value.trim();
            if (!name) { toastr.warning('Имя не может быть пустым'); renderCharacterProfiles(); return; }
            updateRpgCharacter(id, { name });
        });
        row.querySelector('.iig-rpg-appearance')?.addEventListener('input', event => updateRpgCharacter(id, { appearance: event.target.value }));
        row.querySelector('.iig-rpg-upload')?.addEventListener('click', () => row.querySelector('.iig-rpg-file')?.click());
        row.querySelector('.iig-rpg-file')?.addEventListener('change', async event => {
            const file = event.target.files?.[0];
            if (!file) return;
            updateRpgCharacter(id, { avatarData: await readProfileImage(file) });
            renderCharacterProfiles();
        });
        row.querySelector('.iig-rpg-remove')?.addEventListener('click', () => {
            if (!confirm('Удалить персонажа?')) return;
            removeRpgCharacter(id);
            renderCharacterProfiles();
        });
    });
}


let fusionPreviousFocus = null;

function showFusionHome(root = document.getElementById('iig-fusion-overlay')) {
    if (!root) return;
    root.classList.add('iig-fusion-home-open');
    root.querySelectorAll('.iig-settings-tab').forEach(button => { button.classList.remove('iig-active'); button.setAttribute('aria-selected', 'false'); });
    root.querySelectorAll('.iig-settings-pane').forEach(pane => { pane.hidden = true; });
    const homeButton = root.querySelector('.iig-fusion-home-button');
    homeButton?.classList.add('is-active');
    homeButton?.setAttribute('aria-current', 'page');
    const title = root.querySelector('#iig-fusion-page-title');
    const description = root.querySelector('#iig-fusion-page-description');
    if (title) title.textContent = 'Рабочее пространство';
    if (description) description.textContent = 'Быстрый доступ ко всем инструментам Haruspics Fusion.';
}

function navigateFusionTo(tabId, subId) {
    const tab = SETTINGS_TABS.find(item => item.id === tabId);
    if (!tab) return false;
    const state = getSettingsUiState();
    state.tab = tabId;
    if (subId && tab.subs.some(item => item.id === subId)) state.sub[tabId] = subId;
    applySettingsTabs();
    saveSettings();
    return true;
}


function mountFusionMobileLauncher() {
    const existing = document.getElementById('iig-fusion-mobile-launcher');
    if (existing) return existing;
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'iig-fusion-mobile-launcher';
    button.className = 'iig-fusion-mobile-launcher';
    button.setAttribute('aria-label', 'Открыть Haruspics Fusion');
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', 'iig-fusion-overlay');
    button.setAttribute('aria-expanded', 'false');
    button.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i><span>Fusion</span>';
    button.addEventListener('click', () => openFusionWindow());
    document.body.appendChild(button);
    return button;
}

function mountFusionTopLauncher() {
    const host = document.getElementById('top-settings-holder') || document.getElementById('top-bar');
    if (!host) return null;
    const existing = document.getElementById('iig-fusion-top-launcher');
    if (existing) return existing;
    const launcher = document.createElement('div');
    launcher.id = 'iig-fusion-top-launcher';
    launcher.className = host.id === 'top-settings-holder' ? 'drawer iig-fusion-top-launcher' : 'iig-fusion-top-launcher';
    const toggle = document.createElement('div');
    toggle.className = 'drawer-toggle';
    const button = document.createElement('button');
    button.type = 'button';
    button.id = 'iig-fusion-top-launcher-button';
    button.className = 'iig-fusion-top-launcher-button fa-solid fa-wand-magic-sparkles';
    button.title = 'Открыть Haruspics Fusion';
    button.setAttribute('aria-expanded', 'false');
    button.setAttribute('aria-label', 'Открыть Haruspics Fusion');
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-controls', 'iig-fusion-overlay');
    button.addEventListener('click', () => openFusionWindow());
    toggle.appendChild(button);
    launcher.appendChild(toggle);
    const extensionsDrawer = document.getElementById('extensions-settings-button');
    if (host.id === 'top-settings-holder' && extensionsDrawer?.parentElement === host) host.insertBefore(launcher, extensionsDrawer);
    else host.appendChild(launcher);
    return launcher;
}

const FUSION_TAB_DESCRIPTIONS = Object.freeze({
    main: 'Провайдеры, параметры генерации и системные настройки.',
    people: 'Профили персонажей, NPC и инструменты создания референсов.',
    prompt: 'Шаблоны промптов, визуальные стили и негативные подсказки.',
    wardrobe: 'Одежда, причёски, макияж и аксессуары персонажей.',
});

function refreshFusionWindowHeader(root = document.getElementById('iig-fusion-overlay')) {
    if (!root) return;
    const state = getSettingsUiState();
    const tab = SETTINGS_TABS.find(item => item.id === state.tab) || SETTINGS_TABS[0];
    const sub = tab.subs.find(item => item.id === state.sub[tab.id]) || tab.subs[0];
    const title = root.querySelector('#iig-fusion-page-title');
    const description = root.querySelector('#iig-fusion-page-description');
    if (title) title.textContent = sub?.label || tab.label;
    if (description) description.textContent = FUSION_TAB_DESCRIPTIONS[tab.id] || 'Настройки Haruspics Fusion.';
}

function openFusionWindow(tabId = null, subId = null) {
    const overlay = document.getElementById('iig-fusion-overlay');
    if (!overlay) return false;

    const state = getSettingsUiState();
    if (tabId && SETTINGS_TABS.some(tab => tab.id === tabId)) {
        state.tab = tabId;
        if (subId && SETTINGS_TABS.find(tab => tab.id === tabId)?.subs.some(sub => sub.id === subId)) {
            state.sub[tabId] = subId;
        }
    }
    if (tabId) applySettingsTabs();
    else showFusionHome(overlay);
    saveSettings();

    fusionPreviousFocus = document.activeElement;
    overlay.hidden = false;
    document.body.classList.add('iig-fusion-window-open');
    document.getElementById('iig_open_fusion_btn')?.setAttribute('aria-expanded', 'true');
    document.getElementById('iig-fusion-top-launcher-button')?.setAttribute('aria-expanded', 'true');
    document.getElementById('iig-fusion-mobile-launcher')?.setAttribute('aria-expanded', 'true');
    const closeButton = overlay.querySelector('.iig-fusion-close');
    closeButton?.focus({ preventScroll: true });
    return true;
}

function closeFusionWindow() {
    const overlay = document.getElementById('iig-fusion-overlay');
    if (!overlay || overlay.hidden) return;
    closeFaqHints();
    overlay.hidden = true;
    document.body.classList.remove('iig-fusion-window-open');
    document.getElementById('iig_open_fusion_btn')?.setAttribute('aria-expanded', 'false');
    document.getElementById('iig-fusion-top-launcher-button')?.setAttribute('aria-expanded', 'false');
    document.getElementById('iig-fusion-mobile-launcher')?.setAttribute('aria-expanded', 'false');
    const focusTarget = fusionPreviousFocus?.isConnected
        ? fusionPreviousFocus
        : document.getElementById('iig_open_fusion_btn');
    fusionPreviousFocus = null;
    focusTarget?.focus?.({ preventScroll: true });
}

function mountFusionApplication(settingsRoot) {
    if (!settingsRoot) return null;
    document.getElementById('iig-fusion-overlay')?.remove();
    document.body.classList.remove('iig-fusion-window-open');

    const source = settingsRoot.querySelector('.iig-fusion-source');
    if (!source) return null;
    const nav = source.querySelector('.iig-settings-tabs');
    const panes = source.querySelector('.iig-settings-panes');
    if (!nav || !panes) return null;

    const enableLabel = source.querySelector('#iig_enabled')?.closest('label');
    const presetBar = source.querySelector('.iig-full-presets-bar');
    const overlay = document.createElement('div');
    overlay.id = 'iig-fusion-overlay';
    overlay.className = 'iig-settings iig-fusion-overlay';
    overlay.hidden = true;
    overlay.innerHTML = `
        <section class="iig-fusion-window" role="dialog" aria-modal="true" aria-labelledby="iig-fusion-brand-title">
            <header class="iig-fusion-header">
                <div class="iig-fusion-brand">
                    <span class="iig-fusion-brand-mark"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i></span>
                    <span class="iig-fusion-brand-copy"><strong id="iig-fusion-brand-title">HARUSPICS FUSION</strong><small>CREATIVE WORKSPACE <b>2.0</b></small></span>
                </div>
                <div class="iig-fusion-header-actions">
                    <div class="iig-fusion-enable-host"></div>
                    <button type="button" class="iig-fusion-close" title="Закрыть рабочее пространство" aria-label="Закрыть"><i class="fa-solid fa-xmark" aria-hidden="true"></i></button>
                </div>
            </header>
            <div class="iig-fusion-body">
                <aside class="iig-fusion-sidebar" aria-label="Навигация Haruspics Fusion">
                    <div class="iig-fusion-sidebar-caption">РАБОЧЕЕ ПРОСТРАНСТВО</div>
                    <button type="button" class="iig-fusion-home-button" aria-label="Главная"><i class="fa-solid fa-house" aria-hidden="true"></i><span>Главная</span></button>
                    <div class="iig-fusion-nav-host"></div>
                    <div class="iig-fusion-sidebar-footer"><span class="iig-fusion-status-dot"></span><span><strong>Локальная конфигурация</strong><small>Настройки сохраняются автоматически</small></span></div>
                </aside>
                <main class="iig-fusion-main">
                    <div class="iig-fusion-main-heading">
                        <div><span class="iig-fusion-kicker">HARUSPICS / WORKSPACE</span><h1 id="iig-fusion-page-title">Основное</h1><p id="iig-fusion-page-description"></p></div>
                        <div class="iig-fusion-main-mark" aria-hidden="true">02</div>
                    </div>
                    <section class="iig-fusion-home" aria-label="Главная страница Haruspics Fusion">
                        <div class="iig-fusion-home-hero">
                            <div class="iig-fusion-home-hero-copy">
                                <span class="iig-fusion-kicker">YOUR CREATIVE WORKSPACE</span>
                                <h2>Твоя визуальная мастерская</h2>
                                <p>Создавай изображения, собирай образы персонажей и управляй референсами в одном месте.</p>
                                <div class="iig-fusion-home-actions">
                                    <button type="button" class="iig-fusion-primary-action" data-fusion-action="studio"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Открыть Image Studio</button>
                                    <button type="button" class="iig-fusion-secondary-action" data-fusion-open-tab="prompt" data-fusion-open-sub="generator"><i class="fa-solid fa-pen-nib" aria-hidden="true"></i> Создать промпт</button>
                                </div>
                            </div>
                            <div class="iig-fusion-home-art" aria-hidden="true"><span class="iig-fusion-art-orbit iig-fusion-art-orbit-one"></span><span class="iig-fusion-art-orbit iig-fusion-art-orbit-two"></span><i class="fa-solid fa-wand-magic-sparkles"></i><small>FUSION / 02</small></div>
                        </div>
                        <div class="iig-fusion-home-section-heading"><div><span class="iig-fusion-kicker">WORKSPACE</span><h2>Быстрый доступ</h2></div><span>Выбери инструмент</span></div>
                        <div class="iig-fusion-home-grid">
                            <article class="iig-fusion-home-card iig-fusion-home-card-people"><div class="iig-fusion-home-card-icon"><i class="fa-solid fa-users" aria-hidden="true"></i></div><h3>Персонажи</h3><p>Профили, NPC и визуальные референсы.</p><div class="iig-fusion-home-card-links">
                                <button type="button" data-fusion-open-tab="people" data-fusion-open-sub="profiles">Профили <i class="fa-solid fa-arrow-right"></i></button>
                                <button type="button" data-fusion-open-tab="people" data-fusion-open-sub="npc">NPC <i class="fa-solid fa-arrow-right"></i></button>
                                <button type="button" data-fusion-open-tab="people" data-fusion-open-sub="refgen">API референсов <i class="fa-solid fa-arrow-right"></i></button>
                            </div></article>
                            <article class="iig-fusion-home-card iig-fusion-home-card-prompt"><div class="iig-fusion-home-card-icon"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i></div><h3>Промпты и стили</h3><p>Собирай запросы и настраивай визуальную подачу.</p><div class="iig-fusion-home-card-links">
                                <button type="button" data-fusion-open-tab="prompt" data-fusion-open-sub="generator">Генератор промпта <i class="fa-solid fa-arrow-right"></i></button>
                                <button type="button" data-fusion-open-tab="prompt" data-fusion-open-sub="style">Стили и негативы <i class="fa-solid fa-arrow-right"></i></button>
                            </div></article>
                            <article class="iig-fusion-home-card iig-fusion-home-card-wardrobe"><div class="iig-fusion-home-card-icon"><i class="fa-solid fa-shirt" aria-hidden="true"></i></div><h3>Гардероб</h3><p>Одежда, причёски, аксессуары и макияж.</p><div class="iig-fusion-home-card-links">
                                <button type="button" data-fusion-open-tab="wardrobe" data-fusion-open-sub="outfits">Наряды <i class="fa-solid fa-arrow-right"></i></button>
                                <button type="button" data-fusion-open-tab="wardrobe" data-fusion-open-sub="hair">Причёски <i class="fa-solid fa-arrow-right"></i></button>
                                <button type="button" data-fusion-open-tab="wardrobe" data-fusion-open-sub="accessories">Аксессуары <i class="fa-solid fa-arrow-right"></i></button>
                                <button type="button" data-fusion-open-tab="wardrobe" data-fusion-open-sub="makeup">Макияж <i class="fa-solid fa-arrow-right"></i></button>
                            </div></article>
                            <article class="iig-fusion-home-card iig-fusion-home-card-settings"><div class="iig-fusion-home-card-icon"><i class="fa-solid fa-sliders" aria-hidden="true"></i></div><h3>Настройки генерации</h3><p>Подключение провайдеров, размер и поведение генерации.</p><div class="iig-fusion-home-card-links">
                                <button type="button" data-fusion-open-tab="main" data-fusion-open-sub="api">API и модели <i class="fa-solid fa-arrow-right"></i></button>
                                <button type="button" data-fusion-open-tab="main" data-fusion-open-sub="display">Отображение <i class="fa-solid fa-arrow-right"></i></button>
                                <button type="button" data-fusion-open-tab="main" data-fusion-open-sub="errors">Повторы и логи <i class="fa-solid fa-arrow-right"></i></button>
                            </div></article>
                        </div>
                    </section>
                    <div class="iig-fusion-preset-host"></div>
                    <div class="iig-fusion-pane-host"></div>
                </main>
            </div>
        </section>`;

    document.body.appendChild(overlay);
    mountFusionTopLauncher();
    mountFusionMobileLauncher();
    overlay.querySelector('.iig-fusion-nav-host').appendChild(nav);
    overlay.querySelector('.iig-fusion-pane-host').appendChild(panes);
    if (enableLabel) {
        enableLabel.classList.add('iig-fusion-enable-control');
        enableLabel.removeAttribute('style');
        const labelText = enableLabel.querySelector('span');
        if (labelText) labelText.textContent = 'Генерация включена';
        overlay.querySelector('.iig-fusion-enable-host').appendChild(enableLabel);
    }
    if (presetBar) overlay.querySelector('.iig-fusion-preset-host').appendChild(presetBar);

    source.hidden = true;
    settingsRoot.dataset.fusionMounted = 'true';

    settingsRoot.querySelector('#iig_open_fusion_btn')?.addEventListener('click', () => openFusionWindow());
    overlay.querySelector('.iig-fusion-home-button')?.addEventListener('click', () => showFusionHome(overlay));
    overlay.addEventListener('click', event => {
        const route = event.target.closest?.('[data-fusion-open-tab]');
        if (route) { navigateFusionTo(route.dataset.fusionOpenTab, route.dataset.fusionOpenSub); return; }
        const studioAction = event.target.closest?.('[data-fusion-action="studio"]');
        if (studioAction) {
            const opened = studioController?.open?.();
            if (!opened) navigateFusionTo('main', 'studio');
        }
    });
    overlay.querySelector('.iig-fusion-close')?.addEventListener('click', closeFusionWindow);
    overlay.addEventListener('click', event => {
        if (event.target === overlay) closeFusionWindow();
    });
    overlay.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        // Let the first Escape close an active FAQ hint or nested modal before closing the workspace.
        if (activeFaqSection || event.target.closest('dialog[open], .iig-studio-dialog-backdrop, #iig-wardrobe-modal-overlay')) return;
        event.preventDefault();
        event.stopPropagation();
        closeFusionWindow();
    });

    applySettingsTabs();
    refreshFusionWindowHeader(overlay);
    showFusionHome(overlay);
    return overlay;
}

function createSettingsUI(replaceTarget = null) {
    document.getElementById('iig-fusion-overlay')?.remove();
    document.body.classList.remove('iig-fusion-window-open');
    const settings = getSettings();
    const container = document.getElementById('extensions_settings');
    if (!container) return;

    const html = `
        <div class="iig-settings" id="iig_settings_root">
            <div class="inline-drawer iig-fusion-launcher-wrap">
                <button type="button" class="iig-fusion-launcher" id="iig_open_fusion_btn" aria-haspopup="dialog" aria-controls="iig-fusion-overlay" aria-expanded="false">
                    <span class="iig-fusion-launcher-mark"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i></span>
                    <span class="iig-fusion-launcher-copy"><strong>Haruspics Fusion <b>2.0</b></strong><small>Открыть рабочее пространство</small></span>
                    <span class="iig-fusion-launcher-arrow"><i class="fa-solid fa-arrow-up-right-from-square" aria-hidden="true"></i></span>
                </button>
                <div class="inline-drawer-content iig-fusion-source">

                    <!-- Enable toggle -->
                    <label class="checkbox_label" style="margin-bottom:10px;">
                        <input type="checkbox" id="iig_enabled" ${settings.enabled ? 'checked' : ''}>
                        <span>Включить генерацию картинок</span>
                    </label>

                    <!-- ======= Full settings presets (stays above the tabs) ======= -->
                    <div class="iig-full-presets-bar" title="Сохраняет всё сразу: API и модель, активные стили и негатив, инструкцию промпта и её API, отправку аватаров, режим отображения, инъекции, повторы и т.д. Не сохраняются: гардероб и причёски, профили персонажей, NPC и сами библиотеки стилей/негативов/инструкций (в пресете хранится только какие из них выбраны).">
                        <label for="iig_full_preset_select"><i class="fa-solid fa-floppy-disk"></i> Пресет настроек</label>
                        <select id="iig_full_preset_select" class="flex1"></select>
                        <div class="menu_button" id="iig_full_preset_save" title="Сохранить все текущие настройки как новый пресет"><i class="fa-solid fa-plus"></i></div>
                        <div class="menu_button" id="iig_full_preset_update" title="Перезаписать выбранный пресет текущими настройками"><i class="fa-solid fa-arrows-rotate"></i></div>
                        <div class="menu_button" id="iig_full_preset_rename" title="Переименовать выбранный пресет"><i class="fa-solid fa-pen"></i></div>
                        <div class="menu_button" id="iig_full_preset_delete" title="Удалить выбранный пресет" style="color:#cc5555;"><i class="fa-solid fa-trash"></i></div>
                    </div>

                    <!-- ======= SECTION: Display mode ======= -->
                    <div class="iig-collapsible" data-section-id="display_mode">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>🖼️ Режим отображения</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <div class="flex-row">
                                <label for="iig_image_display_mode">Режим</label>
                                <select id="iig_image_display_mode" class="flex1">
                                    <option value="inline" ${normalizeImageDisplayMode(settings.imageDisplayMode) === 'inline' ? 'selected' : ''}>Инлайн (картинка прямо в тексте)</option>
                                    <option value="extblocks" ${normalizeImageDisplayMode(settings.imageDisplayMode) === 'extblocks' ? 'selected' : ''}>Внешние блоки (HTML-артефакты)</option>
                                </select>
                            </div>
                            <p class="hint">Инлайн: модель ставит тег картинки между абзацами, без HTML-обёрток. Внешние блоки: модель встраивает картинки в HTML/CSS-артефакты (для ExtBlocks).</p>
                            <div class="flex-row">
                                <label for="iig_prompt_panel_position">Блок «Промпт картинки»</label>
                                <select id="iig_prompt_panel_position" class="flex1">
                                    <option value="middle" ${settings.promptPanelPosition !== 'end' ? 'selected' : ''}>В середине ответа</option>
                                    <option value="end" ${settings.promptPanelPosition === 'end' ? 'selected' : ''}>В конце ответа</option>
                                </select>
                            </div>
                            <label class="checkbox_label">
                                <input type="checkbox" id="iig_inject_image_mode" ${settings.injectImageModeInstruction ? 'checked' : ''}>
                                <span>Добавлять инструкцию режима в промпт</span>
                            </label>
                            <p class="hint">Выключите, если инструкция (prompt.md) уже есть в вашем пресете, чтобы не дублировать её.</p>
                            <div class="flex-row">
                                <label for="iig_image_mode_depth">Глубина вставки</label>
                                <input type="number" id="iig_image_mode_depth" class="text_pole" value="${settings.imageModeInjectionDepth || 1}" min="0" max="100" style="width:70px;">
                            </div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Image Studio ======= -->
                    <div class="iig-collapsible" data-section-id="studio">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>🎨 Студия картинок</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <div class="flex-row" style="margin-bottom:8px;">
                                <button type="button" class="menu_button" id="iig_open_studio_btn" style="width:auto;padding:6px 14px;gap:6px;">
                                    <i class="fa-solid fa-palette" aria-hidden="true"></i>
                                    <span>Открыть студию</span>
                                </button>
                            </div>
                            <label class="checkbox_label">
                                <input type="checkbox" id="iig_studio_button_visible" ${settings.studioButtonVisible !== false ? 'checked' : ''}>
                                <span>Показывать кнопку Студии в панели чата</span>
                            </label>
                            <label class="checkbox_label">
                                <input type="checkbox" id="iig_studio_show_meta_badge" ${settings.studioShowMetaBadge !== false ? 'checked' : ''}>
                                <span>Показывать бейдж модели на карточках Студии</span>
                            </label>
                            <label class="checkbox_label">
                                <input type="checkbox" id="iig_studio_confirm_delete" ${settings.studioConfirmDelete !== false ? 'checked' : ''}>
                                <span>Подтверждать удаление картинок в Студии</span>
                            </label>
                            <p class="hint">Студия работает с текущим провайдером (OpenAI GPT Image, Gemini, CloseRouter, Naistera, NovelAI), общим гардеробом и профилями персонажей.</p>
                        </div>
                    </div>

                    <!-- ======= SECTION: API ======= -->
                    <div class="iig-collapsible" data-section-id="api">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>🔌 API и модель</span>
                        </div>
                        <div class="iig-collapsible-content">

                            <!-- Presets -->
                            <div style="display:flex;align-items:center;gap:6px;margin-bottom:8px;">
                                <label style="font-size:13px;color:#9a9292;flex-shrink:0;">Пресет:</label>
                                <select id="iig_preset_select" class="flex1" style="font-size:13px;"></select>
                                <div class="menu_button" id="iig_preset_save" title="Сохранить текущие настройки как новый пресет"><i class="fa-solid fa-floppy-disk"></i></div>
                                <div class="menu_button" id="iig_preset_update" title="Обновить выбранный пресет текущими настройками"><i class="fa-solid fa-arrows-rotate"></i></div>
                                <div class="menu_button" id="iig_preset_delete" title="Удалить выбранный пресет" style="color:#cc5555;"><i class="fa-solid fa-trash"></i></div>
                            </div>

                            <div class="flex-row">
                                <label>Тип API</label>
                                <select id="iig_api_type" class="flex1">
                                    <option value="openai" ${settings.apiType === 'openai' ? 'selected' : ''}>OpenAI Images API (/v1/images)</option>
                                    <option value="openai-chat" ${settings.apiType === 'openai-chat' ? 'selected' : ''}>OpenAI Chat/Router (/v1/chat/completions)</option>
                                    <option value="mixmedia" ${settings.apiType === 'mixmedia' ? 'selected' : ''}>MixMedia (Nano Banana с референсами)</option>
                                    <option value="gemini" ${settings.apiType === 'gemini' ? 'selected' : ''}>Gemini (nano-banana)</option>
                                    <option value="naistera" ${settings.apiType === 'naistera' ? 'selected' : ''}>Naistera (включая NovelAI)</option>
                                    <option value="novelai" ${settings.apiType === 'novelai' ? 'selected' : ''}>NovelAI официальный (через SillyTavern)</option>
                                    <option value="novelai-direct" ${settings.apiType === 'novelai-direct' ? 'selected' : ''}>NovelAI напрямую (свой Access Token)</option>
                                </select>
                            </div>

                            <div class="flex-row ${['novelai', 'novelai-direct'].includes(settings.apiType) ? 'hidden' : ''}" id="iig_endpoint_row">
                                <label>Эндпоинт</label>
                                <input type="text" id="iig_endpoint" class="text_pole flex1" value="${escapeHtml(settings.endpoint || '')}" placeholder="${settings.apiType === 'naistera' ? 'https://naistera.org' : settings.apiType === 'mixmedia' ? 'https://mixmedia.tech' : 'https://api.openai.com'}">
                            </div>

                            <div class="flex-row ${['novelai', 'novelai-direct'].includes(settings.apiType) ? 'hidden' : ''}" id="iig_api_key_row">
                                <label>API ключ</label>
                                <input type="password" id="iig_api_key" class="text_pole flex1" value="${escapeHtml(settings.apiKey || '')}" placeholder="sk-...">
                                <div class="menu_button iig-key-toggle" id="iig_key_toggle"><i class="fa-solid fa-eye"></i></div>
                            </div>

                            <div class="flex-row ${['naistera', 'novelai', 'novelai-direct'].includes(settings.apiType) ? 'hidden' : ''}" id="iig_standard_model_row">
                                <label>Модель</label>
                                <select id="iig_model" class="flex1">
                                    ${settings.model ? `<option value="${escapeHtml(settings.model)}" selected>${escapeHtml(settings.model)}</option>` : '<option value="">Выберите модель</option>'}
                                </select>
                                <div class="menu_button iig-refresh-btn" id="iig_refresh_models" title="Обновить список моделей"><i class="fa-solid fa-arrows-rotate"></i></div>
                            </div>
                            <div class="flex-row ${['naistera', 'novelai', 'novelai-direct'].includes(settings.apiType) ? 'hidden' : ''}" id="iig_manual_model_row">
                                <label for="iig_manual_model">ID вручную</label>
                                <input type="text" id="iig_manual_model" class="text_pole flex1" value="" placeholder="ID модели, если её нет в списке" autocomplete="off">
                            </div>

                            <div id="iig_novelai_section" class="${!['novelai', 'novelai-direct'].includes(settings.apiType) ? 'hidden' : ''}">
                                <div class="flex-row ${settings.apiType !== 'novelai-direct' ? 'hidden' : ''}" id="iig_novelai_token_row">
                                    <label>Access Token</label>
                                    <input type="password" id="iig_novelai_token" class="text_pole flex1" value="${escapeHtml(settings.novelaiApiKey || '')}" autocomplete="off" placeholder="Вставьте NovelAI Access Token">
                                    <div class="menu_button" id="iig_novelai_token_toggle" title="Показать или скрыть токен"><i class="fa-solid fa-eye"></i></div>
                                </div>
                                <div class="flex-row">
                                    <label>Модель NovelAI</label>
                                    <select id="iig_novelai_model" class="flex1">
                                        ${NOVELAI_MODELS.map(([id, name]) => `<option value="${id}" ${settings.novelaiModel === id ? 'selected' : ''}>${name}</option>`).join('')}
                                    </select>
                                    <button type="button" class="menu_button iig-compact-btn" id="iig_novelai_check" title="Проверить подключение NovelAI"><i class="fa-solid fa-plug-circle-check"></i> Проверить</button>
                                </div>
                                <div id="iig_novelai_medium_hint" class="iig-novelai-note ${isNovelAIMediumModel(settings.novelaiModel) ? '' : 'hidden'}">
                                    Для <b>V5 Full Medium</b> фиксированы Steps = 14, Sampler = Euler Ancestral, CFG Rescale = 0 и встроенный Heavy UC. Чтобы убрать лишнее, пишите <code>-вес::тег::</code> в промпте.
                                </div>
                                <div class="iig-api-grid">
                                    <div class="iig-api-field">
                                        <label for="iig_novelai_size">Size</label>
                                        <select id="iig_novelai_size">
                                            ${NOVELAI_SIZE_TIERS.map(([id, label]) => `<option value="${id}" ${settings.novelaiSize === id ? 'selected' : ''}>${label}</option>`).join('')}
                                        </select>
                                    </div>
                                    <div class="iig-api-field ${settings.novelaiSize === 'custom' ? 'hidden' : ''}" id="iig_novelai_aspect_ratio_row">
                                        <label for="iig_novelai_aspect_ratio">Aspect ratio <span id="iig_novelai_dims_preview" class="iig-novelai-dims-preview"></span></label>
                                        <select id="iig_novelai_aspect_ratio">
                                            <option value="random" ${settings.novelaiAspectRatio === 'random' ? 'selected' : ''}>🎲 Случайный</option>
                                            ${NOVELAI_ASPECT_RATIOS.map(r => `<option value="${r}" ${settings.novelaiAspectRatio === r ? 'selected' : ''}>${r}</option>`).join('')}
                                        </select>
                                    </div>
                                    <div class="iig-api-field iig-api-span-2 ${settings.novelaiSize !== 'custom' ? 'hidden' : ''}" id="iig_novelai_custom_size_row">
                                        <label>Ширина × высота</label>
                                        <div class="iig-api-inline-pair">
                                            <input type="number" id="iig_novelai_width" class="text_pole" value="${escapeHtml(settings.novelaiWidth)}" min="64" max="2048" step="64">
                                            <span>×</span>
                                            <input type="number" id="iig_novelai_height" class="text_pole" value="${escapeHtml(settings.novelaiHeight)}" min="64" max="2048" step="64">
                                        </div>
                                    </div>
                                    <div class="iig-api-field">
                                        <label for="iig_novelai_steps">Steps</label>
                                        <input type="number" id="iig_novelai_steps" class="text_pole" value="${escapeHtml(settings.novelaiSteps)}" min="1" max="50" step="1">
                                    </div>
                                    <div class="iig-api-field">
                                        <label for="iig_novelai_scale">CFG scale</label>
                                        <input type="number" id="iig_novelai_scale" class="text_pole" value="${escapeHtml(settings.novelaiScale)}" min="0" max="30" step="0.1">
                                    </div>
                                    <div class="iig-api-field">
                                        <label for="iig_novelai_cfg_rescale">CFG Rescale</label>
                                        <input type="number" id="iig_novelai_cfg_rescale" class="text_pole" value="${escapeHtml(settings.novelaiCfgRescale)}" min="0" max="1" step="0.05">
                                    </div>
                                    <div class="iig-api-field">
                                        <label for="iig_novelai_seed">Seed (-1 = случ.)</label>
                                        <input type="number" id="iig_novelai_seed" class="text_pole" value="${escapeHtml(settings.novelaiSeed)}" min="-1" step="1">
                                    </div>
                                    <div class="iig-api-field">
                                        <label for="iig_novelai_sampler">Sampler</label>
                                        <select id="iig_novelai_sampler">
                                            ${NOVELAI_SAMPLERS.map(([value, label]) => `<option value="${value}" ${settings.novelaiSampler === value ? 'selected' : ''}>${label}</option>`).join('')}
                                        </select>
                                    </div>
                                    <div class="iig-api-field">
                                        <label for="iig_novelai_scheduler">Scheduler</label>
                                        <select id="iig_novelai_scheduler">
                                            ${NOVELAI_SCHEDULERS.map(([value, label]) => `<option value="${value}" ${settings.novelaiScheduler === value ? 'selected' : ''}>${label}</option>`).join('')}
                                        </select>
                                    </div>
                                </div>
                                <div class="flex-row" style="margin-top:6px;">
                                    <label>Negative prompt</label>
                                    <input type="text" id="iig_novelai_negative_prompt" class="text_pole flex1" value="${escapeHtml(settings.novelaiNegativePrompt)}">
                                </div>
                                <div class="iig-novelai-checkboxes">
                                    ${[['variety_boost', 'Variety Boost'], ['decrisper', 'Decrisper'], ['sm', 'SMEA'], ['sm_dyn', 'SMEA Dyn']].map(([id, label]) => {
                                        const key = { sm: 'novelaiSm', sm_dyn: 'novelaiSmDyn', decrisper: 'novelaiDecrisper', variety_boost: 'novelaiVarietyBoost' }[id];
                                        const isSmea = id === 'sm' || id === 'sm_dyn';
                                        return `<label class="checkbox_label" ${isSmea ? `id="iig_novelai_${id}_wrap"` : ''}><input type="checkbox" id="iig_novelai_${id}" ${settings[key] ? 'checked' : ''}><span>${label}${isSmea ? ' <small class="iig-novelai-v3-tag">(только V3)</small>' : ''}</span></label>`;
                                    }).join('')}
                                </div>
                                <p class="hint">Прямой режим не требует доступа к серверу: запрос идёт на image.novelai.net (токен хранится в настройках расширения, изображения-референсы не отправляются).</p>
                            </div>

                            <div id="iig_naistera_section" class="${settings.apiType !== 'naistera' ? 'hidden' : ''}">
                                <div class="flex-row">
                                    <label>Модель Naistera</label>
                                    <select id="iig_naistera_model" class="flex1">
                                        ${settings.naisteraModel ? `<option value="${escapeHtml(settings.naisteraModel)}" selected>${escapeHtml(settings.naisteraModel)}</option>` : '<option value="">Загрузите список моделей</option>'}
                                    </select>
                                    <div class="menu_button iig-refresh-btn" id="iig_refresh_naistera_models" title="Загрузить модели Naistera"><i class="fa-solid fa-arrows-rotate"></i></div>
                                </div>
                                <p class="hint">Токен берётся из Telegram-бота Naistera. Модели NovelAI доступны через этот же провайдер.</p>
                                <div class="iig-api-checkbox-grid">
                                    <label class="checkbox_label">
                                        <input type="checkbox" id="iig_naistera_send_char_avatar" ${settings.naisteraSendCharAvatar ? 'checked' : ''}>
                                        <span>Аватар персонажа</span>
                                    </label>
                                    <label class="checkbox_label">
                                        <input type="checkbox" id="iig_naistera_send_user_avatar" ${settings.naisteraSendUserAvatar ? 'checked' : ''}>
                                        <span>Аватар юзера</span>
                                    </label>
                                </div>
                                <div class="iig-api-grid">
                                    <div class="iig-api-field">
                                        <label for="iig_naistera_aspect_ratio">Aspect Ratio</label>
                                        <select id="iig_naistera_aspect_ratio">
                                            <option value="random" ${settings.naisteraAspectRatio === 'random' ? 'selected' : ''}>🎲 Случайный</option>
                                            ${NAISTERA_ASPECT_RATIOS.map(r => `<option value="${r}" ${(settings.naisteraAspectRatio === RANDOM_ASPECT_RATIO ? '' : nearestAspectRatio(settings.naisteraAspectRatio, NAISTERA_ASPECT_RATIOS)) === r ? 'selected' : ''}>${r}</option>`).join('')}
                                        </select>
                                    </div>
                                    <div class="iig-api-field">
                                        <label for="iig_naistera_preset">Preset</label>
                                        <select id="iig_naistera_preset">
                                            <option value="" ${NAISTERA_PRESETS.includes(String(settings.naisteraPreset || '').toLowerCase()) ? '' : 'selected'}>Без пресета</option>
                                            <option value="digital" ${String(settings.naisteraPreset || '').toLowerCase() === 'digital' ? 'selected' : ''}>Digital</option>
                                            <option value="realism" ${String(settings.naisteraPreset || '').toLowerCase() === 'realism' ? 'selected' : ''}>Realism</option>
                                        </select>
                                    </div>
                                    <div class="iig-api-field">
                                        <label for="iig_naistera_character_descriptions">Описания персонажей</label>
                                        <select id="iig_naistera_character_descriptions">
                                            <option value="none" ${settings.naisteraCharacterDescriptionsMode === 'none' ? 'selected' : ''}>Не отправлять</option>
                                            <option value="as-is" ${settings.naisteraCharacterDescriptionsMode === 'as-is' ? 'selected' : ''}>Как есть</option>
                                            <option value="character-prompt" ${settings.naisteraCharacterDescriptionsMode === 'character-prompt' ? 'selected' : ''}>Блок описаний персонажа</option>
                                        </select>
                                    </div>
                                    <div class="iig-api-field">
                                        <label for="iig_naistera_negative_prompt">Negative prompt</label>
                                        <input type="text" id="iig_naistera_negative_prompt" class="text_pole" value="${escapeHtml(settings.naisteraNegativePrompt || '')}" placeholder="Для поддерживаемых моделей">
                                    </div>
                                </div>
                                <label class="checkbox_label" style="margin-top:6px;">
                                    <input type="checkbox" id="iig_naistera_polling" ${settings.naisteraPolling ? 'checked' : ''}>
                                    <span>Использовать polling для асинхронной генерации</span>
                                </label>
                                <div class="iig-api-grid">
                                    <div class="iig-api-field">
                                        <label for="iig_naistera_poll_interval">Интервал polling (мс)</label>
                                        <input type="number" id="iig_naistera_poll_interval" class="text_pole" value="${settings.naisteraPollIntervalMs}" min="1000" max="30000" step="500">
                                    </div>
                                    <div class="iig-api-field">
                                        <label for="iig_naistera_poll_timeout">Таймаут polling (мс)</label>
                                        <input type="number" id="iig_naistera_poll_timeout" class="text_pole" value="${settings.naisteraPollTimeoutMs}" min="30000" max="900000" step="10000">
                                    </div>
                                </div>
                                <div class="iig-naistera-check">
                                    <div class="flex-row">
                                        <button type="button" class="menu_button" id="iig_naistera_check"><i class="fa-solid fa-stethoscope" aria-hidden="true"></i> Проверить Naistera</button>
                                        <button type="button" class="menu_button" id="iig_naistera_copy_failed" title="Текст последнего запроса, на котором Naistera выдала ошибку"><i class="fa-solid fa-copy" aria-hidden="true"></i> Упавший промпт</button>
                                    </div>
                                    <p class="hint">Находит, что именно Naistera не принимает: модель, формат, описания персонажей или текст сцены. Делает до 3 тестовых генераций, удачные тратят квоту.</p>
                                    <div id="iig_naistera_check_result" class="iig-naistera-check-result" role="status" aria-live="polite"></div>
                                </div>
                            </div>

                            <div class="iig-api-grid ${settings.apiType === 'openai' ? '' : 'hidden'}" id="iig_openai_size_section">
                                <div class="iig-api-field ${settings.apiType === 'openai' ? '' : 'hidden'}" id="iig_openai_size_row">
                                    <label for="iig_size">Размер (OpenAI)</label>
                                    <select id="iig_size">
                                        <option value="1024x1024" ${settings.size === '1024x1024' ? 'selected' : ''}>1024×1024</option>
                                        <option value="1536x1024" ${settings.size === '1536x1024' ? 'selected' : ''}>1536×1024 (широко)</option>
                                        <option value="1024x1536" ${settings.size === '1024x1536' ? 'selected' : ''}>1024×1536 (высоко)</option>
                                        <option value="1792x1024" ${settings.size === '1792x1024' ? 'selected' : ''}>1792×1024 (DALL·E 3 широко)</option>
                                        <option value="1024x1792" ${settings.size === '1024x1792' ? 'selected' : ''}>1024×1792 (DALL·E 3 высоко)</option>
                                        <option value="auto" ${settings.size === 'auto' ? 'selected' : ''}>auto</option>
                                        <option value="random" ${settings.size === 'random' ? 'selected' : ''}>🎲 Случайный (широко / высоко / квадрат)</option>
                                    </select>
                                </div>
                                <div class="iig-api-field ${settings.apiType === 'openai' ? '' : 'hidden'}" id="iig_quality_row">
                                    <label for="iig_quality">Качество (OpenAI)</label>
                                    <select id="iig_quality">
                                        <option value="auto" ${settings.quality === 'auto' ? 'selected' : ''}>auto</option>
                                        <option value="low" ${settings.quality === 'low' ? 'selected' : ''}>low (GPT Image)</option>
                                        <option value="medium" ${settings.quality === 'medium' ? 'selected' : ''}>medium (GPT Image)</option>
                                        <option value="high" ${settings.quality === 'high' ? 'selected' : ''}>high (GPT Image)</option>
                                        <option value="standard" ${settings.quality === 'standard' ? 'selected' : ''}>standard (DALL·E 3 / → medium)</option>
                                        <option value="hd" ${settings.quality === 'hd' ? 'selected' : ''}>hd (DALL·E 3 / → high)</option>
                                    </select>
                                </div>
                            </div>

                            <div class="${['gemini', 'openai-chat'].includes(settings.apiType) ? '' : 'hidden'}" id="iig_aspect_size_section">
                                <h5>Разрешение изображений</h5>
                                <div class="iig-api-grid">
                                    <div class="iig-api-field">
                                        <label for="iig_aspect_ratio">Aspect Ratio</label>
                                        <select id="iig_aspect_ratio">
                                            <option value="random" ${settings.aspectRatio === 'random' ? 'selected' : ''}>🎲 Случайный</option>
                                            ${['1:1','2:3','3:2','3:4','4:3','4:5','5:4','9:16','16:9','21:9'].map(r =>
                                                `<option value="${r}" ${settings.aspectRatio === r ? 'selected' : ''}>${r}</option>`
                                            ).join('')}
                                        </select>
                                    </div>
                                    <div class="iig-api-field">
                                        <label for="iig_image_size">Image Size</label>
                                        <select id="iig_image_size">
                                            ${['1K','2K','4K'].map(s =>
                                                `<option value="${s}" ${settings.imageSize === s ? 'selected' : ''}>${s}</option>`
                                            ).join('')}
                                        </select>
                                    </div>
                                </div>
                                <p class="hint">Для Gemini и Router (OpenRouter/CloseRouter). 1K ≈ 1024px, 2K ≈ 2048px, 4K ≈ 4096px по длинной стороне.</p>
                                <label class="checkbox_label">
                                    <input type="checkbox" id="iig_gemini_random_format" ${settings.geminiRandomFormat ? 'checked' : ''}>
                                    <span>Случайный формат (aspect ratio) для каждой картинки</span>
                                </label>
                            </div>

                        </div>
                    </div>

                    <!-- ======= SECTION: Image prompt generator ======= -->
                    <div class="iig-collapsible" data-section-id="prompt_generator">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-wand-magic-sparkles iig-collapse-icon"></i>
                            <span>🪄 Генератор промпта картинки</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <p class="hint">Отдельная текстовая модель создаёт prompt из сообщения. Она не изменяет основной текст чата.</p>
                            <div class="flex-row">
                                <label>Подключение</label>
                                <select id="iig_prompt_gen_source" class="flex1">
                                    <option value="tavern" ${settings.promptGenSource === 'tavern' ? 'selected' : ''}>Подключение SillyTavern (текущее)</option>
                                    <option value="tavern-profile" ${settings.promptGenSource === 'tavern-profile' ? 'selected' : ''}>Профиль подключения SillyTavern</option>
                                    <option value="custom" ${settings.promptGenSource === 'custom' ? 'selected' : ''}>Свой API (Endpoint + ключ)</option>
                                </select>
                            </div>
                            <div class="flex-row ${settings.promptGenSource !== 'tavern-profile' ? 'hidden' : ''}" id="iig_prompt_gen_profile_row">
                                <label>Профиль SillyTavern</label>
                                <select id="iig_prompt_gen_profile" class="flex1"></select>
                                <button type="button" class="menu_button" id="iig_refresh_prompt_gen_profiles" title="Обновить список профилей SillyTavern"><i class="fa-solid fa-arrows-rotate"></i></button>
                            </div>
                            <div id="iig_prompt_gen_custom_section" class="${settings.promptGenSource !== 'custom' ? 'hidden' : ''}">
                                <div class="flex-row"><label>Endpoint</label><input type="text" id="iig_prompt_gen_endpoint" class="text_pole flex1" value="${escapeHtml(settings.promptGenEndpoint || '')}" placeholder="Пусто = основной endpoint"></div>
                                <div class="flex-row"><label>API ключ</label><input type="password" id="iig_prompt_gen_api_key" class="text_pole flex1" value="${escapeHtml(settings.promptGenApiKey || '')}" placeholder="Пусто = основной ключ"><div class="menu_button iig-key-toggle" id="iig_prompt_gen_key_toggle" title="Показать или скрыть ключ"><i class="fa-solid fa-eye"></i></div></div>
                            </div>
                            <div class="flex-row"><label>Модель</label><select id="iig_prompt_gen_model" class="flex1"><option value="">-- Модель подключения SillyTavern --</option>${settings.promptGenModel ? `<option value="${escapeHtml(settings.promptGenModel)}" selected>${escapeHtml(settings.promptGenModel)}</option>` : ''}</select><button type="button" class="menu_button" id="iig_refresh_prompt_gen_models" title="Загрузить список моделей"><i class="fa-solid fa-arrows-rotate"></i></button></div>
                            <div class="flex-row"><label>Инструкция</label><select id="iig_prompt_instruction_select" class="flex1"></select></div>
                            <div class="flex-row"><label>Формат (инструкция)</label><select id="iig_prompt_instruction_ratio_mode" class="flex1"><option value="inherit">По настройкам провайдера</option><option value="random">Случайный</option><option value="random_23_169">Случайный (2:3 / 16:9)</option><option value="2:3">2:3 (вертикальный)</option><option value="3:2">3:2 (горизонтальный)</option><option value="1:1">1:1 (квадрат)</option><option value="9:16">9:16 (высокий)</option><option value="16:9">16:9 (широкий)</option></select></div>
                            <div class="flex-row"><label>Название</label><input type="text" id="iig_prompt_instruction_name" class="text_pole flex1"></div>
                            <textarea id="iig_prompt_instruction_text" class="text_pole" rows="7" placeholder="Инструкция для текстовой модели..."></textarea>
                            <div class="iig-prompt-instruction-actions"><button type="button" class="menu_button" id="iig_prompt_instruction_save"><i class="fa-solid fa-floppy-disk"></i> Сохранить</button><button type="button" class="menu_button" id="iig_prompt_instruction_new"><i class="fa-solid fa-plus"></i> Создать свою</button><button type="button" class="menu_button" id="iig_prompt_instruction_restore"><i class="fa-solid fa-rotate-left"></i> Восстановить</button><button type="button" class="menu_button" id="iig_prompt_instruction_delete"><i class="fa-solid fa-trash"></i> Удалить</button></div>
                            <label class="checkbox_label" style="margin-top:6px;">
                                <input type="checkbox" id="iig_dual_prompt_enabled" ${settings.dualPromptEnabled ? 'checked' : ''}>
                                <span>Генерировать 2 промпта одновременно (второй слот)</span>
                            </label>
                            <div class="flex-row ${settings.dualPromptEnabled ? '' : 'hidden'}" id="iig_second_prompt_row"><label>Второй слот</label><select id="iig_second_prompt_instruction_select" class="flex1"></select></div>
                            <div class="iig-api-grid" style="margin-top:6px;">
                                <div class="iig-api-field">
                                    <label for="iig_prompt_gen_max_tokens">Max tokens</label>
                                    <input type="number" id="iig_prompt_gen_max_tokens" class="text_pole" value="${escapeHtml(settings.promptGenMaxTokens)}" min="64" max="8192">
                                </div>
                                <div class="iig-api-field">
                                    <label for="iig_prompt_gen_temperature">Temperature <span id="iig_prompt_gen_temp_hint" class="iig-temp-hint"></span></label>
                                    <div class="iig-temp-row">
                                        <input type="number" id="iig_prompt_gen_temperature" class="text_pole flex1" value="${escapeHtml(settings.promptGenTemperature)}" min="0" max="2" step="0.05">
                                        <button type="button" class="menu_button iig-temp-reset hidden" id="iig_prompt_gen_temp_reset" title="Сбросить ручную температуру на авто-подбор для этой модели"><i class="fa-solid fa-rotate-left"></i></button>
                                    </div>
                                </div>
                            </div>
                            <label class="checkbox_label" style="margin-top:6px;">
                                <input type="checkbox" id="iig_prompt_gen_auto_temperature" ${settings.promptGenAutoTemperature !== false ? 'checked' : ''}>
                                <span>Авто-температура по модели (ручные правки запоминаются)</span>
                            </label>
                        </div>
                    </div>

                    <!-- ======= SECTION: Style ======= -->
                    <div class="iig-collapsible" data-section-id="style">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>🎨 Стиль по умолчанию</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <textarea id="iig_default_style" class="text_pole" rows="3" placeholder="Стиль, добавляемый ко всем генерациям...">${escapeHtml(settings.defaultStyle || '')}</textarea>
                            <p class="hint">Этот стиль будет добавлен к каждому промпту автоматически.</p>
                            <hr>
                            <div style="display:flex;align-items:center;gap:6px;margin:8px 0;">
                                <input type="text" id="iig_style_name" class="text_pole" placeholder="Название стиля..." style="flex:1;">
                                <div class="menu_button" id="iig_style_add"><i class="fa-solid fa-plus"></i> Добавить</div>
                                <input type="file" id="iig_style_preview_file" accept="image/*" style="display:none;">
                            </div>
                            <textarea id="iig_style_prompt" class="text_pole" rows="3" placeholder="Prompt стиля, например: cinematic anime style, soft lighting..."></textarea>
                            <textarea id="iig_style_negative_prompt" class="text_pole" rows="2" placeholder="Негативный промпт стиля (необязательно)..."></textarea>
                            <div style="display:flex;align-items:center;justify-content:space-between;margin:6px 0;gap:8px;">
                                <span id="iig_style_gallery_active_info" class="hint">Активные стили не выбраны</span>
                                <div class="menu_button" id="iig_style_clear_active"><i class="fa-solid fa-ban"></i> Снять все</div>
                            </div>
                            <div id="iig_style_gallery_grid" class="iig-style-gallery-grid"></div>
                            <hr>
                            <h4>🚫 Галерея негативов</h4>
                            <div style="display:flex;align-items:center;gap:6px;margin:8px 0;"><input type="text" id="iig_negative_name" class="text_pole" placeholder="Название" style="flex:1"><button type="button" class="menu_button" id="iig_negative_add"><i class="fa-solid fa-plus"></i> Добавить</button></div>
                            <textarea id="iig_negative_prompt" class="text_pole" rows="3" placeholder="blurry, low quality, bad anatomy..."></textarea>
                            <div style="display:flex;align-items:center;justify-content:space-between;margin:6px 0;gap:8px;"><span id="iig_negative_gallery_active_info" class="hint">Негатив не выбран</span><button type="button" class="menu_button" id="iig_negative_clear_active"><i class="fa-solid fa-ban"></i> Снять</button></div>
                            <div id="iig_negative_gallery_grid" class="iig-negative-gallery-grid"></div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Avatars ======= -->
                    <div class="iig-collapsible" data-section-id="avatars">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>👤 Аватары и референсы</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <div id="iig_avatar_part_common">
                            <label class="checkbox_label">
                                <input type="checkbox" id="iig_auto_detect_names" ${settings.autoDetectNames ? 'checked' : ''}>
                                <span>Авто-определение имён в промпте</span>
                            </label>
                            <p class="hint">Персонаж, юзер и NPC попадают в картинку (лицо, внешность, наряд), только если их имя есть в промпте. Имена ищутся и транслитом (Иван → Ivan), дополнительные имена — в профилях и у NPC. «Всегда отправлять» ниже добавляет человека даже без упоминания; для NovelAI эти галочки не действуют.</p>

                            </div>
                            <div id="iig_avatar_part_char">
                            <label class="checkbox_label">
                                <input type="checkbox" id="iig_send_char_avatar" ${settings.sendCharAvatar ? 'checked' : ''}>
                                <span>Всегда отправлять аватар персонажа</span>
                            </label>
                            <div id="iig-char-avatar-preview" class="iig-avatar-preview" style="margin-bottom:8px;">
                                <img src="" alt="Аватар персонажа">
                            </div>

                            </div>
                            <div id="iig_avatar_part_user">
                            <label class="checkbox_label">
                                <input type="checkbox" id="iig_send_user_avatar" ${settings.sendUserAvatar ? 'checked' : ''}>
                                <span>Всегда отправлять аватар юзера</span>
                            </label>

                            <div id="iig_user_avatar_row" style="margin-top:4px;">
                                <div class="flex-row">
                                    <label>Аватар юзера</label>
                                    <div class="iig-avatar-dropdown flex1" id="iig_avatar_dropdown">
                                        <div class="iig-avatar-dropdown-selected" id="iig_avatar_dropdown_selected">
                                            ${settings.userAvatarFile
                                                ? `<img class="iig-dropdown-thumb" src="/User Avatars/${encodeURIComponent(settings.userAvatarFile)}">
                                                   <span class="iig-dropdown-text">${settings.userAvatarFile}</span>`
                                                : `<div class="iig-dropdown-placeholder"><i class="fa-solid fa-user"></i></div>
                                                   <span class="iig-dropdown-text">Не выбран</span>`
                                            }
                                            <i class="fa-solid fa-chevron-down iig-dropdown-arrow"></i>
                                        </div>
                                        <div class="iig-avatar-dropdown-list" id="iig_avatar_dropdown_list"></div>
                                    </div>
                                    <div class="menu_button iig-refresh-btn" id="iig_refresh_avatars" title="Обновить список"><i class="fa-solid fa-arrows-rotate"></i></div>
                                </div>
                            </div>
                            </div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Wardrobe Char ======= -->
                    <div class="iig-collapsible" data-section-id="wardrobe_char">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>👗 Гардероб — Персонаж</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
                                <input type="text" id="iig_wardrobe_char_name" class="text_pole flex1" placeholder="Название наряда...">
                                <div class="menu_button" id="iig_wardrobe_char_add"><i class="fa-solid fa-plus"></i> Добавить</div>
                                <button type="button" class="menu_button" id="iig_wardrobe_char_text" title="Создать наряд без изображения">Текст</button>
                                <input type="file" id="iig_wardrobe_char_file" accept="image/*" multiple style="display:none;">
                            </div>
                            <div id="iig_wardrobe_char"></div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Wardrobe User ======= -->
                    <div class="iig-collapsible" data-section-id="wardrobe_user">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>👗 Гардероб — Юзер</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
                                <input type="text" id="iig_wardrobe_user_name" class="text_pole flex1" placeholder="Название наряда...">
                                <div class="menu_button" id="iig_wardrobe_user_add"><i class="fa-solid fa-plus"></i> Добавить</div>
                                <button type="button" class="menu_button" id="iig_wardrobe_user_text" title="Создать наряд без изображения">Текст</button>
                                <input type="file" id="iig_wardrobe_user_file" accept="image/*" multiple style="display:none;">
                            </div>
                            <div id="iig_wardrobe_user"></div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Wardrobe Injection ======= -->
                    <div class="iig-collapsible" data-section-id="wardrobe_inject">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>💉 Отправка гардероба и инжект в чат</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <label class="checkbox_label">
                                <input type="checkbox" id="iig_inject_wardrobe" ${settings.injectWardrobeToChat ? 'checked' : ''}>
                                <span>Инжектить описание одежды в чат</span>
                            </label>
                            <p class="hint">Описание активной одежды будет добавлено в контекст для текстовой модели.</p>
                            <div class="flex-row">
                                <label for="iig_wardrobe_send_mode">В генерацию картинок</label>
                                <select id="iig_wardrobe_send_mode" class="flex1">
                                    <option value="both" ${settings.wardrobeSendMode === 'both' ? 'selected' : ''}>Фото + текст</option>
                                    <option value="text" ${settings.wardrobeSendMode === 'text' ? 'selected' : ''}>Только текст</option>
                                    <option value="none" ${settings.wardrobeSendMode === 'none' ? 'selected' : ''}>Не отправлять</option>
                                </select>
                            </div>
                            <p class="hint">Для гардероба персонажа и юзера. NovelAI получает только описание независимо от наличия фото. Для Naistera можно выбрать «Только текст». Инжект в чат настраивается отдельно.</p>
                            <div class="flex-row">
                                <label>Глубина инжекта</label>
                                <input type="number" id="iig_wardrobe_injection_depth" class="text_pole" value="${settings.wardrobeInjectionDepth || 1}" min="0" max="100" style="width:70px;">
                            </div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Hairstyle Char ======= -->
                    <div class="iig-collapsible" data-section-id="hairstyle_char">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>✂️ Причёски — Персонаж</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
                                <input type="text" id="iig_hairstyle_char_name" class="text_pole flex1" placeholder="Название причёски...">
                                <div class="menu_button" id="iig_hairstyle_char_add"><i class="fa-solid fa-plus"></i> Добавить</div>
                                <button type="button" class="menu_button" id="iig_hairstyle_char_text" title="Добавить причёску без картинки">Текст</button>
                                <input type="file" id="iig_hairstyle_char_file" accept="image/*" style="display:none;">
                            </div>
                            <div id="iig_hairstyle_char" style="max-height:400px;overflow-y:auto;"></div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Hairstyle User ======= -->
                    <div class="iig-collapsible" data-section-id="hairstyle_user">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>✂️ Причёски — Юзер</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
                                <input type="text" id="iig_hairstyle_user_name" class="text_pole flex1" placeholder="Название причёски...">
                                <div class="menu_button" id="iig_hairstyle_user_add"><i class="fa-solid fa-plus"></i> Добавить</div>
                                <button type="button" class="menu_button" id="iig_hairstyle_user_text" title="Добавить причёску без картинки">Текст</button>
                                <input type="file" id="iig_hairstyle_user_file" accept="image/*" style="display:none;">
                            </div>
                            <div id="iig_hairstyle_user" style="max-height:400px;overflow-y:auto;"></div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Makeup Char ======= -->
                    <div class="iig-collapsible" data-section-id="makeup_char">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>💄 Макияж — Персонаж</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
                                <input type="text" id="iig_makeup_char_name" class="text_pole flex1" placeholder="Название макияжа...">
                                <div class="menu_button" id="iig_makeup_char_add"><i class="fa-solid fa-plus"></i> Добавить</div>
                                <button type="button" class="menu_button" id="iig_makeup_char_text" title="Добавить макияж без картинки">Текст</button>
                                <input type="file" id="iig_makeup_char_file" accept="image/*" style="display:none;">
                            </div>
                            <div id="iig_makeup_char" style="max-height:400px;overflow-y:auto;"></div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Makeup User ======= -->
                    <div class="iig-collapsible" data-section-id="makeup_user">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>💄 Макияж — Юзер</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
                                <input type="text" id="iig_makeup_user_name" class="text_pole flex1" placeholder="Название макияжа...">
                                <div class="menu_button" id="iig_makeup_user_add"><i class="fa-solid fa-plus"></i> Добавить</div>
                                <button type="button" class="menu_button" id="iig_makeup_user_text" title="Добавить макияж без картинки">Текст</button>
                                <input type="file" id="iig_makeup_user_file" accept="image/*" style="display:none;">
                            </div>
                            <div id="iig_makeup_user" style="max-height:400px;overflow-y:auto;"></div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Accessory Char ======= -->
                    <div class="iig-collapsible" data-section-id="accessory_char">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>💎 Аксессуары — Персонаж</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
                                <input type="text" id="iig_accessory_char_name" class="text_pole flex1" placeholder="Название аксессуара...">
                                <div class="menu_button" id="iig_accessory_char_add"><i class="fa-solid fa-plus"></i> Добавить</div>
                                <button type="button" class="menu_button" id="iig_accessory_char_text" title="Добавить аксессуар без картинки">Текст</button>
                                <input type="file" id="iig_accessory_char_file" accept="image/*" style="display:none;">
                            </div>
                            <div id="iig_accessory_char" style="max-height:400px;overflow-y:auto;"></div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Accessory User ======= -->
                    <div class="iig-collapsible" data-section-id="accessory_user">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>💎 Аксессуары — Юзер</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <div style="display:flex;align-items:center;gap:6px;margin-bottom:6px;">
                                <input type="text" id="iig_accessory_user_name" class="text_pole flex1" placeholder="Название аксессуара...">
                                <div class="menu_button" id="iig_accessory_user_add"><i class="fa-solid fa-plus"></i> Добавить</div>
                                <button type="button" class="menu_button" id="iig_accessory_user_text" title="Добавить аксессуар без картинки">Текст</button>
                                <input type="file" id="iig_accessory_user_file" accept="image/*" style="display:none;">
                            </div>
                            <div id="iig_accessory_user" style="max-height:400px;overflow-y:auto;"></div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Hairstyle Send Mode ======= -->
                    <div class="iig-collapsible" data-section-id="hairstyle_mode">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>✂️ Режим отправки причёсок, макияжа и аксессуаров</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <div class="iig-api-grid">
                                <div class="iig-api-field">
                                    <label for="iig_hairstyle_send_mode">Причёски</label>
                                    <select id="iig_hairstyle_send_mode">
                                        <option value="both" ${settings.hairstyleSendMode === 'both' ? 'selected' : ''}>Фото + текст</option>
                                        <option value="text" ${settings.hairstyleSendMode === 'text' ? 'selected' : ''}>Только текст</option>
                                        <option value="none" ${settings.hairstyleSendMode === 'none' ? 'selected' : ''}>Не отправлять</option>
                                    </select>
                                </div>
                                <div class="iig-api-field">
                                    <label for="iig_makeup_send_mode">Макияж</label>
                                    <select id="iig_makeup_send_mode">
                                        <option value="both" ${settings.makeupSendMode === 'both' ? 'selected' : ''}>Фото + текст</option>
                                        <option value="text" ${settings.makeupSendMode === 'text' ? 'selected' : ''}>Только текст</option>
                                        <option value="none" ${settings.makeupSendMode === 'none' ? 'selected' : ''}>Не отправлять</option>
                                    </select>
                                </div>
                                <div class="iig-api-field iig-api-span-2">
                                    <label for="iig_accessory_send_mode">Аксессуары</label>
                                    <select id="iig_accessory_send_mode">
                                        <option value="both" ${settings.accessorySendMode === 'both' ? 'selected' : ''}>Фото + текст</option>
                                        <option value="text" ${settings.accessorySendMode === 'text' ? 'selected' : ''}>Только текст</option>
                                        <option value="none" ${settings.accessorySendMode === 'none' ? 'selected' : ''}>Не отправлять</option>
                                    </select>
                                </div>
                            </div>
                            <p class="hint">Причёска и макияж встраиваются в базовое описание внешности (заменяя старую причёску/макияж, не трогая цвет волос и глаз).</p>
                            <button type="button" class="menu_button" id="iig_seed_starter_cosmetics" style="margin-top:6px;"><i class="fa-solid fa-sparkles"></i> Вернуть базовый набор (причёски, макияж, аксессуары)</button>
                        </div>
                    </div>

                    <!-- ======= SECTION: Vision API ======= -->
                    <div class="iig-collapsible" data-section-id="vision">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>🤖 Vision API для описаний одежды и внешности</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <p class="hint">Отдельный API для генерации текстовых описаний одежды по картинке. Если не настроено, используется основной API.</p>
                            <div class="flex-row">
                                <label>Эндпоинт</label>
                                <input type="text" id="iig_wardrobe_desc_endpoint" class="text_pole flex1" value="${escapeHtml(settings.wardrobeDescEndpoint || '')}" placeholder="Оставьте пустым для основного">
                            </div>
                            <div class="flex-row">
                                <label>API ключ</label>
                                <input type="password" id="iig_wardrobe_desc_api_key" class="text_pole flex1" value="${escapeHtml(settings.wardrobeDescApiKey || '')}" placeholder="Оставьте пустым для основного">
                                <div class="menu_button iig-key-toggle" id="iig_desc_key_toggle"><i class="fa-solid fa-eye"></i></div>
                            </div>
                            <div class="flex-row">
                                <label>Модель</label>
                                <select id="iig_wardrobe_desc_model" class="flex1">
                                    ${settings.wardrobeDescModel ? `<option value="${escapeHtml(settings.wardrobeDescModel)}" selected>${escapeHtml(settings.wardrobeDescModel)}</option>` : '<option value="">Выберите модель</option>'}
                                </select>
                                <div class="menu_button iig-refresh-btn" id="iig_refresh_desc_models" title="Обновить"><i class="fa-solid fa-arrows-rotate"></i></div>
                            </div>
                            <div class="flex-row">
                                <label title="Как описывать одежду, причёски и внешность по картинке">Формат описаний</label>
                                <select id="iig_wardrobe_desc_format" class="flex1">
                                    <option value="banana" ${getVisionDescFormat(settings) === 'banana' ? 'selected' : ''}>Nano Banana / GPT — текстом</option>
                                    <option value="novelai" ${getVisionDescFormat(settings) === 'novelai' ? 'selected' : ''}>NovelAI — тегами</option>
                                </select>
                            </div>
                            <p class="hint">NovelAI плохо переносит длинные описания прозой: они перебивают стиль картинки. В режиме «тегами» одежда, причёски и внешность (кнопки описания в гардеробе, у NPC и в профилях) описываются короткими тегами без слов про фото и реализм. Уже готовые описания не меняются — нажмите «Описать» ещё раз.</p>
                            <div class="flex-row ${getVisionDescFormat(settings) === 'banana' ? '' : 'hidden'}" id="iig_wardrobe_desc_prompt_row" style="align-items:flex-start;">
                                <label>Промпт (текст)</label>
                                <textarea id="iig_wardrobe_desc_prompt" class="text_pole flex1" rows="3">${escapeHtml(settings.wardrobeDescPrompt || '')}</textarea>
                            </div>
                            <div class="flex-row ${getVisionDescFormat(settings) === 'novelai' ? '' : 'hidden'}" id="iig_wardrobe_desc_prompt_novelai_row" style="align-items:flex-start;">
                                <label>Промпт (теги)</label>
                                <textarea id="iig_wardrobe_desc_prompt_novelai" class="text_pole flex1" rows="4">${escapeHtml(settings.wardrobeDescPromptNovelAI || '')}</textarea>
                            </div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Reference Generator API ======= -->
                    <div class="iig-collapsible" data-section-id="refgen">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>🧬 API для генератора референсов</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <p class="hint">Альтернативный API для генерации референсов тел и образов. В гардеробе можно переключаться между основным API и этим. Для AI-уточнения описаний используется модель промптов (раздел «Генерация промпта»).</p>
                            <div class="flex-row">
                                <label>Эндпоинт</label>
                                <input type="text" id="iig_refgen_endpoint" class="text_pole flex1" value="${escapeHtml(settings.refGenEndpoint || '')}" placeholder="https://api.example.com/v1">
                            </div>
                            <div class="flex-row">
                                <label>API ключ</label>
                                <input type="password" id="iig_refgen_api_key" class="text_pole flex1" value="${escapeHtml(settings.refGenApiKey || '')}">
                                <div class="menu_button iig-key-toggle" id="iig_refgen_key_toggle"><i class="fa-solid fa-eye"></i></div>
                            </div>
                            <div class="flex-row">
                                <label>Модель</label>
                                <input type="text" id="iig_refgen_model" class="text_pole flex1" value="${escapeHtml(settings.refGenModel || '')}" placeholder="gpt-4o">
                            </div>
                        </div>
                    </div>

                    <!-- ======= SECTION: NPC ======= -->
                    <div class="iig-collapsible" data-section-id="npc">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>🎭 NPC-референсы</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <p class="hint">Добавьте NPC с картинками. Если имя NPC появляется в промпте картинки, его аватар будет отправлен как референс.</p>
                            <div class="iig-profile-field iig-npc-describe-settings">
                                <label for="iig_npc_desc_format">Как описывать внешность и наряды NPC по картинке</label>
                                <div class="iig-profiles-describe-controls">${describeFormatSelectHtml('iig_npc_desc_format', 'iig-npc-desc-format', getNpcDescFormat(settings))}</div>
                            </div>
                            <div style="display:flex;align-items:center;gap:6px;margin-bottom:8px;">
                                <button type="button" class="menu_button" id="iig_npc_add"><i class="fa-solid fa-plus"></i> Добавить NPC</button>
                            </div>
                            <div id="iig_npc_list"></div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Character Profiles ======= -->
                    <div class="iig-collapsible" data-section-id="character_library">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>👤 Профили персонажей</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <p class="hint">Нажмите на большую аватарку, чтобы выбрать картинку: основную аватарку, другую персону или персонажа, или свои рефы — их можно загрузить несколько и выбирать из списка. Имена, «+ описание внешности из карточки» и поиск имени в промпте берутся у персоны и бота, выбранных здесь, а не у активной персоны таверны. RPG-режим позволяет добавить несколько персонажей в одну карточку бота — их рефы и описания отправляются, только если имя встречается в промпте.</p>
                            <div id="iig_character_library"></div>
                        </div>
                    </div>

                    <!-- ======= SECTION: Error Handling & Logs ======= -->
                    <div class="iig-collapsible" data-section-id="errors">
                        <div class="iig-collapsible-header">
                            <i class="fa-solid fa-chevron-down iig-collapse-icon"></i>
                            <span>⚙️ Генерация и ошибки</span>
                        </div>
                        <div class="iig-collapsible-content">
                            <div class="flex-row">
                                <label>Макс. повторов</label>
                                <input type="number" id="iig_max_retries" class="text_pole" value="${settings.maxRetries}" min="0" max="10" style="width:70px;">
                            </div>
                            <div class="flex-row">
                                <label>Задержка повтора (мс)</label>
                                <input type="number" id="iig_retry_delay" class="text_pole" value="${settings.retryDelay}" min="500" max="30000" step="500" style="width:90px;">
                            </div>
                            <div class="flex-row">
                                <label>Таймаут (сек)</label>
                                <input type="number" id="iig_request_timeout" class="text_pole" value="${settings.requestTimeout}" min="10" max="600" style="width:70px;">
                            </div>
                            <div style="margin-top:8px;">
                                <div class="menu_button" id="iig_export_logs"><i class="fa-solid fa-download"></i> Экспорт логов</div>
                            </div>
                        </div>
                    </div>

                </div>
            </div>
        </div>
    `;

    if (replaceTarget) {
        // Rebuild in place: drop the old panel before binding so ids stay unique.
        replaceTarget.insertAdjacentHTML('afterend', html);
        replaceTarget.remove();
    } else {
        container.insertAdjacentHTML('beforeend', html);
    }

    organizeSettingsTabs();
    mountFusionApplication(document.getElementById('iig_settings_root'));
    bindSettingsEvents();
    bindFullPresetEvents();
    initCollapsibleSections();
    initFaqButtons();
    updateCharAvatarPreview();
    renderPresetSelect();
    renderFullPresetSelect();
}

let avatarDropdownOutsideClickBound = false;

function bindSettingsEvents() {
    const settings = getSettings();

    const syncNovelAIControlsUI = () => {
        const s = getSettings();
        const isCustom = s.novelaiSize === 'custom';
        const isMedium = isNovelAIMediumModel(s.novelaiModel);
        const isV4Plus = isNovelAIV4OrNewer(s.novelaiModel);

        document.getElementById('iig_novelai_aspect_ratio_row')?.classList.toggle('hidden', isCustom);
        document.getElementById('iig_novelai_custom_size_row')?.classList.toggle('hidden', !isCustom);
        document.getElementById('iig_novelai_medium_hint')?.classList.toggle('hidden', !isMedium);

        const previewEl = document.getElementById('iig_novelai_dims_preview');
        if (previewEl) {
            if (s.novelaiAspectRatio === RANDOM_ASPECT_RATIO) {
                previewEl.textContent = 'случайный';
            } else {
                const [w, h] = resolveNovelAIDimensions(s);
                previewEl.textContent = `${w} × ${h}`;
            }
        }

        const stepsEl = document.getElementById('iig_novelai_steps');
        if (stepsEl) {
            stepsEl.disabled = isMedium;
            stepsEl.value = isMedium ? 14 : s.novelaiSteps;
        }
        const samplerEl = document.getElementById('iig_novelai_sampler');
        if (samplerEl) {
            samplerEl.disabled = isMedium;
            samplerEl.value = isMedium ? 'k_euler_ancestral' : s.novelaiSampler;
        }
        const rescaleEl = document.getElementById('iig_novelai_cfg_rescale');
        if (rescaleEl) {
            rescaleEl.disabled = isMedium;
            rescaleEl.value = isMedium ? 0 : s.novelaiCfgRescale;
        }

        for (const [id, field] of [['sm', 'novelaiSm'], ['sm_dyn', 'novelaiSmDyn']]) {
            const cb = document.getElementById(`iig_novelai_${id}`);
            const wrap = document.getElementById(`iig_novelai_${id}_wrap`);
            if (cb) {
                cb.disabled = isV4Plus;
                cb.checked = isV4Plus ? false : !!s[field];
            }
            if (wrap) wrap.classList.toggle('iig-novelai-check-disabled', isV4Plus);
        }
    };

    const updateProviderVisibility = (type) => {
        document.getElementById('iig_endpoint_row')?.classList.toggle('hidden', ['novelai', 'novelai-direct'].includes(type));
        document.getElementById('iig_api_key_row')?.classList.toggle('hidden', ['novelai', 'novelai-direct'].includes(type));
        document.getElementById('iig_standard_model_row')?.classList.toggle('hidden', ['naistera', 'novelai', 'novelai-direct'].includes(type));
        // Images API uses pixel size/quality; Chat/Router and Gemini use aspect ratio + image size
        document.getElementById('iig_openai_size_section')?.classList.toggle('hidden', type !== 'openai');
        document.getElementById('iig_openai_size_row')?.classList.toggle('hidden', type !== 'openai');
        document.getElementById('iig_quality_row')?.classList.toggle('hidden', type !== 'openai');
        document.getElementById('iig_aspect_size_section')?.classList.toggle('hidden', !['gemini', 'openai-chat'].includes(type));
        document.getElementById('iig_naistera_section')?.classList.toggle('hidden', type !== 'naistera');
        document.getElementById('iig_novelai_section')?.classList.toggle('hidden', !['novelai', 'novelai-direct'].includes(type));
        document.getElementById('iig_novelai_token_row')?.classList.toggle('hidden', type !== 'novelai-direct');
        if (['novelai', 'novelai-direct'].includes(type)) syncNovelAIControlsUI();
    };

    document.getElementById('iig_enabled')?.addEventListener('change', (e) => {
        settings.enabled = e.target.checked;
        saveSettings();
        updateImageModeInjection();
        updateStudioBarButtonVisibility();
    });

    // Studio settings
    document.getElementById('iig_open_studio_btn')?.addEventListener('click', () => {
        studioController?.open();
    });
    document.getElementById('iig_studio_button_visible')?.addEventListener('change', (e) => {
        settings.studioButtonVisible = e.target.checked;
        saveSettings();
        updateStudioBarButtonVisibility();
    });
    document.getElementById('iig_studio_show_meta_badge')?.addEventListener('change', (e) => {
        settings.studioShowMetaBadge = e.target.checked;
        saveSettings();
        studioController?.refresh();
    });
    document.getElementById('iig_studio_confirm_delete')?.addEventListener('change', (e) => {
        settings.studioConfirmDelete = e.target.checked;
        saveSettings();
    });

    // Image display mode
    document.getElementById('iig_npc_desc_format')?.addEventListener('change', (e) => {
        settings.npcDescFormat = e.target.value === 'novelai' ? 'novelai' : 'banana';
        saveSettings();
    });
    document.getElementById('iig_prompt_panel_position')?.addEventListener('change', (e) => {
        settings.promptPanelPosition = e.target.value === 'end' ? 'end' : 'middle';
        saveSettings();
        replaceAllPromptPanels();
    });
    document.getElementById('iig_image_display_mode')?.addEventListener('change', (e) => {
        settings.imageDisplayMode = normalizeImageDisplayMode(e.target.value);
        saveSettings();
        applyImageDisplayMode(settings.imageDisplayMode);
        updateImageModeInjection();
    });
    document.getElementById('iig_inject_image_mode')?.addEventListener('change', (e) => {
        settings.injectImageModeInstruction = e.target.checked;
        saveSettings();
        updateImageModeInjection();
    });
    document.getElementById('iig_image_mode_depth')?.addEventListener('input', (e) => {
        settings.imageModeInjectionDepth = Math.max(0, Math.min(100, parseInt(e.target.value, 10) || 1));
        saveSettings();
        updateImageModeInjection();
    });

    document.getElementById('iig_api_type')?.addEventListener('change', (e) => {
        settings.apiType = e.target.value;
        settings.endpoint = normalizeEndpointForProviderSwitch(e.target.value, settings.endpoint);
        if (e.target.value === 'mixmedia') {
            if (!settings.endpoint || /api\.openai\.com|literouter\.com/i.test(settings.endpoint)) settings.endpoint = 'https://mixmedia.tech';
            settings.model = 'nano-banana-lite-edit';
            const manualModel = document.getElementById('iig_manual_model');
            if (manualModel) manualModel.value = settings.model;
        }
        saveSettings();
        const endpointInput = document.getElementById('iig_endpoint');
        if (endpointInput) {
            endpointInput.value = settings.endpoint || '';
            endpointInput.placeholder = e.target.value === 'naistera' ? 'https://naistera.org' : e.target.value === 'mixmedia' ? 'https://mixmedia.tech' : 'https://api.openai.com';
        }
        updateProviderVisibility(e.target.value);
    });

    document.getElementById('iig_endpoint')?.addEventListener('input', (e) => { settings.endpoint = e.target.value; saveSettings(); });
    document.getElementById('iig_api_key')?.addEventListener('input', (e) => { settings.apiKey = e.target.value; saveSettings(); });

    document.getElementById('iig_key_toggle')?.addEventListener('click', () => {
        const input = document.getElementById('iig_api_key');
        const icon = document.querySelector('#iig_key_toggle i');
        if (input.type === 'password') { input.type = 'text'; icon.classList.replace('fa-eye', 'fa-eye-slash'); }
        else { input.type = 'password'; icon.classList.replace('fa-eye-slash', 'fa-eye'); }
    });

    const initModelDropdowns = () => {
        const s = getSettings();
        const stdEl = document.getElementById('iig_model');
        if (stdEl) populateModelSelect(stdEl, stdEl._iigModelItems || [], { bucket: 'image', selectedValue: s.model || '', placeholder: 'Выберите модель' });

        const naisteraEl = document.getElementById('iig_naistera_model');
        if (naisteraEl) {
            populateModelSelect(naisteraEl, naisteraEl._iigModelItems || [], {
                bucket: 'naistera',
                selectedValue: normalizeNaisteraModel(s.naisteraModel),
                placeholder: 'Выберите модель',
                getLabel: formatNaisteraModelLabel,
            });
        }

        const novelaiEl = document.getElementById('iig_novelai_model');
        if (novelaiEl) {
            populateModelSelect(novelaiEl, NOVELAI_MODELS, {
                bucket: 'novelai',
                selectedValue: s.novelaiModel || 'nai-diffusion-5-full',
                placeholder: null,
            });
        }

        const descEl = document.getElementById('iig_wardrobe_desc_model');
        if (descEl) populateModelSelect(descEl, descEl._iigModelItems || [], { bucket: 'wardrobeDesc', selectedValue: s.wardrobeDescModel || '', placeholder: '-- Выберите --' });
    };

    document.getElementById('iig_model')?.addEventListener('change', (e) => {
        settings.model = e.target.value;
        const manualInput = document.getElementById('iig_manual_model');
        if (manualInput) manualInput.value = '';
        if (settings.model) recordRecentModel('image', settings.model);
        saveSettings();
        const select = e.target;
        populateModelSelect(select, select._iigModelItems || [], { bucket: 'image', selectedValue: settings.model, placeholder: 'Выберите модель' });
    });

    document.getElementById('iig_manual_model')?.addEventListener('input', (e) => {
        const modelId = String(e.target.value || '').trim();
        if (!modelId) return;
        settings.model = modelId;
        if (settings.model) recordRecentModel('image', settings.model);
        saveSettings();
        const select = document.getElementById('iig_model');
        if (select) populateModelSelect(select, select._iigModelItems || [], { bucket: 'image', selectedValue: settings.model, placeholder: 'Выберите модель' });
    });

    document.getElementById('iig_refresh_models')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget; btn.classList.add('loading');
        try {
            const models = await fetchModels();
            const select = document.getElementById('iig_model');
            populateModelSelect(select, models, { bucket: 'image', selectedValue: settings.model || '', placeholder: '-- Выберите модель --' });
            toastr.success(`Найдено моделей: ${models.length}`, 'Генерация картинок');
        } catch (err) { toastr.error('Ошибка загрузки моделей'); }
        finally { btn.classList.remove('loading'); }
    });

    document.getElementById('iig_naistera_model')?.addEventListener('change', (e) => {
        settings.naisteraModel = normalizeNaisteraModel(e.target.value);
        if (settings.naisteraModel) recordRecentModel('naistera', settings.naisteraModel);
        saveSettings();
        const select = e.target;
        populateModelSelect(select, select._iigModelItems || [], {
            bucket: 'naistera',
            selectedValue: settings.naisteraModel,
            placeholder: 'Выберите модель',
            getLabel: formatNaisteraModelLabel,
        });
    });

    document.getElementById('iig_refresh_naistera_models')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.classList.add('loading');
        try {
            const models = await fetchModels();
            const select = document.getElementById('iig_naistera_model');
            const current = normalizeNaisteraModel(settings.naisteraModel);
            const currentInfo = current ? naisteraModelCatalog.get(current) : null;
            const preferred = (!current || currentInfo?.available === false)
                ? (models.find(id => naisteraModelCatalog.get(id)?.available !== false) || models[0] || current)
                : current;
            populateModelSelect(select, models, {
                bucket: 'naistera',
                selectedValue: preferred,
                placeholder: '-- Выберите модель --',
                getLabel: formatNaisteraModelLabel,
            });
            if (preferred && preferred !== current) {
                const picked = select?.value || preferred;
                settings.naisteraModel = picked;
                if (select) select.value = picked;
                saveSettings();
            }
            toastr.success(`Найдено моделей Naistera: ${models.length}`, 'Генерация картинок');
        } catch (err) {
            toastr.error(`Ошибка загрузки моделей Naistera: ${err.message}`, 'Генерация картинок');
        } finally {
            btn.classList.remove('loading');
        }
    });

    document.getElementById('iig_naistera_aspect_ratio')?.addEventListener('change', (e) => { settings.naisteraAspectRatio = e.target.value; saveSettings(); });
    document.getElementById('iig_naistera_preset')?.addEventListener('change', (e) => { settings.naisteraPreset = NAISTERA_PRESETS.includes(e.target.value) ? e.target.value : ''; saveSettings(); });
    document.getElementById('iig_naistera_check')?.addEventListener('click', async (e) => {
        const button = e.currentTarget;
        const out = document.getElementById('iig_naistera_check_result');
        if (!confirm('Проверка отправит в Naistera до 3 тестовых генераций (удачные расходуют квоту). Продолжить?')) return;
        button.disabled = true;
        if (out) out.innerHTML = '';
        const line = (text, kind) => {
            if (!out) return;
            const row = document.createElement('div');
            row.className = `iig-check-line is-${kind}`;
            row.textContent = text;
            out.appendChild(row);
        };
        try {
            const { verdict } = await runNaisteraDiagnostics(line);
            iigLog('INFO', `Naistera check: ${verdict}`);
        } catch (error) {
            line(`Проверка прервалась: ${error.message}`, 'error');
        } finally {
            button.disabled = false;
        }
    });
    document.getElementById('iig_naistera_copy_failed')?.addEventListener('click', async () => {
        if (!lastNaisteraFailure) { toastr.info('В этой сессии запросов с ошибкой Naistera не было', 'Naistera'); return; }
        try {
            await navigator.clipboard.writeText(lastNaisteraFailure.prompt);
            toastr.success(`Скопировано: ${lastNaisteraFailure.prompt.length} символов (${lastNaisteraFailure.aspect_ratio}, ${lastNaisteraFailure.model})`, 'Naistera');
        } catch (_) {
            toastr.error('Буфер обмена недоступен: текст есть в логах расширения', 'Naistera');
        }
    });
    document.getElementById('iig_naistera_negative_prompt')?.addEventListener('input', (e) => { settings.naisteraNegativePrompt = e.target.value; saveSettings(); });
    document.getElementById('iig_naistera_character_descriptions')?.addEventListener('change', (e) => { settings.naisteraCharacterDescriptionsMode = e.target.value; saveSettings(); });
    document.getElementById('iig_naistera_send_char_avatar')?.addEventListener('change', (e) => { settings.naisteraSendCharAvatar = e.target.checked; saveSettings(); });
    document.getElementById('iig_naistera_send_user_avatar')?.addEventListener('change', (e) => { settings.naisteraSendUserAvatar = e.target.checked; saveSettings(); });
    document.getElementById('iig_naistera_polling')?.addEventListener('change', (e) => { settings.naisteraPolling = e.target.checked; saveSettings(); });
    document.getElementById('iig_naistera_poll_interval')?.addEventListener('change', (e) => { settings.naisteraPollIntervalMs = Math.max(1000, parseInt(e.target.value, 10) || 3000); saveSettings(); });
    document.getElementById('iig_naistera_poll_timeout')?.addEventListener('change', (e) => { settings.naisteraPollTimeoutMs = Math.max(30000, parseInt(e.target.value, 10) || 600000); saveSettings(); });

    const syncNovelAIPresetDimensions = () => {
        if (settings.novelaiSize !== 'custom' && settings.novelaiAspectRatio !== RANDOM_ASPECT_RATIO) {
            const dims = NOVELAI_RESOLUTION_PRESETS[settings.novelaiSize]?.[settings.novelaiAspectRatio];
            if (dims) {
                settings.novelaiWidth = dims[0];
                settings.novelaiHeight = dims[1];
                const wEl = document.getElementById('iig_novelai_width');
                const hEl = document.getElementById('iig_novelai_height');
                if (wEl) wEl.value = settings.novelaiWidth;
                if (hEl) hEl.value = settings.novelaiHeight;
            }
        }
    };

    document.getElementById('iig_novelai_model')?.addEventListener('change', (e) => {
        settings.novelaiModel = e.target.value;
        if (settings.novelaiModel) recordRecentModel('novelai', settings.novelaiModel);
        saveSettings();
        populateModelSelect(e.target, NOVELAI_MODELS, { bucket: 'novelai', selectedValue: settings.novelaiModel, placeholder: null });
        syncNovelAIControlsUI();
    });
    document.getElementById('iig_novelai_size')?.addEventListener('change', (e) => {
        settings.novelaiSize = e.target.value;
        syncNovelAIPresetDimensions();
        saveSettings();
        syncNovelAIControlsUI();
    });
    document.getElementById('iig_novelai_aspect_ratio')?.addEventListener('change', (e) => {
        settings.novelaiAspectRatio = e.target.value;
        syncNovelAIPresetDimensions();
        saveSettings();
        syncNovelAIControlsUI();
    });
    document.getElementById('iig_novelai_token')?.addEventListener('change', (e) => { settings.novelaiApiKey = normalizeApiKey(e.target.value); e.target.value = settings.novelaiApiKey; saveSettings(); });
    document.getElementById('iig_novelai_token_toggle')?.addEventListener('click', () => {
        const input = document.getElementById('iig_novelai_token');
        input.type = input.type === 'password' ? 'text' : 'password';
    });
    for (const [id, field] of [
        ['width', 'novelaiWidth'], ['height', 'novelaiHeight'], ['steps', 'novelaiSteps'],
        ['scale', 'novelaiScale'], ['cfg_rescale', 'novelaiCfgRescale'], ['seed', 'novelaiSeed'],
    ]) {
        document.getElementById(`iig_novelai_${id}`)?.addEventListener('change', (e) => {
            const input = e.target;
            const value = Number(input.value);
            if (!Number.isFinite(value) || input.validity.rangeUnderflow || input.validity.rangeOverflow || input.validity.stepMismatch || input.value.trim() === '') {
                input.value = settings[field];
                toastr.warning('Некорректное значение параметра NovelAI');
                return;
            }
            settings[field] = value;
            saveSettings();
            if (id === 'width' || id === 'height') syncNovelAIControlsUI();
        });
    }
    for (const [id, field] of [
        ['sampler', 'novelaiSampler'], ['scheduler', 'novelaiScheduler'], ['negative_prompt', 'novelaiNegativePrompt'],
    ]) {
        document.getElementById(`iig_novelai_${id}`)?.addEventListener(id === 'negative_prompt' ? 'input' : 'change', (e) => {
            settings[field] = e.target.value;
            saveSettings();
        });
    }
    for (const [id, field] of [
        ['sm', 'novelaiSm'], ['sm_dyn', 'novelaiSmDyn'],
        ['decrisper', 'novelaiDecrisper'], ['variety_boost', 'novelaiVarietyBoost'],
    ]) {
        document.getElementById(`iig_novelai_${id}`)?.addEventListener('change', (e) => {
            settings[field] = e.target.checked;
            saveSettings();
        });
    }
    syncNovelAIControlsUI();
    document.getElementById('iig_novelai_check')?.addEventListener('click', async (e) => {
        const button = e.currentTarget;
        button.classList.add('loading');
        try {
            const direct = settings.apiType === 'novelai-direct';
            const token = normalizeApiKey(document.getElementById('iig_novelai_token')?.value || settings.novelaiApiKey);
            if (direct && !token) throw new Error('Введите NovelAI Access Token');
            const response = await fetch(direct ? 'https://image.novelai.net/user/subscription' : '/api/novelai/status', direct ? {
                method: 'GET', headers: { Authorization: `Bearer ${token}` },
            } : {
                method: 'POST', headers: SillyTavern.getContext().getRequestHeaders(), body: JSON.stringify({}),
            });
            if (!response.ok) {
                throw new Error(response.status === 401 && direct ? 'Неверный NovelAI Access Token' : response.status === 400 && !direct ? 'Access Token не задан в SillyTavern' : `HTTP ${response.status}`);
            }
            if (!direct) {
                const result = await response.json();
                if (result?.error) throw new Error('NovelAI отклонил токен. Проверьте секреты SillyTavern.');
            }
            if (direct) { settings.novelaiApiKey = token; saveSettings(); }
            toastr.success('NovelAI подключён', 'Генерация картинок');
        } catch (error) {
            toastr.error(`NovelAI: ${error.message}`, 'Генерация картинок');
        } finally {
            button.classList.remove('loading');
        }
    });

    document.getElementById('iig_size')?.addEventListener('change', (e) => { settings.size = e.target.value; saveSettings(); });
    document.getElementById('iig_quality')?.addEventListener('change', (e) => { settings.quality = e.target.value; saveSettings(); });
    document.getElementById('iig_aspect_ratio')?.addEventListener('change', (e) => { settings.aspectRatio = e.target.value; saveSettings(); });
    document.getElementById('iig_image_size')?.addEventListener('change', (e) => { settings.imageSize = e.target.value; saveSettings(); });
    document.getElementById('iig_gemini_random_format')?.addEventListener('change', (e) => { settings.geminiRandomFormat = e.target.checked; saveSettings(); });

    document.getElementById('iig_default_style')?.addEventListener('input', (e) => { settings.defaultStyle = e.target.value; saveSettings(); refreshPromptPanelsStyleMeta(); });

    const promptGenModelPlaceholder = (source) => source === 'tavern'
        ? '-- Модель подключения SillyTavern --'
        : source === 'tavern-profile'
            ? '-- Модель из выбранного профиля --'
            : '-- Выберите текстовую модель --';

    const renderPromptGenProfiles = () => {
        const select = document.getElementById('iig_prompt_gen_profile');
        if (!select) return;
        const profiles = getSillyTavernConnectionProfiles();
        const currentId = String(settings.promptGenProfileId || '');
        select.innerHTML = '';
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = profiles.length ? '-- Выберите профиль SillyTavern --' : '-- Профили не найдены --';
        select.appendChild(emptyOpt);
        for (const profile of profiles) {
            const opt = document.createElement('option');
            opt.value = profile.id;
            const meta = [profile.api, profile.model].filter(Boolean).join(' · ');
            opt.textContent = meta ? `${profile.name} (${meta})` : profile.name;
            select.appendChild(opt);
        }
        select.value = profiles.some(p => p.id === currentId) ? currentId : '';
    };

    const syncPromptGenTemperatureUI = ({ applyModelDefault = false } = {}) => {
        const s = getSettings();
        const effectiveModel = getEffectivePromptGenModel(s);
        const resolved = resolvePromptGenTemperature(effectiveModel, s);
        if (applyModelDefault) {
            s.promptGenTemperature = resolved.temperature;
            saveSettings();
        }
        const tempInput = document.getElementById('iig_prompt_gen_temperature');
        if (tempInput) tempInput.value = String(resolved.temperature);
        const autoCb = document.getElementById('iig_prompt_gen_auto_temperature');
        if (autoCb) autoCb.checked = s.promptGenAutoTemperature !== false;
        const hintEl = document.getElementById('iig_prompt_gen_temp_hint');
        if (hintEl) {
            hintEl.textContent = resolved.source === 'manual'
                ? `(вручную · ${resolved.temperature})`
                : resolved.source === 'auto'
                    ? `(авто: ${resolved.label})`
                    : '';
        }
        document.getElementById('iig_prompt_gen_temp_reset')?.classList.toggle('hidden', resolved.source !== 'manual');
    };

    const syncPromptGenConnectionUI = () => {
        const s = getSettings();
        const src = s.promptGenSource || 'tavern';
        document.getElementById('iig_prompt_gen_profile_row')?.classList.toggle('hidden', src !== 'tavern-profile');
        document.getElementById('iig_prompt_gen_custom_section')?.classList.toggle('hidden', src !== 'custom');
        const sourceEl = document.getElementById('iig_prompt_gen_source');
        if (sourceEl) sourceEl.value = src;
        if (src === 'tavern-profile') renderPromptGenProfiles();
        const modelEl = document.getElementById('iig_prompt_gen_model');
        if (modelEl) {
            populateModelSelect(modelEl, modelEl._iigModelItems || [], {
                bucket: 'promptGen',
                selectedValue: s.promptGenModel || '',
                placeholder: promptGenModelPlaceholder(src),
            });
        }
        syncPromptGenTemperatureUI({ applyModelDefault: false });
    };

    document.getElementById('iig_prompt_gen_source')?.addEventListener('change', e => {
        settings.promptGenSource = ['tavern', 'tavern-profile', 'custom'].includes(e.target.value) ? e.target.value : 'tavern';
        saveSettings();
        const modelEl = document.getElementById('iig_prompt_gen_model');
        if (modelEl) modelEl._iigModelItems = [];
        syncPromptGenConnectionUI();
        syncPromptGenTemperatureUI({ applyModelDefault: true });
    });
    document.getElementById('iig_prompt_gen_profile')?.addEventListener('change', e => {
        settings.promptGenProfileId = e.target.value;
        saveSettings();
        const modelEl = document.getElementById('iig_prompt_gen_model');
        if (modelEl) modelEl._iigModelItems = [];
        syncPromptGenConnectionUI();
        syncPromptGenTemperatureUI({ applyModelDefault: true });
    });
    document.getElementById('iig_refresh_prompt_gen_profiles')?.addEventListener('click', () => {
        renderPromptGenProfiles();
        toastr.success(`Найдено профилей SillyTavern: ${getSillyTavernConnectionProfiles().length}`);
    });
    document.getElementById('iig_prompt_gen_endpoint')?.addEventListener('input', e => { settings.promptGenEndpoint = e.target.value; saveSettings(); });
    document.getElementById('iig_prompt_gen_api_key')?.addEventListener('input', e => { settings.promptGenApiKey = e.target.value; saveSettings(); });
    document.getElementById('iig_prompt_gen_key_toggle')?.addEventListener('click', () => {
        const input = document.getElementById('iig_prompt_gen_api_key');
        const icon = document.querySelector('#iig_prompt_gen_key_toggle i');
        if (!input) return;
        if (input.type === 'password') { input.type = 'text'; icon?.classList.replace('fa-eye', 'fa-eye-slash'); }
        else { input.type = 'password'; icon?.classList.replace('fa-eye-slash', 'fa-eye'); }
    });
    document.getElementById('iig_prompt_gen_model')?.addEventListener('change', e => {
        settings.promptGenModel = e.target.value;
        if (settings.promptGenModel) recordRecentModel('promptGen', settings.promptGenModel);
        saveSettings();
        const select = e.target;
        populateModelSelect(select, select._iigModelItems || [], {
            bucket: 'promptGen',
            selectedValue: settings.promptGenModel,
            placeholder: promptGenModelPlaceholder(settings.promptGenSource || 'tavern'),
        });
        syncPromptGenTemperatureUI({ applyModelDefault: true });
    });
    document.getElementById('iig_prompt_gen_max_tokens')?.addEventListener('change', e => { settings.promptGenMaxTokens = Math.max(64, Math.min(8192, Number(e.target.value) || 4000)); saveSettings(); });
    document.getElementById('iig_prompt_gen_temperature')?.addEventListener('change', e => {
        recordManualPromptGenTemperature(getEffectivePromptGenModel(settings), e.target.value, settings);
        saveSettings();
        syncPromptGenTemperatureUI({ applyModelDefault: false });
    });
    document.getElementById('iig_prompt_gen_auto_temperature')?.addEventListener('change', e => {
        settings.promptGenAutoTemperature = e.target.checked;
        saveSettings();
        syncPromptGenTemperatureUI({ applyModelDefault: e.target.checked });
    });
    document.getElementById('iig_prompt_gen_temp_reset')?.addEventListener('click', () => {
        const effectiveModel = getEffectivePromptGenModel(settings);
        const resolved = resetManualPromptGenTemperature(effectiveModel, settings);
        saveSettings();
        syncPromptGenTemperatureUI({ applyModelDefault: false });
        toastr.info(`Температура сброшена на авто-подбор (${resolved.temperature})`, 'Генератор промпта');
    });
    document.getElementById('iig_prompt_instruction_select')?.addEventListener('change', e => { settings.activePromptInstructionId = e.target.value; saveSettings(); renderPromptInstructionEditor(); });
    document.getElementById('iig_prompt_instruction_ratio_mode')?.addEventListener('change', e => {
        const id = document.getElementById('iig_prompt_instruction_select')?.value;
        if (!id) return;
        updatePromptInstruction(id, { aspectRatioMode: e.target.value });
        renderPromptInstructionEditor();
    });
    document.getElementById('iig_dual_prompt_enabled')?.addEventListener('change', e => {
        settings.dualPromptEnabled = Boolean(e.target.checked);
        saveSettings();
        document.getElementById('iig_second_prompt_row')?.classList.toggle('hidden', !settings.dualPromptEnabled);
    });
    document.getElementById('iig_second_prompt_instruction_select')?.addEventListener('change', e => {
        settings.secondPromptInstructionId = e.target.value;
        saveSettings();
    });
    document.getElementById('iig_prompt_instruction_save')?.addEventListener('click', savePromptInstructionEditor);
    document.getElementById('iig_prompt_instruction_new')?.addEventListener('click', () => {
        const item = addPromptInstruction('Моя инструкция', 'Create an image-generation prompt from the scene. Return only the final prompt in English.', 'custom');
        settings.activePromptInstructionId = item.id;
        renderPromptInstructionEditor();
    });
    document.getElementById('iig_prompt_instruction_restore')?.addEventListener('click', () => {
        const id = document.getElementById('iig_prompt_instruction_select')?.value;
        if (!id) return;
        restorePromptInstruction(id);
        renderPromptInstructionEditor();
    });
    document.getElementById('iig_prompt_instruction_delete')?.addEventListener('click', () => {
        const id = document.getElementById('iig_prompt_instruction_select')?.value;
        const item = getPromptInstructions().find(candidate => candidate.id === id);
        if (!id || item?.builtin || !confirm('Удалить эту инструкцию?')) return;
        removePromptInstruction(id);
        renderPromptInstructionEditor();
    });
    document.getElementById('iig_refresh_prompt_gen_models')?.addEventListener('click', async event => {
        const button = event.currentTarget;
        button.classList.add('loading');
        try {
            const models = await fetchPromptGenerationModels();
            const select = document.getElementById('iig_prompt_gen_model');
            populateModelSelect(select, models, {
                bucket: 'promptGen',
                selectedValue: settings.promptGenModel || '',
                placeholder: promptGenModelPlaceholder(settings.promptGenSource || 'tavern'),
            });
            toastr.success(`Найдено текстовых моделей: ${models.length}`);
        } catch (error) { toastr.error(`Ошибка загрузки моделей: ${error.message}`); }
        finally { button.classList.remove('loading'); }
    });

    document.getElementById('iig_style_add')?.addEventListener('click', async () => {
        const nameInput = document.getElementById('iig_style_name');
        const promptInput = document.getElementById('iig_style_prompt');
        const negativeInput = document.getElementById('iig_style_negative_prompt');
        const promptText = promptInput?.value?.trim() || '';
        if (!promptText) { toastr.warning('Введите prompt стиля', 'Галерея стилей'); return; }
        const name = nameInput?.value?.trim() || 'Style';
        const negativePrompt = negativeInput?.value?.trim() || '';
        const presetId = await openStylePresetBindDialog(name);
        addStyleGalleryItem(name, promptText, null, { negativePrompt, presetId });
        if (nameInput) nameInput.value = '';
        if (promptInput) promptInput.value = '';
        if (negativeInput) negativeInput.value = '';
        renderStyleGallery();
        const linkedPreset = presetId ? getSettings().apiPresets?.find(p => p.id === presetId) : null;
        const msg = linkedPreset
            ? `Стиль «${name}» добавлен (профиль «${linkedPreset.name}» привязан).`
            : `Стиль «${name}» добавлен. Preview можно загрузить кнопкой картинки на карточке.`;
        toastr.success(msg, 'Галерея стилей');
    });

    document.getElementById('iig_style_clear_active')?.addEventListener('click', () => {
        settings.activeStyleIds = [];
        saveSettings();
        renderStyleGallery();
    });

    document.getElementById('iig_negative_add')?.addEventListener('click', () => {
        const promptText = document.getElementById('iig_negative_prompt')?.value?.trim();
        if (!promptText) { toastr.warning('Введите негативный prompt'); return; }
        addNegativeGalleryItem(document.getElementById('iig_negative_name')?.value, promptText);
        document.getElementById('iig_negative_name').value = '';
        document.getElementById('iig_negative_prompt').value = '';
        renderNegativeGallery();
    });
    document.getElementById('iig_negative_clear_active')?.addEventListener('click', () => { settings.activeNegativeId = ''; saveSettings(); renderNegativeGallery(); });

    document.getElementById('iig_auto_detect_names')?.addEventListener('change', (e) => { settings.autoDetectNames = e.target.checked; saveSettings(); });

    document.getElementById('iig_send_char_avatar')?.addEventListener('change', (e) => { settings.sendCharAvatar = e.target.checked; saveSettings(); });

    document.getElementById('iig_send_user_avatar')?.addEventListener('change', (e) => {
        settings.sendUserAvatar = e.target.checked; saveSettings();

        
    });

    // Avatar dropdown
    document.getElementById('iig_avatar_dropdown_selected')?.addEventListener('click', (e) => {
        e.stopPropagation();
        const dropdown = document.getElementById('iig_avatar_dropdown');
        if (dropdown) {
            const wasOpen = dropdown.classList.contains('open');
            dropdown.classList.toggle('open');
            if (!wasOpen) {
                const list = document.getElementById('iig_avatar_dropdown_list');
                if (list && list.children.length === 0) loadAndRenderAvatars();
            }
        }
    });

    // Bound once: the panel can be rebuilt when a full preset is loaded.
    if (!avatarDropdownOutsideClickBound) {
        avatarDropdownOutsideClickBound = true;
        document.addEventListener('click', (e) => {
            const dropdown = document.getElementById('iig_avatar_dropdown');
            if (dropdown && !dropdown.contains(e.target)) dropdown.classList.remove('open');
        });
    }

    document.getElementById('iig_refresh_avatars')?.addEventListener('click', async (e) => {
        e.stopPropagation();
        const btn = e.currentTarget; btn.classList.add('loading');
        await loadAndRenderAvatars();
        btn.classList.remove('loading');
        toastr.success('Аватары обновлены');
        const dropdown = document.getElementById('iig_avatar_dropdown');
        if (dropdown) dropdown.classList.add('open');
    });

    // Wardrobe injection
    document.getElementById('iig_inject_wardrobe')?.addEventListener('change', (e) => {
        settings.injectWardrobeToChat = e.target.checked; saveSettings(); updateWardrobeInjection();
    });

    document.getElementById('iig_wardrobe_injection_depth')?.addEventListener('input', (e) => {
        settings.wardrobeInjectionDepth = parseInt(e.target.value) || 1; saveSettings(); updateWardrobeInjection();
    });

    // Wardrobe add buttons
    bindReferenceUpload('wardrobe', 'char');
    bindReferenceUpload('wardrobe', 'user');
    document.getElementById('iig_wardrobe_send_mode')?.addEventListener('change', event => {
        settings.wardrobeSendMode = event.target.value;
        saveSettings();
    });

    // Vision API settings
    document.getElementById('iig_wardrobe_desc_endpoint')?.addEventListener('input', (e) => { settings.wardrobeDescEndpoint = e.target.value; saveSettings(); });
    document.getElementById('iig_wardrobe_desc_api_key')?.addEventListener('input', (e) => { settings.wardrobeDescApiKey = e.target.value; saveSettings(); });

    document.getElementById('iig_desc_key_toggle')?.addEventListener('click', () => {
        const input = document.getElementById('iig_wardrobe_desc_api_key');
        const icon = document.querySelector('#iig_desc_key_toggle i');
        if (input.type === 'password') { input.type = 'text'; icon.classList.replace('fa-eye', 'fa-eye-slash'); }
        else { input.type = 'password'; icon.classList.replace('fa-eye-slash', 'fa-eye'); }
    });

    // Reference generator API settings
    document.getElementById('iig_refgen_endpoint')?.addEventListener('input', e => { settings.refGenEndpoint = e.target.value; saveSettings(); });
    document.getElementById('iig_refgen_api_key')?.addEventListener('input', e => { settings.refGenApiKey = e.target.value; saveSettings(); });
    document.getElementById('iig_refgen_model')?.addEventListener('input', e => { settings.refGenModel = e.target.value; saveSettings(); });
    document.getElementById('iig_refgen_key_toggle')?.addEventListener('click', () => {
        const input = document.getElementById('iig_refgen_api_key');
        const icon = document.querySelector('#iig_refgen_key_toggle i');
        if (input?.type === 'password') { input.type = 'text'; icon?.classList.replace('fa-eye', 'fa-eye-slash'); }
        else if (input) { input.type = 'password'; icon?.classList.replace('fa-eye-slash', 'fa-eye'); }
    });

    document.getElementById('iig_wardrobe_desc_model')?.addEventListener('change', (e) => {
        settings.wardrobeDescModel = e.target.value;
        if (settings.wardrobeDescModel) recordRecentModel('wardrobeDesc', settings.wardrobeDescModel);
        saveSettings();
        const select = e.target;
        populateModelSelect(select, select._iigModelItems || [], { bucket: 'wardrobeDesc', selectedValue: settings.wardrobeDescModel, placeholder: '-- Выберите --' });
    });

    document.getElementById('iig_refresh_desc_models')?.addEventListener('click', async (e) => {
        const btn = e.currentTarget; btn.classList.add('loading');
        try {
            const models = await fetchDescriptionModels();
            const select = document.getElementById('iig_wardrobe_desc_model');
            populateModelSelect(select, models, { bucket: 'wardrobeDesc', selectedValue: settings.wardrobeDescModel || '', placeholder: '-- Выберите --' });
            toastr.success(`Найдено текстовых моделей: ${models.length}`);
        } catch (err) { toastr.error('Ошибка загрузки моделей'); }
        finally { btn.classList.remove('loading'); }
    });

    document.getElementById('iig_wardrobe_desc_prompt')?.addEventListener('input', (e) => { settings.wardrobeDescPrompt = e.target.value; saveSettings(); });
    document.getElementById('iig_wardrobe_desc_prompt_novelai')?.addEventListener('input', (e) => { settings.wardrobeDescPromptNovelAI = e.target.value; saveSettings(); });
    document.getElementById('iig_wardrobe_desc_format')?.addEventListener('change', (e) => {
        settings.wardrobeDescFormat = e.target.value === 'novelai' ? 'novelai' : 'banana';
        document.getElementById('iig_wardrobe_desc_prompt_row')?.classList.toggle('hidden', settings.wardrobeDescFormat !== 'banana');
        document.getElementById('iig_wardrobe_desc_prompt_novelai_row')?.classList.toggle('hidden', settings.wardrobeDescFormat !== 'novelai');
        // Profiles and NPC follow this choice until their own format is picked there.
        if (!settings.profileDescFormat) document.querySelectorAll('.iig-profile-desc-format').forEach(select => { select.value = settings.wardrobeDescFormat; });
        if (!settings.npcDescFormat) document.querySelectorAll('.iig-npc-desc-format').forEach(select => { select.value = settings.wardrobeDescFormat; });
        saveSettings();
    });

    // NPC
    document.getElementById('iig_npc_add')?.addEventListener('click', () => openNpcCreateDialog());

    // ===== PRESETS =====
    const syncApiPresetUI = () => {
        const s = getSettings();
        const endpointEl = document.getElementById('iig_endpoint');
        const apiKeyEl = document.getElementById('iig_api_key');
        const apiTypeEl = document.getElementById('iig_api_type');
        const modelEl = document.getElementById('iig_model');
        const sizeEl = document.getElementById('iig_size');
        const qualityEl = document.getElementById('iig_quality');
        const aspectEl = document.getElementById('iig_aspect_ratio');
        const imgSizeEl = document.getElementById('iig_image_size');
        const naisteraModelEl = document.getElementById('iig_naistera_model');
        const naisteraAspectEl = document.getElementById('iig_naistera_aspect_ratio');
        const naisteraPresetEl = document.getElementById('iig_naistera_preset');
        const naisteraNegativeEl = document.getElementById('iig_naistera_negative_prompt');
        const naisteraDescriptionsEl = document.getElementById('iig_naistera_character_descriptions');
        const naisteraPollingEl = document.getElementById('iig_naistera_polling');
        const naisteraCharAvatarEl = document.getElementById('iig_naistera_send_char_avatar');
        const naisteraUserAvatarEl = document.getElementById('iig_naistera_send_user_avatar');

        if (endpointEl) endpointEl.value = s.endpoint || '';
        if (apiKeyEl) apiKeyEl.value = s.apiKey || '';
        if (apiTypeEl) {
            apiTypeEl.value = s.apiType;
            updateProviderVisibility(s.apiType);
        }
        if (sizeEl) sizeEl.value = s.size;
        if (qualityEl) qualityEl.value = s.quality;
        if (aspectEl) aspectEl.value = s.aspectRatio;
        if (imgSizeEl) imgSizeEl.value = s.imageSize;

        // Refresh model list then select
        if (modelEl) {
            populateModelSelect(modelEl, modelEl._iigModelItems || [], { bucket: 'image', selectedValue: s.model || '', placeholder: 'Выберите модель' });
        }
        if (naisteraModelEl) {
            populateModelSelect(naisteraModelEl, naisteraModelEl._iigModelItems || [], {
                bucket: 'naistera',
                selectedValue: normalizeNaisteraModel(s.naisteraModel),
                placeholder: 'Выберите модель',
                getLabel: id => naisteraModelCatalog.get(id)?.name || id,
            });
        }
        if (naisteraAspectEl) naisteraAspectEl.value = s.naisteraAspectRatio || '1:1';
        if (naisteraPresetEl) naisteraPresetEl.value = NAISTERA_PRESETS.includes(String(s.naisteraPreset || '').toLowerCase()) ? String(s.naisteraPreset).toLowerCase() : '';
        if (naisteraNegativeEl) naisteraNegativeEl.value = s.naisteraNegativePrompt || '';
        if (naisteraDescriptionsEl) naisteraDescriptionsEl.value = s.naisteraCharacterDescriptionsMode || 'as-is';
        if (naisteraPollingEl) naisteraPollingEl.checked = !!s.naisteraPolling;
        if (naisteraCharAvatarEl) naisteraCharAvatarEl.checked = !!s.naisteraSendCharAvatar;
        if (naisteraUserAvatarEl) naisteraUserAvatarEl.checked = !!s.naisteraSendUserAvatar;
        const novelaiModelEl = document.getElementById('iig_novelai_model');
        if (novelaiModelEl) {
            populateModelSelect(novelaiModelEl, NOVELAI_MODELS, { bucket: 'novelai', selectedValue: s.novelaiModel || 'nai-diffusion-5-full', placeholder: null });
        }
        for (const [id, field] of [
            ['size', 'novelaiSize'], ['aspect_ratio', 'novelaiAspectRatio'],
            ['width', 'novelaiWidth'], ['height', 'novelaiHeight'],
            ['steps', 'novelaiSteps'], ['scale', 'novelaiScale'], ['cfg_rescale', 'novelaiCfgRescale'],
            ['sampler', 'novelaiSampler'], ['scheduler', 'novelaiScheduler'],
            ['negative_prompt', 'novelaiNegativePrompt'], ['seed', 'novelaiSeed'],
        ]) {
            const input = document.getElementById(`iig_novelai_${id}`);
            if (input) input.value = s[field];
        }
        for (const [id, field] of [
            ['sm', 'novelaiSm'], ['sm_dyn', 'novelaiSmDyn'],
            ['decrisper', 'novelaiDecrisper'], ['variety_boost', 'novelaiVarietyBoost'],
        ]) {
            const input = document.getElementById(`iig_novelai_${id}`);
            if (input) input.checked = !!s[field];
        }
        syncNovelAIControlsUI();
        renderPresetSelect();
    };
    refreshApiPresetUIFromSettings = syncApiPresetUI;

    document.getElementById('iig_preset_select')?.addEventListener('change', (e) => {
        const presetId = e.target.value;
        if (!presetId) {
            settings.activePresetId = null;
            saveSettings();
            return;
        }
        if (loadPreset(presetId)) {
            syncApiPresetUI();
            toastr.success('Пресет загружен', 'Пресеты API');
        }
    });

    document.getElementById('iig_preset_save')?.addEventListener('click', () => {
        const name = prompt('Название пресета:');
        if (!name?.trim()) return;
        saveCurrentAsPreset(name.trim());
        renderPresetSelect();
        renderStyleGallery();
        toastr.success(`Пресет "${name}" сохранён`, 'Пресеты API');
    });

    document.getElementById('iig_preset_update')?.addEventListener('click', () => {
        const select = document.getElementById('iig_preset_select');
        const presetId = select?.value;
        if (!presetId) { toastr.warning('Сначала выберите пресет'); return; }
        const preset = settings.apiPresets.find(p => p.id === presetId);
        if (!preset) return;
        updatePresetFromCurrent(presetId);
        toastr.success(`Пресет "${preset.name}" обновлён`, 'Пресеты API');
    });

    document.getElementById('iig_preset_delete')?.addEventListener('click', () => {
        const select = document.getElementById('iig_preset_select');
        const presetId = select?.value;
        if (!presetId) { toastr.warning('Сначала выберите пресет'); return; }
        const preset = settings.apiPresets.find(p => p.id === presetId);
        if (!preset) return;
        if (!confirm(`Удалить пресет "${preset.name}"?`)) return;
        deletePreset(presetId);
        renderPresetSelect();
        renderStyleGallery();
        toastr.info(`Пресет "${preset.name}" удалён`, 'Пресеты API');
    });

    // Error handling
    document.getElementById('iig_max_retries')?.addEventListener('input', (e) => { settings.maxRetries = parseInt(e.target.value) || 0; saveSettings(); });
    document.getElementById('iig_retry_delay')?.addEventListener('input', (e) => { settings.retryDelay = parseInt(e.target.value) || 1000; saveSettings(); });
    document.getElementById('iig_request_timeout')?.addEventListener('input', (e) => { settings.requestTimeout = parseInt(e.target.value) || 120; saveSettings(); });

    document.getElementById('iig_export_logs')?.addEventListener('click', exportLogs);

    // Hairstyle, makeup, accessory add buttons
    bindReferenceUpload('hairstyle', 'char');
    bindReferenceUpload('hairstyle', 'user');
    bindReferenceUpload('makeup', 'char');
    bindReferenceUpload('makeup', 'user');
    bindReferenceUpload('accessory', 'char');
    bindReferenceUpload('accessory', 'user');

    // Hairstyle, makeup, accessory send modes
    document.getElementById('iig_hairstyle_send_mode')?.addEventListener('change', (e) => {
        settings.hairstyleSendMode = e.target.value;
        saveSettings();
    });
    document.getElementById('iig_makeup_send_mode')?.addEventListener('change', (e) => {
        settings.makeupSendMode = e.target.value;
        saveSettings();
    });
    document.getElementById('iig_accessory_send_mode')?.addEventListener('change', (e) => {
        settings.accessorySendMode = e.target.value;
        saveSettings();
    });
    document.getElementById('iig_seed_starter_cosmetics')?.addEventListener('click', () => {
        const added = seedStarterCosmetics(settings, { force: true });
        saveSettings();
        renderHairstyleGrid('char');
        renderHairstyleGrid('user');
        renderCosmeticGrid('makeup', 'char');
        renderCosmeticGrid('makeup', 'user');
        renderCosmeticGrid('accessory', 'char');
        renderCosmeticGrid('accessory', 'user');
        renderQuickWardrobeList();
        toastr.success(added ? `Добавлено базовых наборов: ${added}` : 'Все базовые наборы уже на месте', 'Гардероб');
    });

    // Render dynamic lists
    initModelDropdowns();
    syncPromptGenConnectionUI();
    renderNpcList();
    renderWardrobeGrid('char');
    renderWardrobeGrid('user');
    renderHairstyleGrid('char');
    renderHairstyleGrid('user');
    renderCosmeticGrid('makeup', 'char');
    renderCosmeticGrid('makeup', 'user');
    renderCosmeticGrid('accessory', 'char');
    renderCosmeticGrid('accessory', 'user');
    renderStyleGallery();
    renderNegativeGallery();
    renderPromptInstructionEditor();
    renderCharacterProfiles();
}

// ============================================================
// FLOATING WARDROBE BUTTON
// ============================================================

let iigFloatingBtn = null;
let iigWardrobeModal = null;
let iigCurrentWardrobeTab = 'char';
// «Одежда» / «Причёски» / «Макияж» / «Аксессуары» inside the bot / user tab of the wardrobe window.
let iigWardrobeKind = 'outfit';
const iigSelectedAccessoryId = { char: null, user: null };
let iigWardrobeFilter = { category: 'all', search: '', favOnly: false, hideTagMode: false };
// Selected outfit folder per target. 'all' and 'unfiled' are virtual folders.
const iigWardrobeFolderFilters = Object.create(null);
function getWardrobeFolderFilter(target) { return iigWardrobeFolderFilters[String(target || 'char')] || 'all'; }
function getWardrobeItemFolderIds(item) {
    if (!item) return [];
    const ids = Array.isArray(item.folderIds) ? item.folderIds.filter(id => typeof id === 'string' && id) : [];
    if (typeof item.folderId === 'string' && item.folderId && !ids.includes(item.folderId)) ids.push(item.folderId);
    return [...new Set(ids)];
}
function wardrobeItemHasFolder(item, folderId) {
    return getWardrobeItemFolderIds(item).includes(folderId);
}
function addWardrobeItemToFolder(item, folderId) {
    const ids = getWardrobeItemFolderIds(item);
    if (!ids.includes(folderId)) ids.push(folderId);
    item.folderIds = ids;
    if (!item.folderId) item.folderId = folderId;
}
function removeWardrobeItemFromFolder(item, folderId) {
    const ids = getWardrobeItemFolderIds(item).filter(id => id !== folderId);
    if (ids.length) { item.folderIds = ids; item.folderId = ids[0]; }
    else { delete item.folderIds; delete item.folderId; }
}
function setWardrobeFolderFilter(target, folderId) { iigWardrobeFolderFilters[String(target || 'char')] = String(folderId || 'all'); }
function getWardrobeFolders(target, settings = getSettings()) {
    if (!Array.isArray(settings.wardrobeFolders)) settings.wardrobeFolders = [];
    return settings.wardrobeFolders.filter(folder => folder && folder.target === target && typeof folder.id === 'string');
}
function openWardrobeFolderNameDialog(target, existingFolder = null) {
    document.getElementById('iig-wardrobe-folder-name-overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'iig-wardrobe-folder-name-overlay';
    overlay.className = 'iig-wardrobe-folder-name-overlay';
    overlay.innerHTML = '<section class="iig-wardrobe-folder-name-dialog" role="dialog" aria-modal="true" aria-labelledby="iig-wardrobe-folder-name-title"><div class="iig-folder-name-icon"><i class="fa-solid fa-folder-open"></i></div><h3 id="iig-wardrobe-folder-name-title">' + (existingFolder ? 'Переименовать папку' : 'Новая папка') + '</h3><p>' + (existingFolder ? 'Придумай новое название для папки.' : 'Создай отдельное место для любимых образов.') + '</p><label class="iig-folder-name-field"><span>Название</span><input type="text" class="text_pole" maxlength="60" placeholder="Например, Повседневное" value="' + escapeHtml(existingFolder?.name || '') + '"></label><div class="iig-folder-name-error" aria-live="polite"></div><div class="iig-folder-name-actions"><button type="button" class="menu_button iig-folder-name-cancel">Отмена</button><button type="button" class="menu_button iig-folder-name-save"><i class="fa-solid fa-check"></i> ' + (existingFolder ? 'Сохранить' : 'Создать папку') + '</button></div><button type="button" class="iig-folder-name-x" aria-label="Закрыть"><i class="fa-solid fa-xmark"></i></button></section>';
    document.body.appendChild(overlay);
    const input = overlay.querySelector('input'), error = overlay.querySelector('.iig-folder-name-error');
    const close = () => overlay.remove();
    const save = () => {
        const clean = input.value.trim().slice(0, 60);
        if (!clean) { error.textContent = 'Введи название папки.'; input.focus(); return; }
        const settings = getSettings(), folders = getWardrobeFolders(target, settings);
        if (folders.some(folder => folder.id !== existingFolder?.id && folder.name.toLowerCase() === clean.toLowerCase())) { error.textContent = 'Папка с таким названием уже существует.'; input.focus(); return; }
        if (existingFolder) existingFolder.name = clean;
        else { const folder = { id: 'wfold_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7), name: clean, target, createdAt: Date.now(), pinned: false }; settings.wardrobeFolders.push(folder); setWardrobeFolderFilter(target, folder.id); }
        saveSettings(); close(); renderQuickWardrobeList();
    };
    overlay.querySelector('.iig-folder-name-cancel').addEventListener('click', close);
    overlay.querySelector('.iig-folder-name-x').addEventListener('click', close);
    overlay.querySelector('.iig-folder-name-save').addEventListener('click', save);
    overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
    input.addEventListener('keydown', event => { if (event.key === 'Enter') save(); if (event.key === 'Escape') close(); });
    requestAnimationFrame(() => { input.focus(); input.select(); });
}
function createWardrobeFolder(target) { openWardrobeFolderNameDialog(target); }
function renameWardrobeFolderById(target, id) { const folder = getWardrobeFolders(target).find(item => item.id === id); if (folder) openWardrobeFolderNameDialog(target, folder); }
function deleteWardrobeFolderById(target, id) {
    const settings = getSettings(), folder = getWardrobeFolders(target, settings).find(item => item.id === id);
    if (!folder || !confirm('Удалить папку «' + folder.name + '»? Наряды останутся в гардеробе и других папках.')) return;
    settings.wardrobeItems.forEach(item => { if (item.target === target && wardrobeItemHasFolder(item, id)) removeWardrobeItemFromFolder(item, id); });
    settings.wardrobeFolders = settings.wardrobeFolders.filter(item => item.id !== id);
    if (getWardrobeFolderFilter(target) === id) setWardrobeFolderFilter(target, 'all');
    saveSettings(); renderQuickWardrobeList();
}
function toggleWardrobeFolderPin(target, id) { const folder = getWardrobeFolders(target).find(item => item.id === id); if (!folder) return; folder.pinned = !folder.pinned; saveSettings(); renderQuickWardrobeList(); }
function openWardrobeFolderAddChoice(target, content) {
    document.getElementById('iig-wardrobe-folder-add-choice')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'iig-wardrobe-folder-add-choice';
    overlay.className = 'iig-wardrobe-folder-add-choice-overlay';
    overlay.innerHTML = '<section class="iig-wardrobe-folder-add-choice-dialog" role="dialog" aria-modal="true" aria-labelledby="iig-wardrobe-folder-add-choice-title"><button type="button" class="iig-wardrobe-folder-add-choice-close" aria-label="Закрыть"><i class="fa-solid fa-xmark"></i></button><div class="iig-wardrobe-folder-add-choice-icon"><i class="fa-solid fa-folder-plus"></i></div><h3 id="iig-wardrobe-folder-add-choice-title">Добавить в папку</h3><p>Выбери, откуда добавить наряды</p><button type="button" class="iig-wardrobe-folder-add-choice-option" data-choice="wardrobe"><i class="fa-solid fa-shirt"></i><span><strong>Из гардероба</strong><small>Выбрать наряды из других папок или «Без папки»</small></span><i class="fa-solid fa-chevron-right"></i></button><button type="button" class="iig-wardrobe-folder-add-choice-option" data-choice="device"><i class="fa-solid fa-mobile-screen-button"></i><span><strong>С устройства</strong><small>Загрузить изображения с телефона или компьютера</small></span><i class="fa-solid fa-chevron-right"></i></button></section>';
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('.iig-wardrobe-folder-add-choice-close').addEventListener('click', close);
    overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
    overlay.querySelector('[data-choice="wardrobe"]').addEventListener('click', () => { close(); openWardrobeAddFromFolder(target); });
    overlay.querySelector('[data-choice="device"]').addEventListener('click', () => {
        close();
        const input = content.querySelector('.iig-wardrobe-add-file');
        if (input) input.click();
        else toastr.error('Не удалось открыть выбор файлов', 'Гардероб');
    });
}
function openWardrobeAddFromFolder(target) {
    const settings = getSettings();
    const destinationId = getWardrobeFolderFilter(target);
    const destination = getWardrobeFolders(target, settings).find(folder => folder.id === destinationId);
    if (!destination) return;

    const sources = getWardrobeFolders(target, settings).filter(folder => folder.id !== destinationId);
    const hasUnfiled = settings.wardrobeItems.some(item => item && item.target === target && getWardrobeItemFolderIds(item).length === 0);
    const sourceOptions = sources.map(folder => ({ id: folder.id, name: folder.name }));
    if (hasUnfiled) sourceOptions.push({ id: 'unfiled', name: 'Без папки' });
    if (!sourceOptions.length) {
        toastr.info('Нет других папок или нарядов без папки', 'Гардероб');
        return;
    }

    document.getElementById('iig-wardrobe-add-from-folder')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'iig-wardrobe-add-from-folder';
    overlay.className = 'iig-wardrobe-transfer-overlay';
    overlay.innerHTML =
        '<section class="iig-wardrobe-transfer-window" role="dialog" aria-modal="true" aria-labelledby="iig-wardrobe-transfer-title">' +
            '<header class="iig-wardrobe-transfer-header">' +
                '<div><strong id="iig-wardrobe-transfer-title"><i class="fa-solid fa-folder-plus" aria-hidden="true"></i> Добавить из другой папки</strong><small>Перенос в «' + escapeHtml(destination.name) + '»</small></div>' +
                '<button type="button" class="menu_button iig-wardrobe-transfer-close" aria-label="Закрыть"><i class="fa-solid fa-xmark"></i></button>' +
            '</header>' +
            '<div class="iig-wardrobe-transfer-source"><label for="iig-wardrobe-transfer-source">Откуда добавить</label>' +
                '<select id="iig-wardrobe-transfer-source" class="text_pole">' +
                    sourceOptions.map((folder, index) => '<option value="' + escapeHtml(folder.id) + '"' + (index === 0 ? ' selected' : '') + '>' + escapeHtml(folder.name) + '</option>').join('') +
                '</select><button type="button" class="menu_button iig-wardrobe-transfer-select-all">Выбрать все</button>' +
            '</div>' +
            '<label class="iig-wardrobe-keep-source"><input type="checkbox" class="iig-wardrobe-keep-source-check" checked> <span>Оставить в исходной папке?</span></label>' +
            '<div class="iig-wardrobe-transfer-items" aria-live="polite"></div>' +
            '<footer class="iig-wardrobe-transfer-footer"><span class="iig-wardrobe-transfer-count">Выбрано: 0</span>' +
                '<button type="button" class="menu_button iig-wardrobe-transfer-submit" disabled><i class="fa-solid fa-folder-arrow-right" aria-hidden="true"></i> Добавить выбранное</button>' +
            '</footer></section>';
    document.body.appendChild(overlay);

    const list = overlay.querySelector('.iig-wardrobe-transfer-items');
    const count = overlay.querySelector('.iig-wardrobe-transfer-count');
    const submit = overlay.querySelector('.iig-wardrobe-transfer-submit');
    const sourceSelect = overlay.querySelector('#iig-wardrobe-transfer-source');
    const selectedIds = new Set();
    const close = () => overlay.remove();

    const updateCount = () => {
        const amount = selectedIds.size;
        count.textContent = 'Выбрано: ' + amount;
        submit.disabled = amount === 0;
        const boxes = [...list.querySelectorAll('input[type="checkbox"]')];
        overlay.querySelector('.iig-wardrobe-transfer-select-all').textContent =
            boxes.length && boxes.every(box => box.checked) ? 'Снять выбор' : 'Выбрать все';
    };
    const renderSourceItems = () => {
        selectedIds.clear();
        const sourceId = sourceSelect.value;
        const sourceItems = settings.wardrobeItems.filter(item => item && item.target === target &&
            (sourceId === 'unfiled' ? getWardrobeItemFolderIds(item).length === 0 : wardrobeItemHasFolder(item, sourceId)));
        list.innerHTML = sourceItems.length
            ? '<div class="iig-wardrobe-transfer-grid">' + sourceItems.map(item =>
                '<label class="iig-wardrobe-transfer-card">' +
                    '<input type="checkbox" value="' + escapeHtml(item.id) + '">' +
                    '<span class="iig-wardrobe-transfer-check"><i class="fa-solid fa-check" aria-hidden="true"></i></span>' +
                    renderItemCardMedia(item, 'outfit') +
                    '<span class="iig-wardrobe-transfer-name">' + escapeHtml(item.name || 'Без названия') + '</span>' +
                '</label>').join('') + '</div>'
            : '<div class="iig-wardrobe-transfer-empty"><i class="fa-regular fa-folder-open"></i><span>В этой папке пока нет нарядов</span></div>';
        updateCount();
    };

    sourceSelect.addEventListener('change', renderSourceItems);
    list.addEventListener('change', event => {
        const checkbox = event.target.closest('input[type="checkbox"]');
        if (!checkbox) return;
        if (checkbox.checked) selectedIds.add(checkbox.value);
        else selectedIds.delete(checkbox.value);
        checkbox.closest('.iig-wardrobe-transfer-card')?.classList.toggle('is-selected', checkbox.checked);
        updateCount();
    });
    overlay.querySelector('.iig-wardrobe-transfer-select-all').addEventListener('click', () => {
        const boxes = [...list.querySelectorAll('input[type="checkbox"]')];
        const selectAll = boxes.some(box => !box.checked);
        boxes.forEach(box => {
            box.checked = selectAll;
            box.closest('.iig-wardrobe-transfer-card')?.classList.toggle('is-selected', selectAll);
            if (selectAll) selectedIds.add(box.value);
            else selectedIds.delete(box.value);
        });
        updateCount();
    });
    submit.addEventListener('click', () => {
        const moving = settings.wardrobeItems.filter(item => selectedIds.has(item.id) && item.target === target);
        if (!moving.length) return;
        const keepInSource = overlay.querySelector('.iig-wardrobe-keep-source-check').checked;
        const sourceId = sourceSelect.value;
        moving.forEach(item => {
            if (!keepInSource && sourceId !== 'unfiled') removeWardrobeItemFromFolder(item, sourceId);
            addWardrobeItemToFolder(item, destinationId);
        });
        saveSettings();
        close();
        renderQuickWardrobeList();
        toastr.success('Добавлено в «' + destination.name + '»: ' + moving.length, 'Гардероб');
    });
    overlay.querySelector('.iig-wardrobe-transfer-close').addEventListener('click', close);
    overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
    renderSourceItems();
}
function renameWardrobeFolder(target) {
    const id = getWardrobeFolderFilter(target);
    renameWardrobeFolderById(target, id);
}
function deleteWardrobeFolder(target) {
    const settings = getSettings(), id = getWardrobeFolderFilter(target), folder = getWardrobeFolders(target, settings).find(item => item.id === id);
    if (!folder || !confirm(`Удалить папку «${folder.name}»? Одежда останется в гардеробе и переместится в «Без папки».`)) return;
    settings.wardrobeItems.forEach(item => { if (item.target === target && wardrobeItemHasFolder(item, id)) removeWardrobeItemFromFolder(item, id); });
    settings.wardrobeFolders = settings.wardrobeFolders.filter(item => item.id !== id);
    setWardrobeFolderFilter(target, 'unfiled'); saveSettings(); renderQuickWardrobeList();
}
// Hashtag filters are isolated per wardrobe target (bot, user, and each RPG character).
const iigWardrobeTagFilters = Object.create(null);
function getWardrobeTagFilter(target) {
    return iigWardrobeTagFilters[String(target || 'char')] || '';
}
function setWardrobeTagFilter(target, tag) {
    iigWardrobeTagFilters[String(target || 'char')] = String(tag || '');
}
/** «Выбрать несколько» in the outfit list: ticked outfit ids of one tab. */
const iigWardrobeSelection = { active: false, target: '', ids: new Set() };
let iigRefGenState = {
    target: 'char',
    name: '',
    characterImage: null,
    outfitImage: null,
    description: '',
    refinedDescription: '',
    finalPrompt: '',
    flags: { ...REF_GEN_FLAG_DEFAULTS },
    resultImage: null,
    itemName: '',
    category: 'full',
    busy: false,
    status: '',
};

function createFloatingWardrobeButton() {
    // Remove existing button if any
    iigFloatingBtn?.remove();
    iigWardrobeModal?.remove();
    
    // Left part of the chat input bar (hamburger / extensions wand live here)
    const leftSendForm = document.getElementById('leftSendForm');

    iigFloatingBtn = document.createElement('div');
    iigFloatingBtn.title = 'Гардероб';
    iigFloatingBtn.setAttribute('role', 'button');
    iigFloatingBtn.setAttribute('tabindex', '0');
    iigFloatingBtn.setAttribute('aria-label', 'Гардероб');
    iigFloatingBtn.addEventListener('click', toggleWardrobeModal);
    iigFloatingBtn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleWardrobeModal(); }
    });

    if (leftSendForm) {
        // Same pattern as SillyTavern's own #options_button
        iigFloatingBtn.id = 'iig-wardrobe-btn';
        iigFloatingBtn.className = 'fa-solid fa-shirt interactable';
        leftSendForm.appendChild(iigFloatingBtn);
        iigLog('INFO', 'Wardrobe button added to input bar');
    } else {
        // Fallback for themes without #leftSendForm
        iigFloatingBtn.id = 'iig-float-btn';
        iigFloatingBtn.innerHTML = '<i class="fa-solid fa-shirt"></i>';
        document.body.appendChild(iigFloatingBtn);
        iigLog('WARN', '#leftSendForm not found, using floating wardrobe button');
    }

    updateFloatingButtonBadge();
}

function updateFloatingButtonBadge() {
    if (!iigFloatingBtn) return;
    
    const settings = getSettings();
    let activeCount = 0;
    
    // Count active outfits, hairstyles, makeup & accessories
    if (settings.activeWardrobeChar) activeCount++;
    if (settings.activeWardrobeUser) activeCount++;
    if (settings.activeHairstyleChar) activeCount++;
    if (settings.activeHairstyleUser) activeCount++;
    if (settings.activeMakeupChar) activeCount++;
    if (settings.activeMakeupUser) activeCount++;
    activeCount += (settings.activeAccessoriesChar || []).length + (settings.activeAccessoriesUser || []).length;
    for (const rpg of getCurrentRpgWardrobeTargets(settings)) {
        if (getActiveWardrobeId(rpg.target, settings)) activeCount++;
    }
    
    // Remove existing badge
    const existingBadge = iigFloatingBtn.querySelector('.iig-bar-count');
    if (existingBadge) existingBadge.remove();
    
    // Add badge if there are active outfits
    if (activeCount > 0) {
        const badge = document.createElement('span');
        badge.className = 'iig-bar-count';
        badge.textContent = activeCount;
        badge.setAttribute('aria-label', `${activeCount} активных нарядов`);
        iigFloatingBtn.appendChild(badge);
    }
    
    // Toggle active state
    iigFloatingBtn.classList.toggle('iig-float-active', activeCount > 0);
}

function toggleWardrobeModal() {
    if (iigWardrobeModal) {
        closeWardrobeModal();
        return;
    }
    
    openWardrobeModal();
}

function openWardrobeModal() {
    closeWardrobeModal();
    
    // Create overlay
    const overlay = document.createElement('div');
    overlay.id = 'iig-wardrobe-modal-overlay';
    
    // Create modal
    const modal = document.createElement('div');
    modal.id = 'iig-wardrobe-modal';
    
    modal.innerHTML = `
        <div class="iig-wardrobe-header">
            <div class="iig-wardrobe-header-title">
                <i class="fa-solid fa-shirt"></i>
                <span>Гардероб</span>
            </div>
            <div class="iig-wardrobe-close" title="Закрыть">
                <i class="fa-solid fa-xmark"></i>
            </div>
        </div>
        <div class="iig-wardrobe-tabs">
            ${buildWardrobeTabs().map(tab => `
            <div class="iig-wardrobe-tab ${tab.id === iigCurrentWardrobeTab ? 'iig-tab-active' : ''}" data-tab="${escapeHtml(tab.id)}" role="tab" tabindex="0" aria-selected="${tab.id === iigCurrentWardrobeTab}">
                <i class="fa-solid ${tab.icon}" aria-hidden="true"></i> ${escapeHtml(tab.label)}
            </div>`).join('')}
        </div>
        <div class="iig-wardrobe-content" id="iig-wardrobe-content"></div>
    `;
    
    overlay.appendChild(modal);
    document.body.appendChild(overlay);
    iigWardrobeModal = overlay;
    
    // Event listeners
    modal.querySelector('.iig-wardrobe-close').addEventListener('click', closeWardrobeModal);
    overlay.addEventListener('click', (e) => {
        if (e.target === overlay) closeWardrobeModal();
    });
    
    modal.querySelectorAll('.iig-wardrobe-tab').forEach(tab => {
        const select = () => {
            iigCurrentWardrobeTab = tab.dataset.tab;
            modal.querySelectorAll('.iig-wardrobe-tab').forEach(t => {
                const active = t.dataset.tab === iigCurrentWardrobeTab;
                t.classList.toggle('iig-tab-active', active);
                t.setAttribute('aria-selected', String(active));
            });
            renderQuickWardrobeList();
        };
        tab.addEventListener('click', select);
        tab.addEventListener('keydown', e => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(); }
        });
    });
    
    // Close on Escape (but not if a native modal dialog is currently open)
    const escHandler = (e) => {
        if (e.key === 'Escape' && !document.querySelector('dialog[open]')) {
            closeWardrobeModal();
            document.removeEventListener('keydown', escHandler);
        }
    };
    document.addEventListener('keydown', escHandler);
    
    // Initial render
    renderQuickWardrobeList();
}

function closeWardrobeModal() {
    iigWardrobeModal?.remove();
    iigWardrobeModal = null;
}

/** Tabs: bot, user, one per RPG character of the current bot, generator. Resets a stale RPG tab. */
function buildWardrobeTabs(settings = getSettings()) {
    const tabs = [
        { id: 'char', label: 'Персонаж', icon: 'fa-user' },
        { id: 'user', label: 'Юзер', icon: 'fa-user-pen' },
        ...getCurrentRpgWardrobeTargets(settings).map(rpg => ({ id: rpg.target, label: rpg.name, icon: 'fa-dice-d20' })),
        { id: 'gen', label: 'Генератор', icon: 'fa-wand-magic-sparkles' },
    ];
    if (!tabs.some(tab => tab.id === iigCurrentWardrobeTab)) iigCurrentWardrobeTab = 'char';
    return tabs;
}

function renderQuickWardrobeList() {
    const content = document.getElementById('iig-wardrobe-content');
    if (!content) return;
    
    if (iigCurrentWardrobeTab === 'gen') {
        renderReferenceGenerator(content);
        return;
    }

    const settings = getSettings();
    const target = iigCurrentWardrobeTab;
    // Hairstyles, makeup and accessories exist for the bot and the user (not for RPG characters).
    const extrasAllowed = target === 'char' || target === 'user';
    if (!extrasAllowed) iigWardrobeKind = 'outfit';
    const hasOutfit = Boolean(getActiveWardrobeId(target, settings));
    const hasHair = Boolean(getActiveHairstyleItem(target));
    const hasMakeup = Boolean(getActiveMakeupItem(target, settings));
    const accCount = getActiveAccessoryItems(target, settings).length;
    const kindSwitch = extrasAllowed ? `
        <div class="iig-wardrobe-kinds" role="tablist" aria-label="Что показать">
            <button type="button" class="iig-wardrobe-kind ${iigWardrobeKind === 'outfit' ? 'iig-active' : ''}" data-kind="outfit" role="tab" aria-selected="${iigWardrobeKind === 'outfit'}"><i class="fa-solid fa-shirt" aria-hidden="true"></i><span>Одежда</span>${hasOutfit ? '<span class="iig-kind-badge">•</span>' : ''}</button>
            <button type="button" class="iig-wardrobe-kind ${iigWardrobeKind === 'accessory' ? 'iig-active' : ''}" data-kind="accessory" role="tab" aria-selected="${iigWardrobeKind === 'accessory'}"><i class="fa-solid fa-gem" aria-hidden="true"></i><span>Аксессуары</span>${accCount ? `<span class="iig-kind-badge">${accCount}</span>` : ''}</button>
            <button type="button" class="iig-wardrobe-kind ${iigWardrobeKind === 'hair' ? 'iig-active' : ''}" data-kind="hair" role="tab" aria-selected="${iigWardrobeKind === 'hair'}"><i class="fa-solid fa-scissors" aria-hidden="true"></i><span>Причёски</span>${hasHair ? '<span class="iig-kind-badge">•</span>' : ''}</button>
            <button type="button" class="iig-wardrobe-kind ${iigWardrobeKind === 'makeup' ? 'iig-active' : ''}" data-kind="makeup" role="tab" aria-selected="${iigWardrobeKind === 'makeup'}"><i class="fa-solid fa-paintbrush" aria-hidden="true"></i><span>Макияж</span>${hasMakeup ? '<span class="iig-kind-badge">•</span>' : ''}</button>
        </div>` : '';
    if (iigWardrobeKind === 'hair') {
        renderQuickHairstyleList(content, target, kindSwitch);
        return;
    }
    if (iigWardrobeKind === 'makeup' || iigWardrobeKind === 'accessory') {
        renderQuickCosmeticList(content, target, kindSwitch, iigWardrobeKind);
        return;
    }
    const allItems = settings.wardrobeItems?.filter(i => i.target === target) || [];
    const folders = getWardrobeFolders(target, settings).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (a.createdAt || 0) - (b.createdAt || 0));
    let folderFilter = getWardrobeFolderFilter(target);
    if (folderFilter !== 'all' && folderFilter !== 'unfiled' && !folders.some(folder => folder.id === folderFilter)) { folderFilter = 'all'; setWardrobeFolderFilter(target, 'all'); }
    const folderItems = folderFilter === 'all' ? allItems : allItems.filter(item => folderFilter === 'unfiled' ? getWardrobeItemFolderIds(item).length === 0 : wardrobeItemHasFolder(item, folderFilter));
    const activeId = getActiveWardrobeId(target, settings);
    const activeItem = allItems.find(i => i.id === activeId) || null;
    const tagsVisible = settings.wardrobeTagsVisible !== false;
    const hiddenTags = Array.isArray(settings.wardrobeHiddenTags) ? settings.wardrobeHiddenTags : [];
    const currentFolder = folders.find(folder => folder.id === folderFilter) || null;
    const allTags = collectWardrobeTags(folderItems);
    // A tag that no outfit of this tab has any more (deleted / renamed) stops filtering.
    if (getWardrobeTagFilter(target) && !allTags.some(tag => tag.toLowerCase() === getWardrobeTagFilter(target).toLowerCase())) setWardrobeTagFilter(target, '');
    const sort = Object.hasOwn(WARDROBE_SORTS, settings.wardrobeSort) ? settings.wardrobeSort : 'added';
    const items = sortWardrobeItems(filterWardrobeItems(folderItems, {
        ...iigWardrobeFilter,
        tag: tagsVisible && !iigWardrobeFilter.hideTagMode ? getWardrobeTagFilter(target) : '',
        hiddenTags,
    }), sort);
    const imgSrc = itemImageSrc;
    const selection = iigWardrobeSelection;
    if (selection.active && selection.target !== target) { selection.active = false; selection.ids.clear(); }
    for (const id of [...selection.ids]) if (!allItems.some(item => item.id === id)) selection.ids.delete(id);
    const selecting = selection.active && folderFilter !== 'all';

    const folderBar = `<div class="iig-wardrobe-folder-path">
        <button type="button" class="iig-wardrobe-folder-back" data-folder="all" ${folderFilter === 'all' ? 'disabled' : ''}><i class="fa-solid fa-house"></i><span>Рабочий стол</span></button>
        ${currentFolder ? `<i class="fa-solid fa-chevron-right iig-folder-separator"></i><span class="iig-wardrobe-folder-current"><i class="fa-solid fa-folder"></i> ${escapeHtml(currentFolder.name)}</span><button type="button" class="iig-wardrobe-folder-rename" title="Переименовать"><i class="fa-solid fa-pen"></i></button><button type="button" class="iig-wardrobe-folder-delete" title="Удалить"><i class="fa-solid fa-trash"></i></button>` : folderFilter === 'unfiled' ? `<i class="fa-solid fa-chevron-right iig-folder-separator"></i><span class="iig-wardrobe-folder-current">Без папки</span>` : `<span class="iig-wardrobe-folder-count">${folders.length} папок · ${allItems.length} нарядов</span>`}
        <button type="button" class="iig-wardrobe-folder-add" title="Создать папку"><i class="fa-solid fa-folder-plus"></i><span>Новая папка</span></button>
    
        ${currentFolder ? `<button type="button" class="iig-wardrobe-add-from-folder" title="Добавить наряды из другой папки" aria-label="Добавить из другой папки"><i class="fa-solid fa-folder-plus" aria-hidden="true"></i><span>Добавить</span></button>` : ''}</div>`;
    const tagBar = folderFilter !== 'all' && tagsVisible && allTags.length ? `
        <div class="iig-wardrobe-tagbar" role="group" aria-label="Фильтр по тегу">
            <button type="button" class="iig-wardrobe-hide-tags-mode${iigWardrobeFilter.hideTagMode ? ' is-on' : ''}" aria-pressed="${iigWardrobeFilter.hideTagMode}" title="Выбрать теги одежды, которую нужно скрыть"><i class="fa-solid fa-eye-slash" aria-hidden="true"></i><span>${iigWardrobeFilter.hideTagMode ? 'Выберите теги' : 'Скрыть теги'}</span></button>
            ${!iigWardrobeFilter.hideTagMode ? `<button type="button" class="iig-wardrobe-tag iig-wardrobe-tag-filter${getWardrobeTagFilter(target) ? '' : ' is-active'}" data-tag="" aria-pressed="${!getWardrobeTagFilter(target)}">все</button>` : ''}
            ${allTags.map(tag => {
                const hidden = hiddenTags.some(value => String(value).toLowerCase() === tag.toLowerCase());
                const active = iigWardrobeFilter.hideTagMode ? hidden : getWardrobeTagFilter(target).toLowerCase() === tag.toLowerCase();
                return `<button type="button" class="iig-wardrobe-tag ${iigWardrobeFilter.hideTagMode ? 'iig-wardrobe-hidden-tag-toggle' : 'iig-wardrobe-tag-filter'}${active ? ' is-active' : ''}${hidden ? ' is-hidden-tag' : ''}" ${iigWardrobeFilter.hideTagMode ? `data-hide-tag="${escapeHtml(tag)}"` : `data-tag="${escapeHtml(tag)}"`} aria-pressed="${active}" title="${iigWardrobeFilter.hideTagMode ? (hidden ? 'Нажмите, чтобы снова показывать одежду с этим тегом' : 'Нажмите, чтобы скрывать одежду с этим тегом') : `Показать только одежду с тегом ${escapeHtml(tag)}`}\">#${escapeHtml(tag)}${hidden ? ' <i class="fa-solid fa-eye-slash" aria-hidden="true"></i>' : ''}</button>`;
            }).join('')}
            ${hiddenTags.length ? `<button type="button" class="iig-wardrobe-clear-hidden-tags" title="Снова показывать одежду со всеми скрытыми тегами">Сбросить скрытые (${hiddenTags.length})</button>` : ''}
        </div>` : '';
    const toolbar = `
        <div class="iig-wardrobe-sticky-tools">
        <div class="iig-wardrobe-toolbar">
            <input type="search" class="text_pole iig-wardrobe-search" placeholder="Поиск по названию и описанию" aria-label="Поиск одежды" value="${escapeHtml(iigWardrobeFilter.search)}">
            <details class="iig-wardrobe-filter">
                <summary title="Категория, порядок, избранное"><i class="fa-solid fa-filter" aria-hidden="true"></i><span>${escapeHtml(iigWardrobeFilter.category === 'all' ? 'Все' : (WARDROBE_CATEGORIES[iigWardrobeFilter.category] || 'Все'))}</span>${iigWardrobeFilter.favOnly ? '<i class="fa-solid fa-star iig-filter-fav-mark" aria-label="только избранные"></i>' : ''}</summary>
                <div class="iig-wardrobe-filter-menu">
                    <div class="iig-menu-title">Категория</div>
                    <div class="iig-menu-group" role="radiogroup" aria-label="Категория">
                    ${[['all', 'Все категории'], ...Object.entries(WARDROBE_CATEGORIES)].map(([key, label]) => `
                        <label><input type="radio" name="iig_wardrobe_cat" value="${key}" ${iigWardrobeFilter.category === key ? 'checked' : ''}> ${escapeHtml(label)}</label>`).join('')}
                    </div>
                    <div class="iig-menu-title">Порядок <small>(избранные всегда сверху)</small></div>
                    <div class="iig-menu-group" role="radiogroup" aria-label="Порядок">
                    ${Object.entries(WARDROBE_SORTS).map(([key, label]) => `
                        <label><input type="radio" name="iig_wardrobe_sort" value="${key}" ${sort === key ? 'checked' : ''}> ${escapeHtml(label)}</label>`).join('')}
                    </div>
                    <label class="iig-menu-divided"><input type="checkbox" class="iig-wardrobe-fav-only" ${iigWardrobeFilter.favOnly ? 'checked' : ''}> <i class="fa-solid fa-star" aria-hidden="true"></i> Только избранные</label>
                </div>
            </details>
            <button type="button" class="menu_button iig-wardrobe-pill iig-wardrobe-auto${settings.wardrobeAutoDescribe ? ' is-on' : ''}" aria-pressed="${!!settings.wardrobeAutoDescribe}" title="Авто: описывать наряд сразу после добавления картинки"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i><span>Авто</span></button>
            <button type="button" class="menu_button iig-wardrobe-pill iig-wardrobe-tags-toggle${tagsVisible ? ' is-on' : ''}" aria-pressed="${tagsVisible}" title="${tagsVisible ? 'Скрыть теги' : 'Показать теги'}"><i class="fa-solid fa-tags" aria-hidden="true"></i><span>Теги</span></button>
            <details class="iig-wardrobe-filter iig-wardrobe-more">
                <summary title="Ещё: выбрать несколько, экспорт, импорт" aria-label="Ещё"><i class="fa-solid fa-ellipsis-vertical" aria-hidden="true"></i></summary>
                <div class="iig-wardrobe-filter-menu">
                    <button type="button" class="iig-menu-item iig-wardrobe-select-mode"><i class="fa-solid fa-check-double" aria-hidden="true"></i> ${selecting ? 'Закончить выбор' : 'Выбрать несколько'}</button>
                    <button type="button" class="iig-menu-item iig-wardrobe-export" title="Все наряды и причёски с картинками в один файл"><i class="fa-solid fa-file-export" aria-hidden="true"></i> Экспорт гардероба</button>
                    <button type="button" class="iig-menu-item iig-wardrobe-import" title="Добавить наряды из файла экспорта (уже существующие пропускаются)"><i class="fa-solid fa-file-import" aria-hidden="true"></i> Импорт из файла</button>
                </div>
            </details>
            <input type="file" class="iig-wardrobe-import-file" accept=".json,application/json" hidden>
            <button type="button" class="menu_button iig-wardrobe-add-text" title="Добавить наряд без фото (с эмодзи, символом или текстом)"><i class="fa-solid fa-font" aria-hidden="true"></i><span>Текст</span></button>
            <button type="button" class="menu_button iig-wardrobe-add" title="Добавить одежду картинкой (можно несколько)" aria-label="Добавить одежду"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
            <input type="file" class="iig-wardrobe-add-file" accept="image/*" multiple hidden><input type="file" class="iig-wardrobe-add-device-file" accept="*/*" multiple hidden>
        </div>
        ${tagBar}
        </div>
        ${wardrobeCardSizeControlHtml(settings)}
        ${folderBar}`;

    const folderTiles = folderFilter === 'all' ? `<div class="iig-wardrobe-folder-grid">
        ${folders.map(folder => '<div class="iig-wardrobe-folder-tile-wrap' + (folder.pinned ? ' is-pinned' : '') + '" data-folder-wrap="' + escapeHtml(folder.id) + '"><button type="button" class="iig-wardrobe-folder-open" data-folder="' + escapeHtml(folder.id) + '"><i class="fa-solid fa-folder"></i><span>' + escapeHtml(folder.name) + '</span><small>' + allItems.filter(item => wardrobeItemHasFolder(item, folder.id)).length + ' нарядов</small></button><button type="button" class="iig-wardrobe-folder-menu" aria-label="Действия с папкой ' + escapeHtml(folder.name) + '" aria-expanded="false"><i class="fa-solid fa-ellipsis"></i></button><div class="iig-wardrobe-folder-menu-pop" hidden><button type="button" data-folder-action="rename"><i class="fa-solid fa-pen"></i> Переименовать</button><button type="button" data-folder-action="pin"><i class="fa-solid fa-thumbtack"></i> ' + (folder.pinned ? 'Открепить' : 'Закрепить наверху') + '</button><button type="button" data-folder-action="delete" class="is-danger"><i class="fa-solid fa-trash"></i> Удалить</button></div>' + (folder.pinned ? '<span class="iig-wardrobe-folder-pin-mark"><i class="fa-solid fa-thumbtack"></i></span>' : '') + '</div>').join('')}
        ${allItems.some(item => getWardrobeItemFolderIds(item).length === 0) ? `<button type="button" class="iig-wardrobe-folder-tile" data-folder="unfiled"><i class="fa-regular fa-folder"></i><span>Без папки</span><small>${allItems.filter(item => getWardrobeItemFolderIds(item).length === 0).length} нарядов</small></button>` : ''}
        ${folders.length === 0 && !allItems.some(item => getWardrobeItemFolderIds(item).length === 0) ? '<div class="iig-no-outfits"><i class="fa-regular fa-folder-open"></i><p>Папок пока нет</p><small>Нажмите «Новая папка», чтобы создать первую.</small></div>' : ''}
    </div>` : '';
    const itemsBody = items.length === 0
        ? `<div class="iig-no-outfits">
                <i class="fa-solid fa-shirt" aria-hidden="true"></i>
                <p>${allItems.length === 0 ? 'Нет нарядов в гардеробе' : (folderItems.length === 0 ? 'Папка пуста' : (iigWardrobeFilter.favOnly && !folderItems.some(item => item.favorite) ? 'Нет избранных нарядов' : 'Ничего не найдено'))}</p>
                ${allItems.length === 0 ? '<small>Нажмите «+» для фото или «Текст» без картинки</small>' : ''}
           </div>`
        : `<div class="iig-wardrobe-grid${selecting ? ' iig-wardrobe-selecting' : ''}">${items.map(item => {
            const selected = selecting && selection.ids.has(item.id);
            const pressed = selecting ? selected : item.id === activeId;
            const title = selecting ? (selected ? 'Убрать из выбора' : 'Выбрать') : (item.id === activeId ? 'Снять' : 'Надеть');
            return `
            <div class="iig-wardrobe-card ${item.id === activeId ? 'iig-card-active' : ''}${selected ? ' iig-card-selected' : ''}${item.favorite ? ' iig-card-favorite' : ''}" data-id="${escapeHtml(item.id)}" role="button" tabindex="0" aria-pressed="${pressed}" title="${title}">
                ${renderItemCardMedia(item, 'outfit')}
                <div class="iig-wardrobe-card-body">
                    <div class="iig-wardrobe-card-title">${escapeHtml(item.name)}</div>
                    <div class="iig-wardrobe-card-category">${wardrobeDescribing.has(item.id) ? '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> описываю…' : escapeHtml(WARDROBE_CATEGORIES[item.category] || WARDROBE_CATEGORIES.full)}</div>
                    <div class="iig-wardrobe-card-description">${escapeHtml(getItemDescription(item, getVisionDescFormat(), false) || '')}</div>
                </div>
                ${item.id === activeId ? '<div class="iig-card-check" aria-hidden="true"><i class="fa-solid fa-check"></i></div>' : ''}
                ${selecting ? `<div class="iig-card-select-mark" aria-hidden="true"><i class="fa-solid fa-check"></i></div>${item.favorite ? '<div class="iig-card-fav-badge" aria-hidden="true"><i class="fa-solid fa-star"></i></div>' : ''}` : `
                <div class="iig-card-tools">
                    <button type="button" class="iig-card-tool iig-card-fav${item.favorite ? ' is-on' : ''}" aria-pressed="${!!item.favorite}" title="${item.favorite ? 'Убрать из избранного' : 'В избранное'}" aria-label="${item.favorite ? 'Убрать из избранного' : 'В избранное'}: ${escapeHtml(item.name)}"><i class="fa-${item.favorite ? 'solid' : 'regular'} fa-star" aria-hidden="true"></i></button>
                    ${hasItemImage(item) ? `<button type="button" class="iig-card-tool iig-card-view" title="Открыть картинку / обрезать" aria-label="Открыть картинку ${escapeHtml(item.name)}"><i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true"></i></button>` : ''}
                    ${hasItemImage(item) ? `<button type="button" class="iig-card-tool iig-card-describe" data-id="${escapeHtml(item.id)}" title="Описать через AI" aria-label="Описать ${escapeHtml(item.name)}"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i></button>` : ''}
                    <button type="button" class="iig-card-tool iig-card-delete" title="Удалить" aria-label="Удалить ${escapeHtml(item.name)}"><i class="fa-solid fa-trash" aria-hidden="true"></i></button>
                </div>`}
            </div>`;
        }).join('')}
           </div>`;
    const body = folderFilter === 'all' ? folderTiles : itemsBody;

    // Footer + description live in one sticky dock so the prompt text and tags stay pinned to the
    // bottom of the window while the outfit grid scrolls under them (like a chat input box).
    const footer = `
        <div class="iig-wardrobe-dock${activeItem && settings.wardrobeDockCollapsed ? ' is-collapsed' : ''}">
        <div class="iig-wardrobe-footer">
            <span class="iig-footer-label">Сейчас надето:</span>
            ${activeItem
                ? `${hasItemImage(activeItem) ? `<img src="${imgSrc(activeItem)}" alt="">` : ''}
                   <span class="iig-footer-name">${escapeHtml(activeItem.name)}</span>
                   <button type="button" class="menu_button iig-footer-clear" title="Снять" aria-label="Снять одежду"><i class="fa-solid fa-xmark"></i></button>
                   ${wardrobeDockToggleHtml(settings.wardrobeDockCollapsed)}`
                : '<span class="iig-footer-name iig-footer-empty">ничего</span>'}
        </div>
        ${activeItem ? `
        <div class="iig-wardrobe-description">
            <div class="iig-desc-head">
                <label for="iig_wardrobe_desc_${escapeHtml(activeItem.id)}"><i class="fa-solid fa-align-left"></i> Описание для промпта:</label>
                ${descFormatSwitchHtml(getVisionDescFormat(), ensureItemDescriptions(activeItem).descriptions)}
            </div>
            <textarea id="iig_wardrobe_desc_${escapeHtml(activeItem.id)}" class="text_pole" rows="3" placeholder="Описание одежды, которое будет передано в промпт">${escapeHtml(getItemDescription(activeItem, getVisionDescFormat(), false))}</textarea>
        </div>` : ''}
        </div>`;

    const selectedCount = selection.ids.size;
    const off = selectedCount ? '' : 'disabled';
    const selectedHasImage = [...selection.ids].some(id => hasItemImage(allItems.find(i => i.id === id)));
    const allVisibleSelected = items.length > 0 && items.every(item => selection.ids.has(item.id));
    // «Выбрать несколько»: the bottom dock becomes the actions for the ticked outfits.
    const bulkDock = `
        <div class="iig-wardrobe-dock iig-wardrobe-bulk" role="region" aria-label="Действия с выбранными нарядами">
            <div class="iig-bulk-head">
                <span class="iig-bulk-count">Выбрано: <b>${selectedCount}</b> из ${allItems.length}</span>
                <button type="button" class="menu_button iig-bulk-all">${allVisibleSelected ? 'Снять все' : 'Все'}</button>
                <button type="button" class="menu_button iig-bulk-done"><i class="fa-solid fa-check" aria-hidden="true"></i> Готово</button>
            </div>
            <div class="iig-bulk-row">
                <select class="text_pole iig-bulk-category" aria-label="Категория для выбранных" ${off}>
                    <option value="">Категория…</option>
                    ${Object.entries(WARDROBE_CATEGORIES).map(([key, label]) => `<option value="${key}">${escapeHtml(label)}</option>`).join('')}
                </select>
                <button type="button" class="menu_button iig-bulk-describe" ${selectedHasImage ? '' : 'disabled'} title="${selectedHasImage ? 'Описать выбранные с фото через AI' : 'Нет выбранных нарядов с картинкой'}"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i> Описать</button>
                <button type="button" class="menu_button iig-bulk-delete" ${off} title="Удалить выбранные"><i class="fa-solid fa-trash" aria-hidden="true"></i> Удалить</button>
            </div>
            <div class="iig-bulk-row">
                <select class="text_pole iig-bulk-folder" aria-label="Папка для выбранных" ${off}>
                    <option value="unfiled">Без папки</option>
                    ${folders.map(folder => '<option value="' + escapeHtml(folder.id) + '">' + escapeHtml(folder.name) + '</option>').join('')}
                </select>
                <button type="button" class="menu_button iig-bulk-folder-move" ${off}><i class="fa-solid fa-folder-open" aria-hidden="true"></i> Переместить</button>
            </div>
        </div>`;

    content.innerHTML = kindSwitch + toolbar + body + (selecting ? bulkDock : footer);
    content.querySelectorAll('.iig-wardrobe-folder[data-folder], .iig-wardrobe-folder-open[data-folder]').forEach(button => button.addEventListener('click', () => { setWardrobeFolderFilter(target, button.dataset.folder); setWardrobeTagFilter(target, ''); renderQuickWardrobeList(); }));
    content.querySelectorAll('.iig-wardrobe-folder-tile-wrap').forEach(tile => {
        const menuButton = tile.querySelector('.iig-wardrobe-folder-menu'), menu = tile.querySelector('.iig-wardrobe-folder-menu-pop');
        menuButton?.addEventListener('click', event => { event.stopPropagation(); content.querySelectorAll('.iig-wardrobe-folder-menu-pop').forEach(other => { if (other !== menu) other.hidden = true; }); menu.hidden = !menu.hidden; menuButton.setAttribute('aria-expanded', String(!menu.hidden)); });
        menu?.querySelectorAll('[data-folder-action]').forEach(action => action.addEventListener('click', event => {
            event.stopPropagation(); const id = tile.dataset.folderWrap;
            if (action.dataset.folderAction === 'rename') renameWardrobeFolderById(target, id);
            if (action.dataset.folderAction === 'pin') toggleWardrobeFolderPin(target, id);
            if (action.dataset.folderAction === 'delete') deleteWardrobeFolderById(target, id);
        }));
    });
    content.querySelector('.iig-wardrobe-folder-back')?.addEventListener('click', () => {
        setWardrobeFolderFilter(target, 'all');
        setWardrobeTagFilter(target, '');
        renderQuickWardrobeList();
    });
    content.querySelector('.iig-wardrobe-folder-add')?.addEventListener('click', () => createWardrobeFolder(target));
    content.querySelector('.iig-wardrobe-add-from-folder')?.addEventListener('click', () => openWardrobeFolderAddChoice(target, content));
    content.querySelector('.iig-wardrobe-folder-rename')?.addEventListener('click', () => renameWardrobeFolder(target));
    content.querySelector('.iig-wardrobe-folder-delete')?.addEventListener('click', () => deleteWardrobeFolder(target));
    bindWardrobeCardSizeControl(content);
    bindWardrobeViewControl(content);
    bindWardrobeKindSwitch(content);
    bindWardrobeToolbar(content, target);
    bindDescFormatSwitch(content.querySelector('.iig-wardrobe-description'), format => {
        setWardrobeDescFormat(format);
        renderQuickWardrobeList();
    });
    bindWardrobeCards(content, target, activeItem);
    bindWardrobeAdd(content, target);
    bindWardrobeMoreMenu(content, target);
    bindWardrobeDockToggle(content);
    if (selecting) bindWardrobeBulk(content, target, items);
}

/** Chevron in the «Сейчас надето» row: hides / shows the description and tags under it. */
function wardrobeDockToggleHtml(collapsed) {
    const label = collapsed ? 'Показать описание и теги' : 'Скрыть описание и теги';
    return `<button type="button" class="menu_button iig-dock-toggle" aria-expanded="${!collapsed}" title="${label}" aria-label="${label}"><i class="fa-solid fa-chevron-${collapsed ? 'up' : 'down'}" aria-hidden="true"></i></button>`;
}

/**
 * Takes the focus from a field inside `container` so its «save on blur / change» handlers run. When the browser
 * does not fire those events itself (the window is not focused), they are dispatched by hand — exactly once.
 */
function flushFocusedField(container) {
    const field = container.contains(document.activeElement) ? document.activeElement : null;
    if (!field || !('value' in field)) return;
    let fired = false;
    const mark = () => { fired = true; };
    field.addEventListener('blur', mark, { once: true });
    field.blur();
    field.removeEventListener('blur', mark);
    if (fired) return;
    if (field.tagName === 'INPUT') field.dispatchEvent(new Event('change', { bubbles: true }));
    field.dispatchEvent(new FocusEvent('blur'));
}

/** Collapses the bottom dock to one row (or opens it again); remembered between openings of the wardrobe. */
function bindWardrobeDockToggle(content) {
    const dock = content.querySelector('.iig-wardrobe-dock:not(.iig-wardrobe-bulk)');
    const button = dock?.querySelector('.iig-dock-toggle');
    if (!button) return;
    button.addEventListener('click', event => {
        event.stopPropagation();
        const settings = getSettings();
        settings.wardrobeDockCollapsed = !settings.wardrobeDockCollapsed;
        saveSettings();
        // No re-render: the text being typed stays as it is. A field that has the focus is saved first:
        // its own «save on blur / change» handlers run (hiding a focused field fires no blur in some browsers).
        flushFocusedField(dock);
        if (!dock.isConnected) return; // the tags field re-rendered the wardrobe, already in the new state
        const collapsed = settings.wardrobeDockCollapsed;
        dock.classList.toggle('is-collapsed', collapsed);
        const label = collapsed ? 'Показать описание и теги' : 'Скрыть описание и теги';
        button.setAttribute('aria-expanded', String(!collapsed));
        button.title = label;
        button.setAttribute('aria-label', label);
        button.innerHTML = `<i class="fa-solid fa-chevron-${collapsed ? 'up' : 'down'}" aria-hidden="true"></i>`;
    });
}

function bindWardrobeKindSwitch(content) {
    content.querySelectorAll('.iig-wardrobe-kind').forEach(button => button.addEventListener('click', () => {
        const k = button.dataset.kind;
        iigWardrobeKind = ['outfit', 'hair', 'makeup', 'accessory'].includes(k) ? k : 'outfit';
        renderQuickWardrobeList();
    }));
}

/** «Причёски» in the wardrobe window: the same cards as outfits — click to put on / take off. */
function renderQuickHairstyleList(content, target, kindSwitch) {
    const settings = getSettings();
    const allItems = (settings.hairstyleItems || []).filter(item => (item.target || 'char') === target);
    const activeItem = getActiveHairstyleItem(target);
    const activeId = activeItem?.id || null;
    const needle = String(iigWardrobeFilter.search || '').trim().toLowerCase();
    const items = needle
        ? allItems.filter(item => String(item.name || '').toLowerCase().includes(needle) || String(item.description || '').toLowerCase().includes(needle))
        : allItems;
    const imgSrc = itemImageSrc;

    const toolbar = `
        ${wardrobeCardSizeControlHtml(settings)}
        <div class="iig-wardrobe-toolbar">
            <input type="search" class="text_pole iig-wardrobe-search" placeholder="Поиск причёски" aria-label="Поиск причёски" value="${escapeHtml(iigWardrobeFilter.search)}">
            <button type="button" class="menu_button iig-wardrobe-add-text" title="Добавить текстовую причёску"><i class="fa-solid fa-font" aria-hidden="true"></i><span>Текст</span></button>
            <button type="button" class="menu_button iig-wardrobe-add" title="Добавить картинку причёски" aria-label="Добавить причёску"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
            <input type="file" class="iig-wardrobe-add-file" accept="image/*" hidden>
        </div>`;
    const body = items.length === 0
        ? `<div class="iig-no-outfits">
                <i class="fa-solid fa-scissors" aria-hidden="true"></i>
                <p>${allItems.length === 0 ? 'Причёсок пока нет' : 'Ничего не найдено'}</p>
                ${allItems.length === 0 ? '<small>Нажмите «+» или «Текст», чтобы добавить причёску</small>' : ''}
           </div>`
        : `<div class="iig-wardrobe-grid">${items.map(item => `
            <div class="iig-wardrobe-card ${item.id === activeId ? 'iig-card-active' : ''}" data-id="${escapeHtml(item.id)}" role="button" tabindex="0" aria-pressed="${item.id === activeId}" title="${item.id === activeId ? 'Снять' : 'Выбрать'}">
                ${renderItemCardMedia(item, 'hairstyle')}
                <div class="iig-wardrobe-card-body">
                    <div class="iig-wardrobe-card-title">${escapeHtml(item.name)}</div>
                    <div class="iig-wardrobe-card-category">${item.description ? 'с описанием' : 'без описания'}</div>
                    <div class="iig-wardrobe-card-description">${escapeHtml(item.description || '')}</div>
                </div>
                ${item.id === activeId ? '<div class="iig-card-check" aria-hidden="true"><i class="fa-solid fa-check"></i></div>' : ''}
                <div class="iig-card-tools">
                    ${hasItemImage(item) ? `<button type="button" class="iig-card-tool iig-card-view" title="Открыть картинку / обрезать" aria-label="Открыть картинку ${escapeHtml(item.name)}"><i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true"></i></button>` : ''}
                    ${hasItemImage(item) ? `<button type="button" class="iig-card-tool iig-card-describe" title="Описать через AI" aria-label="Описать ${escapeHtml(item.name)}"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i></button>` : ''}
                    <button type="button" class="iig-card-tool iig-card-delete" title="Удалить" aria-label="Удалить ${escapeHtml(item.name)}"><i class="fa-solid fa-trash" aria-hidden="true"></i></button>
                </div>
            </div>`).join('')}
           </div>`;
    const footer = `
        <div class="iig-wardrobe-dock${activeItem && settings.wardrobeDockCollapsed ? ' is-collapsed' : ''}">
        <div class="iig-wardrobe-footer">
            <span class="iig-footer-label">Сейчас причёска:</span>
            ${activeItem
                ? `${hasItemImage(activeItem) ? `<img src="${imgSrc(activeItem)}" alt="">` : ''}
                   <input type="text" class="text_pole iig-footer-name-input" value="${escapeHtml(activeItem.name)}" aria-label="Название причёски">
                   <button type="button" class="menu_button iig-footer-clear" title="Снять" aria-label="Снять причёску"><i class="fa-solid fa-xmark"></i></button>
                   ${wardrobeDockToggleHtml(settings.wardrobeDockCollapsed)}`
                : '<span class="iig-footer-name iig-footer-empty">своя</span>'}
        </div>
        ${activeItem ? `
        <div class="iig-wardrobe-description">
            <div class="iig-desc-head">
                <label for="iig_hair_desc_${escapeHtml(activeItem.id)}"><i class="fa-solid fa-align-left"></i> Описание для промпта (без цвета волос):</label>
                ${descFormatSwitchHtml(getVisionDescFormat(), ensureItemDescriptions(activeItem).descriptions)}
            </div>
            <textarea id="iig_hair_desc_${escapeHtml(activeItem.id)}" class="text_pole iig-hair-desc" rows="3" placeholder="Описание причёски, которое будет передано в промпт">${escapeHtml(getItemDescription(activeItem, getVisionDescFormat(), false))}</textarea>
        </div>` : ''}
        </div>`;

    content.innerHTML = kindSwitch + toolbar + body + footer;
    bindWardrobeCardSizeControl(content);
    bindWardrobeViewControl(content);
    bindWardrobeKindSwitch(content);
    bindWardrobeToolbar(content, target);
    bindWardrobeDockToggle(content);
    bindDescFormatSwitch(content.querySelector('.iig-wardrobe-description'), format => {
        setWardrobeDescFormat(format);
        renderQuickWardrobeList();
    });

    const toggle = itemId => {
        const wasActive = activeId === itemId;
        setActiveHairstyle(itemId, target);
        renderQuickWardrobeList();
        updateFloatingButtonBadge();
        const item = settings.hairstyleItems.find(i => i.id === itemId);
        if (item) toastr[wasActive ? 'info' : 'success'](`${wasActive ? 'Снята' : 'Выбрана'} причёска: ${item.name}`, 'Гардероб');
    };
    content.querySelectorAll('.iig-wardrobe-card').forEach(card => {
        const itemId = card.dataset.id;
        const item = () => settings.hairstyleItems.find(i => i.id === itemId);
        card.querySelector('.iig-card-view')?.addEventListener('click', event => {
            event.stopPropagation();
            if (item()) editSavedReferenceImage(item(), renderQuickWardrobeList);
        });
        card.querySelector('.iig-card-delete')?.addEventListener('click', event => {
            event.stopPropagation();
            if (!item() || !confirm(`Удалить причёску «${item().name}»?`)) return;
            const name = item().name;
            removeHairstyleItem(itemId);
            renderQuickWardrobeList();
            updateFloatingButtonBadge();
            toastr.info(`Удалено: ${name}`, 'Гардероб');
        });
        card.querySelector('.iig-card-describe')?.addEventListener('click', async event => {
            event.stopPropagation();
            const button = event.currentTarget;
            button.disabled = true;
            button.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>';
            try {
                updateHairstyleItemDescription(itemId, await generateHairstyleDescription(itemId));
                saveSettings();
                toastr.success(`Описание готово: ${item()?.name || ''}`, 'Гардероб', { timeOut: 4000 });
                renderQuickWardrobeList();
            } catch (error) {
                toastr.error(`Ошибка: ${error.message}`, 'Гардероб');
                button.disabled = false;
                button.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>';
            }
        });
        card.addEventListener('click', () => toggle(itemId));
        card.addEventListener('keydown', event => {
            if (event.target !== card) return;
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(itemId); }
        });
    });
    content.querySelector('.iig-footer-clear')?.addEventListener('click', () => { if (activeId) toggle(activeId); });
    content.querySelector('.iig-footer-name-input')?.addEventListener('change', event => {
        if (!activeItem) return;
        const nextName = event.target.value.trim();
        if (!nextName) { event.target.value = activeItem.name; return; }
        activeItem.name = nextName;
        saveSettings();
        renderQuickWardrobeList();
    });
    content.querySelector('.iig-hair-desc')?.addEventListener('blur', event => {
        updateHairstyleItemDescription(activeId, event.target.value);
        saveSettings();
        toastr.info('Описание сохранено', 'Гардероб');
    });
    content.querySelector('.iig-wardrobe-add-text')?.addEventListener('click', async () => {
        const result = await openTextWardrobeItemDialog('hairstyle');
        if (!result) return;
        const added = addHairstyleItem(result.name, null, target, result.cardVisual ? { cardVisual: result.cardVisual } : {});
        if (result.description) updateHairstyleItemDescription(added.id, result.description);
        setActiveHairstyle(added.id, target);
        renderQuickWardrobeList();
        renderHairstyleGrid(target);
        updateFloatingButtonBadge();
    });
    const addButton = content.querySelector('.iig-wardrobe-add');
    const addInput = content.querySelector('.iig-wardrobe-add-file');
    addButton?.addEventListener('click', () => addInput?.click());
    addInput?.addEventListener('change', async () => {
        const file = addInput.files?.[0];
        if (!file) return;
        try {
            const resized = await resizeImageBase64(await readLibraryFileAsBase64(file), 512);
            const added = addHairstyleItem(file.name.replace(/\.[^.]+$/, '').trim() || 'Hairstyle', resized, target);
            toastr.success(`Добавлено: ${added.name}`, 'Гардероб');
            renderQuickWardrobeList();
        } catch (error) {
            toastr.error(`Не удалось добавить: ${error.message}`, 'Гардероб');
        } finally {
            addInput.value = '';
        }
    });
}

/** «Макияж» (один активный) and «Аксессуары» (мультивыбор) inside the wardrobe window. */
function renderQuickCosmeticList(content, target, kindSwitch, kind) {
    const settings = getSettings();
    const isMakeup = kind === 'makeup';
    const rawList = isMakeup ? (settings.makeupItems || []) : (settings.accessoryItems || []);
    const allItems = rawList.filter(item => (item.target || 'char') === target);
    const activeItems = isMakeup ? [getActiveMakeupItem(target, settings)].filter(Boolean) : getActiveAccessoryItems(target, settings);
    const activeIds = new Set(activeItems.map(i => i.id));
    let focusedItem = isMakeup
        ? (activeItems[0] || null)
        : (activeItems.find(i => i.id === iigSelectedAccessoryId[target]) || activeItems[activeItems.length - 1] || null);
    if (!isMakeup) iigSelectedAccessoryId[target] = focusedItem?.id || null;

    const needle = String(iigWardrobeFilter.search || '').trim().toLowerCase();
    const items = needle
        ? allItems.filter(item => String(item.name || '').toLowerCase().includes(needle) || String(item.description || '').toLowerCase().includes(needle))
        : allItems;
    const imgSrc = itemImageSrc;
    const icon = isMakeup ? 'fa-paintbrush' : 'fa-gem';

    const toolbar = `
        ${wardrobeCardSizeControlHtml(settings)}
        <div class="iig-wardrobe-toolbar">
            <input type="search" class="text_pole iig-wardrobe-search" placeholder="${isMakeup ? 'Поиск макияжа' : 'Поиск аксессуара'}" aria-label="${isMakeup ? 'Поиск макияжа' : 'Поиск аксессуара'}" value="${escapeHtml(iigWardrobeFilter.search)}">
            <button type="button" class="menu_button iig-wardrobe-add-text" title="Добавить текстом / тегами"><i class="fa-solid fa-font" aria-hidden="true"></i><span>Текст</span></button>
            <button type="button" class="menu_button iig-wardrobe-add" title="Добавить картинкой" aria-label="Добавить"><i class="fa-solid fa-plus" aria-hidden="true"></i></button>
            <input type="file" class="iig-wardrobe-add-file" accept="image/*" hidden>
        </div>`;
    const body = items.length === 0
        ? `<div class="iig-no-outfits">
                <i class="fa-solid ${icon}" aria-hidden="true"></i>
                <p>${allItems.length === 0 ? (isMakeup ? 'Макияжей пока нет' : 'Аксессуаров пока нет') : 'Ничего не найдено'}</p>
                ${allItems.length === 0 ? '<small>Нажмите «+» или «Текст», чтобы добавить свой вариант</small>' : ''}
           </div>`
        : `<div class="iig-wardrobe-grid">${items.map(item => {
            const active = activeIds.has(item.id);
            return `
            <div class="iig-wardrobe-card ${active ? 'iig-card-active' : ''}" data-id="${escapeHtml(item.id)}" role="button" tabindex="0" aria-pressed="${active}" title="${active ? 'Снять' : 'Выбрать'}">
                ${renderItemCardMedia(item, kind)}
                <div class="iig-wardrobe-card-body">
                    <div class="iig-wardrobe-card-title">${escapeHtml(item.name)}</div>
                    <div class="iig-wardrobe-card-category">${item.description ? 'с описанием' : 'без описания'}</div>
                    <div class="iig-wardrobe-card-description">${escapeHtml(item.description || '')}</div>
                </div>
                ${active ? '<div class="iig-card-check" aria-hidden="true"><i class="fa-solid fa-check"></i></div>' : ''}
                <div class="iig-card-tools">
                    ${hasItemImage(item) ? `<button type="button" class="iig-card-tool iig-card-view" title="Открыть картинку / обрезать" aria-label="Открыть картинку ${escapeHtml(item.name)}"><i class="fa-solid fa-magnifying-glass-plus" aria-hidden="true"></i></button>` : ''}
                    ${hasItemImage(item) ? `<button type="button" class="iig-card-tool iig-card-describe" title="Описать через AI" aria-label="Описать ${escapeHtml(item.name)}"><i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i></button>` : ''}
                    <button type="button" class="iig-card-tool iig-card-delete" title="Удалить" aria-label="Удалить ${escapeHtml(item.name)}"><i class="fa-solid fa-trash" aria-hidden="true"></i></button>
                </div>
            </div>`;
        }).join('')}
           </div>`;
    const descPairCosmetic = focusedItem ? ensureItemDescriptions(focusedItem).descriptions : null;
    const footer = `
        <div class="iig-wardrobe-dock${focusedItem && settings.wardrobeDockCollapsed ? ' is-collapsed' : ''}">
        <div class="iig-wardrobe-footer">
            <span class="iig-footer-label">${isMakeup ? 'Сейчас макияж:' : 'Аксессуары:'}</span>
            ${focusedItem
                ? `${hasItemImage(focusedItem) ? `<img src="${imgSrc(focusedItem)}" alt="">` : ''}
                   <input type="text" class="text_pole iig-footer-name-input" value="${escapeHtml(focusedItem.name)}" aria-label="Название">
                   <button type="button" class="menu_button iig-footer-clear" title="${isMakeup ? 'Снять макияж' : 'Снять все аксессуары'}" aria-label="Снять"><i class="fa-solid fa-xmark"></i></button>
                   ${wardrobeDockToggleHtml(settings.wardrobeDockCollapsed)}`
                : `<span class="iig-footer-name iig-footer-empty">${isMakeup ? 'обычный' : 'ничего'}</span>`}
        </div>
        ${!isMakeup && activeItems.length > 0 ? `
        <div class="iig-active-chips">${activeItems.map(acc => `
            <span class="iig-active-chip${acc.id === focusedItem?.id ? ' is-focused' : ''}">
                <button type="button" class="iig-active-chip-select" data-id="${escapeHtml(acc.id)}">${escapeHtml(acc.name)}</button>
                <button type="button" class="iig-active-chip-remove" data-id="${escapeHtml(acc.id)}" title="Снять ${escapeHtml(acc.name)}" aria-label="Снять ${escapeHtml(acc.name)}">×</button>
            </span>`).join('')}
        </div>` : ''}
        ${focusedItem ? `
        <div class="iig-wardrobe-description">
            <div class="iig-desc-head">
                <label for="iig_cosmetic_desc_${escapeHtml(focusedItem.id)}"><i class="fa-solid fa-align-left"></i> ${isMakeup ? 'Описание макияжа (без цвета глаз/кожи):' : 'Описание аксессуара (без текстур):'}</label>
                ${descFormatSwitchHtml(getVisionDescFormat(), descPairCosmetic)}
            </div>
            <textarea id="iig_cosmetic_desc_${escapeHtml(focusedItem.id)}" class="text_pole iig-cosmetic-desc" rows="3" placeholder="${isMakeup ? 'Теги или описание макияжа...' : 'Теги или описание аксессуара...'}">${escapeHtml(getItemDescription(focusedItem, getVisionDescFormat(), false))}</textarea>
        </div>` : ''}
        </div>`;

    content.innerHTML = kindSwitch + toolbar + body + footer;
    bindWardrobeCardSizeControl(content);
    bindWardrobeViewControl(content);
    bindWardrobeKindSwitch(content);
    bindWardrobeToolbar(content, target);
    bindWardrobeDockToggle(content);
    bindDescFormatSwitch(content.querySelector('.iig-wardrobe-description'), format => {
        setWardrobeDescFormat(format);
        renderQuickWardrobeList();
    });

    const toggleItem = itemId => {
        if (isMakeup) {
            const wasActive = activeIds.has(itemId);
            setActiveMakeup(itemId, target);
            renderQuickWardrobeList();
            updateFloatingButtonBadge();
            const item = settings.makeupItems.find(i => i.id === itemId);
            if (item) toastr[wasActive ? 'info' : 'success'](`${wasActive ? 'Снят' : 'Выбран'} макияж: ${item.name}`, 'Гардероб');
        } else {
            const addedNow = toggleActiveAccessory(itemId, target);
            if (addedNow) iigSelectedAccessoryId[target] = itemId;
            renderQuickWardrobeList();
            updateFloatingButtonBadge();
            const item = settings.accessoryItems.find(i => i.id === itemId);
            if (item) toastr[addedNow ? 'success' : 'info'](`${addedNow ? 'Надето' : 'Снято'}: ${item.name}`, 'Гардероб');
        }
    };

    content.querySelectorAll('.iig-wardrobe-card').forEach(card => {
        const itemId = card.dataset.id;
        const findItem = () => rawList.find(i => i.id === itemId);
        card.querySelector('.iig-card-view')?.addEventListener('click', event => {
            event.stopPropagation();
            if (findItem()) editSavedReferenceImage(findItem(), renderQuickWardrobeList);
        });
        card.querySelector('.iig-card-delete')?.addEventListener('click', event => {
            event.stopPropagation();
            const current = findItem();
            if (!current || !confirm(`Удалить «${current.name}»?`)) return;
            const name = current.name;
            if (isMakeup) removeMakeupItem(itemId);
            else removeAccessoryItem(itemId);
            renderQuickWardrobeList();
            updateFloatingButtonBadge();
            toastr.info(`Удалено: ${name}`, 'Гардероб');
        });
        card.querySelector('.iig-card-describe')?.addEventListener('click', async event => {
            event.stopPropagation();
            const button = event.currentTarget;
            button.disabled = true;
            button.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>';
            try {
                const desc = isMakeup ? await generateMakeupDescription(itemId) : await generateAccessoryDescription(itemId);
                if (isMakeup) updateMakeupItemDescription(itemId, desc);
                else updateAccessoryItemDescription(itemId, desc);
                saveSettings();
                toastr.success(`Описание готово: ${findItem()?.name || ''}`, 'Гардероб', { timeOut: 4000 });
                renderQuickWardrobeList();
            } catch (error) {
                toastr.error(`Ошибка: ${error.message}`, 'Гардероб');
                button.disabled = false;
                button.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>';
            }
        });
        card.addEventListener('click', () => toggleItem(itemId));
        card.addEventListener('keydown', event => {
            if (event.target !== card) return;
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggleItem(itemId); }
        });
    });

    content.querySelectorAll('.iig-active-chip-select').forEach(btn => btn.addEventListener('click', () => {
        iigSelectedAccessoryId[target] = btn.dataset.id;
        renderQuickWardrobeList();
    }));
    content.querySelectorAll('.iig-active-chip-remove').forEach(btn => btn.addEventListener('click', () => {
        toggleItem(btn.dataset.id);
    }));
    content.querySelector('.iig-footer-clear')?.addEventListener('click', () => {
        if (isMakeup && focusedItem) toggleItem(focusedItem.id);
        else if (!isMakeup) {
            clearActiveAccessories(target);
            iigSelectedAccessoryId[target] = null;
            renderQuickWardrobeList();
            updateFloatingButtonBadge();
        }
    });
    content.querySelector('.iig-footer-name-input')?.addEventListener('change', event => {
        if (!focusedItem) return;
        const nextName = event.target.value.trim();
        if (!nextName) { event.target.value = focusedItem.name; return; }
        focusedItem.name = nextName;
        saveSettings();
        renderQuickWardrobeList();
    });
    content.querySelector('.iig-cosmetic-desc')?.addEventListener('blur', event => {
        if (!focusedItem) return;
        if (isMakeup) updateMakeupItemDescription(focusedItem.id, event.target.value);
        else updateAccessoryItemDescription(focusedItem.id, event.target.value);
        saveSettings();
        toastr.info('Описание сохранено', 'Гардероб');
    });
    content.querySelector('.iig-wardrobe-add-text')?.addEventListener('click', async () => {
        const result = await openTextWardrobeItemDialog(kind);
        if (!result) return;
        const extra = result.cardVisual ? { cardVisual: result.cardVisual } : {};
        if (isMakeup) {
            const added = addMakeupItem(result.name, null, target, extra);
            if (result.description) updateMakeupItemDescription(added.id, result.description);
            setActiveMakeup(added.id, target);
        } else {
            const added = addAccessoryItem(result.name, null, target, extra);
            if (result.description) updateAccessoryItemDescription(added.id, result.description);
            toggleActiveAccessory(added.id, target);
            iigSelectedAccessoryId[target] = added.id;
        }
        renderQuickWardrobeList();
        renderCosmeticGrid(kind, target);
        updateFloatingButtonBadge();
    });
    const addButton = content.querySelector('.iig-wardrobe-add');
    const addInput = content.querySelector('.iig-wardrobe-add-file');
    addButton?.addEventListener('click', () => addInput?.click());
    addInput?.addEventListener('change', async () => {
        const file = addInput.files?.[0];
        if (!file) return;
        try {
            const resized = await resizeImageBase64(await readLibraryFileAsBase64(file), 512);
            const fallbackName = isMakeup ? 'Makeup' : 'Accessory';
            const cleanName = file.name.replace(/\.[^.]+$/, '').trim() || fallbackName;
            const added = isMakeup ? addMakeupItem(cleanName, resized, target) : addAccessoryItem(cleanName, resized, target);
            if (!isMakeup) iigSelectedAccessoryId[target] = added.id;
            toastr.success(`Добавлено: ${added.name}`, 'Гардероб');
            renderQuickWardrobeList();
        } catch (error) {
            toastr.error(`Не удалось добавить: ${error.message}`, 'Гардероб');
        } finally {
            addInput.value = '';
        }
    });
}

/** "+" in the wardrobe: upload an outfit image (or create text/symbol outfit) for the current target. */
function openWardrobeImageSourceDialog(onGallery, onDevice) {
    document.getElementById('iig-wardrobe-image-source-overlay')?.remove();
    const overlay = document.createElement('div');
    overlay.id = 'iig-wardrobe-image-source-overlay';
    overlay.className = 'iig-wardrobe-image-source-overlay';
    overlay.innerHTML = '<section class="iig-wardrobe-image-source-dialog" role="dialog" aria-modal="true" aria-labelledby="iig-wardrobe-image-source-title"><button type="button" class="iig-wardrobe-image-source-close" aria-label="Закрыть"><i class="fa-solid fa-xmark"></i></button><div class="iig-wardrobe-image-source-icon"><i class="fa-solid fa-images"></i></div><h3 id="iig-wardrobe-image-source-title">Добавить изображения</h3><p>Откуда загрузить наряды?</p><button type="button" class="iig-wardrobe-image-source-option" data-source="gallery"><i class="fa-solid fa-images"></i><span><strong>Из галереи</strong><small>Выбрать фотографии на телефоне</small></span><i class="fa-solid fa-chevron-right"></i></button><button type="button" class="iig-wardrobe-image-source-option" data-source="device"><i class="fa-solid fa-folder-open"></i><span><strong>С устройства</strong><small>Открыть приложение «Файлы» или папку</small></span><i class="fa-solid fa-chevron-right"></i></button></section>';
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('.iig-wardrobe-image-source-close').addEventListener('click', close);
    overlay.addEventListener('click', event => { if (event.target === overlay) close(); });
    overlay.querySelector('[data-source="gallery"]').addEventListener('click', () => { close(); onGallery(); });
    overlay.querySelector('[data-source="device"]').addEventListener('click', () => { close(); onDevice(); });
}
function bindWardrobeAdd(container, target) {
    container.querySelector('.iig-wardrobe-add-text')?.addEventListener('click', async () => {
        const result = await openTextWardrobeItemDialog('outfit');
        if (!result) return;
        const category = iigWardrobeFilter.category in WARDROBE_CATEGORIES ? iigWardrobeFilter.category : 'full';
        const tags = getSettings().wardrobeTagsVisible !== false && getWardrobeTagFilter(target) ? [getWardrobeTagFilter(target)] : [];
        const added = addWardrobeItem(result.name, null, target, category, result.cardVisual ? { cardVisual: result.cardVisual } : {});
        const selectedFolder = getWardrobeFolderFilter(target);
        if (selectedFolder !== 'all' && selectedFolder !== 'unfiled') { added.folderId = selectedFolder; added.folderIds = [selectedFolder]; }
        added.tags = [...tags];
        if (result.description) updateWardrobeItemDescription(added.id, result.description);
        setActiveWardrobe(added.id, target); saveSettings(); renderQuickWardrobeList();
        if (!isRpgWardrobeTarget(target)) renderWardrobeGrid(target);
        updateFloatingButtonBadge();
    });
    const button = container.querySelector('.iig-wardrobe-add');
    const galleryInput = container.querySelector('.iig-wardrobe-add-file');
    const deviceInput = container.querySelector('.iig-wardrobe-add-device-file');
    button?.addEventListener('click', () => openWardrobeImageSourceDialog(() => galleryInput?.click(), () => deviceInput?.click()));
    const handleFiles = async input => {
        const files = [...(input.files || [])]; if (!files.length) return;
        const category = iigWardrobeFilter.category in WARDROBE_CATEGORIES ? iigWardrobeFilter.category : 'full';
        const tags = getSettings().wardrobeTagsVisible !== false && getWardrobeTagFilter(target) ? [getWardrobeTagFilter(target)] : [];
        const added = [];
        try {
            for (const file of files) {
                try {
                    if (file.type && !file.type.startsWith('image/')) throw new Error('Это не изображение');
                    const resized = await resizeImageBase64(await readLibraryFileAsBase64(file), 512);
                    const item = addWardrobeItem(file.name.replace(/\\.[^.]+$/, '').trim() || 'Outfit', resized, target, category);
                    const selectedFolder = getWardrobeFolderFilter(target);
                    if (selectedFolder !== 'all' && selectedFolder !== 'unfiled') { item.folderId = selectedFolder; item.folderIds = [selectedFolder]; }
                    item.tags = [...tags]; added.push(item);
                } catch (error) { toastr.error('Не удалось добавить «' + file.name + '»: ' + error.message, 'Гардероб'); }
            }
            if (!added.length) return;
            renderQuickWardrobeList(); if (target === 'char' || target === 'user') renderWardrobeGrid(target); saveSettings();
            const tail = getSettings().wardrobeAutoDescribe ? ' — описываю…' : '';
            toastr.success(added.length > 1 ? 'Добавлено: ' + added.length + tail : 'Добавлено: ' + added[0].name + tail, 'Гардероб');
            autoDescribeWardrobeItems(added);
        } finally { input.value = ''; }
    };
    galleryInput?.addEventListener('change', () => handleFiles(galleryInput));
    deviceInput?.addEventListener('change', () => handleFiles(deviceInput));
}
function filterWardrobeItems(items, filter) {
    const category = filter?.category || 'all';
    const needle = String(filter?.search || '').trim().toLowerCase().replace(/^#/, '');
    const tag = String(filter?.tag || '').trim().toLowerCase();
    const hiddenTags = (Array.isArray(filter?.hiddenTags) ? filter.hiddenTags : []).map(value => String(value).trim().toLowerCase()).filter(Boolean);
    return items.filter(item => {
        if (filter?.favOnly && !item.favorite) return false;
        if (hiddenTags.length && getWardrobeTags(item).some(value => hiddenTags.includes(String(value).trim().toLowerCase()))) return false;
        if (category !== 'all' && (item.category || 'full') !== category) return false;
        if (tag && !getWardrobeTags(item).some(known => known.toLowerCase() === tag)) return false;
        if (!needle) return true;
        return String(item.name || '').toLowerCase().includes(needle)
            || String(item.description || '').toLowerCase().includes(needle)
            || getWardrobeTags(item).some(known => known.toLowerCase().includes(needle));
    });
}

const WARDROBE_SORTS = Object.freeze({ added: 'По добавлению', recent: 'Недавно надетые', name: 'По названию' });

/** Favourites first, then the chosen order. «added» keeps the wardrobe's own order (oldest first). */
function sortWardrobeItems(items, sort = 'added') {
    return items
        .map((item, index) => ({ item, index }))
        .sort((a, b) => {
            const fav = Number(Boolean(b.item.favorite)) - Number(Boolean(a.item.favorite));
            if (fav) return fav;
            if (sort === 'recent') {
                const worn = (Number(b.item.lastWornAt) || 0) - (Number(a.item.lastWornAt) || 0);
                if (worn) return worn;
            } else if (sort === 'name') {
                const byName = String(a.item.name || '').localeCompare(String(b.item.name || ''), 'ru', { numeric: true, sensitivity: 'base' });
                if (byName) return byName;
            }
            return a.index - b.index;
        })
        .map(entry => entry.item);
}

function getWardrobeCardSize(settings = getSettings()) {
    const size = Number(settings.wardrobeCardSize);
    return Number.isFinite(size) ? Math.min(184, Math.max(88, Math.round(size / 8) * 8)) : 112;
}

function wardrobeCardSizeControlHtml(settings = getSettings()) {
    const size = getWardrobeCardSize(settings);
    const view = settings.wardrobeViewMode === 'list' ? 'list' : 'grid';
    return `<div class="iig-wardrobe-display-tools">
        <label class="iig-wardrobe-size-control">
            <span class="iig-wardrobe-size-label"><i class="fa-solid fa-grip" aria-hidden="true"></i> Размер карточек</span>
            <input class="iig-wardrobe-card-size" type="range" min="88" max="184" step="8" value="${size}" aria-label="Размер карточек гардероба">
            <output class="iig-wardrobe-size-value">${size}px</output>
        </label>
        <div class="iig-wardrobe-view-switch" role="group" aria-label="Вид гардероба">
            <button type="button" class="${view === 'grid' ? 'is-active' : ''}" data-wardrobe-view="grid" aria-pressed="${view === 'grid'}" title="Сетка"><i class="fa-solid fa-grip" aria-hidden="true"></i><span>Сетка</span></button>
            <button type="button" class="${view === 'list' ? 'is-active' : ''}" data-wardrobe-view="list" aria-pressed="${view === 'list'}" title="Список"><i class="fa-solid fa-list" aria-hidden="true"></i><span>Список</span></button>
        </div>
    </div>`;
}

function applyWardrobeViewMode(container) {
    container.classList.toggle('iig-wardrobe-list-view', getSettings().wardrobeViewMode === 'list');
}

function bindWardrobeViewControl(container) {
    container.querySelectorAll('[data-wardrobe-view]').forEach(button => {
        button.addEventListener('click', () => {
            const settings = getSettings();
            settings.wardrobeViewMode = button.dataset.wardrobeView === 'list' ? 'list' : 'grid';
            saveSettings();
            renderQuickWardrobeList();
        });
    });
    applyWardrobeViewMode(container);
}

function applyWardrobeCardSize(container, size = getWardrobeCardSize()) {
    const safeSize = Math.min(184, Math.max(88, Number(size) || 112));
    container.querySelectorAll('.iig-wardrobe-grid').forEach(grid => {
        grid.style.setProperty('--iig-wardrobe-card-min', `${safeSize}px`);
    });
    const output = container.querySelector('.iig-wardrobe-size-value');
    if (output) output.textContent = `${safeSize}px`;
}

function bindWardrobeCardSizeControl(container) {
    const slider = container.querySelector('.iig-wardrobe-card-size');
    if (!slider) return;
    applyWardrobeCardSize(container, slider.value);
    slider.addEventListener('input', () => applyWardrobeCardSize(container, slider.value));
    slider.addEventListener('change', () => {
        const settings = getSettings();
        settings.wardrobeCardSize = Math.min(184, Math.max(88, Number(slider.value) || 112));
        saveSettings();
    });
}

function bindWardrobeToolbar(container, target) {
    const search = container.querySelector('.iig-wardrobe-search');
    search?.addEventListener('input', event => {
        iigWardrobeFilter.search = event.target.value;
        const caret = event.target.selectionStart;
        renderQuickWardrobeList();
        // Re-render replaces the input; restore focus and caret so typing is not interrupted.
        const fresh = document.querySelector('#iig-wardrobe-content .iig-wardrobe-search');
        if (fresh) {
            fresh.focus();
            try { fresh.setSelectionRange(caret, caret); } catch (_) { /* type=search may not support it */ }
        }
    });
    container.querySelectorAll('input[name="iig_wardrobe_cat"]').forEach(radio => {
        radio.addEventListener('change', () => {
            iigWardrobeFilter.category = radio.value;
            renderQuickWardrobeList();
        });
    });
    container.querySelectorAll('input[name="iig_wardrobe_sort"]').forEach(radio => {
        radio.addEventListener('change', () => {
            const settings = getSettings();
            settings.wardrobeSort = Object.hasOwn(WARDROBE_SORTS, radio.value) ? radio.value : 'added';
            saveSettings();
            renderQuickWardrobeList();
        });
    });
    container.querySelector('.iig-wardrobe-fav-only')?.addEventListener('change', event => {
        iigWardrobeFilter.favOnly = event.target.checked;
        renderQuickWardrobeList();
    });
    container.querySelector('.iig-wardrobe-auto')?.addEventListener('click', () => {
        const settings = getSettings();
        settings.wardrobeAutoDescribe = !settings.wardrobeAutoDescribe;
        saveSettings();
        renderQuickWardrobeList();
        toastr.info(settings.wardrobeAutoDescribe ? 'Авто: новые наряды описываются сразу после добавления' : 'Авто выключено', 'Гардероб');
    });
    container.querySelector('.iig-wardrobe-tags-toggle')?.addEventListener('click', () => {
        const settings = getSettings();
        settings.wardrobeTagsVisible = settings.wardrobeTagsVisible === false;
        saveSettings();
        renderQuickWardrobeList();
    });
    container.querySelector('.iig-wardrobe-hide-tags-mode')?.addEventListener('click', () => {
        iigWardrobeFilter.hideTagMode = !iigWardrobeFilter.hideTagMode;
        setWardrobeTagFilter(target, '');
        renderQuickWardrobeList();
    });
    container.querySelectorAll('.iig-wardrobe-hidden-tag-toggle').forEach(button => {
        button.addEventListener('click', () => {
            const tag = String(button.dataset.hideTag || '').trim();
            if (!tag) return;
            const settings = getSettings();
            const hidden = Array.isArray(settings.wardrobeHiddenTags) ? [...settings.wardrobeHiddenTags] : [];
            const index = hidden.findIndex(value => String(value).toLowerCase() === tag.toLowerCase());
            if (index >= 0) hidden.splice(index, 1); else hidden.push(tag);
            settings.wardrobeHiddenTags = hidden;
            saveSettings();
            renderQuickWardrobeList();
        });
    });
    container.querySelector('.iig-wardrobe-clear-hidden-tags')?.addEventListener('click', () => {
        const settings = getSettings();
        settings.wardrobeHiddenTags = [];
        saveSettings();
        renderQuickWardrobeList();
    });
    container.querySelectorAll('.iig-wardrobe-tag-filter').forEach(button => {
        button.addEventListener('click', () => {
            const tag = button.dataset.tag || '';
            setWardrobeTagFilter(target, getWardrobeTagFilter(target).toLowerCase() === tag.toLowerCase() ? '' : tag);
            renderQuickWardrobeList();
        });
    });
}

function bindWardrobeCards(container, target, activeItem) {
    const settings = getSettings();
    const toggleItem = itemId => {
        const wasActive = activeItem?.id === itemId;
        // setActiveWardrobe toggles: same id → null.
        setActiveWardrobe(itemId, target);
        updateFloatingButtonBadge();
        renderQuickWardrobeList();
        const item = settings.wardrobeItems.find(i => i.id === itemId);
        if (item) toastr[wasActive ? 'info' : 'success'](`${wasActive ? 'Снят' : 'Надет'}: ${item.name}`, 'Гардероб');
    };

    // Click on a card: put on / take off; while «Выбрать несколько» is on: tick / untick.
    const activate = itemId => {
        if (!iigWardrobeSelection.active) { toggleItem(itemId); return; }
        const ids = iigWardrobeSelection.ids;
        if (ids.has(itemId)) ids.delete(itemId); else ids.add(itemId);
        renderQuickWardrobeList();
    };

    container.querySelectorAll('.iig-wardrobe-card').forEach(card => {
        const itemId = card.dataset.id;
        card.querySelector('.iig-card-fav')?.addEventListener('click', event => {
            event.stopPropagation();
            const item = settings.wardrobeItems.find(i => i.id === itemId);
            if (!item) return;
            item.favorite = !item.favorite;
            saveSettings();
            renderQuickWardrobeList();
        });
        // Click anywhere on the card (picture included) = put on / take off.
        // The picture itself opens only through the dedicated magnifier button.
        card.querySelector('.iig-card-view')?.addEventListener('click', event => {
            event.stopPropagation();
            const item = settings.wardrobeItems.find(i => i.id === itemId);
            if (item) editSavedReferenceImage(item, renderQuickWardrobeList);
        });
        card.querySelector('.iig-card-delete')?.addEventListener('click', event => {
            event.stopPropagation();
            const item = settings.wardrobeItems.find(i => i.id === itemId);
            if (!item || !confirm(`Удалить «${item.name}» из гардероба?`)) return;
            removeWardrobeItem(itemId);
            updateFloatingButtonBadge();
            renderQuickWardrobeList();
            saveSettings();
            toastr.info(`Удалено: ${item.name}`, 'Гардероб');
        });
        card.querySelector('.iig-card-describe')?.addEventListener('click', async event => {
            event.stopPropagation();
            const item = settings.wardrobeItems.find(i => i.id === itemId);
            if (!hasItemImage(item)) return;
            const btn = event.currentTarget;
            btn.disabled = true;
            btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>';
            try {
                const desc = await generateWardrobeDescription(itemId);
                updateWardrobeItemDescription(itemId, desc);
                saveSettings();
                toastr.success(`Описание сгенерировано для ${item.name}`, 'Гардероб', { timeOut: 4000 });
                renderQuickWardrobeList();
            } catch (error) {
                iigLog('ERROR', `Failed to generate wardrobe description (modal): ${error.message}`);
                toastr.error(`Ошибка: ${error.message}`, 'Гардероб');
                btn.disabled = false;
                btn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>';
            }
        });
        card.addEventListener('click', () => activate(itemId));
        card.addEventListener('keydown', event => {
            if (event.target !== card) return;
            if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); activate(itemId); }
        });
    });

    container.querySelector('.iig-footer-clear')?.addEventListener('click', () => {
        if (activeItem) toggleItem(activeItem.id);
    });

    const descArea = container.querySelector(`#iig_wardrobe_desc_${CSS.escape(activeItem?.id || '')}`);
    if (descArea && activeItem) {
        descArea.addEventListener('blur', () => {
            updateWardrobeItemDescription(activeItem.id, descArea.value);
            saveSettings();
            toastr.info('Описание сохранено', 'Гардероб');
        });
    }

    const tagsInput = container.querySelector('.iig-wardrobe-tags-input');
    if (tagsInput && activeItem) {
        tagsInput.addEventListener('change', () => {
            const item = settings.wardrobeItems.find(i => i.id === activeItem.id);
            if (!item) return;
            item.tags = normalizeWardrobeTags(tagsInput.value);
            saveSettings();
            renderQuickWardrobeList();
        });
        tagsInput.addEventListener('keydown', event => {
            if (event.key === 'Enter') { event.preventDefault(); tagsInput.blur(); }
        });
    }
}

/** Wardrobe views that show outfits of this tab: the window and the settings grid. */
function refreshWardrobeViews(target) {
    renderQuickWardrobeList();
    if (target === 'char' || target === 'user') renderWardrobeGrid(target);
}

/** «⋯» in the outfit toolbar: select several, export, import. */
function bindWardrobeMoreMenu(content, target) {
    const menu = content.querySelector('.iig-wardrobe-more');
    content.querySelector('.iig-wardrobe-select-mode')?.addEventListener('click', () => {
        const selection = iigWardrobeSelection;
        selection.active = !selection.active;
        selection.target = target;
        selection.ids.clear();
        renderQuickWardrobeList();
    });
    content.querySelector('.iig-wardrobe-export')?.addEventListener('click', async event => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
            await exportWardrobeToFile();
        } catch (error) {
            iigLog('ERROR', `Wardrobe export failed: ${error.message}`);
            toastr.error(`Экспорт не удался: ${error.message}`, 'Гардероб');
        } finally {
            button.disabled = false;
            if (menu) menu.open = false;
        }
    });
    const importInput = content.querySelector('.iig-wardrobe-import-file');
    content.querySelector('.iig-wardrobe-import')?.addEventListener('click', () => importInput?.click());
    importInput?.addEventListener('change', async () => {
        const file = importInput.files?.[0];
        importInput.value = '';
        if (!file) return;
        try {
            const { added, skipped, invalid } = await importWardrobeFromFile(file);
            const extra = [skipped ? `уже были: ${skipped}` : '', invalid ? `пропущено битых: ${invalid}` : ''].filter(Boolean).join(', ');
            if (added) toastr.success(`Импортировано: ${added}${extra ? ` (${extra})` : ''}`, 'Гардероб');
            else toastr.info(`Ничего нового${extra ? `: ${extra}` : ''}`, 'Гардероб');
            updateWardrobeInjection();
            updateFloatingButtonBadge();
            refreshWardrobeViews(target);
            for (const other of ['char', 'user']) { renderWardrobeGrid(other); renderHairstyleGrid(other); }
        } catch (error) {
            iigLog('ERROR', `Wardrobe import failed: ${error.message}`);
            toastr.error(`Импорт не удался: ${error.message}`, 'Гардероб');
        }
    });
}

/** Actions for the ticked outfits (the bottom dock while «Выбрать несколько» is on). */
function bindWardrobeBulk(content, target, visibleItems) {
    const settings = getSettings();
    const selection = iigWardrobeSelection;
    const selectedItems = () => settings.wardrobeItems.filter(item => item.target === target && selection.ids.has(item.id));

    content.querySelector('.iig-bulk-done')?.addEventListener('click', () => {
        selection.active = false;
        selection.ids.clear();
        renderQuickWardrobeList();
    });
    content.querySelector('.iig-bulk-all')?.addEventListener('click', () => {
        const allSelected = visibleItems.length > 0 && visibleItems.every(item => selection.ids.has(item.id));
        for (const item of visibleItems) {
            if (allSelected) selection.ids.delete(item.id); else selection.ids.add(item.id);
        }
        renderQuickWardrobeList();
    });
    content.querySelector('.iig-bulk-category')?.addEventListener('change', event => {
        const category = event.target.value;
        if (!Object.hasOwn(WARDROBE_CATEGORIES, category)) return;
        const items = selectedItems();
        for (const item of items) item.category = category;
        saveSettings();
        toastr.success(`Категория «${WARDROBE_CATEGORIES[category]}»: ${items.length}`, 'Гардероб');
        refreshWardrobeViews(target);
    });
    content.querySelector('.iig-bulk-folder-move')?.addEventListener('click', () => {
        const folderId = content.querySelector('.iig-bulk-folder')?.value || 'unfiled';
        const items = selectedItems();
        for (const item of items) {
            if (folderId === 'unfiled') { delete item.folderId; delete item.folderIds; }
            else { item.folderId = folderId; item.folderIds = [folderId]; }
        }
        saveSettings();
        toastr.success('Перемещено в папку: ' + items.length, 'Гардероб');
        refreshWardrobeViews(target);
    });
    content.querySelector('.iig-bulk-describe')?.addEventListener('click', () => {
        const items = selectedItems();
        const withImage = items.filter(hasItemImage);
        if (!withImage.length) {
            toastr.warning('У выбранных нарядов нет картинок: описывать нечего', 'Гардероб');
            return;
        }
        if (withImage.length < items.length) toastr.info(`Без картинки, пропущено: ${items.length - withImage.length}`, 'Гардероб');
        describeWardrobeItems(withImage);
    });
    content.querySelector('.iig-bulk-delete')?.addEventListener('click', () => {
        const items = selectedItems();
        if (!items.length || !confirm(`Удалить из гардероба выбранные наряды (${items.length})? Картинки тоже удалятся.`)) return;
        for (const item of items) removeWardrobeItem(item.id);
        selection.ids.clear();
        updateFloatingButtonBadge();
        saveSettings();
        toastr.info(`Удалено: ${items.length}`, 'Гардероб');
        refreshWardrobeViews(target);
    });
}

// ---------- Wardrobe export / import ----------

const WARDROBE_EXPORT_FORMAT = 'haruspics-wardrobe';

/** Whole wardrobe (outfits + hairstyles of every tab) with the pictures inside, as one JSON object. */
async function buildWardrobeExport(settings = getSettings()) {
    await ensureWardrobeImagesLoaded(settings);
    const pack = item => {
        const copy = JSON.parse(JSON.stringify(item));
        delete copy.imageFile;
        copy.imageData = item.imageData || null;
        return copy;
    };
    const missing = getWardrobeImageItems(settings).filter(item => item.imageFile && !item.imageData).length;
    return {
        missing,
        data: {
            format: WARDROBE_EXPORT_FORMAT,
            version: 1,
            exportedAt: new Date().toISOString(),
            wardrobeItems: (settings.wardrobeItems || []).map(pack),
            wardrobeFolders: (settings.wardrobeFolders || []).map(folder => ({ ...folder })),
            hairstyleItems: (settings.hairstyleItems || []).map(pack),
            makeupItems: (settings.makeupItems || []).map(pack),
            accessoryItems: (settings.accessoryItems || []).map(pack),
        },
    };
}

async function exportWardrobeToFile() {
    const { data, missing } = await buildWardrobeExport();
    if (!data.wardrobeItems.length && !data.hairstyleItems.length && !data.makeupItems.length && !data.accessoryItems.length) {
        toastr.info('Гардероб пуст: экспортировать нечего', 'Гардероб');
        return;
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `haruspics-wardrobe-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toastr.success(`Экспортировано: нарядов ${data.wardrobeItems.length}, причёсок ${data.hairstyleItems.length}, макияжа ${data.makeupItems.length}, аксессуаров ${data.accessoryItems.length}${missing ? ` (без картинки: ${missing})` : ''}`, 'Гардероб');
}

const WARDROBE_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/** One item from an export file → a clean wardrobe item (known fields only), or null when it is unusable. */
function sanitizeImportedWardrobeItem(raw, kind) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const target = String(raw.target || 'char');
    const targetOk = kind === 'outfit' ? /^(char|user|rpg:[^\s<>"'`]{1,120})$/.test(target) : ['char', 'user'].includes(target);
    if (!targetOk) return null;
    const imageData = typeof raw.imageData === 'string' && raw.imageData.length > 16 && WARDROBE_BASE64_RE.test(raw.imageData) ? raw.imageData : null;
    const prefixMap = { outfit: 'ward_', hair: 'hair_', makeup: 'makeup_', accessory: 'acc_' };
    const defaultNameMap = { outfit: 'Outfit', hair: 'Hairstyle', makeup: 'Makeup', accessory: 'Accessory' };
    const prefix = prefixMap[kind] || 'ward_';
    const item = {
        id: typeof raw.id === 'string' && /^[\w-]{1,100}$/.test(raw.id) ? raw.id : `${prefix}${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
        name: String(raw.name || defaultNameMap[kind] || 'Item').slice(0, 200),
        imageData,
        description: String(raw.description || ''),
        target,
        createdAt: Number(raw.createdAt) || Date.now(),
    };
    if (raw.descriptions && typeof raw.descriptions === 'object') {
        item.descriptions = { banana: String(raw.descriptions.banana || ''), novelai: String(raw.descriptions.novelai || '') };
    }
    if (raw.cardVisual && typeof raw.cardVisual === 'object' && !Array.isArray(raw.cardVisual)) {
        item.cardVisual = {
            kind: sanitizeVisualSlug(raw.cardVisual.kind || kind) || kind,
            slug: sanitizeVisualSlug(raw.cardVisual.slug),
            emoji: String(raw.cardVisual.emoji || '').slice(0, 12),
            palette: Array.isArray(raw.cardVisual.palette)
                ? raw.cardVisual.palette.slice(0, 4).map((c, idx) => sanitizeHexColor(c, idx === 2 ? '#241a1e' : idx === 1 ? '#a8687a' : '#ffb6c1'))
                : [],
            subtitle: String(raw.cardVisual.subtitle || '').slice(0, 80),
        };
    }
    if (raw.isStarter === true) item.isStarter = true;
    if (kind === 'outfit') {
        item.category = Object.hasOwn(WARDROBE_CATEGORIES, String(raw.category)) ? String(raw.category) : 'full';
        item.tags = normalizeWardrobeTags(raw.tags);
        if (typeof raw.folderId === 'string' && /^[\w-]{1,120}$/.test(raw.folderId)) item.folderId = raw.folderId;
        if (Array.isArray(raw.folderIds)) item.folderIds = [...new Set(raw.folderIds.filter(id => typeof id === 'string' && /^[\w-]{1,120}$/.test(id)))];
        if (raw.favorite === true) item.favorite = true;
        if (Number(raw.lastWornAt) > 0) item.lastWornAt = Number(raw.lastWornAt);
        if (raw.refGen && typeof raw.refGen === 'object') {
            item.refGen = {
                sourceDescription: String(raw.refGen.sourceDescription || ''),
                refinedDescription: String(raw.refGen.refinedDescription || ''),
                finalPrompt: String(raw.refGen.finalPrompt || ''),
                flags: normalizeRefGenFlags(raw.refGen.flags),
                createdAt: Number(raw.refGen.createdAt) || Date.now(),
            };
        }
    }
    const hasText = item.description || item.descriptions?.banana || item.descriptions?.novelai;
    return imageData || hasText ? item : null;
}

/**
 * Adds the outfits / hairstyles / makeup / accessories of an export file. Items whose id is already in the wardrobe are skipped, so
 * importing the same backup twice changes nothing. Pictures land in settings first (safe), then move into files.
 */
async function importWardrobeFromFile(file) {
    let data;
    try { data = JSON.parse(await file.text()); } catch (_) { throw new Error('это не JSON-файл'); }
    if (data?.format !== WARDROBE_EXPORT_FORMAT || !Array.isArray(data.wardrobeItems)) throw new Error('это не файл экспорта гардероба');
    const settings = getSettings();
    if (!Array.isArray(settings.wardrobeItems)) settings.wardrobeItems = [];
    if (!Array.isArray(settings.hairstyleItems)) settings.hairstyleItems = [];
    if (!Array.isArray(settings.makeupItems)) settings.makeupItems = [];
    if (!Array.isArray(settings.accessoryItems)) settings.accessoryItems = [];
    if (!Array.isArray(settings.wardrobeFolders)) settings.wardrobeFolders = [];
    const known = new Set(getWardrobeImageItems(settings).map(item => item.id));
    const knownFolderIds = new Set((settings.wardrobeFolders || []).map(folder => folder.id));
    for (const folder of (Array.isArray(data.wardrobeFolders) ? data.wardrobeFolders : [])) {
        if (!folder || typeof folder.id !== 'string' || typeof folder.name !== 'string' || !/^(char|user|rpg:[^\s<>\"'`]{1,120})$/.test(folder.target) || knownFolderIds.has(folder.id)) continue;
        settings.wardrobeFolders.push({ id: folder.id, name: folder.name.slice(0, 60), target: folder.target, createdAt: Number(folder.createdAt) || Date.now() });
        knownFolderIds.add(folder.id);
    }
    let added = 0;
    let skipped = 0;
    let invalid = 0;
    const lists = [
        [data.wardrobeItems, 'outfit', settings.wardrobeItems],
        [Array.isArray(data.hairstyleItems) ? data.hairstyleItems : [], 'hair', settings.hairstyleItems],
        [Array.isArray(data.makeupItems) ? data.makeupItems : [], 'makeup', settings.makeupItems],
        [Array.isArray(data.accessoryItems) ? data.accessoryItems : [], 'accessory', settings.accessoryItems],
    ];
    for (const [list, kind, targetArr] of lists) {
        for (const raw of list) {
            const item = sanitizeImportedWardrobeItem(raw, kind);
            if (!item) { invalid++; continue; }
            if (known.has(item.id)) { skipped++; continue; }
            known.add(item.id);
            targetArr.push(item);
            added++;
        }
    }
    if (added) {
        saveSettings();
        migrateWardrobeImagesToFiles();
    }
    return { added, skipped, invalid };
}

function renderReferenceGenerator(content) {
    const settings = getSettings();
    const s = iigRefGenState;
    s.flags = normalizeRefGenFlags(s.flags);
    const src = data => `data:${detectMimeType(data)};base64,${data}`;
    const slot = (key, label) => `
        <div class="iig-refgen-slot">
            <div class="iig-refgen-slot-label">${label}</div>
            ${s[key] ? `<img src="${src(s[key])}" alt="${label}">` : '<div class="iig-refgen-slot-empty"><i class="fa-solid fa-image" aria-hidden="true"></i></div>'}
            <div class="iig-refgen-slot-actions">
                <button type="button" class="menu_button iig-refgen-upload" data-slot="${key}">Загрузить</button>
                ${s[key] ? `<button type="button" class="menu_button iig-refgen-clear" data-slot="${key}" aria-label="Убрать">✕</button>` : ''}
            </div>
        </div>`;
    const flag = (key, label) => `<label class="checkbox_label"><input type="checkbox" class="iig-refgen-flag" data-flag="${key}" ${s.flags[key] ? 'checked' : ''}> <span>${label}</span></label>`;
    const outfits = (settings.wardrobeItems || []).filter(hasItemImage);
    const disabled = s.busy ? 'disabled' : '';
    const selectedStyleNames = [
        String(settings.defaultStyle || '').trim() ? 'Общий стиль' : '',
        ...(settings.activeStyleIds || [])
            .map(id => (settings.styleGalleryItems || []).find(item => item?.id === id))
            .filter(item => item?.prompt?.trim())
            .map(item => item.name || 'Стиль'),
    ].filter(Boolean);
    const settingsStyleLabel = selectedStyleNames.join(' · ') || 'не выбран';

    content.innerHTML = `
        <div class="iig-refgen">
            <details class="iig-refgen-help">
                <summary title="Как пользоваться генератором"><i class="fa-solid fa-circle-question" aria-hidden="true"></i> Как это работает?</summary>
                <ol>
                    <li><b>API</b>: основной API картинок или свой (раздел «API для генератора референсов» в настройках).</li>
                    <li><b>Персонаж / Одежда</b>: загрузите фото лица и одежды или выберите одежду из гардероба.</li>
                    <li><b>Описание</b>: тип тела и внешность. «AI-уточнение» перепишет его через модель промптов, результат можно править.</li>
                    <li><b>Флажки</b>: что не переносить с картинок (тату, волосы, аксессуары).</li>
                    <li><b>Собрать промпт</b>, при необходимости поправьте текст, затем <b>Сгенерировать</b>.</li>
                    <li>Выберите, чей это гардероб (персонаж, юзер или RPG-персонаж), и <b>сохраните</b>. Описание и промпт сохранятся вместе с картинкой.</li>
                </ol>
            </details>
            <div class="iig-refgen-style-option">
                <label class="checkbox_label iig-refgen-style-toggle" for="iig_refgen_use_settings_style">
                    <input type="checkbox" id="iig_refgen_use_settings_style" ${settings.refGenUseSettingsStyle ? 'checked' : ''} ${disabled}>
                    <span>
                        <strong>Генерировать в стиле, выбранном в настройках</strong>
                        <small>Добавляет общий стиль и активные стили из «Галереи стилей» к промпту генератора.</small>
                    </span>
                </label>
                <div class="iig-refgen-style-current"><i class="fa-solid fa-palette" aria-hidden="true"></i> Сейчас выбрано: ${escapeHtml(settingsStyleLabel)}</div>
            </div>
            <div class="flex-row">
                <label for="iig_refgen_source">API</label>
                <select id="iig_refgen_source" class="flex1">
                    <option value="main" ${settings.refGenSource !== 'custom' ? 'selected' : ''}>Основной API картинок</option>
                    <option value="custom" ${settings.refGenSource === 'custom' ? 'selected' : ''}>Свой API (настройки расширения)</option>
                </select>
            </div>
            <div class="flex-row">
                <label for="iig_refgen_name">Имя</label>
                <input id="iig_refgen_name" class="text_pole flex1" value="${escapeHtml(s.name)}" placeholder="Имя персонажа">
            </div>
            <div class="iig-refgen-slots">${slot('characterImage', 'Персонаж')}${slot('outfitImage', 'Одежда')}</div>
            ${outfits.length ? `<select id="iig_refgen_pick_outfit" class="text_pole" aria-label="Взять одежду из гардероба">
                <option value="">— одежда из гардероба —</option>
                ${outfits.map(i => `<option value="${escapeHtml(i.id)}">${escapeHtml(i.name)}</option>`).join('')}
            </select>` : ''}
            <input type="file" id="iig_refgen_file" accept="image/*" hidden>
            <label for="iig_refgen_desc">Описание (тело, внешность)</label>
            <textarea id="iig_refgen_desc" class="text_pole" rows="3" placeholder="Например: высокая, атлетичная, широкие плечи...">${escapeHtml(s.description)}</textarea>
            <button type="button" class="menu_button iig-refgen-refine" ${disabled}><i class="fa-solid fa-robot"></i> AI-уточнение</button>
            <label for="iig_refgen_refined">Уточнённое описание</label>
            <textarea id="iig_refgen_refined" class="text_pole" rows="3" placeholder="Появится после AI-уточнения, можно править">${escapeHtml(s.refinedDescription)}</textarea>
            <div class="iig-refgen-flags">
                ${flag('ignoreTattoos', 'Игнорировать тату и пирсинг')}
                ${flag('bodyFromDescription', 'Тип тела из описания')}
                ${flag('noHairTransfer', 'Не переносить волосы')}
                ${flag('noAccessoriesTransfer', 'Не переносить аксессуары')}
            </div>
            <button type="button" class="menu_button iig-refgen-build" ${disabled}><i class="fa-solid fa-hammer"></i> Собрать промпт</button>
            <label for="iig_refgen_prompt">Итоговый промпт</label>
            <textarea id="iig_refgen_prompt" class="text_pole" rows="5">${escapeHtml(s.finalPrompt)}</textarea>
            <button type="button" class="menu_button iig-refgen-generate" ${disabled}><i class="fa-solid fa-image"></i> Сгенерировать</button>
            <div class="iig-refgen-status" role="status" aria-live="polite">${escapeHtml(s.status)}</div>
            ${s.resultImage ? `
            <img class="iig-refgen-result" src="${src(s.resultImage)}" alt="Сгенерированный референс">
            <div class="flex-row">
                <input id="iig_refgen_item_name" class="text_pole flex1" value="${escapeHtml(s.itemName)}" placeholder="Название в гардеробе" aria-label="Название в гардеробе">
                <select id="iig_refgen_target" aria-label="Чей гардероб">
                    <option value="char" ${s.target === 'char' ? 'selected' : ''}>Персонаж</option>
                    <option value="user" ${s.target === 'user' ? 'selected' : ''}>Юзер</option>
                    ${getCurrentRpgWardrobeTargets(settings).map(rpg => `<option value="${escapeHtml(rpg.target)}" ${s.target === rpg.target ? 'selected' : ''}>RPG: ${escapeHtml(rpg.name)}</option>`).join('')}
                </select>
            </div>
            <button type="button" class="menu_button iig-refgen-save" ${disabled}><i class="fa-solid fa-floppy-disk"></i> Сохранить в гардероб</button>` : ''}
        </div>`;
    bindReferenceGenerator(content);
}

function getRefGenPromptState(s = iigRefGenState) {
    const settings = getSettings();
    const useSettingsStyle = settings.refGenUseSettingsStyle === true;
    return {
        ...s,
        hasCharacterRef: Boolean(s.characterImage),
        hasOutfitRef: Boolean(s.outfitImage),
        useSettingsStyle,
        settingsStylePrompt: useSettingsStyle ? String(buildEffectiveStyle('') || '').trim() : '',
    };
}

function bindReferenceGenerator(content) {
    const settings = getSettings();
    const s = iigRefGenState;
    const $ = selector => content.querySelector(selector);
    // Re-render only if the generator tab is still on screen (the modal may be closed mid-request).
    const rerender = () => {
        if (iigCurrentWardrobeTab === 'gen' && document.getElementById('iig-wardrobe-content')) renderQuickWardrobeList();
    };
    const runBusy = async (status, task) => {
        if (s.busy) return;
        s.busy = true;
        s.status = status;
        rerender();
        try {
            await task(text => { s.status = text; const el = document.querySelector('.iig-refgen-status'); if (el) el.textContent = text; });
            s.status = '';
        } catch (error) {
            s.status = `Ошибка: ${error.message}`;
            toastr.error(error.message, 'Генератор референсов');
        } finally {
            s.busy = false;
            rerender();
        }
    };

    if (!s.name) {
        const context = SillyTavern.getContext();
        const name = context.characters?.[context.characterId]?.name || '';
        if (name) { s.name = name; const input = $('#iig_refgen_name'); if (input) input.value = name; }
    }

    $('#iig_refgen_source')?.addEventListener('change', event => {
        settings.refGenSource = event.target.value === 'custom' ? 'custom' : 'main';
        saveSettings();
    });
    $('#iig_refgen_use_settings_style')?.addEventListener('change', event => {
        settings.refGenUseSettingsStyle = Boolean(event.target.checked);
        saveSettings();
    });

    // Text fields update state only; no re-render, so typing is not interrupted.
    const bindText = (selector, key) => $(selector)?.addEventListener('input', event => { s[key] = event.target.value; });
    bindText('#iig_refgen_name', 'name');
    bindText('#iig_refgen_desc', 'description');
    bindText('#iig_refgen_refined', 'refinedDescription');
    bindText('#iig_refgen_prompt', 'finalPrompt');
    bindText('#iig_refgen_item_name', 'itemName');
    $('#iig_refgen_target')?.addEventListener('change', event => { s.target = event.target.value; });

    content.querySelectorAll('.iig-refgen-flag').forEach(box => {
        box.addEventListener('change', () => { s.flags = { ...normalizeRefGenFlags(s.flags), [box.dataset.flag]: box.checked }; });
    });

    const fileInput = $('#iig_refgen_file');
    let pendingSlot = null;
    content.querySelectorAll('.iig-refgen-upload').forEach(button => {
        button.addEventListener('click', () => { pendingSlot = button.dataset.slot; fileInput?.click(); });
    });
    fileInput?.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        if (!file || !pendingSlot) return;
        try {
            s[pendingSlot] = await resizeImageBase64(await readLibraryFileAsBase64(file), 1024);
            rerender();
        } catch (error) {
            toastr.error(`Не удалось загрузить картинку: ${error.message}`);
        } finally {
            fileInput.value = '';
        }
    });
    content.querySelectorAll('.iig-refgen-clear').forEach(button => {
        button.addEventListener('click', () => { s[button.dataset.slot] = null; rerender(); });
    });
    $('#iig_refgen_pick_outfit')?.addEventListener('change', async event => {
        const item = (settings.wardrobeItems || []).find(i => i.id === event.target.value);
        if (!await ensureItemImageLoaded(item)) return;
        s.outfitImage = item.imageData;
        rerender();
    });

    $('.iig-refgen-refine')?.addEventListener('click', () => runBusy('AI-уточнение...', async () => {
        s.refinedDescription = await refineReferenceDescription(s.description);
    }));
    $('.iig-refgen-build')?.addEventListener('click', () => {
        s.finalPrompt = buildReferenceGenPrompt(getRefGenPromptState());
        rerender();
    });
    $('.iig-refgen-generate')?.addEventListener('click', () => runBusy('Генерация...', async onStatus => {
        if (!String(s.finalPrompt || '').trim()) s.finalPrompt = buildReferenceGenPrompt(getRefGenPromptState());
        const generationState = getRefGenPromptState();
        s.generatedPrompt = buildRefGenEffectivePrompt(generationState);
        s.resultImage = await generateReferenceImage({ ...generationState, generatedPrompt: s.generatedPrompt }, onStatus);
        if (!s.itemName) s.itemName = `Референс ${s.name || ''}`.trim();
    }));
    $('.iig-refgen-save')?.addEventListener('click', () => runBusy('Сохранение...', async () => {
        const resized = await resizeImageBase64(s.resultImage, 512);
        const item = saveGeneratedReference(s, resized);
        updateWardrobeInjection();
        toastr.success(`Сохранено в гардероб: ${item.name}`, 'Генератор референсов');
    }));
}

// ============================================================
// INIT
// Must stay at the very end of the file: it runs immediately and
// touches module-level `let` state declared above (TDZ otherwise).
// ============================================================

/**
 * Sites behind a CDN (Cloudflare: "cache-control: public, max-age=14400") keep serving the browser an old
 * style.css for hours after the extension is updated, while index.js is already new — then new elements show
 * without their styles (e.g. a full-size avatar in the profiles). Load style.css again with its version in the
 * address and drop the stale copy.
 */
async function refreshExtensionStylesheet() {
    try {
        const href = new URL('./style.css', import.meta.url).href;
        // Revalidates the plain address with the server (cheap 304 when nothing changed).
        const response = await fetch(href, { cache: 'no-cache' });
        if (!response.ok) return;
        const stamp = response.headers.get('etag') || response.headers.get('last-modified') || String((await response.text()).length);
        const fresh = `${href}?v=${encodeURIComponent(stamp.replace(/\W+/g, ''))}`;
        const stale = [...document.querySelectorAll('link[rel="stylesheet"]')].filter(link => link.href.split('?')[0] === href);
        if (stale.some(link => link.href === fresh)) return;
        const link = document.createElement('link');
        link.rel = 'stylesheet';
        link.href = fresh;
        link.dataset.iigStyle = 'fresh';
        link.addEventListener('load', () => stale.forEach(old => old.remove()), { once: true });
        document.head.appendChild(link);
    } catch (error) {
        iigLog('WARN', `Cannot refresh style.css: ${error.message}`);
    }
}

// ============================================================
// IMAGE STUDIO WIRING
// ============================================================

function createStudioBarButton() {
    if (iigStudioBtn && iigStudioBtn.isConnected) {
        updateStudioBarButtonVisibility();
        return;
    }
    const existing = document.getElementById('iig-studio-btn');
    if (existing) existing.remove();

    const leftSendForm = document.getElementById('leftSendForm');
    const btn = document.createElement('div');
    btn.id = 'iig-studio-btn';
    btn.title = 'Студия картинок (haruspics)';
    btn.setAttribute('role', 'button');
    btn.setAttribute('tabindex', '0');
    btn.setAttribute('aria-label', 'Студия картинок (haruspics)');
    btn.addEventListener('click', () => studioController?.toggle());
    btn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            studioController?.toggle();
        }
    });

    if (leftSendForm) {
        btn.className = 'fa-solid fa-palette interactable';
        const wardrobeBtn = document.getElementById('iig-wardrobe-btn');
        if (wardrobeBtn && wardrobeBtn.parentNode === leftSendForm) {
            leftSendForm.insertBefore(btn, wardrobeBtn.nextSibling);
        } else {
            leftSendForm.appendChild(btn);
        }
        iigLog('INFO', 'Studio button added to input bar');
    } else {
        btn.className = 'iig-studio-float-btn';
        btn.innerHTML = '<i class="fa-solid fa-palette"></i>';
        document.body.appendChild(btn);
        iigLog('WARN', '#leftSendForm not found, using floating studio button');
    }

    iigStudioBtn = btn;
    updateStudioBarButtonVisibility();
}

function updateStudioBarButtonVisibility() {
    const btn = iigStudioBtn || document.getElementById('iig-studio-btn');
    if (!btn) return;
    const settings = getSettings();
    const visible = settings.studioButtonVisible !== false;
    btn.classList.toggle('hidden', !visible);
    btn.style.display = visible ? '' : 'none';
}

function openExtensionApiSettingsPanel() {
    try {
        openFusionWindow('main', 'api');
    } catch (error) {
        iigLog('WARN', `Cannot open settings panel: ${error?.message || error}`);
    }
}

function getStudioProviderAspectRatios(settings = getSettings()) {
    const apiType = String(settings?.apiType || '');
    if (apiType === 'naistera') return [...NAISTERA_ASPECT_RATIOS];
    if (apiType === 'novelai' || apiType === 'novelai-direct') return [...NOVELAI_ASPECT_RATIOS];
    if (apiType === 'openai' && (isGptImageModel(settings.model) || isDallEModel(settings.model))) {
        return ['1:1', '3:2', '2:3', '16:9', '9:16', '4:3', '3:4'];
    }
    return [...VALID_ASPECT_RATIOS];
}

function getActiveStudioChatKey() {
    const ctx = SillyTavern.getContext();
    if (!ctx) return '';
    if (ctx.chatId) return String(ctx.chatId);
    if (ctx.groupId) return `group:${ctx.groupId}`;
    const ch = ctx.characterId !== undefined ? ctx.characters?.[ctx.characterId] : null;
    if (ch?.avatar) return `char:${ch.avatar}`;
    if (ch?.name) return `char:${ch.name}`;
    return '';
}

function buildStudioSubjects() {
    const ctx = SillyTavern.getContext();
    const settings = getSettings();
    const characters = [];
    const isGroup = Boolean(ctx.groupId);
    let chatTitle = isGroup ? 'группа' : '';

    if (isGroup && Array.isArray(ctx.groups)) {
        const grp = ctx.groups.find(g => g.id === ctx.groupId);
        if (grp?.name) chatTitle = `группа · ${grp.name}`;
        const members = Array.isArray(grp?.members) ? grp.members : [];
        for (const memberAvatar of members) {
            const charObj = (ctx.characters || []).find(c => c.avatar === memberAvatar);
            if (charObj) {
                characters.push({
                    id: `group:${charObj.avatar}`,
                    key: charObj.avatar,
                    name: charObj.name || 'Участник',
                    kind: 'group',
                });
            }
        }
    } else if (ctx.characterId !== undefined && ctx.characters?.[ctx.characterId]) {
        const ch = ctx.characters[ctx.characterId];
        chatTitle = ch.name || 'Персонаж';
        characters.push({
            id: 'char',
            key: ch.avatar || ch.name || 'char',
            name: ch.name || 'Персонаж',
            kind: 'char',
        });

        // RPG characters on current bot profile
        migrateOldCharacterLibrary(settings);
        const charProfile = getCharacterProfile('char', getCurrentCharacterLibraryKey(), settings, false);
        if (charProfile?.rpgMode && Array.isArray(charProfile.rpgCharacters)) {
            for (const rc of charProfile.rpgCharacters) {
                if (!rc?.name) continue;
                characters.push({
                    id: `rpg:${rc.id}`,
                    key: rc.id,
                    name: rc.name,
                    kind: 'rpg',
                });
            }
        }
    }

    const personaName = getExtensionPersona(settings)?.name || ctx.name1 || 'Юзер';
    characters.push({ id: 'user', key: 'user', name: personaName, kind: 'user' });

    for (const npc of (settings.npcReferences || [])) {
        if (!npc || npc.enabled === false || !npc.name) continue;
        const npcKey = npc.id || npc.name;
        characters.push({
            id: `npc:${npcKey}`,
            key: npcKey,
            name: npc.name,
            kind: 'npc',
        });
    }

    return {
        chatKey: getActiveStudioChatKey(),
        chatTitle,
        isGroup,
        characters,
        locations: [],
    };
}

async function collectStudioSubjectRefs(selectedIds = [], { supportsImageRefs = true } = {}) {
    const settings = getSettings();
    const ctx = SillyTavern.getContext();
    await ensureWardrobeImagesLoaded(settings);

    const selected = new Set(Array.isArray(selectedIds) ? selectedIds : []);
    const apiDescFormat = imageApiDescFormat(settings);
    const wardrobeMode = settings.wardrobeSendMode || 'both';
    const hairMode = settings.hairstyleSendMode || 'both';
    const makeupMode = settings.makeupSendMode || 'both';
    const accMode = settings.accessorySendMode || 'both';

    let charFace = null;
    let userFace = null;
    const outfitRefs = [];
    const npcRefs = [];
    const outfitDescriptions = [];
    const textOnlyClothing = [];
    const textDirectives = [];
    const personTags = [];
    const people = [];
    const warnings = [];

    const collectTargetCosmetics = (target, name, libResult) => {
        const mergedFlags = { hair: false, makeup: false };
        const baseApp = String(libResult?.appearance || '').trim();
        const hairItem = typeof getActiveHairstyleItem === 'function' ? getActiveHairstyleItem(target) : null;
        const makeupItem = typeof getActiveMakeupItem === 'function' ? getActiveMakeupItem(target, settings) : null;
        const hairDesc = hairItem && hairMode !== 'none' ? getItemDescription(hairItem, apiDescFormat) : '';
        const makeupDesc = makeupItem && makeupMode !== 'none' ? getItemDescription(makeupItem, apiDescFormat) : '';

        if (baseApp && (hairDesc || makeupDesc) && typeof applyAppearanceOverrides === 'function') {
            const merged = applyAppearanceOverrides(baseApp, { hairstyle: hairDesc, makeup: makeupDesc, format: apiDescFormat });
            if (hairDesc) mergedFlags.hair = true;
            if (makeupDesc) mergedFlags.makeup = true;
            for (const dir of (libResult?.descriptions || [])) {
                textDirectives.push(dir.replace(baseApp, merged));
            }
        } else {
            textDirectives.push(...(libResult?.descriptions || []));
        }

        const outfit = getActiveWardrobeItem(target);
        if (outfit && wardrobeMode !== 'none') {
            const desc = getItemDescription(outfit, apiDescFormat);
            if (desc) outfitDescriptions.push(`${name}: ${desc}`);
            if (supportsImageRefs && outfit.imageData && wardrobeMode === 'both') {
                outfitRefs.push({
                    data: outfit.imageData,
                    mimeType: detectMimeType(outfit.imageData),
                    name,
                    outfitName: outfit.name,
                    description: desc,
                    type: 'clothing',
                });
            } else if (desc) {
                textOnlyClothing.push({ charName: name, outfitName: outfit.name, description: desc });
            }
        }

        if (hairItem && hairMode !== 'none') {
            if (hairDesc) {
                outfitDescriptions.push(`${name} (причёска): ${hairDesc}`);
                personTags.push({ charName: name, description: hairDesc, kind: 'hairstyle' });
                if (!mergedFlags.hair) textDirectives.push(`[HAIRSTYLE INSTRUCTION for "${name}"]: ${hairDesc}`);
            }
            if (supportsImageRefs && hairItem.imageData && hairMode === 'both') {
                outfitRefs.push({
                    data: hairItem.imageData,
                    mimeType: detectMimeType(hairItem.imageData),
                    name,
                    outfitName: hairItem.name,
                    description: `Hairstyle for ${name}: ${hairDesc || hairItem.name}`,
                    type: 'hairstyle',
                });
            }
        }

        if (makeupItem && makeupMode !== 'none') {
            if (makeupDesc) {
                outfitDescriptions.push(`${name} (макияж): ${makeupDesc}`);
                personTags.push({ charName: name, description: makeupDesc, kind: 'makeup' });
                if (!mergedFlags.makeup) textDirectives.push(`[MAKEUP INSTRUCTION for "${name}"]: ${makeupDesc}`);
            }
            if (supportsImageRefs && makeupItem.imageData && makeupMode === 'both') {
                outfitRefs.push({
                    data: makeupItem.imageData,
                    mimeType: detectMimeType(makeupItem.imageData),
                    name,
                    outfitName: makeupItem.name,
                    description: `Makeup for ${name}: ${makeupDesc || makeupItem.name}`,
                    type: 'makeup',
                });
            }
        }

        const accessories = typeof getActiveAccessoryItems === 'function' ? getActiveAccessoryItems(target, settings) : [];
        if (accessories.length > 0 && accMode !== 'none') {
            for (const acc of accessories) {
                const accDesc = getItemDescription(acc, apiDescFormat);
                if (accDesc) {
                    outfitDescriptions.push(`${name} (аксессуар): ${accDesc}`);
                    personTags.push({ charName: name, description: accDesc, kind: 'accessory' });
                    textDirectives.push(`[ACCESSORY INSTRUCTION for "${name}"]: ${accDesc}`);
                }
                if (supportsImageRefs && acc.imageData && accMode === 'both') {
                    outfitRefs.push({
                        data: acc.imageData,
                        mimeType: detectMimeType(acc.imageData),
                        name,
                        outfitName: acc.name,
                        description: accDesc || acc.name,
                        type: 'accessory',
                    });
                }
            }
        }
    };

    // 1. Main solo character
    if (selected.has('char') && ctx.characterId !== undefined && ctx.characters?.[ctx.characterId]) {
        const charName = ctx.characters[ctx.characterId].name || 'Character';
        const charLib = await collectCharacterProfileReferences('char', settings);
        collectTargetCosmetics('char', charName, charLib);
        people.push({ name: charName, names: [charName, ...(charLib.names || [])], appearance: charLib.appearance || '' });
        if (supportsImageRefs) {
            if (charLib.refs.length > 0) {
                charFace = charLib.refs[0];
            } else {
                const avatar = await getCharacterAvatarBase64();
                if (avatar) {
                    const resized = await resizeImageBase64(avatar, 768);
                    charFace = { data: resized, mimeType: detectMimeType(resized), name: charName, type: 'face' };
                }
            }
        }
    }

    // 2. Group chat members
    for (const id of selected) {
        if (!String(id).startsWith('group:')) continue;
        const avatarFile = String(id).slice(6);
        const charObj = (ctx.characters || []).find(c => c.avatar === avatarFile);
        if (!charObj) continue;
        const memberName = charObj.name || 'Character';
        const profile = getCharacterProfile('char', getCharacterLibraryKey(charObj), settings, false);
        const app = String(profile?.appearance || '').trim();
        if (app) textDirectives.push(`[CHARACTER "${memberName}" APPEARANCE]: ${app}`);
        people.push({ name: memberName, names: [memberName, ...splitNameList(profile?.aliases || '')], appearance: app });
        if (supportsImageRefs) {
            let faceRef = null;
            if (profile?.avatarSource === 'custom' && profile.customAvatarData) {
                faceRef = { data: profile.customAvatarData, mimeType: detectMimeType(profile.customAvatarData), name: memberName, description: app, type: 'face' };
            } else if (charObj.avatar) {
                try {
                    const raw = await imageUrlToBase64(`/characters/${encodeURIComponent(charObj.avatar)}`);
                    if (raw) {
                        const resized = await resizeImageBase64(raw, 768);
                        faceRef = { data: resized, mimeType: detectMimeType(resized), name: memberName, type: 'face' };
                    }
                } catch (_) { /* ignore missing group avatar */ }
            }
            if (faceRef) {
                if (!charFace) charFace = faceRef;
                else npcRefs.push(faceRef);
            }
        }
    }

    // 3. User persona
    if (selected.has('user')) {
        const userName = getExtensionPersona(settings)?.name || ctx.name1 || 'User';
        const userLib = await collectCharacterProfileReferences('user', settings);
        collectTargetCosmetics('user', userName, userLib);
        people.push({ name: userName, names: [userName, ...(userLib.names || [])], appearance: userLib.appearance || '' });
        if (supportsImageRefs) {
            if (userLib.refs.length > 0) {
                userFace = userLib.refs[0];
            } else {
                const avatar = await getUserAvatarBase64();
                if (avatar) {
                    const resized = await resizeImageBase64(avatar, 768);
                    userFace = { data: resized, mimeType: detectMimeType(resized), name: userName, type: 'face' };
                }
            }
        }
    }

    // 4. RPG characters
    const selectedRpgIds = Array.from(selected).filter(id => String(id).startsWith('rpg:')).map(id => String(id).slice(4));
    if (selectedRpgIds.length > 0) {
        migrateOldCharacterLibrary(settings);
        const charProfile = getCharacterProfile('char', getCurrentCharacterLibraryKey(), settings, false);
        for (const rc of (charProfile?.rpgCharacters || [])) {
            if (!selectedRpgIds.includes(rc.id)) continue;
            if (rc.appearance) textDirectives.push(`[RPG CHARACTER "${rc.name}" APPEARANCE]: ${rc.appearance}`);
            people.push({ name: rc.name, names: [rc.name], appearance: rc.appearance || '' });
            if (supportsImageRefs && rc.avatarData) {
                const faceRef = { data: rc.avatarData, mimeType: detectMimeType(rc.avatarData), name: rc.name, description: rc.appearance || '', type: 'face' };
                if (!charFace) charFace = faceRef;
                else npcRefs.push(faceRef);
            }
            const outfitId = settings.activeWardrobeRpg?.[rc.id];
            const outfit = outfitId ? (settings.wardrobeItems || []).find(i => i.id === outfitId) : null;
            if (outfit && wardrobeMode !== 'none') {
                const desc = getItemDescription(outfit, apiDescFormat);
                if (desc) outfitDescriptions.push(`${rc.name}: ${desc}`);
                if (supportsImageRefs && outfit.imageData && wardrobeMode === 'both') {
                    outfitRefs.push({ data: outfit.imageData, mimeType: detectMimeType(outfit.imageData), name: rc.name, outfitName: outfit.name, description: desc, type: 'clothing' });
                } else if (desc) {
                    textOnlyClothing.push({ charName: rc.name, outfitName: outfit.name, description: desc });
                }
            }
        }
    }

    // 5. Enabled NPCs
    const selectedNpcKeys = new Set(Array.from(selected).filter(id => String(id).startsWith('npc:')).map(id => String(id).slice(4)));
    if (selectedNpcKeys.size > 0) {
        for (const npc of (settings.npcReferences || [])) {
            ensureNpcDefaults(npc);
            if (!npc.enabled || !npc.name) continue;
            const npcKey = npc.id || npc.name;
            if (!selectedNpcKeys.has(npcKey)) continue;
            const npcAppearance = (npc.appearances && typeof pickDescription === 'function')
                ? pickDescription(descriptionPair(npc.appearances, npc.appearance), apiDescFormat)
                : (npc.appearance || '');
            if (npcAppearance) textDirectives.push(`[CHARACTER APPEARANCE for "${npc.name}"]: ${npcAppearance}`);
            people.push({ name: npc.name, names: [npc.name, ...getNpcAliases(npc)], appearance: npcAppearance });
            if (supportsImageRefs && npc.imageData) {
                npcRefs.push({ data: npc.imageData, mimeType: detectMimeType(npc.imageData), name: npc.name, type: 'face' });
            }
            const activeNpcOutfit = getActiveNpcOutfit(npc);
            const npcOutfitDesc = activeNpcOutfit ? getItemDescription(activeNpcOutfit, apiDescFormat) : '';
            if (npcOutfitDesc) outfitDescriptions.push(`${npc.name}: ${npcOutfitDesc}`);
            if (supportsImageRefs && activeNpcOutfit?.imageData && wardrobeMode === 'both') {
                outfitRefs.push({
                    data: activeNpcOutfit.imageData,
                    mimeType: detectMimeType(activeNpcOutfit.imageData),
                    name: npc.name,
                    outfitName: activeNpcOutfit.name,
                    description: npcOutfitDesc,
                    type: 'clothing',
                });
            } else if (npcOutfitDesc) {
                textOnlyClothing.push({ charName: npc.name, outfitName: activeNpcOutfit?.name || '', description: npcOutfitDesc });
            } else if (npc.outfit) {
                outfitDescriptions.push(`${npc.name}: ${npc.outfit}`);
                textOnlyClothing.push({ charName: npc.name, outfitName: '', description: npc.outfit });
            }
        }
    }

    return {
        charFace,
        userFace,
        outfitRefs,
        npcRefs,
        locationRef: null,
        outfitDescriptions,
        textOnlyClothing,
        textDirectives,
        personTags,
        people,
        warnings,
    };
}

function getStudioPresetRuleOptions() {
    const ctx = SillyTavern.getContext();
    const oai = ctx?.chatCompletionSettings || {};
    let presetName = String(oai.preset_name || '').trim();
    if (!presetName && typeof document !== 'undefined') {
        const presetSelect = document.getElementById('settings_preset_openai');
        presetName = String(presetSelect?.options?.[presetSelect.selectedIndex]?.textContent || '').trim();
    }
    const rawPrompts = Array.isArray(oai.prompts) ? oai.prompts : [];
    const options = rawPrompts
        .filter(p => p && String(p.content || '').trim().length > 0)
        .map(p => ({
            id: String(p.identifier || p.name || ''),
            name: String(p.name || p.identifier || 'Промпт'),
            enabled: p.enabled !== false,
        }))
        .filter(o => o.id);
    const hasAutoRules = options.some(o => o.enabled && /style|visual|image|scene|illustration|art|правил|стил|картин/i.test(`${o.id} ${o.name}`));
    return { presetName, hasAutoRules, options };
}

async function getStudioRewriteContext({
    includeCard = true,
    includePersona = true,
    includeLore = false,
    includeLastMsgs = true,
    lastMsgsCount = 6,
    selectedIds = [],
    idea = '',
    presetRuleId = '',
} = {}) {
    const ctx = SillyTavern.getContext();
    const settings = getSettings();
    const selected = new Set(Array.isArray(selectedIds) ? selectedIds : []);
    let cardsText = '';
    let personaText = '';
    let loreText = '';
    let messagesText = '';
    let presetRules = '';

    if (includeCard) {
        const cardChunks = [];
        if (ctx.groupId && Array.isArray(ctx.groups)) {
            const grp = ctx.groups.find(g => g.id === ctx.groupId);
            for (const avatar of (grp?.members || [])) {
                if (selected.size && !selected.has(`group:${avatar}`)) continue;
                const ch = (ctx.characters || []).find(c => c.avatar === avatar);
                if (!ch) continue;
                const chunk = [ch.name, ch.description, ch.personality, ch.scenario].filter(Boolean).join('\n');
                if (chunk) cardChunks.push(chunk.slice(0, 1500));
            }
        } else if (ctx.characterId !== undefined && ctx.characters?.[ctx.characterId]) {
            const ch = ctx.characters[ctx.characterId];
            const chunk = [ch.name, ch.description, ch.personality, ch.scenario].filter(Boolean).join('\n');
            if (chunk) cardChunks.push(chunk.slice(0, 3000));
        }
        cardsText = cardChunks.join('\n---\n').slice(0, 4000);
    }

    if (includePersona) {
        const personaName = getExtensionPersona(settings)?.name || ctx.name1 || '';
        const personaDesc = String(
            ctx.persona
            || ctx.powerUserSettings?.persona_descriptions?.[settings.userAvatarFile]?.description
            || ''
        ).trim();
        const userEntity = getCurrentLibraryEntity('user', settings);
        const userProf = getCharacterProfile('user', userEntity.key, settings, false);
        const parts = [];
        if (personaName) parts.push(`Name: ${personaName}`);
        if (personaDesc) parts.push(personaDesc.slice(0, 2000));
        if (userProf?.appearance) parts.push(`Appearance: ${userProf.appearance}`);
        personaText = parts.join('\n').slice(0, 2500);
    }

    if (includeLore) {
        try {
            const loreChunks = [];
            const ch = ctx.characterId !== undefined ? ctx.characters?.[ctx.characterId] : null;
            const charWorld = ch?.data?.extensions?.world || ch?.extensions?.world || '';
            const worldName = charWorld || ctx.chatMetadata?.world_info || '';
            if (worldName && typeof ctx.loadWorldInfo === 'function') {
                const wi = await ctx.loadWorldInfo(worldName);
                const entries = Object.values(wi?.entries || {});
                const hay = String(idea || '').toLowerCase();
                for (const entry of entries) {
                    if (!entry || entry.disable || !entry.content) continue;
                    const keys = Array.isArray(entry.key) ? entry.key : [];
                    const matched = entry.constant || (hay && keys.some(k => k && hay.includes(String(k).toLowerCase())));
                    if (matched) loreChunks.push(String(entry.content).trim().slice(0, 600));
                    if (loreChunks.join('\n').length >= 2800) break;
                }
            }
            loreText = loreChunks.join('\n---\n').slice(0, 3000);
        } catch (err) {
            iigLog('WARN', `Studio lore read skipped: ${err?.message || err}`);
        }
    }

    if (includeLastMsgs && Array.isArray(ctx.chat)) {
        const count = Math.max(1, Math.min(50, Number(lastMsgsCount) || 6));
        const recent = ctx.chat
            .filter(m => m && !m.is_system)
            .slice(-count)
            .map(m => {
                const speaker = m.name || (m.is_user ? (ctx.name1 || 'User') : 'Character');
                const clean = String(m.mes || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 1200);
                return `${speaker}: ${clean}`;
            });
        messagesText = recent.join('\n');
    }

    if (presetRuleId) {
        const rawPrompts = Array.isArray(ctx?.chatCompletionSettings?.prompts) ? ctx.chatCompletionSettings.prompts : [];
        const found = rawPrompts.find(p => p && String(p.identifier || p.name || '') === String(presetRuleId));
        if (found?.content) presetRules = String(found.content).trim().slice(0, 2000);
    }

    return { cardsText, personaText, loreText, messagesText, presetRules };
}

async function rewriteStudioWithChatModel({ system, user, maxTokens = 8192 }) {
    const ctx = SillyTavern.getContext();
    if (typeof ctx.generateRaw !== 'function') {
        throw new Error('Модель чата SillyTavern недоступна (generateRaw). Выберите «Своё подключение».');
    }
    const answer = ctx.generateRaw.length >= 2
        ? await ctx.generateRaw(user, null, false, false, system, maxTokens)
        : await ctx.generateRaw({ prompt: user, systemPrompt: system, responseLength: maxTokens });
    if (!String(answer || '').trim()) throw new Error('Модель чата вернула пустой ответ');
    return String(answer).trim();
}

async function rewriteStudioWithCustomApi({ system, user, model, maxTokens = 8192 }) {
    const settings = getSettings();
    const endpoint = settings.promptGenEndpoint || settings.wardrobeDescEndpoint || settings.endpoint;
    const apiKey = settings.promptGenApiKey || settings.wardrobeDescApiKey || settings.apiKey;
    const useModel = String(model || settings.studioRewriteModel || settings.promptGenModel || settings.wardrobeDescModel || '').trim();
    if (!endpoint || !apiKey) {
        throw new Error('Настройте Endpoint и API ключ в «Генератор промпта» или основном API.');
    }
    if (!useModel) {
        throw new Error('Укажите модель для переделки в «Своё подключение».');
    }
    const response = await fetch(buildOpenAIUrl(endpoint, 'chat/completions'), {
        method: 'POST',
        headers: buildAuthHeaders(apiKey, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({
            model: useModel,
            max_tokens: maxTokens,
            temperature: 0.7,
            messages: [
                { role: 'system', content: system },
                { role: 'user', content: user },
            ],
        }),
    });
    if (!response.ok) {
        const text = await response.text().catch(() => '');
        throw new Error(redactSecrets(`API ошибка (${response.status}): ${text.slice(0, 300)}`));
    }
    const result = await response.json();
    const answer = extractChatCompletionText(result, 'Студия');
    if (!answer) throw new Error('Модель вернула пустой ответ');
    return answer;
}

async function fetchStudioRewriteModels() {
    const settings = getSettings();
    const endpoint = settings.promptGenEndpoint || settings.wardrobeDescEndpoint || settings.endpoint;
    const apiKey = settings.promptGenApiKey || settings.wardrobeDescApiKey || settings.apiKey;
    if (endpoint && apiKey) {
        const response = await fetch(buildOpenAIUrl(endpoint, 'models'), {
            method: 'GET',
            headers: buildAuthHeaders(apiKey),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        return extractModelIdsFromStatusPayload(data);
    }
    return fetchPromptGenerationModels();
}

async function uploadStudioImageFile(base64Data, format = 'png', folder = 'haruspics-studio', filename = '') {
    const ctx = SillyTavern.getContext();
    const resp = await fetch('/api/images/upload', {
        method: 'POST',
        headers: typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            image: base64Data,
            format: format || 'png',
            ch_name: folder || 'haruspics-studio',
            filename: filename || `studio_${Date.now()}`,
        }),
    });
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.error || `Ошибка сохранения картинки (${resp.status})`);
    }
    const json = await resp.json();
    if (!json?.path) throw new Error('Сервер не вернул путь файла');
    return String(json.path);
}

async function deleteStudioImageFile(filePath) {
    if (!filePath) return false;
    try {
        const ctx = SillyTavern.getContext();
        const resp = await fetch('/api/images/delete', {
            method: 'POST',
            headers: typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: String(filePath).replace(/\\/g, '/').replace(/^\/+/, '') }),
        });
        return Boolean(resp.ok);
    } catch (error) {
        iigLog('WARN', `Studio delete failed for ${filePath}: ${error?.message || error}`);
        return false;
    }
}

function countStudioImageReferences(filePath) {
    if (!filePath) return 0;
    const norm = String(filePath).replace(/\\/g, '/').replace(/^\/+/, '');
    const settings = getSettings();
    let count = 0;

    for (const item of getWardrobeImageItems(settings)) {
        if (item?.imageFile && String(item.imageFile).replace(/\\/g, '/').replace(/^\/+/, '') === norm) count++;
    }
    for (const bucket of [settings.characterProfiles?.characters, settings.characterProfiles?.users]) {
        for (const prof of Object.values(bucket || {})) {
            if (prof?.customAvatarFile && String(prof.customAvatarFile).replace(/\\/g, '/').replace(/^\/+/, '') === norm) count++;
            for (const rc of (prof?.rpgCharacters || [])) {
                if (rc?.avatarFile && String(rc.avatarFile).replace(/\\/g, '/').replace(/^\/+/, '') === norm) count++;
            }
        }
    }
    for (const npc of (settings.npcReferences || [])) {
        if (npc?.imageFile && String(npc.imageFile).replace(/\\/g, '/').replace(/^\/+/, '') === norm) count++;
        for (const out of (npc?.outfits || [])) {
            if (out?.imageFile && String(out.imageFile).replace(/\\/g, '/').replace(/^\/+/, '') === norm) count++;
        }
    }
    for (const st of (settings.styleGalleryItems || [])) {
        if (st?.previewFile && String(st.previewFile).replace(/\\/g, '/').replace(/^\/+/, '') === norm) count++;
    }
    return count;
}

async function listStudioDiskImages() {
    const ctx = SillyTavern.getContext();
    try {
        const resp = await fetch('/api/images/list', {
            method: 'POST',
            headers: typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : { 'Content-Type': 'application/json' },
            body: JSON.stringify({ folder: 'haruspics-studio' }),
        });
        if (!resp.ok) return [];
        const raw = await resp.json().catch(() => []);
        if (!Array.isArray(raw)) return [];
        return raw.map(entry => {
            if (typeof entry === 'string') {
                const p = entry.includes('/') ? entry : `user/images/haruspics-studio/${entry}`;
                return { path: p.replace(/^\/+/, ''), folder: 'haruspics-studio', modifiedAt: null };
            }
            return {
                path: String(entry?.path || '').replace(/^\/+/, ''),
                folder: entry?.folder || 'haruspics-studio',
                modifiedAt: entry?.modifiedAt || entry?.mtime || null,
            };
        }).filter(x => x.path);
    } catch (error) {
        iigLog('WARN', `Studio listDiskImages failed: ${error?.message || error}`);
        return [];
    }
}

function getStudioRefSlots() {
    const ctx = SillyTavern.getContext();
    const settings = getSettings();
    const charName = ctx.characterId !== undefined ? (ctx.characters?.[ctx.characterId]?.name || '') : '';
    const userName = getExtensionPersona(settings)?.name || ctx.name1 || 'Юзер';
    const slots = [];

    if (charName) {
        slots.push({ id: 'char', label: 'Реф лица персонажа', currentName: charName, kind: 'char' });
    }
    slots.push({ id: 'user', label: 'Реф лица персоны', currentName: userName, kind: 'user' });

    if (charName) {
        migrateOldCharacterLibrary(settings);
        const charProfile = getCharacterProfile('char', getCurrentCharacterLibraryKey(), settings, false);
        if (charProfile?.rpgMode) {
            for (const rc of (charProfile.rpgCharacters || [])) {
                if (!rc?.name) continue;
                slots.push({ id: `rpg:${rc.id}`, label: 'Реф RPG-персонажа', currentName: rc.name, kind: 'rpg' });
            }
        }
    }

    for (const npc of (settings.npcReferences || [])) {
        if (!npc || npc.enabled === false || !npc.name) continue;
        slots.push({ id: `npc:${npc.id || npc.name}`, label: 'Реф NPC', currentName: npc.name, kind: 'npc' });
    }

    slots.push({ id: 'wardrobe:char', label: 'В гардероб персонажа (наряд)', currentName: charName, kind: 'wardrobe' });
    slots.push({ id: 'wardrobe:user', label: 'В гардероб персоны (наряд)', currentName: userName, kind: 'wardrobe' });
    slots.push({ id: 'style', label: 'Превью в галерее стилей', currentName: '', kind: 'style' });
    return slots;
}

async function assignStudioRefSlot(slotId, jpeg768DataUrl, { item } = {}) {
    const settings = getSettings();
    const rawBase64 = String(jpeg768DataUrl || '').replace(/^data:[^;]+;base64,/, '');
    if (!rawBase64) throw new Error('Не удалось подготовить изображение');

    if (slotId === 'char' || slotId === 'user') {
        migrateOldCharacterLibrary(settings);
        const entity = getCurrentLibraryEntity(slotId, settings);
        const profile = getCharacterProfile(slotId, entity.key, settings, true);
        profile.avatarSource = 'custom';
        profile.customAvatarData = rawBase64;
        saveSettings();
        if (typeof renderCharacterProfiles === 'function') renderCharacterProfiles();
        return;
    }

    if (String(slotId).startsWith('rpg:')) {
        const rpgId = String(slotId).slice(4);
        updateRpgCharacter(rpgId, { avatarData: rawBase64 });
        if (typeof renderCharacterProfiles === 'function') renderCharacterProfiles();
        return;
    }

    if (String(slotId).startsWith('npc:')) {
        const npcKey = String(slotId).slice(4);
        const npc = (settings.npcReferences || []).find(n => n && (n.id === npcKey || n.name === npcKey));
        if (!npc) throw new Error('NPC не найден');
        npc.imageData = rawBase64;
        saveSettings();
        if (typeof renderNpcList === 'function') renderNpcList();
        return;
    }

    if (slotId === 'wardrobe:char' || slotId === 'wardrobe:user') {
        const target = slotId === 'wardrobe:user' ? 'user' : 'char';
        const title = String(item?.idea || '').trim().slice(0, 40) || 'Наряд из Студии';
        addWardrobeItem(title, rawBase64, target, 'full');
        updateFloatingButtonBadge();
        return;
    }

    if (slotId === 'style') {
        const title = String(item?.idea || '').trim().slice(0, 36) || 'Стиль из Студии';
        const stylePrompt = String(item?.prompt || '').trim();
        addStyleGalleryItem(title, stylePrompt, rawBase64);
        if (typeof renderStyleGallery === 'function') renderStyleGallery();
        return;
    }

    throw new Error(`Неизвестный слот референса: ${slotId}`);
}

function initStudioController() {
    if (studioController) return studioController;
    studioController = createStudioController({
        getContext: () => SillyTavern.getContext(),
        getSettings: () => getSettings(),
        saveSettings: () => saveSettings(),
        generateImageWithRetry: (prompt, style, onStatus, options) =>
            generateImageWithRetry(prompt, style, onStatus, options),
        providerSupportsImageRefs: (settings) => providerSupportsImageRefs(settings),
        getProviderAspectRatios: (settings) => getStudioProviderAspectRatios(settings),
        buildEffectiveStyle: (tagStyle) => buildEffectiveStyle(tagStyle),
        getEffectiveNegativePrompt: (tagNeg) => getEffectiveNegativePrompt(tagNeg),
        loadPreset: (presetId) => {
            loadPreset(presetId);
            refreshApiPresetUIFromSettings?.();
        },
        openSettingsPanel: () => openExtensionApiSettingsPanel(),
        getSubjects: () => buildStudioSubjects(),
        collectSubjectRefs: (selectedIds, opts) => collectStudioSubjectRefs(selectedIds, opts),
        getPresetRuleOptions: () => getStudioPresetRuleOptions(),
        getRewriteContext: (opts) => getStudioRewriteContext(opts),
        rewriteWithChatModel: (opts) => rewriteStudioWithChatModel(opts),
        rewriteWithCustomApi: (opts) => rewriteStudioWithCustomApi(opts),
        fetchRewriteModels: () => fetchStudioRewriteModels(),
        uploadImage: (base64Data, format, folder, filename) => uploadStudioImageFile(base64Data, format, folder, filename),
        deleteImage: (filePath) => deleteStudioImageFile(filePath),
        countImageReferences: (filePath) => countStudioImageReferences(filePath),
        listDiskImages: () => listStudioDiskImages(),
        openImageViewer: (src, caption) => openImageViewer(src, caption),
        getRefSlots: () => getStudioRefSlots(),
        assignRefSlot: (slotId, jpeg768DataUrl, meta) => assignStudioRefSlot(slotId, jpeg768DataUrl, meta),
        onChatImageInserted: (messageId) => {
            setTimeout(() => {
                const mesEl = document.querySelector(`#chat .mes[mesid="${messageId}"]`);
                if (mesEl) restoreImageRegenButtons(mesEl, Number(messageId));
            }, 60);
        },
        notify: {
            info: (m, t) => toastr.info(m, t || 'Студия'),
            success: (m, t) => toastr.success(m, t || 'Студия'),
            warning: (m, t) => toastr.warning(m, t || 'Студия'),
            error: (m, t) => toastr.error(m, t || 'Студия'),
        },
        log: (level, ...args) => iigLog(level, ...args),
    });
    return studioController;
}

(function init() {
    const context = SillyTavern.getContext();
    refreshExtensionStylesheet();
    getSettings();
    seedStarterCosmetics(getSettings());
    initStudioController();

    context.eventSource.on(context.event_types.APP_READY, () => {
        syncUserPersonaFromChat();
        createSettingsUI();
        observeImageRegenButtons();
        addButtonsToExistingMessages();
        lastPromptPanelMode = usesPromptPanel();
        addPromptPanelsToExistingMessages();
        applyImageDisplayMode();
        updateWardrobeInjection();
        updateImageModeInjection();
        updateStudioBarButtonVisibility();
        // Old base64 pictures → files, in the background so start-up is not slowed down.
        setTimeout(() => migrateWardrobeImagesToFiles(), 3000);
        console.log('[IIG] Inline Image Generation v3.0 loaded');
    });

    context.eventSource.on(context.event_types.CHAT_CHANGED, () => {
        setTimeout(() => {
            syncUserPersonaFromChat();
            observeImageRegenButtons();
            addButtonsToExistingMessages();
            promptPanels.clear();
            addPromptPanelsToExistingMessages();
            observePromptPanels();
            updateWardrobeInjection();
            updateImageModeInjection();
            // Bot profile / RPG mode depend on the open character
            renderCharacterProfiles();
            updateFloatingButtonBadge();
            updateStudioBarButtonVisibility();
            studioController?.onChatChanged();
            if (iigWardrobeModal) openWardrobeModal();
        }, 100);
        setTimeout(updateCharAvatarPreview, 200);
    });

    // A swipe shows another variant of the reply with its own prompt block data.
    context.eventSource.on(context.event_types.MESSAGE_SWIPED, (messageId) => {
        const id = Number(messageId);
        const el = document.querySelector(`#chat .mes[mesid="${id}"]`);
        if (el) setTimeout(() => ensurePromptPanelForMessage(el, id, { rerender: true }), 50);
    });
    // Deleting messages renumbers them: rebuild the blocks from scratch.
    context.eventSource.on(context.event_types.MESSAGE_DELETED, () => {
        setTimeout(() => {
            for (const entry of promptPanels.values()) entry.panel.remove();
            promptPanels.clear();
            addPromptPanelsToExistingMessages();
        }, 50);
    });

    // Only freshly generated replies (not old messages rendered on chat load) get an automatic prompt.
    context.eventSource.on(context.event_types.MESSAGE_RECEIVED, (messageId, type) => {
        const s = getSettings(), id = Number(messageId);
        if (s.promptAutoGenerate && usesPromptPanel(s) && isFreshBotReply(id, type)) { pendingAutoPrompts.add(id); setTimeout(() => { if (pendingAutoPrompts.delete(id)) maybeAutoGeneratePrompt(id); }, 0); }
    });

    context.eventSource.makeLast(context.event_types.CHARACTER_MESSAGE_RENDERED, async (messageId) => {
        await onMessageReceived(messageId);
    });

    // Wardrobe & Studio buttons in the input bar
    createFloatingWardrobeButton();
    createStudioBarButton();
    observePromptPanels();

    console.log('[IIG] Inline Image Generation v3.0 initialized');
})();

