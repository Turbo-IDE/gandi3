precision mediump float;
precision mediump int;

#ifdef DRAW_MODE_line
uniform vec2 u_stageSize;
attribute vec2 a_lineThicknessAndLength;
attribute vec4 a_penPoints;
attribute vec4 a_lineColor;

varying vec4 v_lineColor;
varying float v_lineThickness;
varying float v_lineLength;
varying vec4 v_penPoints;

// Add this to divisors to prevent division by 0, which results in NaNs propagating through calculations.
// Smaller values can cause problems on some mobile devices.
const float epsilon = 1e-3;
#endif

#if !(defined(DRAW_MODE_line) || defined(DRAW_MODE_background))
uniform mat4 u_projectionMatrix;
#ifdef ENABLE_instancing
// One sprite per instance, so a whole batch of sprites sharing a costume is one draw call.
// 模型矩阵只传会变的那六个数（Drawable._calculateTransform 只写 [0] [1] [4] [5] [12] [13]，其余恒为
// 单位矩阵的值），比传整个 4×4 少一大半：一万个角色每帧要填、要传的数据跟着少。
// a_instanceLinear：[0] [1] [4] [5]
attribute vec4 a_instanceLinear;
// x、y：平移 [12] [13]；z：这个角色用一批里的第几张纹理（u_skin、u_skin1…u_skin7）；w：幽灵之后还剩的不透明度（0–1）
attribute vec4 a_instanceData;
// 深度（裁剪空间，-1 最前），只有先画不透明像素的那两遍用，平常是 0
attribute float a_instanceDepth;
varying vec2 v_instanceData;
// 进了图集的造型：它在图集页上的矩形 (x, y, 宽, 高)，单位是页上的像素；宽取负表示要最近邻。
// 没进图集的是全 0，照原来那样采样自己那张纹理。见 TextureAtlas.js。
attribute vec4 a_instanceUV;
varying highp vec4 v_instanceUV;
#else
uniform mat4 u_modelMatrix;
#endif // ENABLE_instancing
attribute vec2 a_texCoord;

#ifdef ENABLE_nineSlice
uniform vec2 u_nineSliceScale;
uniform int u_nineSliceMode;
#endif

#ifdef ENABLE_tile
uniform vec2 u_tileSize;
#endif

#ifdef ENABLE_tiled
// One tile of a costume too big for a single texture: the quad covers only the tile's part of the
// sprite (a rectangle in the sprite's own unit square, as x, y, width, height) and samples the
// tile's own texture over the matching part of it. See RenderWebGL._drawTiled.
uniform vec4 u_tileRegion;
uniform vec4 u_tileTex;
#endif

#ifdef ENABLE_lit
// Lighting (see lighting/LightingPipeline.js). The fragment shader shades the sprite's edges from
// its own alpha, which it samples a few pixels either way along the costume's axes; these carry
// how many framebuffer pixels one whole texture width / height spans on screen, and which way.
uniform vec2 u_litViewport;
varying vec2 v_litAxisU;
varying vec2 v_litAxisV;
// Where the whole costume's texture coordinates are here (a tile samples only its own part of
// the costume, but the normal map covers all of it), and the sprite's lowest point on screen: an
// upright sprite in the oblique view stands there.
varying vec2 v_litUv;
varying float v_litBase;
#endif

#ifdef ENABLE_composite
// 舞台合成（composite/Compositor.js）：这一片在拷出来的背景纹理里的坐标 = 裁剪坐标 × xy + zw。
// 在这里算、按 highp 插值，不用片元着色器里 mediump 的 gl_FragCoord：那在大画布上差得出一个像素。
uniform vec4 u_compositeMap;
#ifdef GL_FRAGMENT_PRECISION_HIGH
varying highp vec3 v_compositeUv;
#else
varying mediump vec3 v_compositeUv;
#endif
#endif

#endif

attribute vec2 a_position;

varying vec2 v_texCoord;

