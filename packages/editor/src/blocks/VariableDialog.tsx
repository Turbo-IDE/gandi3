import React, {useEffect, useMemo, useRef, useState} from 'react';
import {engine, targetById} from '@/vm/engine';
import {paletteTarget} from './toolbox';
import {categoryOfName, shortNameOf, type VariableScope} from './variables';
import {
    markSceneScoped, scopeImpactOf, switchVariableScope, variableScopeOf
} from './variables';
import {clear, onRequest, type AnyRequest, type Request, type ScopeRequest} from './variablePrompt';
import './variable-dialog.css';
import {t} from '@/i18n';

/**
 * Naming a variable.
 *
 * Blockly hands over the question and a callback; see variablePrompt for how it
 * gets here.  What it does not hand over -- and what the browser's own prompt
 * could never have asked -- is who the variable is for.  Scratch has two kinds
 * and the difference is not cosmetic: one lives on the stage and every sprite
 * can read it, the other lives on the sprite and is copied along with it.
 *
 * 多场景把这个问题变成了三档：舞台上的变量还要再分「只在这个场景里有」和「所有
 * 场景共用」。新建默认是前者 —— 一关的分数、血量本来就该跟着关卡走，共用是那个要
 * 特意选的。「仅本场景」和「仅本角色」是对称的：换个场景就看不见它了，就像换个角色
 * 看不见别人的私有变量。Blockly 只认全局和私有，所以「仅本场景」照全局建，建完再让
 * VM 标一次（见 variables.ts 的 markSceneScoped）。
 *
 * The name is typed into the block it is naming, for the same reason the
 * make-a-block form is a block: the thing being made is about to appear in the
 * palette looking exactly like that, and a plain text box says nothing about
 * what it is for.  A list is drawn in the list colour, because that is the
 * block that will appear.
 *
 * The name is checked here rather than left to Blockly's validator, which
 * answers a clash with `Blockly.alert` -- another browser dialog, after this
 * one has already closed.
 */

type Scope = VariableScope;

const CLOSE_MS = 140;

/** 「变量」「列表」还是「消息」—— 每一句话里都得叫对名字。 */
const wordFor = (varType: string): string => {
    if (varType === 'list') {
        return t('列表');
    }
    if (varType === 'broadcast_msg') {
        return t('消息');
    }
    return t('变量');
};

/**
 * 对话框穿哪一身 —— 里面那块积木就是将要出现的那块，颜色得是它自己的。
 *
 * 从前只分「是不是列表」，于是广播走进来时套的是变量那身橙色，标题写着「变量名称」；
 * 广播既不是变量也不是列表，它是事件那一类的黄色。
 */
const kindOf = (varType: string): string => {
    if (varType === 'list') {
        return 'is-list';
    }
    if (varType === 'broadcast_msg') {
        return 'is-broadcast';
    }
    return 'is-var';
};

/** An input as wide as what it holds, so the block is the size of its name. */
const FitInput: React.FC<{
    value: string;
    placeholder: string;
    inputRef: React.RefObject<HTMLInputElement>;
    onChange: (value: string) => void;
    onEnter: () => void;
}> = ({value, placeholder, inputRef, onChange, onEnter}) => (
    <span className="vd-fit">
        <span className="vd-fit-ghost">{value || placeholder}</span>
        <input
            ref={inputRef}
            value={value}
            placeholder={placeholder}
            spellCheck={false}
            onChange={e => onChange(e.target.value)}
            onKeyDown={e => {
                if (e.key === 'Enter') {
                    onEnter();
                }
            }}
        />
    </span>
);

