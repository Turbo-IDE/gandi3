/**
 * Blockly definitions for Gandi's `isDynamic` extension blocks (Python in Gandi
 * among them).
 *
 * A dynamic block has no single fixed shape: every instance carries its own
 * `blockInfo` JSON inside a `<mutation>` element, and the shape is rebuilt from
 * that JSON each time XML is loaded.  The legacy editor builds such blocks with
 * a factory — `init` + `mutationToDom` + `domToMutation` — while Gandi 3 used to
 * skip them entirely (`extensions.ts` recorded them as unsupported), so every
 * Python block fell back to the grey "extension not loaded" placeholder even
 * after the extension had loaded successfully.
 *
 * Ported from the legacy bundle, with two defensive additions:
 *  - `init` starts from the VM's static JSON, so projects saved *without* a
 *    mutation still get labels and inputs instead of an empty shell;
 *  - unknown argument types degrade to a plain value input instead of throwing
 *    "Message index %n out of range" mid-load.
 *
 * Ordering matters: the VM writes `<mutation>` before `<value>`/`<field>`
 * (blocks.js `blockOpenToXML`) and Blockly's `blockToDom` does the same, so
 * `domToMutation` always runs before connections are attached — rebuilding
 * inputs inside it is safe.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** One entry of a converted category's `blocks` array: {info, json?, xml?}. */
export interface DynamicBlockEntry {
    info: Any;
    json?: Any;
    xml?: string;
}

/** BlockType values (scratch-vm extension-support/block-type.js). */
const STATEMENT_TYPES = new Set(['command', 'conditional', 'loop']);
const HAT_TYPES = new Set(['hat', 'event']);
/** ArgumentType values (scratch-vm extension-support/argument-type.js). */
const VALUE_ARG_TYPES = new Set(['string', 'number']);
const BOOLEAN_ARG_TYPE = 'Boolean';

const hasRealInfo = (info: Any): boolean =>
    Boolean(info && (info.blockType || info.text));

/**
 * Build the Blockly definition object for one dynamic extension block.
 * @param blockly The Blockly namespace (needs OUTPUT_SHAPE_* constants).
 * @param categoryInfo The converted category this block belongs to
 *                     (provides `menuInfo` for dropdown arguments).
 * @param entry The converted block `{info, json, xml}`.
 * @param runtime The VM runtime (provides `_convertMenuItems`).
 * @returns An object to install as `blockly.Blocks[type]`.
 */
