import assert from 'node:assert/strict';
import {build} from 'esbuild';
const bundle = await build({stdin: {contents: `export {stageCaptureCapabilities,stageCaptureDescription,viewStage} from './src/agent/view';`,
    resolveDir: process.cwd(), loader: 'ts'}, bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    alias: {'@': process.cwd() + '/src'}, plugins: [{name: 'view-dependency-stubs', setup(p) {
        p.onResolve({filter: /^@\//}, a => ({path: a.path, namespace: 'view-stub'}));
        p.onLoad({filter: /.*/, namespace: 'view-stub'}, a => ({contents: a.path === '@/vm/engine' ?
            `export const engine=globalThis.testEngine;` : a.path === '@/blocks/loadBlockly' ? `export const loadBlockly=()=>{};` :
            a.path === '@/blocks/colours' ? `export const blocklyColours=()=>{};` : `export const preparePlaceholders=()=>{};`, loader: 'js'}));
    }}]});
let captures = 0;
globalThis.testEngine = {vm: {runtime: {renderer: {}}}, captureStage(w,h,f) {captures++; return `data:image/${f};base64,dGVzdA==`;}};
const {stageCaptureCapabilities,stageCaptureDescription,viewStage} = await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
for (const runner of ['background', 'host-stage']) {
    const capabilities = stageCaptureCapabilities(runner);
    assert.deepEqual(capabilities.surfaces.filter(s => s.supported).map(s => s.id), ['renderer']);
    const description = stageCaptureDescription(runner);
    assert.ok(description.included.some(s => s.includes('say/think bubbles')));
    assert.ok(description.excluded.some(s => s.includes('extension HTML/iframe')));
    assert.ok(description.excluded.some(s => s.includes('variable/list monitors')));
    assert.ok(description.excluded.some(s => s.includes('editor chrome')));
    assert.equal(description.includesUI, false);
    assert.equal(description.capabilities.unsupportedSurfaces[0].supported, false);
}
const shot = viewStage(480.4, 360.4, 'jpeg');
assert.equal(shot.width, 480); assert.equal(shot.height, 360);
assert.equal(shot.describes.surface, 'renderer'); assert.equal(captures, 1);
assert.throws(() => viewStage(480, 360, 'png', 'host-composited'), e => e.code === 'E_CAPTURE_SURFACE' && !!e.details.capabilities);
assert.equal(captures, 1, 'unsupported surface rejected before capture');
console.log('Capture discovery exposes actual renderer surface, included bubbles, excluded DOM overlays/monitors/chrome, and rejects unsupported composition');
