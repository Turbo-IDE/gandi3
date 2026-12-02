/**
 * 诊断规则：从一段录制里挑出「卡顿源」，用作者的话写结论。
 *
 * 纯函数，只读 session 的汇总，不碰 VM。加一条规则就是加一个函数。
 */
import type {DebugSession, Range} from './session';
import {t as i18nT} from '@/i18n';

export type Severity = 'high' | 'mid' | 'low';

export interface Finding {
    id: string;
    severity: Severity;
    /** 一行标题：谁、在哪、多严重 */
    title: string;
    /** 一两句解释和建议 */
    advice: string;
    /** 占脚本时间的比例 0..1（有的话） */
    share?: number;
    /** 每帧毫秒（有的话） */
    msPerFrame?: number;
    /** 能跳过去的块 */
    blockId?: string;
    targetId?: string | null;
    /** 标签，如「无等待循环」 */
    tag: string;
}

type Rule = (s: DebugSession, r: Range, ctx: RuleContext) => Finding[];

interface RuleContext {
    frameCount: number;
    avgStep: number;
    avgDraw: number;
    threads: ReturnType<DebugSession['threadSummaries']>;
    blocks: ReturnType<DebugSession['blockSummaries']>;
    events: ReturnType<DebugSession['eventSummaries']>;
    /** 块时间按类别汇总（完整档才有） */
    categories: {key: string; name: string; total: number; share: number; top: RuleContext['blocks'][number] | null}[];
    /** 块时间按静态脚本 / 自制积木定义汇总 */
    scripts: {topBlockId: string; targetId: string; proccode: string | null; total: number; share: number; top: RuleContext['blocks'][number]}[];
    /** 全部块的 self 之和 */
    scriptTotal: number;
    /** 一帧的预算，跟着作品的帧率走（30 帧 = 33.3 ms），见 budget.ts */
    budget: number;
}

const fmt = (n: number, d = 1): string => n.toFixed(d);

/** opcode → 类别。扩展积木按扩展名单独一类。 */
const CORE = new Set(['motion', 'looks', 'sound', 'event', 'control', 'sensing', 'operator', 'data', 'procedures', 'argument', 'pen', 'music', 'videoSensing', 'text2speech', 'translate']);
export const categoryOf = (opcode: string): {key: string; name: string} => {
    if (/^data_.*list/i.test(opcode)) {
        return {key: 'list', name: i18nT('列表操作')};
    }
    if (/^data_/.test(opcode)) {
        return {key: 'var', name: i18nT('变量')};
    }
    if (/^operator_/.test(opcode)) {
        return {key: 'op', name: i18nT('运算')};
    }
    if (/^sensing_(touching|coloristouching|distanceto)/.test(opcode)) {
        return {key: 'touch', name: i18nT('碰撞与距离')};
    }
    if (/^sensing_/.test(opcode)) {
        return {key: 'sense', name: i18nT('侦测')};
    }
    if (/^looks_/.test(opcode)) {
        return {key: 'looks', name: i18nT('外观')};
    }
    if (/^motion_/.test(opcode)) {
        return {key: 'motion', name: i18nT('动作')};
    }
    if (/^sound_|^music_/.test(opcode)) {
        return {key: 'sound', name: i18nT('声音')};
    }
    if (/^pen_/.test(opcode)) {
        return {key: 'pen', name: i18nT('画笔')};
    }
    if (/^procedures_|^argument_/.test(opcode)) {
        return {key: 'proc', name: i18nT('自制积木的调用')};
    }
    if (/^event_|^control_/.test(opcode)) {
        return {key: 'ctl', name: i18nT('控制与事件')};
    }
    const us = opcode.indexOf('_');
    const ext = us > 0 ? opcode.slice(0, us) : opcode;
    return CORE.has(ext) ? {key: ext, name: ext} : {key: `ext:${ext}`, name: i18nT('扩展「{ext}」', {ext})};
};

