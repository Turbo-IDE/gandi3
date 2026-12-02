const {test} = require('tap');
const fs = require('fs');
const path = require('path');
const VirtualMachine = require('../../src/virtual-machine');
const sb3 = require('../../src/serialization/sb3');

const fixture = fs.readFileSync(path.join(__dirname, '../fixtures/default.sb3'));

/* 当绿旗被点击 → 重复执行 { 将 v 增加 (每秒 (100)) } */
const buildBlocks = () => ({
    hat: {
        opcode: 'event_whenflagclicked',
        next: 'loop',
        parent: null,
        inputs: {},
        fields: {},
        shadow: false,
        topLevel: true,
        x: 0,
        y: 0
    },
    loop: {
        opcode: 'control_forever',
        next: null,
        parent: 'hat',
        inputs: {SUBSTACK: [2, 'change']},
        fields: {},
        shadow: false,
        topLevel: false
    },
    change: {
        opcode: 'data_changevariableby',
        next: null,
        parent: 'loop',
        inputs: {VALUE: [3, 'persecond', [4, '0']]},
        fields: {VARIABLE: ['v', 'var_v']},
        shadow: false,
        topLevel: false
    },
    persecond: {
        opcode: 'sensing_persecond',
        next: null,
        parent: 'change',
        inputs: {VALUE: [1, [4, '100']]},
        fields: {},
        shadow: false,
        topLevel: false
    }
});

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

for (const compilerEnabled of [false, true]) {
    test(`每秒 () 累加起来等于真实时间 - ${compilerEnabled ? 'compiled' : 'interpreted'}`, async t => {
        const vm = new VirtualMachine();
        vm.setCompilerOptions({enabled: compilerEnabled});
        vm.runtime.on('COMPILE_ERROR', () => t.fail('Compile error'));
        await vm.loadProject(fixture);

        const target = vm.runtime.targets.find(i => !i.isStage);
        target.blocks._blocks = {};
        target.blocks._scripts = [];
        target.createVariable('var_v', 'v', '');
        const blocks = buildBlocks();
        sb3.deserializeBlocks(blocks);
        for (const id of Object.keys(blocks)) {
            target.blocks.createBlock(blocks[id]);
        }

        // 每一轮的 dt 都记下来
        let sum = 0;
        let ticks = 0;
        const tick = vm.runtime.tickDeltaTime.bind(vm.runtime);
        vm.runtime.tickDeltaTime = () => {
            tick();
            sum += vm.runtime.deltaTime;
            ticks++;
        };

        vm.greenFlag();
        t.equal(vm.runtime.threads[0].isCompiled, compilerEnabled, 'thread compiled as requested');
        const STEPS = 12;
        for (let i = 0; i < STEPS; i++) {
            vm.runtime._step();
            // 帧与帧之间留空：这段空闲也要算进下一轮的 dt
            await wait(8);
        }

        const v = Number(target.lookupVariableById('var_v').value);
        t.ok(ticks > STEPS, `没有重画请求时一帧跑好几轮（${ticks} 轮 / ${STEPS} 帧）`);
        t.ok(Math.abs(v - (100 * sum)) < 1e-6, `v = 100 × Σdt（v = ${v}，Σdt = ${sum}）`);
        // 墙上时间：12 帧 × (0.75 × 33ms 的工作时间 + 8ms 空闲) 左右
        t.ok(sum > 0.3 && sum < 1.5, `Σdt 是真实流逝的时间（${sum} 秒）`);
        t.end();
    });
}
