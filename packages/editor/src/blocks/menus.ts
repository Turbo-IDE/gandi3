import {targetIdOfWorkspace, viewOfWorkspace} from './dynamicCategories';
import {paletteTarget} from './toolbox';
import {targetById} from '@/vm/engine';
import {requestMove} from '@/files/moveBroker';
import {listFiles} from '@/files/codeFiles';
import {t} from '@/i18n';
import {menuLabels} from '@/vm/displayName';
import {enhancedBlocksOn} from './enhancedBlocks';
import {mediaKindOfCostume} from '@/vm/mediaCostume';

/**
 * The dropdowns that list things from the project: costumes, sounds,
 * backdrops, sprites.
 *
 * scratch-blocks ships these menus with placeholder options -- "costume1",
 * "costume2" -- and expects the editor to replace them, which is what 2.0 does
 * in lib/blocks.js.  Without it every one of those dropdowns lies: a sprite
 * with three costumes offers two that do not exist.  This is that file, with
 * one difference.
 *
 * 2.0 reads them from the sprite being edited, because there is one workspace
 * and it is that sprite's.  Here there are several workspaces at once, so each
 * menu reads from the workspace the block is in: the costumes offered in
 * sprite A's workspace are A's, even while B's workspace is open beside it and
 * a third sprite is selected in the sprite list.  A block in the palette
 * belongs to no workspace, so it reads from whichever sprite the palette is
 * serving (see paletteFocus).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

let installed = false;

export const installMenus = (blockly: Any, vm: Any): void => {
    if (installed) {
        return;
    }
    installed = true;

    /** The sprite a menu should read, worked out from the block asking. */
    const targetOf = (field: Any): Any => {
        let workspace = field?.sourceBlock_?.workspace;
        if (workspace?.isFlyout) {
            // A flyout's blocks are the palette's; the palette follows the
            // workspace last worked in.
            workspace = null;
        }
        const targetId = workspace ? targetIdOfWorkspace(workspace) : null;
        const target = targetId && targetById(targetId);
        return target || paletteTarget();
    };

    /*
     * 先读 Blockly.Msg：主题工作室改字盖在 Msg 上（blocks/blockText），ScratchMsgs.translate
     * 读的是语言包原表，绕过了覆盖 —— 「鼠标指针」「随机位置」这些菜单项改了不生效。
     * setLocale 会把当前语言整张并进 Msg，所以没覆盖时两边是同一句话。
     */
    const translate = (id: string, fallback: string): string =>
        blockly.Msg?.[id] ?? blockly.ScratchMsgs.translate(id, fallback);

    const menuBlock = (
        name: string,
        options: (field: Any) => Any[],
        colours: Any,
        start: Any[]
    ): Any => ({
        message0: '%1',
        args0: [{
            type: 'field_dropdown',
            name,
            // Called with the field as `this` every time the menu opens, which
            // is what lets it answer for the workspace it is in.
            options: function (this: Any) {
                return start.concat(options(this));
            }
        }],
        inputsInline: true,
        output: 'String',
        colour: colours.secondary,
        colourSecondary: colours.secondary,
        colourTertiary: colours.tertiary,
        outputShape: blockly.OUTPUT_SHAPE_ROUND
    });

    const hatMenuBlock = (
        message: string,
        name: string,
        options: (field: Any) => Any[],
        colours: Any,
        start: Any[]
    ): Any => ({
        message0: message,
        args0: [{
            type: 'field_dropdown',
            name,
            options: function (this: Any) {
                return start.concat(options(this));
            }
        }],
        colour: colours.primary,
        colourSecondary: colours.secondary,
        colourTertiary: colours.tertiary,
        extensions: ['shape_hat']
    });

    const EMPTY = [['', '']];

    /**
     * 角色 / 造型 / 声音的下拉选项：value 是真实运行名（脚本里存的就是它），显示文字是显示名；
     * 同一个下拉里显示名重复的（`A//1` 和 `B//1` 都显示 `1`）才加文件夹区分成 `A/1`、`B/1`。
     */
    const assetOptions = (list: Any[], isSprite = false): Any[] => {
        const labels = menuLabels(list, isSprite);
        return list.map((one: Any, index: number) => [labels[index], one.name]);
    };

    const soundsMenu = (field: Any): Any[] => {
        const target = targetOf(field);
        const sounds = target?.getSounds?.() ?? [];
        const menu = sounds.length > 0 ?
            assetOptions(sounds) :
            [['', '']];
        // Recording a new sound from the menu is 2.0's; it is only offered if
        // the editor has said how to record one.
        if (blockly.recordSoundCallback) {
            menu.push([translate('SOUND_RECORD', 'record...'), blockly.recordSoundCallback]);
        }
        return menu;
    };

    /*
     * 「换成 [ ] 造型」的下拉末尾有「下一个造型」「上一个造型」（原版增强，反馈 #600）。值是
     * VM 本来就认的 'next costume' / 'previous costume'，原版 Scratch 也认，所以存档照样能在
     * 原版里跑。开关关着时不列，但当前选中的就是它们时照样显示（同 enhancedBlocks.ts）。
     */
    const COSTUME_STEPS = ['next costume', 'previous costume'];
    const costumesMenu = (field: Any): Any[] => {
        const costumes = targetOf(field)?.getCostumes?.() ?? [];
        const current = typeof field?.getValue === 'function' ? field.getValue() : null;
        const steps = [
            [blockly.Msg.LOOKS_NEXTCOSTUME_OPTION ?? 'next costume', COSTUME_STEPS[0]],
            [blockly.Msg.LOOKS_PREVIOUSCOSTUME_OPTION ?? 'previous costume', COSTUME_STEPS[1]]
        ].filter(option => enhancedBlocksOn() || option[1] === current);
        if (costumes.length === 0) {
            return steps.length > 0 ? steps : EMPTY;
        }
        return assetOptions(costumes).concat(steps);
    };

    const backdropsMenu = (): Any[] => {
        const stage = vm.runtime.getTargetForStage();
        const costumes = stage?.getCostumes?.() ?? [];
        if (costumes.length === 0) {
            return EMPTY;
        }
        return assetOptions(costumes).concat([
            [translate('LOOKS_NEXTBACKDROP', 'next backdrop'), 'next backdrop'],
            [translate('LOOKS_PREVIOUSBACKDROP', 'previous backdrop'), 'previous backdrop'],
            [translate('LOOKS_RANDOMBACKDROP', 'random backdrop'), 'random backdrop']
        ]);
    };

    const backdropNamesMenu = (): Any[] => {
        const costumes = vm.runtime.getTargetForStage()?.getCostumes?.() ?? [];
        return costumes.length > 0 ?
            assetOptions(costumes) :
            EMPTY;
    };

    /** Every sprite but the one asking: a sprite cannot point at itself. */
    const spriteMenu = (field: Any): Any[] => {
        const mine = targetOf(field);
        const sprites: Any[] = [];
        for (const target of vm.runtime.targets) {
            if (target.isOriginal && !target.isStage && target !== mine) {
                sprites.push(target.sprite);
            }
        }
        // sprite.name 是运行名，sprite.folder 是它所在的文件夹；显示文字见 assetOptions
        return assetOptions(sprites, true);
    };

    const cloneMenu = (field: Any): Any[] => {
        const mine = targetOf(field);
        if (mine?.isStage) {
            const others = spriteMenu(field);
            return others.length === 0 ? EMPTY : others;
        }
        return [[translate('CONTROL_CREATECLONEOF_MYSELF', 'myself'), '_myself_']]
            .concat(spriteMenu(field));
    };

    const {looks, sounds, motion, sensing, control, event} = blockly.Colours;

    blockly.Blocks.sound_sounds_menu.init = function (this: Any) {
        this.jsonInit(menuBlock('SOUND_MENU', soundsMenu, sounds, []));
    };
    /*
     * 「[停止/暂停/继续] [ ]」「正在播放 [ ]?」用的声音菜单：第一项是「所有声音」。
     * 录音那一项不要 —— 这两块积木不是用来放一个新声音的。
     */
    blockly.Blocks.sound_soundsorall_menu.init = function (this: Any) {
        this.jsonInit(menuBlock('SOUND_MENU', (field: Any) => {
            const list = targetOf(field)?.getSounds?.() ?? [];
            return assetOptions(list);
        }, sounds, [[blockly.Msg.SOUND_ALLSOUNDS, '_all_']]));
    };
    /*
     * 「造型 [ ] 的 [宽度]」的造型菜单：第一项是「当前造型」。舞台上列的是背景 —— 舞台
     * 的造型就是背景，targetOf 给的是舞台时 getCostumes 本来就是背景。
     */
    blockly.Blocks.looks_costumeinfo_menu.init = function (this: Any) {
        this.jsonInit(menuBlock('COSTUME', (field: Any) => {
            const list = targetOf(field)?.getCostumes?.() ?? [];
            return assetOptions(list);
        }, looks, [[blockly.Msg.LOOKS_COSTUMEINFO_CURRENT, '_current_']]));
    };
    /*
     * 视频积木的造型菜单：只列视频造型（mp4 / webm）。圆孔那个第一项是「当前造型」，
     * 帽子那个第一项是「任意」。
     */
    const videosMenu = (field: Any): Any[] => {
        const list = targetOf(field)?.getCostumes?.() ?? [];
        return assetOptions(list.filter((costume: Any) => mediaKindOfCostume(costume) === 'video'));
    };
    blockly.Blocks.looks_videomenu.init = function (this: Any) {
        this.jsonInit(menuBlock('VIDEO', videosMenu, looks, [
            [blockly.Msg.LOOKS_COSTUMEINFO_CURRENT, '_current_']
        ]));
    };
    blockly.Blocks.looks_whenvideoends.init = function (this: Any) {
        this.jsonInit(hatMenuBlock(
            blockly.Msg.LOOKS_WHENVIDEOENDS, 'VIDEO',
            videosMenu, looks, [[blockly.Msg.LOOKS_VIDEO_ANY, '_any_']]
        ));
    };
    blockly.Blocks.looks_costume.init = function (this: Any) {
        this.jsonInit(menuBlock('COSTUME', costumesMenu, looks, []));
    };
    blockly.Blocks.looks_backdrops.init = function (this: Any) {
        this.jsonInit(menuBlock('BACKDROP', backdropsMenu, looks, []));
    };
    blockly.Blocks.event_whenbackdropswitchesto.init = function (this: Any) {
        this.jsonInit(hatMenuBlock(
            blockly.Msg.EVENT_WHENBACKDROPSWITCHESTO, 'BACKDROP',
            backdropNamesMenu, event, []
        ));
    };
    blockly.Blocks.motion_pointtowards_menu.init = function (this: Any) {
        this.jsonInit(menuBlock('TOWARDS', spriteMenu, motion, [
            [translate('MOTION_POINTTOWARDS_POINTER', 'mouse-pointer'), '_mouse_'],
            // 原版 VM 认得 _random_（面向 −180 到 180 之间的随机整数方向），只是菜单里没给
            [translate('MOTION_POINTTOWARDS_RANDOM', 'random direction'), '_random_']
        ]));
    };
    blockly.Blocks.motion_goto_menu.init = function (this: Any) {
        this.jsonInit(menuBlock('TO', spriteMenu, motion, [
            [translate('MOTION_GOTO_RANDOM', 'random position'), '_random_'],
            [translate('MOTION_GOTO_POINTER', 'mouse-pointer'), '_mouse_']
        ]));
    };
    if (blockly.Blocks.motion_follow_menu) {
        blockly.Blocks.motion_follow_menu.init = function (this: Any) {
            this.jsonInit(menuBlock('TO', spriteMenu, motion, []));
        };
    }
    blockly.Blocks.motion_glideto_menu.init = function (this: Any) {
        this.jsonInit(menuBlock('TO', spriteMenu, motion, [
            [translate('MOTION_GLIDETO_RANDOM', 'random position'), '_random_'],
            [translate('MOTION_GLIDETO_POINTER', 'mouse-pointer'), '_mouse_']
        ]));
    };
    blockly.Blocks.sensing_of_object_menu.init = function (this: Any) {
        this.jsonInit(menuBlock('OBJECT', spriteMenu, sensing, [
            [translate('SENSING_OF_STAGE', 'Stage'), '_stage_']
        ]));
    };
    blockly.Blocks.sensing_distancetomenu.init = function (this: Any) {
        this.jsonInit(menuBlock('DISTANCETOMENU', spriteMenu, sensing, [
            [translate('SENSING_DISTANCETO_POINTER', 'mouse-pointer'), '_mouse_']
        ]));
    };
    blockly.Blocks.sensing_touchingobjectmenu.init = function (this: Any) {
        this.jsonInit(menuBlock('TOUCHINGOBJECTMENU', spriteMenu, sensing, [
            [translate('SENSING_TOUCHINGOBJECT_POINTER', 'mouse-pointer'), '_mouse_'],
            [translate('SENSING_TOUCHINGOBJECT_EDGE', 'edge'), '_edge_']
        ]));
    };
    blockly.Blocks.control_create_clone_of_menu.init = function (this: Any) {
        this.jsonInit(menuBlock('CLONE_OPTION', cloneMenu, control, []));
    };

    /*
     * "x position of Sprite1" -- the second menu depends on the first.
     *
     * What can be asked of a sprite is not what can be asked of the stage, and
     * a sprite's own variables can be asked for by name, so the options are
     * worked out when the menu opens, from whatever the other input says.
     */
    blockly.Blocks.sensing_of.init = function (this: Any) {
        const blockId = this.id;
        const blockType = this.type;
        let fromFlyout: Any = null;
        const flyoutBlocks = vm.runtime.flyoutBlocks._blocks;
        for (const id of Object.keys(flyoutBlocks)) {
            const block = flyoutBlocks[id];
            if (id === blockType || block?.opcode === blockType) {
                fromFlyout = block;
            }
        }

        const options = function (this: Any): Any[] {
            const target = targetOf(this);
            if (!target) {
                return EMPTY;
            }
            const stageOptions = [
                [blockly.Msg.SENSING_OF_BACKDROPNUMBER, 'backdrop #'],
                [blockly.Msg.SENSING_OF_BACKDROPNAME, 'backdrop name'],
                [blockly.Msg.SENSING_OF_VOLUME, 'volume']
            ];
            const spriteOptions = [
                [blockly.Msg.SENSING_OF_XPOSITION, 'x position'],
                [blockly.Msg.SENSING_OF_YPOSITION, 'y position'],
                [blockly.Msg.SENSING_OF_DIRECTION, 'direction'],
                [blockly.Msg.SENSING_OF_COSTUMENUMBER, 'costume #'],
                [blockly.Msg.SENSING_OF_COSTUMENAME, 'costume name'],
                [blockly.Msg.SENSING_OF_SIZE, 'size'],
                [blockly.Msg.SENSING_OF_VOLUME, 'volume']
            ];
            /*
             * Gandi 加的几项，「原版增强」开着才给（当前选中的是其中一项时照样给，不然
             * 别人的作品在这里显示不出来）。值故意起成 _gandi_xxx_：「[ ] of [角色]」内置
             * 属性都对不上时会按名字去找变量，叫 layer 的话老作品里名为 layer 的变量就被
             * 挡住了。见 scratch-vm scratch3_sensing.getAttributeOf。
             */
            const current = typeof this.getValue === 'function' ? this.getValue() : null;
            const extra = [
                [blockly.Msg.SENSING_OF_VISIBLE, '_gandi_visible_'],
                [blockly.Msg.SENSING_OF_LAYER, '_gandi_layer_'],
                [blockly.Msg.SENSING_OF_ROTATIONSTYLE, '_gandi_rotationstyle_'],
                [blockly.Msg.SENSING_OF_STRETCHX, '_gandi_stretchx_'],
                [blockly.Msg.SENSING_OF_STRETCHY, '_gandi_stretchy_']
            ].filter(option => enhancedBlocksOn() || option[1] === current);
            spriteOptions.push(...extra);

            let lookup = target.blocks;
            let block = lookup.getBlock(blockId);
            if (!block) {
                // Not in the sprite, so it is the one in the palette.
                block = vm.runtime.flyoutBlocks.getBlock(blockId) || fromFlyout;
                if (!block) {
                    return EMPTY;
                }
                lookup = vm.runtime.flyoutBlocks;
            }

            const sort = (list: string[]): void => {
                list.sort(blockly.scratchBlocksUtils.compareStrings);
            };
            const stageVariables = vm.runtime.getTargetForStage()
                .getAllVariableNamesInScopeByType('');
            sort(stageVariables);
            const stageVariableItems = stageVariables.map((name: string) => [name, name]);

            /*
             * 「谁」不一定是一格输入。
             *
             * 现在的 sensing_of 把它放在一块菜单积木里（OBJECT 输入 + 影子块），可
             * 别处生成的 sb3 会把它直接写成这块积木自己的一个字段，那格输入压根不
             * 存在。这里硬读 `inputs.OBJECT.shadow` 就是一个 TypeError —— 而这段
             * 代码是在 jsonInit 里跑的（下拉框一造出来就问一次选项），所以抛出去
             * 的不是「菜单空了」，是**整串脚本建到一半炸掉**：已经建好的半截留在
             * 工作区原点上，用户看到的就是积木被挤成一堆。见 BlocksPanel 的 put。
             *
             * 读不出选的是谁，就按舞台答 —— 跟「菜单里插了别的积木」同一个出口。
             */
            const slot = block.inputs?.OBJECT;
            const chosen = slot ?
                (slot.shadow !== slot.block ?
                    // Something is dropped on the menu; Scratch 2 answered with
                    // the stage's options and so does this.
                    undefined :
                    lookup.getBlock(slot.shadow)?.fields?.OBJECT?.value) :
                block.fields?.OBJECT?.value;
            if (chosen === undefined || chosen === null) {
                return stageOptions.concat(stageVariableItems);
            }
            if (chosen === '_stage_') {
                return stageOptions.concat(stageVariableItems);
            }
            const other = vm.runtime.getSpriteTargetByName(chosen);
            const spriteVariables: string[] = other ?
                other.getAllVariableNamesInScopeByType('', true) : [];
            sort(spriteVariables);
            return spriteOptions.concat(spriteVariables.map((name: string) => [name, name]));
        };

        this.jsonInit({
            message0: blockly.Msg.SENSING_OF,
            args0: [
                {type: 'field_dropdown', name: 'PROPERTY', options},
                {type: 'input_value', name: 'OBJECT'}
            ],
            output: true,
            colour: sensing.primary,
            colourSecondary: sensing.secondary,
            colourTertiary: sensing.tertiary,
            outputShape: blockly.OUTPUT_SHAPE_ROUND
        });
    };

    // Whether the tick beside a reporter in the palette is on: the monitor
    // says so, not the flyout.
    blockly.VerticalFlyout.getCheckboxState = (blockId: string): boolean => {
        const monitored = vm.runtime.monitorBlocks._blocks[blockId];
        return monitored ? monitored.isMonitored : false;
    };

    // The little light on an extension category, which says whether its
    // hardware is connected.
    blockly.FlyoutExtensionCategoryHeader.getExtensionState = (extensionId: string): Any =>
        (vm.getPeripheralIsConnected(extensionId) ?
            blockly.StatusButtonState.READY :
            blockly.StatusButtonState.NOT_READY);

    // Clicking a note in a music block plays it.
    blockly.FieldNote.playNote_ = (noteNum: number, extensionId: string): void => {
        vm.runtime.emit('PLAY_NOTE', noteNum, extensionId);
    };

    // localeCompare builds a collator every call; one built once is much
    // faster, and these lists are sorted often.
    const collator = new Intl.Collator([], {sensitivity: 'base', numeric: true});
    blockly.scratchBlocksUtils.compareStrings = (a: string, b: string): number =>
        collator.compare(a, b);

    // Every browser this runs in supports 3D transforms; answering without
    // measuring skips a style recalculation at startup.
    blockly.utils.is3dSupported = (): boolean => true;

    blockly.getAllTargets = (): Any[] => vm.runtime.targets;

    /*
     * Right-clicking a script offers to move it to another file.
     *
     * Dragging it there is the other way, and the direct one, but only if both
     * files are open; this works from anywhere, which is what makes filing a
     * script found by accident bearable.  Only whole scripts move -- a block
     * in the middle of one belongs to the script, not to a file.
     */
    /*
     * Added where the menu is shown rather than through `customContextMenu`.
     *
     * That hook is a block member, and scratch-blocks' own blocks mix one in:
     * a `define` block, a call to a custom block.  Mixing in a member the
     * block already has is an error it refuses outright -- "Mixin will
     * overwrite block members" -- so putting one on every block's prototype
     * makes every custom block throw as it is built.
     */
    const addMoveOption = (block: Any, options: Any[]): void => {
        if (block.isInFlyout || block.getParent() || !block.workspace) {
            return;
        }
        const view = viewOfWorkspace(block.workspace);
        if (!view || listFiles(view.targetId).length < 2) {
            return;
        }
        const blockId = block.id;
        options.push({
            enabled: true,
            text: t('移动到积木页…'),
            callback: () => requestMove({
                targetId: view.targetId,
                blockId,
                fromFileId: view.fileId
            })
        });
    };

    // Whose menu is being put up, so the items can be added to the list on its
    // way to being drawn.  A workspace's own menu leaves this null.
    let forBlock: Any = null;
    const realShow = blockly.ContextMenu.show;
    blockly.ContextMenu.show = function (this: Any, e: Any, options: Any[], rtl: boolean): Any {
        if (forBlock) {
            addMoveOption(forBlock, options);
            forBlock = null;
        }
        return realShow.call(this, e, options, rtl);
    };
    const showMenu = blockly.BlockSvg.prototype.showContextMenu_;
    blockly.BlockSvg.prototype.showContextMenu_ = function (this: Any, e: Any): void {
        forBlock = this;
        try {
            showMenu.call(this, e);
        } finally {
            forBlock = null;
        }
    };
};
