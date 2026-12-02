/**
 * 「如果 ⟨⟩ 那么 () 否则 ()」的可扩展版：右端 ➕ 加一条「否则如果 ⟨⟩ 那么 ()」。
 *
 *     如果 <c1> 那么 (a) 否则如果 <c2> 那么 (b) 否则 (c)  ⊖ ⊕
 *
 * 做法照抄 gandi-blocks 里「如果」积木的「否则如果」（CONTROL_IF_MIXIN）和带下拉的
 * 运算积木（VARIADIC_OPERATOR_MIXIN），包括那几条事件顺序；定义放在这边、在积木库
 * 加载后盖上去，是为了不用重新编译 gandi-blocks，这块积木只在编辑器里换个壳。
 *
 * input 名：第一条是原来的 CONDITION / THEN，第 i 条（i ≥ 2）是 CONDITIONi / THENi，
 * 最后是 ELSE。条数记在 mutation 上：`items` 是带条件的分支数（含第一条），`prefix`
 * 写 `CONDITION,THEN` —— VM 的 isStaleInput 按这两项认出 ➖ 收掉的那几格（和扩展积木
 * 的可扩展参数同一条规则），解释器和编译器也按 `items` 读。只有一条时不写 mutation，
 * 和从前的积木一个字节都不差。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 最多几条带条件的分支。防坏数据把循环跑飞，不是产品限制。 */
const MAX_BRANCHES = 64;

/** ➕➖ 那一格的名字。 */
const TAIL = 'TERNARY_TAIL';

const condName = (i: number): string => (i <= 1 ? 'CONDITION' : `CONDITION${i}`);
const thenName = (i: number): string => (i <= 1 ? 'THEN' : `THEN${i}`);

let installed = false;

/**
 * 盖上可扩展版定义。积木库加载完、任何积木建出来之前调一次。
 * @param blockly 积木库。
 */
