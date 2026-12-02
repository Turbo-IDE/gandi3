/**
 * 主题的进出口：文件。
 *
 * 文件是自包含的 JSON：背景图和音效内联成 data URL 一起带走，换台机器照样有。
 * 导入时认格式、规整、把内联的文件存回本机的 IndexedDB。
 */

import {dataURLToBlob, imageToDataURL, putImage, putSound, soundToDataURL} from './assets';
import {cloneTheme, newThemeId, normalizeTheme, SOUND_EVENTS, ThemeDoc} from './model';
import {DARK} from './presets';
import {t} from '@/i18n';

const FORMAT = 'gandi3-theme';

interface ThemeFile extends ThemeDoc {
    format: typeof FORMAT;
}

/** 导出：内置标记去掉，图和声音内联。 */
export const themeToFile = async (doc: ThemeDoc): Promise<string> => {
    const out = cloneTheme(doc) as ThemeFile;
    out.format = FORMAT;
    out.builtin = undefined;
    if (out.background?.image?.startsWith('asset:')) {
        const data = await imageToDataURL(out.background.image);
        out.background.image = data;
    }
    if (out.sounds) {
        for (const key of SOUND_EVENTS) {
            const sound = out.sounds[key];
            if (!sound) {
                continue;
            }
            if (!sound.src) {
                if (sound.muted || sound.volume !== undefined) {
                    out.sounds[key] = {...sound, src: ''};
                } else {
                    delete out.sounds[key];
                }
                continue;
            }
            const data = sound.src.startsWith('asset:') ? await soundToDataURL(sound.src) : sound.src;
            if (data && data.startsWith('data:')) {
                out.sounds[key] = {...sound, src: data};
            } else if (sound.muted || sound.volume !== undefined) {
                out.sounds[key] = {...sound, src: '', name: undefined};
            } else {
                // 本机已经没有这段声音了，导出的文件里也别留一个断掉的引用。
                delete out.sounds[key];
            }
        }
    }
    return JSON.stringify(out, null, 2);
};

/** 导入：认格式、规整、把内联的图存进本机。 */
export const themeFromFile = async (text: string): Promise<ThemeDoc | null> => {
    let raw: unknown;
    try {
        raw = JSON.parse(text);
    } catch {
        return null;
    }
    if (!raw || typeof raw !== 'object' || (raw as {format?: unknown}).format !== FORMAT) {
        return null;
    }
    const doc = normalizeTheme(raw, DARK);
    if (!doc) {
        return null;
    }
    doc.id = newThemeId();
    if (doc.background?.image?.startsWith('data:')) {
        const blob = await dataURLToBlob(doc.background.image);
        doc.background.image = blob ? await putImage(blob) : null;
    }
    if (doc.sounds) {
        for (const key of SOUND_EVENTS) {
            const sound = doc.sounds[key];
            if (!sound || !sound.src.startsWith('data:')) {
                continue;
            }
            let ref: string | null = null;
            try {
                const blob = await dataURLToBlob(sound.src);
                ref = blob ? await putSound(blob, sound.name) : null;
            } catch {
                ref = null;
            }
            if (ref) {
                doc.sounds[key] = {...sound, src: ref};
            } else {
                delete doc.sounds[key];
            }
        }
        if (Object.keys(doc.sounds).length === 0) {
            delete doc.sounds;
        }
    }
    return doc;
};

const safeFileName = (name: string): string =>
    (name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'theme');

/** 把文本存成文件下载。 */
export const downloadText = (text: string, fileName: string): void => {
    const blob = new Blob([text], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/** 导出文件的文件名；分享到创意工坊时带过去的也是这个名字。 */
export const themeFileName = (doc: ThemeDoc): string => `${safeFileName(doc.name)}.gandi-theme.json`;

export const exportThemeFile = async (doc: ThemeDoc): Promise<void> => {
    downloadText(await themeToFile(doc), themeFileName(doc));
};

export const copyText = async (text: string): Promise<boolean> => {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        return false;
    }
};

/** 读一个文件里的文本。 */
export const readFileText = (file: File): Promise<string> => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error(t('无法读取文件')));
    reader.readAsText(file);
});
