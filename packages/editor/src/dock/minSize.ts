import {TOOLBOX_STRIP_WIDTH} from '@/settings';
import {uiPx} from '@/ui/uiScale';
import type {FloatingWindow} from './model';

/** 积木栏浮窗能收成分类条；不能被普通窗口的宽度下限重新撑开。 */
export const floatingMinWidth = (win: Pick<FloatingWindow, 'panels'>, fallback = 160): number =>
    uiPx(win.panels.length === 1 && win.panels[0] === 'toolbox' ? TOOLBOX_STRIP_WIDTH + 12 : fallback);