/**
 * 谁看得见、值有几份 —— 画出来，而不是再写一句话解释。
 *
 *   ▭ 屏 = 一个场景    ▢ 卡片 = 一个角色    ▬ 底下那条 = 变量在这里
 *
 *   仅本场景 —— 一排屏里只有头一块底下有条（别的淡一档）：只有这个场景里有它；
 *   全局     —— 一个地球：所有场景共用；
 *   仅本角色 —— 没有屏，一排角色卡片里只有头一个底下有条：只有它能用。
 *
 * 「仅本场景」和「仅本角色」于是是同一张图换了容器 —— 语义本来就对称（换个场景 /
 * 换个角色都看不见它），图也该看出这层对称。
 *
 * 「场景」和「角色」两张共用一套记号，所以差别是「同一样东西摆在哪儿」。全局本来也是
 * 这套（两块屏共一条），但「两条」和「一条」在 24px 上只差中间一道缝，一眼分不出来 ——
 * 三个选项摆在一起时，认得出来比讲得通更要紧，所以它换成了轮廓完全不同的地球。
 *
 * 容器描边、值条实心，两者才分得开。三档一律用变量的橙色（`currentColor` 从 CSS 来）：
 * 这个对话框里的积木、选中框、勾都是橙的，图标变灰会把整排的暖色打断；没选中的淡一档
 * 就够了，选中态本来就有边框和勾在说话。
 */
const ScopeMark: React.FC<{scope: Scope}> = ({scope}) => (
    <span className={`vd-mark is-${scope}`} aria-hidden="true">
        <svg viewBox="0 0 24 24" width="24" height="24" fill="none">
            {/*
              * 三张图一个语法：**容器在上、值条在下，条铺多宽就说明这份值归谁**。
              * 要比的只是那条的宽度，不用把三张图分别读懂。
              *
              * 值不塞进容器里：这个尺寸下点会被框框住、读成电源键，胶囊又会跟框线糊成
              * 一团。摆到下面既躲开了框线，条的宽度也才有地方铺。
              */}
            {/* 一排屏，只有头一块底下有条：这个变量只在这个场景里有。 */}
            {scope === 'scene' ? (
                <g stroke="currentColor" strokeWidth="1.6">
                    <rect x="0.8" y="4.8" width="10" height="8.4" rx="2.4" />
                    <rect x="13.2" y="4.8" width="10" height="8.4" rx="2.4" opacity="0.4" />
                    <rect x="1.9" y="16" width="7.8" height="3" rx="1.5"
                        fill="currentColor" stroke="none" />
                </g>
            ) : null}
            {/*
              * 全局不画屏 —— 「两块屏两条」和「两块屏一条」在 24px 上差别只有中间那道
              * 一像素的缝，一眼分不出来。换成地球：轮廓和另外两张完全不一样，而且
              * 「全局 = 地球」本来就是通用的读法。
              */}
            {scope === 'global' ? (
                <g stroke="currentColor" strokeWidth="1.6">
                    <circle cx="12" cy="12" r="7.9" />
                    <path d="M4.1 12h15.8" />
                    <ellipse cx="12" cy="12" rx="3.7" ry="7.9" />
                </g>
            ) : null}
            {/* 没有屏了：一排角色卡片，只有头一个底下有条。 */}
            {scope === 'local' ? (
                <g stroke="currentColor" strokeWidth="1.6">
                    <rect x="0.8" y="4.8" width="8.4" height="8.4" rx="2.4" />
                    <g opacity="0.4">
                        <rect x="11.6" y="6.4" width="5" height="5.4" rx="1.7" />
                        <rect x="18.2" y="6.4" width="5" height="5.4" rx="1.7" />
                    </g>
                    <rect x="1.9" y="16" width="6.2" height="3" rx="1.5"
                        fill="currentColor" stroke="none" />
                </g>
            ) : null}
        </svg>
    </span>
);

