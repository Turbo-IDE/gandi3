import React from 'react';

/**
 * 画布上拖着东西的时候，里面的面板不跟着重画。
 *
 * 拖点、拖图形每动一下都换一份文档，整棵编辑器跟着重渲染：属性栏、图层列表、工具条、
 * 滚动条一帧要十几毫秒，比画布本身贵得多（实测拖锚点时重烤文档约 1ms，其余全是这些
 * 面板），于是点跟不上手。拖动中这些面板上的数也没人看，松手时它们按最终的文档画一次。
 *
 * 开始拖的那一下照常画（`when` 从 false 变 true），之后整段跳过，松手（变回 false）再画。
 * 画布、标尺、舞台同步不在里面，照旧逐帧跟着走。
 */
const Hold = React.memo(
    ({children}: {when: boolean; children: React.ReactNode}) => <>{children}</>,
    (prev, next) => prev.when && next.when
);

export default Hold;
