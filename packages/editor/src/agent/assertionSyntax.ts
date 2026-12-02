/**
 * Shared syntax only: no VM reads, eval, extension loading or variable-existence assumptions.
 *
 * 断言写法：`<名字> <op> <值>`，op 是 == != > < >= <= contains。名字可以是
 *   变量 / 列表名          分数 >= 3
 *   角色属性                主角.x > 0     敌人.visible == false     主角.clones == 0
 *   角色私有变量            主角.血量 < 10
 * 多场景作品里名字前可以加场景限定（场景 = 完整 id、场景名、id 前 6 位）：
 *   第二关:主角.x > 0        Level2:分数 == 1        "第二 关":主角.x > 0
 * 场景名含空格、冒号或运算符时必须用引号（单双引号都行）。场景 id（前缀）里可以有冒号，写 id 前缀一律加引号："ab12cd":主角.x > 0；
 * list_scenes / scene_edit 返回的 ref 就是可以直接写在冒号前面的那一段。不加限定 = 前台场景；同名角色在多个场景里都有时
 * 不加限定会报 E_AMBIGUOUS_SPRITE。没有场景限定的旧写法行为不变。
 */
const BASE = /^\s*(.+?)\s*(==|!=|>=|<=|>|<|contains)\s*(.+?)\s*$/;
const QUOTED_SCENE = /^\s*(["'])(.*?)\1\s*:/;

export const assertionParts = (expression: string): RegExpExecArray | null => {
    // 带引号的场景限定先剥掉：引号里的 > < == 不能被当成运算符
    const quoted = QUOTED_SCENE.exec(expression);
    if (quoted) {
        const parts = BASE.exec(expression.slice(quoted[0].length));
        if (!parts) return null;
        return Object.assign([expression, `${quoted[0].trimStart()}${parts[1]}`, parts[2], parts[3]],
            {index: 0, input: expression, groups: undefined}) as unknown as RegExpExecArray;
    }
    return BASE.exec(expression);
};

export interface SceneQualified {
    /** 场景引用原文（已去引号）；没有限定 = null */
    scene: string | null;
    /** 去掉限定后的名字 */
    name: string;
    /** 限定是用引号写的 */
    quoted: boolean;
}

/**
 * 拆「场景:名字」。不看 VM：不带引号时按第一个冒号拆，所以名字本身含冒号的旧变量要由调用方在场景
 * 对不上时退回整串当名字（见 runner.ts 的 qualify）。
 */
export const splitSceneQualifier = (left: string): SceneQualified => {
    const text = left.trim();
    const quoted = QUOTED_SCENE.exec(text);
    if (quoted) return {scene: quoted[2], name: text.slice(quoted[0].length).trim(), quoted: true};
    const colon = text.indexOf(':');
    if (colon > 0) return {scene: text.slice(0, colon).trim(), name: text.slice(colon + 1).trim(), quoted: false};
    return {scene: null, name: text, quoted: false};
};

/** 纯语法检查（保存测试套件时用）：返回问题描述，没问题返回 null。 */
export const assertionSyntaxError = (expression: string): string | null => {
    const parts = assertionParts(expression);
    if (!parts) return 'use [Scene:]<name> <op> <value>, op is == != > < >= <= contains; ' +
        'quote scene names that contain spaces or operators: "my scene":Hero.x > 0; a scene id prefix must be quoted too ("ab12cd":Hero.x > 0)';
    const {scene, name} = splitSceneQualifier(parts[1]);
    if (scene !== null && !scene) return 'scene qualifier is empty';
    if (scene !== null && !name) return `scene qualifier ${JSON.stringify(scene)} has no name after the colon`;
    return null;
};
