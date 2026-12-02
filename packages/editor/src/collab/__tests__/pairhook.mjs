export default ({vmB}) => {
    const tB = vmB.runtime.targets.find(x => x.isOriginal && !x.isStage);
    console.log('B before start', tB.getCostumes().map(c => c.name).join());
    const orig = tB.addCostume.bind(tB);
    tB.addCostume = (c, i, r, o) => {
        console.log('B addCostume', c.name, i, o);
        return orig(c, i, r, o);
    };
    const del = tB.deleteCostume.bind(tB);
    tB.deleteCostume = (i, r, o) => {
        console.log('B deleteCostume', i, o);
        return del(i, r, o);
    };
};
