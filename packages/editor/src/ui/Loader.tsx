import React from 'react';
import {createPortal} from 'react-dom';
import {BottomBlock, MiddleBlock, TopBlock} from './LoaderBlocks';
import './loader.css';
import {t} from '@/i18n';

/**
 * Opening a project.
 *
 * This is 2.0's loader (components/loader): three blocks that slide up and snap
 * together one after another, the title under them, and a line saying how far
 * along the assets are.  The blocks are its own artwork, copied over.
 *
 * It matters more here than it does in 2.0.  A project of any size takes tens
 * of seconds to read -- one of ours has 1936 costumes in it -- and before this
 * there was nothing on screen but an empty editor and a line of text in the
 * corner, which reads as a failure rather than as work in progress.
 */
const Loader: React.FC<{
    /** "打开作品" while opening, "新建作品" while making an empty one. */
    title: string;
    /** How far along, if it is known. */
    progress?: {loaded: number; total: number} | null;
    /** 换掉进度那一行的说法（默认是「正在加载素材」）。 */
    message?: string;
    /** 出错：方块停住，原因显示在标题下面（红色），不显示进度。 */
    error?: boolean;
    /** 没有可说的进展时只留标题，连「正在读取作品…」那一行也不要。 */
    quiet?: boolean;
}> = ({title, progress, message, error, quiet}) => createPortal(
    <div className={error ? 'loader is-error' : 'loader'} role={error ? 'alert' : 'status'}>
        <div className="loader-inner">
            <div className="loader-blocks">
                <span className="loader-top"><TopBlock /></span>
                <span className="loader-middle"><MiddleBlock /></span>
                <span className="loader-bottom"><BottomBlock /></span>
            </div>
            <div className="loader-title">{title}</div>
            {quiet && !error && message === undefined ? null : (
                <div className="loader-message">
                    {message ?? (progress && progress.total > 0
                        ? t('正在加载素材 {loaded}/{total}…', {loaded: progress.loaded, total: progress.total})
                        : t('正在读取作品…'))}
                </div>
            )}
            {!error && progress && progress.total > 0 ? (
                <div className="loader-bar">
                    <div
                        className="loader-bar-fill"
                        style={{width: `${Math.round((progress.loaded / progress.total) * 100)}%`}}
                    />
                </div>
            ) : null}
        </div>
    </div>,
    document.body
);

export default Loader;