const Prompt: React.FC<{request: Request; onDone: () => void}> = ({request, onDone}) => {
    const noun = wordFor(request.varType);
    const kind = kindOf(request.varType);
    const target = paletteTarget();
    const isStage = !!target?.isStage;
    const targetName = target?.getName?.() ?? '';

    // 改名时原名拆成两段：分类进分类框，名字进积木里那一格
    const [name, setName] = useState(
        request.showCategory ? shortNameOf(request.defaultValue) : request.defaultValue
    );
    const [category, setCategory] = useState(
        request.showCategory ? categoryOfName(request.defaultValue) : ''
    );
    // 默认「仅本场景」：多场景作品里，一个变量多半是给一关用的。舞台上也是这一
    // 档，只有「仅本角色」在舞台上讲不通。
    const [scope, setScope] = useState<Scope>('scene');
    const [error, setError] = useState<string | null>(null);
    const [closing, setClosing] = useState(false);
    const input = useRef<HTMLInputElement>(null);

    useEffect(() => {
        input.current?.focus();
        input.current?.select();
    }, []);

    /** The names this one would collide with, as Blockly's validator sees it. */
    const taken = useMemo(() => {
        const {runtime} = engine.vm;
        const names = new Set<string>();
        const scoped: string[] =
            target?.getAllVariableNamesInScopeByType?.(request.varType, true) ?? [];
        scoped.forEach(one => names.add(one));
        // 「仅本场景」和「全局」都建在舞台上，会撞的名字是同一批。
        if (scope !== 'local') {
            const everywhere: string[] =
                runtime.getAllVarNamesOfType?.(request.varType) ?? [];
            everywhere.forEach(one => names.add(one));
        }
        // Renaming to what it is already called is not a clash.
        names.delete(request.defaultValue);
        return names;
    }, [scope, target, request.varType, request.defaultValue]);

    /** 作品里已经有的分类，点一下就填上。分类是名字最后一个 // 之前那段。 */
    const categories = useMemo(() => {
        if (!request.showCategory) {
            return [];
        }
        const names: string[] = [
            ...(engine.vm.runtime.getAllVarNamesOfType?.(request.varType) ?? []),
            ...(target?.getAllVariableNamesInScopeByType?.(request.varType, true) ?? [])
        ];
        const found = new Set<string>();
        for (const one of names) {
            const cat = categoryOfName(one);
            if (cat) {
                found.add(cat);
            }
        }
        return [...found].sort((a, b) => a.localeCompare(b)).slice(0, 8);
    }, [request.showCategory, request.varType, target]);

    const dismiss = (then: () => void): void => {
        setClosing(true);
        window.setTimeout(then, CLOSE_MS);
    };

    const cancel = (): void => dismiss(() => {
        request.callback(null);
        onDone();
    });

    const submit = (): void => {
        const bare = name.trim();
        if (!bare) {
            setError(t('为此{noun}命名', {noun}));
            return;
        }
        const folder = request.showCategory ? category.trim().replace(/^\/+|\/+$/g, '') : '';
        const wanted = folder ? `${folder}//${bare}` : bare;
        if (taken.has(wanted)) {
            setError(t('已存在名为「{wanted}」的{noun}', {wanted, noun}));
            return;
        }
        // 舞台上「仅本角色」那一项是禁用的；这里只是不让状态里的旧值漏过去。
        const chosen: Scope = isStage && scope === 'local' ? 'global' : scope;
        dismiss(() => {
            const {runtime} = engine.vm;
            // 先登记：下面这一步 Blockly 就会刷新积木栏，那一遍就该画在「本场景」底下
            if (request.showScope && chosen === 'scene') {
                markSceneScoped(wanted, request.varType);
            }
            request.callback(
                wanted,
                // Only consulted for a variable everyone shares; Blockly uses it
                // to catch a name another sprite has already taken.
                runtime.getAllVarNamesOfType?.(request.varType) ?? [],
                // Blockly 只有全局和私有两种，「仅本场景」在它眼里就是全局。
                {scope: chosen === 'local' ? 'local' : 'global', isCloud: false}
            );
            onDone();
        });
    };

    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') {
                cancel();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /*
     * 从大到小排：全局 → 本场景 → 本角色，看下来是一条「能被谁看见」的收窄的线。
     * 默认选中的仍是「仅本场景」（第二项）—— 排在哪儿和默认选谁是两回事，
     * 选中态有边框和勾在说话。
     */
    const choices: Array<{id: Scope; name: string; hint: string; off?: boolean}> = [
        {id: 'global', name: t('全局{noun}', {noun}), hint: t('所有场景共用')},
        {id: 'scene', name: t('仅本场景'), hint: t('仅存在于此场景')},
        {
            id: 'local',
            name: t('仅本角色'),
            hint: isStage ? t('舞台上的只能是全局的') : t('仅「{targetName}」可用', {targetName}),
            off: isStage
        }
    ];

    return (
        <div
            className={`vd-backdrop${closing ? ' is-closing' : ''}`}
            onMouseDown={cancel}
        >
            <div className={`vd ${kind}`} onMouseDown={e => e.stopPropagation()}>
                <header className="vd-head">
                    <h2>{request.title}</h2>
                    <button type="button" className="vd-x" title={t('关闭')} onClick={cancel}>×</button>
                </header>

                {/* The block that is about to exist, with its name typed into it. */}
                <div className="vd-stage">
                    <span className={`vd-block${error ? ' is-wrong' : ''}`}>
                        <FitInput
                            value={name}
                            placeholder={t('{noun}名称', {noun})}
                            inputRef={input}
                            onChange={next => {
                                setName(next);
                                setError(null);
                            }}
                            onEnter={submit}
                        />
                    </span>
                </div>

                {request.showScope ? (
                    <div className="vd-scopes">
                        {choices.map(choice => (
                            <button
                                key={choice.id}
                                type="button"
                                disabled={choice.off}
                                className={`vd-scope${
                                    !choice.off && scope === choice.id ? ' is-on' : ''
                                }${choice.off ? ' is-off' : ''}`}
                                onClick={() => setScope(choice.id)}
                            >
                                <ScopeMark scope={choice.id} />
                                <span className="vd-scope-words">
                                    <span className="vd-scope-name">{choice.name}</span>
                                    <span className="vd-scope-hint">{choice.hint}</span>
                                </span>
                                <span className="vd-tick" />
                            </button>
                        ))}
                    </div>
                ) : null}

                {request.showCategory ? (
                    <div className="vd-category">
                        <label htmlFor="vd-category-input">{t('分类')}</label>
                        <input
                            id="vd-category-input"
                            value={category}
                            placeholder={t('不分类')}
                            onChange={e => {
                                setCategory(e.target.value);
                                setError(null);
                            }}
                            onKeyDown={e => {
                                if (e.key === 'Enter') {
                                    submit();
                                }
                            }}
                        />
                        {categories.map(one => (
                            <button
                                key={one}
                                type="button"
                                className={`vd-category-chip${category.trim() === one ? ' is-on' : ''}`}
                                onClick={() => setCategory(category.trim() === one ? '' : one)}
                            >{one}</button>
                        ))}
                    </div>
                ) : null}

                <footer className="vd-foot">
                    <span className={`vd-error${error ? ' is-shown' : ' is-hint'}`}>
                        {error ?? ''}
                    </span>
                    <button type="button" className="is-ghost" onClick={cancel}>{t('取消')}</button>
                    <button type="button" className="is-primary" onClick={submit}>{t('确定')}</button>
                </footer>
            </div>
        </div>
    );
};

