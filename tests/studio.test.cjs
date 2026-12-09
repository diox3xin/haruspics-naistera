'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const STUDIO_JS_PATH = path.join(ROOT, 'studio.js');
const STUDIO_CSS_PATH = path.join(ROOT, 'studio.css');

let studio;

test.before(async () => {
    studio = await import(pathToFileURL(STUDIO_JS_PATH).href);
});

// ============================================================
// 1. FILE HYGIENE (NO BOM, DARK-SAFE CSS TOKENS, MOBILE RULES)
// ============================================================

test('studio.js and studio.css have UTF-8 without BOM', () => {
    for (const file of [STUDIO_JS_PATH, STUDIO_CSS_PATH, __filename]) {
        const buf = fs.readFileSync(file);
        const hasBom = buf.length >= 3 && buf[0] === 0xEF && buf[1] === 0xBB && buf[2] === 0xBF;
        assert.equal(hasBom, false, `${path.basename(file)} must not contain UTF-8 BOM`);
    }
});

test('studio.css contains dark-safe fallbacks, float/modal modes, stacked non-overlap rules, and mobile iOS rules', () => {
    const css = fs.readFileSync(STUDIO_CSS_PATH, 'utf8');
    assert.match(css, /#iig-studio-overlay\.iig-studio-overlay--float/);
    assert.match(css, /#iig-studio-overlay\.iig-studio-overlay--modal/);
    assert.match(css, /#iig-studio-overlay \[hidden\][\s\S]*?display:\s*none\s*!important/);
    assert.match(css, /\.iig-studio-body\s*\{[^}]*display:\s*flex;[^}]*flex-direction:\s*column;/s);
    assert.match(css, /\.iig-studio-left,\s*\.iig-studio-right\s*\{[^}]*min-height:\s*auto;[^}]*flex-shrink:\s*0;/s);
    assert.match(css, /@media \(max-width:\s*768px\)[\s\S]*#iig-studio-overlay\.iig-studio-overlay--modal \.iig-studio-body\s*\{[^}]*display:\s*flex\s*!important;[^}]*flex-direction:\s*column\s*!important;/);
    assert.match(css, /#iig-studio-overlay\s*\{[\s\S]*z-index:\s*2147483000;/);
    assert.match(css, /#iig-studio-overlay\.iig-studio-overlay--mobile\s*\{[^}]*width:\s*100vw\s*!important;[\s\S]*height:\s*100dvh\s*!important;/);
    assert.match(css, /#iig-studio-overlay input\[type="checkbox"\][\s\S]*appearance:\s*checkbox\s*!important;[\s\S]*width:\s*18px\s*!important;[\s\S]*height:\s*18px\s*!important;/);
    assert.match(css, /#iig-studio-overlay input\[type="checkbox"\]::before[\s\S]*display:\s*none\s*!important;/);
    const hostCss = fs.readFileSync(path.join(ROOT, 'style.css'), 'utf8');
    assert.match(hostCss, /#iig-image-viewer\s*\{[^}]*z-index:\s*2147483020;/);
    assert.match(css, /color-scheme:\s*dark/);
    assert.match(css, /font-size:\s*16px\s*!important/);
    assert.match(css, /min-height:\s*40px/);
    assert.match(css, /max-width:\s*980px/);
});

// ============================================================
// 2. PROVIDER CAPABILITIES & GPT IMAGE SUPPORT
// ============================================================

test('isGptImageModel detects all GPT Image variants and ignores DALL-E / Gemini', () => {
    assert.equal(studio.isGptImageModel('gpt-image-1'), true);
    assert.equal(studio.isGptImageModel('gpt-image-1.5'), true);
    assert.equal(studio.isGptImageModel('gpt-image-1-mini'), true);
    assert.equal(studio.isGptImageModel('openai/gpt-image-1'), true);
    assert.equal(studio.isGptImageModel('chatgpt-image-latest'), true);
    assert.equal(studio.isGptImageModel('dall-e-3'), false);
    assert.equal(studio.isGptImageModel('gemini-2.5-flash-image'), false);
    assert.equal(studio.isGptImageModel(''), false);
});

test('getProviderCapabilities configures GPT Image, Gemini, NovelAI, DALL-E 3, and Naistera accurately', () => {
    const gpt = studio.getProviderCapabilities({ apiType: 'openai', model: 'gpt-image-1.5' });
    assert.equal(gpt.isGptImage, true);
    assert.equal(gpt.supportsImageRefs, true);
    assert.equal(gpt.supportsEdit, true);
    assert.equal(gpt.supportsQuality, true);
    assert.equal(gpt.supportsResolution, false);
    assert.equal(gpt.promptFormat, 'natural');

    const dalle = studio.getProviderCapabilities({ apiType: 'openai', model: 'dall-e-3' });
    assert.equal(dalle.supportsImageRefs, false);
    assert.equal(dalle.supportsEdit, false);
    assert.equal(dalle.supportsQuality, false);

    const gemini = studio.getProviderCapabilities({ apiType: 'gemini', model: 'gemini-2.5-flash-image' });
    assert.equal(gemini.supportsImageRefs, true);
    assert.equal(gemini.supportsEdit, true);
    assert.equal(gemini.supportsResolution, true);
    assert.equal(gemini.supportsQuality, false);
    assert.equal(gemini.promptFormat, 'natural');

    const nai = studio.getProviderCapabilities({ apiType: 'novelai-direct', novelaiModel: 'nai-diffusion-4-5-full' });
    assert.equal(nai.isNovelAI, true);
    assert.equal(nai.supportsImageRefs, false);
    assert.equal(nai.supportsEdit, false);
    assert.equal(nai.promptFormat, 'novelai');

    const naisteraNai = studio.getProviderCapabilities({ apiType: 'naistera', naisteraModel: 'novelai-v4' });
    assert.equal(naisteraNai.isNovelAI, true);
    assert.equal(naisteraNai.supportsImageRefs, false);
    assert.equal(naisteraNai.promptFormat, 'novelai');

    const naisteraVis = studio.getProviderCapabilities({ apiType: 'naistera', naisteraModel: 'flux-kontext' });
    assert.equal(naisteraVis.isNovelAI, false);
    assert.equal(naisteraVis.supportsImageRefs, true);
    assert.equal(naisteraVis.promptFormat, 'natural');

    const customIntersect = studio.getProviderCapabilities(
        { apiType: 'openai', model: 'gpt-image-1' },
        {
            providerSupportsImageRefs: () => true,
            getProviderAspectRatios: () => ['1:1', '3:4', '16:9'],
        },
    );
    assert.deepEqual(customIntersect.allowedAspectRatios, ['1:1', '3:4', '16:9']);
});

// ============================================================
// 3. WINDOWING & VIEWPORT GEOMETRY
// ============================================================

test('clampWindowGeometry enforces defaults, min 340x420, and viewport bounds', () => {
    const def = studio.clampWindowGeometry({}, { width: 1440, height: 900 });
    assert.equal(def.mode, 'float');
    assert.equal(def.w, 420);
    assert.equal(def.h, 640);
    assert.ok(def.x > 900, 'default x should dock on right side');

    const tooSmall = studio.clampWindowGeometry({ w: 100, h: 120, x: -50, y: -20 }, { width: 1000, height: 700 });
    assert.equal(tooSmall.w, 340);
    assert.equal(tooSmall.h, 420);
    assert.equal(tooSmall.x, 8);
    assert.equal(tooSmall.y, 8);

    const offRight = studio.clampWindowGeometry({ w: 420, h: 500, x: 5000, y: 4000 }, { width: 1000, height: 700 });
    assert.equal(offRight.x, 1000 - 420 - 8);
    assert.equal(offRight.y, 700 - 500 - 8);
});

test('isMobileViewport detects narrow width and coarse pointer', () => {
    assert.equal(studio.isMobileViewport({ innerWidth: 390 }), true);
    assert.equal(studio.isMobileViewport({ innerWidth: 1280, matchMedia: () => ({ matches: true }) }), true);
    assert.equal(studio.isMobileViewport({ innerWidth: 1280, matchMedia: () => ({ matches: false }) }), false);
});

// ============================================================
// 4. TEMPLATES, NON-DESTRUCTIVE SUBSTITUTION & UNDO STACK
// ============================================================

test('renderTemplateText substitutes {who}, {loc}, and {locp}', () => {
    const coverWithLoc = studio.renderTemplateText('Cover of {who}{locp}', {
        whoNames: ['Алиса', 'Слопи'],
        locName: 'библиотека',
    });
    assert.equal(coverWithLoc, 'Cover of Алиса and Слопи in библиотека');

    const coverNoLoc = studio.renderTemplateText('Cover of {who}{locp}', {
        whoNames: ['Алиса'],
        locName: '',
    });
    assert.equal(coverNoLoc, 'Cover of Алиса');
});

test('applyTemplateSubstitution preserves user-typed prefix across template switches and clear', () => {
    const first = studio.applyTemplateSubstitution('Улыбается под дождём', '', 'Portrait of Alice');
    assert.equal(first.idea, 'Улыбается под дождём\nPortrait of Alice');
    assert.equal(first.lastFill, 'Portrait of Alice');

    // Switch template -> only suffix changes!
    const second = studio.applyTemplateSubstitution(first.idea, first.lastFill, 'Sheet of Alice and Bob');
    assert.equal(second.idea, 'Улыбается под дождём\nSheet of Alice and Bob');
    assert.equal(second.lastFill, 'Sheet of Alice and Bob');

    // Switch to Free ('') -> strips only old template suffix, keeps user text!
    const freed = studio.applyTemplateSubstitution(second.idea, second.lastFill, '');
    assert.equal(freed.idea, 'Улыбается под дождём');
    assert.equal(freed.lastFill, '');
});

test('validateCustomTemplate blocks duplicates and empty inputs', () => {
    const existing = [{ id: 't1', label: 'Кино-портрет', idea: 'Portrait {who}', ar: '3:4' }];
    assert.equal(studio.validateCustomTemplate(existing, { label: '', idea: 'abc' }).ok, false);
    assert.equal(studio.validateCustomTemplate(existing, { label: 'New', idea: '' }).ok, false);
    assert.equal(studio.validateCustomTemplate(existing, { label: '  кино-портрет ', idea: 'abc' }).ok, false);
    assert.equal(studio.validateCustomTemplate(existing, { label: 'Кино-портрет', idea: 'Updated' }, 't1').ok, true);
    const valid = studio.validateCustomTemplate(existing, { label: 'Арт', idea: 'Art {who}', ar: '16:9' });
    assert.equal(valid.ok, true);
    assert.equal(valid.value.ar, '16:9');
});

test('createUndoStack supports 100-step cap and undo/redo branching', () => {
    const undo = studio.createUndoStack(3);
    undo.push('a');
    undo.push('b');
    undo.push('c');
    assert.equal(undo.size(), 3);
    assert.equal(undo.undo(), 'b');
    assert.equal(undo.undo(), 'a');
    assert.equal(undo.canUndo(), false);
    assert.equal(undo.redo(), 'b');
    undo.push('x');
    assert.equal(undo.canRedo(), false);
    assert.equal(undo.peek(), 'x');
});

// ============================================================
// 5. REFERENCE PRIORITY & CAP (MAX 5) + TEXT DEGRADATION
// ============================================================

test('assemblePrioritizedRefs enforces exact 7-tier priority and 5-ref cap with text fallback', () => {
    const res = studio.assemblePrioritizedRefs({
        editSource: { data: 'EDIT', name: 'Base' },
        charFace: { data: 'CHAR', name: 'Alice' },
        userFace: { data: 'USER', name: 'Hero' },
        outfitRefs: [
            { data: 'OUTFIT1', name: 'Alice', type: 'clothing', outfitName: 'Dress', description: 'red silk dress' },
        ],
        npcRefs: [
            { data: 'NPC1', name: 'Guard', type: 'face' },
        ],
        extraRefs: [
            { data: 'EXTRA1', name: 'Black cat' },
        ],
        locationRef: { data: 'LOC1', name: 'Castle', description: 'gothic candlelit hall' },
        supportsImageRefs: true,
        maxRefs: 5,
    });

    assert.equal(res.imageRefs.length, 5);
    assert.deepEqual(res.imageRefs.map(r => r.data), ['EDIT', 'CHAR', 'USER', 'OUTFIT1', 'NPC1']);
    assert.equal(res.droppedCount, 2);
    assert.ok(res.warnings.length >= 1);
    assert.ok(res.textDirectives.some(d => d.includes('Black cat')));
    assert.ok(res.textDirectives.some(d => d.includes('gothic candlelit hall')));
});

test('assemblePrioritizedRefs degrades cleanly to text-only on NovelAI / DALL-E 3', () => {
    const res = studio.assemblePrioritizedRefs({
        charFace: { data: 'CHAR', name: 'Alice' },
        outfitRefs: [
            { data: 'OUTFIT1', name: 'Alice', type: 'clothing', outfitName: 'Coat', description: 'long black coat' },
            { data: 'HAIR1', name: 'Alice', type: 'hairstyle', description: 'twin braids' },
        ],
        extraRefs: [{ data: null, name: 'silver lantern' }],
        locationRef: { data: 'LOC', name: 'Forest', description: 'misty pine woods' },
        supportsImageRefs: false,
    });

    assert.equal(res.imageRefs.length, 0);
    assert.equal(res.textOnlyMode, true);
    assert.equal(res.textOnlyClothing.length, 1);
    assert.equal(res.textOnlyClothing[0].description, 'long black coat');
    assert.ok(res.personTags.some(p => p.description === 'twin braids' && p.kind === 'hairstyle'));
    assert.ok(res.textDirectives.some(d => d.includes('silver lantern')));
    assert.ok(res.textDirectives.some(d => d.includes('misty pine woods')));
});

// ============================================================
// 6. PROMPT REWRITER, CLEANER & DIAGNOSTICS
// ============================================================

test('buildRewriterMessages adapts to NovelAI vs Natural Language, adds anti-dup rule, and auto-prepends names', () => {
    const natural = studio.buildRewriterMessages({
        idea: 'она смотрит в окно вечером',
        whoNames: ['Элли'],
        styleActive: true,
        promptFormat: 'natural',
    });
    assert.match(natural.system, /ANTI-DUPLICATION RULE/i);
    assert.match(natural.system, /Natural Language/i);
    assert.match(natural.user, /Characters in frame: Элли\./);

    const nai = studio.buildRewriterMessages({
        idea: 'Элли в библиотеке',
        whoNames: ['Элли'],
        styleActive: false,
        promptFormat: 'novelai',
    });
    assert.match(nai.system, /Danbooru-style tags/i);
    assert.doesNotMatch(nai.system, /ANTI-DUPLICATION RULE/i);
    assert.doesNotMatch(nai.user, /Characters in frame:/);
});

test('cleanRewriterOutput strips artifacts, unwraps JSON tags, and classifies errors', () => {
    const clean = studio.cleanRewriterOutput('```text\nPrompt: "Warm portrait of Alice in a cozy sunlit library, shallow depth of field"\n```');
    assert.equal(clean.ok, true);
    assert.equal(clean.prompt, 'Warm portrait of Alice in a cozy sunlit library, shallow depth of field');

    const unwrapped = studio.cleanRewriterOutput('[IMG:GEN:{"prompt":"Moonlit rooftop duel with sparks flying in the rain"}]');
    assert.equal(unwrapped.ok, true);
    assert.equal(unwrapped.prompt, 'Moonlit rooftop duel with sparks flying in the rain');

    const imgOnly = studio.cleanRewriterOutput('![gen](https://example.com/pic.png)');
    assert.equal(imgOnly.ok, false);
    assert.equal(imgOnly.code, 'IMAGE_ONLY');

    const thinking = studio.cleanRewriterOutput('<think>lots of reasoning here...</think>');
    assert.equal(thinking.ok, false);
    assert.equal(thinking.code, 'REASONING_EXHAUSTED');

    const tooShort = studio.cleanRewriterOutput('hi');
    assert.equal(tooShort.ok, false);
    assert.equal(tooShort.code, 'TOO_SHORT');
});

test('getContextDiagnostics catches mismatched flags', () => {
    const warns = studio.getContextDiagnostics({
        ctxFlags: { includeCard: true, includePersona: true, includeLore: true, includeLastMsgs: false },
        selectedKinds: new Set(),
        hasPresetRules: false,
        locationHasNoText: true,
    });
    assert.equal(warns.length, 5);
});

// ============================================================
// 7. GALLERY, IN-CHAT CHECK, SAFE DELETE, LATE MERGE & CLEANUP
// ============================================================

test('buildStudioImageTag produces exact data-iig-instruction HTML tag', () => {
    const html = studio.buildStudioImageTag({
        prompt: "Alice's <garden> & tea",
        style: 'painterly',
        aspectRatio: '3:4',
        quality: 'high',
        imagePath: 'user/images/Alice/iig_1.png',
    });
    assert.match(html, /^<img class="iig-generated-image" data-iig-instruction='\{.*\}' src="user\/images\/Alice\/iig_1\.png">$/);
    const m = html.match(/data-iig-instruction='([^']+)'/);
    const parsed = JSON.parse(m[1]);
    assert.equal(parsed.prompt, "Alice's <garden> & tea");
    assert.equal(parsed.quality, 'high');
    assert.equal(parsed.aspect_ratio, '3:4');
});

test('filterGalleryItems tracks dynamic inChat status across messages & swipes', () => {
    const items = [
        { id: '1', path: 'user/images/a/one.png', at: 100, hidden: false },
        { id: '2', path: 'user/images/a/two.png', at: 200, hidden: false },
        { id: '3', path: 'user/images/a/three.png', at: 300, hidden: true },
    ];
    const chat = [
        { mes: 'Hello <img src="user/images/a/one.png">' },
        { mes: 'Other', swipes: ['Alt <img src="/user/images/a/two.png">'] },
    ];

    const all = studio.filterGalleryItems(items, 'all', chat);
    assert.deepEqual(all.map(x => x.id), ['2', '1']);
    assert.equal(all[0].inChat, true);
    assert.equal(all[1].inChat, true);

    // If message 1 is deleted, item '1' dynamically becomes unsent!
    const unsentAfterDelete = studio.filterGalleryItems(items, 'unsent', [chat[1]]);
    assert.deepEqual(unsentAfterDelete.map(x => x.id), ['1']);

    const hidden = studio.filterGalleryItems(items, 'hidden', chat);
    assert.deepEqual(hidden.map(x => x.id), ['3']);

    // Unhiding the last hidden card must reset filter back to 'all' so user is never trapped on an empty view
    assert.deepEqual(
        studio.resolveGalleryFilter('hidden', { hasSent: false, hasUnsent: true, hiddenCount: 0 }),
        { filter: 'all', showFilters: false },
    );
    assert.deepEqual(
        studio.resolveGalleryFilter('hidden', { hasSent: false, hasUnsent: true, hiddenCount: 1 }),
        { filter: 'hidden', showFilters: true },
    );
    assert.deepEqual(
        studio.resolveGalleryFilter('sent', { hasSent: false, hasUnsent: true, hiddenCount: 0 }),
        { filter: 'all', showFilters: false },
    );
});

test('canDeleteImageFile, mergeLateResults, and scanOrphanStudioFiles protect active assets', () => {
    assert.equal(studio.canDeleteImageFile('a.png', { inChat: true, refCount: 0 }), false);
    assert.equal(studio.canDeleteImageFile('a.png', { inChat: false, refCount: 1 }), false);
    assert.equal(studio.canDeleteImageFile('a.png', { inChat: false, refCount: 0 }), true);

    const merged = studio.mergeLateResults(
        [{ id: 'a', at: 10 }],
        [{ id: 'a', at: 10 }, { id: 'b', at: 20 }],
    );
    assert.equal(merged.added, 1);
    assert.deepEqual(merged.items.map(x => x.id), ['b', 'a']);

    const orphans = studio.scanOrphanStudioFiles(
        [
            { path: 'user/images/haruspics-studio/used.png', modifiedAt: 1700000000000 },
            { path: 'user/images/haruspics-studio/orphan.png', modifiedAt: 1700100000000 },
        ],
        new Set(['/user/images/haruspics-studio/used.png']),
    );
    assert.equal(orphans.length, 1);
    assert.equal(orphans[0].name, 'orphan.png');
    assert.equal(orphans[0].folder, 'haruspics-studio');
    assert.equal(orphans[0].month, '2023-11');
});

// ============================================================
// 8. CONTROLLER INTEGRATION (ACTIVE CHAT, GPT IMAGE, REWRITE RETRY, CHAT SEND, SAFE DELETE)
// ============================================================

test('createStudioController enforces active-chat guard, session style isolation, GPT Image options, and zero-base64 metadata', async () => {
    const notifications = [];
    const uploaded = [];
    const deleted = [];
    const genCalls = [];
    const insertedMsgs = [];

    const mockSettings = {
        apiType: 'openai',
        model: 'gpt-image-1.5',
        aspectRatio: '3:4',
        defaultStyle: 'global style',
        activeStyleIds: ['st_global'],
        styleGalleryItems: [
            { id: 'st_global', name: 'Global', prompt: 'global watercolor' },
            { id: 'st_noir', name: 'Noir', prompt: 'high contrast noir' },
        ],
        studioConfirmDelete: false,
    };

    const mockCtx = {
        chatId: '',
        characterId: 0,
        characters: [{ name: 'Alice', avatar: 'alice.png' }],
        chat: [{ name: 'Alice', is_user: false, mes: 'Hi there!', swipes: ['Hi there!'], swipe_id: 0 }],
        chatMetadata: {},
        saveMetadataDebounced() {},
        saveChat: async () => {},
        addOneMessage(m) { insertedMsgs.push(m); },
    };

    let rewriteAttempts = 0;

    const ctrl = studio.createStudioController({
        getContext: () => mockCtx,
        getSettings: () => mockSettings,
        saveSettings: () => {},
        notify: {
            info: m => notifications.push(['info', m]),
            success: m => notifications.push(['success', m]),
            warning: m => notifications.push(['warning', m]),
            error: m => notifications.push(['error', m]),
        },
        rewriteWithChatModel: async ({ maxTokens }) => {
            rewriteAttempts += 1;
            if (maxTokens === 8192) throw new Error('400 max_tokens too large');
            return 'A cinematic sunlit portrait of Alice smiling softly in an antique library';
        },
        generateImageWithRetry: async (prompt, style, _onStatus, options) => {
            genCalls.push({ prompt, style, options });
            return 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
        },
        uploadImage: async (b64, format, folder, filename) => {
            const p = `user/images/${folder}/${filename}.${format}`;
            uploaded.push({ p, b64 });
            return p;
        },
        deleteImage: async (p) => {
            deleted.push(p);
            return true;
        },
        onChatImageInserted: (idx) => insertedMsgs.push({ insertedAt: idx }),
    });

    // Active-chat guard blocks opening when chatId & groupId are empty
    assert.equal(ctrl.open(), false);
    assert.ok(notifications.some(([lvl]) => lvl === 'info'));

    // Open with active chat
    mockCtx.chatId = 'chat-1';
    assert.equal(ctrl.open(), true);

    // Session style override must NOT mutate global settings.activeStyleIds
    ctrl.setSessionStyle('st_noir');
    ctrl.setSessionQuality('high');
    ctrl.setSessionNegative('blurry hands');
    assert.deepEqual(mockSettings.activeStyleIds, ['st_global']);

    // Rewrite retries 8192 -> 4096 automatically
    const rewritten = await ctrl.api.rewritePrompt();
    assert.equal(rewriteAttempts, 2);
    assert.match(rewritten, /antique library/);

    // Batch generation (2 parallel images) with GPT Image quality + noChatImages
    const items = await ctrl.api.generateBatch({ batchOverride: 2 });
    assert.equal(items.length, 2);
    assert.equal(genCalls.length, 2);
    assert.equal(genCalls[0].style, 'high contrast noir');
    assert.equal(genCalls[0].options.quality, 'high');
    assert.equal(genCalls[0].options.negativePrompt, 'blurry hands');
    assert.equal(genCalls[0].options.keepAspectRatio, true);
    assert.equal(genCalls[0].options.noChatImages, true);

    // Metadata stores lightweight path + fields ONLY, zero base64!
    const storedJson = JSON.stringify(mockCtx.chatMetadata[studio.STUDIO_META_KEY]);
    assert.doesNotMatch(storedJson, /data:image\//);
    assert.doesNotMatch(storedJson, /iVBORw0KGgo/);

    // Send first item to chat (append mode updates message + swipe)
    await ctrl.sendItemToChat(items[0], 'append');
    assert.match(mockCtx.chat[0].mes, /data-iig-instruction=/);
    assert.equal(mockCtx.chat[0].swipes[0], mockCtx.chat[0].mes);

    // Deleting an item that IS in chat removes it from Studio list but does NOT delete file from disk
    await ctrl.deleteItem(items[0], { skipConfirm: true });
    assert.equal(deleted.length, 0);

    // Deleting an item NOT in chat and unreferenced DOES delete file from disk
    await ctrl.deleteItem(items[1], { skipConfirm: true });
    assert.deepEqual(deleted, [items[1].path]);

    ctrl.destroy();
});
