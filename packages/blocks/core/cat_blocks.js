/**
 * @fileoverview 猫猫帽子积木。
 *
 * Scratch 2020 年愚人节把帽子积木换成了猫头，后来成了 TurboWarp 的一个插件。
 * 这里是**原生实现**：不是在外面钩 Blockly 的原型，而是长在渲染器里，所以猫头和
 * 积木是同一次绘制出来的，没有额外的一遍遍历，也不会和别的插件抢原型。
 *
 * ## 一只猫由什么组成
 *
 * - **耳朵**：帽子那条曲线本身（`START_HAT_PATH`）。换一只猫就是换一条路径，
 *   积木的高度跟着 `START_HAT_HEIGHT` 走，所以下面的积木自动让开。
 * - **脸**：眼睛（睁 / 闭各一对）和嘴，是几个 SVG 子元素，画在积木自己的 `<g>` 里。
 * - **装饰**：最多两张图，盖在脸上面（帽子、头花那些）。
 *
 * ## 性能
 *
 * 三条，缺一条就会拖慢整个工作区：
 *
 * 1. **元素只建一次**。渲染一块积木时如果它已经有脸，就只改属性，不重建 DOM ——
 *    积木每挪一下都会重绘，重建 DOM 的话拖动会肉眼可见地卡。
 * 2. **只有帽子积木有脸**。别的形状连判断都不做（`startHat_` 一个布尔）。
 * 3. **眼睛跟鼠标是一个全局监听 + 一个动画帧**，不是每块积木一个监听。而且
 *    只算**看得见的那些**：工作区外面的、被剔除掉的（见 workspace_svg 的 culling）
 *    直接跳过。超过 {@link Blockly.CatBlocks.EYE_BUDGET} 块就整个关掉跟随 ——
 *    一屏几百个帽子积木时，跟随那点乐趣不值得每帧几百次 DOM 写入。
 *
 * 默认**不开**眼睛跟随：它是这个功能里唯一有持续开销的部分。
 *
 * ## 出处
 *
 * 猫头的轮廓、脸上那几条路径、耳朵的两副姿势，都来自 Scratch 自己那一版
 * （scratch-blocks，BSD-3），TurboWarp 的 cat-blocks 插件也是照这一套做的。
 * 数值照搬是为了**长得一模一样** —— 差几个像素就不是那只猫了。实现是这里自己写的：
 * 长在渲染器里而不是在外面钩原型，见上面「性能」那几条。
 */
'use strict';

goog.provide('Blockly.CatBlocks');

goog.require('Blockly.utils');


/**
 * 当前这只猫。null = 没开，帽子积木照常是那条平滑的曲线。
 * @type {?Object}
 * @private
 */
Blockly.CatBlocks.current_ = null;

/**
 * 原样的帽子，关掉猫猫时要还回去。
 * @private
 */
Blockly.CatBlocks.plain_ = null;

/** 脸上那几个元素都挂在这个键下，跟着积木走。 */
Blockly.CatBlocks.FACE_KEY = 'catFace_';

/**
 * 眼睛跟随最多算多少块积木。
 *
 * 超过就这一帧不跟了 —— 帽子积木多到这个数的时候，屏幕上密密麻麻，眼睛动不动
 * 根本看不出来，而每帧几百次 DOM 写入是实打实的。
 */
Blockly.CatBlocks.EYE_BUDGET = 80;

/** 脸能往鼠标那边偏多远（横向，像素）。纵向是它的 2.5 倍，见 tick_。 */
Blockly.CatBlocks.EYE_RANGE = 2;

/**
 * 有脸的积木。眼睛跟随每帧扫这一份名单。
 * @type {!Array.<!Blockly.BlockSvg>}
 * @private
 */
Blockly.CatBlocks.faced_ = [];

/**
 * 默认那只（Scratch 2020 愚人节那只）。
 *
 * 路径和坐标抄自 Scratch 当年那一版，别改数字 —— 它们和下面脸上那几条路径是
 * 对着画的，动一个就得重新对一遍。
 */
