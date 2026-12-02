import test from 'node:test';
import assert from 'node:assert/strict';
import {guides} from '../lib/guides.mjs';
import {commandHelp} from '../lib/project-guides.mjs';
import {validateToolArgs} from '../lib/tool-contract.mjs';

test('examples guide is registered everywhere a topic is listed', () => {
    const guide = guides.examples;
    assert.ok(guide);
    assert.match(guides.start, /guide examples/);
    assert.match(guides.project, /guide examples/);
    assert.match(commandHelp.guide, /examples/);
    assert.deepEqual(validateToolArgs('get_guide', {topic: 'examples'}), {topic: 'examples'});
});

test('examples guide has the index, four examples, the check routine and the error code table', () => {
    const guide = guides.examples;
    for (const needle of [/1\. Index/, /2\. Complete examples/, /3\. After writing/, /4\. Error codes/,
        /Example 1, shoot-em-up/, /Example 2, backpack/, /Example 3, a multi-scene game/, /Example 4, sets and callbacks/,
        /E_UNKNOWN_VAR/, /E_AMBIGUOUS_VAR/, /E_SLOT_TYPE/, /E_DEGRADED_WRITE/, /E_MDT_MISSING/, /E_MDT_RECEIVER/, /E_UNKNOWN_SCENE/,
        /E_PARAM_SHADOWED/, /W_GANDI_ONLY/, /gandi arrange/, /test-check/]) assert.match(guide, needle);
    assert.doesNotMatch(guide, /\$\{|`|undefined|\[object Object\]/);
});
