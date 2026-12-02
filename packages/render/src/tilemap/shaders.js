/*
 * 地图层的着色器（GLSL ES 3.00，要 WebGL 2）。
 *
 * 顶点着色器把「块内第几列第几行 + 瓦片号」变成四个角：瓦片在图集里的矩形、绘制原点、
 * 动画帧数都从瓦片表（整数纹理）里查，所以实例缓冲里一格只要 8 字节，动画和大瓦片不用动缓冲。
 * 瓦片表一块三个纹素：图集里的矩形、原点和动画、原图上的矩形（取法线贴图用）。
 *
 * 格子摆在哪儿由 u_basis 定：正交是「列 × 格宽、行 × 格高」，等距是压成菱形的那两个方向。
 *
 * 位置先算成地图坐标（单位，y 向下），再换成皮肤那个单位方块里的坐标，交给和角色同一个
 * 模型矩阵 —— 这样角色的位置、方向、大小、旋转中心对地图层的作用和对造型一模一样，
 * 「碰到」那条路用的逆矩阵也对得上。
 */

const vertex = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in uvec4 a_cell;
layout(location = 2) in uint a_tile;

uniform usampler2D u_table;
uniform mat4 u_projectionMatrix;
uniform mat4 u_modelMatrix;
uniform vec4 u_rect;
// 这一块左上角那一格是第几列第几行
uniform vec2 u_chunk;
// 格子 → 画面：两列分别是「往右一列」「往下一行」在画面上挪多少
uniform mat2 u_basis;
// 这一格的图从哪儿画起，相对格子的原点（等距：菱形外接框的左上角；高出格子的图底边对齐）
uniform vec2 u_anchor;
// 交错等距、六边形：奇数行往右错这么多
uniform float u_stagger;
uniform vec2 u_unit;
uniform vec2 u_atlasSize;
uniform float u_time;
// 逐格染色的调色板：a_cell.w 是染色号，0 号是白
uniform vec4 u_palette[128];

// 图块集原图的大小，像素（法线贴图按原图上的位置取）
uniform vec2 u_sheetSize;

out vec2 v_uv;
out vec4 v_cellTint;
// 这一点在图块集原图上的位置（0–1），和这一格的翻转：法线的方向要跟着翻
out vec2 v_sheetUv;
// w：这块瓦片是立着的（挡光算「物体」，或者比一格高）
flat out vec4 v_flip;
// 这一格脚下那一点在画面上的位置（0–1）：立着的瓦片整块按这一点的光算
flat out vec2 v_footUv;

ivec4 tableAt(int tile, int which) {
    return ivec4(texelFetch(u_table, ivec2(((tile & 127) * 3) + which, tile >> 7), 0));
}

// 错开播放时这一格的起始相位（0–1）：只看地图上的整数坐标。和 TileAtlas.js、scratch-vm 的
// engine/tilemap/frames.js 里的 cellPhase 逐位相同，改一处要改三处。
float cellPhase(ivec2 cell) {
    uint h = (uint(cell.x) * 0x9E3779B1u) ^ (uint(cell.y) * 0x85EBCA77u);
    h ^= h >> 15u;
    h *= 0x2C1B3C6Du;
    h ^= h >> 12u;
    return float(h >> 8u) / 16777216.0;
}