/** 无等待循环：一帧里同一段脚本跑了几百块还停不下来。 */
const tightLoops: Rule = (s, _r, ctx) => ctx.threads
    .filter(t => t.tight && t.avg > 0.5)
    .slice(0, 3)
    .map(t => {
        const who = i18nT('{name}{clones} 的「{script}」', {
            name: t.targetName,
            clones: t.clones > 1 ? i18nT('（{clones} 个克隆体）', {clones: t.clones}) : '',
            script: s.scriptText(t.topBlockId, t.targetId)
        });
        if (t.warp) {
            // 「不刷新屏幕」的过程：一帧跑几万块是它的本意，问题是跑不完
            const runaway = t.peak >= 400;
            return {
                id: `warp:${t.key}`,
                severity: runaway ? 'high' : 'mid',
                title: runaway
                    ? i18nT('{who}是「不刷新屏幕」的过程，一帧内用尽 500 ms 预算仍未执行完毕', {who})
                    : i18nT('{who}是「不刷新屏幕」的过程，每帧 {p} ms', {who, p: fmt(t.avg)}),
                advice: runaway
                    ? i18nT('一帧内执行了 {p} 块。可能是循环缺少退出条件，或每帧处理量过大。请确认循环可以结束；如确需每帧处理如此多内容，可将工作拆分到多帧，或取消「运行时不刷新屏幕」使其自行让出。', {p: Math.round(t.stepsPeak)})
                    : i18nT('一帧内执行了 {p} 块。过程中的循环不会让出，画面需等其执行完毕才会更新；处理量大时应拆分到多帧。', {p: Math.round(t.stepsPeak)}),
                msPerFrame: t.avg,
                blockId: t.topBlockId,
                targetId: t.targetId,
                tag: i18nT('不刷新屏幕')
            } as Finding;
        }
        return {
            id: `tight:${t.key}`,
            severity: t.avg > 8 ? 'high' : 'mid',
            title: i18nT('{who}中有一段无等待的循环', {who}),
            advice: i18nT('一帧内执行了 {p} 块仍未结束，每帧 {p2} ms。可在循环中加入「等待 0 秒」，或改用「重复执行直到」；克隆体较多时尤为明显。', {p: Math.round(t.stepsPeak), p2: fmt(t.avg)}),
            msPerFrame: t.avg,
            blockId: t.topBlockId,
            targetId: t.targetId,
            tag: i18nT('无等待循环')
        } as Finding;
    });

