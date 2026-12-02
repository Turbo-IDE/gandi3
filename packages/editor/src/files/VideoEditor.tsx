import React from 'react';
import {useVideoSource, clearMediaSource} from './mediaOpen';
import VideoFilePreview from './VideoFilePreview';
import {t} from '@/i18n';

/** Compatibility panel: video playback is available; actual video editing is not implemented. */
const VideoEditor: React.FC = () => {
    const source = useVideoSource();
    return source ? <VideoFilePreview key={`${source.id}:${source.revision}`} fileId={source.id}
        revision={source.revision} onBack={() => clearMediaSource('video')} /> :
        <div className="video-editor-empty">{t('选择一个视频文件以预览')}</div>;
};
export default VideoEditor;
