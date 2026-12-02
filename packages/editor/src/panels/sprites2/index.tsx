import React from 'react';
import {useSettings} from '@/settings';
import SpritesPanel from '../sprites/SpritesPanel';
import SpritesPanel2 from './SpritesPanel2';

/**
 * 角色栏用哪一套界面，看设置 `spritesPanelStyle`（临时开关，入口在「舞台」那一行的「⋮」菜单底部）。
 * 两套共用同一批逻辑模块和模块级状态（选中、展开、撤销），切过去树还是原来的样子。
 */
const SpritesHost: React.FC = () => {
    const {spritesPanelStyle} = useSettings();
    return spritesPanelStyle === 'classic' ? <SpritesPanel /> : <SpritesPanel2 />;
};

export default SpritesHost;
