import React from 'react';
import {
    LuArchive, LuBackpack, LuBookOpen, LuBox, LuCastle, LuCircleDollarSign, LuCode, LuDatabase, LuFile, LuFilm,
    LuFlag, LuGamepad2, LuGift, LuHammer, LuImage, LuLightbulb, LuMap, LuMessageCircle, LuMonitor, LuMusic,
    LuPalette, LuPuzzle, LuScrollText, LuSettings, LuShield, LuSkull, LuSparkles, LuSquareUser, LuStar, LuStore,
    LuSwords, LuType, LuUser, LuVideo, LuWrench
} from 'react-icons/lu';
import {
    PiArchiveFill, PiBackpackFill, PiBookOpenFill, PiCastleTurretFill, PiChatCircleFill, PiCodeFill, PiCubeFill,
    PiCurrencyCircleDollarFill, PiDatabaseFill, PiFileFill, PiFilmStripFill, PiFlagFill, PiGameControllerFill,
    PiGearFill, PiGiftFill, PiHammerFill, PiImageFill, PiLightbulbFill, PiMapTrifoldFill, PiMonitorFill,
    PiMusicNotesFill, PiPaletteFill, PiPuzzlePieceFill, PiScrollFill, PiShieldFill, PiSkullFill, PiSparkleFill,
    PiStarFill, PiStorefrontFill, PiSwordFill, PiTextTFill, PiUserFill, PiUserSquareFill, PiVideoCameraFill,
    PiWrenchFill
} from 'react-icons/pi';
import type {IconType} from 'react-icons';
import FileIcon, {ensureSprite, useSolidPreset} from '@/files/FileIcon';
import {tm} from '@/i18n';
import type {FolderStyle} from '@/vm/tree';

/**
 * 文件夹可选的图标和预设颜色。图标的 id 写进作品，上线后只加不改；作品里有这里不认识的 id
 * （新版本存的、拿到旧版本打开）就画普通文件夹，不丢数据。
 * `icon` 是线描，`solid` 是同一个意思的实心版（Phosphor 的 Fill）：主题的文件图标选了「实心」就画实心版。
 */
export const FOLDER_ICONS: {id: string; label: string; icon: IconType; solid: IconType}[] = [
    {id: 'costume', label: tm('造型'), icon: LuSquareUser, solid: PiUserSquareFill},
    {id: 'sound', label: tm('声音'), icon: LuMusic, solid: PiMusicNotesFill},
    {id: 'code', label: tm('代码'), icon: LuCode, solid: PiCodeFill},
    {id: 'animation', label: tm('动画'), icon: LuFilm, solid: PiFilmStripFill},
    {id: 'game', label: tm('游戏'), icon: LuGamepad2, solid: PiGameControllerFill},
    {id: 'image', label: tm('图片'), icon: LuImage, solid: PiImageFill},
    {id: 'video', label: tm('视频'), icon: LuVideo, solid: PiVideoCameraFill},
    {id: 'document', label: tm('文档'), icon: LuFile, solid: PiFileFill},
    {id: 'data', label: tm('数据'), icon: LuDatabase, solid: PiDatabaseFill},
    {id: 'art', label: tm('美术'), icon: LuPalette, solid: PiPaletteFill},
    {id: 'archive', label: tm('归档'), icon: LuArchive, solid: PiArchiveFill},
    {id: 'package', label: tm('资源包'), icon: LuBox, solid: PiCubeFill},
    {id: 'star', label: tm('重要'), icon: LuStar, solid: PiStarFill},
    {id: 'tool', label: tm('工具'), icon: LuWrench, solid: PiWrenchFill},
    {id: 'settings', label: tm('配置'), icon: LuSettings, solid: PiGearFill},
    {id: 'font', label: tm('字体'), icon: LuType, solid: PiTextTFill},
    {id: 'character', label: tm('角色'), icon: LuUser, solid: PiUserFill},
    {id: 'enemy', label: tm('敌人'), icon: LuSkull, solid: PiSkullFill},
    {id: 'battle', label: tm('战斗'), icon: LuSwords, solid: PiSwordFill},
    {id: 'defense', label: tm('防御'), icon: LuShield, solid: PiShieldFill},
    {id: 'backpack', label: tm('背包'), icon: LuBackpack, solid: PiBackpackFill},
    {id: 'shop', label: tm('商店'), icon: LuStore, solid: PiStorefrontFill},
    {id: 'trade', label: tm('交易'), icon: LuCircleDollarSign, solid: PiCurrencyCircleDollarFill},
    {id: 'craft', label: tm('制作 / 合成'), icon: LuHammer, solid: PiHammerFill},
    {id: 'reward', label: tm('奖励'), icon: LuGift, solid: PiGiftFill},
    {id: 'task', label: tm('任务'), icon: LuScrollText, solid: PiScrollFill},
    {id: 'story', label: tm('剧情'), icon: LuBookOpen, solid: PiBookOpenFill},
    {id: 'dialogue', label: tm('对话'), icon: LuMessageCircle, solid: PiChatCircleFill},
    {id: 'puzzle', label: tm('谜题'), icon: LuPuzzle, solid: PiPuzzlePieceFill},
    {id: 'map', label: tm('地图'), icon: LuMap, solid: PiMapTrifoldFill},
    {id: 'level', label: tm('关卡'), icon: LuFlag, solid: PiFlagFill},
    {id: 'scene', label: tm('场景'), icon: LuCastle, solid: PiCastleTurretFill},
    {id: 'effect', label: tm('特效'), icon: LuSparkles, solid: PiSparkleFill},
    {id: 'ui', label: tm('游戏界面'), icon: LuMonitor, solid: PiMonitorFill},
    {id: 'idea', label: tm('创意'), icon: LuLightbulb, solid: PiLightbulbFill}
];

