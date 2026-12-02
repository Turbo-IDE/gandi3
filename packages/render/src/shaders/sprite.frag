precision mediump float;
precision mediump int;

#ifdef DRAW_MODE_silhouette
uniform vec4 u_silhouetteColor;
#else // DRAW_MODE_silhouette
# ifdef ENABLE_color
uniform float u_color;
# endif // ENABLE_color
# ifdef ENABLE_brightness
uniform float u_brightness;
# endif // ENABLE_brightness
# ifdef ENABLE_saturation
uniform float u_saturation;
# endif // ENABLE_saturation
# ifdef ENABLE_lightness
uniform float u_lightness;
# endif // ENABLE_lightness
#endif // DRAW_MODE_silhouette

#ifdef DRAW_MODE_colorMask
uniform vec3 u_colorMask;
uniform float u_colorMaskTolerance;
#endif // DRAW_MODE_colorMask

#ifdef ENABLE_fisheye
uniform float u_fisheye;
#endif // ENABLE_fisheye
#ifdef ENABLE_whirl
uniform float u_whirl;
#endif // ENABLE_whirl
#ifdef ENABLE_pixelate
uniform float u_pixelate;
uniform vec2 u_skinSize;
#endif // ENABLE_pixelate
#ifdef ENABLE_mosaic
uniform float u_mosaic;
#endif // ENABLE_mosaic
#ifdef ENABLE_ghost
uniform float u_ghost;
#endif // ENABLE_ghost

#ifdef DRAW_MODE_line
varying vec4 v_lineColor;
varying float v_lineThickness;
varying float v_lineLength;
#endif // DRAW_MODE_line

#ifdef DRAW_MODE_background
uniform vec4 u_backgroundColor;
#endif // DRAW_MODE_background

uniform sampler2D u_skin;

#ifdef ENABLE_instancing
/*
 * 一批里的角色可以穿不同的造型：最多 8 张纹理同时绑着，每个角色带着自己用第几张。
 * GLSL ES 1.00 的采样器数组只能用常量下标，所以一张一个名字、按槽号挑。槽号对一个角色是常数，
 * 精灵纹理不带 mipmap，分支里采样不依赖导数。
 */
varying vec2 v_instanceData;
uniform sampler2D u_skin1;
uniform sampler2D u_skin2;
uniform sampler2D u_skin3;
uniform sampler2D u_skin4;
uniform sampler2D u_skin5;
uniform sampler2D u_skin6;
uniform sampler2D u_skin7;
/*
 * 进了图集的造型（v_instanceUV 的高大于 0，见 TextureAtlas.js）：纹理坐标换到它在页上的那块矩形里，
 * 夹在矩形边上的像素中心以内（双线性在边上取到的正是边上那个像素，和原纹理 CLAMP_TO_EDGE 一样，
 * 相邻的造型渗不进来）。宽是负的要最近邻：先对齐到像素中心，页本身总是线性过滤。
 * 页上的坐标到两千多像素，mediump 不够准，这里用 highp。
 */
#ifdef GL_FRAGMENT_PRECISION_HIGH
#define ATLAS_P highp
#else
#define ATLAS_P mediump
#endif
varying ATLAS_P vec4 v_instanceUV;
uniform ATLAS_P vec2 u_atlasInvSize;
vec4 instanceSkin(ATLAS_P vec2 texcoord) {
	ATLAS_P vec2 uv = texcoord;
	if (v_instanceUV.w > 0.0) {
		ATLAS_P vec2 size = vec2(abs(v_instanceUV.z), v_instanceUV.w);
		ATLAS_P vec2 t = texcoord * size;
		// 最近邻：显卡先把坐标取整到 1/256 像素（至少这个精度）再往下取，所以加半格再 floor。
		// 不加的话，角色正好像素对齐时像素中心落在纹理像素的分界上，插值的一点误差就让一些列取到隔壁。
		if (v_instanceUV.z < 0.0) t = floor(t + 1.0 / 512.0) + 0.5;
		t = clamp(t, vec2(0.5), size - 0.5);
		uv = (v_instanceUV.xy + t) * u_atlasInvSize;
	}
	float slot = v_instanceData.x;
	if (slot < 0.5) return texture2D(u_skin, uv);
	if (slot < 1.5) return texture2D(u_skin1, uv);
	if (slot < 2.5) return texture2D(u_skin2, uv);
	if (slot < 3.5) return texture2D(u_skin3, uv);
	if (slot < 4.5) return texture2D(u_skin4, uv);
	if (slot < 5.5) return texture2D(u_skin5, uv);
	if (slot < 6.5) return texture2D(u_skin6, uv);
	return texture2D(u_skin7, uv);
}
#endif // ENABLE_instancing

#ifndef DRAW_MODE_background
varying vec2 v_texCoord;
#endif

