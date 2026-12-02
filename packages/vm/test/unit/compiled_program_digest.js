const {test} = require('tap');
const crypto = require('crypto');
const {sha256Hex, canonicalJSON, programDigest, trustDigest} = require('../../src/release/program-digest');

test('sha256 matches the reference implementation, including the padding edge cases', t => {
    // lengths around the 55/56/63/64-byte padding boundaries, empty, ASCII, multi-byte UTF-8 and a long text
    const samples = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(63), 'a'.repeat(64), 'a'.repeat(65),
        'a'.repeat(119), 'a'.repeat(120), 'a'.repeat(1000), '预编译发布', '😀'.repeat(40), '{"a":1}'.repeat(5000)];
    for (const text of samples) {
        t.equal(sha256Hex(text), crypto.createHash('sha256').update(text, 'utf8').digest('hex'), `length ${text.length}`);
    }
    t.end();
});

test('canonical JSON ignores key order and undefined, and keeps array order', t => {
    t.equal(canonicalJSON({b: 1, a: {d: 2, c: [3, {z: 1, y: 2}]}}), canonicalJSON({a: {c: [3, {y: 2, z: 1}], d: 2}, b: 1}));
    t.equal(canonicalJSON({a: 1, b: undefined}), canonicalJSON({a: 1}));
    t.not(canonicalJSON([1, 2]), canonicalJSON([2, 1]));
    t.end();
});

test('the digest changes when anything in a program changes', t => {
    const program = {abi: 'x', targets: [{id: 'a', scripts: [{id: 's', startingFunction: '(function*(){})'}]}]};
    const base = programDigest(program);
    t.equal(base, programDigest(JSON.parse(JSON.stringify(program))), 'a copy has the same digest');
    const edit = fn => { const copy = JSON.parse(JSON.stringify(program)); fn(copy); return programDigest(copy); };
    t.not(edit(p => { p.targets[0].scripts[0].startingFunction = '(globalThis.x = 1, function*(){})'; }), base, 'script text');
    t.not(edit(p => { p.targets[0].id = 'b'; }), base, 'a name');
    t.not(edit(p => { p.targets[0].scripts.push({id: 't'}); }), base, 'an added script');
    t.not(edit(p => { p.abi = 'y'; }), base, 'a top-level field');
    t.end();
});

test('trustDigest trusts exactly one program, and anything odd is a no', t => {
    const program = {abi: 'x', targets: []};
    const policy = trustDigest(programDigest(program));
    t.equal(policy(program), true);
    t.equal(policy({abi: 'x', targets: [], extra: true}), false, 'one added field');
    t.equal(policy(null), false);
    t.equal(policy(undefined), false);
    const cyclic = {}; cyclic.self = cyclic;
    t.equal(policy(cyclic), false, 'a program that cannot even be serialised is refused, not thrown');
    t.equal(trustDigest(programDigest(program).toUpperCase())(program), true, 'hex case does not matter');
    for (const bad of ['', 'abc', null, undefined, 'z'.repeat(64), '0'.repeat(63)]) {
        t.throws(() => trustDigest(bad), /64-digit/, `digest ${String(bad)}`);
    }
    t.end();
});
