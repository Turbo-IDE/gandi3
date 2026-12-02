// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * 能打字也能下拉的输入框（扩展菜单写了 isTypeable 的，比如着色器积木）。
 *
 * 积木库里的 FieldTextDropdown 从 FieldDropdown 借弹菜单的代码，但只借了 showEditor_ 自己，它用到的
 * getOptions 这些没跟着借（还写成了不存在的 getOptions_），点箭头就抛错。这里补上。
 */
export const installTextDropdown = (blockly: Any): void => {
    const field = blockly?.FieldTextDropdown?.prototype,
        dropdown = blockly?.FieldDropdown?.prototype;
    if (!field || !dropdown) {
        return;
    }
    for (const name of ['getOptions', 'isOptionListDynamic', 'isEqual', 'onItemSelected', 'boxFillAtRest_']) {
        if (!field[name] && dropdown[name]) {
            field[name] = dropdown[name];
        }
    }
    // 积木库在这里清掉当前指针的标识。从积木栏拖出来时旧积木正好被销毁，标识一清，
    // 之后的移动和松手都不认了，积木就卡在拖动层上
    const dispose = field.dispose;
    field.dispose = function (this: Any, ...args: unknown[]): unknown {
        const touch = blockly.Touch,
            held = touch?.touchIdentifier_;
        const result = dispose.apply(this, args);
        if (touch) {
            touch.touchIdentifier_ = held;
        }
        return result;
    };
    // 弹菜单的代码拿 value_ 比哪一项该打勾，文本框的值不在这儿
    const show = field.showDropdown_;
    field.showDropdown_ = function (this: Any, ...args: unknown[]): unknown {
        this.value_ = this.getValue();
        return show.apply(this, args);
    };
};
