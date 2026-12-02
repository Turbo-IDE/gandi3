// 「当我 [进入] [水]」帽子盯着哪些液体：积木图路径（编辑器里）和预编译脚本表路径（发布的作品里）必须给出一模一样的名单，
// 包括大小写：名字只差大小写的两种液体仍是两种液体，普通作品和发布版都不能把它们当成同一种。
// 发布的作品没有积木图，帽子的菜单输入由宿主装程序时提供（scratch-vm release/compiled-program.js hatInputsOf）：
// 菜单输入（液体名）原样记在 inputs 里，不转大写。
import {LiquidEvents} from '@gandi-engine/physics/src/liquid-events.js';
import {ID} from '@gandi-engine/physics/src/config.js';

const OP = `${ID}_whenLiquid`;
let failed = 0;
const check = (name, ok, detail = '') => {
    if (!ok) failed++;
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
};

const graphBlocks = hats => {
    const blocks = {};
    const scripts = [];
    hats.forEach((name, i) => {
        blocks[`h${i}`] = {opcode: OP, fields: {}, inputs: {NAME: {block: `m${i}`}}, disabled: false};
        blocks[`m${i}`] = {opcode: `${ID}_menu_liquidAny`, fields: {liquidAny: {value: name}}, inputs: {}};
        scripts.push(`h${i}`);
    });
    return {_cache: {scripts: {}}, _blocks: blocks, getScripts: () => scripts, getBlock: id => blocks[id]};
};
const compiledBlocks = hats => ({
    _cache: {scripts: {}}, _blocks: {}, getScripts: () => [], getBlock: () => undefined,
    // 程序里的形状（hatInputsOf）：菜单输入的值原样记在 inputs 里；字段（EVENT）是事件匹配用的大写
    _compiledScriptList: hats.map((name, i) => ({id: `h${i}`, opcode: OP, fields: {EVENT: {value: 'ENTER'}}, inputs: {NAME: {value: name}}}))
});
const names = blocks => new LiquidEvents({}).selections({blocks}).slice().sort();

for (const [label, hats] of [
    ['no hat', []], ['one liquid', ['Water']], ['two liquids', ['Water', 'Lava']],
    ['any liquid', ['_any_']], ['any liquid (Chinese label)', ['任意液体']], ['named + any', ['Water', '_any_']],
    ['two liquids that differ only by case', ['Water', 'water']], ['one lowercase name', ['water']]
]) {
    const graph = names(graphBlocks(hats));
    const compiled = names(compiledBlocks(hats));
    check(`${label}: graph ${JSON.stringify(graph)} == compiled ${JSON.stringify(compiled)}`, JSON.stringify(graph) === JSON.stringify(compiled));
}

// 名字只差大小写就是两种液体：盯着 Water 的帽子不能被 WATER 触发，反过来也一样（和原来的精确比较一致）
const exact = new LiquidEvents({}).selections({blocks: compiledBlocks(['Water'])});
check('a hat on "Water" watches exactly "Water"', exact.length === 1 && exact[0] === 'Water');
check('and so "WATER" is not what it watches', !exact.includes('WATER'));
check('and "water" is not what it watches', !exact.includes('water'));

// 没有积木图时 selections 也不能去碰 getBlock / _blocks
const strict = compiledBlocks(['Water']);
strict.getBlock = () => { throw new Error('the compiled path must not read the block graph'); };
Object.defineProperty(strict, '_blocks', {get() { throw new Error('the compiled path must not read the block graph'); }});
let touched = null;
try { names(strict); } catch (error) { touched = error.message; }
check('the compiled path never reads the block graph', touched === null, touched || '');

// 普通作品（有积木图、没有脚本表）不受影响：走原来的路径
check('a project with blocks and no program uses the graph path', names(graphBlocks(['Water'])).join() === 'Water');

console.log(failed ? `\n${failed} failed` : '\nall passed');
process.exit(failed ? 1 : 0);