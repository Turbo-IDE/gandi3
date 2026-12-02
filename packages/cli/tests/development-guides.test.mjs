import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {developmentGuides, developmentGuideTopics, getDevelopmentGuide} from '../lib/development-guides.mjs';
import {guides} from '../lib/guides.mjs';
import {commandHelp} from '../lib/project-guides.mjs';
import {validateToolArgs, requiresBinding, toolContract} from '../lib/tool-contract.mjs';

const bin = fileURLToPath(new URL('../bin/gandi.mjs', import.meta.url));
// Any accidental paired-runtime lookup fails on this invalid endpoint; offline commands must not touch it.
const env = {...process.env, GANDI_CLI_ENDPOINT: 'https://invalid.example/offline-only'};
const invoke = args => {
    const result = spawnSync(process.execPath, [bin, ...args], {env, encoding: 'utf8', timeout: 5000});
    assert.equal(result.status, 0, `${args.join(' ')}: ${result.stderr || result.error}`);
    return result.stdout;
};

test('development topics work offline through the real CLI and shared readonly contract', () => {
    assert.equal(Object.isFrozen(developmentGuides), true);
    assert.equal(developmentGuideTopics.length, 5);
    for (const topic of developmentGuideTopics) {
        assert.equal(guides[topic], getDevelopmentGuide(topic));
        assert.equal(JSON.parse(invoke(['guide', topic])).content, developmentGuides[topic]);
        assert.deepEqual(validateToolArgs('get_guide', {topic}), {topic});
        assert.equal(requiresBinding('get_guide', {topic}), false);
        assert.ok(toolContract.get_guide.inputSchema.properties.topic.enum.includes(topic));
        assert.ok(commandHelp.guide.includes(topic));
    }
    assert.equal(getDevelopmentGuide('toString'), null);
    assert.equal(getDevelopmentGuide('missing'), null);
    assert.throws(() => validateToolArgs('get_guide', {topic: 'invented'}), e => e.code === 'E_ARGS');
});

test('fresh-agent help, startup and project entry point expose the standard', () => {
    const help = invoke(['--help']);
    for (const topic of developmentGuideTopics) assert.ok(help.includes(topic));
    assert.match(help, /npm install -g @kukemc\/gandi-cli/);
    assert.match(guides.start, /before writing a game.*guide development/);
    assert.match(guides.project, /Before planning substantial work read guide development/);
    assert.match(guides.extensions, /guide recommended-extensions/);
    assert.match(guides.development, /maintainability/);
});

test('curated toolbox covers every user recommendation without claiming exhaustive or installed schemas', () => {
    const content = guides['recommended-extensions'];
    for (const name of ['gandiPhysics', 'gandiLighting', 'gandiParticles', 'GandiKamera',
        '图层管理', '高级数据结构', '多莉 Pro', '局部变量', '字符串处理', '白猫的本地存储',
        '白猫的高级鼠标', '白猫的输入框', '艺术字', 'canvas', '高级画笔']) assert.ok(content.includes(name), name);
    assert.match(content, /side-view AND top-down/);
    assert.match(content, /ANY screen movement/);
    assert.match(content, /FULL current blocks\/docs/);
    for (const id of ['layerManager', 'moreDataTypes', 'witCat.dollyPro', 'shikiScopeVar', 'strmani',
        'WitCatIndexedDB', 'WitCatMouse', 'WitCatInput', 'text', 'CCWCanvasV2']) assert.ok(content.includes(`ID ${id}`), id);
    assert.match(content, /SKIP name-search/);
    assert.match(content, /ONLY for new recommendations/);
    assert.match(content, /NOT GandiDolly/);
    assert.match(content, /unknown, not absent/);
    assert.match(content, /runnable:false/);
    assert.match(content, /normal authorization/);
    assert.match(content, /performance/);
    assert.match(content, /IndexedDB/);
    assert.match(content, /high-quality rendering/);
});

test('organization, visuals and settings distinguish supported syntax from future APIs', () => {
    assert.match(guides.organization, /movement\/physics\.js/);
    assert.match(guides.organization, /NOT a JS module/);
    assert.match(guides.organization, /not a substitute for persistent visual block comments/);
    assert.match(guides.layout, /@at\(820, 40\)/);
    assert.match(guides.layout, /frame\("Lifecycle"/);
    assert.match(guides.layout, /NO intelligent multi-column layout CLI command/);
    assert.match(guides.layout, /stage screenshot does not prove code layout/);
    assert.match(guides['project-settings'], /NO dedicated, supported project-settings read\/write/);
    assert.match(guides['project-settings'], /human change/);
    assert.match(guides['project-settings'], /original Scratch compatibility/);
    assert.match(guides['project-settings'], /hidden TurboWarp configuration comments/);
});