/** 单块不突出、但某一类积木合起来很重（完整档）。 */
const categoryHeavy: Rule = (s, _r, ctx) => {
    if (!ctx.categories.length || ctx.scriptTotal <= 0) {
        return [];
    }
    const topBlock = ctx.blocks[0];
    const out: Finding[] = [];
    for (const c of ctx.categories.slice(0, 2)) {
        // 单块已经占了大头的话 hotBlocks 会说，这里只讲「摊在很多块上」的情况
        if (c.share < 0.3 || (topBlock && topBlock.share > 0.4 && c.top === topBlock)) {
            continue;
        }
        const ADVICE: Record<string, string> = {
            list: i18nT('在大列表中，「包含」「编号」会逐项查找，列表越长越慢。能按编号直接读取时应避免查找；需反复查找同一项时，先存入变量。'),
            touch: i18nT('碰撞检测开销较大，克隆体之间互相检测时尤为明显。建议先用「到 … 的距离」粗略判断，距离较近时再检测碰撞；不可见的角色也应避免每帧检测。'),
            op: i18nT('运算本身开销不大，问题在于次数过多；请检查是否每帧多次计算同一个值，可先存入变量。'),
            var: i18nT('变量读写本身开销很小，通常是循环次数过多。'),
            looks: i18nT('换造型、说话、特效等操作每次都会触发重绘，建议合并可合并的操作，值未变化时避免重复设置。'),
            motion: i18nT('每次移动都会触发重绘；同一角色在一帧内多次移动时，只有最后一次有效。'),
            pen: i18nT('画笔的每一笔都是一次绘制，笔画过多会变慢；可用图章代替连续画线。'),
            proc: i18nT('自制积木的调用本身有开销，每帧调用数千次时较为明显；可将小过程的内容直接写入循环。'),
            sense: i18nT('侦测类积木每次都需查询渲染器或输入设备，应避免不必要的每帧查询。'),
            ctl: i18nT('控制积木本身开销不大，问题在于循环次数和克隆体数量。'),
            sound: i18nT('声音积木在一帧内反复触发会叠加大量声道。')
        };
        const key = c.key.startsWith('ext:') ? 'ext' : c.key;
        out.push({
            id: `cat:${c.key}`,
            severity: c.share > 0.6 ? 'high' : 'mid',
            title: i18nT('{name}合起来占了脚本时间的 {p}%', {name: c.name, p: Math.round(c.share * 100)}),
            advice: `${c.top ? i18nT('最耗时的积木是 {p} 的「{p2}」（{p3} ms/帧）。', {p: s.targetName(c.top.targetId), p2: s.blockText(c.top.blockId, c.top.targetId), p3: fmt(c.top.avg, 2)}) : ''}${ADVICE[key] || i18nT('这些是扩展积木，耗时发生在扩展内部；请检查是否每帧都在调用。')}`,
            share: c.share,
            blockId: c.top ? c.top.blockId : undefined,
            targetId: c.top ? c.top.targetId : undefined,
            tag: c.name
        });
    }
    return out;
};

/** 自制积木（定义）里的积木合起来很重：线程记录只会算到调用它的帽子头上，这里单独算。 */
const procedureHeavy: Rule = (s, _r, ctx) => ctx.scripts
    .filter(sc => sc.proccode && sc.share >= 0.25)
    .slice(0, 2)
    .map(sc => ({
        id: `proc:${sc.topBlockId}`,
        severity: sc.share > 0.6 ? 'high' : 'mid',
        title: i18nT('{p} 的自制积木「{proccode}」占了脚本时间的 {p2}%', {p: s.targetName(sc.targetId), proccode: sc.proccode, p2: Math.round(sc.share * 100)}),
        advice: i18nT('其中耗时最多的是「{p}」（{p2} ms/帧）。请检查调用来源和每帧的调用次数，并尽量减少调用。', {p: s.blockText(sc.top.blockId, sc.top.targetId), p2: fmt(sc.top.avg, 2)}),
        share: sc.share,
        msPerFrame: sc.total / Math.max(1, ctx.frameCount),
        blockId: sc.topBlockId,
        targetId: sc.targetId,
        tag: i18nT('自制积木')
    }));

/** 尖峰帧：平时还行，隔一阵卡一下。 */
const spikes: Rule = (s, r, _ctx) => {
    const frames = s.framesIn(r);
    if (frames.length < 30) {
        return [];
    }
    const sorted = [...frames].sort((a, b) => a.step - b.step);
    const median = sorted[Math.floor(sorted.length / 2)].step;
    const bar = Math.max(median * 3, 50);
    const spiky = frames.filter(f => f.step > bar);
    if (spiky.length === 0 || spiky.length > frames.length * 0.2) {
        return [];
    }
    const worst = spiky.reduce((m, f) => (f.step > m.step ? f : m), spiky[0]);
    const inFrame = s.threadSummaries({from: worst.frame, to: worst.frame + 1}, true);
    const culprit = inFrame[0];
    const perSec = spiky.length / Math.max(0.1, (frames[frames.length - 1].t0 - frames[0].t0) / 1000);
    return [{
        id: 'spikes',
        severity: worst.step > 200 ? 'high' : 'mid',
        title: i18nT('通常每帧 {p} ms，但有 {length} 帧骤增至 {p2} ms', {p: fmt(median), length: spiky.length, p2: fmt(worst.step)}),
        advice: i18nT('大约每秒 {perSec} 次。{culprit}常见原因：一次性创建大量克隆体、处理整个大列表、切换大造型。建议将这类操作分摊到多帧。', {
            perSec: fmt(perSec, 1),
            culprit: culprit
                ? i18nT('最慢的一帧中，{name} 的「{script}」耗时 {ms} ms{warp}。', {
                    name: culprit.targetName,
                    script: s.scriptText(culprit.topBlockId, culprit.targetId),
                    ms: fmt(culprit.total),
                    warp: culprit.warp ? i18nT('，它是「不刷新屏幕」的过程') : ''
                })
                : ''
        }),
        msPerFrame: worst.step,
        blockId: culprit ? culprit.topBlockId : undefined,
        targetId: culprit ? culprit.targetId : undefined,
        tag: i18nT('尖峰')
    }];
};

