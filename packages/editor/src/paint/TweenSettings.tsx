import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {LuRotateCcw} from 'react-icons/lu';
import {NumberField, Segmented, Select} from '@/paint2/ui/bits';
import type {Appear, FadeStyle} from '@/paint2/model/tween';
import type {Ease} from './tweenFrames';
import {Naming, resetTweenPrefs, setTweenPrefs, TweenPrefs} from './tweenPrefs';
import {t} from '@/i18n';

/**
 * 补间设置 —— 从序列帧那条工具栏里挤出来的那些参数。
 *
 * 工具栏上原来横着两个下拉（缓动、出现方式），面板一窄就换行。真正需要调的参数
 * 又不止那两个：配对门槛和兜底开关直接决定「没动过的图形会不会被拖变形」，那才是
 * 补间最容易出岔子的地方。所以统一收进这块弹出面板，工具栏只留「补几张」和按钮。
 *
 * 和右键菜单一样 portal 到 body：序列帧那块既 overflow: hidden 又带 backdrop-filter
 * （自成层叠上下文），留在里面会被剪掉。
 */

/** 一行：左边说明，右边控件。 */
const Row: React.FC<{
    label: string;
    hint?: string;
    children: React.ReactNode;
}> = ({label, hint, children}) => (
    <div className="p2-tw-row">
        <span className="p2-tw-label">
            {label}
            {hint ? <em>{hint}</em> : null}
        </span>
        {children}
    </div>
);

/** 一个开关。 */
const Toggle: React.FC<{
    on: boolean;
    onChange: (on: boolean) => void;
}> = ({on, onChange}) => (
    <button
        type="button"
        role="switch"
        aria-checked={on}
        className={`p2-tw-switch${on ? ' is-on' : ''}`}
        onClick={() => onChange(!on)}
    ><i /></button>
);

