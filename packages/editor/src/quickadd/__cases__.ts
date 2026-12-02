import {parseSentence, type Node} from './parse';
import type {Part, Template} from './catalog';
import raw from './__catalog__.json';

/**
 * 快速造句的解析用例。跑法：`node scripts/quickadd-cases.mjs`（--all 看全部输出）。
 *
 * 解析这一层不碰 Blockly，只要有一份积木清单就能在 node 里跑。清单 `__catalog__.json`
 * 是从真编辑器里导出来的一份快照（默认角色的积木栏，102 块），导法：开着 dev server，
 * 在控制台里
 *
 *     (await import('/src/quickadd/catalog.ts')).catalog()
 *
 * 然后把每块的 key / opcode / parts / head / literalLength / softOptional / shape /
 * statements 存成 JSON（parts 里的 slot 只留 kind / input / field / shadow / options /
 * fallback）。`xml` 那一项是插积木时才用的 DOM 元素，解析用不着，快照里没有。
 *
 * 期望写成一棵树：一行一块积木，`opcode  积木上的字`，肚子里的缩进四格。字里的槽按
 * 填进去的值写，没填的写默认值，塞了积木的槽写成 `(…)`。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 快照 → Template；xml 是插积木才用的，解析用不到，补个空的顶上。 */
const TEMPLATES: Template[] = (raw as Any[]).map(t => ({
    ...t, parts: t.parts as Part[], xml: null as unknown as Element
})) as Template[];

/**
 * 一块积木的字，槽用填进去的值代替。
 *
 * 没有直接用 catalog.ts 里的 templateText：那个模块一加载就要 VM、积木栏、主题，
 * 在 node 里起不来，而这儿只是要把结果打成一行字对答案。
 */
const text = (node: {template: Template; values: Map<number, string>; blocks: Map<number, Any>}): string =>
    node.template.parts.map<string>((part, i) => {
        if ('stmt' in part) {
            return '';
        }
        if ('lit' in part) {
            return part.lit;
        }
        const inner = node.blocks.get(i);
        if (inner) {
            return `(${text(inner)})`;
        }
        const v = node.values.get(i);
        const filled = v === undefined || v === '' ? part.slot.fallback : v;
        const opt = part.slot.options?.find(o => o.value === filled);
        const shown = opt ? opt.label : filled;
        return part.slot.kind === 'boolean' ? (shown || '◇') : `[${shown}]`;
    }).filter(Boolean).join(' ');

/** 一棵积木树摊成一行行的字，肚子缩进四格。 */
export const render = (nodes: Node[], depth = 0): string[] => {
    const out: string[] = [];
    for (const node of nodes) {
        out.push(' '.repeat(depth * 4) + `${node.template.opcode}  ${text(node)}`);
        for (const body of node.bodies) {
            out.push(...render(body, depth + 1));
        }
    }
    return out;
};

/** 一句话 → 积木树摊成的一行行字。 */
export const parse = (say: string): string[] => render(parseSentence(say, TEMPLATES));

export interface Case {
    /** 打进输入框的话。 */
    say: string;
    /** 期望的积木树（render 的输出）。 */
    want: string[];
    /** 这条在验什么。 */
    why: string;
}

