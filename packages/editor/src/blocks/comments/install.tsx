import {createRoot, Root} from 'react-dom/client';
import {engine} from '@/vm/engine';
import {CommentBody} from './CommentBody';
import {appendSnippet, replaceSnippet, summarise} from './content';
import {printSelectionDsl} from '@/dsl/selection';
import {runtimeSchema} from '@/dsl/runtimeSchema';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import './comments.css';

/**
 * 把富文本注释装进积木库。
 *
 * 库里(gandi-blocks 的 scratch_block_comment.js / workspace_comment_render_svg.js)
 * 留了一个口子:注册 `Blockly.CommentContent.render` 之后,注释的 foreignObject 里
 * 画什么就由我们说了算 —— 外壳、连到积木的那根线、拖动、缩放、折叠、序列化仍旧全
 * 是库自己的事。这正是之前那版「藏掉原生 + 外面盖一层 React」会连线错位、折叠出
 * 怪东西、坐标要自己算的原因:两套系统并存。现在只有一套。
 *
 * 每条注释在 body 里挂一个 React 根,内容存回注释自己的 text(库负责存进作品)。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Handle {
    setText: (text: string) => void;
    focus: () => void;
    blur: () => void;
    dispose: () => void;
}

/**
 * 每条注释怎么收下拖进来的积木。
 *
 * 键是库那个 foreignObject —— 拖动松手时库只能告诉我们指针落在哪个元素上,靠它把
 * 事件送回对应那条注释的内容里。
 */
type Accept = (dsl: string, replaceAt: number) => void;

const accepters = new Map<HTMLElement, Accept>();

/** 每个接收函数是哪条注释的 —— 收下积木之后要把那条注释撑大。 */
const owners = new Map<Accept, {comment: Any; mount: HTMLElement}>();

/**
 * 这个屏幕位置底下是第几段积木(从 0 数),不在任何一段上就是 -1。
 *
 * 按 DOM 里的先后数,跟 decode 出来的 parts 顺序一致 —— 这是"换掉这一段"能对上号的
 * 依据。
 */
const snippetIndexAt = (x: number, y: number): number => {
    if (!(x >= 0) || !document.elementsFromPoint) {
        return -1;
    }
    let hit: HTMLElement | null = null;
    for (const el of document.elementsFromPoint(x, y)) {
        const snip = (el as HTMLElement).closest?.('[data-snippet]') as HTMLElement | null;
        if (snip) {
            hit = snip;
            break;
        }
    }
    if (!hit) {
        return -1;
    }
    const all = hit.parentElement?.querySelectorAll('[data-snippet]');
    return all ? Array.prototype.indexOf.call(all, hit) : -1;
};

/** 拖动时高亮"松手会被换掉的那一段"。 */
let lit: HTMLElement | null = null;
const lightUp = (x: number, y: number): void => {
    // 一条注释都没打开就别做这次命中测试 —— 它是每帧调的,而 elementsFromPoint 会
    // 逼一次布局。没有注释的时候(绝大多数拖动)这里一分钱不花。
    if (!accepters.size && !lit) {
        return;
    }
    let next: HTMLElement | null = null;
    if (x >= 0 && document.elementsFromPoint) {
        for (const el of document.elementsFromPoint(x, y)) {
            const snip = (el as HTMLElement).closest?.('[data-snippet]') as HTMLElement | null;
            if (snip) {
                next = snip;
                break;
            }
        }
    }
    if (next === lit) {
        return;
    }
    lit?.classList.remove('is-target');
    next?.classList.add('is-target');
    lit = next;
};

/**
 * 让注释跟着内容长高(有上限)。
 *
 * 库那边的 setSize 会把气泡、foreignObject、连线一起摆好,所以只要给它一个新尺寸。
 */
const grow = (owner: {comment: Any; mount: HTMLElement}): void => {
    const doc = owner.mount.querySelector('.gc-doc') as HTMLElement | null;
    const comment = owner.comment;
    if (!doc || !comment?.setSize) {
        return;
    }
    const need = doc.scrollHeight + 46;   // 顶栏和边框
    const now = comment.getHeightWidth?.()?.height ?? 0;
    if (need > now) {
        const width = comment.getHeightWidth?.()?.width ?? 260;
        comment.setSize(Math.max(width, 300), Math.min(520, need));
    }
};

/** 库那边的注释对象:挂在积木上的和工作区上的,取/存文本的方法名一样。 */
const readText = (comment: Any): string => {
    try {
        return comment.getText?.() ?? '';
    } catch {
        return '';
    }
};

const writeText = (comment: Any, text: string): void => {
    try {
        comment.setText(text);
    } catch {
        // 注释可能已经被销毁了。
    }
};