Blockly.CatBlocks.SCRATCH_CAT = {
  id: 'scratch-cat',
  hatHeight: 31,
  hatPath:
    'c2.6,-2.3 5.5,-4.3 8.5,-6.2' +
    'c-1,-12.5 5.3,-23.3 8.4,-24.8c3.7,-1.8 16.5,13.1 18.4,15.4' +
    'c8.4,-1.3 17,-1.3 25.4,0c1.9,-2.3 14.7,-17.2 18.4,-15.4' +
    'c3.1,1.5 9.4,12.3 8.4,24.8c3,1.8 5.9,3.9 8.5,6.1',
  defineHatPath:
    'c0,-7.1 3.7,-13.3 9.3,-16.9c1.7,-7.5 5.4,-13.2 7.6,-14.2' +
    'c2.6,-1.3 10,6 14.6,11.1h33c4.6,-5.1 11.9,-12.4 14.6,-11.1' +
    'c1.9,0.9 4.9,5.2 6.8,11.1c2.6,0,5.2,0,7.8,0',
  face: '#00000099',
  ear: '#ffd5e6',
  images: []
};

/**
 * 脸上那几条固定路径。
 *
 * **一个数都别改。** 这些是 2020 年那只猫的原始数值（Scratch 自己那一版，
 * TurboWarp 的 cat-blocks 也照抄）。眼睛在 29.1 和 59.2 —— 两只眼睛离得很开，
 * 这正是它可爱的地方；挪近一点就变成另一种表情了。嘴是一个「ω」，不是一条弧。
 */
Blockly.CatBlocks.FACE = {
  /** 闭着的左右眼（睁眼时透明度 0）。 */
  closedLeft:
    'M25.2-1.1c0.1,0,0.2,0,0.2,0l8.3-2.1l-7-4.8' +
    'c-0.5-0.3-1.1-0.2-1.4,0.3s-0.2,1.1,0.3,1.4L29-4.1l-4,1' +
    'c-0.5,0.1-0.9,0.7-0.7,1.2C24.3-1.4,24.7-1.1,25.2-1.1z',
  closedRight:
    'M62.4-1.1c-0.1,0-0.2,0-0.2,0l-8.3-2.1l7-4.8' +
    'c0.5-0.3,1.1-0.2,1.4,0.3s0.2,1.1-0.3,1.4l-3.4,2.3l4,1' +
    'c0.5,0.1,0.9,0.7,0.7,1.2C63.2-1.4,62.8-1.1,62.4-1.1z',
  /** 嘴：ω 形。 */
  mouth:
    'M45.6,0.1c-0.9,0-1.7-0.3-2.3-0.9' +
    'c-0.6,0.6-1.3,0.9-2.2,0.9c-0.9,0-1.8-0.3-2.3-0.9c-1-1.1-1.1-2.6-1.1-2.8' +
    'c0-0.5,0.5-1,1-1l0,0c0.6,0,1,0.5,1,1c0,0.4,0.1,1.7,1.4,1.7' +
    'c0.5,0,0.7-0.2,0.8-0.3c0.3-0.3,0.4-1,0.4-1.3c0-0.1,0-0.1,0-0.2' +
    'c0-0.5,0.5-1,1-1l0,0c0.5,0,1,0.4,1,1c0,0,0,0.1,0,0.2' +
    'c0,0.3,0.1,0.9,0.4,1.2C44.8-2.2,45-2,45.5-2s0.7-0.2,0.8-0.3' +
    'c0.3-0.4,0.4-1.1,0.3-1.3c0-0.5,0.4-1,0.9-1.1c0.5,0,1,0.4,1.1,0.9' +
    'c0,0.2,0.1,1.8-0.8,2.8C47.5-0.4,46.8,0.1,45.6,0.1z',
  /** 睁着的眼：两个圆，离得很开。 */
  eyes: [
    {cx: 29.1, cy: -3.3, r: 3.4},
    {cx: 59.2, cy: -3.3, r: 3.4}
  ],
  /**
   * 耳朵内侧那两块（右、左）。
   *
   * 和帽子那条曲线是对着画的：曲线画出耳朵的外缘，这两块填内侧那一小片粉。
   * 换猫只换颜色，不换形状 —— 形状归 `hatPath` 管。
   */
  earRight:
    'M73.1-15.6c1.7-4.2,4.5-9.1,5.8-8.5' +
    'c1.6,0.8,5.4,7.9,5,15.4c0,0.6-0.7,0.7-1.1,0.5c-3-1.6-6.4-2.8-8.6-3.6' +
    'C72.8-12.3,72.4-13.7,73.1-15.6z',
  earLeft:
    'M22.4-15.6c-1.7-4.2-4.5-9.1-5.8-8.5' +
    'c-1.6,0.8-5.4,7.9-5,15.4c0,0.6,0.7,0.7,1.1,0.5c3-1.6,6.4-2.8,8.6-3.6' +
    'C22.8-12.3,23.2-13.7,22.4-15.6z',
  /** 脸的默认颜色：黑色六成透明，压在积木的底色上就是那种暖褐。 */
  ink: '#000000',
  inkOpacity: 0.6
};