/** 一个角色包揽了几乎全部时间（作品里角色多的时候才有意义）。 */
const targetHeavy: Rule = (_s, _r, ctx) => {
    const byTarget = new Map<string, {name: string; total: number; scripts: number}>();
    let total = 0;
    for (const t of ctx.threads) {
        const g = byTarget.get(t.targetName) || {name: t.targetName, total: 0, scripts: 0};
        g.total += t.total;
        g.scripts++;
        byTarget.set(t.targetName, g);
        total += t.total;
    }
    if (byTarget.size < 4 || total <= 0) {
        return [];
    }
    const top = [...byTarget.values()].sort((a, b) => b.total - a.total)[0];
    const share = top.total / total;
    if (share < 0.7 || top.scripts < 2) {
        return [];
    }
    return [{
        id: `target:${top.name}`,
        severity: 'low',
        title: i18nT('{name} 单个角色占用脚本时间的 {p}%，其余 {p2} 个角色合计 {p3}%', {name: top.name, p: Math.round(share * 100), p2: byTarget.size - 1, p3: Math.round((1 - share) * 100)}),
        advice: i18nT('它有 {scripts} 段脚本正在运行。可在「线程」页按它筛选查看。', {scripts: top.scripts}),
        share,
        tag: i18nT('角色')
    }];
};

/** 线程太多。 */
const tooManyThreads: Rule = (s, r) => {
    const frames = s.framesIn(r);
    if (!frames.length) {
        return [];
    }
    const peak = frames.reduce((m, f) => Math.max(m, f.threads), 0);
    const avg = frames.reduce((a, f) => a + f.active, 0) / frames.length;
    if (peak < 200) {
        return [];
    }
    return [{
        id: 'threads',
        severity: peak > 600 ? 'high' : 'mid',
        title: i18nT('同时有 {peak} 条线程，平均每帧 {p} 条在运行', {peak, p: Math.round(avg)}),
        advice: i18nT('每条线程每帧都会被执行一轮，即使只是在等待。每个克隆体都带有一套脚本；「当接收到」脚本每个角色各一条。请删除不再使用的克隆体，并将仅等待条件的脚本改为「等待直到」。'),
        tag: i18nT('线程过多')
    }];
};

/** 画笔画得太多。 */
const penHeavy: Rule = (_s, _r, ctx) => {
    const pen = ctx.blocks.filter(b => /^pen_(penDown|stamp|penUp|setPen)/.test(b.opcode));
    const strokes = pen.reduce((a, b) => a + b.hits, 0) / Math.max(1, ctx.frameCount);
    if (strokes < 300) {
        return [];
    }
    const top = pen.sort((a, b) => b.total - a.total)[0];
    return [{
        id: 'pen',
        severity: strokes > 2000 ? 'high' : 'mid',
        title: i18nT('画笔每帧操作 {p} 次', {p: Math.round(strokes)}),
        advice: i18nT('每一笔都是一次绘制。整块图案建议使用图章；静态背景绘制一次即可，无需每帧重绘；避免在循环中反复落笔、抬笔。'),
        msPerFrame: pen.reduce((a, b) => a + b.avg, 0),
        blockId: top ? top.blockId : undefined,
        targetId: top ? top.targetId : undefined,
        tag: i18nT('画笔')
    }];
};

