/** 长度编辑后保持全览模式；用户缩放过的视口只平移到合法范围，不抢走缩放。 */
export const fitSampleViewport = (
    view: {from: number; to: number}, previousLength: number, length: number
): {from: number; to: number} => {
    const total = Math.max(1, length);
    const span = view.to - view.from;
    const wasOverview = Math.abs(view.from) <= 1 && Math.abs(view.to - previousLength) <= 1;
    if (span < 2 || wasOverview || span >= total) {
        return view.from === 0 && view.to === total ? view : {from: 0, to: total};
    }
    const from = Math.max(0, Math.min(view.from, total - span));
    return from === view.from ? view : {from, to: from + span};
};
