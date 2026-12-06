const num = (defaultValue = 0) => ({type: 'number', defaultValue});
const str = (menu, defaultValue) => ({type: 'string', menu, ...(defaultValue === undefined ? {} : {defaultValue})});
const options = rows => rows.map(([value, text]) => ({value, text}));

const FOLLOW = [['follow', '跟随'], ['unfollow', '不跟随']];
const ALGORITHMS = [['hardFollow', '直接跟随'], ['linear', '平滑跟随'], ['soft', '柔和跟随']];
const BOUNDARIES = [['top', '上'], ['bottom', '下'], ['left', '左'], ['right', '右']];
const EDGE_MODES = [['view', '视野'], ['map', '地图'], ['off', '关闭']];
const CURVES = [['linear', '匀速'], ['easeIn', '渐快'], ['easeOut', '渐慢'], ['easeInOut', '渐快渐慢']];

export const cameraBlocks = ext => {
    const T = ext.text;
    const cmd = (opcode, text, arguments_ = {}, extra = {}) => ({
        opcode, blockType: 'command', text: T(text), arguments: arguments_, ...extra
    });
    const rep = (opcode, text, arguments_ = {}) => ({
        opcode, blockType: 'reporter', text: T(text), arguments: arguments_, disableMonitor: true
    });
    const boo = (opcode, text, arguments_ = {}) => ({
        opcode, blockType: 'Boolean', text: T(text), arguments: arguments_, disableMonitor: true
    });
    const items = options;

    return {
        blocks: [
            cmd('setCanvasFollowing', '设置当前角色画布 [MODE]', {MODE: str('canvasMode', 'follow')}),
            cmd('setPenFollowing', '让画笔 [FOLLOW] 跟随相机', {FOLLOW: str('follow', 'follow')}),
            cmd('setFixedOneSprite', '让角色 [SPRITE] [FOLLOW] 相机', {SPRITE: str('sprites', '__myself__'), FOLLOW: str('follow', 'unfollow')}),
            cmd('setFixedSprite', '让文件夹 [FOLDER] [FOLLOW] 相机', {FOLDER: str('folders'), FOLLOW: str('follow', 'unfollow')}),
            cmd('setBubbleFixMode', '设置对话框修正模式 [MODE]', {MODE: str('edgeMode', 'view')}),
            cmd('setTouchingEdgeFixMode', '设置碰到边缘修正模式 [MODE]', {MODE: str('edgeMode', 'view')}),
            cmd('setOnEdgeBounceFixMode', '设置碰到边缘反弹修正模式 [MODE]', {MODE: str('edgeMode', 'view')}),
            cmd('moveSteps', '相机沿方向移动 [VAL] 步', {VAL: num(10)}),
            cmd('rotateCW', '相机顺时针旋转 [VAL] 度', {VAL: num(15)}),
            cmd('rotateCCW', '相机逆时针旋转 [VAL] 度', {VAL: num(15)}),
            cmd('setBoth', '将相机位置设为 x: [X] y: [Y]', {X: num(), Y: num()}),
            cmd('setDirection', '将相机方向设为 [VAL]', {VAL: num(90)}),
            cmd('changeX', '将相机 x 增加 [VAL]', {VAL: num(10)}),
            cmd('setX', '将相机 x 设为 [VAL]', {VAL: num()}),
            cmd('changeY', '将相机 y 增加 [VAL]', {VAL: num(10)}),
            cmd('setY', '将相机 y 设为 [VAL]', {VAL: num()}),
            rep('getX', '相机 x'),
            rep('getY', '相机 y'),
            rep('getMouseXInMap', '地图中的鼠标 x'),
            rep('getMouseYInMap', '地图中的鼠标 y'),
            cmd('setBoundaries', '设置地图边界：上 [T] 下 [B] 左 [L] 右 [R]', {
                T: num(180), B: num(-180), L: num(-240), R: num(240)
            }),
            cmd('setBoundary', '设置地图 [TYPE] 边界为 [COORD]', {TYPE: str('boundary', 'top'), COORD: num()}),
            cmd('removeBoundary', '移除地图 [TYPE] 边界', {TYPE: str('boundary', 'top')}),
            rep('getBoundary', '[OBJECT] 的 [TYPE] 边界', {OBJECT: str('boundaryObject', 'map'), TYPE: str('boundary', 'top')}),
            cmd('setLimitedByBoundary', '让角色 [SPRITE] 受地图边界限制 [TYPE]', {
                SPRITE: str('sprites', '__myself__'), TYPE: str('switch', 'on')
            }),
            boo('isTouchingBounds', '角色 [SPRITE] 碰到 [OBJECT] 边界？', {
                SPRITE: str('sprites', '__myself__'), OBJECT: str('boundaryObject', 'map')
            }),
            boo('isOutOfBounds', '角色 [SPRITE] 超出 [OBJECT]？', {
                SPRITE: str('sprites', '__myself__'), OBJECT: str('boundaryObject', 'map')
            }),
            boo('isCoordOutOfBounds', '坐标 x: [X] y: [Y] 超出 [OBJECT]？', {
                X: num(), Y: num(), OBJECT: str('boundaryObject', 'map')
            }),
            rep('getDirection', '相机方向'),
            cmd('changeZoom', '将相机缩放增加 [VAL]', {VAL: num(10)}),
            cmd('setZoom', '将相机缩放设为 [VAL] %', {VAL: num(100)}),
            rep('getZoom', '相机缩放'),
            cmd('setCol', '将背景颜色设为 [VAL]', {VAL: {type: 'color', defaultValue: '#ffffff'}}),
            rep('getCol', '背景颜色'),
            cmd('moveTo', '在 [T] 秒内以 [CURVE] 移动相机到 x: [X] y: [Y] 缩放 [Z]%', {
                T: num(1), CURVE: str('curves', 'linear'), X: num(), Y: num(), Z: num(100)
            }),
            cmd('cameraAutoFollow', '相机跟随 [SPRITE] 偏移 x: [X] y: [Y] 模式 [ALG]', {
                SPRITE: str('sprites', '__myself__'), X: num(), Y: num(), ALG: str('algorithms', 'hardFollow')
            }),
            cmd('stopTween', '停止相机移动'),
            cmd('spriteMotion', '在 [T] 秒内以 [CURVE] 移动角色 [SPRITE] 到 x: [X] y: [Y] 并缩放相机 [Z]%', {
                T: num(1), CURVE: str('curves', 'linear'), SPRITE: str('sprites', '__myself__'), X: num(), Y: num(), Z: num(100)
            }),
            cmd('changeFolderXY', '将文件夹 [FOLDER] 中角色的 x 增加 [X] y 增加 [Y]', {
                FOLDER: str('folders'), X: num(), Y: num()
            }),
            cmd('setFolderVisibility', '将文件夹 [FOLDER] 设为 [VISIBILITY]', {
                FOLDER: str('folders'), VISIBILITY: str('visibility', 'show')
            }),
            cmd('setFolderEffect', '将文件夹 [FOLDER] 的 [EFFECT] 特效设为 [VALUE]', {
                FOLDER: str('folders'), EFFECT: str('effects', 'ghost'), VALUE: num()
            }),
            cmd('changeFolderEffect', '将文件夹 [FOLDER] 的 [EFFECT] 特效增加 [VALUE]', {
                FOLDER: str('folders'), EFFECT: str('effects', 'ghost'), VALUE: num(10)
            }),
            cmd('clearFolderEffects', '清除文件夹 [FOLDER] 的图形特效', {FOLDER: str('folders')})
        ],
        menus: {
            follow: {items: items(FOLLOW)},
            canvasMode: {items: items([['follow', '跟随相机'], ['unfollow', '不跟随相机']])},
            edgeMode: {items: items(EDGE_MODES)},
            boundary: {items: items(BOUNDARIES)},
            boundaryObject: {items: items([['map', '地图'], ['camera', '视野']])},
            switch: {items: items([['on', '是'], ['off', '否']])},
            curves: {items: items(CURVES)},
            algorithms: {items: items(ALGORITHMS)},
            sprites: {acceptReporters: true, items: 'spriteMenu'},
            folders: {acceptReporters: true, items: 'folderMenu'},
            visibility: {items: items([['show', '显示'], ['hide', '隐藏']])},
            effects: {items: items(['color', 'fisheye', 'whirl', 'pixelate', 'mosaic', 'brightness', 'ghost']
                .map(value => [value, value]))}
        }
    };
};
