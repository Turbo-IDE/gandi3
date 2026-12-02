import React from 'react';
import {CAT_CANVAS, type Cat} from './cats';

/**
 * 一只猫的小样。
 *
 * 画的是**和积木库同一套几何**（`gandi-blocks/core/cat_blocks.js` 里那几条路径），
 * 所以挑猫的时候看到的就是待会儿积木上的样子。两边的数字必须一致，改一边就要
 * 改另一边 —— 这是有意的重复：为了一张小样去实例化一个 Blockly 工作区，代价比
 * 抄二十行路径大得多。
 *
 * 坐标系就是积木自己的：原点在积木左上角，帽子往上长（y 是负的）。
 *
 * **一个数都别改。** 眼睛在 29.1 和 59.2，离得很开；嘴是一个「ω」。这是 2020 年
 * 那只猫的原始数值，挪一点就不是那个表情了。
 */

const EYES = [
    {cx: 29.1, cy: -3.3, r: 3.4},
    {cx: 59.2, cy: -3.3, r: 3.4}
];

const MOUTH =
    'M45.6,0.1c-0.9,0-1.7-0.3-2.3-0.9' +
    'c-0.6,0.6-1.3,0.9-2.2,0.9c-0.9,0-1.8-0.3-2.3-0.9c-1-1.1-1.1-2.6-1.1-2.8' +
    'c0-0.5,0.5-1,1-1l0,0c0.6,0,1,0.5,1,1c0,0.4,0.1,1.7,1.4,1.7' +
    'c0.5,0,0.7-0.2,0.8-0.3c0.3-0.3,0.4-1,0.4-1.3c0-0.1,0-0.1,0-0.2' +
    'c0-0.5,0.5-1,1-1l0,0c0.5,0,1,0.4,1,1c0,0,0,0.1,0,0.2' +
    'c0,0.3,0.1,0.9,0.4,1.2C44.8-2.2,45-2,45.5-2s0.7-0.2,0.8-0.3' +
    'c0.3-0.4,0.4-1.1,0.3-1.3c0-0.5,0.4-1,0.9-1.1c0.5,0,1,0.4,1.1,0.9' +
    'c0,0.2,0.1,1.8-0.8,2.8C47.5-0.4,46.8,0.1,45.6,0.1z';

const EAR_RIGHT =
    'M73.1-15.6c1.7-4.2,4.5-9.1,5.8-8.5' +
    'c1.6,0.8,5.4,7.9,5,15.4c0,0.6-0.7,0.7-1.1,0.5c-3-1.6-6.4-2.8-8.6-3.6' +
    'C72.8-12.3,72.4-13.7,73.1-15.6z';

const EAR_LEFT =
    'M22.4-15.6c-1.7-4.2-4.5-9.1-5.8-8.5' +
    'c-1.6,0.8-5.4,7.9-5,15.4c0,0.6,0.7,0.7,1.1,0.5c3-1.6,6.4-2.8,8.6-3.6' +
    'C22.8-12.3,23.2-13.7,22.4-15.6z';

const HAT_PATH =
    'c2.6,-2.3 5.5,-4.3 8.5,-6.2' +
    'c-1,-12.5 5.3,-23.3 8.4,-24.8c3.7,-1.8 16.5,13.1 18.4,15.4' +
    'c8.4,-1.3 17,-1.3 25.4,0c1.9,-2.3 14.7,-17.2 18.4,-15.4' +
    'c3.1,1.5 9.4,12.3 8.4,24.8c3,1.8 5.9,3.9 8.5,6.1';

/** 积木的宽度：帽子那条曲线就是照这个宽度画的。 */
const BODY_WIDTH = 96;
/** 小样里露出多少积木身子 —— 露一点才看得出这是顶在积木上的。 */
const BODY_HEIGHT = 10;

const CatThumb: React.FC<{
    cat: Cat;
    /** 积木的颜色。不给就用事件类的橙黄（帽子积木多半是事件）。 */
    colour?: string;
    /** 小样多宽（像素），高度按比例。 */
    width?: number;
}> = ({cat, colour = '#ffbf00', width = 84}) => {
    const view = {x: -2, y: -36, w: BODY_WIDTH + 4, h: 36 + BODY_HEIGHT};
    const ink = cat.face || '#000000';
    const alpha = cat.face ? 1 : 0.6;
    const ear = cat.ear || 'none';
    const [under, over] = [cat.images[0], cat.images[1]];

    /* 图层顺序和积木库一致，见 cat_blocks 里 buildFace_ 的说明。 */
    const image = (src: string): React.ReactElement => (
        <image
            key={src}
            href={src}
            x={CAT_CANVAS.offsetX}
            y={CAT_CANVAS.offsetY}
            width={CAT_CANVAS.width}
            height={CAT_CANVAS.height}
        />
    );

    return (
        <svg
            className="tp-cat-thumb"
            viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
            width={width}
            height={width * view.h / view.w}
            aria-hidden="true"
        >
            {/* 积木本体 + 帽子：一条路径，和积木库画的是同一条 */}
            <path
                d={`M0,0 ${cat.hatPath ?? HAT_PATH} L${BODY_WIDTH},${BODY_HEIGHT} L0,${BODY_HEIGHT} Z`}
                fill={colour}
            />
            {over ? image(under) : null}
            <path d={EAR_RIGHT} fill={ear} />
            <path d={EAR_LEFT} fill={ear} />
            {over ? null : (under ? image(under) : null)}
            {EYES.map(e => (
                <circle key={e.cx} cx={e.cx} cy={e.cy} r={e.r} fill={ink} fillOpacity={alpha} />
            ))}
            <path d={MOUTH} fill={ink} fillOpacity={alpha} />
            {over ? image(over) : null}
        </svg>
    );
};

export default CatThumb;
