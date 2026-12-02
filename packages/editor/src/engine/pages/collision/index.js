/**
 * 装配编辑器里的「碰撞」页。
 *
 * 这一页不用宿主通用的那套左右栏（物体树 + 分节属性表），换成专门画碰撞箱的三栏：
 * 左边是分组与造型（顺带切「这张单独配 / 跟着组走」），中间还是宿主的画布（缩放、
 * 平移、标尺、吸附、撤销、快捷键作用域全是它的），右边是形状表、选中那一件的属性、
 * 覆盖检查和运行期结论。
 *
 * 通用那套被砍掉的东西：挂点、「挂在」、别的角色、底下那条造型条（造型已经在左栏里
 * 列过一遍）。碰撞箱不挂在挂点上，多出来的那几行只是噪音。
 */

import {el} from './dom.js';
import {ensureStyle} from './style.js';
import {renderPage} from './full.js';
import {measure, paintArea, paintCoverage} from './coverage.js';
import {fitShape, opaquePoints} from './fit.js';
import {seedShape} from './shape-math.js';
import {tr} from './l10n.js';

/** 量覆盖度是个 O(面积) 的活，连着改的时候只量最后一次。 */
const MEASURE_DELAY = 180;

/**
 * 建一页。
 *
 * @param {object} deps 这一页要用到的外部东西：
 *   `ns` 碰撞体那一节的 id、`defaults` 它的默认值、`tint` 页签色、
 *   `status(object)` 运行期结论（和页头那句同一份）、
 *   `bodySections()` 画在右栏顶上的那几节（物理）、`bodyStatus(object, costume)` 页头那句前面的半句、
 *   `trace(item)` 按轮廓生成、`tracing()` 现在是不是正在生成、
 *   `toolHost()` 宿主给工具的 `{bounds, rasterize, refresh}`。
 * @returns {{page: object, paintAll: Function}} 注册用的页定义，和画布上的覆盖层画法。
 */
