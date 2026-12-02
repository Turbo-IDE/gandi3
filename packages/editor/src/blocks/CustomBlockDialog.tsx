import React, {useEffect, useMemo, useRef, useState} from 'react';
import {engine} from '@/vm/engine';
import {getSpriteScenes, isModuleName, moduleName, setSpriteScenes} from '@/vm/sprites';
import {listScenes} from '@/scenes/scenes';
import {ColourPicker} from '@/ui/ColourPicker';
import {AnchorPop, popRect} from '@/ui/AnchorPop';
import {createDeclaration, Declaration, Part} from './declarationEditor';
import {
    countOtherColours, defaultShades, isHexColour, listCategories, PRESETS, recolourCategory, shadesFor
} from './procedureAppearance';
import './custom-block.css';
import {t, tm} from '@/i18n';

/**
 * Making a custom block.
 *
 * Blockly does not draw this itself: it hands out a mutation and a callback and
 * expects the editor to fill in the first and call the second.
 *
 * 上面那块积木是**真的积木**：对话框里注入了一个小工作区，放一块
 * `procedures_declaration`（见 blocks/declarationEditor）。之前那版是 CSS 拼出来的
 * 仿制品，C 形积木怎么调都不像。
 *
 * 字就在积木里改：点积木上的哪一格，光标就落进那一格（输入框装在字段自己的
 * <foreignObject> 里，是积木的一部分），同时下面的抽屉切到那一格的设置。
 *
 * 表单说的是积木库不知道的事：
 *
 *   - *形状*。普通 / 返回值 / 布尔，外加「加了积木堆就是 C 形」。
 *   - *下拉菜单参数*：一个参数不是自由输入框而是一张固定的选项表。表跟着这个自制积木
 *     走，写在 mutation 里，它的每一次调用读的都是同一份。
 *   - *颜色参数*：调用块上那一格是调色板，传进去的是 #RRGGBB。和菜单记在同一个
 *     argumentoptions 里，那一项写成 `{"type": "colour"}`。
 *   - *每次读取时重新计算*：数字或文本、布尔参数的一个开关，同样记在 argumentoptions 里
 *     （`{"type": "lazy"}`）。调用时不求值，定义里每读一次就在调用处重算一遍。
 *   - *颜色、分类、说明*，以及两个开关。
 *
 * Argument ids are carried across an edit rather than regenerated.  They are
 * how a call block finds the value plugged into each of its holes, so handing
 * back fresh ones empties every call of the block being edited.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

type Shape = 'stack' | 'reporter' | 'boolean';

const CLOSE_MS = 140;

/** Blockly, which is on the window by the time any workspace can ask for this. */
const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

const readJson = <T,>(text: string | null | undefined, fallback: T): T => {
    if (!text) {
        return fallback;
    }
    try {
        const parsed = JSON.parse(text);
        return parsed === null ? fallback : parsed as T;
    } catch {
        return fallback;
    }
};

const readShape = (mutation: Any): Shape => {
    const written = mutation?.getAttribute('returntype');
    if (written === 'boolean' || written === 'string' || written === 'none') {
        return written === 'none' ? 'stack' : (written === 'boolean' ? 'boolean' : 'reporter');
    }
    // Written before there was more than one kind of return.
    return mutation?.getAttribute('isreporter') === 'true' ? 'reporter' : 'stack';
};

const SHAPES: Array<{id: Shape; name: string; hint: string}> = [
    {id: 'stack', name: tm('普通积木'), hint: tm('可连接在其他积木上方或下方；添加积木堆后为 C 形')},
    {id: 'reporter', name: tm('返回值'), hint: tm('圆形，可放入其他积木的圆形槽，返回数字或文本')},
    {id: 'boolean', name: tm('布尔'), hint: tm('六边形，可放入「如果」的条件槽')}
];

/** 一个参数能是哪几种。积木堆不在里面：它是一个口，不是一个值，换不过去。 */
type ArgKind = 's' | 'b' | 'menu' | 'colour';
const ARG_KINDS: Array<{id: ArgKind; name: string}> = [
    {id: 's', name: tm('数字或文本')},
    {id: 'b', name: tm('布尔值')},
    {id: 'menu', name: tm('下拉菜单')},
    {id: 'colour', name: tm('颜色')}
];

/**
 * argumentoptions 里写成对象的那种参数（`{"type": "colour"}`），见 gandi-blocks 的
 * readArgumentOptions_。这一版不认识的 type 也原样留着，存回去不丢。
 */
type ArgSpec = {type: string} & Record<string, unknown>;
const isArgSpec = (value: unknown): value is ArgSpec => !!value && typeof value === 'object' &&
    !Array.isArray(value) && typeof (value as {type?: unknown}).type === 'string';
/** 颜色参数的默认值，和积木库给新调用块的那个一样（COLOUR_ARGUMENT_DEFAULT）。 */
const COLOUR_DEFAULT = '#FF0000';

