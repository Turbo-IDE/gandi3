/*
 * 造 `public/soundfonts/percussion-hq.sf2` —— 无损打击乐补丁。
 *
 *     node tools/build-percussion-hq.mjs [源 sf2 路径]
 *
 * 源文件默认从 MuseScore 官方镜像下载（215 MB，只在这里用一次，不进版本库）：
 * https://ftp.osuosl.org/pub/musescore/soundfont/MuseScore_General/MuseScore_General.sf2
 *
 * ## 为什么要这个东西
 *
 * 编辑器默认用的 `MuseScore_General_Lite.sf3` 是**同一套音色的有损版**：采样全部
 * 过了 ogg vorbis，205 MB 的 PCM 压成 38 MB。实测（对齐增益和时移之后，逐采样
 * 比无损原版）：
 *
 *   | 内容          | 信噪比  |
 *   |--------------|--------|
 *   | 持续音（弦乐、钢琴、管乐） | 33–44 dB |
 *   | 军鼓边击、铃鼓、钹        | **17–19 dB** |
 *
 * 差距不是随机的：vorbis 是变换编码，噪声型信号（钹、刷擦、沙锤）没有可以省的
 * 谐波结构，同样码率下误差就大一个数量级。17 dB 意味着误差有信号的 14%，那就是
 * "镲片发糊、军鼓发沙"。
 *
 * 试过重新编码换质量 —— 不行。逐采样标定的结果是 MuseScore **已经用了
 * libvorbis q8**（38 MB / 35.8 dB 中位，和我们自己 q8 编出来的 38 MB / 35.8 dB
 * 逐个采样都对得上）。往上只剩 q9/q10，体积逼近 PCM 却仍是有损。所以唯一的出路
 * 是对**受伤最重的那部分**用 PCM，而那部分恰好很小：
 *
 *   - bank 128 的 37 套鼓组：207 个采样，20.2 MB
 *   - GM 112–119 的打击类乐器（太鼓、钢鼓、木鱼、响板…）：38 个采样，1.9 MB
 *   - 去重合并：238 个采样，**21.6 MB**
 *
 * 而整套钢琴一家就 96 MB —— 无损化整个库不现实，无损化打击乐很现实。
 *
 * ## 它怎么被用上
 *
 * 不是"换一个库"，是**叠一层**。`audio/soundfont.ts` 把它作为第二个音色库加进
 * `soundBankManager`，优先级排在底库前面。找预设时先问它，鼓和打击乐命中这一层
 * 的无损采样，其余全部落回底库。所以它只增加 21.6 MB 下载，不影响别的音色。
 */
import {readFileSync, writeFileSync, mkdirSync, existsSync} from 'fs';
import {dirname, resolve} from 'path';
import {fileURLToPath} from 'url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '..');
const OUT = resolve(repo, 'public/soundfonts/percussion-hq.sf2');
const SOURCE = process.argv[2] ?? resolve(repo, 'MuseScore_General.sf2');

/** 收进补丁的预设：鼓组，加上 GM 里那一段打击乐音色。 */
const KEEP_PROGRAM_FROM = 112;
const KEEP_PROGRAM_TO = 119;

const isDrum = p => p.isGMGSDrum || p.bankMSB === 128;
const isPercussive = p =>
    !isDrum(p) && p.program >= KEEP_PROGRAM_FROM && p.program <= KEEP_PROGRAM_TO;

const mb = n => `${(n / 1048576).toFixed(1)} MB`;

if (!existsSync(SOURCE)) {
    console.error(`找不到源文件：${SOURCE}\n`
        + '下载（215 MB）：\n'
        + '  curl -L -o MuseScore_General.sf2 \\\n'
        + '    https://ftp.osuosl.org/pub/musescore/soundfont/'
        + 'MuseScore_General/MuseScore_General.sf2');
    process.exit(1);
}

const core = await import('spessasynth_core');
await core.BasicSoundBank.isSF3DecoderReady;

console.log(`读 ${SOURCE}`);
const raw = readFileSync(SOURCE);
const bank = core.SoundBankLoader.fromArrayBuffer(
    raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
console.log(`  ${bank.presets.length} 个预设，${bank.samples.length} 个采样`);

// 删预设要拿副本遍历：deletePreset 会改 bank.presets 本身。
const drop = bank.presets.filter(p => !isDrum(p) && !isPercussive(p));
const keep = bank.presets.filter(p => isDrum(p) || isPercussive(p));
console.log(`留下 ${keep.length} 个（鼓组 ${keep.filter(isDrum).length}，`
    + `打击乐音色 ${keep.filter(isPercussive).length}），删掉 ${drop.length} 个`);
for (const p of drop) {
    bank.deletePreset(p);
}

// 删完预设，那些只被删掉的预设用到的乐器和采样就成了孤儿，占着 200 MB。
bank.removeUnusedElements();
console.log(`清理后：${bank.presets.length} 个预设，${bank.instruments.length} 个乐器，`
    + `${bank.samples.length} 个采样`);

/*
 * 明确转成 PCM。
 *
 * 源文件本来就是 sf2（未压缩），但如果谁拿一个 sf3 当源跑这个脚本，不转的话
 * 写出来的还是有损的 —— 那整件事就白做了。转一次不花钱（本来就是 PCM），
 * 而它保证了产物的性质。
 */
await bank.setSampleFormat({format: 'pcm'});

// 名字会显示在合成器的库列表里，写清楚它是什么。
bank.soundBankInfo.name = 'Gandi Percussion HQ';
bank.soundBankInfo.comment =
    'MuseScore_General 的打击乐部分，未经有损压缩。叠在底库之上使用。'
    + ' MIT，见 MuseScore_General_License.md。';

const out = bank.writeSF2();
mkdirSync(dirname(OUT), {recursive: true});
writeFileSync(OUT, Buffer.from(out));
console.log(`\n写出 ${OUT}`);
console.log(`  ${mb(out.byteLength)}（源文件 ${mb(raw.length)}）`);
console.log('\n把这个大小填回 audio/soundfont.ts 里 PERCUSSION_HQ 的 bytes。');
