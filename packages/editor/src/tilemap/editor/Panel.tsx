import React, {useState} from 'react';
import {mapOf, targetOf, useTilemapRevision} from '../api';
import Editor from './Editor';
import NewMap from './NewMap';
import './editor.css';

/**
 * 「地图」页：角色的一页，和造型、声音、装配并排。
 *
 * 选中的角色有地图就是编辑器；没有（或者选中的是舞台）就是「新建地图」那一屏。
 * 已经在画地图时，那一屏也能从底部地图条的「＋」打开，盖在编辑器上面。
 */
const Panel: React.FC<{targetId: string | null}> = ({targetId}) => {
    const revision = useTilemapRevision();
    const target = targetOf(targetId);
    const [creating, setCreating] = useState(false);
    // 舞台没有地图；休眠场景里的角色拿不到
    if (!target || target.isStage || !mapOf(target)) {
        return <div className="tme-host"><NewMap /></div>;
    }
    return (
        <div className="tme-host">
            <Editor key={target.id} spriteId={target.id} target={target} revision={revision}
                onNewMapSprite={() => setCreating(true)} />
            {creating ? <NewMap onClose={() => setCreating(false)} /> : null}
        </div>
    );
};

export default Panel;