const CustomBlockDialog: React.FC<{
    mutation: Any;
    /** The sprite the block is being made in; a module may make it global. */
    targetId?: string | null;
    /** The workspace that asked, for telling whether a name is taken. */
    workspace?: Any;
    /** The prototype being edited, which does not count as a name clash. */
    blockId?: string;
    isEditing?: boolean;
    /** Returns whether Blockly accepted it; the form stays open if not. */
    onOk: (mutation: Any) => boolean;
    onCancel: () => void;
}> = ({mutation, targetId, workspace, blockId, isEditing, onOk, onCancel}) => {
    /*
     * 只有模块能定义全局积木。这不是随口定的规矩：全局积木是全作品按名字调用的，
     * 那它就得住在一个「不属于任何角色」的地方，模块正是这个地方。
     *
     * 名字前面不加模块名 —— 名字就是名字。两个模块想各做一块「初始化」是做不成的
     * （提交时按全作品查重），改个名就是了；要归拢就用分类，模块名会自动填进去。
     */
    const target = targetId
        ? engine.vm.runtime.getTargetById(targetId)
        : engine.vm.editingTarget;
    const module = target && isModuleName(target.getName()) ? moduleName(target.getName()) : null;
    /** 这个模块是哪个角色 —— targetId 可能没传，那就是正在编辑的那个。 */
    const moduleId: string | null = module ? (target?.id ?? null) : null;

    /*
     * 「所有场景」开关。
     *
     * 全局积木住在模块里，而模块本身是一个角色 —— 它属于哪个场景，它的积木就只在哪个
     * 场景里有。想「定义一次、每个场景都能用」，要动的不是积木，是**让这个模块变成跨
     * 场景角色**：这样它在每个场景里都在，它的全局积木自然处处都能调，模块也会出现在
     * 角色栏的「跨场景」那一组里。
     *
     * 只有一个场景的作品不画这个开关 —— 那时它什么都不改变。
     */
    const sceneCount = useMemo(() => listScenes().length, []);
    const [allScenes, setAllScenes] = useState(false);

    const [shape, setShape] = useState<Shape>(() => readShape(mutation));
    const [warp, setWarp] = useState(mutation?.getAttribute('warp') === 'true');
    /**
     * 异步运行：只对普通命令积木有意义。返回值积木调用处要等值；C 型积木的身体是调用处的代码，
     * 放到另一条线程里跑不对。这两种开关置灰、不写（VM 那边存档里写了也按同步）。
     */
    const [runAsync, setRunAsync] = useState(mutation?.getAttribute('async') === 'true');
    const [global, setGlobal] = useState(mutation?.getAttribute('isglobal') === 'true');
    const [error, setError] = useState<string | null>(null);
    const [closing, setClosing] = useState(false);

    /** 积木上现在有哪几格（名字、固定文字、参数），从那块真积木上读回来的。 */
    const [parts, setParts] = useState<Part[]>([]);
    const [picked, setPicked] = useState<string | null>(null);
    /** 参数那几格。下拉菜单表、交回去的校验都只认参数。 */
    const args = useMemo(() => parts.filter(part => part.kind === 'arg'), [parts]);

    /**
     * 哪几个参数是下拉菜单，以及它们的选项。
     *
     * 积木库不知道菜单这回事 —— 声明块把菜单参数画成和文本参数一样的一格。菜单是这张
     * 表单的事，按参数 id 记着，交回去时写进 mutation 的 argumentoptions。
     */
    const [menus, setMenus] = useState<Record<string, string[]>>(() => {
        const ids = readJson<string[]>(mutation?.getAttribute('argumentids'), []);
        const options = readJson<Any[]>(mutation?.getAttribute('argumentoptions'), []);
        const out: Record<string, string[]> = {};
        ids.forEach((id, i) => {
            if (Array.isArray(options[i]) && options[i].length) {
                out[id] = (options[i] as Any[]).map(String);
            }
        });
        return out;
    });
    /** 写成对象的参数（颜色），同样按参数 id 记，交回去时写进 argumentoptions。 */
    const [specs, setSpecs] = useState<Record<string, ArgSpec>>(() => {
        const ids = readJson<string[]>(mutation?.getAttribute('argumentids'), []);
        const options = readJson<Any[]>(mutation?.getAttribute('argumentoptions'), []);
        const out: Record<string, ArgSpec> = {};
        ids.forEach((id, i) => {
            if (isArgSpec(options[i])) {
                out[id] = {...options[i]};
            }
        });
        return out;
    });
    const isColour = (id: string | undefined): boolean => !!id && specs[id]?.type === 'colour';
    /**
     * 「每次读取时重新计算」：同样记在 argumentoptions 里（`{"type": "lazy"}`），只给数字或文本、布尔两种。
     * 运行时不在调用时求值，定义里每读一次参数就在调用处重算一遍放进来的积木（scratch-vm 的 _readLazy）。
     */
    const isLazy = (id: string | undefined): boolean => !!id && specs[id]?.type === 'lazy';

    const isGlobal = global && !!module;
    const hasBody = args.some(arg => arg.type === 'c');
    const canRunAsync = shape === 'stack' && !hasBody;

    /*
     * 外观：颜色、分类、说明。
     *
     * 都是 mutation 上可有可无的属性；颜色空串就是「跟着主题的自制积木粉」。
     * 分类是跨积木的说法：选了一个已有的分类，这块积木就带上那个分类的颜色 ——
     * 除非用户已经亲手选过颜色（colourTouched），那就听用户的。
     */
    const [colour, setColour] = useState<string>(() => {
        const written: string = mutation?.getAttribute('colour') ?? '';
        return isHexColour(written) ? written.toUpperCase() : '';
    });
    const [category, setCategory] = useState<string>(() => (mutation?.getAttribute('category') ?? '').trim());
    const [description, setDescription] = useState<string>(() => mutation?.getAttribute('description') ?? '');
    const descRef = useRef<HTMLTextAreaElement>(null);
    /** 也把这个颜色用到分类里其他积木上。 */
    const [spread, setSpread] = useState(false);
    const [pickerAt, setPickerAt] = useState<DOMRect | null>(null);
    const pickerOpen = useRef(false);
    pickerOpen.current = !!pickerAt;
    const customChip = useRef<HTMLButtonElement>(null);
    // 色板折在一个按钮后面：点开才出完整色板和 hex 输入。
    const colourTrigger = useRef<HTMLButtonElement>(null);
    const [colourOpen, setColourOpen] = useState(false);
    const [hexText, setHexText] = useState<string | null>(null);
    const colourTouched = useRef(colour !== '');
    // 打开时读一次就够：对话框开着的时候没人会去改别的积木。
    const categories = useMemo(() => listCategories(workspace), [workspace]);
    const shades = useMemo(() => shadesFor(colour), [colour]);
    const editingProcCode: string | null = isEditing ? (mutation?.getAttribute('proccode') ?? null) : null;
    const others = useMemo(
        () => countOtherColours(workspace, category.trim(), colour, editingProcCode),
        [workspace, category, colour, editingProcCode]
    );

    /* 那块真积木 ------------------------------------------------------- */

    const stage = useRef<HTMLDivElement>(null);
    const block = useRef<Declaration | null>(null);

    // 这个模块现在是不是已经跨场景，开关照着来。
    useEffect(() => {
        if (moduleId) {
            setAllScenes(getSpriteScenes(moduleId) === '*');
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [moduleId]);

    useEffect(() => {
        if (!stage.current) {
            return undefined;
        }
        const made = createDeclaration(stage.current, mutation, {
            onChange: next => setParts(next),
            // 点积木上的一格：光标由积木库自己放进那一格，这里只把抽屉切过去。
            onPick: key => setPicked(key)
        });
        block.current = made;
        if (made) {
            made.setColour(colour, shades);
            /*
             * 新积木带着一个占位名字进来，那名字只配被打掉重写，所以一开始就把光标放
             * 进去。等面板的入场动画走完再放 —— 输入框是积木的一部分，跟着积木一起动，
             * 停下来之后再聚焦才不会把页面滚一下。
             */
            if (!isEditing) {
                window.setTimeout(() => made.focusName(), CLOSE_MS + 60);
            }
        }
        return () => {
            made?.dispose();
            block.current = null;
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // 说明输入框默认 2 行，多行内容自动撑高（上限 120px，超出内部滚动）。
    useEffect(() => {
        const el = descRef.current;
        if (!el) {
            return;
        }
        el.style.height = 'auto';
        el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
    }, [description]);

    // 颜色变了，那块真积木跟着变 —— 它就是最终的样子。
    useEffect(() => {
        block.current?.setColour(colour, shades);
    }, [colour, shades]);

    /*
     * 选中的那一格要看得见：积木比上面那块地方宽时，在「内容」里点一个被挡住的格子、
     * 或者在中间插了一格，都把积木挪过去，好直接在积木上改它的字。
     */
    // 只在选中项或格子的组成变了时挪：拖着看别处时积木每动一下 parts 都会刷新一次，不能把它拽回来。
    const layoutKey = parts.map(part => part.key).join('\n');
    useEffect(() => {
        if (picked) {
            block.current?.reveal(picked);
        }
    }, [picked, layoutKey]);

    const current = parts.find(part => part.key === picked) ?? null;

    /** 选中的是积木堆参数时，它归哪个积木堆（后面最近的那个，后面没有就前面最近的）。 */
    const ownerOf = (key: string): Part | null => {
        const at = args.findIndex(arg => arg.key === key);
        const after = args.slice(at + 1).find(arg => arg.type === 'c');
        return after ?? [...args.slice(0, Math.max(at, 0))].reverse().find(arg => arg.type === 'c') ?? null;
    };

    /* 改动 ------------------------------------------------------------- */

    const chooseShape = (next: Shape): void => {
        if (hasBody && next !== 'stack') {
            return;
        }
        setShape(next);
        block.current?.setShape(next);
        setError(null);
    };

    const add = (what: 'text' | 'string' | 'boolean' | 'branch' | 'param'): void => {
        const made = block.current;
        if (!made) {
            return;
        }
        // 选中了哪一格，新的就插在它后面；没选中就接在末尾。
        const after = picked;
        let key: string | null = null;
        if (what === 'text') key = made.addText(after);
        if (what === 'string') key = made.addString(after);
        if (what === 'boolean') key = made.addBoolean(after);
        if (what === 'branch') key = made.addBranch(after);
        if (what === 'param') {
            /*
             * 积木堆参数归它后面最近的那个积木堆，所以默认放在积木堆**前面**（口上面那一行的
             * 末尾）：选中的是一个积木堆就放在它前面，选中的是别的格子就接在那一格后面，
             * 什么都没选就放在第一个积木堆前面。
             */
            const chosen = parts.find(part => part.key === picked);
            let anchor: string | null = picked;
            if (!chosen || chosen.type === 'c') {
                const at = chosen ? parts.indexOf(chosen) : parts.findIndex(part => part.type === 'c');
                anchor = at > 0 ? parts[at - 1].key : null;
            }
            key = made.addBranchArgument(anchor);
        }
        setError(null);
        // 积木库加完会把光标放进新那一格（focusLastEditor_），抽屉跟着切过去。
        if (key) {
            setPicked(key);
        }
    };

    /*
     * 拖着换顺序。
     *
     * 指针一动就按各颗小块的中心算落点，把中间那些让开；松手时把新顺序交给那块积木重画。
     * 没动过就是一次普通的点击（选中 / 取消选中）。
     */
    const dragging = useRef<{key: string; from: number; before: number} | null>(null);
    const [dragView, setDragView] = useState<{from: number; before: number; dx: number; dy: number} | null>(null);
    /** 刚松手的那一帧：这一帧不许有过渡，否则小块会从手指那儿滑回新位置。 */
    const [settling, setSettling] = useState(false);

    const startDrag = (event: React.PointerEvent, key: string, index: number): void => {
        if (event.button !== 0) {
            return;
        }
        const row = event.currentTarget.parentElement;
        const boxes = (row ? Array.from(row.children) as HTMLElement[] : [])
            .map(chip => chip.getBoundingClientRect());
        const startX = event.clientX;
        const startY = event.clientY;
        let moved = false;

        /** 指针现在指着哪两颗之间。按行找，所以换行了也认得准。 */
        const dropAt = (x: number, y: number): number => {
            for (let i = 0; i < boxes.length; i++) {
                const box = boxes[i];
                if (y < box.top - 6) {
                    return i;
                }
                if (y <= box.bottom + 6 && x < box.left + (box.width / 2)) {
                    return i;
                }
            }
            return boxes.length;
        };

        const onMove = (move: PointerEvent): void => {
            const dx = move.clientX - startX;
            const dy = move.clientY - startY;
            if (!moved && Math.abs(dx) < 4 && Math.abs(dy) < 4) {
                return;
            }
            moved = true;
            const before = dropAt(move.clientX, move.clientY);
            dragging.current = {key, from: index, before};
            setDragView({from: index, before, dx, dy});
        };
        const onUp = (): void => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            const drag = dragging.current;
            dragging.current = null;
            if (!moved) {
                setDragView(null);
                setPicked(picked === key ? null : key);
                return;
            }
            const to = drag && drag.before > drag.from ? drag.before - 1 : (drag?.before ?? index);
            if (drag && to !== drag.from) {
                const order = parts.map(part => part.key);
                order.splice(to, 0, ...order.splice(drag.from, 1));
                const fresh = block.current?.reorder(order) ?? [];
                /*
                 * 选中的还是原来那一格。
                 *
                 * 固定文字那几格重建一次 key 就换一个（输入槽的名字是现取的），所以按
                 * 位置认：先在新顺序里找到它排第几，再拿那个位置上的新 key。
                 */
                const at = picked ? order.indexOf(picked) : -1;
                setPicked(at >= 0 ? (fresh[at] ?? null) : null);
                setError(null);
            }
            setDragView(null);
            setSettling(true);
            requestAnimationFrame(() => setSettling(false));
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
    };

    const dropMenu = (id: string): void => setMenus(before => {
        const out = {...before};
        delete out[id];
        return out;
    });
    const dropSpec = (id: string): void => setSpecs(before => {
        const out = {...before};
        delete out[id];
        return out;
    });

    const setArgType = (key: string, kind: ArgKind): void => {
        const id = parts.find(part => part.key === key)?.id ?? key;
        if (kind === 'menu') {
            setMenus(before => ({...before, [id]: before[id]?.length ? before[id] : [t('选项1'), t('选项2')]}));
        } else {
            dropMenu(id);
        }
        if (kind === 'colour') {
            setSpecs(before => ({...before, [id]: {type: 'colour'}}));
        } else if (!((kind === 's' || kind === 'b') && isLazy(id))) {
            // 数字或文本 ↔ 布尔之间换，「每次读取时重新计算」留着；换成菜单就没有了
            dropSpec(id);
        }
        block.current?.setArgType(key, kind === 'b' ? 'b' : 's');
        setError(null);
    };

    const removePart = (key: string): void => {
        const id = parts.find(part => part.key === key)?.id;
        setPicked(null);
        if (id) {
            dropMenu(id);
            dropSpec(id);
        }
        block.current?.remove(key);
        setError(null);
    };

    const chooseColour = (next: string): void => {
        colourTouched.current = true;
        setColour(next);
    };

    /*
     * 打开「全局积木」时，分类还空着就填模块名。
     *
     * 全局积木散在所有角色的积木栏里，得有个东西说清它是谁家的。以前靠在名字前面加
     * 「模块名.」，积木因此越来越长；分类本来就是干这个的，而且能折叠、能带颜色。
     * 只是个默认值，用户改成别的一样。
     */
    const toggleGlobal = (): void => {
        const next = !global;
        setGlobal(next);
        if (next && module && !category.trim()) {
            chooseCategory(module);
        }
    };

    const chooseCategory = (name: string): void => {
        setCategory(name);
        if (colourTouched.current) {
            return;
        }
        const known = categories.find(c => c.name === name.trim());
        if (known?.colour) {
            setColour(known.colour);
        }
    };

    /* 交回去 ----------------------------------------------------------- */

    const nameTaken = (code: string): boolean => {
        const procedures = blockly()?.Procedures;
        if (!workspace || !procedures?.isNameUsed) {
            return false;
        }
        const editing = blockId ? workspace.getBlockById?.(blockId) : null;
        try {
            if (procedures.isNameUsed(code, workspace, editing ?? null)) {
                return true;
            }
        } catch {
            return false;
        }
        /*
         * 积木库只看这个工作区，也就是这一个积木页；同一个角色别的页上已经有一块同名的，
         * 它看不见。两块同名的定义在一个角色身上，调用时只会跑其中一块。
         */
        const blocks = target?.blocks?._blocks as Record<string, Any> | undefined;
        return !!blocks && Object.keys(blocks).some(id => id !== blockId &&
            blocks[id]?.opcode === 'procedures_prototype' &&
            !workspace.getBlockById?.(id) &&
            String(blocks[id]?.mutation?.proccode ?? '').toLowerCase() === code.toLowerCase());
    };

    const dismiss = (then: () => void): void => {
        setClosing(true);
        window.setTimeout(then, CLOSE_MS);
    };

    const submit = (): void => {
        const made = block.current;
        if (!made) {
            return;
        }
        const next = made.toMutation();
        /*
         * 头尾的空白去掉：开头那格字被清空时，积木库拼出来的是「 %s」，和别处的「%s」
         * 看起来一样却是两个名字。
         */
        const code: string = (next.getAttribute('proccode') ?? '').trim();
        const names = readJson<string[]>(next.getAttribute('argumentnames'), []);

        /*
         * 积木可以直接从参数开始（`%s 往前走`），原版也允许；开头那段字只是说法的一部分，
         * 不是必填的名字。什么都没有的积木才做不出来。
         */
        if (!code) {
            setError(t('为积木命名'));
            return;
        }
        if (names.some(name => !name.trim())) {
            setError(t('每个参数都要有名字'));
            return;
        }
        if (new Set(names.map(n => n.trim())).size !== names.length) {
            setError(t('参数的名字不能重复'));
            return;
        }
        const ids = readJson<string[]>(next.getAttribute('argumentids'), []);
        if (ids.some(id => menus[id] && menus[id].filter(o => o.trim()).length === 0)) {
            setError(t('下拉菜单至少要有一个选项'));
            return;
        }

        next.setAttribute('proccode', code);
        if (nameTaken(code)) {
            // 占位符换成参数名，一块只有参数的积木不至于显示成「%s」。
            let i = 0;
            const shown = code.replace(/(?<!\\)%([nbscp])/g, (_, type: string) => {
                const name = names[i++]?.trim() ?? '';
                return type === 'b' ? `<${name}>` : `(${name})`;
            });
            setError(t('已存在名为「{code}」的积木', {code: shown}));
            return;
        }

        const types = code.match(/(?<!\\)%[nbscp]/g) ?? [];
        // 只有数字或文本参数能带菜单 / 颜色：换成布尔、积木堆的那一格，留下的设置不算数
        const plain = (i: number): boolean => types[i] === '%s' || types[i] === '%n';
        next.setAttribute('argumentoptions', JSON.stringify(ids.map((id, i) => {
            if (!plain(i)) {
                // 布尔参数只能带「每次读取时重新计算」
                return types[i] === '%b' && isLazy(id) ? {type: 'lazy'} : null;
            }
            if (menus[id]) {
                return menus[id].filter(o => o.trim());
            }
            return specs[id] ? {...specs[id]} : null;
        })));
        next.setAttribute('argumentdefaults', JSON.stringify(ids.map((id, i) => {
            if (types[i] === '%b') {
                return 'false';
            }
            if (menus[id]) {
                return menus[id].filter(o => o.trim())[0] ?? '';
            }
            if (plain(i) && isColour(id)) {
                return COLOUR_DEFAULT;
            }
            return '';
        })));
        next.setAttribute('warp', String(warp));
        // 只在开着时写：没勾的积木 mutation 一字不多，老版本、原版 Scratch 读到也只是忽略
        if (runAsync && canRunAsync) {
            next.setAttribute('async', 'true');
        } else {
            next.removeAttribute('async');
        }
        next.setAttribute('isglobal', String(isGlobal));
        next.setAttribute('isreporter', String(shape !== 'stack'));
        next.setAttribute('returntype',
            shape === 'stack' ? 'none' : (shape === 'boolean' ? 'boolean' : 'string'));
        // Calls that gained an argument need something in the new hole; without
        // this they are handed back with a gap that cannot be typed into.
        next.setAttribute('generateshadows', 'true');
        // 外观三样：空的不写，老作品的 mutation 一字不多。
        const trimmedCategory = category.trim();
        const trimmedDescription = description.replace(/\r\n?/g, '\n').trim();
        const write = (name: string, value: string): void => {
            if (value) {
                next.setAttribute(name, value);
            } else {
                next.removeAttribute(name);
            }
        };
        write('colour', colour);
        write('category', trimmedCategory);
        write('description', trimmedDescription);
        const spreadColour = spread && !!trimmedCategory && others > 0;

        /*
         * 模块的场景名单不进 Blockly 的撤销栈（它是角色的属性，不是积木的），所以在
         * 关窗之前就改掉 —— 免得和下面那一组积木事件混在一起。
         */
        if (isGlobal && moduleId && sceneCount > 1) {
            const now = getSpriteScenes(moduleId) === '*';
            if (allScenes !== now) {
                setSpriteScenes(moduleId, allScenes ? '*' : null);
            }
        }

        setClosing(true);
        window.setTimeout(() => {
            /*
             * 这块积木和「分类里的其他积木换色」放进同一个事件组：撤销一次，全部回去。
             * 积木库那边新建和编辑的两条路都会并入外面已经开着的组。
             */
            const events = blockly()?.Events;
            const group: string | null = events?.setGroup && blockly()?.utils?.genUid ?
                blockly().utils.genUid() : null;
            if (group) {
                events.setGroup(group);
            }
            try {
                if (!onOk(next)) {
                    setClosing(false);
                    setError(t('此名称已被其他积木使用'));
                    return;
                }
                if (spreadColour) {
                    recolourCategory(workspace, trimmedCategory, colour, editingProcCode);
                }
            } catch (error) {
                /*
                 * 积木库那头抛了错：把对话框亮回来并说一声。不接的话它停在收起动画的最后
                 * 一帧 —— 完全透明、却还盖着整个编辑器吃掉所有点击，看起来像卡死了。
                 */
                console.error('[custom-block] 应用改动失败', error);
                setClosing(false);
                setError(t('保存失败：{message}', {message: error instanceof Error ? error.message : String(error)}));
            } finally {
                if (group) {
                    events.setGroup(false);
                }
            }
        }, CLOSE_MS);
    };

    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') {
                // 拾色器开着时 Esc 先收它，再按一次才关对话框。
                if (pickerOpen.current) {
                    setPickerAt(null);
                    return;
                }
                dismiss(onCancel);
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /* 画出来 ----------------------------------------------------------- */

    // 只在「为什么这几个是灰的」时候说一句；按钮自己说得清的不再写一遍。
    const shapeHint = hasBody ? t('带积木堆的积木为 C 形，必须可上下连接') : '';

    return (
        <div
            className={`cbd-backdrop${closing ? ' is-closing' : ''}`}
            onMouseDown={() => dismiss(onCancel)}
        >
            <div
                className="cbd"
                onMouseDown={e => e.stopPropagation()}
                style={{
                    '--cbd-ink': shades.primary,
                    '--cbd-ink-dark': shades.secondary,
                    '--cbd-ink-deep': shades.tertiary
                } as React.CSSProperties}
            >
                <header className="cbd-head">
                    <h2>{isEditing ? t('编辑积木') : t('制作新的积木')}</h2>
                    <button
                        type="button"
                        className="cbd-x"
                        title={t('关闭')}
                        onClick={() => dismiss(onCancel)}
                    >×</button>
                </header>

                {/* 真积木，真渲染器。只读：点一格就是选中它，字在下面改。 */}
                <div className="cbd-stage" ref={stage} />

                <div className="cbd-line">
                    <span className="cbd-line-label">{t('形状')}</span>
                    <div className="cbd-seg is-shapes">
                        {SHAPES.map(option => {
                            const locked = hasBody && option.id !== 'stack';
                            return (
                                <button
                                    key={option.id}
                                    type="button"
                                    disabled={locked}
                                    title={locked ? t('带积木堆的积木只能是普通积木') : t(option.hint)}
                                    className={shape === option.id ? 'is-on' : ''}
                                    onClick={() => chooseShape(option.id)}
                                >
                                    <span className={`cbd-shape-mark is-${option.id}`} />
                                    {t(option.name)}
                                </button>
                            );
                        })}
                    </div>
                    <span className="cbd-line-hint">{shapeHint}</span>
                </div>

                <div className="cbd-line">
                    <span className="cbd-line-label">{t('添加')}</span>
                    <div className="cbd-adders">
                        <button type="button" onClick={() => add('string')}>
                            <span className="cbd-add-mark is-string" />{t('输入框')}
                        </button>
                        <button type="button" onClick={() => add('boolean')}>
                            <span className="cbd-add-mark is-boolean" />{t('布尔值')}
                        </button>
                        <button type="button" onClick={() => add('text')}>
                            <span className="cbd-add-mark is-label" />{t('文本')}
                        </button>
                        <button
                            type="button"
                            disabled={shape !== 'stack'}
                            title={shape === 'stack' ?
                                t('使积木成为 C 形，可包含其他积木') :
                                t('只有普通积木能有积木堆')}
                            onClick={() => add('branch')}
                        >
                            <span className="cbd-add-mark is-body" />{t('积木堆')}
                        </button>
                        {hasBody ? (
                            <button
                                type="button"
                                title={t('调用时可将其拖入积木堆')}
                                onClick={() => add('param')}
                            >
                                <span className="cbd-add-mark is-string" />{t('积木堆参数')}
                            </button>
                        ) : null}
                    </div>
                </div>

                {parts.length ? (
                    <div className="cbd-line">
                        <span className="cbd-line-label">{t('内容')}</span>
                        <div className={`cbd-args${settling ? ' is-settling' : ''}`}>
                            {parts.map((part, index, all) => (
                                <button
                                    key={part.key}
                                    type="button"
                                    className={`cbd-arg is-${part.kind === 'label' ? 'label' :
                                        (menus[part.id ?? ''] ? 'menu' : (isColour(part.id) ? 'colour' : part.type))}${
                                        picked === part.key ? ' is-on' : ''}${
                                        dragView?.from === index ? ' is-dragging' : ''}${
                                        dragView && dragView.before === index ? ' is-drop' : ''}${
                                        dragView && dragView.before === all.length &&
                                            index === all.length - 1 ? ' is-drop-after' : ''}`}
                                    style={dragView?.from === index ?
                                        {transform: `translate(${dragView.dx}px, ${dragView.dy}px)`} :
                                        undefined}
                                    onPointerDown={e => startDrag(e, part.key, index)}
                                >
                                    <span className="cbd-arg-mark" />
                                    {part.text || (part.kind === 'label' ? t('空文字') : t('未命名'))}
                                </button>
                            ))}
                        </div>
                        {/* 新加的一项只能接在选中那格后面，要放到最前面得靠拖；不说的话没人知道能拖（#558） */}
                        <span className="cbd-line-hint">{parts.length > 1 ? t('拖动可调整顺序') : ''}</span>
                    </div>
                ) : (
                    // 什么都删光了：积木只剩最窄的一块，看着像坏了（#611）。说清楚现在该做什么
                    <div className="cbd-line">
                        <span className="cbd-line-label">{t('内容')}</span>
                        <span className="cbd-line-hint" style={{gridColumn: '2 / -1'}}>{t('积木还没有内容，请用上面的按钮添加文本或输入框')}</span>
                    </div>
                )}

                {/*
                  * 选中那一格的设置：换类型、菜单选项、挪位置、删除。
                  *
                  * 字不在这儿改 —— 那是在积木上直接改的，这里只放积木上表达不了的事。
                  */}
                <div className={`cbd-drawer${current ? ' is-open' : ''}`}>
                    <div className="cbd-drawer-inner">
                        {current ? (
                            <>
                                <div
                                    className={`cbd-drawer-head${
                                        current.id && (menus[current.id] || isColour(current.id) ||
                                            (current.kind === 'arg' && (current.type === 's' || current.type === 'b'))) ?
                                            ' has-options' : ''}`}
                                >
                                    <span className="cbd-drawer-title">「{current.text || t('未命名')}」</span>
                                    {current.type === 'c' ? (
                                        <span className="cbd-drawer-hint">
                                            {t('在定义中使用「执行 {p}」运行放入此开口的积木', {p: current.text || t('身体')})}
                                        </span>
                                    ) : null}
                                    {current.type === 'p' ? (
                                        <span className="cbd-drawer-hint">
                                            {t('可拖入积木堆中使用，其值由定义中的「执行 {p}」提供', {
                                                p: ownerOf(current.key)?.text || t('身体')
                                            })}
                                        </span>
                                    ) : null}
                                    {current.kind === 'arg' && current.type !== 'c' && current.type !== 'p' ? (
                                        <div className="cbd-kinds">
                                            {ARG_KINDS.map(kind => {
                                                const id = current.id ?? '';
                                                const on = kind.id === 'menu' ? !!menus[id] :
                                                    kind.id === 'colour' ? !menus[id] && isColour(id) :
                                                        (!menus[id] && !isColour(id) && current.type === kind.id);
                                                return (
                                                    <button
                                                        key={kind.id}
                                                        type="button"
                                                        className={on ? 'is-on' : ''}
                                                        onClick={() => setArgType(current.key, kind.id)}
                                                    >{t(kind.name)}</button>
                                                );
                                            })}
                                        </div>
                                    ) : null}
                                    <button
                                        type="button"
                                        className="cbd-arg-del"
                                        onClick={() => removePart(current.key)}
                                    >{t('删除')}</button>
                                </div>
                                {current.id && menus[current.id] ? (
                                    <div className="cbd-options">
                                        {menus[current.id].map((option, i) => (
                                            <div className="cbd-option" key={i}>
                                                <span className="cbd-option-no">{i + 1}</span>
                                                <input
                                                    value={option}
                                                    placeholder={t('选项 {p}', {p: i + 1})}
                                                    spellCheck={false}
                                                    onChange={e => {
                                                        const id = current.id ?? '';
                                                        const options = [...(menus[id] ?? [])];
                                                        options[i] = e.target.value;
                                                        setMenus({...menus, [id]: options});
                                                        setError(null);
                                                    }}
                                                />
                                                <button
                                                    type="button"
                                                    title={t('删除这一项')}
                                                    onClick={() => {
                                                        const id = current.id ?? '';
                                                        setMenus({
                                                            ...menus,
                                                            [id]: (menus[id] ?? []).filter((_, at) => at !== i)
                                                        });
                                                    }}
                                                >×</button>
                                            </div>
                                        ))}
                                        <button
                                            type="button"
                                            className="cbd-option-add"
                                            onClick={() => {
                                                const id = current.id ?? '';
                                                const options = menus[id] ?? [];
                                                setMenus({...menus, [id]: [...options, t('选项{p}', {p: options.length + 1})]});
                                            }}
                                        >{t('+ 添加选项')}</button>
                                    </div>
                                ) : null}
                                {current.id && current.kind === 'arg' && (current.type === 's' || current.type === 'b') &&
                                    !menus[current.id] && !isColour(current.id) ? (
                                    <div className="cbd-options is-note">
                                        <button
                                            type="button"
                                            className={`cbd-switch${isLazy(current.id) ? ' is-on' : ''}`}
                                            aria-pressed={isLazy(current.id)}
                                            onClick={() => {
                                                const id = current.id ?? '';
                                                if (isLazy(id)) {
                                                    dropSpec(id);
                                                } else {
                                                    setSpecs(before => ({...before, [id]: {type: 'lazy'}}));
                                                }
                                            }}
                                        >
                                            <span className="cbd-knob" />{t('每次读取时重新计算')}
                                        </button>
                                        <span className="cbd-lazy-hint">
                                            {isLazy(current.id) ?
                                                t('定义中每次读取此参数，都重新计算调用时放入的积木') :
                                                t('关闭时，参数在调用时计算一次')}
                                        </span>
                                    </div>
                                ) : null}
                                {current.id && !menus[current.id] && isColour(current.id) ? (
                                    <div className="cbd-options is-note">
                                        <span className="cbd-colour-note-mark" aria-hidden="true" />
                                        {t('调用时点击此参数选择颜色，传入的值为 #RRGGBB 格式的颜色码')}
                                    </div>
                                ) : null}
                            </>
                        ) : null}
                    </div>
                </div>

                <div className="cbd-line">
                    <span className="cbd-line-label">{t('颜色')}</span>
                    {/* 平时只露当前这一个色块 + 值；19 个色点和 hex 框挤一行会撑破对话框。 */}
                    <button
                        ref={colourTrigger}
                        type="button"
                        className={`cbd-colour-trigger${colourOpen ? ' is-open' : ''}`}
                        aria-haspopup="dialog"
                        aria-expanded={colourOpen}
                        aria-label={t('积木颜色')}
                        onClick={() => {
                            setColourOpen(open => !open);
                            setPickerAt(null);
                        }}
                    >
                        <span
                            className={`cbd-swatch cbd-colour-dot${colour === '' ? ' is-default' : ''}`}
                            style={{'--sw': colour || defaultShades().primary} as React.CSSProperties}
                        >
                            <span className="cbd-swatch-fill" />
                        </span>
                        <span className="cbd-hex">{colour || t('默认')}</span>
                        <span className="cbd-colour-caret" aria-hidden="true" />
                    </button>
                </div>

                <div className="cbd-line">
                    <span className="cbd-line-label">{t('分类')}</span>
                    <input
                        className="cbd-cat-input"
                        value={category}
                        placeholder={t('不分类')}
                        maxLength={40}
                        spellCheck={false}
                        onChange={e => chooseCategory(e.target.value)}
                    />
                    {categories.length > 0 ? (
                        <div className="cbd-cat-chips">
                            {categories.map(item => (
                                <button
                                    key={item.name}
                                    type="button"
                                    className={`cbd-cat-chip${category.trim() === item.name ? ' is-on' : ''}`}
                                    title={t('{count} 块积木', {count: item.count})}
                                    onClick={() => chooseCategory(
                                        category.trim() === item.name ? '' : item.name
                                    )}
                                >
                                    <span
                                        className="cbd-cat-dot"
                                        style={{'--dot': shadesFor(item.colour).primary} as React.CSSProperties}
                                    />
                                    {item.name}
                                </button>
                            ))}
                        </div>
                    ) : null}
                </div>

                {category.trim() && others > 0 ? (
                    <label className="cbd-spread">
                        <input
                            type="checkbox"
                            checked={spread}
                            onChange={e => setSpread(e.target.checked)}
                        />
                        {t('同时将此颜色应用到「')}{category.trim()}{t('」中的其他')} {others} {t('块积木')}
                    </label>
                ) : null}

                <div className="cbd-line is-top">
                    <span className="cbd-line-label">{t('说明')}</span>
                    <textarea
                        ref={descRef}
                        className="cbd-desc"
                        rows={2}
                        value={description}
                        placeholder={t('鼠标停在积木上时显示')}
                        maxLength={200}
                        spellCheck={false}
                        onChange={e => setDescription(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                                e.preventDefault();
                                submit();
                                return;
                            }
                            if (e.key === 'Enter') {
                                e.stopPropagation();
                            }
                        }}
                    />
                </div>

                {colourOpen && colourTrigger.current ? (
                    <AnchorPop
                        anchor={popRect(colourTrigger.current)}
                        opener={colourTrigger.current}
                        label={t('积木颜色')}
                        className="cbd-colour-pop"
                        width={244}
                        onClose={() => setColourOpen(false)}
                    >
                        <div className="cbd-swatches" role="radiogroup" aria-label={t('积木颜色')}>
                            <button
                                type="button"
                                className={`cbd-swatch is-default${colour === '' ? ' is-on' : ''}`}
                                style={{'--sw': defaultShades().primary} as React.CSSProperties}
                                title={t('默认：跟着主题走')}
                                aria-label={t('默认颜色')}
                                aria-checked={colour === ''}
                                role="radio"
                                onClick={() => chooseColour('')}
                            >
                                <span className="cbd-swatch-fill" />
                            </button>
                            {PRESETS.map(preset => (
                                <button
                                    key={preset.colour}
                                    type="button"
                                    className={`cbd-swatch${colour === preset.colour ? ' is-on' : ''}`}
                                    style={{'--sw': preset.colour} as React.CSSProperties}
                                    title={`${t(preset.name)} ${preset.colour}`}
                                    aria-label={t(preset.name)}
                                    aria-checked={colour === preset.colour}
                                    role="radio"
                                    onClick={() => chooseColour(preset.colour)}
                                >
                                    <span className="cbd-swatch-fill" />
                                </button>
                            ))}
                            {(() => {
                                const custom = colour !== '' && !PRESETS.some(p => p.colour === colour);
                                return (
                                    <button
                                        ref={customChip}
                                        type="button"
                                        className={`cbd-swatch is-custom${custom ? ' is-on' : ''}`}
                                        style={custom ? {'--sw': colour} as React.CSSProperties : undefined}
                                        title={t('自定义颜色…')}
                                        aria-label={t('自定义颜色')}
                                        aria-checked={custom}
                                        role="radio"
                                        onClick={() => setPickerAt(
                                            pickerAt ? null : customChip.current?.getBoundingClientRect() ?? null
                                        )}
                                    >
                                        <span className="cbd-swatch-fill" />
                                    </button>
                                );
                            })()}
                        </div>
                        <input
                            className="cbd-colour-hex"
                            value={hexText ?? colour}
                            placeholder="#RRGGBB"
                            maxLength={7}
                            spellCheck={false}
                            aria-label={t('颜色值')}
                            onChange={e => {
                                const text = e.target.value.trim();
                                setHexText(text);
                                const full = text.startsWith('#') ? text : `#${text}`;
                                if (isHexColour(full)) {
                                    chooseColour(full.toUpperCase());
                                }
                            }}
                            onBlur={() => setHexText(null)}
                        />
                    </AnchorPop>
                ) : null}

                {pickerAt ? (
                    <ColourPicker
                        value={colour || defaultShades().primary}
                        anchor={pickerAt}
                        alpha={false}
                        swatches={PRESETS.map(p => p.colour)}
                        onChange={value => {
                            if (isHexColour(value)) {
                                chooseColour(value.toUpperCase());
                            }
                        }}
                        onClose={() => setPickerAt(null)}
                    />
                ) : null}

                <div className="cbd-line">
                    <span className="cbd-line-label">{t('选项')}</span>
                    <div className="cbd-switches">
                        <button
                            type="button"
                            className={`cbd-switch${warp ? ' is-on' : ''}`}
                            title={t('整段一口气跑完，画面不逐步更新')}
                            onClick={() => setWarp(!warp)}
                        >
                            <span className="cbd-knob" />{t('运行时不刷新屏幕')}
                        </button>
                        <button
                            type="button"
                            className={`cbd-switch${runAsync && canRunAsync ? ' is-on' : ''}`}
                            disabled={!canRunAsync}
                            title={canRunAsync ?
                                t('调用时不等待积木执行完，调用处继续往下运行') :
                                t('只有普通命令积木可以异步运行')}
                            onClick={() => setRunAsync(!runAsync)}
                        >
                            <span className="cbd-knob" />{t('异步运行')}
                        </button>
                        <button
                            type="button"
                            className={`cbd-switch${isGlobal ? ' is-on' : ''}`}
                            disabled={!module}
                            title={module ?
                                t('所有角色均可调用') :
                                t('只有模块里的积木能设为全局')}
                            onClick={() => toggleGlobal()}
                        >
                            <span className="cbd-knob" />{t('全局积木')}
                        </button>
                        {isGlobal && sceneCount > 1 ? (
                            <button
                                type="button"
                                className={`cbd-switch${allScenes ? ' is-on' : ''}`}
                                title={t('此模块将加入所有场景，其全局积木可在每个场景中调用')}
                                onClick={() => setAllScenes(!allScenes)}
                            >
                                <span className="cbd-knob" />{t('所有场景')}
                            </button>
                        ) : null}
                    </div>
                    <span className="cbd-line-hint">
                        {module ? '' : t('全局积木只能在模块中创建')}
                    </span>
                </div>

                <footer className="cbd-foot">
                    <span className={`cbd-error${error ? ' is-shown' : ''}`}>{error}</span>
                    <button type="button" className="is-ghost" onClick={() => dismiss(onCancel)}>{t('取消')}</button>
                    <button type="button" className="is-primary" onClick={submit}>{t('完成')}</button>
                </footer>
            </div>
        </div>
    );
};

export default CustomBlockDialog;
