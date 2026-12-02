/*
 * Gandi 2.0's version makes an AudioContext of its own, unlocked on the first
 * click, and needs two packages to do it.  Here the VM already has one -- the
 * audio engine's -- and using that one instead is not just less code: it is
 * the context the project's own sounds play through, so previewing a sound in
 * the editor is suspended and resumed along with everything else when the
 * project is paused.
 */
import {engine} from '@/vm/engine';

export default function SharedAudioContext () {
    return engine.vm.runtime.audioEngine ?
        engine.vm.runtime.audioEngine.audioContext : null;
}
