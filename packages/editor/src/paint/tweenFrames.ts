import {engine} from '@/vm/engine';
import {readSVG} from '@/paint2/io/svgIn';
import {writeSVG} from '@/paint2/io/svgOut';
import {DEFAULT_TWEEN, tweenDocs, TweenOptions} from '@/paint2/model/tween';
import {vec} from '@/paint2/model/geom';
import {baseName as folderBase, joinPath} from '@/vm/tree';
import {t as i18nT} from '@/i18n';
import {costumeChange} from './costumeHistory';
import {flushEditors} from '@/paint2/ui/editorSync';
import {prepareTextFonts} from '@/paint2/io/fontEmbed';

/**
 * 在相邻两帧之间插入补间帧。
 *
 * 帧就是造型。把 fromIndex 和它下一帧的 SVG 读成文档,按 t=k/(count+1) 插出中间
 * 文档,写回 SVG 建成新造型,插到两帧中间。只处理矢量造型 —— 位图没有可插值的
 * 结构。返回真正插进去的帧数。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type Ease = 'linear' | 'in' | 'out' | 'inOut';

/** 缓动:把 0..1 的 t 弯一下,让补间有加速/减速的手感。 */
const EASE: Record<Ease, (t: number) => number> = {
    linear: t => t,
    in: t => t * t,
    out: t => 1 - ((1 - t) * (1 - t)),
    inOut: t => (t < 0.5 ? 2 * t * t : 1 - (((-2 * t) + 2) ** 2) / 2)
};

/** 按偏好取缓动曲线；GIF 帧之间的像素插值也用它，和造型补间手感一致。 */
export const easeAt = (ease: Ease, t: number): number => (EASE[ease] ?? EASE.linear)(t);

export interface InsertOptions extends TweenOptions {
    ease: Ease;
    /**
     * 起始帧的名字（不含文件夹），补间组和补间帧都以它命名。
     *
     * 名字重了 VM 会自己加数字（rendered-target 的 unusedName），所以这里不用去重。
     */
    baseName?: string;
    /** 帧名带不带起始帧；见 tweenPrefs 的 Naming。 */
    naming?: 'source' | 'number' | 'fixed';
}

/*
 * 一次补间产生的那几张，装进它们自己的文件夹里。
 *
 * 补间张数一多，想推倒重来就得一张一张删 —— 而它们本来就是「一次操作的产物」，
 * 该当一个整体处置。文件夹就是名字前缀（见 files/assets），所以把它们全塞进
 * 一个文件夹底下，删这个文件夹就等于撤销这次补间，不碰任何一张原始帧。
 *
 * 嵌套也是白拿的：在补间帧之间再补一次，新文件夹自然落在外层文件夹里面，
 * 层级关系直接反映「这是补间里的补间」。
 *
 * 怎么认出「这是个补间文件夹」：名字带一个不显眼的后缀。文件夹在这个项目里就是
 * 名字本身（没有别的地方记它），所以标记也只能写在名字里 —— 好处是存进 sb3、
 * 拿原版 Scratch 打开都还在。后缀用「⟩补」而不是「-补」：连字符加中文是人会
 * 手打出来的，而这个尖括号不是，撞名的概率低到可以忽略。
 */
const TWEEN_MARK = '⟩补'; // @i18n-ignore 这个后缀会写进造型名、存进作品，翻了就认不出旧作品的补间文件夹

/** 一次补间的帧放哪个文件夹。 */
export const tweenFolder = (baseName: string): string => `${baseName}${TWEEN_MARK}`;

/** 这个文件夹（整条路径的最后一段）是不是补间生成的。 */
export const isTweenFolder = (path: string): boolean =>
    folderBase(path).endsWith(TWEEN_MARK);

export const insertTween = async (
    targetId: string, fromIndex: number, count: number,
    opts: Partial<InsertOptions> = {}
): Promise<number> => {
    flushEditors();
    return costumeChange(targetId, i18nT('补间'), () => insertTweenFrames(targetId, fromIndex, count, opts), fromIndex);
};