export const FOLDER_COLOURS: {value: string; label: string}[] = [
    {value: '#f2c46d', label: tm('琥珀黄')},
    {value: '#8fd3ff', label: tm('浅蓝')},
    {value: '#a8dcae', label: tm('薄荷绿')},
    {value: '#c8b0f7', label: tm('淡紫')},
    {value: '#f29aa8', label: tm('柔粉')},
    {value: '#bcc7cc', label: tm('灰白')}
];

/** 文件夹对话框里的图标按钮：跟树里一样，实心主题下画实心版。 */
export const FolderIconButtonGlyph: React.FC<{one: typeof FOLDER_ICONS[number]; size: number}> = ({one, size}) => {
    const solid = useSolidPreset();
    const Icon = solid ? one.solid : one.icon;
    return <Icon size={size} />;
};

/** 没自选图标、只染了色的文件夹：按主题的线描 / 实心预设画同一个文件夹形状，颜色换成自选的。 */
export const PlainFolderGlyph: React.FC<{open?: boolean; colour?: string; size?: number}> = ({open, colour, size = 16}) => {
    const solid = useSolidPreset();
    ensureSprite();
    const id = `gi-${solid ? 'solid' : 'line'}-${open ? 'folderOpen' : 'folder'}`;
    return (
        <span className="fi" style={{color: colour ?? 'var(--g-text-dim)'}}>
            <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><use href={`#${id}`} /></svg>
        </span>
    );
};

/**
 * 树里的文件夹图标。没设过样式的走 FileIcon（跟主题的图标包）；设过的才画这里的图标，
 * 主题的图标包里有图片和多色的，染不了色。
 */
export const FolderGlyph: React.FC<{style?: FolderStyle; open?: boolean}> = ({style, open}) => {
    const solid = useSolidPreset();
    const picked = FOLDER_ICONS.find(one => one.id === style?.icon);
    if (!picked && !style?.colour) {
        return <FileIcon folder={open ? 'open' : 'closed'} />;
    }
    if (!picked) {
        return <PlainFolderGlyph open={open} colour={style?.colour} />;
    }
    const Icon = solid ? picked.solid : picked.icon;
    return (
        <span className="fi" style={{color: style?.colour ?? 'var(--g-text-dim)'}}>
            <Icon />
        </span>
    );
};