/**
 * 耳朵的两副姿势。
 *
 * 摸一下耳朵，那只耳朵会耷拉一下再弹回来 —— 换的是**积木自己那条路径里的一段**：
 * 把 `UP` 那一段替换成 `DOWN`，帽子的轮廓当场就变了。所以这几段字符串必须和
 * {@link Blockly.CatBlocks.SCRATCH_CAT} 的 hatPath 里的子串**一模一样**，
 * 差一个空格就替换不上（替换不上时什么也不会发生，不会出错）。
 *
 * 定义积木（自制积木那个大帽子）的轮廓是另一条路径，所以另有一套。
 */
Blockly.CatBlocks.EARS = {
  left: {
    up: 'c-1,-12.5 5.3,-23.3 8.4,-24.8c3.7,-1.8 16.5,13.1 18.4,15.4',
    down: 'c-5.8,-4.8 -8,-18 -4.9,-19.5c3.7,-1.8 24.5,11.1 31.7,10.1'
  },
  right: {
    up: 'c1.9,-2.3 14.7,-17.2 18.4,-15.4c3.1,1.5 9.4,12.3 8.4,24.8',
    down: 'c7.2,1 28,-11.9 31.7,-10.1c3.1,1.5 0.9,14.7 -4.9,19.5'
  },
  defineLeft: {
    up: 'c0,-7.1 3.7,-13.3 9.3,-16.9c1.7,-7.5 5.4,-13.2 7.6,-14.2c2.6,-1.3 10,6 14.6,11.1',
    down: 'c0,-4.6 1.6,-8.9 4.3,-12.3c-2.4,-5.6 -2.9,-12.4 -0.7,-13.4c2.1,-1 9.6,2.6 17,5.8c2.6,0 6.2,0 10.9,0'
  },
  defineRight: {
    up: 'h33c4.6,-5.1 11.9,-12.4 14.6,-11.1c1.9,0.9 4.9,5.2 6.8,11.1c2.6,0,5.2,0,7.8,0',
    down: 'c0,0 25.6,0 44,0c7.4,-3.2 14.8,-6.8 16.9,-5.8c1.2,0.6 1.6,2.9 1.3,5.8'
  }
};


/**
 * 计算自制积木定义帽的猫头路径。
 *
 * `defineHatPath` 按默认圆角半径 20px 设计（从 (0,0) 画到 (93.7,-20)），
 * 与普通事件帽子的猫头在水平方向完全左对齐。如果主题通过 applyShape 改了
 * `DEFINE_HAT_CORNER_RADIUS`，在开头补一段垂直位移使终点仍落在 y = -dh。
 * @param {!Object} cat 猫的配置。
 * @return {string}
 * @private
 */
Blockly.CatBlocks.defineHatPath_ = function(cat) {
  var base = Blockly.CatBlocks.SCRATCH_CAT;
  var path = cat.defineHatPath || base.defineHatPath;
  var dy = 20 - Blockly.BlockSvg.DEFINE_HAT_CORNER_RADIUS;
  return dy ? ('v ' + dy + ' ' + path) : path;
};


