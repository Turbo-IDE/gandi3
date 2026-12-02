const test = require('tap').test;
const fs = require('fs');
const path = require('path');
const {prepareExtensionScript, createModuleImporter} = require('../../src/extension-support/extension-load-helper');

// 只准备实际字节，绝不执行扩展，也不启动网络或编辑器。
test('扩展导入语法边界：字面量通过，真实依赖图拒绝', async t => {
    const originalFetch = global.fetch;
    const marker = '__extensionSyntaxExecuted';
    let source;
    global.fetch = async url => ({ok: true, url, text: async () => source});
    const prepare = text => {
        source = text;
        return prepareExtensionScript('https://extensions.test/bundle.js');
    };
    try {
        const accepted = [
            'const text = "Trailing comma is not allowed in import()";',
            "const text = 'escaped \\' import()';",
            '// import("./comment.js")\n/* import /* nested-looking */ const ok = 1;',
            'const pattern = /import\\s*\\(\\)/g;',
            'const pattern = /[\\/\\]import()]/;',
            'const text = `import("raw") \\${import("escaped")} \\` tail`;',
            'const text = `outer ${`inner raw import() ${"string import()"}`}`;',
            'const object = {import() { return 1; }}; object.import(); object["import"]();',
            'class Example { import() {} }; new Example().import();',
            'const ratio = 4 / 2 / 1; if (ratio) /import\\(/.test("import(");',
            'return;'
        ];
        for (const text of accepted) {
            const script = await prepare(text);
            t.type(script.execute, 'function', `可安全分析：${text}`);
        }
        // \u771F\u7684 import() \u4E0D\u518D\u62D2\u7EDD\uFF0C\u800C\u662F\u6539\u9053\u5230\u52A0\u8F7D\u5668\uFF1A\u6570\u4E00\u6570\u6539\u4E86\u51E0\u5904\uFF0C\u786E\u8BA4\u5B57\u9762\u91CF\u91CC\u7684\u6CA1\u88AB\u78B0\u3002
        const rewritten = [
            ['import("./dependency.js");', 1],
            ['import /* interposed */ ("./dependency.js");', 1],
            ['import // interposed\n ("./dependency.js");', 1],
            ['import\u00a0\u2028("./dependency.js");', 1],
            ['import/**/\uFEFF(/* computed */ String("./dependency.js"));', 1],
            ['import((("./parenthesized.js")));', 1],
            ['if (false) import("./unreachable.js");', 1],
            ['function late() { return import(`./${name}.js`); }', 1],
            ['const template = `raw ${import("./template.js")}`;', 1],
            ['const template = `outer ${`inner ${import("./nested.js")}`}`;', 1],
            ['const pattern = /import\\(/; import("./after-regex.js");', 1],
            ['const ratio = 4 / 2; import("./after-division.js");', 1],
            ['const text = "import()"; import(import("./a.js"));', 2]
        ];
        for (const [text, count] of rewritten) {
            const script = await prepare(text);
            // \u540D\u5B57\u91CC\u4E0D\u80FD\u76F4\u63A5\u653E\u539F\u6587\uFF1AU+2028 \u4F1A\u628A TAP \u8F93\u51FA\u65AD\u6210\u4E24\u884C\u3002
            const name = text.replace(/[^\x20-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
            t.equal(script.imports, count, `import() \u6539\u9053\u5230\u52A0\u8F7D\u5668\uFF1A${name}`);
        }
        const rejected = [
            'import "./static.js";',
            'export default {};',
            'console.log(import.meta.url);',
            'await Promise.resolve();',
            'const bad = "unterminated;',
            'const bad = /unterminated;'
        ];
        for (const [index, text] of rejected.entries()) {
            await t.rejects(prepare(text), {code: 'E_EXTENSION_MODULE'}, `拒绝真实导入或非法语法 ${index + 1}`);
        }
        for (const name of ['physics', 'particles']) {
            const file = path.resolve(__dirname, `../../../editor/public/engine/gandi-${name}.js`);
            const bytes = fs.readFileSync(file, 'utf8');
            t.match(bytes, /Trailing comma is not allowed in import\(\)/, `${name} 保留原始误判文本`);
            const script = await prepare(bytes);
            t.type(script.execute, 'function', `${name} 真实 bundle 通过准备`);
            const withImport = await prepare(`${bytes}\nimport/**/("./unapproved.js");`);
            t.equal(withImport.imports, 1, `${name} 加入真实 import 只改道这一处`);
        }
        t.equal(global[marker], undefined, '准备阶段未执行任何源代码');
    } finally {
        global.fetch = originalFetch;
    }
});

// 改道后的 import() 真的经过加载器：拿到按扩展地址解析好的绝对地址；没有加载器时拒绝。
test('扩展的 import() 交给加载器，相对地址按扩展地址解析', async t => {
    const originalFetch = global.fetch;
    const source = 'globalThis.__extImportSeen = [import("./lib/a.js"), import /* c */ (("https://cdn.test/b.js"))];';
    global.fetch = async url => ({ok: true, url: 'https://extensions.test/dir/ext.js', text: async () => source});
    try {
        const script = await prepareExtensionScript('https://extensions.test/dir/ext.js');
        const seen = [];
        script.execute(spec => {
            seen.push(spec);
            return Promise.resolve(spec);
        });
        t.same(seen, ['./lib/a.js', 'https://cdn.test/b.js'], '扩展里的两处 import() 都交给了传入的加载器');
        await Promise.all(global.__extImportSeen);
        delete global.__extImportSeen;

        script.execute();
        await t.rejects(global.__extImportSeen[0], {code: 'E_EXTENSION_MODULE'}, '没有加载器时 import() 被拒绝');
        await Promise.allSettled(global.__extImportSeen);
        delete global.__extImportSeen;
    } finally {
        global.fetch = originalFetch;
    }
});

test('模块加载器：加载结束后拒绝发起新导入', async t => {
    let allowed = false;
    const importer = createModuleImporter('https://extensions.test/dir/ext.js', () => allowed);
    await t.rejects(importer('./a.js'), {code: 'E_CANCELLED'}, '加载失败或取消后不发起下载');
    allowed = true;
    // node 里没有 https 加载器：能走到原生 import 就说明放行了，地址已按扩展地址解析。
    await t.rejects(importer('./a.js'), /extensions\.test\/dir\/a\.js|https:/, '放行时按扩展地址解析相对路径');
});
