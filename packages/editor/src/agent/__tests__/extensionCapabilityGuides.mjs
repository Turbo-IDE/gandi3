// 源码证实的指南素材：字段/类型/菜单/tool args 与当前代码对齐，不执行第三方引擎。
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parse} from 'acorn';
import {build} from 'esbuild';
import {validateToolArgs} from '../../../../cli/lib/tool-contract.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../../..');
const built = await build({entryPoints: [path.join(here, '../extensionCapabilityGuides.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {extensionCapabilityGuides: guides} = await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);
const literal = node => {
    if (node.type === 'Literal') return node.value;
    if (node.type === 'UnaryExpression' && node.operator === '-') return -literal(node.argument);
    if (node.type === 'ArrayExpression') return node.elements.map(literal);
    if (node.type === 'ObjectExpression') return Object.fromEntries(node.properties.map(property =>
        [property.key.name ?? property.key.value, literal(property.value)]));
    throw Error(`Unexpected default expression ${node.type}`);
};
const declarations = async file => {
    const source = await fs.readFile(path.join(root, 'packages/fx', file), 'utf8');
    const ast = parse(source, {ecmaVersion: 'latest', sourceType: 'module'});
    const out = {};
    for (const statement of ast.body) {
        const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement;
        if (declaration?.type === 'VariableDeclaration') for (const item of declaration.declarations) {
            if (item.init?.type === 'ObjectExpression') out[item.id.name] = item.init;
        }
    }
    return out;
};
const physics = await declarations('physics/src/rig.js');
const particles = await declarations('particles/src/rig.js');
const lighting = await declarations('lighting/src/rig.js');
const schemas = {
    physics: literal(physics.PHYSICS_DEFAULTS), hull: literal(physics.HULL_DEFAULTS),
    physicsWorld: literal(physics.WORLD_DEFAULTS), emitter: literal(particles.EMITTER_DEFAULTS),
    light: literal(lighting.LIGHT_DEFAULTS), material: literal(lighting.MATERIAL_DEFAULTS),
    lighting: literal(lighting.SCENE_DEFAULTS)
};
let fields = 0;
for (const guide of [guides.physics, guides.particles, guides.lighting]) for (const example of guide.rigExamples) {
    const defaults = schemas[example.section];
    for (const item of Array.isArray(example.value) ? example.value : [example.value]) {
        for (const [key, value] of Object.entries(item)) {
            assert.ok(Object.hasOwn(defaults, key), `${example.section}.${key} must exist`);
            assert.ok(typeof value === typeof defaults[key] || defaults[key] === '', `${example.section}.${key} type`);
            fields++;
        }
    }
}
const presets = await declarations('particles/src/presets.js');
assert.ok(presets.PRESETS.properties.some(property => property.key.name === guides.particles.rigExamples[0].value[0].asset),
    'particle preset ID must be real; spark silently falls back to fire, correct ID is sparks');
for (const {tool, args} of guides.workflow.toolExamples) validateToolArgs(tool, args);
assert.ok(guides.cameraHud.dslExample.includes('"unfollow"'));
assert.ok(guides.cameraHud.dslExample.includes('"__myself__"'));
console.log(`Capability guide material: ${fields} real default fields, real sparks asset, ${guides.workflow.toolExamples.length} current-schema tool examples passed`);