#ifdef ENABLE_nineSlice
uniform vec2 u_nineSliceScale;
uniform vec4 u_nineSlicePadding;
uniform int u_nineSliceMode; // 0: ignore, 1: stretch, 2: tile, 3: discard
#endif

#ifdef ENABLE_gaussianBlur
uniform vec2 u_gaussianBlurSkinSize;
#endif

#ifdef ENABLE_tint
uniform vec4 u_tintColor;
#endif

#ifdef ENABLE_tile
uniform vec2 u_tileSize;
#endif

#ifdef ENABLE_clipBox
uniform int u_clipBoxMode; // 0: ignore, 1: rectangle, 2: circle
uniform vec4 u_clipBoxShape; // 1: rectangle: centerX, centerY, width, height; 2: circle: x, y, radius, unused
uniform vec3 u_clipBoxStartEndAngle; // startAngle, endAngle, isSet
#endif

#ifdef ENABLE_lit
// Lighting (see lighting/LightingPipeline.js).
uniform sampler2D u_litLight;  // rgb: light arriving here, from every light
uniform sampler2D u_litDir;    // xyz: sum of luminance x direction toward each light; w: sum of luminance
uniform vec2 u_litViewport;    // framebuffer size, pixels
uniform vec3 u_litAmbient;
uniform vec3 u_litSky;         // added to edges facing up, taken from edges facing down
uniform vec3 u_litSun;         // sun / moon colour x intensity: the same everywhere
uniform vec3 u_litSunDir;      // unit vector toward it
uniform float u_litSpecular;
uniform vec4 u_litParams;      // receive (0-1), relief, emission, relief width in pixels
uniform float u_litLocal;      // how much of the nearby lights reach this sprite (0-1)
uniform sampler2D u_litShadowed; // the same light as u_litLight, with shadows
uniform sampler2D u_litSunMask;  // r: how much of the sun is hidden
uniform float u_litSunShadow;  // 1 if the sun mask was drawn this frame
uniform float u_litShadow;     // 0 no shadows, 1 per pixel, 2 one value for the whole sprite
uniform vec2 u_litCenter;      // the sprite's centre in the framebuffer, for 2
uniform float u_litBack;       // 1 if it lies on the surface, so floating objects shadow it too
uniform float u_litUpright;    // 1 if it stands on the ground in an oblique view
uniform float u_litLift;       // how far behind its lowest line an upright sprite takes its light, pixels
uniform vec3 u_litUp;          // which way the sky is, in the sprite's own frame
uniform sampler2D u_litNormal; // its costume's normal map (a flat 1x1 when it has none)
uniform float u_litNormalOn;   // how strongly the normal map bends the light; 0 without one
uniform float u_litNormalFlip; // -1 for maps whose green points down
varying vec2 v_litAxisU;
varying vec2 v_litAxisV;
varying vec2 v_litUv;
varying float v_litBase;
// Height of a (premultiplied) texel for the relief: its coverage, plus its brightness.
const vec4 kLitHeight = vec4(0.2126 * 0.9, 0.7152 * 0.9, 0.0722 * 0.9, 0.55);
#endif

#ifdef ENABLE_composite
// 舞台合成（composite/Compositor.js）。这一遍后面已经画好的东西，拷在一张草稿纹理里（不透明，NEAREST，
// 按纹素中心取）；开光照时是线性 HDR，可能大于 1。
uniform mediump sampler2D u_compositeBackdrop;
// 同一块背景降采样后模糊过的样子（LINEAR）；没开背景模糊时绑的就是上面那张。
uniform mediump sampler2D u_compositeBlurred;
// 这一遍的覆盖范围：alpha 是覆盖率，纹理坐标和 u_skin 一样。
uniform mediump sampler2D u_compositeMask;
// 混合模式，编号见 Compositor.MODES。
uniform int u_compositeMode;
// 1 开背景模糊，0 不开。
uniform float u_compositeBlur;
// 模糊纹理坐标 = 背景纹理坐标 × xy；再夹在 u_compositeBlurClamp（min.xy, max.xy）里，外面是别的东西。
uniform vec4 u_compositeBlurMap;
uniform vec4 u_compositeBlurClamp;
#ifdef GL_FRAGMENT_PRECISION_HIGH
varying highp vec3 v_compositeUv;
#else
varying mediump vec3 v_compositeUv;
#endif
#endif

// Add this to divisors to prevent division by 0, which results in NaNs propagating through calculations.
// Smaller values can cause problems on some mobile devices.
const float epsilon = 1e-3;

#if !defined(DRAW_MODE_silhouette) && (defined(ENABLE_color) || defined(ENABLE_saturation) || defined(ENABLE_lightness))
// Branchless color conversions based on code from:
// http://www.chilliant.com/rgb2hsv.html by Ian Taylor
// Based in part on work by Sam Hocevar and Emil Persson
// See also: https://en.wikipedia.org/wiki/HSL_and_HSV#Formal_derivation

