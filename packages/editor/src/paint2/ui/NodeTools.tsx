import React, {useRef, useState} from 'react';
import {Doc, findNode, matrixTo} from '../model/doc';
import {Vec, apply, vec} from '../model/geom';
import {effectiveCornerRadius} from '../model/path';
import {DELETE_NODE_ICON, NODE_ICONS} from './strokeIcons';
import {Editor} from './useEditor';
import {NumberField, Segmented} from './bits';
import Popover from './Popover';
import {LuChevronDown, LuRotateCcw} from 'react-icons/lu';
import {t} from '@/i18n';

/**
 * 节点工具的控件：上下文条（ContextBar）里的第一组。
 *
 * 挑中点之后常做的是：换点的类型（曲线 / 折线 / 不对称）、改圆角、删掉它。点的类型是
 * 一排分段按钮，亮着的就是挑中的点现在的类型，几个点不一样时都不亮。空白处拖一框能一次
 * 挑一批点（见 useEditor 的 band）；一个都没挑时条上只说怎么挑。
 *
 * 只挑中一个点时再多一组数：点的位置直接摆在条上；两侧手柄的长度和角度不常填（拖不准、
 * 手一抖要重拖的时候才用，反馈 #535），收在「手柄」后面的弹层里，免得整条拉得老长。
 * 手柄之间联不联动不另设开关，就是点的类型。
 */

type Side = {length: number; angle: number} | null;

type OnePoint = {
    at: Vec;
    in: Side;
    out: Side;
};

type Join = 'sharp' | 'smooth' | 'tangent';

const DEG = 180 / Math.PI;

/**
 * 挑中的那一个点在文档坐标里的样子。
 *
 * 手柄只取变换的线性部分（偏移量不带平移）。开放路径的头一个点没有「前」、最后一个点
 * 没有「后」，那一侧的手柄画不出任何东西，不给填。
 */
const onePoint = (doc: Doc, key: string): OnePoint | null => {
    const [id, subText, indexText] = key.split(':');
    const node = findNode(doc, id);
    if (!node || node.kind !== 'path') return null;
    const sub = node.path.subPaths[Number(subText)];
    const index = Number(indexText);
    const anchor = sub?.anchors[index];
    if (!anchor) return null;
    const m = matrixTo(doc, id);
    const side = (h: Vec, exists: boolean): Side => {
        if (!exists) return null;
        const x = (m.a * h.x) + (m.c * h.y);
        const y = (m.b * h.x) + (m.d * h.y);
        return {length: Math.hypot(x, y), angle: Math.atan2(y, x) * DEG};
    };
    return {
        at: apply(m, anchor.at),
        in: side(anchor.in, sub.closed || index > 0),
        out: side(anchor.out, sub.closed || index < sub.anchors.length - 1)
    };
};

const polar = (length: number, angle: number): Vec =>
    vec(Math.cos(angle / DEG) * length, Math.sin(angle / DEG) * length);

/** 角度落在 (-180, 180]，-0 也写成 0，免得框里冒出个「-0」。 */
const tidyAngle = (a: number): number => {
    const r = Math.round(a * 100) / 100;
    const wrapped = r <= -180 ? r + 360 : r > 180 ? r - 360 : r;
    return wrapped === 0 ? 0 : wrapped;
};

/** 挑中的这些点各是什么类型；不一样就是 null，分段按钮哪颗都不亮。 */
const pickedJoin = (doc: Doc, keys: Set<string>): Join | null => {
    let found: Join | null = null;
    for (const key of keys) {
        const [id, sub, index] = key.split(':');
        const node = findNode(doc, id);
        const anchor = node?.kind === 'path' ? node.path.subPaths[Number(sub)]?.anchors[Number(index)] : null;
        if (!anchor) continue;
        // 读进来的老路径没写类型：没有手柄就是折线点，有手柄说不准是哪种，不亮。
        const flat = !anchor.in.x && !anchor.in.y && !anchor.out.x && !anchor.out.y;
        const join = anchor.join ?? (flat ? 'sharp' : null);
        if (!join || (found && found !== join)) return null;
        found = join;
    }
    return found;
};