void main() {
	#ifdef DRAW_MODE_line
	// Calculate a rotated ("tight") bounding box around the two pen points.
	// Yes, we're doing this 6 times (once per vertex), but on actual GPU hardware,
	// it's still faster than doing it in JS combined with the cost of uniformMatrix4fv.

	// Expand line bounds by sqrt(2) / 2 each side-- this ensures that all antialiased pixels
	// fall within the quad, even at a 45-degree diagonal
	vec2 position = a_position;
	float expandedRadius = (a_lineThicknessAndLength.x * 0.5) + 1.4142135623730951;

	// The X coordinate increases along the length of the line. It's 0 at the center of the origin point
	// and is in pixel-space (so at n pixels along the line, its value is n).
	v_texCoord.x = mix(0.0, a_lineThicknessAndLength.y + (expandedRadius * 2.0), a_position.x) - expandedRadius;
	// The Y coordinate is perpendicular to the line. It's also in pixel-space.
	v_texCoord.y = ((a_position.y - 0.5) * expandedRadius) + 0.5;

	position.x *= a_lineThicknessAndLength.y + (2.0 * expandedRadius);
	position.y *= 2.0 * expandedRadius;

	// 1. Center around first pen point
	position -= expandedRadius;

	// 2. Rotate quad to line angle
	vec2 pointDiff = a_penPoints.zw;
	// Ensure line has a nonzero length so it's rendered properly
	// As long as either component is nonzero, the line length will be nonzero
	// If the line is zero-length, give it a bit of horizontal length
	pointDiff.x = (abs(pointDiff.x) < epsilon && abs(pointDiff.y) < epsilon) ? epsilon : pointDiff.x;
	// The `normalized` vector holds rotational values equivalent to sine/cosine
	// We're applying the standard rotation matrix formula to the position to rotate the quad to the line angle
	// pointDiff can hold large values so we must divide by u_lineLength instead of calling GLSL's normalize function:
	// https://asawicki.info/news_1596_watch_out_for_reduced_precision_normalizelength_in_opengl_es
	vec2 normalized = pointDiff / max(a_lineThicknessAndLength.y, epsilon);
	position = mat2(normalized.x, normalized.y, -normalized.y, normalized.x) * position;

	// 3. Translate quad
	position += a_penPoints.xy;

	// 4. Apply view transform
	position *= 2.0 / u_stageSize;
	gl_Position = vec4(position, 0, 1);

	v_lineColor = a_lineColor;
	v_lineThickness = a_lineThicknessAndLength.x;
	v_lineLength = a_lineThicknessAndLength.y;
	v_penPoints = a_penPoints;
	#elif defined(DRAW_MODE_background)
	gl_Position = vec4(a_position * 2.0, 0, 1);
	#else
	vec2 position = a_position;

	#ifdef ENABLE_nineSlice
	if(u_nineSliceMode != 0) {
		position *= u_nineSliceScale;
	}
	#endif // ENABLE_nineSlice

	#ifdef ENABLE_tile
	position *= u_tileSize;
	#endif // ENABLE_tile

	#ifdef ENABLE_tiled
	position = u_tileRegion.xy + (position + 0.5) * u_tileRegion.zw;
	#endif // ENABLE_tiled

	#ifdef ENABLE_instancing
	mat4 modelMatrix = mat4(
		a_instanceLinear.x, a_instanceLinear.y, 0.0, 0.0,
		a_instanceLinear.z, a_instanceLinear.w, 0.0, 0.0,
		0.0, 0.0, 1.0, 0.0,
		a_instanceData.x, a_instanceData.y, 0.0, 1.0);
	v_instanceData = a_instanceData.zw;
	v_instanceUV = a_instanceUV;
	#else
	mat4 modelMatrix = u_modelMatrix;
	#endif // ENABLE_instancing

	gl_Position = u_projectionMatrix * modelMatrix * vec4(position, 0, 1);
	#ifdef ENABLE_instancing
	gl_Position.z = a_instanceDepth * gl_Position.w;
	#endif // ENABLE_instancing
	#ifdef ENABLE_composite
	// x、y 连着 w 一起插值、片元里再除：投影带透视也逐像素准确；正交投影下 w 就是 1。
	v_compositeUv = vec3(gl_Position.xy * u_compositeMap.xy + gl_Position.w * u_compositeMap.zw, gl_Position.w);
	#endif // ENABLE_composite
	#ifdef ENABLE_tiled
	v_texCoord = u_tileTex.xy + a_texCoord * u_tileTex.zw;
	#else
	v_texCoord = a_texCoord;
	#endif // ENABLE_tiled

	#ifdef ENABLE_lit
	{
		// Texture u runs against the quad's x (u = 0.5 - x) and v along its y; a tile's
		// texture covers only its own region of the quad.
		mat4 litTransform = u_projectionMatrix * modelMatrix;
		#ifdef ENABLE_tiled
		vec2 litStep = vec2(u_tileRegion.z / max(u_tileTex.z, 1e-6), u_tileRegion.w / max(u_tileTex.w, 1e-6));
		#else
		vec2 litStep = vec2(1.0);
		#endif // ENABLE_tiled
		v_litAxisU = (litTransform * vec4(-litStep.x, 0.0, 0.0, 0.0)).xy * u_litViewport * 0.5;
		v_litAxisV = (litTransform * vec4(0.0, litStep.y, 0.0, 0.0)).xy * u_litViewport * 0.5;
		#ifdef ENABLE_tiled
		v_litUv = vec2(0.5 - position.x, position.y + 0.5);
		#else
		v_litUv = a_texCoord;
		#endif // ENABLE_tiled
		float litLow = min(
			min((litTransform * vec4(-0.5, -0.5, 0.0, 1.0)).y, (litTransform * vec4(0.5, -0.5, 0.0, 1.0)).y),
			min((litTransform * vec4(-0.5, 0.5, 0.0, 1.0)).y, (litTransform * vec4(0.5, 0.5, 0.0, 1.0)).y)
		);
		v_litBase = (litLow * 0.5 + 0.5) * u_litViewport.y;
	}
	#endif // ENABLE_lit
	#endif
}