// Convert an RGB color to Hue, Saturation, and Value.
// All components of input and output are expected to be in the [0,1] range.
vec3 convertRGB2HSV(vec3 rgb) {
	// Hue calculation has 3 cases, depending on which RGB component is largest, and one of those cases involves a "mod"
	// operation. In order to avoid that "mod" we split the M==R case in two: one for G<B and one for B>G. The B>G case
	// will be calculated in the negative and fed through abs() in the hue calculation at the end.
	// See also: https://en.wikipedia.org/wiki/HSL_and_HSV#Hue_and_chroma
	const vec4 hueOffsets = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);

	// temp1.xy = sort B & G (largest first)
	// temp1.z = the hue offset we'll use if it turns out that R is the largest component (M==R)
	// temp1.w = the hue offset we'll use if it turns out that R is not the largest component (M==G or M==B)
	vec4 temp1 = rgb.b > rgb.g ? vec4(rgb.bg, hueOffsets.wz) : vec4(rgb.gb, hueOffsets.xy);

	// temp2.x = the largest component of RGB ("M" / "Max")
	// temp2.yw = the smaller components of RGB, ordered for the hue calculation (not necessarily sorted by magnitude!)
	// temp2.z = the hue offset we'll use in the hue calculation
	vec4 temp2 = rgb.r > temp1.x ? vec4(rgb.r, temp1.yzx) : vec4(temp1.xyw, rgb.r);

	// m = the smallest component of RGB ("min")
	float m = min(temp2.y, temp2.w);

	// Chroma = M - m
	float C = temp2.x - m;

	// Value = M
	float V = temp2.x;

	return vec3(abs(temp2.z + (temp2.w - temp2.y) / (6.0 * C + epsilon)), // Hue
	C / (temp2.x + epsilon), // Saturation
	V); // Value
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
#endif // !defined(DRAW_MODE_silhouette) && (defined(ENABLE_color) || defined(ENABLE_saturation) || defined(ENABLE_lightness))

const vec2 kCenter = vec2(0.5, 0.5);

#ifdef ENABLE_nineSlice
vec2 scale9Slice(vec2 texcoord, vec2 scale, vec4 padding, int mode) {
	texcoord = texcoord * scale;

	float left = padding.x;
	float top = padding.y;
	float right = padding.z;
	float bottom = padding.w;
	float xScaled = (scale.x - left - right) / (1.0 - left - right);
	float yScaled = (scale.y - top - bottom) / (1.0 - top - bottom);

	vec2 uv = texcoord;

	if(texcoord.x <= left && texcoord.y <= top) {
		// top left corner
		// do nothing
	} else if(texcoord.x >= scale.x - right && texcoord.y <= top) {
		// right top corner
		uv.x = 1.0 - (scale.x - texcoord.x);
	} else if(texcoord.x <= left && texcoord.y >= scale.y - bottom) {
		// bottom left corner
		uv.y = 1.0 - (scale.y - texcoord.y);
	} else if(texcoord.x >= scale.x - right && texcoord.y >= scale.y - bottom) {
		// bottom right corner
		uv = vec2(1.0 - (scale.x - texcoord.x), 1.0 - (scale.y - texcoord.y));
	} else if(texcoord.x > left && texcoord.x < scale.x - right && (texcoord.y < top || texcoord.y > scale.y - bottom)) {
		// between left and right on top or bottom
		uv.x = fract((texcoord.x - left) / xScaled) + left;
		if(texcoord.y < top) {
			uv.y = uv.y;
		} else {
			uv.y = texcoord.y - scale.y + 1.0;
		}
	} else if(texcoord.y > top && texcoord.y < scale.y - bottom && (texcoord.x < left || texcoord.x > scale.x - right)) {
		// bettween top and bottom on left or right
		uv.y = fract((texcoord.y - top) / yScaled) + top;
		if(texcoord.x < left) {
			uv.x = uv.x;
		} else {
			uv.x = texcoord.x - scale.x + 1.0;
		}
	} else {
		// center
		if(mode == 1) {
			// stretch
			uv.x = fract((texcoord.x - left) / xScaled) + left;
			uv.y = fract((texcoord.y - top) / yScaled) + top;
		} else if(mode == 2) {
			// tile
			uv.x = mod(texcoord.x - left, 1.0 - left - right) + left;
			uv.y = mod(texcoord.y - top, 1.0 - top - bottom) + top;
		} else if(mode == 3) {
			discard;
		}
	}
	return uv;
}
#endif

#ifdef ENABLE_gaussianBlur
float normpdf(in float x, in float sigma) {
	return 0.39894 * exp(-0.5 * x * x / (sigma * sigma)) / sigma;
}

