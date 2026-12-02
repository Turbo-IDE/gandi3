// SPDX-License-Identifier: MIT
// 两个场景的测试作品：
//  主场景 A：白底舞台；「屏幕」角色（240×180 的方块造型，另有一张圆形造型给「按造型裁切」用）。
//  关卡二 B：蓝底舞台（#0000ff）；「英雄」角色 = 60×60 的红方块（#ff0000），在 (0, 0)。
// 脚本：
//  A 舞台：绿旗 → 在后台运行场景 B。
//  屏幕：收到广播 show_view → 把我的造型设为场景 B 的画面 [不裁切] [只看画面]
//        收到 show_mask → ……[按造型裁切] [只看画面]；收到 play → 让场景画面 [可以操作]；
//        收到 cam → 镜头 x:100 y:0 缩放:200；收到 restore → 恢复我的造型。
//        当角色被点击 → 变量 screenClicks + 1。
//  英雄：当角色被点击 → heroClicks + 1；当按下空格 → heroKeys + 1；
//        重复执行 → 变量 heroMouseX / heroMouseY = 鼠标的 x / y。
//  B 舞台：当舞台被点击 → stageBClicks + 1。
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const JSZip = require(require.resolve('jszip', {paths: [path.resolve(__dirname, '../../../packages/vm')]}));

const svg = (w, h, body) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">${body}</svg>`;
const assets = {};
const costume = (name, text, cx, cy) => {
    const md5 = crypto.createHash('md5').update(text).digest('hex');
    assets[`${md5}.svg`] = text;
    return {name, assetId: md5, md5ext: `${md5}.svg`, dataFormat: 'svg', rotationCenterX: cx, rotationCenterY: cy};
};
const whiteBg = costume('白底', svg(480, 360, '<rect width="480" height="360" fill="#ffffff"/>'), 240, 180);
const blueBg = costume('蓝底', svg(480, 360, '<rect width="480" height="360" fill="#0000ff"/>'), 240, 180);
const screenBox = costume('方块', svg(240, 180, '<rect width="240" height="180" fill="#888888"/>'), 120, 90);
const screenCircle = costume('圆', svg(240, 180, '<ellipse cx="120" cy="90" rx="90" ry="90" fill="#888888"/>'), 120, 90);
const heroBox = costume('红块', svg(60, 60, '<rect width="60" height="60" fill="#ff0000"/>'), 30, 30);

let n = 0;
const id = p => `${p}${++n}`;
const blocks = {};
const B = (opcode, extra) => {
    const k = id('b');
    blocks[k] = Object.assign({opcode, next: null, parent: null, inputs: {}, fields: {}, shadow: false, topLevel: false}, extra || {});
    return k;
};
const chain = (keys) => {
    for (let i = 0; i < keys.length - 1; i++) {
        blocks[keys[i]].next = keys[i + 1];
        blocks[keys[i + 1]].parent = keys[i];
    }
    blocks[keys[0]].topLevel = true;
    blocks[keys[0]].x = 0;
    blocks[keys[0]].y = n * 10;
    return keys[0];
};
const menu = (opcode, field, value, parent) => B(opcode, {shadow: true, parent, fields: {[field]: [value, null]}});
const take = () => {
    const out = Object.assign({}, blocks);
    for (const k of Object.keys(blocks)) delete blocks[k];
    return out;
};
const whenBroadcast = (name, bid) => B('event_whenbroadcastreceived', {fields: {BROADCAST_OPTION: [name, bid]}});

// ---- A 舞台
const sceneBId = 'scene-b';
{
    const hat = B('event_whenflagclicked');
    const run = B('gandiScene_runScene');
    const m = menu('gandiScene_menu_scenes', 'scenes', sceneBId, run);
    blocks[run].inputs.SCENE = [1, m];
    chain([hat, run]);
}
const stageABlocks = take();

// ---- 屏幕
const showBlock = (mask, input) => {
    const k = B('gandiScene_showSceneAsCostume');
    const s = menu('gandiScene_menu_scenes', 'scenes', sceneBId, k);
    const mk = menu('gandiScene_menu_viewMask', 'viewMask', mask, k);
    const ik = menu('gandiScene_menu_viewInput', 'viewInput', input, k);
    blocks[k].inputs = {SCENE: [1, s], MASK: [1, mk], INPUT: [1, ik]};
    return k;
};
const broadcasts = {bShow: 'show_view', bMask: 'show_mask', bPlay: 'play', bView: 'view', bCam: 'cam', bRestore: 'restore'};
chain([whenBroadcast('show_view', 'bShow'), showBlock('none', 'view')]);
chain([whenBroadcast('show_mask', 'bMask'), showBlock('mask', 'view')]);
{
    const k = B('gandiScene_setSceneViewInput');
    const ik = menu('gandiScene_menu_viewInput', 'viewInput', 'play', k);
    blocks[k].inputs = {INPUT: [1, ik]};
    chain([whenBroadcast('play', 'bPlay'), k]);
}
{
    const k = B('gandiScene_setSceneViewInput');
    const ik = menu('gandiScene_menu_viewInput', 'viewInput', 'view', k);
    blocks[k].inputs = {INPUT: [1, ik]};
    chain([whenBroadcast('view', 'bView'), k]);
}
{
    const k = B('gandiScene_setSceneViewCamera', {inputs: {X: [1, [4, '100']], Y: [1, [4, '0']], ZOOM: [1, [4, '200']]}});
    chain([whenBroadcast('cam', 'bCam'), k]);
}
chain([whenBroadcast('restore', 'bRestore'), B('gandiScene_restoreCostume')]);
chain([B('event_whenthisspriteclicked'), B('data_changevariableby', {inputs: {VALUE: [1, [4, '1']]}, fields: {VARIABLE: ['screenClicks', 'vSC']}})]);
const screenBlocks = take();