/**
 * 换一只猫，或者关掉（传 null）。
 *
 * 只改渲染用的那几个常量并清掉已经画好的脸；**重画由调用方负责**
 * （`workspace.rerenderAll()`），因为一次换主题往往连颜色、形状一起换，
 * 让它们合成一次重画比这里各自重画一次划算。
 *
 * @param {?Object} cat 猫的配置，见 {@link Blockly.CatBlocks.SCRATCH_CAT}。
 */
Blockly.CatBlocks.set = function(cat) {
  var B = Blockly.BlockSvg;
  if (!Blockly.CatBlocks.plain_) {
    // 头一次开猫猫：把原样的帽子记下来。注意这要在 applyShape 之后读，
    // 所以主题那边的顺序是「先形状后猫猫」。
    Blockly.CatBlocks.plain_ = {
      hatHeight: B.START_HAT_HEIGHT,
      hatPath: B.START_HAT_PATH,
      defineHatPath: B.TOP_LEFT_CORNER_DEFINE_HAT
    };
  }
  var plain = Blockly.CatBlocks.plain_;
  Blockly.CatBlocks.current_ = cat || null;

  if (cat) {
    /*
     * 没给轮廓就用**猫头**那副，不是原来那条平滑的帽子。
     *
     * 「开了猫猫」的意思就是帽子变成猫头；一只猫只需要说自己的装饰图和配色，
     * 轮廓是所有猫共用的。退回 plain 只发生在关掉猫猫的时候（下面那个分支）。
     * 自制积木的定义帽用 defineHatPath 替换 TOP_LEFT_CORNER_DEFINE_HAT，
     * 让猫头从 x = 0 起画，与普通事件帽子积木的猫头水平位置完全左对齐。
     */
    var base = Blockly.CatBlocks.SCRATCH_CAT;
    B.START_HAT_HEIGHT = cat.hatHeight || base.hatHeight;
    B.START_HAT_PATH = cat.hatPath || base.hatPath;
    B.TOP_LEFT_CORNER_DEFINE_HAT = Blockly.CatBlocks.defineHatPath_(cat);
  } else {
    B.START_HAT_HEIGHT = plain.hatHeight;
    B.START_HAT_PATH = plain.hatPath;
    B.TOP_LEFT_CORNER_DEFINE_HAT = plain.defineHatPath;
  }

  // 已经画好的脸全部拆掉：下一次渲染会按新配置重建。
  var faced = Blockly.CatBlocks.faced_;
  for (var i = 0; i < faced.length; i++) {
    Blockly.CatBlocks.removeFace(faced[i]);
  }
  Blockly.CatBlocks.faced_ = [];
};


/**
 * 形状参数（applyShape）重算后同步原样帽子缓存，并维持当前猫头路径不被冲掉。
 */
Blockly.CatBlocks.syncShape = function() {
  var B = Blockly.BlockSvg;
  Blockly.CatBlocks.plain_ = {
    hatHeight: B.START_HAT_HEIGHT,
    hatPath: B.START_HAT_PATH,
    defineHatPath: B.TOP_LEFT_CORNER_DEFINE_HAT
  };
  var cat = Blockly.CatBlocks.current_;
  if (cat) {
    var base = Blockly.CatBlocks.SCRATCH_CAT;
    B.START_HAT_HEIGHT = cat.hatHeight || base.hatHeight;
    B.START_HAT_PATH = cat.hatPath || base.hatPath;
    B.TOP_LEFT_CORNER_DEFINE_HAT = Blockly.CatBlocks.defineHatPath_(cat);
  }
};


/** 现在开着猫猫吗。 */
Blockly.CatBlocks.isOn = function() {
  return !!Blockly.CatBlocks.current_;
};


/**
 * 把一块积木的脸拆掉。
 * @param {!Blockly.BlockSvg} block 积木。
 */