const insertTweenFrames = async (
    targetId: string, fromIndex: number, count: number, opts: Partial<InsertOptions>
): Promise<number> => {
    const {ease = 'linear', baseName, naming = 'source', ...rest} = opts;
    const tween: TweenOptions = {...DEFAULT_TWEEN, ...rest};
    const target = engine.vm.runtime.getTargetById(targetId) as Any;
    const costumes = target?.getCostumes?.();
    const a = costumes?.[fromIndex];
    const b = costumes?.[fromIndex + 1];
    if (!a || !b || a.dataFormat !== 'svg' || b.dataFormat !== 'svg') {
        return 0;
    }
    /*
     * 补间帧进「起始帧所在文件夹」底下的一个自己的子文件夹。
     *
     * 文件夹是造型的 folder 字段（见 vm/tree），所以这里要把起始帧的
     * 文件夹接回去，否则新帧会掉到根目录 —— 一段动画的中间帧散落在原帧外面。
     *
     * 再往里多套一层是为了让整次补间能被一次删掉：见 tweenFolder。起始帧本身在哪
     * 一层，这个子文件夹就跟到哪一层，于是在补间帧上再补一次，新文件夹自然嵌在
     * 外层里面。
     */
    const parent: string = a.folder ?? '';
    const from = baseName ?? a.name ?? i18nT('补间');
    const folder = joinPath(parent, tweenFolder(from));
    /*
     * 帧名带上起始帧。
     *
     * 序列帧的格子只显示名字那一段（文件夹挤不进 72px），所以只编号的话，一组补间
     * 在格子上就是光秃秃的 `1 2 3`，和旁边原始帧的编号混在一起看不出归属 —— 这正是
     * 「下标·名称」那一栏会显示成 `2·1`、`3·2` 的来由。
     */
    const nameOf = (k: number): string => {
        if (naming === 'fixed') {
            return i18nT('补间');
        }
        return naming === 'number' ? String(k) : `${from}-${k}`;
    };

    const pairStillHere = (): void => {
        if (engine.vm.runtime.getTargetById(targetId) !== target ||
            target.getCostumeIndexById(b.id) !== target.getCostumeIndexById(a.id) + made + 1 ||
            target.getCostumeIndexById(a.id) < 0) throw new Error(i18nT('补间的原始造型已被移动或删除'));
    };
    let made = 0;
    const [textA, textB] = await Promise.all([a.asset.decodeText(), b.asset.decodeText()]);
    const [docA, docB] = await Promise.all([
        readSVG(textA, vec(a.rotationCenterX ?? 0, a.rotationCenterY ?? 0)),
        readSVG(textB, vec(b.rotationCenterX ?? 0, b.rotationCenterY ?? 0))
    ]);

    await Promise.all([prepareTextFonts(docA.children), prepareTextFonts(docB.children)]);
    const curve = EASE[ease] ?? EASE.linear;
    pairStillHere();
    for (let k = 1; k <= count; k++) {
        const t = curve(k / (count + 1));
        const written = writeSVG(tweenDocs(docA, docB, t, tween));
        const asset = engine.storage.createAsset(
            engine.storage.AssetType.ImageVector,
            'svg',
            new TextEncoder().encode(written.svg),
            null,
            true
        );
        const costume: Any = {
            name: nameOf(k),
            // 文件夹是造型自己的字段，名字只是名字
            folder,
            dataFormat: 'svg',
            rotationCenterX: written.rotationCentre.x,
            rotationCenterY: written.rotationCentre.y,
            asset,
            assetId: asset.assetId,
            md5: `${asset.assetId}.svg`
        };
        // addCostume 追加到末尾,再挪到 from 和 from+1 之间的正确位置。
        // eslint-disable-next-line no-await-in-loop
        await engine.vm.addCostume(costume.md5, costume, targetId);
        pairStillHere();
        const end = target.getCostumeIndexById(costume.id);
        engine.vm.reorderCostume(targetId, end, target.getCostumeIndexById(a.id) + k);
        made++;
    }
    return made;
};
