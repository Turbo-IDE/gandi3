import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {Part, decode, encode, newPartId} from './content';
import {mdToNodes, nodeToMd} from './markdown';
import {mountSnippet, type SnippetElement} from './snippetDom';
import {applyBlock, formatOnType, tidy, toggleFormat} from './richText';
import {t} from '@/i18n';

/**
 * 注释的内容:一片连着的可编辑区,积木夹在文字里。
 *
 * 不是「一块文字 + 一块积木」那种各自带输入框的分段 —— 整块是一个 contentEditable:
 * 光标在哪就在哪打字、回车换行、退格删除,跟写文档一样;积木是文字流里的一个元素
 * (contenteditable=false),可以拖出去用,也能像字符一样被删掉。
 *
 * 富文本走即时格式化:打 `**粗**` 收尾时就地变粗,不用切「预览/源码」;另外注释顶上
 * 有一条工具条,不想记语法的人点着用。
 *
 * 工具条是注释内容的一部分,不是浮在上面的一层 —— 它就画在 foreignObject 里,配色跟
 * 着注释的便签黄和顶栏走。这不只是好看:foreignObject 有固定宽高,越出去的东西会被裁
 * 掉、收不到指针事件(之前把小条 portal 到 body 上就是为了绕开这点,结果 UI 两套、还
 * 得每帧去追注释的位置)。长在里面就跟着气泡一起拖、一起缩放,什么都不用算。
 */

interface Props {
    text: string;
    onChange: (text: string) => void;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ownerWorkspace: any;
}

/**
 * 把块序列摆进编辑区。
 *
 * 文字块是 Markdown,交给 mdToNodes 一个节点一个节点建出来 —— 这里没有 innerHTML,
 * 所以别人作品里的注释内容不可能变成会跑的标签。
 */
const disposeSnippets = (host: HTMLElement): void => {
    host.querySelectorAll('[data-snippet]').forEach(node => (node as SnippetElement).disposeSnippet?.());
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const layout = (host: HTMLElement, parts: Part[], onChanged: () => void, ownerWorkspace: any): void => {
    disposeSnippets(host);
    host.textContent = '';
    for (const p of parts) {
        if (p.kind === 'text') {
            for (const node of mdToNodes(p.md)) {
                host.appendChild(node);
            }
        } else {
            host.appendChild(mountSnippet(p, onChanged, ownerWorkspace));
        }
    }
    if (!host.firstChild) {
        const div = document.createElement('div');
        div.appendChild(document.createElement('br'));
        host.appendChild(div);
    }
};

/** 把编辑区读回块序列。文字段转成 Markdown,存的就是这个。 */
const harvest = (host: HTMLElement): Part[] => {
    const out: Part[] = [];
    let buffer: string[] = [];
    const flush = (): void => {
        const md = buffer.join('\n');
        if (md.trim()) {
            out.push({kind: 'text', id: newPartId('t'), md});
        }
        buffer = [];
    };
    for (const node of Array.from(host.childNodes)) {
        if (node.nodeType === Node.ELEMENT_NODE) {
            const el = node as HTMLElement;
            if (el.matches('[data-snippet]')) {
                flush();
                out.push({
                    kind: 'blocks',
                    id: el.getAttribute('data-id') || newPartId('b'),
                    dsl: el.getAttribute('data-dsl') || '',
                    label: el.getAttribute('data-label') || undefined,
                    fenceSource: el.getAttribute('data-fence-source') ?
                        JSON.parse(el.getAttribute('data-fence-source')!) : undefined
                });
                continue;
            }
            buffer.push(nodeToMd(el));
        } else if (node.nodeType === Node.TEXT_NODE) {
            // contentEditable 偶尔在顶层留一个裸文本节点。
            buffer.push(node.textContent ?? '');
        }
    }
    flush();
    return out.length ? out : [{kind: 'text', id: newPartId('t'), md: ''}];
};

/** 光标现在落在什么样的一行上:h1 / h2 / list / quote,普通文字是空串。 */
const blockKindAt = (host: HTMLElement): string => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !host.contains(sel.anchorNode)) {
        return '';
    }
    let node: Node | null = sel.anchorNode;
    while (node && node.parentNode !== host) {
        node = node.parentNode;
    }
    const tag = (node as HTMLElement | null)?.tagName?.toLowerCase() ?? '';
    if (tag === 'h1' || tag === 'h2') {
        return tag;
    }
    if (tag === 'blockquote') {
        return 'quote';
    }
    if (tag === 'ul' || tag === 'ol') {
        return 'list';
    }
    return '';
};

