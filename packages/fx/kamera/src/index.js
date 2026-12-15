import {KameraExtension} from './extension.js';
import {ID} from './id.js';
import {icon} from './icon.js';

const NAME_KEY = `${ID}.name`;
const DESCRIPTION_KEY = `${ID}.description`;

globalThis.tempExt = {
    Extension: KameraExtension,
    info: {
        name: NAME_KEY,
        description: DESCRIPTION_KEY,
        extensionId: ID,
        iconURL: icon,
        insetIconURL: icon,
        featured: true,
        disabled: false,
        collaboratorList: [
            {collaborator: 'Shawn', collaboratorURL: 'https://www.ccw.site/student/59fff36eefd0bf7679686631'},
            {collaborator: 'DT'}
        ]
    },
    l10n: {
        'zh-cn': {
            [NAME_KEY]: 'Turbo-IDE 相机 v0.2',
            [DESCRIPTION_KEY]: '本地兼容实现：相机移动、跟随、缩放、边界和文件夹工具。'
        },
        en: {
            [NAME_KEY]: 'Turbo-IDE Kamera v0.2',
            [DESCRIPTION_KEY]: 'Local compatible camera controls for scrolling and open-world games.'
        },
        vi: {
            [NAME_KEY]: 'Turbo-IDE Kamera v0.2',
            [DESCRIPTION_KEY]: 'Điều khiển camera cục bộ: di chuyển, bám mục tiêu, thu phóng, giới hạn khung hình và công cụ thư mục.'
        }
    }
};