Blockly.CatBlocks.removeFace = function(block) {
  var face = block[Blockly.CatBlocks.FACE_KEY];
  if (!face) {
    return;
  }
  if (face.group && face.group.parentNode) {
    face.group.parentNode.removeChild(face.group);
  }
  block[Blockly.CatBlocks.FACE_KEY] = null;
};


/**
 * 给一块帽子积木画上脸。渲染时调用，见 `renderDraw_`。
 *
 * 已经有脸就只更新，不重建 —— 积木每动一下都会重绘一次。
 * @param {!Blockly.BlockSvg} block 积木。
 */
Blockly.CatBlocks.renderFace = function(block) {
  var cat = Blockly.CatBlocks.current_;
  if (!cat) {
    Blockly.CatBlocks.removeFace(block);
    return;
  }
  var key = Blockly.CatBlocks.FACE_KEY;
  var face = block[key];
  if (!face) {
    face = Blockly.CatBlocks.buildFace_(block, cat);
    block[key] = face;
    Blockly.CatBlocks.faced_.push(block);
  }

  /*
   * 自制积木定义帽（procedures_definition）使用 defineHatPath 从 x = 0 起画，
   * 猫头默认与普通事件帽子积木水平左对齐，无需横向平移；仅在主题调整了
   * DEFINE_HAT_CORNER_RADIUS（!= 20）或 RTL 时按需补偿。
   */
  if (block.type == Blockly.PROCEDURES_DEFINITION_BLOCK_TYPE) {
    var dy = 20 - Blockly.BlockSvg.DEFINE_HAT_CORNER_RADIUS;
    var parts = [];
    if (block.RTL) {
      parts.push('scale(-1 1)');
    }
    if (dy) {
      parts.push('translate(0,' + dy + ')');
    }
    if (parts.length) {
      face.group.setAttribute('transform', parts.join(' '));
    } else if (face.group.hasAttribute('transform')) {
      face.group.removeAttribute('transform');
    }
  } else if (face.group.hasAttribute('transform')) {
    face.group.removeAttribute('transform');
  }

  /*
   * 耳朵内侧的颜色跟着积木自己的描边走还是跟着猫走？跟着猫 —— 一只猫的耳朵在
   * 每个分类下都该是同一个颜色，不然「事件」是黄耳朵、「控制」是橙耳朵。
   */
  if (face.ears) {
    for (var i = 0; i < face.ears.length; i++) {
      face.ears[i].setAttribute('fill', cat.ear || 'none');
    }
  }
};


/**
 * 建一只猫的脸。
 * @param {!Blockly.BlockSvg} block 积木。
 * @param {!Object} cat 猫的配置。
 * @return {!Object} 脸上那几个元素。
 * @private
 */
