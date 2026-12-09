'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const indexSource = fs.readFileSync(path.join(ROOT, 'index.js'), 'utf8');

function grab(name, prefix = 'function') {
    const start = indexSource.indexOf(`${prefix} ${name}(`);
    assert.ok(start >= 0, `${name} must exist in index.js`);
    let depth = 0;
    for (let i = indexSource.indexOf('{', start); i < indexSource.length; i++) {
        if (indexSource[i] === '{') depth++;
        else if (indexSource[i] === '}' && --depth === 0) return indexSource.slice(start, i + 1);
    }
    throw new Error(`unterminated ${name}`);
}

function grabConst(name) {
    const start = indexSource.indexOf(`const ${name} =`);
    assert.ok(start >= 0, `${name} must exist in index.js`);
    const end = indexSource.indexOf(';', start);
    return indexSource.slice(start, end + 1);
}

let studio;
test.before(async () => {
    studio = await import(pathToFileURL(path.join(ROOT, 'studio.js')).href);
});

test('Finding 1: buildGeminiRequestCandidates uses x-goog-api-key header and redactSecrets scrubs keys and ?key= params', () => {
    const settings = {
        apiKey: 'AIzaSySecretKeyForTest12345',
        novelaiApiKey: 'nai-secret-token-999999',
        promptGenApiKey: '',
        wardrobeDescApiKey: '',
        refGenApiKey: '',
    };
    const logs = [];
    const ctx = vm.createContext({
        getSettings: () => settings,
        logBuffer: [],
        MAX_LOG_ENTRIES: 200,
        console: {
            log: (...a) => logs.push(a.join(' ')),
            warn: (...a) => logs.push(a.join(' ')),
            error: (...a) => logs.push(a.join(' ')),
        },
        normalizeApiKey: v => String(v || '').trim().replace(/^Bearer\s+/i, ''),
    });
    vm.runInContext([
        grab('redactSecrets'),
        grab('iigLog'),
        grab('buildGeminiRequestCandidates'),
    ].join('\n'), ctx);

    const candidates = ctx.buildGeminiRequestCandidates('https://generativelanguage.googleapis.com', 'gemini-2.5-flash-image', settings.apiKey);
    assert.equal(candidates.length, 1);
    assert.doesNotMatch(candidates[0].url, /key=|AIzaSySecret/);
    assert.equal(candidates[0].headers['x-goog-api-key'], settings.apiKey);

    ctx.iigLog('ERROR', 'Failed https://generativelanguage.googleapis.com/v1beta?key=AIzaSyAnotherKey999 token=nai-secret-token-999999');
    assert.equal(ctx.logBuffer.length, 1);
    assert.doesNotMatch(ctx.logBuffer[0], /AIzaSySecret|AIzaSyAnotherKey999|nai-secret-token-999999/);
    assert.doesNotMatch(logs[0], /AIzaSySecret|AIzaSyAnotherKey999|nai-secret-token-999999/);
    assert.match(ctx.logBuffer[0], /\?key=\[redacted\]/);
    assert.match(ctx.logBuffer[0], /\[redacted\]/);
});