/** 挑中的点里有没有单独设过圆角的；有才给「恢复」。 */
const hasOwnRadius = (doc: Doc, keys: Set<string>): boolean => [...keys].some(key => {
    const [id, sub, index] = key.split(':');
    const node = findNode(doc, id);
    return node?.kind === 'path' &&
        node.path.subPaths[Number(sub)]?.anchors[Number(index)]?.cornerRadius !== undefined;
});

const HandleFields: React.FC<{
    editor: Editor;
    which: 'in' | 'out';
    side: Side;
}> = ({editor, which, side}) => {
    const name = which === 'in' ? t('前侧手柄') : t('后侧手柄');
    // 长度为 0 时没有方向：角度框空着，填了也无从谈起。
    const flat = !side || side.length < 1e-6;
    return (
        <div className="p2-node-side" title={which === 'in'
            ? t('朝向上一个节点的手柄') : t('朝向下一个节点的手柄')}>
            {/* 弹层的标题已经是「手柄」，行名只写前侧 / 后侧。 */}
            <span className="p2-node-side-name">{which === 'in' ? t('前侧') : t('后侧')}</span>
            <div className="p2-node-num">
                <NumberField
                    label={t('长')}
                    value={side ? side.length : null}
                    min={0}
                    disabled={!side}
                    title={t('{side}长度', {side: name})}
                    onChange={length => {
                        // 从零拉出来时没有原方向可沿：PointFields 已经换成另一侧的反方向，都没有就朝右。
                        if (side) editor.setPickedHandle(which, polar(length, side.angle));
                    }}
                />
            </div>
            <div className="p2-node-num">
                <NumberField
                    label={t('角')}
                    suffix="°"
                    value={side && !flat ? tidyAngle(side.angle) : null}
                    disabled={flat}
                    title={t('{side}角度：0° 朝右，顺时针为正', {side: name})}
                    onChange={angle => {
                        if (side && !flat) editor.setPickedHandle(which, polar(side.length, angle));
                    }}
                />
            </div>
        </div>
    );
};

const PointFields: React.FC<{editor: Editor; point: OnePoint}> = ({editor, point}) => {
    const [pop, setPop] = useState<{x: number; y: number} | null>(null);
    const handleButton = useRef<HTMLButtonElement>(null);
    // X / Y 跟选择工具的一样：相对造型的旋转中心（十字），Scratch 坐标系（向上 Y 为正，#672）。
    const centre = editor.doc.rotationCentre;
    const x = point.at.x - centre.x;
    const y = centre.y - point.at.y;
    // 前侧没有长度时，从零拉出后侧手柄时沿用前侧反方向；反之亦然。
    const inSide = point.in && point.in.length < 1e-6 && point.out && point.out.length >= 1e-6
        ? {length: 0, angle: point.out.angle + 180} : point.in;
    const outSide = point.out && point.out.length < 1e-6 && point.in && point.in.length >= 1e-6
        ? {length: 0, angle: point.in.angle + 180} : point.out;
    return (
        <div className="p2-ctx-group p2-node-fields">
            <div className="p2-node-num">
                <NumberField
                    label="X"
                    value={x}
                    title={t('节点的 X 坐标')}
                    onChange={n => editor.setPickedAnchorAt(vec(n + centre.x, point.at.y))}
                />
            </div>
            <div className="p2-node-num">
                <NumberField
                    label="Y"
                    value={y}
                    title={t('节点的 Y 坐标')}
                    onChange={n => editor.setPickedAnchorAt(vec(point.at.x, centre.y - n))}
                />
            </div>
            <button
                type="button"
                ref={handleButton}
                className={`p2-ctx-button${pop ? ' is-active' : ''}`}
                // 开放路径一头一尾的点只有一侧手柄；两侧都没有（单独一个点）就没得填。
                disabled={!inSide && !outSide}
                aria-haspopup="dialog"
                aria-expanded={Boolean(pop)}
                title={t('手柄的长度和角度')}
                onClick={() => {
                    if (pop) {
                        setPop(null);
                        return;
                    }
                    const r = handleButton.current?.getBoundingClientRect();
                    if (r) setPop({x: r.left, y: r.bottom});
                }}
            >{t('手柄')}<LuChevronDown size={12} /></button>
            {pop ? (
                <Popover at={pop} title={t('手柄')} onClose={() => setPop(null)}>
                    <div className="p2-node-handles">
                        <HandleFields editor={editor} which="in" side={inSide} />
                        <HandleFields editor={editor} which="out" side={outSide} />
                    </div>
                </Popover>
            ) : null}
        </div>
    );
};