Blockly.CatBlocks.buildFace_ = function(block, cat) {
  /*
   * 单独一个 `<g>`：整张脸一起加一起删，不用记住每个元素；而且它排在
   * 积木自己的路径**后面**，所以画在上面。
   */
  var group = Blockly.utils.createSvgElement('g',
      {'class': 'blocklyCatFace'}, block.getSvgRoot());
  var face = {group: group};

  var F = Blockly.CatBlocks.FACE;
  var ink = cat.face || F.ink;
  var alpha = cat.face ? 1 : F.inkOpacity;
  var images = cat.images || [];

  /*
   * 图层顺序。
   *
   * 两张图的猫（那一排喵喵）：第一张是猫本体，垫在最底；耳朵内侧和眼睛嘴巴画在它上面；
   * 第二张盖在最上面，帽檐、眼镜这类要压住脸的东西靠的就是它。
   *
   * 一张图的猫（春、水果、古风玉簪这些）：那张图是**配饰**，不是猫本体，所以它压在
   * 耳朵内侧上面 —— 耳朵内侧常常是半透明的（春夏秋都是七成白），在上面会把蔽在耳朵前
   * 的那朵结洗淡。眼睛嘴巴仍在最上面：配饰盖到脸上就成瞎子了。
   */
  var addImage = function(src) {
    var img = Blockly.utils.createSvgElement('image', {
      'x': -1,
      'y': -33,
      'width': 121.75,
      'height': 89.5
    }, group);
    img.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', src);
    img.setAttribute('href', src);
    // 图盖在积木上面，不挡掉指针事件的话点猫头就不是点积木了，拖也拖不动
    img.style.pointerEvents = 'none';
  };
  /** 耳朵内侧。颜色可以是半透明甚至全透明（`#00000000` 就是「不要内侧」）。 */
  var addEars = function() {
    face.ears = [
      Blockly.utils.createSvgElement('path',
          {'d': F.earRight, 'fill': cat.ear || 'none'}, group),
      Blockly.utils.createSvgElement('path',
          {'d': F.earLeft, 'fill': cat.ear || 'none'}, group)
    ];
  };

  if (images.length > 1) {
    addImage(images[0]);
    addEars();
  } else {
    addEars();
    if (images.length) {
      addImage(images[0]);
    }
  }


  /*
   * 眼睛和嘴单独装一个小组。
   *
   * 跟着鼠标转的时候动的是**这个组的 transform**，不是每只眼睛的 cx/cy ——
   * 一块积木每帧只写一次样式，而且整张脸一起偏才是原版那个神态（原版也是这么做的）。
   * 耳朵不在里面：耳朵是长在头上的，不该跟着眼睛飘。
   */
  var inner = Blockly.utils.createSvgElement('g', {}, group);
  face.inner = inner;

  // 闭着的眼睛：平时透明，鼠标移上来眨一下。画在睁眼前面，两者位置是错开的。
  face.closed = [
    Blockly.utils.createSvgElement('path',
        {'d': F.closedLeft, 'fill': ink, 'fill-opacity': 0}, inner),
    Blockly.utils.createSvgElement('path',
        {'d': F.closedRight, 'fill': ink, 'fill-opacity': 0}, inner)
  ];

  // 睁着的眼睛。
  face.eyes = [];
  for (var i = 0; i < F.eyes.length; i++) {
    var e = F.eyes[i];
    face.eyes.push(Blockly.utils.createSvgElement('circle',
        {'cx': e.cx, 'cy': e.cy, 'r': e.r, 'fill': ink, 'fill-opacity': alpha}, inner));
  }

  // 嘴。
  Blockly.utils.createSvgElement('path',
      {'d': F.mouth, 'fill': ink, 'fill-opacity': alpha}, inner);

  // 第二张图盖在脸上面（帽檐、眼镜这些要压住脸的东西）。
  if (images.length > 1) {
    addImage(images[1]);
  }

  face.alpha = alpha;
  Blockly.CatBlocks.bindBlink_(block, face);
  Blockly.CatBlocks.bindEarFlick_(block, face);
  return face;
};


/**
 * 鼠标碰到就眨一下眼。
 *
 * 一块积木一个监听，但只在**建脸的时候**装一次，而且是 `mouseenter`（不是
 * mousemove）—— 它一秒最多响几次，和眼睛跟随那种每帧都算的开销不是一回事，
 * 所以这个不用开关，默认就有。
 *
 * @param {!Blockly.BlockSvg} block 积木。
 * @param {!Object} face 脸上那几个元素。
 * @private
 */
Blockly.CatBlocks.bindBlink_ = function(block, face) {
  var timer = 0;
  face.group.addEventListener('mouseenter', function() {
    if (!face.eyes.length) {
      return;
    }
    clearTimeout(timer);
    for (var i = 0; i < face.eyes.length; i++) {
      face.eyes[i].setAttribute('fill-opacity', 0);
      face.closed[i].setAttribute('fill-opacity', face.alpha);
    }
    // 睁回来。100 毫秒是原版的数，再长就成了困，再短看不见。
    timer = setTimeout(function() {
      for (var j = 0; j < face.eyes.length; j++) {
        face.eyes[j].setAttribute('fill-opacity', face.alpha);
        face.closed[j].setAttribute('fill-opacity', 0);
      }
    }, 100);
  });
};


