const tap = require('tap');
const GandiAsyncAssetManager = require('../../src/blocks/gandi_async_asset');

// 「动态资源」积木只许从部署配置的素材站加载图片（storage.projectAssetCDNHost），源码里不写站点。
const makeRuntime = host => ({
    on () {},
    getFormatMessage: () => () => '',
    storage: {projectAssetCDNHost: host, AssetType: {ImageVector: 'vector', ImageBitmap: 'bitmap'}}
});

const fetched = [];
// 只记下去取了什么；取的结果不重要（取不到时积木自己吞掉错误）
global.fetch = url => {
    fetched.push(url);
    return Promise.resolve({arrayBuffer: () => Promise.reject(new Error('offline'))});
};
const quiet = console.error;
console.error = () => {};
tap.teardown(() => {
    console.error = quiet;
});

tap.test('no asset host configured: nothing is fetched', async t => {
    fetched.length = 0;
    const blocks = new GandiAsyncAssetManager(makeRuntime(undefined));
    await t.rejects(blocks.loadCostume('abc.png'));
    await t.rejects(blocks.loadCostume('https://assets.example.com/abc.png'));
    t.same(fetched, []);
});

tap.test('relative names resolve against the configured host', async t => {
    fetched.length = 0;
    const blocks = new GandiAsyncAssetManager(makeRuntime('https://assets.example.com/user_projects_assets'));
    await blocks.loadCostume('user_projects_assets/abc.png');
    t.same(fetched, ['https://assets.example.com/user_projects_assets/abc.png']);
});

tap.test('only images from the configured origin are loaded', async t => {
    fetched.length = 0;
    const blocks = new GandiAsyncAssetManager(makeRuntime('https://assets.example.com/user_projects_assets'));
    await t.rejects(blocks.loadCostume('https://evil.example.com/abc.png'));
    await t.rejects(blocks.loadCostume('https://assets.example.com.evil.com/abc.png'));
    t.same(fetched, []);
    await blocks.loadCostume('https://assets.example.com/other/abc.png');
    t.same(fetched, ['https://assets.example.com/other/abc.png']);
});
