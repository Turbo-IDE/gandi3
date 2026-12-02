import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {drawBlock, type Thumb} from '@/blocks/blockThumbs';
import {blocklyColours} from '@/blocks/colours';
import {t} from '@/i18n';
import type {PreviewData} from './preview';

/**
 * 扩展详情里的积木预览：真积木，不是文字列表。
 *
 * 画法同 blocks/ToolboxSettings：积木在 blockThumbs 那个离屏工作区里造，列表里放
 * `<use>` 引用它 —— 不能把积木的 SVG 搬走（文字层、可见性观察会往上找画布抛错）。
 *
 * 积木多的扩展（物理 63 块、地图 58 块）不一次画完：先画一屏，滚到离底部不远再接着画，
 * 每批 14 项。一块积木几毫秒，一批画完也不到一帧。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const BATCH = 14;
/** 比积木栏里小一点，长积木才放得下；放不下的再按宽度缩。 */
const SCALE = 0.8;

let seq = 0;

type Row =
    | {key: number; kind: 'label'; text: string}
    | {key: number; kind: 'button'; text: string}
    | {key: number; kind: 'block'; id: string; box: {x: number; y: number; w: number; h: number}};

/**
 * 这块积木用到的类型都有定义吗。
 *
 * 没有的话不能交给 domToBlock：积木库的占位钩子会为没定义的类型**永久**注册一个灰色占位块，
 * 而这些类型不属于作品。
 */
const known = (blockly: Any, xml: Element): boolean =>
    [xml, ...Array.from(xml.querySelectorAll('block,shadow'))]
        .every(el => !el.getAttribute('type') || Boolean(blockly.Blocks[el.getAttribute('type') as string]));

const BlockShelf: React.FC<{preview: PreviewData}> = ({preview}) => {
    const [rows, setRows] = useState<Row[]>([]);
    const [done, setDone] = useState(false);
    const cursor = useRef(0);
    const thumbs = useRef<Thumb[]>([]);
    const sentinel = useRef<HTMLDivElement>(null);

    const more = useCallback(() => {
        const blockly = (window as unknown as {Blockly?: Any}).Blockly;
        const start = cursor.current;
        if (!blockly || start >= preview.items.length) {
            return;
        }
        const slice = preview.items.slice(start, start + BATCH);
        cursor.current = start + slice.length;
        const colours = blocklyColours();
        const added: Row[] = [];
        preview.withDefinitions(() => {
            for (const item of slice) {
                if (item.kind !== 'block') {
                    added.push({key: ++seq, kind: item.kind, text: item.text});
                } else if (known(blockly, item.xml)) {
                    const thumb = drawBlock(blockly, colours, item.xml);
                    if (thumb) {
                        const id = `extdet-thumb-${++seq}`;
                        thumb.node.setAttribute('id', id);
                        thumbs.current.push(thumb);
                        added.push({
                            key: seq, kind: 'block', id,
                            box: {x: thumb.x, y: thumb.y, w: thumb.width, h: thumb.height}
                        });
                    }
                }
            }
        });
        setRows(old => [...old, ...added]);
        setDone(cursor.current >= preview.items.length);
    }, [preview]);

    // 换了预览（换扩展、换语言、换主题、装上之后换成真积木）就整个重来
    useEffect(() => {
        cursor.current = 0;
        setRows([]);
        setDone(false);
        more();
        return () => {
            for (const thumb of thumbs.current) {
                thumb.dispose();
            }
            thumbs.current = [];
        };
    }, [more]);

    // 底部的哨兵进了视野（提前 480px）就再画一批；每批之后重新观察，所以还在视野里会接着画
    useEffect(() => {
        const el = sentinel.current;
        if (done || !el) {
            return undefined;
        }
        const observer = new IntersectionObserver(entries => {
            if (entries.some(entry => entry.isIntersecting)) {
                more();
            }
        }, {rootMargin: '0px 0px 480px 0px'});
        observer.observe(el);
        return () => observer.disconnect();
    }, [rows.length, done, more]);

    // 一个标题底下一块积木都没画出来（都画不了）就不留空标题
    const shown = useMemo(() => rows.filter((row, i) =>
        row.kind !== 'label' || rows[i + 1]?.kind === 'block' || (!done && i === rows.length - 1)),
    [rows, done]);

    return (
        <div
            className="extdet-shelf"
            tabIndex={0}
            role="region"
            aria-label={t('积木预览')}
        >
            {shown.map(row => {
                if (row.kind === 'label') {
                    return <div key={row.key} className="extdet-label">{row.text}</div>;
                }
                if (row.kind === 'button') {
                    return <div key={row.key} className="extdet-chip">{row.text}</div>;
                }
                return (
                    <div key={row.key} className="extdet-block">
                        <svg
                            viewBox={`${row.box.x} ${row.box.y} ${row.box.w} ${row.box.h}`}
                            width={row.box.w * SCALE}
                            height={row.box.h * SCALE}
                            aria-hidden="true"
                        >
                            <use href={`#${row.id}`} />
                        </svg>
                    </div>
                );
            })}
            {done ? null : <div ref={sentinel} className="extdet-sentinel" aria-hidden="true" />}
        </div>
    );
};

export default BlockShelf;
