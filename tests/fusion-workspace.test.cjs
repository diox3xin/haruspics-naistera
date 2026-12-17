'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.resolve(__dirname, '..');
const source = fs.readFileSync(path.join(root, 'index.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'style.css'), 'utf8');

test('SillyTavern settings exposes a launcher and the full settings UI is portalled into a separate window', () => {
    assert.match(source, /class="iig-fusion-launcher" id="iig_open_fusion_btn"/);
    assert.match(source, /function mountFusionApplication\(settingsRoot\)/);
    assert.match(source, /document\.body\.appendChild\(overlay\)/);
    assert.match(source, /overlay\.querySelector\('\.iig-fusion-nav-host'\)\.appendChild\(nav\)/);
    assert.match(source, /overlay\.querySelector\('\.iig-fusion-pane-host'\)\.appendChild\(panes\)/);
    assert.match(source, /source\.hidden = true/);
    assert.match(source, /organizeSettingsTabs\(\);\s*mountFusionApplication\(document\.getElementById\('iig_settings_root'\)\);\s*bindSettingsEvents\(\)/);
    assert.doesNotMatch(source, /inline-drawer-toggle inline-drawer-header/);
});

test('existing settings tabs, API deep links, and saved tab state work in the portal', () => {
    assert.match(source, /document\.querySelector\('#iig-fusion-overlay'\) \|\| document\.querySelector\('#iig_settings_root'\)/);
    assert.match(source, /function openExtensionApiSettingsPanel\(\)\s*\{[\s\S]*?openFusionWindow\('main', 'api'\)/);
    assert.match(source, /function refreshFusionWindowHeader\(/);
    assert.match(source, /saveSettings\(\);\s*\n\s*\n\s*fusionPreviousFocus = document\.activeElement/);
});

test('workspace closes with its controls, backdrop, or Escape and is responsive', () => {
    assert.match(source, /\.iig-fusion-close[\s\S]*?addEventListener\('click', closeFusionWindow\)/);
    assert.match(source, /if \(event\.target === overlay\) closeFusionWindow\(\)/);
    assert.match(source, /event\.key !== 'Escape'/);
    assert.match(css, /\.iig-fusion-overlay\s*\{[\s\S]*?position:\s*fixed;[\s\S]*?inset:\s*0;/);
    assert.match(css, /@media \(max-width: 900px\)[\s\S]*?\.iig-fusion-body/);
    assert.match(css, /@media \(max-width: 600px\)[\s\S]*?\.iig-fusion-window/);
});

test('the two selected branch feature sets are represented in the combined workspace', () => {
    assert.match(source, /import \{ createStudioController \} from '\.\/studio\.js'/);
    assert.match(source, /function applyNpcListSearch\(container, query\)/);
    assert.match(source, /function wardrobeCardSizeControlHtml/);
    assert.match(source, /function bindWardrobeViewControl/);
    assert.match(source, /wardrobeHiddenTags: \[\]/);
    assert.match(source, /iig-wardrobe-hide-tags-mode/);
});


test('Fusion opens directly from the SillyTavern top bar without opening Extensions first', () => {
    assert.match(source, /function mountFusionTopLauncher\(\)/);
    assert.match(source, /document\.getElementById\('top-settings-holder'\) \|\| document\.getElementById\('top-bar'\)/);
    assert.match(source, /host\.insertBefore\(launcher, extensionsDrawer\)/);
    assert.match(source, /button\.addEventListener\('click', \(\) => openFusionWindow\(\)\)/);
});

test('Fusion opens on a dashboard with direct one-click routes to its main tools', () => {
    assert.match(source, /function showFusionHome\(/);
    assert.match(source, /Твоя визуальная мастерская/);
    assert.match(source, /data-fusion-open-tab="people" data-fusion-open-sub="profiles"/);
    assert.match(source, /data-fusion-open-tab="prompt" data-fusion-open-sub="generator"/);
    assert.match(source, /data-fusion-open-tab="wardrobe" data-fusion-open-sub="outfits"/);
    assert.match(source, /function navigateFusionTo\(tabId, subId\)/);
    assert.match(css, /\.iig-fusion-home-grid\s*\{[^}]*display:\s*grid/s);
});


test('mobile has a visible body-level launcher independent of the hidden SillyTavern settings drawer', () => {
    assert.match(source, /function mountFusionMobileLauncher\(\)/);
    assert.match(source, /button\.id = 'iig-fusion-mobile-launcher'/);
    assert.match(source, /document\.body\.appendChild\(button\)/);
    assert.match(source, /mountFusionMobileLauncher\(\);/);
    assert.match(source, /button\.addEventListener\('click', \(\) => openFusionWindow\(\)\)/);
    assert.match(css, /\.iig-fusion-mobile-launcher\s*\{[^}]*position:\s*fixed/s);
});

test('Fusion main content scrolls as one page on desktop and mobile', () => {
    assert.match(css, /\.iig-fusion-main\s*\{[^}]*overflow-y:\s*auto/s);
    assert.match(css, /-webkit-overflow-scrolling:\s*touch/);
    assert.match(css, /\.iig-fusion-pane-host\s*\{[^}]*overflow:\s*visible/s);
    assert.match(css, /height:\s*100vh;\s*height:\s*100dvh/);
});


test('inline image prompt panel uses the Fusion 2.0 purple glass theme', () => {
    assert.match(css, /\.iig-prompt-panel\.iig-pp\s*\{[^}]*--iig-accent:\s*#b69aff/s);
    assert.match(css, /\.iig-pp\.iig-pp-pill|\.iig-pp \.iig-pp-pill/);
    assert.match(css, /\.iig-pp \.iig-prompt-value,[\s\S]*?background:\s*rgba\(10, 8, 17, \.56\)/);
});

test('quick wardrobe modal shares the Fusion palette without changing its markup or behavior', () => {
    assert.match(css, /#iig-wardrobe-modal\s*\{[^}]*--iig-wr-accent:\s*#b69aff/s);
    assert.match(css, /#iig-wardrobe-modal \.iig-wardrobe-tab\.iig-tab-active/);
    assert.match(css, /#iig-wardrobe-modal \.iig-wardrobe-card\.iig-card-active/);
    assert.match(css, /#iig-wardrobe-modal-overlay\s*\{[^}]*z-index:\s*2147482800/s);
});


test('wardrobe reference generator can optionally apply the active settings style', () => {
    assert.match(source, /refGenUseSettingsStyle:\s*false/);
    assert.match(source, /id="iig_refgen_use_settings_style"/);
    assert.match(source, /function buildRefGenEffectivePrompt\(state = \{\}\)/);
    assert.match(source, /settingsStylePrompt:\s*useSettingsStyle\s*\?\s*String\(buildEffectiveStyle\(''\)/);
    assert.match(source, /Art style \(selected in extension settings\):/);
    assert.match(source, /s\.generatedPrompt = buildRefGenEffectivePrompt\(generationState\)/);
    assert.match(source, /finalPrompt:\s*String\(state\.generatedPrompt \|\| state\.finalPrompt \|\| ''\)/);
});

test('wardrobe reference style option has a matching responsive UI treatment', () => {
    assert.match(css, /\.iig-refgen-style-option/);
    assert.match(css, /\.iig-refgen-style-toggle/);
});
