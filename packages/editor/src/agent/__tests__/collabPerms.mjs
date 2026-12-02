// 协作中 MCP 写文件要哪项权限：和服务端 collab-server/src/perms.rs 的 required_for 对上
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.join(here, '../collabPerms.ts')], bundle: true, platform: 'node',
    format: 'esm', write: false, logLevel: 'silent'});
const {permForFileId, permForNewPath, extraPermForNewPath} = await import(`data:text/javascript;base64,${
    Buffer.from(outputFiles[0].contents).toString('base64')}`);

// 服务端：targets/<t>/blocks|codeFiles|variables → edit.blocks；costumes → edit.costumes；sounds → edit.sounds；
// props → edit.sprites；ext → edit.engine；gandi/assets → edit.code
const ids = {
    'blocks:t1:page-a': 'edit.blocks',
    'folder:t1:关卡': 'edit.blocks',
    'variables:t1': 'edit.blocks',
    'costume:t1:c1': 'edit.costumes',
    'pixels:t1:c1': 'edit.costumes',
    'costume-order:t1': 'edit.costumes',
    'sound:t1:s1': 'edit.sounds',
    'score:t1:s1': 'edit.sounds',
    'sprite:t1': 'edit.sprites',
    'scene:s1': 'edit.scenes',
    'rig:t1:obj:hull': 'edit.engine',
    'rig:t1:scene:physics': 'edit.engine',
    'code:a1': 'edit.code',
    'script:a1': 'edit.code'
};
for (const [id, perm] of Object.entries(ids)) assert.equal(permForFileId(id), perm, id);
// 只读文件：没有对应权限（写入本来就会被拒）
for (const id of ['project:overview', 'docs:blocks', 'project:library']) assert.equal(permForFileId(id), null, id);

const paths = {
    '/自动化/scripts/gen.js': 'edit.code',
    '/代码/util.js': 'edit.code',
    '/场景~abc/主角~123/装配/@角色/碰撞体.json': 'edit.engine',
    '/场景~abc/主角~123/造型/新造型.svg': 'edit.costumes',
    '/场景~abc/主角~123/声音/新曲.score.json': 'edit.sounds',
    '/场景~abc/新角色/sprite.json': 'edit.sprites',
    '/场景~abc/主角~123/关卡/第二关.js': 'edit.blocks',
    '/场景~abc/主角~123/关卡/': 'edit.blocks'
};
for (const [p, perm] of Object.entries(paths)) assert.equal(permForNewPath(p), perm, p);
// 跨场景角色目录下建角色：除 edit.sprites 外还要 edit.scenes（场景成员名单）
assert.equal(permForNewPath('/全局~shared/新角色/sprite.json'), 'edit.sprites');
assert.equal(extraPermForNewPath('/全局~shared/新角色/sprite.json'), 'edit.scenes');
assert.equal(extraPermForNewPath('/场景~abc/新角色/sprite.json'), null);
assert.equal(extraPermForNewPath('/全局~shared/主角~123/main.js'), null);
console.log(`collabPerms: ${Object.keys(ids).length + Object.keys(paths).length + 3} mappings match the server`);
