/**
 * 「项目帧率」：插值那一类里的圆形积木，带勾选框，勾上就在舞台上显示读数。
 *
 * 定义放在编辑器这边、在积木库加载后盖上去，原因同 ternaryBlock.ts：gandi-blocks 的压缩包要
 * 重编，而这块积木只是照 `sensing_framerate`（「实际帧率」）的样子加一个。积木库那边以后补上
 * 同名定义也没关系，这里只在它还没有时才盖。
 *
 * 读的是作品设置里的帧率（VM 的 `interpolation_projectframerate`），不是量出来的画面帧率。
 * opcode、勾选框 / 监视器的 id（`projectframerate`）上线后不能动。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

let installed = false;

/**
 * 注册积木定义。积木库加载完、任何积木建出来之前调一次。
 * @param blockly 积木库。
 */
export const installInterpolationFramerate = (blockly: Any): void => {
    if (installed || blockly.Blocks.interpolation_projectframerate) {
        return;
    }
    installed = true;
    // 「插值开着吗？」定义在积木库里，这里只给它加勾选框。监视器 id（interpolationenabled）上线后同样不能动。
    const enabled = blockly.Blocks.interpolation_enabled;
    const initEnabled = enabled?.init;
    if (initEnabled) {
        enabled.init = function (this: Any): void {
            initEnabled.call(this);
            this.setCheckboxInFlyout(true);
        };
    }
    blockly.Blocks.interpolation_projectframerate = {
        init (this: Any): void {
            this.jsonInit({
                message0: blockly.Msg.INTERPOLATION_PROJECTFRAMERATE,
                category: blockly.Categories.interpolation,
                checkboxInFlyout: true,
                extensions: ['colours_interpolation', 'output_number']
            });
            // 和同类别的其它积木一样，左边带那枚图标
            blockly.Blocks.interpolationIcon_?.(this);
        }
    };
};
