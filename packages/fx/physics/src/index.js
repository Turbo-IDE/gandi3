import {PhysicsExtension} from './extension.js';
import {installPhysicsEditor} from './editor.js';
import {ID, NAME} from './config.js';
import {icon} from './icon.js';
import {getRegistry} from '@gandi-engine/fx-core/src/registry.js';

/* 一个文件两边装：VM 捡 tempExt，编辑器那一半交给 window.__gandi3Engine。 */

// 扩展库卡片上名字、说明的翻译键：跟着扩展 id 走
const NAME_KEY = `${ID}.name`,
    DESCRIPTION_KEY = `${ID}.description`;

globalThis.tempExt = {
    Extension: PhysicsExtension,
    info: {
        name: NAME_KEY,
        description: DESCRIPTION_KEY,
        extensionId: ID,
        iconURL: icon,
        insetIconURL: icon,
        featured: true,
        disabled: false,
        collaborator: '白猫',
        // 署名表是官方扩展库认的那个形状：一条一个人，带主页
        collaboratorList: [
            {collaborator: '白猫', collaboratorURL: 'https://github.com/little-starts'},
            {collaborator: 'kukemc', collaboratorURL: 'https://github.com/kukemc'}
        ]
    },
    l10n: {
        'zh-cn': {
            [NAME_KEY]: NAME,
            [DESCRIPTION_KEY]: '刚体、关节、液体、软体、绳 —— 碰撞体装配在物体上'
        },
        en: {
            [NAME_KEY]: 'Turbo-IDE Physics',
            [DESCRIPTION_KEY]: 'Rigid bodies, joints, liquids, soft bodies and ropes, rigged on objects'
        },
        vi: {
            [NAME_KEY]: 'Turbo-IDE Physics',
            [DESCRIPTION_KEY]: 'Vật thể rắn, khớp nối, chất lỏng, vật mềm và dây — va chạm gắn theo object'
        }
    }
};

installPhysicsEditor(() => {
    const vm = globalThis.__engine?.vm;
    return vm?.runtime ? getRegistry(vm.runtime).getCapability('physics') : null;
});
