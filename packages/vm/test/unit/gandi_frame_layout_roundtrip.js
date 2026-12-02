const test = require('tap').test;
const makeTestVM = require('../fixtures/make-test-vm');

/*
 * #298：代码框里的积木反复保存、打开后跑到框外面。
 *
 * 角色有好几个积木页时，存盘把每页的脚本往右排开（util/code-files 的 layOutFiles），读回来再减掉。
 * 没登记页的脚本（编辑器当它在第一页）存的时候没挪，读回来却按位置找了一页、减了那一页的偏移；
 * 同在一个框里的已登记脚本和框本身挪了又挪回，于是只有它相对框错开了。
 */

const costume = {assetId: 'cd21514d0531fdffb22204e0ec5ed84a', name: 'c', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg',
    dataFormat: 'svg', rotationCenterX: 0, rotationCenterY: 0};

const project = () => ({
    targets: [
        {isStage: true, name: 'Stage', variables: {}, lists: {}, broadcasts: {}, blocks: {}, comments: {},
            currentCostume: 0, costumes: [costume], sounds: [], volume: 100, layerOrder: 0},
        {
            isStage: false, name: 'S', variables: {}, lists: {}, broadcasts: {}, comments: {},
            blocks: {
                A: {opcode: 'motion_movesteps', next: null, parent: null, inputs: {STEPS: [1, [4, '10']]},
                    fields: {}, shadow: false, topLevel: true, x: 300, y: 0},
                B: {opcode: 'motion_turnright', next: null, parent: null, inputs: {DEGREES: [1, [4, '15']]},
                    fields: {}, shadow: false, topLevel: true, x: 300, y: 200},
                P2: {opcode: 'motion_ifonedgebounce', next: null, parent: null, inputs: {},
                    fields: {}, shadow: false, topLevel: true, x: 0, y: 0}
            },
            frames: {
                fr: {id: 'fr', title: '框', color: '#ff0000', locked: false, collapsed: false,
                    blocks: ['A', 'B'], x: 250, y: -50, width: 500, height: 400}
            },
            gandi: {codeFiles: {
                files: [{id: 'f1', path: '', order: 0}, {id: 'f2', path: 'p2', order: 1}],
                assign: {A: 'f1', B: 'f1', P2: 'f2', fr: 'f1'}
            }},
            currentCostume: 0, costumes: [costume], sounds: [], volume: 100, layerOrder: 1, visible: true,
            x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around'
        }
    ],
    monitors: [], extensions: [], meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
});

const sprite = vm => vm.runtime.targets.find(t => !t.isStage);
const layout = vm => {
    const s = sprite(vm);
    const frame = s.frames._frames.fr;
    const blocks = s.blocks._blocks;
    return {
        A: blocks.A.x - frame.x,
        B: blocks.B.x - frame.x,
        P2: blocks.P2.x
    };
};

test('存三次读三次：框里没登记页的脚本相对框不动、也不换页', async t => {
    let vm = makeTestVM();
    await vm.loadProject(JSON.stringify(project()));
    const first = layout(vm);
    t.same(first, {A: 50, B: 50, P2: 0}, '读进来时就在框里');
    // 编辑器里新出现的脚本不一定登记过页（编辑器把没登记的当第一页，见 files/codeFiles.ts 的 fileOfBlock）
    delete sprite(vm).codeFiles.assign.B;
    for (let round = 1; round <= 3; round++) {
        const saved = vm.toJSON();
        vm = makeTestVM();
        await vm.loadProject(saved);
        t.same(layout(vm), first, `第 ${round} 次存读之后位置不变`);
        const page = sprite(vm).codeFiles.assign.B;
        t.ok(page === undefined || page === 'f1', `第 ${round} 次存读之后还在第一页（${page}）`);
    }
    t.end();
});
