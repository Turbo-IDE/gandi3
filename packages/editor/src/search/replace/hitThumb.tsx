import React, {useEffect, useRef, useState} from 'react';
import {blocklyColours} from '@/blocks/colours';
import {drawBlock} from '@/blocks/blockThumbs';

/**
 * 结果列表里的一块积木缩略图。
 *
 * 值替换和积木替换两条路都要在每一行里画「现在」和「改完」两块真积木，画法完全一样，
 * 只是那段 XML 从哪儿来不同 —— 所以这里只收一个「把 XML 交出来」的函数。
 *
 * 两条规矩是踩出来的：
 *
 *  - **滚到跟前才画**。整个作品替换一次能命中几百处，一处两块积木；一口气全画出来，
 *    点「查找」就是一次长卡顿，而屏幕上一次只看得见五六条。
 *  - **积木留在离屏工作区里**，列表里放一个 `<use>` 引用它。搬走的积木往上找不到画布
 *    会当场抛错（`blocks/blockThumbs` 文件头记着这条）。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/* 一帧画几块，别一口气把几百块全画了。 */
const queue: Array<() => void> = [];
let pumping = false;
const pump = (): void => {
    const t0 = performance.now();
    while (queue.length && performance.now() - t0 < 6) {
        queue.shift()?.();
    }
    if (queue.length) {
        requestAnimationFrame(pump);
    } else {
        pumping = false;
    }
};

/** 排队去画；返回一个「还没轮到就算了」。 */
export const schedule = (fn: () => void): (() => void) => {
    queue.push(fn);
    if (!pumping) {
        pumping = true;
        requestAnimationFrame(pump);
    }
    return () => {
        const at = queue.indexOf(fn);
        if (at >= 0) {
            queue.splice(at, 1);
        }
    };
};

/** 一条结果里一块积木的地盘：C 形积木比普通积木高一倍，按这个框等比收进去（不放大）。 */
const THUMB_H = 64;
const THUMB_W = 250;
let seq = 0;

export interface BlockThumbProps {
    /** 内容的指纹：换了就重画。 */
    id: string;
    /** 要画的那段积木 XML；画不出来给 null。 */
    make: () => Element | null;
    /**
     * 这块地盘最高多少像素，默认按结果表那一档。
     *
     * 结果表里每行两块，高度要齐，所以收得紧；建议条里一行就几块，收紧了「如果…否则」
     * 这种两层的会糊成一团，那边给的框高一截。
     */
    maxH?: number;
}

const BlockThumb: React.FC<BlockThumbProps> = ({id, make, maxH = THUMB_H}) => {
    const [drawn, setDrawn] = useState<{node: string; x: number; y: number; w: number; h: number} | null>(null);
    const box = useRef<HTMLSpanElement>(null);
    const [near, setNear] = useState(false);
    const maker = useRef(make);
    maker.current = make;

    useEffect(() => {
        const el = box.current;
        if (!el || near) {
            return undefined;
        }
        const watcher = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) {
                setNear(true);
            }
        }, {root: el.closest('.gr-list'), rootMargin: '200px'});
        watcher.observe(el);
        return () => watcher.disconnect();
    }, [near]);

    useEffect(() => {
        if (!near) {
            return undefined;
        }
        let thumb: Any = null;
        let live = true;
        const cancel = schedule(() => {
            const Blockly = (window as Any).Blockly;
            if (!live || !Blockly) {
                return;
            }
            const xml = maker.current();
            if (!xml) {
                return;
            }
            thumb = drawBlock(Blockly, blocklyColours(), xml);
            if (!thumb) {
                return;
            }
            const node = `gr-thumb-${++seq}`;
            thumb.node.setAttribute('id', node);
            setDrawn({node, x: thumb.x, y: thumb.y, w: thumb.width, h: thumb.height});
        });
        return () => {
            live = false;
            cancel();
            thumb?.dispose();
        };
    }, [id, near]);

    if (!drawn) {
        return <span className="gr-thumb" ref={box} />;
    }
    // 等比收进框里，但不放大：一块 `移动 (10) 步` 撑到 64 高会比工作区里的还大。
    const scale = Math.min(THUMB_W / drawn.w, maxH / drawn.h, 1);
    return (
        <span className="gr-thumb" ref={box}>
            <svg viewBox={`${drawn.x} ${drawn.y} ${drawn.w} ${drawn.h}`} width={drawn.w * scale} height={drawn.h * scale}>
                <use href={`#${drawn.node}`} />
            </svg>
        </span>
    );
};

export default BlockThumb;
