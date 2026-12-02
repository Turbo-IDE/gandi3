import {createProgram} from '@gandi-engine/fx-core/src/gl-state.js';

// Derive optical passes from the host's ordinary sprite shader. UV effects,
// color effects and premultiplied alpha therefore stay identical to the stage.
// These programs and their uniforms are private; host shader caches are read only.
export function opticalMeshShader(gl, source) {
    let vertex, fragment;
    for (const shader of gl.getAttachedShaders(source.program) || []) {
        const text = gl.getShaderSource(shader);
        if (gl.getShaderParameter(shader, gl.SHADER_TYPE) === gl.VERTEX_SHADER) vertex = text;
        else fragment = text;
    }
    if (!vertex || !fragment || !fragment.includes('gl_FragColor')) throw Error('宿主着色器不支持软体光学输出');
    fragment = fragment.replace(
        /void\s+main\s*\(/,
        'uniform vec4 u_meshMaterial;\nuniform int u_meshPass;\nvoid main('
    );
    const end = fragment.lastIndexOf('}');
    fragment =
        fragment.slice(0, end) +
        `
        if(u_meshPass==1)gl_FragColor=u_meshMaterial*gl_FragColor.a;
        else if(u_meshPass==2)gl_FragColor=vec4(vec3(.5,.5,1.)*gl_FragColor.a,gl_FragColor.a);
    ` +
        fragment.slice(end);
    return meshProgram(gl, vertex, fragment);
}
export function styledMeshShader(gl, source) {
    let vertex, fragment;
    for (const shader of gl.getAttachedShaders(source.program) || []) {
        const text = gl.getShaderSource(shader);
        if (gl.getShaderParameter(shader, gl.SHADER_TYPE) === gl.VERTEX_SHADER) vertex = text;
        else fragment = text;
    }
    const marker = /#ifdef DRAW_MODE_silhouette\s*\/\/ Discard fully transparent pixels/;
    if (!vertex || !fragment || !marker.test(fragment)) throw Error('宿主着色器不支持软绳着色');
    fragment = fragment
        .replace(/void\s+main\s*\(/, 'uniform vec4 u_meshTint;\nvoid main(')
        .replace(
            marker,
            'gl_FragColor *= u_meshTint;\n#ifdef DRAW_MODE_silhouette\n// Discard fully transparent pixels'
        );
    return meshProgram(gl, vertex, fragment);
}
export function normalMeshShader(gl, source) {
    let vertex, fragment;
    for (const shader of gl.getAttachedShaders(source.program) || []) {
        const text = gl.getShaderSource(shader);
        if (gl.getShaderParameter(shader, gl.SHADER_TYPE) === gl.VERTEX_SHADER) vertex = text;
        else fragment = text;
    }
    if (!vertex || !fragment || !fragment.includes('texcoord0') || !fragment.includes('gl_FragColor'))
        throw Error('宿主着色器不支持变形法线贴图');
    vertex = vertex
        .replace(/void\s+main\s*\(/, 'attribute vec4 a_meshTangents;\nvarying vec4 v_meshTangents;\nvoid main(')
        .replace(/void\s+main\s*\(\s*\)\s*\{/, 'void main() {v_meshTangents=a_meshTangents;');
    fragment = fragment.replace(
        /void\s+main\s*\(/,
        'varying vec4 v_meshTangents;\nuniform sampler2D u_meshNormalSkin;\nuniform vec4 u_meshNormalProjection;\nuniform vec2 u_meshNormalOptions;\nuniform int u_meshNormalWeight;\nvoid main('
    );
    const end = fragment.lastIndexOf('}');
    fragment =
        fragment.slice(0, end) +
        `
        vec4 rawNormal=texture2D(u_meshNormalSkin,texcoord0);
        vec3 mapped=rawNormal.a>0.00001?rawNormal.rgb/rawNormal.a*2.0-1.0:vec3(0.0,0.0,1.0);
        mapped.xy*=u_meshNormalOptions;
        mat2 projected=mat2(u_meshNormalProjection.xy,u_meshNormalProjection.zw);
        vec2 tangentX=projected*v_meshTangents.xy,tangentY=projected*v_meshTangents.zw;
        float lx=length(tangentX),ly=length(tangentY);tangentX/=max(lx,0.000000000001);tangentY/=max(ly,0.000000000001);
        float det=tangentX.x*tangentY.y-tangentX.y*tangentY.x;
        mapped.xy=abs(det)>0.00000001?mat2(tangentY.y,-tangentY.x,-tangentX.y,tangentX.x)*mapped.xy/det:vec2(0.0);
        mapped=length(mapped)>0.00000001?normalize(mapped):vec3(0.0,0.0,1.0);
        float coverage=gl_FragColor.a,weight=coverage*rawNormal.a;
        gl_FragColor=u_meshNormalWeight==1?vec4(weight,0.0,0.0,coverage):vec4((mapped*.5+.5)*weight,coverage);
    ` +
        fragment.slice(end);
    return meshProgram(gl, vertex, fragment);
}
function meshProgram(gl, vertex, fragment) {
    const program = createProgram(gl, vertex, fragment),
        uniformSetters = {};
    // 贴图和法线占 0、1，光照那几张图从 2 往后排：都绑到 0 上的话，最后设的那张会把贴图顶掉
    let nextUnit = 2;
    try {
        for (let n = 0; n < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); n++) {
            const {name, type, size} = gl.getActiveUniform(program, n),
                at = gl.getUniformLocation(program, name);
            if (size !== 1) throw Error('不支持宿主软体着色器数组参数：' + name);
            const method = new Map([
                [gl.FLOAT, 'uniform1f'],
                [gl.FLOAT_VEC2, 'uniform2fv'],
                [gl.FLOAT_VEC3, 'uniform3fv'],
                [gl.FLOAT_VEC4, 'uniform4fv'],
                [gl.INT, 'uniform1i'],
                [gl.BOOL, 'uniform1i']
            ]).get(type);
            if (method) uniformSetters[name] = value => gl[method](at, value);
            else if (type === gl.FLOAT_MAT4) uniformSetters[name] = value => gl.uniformMatrix4fv(at, false, value);
            else if (type === gl.SAMPLER_2D) {
                const unit = name === 'u_skin' ? 0 : name === 'u_meshNormalSkin' ? 1 : nextUnit++;
                uniformSetters[name] = value => {
                    gl.activeTexture(gl.TEXTURE0 + unit);
                    gl.bindTexture(gl.TEXTURE_2D, value);
                    gl.uniform1i(at, unit);
                };
            } else throw Error('不支持宿主软体着色器参数：' + name);
        }
        return {program, uniformSetters};
    } catch (error) {
        gl.deleteProgram(program);
        throw error;
    }
}
