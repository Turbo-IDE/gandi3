import type {Instrument, Score} from '@/sound2/model/types';
import {defaultTrackEffects} from '@/sound2/model/score';
import {isDrumTrack} from '@/sound2/io/midiOut';
import {t} from '@/i18n';

const representableInstrument = (instrument: Instrument): boolean =>
    (instrument.type === 'gm' && !(instrument.drums && instrument.variant)) ||
    instrument.type === 'builtin' || instrument.type === 'drums';
const drumInstrument = (instrument: Instrument): boolean =>
    instrument.type === 'drums' || (instrument.type === 'gm' && instrument.drums === true);

/** Losses in the actual writer, not every difference in editor structure.
 * Repeats are expanded; builtin/drums map to GM; CC7/10 and performance curves
 * are written. Source import warnings must be retained separately by the caller.
 */
export const midiLosses = (score: Score): string[] => {
    const losses: string[] = [];
    const badTracks = score.tracks.filter(track =>
        !representableInstrument(track.instrument) || track.regions.some(region =>
            !!region.audio || (region.instrument && (!representableInstrument(region.instrument) ||
                drumInstrument(region.instrument) !== isDrumTrack(track)))));
    if (badTracks.length) losses.push(t('{count} 条自制音色/音频轨无法还原为 MIDI 乐器', {count: badTracks.length}));
    // Default reverb is an importer/editor baseline, not a user-added MIDI loss.
    // Ignore effect identity: ids do not change its audible settings.
    const effectSettings = (effects: typeof score.tracks[number]['effects']): string =>
        JSON.stringify(effects.map(({kind, bypass, mix, params}) => ({kind, bypass, mix, params})));
    const defaultEffect = effectSettings(defaultTrackEffects());
    const effects = score.tracks.some(track =>
        (track.effects.length > 0 && effectSettings(track.effects) !== defaultEffect) ||
        (track.sends && Object.values(track.sends).some(value => value !== 0)) ||
        track.automation?.some(curve => curve.points.length > 0) || track.output ||
        track.regions.some(region => region.automation?.some(curve =>
            curve.kind === 'effect' && curve.points.length > 0)));
    if (effects || score.buses?.length || score.master?.effects?.length ||
        (score.master && (Math.abs(score.master.volume - 1) > 0.001 || !score.master.limiter))) {
        losses.push(t('混音、效果和自动化不能写入 MIDI'));
    }
    return losses;
};