export const CASES: Case[] = [
    {
        say: '当绿旗被点击说你好然后等待二十秒如果y坐标大于10那么重复执行',
        why: '用户报的那句：然后断句、如果…那么成 C 形、二十秒成 20、比较式右边收在句子边界',
        want: [
            'event_whenflagclicked  当 被点击',
            'looks_say  说 [你好]',
            'control_wait  等待 [20] 秒',
            'control_if  如果 ((y 坐标) > [10]) 那么',
            '    control_forever  重复执行'
        ]
    },
    {
        say: '移动十步然后向右旋转十五度',
        why: '然后断句',
        want: [
            'motion_movesteps  移动 [10] 步',
            'motion_turnright  向右旋转 [15] 度'
        ]
    },
    {
        say: '说你好，移动十步。向右旋转十五度',
        why: '逗号句号断句',
        want: [
            'looks_say  说 [你好]',
            'motion_movesteps  移动 [10] 步',
            'motion_turnright  向右旋转 [15] 度'
        ]
    },
    {
        say: '说你好接着隐藏',
        why: '接着断句',
        want: [
            'looks_say  说 [你好]',
            'looks_hide  隐藏'
        ]
    },
    {
        say: '移动十步再说你好',
        why: '再断句',
        want: [
            'motion_movesteps  移动 [10] 步',
            'looks_say  说 [你好]'
        ]
    },
    {
        say: '说你好之后移动十步',
        why: '之后断句',
        want: [
            'looks_say  说 [你好]',
            'motion_movesteps  移动 [10] 步'
        ]
    },
    {
        say: '如果碰到舞台边缘那么说你好',
        why: '如果…那么',
        want: [
            'control_if  如果 (碰到 [舞台边缘] ?) 那么',
            '    looks_say  说 [你好]'
        ]
    },
    {
        say: '如果碰到鼠标指针那么说你好否则说再见',
        why: '如果…那么…否则',
        want: [
            'control_if_else  如果 (碰到 [鼠标指针] ?) 那么 否则',
            '    looks_say  说 [你好]',
            '    looks_say  说 [再见]'
        ]
    },
    {
        say: '重复执行移动十步',
        why: '重复执行，后面的进肚子',
        want: [
            'control_forever  重复执行',
            '    motion_movesteps  移动 [10] 步'
        ]
    },
    {
        say: '重复5次移动十步',
        why: '重复 N 次',
        want: [
            'control_repeat  重复执行 [5] 次',
            '    motion_movesteps  移动 [10] 步'
        ]
    },
    {
        say: '重复执行直到碰到舞台边缘移动十步',
        why: '重复执行直到',
        want: [
            'control_repeat_until  重复执行直到 (碰到 [舞台边缘] ?)',
            '    motion_movesteps  移动 [10] 步'
        ]
    },
    {
        say: '等待直到碰到舞台边缘',
        why: '等待直到',
        want: [
            'control_wait_until  等待 (碰到 [舞台边缘] ?)'
        ]
    },
    {
        say: '如果碰到边缘就反弹',
        why: '回归：这一句是一块普通积木，不是如果',
        want: [
            'motion_ifonedgebounce  碰到边缘就反弹'
        ]
    },
    {
        say: '等待二十秒',
        why: '中文数字加单位',
        want: [
            'control_wait  等待 [20] 秒'
        ]
    },
    {
        say: '移动两步',
        why: '两 = 2',
        want: [
            'motion_movesteps  移动 [2] 步'
        ]
    },
    {
        say: '重复十五次移动一百步',
        why: '十五、一百',
        want: [
            'control_repeat  重复执行 [15] 次',
            '    motion_movesteps  移动 [100] 步'
        ]
    },
    {
        say: '将大小设为二百',
        why: '二百 = 200',
        want: [
            'looks_setsizeto  将大小设为 [200]'
        ]
    },
    {
        say: '如果大小大于100那么说你好',
        why: '比较式：左边是报告块',
        want: [
            'control_if  如果 ((大小) > [100]) 那么',
            '    looks_say  说 [你好]'
        ]
    },
    {
        say: '如果计时器超过五那么停止全部脚本',
        why: '超过 = 大于，右边是中文数字',
        want: [
            'control_if  如果 ((计时器) > [5]) 那么',
            '    control_stop  停止 [全部脚本]'
        ]
    },
    {
        say: '如果响度小于10那么说安静',
        why: '小于',
        want: [
            'control_if  如果 ((响度) < [10]) 那么',
            '    looks_say  说 [安静]'
        ]
    },
    {
        say: '如果x坐标等于0那么说到了',
        why: '等于',
        want: [
            'control_if  如果 ((x 坐标) = [0]) 那么',
            '    looks_say  说 [到了]'
        ]
    },
    {
        say: '说y坐标',
        why: '报告块塞进文字槽',
        want: [
            'looks_say  说 (y 坐标)'
        ]
    },
    {
        say: '将大小设为方向',
        why: '报告块塞进数字槽',
        want: [
            'looks_setsizeto  将大小设为 (方向)'
        ]
    },
    {
        say: '移动十步',
        why: '回归：最简单的一句',
        want: [
            'motion_movesteps  移动 [10] 步'
        ]
    },
    {
        say: '当绿旗被点击移动十步说你好',
        why: '回归：不带连接词也要断开',
        want: [
            'event_whenflagclicked  当 被点击',
            'motion_movesteps  移动 [10] 步',
            'looks_say  说 [你好]'
        ]
    },
    {
        say: '将x坐标设为0',
        why: '回归',
        want: [
            'motion_setx  将x坐标设为 [0]'
        ]
    },
    {
        say: '广播消息1',
        why: '回归',
        want: [
            'event_broadcast  广播 [消息1]'
        ]
    },
    {
        say: '当绿旗被点击重复执行如果碰到舞台边缘那么说哎呀',
        why: '嵌套：重复执行的肚子里放如果',
        want: [
            'event_whenflagclicked  当 被点击',
            'control_forever  重复执行',
            '    control_if  如果 (碰到 [舞台边缘] ?) 那么',
            '        looks_say  说 [哎呀]'
        ]
    },
    {
        say: '如果响度不到10那么说安静',
        why: '不到 = 小于',
        want: [
            'control_if  如果 ((响度) < [10]) 那么',
            '    looks_say  说 [安静]'
        ]
    },
    {
        say: '说你好然后等待两秒然后隐藏',
        why: '一串三条，连着两个然后',
        want: [
            'looks_say  说 [你好]',
            'control_wait  等待 [2] 秒',
            'looks_hide  隐藏'
        ]
    },
    {
        say: '如果碰到舞台边缘那么向右旋转十五度否则移动十步',
        why: '否则：两个肚子各一块',
        want: [
            'control_if_else  如果 (碰到 [舞台边缘] ?) 那么 否则',
            '    motion_turnright  向右旋转 [15] 度',
            '    motion_movesteps  移动 [10] 步'
        ]
    },
    {
        say: '当绿旗被点击重复执行直到碰到舞台边缘移动十步然后说结束',
        why: '然后把肚子收住，剩下的接在 C 形后面',
        want: [
            'event_whenflagclicked  当 被点击',
            'control_repeat_until  重复执行直到 (碰到 [舞台边缘] ?)',
            '    motion_movesteps  移动 [10] 步',
            'looks_say  说 [结束]'
        ]
    },
    {
        say: '等待直到碰到鼠标指针然后说抓到了',
        why: '等待直到之后还能接着断句',
        want: [
            'control_wait_until  等待 (碰到 [鼠标指针] ?)',
            'looks_say  说 [抓到了]'
        ]
    },
    {
        say: '重复执行说你好、移动十步',
        why: '顿号断句，都在肚子里',
        want: [
            'control_forever  重复执行',
            '    looks_say  说 [你好]',
            '    motion_movesteps  移动 [10] 步'
        ]
    },
    {
        say: '按键d被按下-按键a被按下*5',
        why: '算式：布尔积木当操作数，从左往右结合',
        want: [
            'operator_multiply  ((按键 [d] 是否按下 ?) - (按键 [a] 是否按下 ?)) * [5]'
        ]
    },
    {
        say: '按键d被按下-(按键a被按下*5)',
        why: '算式：括号优先',
        want: [
            'operator_subtract  (按键 [d] 是否按下 ?) - ((按键 [a] 是否按下 ?) * [5])'
        ]
    },
    {
        say: '（按键d被按下减按键a被按下）×5',
        why: '算式：全角括号、口语运算符、×',
        want: [
            'operator_multiply  ((按键 [d] 是否按下 ?) - (按键 [a] 是否按下 ?)) * [5]'
        ]
    },
    {
        say: '将x坐标增加按键d被按下-按键a被按下*5',
        why: '算式塞进数字槽',
        want: [
            'motion_changexby  将x坐标增加 (((按键 [d] 是否按下 ?) - (按键 [a] 是否按下 ?)) * [5])'
        ]
    },
    {
        say: '将大小设为大小*2',
        why: '算式塞进数字槽，不被取数抢走',
        want: [
            'looks_setsizeto  将大小设为 ((大小) * [2])'
        ]
    },
    {
        say: '说你好-再见',
        why: '回归：操作数对不上积木，减号留在文字里',
        want: [
            'looks_say  说 [你好-再见]'
        ]
    },
    {
        say: '旋转',
        why: '#222 搜词：只打积木中间的字，不是整句；不再是「没认出来」',
        want: [
            'motion_turnright  向右旋转 [15] 度'
        ]
    },
    {
        say: '格',
        why: '#222 搜词：单个字出现在积木中间也能找出来',
        want: [
            'motion_movegrids  移动 [1] 格 ( 40步 )'
        ]
    },
];

export const main = (argv: string[]): number => {
    const all = argv.includes('--all');
    const filter = argv.find(a => !a.startsWith('--'));
    let bad = 0;
    let ran = 0;
    for (const c of CASES) {
        if (filter && !c.say.includes(filter)) {
            continue;
        }
        ran++;
        const got = render(parseSentence(c.say, TEMPLATES));
        const ok = got.length === c.want.length && got.every((line, i) => line === c.want[i]);
        if (!ok) {
            bad++;
        }
        if (!ok || all) {
            console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.say}    -- ${c.why}`);
            if (!ok) {
                console.log('  期望:');
                c.want.forEach(l => console.log(`    ${l}`));
                console.log('  实际:');
                got.forEach(l => console.log(`    ${l}`));
            } else {
                got.forEach(l => console.log(`    ${l}`));
            }
        }
    }
    console.log(`\n${ran - bad}/${ran} 过`);
    return bad ? 1 : 0;
};
