const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'index.js'), 'utf8');

const grab = name => {
    const start = source.indexOf(`function ${name}(`);
    assert.ok(start >= 0, `Missing function ${name}`);
    const end = source.slice(start).search(/\r?\n\}\r?\n/);
    return source.slice(start, start + end + source.slice(start + end).indexOf('}') + 1);
};

test('normalizeInstructionAspectRatioMode and pickInstructionAspectRatio handle inherit, fixed, and non-repeating random', () => {
    const ctx = vm.createContext({ Math });
    const snippet = [
        source.match(/const INSTRUCTION_ASPECT_RATIO_MODES = [^\r\n]+/)[0],
        source.match(/const RANDOM_INSTRUCTION_ASPECT_RATIOS = [^\r\n]+/)[0],
        grab('normalizeInstructionAspectRatioMode'),
        grab('pickInstructionAspectRatio'),
        'globalThis.normalize = normalizeInstructionAspectRatioMode;',
        'globalThis.pick = pickInstructionAspectRatio;',
    ].join('\n');
    vm.runInContext(snippet, ctx);

    assert.equal(ctx.normalize(''), 'inherit');
    assert.equal(ctx.normalize('invalid'), 'inherit');
    assert.equal(ctx.normalize('random'), 'random');
    assert.equal(ctx.normalize('2:3'), '2:3');
    assert.equal(ctx.normalize('16:9'), '16:9');
    assert.equal(ctx.normalize('random_23_169'), 'random_23_169');

    assert.equal(ctx.pick({ aspectRatioMode: 'inherit' }, {}, '2:3'), '');
    assert.equal(ctx.pick({ aspectRatioMode: '3:2' }, {}, '2:3'), '3:2');

    const pairSeen = new Set();
    for (let i = 0; i < 40; i++) {
        const picked = ctx.pick({ aspectRatioMode: 'random_23_169' }, {}, '');
        assert.ok(['2:3', '16:9'].includes(picked), `Unexpected random_23_169 ratio ${picked}`);
        pairSeen.add(picked);
    }
    assert.equal(pairSeen.size, 2, 'random_23_169 should produce both 2:3 and 16:9');
    assert.match(source, /<option value="random_23_169">Случайный \(2:3 \/ 16:9\)<\/option>/);
    assert.match(source, /Target canvas format: \$\{targetAspect\} \(horizontal widescreen/);
    assert.match(source, /Target canvas format: \$\{targetAspect\} \(vertical portrait/);
    assert.match(source, /getPromptGenerationContext\(message, instruction, settings, \{ slotIndex, aspectRatio \}\)/);

    let prev = '';
    const seen = new Set();
    for (let i = 0; i < 40; i++) {
        const next = ctx.pick({ aspectRatioMode: 'random' }, {}, prev);
        assert.ok(['2:3', '3:2', '1:1', '9:16', '16:9'].includes(next), `Unexpected ratio ${next}`);
        if (prev) assert.notEqual(next, prev, 'Random mode should avoid repeating the previous ratio');
        prev = next;
        seen.add(next);
    }
    assert.ok(seen.size >= 3, 'Random mode should cycle across multiple formats');
});

test('slot keys keep slot 1 backward compatible and isolate slot 2', () => {
    const ctx = vm.createContext({});
    vm.runInContext([
        grab('getPromptBlockKey'),
        grab('getPromptSlotControllerKey'),
        'globalThis.blockKey = getPromptBlockKey;',
        'globalThis.ctrlKey = getPromptSlotControllerKey;',
    ].join('\n'), ctx);

    assert.equal(ctx.blockKey(1), 'iig_prompt_block');
    assert.equal(ctx.blockKey(2), 'iig_prompt_block_2');
    assert.equal(ctx.ctrlKey(7, 1), 7);
    assert.equal(ctx.ctrlKey(7, 2), '7:2');
});

test('dual-slot settings UI, parallel auto-generation, and instant MESSAGE_RECEIVED scheduling are wired', () => {
    assert.match(source, /id="iig_prompt_instruction_ratio_mode"/);
    assert.match(source, /id="iig_dual_prompt_enabled"/);
    assert.match(source, /id="iig_second_prompt_instruction_select"/);
    assert.match(source, /dualPromptEnabled:\s*false/);
    assert.match(source, /secondPromptInstructionId:\s*''/);
    assert.match(source, /Promise\.allSettled\(jobs\)/);
    assert.match(source, /iig-prompt-slot-2/);
    assert.match(source, /iig-dual-actions-bar/);
    assert.match(source, /iig-prompt-generate-both/);
    assert.match(source, /iig-image-from-prompt-both/);
    assert.match(source, /iig-slot-card-1/);
    assert.match(source, /iig-slot-card-2/);
    assert.match(source, /iig-dual-figure-sep/);
    assert.match(source, /setTimeout\(\(\) => \{\s*if \(pendingAutoPrompts\.delete\(id\)\) maybeAutoGeneratePrompt\(id\);\s*\}, 0\);/);
});

test('nameLeadsTagIndex matches character names even after spatial prefixes without commas', () => {
    const ctx = vm.createContext({
        decodeNumericEntities: s => String(s || ''),
        nameRegexps: (names, leading) => names.map(name => new RegExp((leading ? '^' : '\\b') + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i')),
    });
    vm.runInContext([
        grab('nameLeadsTagIndex'),
        'globalThis.lead = nameLeadsTagIndex;',
    ].join('\n'), ctx);

    assert.equal(ctx.lead(['Alice'], '1girl right side Alice sitting up, cream blouse'), 0);
    assert.equal(ctx.lead(['Bob'], '1boy left side Bob leaning back, linen shirt'), 0);
    assert.equal(ctx.lead(['Alice'], 'girl, foreground left Alice smiling'), 1);
    assert.equal(ctx.lead(['Bob'], 'girl, left side, looking at Bob'), -1);
});
