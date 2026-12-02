import React from 'react';
import {LuChevronDown, LuChevronLeft, LuChevronRight, LuChevronUp} from 'react-icons/lu';
import './drawer.css';
import {t} from '@/i18n';
import {holdHoverUntilLeave} from '@/ui/uiFlags';

/**
 * 一块可以收起来的浮动面板。
 *
 * 三面浮层（左边图层、右边属性、下面序列帧）本来各写各的折叠：一个收成竖条、
 * 一个整个滑走带把手、一个只剩标题栏，连动画都不是每个都有。同一块编辑器里
 * 三种收法，人得记三遍。这里把那套行为收成一个组件。
 *
 * 收起来之后有两种打开方式，各管各的用途：
 *
 * - **碰一下边**：贴着屏幕边有一条看不见的感应带，鼠标碰到面板就滑出来，走开
 *   又收回去。想瞄一眼图层再回去画画，不必点两次。
 * - **点把手**：钉住，面板一直开着，直到再点一次。要连着改好几个属性时用。
 *
 * 收和展开都是滑动，不是「唰」地出现 —— 看得出是同一块东西挪走了，而不是
 * 换了个界面。
 */

export type DrawerSide = 'left' | 'right' | 'bottom';

/** 收起的方向：面板往哪边滑出去。 */
const AWAY: Record<DrawerSide, string> = {
    left: 'translateX(calc(-100% - 20px))',
    right: 'translateX(calc(100% + 20px))',
    bottom: 'translateY(calc(100% + 20px))'
};

/** 把手上的箭头：指向「按下去会往哪儿动」。 */
const ARROW = (side: DrawerSide, open: boolean): React.ReactElement => {
    const size = 13;
    if (side === 'left') {
        return open ? <LuChevronLeft size={size} /> : <LuChevronRight size={size} />;
    }
    if (side === 'right') {
        return open ? <LuChevronRight size={size} /> : <LuChevronLeft size={size} />;
    }
    return open ? <LuChevronDown size={size} /> : <LuChevronUp size={size} />;
};

const Drawer: React.FC<{
    side: DrawerSide;
    /** 钉住了没有。false 时面板收着，鼠标碰边才滑出来。 */
    open: boolean;
    onToggle: () => void;
    /** 面板自己的类名，宽高和长相由调用方定。 */
    className?: string;
    /** 把手的提示语，两种状态各一句。 */
    titles?: {open: string; closed: string};
    children: React.ReactNode;
}> = ({side, open, onToggle, className, titles, children}) => (
    <div className={`p2-drawer is-${side}${open ? ' is-open' : ''}`}>
        {/*
          * 感应带。收起时才有 —— 展开着的时候它只会挡住底下的画布。
          *
          * 排在面板前面，后面那条兄弟选择器（+）才成立；见 drawer.css。
          */}
        {open ? null : <div className="p2-drawer-edge" />}
        <div
            className={`p2-drawer-panel${className ? ` ${className}` : ''}`}
            style={{['--p2-drawer-away' as string]: AWAY[side]}}
        >
            {children}
        </div>
        <button
            type="button"
            className="p2-drawer-handle"
            title={open
                ? (titles?.open ?? t('收起（鼠标移至边缘时展开）'))
                : (titles?.closed ?? t('保持展开'))}
            onClick={e => {
                // 点的是「收起」：鼠标还压在把手上，悬停展开先别把它顶开
                if (open) {
                    holdHoverUntilLeave(e.currentTarget);
                }
                onToggle();
            }}
        >{ARROW(side, open)}</button>
    </div>
);

export default Drawer;