export const installRichComments = (): void => {
    const Blockly = (window as Any).Blockly;
    if (!Blockly || Blockly.CommentContent) {
        return;
    }
    Blockly.CommentContent = {
        /*
         * 折起来时顶栏那行字。
         *
         * text 里存的是编码过的内容(markdown + 嵌进去的积木),直接截前几个字会把
         * 编码露出来,所以给库一个「首行文字 + 有几段积木」的摘要。
         */
        summarise,
        /*
         * 有人把一段积木拖到某条注释上松手了。
         *
         * 收下就把它序列化嵌进那条注释(库那边会让积木弹回原处,等于「拷贝一份进注
         * 释」)。返回 false 表示不要,库照常处理这次拖动。
         */
        /** 拖动过程中每一帧,让"松手会被换掉的那一段"亮起来。 */
        hover(x: number, y: number): void {
            lightUp(x, y);
        },
        acceptBlock(host: HTMLElement, block: Any, x: number, y: number): boolean {
            /*
             * 找这个 foreignObject 对应哪条注释。
             *
             * 先按元素本身查;查不到就看哪条注释的挂载点落在它里面 —— render 的时候
             * body 还没进 DOM,当时算出来的键可能不是这个 foreignObject。
             */
            let accept = accepters.get(host);
            if (!accept) {
                for (const [el, fn] of accepters) {
                    if (host.contains(el) || el.contains(host)) {
                        accept = fn;
                        break;
                    }
                }
            }
            if (!accept) {
                return false;
            }
            const root = block.getRootBlock?.() ?? block;
            let dsl: string;
            try {
                const target = engine.vm.runtime.getTargetById(block.workspace?.documentId);
                if (!target) return false;
                const stage = engine.vm.runtime.getStageForTarget?.(target) ??
                    engine.vm.runtime.getEditingStage?.() ?? engine.vm.runtime.getTargetForStage();
                const context = (owner: Any): Array<{id: string; name: string;
                    type: '' | 'list' | 'broadcast_msg'; value: unknown}> =>
                    Object.entries(owner?.variables ?? {}).filter(([, variable]) =>
                        ['', 'list', 'broadcast_msg'].includes((variable as Any).type)).map(([id, variable]) => ({
                        id, name: String((variable as Any).name),
                        type: (variable as Any).type, value: (variable as Any).value
                    }));
                if (!target.blocks._blocks[root.id]) return false;
                dsl = printSelectionDsl(target.blocks._blocks, [root.id], {}, {}, runtimeSchema(),
                    {stage: context(stage), sprite: target === stage ? [] : context(target)});
                if (!dsl) return false;
            } catch (error) {
                toast.error(error instanceof Error ? error.message : t('复制 DSL 失败'));
                return false;
            }
            /*
             * 落在已有的那段积木上就换掉它,否则接在末尾。
             *
             * 位置在这里算,而不是在拖动结束后 —— 那时候内容已经动过了,DOM 也重排过。
             */
            accept(dsl, snippetIndexAt(x, y));
            /*
             * 塞进一段积木之后把注释撑大一点。
             *
             * 默认的注释框放得下几行字,放不下一段积木 —— 拖进去就只能看见最底下那点
             * 内容,得手动拉大。这里让它跟着内容长(有上限,别一下糊住半个工作区)。
             */
            const owner = owners.get(accept);
            if (owner) {
                setTimeout(() => grow(owner), 60);
            }
            return true;
        },
        render(comment: Any, body: HTMLElement): Handle {
            body.classList.add('gc-host');
            const mount = document.createElement('div');
            mount.className = 'gc-mount';
            body.appendChild(mount);

            /*
             * 触屏上按在注释内容里的 touchstart 不能冒到工作区。
             *
             * 工作区在自己的 svg 上绑了 touchstart（bindEventWithChecks_），处理完就
             * preventDefault —— 浏览器于是不再合成随后的 mousedown / click / 聚焦：在 iPad
             * 上点注释进不了编辑、敲不了字；按着里面那段积木往外拖，工作区还会跟着一起
             * 平移。鼠标那一路没这个问题：Gesture.doStart 认得 contentEditable，不会
             * preventDefault。拖注释、改大小的把手都在 foreignObject 外面，不受影响。
             */
            mount.addEventListener('touchstart', e => e.stopPropagation(), {passive: true});

            const root: Root = createRoot(mount);
            let text = readText(comment);

            const apply = (next: string): void => {
                text = next;
                writeText(comment, next);
                draw();
            };

            const draw = (): void => {
                root.render(
                    <CommentBody text={text} onChange={apply} ownerWorkspace={comment.workspace ?? comment.block_?.workspace} />
                );
            };
            draw();

            /*
             * 拖积木进来时,库那边报的是指针底下的 foreignObject。
             *
             * 注册的键就用它。别用 body.parentElement:body 是 HTML 命名空间的元素,
             * 挂在 SVG 里,拿到的父节点不一定是那个 foreignObject —— 键对不上,拖进来
             * 就没反应(查了半天就是这个)。
             */
            const host = mount;
            const accept: Accept = (dsl, replaceAt) => apply(replaceAt >= 0 ?
                replaceSnippet(text, dsl, replaceAt) :
                appendSnippet(text, dsl));
            accepters.set(host, accept);
            owners.set(accept, {comment, mount});

            return {
                setText(next: string) {
                    if (next !== text) {
                        text = next;
                        draw();
                    }
                },
                focus() {
                    // 内容是一片 contentEditable,不是 textarea。
                    (mount.querySelector('.gc-doc') as HTMLElement | null)?.focus();
                },
                blur() {
                    (mount.querySelector('.gc-doc') as HTMLElement | null)?.blur();
                },
                dispose() {
                    accepters.delete(host);
                    owners.delete(accept);
                    mount.querySelectorAll('[data-snippet]').forEach(node => (node as Any).disposeSnippet?.());
                    // React 18 不让在渲染期间卸载,挪到下一个微任务。
                    setTimeout(() => root.unmount(), 0);
                }
            };
        }
    };
};