vec4 blur(sampler2D image, vec2 uv) {
	// declare stuff
	const int mSize = 6;
	const int kSize = (mSize - 1) / 2;
	float kernel[mSize];
	vec4 final_colour = vec4(0.0);

	// create the 1-D kernel
	float sigma = 7.0;
	float Z = 0.0;
	for(int j = 0; j <= kSize; ++j) {
		kernel[kSize + j] = kernel[kSize - j] = normpdf(float(j), sigma);
	}

	// get the normalization factor (as the gaussian has been clamped)
	for(int j = 0; j < mSize; ++j) {
		Z += kernel[j];
	}

	// read out the texels
	for(int i = -kSize; i <= kSize; ++i) {
		for(int j = -kSize; j <= kSize; ++j) {
			vec2 offset = uv + vec2(float(i), float(j)) / u_gaussianBlurSkinSize;
			if(offset.x < 0.0 || offset.x > 1.0 || offset.y < 0.0 || offset.y > 1.0) {
				continue;
			}
			final_colour += kernel[kSize + j] * kernel[kSize + i] * texture2D(image, offset);
		}
	}

	return final_colour / (Z * Z);
}
#endif

#ifdef ENABLE_composite
// W3C Compositing and Blending Level 1 的混合函数。b 是背景 Cb，s 是去预乘的源色 Cs，都在 0–1。
float compositeLum(vec3 c) {
	return dot(c, vec3(0.3, 0.59, 0.11));
}

vec3 compositeClipColor(vec3 c) {
	float l = compositeLum(c);
	float n = min(min(c.r, c.g), c.b);
	float x = max(max(c.r, c.g), c.b);
	// 规范里 n、x 都按夹之前算；分母为 0 只在三个分量相等时出现，那时这两支都不会进。
	if (n < 0.0 && l > n) c = l + (c - l) * (l / (l - n));
	if (x > 1.0 && x > l) c = l + (c - l) * ((1.0 - l) / (x - l));
	return c;
}

vec3 compositeSetLum(vec3 c, float l) {
	return compositeClipColor(c + (l - compositeLum(c)));
}

float compositeSat(vec3 c) {
	return max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b);
}

vec3 compositeSetSat(vec3 c, float s) {
	float mx = max(max(c.r, c.g), c.b);
	float mn = min(min(c.r, c.g), c.b);
	// 最大的变成 s、最小的变成 0、中间的按比例：三个分量一起写就是这一行。
	return mx > mn ? (c - mn) * (s / (mx - mn)) : vec3(0.0);
}

float compositeDodge(float b, float s) {
	if (b <= 0.0) return 0.0;
	if (s >= 1.0) return 1.0;
	return min(1.0, b / (1.0 - s));
}

float compositeBurn(float b, float s) {
	if (b >= 1.0) return 1.0;
	if (s <= 0.0) return 0.0;
	return 1.0 - min(1.0, (1.0 - b) / s);
}

vec3 compositeHardLight(vec3 b, vec3 s) {
	vec3 s2 = 2.0 * s;
	// s <= 0.5：Multiply(b, 2s)；否则 Screen(b, 2s - 1)。s 正好 0.5 时两边相等。
	return mix(b * s2, b + (s2 - 1.0) - b * (s2 - 1.0), step(0.5, s));
}

vec3 compositeSoftLight(vec3 b, vec3 s) {
	vec3 d = mix(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, step(b, vec3(0.25)));
	vec3 low = b - (1.0 - 2.0 * s) * b * (1.0 - b);
	vec3 high = b + (2.0 * s - 1.0) * (d - b);
	return mix(low, high, step(0.5, s));
}

vec3 compositeBlend(vec3 b, vec3 s) {
	int m = u_compositeMode;
	if (m == 1) return b * s;
	if (m == 2) return b + s - b * s;
	// overlay 就是两层对调的 hard-light
	if (m == 3) return compositeHardLight(s, b);
	if (m == 4) return min(b, s);
	if (m == 5) return max(b, s);
	if (m == 6) return vec3(compositeDodge(b.r, s.r), compositeDodge(b.g, s.g), compositeDodge(b.b, s.b));
	if (m == 7) return vec3(compositeBurn(b.r, s.r), compositeBurn(b.g, s.g), compositeBurn(b.b, s.b));
	if (m == 8) return compositeHardLight(b, s);
	if (m == 9) return compositeSoftLight(b, s);
	if (m == 10) return abs(b - s);
	if (m == 11) return b + s - 2.0 * b * s;
	if (m == 12) return compositeSetLum(compositeSetSat(s, compositeSat(b)), compositeLum(b));
	if (m == 13) return compositeSetLum(compositeSetSat(b, compositeSat(s)), compositeLum(b));
	if (m == 14) return compositeSetLum(s, compositeLum(b));
	if (m == 15) return compositeSetLum(b, compositeLum(s));
	return s;
}
#endif // ENABLE_composite