// ---- 英雄
chain([B('event_whenthisspriteclicked'), B('data_changevariableby', {inputs: {VALUE: [1, [4, '1']]}, fields: {VARIABLE: ['heroClicks', 'vHC']}})]);
chain([B('event_whenkeypressed', {fields: {KEY_OPTION: ['space', null]}}), B('data_changevariableby', {inputs: {VALUE: [1, [4, '1']]}, fields: {VARIABLE: ['heroKeys', 'vHK']}})]);
{
    const hat = B('event_whenbroadcastreceived', {fields: {BROADCAST_OPTION: ['track', 'bTrack']}});
    const forever = B('control_forever');
    const setX = B('data_setvariableto', {fields: {VARIABLE: ['heroMouseX', 'vMX']}});
    const mx = B('sensing_mousex', {parent: setX});
    blocks[setX].inputs.VALUE = [3, mx, [10, '']];
    const setY = B('data_setvariableto', {fields: {VARIABLE: ['heroMouseY', 'vMY']}});
    const my = B('sensing_mousey', {parent: setY});
    blocks[setY].inputs.VALUE = [3, my, [10, '']];
    const setT = B('data_setvariableto', {fields: {VARIABLE: ['heroTouch', 'vMT']}});
    const touch = B('sensing_touchingobject', {parent: setT});
    const tm = B('sensing_touchingobjectmenu', {shadow: true, parent: touch, fields: {TOUCHINGOBJECTMENU: ['_mouse_', null]}});
    blocks[touch].inputs.TOUCHINGOBJECTMENU = [1, tm];
    blocks[setT].inputs.VALUE = [3, touch, [10, '']];
    blocks[setX].next = setY; blocks[setY].parent = setX;
    blocks[setY].next = setT; blocks[setT].parent = setY;
    blocks[forever].inputs.SUBSTACK = [2, setX];
    blocks[setX].parent = forever;
    chain([hat, forever]);
}
const heroBlocks = take();
// B 舞台：当舞台被点击；绿旗 / 场景开始时让英雄开始追鼠标
chain([B('event_whenstageclicked'), B('data_changevariableby', {inputs: {VALUE: [1, [4, '1']]}, fields: {VARIABLE: ['stageBClicks', 'vSB']}})]);
chain([B('gandiScene_whenSceneStarts'), B('event_broadcast', {inputs: {BROADCAST_INPUT: [1, [11, 'track', 'bTrack']]}})]);
const stageBBlocks = take();

const globals = {vSC: ['screenClicks', 0], vHC: ['heroClicks', 0], vHK: ['heroKeys', 0], vMX: ['heroMouseX', 0],
    vMY: ['heroMouseY', 0], vMT: ['heroTouch', 'false'], vSB: ['stageBClicks', 0]};
const allBroadcasts = Object.assign({bTrack: 'track'}, broadcasts);
const sprite = (name, blocks, costumes, x, y, layer) => ({
    isStage: false, name, variables: {}, lists: {}, broadcasts: {}, blocks, comments: {}, currentCostume: 0,
    costumes, sounds: [], volume: 100, layerOrder: layer, visible: true, x, y, size: 100, direction: 90,
    draggable: false, rotationStyle: 'all around'
});
const stage = (blocks, costume, vars) => ({
    isStage: true, name: 'Stage', variables: vars, lists: {}, broadcasts: vars === globals ? allBroadcasts : {},
    blocks, comments: {}, currentCostume: 0, costumes: [costume], sounds: [], volume: 100, layerOrder: 0,
    tempo: 60, videoTransparency: 50, videoState: 'on', textToSpeechLanguage: null
});

const project = {
    targets: [stage(stageABlocks, whiteBg, globals), sprite('屏幕', screenBlocks, [screenBox, screenCircle], 0, 0, 1)],
    scenes: [
        {id: 'scene-a', name: '主场景'},
        {id: sceneBId, name: '关卡二', targets: [stage(stageBBlocks, blueBg, {}), sprite('英雄', heroBlocks, [heroBox], 0, 0, 1)], monitors: []}
    ],
    entryScene: 'scene-a',
    currentScene: 'scene-a',
    monitors: [],
    extensions: ['gandiScene'],
    meta: {semver: '3.0.0', vm: '0.2.0', agent: '', gandiScenes: 1}
};

const zip = new JSZip();
zip.file('project.json', JSON.stringify(project));
for (const [name, text] of Object.entries(assets)) zip.file(name, text);
zip.generateAsync({type: 'nodebuffer'}).then(buf => {
    fs.writeFileSync(path.join(__dirname, 'two-scenes.sb3'), buf);
    console.log('wrote', buf.length);
});