export const makeDynamicExtensionBlock = (
    blockly: Any,
    categoryInfo: Any,
    entry: DynamicBlockEntry,
    runtime: Any
): Any => {
    const type = `${categoryInfo.id}_${entry.info.opcode}`;
    const staticJson: Any = entry.json;

    /**
     * Interpolate one text line of the instance's `blockInfo`, pushing an arg
     * descriptor for every placeholder actually emitted so `%n` and `args`
     * always pair 1:1 (interpolate_ throws otherwise).
     */
    const convertLine = (line: string, info: Any, args: Any[]): string =>
        String(line).replace(/\[(.+?)]/g, (match, name) => {
            const arg = info.arguments && info.arguments[name];
            if (!arg) return match; // not declared: show the literal text
            if (arg.menu) {
                const menuInfo = categoryInfo.menuInfo && categoryInfo.menuInfo[arg.menu];
                const options = menuInfo && runtime && typeof runtime._convertMenuItems === 'function' ?
                    runtime._convertMenuItems(menuInfo.items) : null;
                // Missing menu degrades to a value input rather than %n out of range.
                args.push(options ? {type: 'field_dropdown', name, options} :
                    {type: 'input_value', name});
            } else if (VALUE_ARG_TYPES.has(arg.type)) {
                args.push({type: 'input_value', name});
            } else if (arg.type === BOOLEAN_ARG_TYPE) {
                args.push({type: 'input_value', name, check: 'Boolean'});
            } else {
                // color / note / image / … : legacy threw here; a value input keeps
                // the message indices valid and the shape usable.
                args.push({type: 'input_value', name});
            }
            return `%${args.length}`;
        });

    /** Build the interleaved message/args lines the way the VM lays them out. */
    const buildLines = (info: Any): Array<{message: string; args: Any[]}> => {
        const texts: string[] = Array.isArray(info.text) ? info.text :
            (info.text ? [info.text] : []);
        const branchCount = Number(info.branchCount) || 0;
        const lines: Array<{message: string; args: Any[]}> = [];
        let textIndex = 0;
        let branchIndex = 0;
        // Same interleaving as runtime._convertBlockForScratchBlocks:
        // text line, then a substack slot, repeat.
        while (textIndex < texts.length || branchIndex < branchCount) {
            if (textIndex < texts.length) {
                const args: Any[] = [];
                const message = convertLine(texts[textIndex], info, args);
                lines.push({message, args});
                textIndex += 1;
            }
            if (branchIndex < branchCount) {
                lines.push({
                    message: '%1',
                    args: [{
                        type: 'input_statement',
                        name: branchIndex > 0 ? `SUBSTACK${branchIndex + 1}` : 'SUBSTACK'
                    }]
                });
                branchIndex += 1;
            }
        }
        return lines;
    };

    return {
        init(this: Any): void {
            /*
             * Full static JSON when the VM provides one: labels, inputs and
             * connections are already right for the category-level info, so a
             * project whose block carries no mutation still renders properly.
             * A minimal shell (legacy behaviour) is only the last resort.
             */
            const base: Any = staticJson ? {...staticJson, type} : {
                type,
                inputsInline: true,
                category: categoryInfo.name,
                colour: categoryInfo.color1,
                colourSecondary: categoryInfo.color2,
                colourTertiary: categoryInfo.color3
            };
            if (!staticJson && (entry.info.blockIconURI || categoryInfo.blockIconURI)) {
                base.extensions = ['scratch_extension'];
            }
            this.jsonInit(base);
            /*
             * Before any mutation is read, clone/copy must still carry a usable
             * blockInfo — the instance's own info, not '{}', otherwise a
             * pasted block would rebuild itself empty.
             */
            this.blockInfoText = JSON.stringify(entry.info || {});
            this.needsBlockInfoUpdate = true;
        },
        mutationToDom(this: Any): Any {
            const el = document.createElement('mutation');
            el.setAttribute('blockInfo', this.blockInfoText);
            return el;
        },
        domToMutation(this: Any, xmlElement: Any): void {
            const raw = xmlElement && typeof xmlElement.getAttribute === 'function' ?
                xmlElement.getAttribute('blockInfo') : null;
            if (!raw) return; // no info: keep whatever init built
            let info: Any;
            try {
                info = JSON.parse(raw);
            } catch {
                return;
            }
            // '{}' or a damaged payload: keep the init shape instead of emptying.
            if (!hasRealInfo(info)) return;
            this.blockInfoText = raw;
            delete this.needsBlockInfoUpdate;

            /*
             * init may already have attached connections from the static JSON;
             * the mutation's blockType is authoritative.  For known types drop
             * all three connections first, then rebuild — this runs during XML
             * load, before any value/field child is connected, so nothing can
             * be plugged in yet.  Unknown types keep whatever init set.
             */
            const knownType = STATEMENT_TYPES.has(info.blockType) ||
                HAT_TYPES.has(info.blockType) ||
                info.blockType === 'reporter' || info.blockType === BOOLEAN_ARG_TYPE;
            if (knownType) {
                this.setOutput(false);
                this.setPreviousStatement(false);
                this.setNextStatement(false);
            }
            switch (info.blockType) {
            case 'command':
            case 'conditional':
            case 'loop':
                this.setOutputShape(blockly.OUTPUT_SHAPE_SQUARE);
                this.setPreviousStatement(true);
                this.setNextStatement(!info.isTerminal);
                break;
            case 'reporter':
                this.setOutput(true);
                this.setOutputShape(blockly.OUTPUT_SHAPE_ROUND);
                this.setCheckboxInFlyout(!info.disableMonitor);
                break;
            case BOOLEAN_ARG_TYPE:
                this.setOutput(true);
                this.setOutputShape(blockly.OUTPUT_SHAPE_HEXAGONAL);
                break;
            case 'hat':
            case 'event':
                this.setOutputShape(blockly.OUTPUT_SHAPE_SQUARE);
                this.setNextStatement(true);
                break;
            default:
                break; // unknown type: keep the connections init set
            }
            if (info.color1 || info.color2 || info.color3) {
                this.setColour(info.color1, info.color2, info.color3);
            }

            // Rebuild inputs: drop the ones init created, then interpolate.
            for (const input of this.inputList.slice()) {
                this.removeInput(input.name, true);
            }
            for (const line of buildLines(info)) {
                this.interpolate_(line.message, line.args);
            }
        }
    };
};