void main() {
    int tile = int(a_tile);
    ivec4 meta = tableAt(tile, 1);
    // 动画：帧是连着的几块瓦片，按时间往后数
    // 帧数在低 8 位，帧距（下一帧往后数第几块）在高 8 位
    int frames = meta.z & 255;
    int stride = max(meta.z >> 8, 1);
    ivec4 extra = tableAt(tile, 2);
    int frame = 0;
    if (frames > 1) {
        float t = u_time / float(max(meta.w, 1));
        // 错开播放：每格从不同的帧起
        if ((extra.z & 4) != 0) t += cellPhase(ivec2(floor(u_chunk + 0.5)) + ivec2(a_cell.xy)) * float(frames);
        frame = int(mod(floor(t), float(frames)));
    }
    // 大瓦片的动画（二维排列）：帧在瓦片表末尾的虚拟表项里，从 extra.w 起；0 是按帧距往后数
    int entry = extra.w > 0 ? extra.w + frame : tile + frame * stride;
    ivec4 region = tableAt(entry, 0);
    vec2 size = vec2(region.zw);

    vec2 c = a_corner;
    if ((a_cell.z & 4u) != 0u) c = c.yx;
    if ((a_cell.z & 1u) != 0u) c.x = 1.0 - c.x;
    if ((a_cell.z & 2u) != 0u) c.y = 1.0 - c.y;
    v_uv = (vec2(region.xy) + c * size) / u_atlasSize;
    ivec4 sheet = tableAt(entry, 2);
    v_sheetUv = (vec2(sheet.xy) + c * size) / max(u_sheetSize, vec2(1.0));
    v_flip = vec4((a_cell.z & 1u) != 0u ? -1.0 : 1.0, (a_cell.z & 2u) != 0u ? -1.0 : 1.0,
        (a_cell.z & 4u) != 0u ? 1.0 : 0.0,
        float(extra.z & 1));
    // 第 2 位：它是一堵立着的墙，光取墙根前面（朝着看的人那一边）的地面
    float footRow = (extra.z & 2) != 0 ? 1.15 : 0.85;
    v_cellTint = u_palette[int(a_cell.w) & 127];

    // 地图坐标，单位，y 向下
    vec2 pos = u_basis * (u_chunk + vec2(a_cell.xy)) + u_anchor + (vec2(meta.xy - 32768) + a_corner * size) * u_unit;
    // 一块是 32 行，块的起始行总是偶数：块内的行号是奇是偶就是地图上的
    pos.x += float(a_cell.y & 1u) * u_stagger;
    // 皮肤的单位方块：x 是翻过来的，和角色那张四边形同一个约定
    vec2 q = vec2(0.5 - (pos.x - u_rect.x) / u_rect.z, (pos.y - u_rect.y) / u_rect.w - 0.5);
    gl_Position = u_projectionMatrix * u_modelMatrix * vec4(q, 0.0, 1.0);
    // 脚下：这一格靠下的正中间（落在它自己挡光的那块底座里，自己的影子不盖这儿）；墙取墙根外面一点
    vec2 foot = u_basis * (u_chunk + vec2(a_cell.xy) + vec2(0.5, footRow));
    foot.x += float(a_cell.y & 1u) * u_stagger;
    vec4 at = u_projectionMatrix * u_modelMatrix *
        vec4(0.5 - (foot.x - u_rect.x) / u_rect.z, (foot.y - u_rect.y) / u_rect.w - 0.5, 0.0, 1.0);
    v_footUv = at.xy / at.w * 0.5 + 0.5;
}
`;

/** 受光的片元里法线贴图要的那几样。 */
const normalUniforms = `
// 图块集那张造型的法线贴图，和它起多大作用（0 是没有，这时不取它）
uniform sampler2D u_normalMap;
uniform float u_normalOn;
uniform float u_normalFlip;
// xyz：各盏灯「亮度 × 朝灯的方向」加起来；w：亮度加起来
uniform sampler2D u_litDir;
uniform vec3 u_litSunDir;
uniform float u_litSpecular;
// 斜俯视：立着的东西按脚下那块地的亮度算
uniform float u_upright;
`;

/**
 * 受光。地图是躺在地上的面：墙的影子在光照图的颜色里，立着的东西（设成「物体」的瓦片、别的角色）
 * 的影子在它的透明度通道里，两样都收，和角色着色器里「躺在面上」的那一种算法一样。
 * 立着的瓦片（树、柱子）：斜俯视里整块按脚下那一点的光算——树冠离灯远，但它长在亮处就该是亮的；
 * 脚下那一点在它自己的底座里，自己的影子不盖那儿，别的东西的影子照收。别的视角里它只收墙的影子。
 * 没有法线贴图：这一点收到多少光就亮多少。有：表面朝着灯的更亮、背着灯的更暗。
 */
const normalLighting = `
    {
        bool standing = v_flip.w > 0.5;
        bool upright = standing && u_upright > 0.5;
        vec2 uv = upright ? clamp(v_footUv, 0.0, 1.0) : gl_FragCoord.xy / u_litViewport;
        vec4 kept = LIT_TEXTURE(u_litLight, uv);
        float keptLum = dot(kept.rgb, vec3(0.2126, 0.7152, 0.0722));
        vec3 local = standing && !upright ? kept.rgb : kept.rgb * clamp(kept.a / max(keptLum, 1e-4), 0.0, 1.0);
        float sunSeen = 1.0;
        if (u_litSunShadow > 0.5) {
            vec4 hidden = clamp(LIT_TEXTURE(u_litSunMask, uv), 0.0, 1.0);
            sunSeen = standing && !upright ? 1.0 - hidden.r : (1.0 - hidden.r) * (1.0 - hidden.b) * (1.0 - hidden.g);
        }
        vec3 sun = u_litSun * sunSeen;
        vec3 shaded;
        if (u_normalOn > 0.001) {
            vec3 map = texture(u_normalMap, v_sheetUv).rgb * 2.0 - 1.0;
            // 这一格翻过、转过，法线跟着：先翻再对调（和取像素的次序相反）
            vec2 bend = vec2(map.x, map.y * u_normalFlip);
            if (v_flip.z > 0.5) bend = vec2(bend.y, bend.x);
            bend *= vec2(v_flip.x, v_flip.y) * u_normalOn;
            vec3 normal = normalize(vec3(bend, max(map.z, 0.05)));
            vec4 toward = LIT_TEXTURE(u_litDir, uv);
            float reach = length(toward.xyz);
            vec3 L = reach > 1e-4 ? toward.xyz / reach : vec3(0.0, 0.0, 1.0);
            // 一盏灯说了算的地方是 1，四面八方的光抵消了的地方趋向 0
            float focus = clamp(reach / max(toward.w, 1e-4), 0.0, 1.0);
            float facing = min(max(dot(normal, L), 0.0) / max(L.z, 0.3), 2.2);
            float shade = mix(1.0, facing, focus);
            float edge = 1.0 - normal.z;
            float sheen = pow(max(dot(normal, normalize(L + vec3(0.0, 0.0, 1.0))), 0.0), 24.0) *
                edge * focus * u_litSpecular;
            float sunFacing = min(max(dot(normal, u_litSunDir), 0.0) / max(u_litSunDir.z, 0.3), 2.2);
            float sunSheen = pow(max(dot(normal, normalize(u_litSunDir + vec3(0.0, 0.0, 1.0))), 0.0), 24.0) *
                edge * u_litSpecular;
            shaded = colour.rgb * (u_litAmbient + sun * sunFacing + local * shade) +
                (local * sheen + sun * sunSheen) * colour.a;
        } else {
            shaded = colour.rgb * (u_litAmbient + sun + local);
        }
        colour.rgb = mix(colour.rgb, shaded, u_receive);
    }
