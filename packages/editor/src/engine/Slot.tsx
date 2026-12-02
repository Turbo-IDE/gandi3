import React, {useEffect, useMemo, useReducer} from 'react';
import * as reg from './registry';
import * as objects from './objects';
import {memoryStore, objectStore, SectionView} from './Section';
import type {Any, ContributionDef, GandiObject, SectionDef, SlotName} from './types';

/**
 * 界面上一个能插东西的位置。
 *
 * 宿主把自己的一块界面拆成几个带名字的部件交给它（`parts`），扩展用 contribute
 * 说「在 direction 后面加一格」「把 direction 换成我的」「整块包一层」。插的是
 * 那一格，不是整块重画 —— 别的部件还是宿主的。
 *
 * 开发模式按住 Alt，每个槽位浮出自己的名字（见 engine.css 的 .eng-slot[data-peek]）。
 */

interface Part {
    id: string;
    node: React.ReactNode;
}

/**
 * 这个角色现在的物体：装配编辑器点选了谁就是谁，否则按当前造型算。
 * 点选（select）、换角色 / 造型名单（targets）、换作品（reset）时重取；数据变了不管，
 * 那是各行自己的 store 的事。
 */
const useCurrentObject = (spriteId: string | undefined): GandiObject | null => {
    const [tick, bump] = useReducer((n: number) => n + 1, 0);
    useEffect(() => {
        if (!spriteId) {
            return undefined;
        }
        return objects.onChange({spriteId, kinds: ['select', 'targets', 'reset']}, () => bump());
    }, [spriteId]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return useMemo(() => (spriteId ? (objects.currentObject(spriteId) ?? objects.listObjects(spriteId)[0] ?? null) : null), [spriteId, tick]);
};

const Piece: React.FC<{c: ContributionDef & {pluginId: string}; subject: Any}> = ({c, subject}) => {
    const spriteId: string | undefined = subject?.spriteId;
    const obj = useCurrentObject(spriteId);
    // 有 rows 的贡献：数据挂在当前物体上，命名空间就是扩展 id
    const def = useMemo<SectionDef>(() => ({id: c.pluginId, title: '', defaults: {}, rows: c.rows ?? []}), [c.pluginId, c.rows]);
    const fallback = useMemo(() => memoryStore({}), []);
    if (c.rows) {
        const store = obj ? objectStore(obj, def) : fallback;
        return (
            <span className="eng-piece" data-object={obj?.id ?? ''} style={{display: 'contents'}}>
                <SectionView def={def} store={store} object={obj} costume={objects.currentCostume(spriteId)} />
            </span>
        );
    }
    if (c.component) {
        const C = c.component;
        return <C subject={subject} object={obj} />;
    }
    if (c.render) {
        return <Mounted render={c.render} subject={subject} />;
    }
    return null;
};

const Mounted: React.FC<{render: NonNullable<ContributionDef['render']>; subject: Any}> = ({render, subject}) => {
    const host = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
        const el = host.current;
        if (!el) {
            return undefined;
        }
        const off = render(el, {subject});
        return () => {
            off?.();
            el.replaceChildren();
        };
    }, [render, subject]);
    return <span className="eng-mount" ref={host} />;
};

/**
 * subject 多半是调用方每次渲染现造的 `{spriteId, objectId}`：按内容稳住引用，
 * 不然 Mounted 每次渲染都拆了重挂。
 */
const useStableSubject = (subject: Any): Any => {
    const key = subject && typeof subject === 'object' ? JSON.stringify(subject) : subject;
    // eslint-disable-next-line react-hooks/exhaustive-deps
    return useMemo(() => subject, [key]);
};