const NodeTools: React.FC<{editor: Editor}> = ({editor}) => {
    const picked = editor.anchors.size;
    if (picked === 0) {
        // 一个点都没挑：能做的只有挑点，条上只说怎么挑。
        return (
            <div className="p2-ctx-group">
                <span className="p2-ctx-hint">{t('拖动框选节点，点击轮廓添加节点')}</span>
            </div>
        );
    }

    const radii = [...editor.anchors].flatMap(key => {
        const [id, sub, index] = key.split(':');
        const node = findNode(editor.doc, id);
        return node?.kind === 'path'
            ? [effectiveCornerRadius(node.path, node.cornerRadius, Number(sub), Number(index))] : [];
    });
    const radius = radii.length && radii.every(value => value === radii[0]) ? radii[0] : '';
    const point = picked === 1 ? onePoint(editor.doc, [...editor.anchors][0]) : null;

    return (
        <>
            <div className="p2-ctx-group">
                <Segmented<Join>
                    value={pickedJoin(editor.doc, editor.anchors)}
                    onChange={next => editor.setJoinOfPicked(next)}
                    options={[
                        {value: 'smooth', label: NODE_ICONS.smooth, title: t('曲线点：两侧手柄共线')},
                        {value: 'sharp', label: NODE_ICONS.sharp, title: t('折线点：移除两侧手柄')},
                        {value: 'tangent', label: NODE_ICONS.tangent, title: t('不对称：两侧手柄方向相反，长度各自独立')}
                    ]}
                />
                <label className="p2-ctx-field" title={t('选中点的圆角')}>
                    <span>{t('圆角')}</span>
                    <input type="number" min={0} step="any"
                        aria-label={t('选中点的圆角')}
                        key={`${[...editor.anchors].join(',')}:${radius}`} defaultValue={radius}
                        placeholder={radii.length ? t('混合') : ''}
                        onBlur={e => {
                            const value = e.currentTarget.valueAsNumber;
                            if (e.currentTarget.value !== '' && Number.isFinite(value) && value >= 0) {
                                editor.setCornerRadiusOfPicked(value);
                            } else e.currentTarget.value = String(radius);
                        }}
                        onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                    />
                </label>
                {hasOwnRadius(editor.doc, editor.anchors) ? (
                    <button type="button" className="p2-icon-button"
                        title={t('圆角恢复为跟随整条路径')}
                        onClick={() => editor.setCornerRadiusOfPicked(null)}><LuRotateCcw size={14} /></button>
                ) : null}
            </div>
            {point ? <PointFields editor={editor} point={point} /> : null}
            <div className="p2-ctx-group">
                <button type="button" className="p2-icon-button"
                    title={picked > 1 ? t('删除所选的 {n} 个点  Delete', {n: picked}) : t('删除所选点  Delete')}
                    onClick={editor.deleteAnchors}>{DELETE_NODE_ICON}</button>
            </div>
        </>
    );
};

export default NodeTools;