test('Finding 2: NPC panel and settings form escape dynamic strings with escapeHtml', () => {
    const npcBlockStart = indexSource.indexOf('const outfitsHtml = npc.outfits.map');
    const npcBlockEnd = indexSource.indexOf("detailsPanel.querySelectorAll('.npc-outfit-card')", npcBlockStart);
    assert.ok(npcBlockStart > 0 && npcBlockEnd > npcBlockStart);
    const npcBlock = indexSource.slice(npcBlockStart, npcBlockEnd);

    assert.match(npcBlock, /escapeHtml\(outfit\.id\)/);
    assert.match(npcBlock, /escapeHtml\(outfit\.name\)/);
    assert.match(npcBlock, /escapeHtml\([^\n]*npc\.appearance \|\| ''\)/);
    assert.match(npcBlock, /escapeHtml\(activeNpcOutfit\.name\)/);
    assert.match(npcBlock, /escapeHtml\(activeNpcOutfit\.id\)/);
    assert.match(npcBlock, /escapeHtml\(activeNpcOutfit\.description \|\| ''\)/);
    assert.doesNotMatch(npcBlock, /\$\{(outfit\.name|outfit\.id|npc\.appearance|activeNpcOutfit\.(name|id|description))\b/);

    for (const field of [
        'settings.endpoint',
        'settings.apiKey',
        'settings.model',
        'settings.defaultStyle',
        'settings.wardrobeDescEndpoint',
        'settings.wardrobeDescApiKey',
        'settings.wardrobeDescModel',
        'settings.refGenEndpoint',
        'settings.refGenApiKey',
        'settings.refGenModel',
    ]) {
        assert.match(indexSource, new RegExp(`escapeHtml\\(${field.replace('.', '\\.')}`));
    }
});

test('Finding 3: cardVisual slug & palette reject XSS and CSS injection both at import and at render', () => {
    const ctx = vm.createContext({
        WARDROBE_CATEGORIES: { full: 'Весь образ' },
        WARDROBE_BASE64_RE: /^[A-Za-z0-9+/=\s]+$/,
        normalizeWardrobeTags: v => (Array.isArray(v) ? v : []),
        normalizeRefGenFlags: () => ({}),
    });
    vm.runInContext([
        grab('escapeHtml'),
        grab('sanitizeVisualSlug'),
        grab('sanitizeHexColor'),
        grab('presetSvgArtwork'),
        grab('renderPresetCardVisual'),
        grab('sanitizeImportedWardrobeItem'),
    ].join('\n'), ctx);

    const imported = ctx.sanitizeImportedWardrobeItem({
        id: 'x1',
        name: 'Bad Visual',
        description: 'pink gloss',
        target: 'char',
        cardVisual: {
            kind: 'makeup"><img src=x onerror=alert(1)>',
            slug: 'party"><script>alert(1)</script>',
            emoji: '💋',
            palette: ['red;background-image:url(https://evil.example/leak)', '#12ab34', 'expression(alert(1))'],
            subtitle: '<b>sub</b>',
        },
    }, 'makeup');
    assert.equal(imported.cardVisual.slug, '');
    assert.deepEqual(imported.cardVisual.palette, ['#ffb6c1', '#12ab34', '#241a1e']);

    const rendered = ctx.renderPresetCardVisual({
        kind: 'makeup',
        slug: 'party"><img src=x onerror=PWN1>',
        palette: ['red;url(https://evil.example)', '#abcdef', '"><svg onload=PWN2>'],
        subtitle: '<script>PWN3</script>',
    });
    assert.doesNotMatch(rendered, /onerror=|onload=|<script>|PWN1|PWN2|evil\.example|url\(https:/i);
    assert.match(rendered, /&lt;script&gt;PWN3&lt;\/script&gt;/);

    const validSvg = ctx.presetSvgArtwork('outfit', 'gothic', ['#cf3e5f', '#4b2a3c', '#1c1520']);
    assert.match(validSvg, /#cf3e5f/);
    assert.match(validSvg, /stroke="#cf3e5f"/);
});

test('Finding 4: isSafeImageSrc and downloadGeneratedImage block javascript:, external http(s), //, and svg data URIs', () => {
    let clickedHref = null;
    const fakeDoc = {
        createElement: () => ({ clickCalled: false, set href(v) { this._h = v; }, get href() { return this._h; }, click() { clickedHref = this._h; }, remove() {} }),
        body: { appendChild() {} },
    };
    const ctx = vm.createContext({ document: fakeDoc });
    vm.runInContext([
        grab('isSafeImageSrc'),
        grab('downloadGeneratedImage'),
    ].join('\n'), ctx);

    assert.equal(ctx.isSafeImageSrc('/user/images/Seraphina/a.png'), true);
    assert.equal(ctx.isSafeImageSrc('user/images/Seraphina/a.png'), true);
    assert.equal(ctx.isSafeImageSrc('data:image/png;base64,iVBORw0KGgo='), true);
    assert.equal(ctx.isSafeImageSrc('blob:http://127.0.0.1:8000/123'), true);

    for (const evil of [
        'javascript:alert(1)',
        'JAVASCRIPT:alert(1)',
        'https://evil.example/leak.png',
        'http://evil.example/leak.png',
        '//evil.example/leak.png',
        'data:image/svg+xml;base64,PHN2Zz4=',
        'data:text/html,<script>alert(1)</script>',
        '/../etc/passwd',
        '/user/images/../../secret.png',
        '',
    ]) {
        assert.equal(ctx.isSafeImageSrc(evil), false, `must reject ${evil}`);
        clickedHref = null;
        ctx.downloadGeneratedImage(evil);
        assert.equal(clickedHref, null, `downloadGeneratedImage must ignore ${evil}`);
    }

    ctx.downloadGeneratedImage('/user/images/Seraphina/ok.png');
    assert.equal(clickedHref, '/user/images/Seraphina/ok.png');
});

test('Finding 5: sanitizeStudioImagePath in studio.js allows only local paths and blocks http(s), //, javascript, and traversal', () => {
    assert.equal(studio.sanitizeStudioImagePath('user/images/test/a.png'), '/user/images/test/a.png');
    assert.equal(studio.sanitizeStudioImagePath('/user/images/test/a.png'), '/user/images/test/a.png');
    assert.equal(studio.sanitizeStudioImagePath('user\\images\\test\\a.png'), '/user/images/test/a.png');

    for (const bad of [
        'https://evil.example/leak.png',
        'http://evil.example/leak.png',
        '//evil.example/leak.png',
        'javascript:alert(1)',
        'data:text/html,hi',
        '../secrets.json',
        '/user/images/../../secrets.json',
        '',
    ]) {
        assert.equal(studio.sanitizeStudioImagePath(bad), '', `must reject ${bad}`);
    }

    const safeTag = studio.buildStudioImageTag({ prompt: 'cat', imagePath: 'https://evil.example/x.png' });
    assert.doesNotMatch(safeTag, /evil\.example/);
});

test('Studio chat-bar button stays visible when enabled === false as long as studioButtonVisible !== false', () => {
    const classes = new Set();
    const fakeBtn = {
        style: {},
        classList: {
            toggle: (name, force) => (force ? classes.add(name) : classes.delete(name)),
        },
    };
    const settings = { enabled: false, studioButtonVisible: true };
    const ctx = vm.createContext({
        iigStudioBtn: fakeBtn,
        document: { getElementById: () => fakeBtn },
        getSettings: () => settings,
    });
    vm.runInContext(grab('updateStudioBarButtonVisibility'), ctx);

    ctx.updateStudioBarButtonVisibility();
    assert.equal(classes.has('hidden'), false);
    assert.equal(fakeBtn.style.display, '');

    settings.studioButtonVisible = false;
    ctx.updateStudioBarButtonVisibility();
    assert.equal(classes.has('hidden'), true);
    assert.equal(fakeBtn.style.display, 'none');
});
