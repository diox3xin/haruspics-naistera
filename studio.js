/**
 * Haruspics Image Studio — Native ES Module for haruspics-naistera
 *
 * Self-contained floating/modal Image Studio with full GPT Image, Gemini,
 * OpenAI-chat, CloseRouter, Naistera, and NovelAI support.
 *
 * Expected `deps` contract for `createStudioController(deps)`:
 * {
 *   // Required core hooks:
 *   getContext: () => SillyTavern.getContext(),
 *   getSettings: () => settingsObject,
 *   saveSettings: () => void,
 *   generateImageWithRetry: (prompt, style, onStatus, options) => Promise<string>, // returns dataUrl or URL
 *
 *   // Optional generation & capability hooks (sensible defaults if omitted):
 *   providerSupportsImageRefs?: (settings) => boolean,
 *   getProviderAspectRatios?: (settings) => string[] | null,
 *   buildEffectiveStyle?: (tagStyle) => string,
 *   getEffectiveNegativePrompt?: (tagNeg) => string,
 *   loadPreset?: (presetId) => void,
 *   openSettingsPanel?: () => void,
 *
 *   // Optional subject / wardrobe / profile hooks:
 *   getSubjects?: () => {
 *     chatKey: string,
 *     chatTitle: string,
 *     isGroup: boolean,
 *     characters: Array<{ id: string, key: string, name: string, avatar?: string, appearance?: string, kind: 'char'|'user'|'npc'|'rpg'|'group' }>,
 *     locations?: Array<{ id: string, name: string, description?: string, imagePath?: string }>,
 *   },
 *   collectSubjectRefs?: (selectedIds: string[], options?: { supportsImageRefs: boolean }) => Promise<{
 *     charFace?: object|null,
 *     userFace?: object|null,
 *     outfitRefs?: object[],
 *     npcRefs?: object[],
 *     locationRef?: object|null,
 *     outfitDescriptions?: string[],
 *     textOnlyClothing?: object[],
 *     textDirectives?: string[],
 *     personTags?: object[],
 *     people?: object[],
 *     warnings?: string[],
 *   }>,
 *
 *   // Optional LLM rewriter hooks:
 *   rewriteWithChatModel?: ({ system, user, maxTokens, signal }) => Promise<string>,
 *   rewriteWithCustomApi?: ({ system, user, model, maxTokens, signal }) => Promise<string>,
 *   fetchRewriteModels?: () => Promise<string[]>,
 *   getPresetRuleOptions?: () => {
 *     presetName?: string,
 *     hasAutoRules?: boolean,
 *     options?: Array<{ id: string, name: string, enabled: boolean }>,
 *   } | null,
 *   getRewriteContext?: ({ includeCard, includePersona, includeLore, includeLastMsgs, lastMsgsCount, selectedIds, idea, presetRuleId }) => Promise<{
 *     cardsText?: string,
 *     personaText?: string,
 *     loreText?: string,
 *     messagesText?: string,
 *     presetRules?: string,
 *     presetRuleOptions?: Array<{ id: string, name: string, enabled: boolean }>,
 *     activePresetName?: string,
 *   }>,
 *
 *   // Optional media & storage hooks:
 *   uploadImage?: (base64Data, format, folder, filename) => Promise<string>, // returns server path
 *   deleteImage?: (filePath) => Promise<boolean>,
 *   countImageReferences?: (filePath) => number,
 *   listDiskImages?: () => Promise<Array<{ path: string, folder?: string, modifiedAt?: number }>>,
 *   openImageViewer?: (src, caption) => void,
 *   assignRefSlot?: (slotId, imageDataUrl, meta) => Promise<void>, // char/user/npc/wardrobe/style
 *   getRefSlots?: () => Array<{ id: string, label: string, currentName?: string, kind: string }>,
 *   onChatImageInserted?: (messageId) => void,
 *
 *   // Optional notifications & logging:
 *   notify?: { info?: fn, success?: fn, warning?: fn, error?: fn },
 *   log?: (level, ...args) => void,
 * }
 */

export const STUDIO_VERSION = '1.0.0';
export const STUDIO_MAX_REFS = 5;
export const STUDIO_MAX_BATCH = 4;
export const STUDIO_MAX_UNDO = 100;
export const STUDIO_MAX_THUMBS = 400;
export const STUDIO_MAX_LAST_MSGS = 50;
export const STUDIO_DEFAULT_PAGE_SIZE = 10;

export const STUDIO_META_KEY = 'iig_studio_items';
export const STUDIO_REFS_META_KEY = 'iig_studio_refs';
export const STUDIO_WINDOW_STORAGE_KEY = 'haruspics_studio_window_v1';
export const STUDIO_LATE_STASH_KEY = 'haruspics_studio_late_v1';
export const STUDIO_RECENT_REFS_KEY = 'haruspics_studio_recent_refs_v1';

export const CURATED_ASPECT_RATIOS = Object.freeze(['1:1', '3:4', '4:3', '2:3', '9:16', '16:9']);
export const GPT_IMAGE_QUALITIES = Object.freeze(['auto', 'low', 'medium', 'high']);
export const IMAGE_RESOLUTIONS = Object.freeze(['1K', '2K', '4K']);
export const EDIT_QUICK_CHIPS = Object.freeze(['ночь', 'улыбается', 'без очков', 'крупнее лицо']);

export const BUILT_IN_TEMPLATES = Object.freeze([
    Object.freeze({
        id: 'free',
        label: 'Свободно',
        idea: '',
        who: [],
        ar: null,
        enableLastMsgs: false,
    }),
    Object.freeze({
        id: 'portrait',
        label: 'Портрет',
        idea: 'Head-and-shoulders portrait of {who}, detailed expressive face, neutral soft background, gentle lighting',
        who: ['char'],
        ar: '3:4',
        enableLastMsgs: false,
    }),
    Object.freeze({
        id: 'sheet',
        label: 'Лист персонажа',
        idea: 'Character reference sheet of {who}, front view, side profile, full body standing view, consistent outfit and details, clean plain light background, no text',
        who: ['char'],
        ar: '16:9',
        enableLastMsgs: false,
    }),
    Object.freeze({
        id: 'location',
        label: 'Локация',
        idea: 'Empty environment of {loc}, no people, wide establishing shot, natural atmospheric lighting, detailed scenery',
        who: ['loc:0'],
        ar: '16:9',
        enableLastMsgs: false,
    }),
    Object.freeze({
        id: 'cover',
        label: 'Обложка',
        idea: 'Cinematic cover illustration of {who}{locp}, dramatic lighting, expressive composition, open negative space at the top for title',
        who: ['char', 'user'],
        ar: '3:4',
        enableLastMsgs: false,
    }),
    Object.freeze({
        id: 'scene',
        label: 'Сцена из чата',
        idea: '',
        who: ['char', 'user'],
        ar: null,
        enableLastMsgs: true,
    }),
]);

