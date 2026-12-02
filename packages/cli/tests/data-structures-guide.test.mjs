import test from 'node:test';
import assert from 'node:assert/strict';
import {guides} from '../lib/guides.mjs';
import {commandHelp} from '../lib/project-guides.mjs';
import {validateToolArgs} from '../lib/tool-contract.mjs';

test('data-structures guide is registered and carries the measured traps', () => {
    const guide = guides['data-structures'];
    assert.ok(guide);
    for (const needle of [/test\.moreDataTypes/, /same\(a, b\)/, /size\(x\) > 0/, /SafeObject/, /W_FOREACH_BREAK/,
        /E_PARAM_SHADOWED/, /merge\(a, b\)/, /autoCreate/, /ext\["my-ext"\]/]) assert.match(guide, needle);
    assert.match(guides.syntax, /gandi guide data-structures/);
    assert.match(guides.variables, /guide data-structures/);
    assert.match(guides.start, /data-structures/);
    assert.match(commandHelp.guide, /data-structures/);
    assert.deepEqual(validateToolArgs('get_guide', {topic: 'data-structures'}), {topic: 'data-structures'});
});

test('data-structures guide states the compiled-versus-interpreted number rules, the Scratch list limits and the error codes', () => {
    const guide = guides['data-structures'];
    for (const needle of [/interpreter: n = 7 holds the TEXT "7"/, /compiled \(the default mode of a project\)/, /same\("5", 5\) is true/,
        /JSON\.parse of a numeric constant returns ""/, /o\.k = "5" cannot store text when compiled/, /E_MDT_MISSING/, /E_MDT_RECEIVER/,
        /getScratchList/, /E_MDT_SHADOWED/, /E_MDT_NUMBER/, /o != 0 is NOT a fix/, /ads\.indexStart\(0\) inside the same script/,
        /list\.splice is not a function/, /reduce on an object adds its values/]) assert.match(guide, needle);
    // 旧说法不能再出现：「n = 7 得到文字 "7"」只在解释模式成立
    assert.doesNotMatch(guide, /A variable set with n = 7 holds the TEXT "7" \(Scratch rule\) and stays text/);
});
