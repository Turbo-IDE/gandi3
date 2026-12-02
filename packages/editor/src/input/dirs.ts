/** 摇杆的四个方向（来源后缀 `.up` 这些，规则在 VM 的 sources.js）和它们在界面上的叫法。 */
import {tm} from '@/i18n';

export const DIRS = ['up', 'down', 'left', 'right'] as const;
export const DIR_LABEL: Record<string, string> = {up: tm('上'), down: tm('下'), left: tm('左'), right: tm('右')};
