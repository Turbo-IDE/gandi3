/** Runtime-neutral grammar basics. No VM, browser, filesystem, catalogue or installed schema dependencies. */
export const dslGuides = Object.freeze({
    syntax: `Static DSL grammar (available offline; not the current project's block catalogue).
The DSL reads like JavaScript but is never executed: it compiles to blocks and prints back from blocks unchanged. Control flow, operators and variables use JavaScript syntax (below); every other block is category.block(value, menu, () => { ... }) in visual slot order, named {INPUT: value, FIELD: "option"} is optional. Query gandi blocks QUERY / get_blocks_help in the paired editor for exact opcodes, fields, menus and installed extension shapes. Never infer availability from an example.
Core event hats use when.name(..., () => { ... }); other hats use their real category.block name, e.g. control.start_as_clone(() => {}). when.start_as_clone is NOT an alias. Every schema hat begins a separate script; ordinary top-level commands form a stack. @at(x, y) begins a separate positioned stack. A callback contains the hat's script body.
Example core scripts:
control.start_as_clone(() => { looks.show(); });
when.flagclicked(() => { looks.say("ready"); });
Put @at(x, y), @warp, @global, @reporter, @boolean, @collapsed or @id("id") before a top-level script as applicable. @warp/@global/@reporter/@boolean apply to define(). Use /** comment */ before a block.
JavaScript-style syntax (variables and lists that already exist in the project are used by name; declare only to create one: const score = stage.variable("score", 0); const items = sprite.list("items", []); let is accepted too. A for loop counter must also exist or be declared, e.g. const i = sprite.variable("i", 0);):
when.flagclicked(() => {
    score = 0;                       // set; score += 1, score -= 1, score++ change by; score *= 2 is score = score * 2
    while (true) {                   // forever; while (cond) { } repeats while cond; break; and continue; work inside while/for
        if (score > 10 && !sensing.mousedown()) { stop("all"); }
        else if (score <= 0) { score += 1; }
        else { looks.say(\`score \${score}\`); }
        for (let i = 1; i <= 10; i++) { items.push(i * 2); }   // counts the declared variable i from 1 to 10
        repeat(3, () => { motion.movesteps(10); });            // also repeatUntil(cond, () => {}), wait(1), waitUntil(cond)
    }
});
define("clamp %n", (n) => { return n > 10 ? 10 : n; });  // return value; only inside define() (a return statement elsewhere is E_RETURN_OUTSIDE; stop("this script") ends a script)
Operators: + - * / % ** with normal JavaScript precedence; comparisons == != < > <= >= ===; && || ! (operands must be Boolean blocks: write x != 0, not x); c ? a : b; template strings; Math.round/abs/floor/ceil/sqrt/log/log10/exp; sin/cos/tan/asin/acos/atan (DEGREES, not Math.sin); random(a, b); s.length, s.includes(t), s[i]; lists: L.push(v), L.insert(i, v), L.remove(i), L.clear(), L[i], L[i] = v, L.length, L.includes(v), L.indexOf(v).
Traps: indexes (s[i], L[i], L.insert, L.remove, L.indexOf) start at 1, and indexOf returns 0 when missing. + joins text when either side is a string literal, template or join, otherwise adds numbers. == ignores case and compares numeric text as numbers; === is case-sensitive. % takes the divisor's sign (-7 % 3 is 2). a < b < c is an error: write a < b && b < c. for supports only for (let i = 1; i <= n; i++) over an existing or declared variable (no for...of, no other start, bound or step; other forms are E_UNSUPPORTED_FOR) and differs from JavaScript: n is re-evaluated every round; n = 2.5 runs 3 rounds (JS 2); changing i inside the body does not change the iteration; after the loop i equals n (JS n + 1); when n < 1, i is not set to 1 and keeps its old value. x = x + 1 and x += 1 are different blocks (set vs change), both kept as written. A define() parameter cannot be assigned: copy it into a declared variable. break;/continue; are not valid inside repeat/repeatUntil callbacks: write control.break() there. More traps: s.includes, L.includes and L.indexOf ignore case; < and > compare as strings when a side is text; NaN comparisons fall back to string comparison (NaN > 1 and NaN >= 1 are true, NaN <= 1 false, NaN == NaN true); (12345).length is 5; "" == 0 is false; s2 + s3 on two text variables adds numbers (0), it does not join: use a template string; a text variable "3" + 4 is 7; 1 === "1" is true because === is only case-sensitive equality, not type equality; s[0] and out-of-range indexes give an empty string (a literal 0 index warns W_INDEX_FROM_ONE); random(a, b) is an integer only when both are integers, and swaps a > b; x / 0 is Infinity (0 / 0 NaN), x % 0 is NaN.
Gandi-only blocks (original Scratch cannot open a project that has them; check warns W_GANDI_ONLY): ===, !==, **, Math.pow, c ? a : b, break, continue, switch.
switch (x) { case 1: ...; break; default: ... } is the match block (control_switch): compares like == (ignores case, numeric text as numbers), runs only the first matching case; every case except the last must end with break, no fall-through, no shared case labels, default only last; inside a case break ends the case, so leave an enclosing loop with control.break(). Not supported: function expressions, new, typeof, ??, do...while, async. Objects and arrays are accepted only where the syntax uses them: named arguments {INPUT: value}, expandable parameter groups ({key: value} or [a, b]) and hat callback parameters ((level) => {...}), never as values.
Typed literal helpers preserve input kinds (e.g. int(3), text("10")); null means an absent input, _ an empty input. Expandable slots depend on the queried schema; do not guess numbered slots or extension parameters.
Expandable (plus/minus) parameter groups: fixed arguments first, then one array or object per group: gandiScene.switchToWithParams("level2", {level: 3, hard: 1}) (key = value pairs as an object; [["key", value], ...] when a key is not a plain identifier or repeats), gandiScene.runScenes(["a", "b"]) (one slot per entry), operator.add(a, b, c, d) and operator.arithmetic(a, "+", b, "-", c) for several operands. An empty group is {} or omitted when the block allows zero; above the block's maximum is E_DYNAMIC_LIMIT. Hat callback parameters name the hat's parameter ovals: gandiScene.whenSceneStartsWithParams((level, hard) => { looks.say(level); }) creates two ovals called level and hard that the body reads directly (never assigned; more parameters than ovals is E_HAT_PARAMS). Only hats whose ovals can be renamed (such as whenSceneStartsWithParams) write the parameter name into the oval; for fixed ovals (whenSceneMessage has DATA) the callback name is only an alias and the block keeps its real name, which is what a re-read prints.
With the Advanced Data Structures extension installed the project also gets object/list/set literals, property paths, typeof, new Set() and for...of as sugar over its blocks: gandi guide data-structures.`,
    procedures: `Static custom-block grammar (available offline). Query the paired editor's pages and get_blocks_help for the current project's procedures and installed blocks.
define("go %n", (steps) => { motion.movesteps(steps); });
call["go %n"](10);
Always use the FULL template inside brackets. Parameters: %n number, %s text, %b boolean, %c command-stack callback. Use @warp for no-refresh, @reporter or @boolean for value-producing procedure shapes.
define("wrap %c", (body) => { body(); });
call["wrap %c"](() => { looks.say("hi"); });
Dropdown and colour parameters (%s or %n only): put @menu(param, ["option", ...]) (double-quoted strings) and @colour(param, ...) before define(); call with one of the options / a "#rrggbb" string. Removing the decorator turns the parameter back into a plain input.
@menu(dir, ["left", "right"])
define("turn %s[dir]", (dir) => { looks.say(dir); });
call["turn %s"]("left");
Procedure definitions and calls can live on different pages of the same target. Only a MODULE can define @global blocks (adding @global elsewhere is rejected; deleting @global makes the block local again); availability across targets/scenes depends on module scope and the live project. The GUI also supports branch arguments, palette categories and hover text; not all are expressible in DSL. Static examples do not promise these runtime capabilities.`,
    frames: `Static frame grammar (available offline). Frames group scripts on a block page; they are not runtime loops or scene definitions.
@at(100, 100) @size(500, 300) @color("#334455")
frame("lifecycle", () => {
    @at(20, 30) control.start_as_clone(() => { looks.show(); });
    @at(20, 150) when.flagclicked(() => { looks.say("ready"); });
});
Frame script coordinates are relative to the frame. Optional @locked and @collapsed preserve frame properties. Procedure decorators such as @warp on define() are supported inside frames. Frames cannot nest and must contain at least one script; declarations belong outside frame(). Query gandi blocks / get_blocks_help for any non-core or extension hats used inside a frame.`,
    comments: `Static comment grammar (available offline). Comments contain Markdown. Write /** explanation */ above a block to attach a comment (on a value block write (/** explanation */ expression)); plain // and /* */ comments are not stored and warn W_COMMENT_DROPPED. Detached notes use @note(x, y, width, height) comment("Markdown with \\n-escaped lines").
Draggable snippets use fenced gandi-dsl sections, optionally with a label, inside Markdown; XML blocks fences are not draggable. Example:
/**
A clone lifecycle example:
\`\`\`gandi-dsl clone
control.start_as_clone(() => { looks.show(); });
\`\`\`
*/
when.flagclicked(() => { looks.say("ready"); });
Snippets use the same declarative DSL as block pages; JavaScript expressions never execute. Compilation depends on the target's live variables, custom blocks and installed extension schema. Query gandi blocks / get_blocks_help and read the real target pages; offline text cannot establish current availability.`
});

/** Returns static grammar only; dynamic/unknown topics must be queried against the paired runtime. */
export const getDslGuide = topic => Object.prototype.hasOwnProperty.call(dslGuides, topic) ? dslGuides[topic] :
    `Topic ${String(topic)} is not an offline DSL basics topic. Query get_guide / gandi guide in the paired editor; current project state, extensions, opcodes, fields and menus require runtime discovery.`;

export const hasDslGuide = topic => Object.prototype.hasOwnProperty.call(dslGuides, topic);
export const dslGuideTopics = Object.freeze(Object.keys(dslGuides));
export const dslGuideMetadata = Object.freeze({scope: 'static-grammar', offline: true,
    runtimeQuery: 'get_blocks_help / gandi blocks QUERY', topics: dslGuideTopics});
