import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {tokenizer} from 'acorn';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../parser.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {dslTokens, parseDsl} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const equal = (a, b) => assert.equal(dslTokens(a), dslTokens(b));
const different = (a, b) => assert.notEqual(dslTokens(a), dslTokens(b));

const original = '@color("#aabbcc") @at(-10, +20) @size(300, 200) frame("😀", () => { @id("root") when.flagclicked(() => { looks.say("hi"); }); });';
const formatted = `/* before */ @color( "#aabbcc" )
@at( -10 , +20 ) @size( 300 , 200 ) frame ( "😀", () => {
    @id( "root" ) when.flagclicked( () => { /* body */ looks.say( 'hi' ); } );
} ); // after`;
equal(original, formatted);
assert.deepEqual(parseDsl(original).diagnostics, []);
for (const [from, to] of [['#aabbcc', '#aabbcd'], ['root', 'other'], ['-10', '-11'], ['300', '301']]) {
    different(original, original.replace(from, to));
}
different(original, original.replace('@id("root") ', ''));
different(original, original.replace('@color("#aabbcc") @at(-10, +20)', '@at(-10, +20) @color("#aabbcc")'));
different('@id("x") looks.say("a"); looks.say("b");', 'looks.say("a"); @id("x") looks.say("b");');
different('looks.say("a"); @id("x")', '@id("x") looks.say("a");');
different('@id("x")', '');
different('@at(1, 2) looks.say("a");', '@at(1.0, 2) looks.say("a");');
different('@id("a") looks.say("a");', '@id("\\u0061") looks.say("a");');
different('@id("a b") looks.say("a");', '@id("ab") looks.say("a");');
equal('@note(null, -1, 100, 50) comment("@id(\\\"x\\\")");',
    '@note( null , -1 , 100 , 50 ) /* gap */ comment("@id(\\\"x\\\")");');
different('@note(null, -1, 100, 50) comment("n");', '@note(0, -1, 100, 50) comment("n");');
equal('@warp @global @reporter @collapsed define("f", () => {});',
    '@warp\n@global /* gap */ @reporter @collapsed define ( "f" , () => {} );');
different('@boolean define("f", () => {});', '@reporter define("f", () => {});');

// Token proof is lexical, not DSL validation: nested frames must not lose decorations.
const nested = '@color("#112233") frame("outer", () => { @color("#445566") frame("inner", () => { @id("x") looks.say("a"); }); });';
equal(nested, nested.replaceAll(';', ';\n'));
different(nested, nested.replace('#445566', '#445567'));
assert.equal(parseDsl(nested).diagnostics[0].code, 'E_FRAME');

const hostile = 'looks.say("😀 @color(\\\"#abcdef\\\") @id(\\\"x\\\")"); looks.say(\'@at(1,2)\'); looks.say(`@note(null, 1, 2, 3) ${`nested @id("x") ${"@warp"}`}`);';
const ordinaryTokens = [];
for (const token of tokenizer(hostile, {ecmaVersion: 2022})) ordinaryTokens.push([token.type.label, token.value]);
assert.equal(dslTokens(hostile), JSON.stringify(ordinaryTokens));
equal(hostile, `// @bogus(\n${hostile}\n/* @color("bad") @at(invalid) */`);
different(hostile, hostile.replace('nested @id', 'changed @id'));
for (const invalid of ['@unknown looks.say("a");', '@at(1) looks.say("a");', '@at(1e2, 2) looks.say("a");',
    '@id(\'x\') looks.say("a");', '@color("\\q") frame("f", () => {});', '@warp(1) define("f", () => {});',
    '@note(null, 1, 2) comment("n");', 'looks.say("unterminated);', '/@id("x")/']) {
    assert.throws(() => dslTokens(invalid), undefined, invalid);
}
console.log('DSL token proof: decorators, boundaries, hostile strings/templates, and invalid input passed');