`;

/**
 * @param {boolean} lit 受不受光（开着光照的主绘制）。
 * @param {string} receiver 光照管线给的那段受光 GLSL。
 * @returns {string} 片元着色器。
 */
const fragment = (lit, receiver) => `#version 300 es
precision mediump float;

uniform sampler2D u_atlas;
uniform vec4 u_tint;
uniform float u_ghost;
uniform float u_brightness;
uniform float u_color;
uniform int u_mode;
uniform vec4 u_silhouetteColor;
uniform vec3 u_colorMask;
uniform float u_colorMaskTolerance;
${lit ? `uniform float u_receive;\n${receiver}\n${normalUniforms}` : ''}

in vec2 v_uv;
in vec4 v_cellTint;
in vec2 v_sheetUv;
flat in vec4 v_flip;
flat in vec2 v_footUv;
out vec4 fragColor;

const float epsilon = 1e-3;

// 和角色着色器同一套色相换算（sprite.frag）
vec3 convertRGB2HSV(vec3 rgb) {
    const vec4 hueOffsets = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
    vec4 temp1 = rgb.b > rgb.g ? vec4(rgb.bg, hueOffsets.wz) : vec4(rgb.gb, hueOffsets.xy);
    vec4 temp2 = rgb.r > temp1.x ? vec4(rgb.r, temp1.yzx) : vec4(temp1.xyw, rgb.r);
    float m = min(temp2.y, temp2.w);
    float C = temp2.x - m;
    float V = temp2.x;
    return vec3(abs(temp2.z + (temp2.w - temp2.y) / (6.0 * C + epsilon)), C / (temp2.x + epsilon), V);
}

