/**
 * 新作品自带的一套动作。作者没在输入面板里改过时，作品文件里不写 gandi.input，每次都用这一份；
 * 改过一次以后整份写进作品（之后这里怎么改都不影响那个作品）。
 *
 * 动作和组的 id 上线后不能改：积木字段、玩家的键位存档、「移动输入」积木都按 id 引用。
 * 「移动输入」读的就是 up / down / left / right 这四个。
 */

/** 配置的版本：2 = 只有按键动作、摇杆按方向绑。1 是有方向 / 数值两种动作类型的那一版。 */
const CONFIG_VERSION = 2;

/** 「移动输入」读的四个动作。 */
const MOVE_IDS = {up: 'up', down: 'down', left: 'left', right: 'right'};

const DEFAULT_CONFIG = {
    v: CONFIG_VERSION,
    actions: [
        {id: 'up', name: '上'},
        {id: 'down', name: '下'},
        {id: 'left', name: '左'},
        {id: 'right', name: '右'},
        {id: 'jump', name: '跳跃'},
        {id: 'confirm', name: '确认'},
        {id: 'cancel', name: '取消'},
        {id: 'pause', name: '暂停'}
    ],
    groups: [
        {id: 'main', name: '通用', priority: 0, on: true}
    ],
    binds: [
        {action: 'up', group: 'main', input: 'key:up'},
        {action: 'up', group: 'main', input: 'key:w'},
        {action: 'up', group: 'main', input: 'pad:up'},
        {action: 'up', group: 'main', input: 'pad:leftStick.up'},
        {action: 'up', group: 'main', input: 'touch:stick.up'},
        {action: 'down', group: 'main', input: 'key:down'},
        {action: 'down', group: 'main', input: 'key:s'},
        {action: 'down', group: 'main', input: 'pad:down'},
        {action: 'down', group: 'main', input: 'pad:leftStick.down'},
        {action: 'down', group: 'main', input: 'touch:stick.down'},
        {action: 'left', group: 'main', input: 'key:left'},
        {action: 'left', group: 'main', input: 'key:a'},
        {action: 'left', group: 'main', input: 'pad:left'},
        {action: 'left', group: 'main', input: 'pad:leftStick.left'},
        {action: 'left', group: 'main', input: 'touch:stick.left'},
        {action: 'right', group: 'main', input: 'key:right'},
        {action: 'right', group: 'main', input: 'key:d'},
        {action: 'right', group: 'main', input: 'pad:right'},
        {action: 'right', group: 'main', input: 'pad:leftStick.right'},
        {action: 'right', group: 'main', input: 'touch:stick.right'},
        {action: 'jump', group: 'main', input: 'key:space'},
        {action: 'jump', group: 'main', input: 'pad:south'},
        {action: 'jump', group: 'main', input: 'touch:jump'},
        {action: 'confirm', group: 'main', input: 'key:enter'},
        {action: 'confirm', group: 'main', input: 'pad:south'},
        {action: 'confirm', group: 'main', input: 'touch:confirm'},
        {action: 'cancel', group: 'main', input: 'key:escape'},
        {action: 'cancel', group: 'main', input: 'pad:east'},
        {action: 'pause', group: 'main', input: 'key:p'},
        {action: 'pause', group: 'main', input: 'pad:start'}
    ],
    touch: [
        {id: 'stick', kind: 'stick', label: '', anchor: 'bl', x: 110, y: -110, size: 140, floating: true},
        {id: 'jump', kind: 'button', label: '跳', anchor: 'br', x: -80, y: -90, size: 72},
        {id: 'confirm', kind: 'button', label: '确认', anchor: 'br', x: -170, y: -60, size: 56}
    ],
    selfSave: false
};

/** 英文界面下默认动作的名字（作品没改过动作时才用得上）。 */
const DEFAULT_NAMES_EN = {
    up: 'Up', down: 'Down', left: 'Left', right: 'Right',
    jump: 'Jump', confirm: 'Confirm', cancel: 'Cancel', pause: 'Pause', main: 'General'
};

module.exports = {DEFAULT_CONFIG, DEFAULT_NAMES_EN, CONFIG_VERSION, MOVE_IDS};