/**
 * 摸一下耳朵，耳朵耷拉一下。
 *
 * 换的是积木自己那条路径里的一段（见 {@link Blockly.CatBlocks.EARS}），所以耷拉的
 * 是**帽子的轮廓**本身，不是贴一张图上去。同时把那只耳朵的粉色内侧藏掉 ——
 * 耷拉下去之后内侧本来就该看不见了。
 *
 * 50 毫秒后弹回来。和眨眼一样是 `mouseenter`，一秒最多响几次，不用开关。
 *
 * @param {!Blockly.BlockSvg} block 积木。
 * @param {!Object} face 脸上那几个元素。
 * @private
 */
Blockly.CatBlocks.bindEarFlick_ = function(block, face) {
  var E = Blockly.CatBlocks.EARS;
  var isDefine = block.type == Blockly.PROCEDURES_DEFINITION_BLOCK_TYPE;
  var sides = [
    {el: face.ears[0], pose: isDefine ? E.defineRight : E.right},
    {el: face.ears[1], pose: isDefine ? E.defineLeft : E.left}
  ];

  var swap = function(from, to) {
    var path = block.svgPath_ && block.svgPath_.getAttribute('d');
    if (!path || path.indexOf(from) === -1) {
      // 换过形状的主题、或者别的帽子轮廓：找不到那一段就不动，别弄坏积木
      return false;
    }
    block.svgPath_.setAttribute('d', path.split(from).join(to));
    return true;
  };

  for (var i = 0; i < sides.length; i++) {
    (function(side) {
      var timer = 0;
      side.el.addEventListener('mouseenter', function() {
        clearTimeout(timer);
        if (!swap(side.pose.up, side.pose.down)) {
          return;
        }
        side.el.setAttribute('fill-opacity', 0);
        timer = setTimeout(function() {
          swap(side.pose.down, side.pose.up);
          side.el.setAttribute('fill-opacity', 1);
        }, 50);
      });
    }(sides[i]));
  }
};


/* ---------------- 眼睛跟着鼠标 ---------------- */

/** 开着吗。 */
Blockly.CatBlocks.eyesFollow_ = false;

/** 最近一次鼠标位置（视口坐标）。 */
Blockly.CatBlocks.mouse_ = {x: 0, y: 0};

/** 排着的那一帧。 */
Blockly.CatBlocks.frame_ = 0;

/**
 * 眼睛要不要跟着鼠标。
 *
 * 这是这个功能里唯一有持续开销的部分，所以单独一个开关，默认关。
 * @param {boolean} on 开不开。
 */
Blockly.CatBlocks.setEyesFollow = function(on) {
  on = !!on;
  if (on === Blockly.CatBlocks.eyesFollow_) {
    return;
  }
  Blockly.CatBlocks.eyesFollow_ = on;
  if (on) {
    /*
     * 一个监听，挂在 document 上。
     *
     * 不给每块积木挂：一屏一百块帽子积木就是一百个监听，而它们要算的是同一件事
     * （鼠标在哪）。`passive` 是明说不会 preventDefault，浏览器就不用等我们。
     */
    document.addEventListener('mousemove', Blockly.CatBlocks.onMouseMove_,
        {passive: true});
  } else {
    document.removeEventListener('mousemove', Blockly.CatBlocks.onMouseMove_);
    Blockly.CatBlocks.resetEyes_();
  }
};


/**
 * 记下鼠标位置，排一帧去更新。
 *
 * 不在这里直接改 DOM：鼠标事件一秒能来一百多次，而屏幕一秒只画六十次，
 * 多出来的都是白做的。
 * @param {!Event} e 鼠标事件。
 * @private
 */
Blockly.CatBlocks.onMouseMove_ = function(e) {
  Blockly.CatBlocks.mouse_.x = e.clientX;
  Blockly.CatBlocks.mouse_.y = e.clientY;
  if (!Blockly.CatBlocks.frame_) {
    Blockly.CatBlocks.frame_ = requestAnimationFrame(Blockly.CatBlocks.tick_);
  }
};


/**
 * 一帧：把看得见的那些猫的眼珠挪一下。
 * @private
 */