void main() {
	#if !(defined(DRAW_MODE_line) || defined(DRAW_MODE_background))
	vec2 texcoord0 = v_texCoord;

	#ifdef ENABLE_mosaic
	texcoord0 = fract(u_mosaic * texcoord0);
	#endif // ENABLE_mosaic

	#ifdef ENABLE_pixelate
	{
		// TODO: clean up "pixel" edges
		vec2 pixelTexelSize = u_skinSize / u_pixelate;
		texcoord0 = (floor(texcoord0 * pixelTexelSize) + kCenter) / pixelTexelSize;
	}
	#endif // ENABLE_pixelate

	#ifdef ENABLE_whirl
	{
		const float kRadius = 0.5;
		vec2 offset = texcoord0 - kCenter;
		float offsetMagnitude = length(offset);
		float whirlFactor = max(1.0 - (offsetMagnitude / kRadius), 0.0);
		float whirlActual = u_whirl * whirlFactor * whirlFactor;
		float sinWhirl = sin(whirlActual);
		float cosWhirl = cos(whirlActual);
		mat2 rotationMatrix = mat2(cosWhirl, -sinWhirl, sinWhirl, cosWhirl);

		texcoord0 = rotationMatrix * offset + kCenter;
	}
	#endif // ENABLE_whirl

	#ifdef ENABLE_fisheye
	{
		vec2 vec = (texcoord0 - kCenter) / kCenter;
		float vecLength = length(vec);
		float r = pow(min(vecLength, 1.0), u_fisheye) * max(1.0, vecLength);
		vec2 unit = vec / vecLength;

		texcoord0 = kCenter + r * unit * kCenter;
	}
	#endif // ENABLE_fisheye

	#ifdef ENABLE_nineSlice
	if(u_nineSliceMode != 0) {
		texcoord0 = scale9Slice(texcoord0, u_nineSliceScale, u_nineSlicePadding, u_nineSliceMode);
	}
	#endif // ENABLE_nineSlice

	#ifdef ENABLE_tile
	{
		texcoord0 = fract(u_tileSize * texcoord0);
	}
	#endif // ENABLE_tile

	#ifdef ENABLE_clipBox
	if(u_clipBoxMode == 1) {
		// u_clipBoxShape: [centerX, centerY, width, height]
		vec2 clipLowerLeft = u_clipBoxShape.xy - vec2(u_clipBoxShape.z, u_clipBoxShape.w) * 0.5;
		vec2 clipUpperRight = u_clipBoxShape.xy + vec2(u_clipBoxShape.z, u_clipBoxShape.w) * 0.5;
		if(texcoord0.x < clipLowerLeft.x || texcoord0.x > clipUpperRight.x || texcoord0.y < clipLowerLeft.y || texcoord0.y > clipUpperRight.y) {
			discard;
		}
	} else if(u_clipBoxMode == 2) {
		// u_clipBoxShape: [centerX, centerY, radius, unused]
		if(distance(u_clipBoxShape.xy, texcoord0) > u_clipBoxShape.z) {
			discard;
		}
	}
	if(u_clipBoxStartEndAngle.z > 0.5) {
		vec2 dir = texcoord0 - u_clipBoxShape.xy;
		float angle = atan(dir.y, dir.x);
		if(angle < 0.0) {
			angle += 2.0 * 3.14159265;
		}
		if(angle < u_clipBoxStartEndAngle.x || angle > u_clipBoxStartEndAngle.y) {
			discard;
		}
	}
	#endif // ENABLE_clipBox

	#ifdef ENABLE_gaussianBlur
	gl_FragColor = blur(u_skin, texcoord0);
	#elif defined(ENABLE_instancing)
	gl_FragColor = instanceSkin(texcoord0);
	#else
	gl_FragColor = texture2D(u_skin, texcoord0);
	#endif

	#if defined(ENABLE_color) || defined(ENABLE_brightness) || defined(ENABLE_tint) || defined(ENABLE_saturation) || defined(ENABLE_lightness)
	// Divide premultiplied alpha values for proper color processing
	// Add epsilon to avoid dividing by 0 for fully transparent pixels
	gl_FragColor.rgb = clamp(gl_FragColor.rgb / (gl_FragColor.a + epsilon), 0.0, 1.0);

	// 颜色、饱和度、明度共用一次 RGB -> HSV -> RGB。
	#if defined(ENABLE_color) || defined(ENABLE_saturation) || defined(ENABLE_lightness)
	{
		vec3 hsv = convertRGB2HSV(gl_FragColor.xyz);

		#ifdef ENABLE_color
		// this code forces grayscale values to be slightly saturated
		// so that some slight change of hue will be visible
		const float minLightness = 0.11 / 2.0;
		const float minSaturation = 0.09;
		if(hsv.z < minLightness)
			hsv = vec3(0.0, 1.0, minLightness);
		else if(hsv.y < minSaturation)
			hsv = vec3(0.0, minSaturation, hsv.z);

		hsv.x = mod(hsv.x + u_color, 1.0);
		if(hsv.x < 0.0)
			hsv.x += 1.0;
		#endif // ENABLE_color

		#ifdef ENABLE_saturation
		// u_saturation 是倍数：0 灰度，1 原样，2 两倍
		hsv.y = clamp(hsv.y * u_saturation, 0.0, 1.0);
		#endif // ENABLE_saturation

		#ifdef ENABLE_lightness
		// 只动 V，不动 S：变暗按比例压，变亮往 1 推
		hsv.z = u_lightness < 0.0 ? hsv.z * (1.0 + u_lightness) : hsv.z + (1.0 - hsv.z) * u_lightness;
		#endif // ENABLE_lightness

		gl_FragColor.rgb = convertHSV2RGB(hsv);
	}
	#endif // defined(ENABLE_color) || defined(ENABLE_saturation) || defined(ENABLE_lightness)

	#ifdef ENABLE_brightness
	gl_FragColor.rgb = clamp(gl_FragColor.rgb + vec3(u_brightness), vec3(0), vec3(1));
	#endif // ENABLE_brightness

	#ifdef ENABLE_tint
	gl_FragColor.rgb = mix(gl_FragColor.rgb, u_tintColor.rgb, u_tintColor.a);
	#endif // ENABLE_tint

	// Re-multiply color values
	gl_FragColor.rgb *= gl_FragColor.a + epsilon;

	#endif // defined(ENABLE_color) || defined(ENABLE_brightness) || defined(ENABLE_tint) || defined(ENABLE_saturation) || defined(ENABLE_lightness)

	#ifdef ENABLE_lit
	{
		// Relief: the sprite is treated as a surface whose height is its coverage plus its own
		// brightness, so light from the side catches the edges that face it: the outline, and
		// inside it every bright shape against a darker one (a brick against its mortar).
		vec3 litNormal = vec3(0.0, 0.0, 1.0);
		float litBevel = u_litParams.w;
		if (u_litNormalOn > 0.001) {
			// A normal map: x along the costume's width, y up it, z out of it -- turned onto the
			// screen with the costume, so a flipped or rotated sprite is lit the right way round.
			vec3 litMap = texture2D(u_litNormal, v_litUv).rgb * 2.0 - 1.0;
			vec2 litRight = v_litAxisU / max(length(v_litAxisU), 1e-3);
			vec2 litUpward = -v_litAxisV / max(length(v_litAxisV), 1e-3);
			vec2 litXY = (litMap.x * litRight + litMap.y * u_litNormalFlip * litUpward) * u_litNormalOn * u_litParams.y;
			litNormal = normalize(vec3(litXY, max(litMap.z, 0.05)));
		} else if (u_litParams.y > 0.001 && litBevel > 0.5) {
			float litLenU = max(length(v_litAxisU), 1e-3);
			float litLenV = max(length(v_litAxisV), 1e-3);
			vec2 litDirU = v_litAxisU / litLenU;
			vec2 litDirV = v_litAxisV / litLenV;
			vec2 litSlope = vec2(0.0);
			for (int i = 0; i < 2; i++) {
				// A wide soft shoulder from the outline alone, and a tight rim that also follows the
				// costume's own light and dark. Brightness only at the tight radius: at the wide one
				// every small dark detail (a nail, a seam) would echo as a ghost a few pixels away.
				float litReach = i == 0 ? litBevel : litBevel * 0.3;
				vec4 litWeights = i == 0 ? vec4(0.0, 0.0, 0.0, 1.0) : kLitHeight;
				vec2 litDu = vec2(litReach / litLenU, 0.0);
				vec2 litDv = vec2(0.0, litReach / litLenV);
				float litGu = dot(texture2D(u_skin, texcoord0 + litDu) - texture2D(u_skin, texcoord0 - litDu), litWeights);
				float litGv = dot(texture2D(u_skin, texcoord0 + litDv) - texture2D(u_skin, texcoord0 - litDv), litWeights);
				litSlope += (litGu * litDirU + litGv * litDirV) * (i == 0 ? 0.5 : 0.6);
			}
			// Alpha rises going inward, so the surface faces down the slope.
			litNormal = normalize(vec3(-litSlope * u_litParams.y * 1.6, 1.0));
		}

		vec2 litUv = gl_FragCoord.xy / u_litViewport;
		bool litUpright = u_litUpright > 0.5;
		if (litUpright) {
			// Standing on the ground: every column takes the light of the ground at its foot, just
			// inside the patch it stands on, which its own shadows leave alone (Shadows.js).
			litUv = clamp(vec2(gl_FragCoord.x, v_litBase + u_litLift) / u_litViewport, 0.0, 1.0);
		}
		vec3 litArriving = texture2D(u_litLight, litUv).rgb;
		float litSunVisible = 1.0;
		if (u_litShadow > 0.5) {
			// Walls' shadows fall on everything (rgb). Objects standing on the surface shadow
			// everything too, objects floating above it only what lies on it (u_litBack): both
			// come as brightnesses in the alpha channels.
			vec3 litLum = vec3(0.2126, 0.7152, 0.0722);
			vec2 litAt = u_litShadow > 1.5 && !litUpright ? clamp(u_litCenter / u_litViewport, 0.0, 1.0) : litUv;
			vec4 litKept = texture2D(u_litShadowed, litAt);
			float litKeptLum = dot(litKept.rgb, litLum);
			float litSeen = u_litBack > 0.5 ? litKept.a : texture2D(u_litLight, litAt).a;
			float litScale = clamp(litSeen / max(litKeptLum, 1e-4), 0.0, 1.0);
			if (u_litShadow > 1.5) {
				// One shadow for the whole sprite: how much of the light its centre gets.
				float litFree = dot(texture2D(u_litLight, litAt).rgb, litLum);
				litArriving *= clamp(litKeptLum * litScale / max(litFree, 1e-4), 0.0, 1.0);
			} else {
				litArriving = litKept.rgb * litScale;
			}
			if (u_litSunShadow > 0.5) {
				vec4 litSunHidden = clamp(texture2D(u_litSunMask, litAt), 0.0, 1.0);
				litSunVisible = (1.0 - litSunHidden.r) * (u_litBack > 0.5 ?
					(1.0 - litSunHidden.b) * (1.0 - litSunHidden.g) : 1.0 - litSunHidden.a);
			}
		}
		vec4 litToward = texture2D(u_litDir, litUv);
		float litLength = length(litToward.xyz);
		vec3 litL = litLength > 1e-4 ? litToward.xyz / litLength : vec3(0.0, 0.0, 1.0);
		vec3 litSunDir = u_litSunDir;
		if (litUpright) {
			// The light buffers hold directions on the ground (x, north, up); a sprite standing up
			// faces south, toward the viewer: its own frame is (x, up, south).
			litL = vec3(litL.x, litL.z, -litL.y);
			litSunDir = vec3(litSunDir.x, litSunDir.z, -litSunDir.y);
		}
		// 1 where one light dominates, toward 0 where lights from all sides cancel out.
		float litFocus = clamp(litLength / max(litToward.w, 1e-4), 0.0, 1.0);
		// Lying flat, a surface facing the viewer gets exactly the light under it. Standing up, it
		// wraps: lit from the front, dim but not black from above or the side, dark from behind.
		float litFacing = litUpright ?
			clamp((dot(litNormal, litL) + 0.45) / 1.45, 0.0, 1.0) * 1.25 :
			min(max(dot(litNormal, litL), 0.0) / max(litL.z, 0.3), 2.2);
		float litShade = mix(1.0, litFacing, litFocus);
		vec3 litAmbient = max(u_litAmbient + u_litSky * dot(litNormal, u_litUp) * 1.2, 0.0);

		// A thin sheen where an edge turns toward the light.
		float litEdge = 1.0 - litNormal.z;
		vec3 litHalf = normalize(litL + vec3(0.0, 0.0, 1.0));
		float litSheen = pow(max(dot(litNormal, litHalf), 0.0), 24.0) * litEdge * litFocus * u_litSpecular;

		float litSunFacing = litUpright ?
			clamp((dot(litNormal, litSunDir) + 0.45) / 1.45, 0.0, 1.0) * 1.25 :
			min(max(dot(litNormal, litSunDir), 0.0) / max(litSunDir.z, 0.3), 2.2);
		float litSunSheen = pow(max(dot(litNormal, normalize(litSunDir + vec3(0.0, 0.0, 1.0))), 0.0), 24.0) * litEdge * u_litSpecular;

		vec3 litBase = gl_FragColor.rgb;
		vec3 litLocal = litArriving * u_litLocal;
		vec3 litSun = u_litSun * litSunVisible;
		vec3 litColour = litBase * (litAmbient + litSun * litSunFacing + litLocal * litShade) +
			(litLocal * litSheen + litSun * litSunSheen) * gl_FragColor.a;
		gl_FragColor.rgb = mix(litBase, litColour, u_litParams.x) + litBase * u_litParams.z;
	}
	#endif // ENABLE_lit

	#ifdef ENABLE_ghost
	gl_FragColor *= u_ghost;
	#endif // ENABLE_ghost

	#ifdef ENABLE_instancing
	// 成批画时幽灵按角色各自带着（不开 ENABLE_ghost，那样整批只能共用一个值）
	gl_FragColor *= v_instanceData.y;
	#endif // ENABLE_instancing

	#ifdef ENABLE_opaqueDepth
	// 先画不透明像素那一遍（见 RenderWebGL._drawInstancedRun）：只留完全不透明的。
	// 完全不透明的像素混合时本来就把下面整个盖掉，所以直接写和混合的结果一模一样。
	if (gl_FragColor.a < 1.0) discard;
	#endif // ENABLE_opaqueDepth

	#ifdef ENABLE_composite
	{
		// 到这里 gl_FragColor 是这一遍的源色：预乘，所有特效（颜色、幽灵、光照……）都已经算过。
		// 混合关着，写出去的就是最终结果：Cb' = mix(Cb, 模糊的 Cb, 覆盖率)，
		// 结果 = (1 - αs)·Cb' + αs·B(Cb', cs)。形状外面 αs 和覆盖率都是 0，写回的正是原值。
		vec2 compositeUv = v_compositeUv.xy / v_compositeUv.z;
		vec4 compositeBack = texture2D(u_compositeBackdrop, compositeUv);
		vec2 compositeBlurUv = clamp(compositeUv * u_compositeBlurMap.xy, u_compositeBlurClamp.xy, u_compositeBlurClamp.zw);
		vec3 compositeBlurred = texture2D(u_compositeBlurred, compositeBlurUv).rgb;
		// 覆盖率只看形状，和填充的不透明度无关；跟着幽灵淡出。
		float compositeCover = u_compositeBlur * texture2D(u_compositeMask, texcoord0).a;
		#ifdef ENABLE_ghost
		compositeCover *= u_ghost;
		#endif // ENABLE_ghost
		vec3 cb = mix(compositeBack.rgb, compositeBlurred, compositeCover);
		float srcAlpha = gl_FragColor.a;
		vec3 cs = srcAlpha > 0.0 ? gl_FragColor.rgb / srcAlpha : vec3(0.0);
		// normal、multiply 在 HDR 下照样成立，原样算；别的公式假定 0–1，两边先夹进去。
		vec3 blended = cs;
		if (u_compositeMode == 1) {
			blended = cb * cs;
		} else if (u_compositeMode > 1) {
			blended = compositeBlend(clamp(cb, 0.0, 1.0), clamp(cs, 0.0, 1.0));
		}
		gl_FragColor = vec4((1.0 - srcAlpha) * cb + srcAlpha * blended, srcAlpha + compositeBack.a * (1.0 - srcAlpha));
	}
	#endif // ENABLE_composite

	#ifdef DRAW_MODE_silhouette
	// Discard fully transparent pixels for stencil test
	if(gl_FragColor.a == 0.0) {
		discard;
	}
	// switch to u_silhouetteColor only AFTER the alpha test
	gl_FragColor = u_silhouetteColor;
	#else // DRAW_MODE_silhouette

	#ifdef DRAW_MODE_colorMask
	vec3 maskDistance = abs(gl_FragColor.rgb - u_colorMask);
	vec3 colorMaskTolerance = vec3(u_colorMaskTolerance, u_colorMaskTolerance, u_colorMaskTolerance);
	if(any(greaterThan(maskDistance, colorMaskTolerance))) {
		discard;
	}
	#endif // DRAW_MODE_colorMask
	#endif // DRAW_MODE_silhouette

	#ifdef DRAW_MODE_straightAlpha
	// Un-premultiply alpha.
	gl_FragColor.rgb /= gl_FragColor.a + epsilon;
	#endif

	#endif // !(defined(DRAW_MODE_line) || defined(DRAW_MODE_background))

	#ifdef DRAW_MODE_line
	// Maaaaagic antialiased-line-with-round-caps shader.

	// "along-the-lineness". This increases parallel to the line.
	// It goes from negative before the start point, to 0.5 through the start to the end, then ramps up again
	// past the end point.
	float d = ((v_texCoord.x - clamp(v_texCoord.x, 0.0, v_lineLength)) * 0.5) + 0.5;

	// Distance from (0.5, 0.5) to (d, the perpendicular coordinate). When we're in the middle of the line,
	// d will be 0.5, so the distance will be 0 at points close to the line and will grow at points further from it.
	// For the "caps", d will ramp down/up, giving us rounding.
	// See https://www.youtube.com/watch?v=PMltMdi1Wzg for a rough outline of the technique used to round the lines.
	float line = distance(vec2(0.5), vec2(d, v_texCoord.y)) * 2.0;
	// Expand out the line by its thickness.
	line -= ((v_lineThickness - 1.0) * 0.5);
	// Because "distance to the center of the line" decreases the closer we get to the line, but we want more opacity
	// the closer we are to the line, invert it.
	gl_FragColor = v_lineColor * clamp(1.0 - line, 0.0, 1.0);
	#endif // DRAW_MODE_line

	#ifdef DRAW_MODE_background
	gl_FragColor = u_backgroundColor;
	#endif
}