/** 最费时的积木（完整档才有）。 */
const hotBlocks: Rule = (s, _r, ctx) => ctx.blocks
    .filter(b => b.share > 0.08 && b.avg > 0.3)
    .slice(0, 3)
    .map(b => {
        const text = s.blockText(b.blockId, b.targetId);
        const perFrame = b.hits / Math.max(1, ctx.frameCount);
        let advice = i18nT('每帧 {p} ms，被执行 {p2} 次。', {p: fmt(b.avg), p2: Math.round(perFrame)});
        if (/sensing_touching|sensing_coloristouching/.test(b.opcode)) {
            advice += i18nT(' 碰撞检测开销较大。建议先用「到 … 的距离」粗略判断，距离较近时再检测碰撞。');
        } else if (/data_itemnumoflist|data_listcontainsitem|data_itemoflist/.test(b.opcode)) {
            advice += i18nT(' 在大列表中查找需逐项比对。能按编号直接读取时，应避免使用查找。');
        } else if (/operator_join/.test(b.opcode)) {
            advice += i18nT(' 字符串越长，拼接越慢。应避免在循环中反复向同一变量追加内容。');
        } else if (/^looks_|^pen_/.test(b.opcode)) {
            advice += i18nT(' 每次都会触发重绘，建议合并可合并的操作。');
        } else if (b.opcode && !/^(motion|looks|sound|event|control|sensing|operator|data|procedures|pen|argument)_/.test(b.opcode)) {
            advice += i18nT(' 这是扩展积木，耗时发生在扩展内部。');
        }
        return {
            id: `block:${b.blockId}`,
            severity: b.share > 0.4 ? 'high' : 'mid',
            title: i18nT('{p} 的「{text}」占了脚本时间的 {p2}%', {p: s.targetName(b.targetId), text, p2: Math.round(b.share * 100)}),
            advice,
            share: b.share,
            msPerFrame: b.avg,
            blockId: b.blockId,
            targetId: b.targetId,
            tag: b.opcode.startsWith('sensing_touching') ? i18nT('碰撞过密') : i18nT('最费时的积木')
        };
    });

/** 广播风暴：一次广播启动一大堆线程，或发得太密。 */
const broadcastStorm: Rule = (s, _r, ctx) => ctx.events
    .filter(e => e.kind === 'broadcast' && (e.started / e.count > 60 || e.count / Math.max(1, ctx.frameCount) > 4))
    .slice(0, 2)
    .map(e => {
        const perCast = e.started / Math.max(1, e.count);
        const perFrame = e.count / Math.max(1, ctx.frameCount);
        const src = [...e.sources.entries()].sort((a, b) => b[1] - a[1])[0];
        return {
            id: `broadcast:${e.name}`,
            severity: perCast > 150 || perFrame > 20 ? 'high' : 'mid',
            title: perCast > 60
                ? i18nT('广播「{p}」每次同时启动 {p2} 条脚本', {p: s.broadcastName(e.name), p2: Math.round(perCast)})
                : i18nT('广播「{p}」发送过于频繁，每帧 {p2} 次', {p: s.broadcastName(e.name), p2: fmt(perFrame)}),
            advice: `${src ? i18nT('{who} 发的。', {who: s.targetName(src[0]) || i18nT('舞台')}) : ''}${perCast > 60 ? i18nT('接收者大多是克隆体。建议让克隆体按各自的计时器执行，而不是每次广播都全体响应。') : i18nT('循环中的广播每轮都会发送，每次都要启动一批脚本；可用变量或「广播并等待」控制频率。')}`,
            tag: i18nT('广播风暴')
        };
    });

