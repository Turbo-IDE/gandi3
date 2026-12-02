import type {Any, EditorDef} from './types';

/**
 * 扩展注册的编辑器在 dock 里的面板 id：`engine:<编辑器>@<对象>`。
 *
 * 不带对象的 `engine:<编辑器>` 跟着当前角色走，和「工作区」「造型」那些一样；带对象的
 * 钉在那个角色（或资源）上。全局一份的编辑器不走这里，它就是普通的插件面板。
 */
export const enginePanelId = (editorId: string, subjectId?: string | null): string =>
    (subjectId ? `engine:${editorId}@${subjectId}` : `engine:${editorId}`);

export const parseEnginePanelId = (id: string): {editorId: string; subjectId: string | null} | null => {
    if (!id.startsWith('engine:')) {
        return null;
    }
    const rest = id.slice('engine:'.length);
    const at = rest.indexOf('@');
    return at === -1 ?
        {editorId: rest, subjectId: null} :
        {editorId: rest.slice(0, at), subjectId: rest.slice(at + 1)};
};

/** 编辑器的标题：一句话，或者按对象算出来的一句话。算崩了就用 id，别把面板一起带走。 */
export const editorTitle = (def: EditorDef, subject: Any): string => {
    try {
        return typeof def.title === 'function' ? def.title(subject) : def.title;
    } catch {
        return def.id;
    }
};
