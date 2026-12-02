import React from 'react';
import {EFFECTS_PAGE, openRigPage} from '@/engine/rigSession';
import './ped.css';
import {t} from '@/i18n';

/**
 * 编辑器组里原来那个「粒子」页签。粒子编辑器已经搬进装配的「粒子效果」页（rigPage.tsx），老布局里存着的
 * 这个页签只留一句去处：两处同时开着同一个效果，草稿会互相盖。
 */
const ParticleEditor: React.FC = () => (
    <div className="ped-empty">
        <div className="ped-empty-title">{t('粒子效果编辑器已移至「装配 › 粒子效果」')}</div>
        <button type="button" className="ped-primary" onClick={() => openRigPage(EFFECTS_PAGE)}>{t('打开')}</button>
    </div>
);

export default ParticleEditor;