// ============================================================
// PURE HELPERS (EXPORTED FOR UNIT TESTING & REUSE)
// ============================================================

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function sanitizeStudioImagePath(rawPath, { preserveRelative = false } = {}) {
    const clean = String(rawPath ?? '').trim();
    if (!clean || /[\x00-\x1f\x7f]/.test(clean) || clean.startsWith('//')) return '';
    const norm = clean.replace(/\\/g, '/');
    const pathOnly = norm.split(/[?#]/)[0];
    if (norm.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(norm)) return '';
    if (/(?:^|\/)\.\.(?:\/|$)/.test(pathOnly)) return '';
    if (preserveRelative) return norm;
    return norm.startsWith('/') ? norm : `/${norm}`;
}

export function isGptImageModel(model) {
    const m = String(model || '').trim().toLowerCase();
    if (!m) return false;
    return /(?:^|\/)(?:gpt-image(?:[-._]|$)|chatgpt-image(?:[-._]|$))/.test(m)
        || /\bgpt-image-1(?:\.5|-mini)?\b/.test(m);
}

export function isDalleModel(model) {
    const m = String(model || '').trim().toLowerCase();
    return /\bdall-e(?:-\d)?\b/.test(m);
}

export function isNovelAIProvider(settings = {}) {
    const apiType = String(settings.apiType || '').toLowerCase();
    if (apiType === 'novelai' || apiType === 'novelai-direct') return true;
    if (apiType === 'naistera') {
        const nm = String(settings.naisteraModel || '').trim().toLowerCase();
        return /^novelai(?:-|$)/.test(nm);
    }
    return false;
}

export function getActiveModelName(settings = {}) {
    const apiType = String(settings.apiType || 'openai').toLowerCase();
    if (apiType === 'naistera') return String(settings.naisteraModel || 'naistera');
    if (apiType === 'novelai' || apiType === 'novelai-direct') return String(settings.novelaiModel || 'nai-diffusion');
    return String(settings.model || '');
}

export function getProviderCapabilities(settings = {}, deps = {}) {
    const apiType = String(settings.apiType || 'openai').toLowerCase();
    const model = getActiveModelName(settings);
    const novelai = isNovelAIProvider(settings);
    const gptImage = isGptImageModel(model);
    const dalle = isDalleModel(model);
    const endpoint = String(settings.endpoint || '').toLowerCase();
    const isCloseRouter = endpoint.includes('closerouter');

    let supportsImageRefs;
    if (typeof deps?.providerSupportsImageRefs === 'function') {
        supportsImageRefs = Boolean(deps.providerSupportsImageRefs(settings));
    } else if (novelai || dalle) {
        supportsImageRefs = false;
    } else if (apiType === 'gemini' || apiType === 'openai-chat' || isCloseRouter) {
        supportsImageRefs = true;
    } else if (apiType === 'naistera') {
        supportsImageRefs = !novelai;
    } else if (apiType === 'openai') {
        supportsImageRefs = gptImage || !dalle;
    } else {
        supportsImageRefs = false;
    }

    const supportsEdit = supportsImageRefs;
    const supportsQuality = gptImage;
    const supportsResolution = !novelai && !gptImage && !dalle && (
        apiType === 'gemini' || apiType === 'openai-chat' || isCloseRouter
    );
    const supportsNegativePrompt = true;

    let providerRatios = null;
    if (typeof deps?.getProviderAspectRatios === 'function') {
        providerRatios = deps.getProviderAspectRatios(settings);
    }
    const allowedAspectRatios = Array.isArray(providerRatios) && providerRatios.length
        ? CURATED_ASPECT_RATIOS.filter(r => providerRatios.includes(r))
        : [...CURATED_ASPECT_RATIOS];
    if (!allowedAspectRatios.length) allowedAspectRatios.push('1:1');

    const providerLabels = {
        openai: gptImage ? 'GPT Image' : 'OpenAI',
        'openai-chat': isCloseRouter ? 'CloseRouter' : 'OpenAI Chat',
        gemini: isCloseRouter ? 'CloseRouter' : 'Gemini',
        naistera: 'Naistera',
        novelai: 'NovelAI (ST)',
        'novelai-direct': 'NovelAI Direct',
    };

    return {
        apiType,
        model,
        providerLabel: providerLabels[apiType] || apiType,
        supportsImageRefs,
        supportsEdit,
        supportsResolution,
        supportsQuality,
        supportsNegativePrompt,
        isNovelAI: novelai,
        isGptImage: gptImage,
        isDalle: dalle,
        isCloseRouter,
        promptFormat: novelai ? 'novelai' : 'natural',
        allowedAspectRatios,
    };
}

export function isMobileViewport(win = typeof window !== 'undefined' ? window : null) {
    if (!win) return false;
    if (Number(win.innerWidth) > 0 && Number(win.innerWidth) < 768) return true;
    try {
        if (typeof win.matchMedia === 'function' && win.matchMedia('(pointer: coarse)').matches) {
            return true;
        }
    } catch (_) { /* ignore */ }
    return false;
}

export function clampWindowGeometry(rect = {}, viewport = { width: 1280, height: 800 }) {
    const vw = Math.max(360, Number(viewport?.width) || 1280);
    const vh = Math.max(440, Number(viewport?.height) || 800);
    const margin = 8;
    const minW = 340;
    const minH = 420;
    const maxW = Math.max(minW, vw - margin * 2);
    const maxH = Math.max(minH, vh - margin * 2);

    const w = Math.min(maxW, Math.max(minW, Number(rect.w) || 420));
    const h = Math.min(maxH, Math.max(minH, Number(rect.h) || 640));

    const defaultX = Math.max(margin, vw - w - 18);
    const defaultY = Math.max(margin, Math.round((vh - h) / 2));

    const rawX = Number.isFinite(Number(rect.x)) ? Number(rect.x) : defaultX;
    const rawY = Number.isFinite(Number(rect.y)) ? Number(rect.y) : defaultY;

    const x = Math.min(Math.max(margin, rawX), Math.max(margin, vw - w - margin));
    const y = Math.min(Math.max(margin, rawY), Math.max(margin, vh - h - margin));

    const mode = rect.mode === 'modal' ? 'modal' : 'float';
    return { mode, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
}

export function renderTemplateText(templateText, { whoNames = [], locName = '' } = {}) {
    const raw = String(templateText || '');
    if (!raw) return '';
    const whoStr = whoNames.length ? whoNames.join(' and ') : 'the character';
    const locClean = String(locName || '').trim();
    const locStr = locClean || 'the location';
    const locpStr = locClean ? ` in ${locClean}` : '';
    return raw
        .replace(/\{who\}/gi, whoStr)
        .replace(/\{locp\}/gi, locpStr)
        .replace(/\{loc\}/gi, locStr)
        .replace(/\s{2,}/g, ' ')
        .trim();
}

export function applyTemplateSubstitution(currentIdea, prevLastFill, newFill) {
    const current = String(currentIdea || '');
    const prev = String(prevLastFill || '');
    const next = String(newFill || '');

    if (!prev) {
        if (!next) return { idea: current, lastFill: '' };
        const trimmed = current.trimEnd();
        const combined = trimmed ? `${trimmed}\n${next}` : next;
        return { idea: combined, lastFill: next };
    }

    const trimmedCurrent = current.trimEnd();
    if (trimmedCurrent === prev) {
        return { idea: next, lastFill: next };
    }
    if (trimmedCurrent.endsWith(prev)) {
        const prefix = trimmedCurrent.slice(0, trimmedCurrent.length - prev.length).trimEnd();
        if (!next) {
            return { idea: prefix, lastFill: '' };
        }
        const combined = prefix ? `${prefix}\n${next}` : next;
        return { idea: combined, lastFill: next };
    }

    // User heavily edited the suffix; append new fill only if non-empty
    if (!next) {
        return { idea: current, lastFill: '' };
    }
    const combined = trimmedCurrent ? `${trimmedCurrent}\n${next}` : next;
    return { idea: combined, lastFill: next };
}

export function validateCustomTemplate(list = [], candidate = {}, editingId = null) {
    const label = String(candidate.label || '').trim();
    const idea = String(candidate.idea || '').trim();
    if (!label) return { ok: false, error: 'Укажи название шаблона.' };
    if (!idea) return { ok: false, error: 'Текст шаблона не может быть пустым.' };
    const norm = label.toLowerCase();
    const dup = (list || []).find(item => item && item.id !== editingId && String(item.label || '').trim().toLowerCase() === norm);
    if (dup) return { ok: false, error: `Шаблон «${label}» уже существует.` };
    const ar = candidate.ar && CURATED_ASPECT_RATIOS.includes(candidate.ar) ? candidate.ar : null;
    return { ok: true, value: { label, idea, ar } };
}

export function createUndoStack(limit = STUDIO_MAX_UNDO) {
    const stack = [''];
    let index = 0;

    return {
        push(value) {
            const str = String(value ?? '');
            if (stack[index] === str) return false;
            stack.splice(index + 1);
            stack.push(str);
            if (stack.length > limit) {
                stack.shift();
            } else {
                index += 1;
            }
            return true;
        },
        undo() {
            if (index <= 0) return null;
            index -= 1;
            return stack[index];
        },
        redo() {
            if (index >= stack.length - 1) return null;
            index += 1;
            return stack[index];
        },
        canUndo() { return index > 0; },
        canRedo() { return index < stack.length - 1; },
        peek() { return stack[index]; },
        size() { return stack.length; },
        reset(initial = '') {
            stack.length = 0;
            stack.push(String(initial ?? ''));
            index = 0;
        },
    };
}

/**
 * Assemble visual + textual references strictly enforcing Studio priority & max 5 cap:
 * 1. edit_source
 * 2. charFace
 * 3. userFace
 * 4. outfitRefs (clothing + accessories + hairstyles + makeup for selected people)
 * 5. npcRefs (NPC / group members + their outfits)
 * 6. extraRefs (per-chat custom refs)
 * 7. locationRef (dropped first when cap hits; falls back to text description)
 */
export function assemblePrioritizedRefs({
    editSource = null,
    charFace = null,
    userFace = null,
    outfitRefs = [],
    npcRefs = [],
    extraRefs = [],
    locationRef = null,
    textOnlyClothing = [],
    textDirectives = [],
    personTags = [],
    people = [],
    supportsImageRefs = true,
    maxRefs = STUDIO_MAX_REFS,
} = {}) {
    const finalTextClothing = [...(textOnlyClothing || [])];
    const finalDirectives = [...(textDirectives || [])];
    const finalPersonTags = [...(personTags || [])];
    const finalPeople = [...(people || [])];
    const warnings = [];
    const dropped = [];

    const orderedCandidates = [];
    if (editSource?.data) orderedCandidates.push({ ...editSource, type: 'edit', priority: 1 });
    if (charFace?.data) orderedCandidates.push({ ...charFace, type: charFace.type || 'face', priority: 2 });
    if (userFace?.data) orderedCandidates.push({ ...userFace, type: userFace.type || 'face', priority: 3 });
    for (const ref of outfitRefs || []) {
        if (ref?.data) orderedCandidates.push({ ...ref, priority: 4 });
    }
    for (const ref of npcRefs || []) {
        if (ref?.data) orderedCandidates.push({ ...ref, priority: 5 });
    }
    for (const ref of extraRefs || []) {
        if (ref?.data) orderedCandidates.push({ ...ref, type: 'reference', priority: 6 });
    }
    if (locationRef?.data) {
        orderedCandidates.push({ ...locationRef, type: 'location', priority: 7 });
    }

    const degradeRefToText = (ref) => {
        if (!ref) return;
        if (ref.type === 'clothing' && ref.description) {
            finalTextClothing.push({
                charName: ref.name || 'Character',
                outfitName: ref.outfitName || '',
                description: ref.description,
            });
        } else if ((ref.type === 'hairstyle' || ref.type === 'makeup' || ref.type === 'accessory') && ref.description) {
            finalDirectives.push(`${ref.name || 'Character'} (${ref.type}): ${ref.description}`);
            finalPersonTags.push({ charName: ref.name || 'Character', description: ref.description, kind: ref.type });
        } else if (ref.type === 'location') {
            const desc = String(ref.description || ref.name || '').trim();
            if (desc) finalDirectives.push(`Location / setting: ${desc}`);
        } else if (ref.type === 'reference') {
            const label = String(ref.name || '').trim();
            if (label) finalDirectives.push(`Visual element reference: ${label}`);
        }
    };

    if (!supportsImageRefs) {
        for (const ref of orderedCandidates) {
            degradeRefToText(ref);
        }
        // Also ensure extraRefs / outfitRefs / locationRef without image bytes still inject their text descriptions
        for (const ref of extraRefs || []) {
            if (ref && !ref.data && ref.name) {
                degradeRefToText({ ...ref, type: 'reference' });
            }
        }
        for (const ref of outfitRefs || []) {
            if (ref && !ref.data && ref.description) {
                degradeRefToText(ref);
            }
        }
        if (locationRef && !locationRef.data && (locationRef.description || locationRef.name)) {
            finalDirectives.push(`Location / setting: ${locationRef.description || locationRef.name}`);
        }
        return {
            imageRefs: [],
            textOnlyClothing: finalTextClothing,
            textDirectives: dedupeStrings(finalDirectives),
            personTags: finalPersonTags,
            people: finalPeople,
            warnings,
            droppedCount: 0,
            textOnlyMode: true,
        };
    }

    const cap = Math.max(1, Number(maxRefs) || STUDIO_MAX_REFS);
    const imageRefs = [];
    for (const ref of orderedCandidates) {
        if (imageRefs.length < cap) {
            imageRefs.push(ref);
        } else {
            dropped.push(ref);
            degradeRefToText(ref);
        }
    }

    // If location had no image data, inject its text description anyway
    if (locationRef && !locationRef.data && (locationRef.description || locationRef.name)) {
        finalDirectives.push(`Location / setting: ${locationRef.description || locationRef.name}`);
    }

    if (dropped.length > 0) {
        const names = dropped.map(r => r.name || r.type).join(', ');
        warnings.push(`Лимит ${cap} визуальных рефов: не поместились (${names}), добавлены текстом.`);
    }

    return {
        imageRefs,
        textOnlyClothing: finalTextClothing,
        textDirectives: dedupeStrings(finalDirectives),
        personTags: finalPersonTags,
        people: finalPeople,
        warnings,
        droppedCount: dropped.length,
        textOnlyMode: false,
    };
}

function dedupeStrings(arr) {
    const seen = new Set();
    const out = [];
    for (const item of arr || []) {
        const s = String(item || '').trim();
        if (!s || seen.has(s)) continue;
        seen.add(s);
        out.push(s);
    }
    return out;
}

export function buildEditPrompt(editText, originalPrompt = '') {
    const change = String(editText || '').trim();
    const base = String(originalPrompt || '').trim();
    const lines = [
        'Use the first attached image as the exact base image to edit.',
        'Preserve the original composition, camera angle, lighting direction, character faces, hair, outfits, and background unless explicitly requested below.',
        `EDIT REQUEST: ${change}`,
    ];
    if (base) {
        lines.push(`Original scene context: ${base}`);
    }
    return lines.join('\n');
}

export function cleanRewriterOutput(rawText) {
    const raw = String(rawText ?? '').trim();
    if (!raw) {
        return { ok: false, code: 'EMPTY', error: 'Модель вернула пустой ответ.' };
    }

    // Extract inner prompt if model emitted a JSON image tag or JSON object with "prompt"
    const tagMatch = raw.match(/\[IMG:GEN:(\{[\s\S]*?\})\]/i)
        || raw.match(/data-iig-instruction\s*=\s*['"](\{[\s\S]*?\})['"]/i);
    let text = raw;
    if (tagMatch) {
        try {
            const parsed = JSON.parse(tagMatch[1]);
            if (parsed?.prompt) text = String(parsed.prompt);
        } catch (_) { /* continue cleaning raw */ }
    } else if (/^\s*\{[\s\S]*"prompt"\s*:[\s\S]*\}\s*$/.test(raw)) {
        try {
            const parsed = JSON.parse(raw);
            if (parsed?.prompt) text = String(parsed.prompt);
        } catch (_) { /* continue */ }
    }

    const hadImageArtifacts = /!\[[^\]]*\]\([^)]+\)|<img\b|data:image\/|https?:\/\/\S+\.(?:png|jpe?g|webp|gif)/i.test(text);

    // Strip reasoning tags, markdown images, HTML img tags, [IMG:...], image URLs, fences, prefixes
    text = text
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/```[a-z0-9_-]*\s*/gi, '')
        .replace(/```/g, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/<img\b[^>]*>/gi, '')
        .replace(/\[IMG:[^\]]*\]/gi, '')
        .replace(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi, '')
        .replace(/https?:\/\/\S+\.(?:png|jpe?g|webp|gif)(?:\?\S*)?/gi, '')
        .trim()
        .replace(/^(?:final\s+)?(?:image\s+)?(?:prompt|промпт)\s*[:—-]\s*/i, '')
        .trim()
        .replace(/^["'`]+|["'`]+$/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();

    const letters = (text.match(/\p{L}/gu) || []).length;
    if (letters < 12) {
        if (hadImageArtifacts) {
            return {
                ok: false,
                code: 'IMAGE_ONLY',
                error: 'Модель вернула картинку вместо текстового промпта. Выбери текстовую модель в «Чем переделывать».',
            };
        }
        if (/<think>/i.test(raw)) {
            return {
                ok: false,
                code: 'REASONING_EXHAUSTED',
                error: 'Модель потратила весь лимит токенов на размышления и не успела вывести промпт.',
            };
        }
        return {
            ok: false,
            code: 'TOO_SHORT',
            error: 'Получился слишком короткий ответ (< 12 букв). Уточни идею или попробуй другую модель.',
        };
    }

    return { ok: true, prompt: text };
}

export function truncateText(text, maxChars) {
    const s = String(text || '').trim();
    if (!s || s.length <= maxChars) return s;
    return `${s.slice(0, Math.max(0, maxChars - 1)).trimEnd()}…`;
}

export function buildRewriterMessages({
    idea = '',
    whoNames = [],
    locName = '',
    locDesc = '',
    extraRefNames = [],
    outfitDescriptions = [],
    contextBlocks = {},
    presetRules = '',
    styleActive = false,
    promptFormat = 'natural',
} = {}) {
    let workingIdea = String(idea || '').trim();
    const cleanWho = (whoNames || []).map(s => String(s || '').trim()).filter(Boolean);

    // Auto-prepend selected people names if none of them appear in the idea text
    if (cleanWho.length > 0 && workingIdea) {
        const lower = workingIdea.toLowerCase();
        const missing = cleanWho.filter(name => !lower.includes(name.toLowerCase()));
        if (missing.length === cleanWho.length) {
            workingIdea = `Characters in frame: ${cleanWho.join(', ')}. ${workingIdea}`;
        }
    } else if (cleanWho.length > 0 && !workingIdea) {
        workingIdea = `Scene featuring ${cleanWho.join(', ')}.`;
    }

    const formatGuidance = promptFormat === 'novelai'
        ? 'OUTPUT FORMAT (NovelAI): Output a single comma-separated line of clean English Danbooru-style tags (lowercase, spaces instead of underscores, e.g. "1girl, pleated skirt, warm sunset lighting"). No prose sentences, no markdown, no weights unless essential.'
        : 'OUTPUT FORMAT (Natural Language for GPT Image / Gemini / Modern Visual Models): Output one vivid, coherent, well-structured English image description specifying subjects, appearance, outfits, poses, expressions, framing, camera angle, setting, lighting, and atmosphere. No markdown, no JSON, no labels.';

    const styleRule = styleActive
        ? 'IMPORTANT ANTI-DUPLICATION RULE: An external art style is already applied automatically after your output. Do NOT include any art style, rendering medium, brush style, camera film stock, or artist names in your prompt.'
        : 'You may describe lighting, composition, and mood naturally as fits the scene.';

    const systemParts = [
        'You are an expert image prompt writer. Rewrite the user idea into a single ready-to-generate English image prompt.',
        formatGuidance,
        styleRule,
        'Output ONLY the final prompt text — no explanations, no quotes, no prefixes like "Prompt:", no [IMG:...] tags.',
    ];
    if (presetRules && String(presetRules).trim()) {
        systemParts.push(`PRESET IMAGE RULES:\n${truncateText(presetRules, 4000)}`);
    }

    const userParts = [];
    userParts.push(`USER IDEA:\n${workingIdea || 'Illustration based on the current scene context.'}`);
    if (cleanWho.length) userParts.push(`SUBJECTS IN FRAME: ${cleanWho.join(', ')}`);
    if (locName || locDesc) {
        userParts.push(`LOCATION: ${[locName, locDesc].filter(Boolean).join(' — ')}`);
    }
    if (outfitDescriptions?.length) {
        userParts.push(`ACTIVE OUTFITS / COSMETICS:\n${outfitDescriptions.join('\n')}`);
    }
    if (extraRefNames?.length) {
        userParts.push(`EXTRA ATTACHED VISUAL REFERENCES: ${extraRefNames.join(', ')}`);
    }
    if (contextBlocks.cardsText) {
        userParts.push(`CHARACTER CARDS:\n${truncateText(contextBlocks.cardsText, 8000)}`);
    }
    if (contextBlocks.personaText) {
        userParts.push(`USER PERSONA:\n${truncateText(contextBlocks.personaText, 3000)}`);
    }
    if (contextBlocks.loreText) {
        userParts.push(`WORLD INFO / LOREBOOKS:\n${truncateText(contextBlocks.loreText, 6000)}`);
    }
    if (contextBlocks.messagesText) {
        userParts.push(`RECENT CHAT MESSAGES:\n${truncateText(contextBlocks.messagesText, 12000)}`);
    }

    return {
        system: systemParts.join('\n\n'),
        user: userParts.join('\n\n'),
    };
}

export function getContextDiagnostics({
    ctxFlags = {},
    selectedKinds = new Set(),
    hasPresetRules = true,
    locationHasNoText = false,
} = {}) {
    const warnings = [];
    const hasChar = selectedKinds.has('char') || selectedKinds.has('group') || selectedKinds.has('rpg');
    const hasUser = selectedKinds.has('user');

    if (ctxFlags.includeCard && !hasChar) {
        warnings.push('Отмечена «Карточка бота», но ни один персонаж не выбран в кадре.');
    }
    if (ctxFlags.includePersona && !hasUser) {
        warnings.push('Отмечена «Персона», но персона не выбрана в кадре.');
    }
    if (ctxFlags.includeLore && !ctxFlags.includeLastMsgs) {
        warnings.push('Отмечены «Лорбуки», но «Последние сообщения» выключены — ключи из истории чата не сработают.');
    }
    if (!hasPresetRules) {
        warnings.push('В активном пресете не найдены отдельные правила для картинок — используются базовые правила Студии.');
    }
    if (locationHasNoText) {
        warnings.push('У выбранной локации есть только картинка без текстового описания — передельщик не узнает детали фона.');
    }
    return warnings;
}

export function buildRequestSummary({
    rawMode = false,
    rewriteBackend = 'chat',
    batchCount = 1,
    hasExistingPrompt = false,
    providerLabel = 'провайдеру картинок',
} = {}) {
    const n = Math.max(1, Math.min(STUDIO_MAX_BATCH, Number(batchCount) || 1));
    const noun = n === 1 ? 'запрос' : (n >= 2 && n <= 4 ? 'запроса' : 'запросов');
    const imagePart = `${n} ${noun} к ${providerLabel}`;
    if (rawMode || hasExistingPrompt) {
        return `Отправится: ${imagePart} (без переделки)`;
    }
    const rewritePart = rewriteBackend === 'custom'
        ? '1 запрос к своему подключению (переделка)'
        : '1 запрос к модели чата (переделка)';
    return `Отправится: ${rewritePart} + ${imagePart}`;
}

export function buildStudioImageTag({
    prompt = '',
    style = '',
    aspectRatio = '1:1',
    imageSize = '',
    quality = '',
    preset = '',
    negativePrompt = '',
    imagePath = '',
} = {}) {
    const payload = {
        prompt,
        style,
        aspect_ratio: aspectRatio,
        image_size: imageSize || undefined,
        quality: quality || undefined,
        preset: preset || undefined,
        negative_prompt: negativePrompt || undefined,
    };
    const instruction = JSON.stringify(payload)
        .replace(/[&'<>]/g, char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
    const safePath = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(String(imagePath || '').trim())
        ? String(imagePath).trim()
        : sanitizeStudioImagePath(imagePath, { preserveRelative: true });
    return `<img class="iig-generated-image" data-iig-instruction='${instruction}' src="${escapeHtml(safePath)}">`;
}

export function aspectRatioToCss(ar) {
    const m = String(ar || '').match(/^(\d+)\s*:\s*(\d+)$/);
    if (!m) return '1 / 1';
    return `${m[1]} / ${m[2]}`;
}

export function extractFileName(filePath) {
    const clean = String(filePath || '').split('?')[0].replace(/\\/g, '/');
    const idx = clean.lastIndexOf('/');
    return idx >= 0 ? clean.slice(idx + 1) : clean;
}

export function isPathInChat(filePath, chatMessages = []) {
    if (!filePath || !Array.isArray(chatMessages) || !chatMessages.length) return false;
    const normPath = String(filePath).replace(/\\/g, '/').replace(/^\/+/, '');
    const baseName = extractFileName(normPath);
    if (!baseName) return false;
    for (const msg of chatMessages) {
        const texts = [msg?.mes, ...(Array.isArray(msg?.swipes) ? msg.swipes : [])];
        for (const t of texts) {
            if (typeof t === 'string' && (t.includes(normPath) || t.includes(baseName))) {
                return true;
            }
        }
    }
    return false;
}

export function resolveGalleryFilter(currentFilter = 'all', { hasSent = false, hasUnsent = false, hiddenCount = 0 } = {}) {
    let filter = String(currentFilter || 'all');
    if (filter === 'hidden' && hiddenCount <= 0) filter = 'all';
    else if (filter === 'sent' && !hasSent) filter = 'all';
    else if (filter === 'unsent' && !hasUnsent) filter = 'all';
    const showFilters = (hasSent && hasUnsent) || hiddenCount > 0 || filter !== 'all';
    return { filter, showFilters };
}

export function filterGalleryItems(items = [], filter = 'all', chatMessages = []) {
    const enriched = (items || []).map(item => ({
        ...item,
        inChat: isPathInChat(item.path, chatMessages),
    }));
    enriched.sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));

    if (filter === 'hidden') return enriched.filter(it => Boolean(it.hidden));
    const visible = enriched.filter(it => !it.hidden);
    if (filter === 'sent') return visible.filter(it => it.inChat);
    if (filter === 'unsent') return visible.filter(it => !it.inChat);
    return visible;
}

export function canDeleteImageFile(filePath, { inChat = false, refCount = 0 } = {}) {
    if (!filePath) return false;
    if (inChat) return false;
    return Number(refCount || 0) <= 0;
}

export function mergeLateResults(existingItems = [], stashedItems = []) {
    const byId = new Map();
    for (const item of existingItems || []) {
        if (item?.id) byId.set(item.id, item);
    }
    let added = 0;
    for (const item of stashedItems || []) {
        if (item?.id && !byId.has(item.id)) {
            byId.set(item.id, item);
            added += 1;
        }
    }
    const merged = Array.from(byId.values()).sort((a, b) => (Number(b.at) || 0) - (Number(a.at) || 0));
    return { items: merged, added };
}

export function scanOrphanStudioFiles(diskFiles = [], referencedPaths = new Set()) {
    const normRef = new Set();
    for (const p of referencedPaths || []) {
        const clean = String(p || '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (!clean) continue;
        normRef.add(clean);
        const base = extractFileName(clean);
        if (base) normRef.add(base);
    }

    const orphans = [];
    for (const entry of diskFiles || []) {
        const rawPath = typeof entry === 'string' ? entry : entry?.path;
        const clean = String(rawPath || '').replace(/\\/g, '/').replace(/^\/+/, '');
        if (!clean) continue;
        const base = extractFileName(clean);
        if (normRef.has(clean) || (base && normRef.has(base))) continue;

        const ts = typeof entry === 'object' && Number(entry?.modifiedAt) ? Number(entry.modifiedAt) : Date.now();
        const date = new Date(ts);
        const month = Number.isNaN(date.getTime())
            ? 'unknown'
            : `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
        const parts = clean.split('/');
        const folder = (typeof entry === 'object' && entry?.folder)
            || (parts.length >= 2 ? parts[parts.length - 2] : 'studio');
        orphans.push({ path: clean, name: base, folder, month, modifiedAt: ts });
    }

    orphans.sort((a, b) => b.modifiedAt - a.modifiedAt);
    return orphans;
}

// ============================================================
// BROWSER UTILITIES (STYLESHEET, CLIPBOARD, COMPRESSION, IDB)
// ============================================================

export async function ensureStudioStylesheet() {
    if (typeof document === 'undefined') return;
    let href = '';
    try {
        href = new URL('./studio.css', import.meta.url).href;
    } catch (_) {
        href = '/scripts/extensions/third-party/haruspics-naistera/studio.css';
    }

    // Mount immediately with version fallback so Studio never flashes unstyled while awaiting fetch
    const fallbackHref = `${href}?v=${encodeURIComponent(STUDIO_VERSION)}`;
    if (!document.getElementById('iig-studio-style')) {
        const immediate = document.createElement('link');
        immediate.id = 'iig-studio-style';
        immediate.rel = 'stylesheet';
        immediate.href = fallbackHref;
        document.head.appendChild(immediate);
    }

    let versionToken = STUDIO_VERSION;
    try {
        if (typeof fetch === 'function') {
            const resp = await fetch(href, { cache: 'no-cache' });
            if (resp?.ok) {
                const stamp = resp.headers.get('etag') || resp.headers.get('last-modified');
                if (stamp) versionToken = stamp.replace(/\W+/g, '');
            }
        }
    } catch (_) { /* keep fallback version token */ }

    const freshHref = `${href}?v=${encodeURIComponent(versionToken)}`;
    const existing = document.getElementById('iig-studio-style');
    if (existing && existing.getAttribute('href') === freshHref) return;

    const link = document.createElement('link');
    link.id = 'iig-studio-style';
    link.rel = 'stylesheet';
    link.href = freshHref;
    if (existing) {
        link.addEventListener('load', () => existing.remove(), { once: true });
        existing.id = 'iig-studio-style-stale';
    }
    document.head.appendChild(link);
}

export async function copyTextWithFallback(text) {
    const value = String(text || '');
    if (!value) return false;
    try {
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            await navigator.clipboard.writeText(value);
            return true;
        }
    } catch (_) { /* fall through to execCommand */ }
    if (typeof document === 'undefined') return false;
    try {
        const ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', '');
        ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return Boolean(ok);
    } catch (_) {
        return false;
    }
}

export async function compressImageToJpegDataUrl(source, maxSize = 1024, quality = 0.85) {
    if (typeof document === 'undefined') {
        return typeof source === 'string' ? source : null;
    }
    let blob = null;
    if (source instanceof Blob) {
        blob = source;
    } else if (typeof source === 'string') {
        const trimmed = source.trim();
        const isRasterDataUrl = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(trimmed);
        const isBlobUrl = /^blob:/i.test(trimmed);
        const safePath = (isRasterDataUrl || isBlobUrl) ? trimmed : sanitizeStudioImagePath(trimmed);
        if (!safePath) throw new Error('Blocked unsafe image source');
        const resp = await fetch(safePath);
        if (!resp.ok) throw new Error(`Image load failed: ${resp.status}`);
        blob = await resp.blob();
    }
    if (!blob) return null;

    let imgSource = null;
    let width = 0;
    let height = 0;
    let cleanup = () => {};

    if (typeof createImageBitmap === 'function') {
        const bitmap = await createImageBitmap(blob);
        imgSource = bitmap;
        width = bitmap.width;
        height = bitmap.height;
        cleanup = () => { try { bitmap.close(); } catch (_) {} };
    } else {
        const url = URL.createObjectURL(blob);
        const img = await new Promise((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = reject;
            el.src = url;
        });
        imgSource = img;
        width = img.naturalWidth || img.width;
        height = img.naturalHeight || img.height;
        cleanup = () => URL.revokeObjectURL(url);
    }

    try {
        const scale = Math.min(1, maxSize / Math.max(width || 1, height || 1));
        const targetW = Math.max(1, Math.round(width * scale));
        const targetH = Math.max(1, Math.round(height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx2d = canvas.getContext('2d');
        ctx2d.drawImage(imgSource, 0, 0, targetW, targetH);
        return canvas.toDataURL('image/jpeg', quality);
    } finally {
        cleanup();
    }
}

function createThumbCache(maxEntries = STUDIO_MAX_THUMBS) {
    const mem = new Map();
    const DB_NAME = 'haruspics_studio_thumbs_v1';
    const STORE = 'thumbs';
    let dbPromise = null;

    function openDb() {
        if (typeof indexedDB === 'undefined') return Promise.resolve(null);
        if (!dbPromise) {
            dbPromise = new Promise(resolve => {
                try {
                    const req = indexedDB.open(DB_NAME, 1);
                    req.onupgradeneeded = () => {
                        const db = req.result;
                        if (!db.objectStoreNames.contains(STORE)) {
                            db.createObjectStore(STORE, { keyPath: 'path' });
                        }
                    };
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => resolve(null);
                } catch (_) {
                    resolve(null);
                }
            });
        }
        return dbPromise;
    }

    async function get(path) {
        if (!path) return null;
        if (mem.has(path)) return mem.get(path);
        const db = await openDb();
        if (!db) return null;
        return new Promise(resolve => {
            try {
                const tx = db.transaction(STORE, 'readonly');
                const req = tx.objectStore(STORE).get(path);
                req.onsuccess = () => {
                    const val = req.result?.dataUrl || null;
                    if (val) mem.set(path, val);
                    resolve(val);
                };
                req.onerror = () => resolve(null);
            } catch (_) {
                resolve(null);
            }
        });
    }

    async function put(path, dataUrl, chatKey = '') {
        if (!path || !dataUrl) return;
        mem.set(path, dataUrl);
        if (mem.size > maxEntries) {
            const firstKey = mem.keys().next().value;
            mem.delete(firstKey);
        }
        const db = await openDb();
        if (!db) return;
        try {
            const tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).put({ path, dataUrl, chatKey, at: Date.now() });
            trimDb(db, chatKey);
        } catch (_) { /* best effort */ }
    }

    function trimDb(db, keepChatKey = '') {
        try {
            const tx = db.transaction(STORE, 'readwrite');
            const store = tx.objectStore(STORE);
            const req = store.getAll();
            req.onsuccess = () => {
                const all = req.result || [];
                if (all.length <= maxEntries) return;
                all.sort((a, b) => {
                    const aKeep = a.chatKey === keepChatKey ? 1 : 0;
                    const bKeep = b.chatKey === keepChatKey ? 1 : 0;
                    if (aKeep !== bKeep) return aKeep - bKeep;
                    return (a.at || 0) - (b.at || 0);
                });
                const toDrop = all.slice(0, all.length - maxEntries);
                for (const row of toDrop) store.delete(row.path);
            };
        } catch (_) { /* ignore */ }
    }

    async function remove(path) {
        if (!path) return;
        mem.delete(path);
        const db = await openDb();
        if (!db) return;
        try {
            const tx = db.transaction(STORE, 'readwrite');
            tx.objectStore(STORE).delete(path);
        } catch (_) { /* ignore */ }
    }

    return { get, put, remove };
}

function readJsonStorage(key, fallback) {
    try {
        if (typeof localStorage === 'undefined') return fallback;
        const raw = localStorage.getItem(key);
        return raw ? JSON.parse(raw) : fallback;
    } catch (_) {
        return fallback;
    }
}

function writeJsonStorage(key, value) {
    try {
        if (typeof localStorage === 'undefined') return;
        localStorage.setItem(key, JSON.stringify(value));
    } catch (_) { /* ignore quota */ }
}

function makeUid(prefix = 'st') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

// ============================================================
// MAIN CONTROLLER FACTORY
// ============================================================

export function createStudioController(deps = {}) {
    const getContext = () => (typeof deps.getContext === 'function' ? deps.getContext() : globalThis.SillyTavern?.getContext?.() || {});
    const getSettings = () => (typeof deps.getSettings === 'function' ? deps.getSettings() : {});
    const saveSettings = () => { try { deps.saveSettings?.(); } catch (_) {} };
    const log = (level, ...args) => { try { deps.log?.(level, ...args); } catch (_) {} };
    const notify = {
        info: (msg, title = 'Студия') => deps.notify?.info?.(msg, title) ?? globalThis.toastr?.info?.(msg, title),
        success: (msg, title = 'Студия') => deps.notify?.success?.(msg, title) ?? globalThis.toastr?.success?.(msg, title),
        warning: (msg, title = 'Студия') => deps.notify?.warning?.(msg, title) ?? globalThis.toastr?.warning?.(msg, title),
        error: (msg, title = 'Студия') => deps.notify?.error?.(msg, title) ?? globalThis.toastr?.error?.(msg, title),
    };

    const thumbCache = createThumbCache(STUDIO_MAX_THUMBS);

    // Session state (survives reopen in same chat; style persists across chats)
    let isOpen = false;
    let currentChatKey = '';
    let overlayEl = null;
    let windowEl = null;
    let resizeObserver = null;
    let thumbObserver = null;
    let activeDialogBackdrop = null;
    let activeLightboxEl = null;
    let activePopoverOpen = false;
    let undoDebounceTimer = null;

    // Session-scoped style override: 'settings' | 'none' | styleItemId
    let sessionStyleId = 'settings';
    let sessionQuality = 'auto';
    let sessionNegative = '';

    // Per-chat draft state
    const draftByChat = new Map();
    // Per-chat busy counters & abort controllers
    const busyByChat = new Map();
    const activeAbortByChat = new Map();
    // Fresh item IDs created while Studio is open (exempt from pagination limit)
    const freshItemIds = new Set();

    function getActiveChatKey() {
        const ctx = getContext();
        if (ctx?.groupId) return `group:${ctx.groupId}`;
        if (ctx?.chatId) return `chat:${ctx.characterId ?? 'x'}:${ctx.chatId}`;
        return '';
    }

    function getDraft(chatKey = currentChatKey) {
        if (!draftByChat.has(chatKey)) {
            const settings = getSettings();
            const ctxDefaults = settings.studioRewriteContext || {};
            draftByChat.set(chatKey, {
                taskId: 'free',
                lastFill: '',
                who: new Set(['char']),
                idea: '',
                prompt: '',
                rawMode: false,
                ar: settings.aspectRatio || '3:4',
                batch: 1,
                filter: 'all',
                pageSize: STUDIO_DEFAULT_PAGE_SIZE,
                pickMode: false,
                selectedIds: new Set(),
                undo: createUndoStack(STUDIO_MAX_UNDO),
                folds: {
                    myTemplates: false,
                    context: false,
                    backend: false,
                    negative: false,
                    connection: false,
                },
                ctxFlags: {
                    includeCard: ctxDefaults.includeCard !== false,
                    includePersona: ctxDefaults.includePersona !== false,
                    includeLore: Boolean(ctxDefaults.includeLore),
                    includeLastMsgs: Boolean(ctxDefaults.includeLastMsgs),
                    lastMsgsCount: Math.max(1, Math.min(STUDIO_MAX_LAST_MSGS, Number(ctxDefaults.lastMsgsCount) || 6)),
                },
                rewriteBackend: settings.studioRewriteBackend === 'custom' ? 'custom' : 'chat',
                rewriteModel: settings.studioRewriteModel || settings.promptGenModel || '',
                rewriteModelsList: [],
                rewritePresetRuleId: '',
                inflightSlots: [],
                rewriting: false,
                editingCustomTplId: null,
                tplFormOpen: false,
            });
        }
        return draftByChat.get(chatKey);
    }

    function getChatMetadata() {
        const ctx = getContext();
        if (!ctx.chatMetadata || typeof ctx.chatMetadata !== 'object') {
            ctx.chatMetadata = {};
        }
        return ctx.chatMetadata;
    }

    function saveChatMetadata() {
        const ctx = getContext();
        if (typeof ctx.saveMetadataDebounced === 'function') ctx.saveMetadataDebounced();
        else if (typeof ctx.saveMetadata === 'function') ctx.saveMetadata();
    }

    function getChatItems() {
        const meta = getChatMetadata();
        if (!Array.isArray(meta[STUDIO_META_KEY])) meta[STUDIO_META_KEY] = [];
        return meta[STUDIO_META_KEY];
    }

    function setChatItems(items) {
        const meta = getChatMetadata();
        meta[STUDIO_META_KEY] = items;
        saveChatMetadata();
    }

    function getExtraRefs() {
        const meta = getChatMetadata();
        if (!Array.isArray(meta[STUDIO_REFS_META_KEY])) meta[STUDIO_REFS_META_KEY] = [];
        return meta[STUDIO_REFS_META_KEY];
    }

    function setExtraRefs(refs) {
        const meta = getChatMetadata();
        meta[STUDIO_REFS_META_KEY] = refs;
        saveChatMetadata();
    }

    function getCustomTemplates() {
        const settings = getSettings();
        if (!Array.isArray(settings.studioCustomTemplates)) settings.studioCustomTemplates = [];
        return settings.studioCustomTemplates;
    }

    function saveCustomTemplates(list) {
        const settings = getSettings();
        settings.studioCustomTemplates = list;
        saveSettings();
    }

    function getRecentRefs() {
        const list = readJsonStorage(STUDIO_RECENT_REFS_KEY, []);
        return Array.isArray(list) ? list : [];
    }

    function pushRecentRef(path, name) {
        if (!path) return;
        const list = getRecentRefs().filter(r => r && r.path !== path);
        list.unshift({ path, name: String(name || 'Реф').trim(), at: Date.now() });
        writeJsonStorage(STUDIO_RECENT_REFS_KEY, list.slice(0, 24));
    }

    function stashLateResult(chatKey, item) {
        const stash = readJsonStorage(STUDIO_LATE_STASH_KEY, {});
        if (!Array.isArray(stash[chatKey])) stash[chatKey] = [];
        stash[chatKey].push(item);
        writeJsonStorage(STUDIO_LATE_STASH_KEY, stash);
    }

    function consumeLateResults(chatKey) {
        if (!chatKey) return 0;
        const stash = readJsonStorage(STUDIO_LATE_STASH_KEY, {});
        const pending = stash[chatKey];
        if (!Array.isArray(pending) || !pending.length) return 0;
        const { items, added } = mergeLateResults(getChatItems(), pending);
        setChatItems(items);
        delete stash[chatKey];
        writeJsonStorage(STUDIO_LATE_STASH_KEY, stash);
        if (added > 0) {
            notify.info(`Готовы отложенные картинки Студии: +${added}`);
        }
        return added;
    }

    function getSubjectCatalog() {
        if (typeof deps.getSubjects === 'function') {
            return deps.getSubjects();
        }
        const ctx = getContext();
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
            characters.push({ id: 'char', key: ch.avatar || ch.name, name: ch.name || 'Персонаж', kind: 'char' });
        }

        const userName = ctx.name1 || 'Юзер';
        characters.push({ id: 'user', key: 'user', name: userName, kind: 'user' });

        // Enabled NPCs from haruspics settings
        for (const npc of settings.npcReferences || []) {
            if (!npc || npc.enabled === false || !npc.name) continue;
            characters.push({
                id: `npc:${npc.id || npc.name}`,
                key: npc.id || npc.name,
                name: npc.name,
                kind: 'npc',
            });
        }

        return {
            chatKey: getActiveChatKey(),
            chatTitle,
            isGroup,
            characters,
            locations: [],
        };
    }

    function getSelectedWhoNamesAndLoc(draft, catalog) {
        const whoNames = [];
        let locObj = null;
        const selectedKinds = new Set();

        for (const ch of catalog.characters || []) {
            if (draft.who.has(ch.id)) {
                whoNames.push(ch.name);
                selectedKinds.add(ch.kind);
            }
        }
        for (const loc of catalog.locations || []) {
            if (draft.who.has(`loc:${loc.id}`) && !locObj) {
                locObj = loc;
            }
        }
        return { whoNames, locObj, selectedKinds };
    }

    async function uploadDataUrlToDisk(dataUrl, folder = 'haruspics-studio', prefix = 'iig') {
        let finalDataUrl = dataUrl;
        if (finalDataUrl && !finalDataUrl.startsWith('data:') && /^https?:\/\//i.test(finalDataUrl)) {
            const resp = await fetch(finalDataUrl);
            const blob = await resp.blob();
            finalDataUrl = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });
        }
        const match = String(finalDataUrl || '').match(/^data:image\/([a-z0-9+.-]+);base64,(.+)$/i);
        if (!match) throw new Error('Некорректный формат изображения');
        const format = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase();
        const base64Data = match[2];
        const ts = new Date().toISOString().replace(/[:.]/g, '-');
        const filename = `${prefix}_${ts}_${Math.random().toString(36).slice(2, 6)}`;

        if (typeof deps.uploadImage === 'function') {
            return deps.uploadImage(base64Data, format, folder, filename);
        }

        const ctx = getContext();
        const resp = await fetch('/api/images/upload', {
            method: 'POST',
            headers: typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : { 'Content-Type': 'application/json' },
            body: JSON.stringify({ image: base64Data, format, ch_name: folder, filename }),
        });
        if (!resp.ok) {
            const err = await resp.json().catch(() => ({}));
            throw new Error(err.error || `Ошибка сохранения картинки (${resp.status})`);
        }
        const json = await resp.json();
        if (!json?.path) throw new Error('Сервер не вернул путь файла');
        return String(json.path);
    }

    async function deleteFileFromDisk(filePath) {
        if (!filePath) return false;
        if (typeof deps.deleteImage === 'function') {
            return Boolean(await deps.deleteImage(filePath));
        }
        try {
            const ctx = getContext();
            const resp = await fetch('/api/images/delete', {
                method: 'POST',
                headers: typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : { 'Content-Type': 'application/json' },
                body: JSON.stringify({ path: String(filePath).replace(/\\/g, '/').replace(/^\/+/, '') }),
            });
            return resp.ok;
        } catch (err) {
            log('WARN', `Studio delete failed for ${filePath}: ${err.message}`);
            return false;
        }
    }

    function countAllReferences(filePath, ignoreStudioItemId = null) {
        if (!filePath) return 0;
        let count = 0;
        if (typeof deps.countImageReferences === 'function') {
            count += Number(deps.countImageReferences(filePath)) || 0;
        }
        const norm = String(filePath).replace(/\\/g, '/').replace(/^\/+/, '');
        for (const it of getChatItems()) {
            if (ignoreStudioItemId && it.id === ignoreStudioItemId) continue;
            if (String(it.path || '').replace(/\\/g, '/').replace(/^\/+/, '') === norm) count += 1;
        }
        for (const ref of getExtraRefs()) {
            if (String(ref.path || '').replace(/\\/g, '/').replace(/^\/+/, '') === norm) count += 1;
        }
        return count;
    }

    // ============================================================
    // SESSION STYLE & EFFECTIVE PROMPT HELPERS
    // ============================================================

    function resolveSessionStyle() {
        const settings = getSettings();
        if (sessionStyleId === 'none') {
            return { stylePrompt: '', styleActive: false, label: 'Без стиля' };
        }
        if (sessionStyleId === 'settings') {
            const built = typeof deps.buildEffectiveStyle === 'function'
                ? deps.buildEffectiveStyle('')
                : String(settings.defaultStyle || '');
            return {
                stylePrompt: built,
                styleActive: Boolean(String(built || '').trim()),
                label: 'Как в настройках',
            };
        }
        const found = (settings.styleGalleryItems || []).find(s => s && s.id === sessionStyleId);
        if (found) {
            return {
                stylePrompt: String(found.prompt || ''),
                styleActive: Boolean(String(found.prompt || '').trim()),
                label: found.name || 'Стиль',
            };
        }
        return { stylePrompt: '', styleActive: false, label: 'Как в настройках' };
    }

    function resolveEffectiveNegative() {
        if (sessionNegative.trim()) return sessionNegative.trim();
        if (typeof deps.getEffectiveNegativePrompt === 'function') {
            return String(deps.getEffectiveNegativePrompt('') || '');
        }
        const settings = getSettings();
        return String(settings.novelaiNegativePrompt || settings.naisteraNegativePrompt || '');
    }

    // ============================================================
    // REWRITER PIPELINE
    // ============================================================

    async function runRewrite(chatKey = currentChatKey) {
        const draft = getDraft(chatKey);
        if (draft.rewriting) return null;
        const settings = getSettings();
        const caps = getProviderCapabilities(settings, deps);
        const catalog = getSubjectCatalog();
        const { whoNames, locObj } = getSelectedWhoNamesAndLoc(draft, catalog);
        const extraRefs = getExtraRefs().filter(r => r.on);

        draft.rewriting = true;
        renderControlsOnly();

        try {
            let ctxData = {};
            if (typeof deps.getRewriteContext === 'function') {
                ctxData = await deps.getRewriteContext({
                    includeCard: draft.ctxFlags.includeCard,
                    includePersona: draft.ctxFlags.includePersona,
                    includeLore: draft.ctxFlags.includeLore,
                    includeLastMsgs: draft.ctxFlags.includeLastMsgs,
                    lastMsgsCount: draft.ctxFlags.lastMsgsCount,
                    selectedIds: Array.from(draft.who),
                    idea: draft.idea,
                    presetRuleId: draft.rewritePresetRuleId,
                });
            } else {
                // Lightweight built-in fallback using SillyTavern context
                const ctx = getContext();
                if (draft.ctxFlags.includeCard && ctx.characterId !== undefined && ctx.characters?.[ctx.characterId]) {
                    const ch = ctx.characters[ctx.characterId];
                    ctxData.cardsText = [ch.name, ch.description, ch.personality, ch.scenario].filter(Boolean).join('\n');
                }
                if (draft.ctxFlags.includePersona && ctx.persona) {
                    ctxData.personaText = String(ctx.persona);
                }
                if (draft.ctxFlags.includeLastMsgs && Array.isArray(ctx.chat)) {
                    const recent = ctx.chat
                        .filter(m => m && !m.is_system)
                        .slice(-draft.ctxFlags.lastMsgsCount)
                        .map(m => `${m.name || (m.is_user ? 'User' : 'Bot')}: ${truncateText(String(m.mes || '').replace(/<[^>]+>/g, ''), 1500)}`);
                    ctxData.messagesText = recent.join('\n');
                }
            }

            let outfitDescriptions = [];
            if (typeof deps.collectSubjectRefs === 'function') {
                try {
                    const sub = await deps.collectSubjectRefs(Array.from(draft.who), { supportsImageRefs: caps.supportsImageRefs });
                    outfitDescriptions = sub?.outfitDescriptions || [];
                } catch (_) { /* optional */ }
            }

            const { styleActive } = resolveSessionStyle();
            const messages = buildRewriterMessages({
                idea: draft.idea,
                whoNames,
                locName: locObj?.name || '',
                locDesc: locObj?.description || '',
                extraRefNames: extraRefs.map(r => r.name).filter(Boolean),
                outfitDescriptions,
                contextBlocks: ctxData,
                presetRules: ctxData.presetRules || '',
                styleActive,
                promptFormat: caps.promptFormat,
            });

            const invokeRewrite = async (maxTokens) => {
                if (draft.rewriteBackend === 'custom' && typeof deps.rewriteWithCustomApi === 'function') {
                    return deps.rewriteWithCustomApi({
                        system: messages.system,
                        user: messages.user,
                        model: draft.rewriteModel,
                        maxTokens,
                    });
                }
                if (typeof deps.rewriteWithChatModel === 'function') {
                    return deps.rewriteWithChatModel({
                        system: messages.system,
                        user: messages.user,
                        maxTokens,
                    });
                }
                const ctx = getContext();
                if (typeof ctx.generateRaw === 'function') {
                    return ctx.generateRaw({
                        prompt: messages.user,
                        systemPrompt: messages.system,
                    });
                }
                throw new Error('Не найден обработчик переделки промпта (generateRaw / rewriteWithChatModel).');
            };

            let rawOutput = '';
            try {
                rawOutput = await invokeRewrite(8192);
            } catch (firstErr) {
                const msg = String(firstErr?.message || firstErr || '');
                if (/max_tokens|max_completion_tokens|token|400/i.test(msg)) {
                    log('WARN', 'Studio rewrite 8192 maxTokens rejected, retrying with 4096');
                    rawOutput = await invokeRewrite(4096);
                } else {
                    throw firstErr;
                }
            }

            const cleaned = cleanRewriterOutput(rawOutput);
            if (!cleaned.ok) {
                notify.warning(cleaned.error);
                return null;
            }

            // Guard against chat switch during async rewrite
            if (getActiveChatKey() !== chatKey) {
                log('INFO', 'Studio rewrite finished for background chat; stored in its draft');
            }
            draft.prompt = cleaned.prompt;
            if (isOpen && currentChatKey === chatKey) {
                renderControlsOnly();
            }
            return cleaned.prompt;
        } catch (err) {
            notify.error(`Ошибка переделки: ${err.message || err}`);
            log('ERROR', 'Studio rewrite error:', err);
            return null;
        } finally {
            draft.rewriting = false;
            if (isOpen && currentChatKey === chatKey) renderControlsOnly();
        }
    }

    // ============================================================
    // GENERATION & EDIT PIPELINE
    // ============================================================

    async function collectStudioRefData(selectedWhoIds, caps, editSourceDataUrl = null) {
        let base = {};
        if (typeof deps.collectSubjectRefs === 'function') {
            base = await deps.collectSubjectRefs(selectedWhoIds, { supportsImageRefs: caps.supportsImageRefs });
        }

        const extraRefs = [];
        if (caps.supportsImageRefs) {
            for (const r of getExtraRefs().filter(x => x.on && x.path)) {
                try {
                    const dataUrl = await compressImageToJpegDataUrl(r.path, 1024, 0.85);
                    if (dataUrl) {
                        const base64 = dataUrl.split(',')[1] || '';
                        extraRefs.push({
                            data: base64,
                            mimeType: 'image/jpeg',
                            name: r.name || 'Extra ref',
                            type: 'reference',
                        });
                    }
                } catch (err) {
                    log('WARN', `Failed loading extra ref ${r.path}: ${err.message}`);
                }
            }
        } else {
            for (const r of getExtraRefs().filter(x => x.on && r.name)) {
                extraRefs.push({ data: null, name: r.name, type: 'reference' });
            }
        }

        let editSource = null;
        if (editSourceDataUrl && caps.supportsImageRefs) {
            const compressed = await compressImageToJpegDataUrl(editSourceDataUrl, 1280, 0.88);
            if (compressed) {
                editSource = {
                    data: compressed.split(',')[1] || '',
                    mimeType: 'image/jpeg',
                    name: 'Base image to edit',
                    type: 'edit',
                };
            }
        }

        return assemblePrioritizedRefs({
            editSource,
            charFace: base.charFace || null,
            userFace: base.userFace || null,
            outfitRefs: base.outfitRefs || [],
            npcRefs: base.npcRefs || [],
            extraRefs,
            locationRef: base.locationRef || null,
            textOnlyClothing: base.textOnlyClothing || [],
            textDirectives: base.textDirectives || [],
            personTags: base.personTags || [],
            people: base.people || [],
            supportsImageRefs: caps.supportsImageRefs,
            maxRefs: STUDIO_MAX_REFS,
        });
    }

    async function runGeneration({
        promptOverride = null,
        ideaOverride = null,
        whoOverride = null,
        arOverride = null,
        batchOverride = null,
        editSourcePath = null,
        editInstruction = null,
    } = {}) {
        const chatKey = currentChatKey || getActiveChatKey();
        if (!chatKey) {
            notify.info('Открой чат, чтобы рисовать в Студии.');
            return [];
        }
        const draft = getDraft(chatKey);
        const settings = getSettings();
        const caps = getProviderCapabilities(settings, deps);

        let finalPrompt = promptOverride !== null
            ? String(promptOverride).trim()
            : (draft.rawMode ? String(draft.idea).trim() : String(draft.prompt).trim());

        if (!finalPrompt && !draft.rawMode && draft.idea.trim()) {
            const rewritten = await runRewrite(chatKey);
            if (!rewritten) return [];
            finalPrompt = rewritten;
        }
        if (!finalPrompt) {
            notify.warning('Напиши идею или готовый промпт перед генерацией.');
            return [];
        }

        const batchCount = Math.max(1, Math.min(STUDIO_MAX_BATCH, Number(batchOverride ?? draft.batch) || 1));
        const selectedWho = Array.isArray(whoOverride) ? whoOverride : Array.from(draft.who);
        const ar = arOverride || draft.ar || '1:1';
        const { stylePrompt } = resolveSessionStyle();
        const negativePrompt = resolveEffectiveNegative();
        const imageSize = caps.supportsResolution ? (settings.imageSize || '1K') : undefined;
        const quality = caps.supportsQuality ? sessionQuality : undefined;
        const modelBadge = [
            caps.model || caps.providerLabel,
            caps.supportsQuality ? quality : (caps.supportsResolution ? imageSize : ''),
        ].filter(Boolean).join(' · ');

        const abortController = new AbortController();
        activeAbortByChat.set(chatKey, abortController);
        busyByChat.set(chatKey, (busyByChat.get(chatKey) || 0) + batchCount);

        const slotIds = Array.from({ length: batchCount }, (_, i) => makeUid(`slot${i}`));
        for (const sid of slotIds) {
            draft.inflightSlots.push({ id: sid, ar, status: 'Подготовка рефов…' });
        }
        if (isOpen && currentChatKey === chatKey) renderAll();

        let refData;
        try {
            refData = await collectStudioRefData(selectedWho, caps, editSourcePath);
        } catch (err) {
            for (const sid of slotIds) {
                const idx = draft.inflightSlots.findIndex(s => s.id === sid);
                if (idx >= 0) draft.inflightSlots.splice(idx, 1);
            }
            busyByChat.set(chatKey, Math.max(0, (busyByChat.get(chatKey) || 0) - batchCount));
            if (isOpen && currentChatKey === chatKey) renderAll();
            notify.error(`Не удалось собрать референсы: ${err.message || err}`);
            return [];
        }

        const folderName = (() => {
            const ctx = getContext();
            const ch = ctx.characterId !== undefined ? ctx.characters?.[ctx.characterId]?.name : '';
            return ch ? `${ch}` : 'haruspics-studio';
        })();

        const jobs = slotIds.map(async (sid) => {
            const setSlotStatus = (st) => {
                const slot = draft.inflightSlots.find(s => s.id === sid);
                if (slot) slot.status = st;
                if (isOpen && currentChatKey === chatKey) renderGalleryOnly();
            };
            try {
                const resultDataUrl = await deps.generateImageWithRetry(
                    finalPrompt,
                    stylePrompt,
                    setSlotStatus,
                    {
                        refData,
                        negativePrompt,
                        aspectRatio: ar,
                        imageSize,
                        quality,
                        keepAspectRatio: true,
                        signal: abortController.signal,
                        noChatImages: true,
                    },
                );

                // Reject accidental video payloads
                if (typeof resultDataUrl === 'string' && /^data:video\//i.test(resultDataUrl)) {
                    throw new Error('Видео-ответ не поддерживается в Студии.');
                }

                setSlotStatus('Сохранение…');
                const savedPath = await uploadDataUrlToDisk(resultDataUrl, folderName, 'iig');

                // Seed 480px JPEG thumbnail directly from in-memory dataUrl (zero re-download!)
                try {
                    const thumb = await compressImageToJpegDataUrl(resultDataUrl, 480, 0.8);
                    if (thumb) await thumbCache.put(savedPath, thumb, chatKey);
                } catch (_) { /* best effort */ }

                const item = {
                    id: makeUid('img'),
                    path: savedPath,
                    prompt: finalPrompt,
                    idea: editInstruction
                        ? `🪄 ${editInstruction}`
                        : String(ideaOverride !== null ? ideaOverride : draft.idea || '').trim(),
                    ar,
                    who: [...selectedWho],
                    at: Date.now(),
                    sent: false,
                    model: modelBadge,
                    style: stylePrompt,
                    negativePrompt,
                    imageSize: imageSize || '',
                    quality: quality || '',
                    hidden: false,
                };

                if (getActiveChatKey() === chatKey) {
                    freshItemIds.add(item.id);
                    const nextItems = [item, ...getChatItems()];
                    setChatItems(nextItems);
                } else {
                    stashLateResult(chatKey, item);
                }
                return item;
            } finally {
                const idx = draft.inflightSlots.findIndex(s => s.id === sid);
                if (idx >= 0) draft.inflightSlots.splice(idx, 1);
                busyByChat.set(chatKey, Math.max(0, (busyByChat.get(chatKey) || 0) - 1));
                if (isOpen && currentChatKey === chatKey) renderAll();
            }
        });

        const settled = await Promise.allSettled(jobs);
        if (activeAbortByChat.get(chatKey) === abortController) {
            activeAbortByChat.delete(chatKey);
        }

        const created = [];
        let errors = 0;
        for (const res of settled) {
            if (res.status === 'fulfilled' && res.value) {
                created.push(res.value);
            } else if (res.status === 'rejected') {
                if (res.reason?.name !== 'AbortError') {
                    errors += 1;
                    log('ERROR', 'Studio generation slot failed:', res.reason);
                }
            }
        }
        if (errors > 0) {
            notify.error(`Не удалось сгенерировать ${errors} из ${batchCount} картинок.`);
        }
        if (isOpen && currentChatKey === chatKey) renderAll();
        return created;
    }

    function abortCurrentChat() {
        const ctrl = activeAbortByChat.get(currentChatKey);
        if (ctrl) {
            ctrl.abort();
            activeAbortByChat.delete(currentChatKey);
            notify.info('Генерация остановлена.');
        }
    }

    // ============================================================
    // SEND TO CHAT / REF SLOT / DELETE / BULK / CLEANUP ACTIONS
    // ============================================================

    async function sendItemToChat(item, mode = 'new') {
        const ctx = getContext();
        const chat = ctx.chat;
        if (!Array.isArray(chat)) {
            notify.error('Чат недоступен.');
            return false;
        }

        const tagHtml = buildStudioImageTag({
            prompt: item.prompt,
            style: item.style || '',
            aspectRatio: item.ar || '1:1',
            imageSize: item.imageSize || '',
            quality: item.quality || '',
            negativePrompt: item.negativePrompt || '',
            imagePath: item.path,
        });

        let targetIndex = -1;
        if (mode === 'append') {
            for (let i = chat.length - 1; i >= 0; i--) {
                if (chat[i] && !chat[i].is_user && !chat[i].is_system) {
                    targetIndex = i;
                    break;
                }
            }
            if (targetIndex === -1) mode = 'new';
        }

        if (mode === 'append' && targetIndex >= 0) {
            const msg = chat[targetIndex];
            const sep = msg.mes && !msg.mes.endsWith('\n') ? '\n\n' : '';
            msg.mes = `${msg.mes || ''}${sep}${tagHtml}`;
            if (Array.isArray(msg.swipes) && typeof msg.swipe_id === 'number' && msg.swipes[msg.swipe_id] !== undefined) {
                msg.swipes[msg.swipe_id] = msg.mes;
            }
            if (typeof ctx.updateMessageBlock === 'function') {
                ctx.updateMessageBlock(targetIndex, msg);
            }
        } else {
            const charObj = ctx.characterId !== undefined ? ctx.characters?.[ctx.characterId] : null;
            const newMsg = {
                name: charObj?.name || 'Studio',
                is_user: false,
                is_system: false,
                send_date: Date.now(),
                mes: tagHtml,
                extra: { studio: true },
            };
            if (ctx.groupId && charObj?.avatar) {
                newMsg.force_avatar = `/characters/${encodeURIComponent(charObj.avatar)}`;
            }
            chat.push(newMsg);
            targetIndex = chat.length - 1;
            if (typeof ctx.addOneMessage === 'function') {
                ctx.addOneMessage(newMsg);
            }
        }

        if (typeof ctx.saveChat === 'function') await ctx.saveChat();
        deps.onChatImageInserted?.(targetIndex);

        const items = getChatItems().map(it => it.id === item.id ? { ...it, sent: true } : it);
        setChatItems(items);
        notify.success(mode === 'append' ? 'Картинка добавлена к последнему сообщению.' : 'Картинка отправлена новым сообщением.');
        renderGalleryOnly();
        return true;
    }

    async function safeDeleteItem(item, { skipConfirm = false } = {}) {
        const settings = getSettings();
        const ctx = getContext();
        const inChat = isPathInChat(item.path, ctx.chat || []);

        if (!skipConfirm && settings.studioConfirmDelete !== false) {
            const decision = await openDeleteConfirmDialog({
                count: 1,
                inChatCount: inChat ? 1 : 0,
            });
            if (!decision.confirmed) return false;
            if (decision.dontAskAgain) {
                settings.studioConfirmDelete = false;
                saveSettings();
            }
        }

        const chatKeyAtStart = currentChatKey;
        const remaining = getChatItems().filter(it => it.id !== item.id);
        setChatItems(remaining);

        const refCount = countAllReferences(item.path, item.id);
        if (canDeleteImageFile(item.path, { inChat, refCount })) {
            await deleteFileFromDisk(item.path);
            await thumbCache.remove(item.path);
        }
        if (isOpen && currentChatKey === chatKeyAtStart) renderGalleryOnly();
        return true;
    }

    function showUndoBulkDeleteToast(removedItems, chatKeyAtDelete) {
        if (typeof document === 'undefined') return;
        document.querySelectorAll('.iig-studio-toast').forEach(el => el.remove());

        let undone = false;
        let finalized = false;
        const ctx = getContext();

        const finalizeDiskDelete = async () => {
            if (undone || finalized) return;
            finalized = true;
            toast.remove();
            for (const item of removedItems) {
                const inChat = isPathInChat(item.path, ctx.chat || []);
                const refCount = countAllReferences(item.path, item.id);
                if (canDeleteImageFile(item.path, { inChat, refCount })) {
                    await deleteFileFromDisk(item.path);
                    await thumbCache.remove(item.path);
                }
            }
        };

        const toast = document.createElement('div');
        toast.className = 'iig-studio-toast';
        toast.innerHTML = `
            <span>Удалено картинок: ${removedItems.length}</span>
            <button type="button" class="iig-studio-btn iig-studio-btn--sm iig-studio-btn--primary" data-act="undo">Отменить (8с)</button>
        `;
        toast.querySelector('[data-act="undo"]').addEventListener('click', () => {
            if (finalized) return;
            undone = true;
            clearTimeout(timer8s);
            clearTimeout(timer15s);
            toast.remove();
            if (getActiveChatKey() === chatKeyAtDelete) {
                const { items } = mergeLateResults(getChatItems(), removedItems);
                setChatItems(items);
                if (isOpen && currentChatKey === chatKeyAtDelete) renderGalleryOnly();
                notify.info('Удаление отменено.');
            }
        });
        document.body.appendChild(toast);

        const timer8s = setTimeout(finalizeDiskDelete, 8000);
        const timer15s = setTimeout(finalizeDiskDelete, 15000);
    }

    async function handleAddExtraRefFromFiles(fileList) {
        const files = Array.from(fileList || []).filter(f => f && /^image\//i.test(f.type || 'image/'));
        if (!files.length) return;
        const chatKeyAtStart = currentChatKey;

        for (const file of files) {
            let label = file.name.replace(/\.[^.]+$/, '') || 'Свой реф';
            if (files.length === 1 && typeof window !== 'undefined' && typeof window.prompt === 'function') {
                const entered = window.prompt('Подпись рефа (например: поза, кот, его куртка):', label);
                if (entered === null) return;
                if (entered.trim()) label = entered.trim();
            }
            try {
                const jpegUrl = await compressImageToJpegDataUrl(file, 1024, 0.85);
                const savedPath = await uploadDataUrlToDisk(jpegUrl, 'haruspics-studio-refs', 'ref');
                if (getActiveChatKey() !== chatKeyAtStart) {
                    // Chat changed mid-upload: delete orphaned file cleanly
                    await deleteFileFromDisk(savedPath);
                    return;
                }
                const next = [...getExtraRefs(), { id: makeUid('ref'), path: savedPath, name: label, on: true, lib: false }];
                setExtraRefs(next);
                pushRecentRef(savedPath, label);
            } catch (err) {
                notify.error(`Не удалось добавить реф: ${err.message || err}`);
            }
        }
        if (isOpen && currentChatKey === chatKeyAtStart) renderControlsOnly();
    }

    async function handleAddExtraRefFromClipboard() {
        if (typeof navigator === 'undefined' || !navigator.clipboard?.read) {
            notify.warning('Чтение картинок из буфера недоступно по HTTP или в этом браузере. Используй «Из файла».');
            return;
        }
        try {
            const items = await navigator.clipboard.read();
            const imageFiles = [];
            for (const item of items) {
                const imgType = item.types.find(t => t.startsWith('image/'));
                if (imgType) {
                    const blob = await item.getType(imgType);
                    imageFiles.push(new File([blob], 'буфер.png', { type: imgType }));
                }
            }
            if (!imageFiles.length) {
                notify.info('В буфере обмена не найдено изображение.');
                return;
            }
            await handleAddExtraRefFromFiles(imageFiles);
        } catch (err) {
            notify.warning('Браузер заблокировал доступ к буферу (часто на HTTP). Загрузи картинку через «Из файла».');
            log('WARN', 'Clipboard read failed:', err);
        }
    }

    // ============================================================
    // NESTED DIALOGS
    // ============================================================

    function closeActiveDialog() {
        if (activeDialogBackdrop) {
            activeDialogBackdrop.remove();
            activeDialogBackdrop = null;
        }
    }

    function openStudioDialog({ title, wide = false, renderBody }) {
        closeActiveDialog();
        const backdrop = document.createElement('div');
        backdrop.className = 'iig-studio-dialog-backdrop';
        backdrop.addEventListener('pointerdown', e => e.stopPropagation());
        backdrop.addEventListener('mousedown', e => e.stopPropagation());
        backdrop.addEventListener('click', e => {
            e.stopPropagation();
            if (e.target === backdrop) closeActiveDialog();
        });

        const dlg = document.createElement('div');
        dlg.className = `iig-studio-dialog${wide ? ' iig-studio-dialog--wide' : ''}`;
        dlg.innerHTML = `<h3>${escapeHtml(title)}</h3>`;
        const contentWrap = document.createElement('div');
        contentWrap.className = 'iig-studio-section';
        dlg.appendChild(contentWrap);
        backdrop.appendChild(dlg);
        document.body.appendChild(backdrop);
        activeDialogBackdrop = backdrop;

        renderBody(contentWrap, closeActiveDialog);
        return backdrop;
    }

    function openSendToChatDialog(item) {
        openStudioDialog({
            title: 'Отправить картинку в чат',
            renderBody(wrap, close) {
                wrap.innerHTML = `
                    <p class="iig-studio-hint">Картинка вставится с полным тегом <code>data-iig-instruction</code>, чтобы в чате работали перегенерация и просмотр.</p>
                    <div class="iig-studio-dialog-actions">
                        <button type="button" class="iig-studio-btn" data-act="cancel">Отмена</button>
                        <button type="button" class="iig-studio-btn" data-act="append">В последнее сообщение бота</button>
                        <button type="button" class="iig-studio-btn iig-studio-btn--primary" data-act="new">Новым сообщением</button>
                    </div>
                `;
                wrap.querySelector('[data-act="cancel"]').addEventListener('click', close);
                wrap.querySelector('[data-act="append"]').addEventListener('click', async () => {
                    close();
                    await sendItemToChat(item, 'append');
                });
                wrap.querySelector('[data-act="new"]').addEventListener('click', async () => {
                    close();
                    await sendItemToChat(item, 'new');
                });
            },
        });
    }

    function openEditDialog(item) {
        openStudioDialog({
            title: 'Правка картинки по рефу',
            renderBody(wrap, close) {
                wrap.innerHTML = `
                    <div class="iig-studio-hint">Модель получит эту картинку как первый референс и изменит только запрошенную деталь.</div>
                    <div class="iig-studio-chips" data-edit-chips>
                        ${EDIT_QUICK_CHIPS.map(ch => `<button type="button" class="iig-studio-chip" data-chip="${escapeHtml(ch)}">${escapeHtml(ch)}</button>`).join('')}
                    </div>
                    <textarea rows="3" placeholder="Что изменить? Например: сделай ночь, добавь лёгкую улыбку, убери очки…" data-edit-input></textarea>
                    <div class="iig-studio-dialog-actions">
                        <button type="button" class="iig-studio-btn" data-act="cancel">Отмена</button>
                        <button type="button" class="iig-studio-btn iig-studio-btn--primary" data-act="go">Применить правку</button>
                    </div>
                `;
                const ta = wrap.querySelector('[data-edit-input]');
                wrap.querySelectorAll('[data-chip]').forEach(btn => {
                    btn.addEventListener('click', () => {
                        const chip = btn.dataset.chip;
                        ta.value = ta.value.trim() ? `${ta.value.trim()}, ${chip}` : chip;
                        ta.focus();
                    });
                });
                wrap.querySelector('[data-act="cancel"]').addEventListener('click', close);
                wrap.querySelector('[data-act="go"]').addEventListener('click', async () => {
                    const editText = ta.value.trim();
                    if (!editText) {
                        notify.warning('Опиши, что именно нужно изменить.');
                        return;
                    }
                    close();
                    const fullEditPrompt = buildEditPrompt(editText, item.prompt);
                    await runGeneration({
                        promptOverride: fullEditPrompt,
                        ideaOverride: null,
                        whoOverride: Array.isArray(item.who) ? item.who : [],
                        arOverride: item.ar || '1:1',
                        batchOverride: 1,
                        editSourcePath: item.path,
                        editInstruction: editText,
                    });
                });
                setTimeout(() => ta.focus(), 20);
            },
        });
    }

    function openMakeRefDialog(item) {
        const slots = typeof deps.getRefSlots === 'function'
            ? deps.getRefSlots()
            : [
                { id: 'char', label: 'Аватар / реф персонажа', kind: 'char' },
                { id: 'user', label: 'Аватар / реф персоны', kind: 'user' },
                { id: 'wardrobe:char', label: 'В гардероб персонажа (одежда)', kind: 'wardrobe' },
                { id: 'wardrobe:user', label: 'В гардероб персоны (одежда)', kind: 'wardrobe' },
                { id: 'style', label: 'Превью в галерее стилей', kind: 'style' },
            ];

        openStudioDialog({
            title: 'Сделать рефом',
            renderBody(wrap, close) {
                wrap.innerHTML = `
                    <div class="iig-studio-hint">Картинка сожмётся до 768px JPEG для быстрого использования в референсах.</div>
                    <div class="iig-studio-section" data-slot-list>
                        ${slots.map(s => `
                            <button type="button" class="iig-studio-btn" style="justify-content:space-between;" data-slot="${escapeHtml(s.id)}">
                                <span>${escapeHtml(s.label)}</span>
                                ${s.currentName ? `<span class="iig-studio-hint">${escapeHtml(s.currentName)}</span>` : ''}
                            </button>
                        `).join('')}
                    </div>
                    <div class="iig-studio-dialog-actions">
                        <button type="button" class="iig-studio-btn" data-act="cancel">Закрыть</button>
                    </div>
                `;
                wrap.querySelector('[data-act="cancel"]').addEventListener('click', close);
                wrap.querySelectorAll('[data-slot]').forEach(btn => {
                    btn.addEventListener('click', async () => {
                        const slotId = btn.dataset.slot;
                        try {
                            const jpeg768 = await compressImageToJpegDataUrl(item.path, 768, 0.8);
                            if (typeof deps.assignRefSlot === 'function') {
                                await deps.assignRefSlot(slotId, jpeg768, { item, path: item.path });
                                pushRecentRef(item.path, item.idea || 'Реф');
                                notify.success('Референс обновлён.');
                            } else {
                                pushRecentRef(item.path, item.idea || 'Реф');
                                notify.info('Добавлено в недавние рефы Студии.');
                            }
                            close();
                            renderControlsOnly();
                        } catch (err) {
                            notify.error(`Не удалось сохранить реф: ${err.message || err}`);
                        }
                    });
                });
            },
        });
    }

    function openDeleteConfirmDialog({ count = 1, inChatCount = 0 }) {
        return new Promise(resolve => {
            openStudioDialog({
                title: count === 1 ? 'Удалить картинку?' : `Удалить выбранные (${count})?`,
                renderBody(wrap, close) {
                    const note = inChatCount > 0
                        ? `Из них ${inChatCount} есть в чате — они уберутся только из списка Студии, файлы на диске останутся.`
                        : 'Файлы, которые нигде больше не используются (чат, гардероб, рефы), будут удалены с диска.';
                    wrap.innerHTML = `
                        <p class="iig-studio-hint">${escapeHtml(note)}</p>
                        <label class="iig-studio-check">
                            <input type="checkbox" data-dont-ask> Больше не предупреждать
                        </label>
                        <div class="iig-studio-dialog-actions">
                            <button type="button" class="iig-studio-btn" data-act="cancel">Отмена</button>
                            <button type="button" class="iig-studio-btn iig-studio-btn--danger" data-act="ok">Удалить</button>
                        </div>
                    `;
                    const chk = wrap.querySelector('[data-dont-ask]');
                    wrap.querySelector('[data-act="cancel"]').addEventListener('click', () => {
                        close();
                        resolve({ confirmed: false, dontAskAgain: false });
                    });
                    wrap.querySelector('[data-act="ok"]').addEventListener('click', () => {
                        close();
                        resolve({ confirmed: true, dontAskAgain: Boolean(chk.checked) });
                    });
                },
            });
        });
    }

    async function openDiskCleanupDialog() {
        openStudioDialog({
            title: 'Уборка диска Студии',
            wide: true,
            renderBody(wrap, close) {
                wrap.innerHTML = `<div class="iig-studio-hint">Сканируем файлы картинок…</div>`;
                (async () => {
                    try {
                        let diskFiles = [];
                        if (typeof deps.listDiskImages === 'function') {
                            diskFiles = await deps.listDiskImages();
                        } else {
                            const ctx = getContext();
                            const resp = await fetch('/api/images/list', {
                                method: 'POST',
                                headers: typeof ctx.getRequestHeaders === 'function' ? ctx.getRequestHeaders() : { 'Content-Type': 'application/json' },
                                body: JSON.stringify({ folder: 'haruspics-studio' }),
                            });
                            if (resp.ok) {
                                const list = await resp.json().catch(() => []);
                                diskFiles = Array.isArray(list) ? list : [];
                            }
                        }

                        const referenced = new Set();
                        for (const it of getChatItems()) if (it.path) referenced.add(it.path);
                        for (const ref of getExtraRefs()) if (ref.path) referenced.add(ref.path);
                        const stash = readJsonStorage(STUDIO_LATE_STASH_KEY, {});
                        for (const arr of Object.values(stash)) {
                            for (const it of arr || []) if (it?.path) referenced.add(it.path);
                        }
                        const ctx = getContext();
                        for (const msg of ctx.chat || []) {
                            const matches = String(msg?.mes || '').match(/user\/images\/[^\s"'<>]+/g) || [];
                            for (const m of matches) referenced.add(m);
                        }

                        const orphans = scanOrphanStudioFiles(diskFiles, referenced);
                        if (!orphans.length) {
                            wrap.innerHTML = `
                                <div class="iig-studio-hint">Ничейных картинок Студии не найдено — всё чисто!</div>
                                <div class="iig-studio-dialog-actions">
                                    <button type="button" class="iig-studio-btn iig-studio-btn--primary" data-act="close">Закрыть</button>
                                </div>
                            `;
                            wrap.querySelector('[data-act="close"]').addEventListener('click', close);
                            return;
                        }

                        const selected = new Set(orphans.map(o => o.path));
                        const renderCleanup = () => {
                            wrap.innerHTML = `
                                <div class="iig-studio-hint">Найдено неиспользуемых файлов: ${orphans.length}. Выбрано: ${selected.size}.</div>
                                <div class="iig-studio-cleanup-list">
                                    ${orphans.map(o => `
                                        <div class="iig-studio-cleanup-item${selected.has(o.path) ? ' is-selected' : ''}" data-path="${escapeHtml(o.path)}">
                                            <img src="/${escapeHtml(o.path)}" loading="lazy" alt="">
                                            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(o.path)}">${escapeHtml(o.name)}</span>
                                            <span class="iig-studio-hint">${escapeHtml(o.month)}</span>
                                        </div>
                                    `).join('')}
                                </div>
                                <div class="iig-studio-dialog-actions">
                                    <button type="button" class="iig-studio-btn" data-act="close">Отмена</button>
                                    <button type="button" class="iig-studio-btn iig-studio-btn--danger" data-act="del" ${selected.size ? '' : 'disabled'}>Удалить выбранные (${selected.size})</button>
                                </div>
                            `;
                            wrap.querySelectorAll('[data-path]').forEach(card => {
                                card.addEventListener('click', () => {
                                    const p = card.dataset.path;
                                    if (selected.has(p)) selected.delete(p);
                                    else selected.add(p);
                                    renderCleanup();
                                });
                            });
                            wrap.querySelector('[data-act="close"]').addEventListener('click', close);
                            wrap.querySelector('[data-act="del"]').addEventListener('click', async () => {
                                let deleted = 0;
                                for (const p of Array.from(selected)) {
                                    if (await deleteFileFromDisk(p)) {
                                        await thumbCache.remove(p);
                                        deleted += 1;
                                    }
                                }
                                notify.success(`Удалено файлов: ${deleted}`);
                                close();
                            });
                        };
                        renderCleanup();
                    } catch (err) {
                        wrap.innerHTML = `
                            <div class="iig-studio-warn">Не удалось просканировать диск: ${escapeHtml(err.message || err)}</div>
                            <div class="iig-studio-dialog-actions"><button type="button" class="iig-studio-btn" data-act="close">Закрыть</button></div>
                        `;
                        wrap.querySelector('[data-act="close"]').addEventListener('click', close);
                    }
                })();
            },
        });
    }

    function openLightbox(src, caption = '') {
        if (typeof deps.openImageViewer === 'function') {
            deps.openImageViewer(src, caption);
            return;
        }
        closeLightbox();
        const lb = document.createElement('div');
        lb.className = 'iig-studio-lightbox';
        lb.innerHTML = `
            <img src="${escapeHtml(src)}" alt="">
            <div class="iig-studio-lightbox-bar">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(caption || extractFileName(src))}</span>
                <a class="iig-studio-btn iig-studio-btn--sm" href="${escapeHtml(src)}" download="${escapeHtml(extractFileName(src))}">Скачать</a>
                <button type="button" class="iig-studio-btn iig-studio-btn--sm" data-act="close">Закрыть</button>
            </div>
        `;
        lb.addEventListener('click', e => {
            e.stopPropagation();
            if (e.target === lb) closeLightbox();
        });
        lb.querySelector('[data-act="close"]').addEventListener('click', closeLightbox);
        document.body.appendChild(lb);
        activeLightboxEl = lb;
    }

    function closeLightbox() {
        if (activeLightboxEl) {
            activeLightboxEl.remove();
            activeLightboxEl = null;
        }
    }

    // ============================================================
    // WINDOW GEOMETRY, DRAG & RESIZE
    // ============================================================

    function loadWindowGeometry() {
        const saved = readJsonStorage(STUDIO_WINDOW_STORAGE_KEY, {});
        const mobile = isMobileViewport();
        const clamped = clampWindowGeometry(saved, {
            width: typeof window !== 'undefined' ? window.innerWidth : 1280,
            height: typeof window !== 'undefined' ? window.innerHeight : 800,
        });
        if (mobile) clamped.mode = 'modal';
        return clamped;
    }

    function saveWindowGeometry(rect) {
        writeJsonStorage(STUDIO_WINDOW_STORAGE_KEY, rect);
    }

    function applyWindowGeometry(rect) {
        if (!overlayEl || !windowEl) return;
        const mobile = isMobileViewport();
        const mode = mobile ? 'modal' : rect.mode;
        overlayEl.classList.toggle('iig-studio-overlay--mobile', mobile);
        overlayEl.classList.toggle('iig-studio-overlay--float', mode === 'float');
        overlayEl.classList.toggle('iig-studio-overlay--modal', mode === 'modal');

        if (mode === 'float') {
            windowEl.style.left = `${rect.x}px`;
            windowEl.style.top = `${rect.y}px`;
            windowEl.style.right = '';
            windowEl.style.bottom = '';
            windowEl.style.width = `${rect.w}px`;
            windowEl.style.height = `${rect.h}px`;
            windowEl.style.maxWidth = '';
            windowEl.style.maxHeight = '';
        } else {
            windowEl.style.left = '';
            windowEl.style.top = '';
            windowEl.style.right = '';
            windowEl.style.bottom = '';
            windowEl.style.width = '';
            windowEl.style.height = '';
            windowEl.style.maxWidth = '';
            windowEl.style.maxHeight = '';
        }

        const modeBtn = windowEl.querySelector('[data-act="toggle-mode"]');
        if (modeBtn) {
            modeBtn.hidden = mobile;
            modeBtn.textContent = mode === 'float' ? '⤢' : '⤡';
            modeBtn.title = mode === 'float' ? 'На весь экран' : 'Плавающее окно';
        }
    }

    function handleWindowResize() {
        if (!isOpen || !overlayEl || !windowEl) return;
        applyWindowGeometry(loadWindowGeometry());
    }

    function bindWindowDragAndResize() {
        if (!windowEl) return;
        const header = windowEl.querySelector('.iig-studio-header');
        if (header) {
            let dragState = null;
            header.addEventListener('pointerdown', (e) => {
                if (e.target.closest('button')) return;
                if (!overlayEl.classList.contains('iig-studio-overlay--float')) return;
                const rect = windowEl.getBoundingClientRect();
                dragState = {
                    pointerId: e.pointerId,
                    offsetX: e.clientX - rect.left,
                    offsetY: e.clientY - rect.top,
                    w: rect.width,
                    h: rect.height,
                };
                header.classList.add('is-dragging');
                try { header.setPointerCapture(e.pointerId); } catch (_) {}
            });
            header.addEventListener('pointermove', (e) => {
                if (!dragState || e.pointerId !== dragState.pointerId) return;
                const next = clampWindowGeometry({
                    mode: 'float',
                    x: e.clientX - dragState.offsetX,
                    y: e.clientY - dragState.offsetY,
                    w: dragState.w,
                    h: dragState.h,
                }, { width: window.innerWidth, height: window.innerHeight });
                windowEl.style.left = `${next.x}px`;
                windowEl.style.top = `${next.y}px`;
            });
            const endDrag = (e) => {
                if (!dragState || e.pointerId !== dragState.pointerId) return;
                header.classList.remove('is-dragging');
                try { header.releasePointerCapture(e.pointerId); } catch (_) {}
                const rect = windowEl.getBoundingClientRect();
                const saved = clampWindowGeometry({
                    mode: 'float',
                    x: rect.left,
                    y: rect.top,
                    w: rect.width,
                    h: rect.height,
                }, { width: window.innerWidth, height: window.innerHeight });
                saveWindowGeometry(saved);
                dragState = null;
            };
            header.addEventListener('pointerup', endDrag);
            header.addEventListener('pointercancel', endDrag);
        }

        if (typeof ResizeObserver === 'function') {
            resizeObserver?.disconnect();
            resizeObserver = new ResizeObserver(() => {
                if (!isOpen || !overlayEl?.classList.contains('iig-studio-overlay--float')) return;
                const rect = windowEl.getBoundingClientRect();
                if (rect.width < 100 || rect.height < 100) return;
                const saved = clampWindowGeometry({
                    mode: 'float',
                    x: rect.left,
                    y: rect.top,
                    w: rect.width,
                    h: rect.height,
                }, { width: window.innerWidth, height: window.innerHeight });
                saveWindowGeometry(saved);
            });
            resizeObserver.observe(windowEl);
        }
    }

    // ============================================================
    // DOM MOUNTING & RENDERING
    // ============================================================

    function handleGlobalKeydown(e) {
        if (!isOpen || e.key !== 'Escape') return;
        if (activeDialogBackdrop) {
            e.preventDefault();
            e.stopPropagation();
            closeActiveDialog();
            return;
        }
        const hostLightbox = document.getElementById('iig-image-viewer');
        if (activeLightboxEl) {
            e.preventDefault();
            e.stopPropagation();
            closeLightbox();
            return;
        }
        if (hostLightbox && hostLightbox.style.display !== 'none' && hostLightbox.isConnected) {
            return; // Let host lightbox handle Escape first
        }
        const isModal = overlayEl?.classList.contains('iig-studio-overlay--modal');
        const focusInside = Boolean(windowEl && windowEl.contains(document.activeElement));
        if (isModal || focusInside) {
            e.preventDefault();
            e.stopPropagation();
            close();
        }
    }

    function ensureDomMounted() {
        if (overlayEl && overlayEl.isConnected) return;
        if (typeof document === 'undefined') return;

        overlayEl = document.createElement('div');
        overlayEl.id = 'iig-studio-overlay';
        overlayEl.dataset.iigStudio = 'true';
        overlayEl.dataset.stSkipGroup = 'true';
        overlayEl.hidden = true;

        overlayEl.innerHTML = `
            <div class="iig-studio-window" id="iig-studio-window" tabindex="-1">
                <div class="iig-studio-header">
                    <div class="iig-studio-title-wrap">
                        <span class="iig-studio-title">🎨 Студия</span>
                        <span class="iig-studio-subtitle" data-studio-subtitle></span>
                    </div>
                    <div class="iig-studio-header-actions">
                        <button type="button" class="iig-studio-icon-btn" data-act="cleanup" title="Уборка диска">
                            <i class="fa-solid fa-broom"></i>
                        </button>
                        <button type="button" class="iig-studio-icon-btn" data-act="toggle-mode" title="На весь экран">⤢</button>
                        <button type="button" class="iig-studio-icon-btn" data-act="close" title="Закрыть">×</button>
                    </div>
                </div>
                <div class="iig-studio-body">
                    <div class="iig-studio-left" data-studio-left></div>
                    <div class="iig-studio-right" data-studio-right></div>
                </div>
            </div>
        `;

        windowEl = overlayEl.querySelector('#iig-studio-window');

        // Event & focus isolation so ST drawers/popups don't close underneath
        for (const ev of ['pointerdown', 'mousedown', 'touchstart', 'click', 'keydown']) {
            windowEl.addEventListener(ev, (e) => e.stopPropagation());
        }
        overlayEl.addEventListener('click', (e) => {
            if (e.target === overlayEl && overlayEl.classList.contains('iig-studio-overlay--modal')) {
                close();
            }
        });

        windowEl.querySelector('[data-act="close"]').addEventListener('click', close);
        windowEl.querySelector('[data-act="cleanup"]').addEventListener('click', openDiskCleanupDialog);
        windowEl.querySelector('[data-act="toggle-mode"]').addEventListener('click', () => {
            const current = loadWindowGeometry();
            const nextMode = overlayEl.classList.contains('iig-studio-overlay--float') ? 'modal' : 'float';
            const next = clampWindowGeometry({ ...current, mode: nextMode }, {
                width: window.innerWidth,
                height: window.innerHeight,
            });
            saveWindowGeometry(next);
            applyWindowGeometry(next);
        });

        document.body.appendChild(overlayEl);
        bindWindowDragAndResize();

        if (typeof window !== 'undefined') {
            window.addEventListener('keydown', handleGlobalKeydown, true);
            window.addEventListener('resize', handleWindowResize, { passive: true });
        }
    }

    function applyTemplateSelection(tpl, { isCustom = false } = {}) {
        const draft = getDraft();
        const catalog = getSubjectCatalog();

        if (!isCustom) {
            draft.taskId = tpl.id;
            if (tpl.id === 'free') {
                draft.who.clear();
            } else if (Array.isArray(tpl.who) && tpl.who.length) {
                draft.who.clear();
                for (const key of tpl.who) {
                    if (key === 'char') {
                        const firstChar = (catalog.characters || []).find(c => c.kind === 'char' || c.kind === 'group');
                        if (firstChar) draft.who.add(firstChar.id);
                    } else if (key === 'user') {
                        const u = (catalog.characters || []).find(c => c.kind === 'user');
                        if (u) draft.who.add(u.id);
                    } else if (key === 'loc:0' && catalog.locations?.[0]) {
                        draft.who.add(`loc:${catalog.locations[0].id}`);
                    }
                }
            }
            if (tpl.enableLastMsgs) {
                draft.ctxFlags.includeLastMsgs = true;
            }
        } else {
            draft.taskId = `custom:${tpl.id}`;
        }

        if (tpl.ar) draft.ar = tpl.ar;

        const { whoNames, locObj } = getSelectedWhoNamesAndLoc(draft, catalog);
        const newFill = tpl.idea ? renderTemplateText(tpl.idea, { whoNames, locName: locObj?.name || '' }) : '';
        const res = applyTemplateSubstitution(draft.idea, draft.lastFill, newFill);
        draft.idea = res.idea;
        draft.lastFill = res.lastFill;
        draft.undo.push(draft.idea);
        renderControlsOnly();
    }

    function updateTemplatePlaceholdersOnSubjectChange() {
        const draft = getDraft();
        if (!draft.lastFill) return;
        const catalog = getSubjectCatalog();
        const built = BUILT_IN_TEMPLATES.find(t => t.id === draft.taskId);
        const custom = draft.taskId.startsWith('custom:')
            ? getCustomTemplates().find(t => `custom:${t.id}` === draft.taskId)
            : null;
        const tpl = built || custom;
        if (!tpl?.idea) return;

        const { whoNames, locObj } = getSelectedWhoNamesAndLoc(draft, catalog);
        const newFill = renderTemplateText(tpl.idea, { whoNames, locName: locObj?.name || '' });
        const res = applyTemplateSubstitution(draft.idea, draft.lastFill, newFill);
        draft.idea = res.idea;
        draft.lastFill = res.lastFill;
        draft.undo.push(draft.idea);
    }

    function renderControlsOnly() {
        if (!windowEl) return;
        const left = windowEl.querySelector('[data-studio-left]');
        if (!left) return;

        const draft = getDraft();
        const settings = getSettings();
        const caps = getProviderCapabilities(settings, deps);
        const catalog = getSubjectCatalog();
        const { whoNames, locObj, selectedKinds } = getSelectedWhoNamesAndLoc(draft, catalog);
        const extraRefs = getExtraRefs();
        const customTemplates = getCustomTemplates();
        const recentRefs = getRecentRefs();
        const activeStyle = resolveSessionStyle();

        // Keep ar valid for current provider
        if (!caps.allowedAspectRatios.includes(draft.ar)) {
            draft.ar = caps.allowedAspectRatios[0];
        }

        const subtitleEl = windowEl.querySelector('[data-studio-subtitle]');
        if (subtitleEl) subtitleEl.textContent = catalog.chatTitle || '';

        const isBusy = (busyByChat.get(currentChatKey) || 0) > 0;
        const activeExtraCount = extraRefs.filter(r => r.on).length;
        const subjectSummary = caps.supportsImageRefs
            ? `В кадре: ${whoNames.length ? whoNames.join(', ') : 'никого не выбрано'}${locObj ? ` · локация: ${locObj.name}` : ''}${activeExtraCount ? ` · +${activeExtraCount} реф.` : ''} (макс. ${STUDIO_MAX_REFS} рефов, активная одежда/причёски/макияж подключаются автоматически)`
            : `Текстовый режим (${caps.providerLabel}): внешность, одежда и локация передаются текстом/тегами.`;

        const ctxSummary = [
            draft.ctxFlags.includeCard ? 'Карточка' : '',
            draft.ctxFlags.includePersona ? 'Персона' : '',
            draft.ctxFlags.includeLore ? 'Лор' : '',
            draft.ctxFlags.includeLastMsgs ? `Сообщ. (${draft.ctxFlags.lastMsgsCount})` : '',
        ].filter(Boolean).join(', ') || 'выключен';

        const presetRuleInfo = typeof deps.getPresetRuleOptions === 'function'
            ? deps.getPresetRuleOptions()
            : null;
        const presetRulesList = Array.isArray(presetRuleInfo?.options) ? presetRuleInfo.options : [];
        const activePresetName = String(presetRuleInfo?.presetName || '');
        if (activePresetName && !draft.rewritePresetRuleId) {
            const remembered = settings.studioPresetRuleByName?.[activePresetName];
            if (remembered) draft.rewritePresetRuleId = remembered;
        }

        const diagnostics = getContextDiagnostics({
            ctxFlags: draft.ctxFlags,
            selectedKinds,
            hasPresetRules: presetRuleInfo ? Boolean(presetRuleInfo.hasAutoRules || draft.rewritePresetRuleId) : true,
            locationHasNoText: Boolean(locObj && !locObj.description && locObj.imagePath),
        });

        const connSummary = [
            caps.providerLabel,
            caps.model || 'модель не задана',
            caps.supportsQuality ? sessionQuality : (caps.supportsResolution ? (settings.imageSize || '1K') : ''),
        ].filter(Boolean).join(' · ');

        const costSummary = buildRequestSummary({
            rawMode: draft.rawMode,
            rewriteBackend: draft.rewriteBackend,
            batchCount: draft.batch,
            hasExistingPrompt: Boolean(draft.prompt.trim()),
            providerLabel: caps.providerLabel,
        });

        const styleOptions = [
            `<option value="settings"${sessionStyleId === 'settings' ? ' selected' : ''}>Как в настройках</option>`,
            `<option value="none"${sessionStyleId === 'none' ? ' selected' : ''}>Без стиля</option>`,
            ...(settings.styleGalleryItems || []).map(st =>
                `<option value="${escapeHtml(st.id)}"${sessionStyleId === st.id ? ' selected' : ''}>${escapeHtml(st.name || st.id)}</option>`
            ),
        ].join('');

        left.innerHTML = `
            <!-- 1. TASK TEMPLATES -->
            <div class="iig-studio-section">
                <div class="iig-studio-section-head">
                    <span class="iig-studio-label">Что рисуем</span>
                    <button type="button" class="iig-studio-btn iig-studio-btn--sm" data-act="toggle-my-tpls">
                        Мои шаблоны (${customTemplates.length}) ${draft.folds.myTemplates ? '▾' : '▸'}
                    </button>
                </div>
                <div class="iig-studio-chips">
                    ${BUILT_IN_TEMPLATES.map(t => `
                        <button type="button" class="iig-studio-chip${draft.taskId === t.id ? ' is-active' : ''}" data-tpl-id="${escapeHtml(t.id)}">${escapeHtml(t.label)}</button>
                    `).join('')}
                </div>
                <div class="iig-studio-fold" ${draft.folds.myTemplates ? '' : 'hidden'}>
                    <div class="iig-studio-fold-body">
                        ${customTemplates.length ? customTemplates.map(ct => `
                            <div class="iig-studio-tpl-item">
                                <span class="iig-studio-tpl-name" data-apply-custom="${escapeHtml(ct.id)}" title="${escapeHtml(ct.idea)}">${escapeHtml(ct.label)}${ct.ar ? ` · ${escapeHtml(ct.ar)}` : ''}</span>
                                <button type="button" class="iig-studio-ref-act" data-edit-custom="${escapeHtml(ct.id)}" title="Редактировать">✎</button>
                                <button type="button" class="iig-studio-ref-act" data-del-custom="${escapeHtml(ct.id)}" title="Удалить">×</button>
                            </div>
                        `).join('') : '<div class="iig-studio-hint">Пока нет своих шаблонов.</div>'}
                        <div class="iig-studio-row">
                            <button type="button" class="iig-studio-btn iig-studio-btn--sm" data-act="new-custom-tpl">＋ Новый шаблон</button>
                        </div>
                        ${draft.tplFormOpen ? renderCustomTemplateFormHtml(draft, customTemplates) : ''}
                    </div>
                </div>
            </div>

            <!-- 2. SUBJECTS & EXTRA REFS -->
            <div class="iig-studio-section">
                <div class="iig-studio-section-head">
                    <span class="iig-studio-label">Кто и где в кадре</span>
                </div>
                <div class="iig-studio-chips">
                    ${(catalog.characters || []).map(ch => `
                        <button type="button" class="iig-studio-chip${draft.who.has(ch.id) ? ' is-active' : ''}" data-who-id="${escapeHtml(ch.id)}">${escapeHtml(ch.name)}</button>
                    `).join('')}
                    ${(catalog.locations || []).map(loc => `
                        <button type="button" class="iig-studio-chip${draft.who.has(`loc:${loc.id}`) ? ' is-active' : ''}" data-who-id="loc:${escapeHtml(loc.id)}">📍 ${escapeHtml(loc.name)}</button>
                    `).join('')}
                    <div class="iig-studio-popover-wrap">
                        <button type="button" class="iig-studio-chip iig-studio-chip--dashed" data-act="toggle-ref-popover">＋ Свой реф</button>
                        ${activePopoverOpen ? `
                            <div class="iig-studio-popover" data-ref-popover>
                                <button type="button" class="iig-studio-btn iig-studio-btn--sm" data-act="ref-file">📁 Из файла</button>
                                <button type="button" class="iig-studio-btn iig-studio-btn--sm" data-act="ref-clip">📋 Из буфера</button>
                                ${recentRefs.length ? `
                                    <div class="iig-studio-hint">Недавние:</div>
                                    <div class="iig-studio-recent-strip">
                                        ${recentRefs.slice(0, 12).map((rr, idx) => {
                                            const thumbSrc = sanitizeStudioImagePath(rr.path);
                                            return thumbSrc ? `
                                            <button type="button" class="iig-studio-recent-thumb" data-recent-ref="${idx}" title="${escapeHtml(rr.name)}">
                                                <img src="${escapeHtml(thumbSrc)}" alt="">
                                            </button>` : '';
                                        }).join('')}
                                    </div>
                                ` : ''}
                            </div>
                        ` : ''}
                    </div>
                    <input type="file" accept="image/*" multiple hidden data-ref-file-input>
                </div>
                ${extraRefs.length ? `
                    <div class="iig-studio-chips">
                        ${extraRefs.map(r => {
                            const refSrc = sanitizeStudioImagePath(r.path);
                            return `
                            <span class="iig-studio-ref-chip${r.on ? ' is-active' : ''}" data-extra-ref="${escapeHtml(r.id)}">
                                ${refSrc ? `<img src="${escapeHtml(refSrc)}" data-toggle-extra="${escapeHtml(r.id)}" alt="">` : ''}
                                <span class="iig-studio-ref-name" data-toggle-extra="${escapeHtml(r.id)}" title="${escapeHtml(r.name)}">${escapeHtml(r.name)}</span>
                                <button type="button" class="iig-studio-ref-act" data-rename-extra="${escapeHtml(r.id)}" title="Переименовать">✎</button>
                                <button type="button" class="iig-studio-ref-act" data-del-extra="${escapeHtml(r.id)}" title="Удалить">×</button>
                            </span>`;
                        }).join('')}
                    </div>
                ` : ''}
                <div class="iig-studio-hint">${escapeHtml(subjectSummary)}</div>
            </div>

            <!-- 3. IDEA + TOOLBAR -->
            <div class="iig-studio-section">
                <div class="iig-studio-section-head">
                    <span class="iig-studio-label">Идея</span>
                    <div class="iig-studio-row">
                        <button type="button" class="iig-studio-icon-btn" data-act="undo" title="Отменить" ${draft.undo.canUndo() ? '' : 'disabled'}>↶</button>
                        <button type="button" class="iig-studio-icon-btn" data-act="redo" title="Повторить" ${draft.undo.canRedo() ? '' : 'disabled'}>↷</button>
                        <button type="button" class="iig-studio-icon-btn" data-act="clear-idea" title="Очистить" ${draft.idea ? '' : 'disabled'}>✕</button>
                        <button type="button" class="iig-studio-icon-btn" data-act="save-idea-tpl" title="Сохранить как шаблон" ${draft.idea.trim() ? '' : 'disabled'}><i class="fa-solid fa-bookmark"></i></button>
                    </div>
                </div>
                <textarea rows="3" data-idea-input placeholder="Опиши сцену на русском или английском…">${escapeHtml(draft.idea)}</textarea>
            </div>

            <!-- 4. RAW / DIRECT TOGGLE -->
            <div class="iig-studio-section">
                <label class="iig-studio-check">
                    <input type="checkbox" data-raw-toggle ${draft.rawMode ? 'checked' : ''}>
                    Без переделки — отправить как есть
                </label>
                ${draft.rawMode ? `
                    <div class="iig-studio-warn">
                        Правила пресета и переделка пропустятся. Опиши одежду, позу, ракурс и фон вручную, чтобы модель не копировала фон с референса.
                    </div>
                ` : ''}
            </div>

            <!-- 5. REWRITE BLOCK -->
            <div class="iig-studio-section" ${draft.rawMode ? 'hidden' : ''}>
                <div class="iig-studio-fold">
                    <button type="button" class="iig-studio-fold-head" data-fold="context">
                        <span>Контекст для переделки</span>
                        <span class="iig-studio-fold-badge">${escapeHtml(ctxSummary)}</span>
                    </button>
                    <div class="iig-studio-fold-body" ${draft.folds.context ? '' : 'hidden'}>
                        <div class="iig-studio-row">
                            <label class="iig-studio-check"><input type="checkbox" data-ctx="includeCard" ${draft.ctxFlags.includeCard ? 'checked' : ''}> Карточка бота</label>
                            <label class="iig-studio-check"><input type="checkbox" data-ctx="includePersona" ${draft.ctxFlags.includePersona ? 'checked' : ''}> Персона</label>
                            <label class="iig-studio-check"><input type="checkbox" data-ctx="includeLore" ${draft.ctxFlags.includeLore ? 'checked' : ''}> Лорбуки</label>
                        </div>
                        <div class="iig-studio-row">
                            <label class="iig-studio-check"><input type="checkbox" data-ctx="includeLastMsgs" ${draft.ctxFlags.includeLastMsgs ? 'checked' : ''}> Последние сообщения:</label>
                            <input type="number" min="1" max="${STUDIO_MAX_LAST_MSGS}" style="width:74px;" data-ctx-count value="${draft.ctxFlags.lastMsgsCount}">
                        </div>
                        ${diagnostics.length ? `<div class="iig-studio-warn">${diagnostics.map(w => `• ${escapeHtml(w)}`).join('<br>')}</div>` : ''}
                    </div>
                </div>

                ${presetRulesList.length ? `
                    <div class="iig-studio-field">
                        <span class="iig-studio-label">Правила для картинок из пресета</span>
                        <select data-preset-rule-select>
                            <option value=""${!draft.rewritePresetRuleId ? ' selected' : ''}>Авто</option>
                            ${presetRulesList.map(opt => `
                                <option value="${escapeHtml(opt.id)}"${draft.rewritePresetRuleId === opt.id ? ' selected' : ''}>${opt.enabled ? '●' : '○'} ${escapeHtml(opt.name)}</option>
                            `).join('')}
                        </select>
                    </div>
                ` : ''}

                <div class="iig-studio-fold">
                    <button type="button" class="iig-studio-fold-head" data-fold="backend">
                        <span>Чем переделывать</span>
                        <span class="iig-studio-fold-badge">${draft.rewriteBackend === 'custom' ? escapeHtml(draft.rewriteModel || 'Своё подключение') : 'Модель чата'}</span>
                    </button>
                    <div class="iig-studio-fold-body" ${draft.folds.backend ? '' : 'hidden'}>
                        <div class="iig-studio-segmented">
                            <button type="button" class="${draft.rewriteBackend === 'chat' ? 'is-active' : ''}" data-rw-backend="chat">Модель чата</button>
                            <button type="button" class="${draft.rewriteBackend === 'custom' ? 'is-active' : ''}" data-rw-backend="custom">Своё подключение</button>
                        </div>
                        ${draft.rewriteBackend === 'custom' ? `
                            <div class="iig-studio-row">
                                <input type="text" style="flex:1;" data-rw-model placeholder="Имя текстовой модели (берётся API из настроек промптов)" value="${escapeHtml(draft.rewriteModel)}">
                                <button type="button" class="iig-studio-icon-btn" data-act="fetch-rw-models" title="Загрузить список моделей">🔄</button>
                            </div>
                            ${draft.rewriteModelsList.length ? `
                                <select data-rw-model-select>
                                    <option value="">— Выбрать из списка —</option>
                                    ${draft.rewriteModelsList.map(m => `<option value="${escapeHtml(m)}"${m === draft.rewriteModel ? ' selected' : ''}>${escapeHtml(m)}</option>`).join('')}
                                </select>
                            ` : ''}
                        ` : '<div class="iig-studio-hint">Используется активная модель чата через generateRaw (только текст).</div>'}
                    </div>
                </div>

                <button type="button" class="iig-studio-btn" data-act="rewrite" ${draft.rewriting ? 'disabled' : ''}>
                    ${draft.rewriting ? '⏳ Переделываю…' : '✨ Переделать по пресету'}
                </button>

                <div class="iig-studio-field">
                    <span class="iig-studio-label">Готовый промпт (${caps.promptFormat === 'novelai' ? 'теги для NovelAI' : 'естественный английский'})</span>
                    <textarea rows="3" data-prompt-input placeholder="${caps.promptFormat === 'novelai' ? '1girl, warm light, detailed eyes, ...' : 'Detailed English scene description...'}">${escapeHtml(draft.prompt)}</textarea>
                </div>
            </div>

            <!-- 6. GENERATION CONTROLS -->
            <div class="iig-studio-section">
                <div class="iig-studio-grid-3">
                    <div class="iig-studio-field">
                        <span class="iig-studio-label">Стиль (сессия)</span>
                        <select data-style-select>${styleOptions}</select>
                    </div>
                    <div class="iig-studio-field">
                        <span class="iig-studio-label">Формат</span>
                        <select data-ar-select>
                            ${caps.allowedAspectRatios.map(r => `<option value="${r}"${draft.ar === r ? ' selected' : ''}>${r}</option>`).join('')}
                        </select>
                    </div>
                    <div class="iig-studio-field">
                        <span class="iig-studio-label">Кол-во</span>
                        <div class="iig-studio-segmented">
                            ${[1, 2, 4].map(n => `<button type="button" class="${draft.batch === n ? 'is-active' : ''}" data-batch="${n}">${n}</button>`).join('')}
                        </div>
                    </div>
                </div>

                ${caps.supportsQuality ? `
                    <div class="iig-studio-field">
                        <span class="iig-studio-label">Качество (GPT Image)</span>
                        <div class="iig-studio-segmented">
                            ${GPT_IMAGE_QUALITIES.map(q => `<button type="button" class="${sessionQuality === q ? 'is-active' : ''}" data-quality="${q}">${q}</button>`).join('')}
                        </div>
                    </div>
                ` : ''}

                ${caps.supportsResolution ? `
                    <div class="iig-studio-field">
                        <span class="iig-studio-label">Разрешение</span>
                        <div class="iig-studio-segmented">
                            ${IMAGE_RESOLUTIONS.map(sz => `<button type="button" class="${(settings.imageSize || '1K') === sz ? 'is-active' : ''}" data-res="${sz}">${sz}</button>`).join('')}
                        </div>
                    </div>
                ` : ''}

                <!-- Optional Negative Prompt quick override -->
                <div class="iig-studio-fold">
                    <button type="button" class="iig-studio-fold-head" data-fold="negative">
                        <span>Негативный промпт (переопределение)</span>
                        <span class="iig-studio-fold-badge">${sessionNegative.trim() ? 'свой' : 'из настроек'}</span>
                    </button>
                    <div class="iig-studio-fold-body" ${draft.folds.negative ? '' : 'hidden'}>
                        <textarea rows="2" data-neg-input placeholder="Оставь пустым, чтобы использовать негатив из настроек…">${escapeHtml(sessionNegative)}</textarea>
                    </div>
                </div>

                <!-- Quick API Preset Switcher Fold -->
                <div class="iig-studio-fold">
                    <button type="button" class="iig-studio-fold-head" data-fold="connection">
                        <span>Подключение · картинки</span>
                        <span class="iig-studio-fold-badge">${escapeHtml(connSummary)}</span>
                    </button>
                    <div class="iig-studio-fold-body" ${draft.folds.connection ? '' : 'hidden'}>
                        ${(settings.apiPresets || []).length ? `
                            <div class="iig-studio-field">
                                <span class="iig-studio-label">Быстрый пресет API</span>
                                <select data-api-preset-select>
                                    <option value="">— Текущие настройки —</option>
                                    ${settings.apiPresets.map(p => `<option value="${escapeHtml(p.id)}"${settings.activePresetId === p.id ? ' selected' : ''}>${escapeHtml(p.name || p.model || p.id)}</option>`).join('')}
                                </select>
                            </div>
                        ` : '<div class="iig-studio-hint">Сохранённых пресетов API пока нет — настраиваются в панели расширения.</div>'}
                        <div class="iig-studio-hint">
                            Провайдер: <b>${escapeHtml(caps.providerLabel)}</b> · Модель: <b>${escapeHtml(caps.model || '—')}</b> · Рефы и правка: <b>${caps.supportsImageRefs ? 'да' : 'только текст'}</b>
                        </div>
                        ${typeof deps.openSettingsPanel === 'function' ? `<button type="button" class="iig-studio-btn iig-studio-btn--sm" data-act="open-settings">Открыть настройки API</button>` : ''}
                    </div>
                </div>
            </div>

            <!-- 7. PRIMARY RUN ROW -->
            <div class="iig-studio-section">
                <div class="iig-studio-run-row">
                    <button type="button" class="iig-studio-btn iig-studio-btn--primary iig-studio-btn--full" data-act="generate" ${draft.rewriting ? 'disabled' : ''}>
                        🎨 Нарисовать${draft.batch > 1 ? ` (${draft.batch})` : ''}
                    </button>
                    ${isBusy ? `<button type="button" class="iig-studio-btn iig-studio-btn--danger" data-act="abort" title="Остановить генерацию">Стоп</button>` : ''}
                </div>
                <div class="iig-studio-cost">${escapeHtml(costSummary)}</div>
            </div>
        `;

        bindLeftEvents(left, draft, catalog, customTemplates, recentRefs);
    }

    function renderCustomTemplateFormHtml(draft, customTemplates) {
        const editing = draft.editingCustomTplId
            ? customTemplates.find(t => t.id === draft.editingCustomTplId)
            : null;
        const label = editing?.label || '';
        const idea = editing?.idea ?? (draft.editingCustomTplId === '__from_idea__' ? draft.idea : '');
        const ar = editing?.ar || '';
        return `
            <div class="iig-studio-section" style="padding-top:6px;border-top:1px solid var(--iig-st-border);" data-tpl-form>
                <input type="text" data-tpl-label placeholder="Название шаблона" value="${escapeHtml(label)}">
                <div class="iig-studio-chips">
                    <span class="iig-studio-hint">Вставить:</span>
                    <button type="button" class="iig-studio-chip" data-insert-ph="{who}">{who}</button>
                    <button type="button" class="iig-studio-chip" data-insert-ph="{loc}">{loc}</button>
                </div>
                <textarea rows="2" data-tpl-idea placeholder="Текст шаблона, можно с {who} и {loc}…">${escapeHtml(idea)}</textarea>
                <div class="iig-studio-row">
                    <select data-tpl-ar style="flex:1;">
                        <option value="">Формат: не менять</option>
                        ${CURATED_ASPECT_RATIOS.map(r => `<option value="${r}"${ar === r ? ' selected' : ''}>${r}</option>`).join('')}
                    </select>
                    <button type="button" class="iig-studio-btn iig-studio-btn--sm" data-act="cancel-tpl-form">Отмена</button>
                    <button type="button" class="iig-studio-btn iig-studio-btn--sm iig-studio-btn--primary" data-act="save-tpl-form">Сохранить</button>
                </div>
            </div>
        `;
    }

    function bindLeftEvents(left, draft, catalog, customTemplates, recentRefs) {
        // Built-in templates
        left.querySelectorAll('[data-tpl-id]').forEach(btn => {
            btn.addEventListener('click', () => {
                const tpl = BUILT_IN_TEMPLATES.find(t => t.id === btn.dataset.tplId);
                if (tpl) applyTemplateSelection(tpl, { isCustom: false });
            });
        });

        // Custom templates drawer & CRUD
        left.querySelector('[data-act="toggle-my-tpls"]')?.addEventListener('click', () => {
            draft.folds.myTemplates = !draft.folds.myTemplates;
            renderControlsOnly();
        });
        left.querySelector('[data-act="new-custom-tpl"]')?.addEventListener('click', () => {
            draft.editingCustomTplId = null;
            draft.tplFormOpen = true;
            renderControlsOnly();
        });
        left.querySelectorAll('[data-apply-custom]').forEach(el => {
            el.addEventListener('click', () => {
                const ct = customTemplates.find(t => t.id === el.dataset.applyCustom);
                if (ct) applyTemplateSelection(ct, { isCustom: true });
            });
        });
        left.querySelectorAll('[data-edit-custom]').forEach(btn => {
            btn.addEventListener('click', () => {
                draft.editingCustomTplId = btn.dataset.editCustom;
                draft.tplFormOpen = true;
                renderControlsOnly();
            });
        });
        left.querySelectorAll('[data-del-custom]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.dataset.delCustom;
                const ct = customTemplates.find(t => t.id === id);
                if (!ct) return;
                if (typeof window !== 'undefined' && typeof window.confirm === 'function' && !window.confirm(`Удалить шаблон «${ct.label}»?`)) {
                    return;
                }
                saveCustomTemplates(customTemplates.filter(t => t.id !== id));
                renderControlsOnly();
            });
        });

        const tplForm = left.querySelector('[data-tpl-form]');
        if (tplForm) {
            const labelIn = tplForm.querySelector('[data-tpl-label]');
            const ideaIn = tplForm.querySelector('[data-tpl-idea]');
            const arIn = tplForm.querySelector('[data-tpl-ar]');
            tplForm.querySelectorAll('[data-insert-ph]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const ph = btn.dataset.insertPh;
                    const start = ideaIn.selectionStart ?? ideaIn.value.length;
                    const end = ideaIn.selectionEnd ?? ideaIn.value.length;
                    ideaIn.value = ideaIn.value.slice(0, start) + ph + ideaIn.value.slice(end);
                    ideaIn.focus();
                    ideaIn.selectionStart = ideaIn.selectionEnd = start + ph.length;
                });
            });
            tplForm.querySelector('[data-act="cancel-tpl-form"]')?.addEventListener('click', () => {
                draft.tplFormOpen = false;
                draft.editingCustomTplId = null;
                renderControlsOnly();
            });
            tplForm.querySelector('[data-act="save-tpl-form"]')?.addEventListener('click', () => {
                const editingId = draft.editingCustomTplId && draft.editingCustomTplId !== '__from_idea__'
                    ? draft.editingCustomTplId : null;
                const res = validateCustomTemplate(customTemplates, {
                    label: labelIn.value,
                    idea: ideaIn.value,
                    ar: arIn.value || null,
                }, editingId);
                if (!res.ok) {
                    notify.warning(res.error);
                    return;
                }
                if (editingId) {
                    saveCustomTemplates(customTemplates.map(t => t.id === editingId ? { ...t, ...res.value } : t));
                } else {
                    saveCustomTemplates([...customTemplates, { id: makeUid('tpl'), ...res.value }]);
                }
                draft.tplFormOpen = false;
                draft.editingCustomTplId = null;
                notify.success('Шаблон сохранён.');
                renderControlsOnly();
            });
        }

        // Subjects chips
        left.querySelectorAll('[data-who-id]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.dataset.whoId;
                if (id.startsWith('loc:')) {
                    const wasOn = draft.who.has(id);
                    for (const k of Array.from(draft.who)) {
                        if (k.startsWith('loc:')) draft.who.delete(k);
                    }
                    if (!wasOn) draft.who.add(id);
                } else {
                    if (draft.who.has(id)) draft.who.delete(id);
                    else draft.who.add(id);
                }
                updateTemplatePlaceholdersOnSubjectChange();
                renderControlsOnly();
            });
        });

        // Extra refs popover
        const fileInput = left.querySelector('[data-ref-file-input]');
        left.querySelector('[data-act="toggle-ref-popover"]')?.addEventListener('click', () => {
            activePopoverOpen = !activePopoverOpen;
            renderControlsOnly();
        });
        left.querySelector('[data-act="ref-file"]')?.addEventListener('click', () => {
            activePopoverOpen = false;
            fileInput?.click();
        });
        fileInput?.addEventListener('change', () => handleAddExtraRefFromFiles(fileInput.files));
        left.querySelector('[data-act="ref-clip"]')?.addEventListener('click', async () => {
            activePopoverOpen = false;
            renderControlsOnly();
            await handleAddExtraRefFromClipboard();
        });
        left.querySelectorAll('[data-recent-ref]').forEach(btn => {
            btn.addEventListener('click', () => {
                const rr = recentRefs[Number(btn.dataset.recentRef)];
                activePopoverOpen = false;
                if (rr?.path) {
                    const existing = getExtraRefs();
                    if (!existing.some(e => e.path === rr.path)) {
                        setExtraRefs([...existing, { id: makeUid('ref'), path: rr.path, name: rr.name || 'Реф', on: true, lib: true }]);
                    }
                }
                renderControlsOnly();
            });
        });

        // Extra ref chip actions
        left.querySelectorAll('[data-toggle-extra]').forEach(el => {
            el.addEventListener('click', () => {
                const id = el.dataset.toggleExtra;
                setExtraRefs(getExtraRefs().map(r => r.id === id ? { ...r, on: !r.on } : r));
                renderControlsOnly();
            });
        });
        left.querySelectorAll('[data-rename-extra]').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.dataset.renameExtra;
                const ref = getExtraRefs().find(r => r.id === id);
                if (!ref || typeof window === 'undefined' || typeof window.prompt !== 'function') return;
                const next = window.prompt('Новое название рефа:', ref.name);
                if (next && next.trim()) {
                    setExtraRefs(getExtraRefs().map(r => r.id === id ? { ...r, name: next.trim() } : r));
                    renderControlsOnly();
                }
            });
        });
        left.querySelectorAll('[data-del-extra]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const id = btn.dataset.delExtra;
                const ref = getExtraRefs().find(r => r.id === id);
                setExtraRefs(getExtraRefs().filter(r => r.id !== id));
                if (ref && !ref.lib) {
                    const count = countAllReferences(ref.path);
                    if (count === 0) await deleteFileFromDisk(ref.path);
                }
                renderControlsOnly();
            });
        });

        // Idea input + 500ms debounced Undo stack
        const ideaEl = left.querySelector('[data-idea-input]');
        ideaEl?.addEventListener('input', () => {
            draft.idea = ideaEl.value;
            clearTimeout(undoDebounceTimer);
            undoDebounceTimer = setTimeout(() => {
                draft.undo.push(draft.idea);
                const uBtn = left.querySelector('[data-act="undo"]');
                const rBtn = left.querySelector('[data-act="redo"]');
                if (uBtn) uBtn.disabled = !draft.undo.canUndo();
                if (rBtn) rBtn.disabled = !draft.undo.canRedo();
            }, 500);
        });
        left.querySelector('[data-act="undo"]')?.addEventListener('click', () => {
            const val = draft.undo.undo();
            if (val !== null) {
                draft.idea = val;
                renderControlsOnly();
            }
        });
        left.querySelector('[data-act="redo"]')?.addEventListener('click', () => {
            const val = draft.undo.redo();
            if (val !== null) {
                draft.idea = val;
                renderControlsOnly();
            }
        });
        left.querySelector('[data-act="clear-idea"]')?.addEventListener('click', () => {
            draft.idea = '';
            draft.lastFill = '';
            draft.undo.push('');
            renderControlsOnly();
        });
        left.querySelector('[data-act="save-idea-tpl"]')?.addEventListener('click', () => {
            draft.folds.myTemplates = true;
            draft.editingCustomTplId = '__from_idea__';
            draft.tplFormOpen = true;
            renderControlsOnly();
        });

        // Raw toggle
        left.querySelector('[data-raw-toggle]')?.addEventListener('change', (e) => {
            draft.rawMode = Boolean(e.target.checked);
            renderControlsOnly();
        });

        // Folds
        left.querySelectorAll('[data-fold]').forEach(btn => {
            btn.addEventListener('click', () => {
                const key = btn.dataset.fold;
                draft.folds[key] = !draft.folds[key];
                renderControlsOnly();
            });
        });

        // Context flags
        left.querySelectorAll('[data-ctx]').forEach(chk => {
            chk.addEventListener('change', () => {
                draft.ctxFlags[chk.dataset.ctx] = Boolean(chk.checked);
                const settings = getSettings();
                settings.studioRewriteContext = { ...draft.ctxFlags };
                saveSettings();
                renderControlsOnly();
            });
        });
        left.querySelector('[data-ctx-count]')?.addEventListener('change', (e) => {
            draft.ctxFlags.lastMsgsCount = Math.max(1, Math.min(STUDIO_MAX_LAST_MSGS, Number(e.target.value) || 6));
            const settings = getSettings();
            settings.studioRewriteContext = { ...draft.ctxFlags };
            saveSettings();
            renderControlsOnly();
        });

        // Preset rule selector
        left.querySelector('[data-preset-rule-select]')?.addEventListener('change', (e) => {
            draft.rewritePresetRuleId = e.target.value;
            const info = typeof deps.getPresetRuleOptions === 'function' ? deps.getPresetRuleOptions() : null;
            if (info?.presetName) {
                const settings = getSettings();
                if (!settings.studioPresetRuleByName || typeof settings.studioPresetRuleByName !== 'object') {
                    settings.studioPresetRuleByName = {};
                }
                settings.studioPresetRuleByName[info.presetName] = draft.rewritePresetRuleId;
                saveSettings();
            }
            renderControlsOnly();
        });

        // Rewrite backend
        left.querySelectorAll('[data-rw-backend]').forEach(btn => {
            btn.addEventListener('click', () => {
                draft.rewriteBackend = btn.dataset.rwBackend;
                const settings = getSettings();
                settings.studioRewriteBackend = draft.rewriteBackend;
                saveSettings();
                renderControlsOnly();
            });
        });
        left.querySelector('[data-rw-model]')?.addEventListener('input', (e) => {
            draft.rewriteModel = e.target.value;
            const settings = getSettings();
            settings.studioRewriteModel = draft.rewriteModel;
            saveSettings();
        });
        left.querySelector('[data-rw-model-select]')?.addEventListener('change', (e) => {
            if (e.target.value) {
                draft.rewriteModel = e.target.value;
                const settings = getSettings();
                settings.studioRewriteModel = draft.rewriteModel;
                saveSettings();
                renderControlsOnly();
            }
        });
        left.querySelector('[data-act="fetch-rw-models"]')?.addEventListener('click', async () => {
            if (typeof deps.fetchRewriteModels !== 'function') {
                notify.info('Укажи имя модели вручную или настрой API промптов в расширении.');
                return;
            }
            try {
                draft.rewriteModelsList = await deps.fetchRewriteModels();
                notify.success(`Найдено моделей: ${draft.rewriteModelsList.length}`);
                renderControlsOnly();
            } catch (err) {
                notify.error(`Не удалось загрузить модели: ${err.message || err}`);
            }
        });
        left.querySelector('[data-act="rewrite"]')?.addEventListener('click', () => runRewrite(currentChatKey));
        left.querySelector('[data-prompt-input]')?.addEventListener('input', (e) => {
            draft.prompt = e.target.value;
        });

        // Generation controls
        left.querySelector('[data-style-select]')?.addEventListener('change', (e) => {
            sessionStyleId = e.target.value;
            renderControlsOnly();
        });
        left.querySelector('[data-ar-select]')?.addEventListener('change', (e) => {
            draft.ar = e.target.value;
        });
        left.querySelectorAll('[data-batch]').forEach(btn => {
            btn.addEventListener('click', () => {
                draft.batch = Number(btn.dataset.batch) || 1;
                renderControlsOnly();
            });
        });
        left.querySelectorAll('[data-quality]').forEach(btn => {
            btn.addEventListener('click', () => {
                sessionQuality = btn.dataset.quality;
                renderControlsOnly();
            });
        });
        left.querySelectorAll('[data-res]').forEach(btn => {
            btn.addEventListener('click', () => {
                const settings = getSettings();
                settings.imageSize = btn.dataset.res;
                saveSettings();
                renderControlsOnly();
            });
        });
        left.querySelector('[data-neg-input]')?.addEventListener('input', (e) => {
            sessionNegative = e.target.value;
        });
        left.querySelector('[data-api-preset-select]')?.addEventListener('change', (e) => {
            const presetId = e.target.value;
            if (presetId && typeof deps.loadPreset === 'function') {
                deps.loadPreset(presetId);
                renderAll();
            }
        });
        left.querySelector('[data-act="open-settings"]')?.addEventListener('click', () => {
            deps.openSettingsPanel?.();
        });

        // Run & Abort
        left.querySelector('[data-act="generate"]')?.addEventListener('click', () => runGeneration());
        left.querySelector('[data-act="abort"]')?.addEventListener('click', abortCurrentChat);
    }

    function renderGalleryOnly() {
        if (!windowEl) return;
        const right = windowEl.querySelector('[data-studio-right]');
        if (!right) return;

        const draft = getDraft();
        const settings = getSettings();
        const caps = getProviderCapabilities(settings, deps);
        const ctx = getContext();
        const allRaw = getChatItems();
        const chatMsgs = ctx.chat || [];
        const showBadge = settings.studioShowMetaBadge !== false;

        const hiddenCount = allRaw.filter(it => it.hidden).length;
        const visibleCount = allRaw.length - hiddenCount;
        const hasSent = allRaw.some(it => !it.hidden && isPathInChat(it.path, chatMsgs));
        const hasUnsent = allRaw.some(it => !it.hidden && !isPathInChat(it.path, chatMsgs));
        const resolvedFilter = resolveGalleryFilter(draft.filter, { hasSent, hasUnsent, hiddenCount });
        draft.filter = resolvedFilter.filter;
        const showFilters = resolvedFilter.showFilters;
        const filtered = filterGalleryItems(allRaw, draft.filter, chatMsgs);

        // Fresh items created in this session stay visible above page limit
        const paged = [];
        let nonFreshCount = 0;
        for (const item of filtered) {
            if (freshItemIds.has(item.id) || nonFreshCount < draft.pageSize) {
                paged.push(item);
                if (!freshItemIds.has(item.id)) nonFreshCount += 1;
            }
        }

        const headerMeta = `Результаты · ${visibleCount} картинок${hiddenCount ? ` · скрыто ${hiddenCount}` : ''} · в чат только по кнопке`;

        right.innerHTML = `
            <div class="iig-studio-gallery-head">
                <span class="iig-studio-gallery-meta">${escapeHtml(headerMeta)}</span>
                ${allRaw.length ? `
                    <button type="button" class="iig-studio-btn iig-studio-btn--sm${draft.pickMode ? ' iig-studio-btn--primary' : ''}" data-act="toggle-pick">
                        ${draft.pickMode ? 'Готово' : 'Выбрать'}
                    </button>
                ` : ''}
            </div>

            ${showFilters ? `
                <div class="iig-studio-chips">
                    ${[
                        ['all', 'Все'],
                        ['unsent', 'Не в чате'],
                        ['sent', 'В чате'],
                        ['hidden', `Скрытые (${hiddenCount})`],
                    ].map(([k, lbl]) => `
                        <button type="button" class="iig-studio-chip${draft.filter === k ? ' is-active' : ''}" data-filter="${k}">${lbl}</button>
                    `).join('')}
                </div>
            ` : ''}

            <div class="iig-studio-grid" data-studio-grid>
                ${draft.inflightSlots.map(slot => `
                    <div class="iig-studio-card">
                        <div class="iig-studio-spinner-box" style="aspect-ratio:${aspectRatioToCss(slot.ar)};">
                            <div class="iig-studio-spinner"></div>
                            <span>${escapeHtml(slot.status)}</span>
                        </div>
                    </div>
                `).join('')}

                ${!paged.length && !draft.inflightSlots.length ? `
                    <div class="iig-studio-empty">Здесь появятся сгенерированные картинки этого чата.</div>
                ` : ''}

                ${paged.map(item => {
                    const selected = draft.selectedIds.has(item.id);
                    const caption = item.idea || item.prompt || '';
                    const fullSrc = sanitizeStudioImagePath(item.path);
                    return `
                        <div class="iig-studio-card${selected ? ' is-selected' : ''}${item.hidden ? ' is-hidden-card' : ''}" data-card-id="${escapeHtml(item.id)}">
                            <div class="iig-studio-thumb-box" style="--iig-card-ar:${aspectRatioToCss(item.ar)};" data-open-card="${escapeHtml(item.id)}">
                                ${fullSrc ? `<img data-lazy-src="${escapeHtml(fullSrc)}" data-thumb-path="${escapeHtml(item.path)}" alt="">` : ''}
                                ${showBadge && item.model ? `<span class="iig-studio-card-badge" title="${escapeHtml(item.model)}">${escapeHtml(item.model)}</span>` : ''}
                                <button type="button" class="iig-studio-card-eye" data-card-hide="${escapeHtml(item.id)}" title="${item.hidden ? 'Показать' : 'Скрыть'}">
                                    <i class="fa-solid ${item.hidden ? 'fa-eye' : 'fa-eye-slash'}"></i>
                                </button>
                                ${draft.pickMode ? `<span class="iig-studio-card-check">✓</span>` : ''}
                            </div>
                            <div class="iig-studio-card-caption" title="${escapeHtml(item.prompt || '')}">
                                ${item.inChat ? '<span class="iig-studio-inchat-mark">✓ в чате · </span>' : ''}${escapeHtml(caption)}
                            </div>
                            ${!draft.pickMode ? `
                                <div class="iig-studio-card-actions">
                                    <button type="button" class="iig-studio-btn" data-card-chat="${escapeHtml(item.id)}" title="Отправить в чат">В чат</button>
                                    <button type="button" class="iig-studio-btn" data-card-ref="${escapeHtml(item.id)}" title="Сделать рефом">Реф</button>
                                    ${caps.supportsEdit ? `<button type="button" class="iig-studio-btn" data-card-edit="${escapeHtml(item.id)}" title="Правка по рефу">Правка</button>` : ''}
                                    <button type="button" class="iig-studio-btn" data-card-reroll="${escapeHtml(item.id)}" title="Ещё вариант">↻</button>
                                    <button type="button" class="iig-studio-btn" data-card-reuse="${escapeHtml(item.id)}" title="Копировать / повторить промпт"><i class="fa-regular fa-copy"></i></button>
                                    ${fullSrc ? `<a class="iig-studio-btn" href="${escapeHtml(fullSrc)}" download="${escapeHtml(extractFileName(item.path))}" title="Скачать"><i class="fa-solid fa-download"></i></a>` : ''}
                                    <button type="button" class="iig-studio-btn iig-studio-btn--danger" data-card-del="${escapeHtml(item.id)}" title="Удалить"><i class="fa-solid fa-trash"></i></button>
                                </div>
                            ` : ''}
                        </div>
                    `;
                }).join('')}
            </div>

            ${filtered.length > paged.length ? `
                <div class="iig-studio-pager">
                    <span>Показаны последние ${paged.length} из ${filtered.length}</span>
                    <div class="iig-studio-row">
                        <button type="button" class="iig-studio-btn iig-studio-btn--sm" data-act="more-10">Ещё 10</button>
                        <button type="button" class="iig-studio-btn iig-studio-btn--sm" data-act="show-all">Все ${filtered.length}</button>
                    </div>
                </div>
            ` : ''}

            ${draft.pickMode ? `
                <div class="iig-studio-bulk-bar">
                    <div class="iig-studio-chips">
                        <button type="button" class="iig-studio-chip" data-bulk="all">Все</button>
                        <button type="button" class="iig-studio-chip" data-bulk="unsent">Кроме тех, что в чате</button>
                        <button type="button" class="iig-studio-chip" data-bulk="none">Снять</button>
                    </div>
                    <div class="iig-studio-row">
                        <span class="iig-studio-hint">Выбрано: ${draft.selectedIds.size}</span>
                        <button type="button" class="iig-studio-btn iig-studio-btn--sm" data-bulk-act="hide" ${draft.selectedIds.size ? '' : 'disabled'}>
                            ${draft.filter === 'hidden' ? 'Показать' : 'Скрыть'}
                        </button>
                        <button type="button" class="iig-studio-btn iig-studio-btn--sm iig-studio-btn--danger" data-bulk-act="delete" ${draft.selectedIds.size ? '' : 'disabled'}>Удалить</button>
                    </div>
                </div>
            ` : ''}
        `;

        bindGalleryEvents(right, draft, filtered);
        setupLazyThumbnails(right);
    }

    function setupLazyThumbnails(container) {
        thumbObserver?.disconnect();
        const imgs = Array.from(container.querySelectorAll('img[data-lazy-src]'));
        if (!imgs.length) return;

        const loadImg = async (img) => {
            const fullSrc = img.dataset.lazySrc;
            const path = img.dataset.thumbPath;
            if (!fullSrc) return;
            const cached = await thumbCache.get(path);
            if (cached) {
                img.src = cached;
                return;
            }
            img.src = fullSrc;
            // Opportunistically cache thumbnail on localhost/desktop to save mobile traffic
            const isLocal = typeof location !== 'undefined' && /^(localhost|127\.0\.0\.1)$/i.test(location.hostname);
            if (isLocal || !isMobileViewport()) {
                compressImageToJpegDataUrl(fullSrc, 480, 0.8)
                    .then(t => t && thumbCache.put(path, t, currentChatKey))
                    .catch(() => {});
            }
        };

        if (typeof IntersectionObserver === 'function') {
            thumbObserver = new IntersectionObserver((entries) => {
                for (const entry of entries) {
                    if (entry.isIntersecting) {
                        thumbObserver.unobserve(entry.target);
                        loadImg(entry.target);
                    }
                }
            }, { rootMargin: '300px' });
            for (const img of imgs) thumbObserver.observe(img);
        } else {
            for (const img of imgs) loadImg(img);
        }
    }

    function bindGalleryEvents(right, draft, filtered) {
        const byId = new Map(filtered.map(it => [it.id, it]));

        right.querySelector('[data-act="toggle-pick"]')?.addEventListener('click', () => {
            draft.pickMode = !draft.pickMode;
            if (!draft.pickMode) draft.selectedIds.clear();
            renderGalleryOnly();
        });

        right.querySelectorAll('[data-filter]').forEach(btn => {
            btn.addEventListener('click', () => {
                draft.filter = btn.dataset.filter;
                draft.selectedIds.clear();
                renderGalleryOnly();
            });
        });

        right.querySelector('[data-act="more-10"]')?.addEventListener('click', () => {
            draft.pageSize += 10;
            renderGalleryOnly();
        });
        right.querySelector('[data-act="show-all"]')?.addEventListener('click', () => {
            draft.pageSize = Math.max(draft.pageSize, filtered.length);
            renderGalleryOnly();
        });

        right.querySelectorAll('[data-open-card]').forEach(box => {
            box.addEventListener('click', (e) => {
                if (e.target.closest('button')) return;
                const item = byId.get(box.dataset.openCard);
                if (!item) return;
                if (draft.pickMode) {
                    if (draft.selectedIds.has(item.id)) draft.selectedIds.delete(item.id);
                    else draft.selectedIds.add(item.id);
                    renderGalleryOnly();
                    return;
                }
                const fullSrc = sanitizeStudioImagePath(item.path);
                if (fullSrc) openLightbox(fullSrc, item.idea || item.prompt || '');
            });
        });

        right.querySelectorAll('[data-card-hide]').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const id = btn.dataset.cardHide;
                setChatItems(getChatItems().map(it => it.id === id ? { ...it, hidden: !it.hidden } : it));
                renderGalleryOnly();
            });
        });

        right.querySelectorAll('[data-card-chat]').forEach(btn => {
            btn.addEventListener('click', () => {
                const item = byId.get(btn.dataset.cardChat);
                if (item) openSendToChatDialog(item);
            });
        });

        right.querySelectorAll('[data-card-ref]').forEach(btn => {
            btn.addEventListener('click', () => {
                const item = byId.get(btn.dataset.cardRef);
                if (item) openMakeRefDialog(item);
            });
        });

        right.querySelectorAll('[data-card-edit]').forEach(btn => {
            btn.addEventListener('click', () => {
                const item = byId.get(btn.dataset.cardEdit);
                if (item) openEditDialog(item);
            });
        });

        right.querySelectorAll('[data-card-reroll]').forEach(btn => {
            btn.addEventListener('click', () => {
                const item = byId.get(btn.dataset.cardReroll);
                if (!item) return;
                runGeneration({
                    promptOverride: item.prompt,
                    ideaOverride: item.idea,
                    whoOverride: Array.isArray(item.who) ? item.who : [],
                    arOverride: item.ar || draft.ar,
                    batchOverride: 1,
                });
            });
        });

        right.querySelectorAll('[data-card-reuse]').forEach(btn => {
            btn.addEventListener('click', async () => {
                const item = byId.get(btn.dataset.cardReuse);
                if (!item) return;
                const isEditCard = String(item.idea || '').startsWith('🪄 ');
                if (isEditCard) {
                    const editOnly = String(item.idea).replace(/^🪄\s*/, '');
                    await copyTextWithFallback(editOnly);
                    notify.info('Текст правки скопирован в буфер.');
                    return;
                }
                draft.idea = item.idea || item.prompt || '';
                draft.prompt = item.prompt || '';
                draft.rawMode = Boolean(draft.idea && draft.prompt && draft.idea.trim() === draft.prompt.trim());
                draft.undo.push(draft.idea);
                await copyTextWithFallback(item.prompt || item.idea || '');
                renderControlsOnly();
                notify.info('Промпт скопирован и подставлен в поля.');
            });
        });

        right.querySelectorAll('[data-card-del]').forEach(btn => {
            btn.addEventListener('click', () => {
                const item = byId.get(btn.dataset.cardDel);
                if (item) safeDeleteItem(item);
            });
        });

        // Bulk selection controls
        right.querySelector('[data-bulk="all"]')?.addEventListener('click', () => {
            draft.selectedIds = new Set(filtered.map(it => it.id));
            renderGalleryOnly();
        });
        right.querySelector('[data-bulk="unsent"]')?.addEventListener('click', () => {
            draft.selectedIds = new Set(filtered.filter(it => !it.inChat).map(it => it.id));
            renderGalleryOnly();
        });
        right.querySelector('[data-bulk="none"]')?.addEventListener('click', () => {
            draft.selectedIds.clear();
            renderGalleryOnly();
        });
        right.querySelector('[data-bulk-act="hide"]')?.addEventListener('click', () => {
            const targetHidden = draft.filter !== 'hidden';
            setChatItems(getChatItems().map(it => draft.selectedIds.has(it.id) ? { ...it, hidden: targetHidden } : it));
            draft.selectedIds.clear();
            renderGalleryOnly();
        });
        right.querySelector('[data-bulk-act="delete"]')?.addEventListener('click', async () => {
            const toRemove = filtered.filter(it => draft.selectedIds.has(it.id));
            if (!toRemove.length) return;
            const settings = getSettings();
            if (settings.studioConfirmDelete !== false) {
                const inChatCount = toRemove.filter(it => it.inChat).length;
                const decision = await openDeleteConfirmDialog({ count: toRemove.length, inChatCount });
                if (!decision.confirmed) return;
                if (decision.dontAskAgain) {
                    settings.studioConfirmDelete = false;
                    saveSettings();
                }
            }
            const removeSet = new Set(toRemove.map(it => it.id));
            const chatKeyAtDelete = currentChatKey;
            setChatItems(getChatItems().filter(it => !removeSet.has(it.id)));
            draft.selectedIds.clear();
            draft.pickMode = false;
            renderGalleryOnly();
            showUndoBulkDeleteToast(toRemove, chatKeyAtDelete);
        });
    }

    function renderAll() {
        renderControlsOnly();
        renderGalleryOnly();
    }

    // ============================================================
    // PUBLIC CONTROLLER API
    // ============================================================

    function open() {
        const chatKey = getActiveChatKey();
        if (!chatKey) {
            notify.info('Открой чат, чтобы пользоваться Студией — результаты и рефы привязаны к чату.');
            return false;
        }
        currentChatKey = chatKey;
        const draft = getDraft(chatKey);
        // Raw mode always resets to OFF on Studio open
        draft.rawMode = false;
        activePopoverOpen = false;
        freshItemIds.clear();

        ensureStudioStylesheet();
        ensureDomMounted();
        consumeLateResults(chatKey);

        isOpen = true;
        if (overlayEl) {
            overlayEl.hidden = false;
            applyWindowGeometry(loadWindowGeometry());
            renderAll();
            windowEl?.focus?.({ preventScroll: true });
        }
        return true;
    }

    function close() {
        isOpen = false;
        activePopoverOpen = false;
        closeActiveDialog();
        closeLightbox();
        if (overlayEl) overlayEl.hidden = true;
    }

    function toggle() {
        if (isOpen) {
            close();
            return false;
        }
        return open();
    }

    function onChatChanged() {
        const nextKey = getActiveChatKey();
        if (nextKey !== currentChatKey) {
            if (isOpen) close();
            currentChatKey = nextKey;
            freshItemIds.clear();
            if (nextKey) consumeLateResults(nextKey);
        }
    }

    function refresh() {
        if (isOpen) renderAll();
    }

    function openWithImageForEdit(imagePath, meta = {}) {
        if (!open()) return false;
        const item = {
            id: makeUid('ext'),
            path: imagePath,
            prompt: meta.prompt || '',
            idea: meta.idea || '',
            ar: meta.ar || '1:1',
            who: Array.isArray(meta.who) ? meta.who : [],
        };
        openEditDialog(item);
        return true;
    }

    function destroy() {
        close();
        resizeObserver?.disconnect();
        thumbObserver?.disconnect();
        if (typeof window !== 'undefined') {
            window.removeEventListener('keydown', handleGlobalKeydown, true);
            window.removeEventListener('resize', handleWindowResize);
        }
        overlayEl?.remove();
        overlayEl = null;
        windowEl = null;
    }

    function getState() {
        const draft = currentChatKey ? getDraft(currentChatKey) : null;
        return {
            isOpen,
            currentChatKey,
            sessionStyleId,
            sessionQuality,
            sessionNegative,
            busyCount: busyByChat.get(currentChatKey) || 0,
            draft: draft ? {
                taskId: draft.taskId,
                idea: draft.idea,
                prompt: draft.prompt,
                rawMode: draft.rawMode,
                ar: draft.ar,
                batch: draft.batch,
                who: Array.from(draft.who),
                filter: draft.filter,
                pickMode: draft.pickMode,
            } : null,
        };
    }

    const publicApi = Object.freeze({
        version: STUDIO_VERSION,
        getCapabilities: () => getProviderCapabilities(getSettings(), deps),
        rewritePrompt: () => runRewrite(getActiveChatKey()),
        generateBatch: (opts) => runGeneration(opts),
    });

    if (typeof globalThis !== 'undefined' && typeof globalThis.window !== 'undefined') {
        try { globalThis.window.HaruspicsStudioAPI = publicApi; } catch (_) {}
    }

    return {
        open,
        close,
        toggle,
        isOpen: () => isOpen,
        onChatChanged,
        refresh,
        openWithImageForEdit,
        destroy,
        getState,
        setSessionStyle: (id) => { sessionStyleId = String(id || 'settings'); if (isOpen) renderControlsOnly(); },
        setSessionQuality: (q) => { if (GPT_IMAGE_QUALITIES.includes(q)) { sessionQuality = q; if (isOpen) renderControlsOnly(); } },
        setSessionNegative: (neg) => { sessionNegative = String(neg || ''); if (isOpen) renderControlsOnly(); },
        sendItemToChat,
        deleteItem: safeDeleteItem,
        api: publicApi,
    };
}
