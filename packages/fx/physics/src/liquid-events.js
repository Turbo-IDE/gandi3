import {ID} from './config.js';
import {liquidQueryBudget} from './liquid-queries.js';

/** 「任意液体」那一项的值（和积木菜单里的一致，见 blocks.js）。 */
const ANY = '_any_';

export class LiquidEvents {
    constructor(controller) {
        this.controller = controller;
        this.hats = new WeakMap();
        this.contacts = new WeakMap();
        this.last = {world: '', watchers: 0, pairs: 0, work: 0, error: ''};
    }
    /**
     * 这个角色的「当我 [进入] [水]」帽子都盯着哪些液体：名字的列表，盯着任意液体（或者参数里塞了
     * 积木、不知道会是哪个）就带一个 ANY。一顶这样的帽子都没有就是空表 —— 那就不用替它算泡没泡着。
     */
    selections(target) {
        const blocks = target?.blocks;
        if (!blocks) return [];
        const revision = blocks._cache?.scripts,
            old = this.hats.get(blocks);
        if (revision && old?.revision === revision) return old.values;
        const values = new Set();
        // 预编译发布的作品没有积木图：帽子盯着哪种液体，由程序里记的脚本表说了算（宿主装程序时给的）。
        // 液体名取 script.inputs.NAME，是积木上的原样（和积木图版本读到的 selected.fields.liquidAny.value 同一个值，
        // 大小写也一样），所以和下面「按名字精确比较」的地方不用任何改动；没记（插了别的积木）当「任意液体」。
        // 只有装了程序的角色才会有 _compiledScriptList，普通作品走下面原来的路径，一个字都没变。
        const compiled = blocks._compiledScriptList;
        if (compiled) {
            for (const script of compiled) {
                if (script.opcode !== `${ID}_whenLiquid`) continue;
                const name = script.inputs?.NAME?.value ?? script.fields?.NAME?.value;
                if (name == null || name === ANY || name === '任意液体') values.add(ANY);
                else values.add(String(name));
            }
            const result = [...values];
            if (revision) this.hats.set(blocks, {revision, values: result});
            return result;
        }
        for (const id of blocks.getScripts?.() || []) {
            const block = blocks.getBlock?.(id) || blocks._blocks?.[id];
            if (block?.opcode !== `${ID}_whenLiquid` || block.disabled) continue;
            const input = block.inputs?.NAME,
                selected = blocks.getBlock?.(input?.block) || blocks._blocks?.[input?.block];
            const value =
                block.fields?.NAME?.value ??
                (selected?.opcode === `${ID}_menu_liquidAny` ? selected.fields?.liquidAny?.value : null);
            if (value == null || value === ANY || value === '任意液体') values.add(ANY);
            else values.add(String(value));
        }
        const result = [...values];
        if (revision) this.hats.set(blocks, {revision, values: result});
        return result;
    }
    poll(world) {
        const c = this.controller,
            previous = this.contacts.get(world) || new Map(),
            next = new Map(),
            events = [],
            budget = liquidQueryBudget(world.config.liquidQueryBudget),
            interested = new Map();
        let pairs = 0;
        try {
            for (const entry of c.objects.values())
                if (entry.world === world && entry.target) {
                    const selections = this.selections(entry.target);
                    if (selections.length) interested.set(entry, selections);
                }
            for (const [entry, selections] of interested) {
                const all = selections.includes(ANY),
                    groups = world._points?.groups;
                for (const group of groups?.values() || []) {
                    // 液体按名字认（同名的几份都算）
                    if (group.config.mode !== 'fluid' || (!all && !selections.includes(group.config.name))) continue;
                    budget.consume(1);
                    pairs++;
                    const result = c.liquidQueries.immersion(world.points, group.id, entry.record, budget),
                        key = entry.id + '\u0000' + group.id;
                    if (result.ratio > 0)
                        next.set(key, {
                            entry,
                            index: group.index,
                            liquid: group.id,
                            name: group.config.name,
                            ratio: result.ratio
                        });
                }
            }
            // 水面和液体走同一顶帽子
            for (const [entry, selections] of interested)
                for (const water of c.waters?.bodies.values() || []) {
                    if (!selections.includes(ANY) && !selections.includes(water.name)) continue;
                    pairs++;
                    const p = entry.record.native.getPosition(),
                        ratio = c.waters.immersion(water, c.characters.bounds(entry.record, p.x, p.y));
                    if (ratio > 0)
                        next.set(entry.id + '\u0000' + water.id, {
                            entry,
                            index: water,
                            liquid: water.id,
                            name: water.name,
                            ratio
                        });
                }
            for (const [key, old] of previous) {
                const current = next.get(key);
                if (current?.entry === old.entry && current.index === old.index) continue;
                if (c.objects.get(old.entry.id) === old.entry && interested.has(old.entry))
                    events.push({
                        type: 'liquid',
                        phase: 'leave',
                        object: old.entry.id,
                        liquid: old.liquid,
                        liquidName: old.name,
                        ratio: 0,
                        previousRatio: old.ratio,
                        world: world.id,
                        time: world.time
                    });
            }
            for (const [key, current] of next) {
                const old = previous.get(key);
                if (old?.entry === current.entry && old.index === current.index) continue;
                events.push({
                    type: 'liquid',
                    phase: 'enter',
                    object: current.entry.id,
                    liquid: current.liquid,
                    liquidName: current.name,
                    ratio: current.ratio,
                    previousRatio: 0,
                    world: world.id,
                    time: world.time
                });
            }
            // A budget failure leaves both the prior contact state and event
            // queue intact. It must never generate a false series of exits.
            if (events.length > world.events.capacity - world.events.count)
                throw Error('液体事件超过队列预算，本步液体事件未提交');
            for (const event of events) world.events.push(event);
            this.contacts.set(world, next);
            this.last = {world: world.id, watchers: interested.size, pairs, work: budget.work, error: ''};
        } catch (error) {
            if (this.last.error !== error.message) c.error(error);
            this.last = {world: world.id, watchers: interested.size, pairs, work: budget.work, error: error.message};
        }
    }
    reset(world) {
        this.contacts.delete(world);
    }
    clear() {
        this.hats = new WeakMap();
        this.contacts = new WeakMap();
        this.last = {world: '', watchers: 0, pairs: 0, work: 0, error: ''};
    }
    inspect() {
        return {...this.last};
    }
}
