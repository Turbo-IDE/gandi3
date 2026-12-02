import {t} from '@/i18n';
import {toast} from '@/ui/toast';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * 导入（精灵图 / Aseprite / GIF）的入口。界面和切图在 ImportDialog.tsx / importers.ts，按需加载：
 * 不导入的人不用下载那一份。
 */
export type ImportKind = 'sheet' | 'aseprite' | 'gif';

const modules = import.meta.glob('./ImportDialog.tsx');

export const runImport = (kind: ImportKind, ctx: {target: any; objectId: string; folder?: string}, done: (names: string[]) => void): void => {
    const load = modules['./ImportDialog.tsx'];
    if (!load) {
        toast.error(t('导入功能没有加载'));
        return;
    }
    void load().then((m: any) => m.startImport(kind, ctx, done)).catch((e: unknown) => toast.error(String(e)));
};