export const installTernaryBlock = (blockly: Any): void => {
    if (installed || !blockly.Blocks.operator_ternary) {
        return;
    }
    installed = true;
    const Events = blockly.Events;
    const msg = (key: string, fallback: string): string => blockly.Msg[key] || fallback;

    blockly.Blocks.operator_ternary = {
        init (this: Any): void {
            this.jsonInit({
                category: blockly.Categories.operators,
                extensions: ['colours_operators', 'output_string']
            });
            this.setInputsInline(true);
            this.branchCount_ = 1;
            this.appendValueInput('CONDITION').setCheck('Boolean')
                .appendField(msg('OPERATORS_TERNARY_IF', 'if'));
            this.appendValueInput('THEN').appendField(msg('OPERATORS_TERNARY_THEN', 'then'));
            this.appendValueInput('ELSE').appendField(msg('OPERATORS_TERNARY_ELSE', 'else'));
            this.appendTernaryTail_();
        },

        mutationToDom (this: Any): Element | null {
            if (this.branchCount_ <= 1) {
                return null;
            }
            const container = document.createElement('mutation');
            container.setAttribute('items', String(this.branchCount_));
            container.setAttribute('prefix', 'CONDITION,THEN');
            return container;
        },

        /*
         * 只建 input 不垫 shadow：XML 里 `<value name="THEN2">` 自带内容，Blockly 处理完
         * mutation 之后自己接上。
         */
        domToMutation (this: Any, xml: Element): void {
            const items = parseInt(xml.getAttribute('items') || '', 10);
            this.updateTernaryShape_(Number.isNaN(items) ? 1 : items, false);
        },

        /** 发 BlockChange 用的 mutation 文本，永远是一个真元素（VM 对 null 会抛）。 */
        ternaryMutationText_ (this: Any): string {
            const dom = this.mutationToDom();
            return dom ? blockly.Xml.domToText(dom) : '<mutation items="1" prefix="CONDITION,THEN"></mutation>';
        },

        appendTernaryTail_ (this: Any): void {
            const tail = this.appendDummyInput(TAIL);
            if (!blockly.FieldPlus) {
                return;
            }
            if (this.branchCount_ > 1) {
                tail.appendField(new blockly.FieldPlus(function (this: Any) {
                    this.sourceBlock_.changeTernaryShape_(this.sourceBlock_.branchCount_ - 1);
                }, msg('OPERATORS_TERNARY_REMOVE', 'remove else if'), true));
            }
            tail.appendField(new blockly.FieldPlus(function (this: Any) {
                this.sourceBlock_.changeTernaryShape_(this.sourceBlock_.branchCount_ + 1);
            }, msg('OPERATORS_TERNARY_ADD', 'add else if')));
        },

        /** 给新的「那么」垫一个空的文字占位。建的过程不发事件，连接那一步要发。 */
        attachThenShadow_ (this: Any, input: Any): void {
            let shadow: Any;
            Events.disable();
            try {
                shadow = this.workspace.newBlock('text');
                shadow.setFieldValue('', 'TEXT');
                shadow.setShadow(true);
                if (!this.isInsertionMarker()) {
                    shadow.initSvg();
                    shadow.render(false);
                }
            } finally {
                Events.enable();
            }
            if (!Events.getGroup()) {
                Events.setGroup(true);
            }
            Events.fire(new Events.Create(shadow));
            shadow.outputConnection.connect(input.connection);
            input.connection.setShadowDom(blockly.Xml.blockToDom(shadow));
        },

        /** 拆掉一格，用户插在里面的积木断开留在工作区上（先摘 shadowDom 再断，见 CONTROL_IF_MIXIN）。 */
        removeTernaryInput_ (this: Any, name: string): void {
            const doomed = this.getInput(name);
            if (!doomed) {
                return;
            }
            if (doomed.connection) {
                doomed.connection.setShadowDom(null);
                const child = doomed.connection.targetBlock();
                if (child && !child.isShadow()) {
                    child.unplug();
                    if (child.bumpNeighbours_) {
                        child.bumpNeighbours_();
                    }
                }
            }
            this.removeInput(name, true);
        },

        updateTernaryShape_ (this: Any, count: number, withShadows: boolean): void {
            const want = Math.max(1, Math.min(MAX_BRANCHES, count));
            if (want === this.branchCount_) {
                return;
            }
            const wasRendered = this.rendered;
            if (this.getInput(TAIL)) {
                this.removeInput(TAIL);
            }
            for (let i = this.branchCount_ + 1; i <= want; i++) {
                this.appendValueInput(condName(i)).setCheck('Boolean')
                    .appendField(msg('OPERATORS_TERNARY_ELSEIF', 'else if'));
                const then = this.appendValueInput(thenName(i))
                    .appendField(msg('OPERATORS_TERNARY_THEN', 'then'));
                // 新的一条排在「否则」前面
                this.moveInputBefore(condName(i), 'ELSE');
                this.moveInputBefore(thenName(i), 'ELSE');
                if (withShadows) {
                    this.attachThenShadow_(then);
                }
            }
            for (let i = this.branchCount_; i > want; i--) {
                this.removeTernaryInput_(thenName(i));
                this.removeTernaryInput_(condName(i));
            }
            this.branchCount_ = want;
            this.appendTernaryTail_();
            if (wasRendered && !this.isInsertionMarker()) {
                this.initSvg();
                this.render();
            }
        },

        /*
         * 改形状并告诉 VM。先改形状、发 mutation，再垫占位：VM 收到占位的 move 事件时
         * 按父积木当前的 mutation 判断这一格在不在，mutation 没到就会被当成过期的丢掉。
         */
        changeTernaryShape_ (this: Any, count: number): void {
            const want = Math.max(1, Math.min(MAX_BRANCHES, count));
            if (want === this.branchCount_) {
                return;
            }
            Events.setGroup(true);
            try {
                const from = this.branchCount_;
                const oldMutation = this.ternaryMutationText_();
                this.updateTernaryShape_(want, false);
                Events.fire(new Events.BlockChange(this, 'mutation', null, oldMutation, this.ternaryMutationText_()));
                for (let i = from + 1; i <= want; i++) {
                    const input = this.getInput(thenName(i));
                    if (input) {
                        this.attachThenShadow_(input);
                    }
                }
                if (this.rendered && !this.isInsertionMarker()) {
                    this.render();
                }
                if (this.rendered && this.bumpNeighbours_) {
                    this.bumpNeighbours_();
                }
            } finally {
                Events.setGroup(false);
            }
        }
    };
};
