import type {AssetKind} from '@/files/assets';
import type {useCodeFiles} from './useCodeFiles';

/*
 * 角色栏的树里，菜单（menus.tsx）、拖放（treeDnd.ts）、键盘（treeKeys.ts）和面板本身
 * 共用的几个类型。放在一处，三个文件才不用互相 import。
 * （选中 / 焦点的模型在 treeSelection.ts。）
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Any = any;

export interface TreePayload {
    what: 'sprite' | 'page' | 'folder' | 'code';
    /** 角色 / 页 / 代码文件所属的 target；文件夹是它所在的容器。 */
    targetId: string;
    fileId?: string;
    /** 一次拖多个代码文件（多选里拖起其中一个）：全部同类成员的 id，含 fileId。 */
    codes?: string[];
    /** 一次拖多张积木页（多选里拖起其中一张）：同一个角色里选中的那几张，含 fileId。 */
    pages?: string[];
    /** 文件夹的完整路径。 */
    path?: string;
}

/** 代码文件那个 hook 的返回值：菜单和拖放都要调它的 upload / move / pick / startAdd 这几个。 */
export type CodeApi = ReturnType<typeof useCodeFiles>;

/** 往哪个角色（或舞台）的哪个文件夹里放造型 / 声音：上传 / 库里挑选都要记这个。 */
export interface AssetSpot {
    targetId: string;
    kind: AssetKind;
    folder: string;
}

/** 粘贴落在哪：容器（角色或舞台）和里面的文件夹（空串是容器的根）。 */
export interface PastePlace {
    targetId: string;
    folder?: string;
}
