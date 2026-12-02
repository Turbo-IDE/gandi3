/**
 * Test players load a compiled release their own test just exported, so they say so explicitly.
 *
 * The VM refuses every compiled program unless the host sets `runtime.trustCompiledPrograms` (compiled-program.js,
 * TRUST). This is the host side of that for a test: trust the programs this test produced and nothing else. A test
 * that wants the real refusal behaviour does not call this (see compiled_release_untrusted.js).
 */
const {programDigest} = require('../../src/release/program-digest');

/**
 * @param {object} vm A VirtualMachine that will load releases.
 * @param {string|object} release A release's project JSON (text or parsed) that this player is meant to run.
 * @returns {object} The same vm, for chaining.
 */
const trustRelease = (vm, release) => {
    const json = typeof release === 'string' ? JSON.parse(release) : release;
    const wanted = json && json.gandiCompiledProgram ? programDigest(json.gandiCompiledProgram) : null;
    vm.runtime.trustCompiledPrograms = program => wanted !== null && programDigest(program) === wanted;
    return vm;
};

/** A player that trusts any program: only for tests that are about something else than trust and edit the program. */
const trustAnything = vm => {
    vm.runtime.trustCompiledPrograms = () => true;
    return vm;
};

module.exports = {trustRelease, trustAnything};