export const createCollisionPage = deps => {
    let mounted = null;
    /**
     * 正在编辑哪一层：一整组（文件夹），还是这一张造型自己加的那几件。
     *
     * 两层是相加的，所以这不是「模式切换」，只是「这一笔画到哪一层」。
     *
     * 默认是**这一组**：绝大多数碰撞箱是整组共用的（整个人的身体框），只有个别帧才需要
     * 额外加一块。作者点左栏某一张造型就切到那一张。id 为 null 表示「当前造型所属的那一组」。
     */
    let scope = {kind: 'group', id: null};
    /** 手上拿着哪种形状（null = 选择工具，'area' = 圈选区）。画布上拖出来的就是这一种。 */
    let pending = null;
    /** 圈出来的那一块（本地坐标）；null = 整张造型。 */
    let area = null;
    /** 正在套框（读像素是异步的）。 */
    let fitting = false;
    let coverOn = false;
    let coverResult = null;
    let coverKey = '';
    let coverTimer = 0;
    const redraw = new Set();


    /**
     * 这一页手里那份 api。
     *
     * 宿主给的是引用固定、字段是活的那种，所以直接返回它就行；一列的那些（碰撞体）
     * 读写一律走 objectFor(ns) —— 当前造型自己配了一套时，api.object 仍是物体级的那个，
     * 拿它写会写回整组去。
     */
    const api = () => mounted;

    /** 现在编辑的是哪一层（把「跟着当前造型」展开成具体那一张）。 */
    const scopeNow = () => {
        const a = api();
        if (scope.kind === 'group') {
            // id 没指定就是「当前造型属于哪一组」—— 宿主算好的那个物体 id 就是答案
            return {kind: 'group', id: scope.id ?? (a?.object?.id ?? '')};
        }
        return {kind: 'costume', id: scope.id ?? (a ? a.costume : '')};
    };

    /**
     * 这一笔该写到哪个对象上。
     *
     * 分组那一层就是那个文件夹对应的物体；造型那一层是绑在这张造型上的那个对象。
     * 不走 api.objectFor：那是宿主按「当前造型有没有自己那份」挑的，而这里是作者
     * 明确点了左栏哪一行。
     */
    const hullObject = () => {
        const a = api();
        if (!a?.target) {
            return null;
        }
        const sid = a.target.id;
        const objects = a.objects;
        const now = scopeNow();
        if (now.kind === 'group') {
            return objects.objectById(sid, now.id) ?? a.object;
        }
        return objects.objectById(sid, objects.costumeScope(now.id)) ?? a.object;
    };

    /*
     * 以前这里有个 ensureGroup：往一个文件夹里写碰撞箱之前先把它 markFolder 成「物体」，
     * 否则运行期按 marks 解析不到。沿文件夹链相加之后不需要了 —— 任何一级文件夹放了
     * 碰撞箱都生效，marks 只剩下刚体、材质那种「一份」的设置在用。
     */

    const paint = () => {
        for (const fn of redraw) {
            try {
                fn();
            } catch (err) {
                console.error('[物理] 碰撞页重画出错', err);
            }
        }
    };

    /** 数据变了就重画两栏；画布那边由宿主自己重画。 */
    const refresh = () => {
        scheduleMeasure();
        paint();
        mounted?.refresh?.();
    };

    /** 生效中的形状（关掉的、按造型轮廓的不算：它们不参与形状判定）。 */
    const liveHulls = () => {
        if (!hullObject()) {
            return [];
        }
        return hullObject().items(deps.ns)
            .map(h => ({...deps.defaults, ...h}))
            .filter(h => h.on !== false && h.source !== 'costume');
    };

    /**
     * 排一次覆盖检查。
     *
     * 键里带上造型、形状的数量和它们的几何，数据没变就不重量 —— 切一下选中、开一下
     * 开关都会走到这里，每次都量的话拖一个顶点就能把主线程占满。
     */
    const scheduleMeasure = () => {
        if (!coverOn) {
            return;
        }
        const a = api();
        const key = (a?.costume ?? '') + '|' + JSON.stringify(liveHulls().map(h => [h.source, h.dx, h.dy, h.width, h.height, h.radius, h.angle, h.polygon]));
        if (key === coverKey) {
            return;
        }
        coverKey = key;
        coverResult = null;
        if (coverTimer) {
            clearTimeout(coverTimer);
        }
        coverTimer = setTimeout(async () => {
            coverTimer = 0;
            const a = api();
            if (!a?.bounds) {
                return;
            }
            const mine = coverKey;
            try {
                const got = await measure(a.rasterize, a.bounds, liveHulls());
                // 量的过程里又改了：这一份已经过期，丢掉
                if (mine === coverKey) {
                    coverResult = got;
                    paint();
                }
            } catch (err) {
                console.error('[物理] 覆盖检查失败', err);
            }
        }, MEASURE_DELAY);
    };

    const ui = {
        ns: deps.ns,
        defaults: deps.defaults,
        objects: null,
        bodySections: () => deps.bodySections?.() ?? [],
        api,
        refresh,
        object: hullObject,
        bounds: () => api()?.bounds ?? null,
        tracing: deps.tracing,
        /*
         * 「按轮廓生成」本来是属性栏那个按钮的活，它拿到的是宿主的 SectionApi；
         * 这一页没有那套表单，所以在这里拼一个同形状的出来，生成逻辑一份不用改。
         */
        trace: (item, opts) => {
            const a = api();
            // 写回这一件所在的那一层（它可能是整组共用的，而左栏正选着某一张造型）
            const owner = ui.ownerOf(item.id);
            if (!a || !owner) {
                return;
            }
            paint();
            Promise.resolve(deps.trace({
                data: () => ({...deps.defaults, ...item}),
                costume: a.costume,
                set: patch => owner.setItem(deps.ns, item.id, patch),
                object: owner
            }, opts)).finally(() => {
                coverKey = '';
                refresh();
            });
        },
        /* 选中以宿主那份为准：在画布上点一件，这边的列表要跟着高亮 */
        selected: () => {
            const sel = mounted?.selection;
            return sel?.kind === 'item' && sel.tool === 'hull' ? sel.id : null;
        },
        select: id => {
            mounted?.select?.(id ? {kind: 'item', tool: 'hull', id} : {kind: 'none'});
            paint();
        },
        /* ---- 工具轨 ---- */
        pending: () => pending,
        scope: scopeNow,
        setScope: next => {
            scope = next;
            paint();
            mounted?.refresh?.();
        },
        /** 各级文件夹 + 这张造型自己的那一份，合起来的表，以及两边各出了几件。 */
        merged: () => {
            const a = api();
            if (!a?.target) {
                return {items: [], fromObject: 0, fromCostume: 0};
            }
            const r = a.objects.resolveItems(a.target, deps.ns, a.costume);
            // 宿主给的 fromObject / fromCostume 是两边各自的**件**（数组），不是件数
            return {
                items: r.items || [],
                fromObject: (r.fromObject || []).length,
                fromCostume: (r.fromCostume || []).length
            };
        },
        /**
         * 改这一件该写哪个对象。
         *
         * 列表里各级的件混在一起，改一件共用的却写进造型那一层，就会凭空多出一件、
         * 别的造型那边还留着旧的。宿主的 ownerOf 直接给那一件所在的那一级。
         */
        ownerOf: itemId => {
            const a = api();
            if (a?.ownerOf) {
                return a.ownerOf(deps.ns, itemId) ?? hullObject();
            }
            return hullObject();
        },
        shapes: () => (hullObject() ? hullObject().items(deps.ns).length : 0),
        area: () => area,
        clearArea: () => {
            area = null;
            paint();
            mounted?.refresh?.();
        },
        fitting: () => fitting,
        /**
         * 一键套一个刚好包住的形状。
         *
         * 圈了选区就只套那一块，没圈就套整张造型。套的是**包住**（凸的、顶点少），
         * 和「按轮廓重新生成」那种贴着边描不一样 —— 后者顶点多、可能凹，做判定更贵。
         */
        fit: async kind => {
            const a = api();
            const object = hullObject();
            if (fitting || !a?.bounds || !object) {
                return;
            }
            fitting = true;
            paint();
            try {
                const img = await a.rasterize();
                if (!img) {
                    return;
                }
                const pts = opaquePoints(img, a.bounds, area);
                const shape = fitShape(kind, pts);
                if (!shape) {
                    console.warn('[物理] 一键套框：所选区域内没有不透明像素');
                    return;
                }
                const item = object.addItem(deps.ns, {v: deps.version, ...shape}, tr('碰撞体', {_: '一件'}));
                area = null;
                ui.select(item.id);
            } catch (err) {
                console.error('[物理] 一键套框失败', err);
            } finally {
                fitting = false;
                refresh();
            }
        },
        /**
         * 拿起一把形状工具。
         *
         * 宿主能切工具就切过去，之后在画布上拖出来；老宿主没有这个口子时退一步 ——
         * 直接放一件套住造型的，总比点了没反应强，但那不是我们要的手势。
         */
        pick: source => {
            pending = source;
            const a = api();
            if (source !== 'area') {
                area = null;
            }
            if (a?.setTool) {
                a.setTool(source === 'area' ? 'hullArea' : source ? 'hull' : 'pick');
                paint();
                return;
            }
            if (source && hullObject()) {
                const item = hullObject().addItem(deps.ns, {v: deps.version, ...seedShape(source, a?.bounds ?? null)}, tr('碰撞体', {_: '一件'}));
                pending = null;
                ui.select(item.id);
            }
            paint();
        },
        coverOn: () => coverOn,
        setCover: on => {
            coverOn = on;
            coverKey = '';
            coverResult = null;
            scheduleMeasure();
            paint();
            mounted?.refresh?.();
        },
        cover: () => coverResult
    };

    /** 左右两栏挂载时长一个样：记下 api、订阅变更、画一次。 */
    /** 整页挂上：画骨架、把宿主的画布搬进中间那格、订上变更。 */
    const mount = (host, incoming) => {
        ensureStyle();
        mounted = incoming;
        ui.objects = incoming.objects;
        const page = renderPage(host, ui);
        redraw.add(page.draw);
        page.draw();
        scheduleMeasure();
        // 选中、造型、物体、这个角色名下的数据，任一变化宿主都会叫一声
        const off = incoming.on(() => {
            // 宿主那边放下工具（Esc、快捷键、放完一件）时，轨上的高亮跟着灭
            const want = pending === 'area' ? 'hullArea' : pending ? 'hull' : null;
            if (want && incoming.tool !== undefined && incoming.tool !== want) {
                pending = null;
            }
            scheduleMeasure();
            page.draw();
        });
        return () => {
            redraw.delete(page.draw);
            off();
            page.dispose();
            mounted = null;
            if (coverTimer) {
                clearTimeout(coverTimer);
                coverTimer = 0;
            }
        };
    };

    return {
        /** 画布上那把工具问：现在拖出来的该是哪种形状。 */
        pending: () => pending,
        /** 选区工具圈完了。 */
        setArea: next => {
            area = next;
            paint();
            mounted?.refresh?.();
        },
        /**
         * 画布上刚放下的一件，挪到左栏选中的那一层。
         *
         * 宿主的 create 一律落在共用那一层（它的默认），而作者可能正选着某一张造型 ——
         * 挪一下比让宿主猜更直白，id 不变、进撤销栈。
         */
        placeInScope: item => {
            const a = api();
            if (item && a?.moveToLayer && scopeNow().kind === 'costume') {
                a.moveToLayer(deps.ns, item.id, 'costume');
            }
        },
        /** 放完一件之后工具自己放下（多边形除外，它要连着点）。 */
        placed: () => {
            if (pending && pending !== 'polygon') {
                pending = null;
                mounted?.setTool?.('pick');
                paint();
            }
        },
        page: {
            label: '碰撞',
            order: 0,
            anchors: false,
            tint: deps.tint,
            status: (object, costume) => {
                const shape = deps.status(object, costume);
                // 身体是什么放在前面：「静止 · 2 个形状」。颜色和悬停那句还是形状判定的
                const body = deps.bodyStatus?.(object, costume);
                return shape && body ? {...shape, text: body + ' · ' + shape.text} : shape;
            },
            /*
             * 不要宿主那条造型胶片。
             *
             * 这一页整页自己画，左栏本来就是一棵造型树 —— 胶片会浮在画布底下再说一遍
             * 同一件事，而且正好压在画布下沿那一带，和别的东西叠成一堆。
             */
            chrome: {strip: false},
            render: (host, incoming) => mount(host, incoming),
            // 粘贴和画布上新放一件一样：落到左栏选中的那一层
            pasted: refs => {
                const a = api();
                if (!a?.moveToLayer || scopeNow().kind !== 'costume') {
                    return;
                }
                for (const r of refs) {
                    if (r.ns === deps.ns) {
                        a.moveToLayer(deps.ns, r.id, 'costume');
                    }
                }
            }
        },
        /**
         * 画布上的红橙两层；覆盖检查关着的时候一笔都不画。
         *
         * 形状取宿主给的 `ctxs`（它就是画布这一帧正在画的那几件，作用域已经解析过），
         * 而不是自己再去读一遍 —— 两边读法万一有差，画出来的覆盖就不是画布上那一份。
         */
        paintAll: (c2d, view, ctxs) => {
            if (area) {
                paintArea(c2d, view, area);
            }
            if (!coverOn) {
                return;
            }
            const hulls = (ctxs || [])
                .map(c => ({...deps.defaults, ...c.data}))
                .filter(h => h.on !== false && h.source !== 'costume');
            paintCoverage(c2d, view, hulls);
        }
    };
};