/** 克隆爆炸。 */
const cloneBurst: Rule = (s, _r, ctx) => {
    const clones = ctx.events.filter(e => e.kind === 'clone').reduce((n, e) => n + e.count, 0);
    const perFrame = clones / Math.max(1, ctx.frameCount);
    if (perFrame < 3) {
        return [];
    }
    const alive = Object.values(s.targets).filter(t => !t.isOriginal).length;
    return [{
        id: 'clones',
        severity: perFrame > 20 || alive > 300 ? 'high' : 'mid',
        title: i18nT('每帧新建 {p} 个克隆体，当前存活 {alive} 个', {p: fmt(perFrame), alive}),
        advice: i18nT('每个克隆体都会运行自己的脚本。请限制克隆体数量，用完的克隆体应使用「删除此克隆体」。'),
        tag: i18nT('克隆爆炸')
    }];
};

/** 渲染过重。 */
const heavyDraw: Rule = (_s, _r, ctx) => {
    if (ctx.avgDraw < 6) {
        return [];
    }
    return [{
        id: 'draw',
        severity: ctx.avgDraw > 12 ? 'high' : 'mid',
        title: i18nT('画面绘制每帧 {p} ms', {p: fmt(ctx.avgDraw)}),
        advice: i18nT('角色过多、造型过大、特效过多都会使绘制变慢。建议缩小超过显示尺寸的位图造型，减少使用「颜色」「像素化」等特效，并避免为隐藏的角色保留过多克隆体。'),
        msPerFrame: ctx.avgDraw,
        tag: i18nT('渲染过重')
    }];
};

/**
 * 帧与帧之间的空档：脚本和绘制没用多少，可帧率就是低 —— 主线程被作品之外的东西占着
 * （工作区、监视器、这个面板自己）。探针量不到那部分，只能从间隔倒推。
 * 空闲时的间隔就是定时器周期（30fps 是 33ms），拿最短的那批间隔当周期，超出的才算。
 */
const uiOverhead: Rule = (s, r, ctx) => {
    const frames = s.framesIn(r);
    if (frames.length < 30) {
        return [];
    }
    const gaps: number[] = [];
    for (let i = 1; i < frames.length; i++) {
        gaps.push(frames[i].t0 - frames[i - 1].t0);
    }
    const sorted = [...gaps].sort((a, b) => a - b);
    const period = sorted[Math.floor(sorted.length * 0.1)];
    const avgGap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    const outside = avgGap - Math.max(ctx.avgStep, period);
    if (outside < 8 || avgGap < 20) {
        return [];
    }
    return [{
        id: 'ui',
        severity: outside > 30 ? 'high' : 'mid',
        title: i18nT('每帧有 {p} ms 消耗在作品之外', {p: fmt(outside)}),
        advice: i18nT('脚本与绘制仅用了 {p} ms，但帧间隔为 {p2} ms：主线程被编辑器占用，包括工作区中大量积木、大量监视器以及本面板自身（「完整」档记录每个积木并绘制热度描边）。请切换到「轻」档后重新录制；作品单独运行时不存在这部分开销。', {p: fmt(ctx.avgStep), p2: fmt(avgGap)}),
        msPerFrame: outside,
        tag: i18nT('界面开销')
    }];
};

/** 整体掉帧：什么都不突出但就是慢。 */
const slowOverall: Rule = (s, _r, ctx) => {
    if (ctx.avgStep <= ctx.budget) {
        return [];
    }
    const worst = ctx.threads[0];
    return [{
        id: 'overall',
        severity: ctx.avgStep > ctx.budget * 2 ? 'high' : 'low',
        title: i18nT('平均每帧 {p} ms，超过了 {p2} ms 的预算（{p3} 帧）', {p: fmt(ctx.avgStep), p2: fmt(ctx.budget), p3: Math.round(1000 / ctx.budget)}),
        advice: worst
            ? i18nT('脚本里最重的是 {name} 的「{script}」（每帧 {ms} ms）。{more}', {
                name: worst.targetName,
                script: s.scriptText(worst.topBlockId, worst.targetId),
                ms: fmt(worst.avg),
                more: ctx.blocks.length === 0 && s.level < 2 ? i18nT('切到「完整」档再录一次，能看到具体是哪块积木。') : ''
            })
            : i18nT('这段时间没有脚本运行，耗时来自渲染或扩展。'),
        msPerFrame: ctx.avgStep,
        blockId: worst ? worst.topBlockId : undefined,
        targetId: worst ? worst.targetId : undefined,
        tag: i18nT('整体偏慢')
    }];
};

