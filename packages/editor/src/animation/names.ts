// @i18n-ignore-file
/**
 * 模板按片段名认「这是哪个状态」的词表（templates.ts 用）。这是拿来比较作品里的名字的，不是界面文案，
 * 不翻译：换界面语言不该改变哪个片段对上哪个状态。
 */
export const ROLE_NAMES: Record<string, string[]> = {
    stand: ['站', '待机', '站立', 'idle', 'stand'],
    run: ['跑', '走', '奔跑', '行走', 'run', 'walk'],
    jump: ['跳', '起跳', '跳跃', 'jump'],
    fall: ['落', '下落', '掉落', 'fall'],
    skid: ['刹', '刹车', '转身', 'skid', 'turn'],
    crouch: ['蹲', '蹲下', 'crouch', 'duck'],
    hurt: ['受伤', '受击', 'hurt', 'hit'],
    die: ['死', '死亡', '倒下', 'die', 'dead', 'death'],
    idleDown: ['待机下', '站下', 'idle_down'],
    idleUp: ['待机上', '站上', 'idle_up'],
    idleSide: ['待机侧', '站侧', '待机左', '待机右', 'idle_side'],
    walkDown: ['走下', '行走下', 'walk_down'],
    walkUp: ['走上', '行走上', 'walk_up'],
    walkSide: ['走侧', '走左', '走右', '行走侧', 'walk_side'],
    idleDownSide: ['待机斜下', '站斜下', 'idle_down_side'],
    idleUpSide: ['待机斜上', '站斜上', 'idle_up_side'],
    walkDownSide: ['走斜下', '行走斜下', 'walk_down_side'],
    walkUpSide: ['走斜上', '行走斜上', 'walk_up_side']
};