Blockly.CatBlocks.tick_ = function() {
  Blockly.CatBlocks.frame_ = 0;
  var faced = Blockly.CatBlocks.faced_;
  if (!faced.length || !Blockly.CatBlocks.current_) {
    return;
  }

  /*
   * 名单会烂掉：积木删了、工作区关了，都不会有人来打招呼。每帧顺手清一遍
   * （判断依据是它还在不在文档里），比在几十处 dispose 里各记一笔可靠。
   */
  var live = [];
  var budget = Blockly.CatBlocks.EYE_BUDGET;
  var mx = Blockly.CatBlocks.mouse_.x;
  var my = Blockly.CatBlocks.mouse_.y;
  var range = Blockly.CatBlocks.EYE_RANGE;
  var moved = 0;

  for (var i = 0; i < faced.length; i++) {
    var block = faced[i];
    var face = block[Blockly.CatBlocks.FACE_KEY];
    var root = face && face.group;
    if (!root || !root.parentNode || !block.workspace) {
      continue;
    }
    live.push(block);
    if (moved >= budget) {
      continue;
    }

    /*
     * 眼睛在屏幕上的位置。
     *
     * 用 getBoundingClientRect 是因为它把工作区的缩放、滚动、外层面板的位置
     * 一次算全了；这里每帧最多调 budget 次，都在剔除之后（看不见的早就不在
     * 文档里了，上面那一步已经滤掉）。
     */
    var box = root.getBoundingClientRect();
    if (!box.width || box.bottom < 0 || box.top > window.innerHeight ||
        box.right < 0 || box.left > window.innerWidth) {
      continue;
    }
    moved++;

    /*
     * 往鼠标那边偏一点点。
     *
     * 偏移量落在一个**椭圆**上（横 2 竖 5）而不是圆上：脸左右能动的地方比上下多，
     * 圆的话上下会顶到耳朵和积木边上。再乘一个「越远越接近满偏」的系数，
     * 鼠标就在脸上时几乎不动，远了才看向你。
     */
    var scale = box.width / 121.75 || 1;
    var cx = box.left + (43.5 + 1) * scale;
    var cy = box.top + (-3.3 + 33) * scale;
    var dx = (mx - cx) / scale;
    var dy = (my - cy) / scale;
    var theta = Math.atan2(dx, dy);
    var dist = Math.sqrt(dx * dx + dy * dy);
    var pull = dist / (dist + 1);
    var a = range;
    var bAxis = range * 2.5;
    var sin = Math.sin(theta);
    var cos = Math.cos(theta);
    var r = (a * bAxis) / Math.sqrt((bAxis * cos) * (bAxis * cos) + (a * sin) * (a * sin));
    face.inner.style.transform =
        'translate(' + (r * pull * sin).toFixed(2) + 'px,' + (r * pull * cos).toFixed(2) + 'px)';
  }
  Blockly.CatBlocks.faced_ = live;
};


/* ---------------- 导出 ---------------- */

/*
 * 编译之后属性名会被改掉，外面（编辑器那一侧）就调不到了，所以显式导出。
 * 和 `Blockly.BlockSvg['applyShape']` 一个道理。
 */
Blockly.CatBlocks['set'] = Blockly.CatBlocks.set;
Blockly.CatBlocks['isOn'] = Blockly.CatBlocks.isOn;
Blockly.CatBlocks['setEyesFollow'] = Blockly.CatBlocks.setEyesFollow;
Blockly.CatBlocks['SCRATCH_CAT'] = Blockly.CatBlocks.SCRATCH_CAT;


/**
 * 眼珠回正。关掉跟随时调一次。
 * @private
 */
Blockly.CatBlocks.resetEyes_ = function() {
  var faced = Blockly.CatBlocks.faced_;
  for (var i = 0; i < faced.length; i++) {
    var face = faced[i][Blockly.CatBlocks.FACE_KEY];
    if (!face) {
      continue;
    }
    if (face.inner) {
      face.inner.style.transform = '';
    }
  }
};
