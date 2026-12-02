/**
 * GLSL 的语法着色。Monaco 没有内置这门语言，所以自己给一份 Monarch。
 *
 * 只做词法层面的东西（关键字、内建类型、内建函数、预处理、注释、数字）：着色器文件在作品里通常
 * 几十行，高亮已经能让人一眼看出哪里写错，一套完整的 GLSL 语言服务不是这个面板该背的重量。
 * 单独成文件、第一次打开 .glsl / .vert / .frag 时才加载。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const KEYWORDS = [
    'attribute', 'const', 'uniform', 'varying', 'buffer', 'shared', 'coherent', 'volatile', 'restrict',
    'readonly', 'writeonly', 'layout', 'centroid', 'flat', 'smooth', 'noperspective', 'patch', 'sample',
    'break', 'continue', 'do', 'for', 'while', 'switch', 'case', 'default', 'if', 'else', 'return',
    'discard', 'in', 'out', 'inout', 'lowp', 'mediump', 'highp', 'precision', 'invariant', 'precise',
    'struct', 'true', 'false'
];

const TYPES = [
    'void', 'bool', 'int', 'uint', 'float', 'double',
    'vec2', 'vec3', 'vec4', 'ivec2', 'ivec3', 'ivec4', 'uvec2', 'uvec3', 'uvec4', 'bvec2', 'bvec3', 'bvec4',
    'dvec2', 'dvec3', 'dvec4',
    'mat2', 'mat3', 'mat4', 'mat2x2', 'mat2x3', 'mat2x4', 'mat3x2', 'mat3x3', 'mat3x4', 'mat4x2', 'mat4x3',
    'mat4x4',
    'sampler1D', 'sampler2D', 'sampler3D', 'samplerCube', 'sampler2DShadow', 'samplerCubeShadow',
    'sampler2DArray', 'isampler2D', 'usampler2D', 'sampler2DRect', 'samplerExternalOES'
];

const BUILTIN_FUNCTIONS = [
    'radians', 'degrees', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'sinh', 'cosh', 'tanh', 'asinh',
    'acosh', 'atanh', 'pow', 'exp', 'log', 'exp2', 'log2', 'sqrt', 'inversesqrt',
    'abs', 'sign', 'floor', 'trunc', 'round', 'roundEven', 'ceil', 'fract', 'mod', 'modf', 'min', 'max',
    'clamp', 'mix', 'step', 'smoothstep', 'isnan', 'isinf',
    'length', 'distance', 'dot', 'cross', 'normalize', 'faceforward', 'reflect', 'refract',
    'matrixCompMult', 'outerProduct', 'transpose', 'determinant', 'inverse',
    'lessThan', 'lessThanEqual', 'greaterThan', 'greaterThanEqual', 'equal', 'notEqual', 'any', 'all', 'not',
    'texture', 'texture2D', 'texture2DProj', 'texture2DLod', 'textureCube', 'textureCubeLod', 'textureLod',
    'textureSize', 'texelFetch', 'textureProj', 'textureGrad',
    'dFdx', 'dFdy', 'fwidth', 'floatBitsToInt', 'intBitsToFloat', 'packHalf2x16', 'unpackHalf2x16'
];

const BUILTIN_VARIABLES = [
    'gl_Position', 'gl_PointSize', 'gl_FragColor', 'gl_FragData', 'gl_FragCoord', 'gl_FrontFacing',
    'gl_PointCoord', 'gl_FragDepth', 'gl_VertexID', 'gl_InstanceID', 'gl_MaxVertexAttribs',
    'gl_MaxTextureImageUnits'
];

export const registerGlsl = (monaco: Any): void => {
    if (monaco.languages.getLanguages().some((l: {id: string}) => l.id === 'glsl')) {
        return;
    }
    monaco.languages.register({id: 'glsl', extensions: ['.glsl', '.vert', '.frag'], aliases: ['GLSL']});
    monaco.languages.setLanguageConfiguration('glsl', {
        comments: {lineComment: '//', blockComment: ['/*', '*/']},
        brackets: [['{', '}'], ['[', ']'], ['(', ')']],
        autoClosingPairs: [
            {open: '{', close: '}'},
            {open: '[', close: ']'},
            {open: '(', close: ')'},
            {open: '/*', close: ' */', notIn: ['comment']}
        ],
        surroundingPairs: [{open: '{', close: '}'}, {open: '[', close: ']'}, {open: '(', close: ')'}],
        folding: {markers: {start: /^\s*#\s*(if|ifdef|ifndef)\b/, end: /^\s*#\s*endif\b/}}
    });
    monaco.languages.setMonarchTokensProvider('glsl', {
        defaultToken: '',
        keywords: KEYWORDS,
        typeKeywords: TYPES,
        builtinFunctions: BUILTIN_FUNCTIONS,
        builtinVariables: BUILTIN_VARIABLES,
        brackets: [
            {open: '{', close: '}', token: 'delimiter.curly'},
            {open: '[', close: ']', token: 'delimiter.square'},
            {open: '(', close: ')', token: 'delimiter.parenthesis'}
        ],
        tokenizer: {
            root: [
                // 预处理：行首的 #define / #ifdef / #version / #extension ……
                [/^\s*#\s*\w+/, {token: 'keyword.directive', next: '@directive'}],
                [/[a-zA-Z_]\w*/, {
                    cases: {
                        '@typeKeywords': 'type',
                        '@keywords': 'keyword',
                        '@builtinVariables': 'variable.predefined',
                        '@builtinFunctions': 'predefined',
                        '@default': 'identifier'
                    }
                }],
                {include: '@whitespace'},
                [/[{}()[\]]/, '@brackets'],
                // 数字：十六进制、浮点（带指数、f 后缀）、整数（u 后缀）
                [/0[xX][0-9a-fA-F]+[uU]?/, 'number.hex'],
                [/(\d+\.\d*|\.\d+)([eE][-+]?\d+)?[fF]?/, 'number.float'],
                [/\d+[eE][-+]?\d+[fF]?/, 'number.float'],
                [/\d+[uU]?/, 'number'],
                [/[;,.]/, 'delimiter'],
                [/[<>=!+\-*/%&|^~?:]+/, 'operator']
            ],
            // 宏定义那一行：到行尾为止，续行符 \ 让它接着下一行
            directive: [
                [/\\$/, 'keyword.directive'],
                [/\/\/.*$/, {token: 'comment', next: '@pop'}],
                [/\/\*/, {token: 'comment', next: '@comment'}],
                [/[a-zA-Z_]\w*/, {
                    cases: {
                        '@typeKeywords': 'type',
                        '@keywords': 'keyword',
                        '@default': 'meta'
                    }
                }],
                [/\d+(\.\d*)?[fF]?/, 'number'],
                [/[^\\a-zA-Z0-9_/]+/, 'meta'],
                [/$/, {token: '', next: '@pop'}]
            ],
            whitespace: [
                [/[ \t\r\n]+/, 'white'],
                [/\/\*/, 'comment', '@comment'],
                [/\/\/.*$/, 'comment']
            ],
            comment: [
                [/[^/*]+/, 'comment'],
                [/\*\//, 'comment', '@pop'],
                [/[/*]/, 'comment']
            ]
        }
    });
};
