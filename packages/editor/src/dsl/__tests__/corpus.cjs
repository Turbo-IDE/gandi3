// 装作品、取出每个角色的积木表（VM 里的原样），给往返测试用。
// 在 Node 里用 scratch-vm 装（和编辑器里同一份 VM 代码），没有渲染器、没有扩展运行时：
// 这里只关心积木表的形状，不跑作品。
const fs = require('fs');
const path = require('path');

const vmRoot = process.env.SCRATCH_VM_ROOT;
// 语料里有故意坏掉的作品（缺资源、坏图片），VM 装它们时会留下没人接的 promise 拒绝：这里只取积木表，吞掉
process.on('unhandledRejection', () => {});
// VM 在没有渲染器 / 声音时每个造型都会打一行警告，几百个作品上万行，淹没测试输出
const quiet = () => {
    try {
        const log = require(path.join(vmRoot, 'src/util/log'));
        for (const k of ['warn', 'info', 'log', 'error', 'debug']) if (typeof log[k] === 'function') log[k] = () => {};
    } catch (e) { /* 旧版 VM 没有这个模块 */ }
};
quiet();
const makeTestVM = require(path.join(vmRoot, 'test/fixtures/make-test-vm'));

/** 装一个 sb3 / sb2 / sprite3，返回 [{name, isStage, blocks, comments, frames}]；装不了返回 null */
const loadTargets = async file => {
    const vm = makeTestVM();
    // VM 自带的扩展（画笔、音乐、视频侦测……）照常装：它们的积木信息要拿来生成 schema。
    // 其余的（网址扩展、引擎扩展）Node 里装不了，跳过，不要拦住整个作品 —— 这里只要积木表。
    const manager = vm.extensionManager;
    const load = manager.loadExtensionURL.bind(manager);
    manager.loadExtensionURL = id => (manager.isBuiltinExtension(id) ? load(id).catch(() => undefined) : Promise.resolve());
    const loaded = manager.isExtensionLoaded.bind(manager);
    manager.isExtensionLoaded = id => loaded(id) || !manager.isBuiltinExtension(id);
    const buf = fs.readFileSync(file);
    try {
        if (file.endsWith('.sprite3')) {
            await vm.loadProject(fs.readFileSync(path.join(vmRoot, 'test/fixtures/default.sb3')));
            await vm.addSprite(buf);
        } else {
            await vm.loadProject(buf);
        }
    } catch (e) {
        vm.quit && vm.quit();
        return {error: String(e && e.message || e)};
    }
    const out = [];
    const all = vm.runtime.scenes && vm.runtime.scenes.allOriginalTargets ?
        vm.runtime.scenes.allOriginalTargets() : vm.runtime.targets.filter(t => t.isOriginal);
    for (const t of all) {
        out.push({
            name: t.getName ? t.getName() : t.sprite.name,
            isStage: !!t.isStage,
            blocks: JSON.parse(JSON.stringify(t.blocks._blocks)),
            comments: JSON.parse(JSON.stringify(t.comments || {})),
            frames: t.frames && t.frames._frames ? JSON.parse(JSON.stringify(t.frames._frames)) : {},
            variables: Object.fromEntries(Object.entries(t.variables).map(([id, v]) => [id, {name: v.name, type: v.type}]))
        });
    }
    // 装上了的扩展的积木信息（和编辑器里 runtimeExtensions() 同一个形状），测试拿它生成 schema
    const extensions = (vm.runtime._blockInfo || []).map(category => ({
        id: category.id,
        blocks: (category.blocks || []).map(block => block.info || block),
        menus: category.menuInfo,
        version: category.version,
        url: category.url
    }));
    vm.quit && vm.quit();
    return {targets: out, extensions};
};

/** 语料：scratch-vm 的测试作品 + 引擎示例作品 */
const corpusFiles = () => {
    const roots = [
        path.join(vmRoot, 'test/fixtures'),
        path.resolve(vmRoot, '../../examples/engine'),
        // CORPUS_EXTRA=目录;目录：再带上别处的作品（比如真实的大作品）一起测
        ...(process.env.CORPUS_EXTRA ? process.env.CORPUS_EXTRA.split(path.delimiter) : [])
    ];
    const files = [];
    const walk = dir => {
        if (!fs.existsSync(dir)) return;
        for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
            const p = path.join(dir, e.name);
            if (e.isDirectory()) walk(p);
            else if (/\.(sb3|sb2|sprite3)$/i.test(e.name)) files.push(p);
        }
    };
    roots.forEach(walk);
    return files.sort();
};

module.exports = {loadTargets, corpusFiles};