/**
 * 改一个已经有的变量 / 列表归谁。
 *
 * 和新建那一张是同一副样子 —— 同一排三档、同一套图标、同一块积木 —— 因为问的是同一件事。
 * 差别在下面那句话：新建时三档只是「将来谁看得见」，改的时候每一档都有代价，而代价是
 * **换过去之后才问得到**（值去哪了、谁的积木失效了），所以选中哪一档就先把那一句摆出来。
 *
 * 「仅本角色」是真的搬家：变量挪到当前这个角色身上，别的角色引用它的积木就变成「未定义」。
 * 名字撞了（舞台上、或者那个角色身上已经有同名的）这一步做不了，那句话也写在同一行，
 * 「确定」跟着灰掉。
 */
const ScopePrompt: React.FC<{request: ScopeRequest; onDone: () => void}> = ({request, onDone}) => {
    const noun = wordFor(request.varType);
    const kind = kindOf(request.varType);
    const current = variableScopeOf(request.varId) ?? 'global';
    // 「仅本角色」归给谁：右键那块积木所在的工作区那个角色，问不到就是积木栏在描述的那个
    const target = targetById(request.targetId) ?? paletteTarget();
    const targetIsStage = !!target?.isStage;
    const targetName = target?.getName?.() ?? '';

    const [scope, setScope] = useState<Scope>(current);
    const [closing, setClosing] = useState(false);
    // 名字和分类拆成两段，和新建 / 改名那一张一样；没有改名的口子（拿不到工作区）时名字只读。
    const canRename = typeof request.rename === 'function';
    const [name, setName] = useState(shortNameOf(request.name));
    const [category, setCategory] = useState(categoryOfName(request.name));
    const [error, setError] = useState<string | null>(null);
    const input = useRef<HTMLInputElement>(null);
    const folder = category.trim().replace(/^\/+|\/+$/g, '');
    const wanted = folder ? `${folder}//${name.trim()}` : name.trim();
    const renamed = canRename && wanted !== request.name;

    useEffect(() => {
        if (canRename) {
            input.current?.focus();
            input.current?.select();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /** 换到这一档之后会撞名的那一批（和新建时同一套算法）。 */
    const taken = useMemo(() => {
        const names = new Set<string>();
        const scoped: string[] = target?.getAllVariableNamesInScopeByType?.(request.varType, true) ?? [];
        scoped.forEach(one => names.add(one));
        if (scope !== 'local') {
            const everywhere: string[] = engine.vm.runtime.getAllVarNamesOfType?.(request.varType) ?? [];
            everywhere.forEach(one => names.add(one));
        }
        names.delete(request.name);
        return names;
    }, [scope, target, request.varType, request.name]);

    const categories = useMemo(() => {
        const found = new Set<string>();
        const all: string[] = [
            ...(engine.vm.runtime.getAllVarNamesOfType?.(request.varType) ?? []),
            ...(target?.getAllVariableNamesInScopeByType?.(request.varType, true) ?? [])
        ];
        for (const one of all) {
            const cat = categoryOfName(one);
            if (cat) {
                found.add(cat);
            }
        }
        return [...found].sort((a, b) => a.localeCompare(b)).slice(0, 8);
    }, [request.varType, target]);

    const impact = useMemo(
        () => (scope === current ? null : scopeImpactOf(request.varId, scope, target?.id ?? null)),
        [scope, current, request.varId, target]
    );

    const dismiss = (then: () => void): void => {
        setClosing(true);
        window.setTimeout(then, CLOSE_MS);
    };

    const cancel = (): void => dismiss(onDone);

    const blocked = scope === current ? null : (impact?.blocked ?? null);

    const unchanged = scope === current && !renamed;

    const submit = (): void => {
        if (unchanged || blocked) {
            return;
        }
        if (renamed) {
            if (!name.trim()) {
                setError(t('为此{noun}命名', {noun}));
                return;
            }
            if (taken.has(wanted)) {
                setError(t('已存在名为「{wanted}」的{noun}', {wanted, noun}));
                return;
            }
        }
        dismiss(() => {
            if (renamed) {
                request.rename?.(wanted);
            }
            if (scope !== current) {
                switchVariableScope(request.varId, scope, request.varType, target?.id ?? null);
            }
            onDone();
        });
    };

    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => {
            if (event.key === 'Escape') {
                cancel();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /** 选中这一档意味着什么。做不了的原因排在最前 —— 它是唯一会拦住「确定」的一句。 */
    const consequence = (): {text: string; bad: boolean} => {
        if (blocked) {
            return {text: blocked, bad: true};
        }
        if (scope === current) {
            return {text: '', bad: false};
        }
        if (scope === 'local') {
            const broke = impact?.sprites ?? [];
            return {
                text: broke.length ?
                    t('移至「{targetName}」；{p} 中使用它的积木将变为「未定义」', {targetName, p: broke.join('、')}) :
                    t('移至「{targetName}」，其他角色将无法看到它', {targetName}),
                bad: broke.length > 0
            };
        }
        if (scope === 'scene') {
            const scenes = impact?.scenes ?? [];
            return {
                text: scenes.length ?
                    t('其他 {length} 个场景将不再包含它，其中使用它的积木将失效', {length: scenes.length}) :
                    t('仅存在于此场景'),
                bad: scenes.length > 0
            };
        }
        const lost = impact?.losesValues ?? [];
        return {
            text: lost.length ?
                t('所有场景共用一份；其他 {length} 个场景各自的值将丢失', {length: lost.length}) :
                t('所有场景和角色共用同一份'),
            bad: lost.length > 0
        };
    };

    const said = consequence();
    const choices: Array<{id: Scope; name: string; hint: string; off?: boolean}> = [
        {id: 'global', name: t('全局{noun}', {noun}), hint: t('所有场景共用')},
        {id: 'scene', name: t('仅本场景'), hint: t('仅存在于此场景')},
        {
            id: 'local',
            name: t('仅本角色'),
            hint: targetIsStage ? t('舞台上的只能是全局的') : t('仅「{targetName}」可用', {targetName}),
            off: targetIsStage
        }
    ];

    return (
        <div className={`vd-backdrop${closing ? ' is-closing' : ''}`} onMouseDown={cancel}>
            <div className={`vd ${kind}`} onMouseDown={e => e.stopPropagation()}>
                <header className="vd-head">
                    <h2>{t('修改{noun}', {noun})}</h2>
                    <button type="button" className="vd-x" title={t('关闭')} onClick={cancel}>×</button>
                </header>

                {/* 改的是哪一块，摆出来；点进去就能改名。 */}
                <div className="vd-stage">
                    {canRename ? (
                        <span className={`vd-block${error ? ' is-wrong' : ''}`}>
                            <FitInput
                                value={name}
                                placeholder={t('{noun}名称', {noun})}
                                inputRef={input}
                                onChange={next => {
                                    setName(next);
                                    setError(null);
                                }}
                                onEnter={submit}
                            />
                        </span>
                    ) : (
                        <span className="vd-block"><span className="vd-static">{request.name}</span></span>
                    )}
                </div>

                <div className="vd-scopes">
                    {choices.map(choice => (
                        <button
                            key={choice.id}
                            type="button"
                            disabled={choice.off}
                            className={`vd-scope${
                                !choice.off && scope === choice.id ? ' is-on' : ''
                            }${choice.off ? ' is-off' : ''}`}
                            onClick={() => setScope(choice.id)}
                        >
                            <ScopeMark scope={choice.id} />
                            <span className="vd-scope-words">
                                <span className="vd-scope-name">
                                    {choice.name}
                                    {choice.id === current ? <em className="vd-now">{t('现在')}</em> : null}
                                </span>
                                <span className="vd-scope-hint">{choice.hint}</span>
                            </span>
                            <span className="vd-tick" />
                        </button>
                    ))}
                </div>

                {canRename ? (
                    <div className="vd-category">
                        <label htmlFor="vd-category-input">{t('分类')}</label>
                        <input
                            id="vd-category-input"
                            value={category}
                            placeholder={t('不分类')}
                            onChange={e => {
                                setCategory(e.target.value);
                                setError(null);
                            }}
                            onKeyDown={e => {
                                if (e.key === 'Enter') {
                                    submit();
                                }
                            }}
                        />
                        {categories.map(one => (
                            <button
                                key={one}
                                type="button"
                                className={`vd-category-chip${category.trim() === one ? ' is-on' : ''}`}
                                onClick={() => setCategory(category.trim() === one ? '' : one)}
                            >{one}</button>
                        ))}
                    </div>
                ) : null}

                <footer className="vd-foot">
                    {error ? (
                        <span className="vd-error is-shown">{error}</span>
                    ) : (
                        <span className={`vd-said${said.bad ? ' is-bad' : ''}`}>{said.text}</span>
                    )}
                    <button type="button" className="is-ghost" onClick={cancel}>{t('取消')}</button>
                    <button
                        type="button"
                        className="is-primary"
                        disabled={unchanged || !!blocked}
                        onClick={submit}
                    >{t('确定')}</button>
                </footer>
            </div>
        </div>
    );
};

/**
 * Mounted for the life of the editor, because the asking can come from the
 * palette's buttons or from a dropdown on a block in any workspace.
 */
const VariableDialog: React.FC = () => {
    const [request, setRequest] = useState<AnyRequest | null>(null);
    useEffect(() => onRequest(setRequest), []);
    if (!request) {
        return null;
    }
    if (request.kind === 'scope') {
        return <ScopePrompt key={`scope/${request.varId}`} request={request} onDone={clear} />;
    }
    // Keyed on the request, so each asking starts with an empty box rather than
    // with whatever the last one was left holding.
    return (
        <Prompt
            key={`${request.title}/${request.defaultValue}/${request.varType}`}
            request={request as Request}
            onDone={clear}
        />
    );
};

export default VariableDialog;
