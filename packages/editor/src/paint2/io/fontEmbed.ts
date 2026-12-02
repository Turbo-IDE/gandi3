import * as opentype from 'opentype.js';
import {
    WebFontFile, ensureFont, fontBytes, fontBytesCached, fontSpec, inRange, isScratchFont,
    webFontFiles
} from '../model/fonts';
import type {SceneNode} from '../model/doc';

/**
 * SVG 作为舞台图片解码时用不到 document.fonts，必须自己带上字体。
 * 包括 Scratch 字体：旧 font-inliner 只认裸字族名，认不出带引号和备选项的 font-family。
 * 中文字体有中文和西文两份文件，按浏览器的 unicode-range / 后注册优先规则挑字，
 * 只带实际用到的字形；没有的字不写进子集，让 SVG 继续用备选字体。
 */
const files = new Map<string, WebFontFile[]>();
const preparing = new Map<string, Promise<void>>();
const parsed = new WeakMap<ArrayBuffer, opentype.Font | null>();
const made = new WeakMap<ArrayBuffer, Map<string, string>>();

const prepareFont = (name: string): Promise<void> => {
    const running = preparing.get(name);
    if (running) {
        return running;
    }
    const job = (async () => {
        await ensureFont(name);
        if (fontSpec(name)) {
            await fontBytes(name);
            const web = await webFontFiles(name);
            if (web) {
                files.set(name, web);
                return;
            }
        } else {
            // 上传/本机字体直接使用当前字节，同名字体被替换时不会命中旧文件列表。
            files.delete(name);
        }
        await fontBytes(name);
    })();
    preparing.set(name, job);
    void job.finally(() => preparing.delete(name));
    return job;
};

/** 保存与预览都是同步写 SVG；先备好当前文档的字体（含中文字体的西文文件）。 */
export const prepareTextFonts = async (nodes: readonly SceneNode[]): Promise<void> => {
    const names = new Set<string>();
    const visit = (items: readonly SceneNode[]): void => {
        for (const node of items) {
            if (node.kind === 'group') {
                visit(node.children);
            } else if (node.kind === 'text' && node.font) {
                names.add(node.font);
            }
        }
    };
    visit(nodes);
    await Promise.all([...names].map(prepareFont));
};

const parse = (buf: ArrayBuffer, name: string): opentype.Font | null => {
    if (parsed.has(buf)) {
        return parsed.get(buf) ?? null;
    }
    let font: opentype.Font | null = null;
    try {
        font = opentype.parse(buf);
    } catch (err) {
        console.warn(`[字体内嵌] ${name} 解析不了`, err);
    }
    parsed.set(buf, font);
    return font;
};

const toBase64 = (buf: ArrayBuffer): string => {
    const bytes = new Uint8Array(buf);
    let out = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
        out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(out);
};

export const canEmbed = (name: string): boolean =>
    isScratchFont(name) || files.has(name) || fontBytesCached(name) !== null;

/** 用到的字形 → @font-face，按字节身份缓存，重传同名字体不会沿用旧轮廓。 */
const subsetRule = (name: string, buf: ArrayBuffer, font: opentype.Font, chars: string[]): string => {
    const key = `${name}|${chars.sort().join('')}`;
    const hit = made.get(buf)?.get(key);
    if (hit !== undefined) {
        return hit;
    }
    let css = '';
    try {
        const glyphs = [font.glyphs.get(0)];
        const seen = new Set<number>([0]);
        for (const ch of chars) {
            const glyph = font.charToGlyph(ch);
            if (!seen.has(glyph.index)) {
                seen.add(glyph.index);
                glyphs.push(glyph);
            }
        }
        const subset = new opentype.Font({
            familyName: name,
            styleName: 'Regular',
            unitsPerEm: font.unitsPerEm,
            ascender: font.ascender,
            descender: font.descender,
            glyphs
        });
        const range = chars.map(ch => `U+${ch.codePointAt(0)!.toString(16)}`).join(',');
        // opentype.Font 写出的是带 CFF 轮廓的 OpenType，不是 TrueType。
        css = `@font-face{font-family:${JSON.stringify(name)};` +
            `src:url(data:font/otf;base64,${toBase64(subset.toArrayBuffer())}) format("opentype");` +
            `unicode-range:${range};}`;
    } catch (err) {
        console.warn(`[字体内嵌] ${name} 打不出子集`, err);
    }
    const cache = made.get(buf) ?? new Map<string, string>();
    cache.set(key, css);
    made.set(buf, cache);
    return css;
};

/** 同步写 SVG，只读备好的字节；加载期间缺字不会缓存成永久失败。 */
export const faceRule = (name: string, chars: Set<string>): string | null => {
    if (!name || chars.size === 0) {
        return null;
    }
    const cached = fontBytesCached(name);
    if ((fontSpec(name)?.files.length ?? 0) > 1 && !files.has(name)) {
        void prepareFont(name);
        return null;
    }
    const sources = files.get(name) ?? (cached ? [{buf: cached, key: name}] : []);
    if (!sources.length) {
        void prepareFont(name);
        return null;
    }
    const remaining = new Set(chars);
    const rules: string[] = [];
    // webFontFiles 已按浏览器挑字顺序排：后注册的先看。
    for (const source of sources) {
        const font = parse(source.buf, name);
        if (!font) {
            continue;
        }
        const covered = [...remaining].filter(ch =>
            inRange(source.range, ch.codePointAt(0)!) && font.charToGlyphIndex(ch) > 0);
        if (!covered.length) {
            continue;
        }
        const rule = subsetRule(name, source.buf, font, covered);
        if (rule) {
            rules.push(rule);
            covered.forEach(ch => remaining.delete(ch));
        }
    }
    return rules.join('') || null;
};
