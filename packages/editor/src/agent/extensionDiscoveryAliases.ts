// Aliases identify known IDs; they never manufacture catalogue entries.
export const DISCOVERY_ALIASES: Record<string, string[]> = {
    GandiKamera: ['camera', 'kamera', '相机', '镜头', '摄像机', 'scrolling', 'camera follow', 'follow player', // @i18n-ignore agent discovery data
        'screen hud', 'fixed hud', 'screen fixed', 'side scrolling', '滚屏', '跟随角色', '固定屏幕', '固定hud'], // @i18n-ignore agent discovery data
    gandiPhysics: ['physics', '物理', 'rigid body', 'rigidbody', '刚体', 'collision', '碰撞', 'gravity', '重力', 'platformer', '平台跳跃'], // @i18n-ignore agent discovery data
    gandiParticles: ['particle', 'particles', '粒子', 'emitter', '发射器', 'spark', '火花', 'trail', '拖尾', 'smoke', '烟雾', 'fire', '火焰'], // @i18n-ignore agent discovery data
    gandiLighting: ['light', 'lights', 'lighting', '光照', '灯光', '光源', 'shadow', '阴影', '照明', 'spotlight', '聚光', 'ambient', '环境光'], // @i18n-ignore agent discovery data
    videoSensing: ['webcam', '摄像头', 'video sensing', '视频侦测', 'motion detection', '动作侦测'] // @i18n-ignore agent discovery data
};
export const normalizeDiscoveryQuery = (value: string): string => value.normalize('NFKC').toLocaleLowerCase().trim().replace(/[\s_-]+/g, ' ');