export const Slot: React.FC<{
    name: SlotName;
    /** 传给贡献者的上下文（角色 id 之类）。 */
    subject?: Any;
    /** 宿主自己的部件，按名字。没有部件的槽位只接 append / prepend / wrap。 */
    parts?: Part[];
    /** 没有 parts 时的宿主内容。 */
    children?: React.ReactNode;
}> = ({name, subject: rawSubject, parts, children}) => {
    reg.useEngine();
    usePeek();
    const subject = useStableSubject(rawSubject);
    const all = reg.contributionsFor(name).filter(c => !c.when || c.when(subject));

    const pick = (where: ContributionDef['where'], target?: string): typeof all =>
        all.filter(c => c.where === where && (target === undefined || c.target === target));

    const rendered: React.ReactNode[] = [];
    pick('prepend').forEach((c, i) => rendered.push(<Piece key={`pre-${i}`} c={c} subject={subject} />));

    if (parts) {
        for (const p of parts) {
            pick('before', p.id).forEach((c, i) => rendered.push(<Piece key={`b-${p.id}-${i}`} c={c} subject={subject} />));
            const rep = pick('replace', p.id)[0];
            rendered.push(rep ?
                <Piece key={`r-${p.id}`} c={rep} subject={subject} /> :
                <React.Fragment key={`p-${p.id}`}>{p.node}</React.Fragment>);
            pick('after', p.id).forEach((c, i) => rendered.push(<Piece key={`a-${p.id}-${i}`} c={c} subject={subject} />));
        }
    } else {
        rendered.push(<React.Fragment key="host">{children}</React.Fragment>);
    }

    pick('append').forEach((c, i) => rendered.push(<Piece key={`app-${i}`} c={c} subject={subject} />));

    let out: React.ReactNode = <>{rendered}</>;
    for (const w of pick('wrap')) {
        const C = w.component;
        if (C) {
            out = <C subject={subject}>{out}</C>;
        }
    }
    return <span className="eng-slot" data-slot={name} style={{display: 'contents'}}>{out}</span>;
};

/*
 * 开发模式：按住 Alt 显示槽位名。
 *
 * 监听跟着第一个槽位挂、最后一个槽位卸，不在模块加载时钉死在 window 上 ——
 * 没有槽位的页面（打包的作品）不该背着三个全局监听。
 */
let peekers = 0;
let unpeek: (() => void) | null = null;

const installPeek = (): void => {
    let peeking = false;
    const on = (): void => {
        peeking = true;
        document.body.classList.add('eng-peek');
    };
    const off = (): void => {
        peeking = false;
        document.body.classList.remove('eng-peek');
    };
    /*
     * 组合键是 Alt + Shift，不是单独的 Alt。
     *
     * 装配编辑器把 Alt 用成了编辑键（按住拖 = 复制一份、按住不吸附），单按 Alt 的话
     * 作者每复制一次挂件，满屏槽位名就闪一下 —— 开发用的东西不该在正常编辑时冒出来。
     */
    const onKeyDown = (e: KeyboardEvent): void => {
        // 槽位名透视仅供扩展/引擎开发期使用；生产环境以及在造型/声音/装配/地图编辑器内按 Alt+Shift 拖动复制时不触发（#714）。
        if (!import.meta.env.DEV) {
            return;
        }
        if (e.altKey && e.shiftKey && !peeking) {
            const active = document.activeElement as HTMLElement | null;
            if (active?.closest?.('.p2-root, .rig-root, .s2-root, .tm-root')) {
                return;
            }
            on();
        }
    };
    const onKeyUp = (e: KeyboardEvent): void => {
        if (peeking && (e.key === 'Alt' || e.key === 'Shift' || !e.altKey || !e.shiftKey)) {
            off();
        }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    // 切到别的窗口去截图之类的，keyup 收不到：失焦就收掉
    window.addEventListener('blur', off);
    unpeek = () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
        window.removeEventListener('blur', off);
        off();
        unpeek = null;
    };
};

const usePeek = (): void => {
    useEffect(() => {
        if (peekers++ === 0) {
            installPeek();
        }
        return () => {
            if (--peekers === 0) {
                unpeek?.();
            }
        };
    }, []);
};
