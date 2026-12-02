// 图层管理器开着时，瓦片地图的跟随层（第二层起）接在本体后面画，不自己参与排序（LayerFolder.getItemsAndSeparators）。
const tap = require('tap');
const LayerFolder = require('../../src/LayerFolder.js');

const makeRenderer = () => {
    const all = [];
    const renderer = {
        _allDrawables: all,
        getDrawableLayerFolder: id => all[id]._layerFolder,
        setDrawableLayerFolder: (id, folder) => {
            all[id]._layerFolder = folder;
        },
        getDrawableLayerIndex: id => all[id]._layerIndex,
        setDrawableLayerIndex: (id, idx) => {
            all[id]._layerIndex = idx;
            if (all[id]._layerFolder) all[id]._layerFolder.setOrderDirty(true);
        }
    };
    for (let id = 0; id < 10; id++) {
        all[id] = {_id: id, _layerFolder: null, _layerIndex: 0, _leader: null, _followers: null};
    }
    return renderer;
};

const follow = (renderer, followerID, leaderID) => {
    const follower = renderer._allDrawables[followerID];
    const leader = renderer._allDrawables[leaderID];
    if (leader._followers === null) leader._followers = [];
    leader._followers.push(follower);
    follower._leader = leader;
};

tap.test('跟随层接在本体后面，按跟随的先后', t => {
    const renderer = makeRenderer();
    const root = new LayerFolder('__ROOT_FOLDER__', renderer, true);
    const background = new LayerFolder('背景层', renderer);
    const normal = new LayerFolder('默认层', renderer);
    root.add(background);
    root.add(normal);
    background.layerIndex = 0;
    normal.layerIndex = 1;
    // 1 是地图本体，5、6、7 是它的第二到第四层；2、3 是别的角色
    for (const id of [5, 2, 6, 3, 7]) normal.add(id);
    background.add(1);
    follow(renderer, 5, 1);
    follow(renderer, 6, 1);
    follow(renderer, 7, 1);
    renderer.setDrawableLayerIndex(2, 3);
    renderer.setDrawableLayerIndex(3, -1);
    LayerFolder.sortAllDirtyFolders(1, true);
    const [list] = root.getItemsAndSeparators([], null, 1);
    t.same(list, [1, 5, 6, 7, 3, 2]);
    t.end();
});

tap.test('跟随层不会出现两次，本体在哪个文件夹它们就在哪', t => {
    const renderer = makeRenderer();
    const root = new LayerFolder('__ROOT_FOLDER__', renderer, true);
    for (const id of [4, 8, 9]) root.add(id);
    follow(renderer, 9, 8);
    renderer.setDrawableLayerIndex(9, -5);
    renderer.setDrawableLayerIndex(4, 2);
    LayerFolder.sortAllDirtyFolders(1, true);
    const [list] = root.getItemsAndSeparators([], null, 1);
    t.same(list, [8, 9, 4]);
    t.end();
});