vec3 convertHue2RGB(float hue) {
    float r = abs(hue * 6.0 - 3.0) - 1.0;
    float g = 2.0 - abs(hue * 6.0 - 2.0);
    float b = 2.0 - abs(hue * 6.0 - 4.0);
    return clamp(vec3(r, g, b), 0.0, 1.0);
}

vec3 convertHSV2RGB(vec3 hsv) {
    vec3 rgb = convertHue2RGB(hsv.x);
    float c = hsv.z * hsv.y;
    return rgb * c + hsv.z - c;
}

void main() {
    vec4 colour = texture(u_atlas, v_uv);
    if (colour.a == 0.0) discard;

    if (u_mode == 1) {
        // 剪影：有像素的地方一律是这个颜色
        fragColor = u_silhouetteColor;
        return;
    }

    // 层的染色和这一格自己的染色乘在一起
    vec4 tint = u_tint * v_cellTint;
    bool tinted = tint.rgb != vec3(1.0);
    if (u_color != 0.0 || u_brightness != 0.0 || tinted) {
        colour.rgb = clamp(colour.rgb / (colour.a + epsilon), 0.0, 1.0);
        if (u_color != 0.0) {
            vec3 hsv = convertRGB2HSV(colour.rgb);
            const float minLightness = 0.11 / 2.0;
            const float minSaturation = 0.09;
            if (hsv.z < minLightness) hsv = vec3(0.0, 1.0, minLightness);
            else if (hsv.y < minSaturation) hsv = vec3(0.0, minSaturation, hsv.z);
            hsv.x = mod(hsv.x + u_color, 1.0);
            if (hsv.x < 0.0) hsv.x += 1.0;
            colour.rgb = convertHSV2RGB(hsv);
        }
        if (u_brightness != 0.0) colour.rgb = clamp(colour.rgb + vec3(u_brightness), vec3(0.0), vec3(1.0));
        if (tinted) colour.rgb *= tint.rgb;
        colour.rgb *= colour.a + epsilon;
    }
    colour *= tint.a;
${lit ? normalLighting : ''}
    if (u_mode == 2) {
        // 只留和掩码颜色对得上的像素
        vec3 maskDistance = abs(colour.rgb - u_colorMask);
        if (any(greaterThan(maskDistance, vec3(u_colorMaskTolerance)))) discard;
    }

    colour *= u_ghost;
    if (u_mode == 3) colour.rgb /= colour.a + epsilon;
    fragColor = colour;
}
`;

/*
 * 迷雾：盖在地图上的一张四边形，遮罩是每格一个像素的纹理（255 看得见、0 没去过，中间是去过）。
 * 线性过滤，格子之间的明暗是渐变的。
 */
const fogVertex = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_corner;
uniform mat4 u_projectionMatrix;
uniform mat4 u_modelMatrix;
// 等距：整张地图的两条边在皮肤的单位方块里的方向，和第 0 列第 0 行那个角的位置；正交时不用
uniform vec4 u_isoEdges;
uniform vec2 u_isoStart;
uniform float u_iso;
// 等距：往上多盖几格（立在最上面那两条边上的墙、树），按占整张地图的比例给
uniform vec2 u_isoPad;
out vec2 v_uv;
void main() {
    // 等距时四边形从 (-pad, -pad) 起：超出地图的部分在片元里收回到边上那一排格子
    vec2 corner = u_iso > 0.5 ? mix(-u_isoPad, vec2(1.0), a_corner) : a_corner;
    v_uv = corner;
    vec2 at = u_iso > 0.5 ? u_isoStart + corner.x * u_isoEdges.xy + corner.y * u_isoEdges.zw : corner;
    vec2 q = vec2(0.5 - at.x, at.y - 0.5);
    gl_Position = u_projectionMatrix * u_modelMatrix * vec4(q, 0.0, 1.0);
}
`;

