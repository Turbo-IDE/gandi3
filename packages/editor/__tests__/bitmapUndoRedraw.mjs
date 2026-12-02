// Run: node --test __tests__/bitmapUndoRedraw.mjs
// Execute actual cache and restore callback declarations, avoiding unrelated UI imports.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

const renderSource = fs.readFileSync(new URL('../src/paint2/render/render.ts', import.meta.url), 'utf8');
const editorSource = fs.readFileSync(new URL('../src/paint2/ui/useEditor.ts', import.meta.url), 'utf8');
const declaration = (source, name) => {
    const tree = ts.createSourceFile('source.ts', source, ts.ScriptTarget.Latest, true);
    let found;
    const visit = node => {
        if (ts.isVariableDeclaration(node) && node.name.getText(tree) === name) found = node.getText(tree);
        ts.forEachChild(node, visit);
    };
    visit(tree);
    assert.ok(found, `actual declaration ${name}`);
    return `const ${found};`;
};
const cache = ['mips', 'forgetMips', 'mipLevel', 'mipFor'].map(name => declaration(renderSource, name)).join('\n');
const restore = declaration(editorSource, 'restoreBitmap');
class Canvas {
    width = 2048; height = 2048; pixel = 'red';
    getContext() { return {
        drawImage: source => { this.pixel = source.pixel; },
        putImageData: snapshot => { this.pixel = snapshot.pixel; }
    }; }
}
const fixture = (callback = restore) => {
    const canvas = new Canvas();
    let node = {id: 'r', kind: 'raster', image: canvas, width: 2048, height: 2048};
    const scope = {
        document: {createElement: () => new Canvas()},
        latest: {current: {bitmap: {id: 'r', canvas}}},
        useCallback: fn => fn,
        setDocState: fn => { node = fn(node); },
        updateNode: (was, id, fn) => fn(was),
        withPixels: (was, image) => ({...was, image})
    };
    vm.createContext(scope);
    const js = ts.transpileModule(`${cache}\n${callback}\nglobalThis.api={mipFor,restoreBitmap};`, {
        compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS}
    }).outputText;
    vm.runInContext(js, scope);
    return {canvas, api: scope.api, paint: () => scope.api.mipFor(node, 0.2).pixel};
};

test('bitmap undo and redo invalidate reduced-zoom pixels immediately', () => {
    const {canvas, api, paint} = fixture();
    assert.equal(paint(), 'red'); // cache original image
    api.restoreBitmap({width: 2048, height: 2048, pixel: 'blue'});
    assert.equal(canvas.pixel, 'blue');
    assert.equal(paint(), 'blue', 'undo repaint reads restored pixels without a pointer event');
    api.restoreBitmap({width: 2048, height: 2048, pixel: 'red'});
    assert.equal(paint(), 'red', 'redo also refreshes the same canvas identity');
});

test('regression fixture demonstrates historical stale mip cache without invalidation', () => {
    const historical = restore.replace('forgetMips(now.canvas);', '');
    assert.notEqual(historical, restore, 'fixture removes only the invalidation under test');
    const {canvas, api, paint} = fixture(historical);
    assert.equal(paint(), 'red');
    api.restoreBitmap({width: 2048, height: 2048, pixel: 'blue'});
    assert.equal(canvas.pixel, 'blue', 'model pixels already changed');
    assert.equal(paint(), 'red', 'historical renderer remains stale despite new document');
});