export const CommentBody: React.FC<Props> = ({text, onChange, ownerWorkspace}) => {
    const host = useRef<HTMLDivElement>(null);
    /** 自己刚写回去的那份,用来判断外面的变化是不是自己造成的。 */
    const mine = useRef<string | null>(null);
    // Opening/closing an editor is not an edit: retain untouched Markdown/fence spelling and CRLF.
    const savedDom = useRef<Node | null>(null);
    /** 在编辑这条注释吗 —— 工具条只在编辑时展开。 */
    const [editing, setEditing] = useState(false);
    const toolsRef = useRef<HTMLDivElement>(null);
    /** 光标所在这一行现在是什么(H1/列表…),用来把对应按钮点亮。 */
    const [here, setHere] = useState('');

    const save = (): void => {
        const el = host.current;
        if (!el) {
            return;
        }
        if (savedDom.current?.isEqualNode(el)) return;
        tidy(el);
        const next = encode(harvest(el));
        savedDom.current = el.cloneNode(true);
        mine.current = next;
        onChange(next);
    };

    // 外面的内容变了才重新摆(自己保存引起的那次跳过,不然打字时光标会被重置)。
    useLayoutEffect(() => {
        const el = host.current;
        if (!el) {
            return;
        }
        if (mine.current === text) {
            mine.current = null;
            return;
        }
        layout(el, decode(text), save, ownerWorkspace);
        savedDom.current = el.cloneNode(true);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [text, ownerWorkspace]);

    useEffect(() => {
        const el = host.current;
        return () => { if (el) disposeSnippets(el); };
    }, []);

    // 积木被拖进来之后要重新摆一次(内容是库那边改的)。
    useEffect(() => {
        const el = host.current;
        if (!el) {
            return undefined;
        }
        const onSnippetChanged = (): void => save();
        el.addEventListener('gc-snippet-changed', onSnippetChanged);
        return () => el.removeEventListener('gc-snippet-changed', onSnippetChanged);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    /*
     * 工具条的点击用原生监听,不走 React。
     *
     * React 18 把事件委托到 document 上,这块 UI 长在 SVG 的 foreignObject 里,
     * onMouseDown 一次都不触发(加过日志)。而且必须赶在 mousedown:等到 click,选区
     * 已经没了。preventDefault 顺便保住焦点 —— 按下去编辑区不会失焦,格式才有得可加。
     */
    useEffect(() => {
        const el = toolsRef.current;
        if (!el) {
            return undefined;
        }
        const onDown = (e: MouseEvent): void => {
            e.preventDefault();
            e.stopPropagation();
            const btn = (e.target as HTMLElement).closest('button');
            const inline = btn?.dataset.cmd as 'bold' | 'italic' | 'code' | undefined;
            const block = btn?.dataset.block as
                'h1' | 'h2' | 'quote' | 'list' | 'text' | undefined;
            if (inline) {
                toggleFormat(inline);
            } else if (block && host.current) {
                // 再点一次同一个:变回普通文字。
                applyBlock(host.current, here === block ? 'text' : block);
            } else {
                return;
            }
            save();
            refreshHere();
        };
        el.addEventListener('mousedown', onDown);
        return () => el.removeEventListener('mousedown', onDown);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editing, here]);

    /** 光标挪了就重新看看这一行是什么,好点亮对应的按钮。 */
    const refreshHere = (): void => {
        const el = host.current;
        if (el) {
            setHere(blockKindAt(el));
        }
    };

    const tool = (
        key: string, label: React.ReactNode, title: string, attr: 'cmd' | 'block'
    ): React.ReactElement => (
        <button
            type="button"
            title={title}
            className={attr === 'block' && here === key ? 'is-on' : undefined}
            {...(attr === 'cmd' ? {'data-cmd': key} : {'data-block': key})}
        >{label}</button>
    );

    return (
        <>
            {/*
              * 工具条。收起来的时候高度是 0,不占地方 —— 一张便签上常驻一排按钮太吵,
              * 点进去写字才展开。
              */}
            <div ref={toolsRef} className={`gc-tools${editing ? ' is-open' : ''}`}>
                {tool('h1', 'H1', t('大标题   # '), 'block')}
                {tool('h2', 'H2', t('小标题   ## '), 'block')}
                <span className="gc-tools-sep" />
                {tool('bold', <b>{'B'}</b>, t('加粗   **文字**'), 'cmd')}
                {tool('italic', <i>{'I'}</i>, t('斜体   *文字*'), 'cmd')}
                {tool('code', '<>', t('行内代码   `文字`'), 'cmd')}
                <span className="gc-tools-sep" />
                {tool('list', '☰', t('列表   - '), 'block')}
                {tool('quote', '❝', t('引用   > '), 'block')}
            </div>
            <div
                ref={host}
                className="gc-doc"
                contentEditable
                suppressContentEditableWarning
                data-placeholder={t('输入说明… 也可拖入积木')}
                onInput={e => {
                    // 刚敲的那个字符可能凑成了一个 markdown 记号。
                    const typed = (e.nativeEvent as InputEvent).data ?? '';
                    if (typed && formatOnType(typed)) {
                        // 就地格式化过了,DOM 变了,存一次。
                        save();
                        return;
                    }
                    save();
                }}
                onFocus={() => {
                    setEditing(true);
                    refreshHere();
                }}
                onBlur={() => {
                    setEditing(false);
                    save();
                }}
                onMouseUp={refreshHere}
                onKeyUp={refreshHere}
                // 画布的快捷键不该抢走这里的按键(打字时按 Delete 会删积木)。
                onKeyDown={e => e.stopPropagation()}
                onPointerDown={e => e.stopPropagation()}
            />
        </>
    );
};
