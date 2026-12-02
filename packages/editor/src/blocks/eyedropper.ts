/**
 * 把积木拾色面板上的吸管接到舞台取色上。
 *
 * gandi-blocks 那边留的是一个静态挂钩：`FieldColourSlider.activateEyedropper_`
 * 不为空时面板才画出吸管按钮，按下去它把一个「收下颜色」的回调交过来。这个约定
 * 是 scratch-blocks 传下来的（原版 scratch-gui 也是这么接的），所以这里照它来，
 * 而不是另发明一套 —— 社区扩展里也有摸这个属性的。
 *
 * 挂钩是**类**上的属性，不是实例上的，所以只需要接一次，之后每一个颜色字段、每
 * 一个工作区都通着。放在积木库加载完之后接：属性名没被闭包编译器改掉（编译产物
 * 里还是 `activateEyedropper_`），运行时赋值就是有效的。
 */
import {pickColourFromStage} from '@/stage/eyedropper';

/* eslint-disable-next-line @typescript-eslint/no-explicit-any */
type ScratchBlocks = any;

/**
 * 接线。重复调用无害。
 * @param blockly 已经加载好的积木库。
 */
export const installEyedropper = (blockly: ScratchBlocks): void => {
    const field = blockly?.FieldColourSlider;
    if (!field) {
        return;
    }
    /*
     * 回调只有在真取到颜色时才调。取消（Esc、右键、点到舞台外面）什么都不做 ——
     * 面板那边约好了：传个假值回去等于「别改」，用户本来调好的颜色要留着。
     */
    field.activateEyedropper_ = (accept: (colour: string) => void): void => {
        pickColourFromStage().then(colour => {
            if (colour) {
                accept(colour);
            }
        });
    };
};
