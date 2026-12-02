import React from 'react';
import {LuPause, LuPlay} from 'react-icons/lu';
import {t} from '@/i18n';

/**
 * 画布底下那一条：选中的那一组（文件夹）的帧。看着组里某一帧时，它就是「这一帧」。
 *
 * 帧下面的小点：选中的那盏灯 / 那个发射器在这一帧单独改过（位置、强度、开关…）。
 * 播放就是按顺序一帧一帧换，舞台上的角色跟着换造型，灯、粒子跟着这一帧的设置走。
 */
export const FrameBar: React.FC<{
    folder: string;
    frames: ReadonlyArray<{name: string; url: string | null}>;
    current: string | null;
    marked: ReadonlySet<string>;
    playing: boolean;
    onPlay: () => void;
    onPick: (name: string) => void;
}> = ({folder, frames, current, marked, playing, onPlay, onPick}) => (
    <div className="fx-frames">
        <button type="button" className="fx-frames-play" title={playing ? t('暂停') : t('播放')} aria-label={playing ? t('暂停') : t('播放')}
            onClick={onPlay}>{playing ? <LuPause size={14} /> : <LuPlay size={14} />}</button>
        <span className="fx-frames-name">{folder.split('//').pop()}</span>
        <div className="fx-frames-list">
            {frames.map((f, i) => (
                <button
                    type="button"
                    key={f.name}
                    className={`fx-frame${f.name === current ? ' is-on' : ''}`}
                    title={f.name.split('//').pop()}
                    onClick={() => onPick(f.name)}
                >
                    <span className="fx-frame-thumb" style={f.url ? {backgroundImage: `url("${f.url}")`} : undefined} />
                    <span className="fx-frame-label">
                        {marked.has(f.name) ? <span className="fx-frame-mark" /> : null}
                        {i + 1}
                    </span>
                </button>
            ))}
        </div>
    </div>
);