const RULES: Rule[] = [uiOverhead, tightLoops, spikes, hotBlocks, categoryHeavy, procedureHeavy, broadcastStorm, cloneBurst, tooManyThreads, penHeavy, heavyDraw, targetHeavy, slowOverall];

/**
 * 跑一遍所有规则，按严重程度和占比排序。
 * @param s 会话
 * @param r 帧范围
 * @param budget 一帧的预算，毫秒。由调用方从运行时的帧率算好递进来 —— 这一层不碰 VM。
 * @returns 结论列表
 */
export const diagnose = (s: DebugSession, r: Range, budget: number): Finding[] => {
    const frames = s.framesIn(r);
    const ctx: RuleContext = {
        frameCount: frames.length,
        avgStep: frames.length ? frames.reduce((a, f) => a + f.step, 0) / frames.length : 0,
        avgDraw: frames.length ? frames.reduce((a, f) => a + f.draw, 0) / frames.length : 0,
        threads: s.threadSummaries(r),
        blocks: s.blockSummaries(r),
        events: s.eventSummaries(r),
        categories: [],
        scripts: [],
        scriptTotal: 0,
        budget
    };
    // 类别 / 脚本级汇总（完整档才有块记录）
    const cats = new Map<string, RuleContext['categories'][number]>();
    const scripts = new Map<string, RuleContext['scripts'][number]>();
    for (const b of ctx.blocks) {
        ctx.scriptTotal += b.total;
        const c = categoryOf(b.opcode);
        const g = cats.get(c.key) || {key: c.key, name: c.name, total: 0, share: 0, top: null};
        g.total += b.total;
        if (!g.top || b.total > g.top.total) {
            g.top = b;
        }
        cats.set(c.key, g);
        const sc = s.scriptOf(b.blockId, b.targetId);
        if (sc) {
            const key = `${b.targetId}|${sc.topBlockId}`;
            const sg = scripts.get(key) || {topBlockId: sc.topBlockId, targetId: b.targetId, proccode: sc.proccode, total: 0, share: 0, top: b};
            sg.total += b.total;
            if (b.total > sg.top.total) {
                sg.top = b;
            }
            scripts.set(key, sg);
        }
    }
    if (ctx.scriptTotal > 0) {
        ctx.categories = [...cats.values()].map(c => ({...c, share: c.total / ctx.scriptTotal})).sort((a, b) => b.total - a.total);
        ctx.scripts = [...scripts.values()].map(c => ({...c, share: c.total / ctx.scriptTotal})).sort((a, b) => b.total - a.total);
    }
    const out: Finding[] = [];
    for (const rule of RULES) {
        out.push(...rule(s, r, ctx));
    }
    const rank = {high: 0, mid: 1, low: 2};
    out.sort((a, b) => rank[a.severity] - rank[b.severity] || (b.msPerFrame ?? 0) - (a.msPerFrame ?? 0));
    // 同一段脚本的话只留最靠前的那条，别一段脚本说三遍
    const seen = new Set<string>();
    const dedup = out.filter(f => {
        const k = f.blockId ? `${f.targetId}|${f.blockId}` : f.id;
        if (seen.has(k)) {
            return false;
        }
        seen.add(k);
        return true;
    });
    return dedup.slice(0, 8);
};
