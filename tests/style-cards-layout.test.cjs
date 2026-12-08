const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const cssPath = path.join(__dirname, '..', 'style.css');
const cssBuf = fs.readFileSync(cssPath);
const css = cssBuf.toString('utf8');

function extractBlock(selectorPattern) {
    const re = new RegExp(`${selectorPattern}\\s*\\{([^}]*)\\}`, 'm');
    const match = css.match(re);
    assert.ok(match, `Expected CSS block matching ${selectorPattern}`);
    return match[1];
}

test('style.css is encoded as UTF-8 without BOM', () => {
    assert.ok(!(cssBuf[0] === 0xef && cssBuf[1] === 0xbb && cssBuf[2] === 0xbf), 'style.css must not start with a UTF-8 BOM');
});

test('style gallery grid locks implicit row sizing to max-content so iOS WebKit cannot collapse cards under max-height', () => {
    const block = extractBlock('\\.iig-style-gallery-grid,\\s*#iig_style_gallery_grid');
    assert.match(block, /\bdisplay\s*:\s*grid\b/);
    assert.match(block, /\bgrid-auto-rows\s*:\s*max-content\b/);
    assert.match(block, /\balign-content\s*:\s*start\b/);
    assert.match(block, /\boverflow-y\s*:\s*auto\b/);
    assert.match(block, /-webkit-overflow-scrolling\s*:\s*touch\b/);
    assert.match(block, /\bflex-shrink\s*:\s*0\b/);
});

test('style cards preserve full vertical height and resist collapse inside grid/flex and custom themes', () => {
    const card = extractBlock('\\.iig-style-card,\\s*#iig_style_gallery_grid\\s+\\.iig-style-card');
    assert.match(card, /\bdisplay\s*:\s*flex\b/);
    assert.match(card, /\bflex-direction\s*:\s*column\b/);
    assert.match(card, /\bheight\s*:\s*auto\b/);
    assert.match(card, /\bmin-height\s*:\s*max-content\b/);
    assert.match(card, /\bmin-width\s*:\s*0\b/);
    assert.match(card, /\bflex-shrink\s*:\s*0\b/);
    assert.match(card, /\boverflow\s*:\s*hidden\b/);
    assert.match(card, /\boverflow\s*:\s*clip\b/);
});

test('style card preview, body, and actions keep non-shrinking vertical structure', () => {
    const preview = extractBlock('\\.iig-style-preview,\\s*#iig_style_gallery_grid\\s+\\.iig-style-preview');
    assert.match(preview, /\bflex\s*:\s*0\s+0\s+92px\b/);
    assert.match(preview, /\bheight\s*:\s*92px\b/);
    assert.match(preview, /\bmin-height\s*:\s*92px\b/);

    const previewImg = extractBlock('\\.iig-style-preview\\s+img,\\s*#iig_style_gallery_grid\\s+\\.iig-style-preview\\s+img');
    assert.match(previewImg, /\bdisplay\s*:\s*block\b/);
    assert.match(previewImg, /\bobject-fit\s*:\s*cover\b/);

    const body = extractBlock('\\.iig-style-body,\\s*#iig_style_gallery_grid\\s+\\.iig-style-body');
    assert.match(body, /\bflex\s*:\s*1\s+0\s+auto\b/);
    assert.match(body, /\bmin-width\s*:\s*0\b/);

    const actions = extractBlock('\\.iig-style-actions,\\s*#iig_style_gallery_grid\\s+\\.iig-style-actions');
    assert.match(actions, /\bflex-shrink\s*:\s*0\b/);
    assert.match(actions, /\bmargin-top\s*:\s*auto\b/);
});
