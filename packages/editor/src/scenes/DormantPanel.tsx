import React from 'react';
import {editScene, loadAndEditScene} from './scenes';
import {useScenePending, useScenes} from './useScenes';
import './scenes.css';
import {t} from '@/i18n';

/**
 * 休眠角色的面板占位。
 *
 * 切场景时角色的面板留在布局里不关 —— 布局树、分组、浮窗位置全都不动，切回来
 * 工作区从池子里直接取回。这段时间面板里画的就是这个：一句说明，一个回去的
 * 按钮。
 *
 * 场景被卸载了的话，角色连对象都不在内存里了：文案标一句「（已卸载）」，按钮改成
 * 「加载并编辑」—— 装回来要几秒（耗时几乎全在资源解码），期间按钮转圈、点不动。
 *
 * 按钮**只把编辑器挪过去，不动舞台**：用户点它是想接着改这个角色，作品可能正跑着
 * 别的场景，没理由把画面也拽走。要连舞台一起去，场景面板 / 顶栏胶囊里有。
 */
const DormantPanel: React.FC<{
    scene: {id: string; name: string};
    targetName: string;
    /** 钉在某个代码文件上的工作区，占位里也说清是哪个文件。 */
    fileName?: string | null;
}> = ({scene, targetName, fileName = null}) => {
    const {scenes} = useScenes();
    const pending = useScenePending(scene.id);
    const record = scenes.find(s => s.id === scene.id) ?? null;
    // 场景已经不在列表里（刚被删掉）时按装着算：那一格马上会被拆掉，不必改文案。
    const unloaded = record ? !record.loaded : false;
    const where = unloaded
        ? t('场景「{name}」（已卸载）', {name: scene.name})
        : t('场景「{name}」', {name: scene.name});
    return (
        <div className="sc-dormant">
            <div className="sc-dormant-text">
                {fileName ?
                    t('{targetName} 的「{fileName}」在{where}里', {targetName, fileName, where}) :
                    t('{targetName} 在{where}里', {targetName, where})}
            </div>
            <button
                type="button"
                className="sc-dormant-btn"
                disabled={pending}
                onClick={() => {
                    if (unloaded) {
                        loadAndEditScene(scene.id);
                    } else {
                        editScene(scene.id);
                    }
                }}
            >
                {pending ? <span className="sc-dormant-spin" aria-hidden="true" /> : null}
                {pending ? t('正在加载…') : (unloaded ? t('加载并编辑') : t('前往编辑'))}
            </button>
        </div>
    );
};

export default DormantPanel;