const fogFragment = `#version 300 es
precision highp float;
uniform sampler2D u_mask;
uniform vec4 u_tint;
uniform vec2 u_maskSize;
// 交错等距、六边形：[皮肤的宽, 高, 格宽, 格高]，单位。x 是 0 时按整张图线性取
uniform vec4 u_brick;
// 1 交错等距，2 六边形
uniform float u_kind;
in vec2 v_uv;
out vec4 fragColor;

// 这一点落在哪一格（和 TilemapSkin._offsetCell 同一套算法），取那一格的遮罩
float brickAt(vec2 p) {
    float tw = u_brick.z;
    float th = u_brick.w;
    vec2 cell;
    if (u_kind < 1.5) {
        // 菱形：换到两条斜轴上取整，奇偶定行
        float a = floor(p.x / tw + p.y / th + 0.5);
        float b = floor(p.y / th - p.x / tw + 0.5);
        float odd = mod(a + b, 2.0);
        float k = odd > 0.5 ? (a + b - 1.0) * 0.5 : (a + b - 2.0) * 0.5;
        cell = vec2(k - b, odd > 0.5 ? 2.0 * k : 2.0 * k + 1.0);
    } else {
        // 六边形：斜坐标在立方坐标里取整
        float rf = (p.y - th * 0.5) / (th * 0.75);
        float qf = (p.x - tw * 0.5) / tw - rf * 0.5;
        float q = floor(qf + 0.5);
        float r = floor(rf + 0.5);
        float s = floor(-qf - rf + 0.5);
        float dq = abs(q - qf);
        float dr = abs(r - rf);
        float ds = abs(s + qf + rf);
        if (dq > dr && dq > ds) q = -r - s;
        else if (dr > ds) r = -q - s;
        cell = vec2(q + (r - mod(r, 2.0)) * 0.5, r);
    }
    ivec2 at = ivec2(clamp(cell, vec2(0.0), u_maskSize - 1.0));
    return texelFetch(u_mask, at, 0).r;
}

void main() {
    // 贴着地图边缘的半格不往外渐变：边上那一排格子取自己的值
    vec2 uv = clamp(v_uv, 0.5 / u_maskSize, 1.0 - 0.5 / u_maskSize);
    float seen;
    if (u_brick.x > 0.0) {
        // 周围取四个点平均一下，砖和砖之间的明暗就是渐变的
        vec2 p = v_uv * u_brick.xy;
        vec2 d = vec2(u_brick.z, u_brick.w) * 0.14;
        seen = (brickAt(p + vec2(-d.x, -d.y)) + brickAt(p + vec2(d.x, -d.y)) +
            brickAt(p + vec2(-d.x, d.y)) + brickAt(p + vec2(d.x, d.y))) * 0.25;
    } else {
        seen = texture(u_mask, uv).r;
    }
    float alpha = (1.0 - seen) * u_tint.a;
    fragColor = vec4(u_tint.rgb * alpha, alpha);
}
`;

module.exports = {vertex, fragment, fogVertex, fogFragment};