const TweenSettings: React.FC<{
    at: {x: number; y: number};
    prefs: TweenPrefs;
    onClose: () => void;
}> = ({at, prefs, onClose}) => {
    const root = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState(at);

    // 跟 AddMenu 一样：先按锚点渲染，量出真实尺寸再夹回视口内。这块比菜单高得多，
    // 序列帧又贴在屏幕底部，所以是往上开的。
    useLayoutEffect(() => {
        const box = root.current?.getBoundingClientRect();
        if (!box) {
            return;
        }
        const pad = 8;
        setPos({
            x: Math.max(pad, Math.min(at.x - box.width, window.innerWidth - box.width - pad)),
            y: Math.max(pad, Math.min(at.y - box.height, window.innerHeight - box.height - pad))
        });
    }, [at]);

    useEffect(() => {
        const onDown = (e: PointerEvent): void => {
            const node = e.target as Element | null;
            /*
             * 面板里那几个下拉是 portal 到 body 的，DOM 上不在面板里面 —— 只按
             * `root.contains` 判断的话，点一个选项就等于点在面板外面，面板会在
             * 选中生效之前先关掉，于是那几个下拉根本选不动。
             */
            if (node?.closest?.('.p2-select-menu, .p2-cp')) {
                return;
            }
            if (!root.current?.contains(node as Node)) {
                onClose();
            }
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [onClose]);

    const fading = prefs.appear === 'fade';
    // 交叉溶解下谁都不动，配对压根不跑，那几项调了也没有效果。
    const matching = !(fading && prefs.fade === 'dissolve');

    return createPortal(
        <div ref={root} className="p2-tw-panel" style={{left: pos.x, top: pos.y}}>
            <div className="p2-tw-head">
                <span>{t('补间设置')}</span>
                <button
                    type="button"
                    title={t('恢复默认')}
                    onClick={resetTweenPrefs}
                ><LuRotateCcw size={13} /></button>
            </div>

            <div className="p2-tw-sect">{t('节奏')}</div>
            <Row label={t('缓动')}>
                <Select
                    className="p2-tl-select"
                    value={prefs.ease}
                    onChange={(v: Ease) => setTweenPrefs({ease: v})}
                    options={[
                        {value: 'linear', label: t('匀速')},
                        {value: 'in', label: t('渐快')},
                        {value: 'out', label: t('渐慢')},
                        {value: 'inOut', label: t('缓入缓出')}
                    ]}
                />
            </Row>

            <div className="p2-tw-sect">{t('出现与消失')}</div>
            <Row label={t('仅存在于一端的图形')}>
                <Select
                    className="p2-tl-select"
                    value={prefs.appear}
                    onChange={(v: Appear) => setTweenPrefs({appear: v})}
                    options={[
                        {value: 'cut', label: t('直接出现')},
                        {value: 'fade', label: t('淡入淡出')}
                    ]}
                />
            </Row>
            {fading ? (
                <Row
                    label={t('淡入淡出方式')}
                    hint={prefs.fade === 'dissolve'
                        ? t('整帧交叉溶解，元素不移动')
                        : t('已匹配的图形正常位移，未匹配的才淡化')}
                >
                    <Segmented
                        value={prefs.fade}
                        onChange={(v: FadeStyle) => setTweenPrefs({fade: v})}
                        options={[
                            {value: 'dissolve', label: t('仅淡化')},
                            {value: 'motion', label: t('淡+移动')}
                        ]}
                    />
                </Row>
            ) : null}

            <div className="p2-tw-sect">{t('图层配对')}</div>
            <Row
                label={t('相似度门槛')}
                hint={matching
                    ? t('调高更保守：宁可各自出现或消失，也不强行融合两个形状')
                    : t('交叉溶解不进行配对，这些选项不起作用')}
            >
                <NumberField
                    value={Math.round(prefs.threshold * 100)}
                    min={50}
                    max={100}
                    scale={0.3}
                    suffix="%"
                    disabled={!matching}
                    onChange={v => setTweenPrefs({threshold: v / 100})}
                />
            </Row>
            {/*
              * 兜底是门槛之外的另一道闸：它不看像不像，只按剩下的顺序硬配。所以光把
              * 门槛拉满拦不住误配，得两个一起关 —— 说明里得写出来，否则用户会以为
              * 门槛调满了还形变是设置没生效。
              */}
            <Row
                label={t('按顺序兜底配对')}
                hint={prefs.indexFallback
                    ? t('无法匹配时按剩余顺序配对。若仍出现变形，请同时关闭此项')
                    : t('已关闭：无法匹配的图形各自出现或消失')}
            >
                <Toggle
                    on={prefs.indexFallback}
                    onChange={v => setTweenPrefs({indexFallback: v})}
                />
            </Row>

            <div className="p2-tw-sect">{t('插值哪些属性')}</div>
            <Row label={t('颜色')}>
                <Toggle on={prefs.colours} onChange={v => setTweenPrefs({colours: v})} />
            </Row>
            <Row label={t('描边宽度')}>
                <Toggle
                    on={prefs.strokeWidth}
                    onChange={v => setTweenPrefs({strokeWidth: v})}
                />
            </Row>
            {/*
              * 补齐锚点是「猜」出来的对应关系：两条路径的节点在语义上未必配得上，
              * 硬配可能拧成一团。所以给条退路 —— 关掉就退回「对不上就不插值」。
              */}
            <Row
                label={t('补齐节点数')}
                hint={prefs.alignAnchors
                    ? t('两帧节点数不同时细分补齐，形状能连续变过去')
                    : t('已关闭：节点数不同的路径不插值，到末帧才跳变')}
            >
                <Toggle
                    on={prefs.alignAnchors}
                    onChange={v => setTweenPrefs({alignAnchors: v})}
                />
            </Row>

            {/*
              * 补间帧一律进「起始帧名⟩补」这个文件夹，这里只决定文件夹**里面**
              * 那几张叫什么。序列帧的格子只显示名字那一段，所以默认把归属带上。
              */}
            <div className="p2-tw-sect">{t('生成的帧')}</div>
            <Row
                label={t('命名')}
                hint={prefs.naming === 'source'
                    ? t('如「跑-1」；可直接看出帧所属的序列')
                    : prefs.naming === 'number'
                        ? t('如「1」；归属仅由所在文件夹决定')
                        : t('统一命名为「补间」，重名时由 VM 自动加序号')}
            >
                <Select
                    className="p2-tl-select"
                    value={prefs.naming}
                    onChange={(v: Naming) => setTweenPrefs({naming: v})}
                    options={[
                        {value: 'source', label: t('起始帧名 + 序号')},
                        {value: 'number', label: t('仅序号')},
                        {value: 'fixed', label: t('统一命名为「补间」')}
                    ]}
                />
            </Row>
        </div>,
        document.body
    );
};

export default TweenSettings;
