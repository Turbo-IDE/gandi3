#!/usr/bin/env node
// 发一个桌面端版本：传到我们自己的发版服务（安装包进对象存储），同时可选地发到 GitHub Releases。
// 发版服务的接口：公开的 GET /api/releases/latest、/api/releases，后台 /api/releases/admin/*（Bearer 发版令牌）。
// GitHub Actions 里由 .github/workflows/desktop-release.yml 调用；本机也能直接跑。
//
// 默认只做预检：检查文件、算大小和 sha256、读更新日志、（有令牌时）只读地问服务器这个版本在不在。什么都不建、不传。
//   --upload-only  建草稿（已有就复用）并上传安装包，但不发布 —— 用来先看一眼
//   --publish      建草稿、上传、发布
//   --github       同时在 GitHub 上建同名 Release（tag desktop-v<版本>）并上传同样的文件；需要装好 gh 并登录
//
// 令牌：环境变量 GANDI_RELEASE_TOKEN，或者 --token-file 指的文件（默认 packages/desktop/scripts/release-token.txt，已被 .gitignore 忽略）。
// 服务地址：--api 或环境变量 GANDI_RELEASE_API。仓库里不写死任何地址。
//
// 例子：
//   node packages/desktop/scripts/publish-release.mjs --platform windows --version 1.0.0 --changelog notes/1.0.0.md \
//        --artifact "dist/Gandi3_1.0.0_x64-setup.exe" --arch x64 --publish --github
//   node packages/desktop/scripts/publish-release.mjs --platform macos --version 1.0.0 --artifact out/Gandi.dmg --arch universal
//   node packages/desktop/scripts/publish-release.mjs --list                       # 看服务器上已有的版本
//   node packages/desktop/scripts/publish-release.mjs --unpublish 12               # 撤回（变回草稿）
import {createHash} from 'node:crypto';
import {createReadStream, existsSync, readFileSync, statSync} from 'node:fs';
import {basename, dirname, join, resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {Readable} from 'node:stream';

const HERE = dirname(fileURLToPath(import.meta.url));
const PLATFORMS = ['windows', 'macos', 'linux'];
const CHANNELS = ['stable', 'beta'];
const VERSION = /^\d{1,9}(\.\d{1,9}){0,3}(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/;

// ------------------------------------------------------------ args

function parseArgs(argv) {
    const multi = new Set(['artifact', 'arch', 'external', 'signature']);
    const flags = new Set(['publish', 'upload-only', 'github', 'force', 'list', 'help', 'draft-on-github', 'relay']);
    const out = {artifact: [], arch: [], external: [], signature: []};
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (!a.startsWith('--')) throw new Error(`看不懂的参数：${a}`);
        const key = a.slice(2);
        if (flags.has(key)) { out[key] = true; continue; }
        const value = argv[++i];
        if (value === undefined) throw new Error(`${a} 后面要跟一个值`);
        if (multi.has(key)) out[key].push(value);
        else out[key] = value;
    }
    return out;
}

const HELP = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter(l => l.startsWith('//')).map(l => l.slice(3)).join('\n');

// ------------------------------------------------------------ helpers

function sha256(path) {
    return new Promise((ok, fail) => {
        const hash = createHash('sha256');
        createReadStream(path).on('data', d => hash.update(d)).on('error', fail).on('end', () => ok(hash.digest('hex')));
    });
}

function size(n) {
    if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${n} B`;
}

function readToken(file) {
    if (process.env.GANDI_RELEASE_TOKEN) return process.env.GANDI_RELEASE_TOKEN.trim();
    if (existsSync(file)) return readFileSync(file, 'utf8').split(/\r?\n/)[0].trim();
    return '';
}

class Api {
    constructor(base, token) {
        this.base = base;
        this.token = token;
    }
    async call(method, path, body, {raw = false, ok = [200, 201, 204]} = {}) {
        const headers = {authorization: `Bearer ${this.token}`};
        let payload;
        if (body !== undefined) {
            headers['content-type'] = 'application/json';
            payload = JSON.stringify(body);
        }
        const r = await fetch(`${this.base}${path}`, {method, headers, body: payload});
        if (raw) return r;
        const text = await r.text();
        const data = text ? JSON.parse(text) : null;
        if (!ok.includes(r.status)) {
            const e = new Error(`${method} ${path} → ${r.status} ${data?.error ?? ''} ${data?.message ?? text}`.trim());
            e.status = r.status;
            e.code = data?.error;
            throw e;
        }
        return data;
    }
}

function gh(args, {allowFail = false} = {}) {
    const r = spawnSync('gh', args, {encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']});
    if (r.error) throw new Error('找不到 gh（GitHub CLI）。装好并 gh auth login 之后再用 --github');
    if (r.status !== 0 && !allowFail) throw new Error(`gh ${args.slice(0, 3).join(' ')} 失败：${r.stderr.trim()}`);
    return r;
}

// ------------------------------------------------------------ main

async function main() {
    const o = parseArgs(process.argv.slice(2));
    if (o.help) { console.log(HELP); return; }

    const api = new Api(
        (o.api || process.env.GANDI_RELEASE_API || '').trim().replace(/\/+$/, ''),
        readToken(resolve(o['token-file'] || join(HERE, 'release-token.txt'))),
    );
    if (api.base && !/^https?:\/\/[^\s/]+(\/\S*)?$/.test(api.base)) throw new Error(`--api 不是网址：${api.base}`);
    const needServer = () => {
        if (!api.base) throw new Error('没有服务地址：传 --api 或设 GANDI_RELEASE_API');
        if (!api.token) throw new Error('没有发版令牌：设 GANDI_RELEASE_TOKEN，或写进 packages/desktop/scripts/release-token.txt（第一行）');
    };

    if (o.list) {
        needServer();
        const q = new URLSearchParams();
        if (o.platform) q.set('platform', o.platform);
        if (o.channel) q.set('channel', o.channel);
        const {items} = await api.call('GET', `/api/releases/admin?${q}`);
        if (!items.length) console.log('（还没有任何版本）');
        for (const r of items) {
            const files = r.artifacts.map(a => `${a.file_name}${a.status === 'ready' ? '' : '（未完成）'}${a.downloads ? ` ↓${a.downloads}` : ''}`).join('、');
            console.log(`#${r.id}  ${r.platform}/${r.channel}  ${r.version}${r.build ? ` (${r.build})` : ''}  ${r.published ? '已发布 ' + r.published_at : '草稿'}  ${files}`);
        }
        return;
    }
    if (o.unpublish) {
        needServer();
        const r = await api.call('POST', `/api/releases/admin/${Number(o.unpublish)}/unpublish`);
        console.log(`已撤回 #${r.id} ${r.platform}/${r.channel} ${r.version}，变回草稿。客户端 30 秒内不再看到它。`);
        return;
    }

    // ---- check inputs
    const platform = o.platform;
    if (!PLATFORMS.includes(platform)) throw new Error(`--platform 只能是 ${PLATFORMS.join(' / ')}`);
    const channel = o.channel || 'stable';
    if (!CHANNELS.includes(channel)) throw new Error('--channel 只能是 stable 或 beta');
    const version = String(o.version || '').trim().replace(/^v/i, '');
    if (!VERSION.test(version)) throw new Error(`--version 要写成 1.2.3 或 1.2.3-beta.1：${o.version ?? ''}`);
    const min = o['min-supported'] ? o['min-supported'].trim().replace(/^v/i, '') : null;
    if (min && !VERSION.test(min)) throw new Error('--min-supported 要写成 1.2.3');
    const build = o.build === undefined ? 0 : Number(o.build);
    if (!Number.isInteger(build) || build < 0) throw new Error('--build 必须是 ≥ 0 的整数');
    if (o.publish && o['upload-only']) throw new Error('--publish 和 --upload-only 只能选一个');
    if (!o.artifact.length && !o.external.length) throw new Error('至少给一个 --artifact <文件> 或 --external <https://…>');
    const total = o.artifact.length + o.external.length;
    if (o.arch.length && o.arch.length !== total) throw new Error('--arch 要么不给，要么每个安装包一个（先文件、后外链；不区分架构的写空字符串 ""）');
    if (o.signature.length && o.signature.length !== o.artifact.length) throw new Error('--signature 要么不给，要么每个 --artifact 一个');

    let notes = o['changelog-text'] || '';
    if (o.changelog) {
        if (!existsSync(o.changelog)) throw new Error(`找不到更新日志文件：${o.changelog}`);
        notes = readFileSync(o.changelog, 'utf8');
    }
    notes = notes.replace(/\r\n/g, '\n').trim();
    if (!notes) console.warn(`⚠ 更新日志是空的。惯例：第一行「${version} 更新内容包括：」，下面每条「- 一句话」。`);

    const files = [];
    for (const [i, path] of o.artifact.entries()) {
        if (!existsSync(path) || !statSync(path).isFile()) throw new Error(`找不到安装包：${path}`);
        const bytes = statSync(path).size;
        if (!bytes) throw new Error(`安装包是空文件：${path}`);
        const sig = o.signature[i] ? readFileSync(o.signature[i], 'utf8').trim() : null;
        files.push({path: resolve(path), name: basename(path), size: bytes, sha256: await sha256(path), arch: o.arch[i] || null, signature: sig});
    }
    const externals = o.external.map((url, i) => {
        if (!/^https?:\/\//.test(url)) throw new Error(`--external 必须是 http(s) 链接：${url}`);
        return {url, arch: o.arch[o.artifact.length + i] || null};
    });

    console.log(`\n${platform} / ${channel}  ${version}${build ? `  build ${build}` : ''}${min ? `  最低支持 ${min}（更旧的会被强制更新）` : ''}`);
    for (const f of files) console.log(`  ${f.name}  ${size(f.size)}  sha256 ${f.sha256}${f.arch ? `  ${f.arch}` : ''}`);
    for (const e of externals) console.log(`  外链 ${e.url}${e.arch ? `  ${e.arch}` : ''}`);
    console.log(notes ? `\n${notes}\n` : '');

    // ---- read-only server check
    let existing = null;
    if (api.base && api.token) {
        const config = await api.call('GET', '/api/releases/admin/config');
        for (const f of files) if (f.size > config.max_artifact_bytes) throw new Error(`${f.name} 超过服务器的上限 ${size(config.max_artifact_bytes)}`);
        const {items} = await api.call('GET', `/api/releases/admin?platform=${platform}&channel=${channel}`);
        existing = items.find(r => r.version === version) || null;
        const top = items.find(r => r.published);
        if (existing) console.log(`服务器上已经有这个版本：#${existing.id}，${existing.published ? '已发布' : '草稿'}，${existing.artifacts.length} 个安装包`);
        if (top) console.log(`当前已发布的最新：${top.version}`);
        console.log(config.direct_upload ? '上传方式：直传对象存储' : '上传方式：经服务器中转（服务器没配对象存储）');
    } else if (!o.publish && !o['upload-only']) {
        console.log('（没给服务地址或令牌，跳过服务器检查）');
    }

    if (!o.publish && !o['upload-only']) {
        console.log('\n这只是预检。加 --upload-only 先传上去看看，或 --publish 直接发布。');
        if (o.github) console.log('--github 会在发布时一起建 GitHub Release。');
        return;
    }
    needServer();

    // ---- draft
    let release = existing;
    if (release?.published && !o.force) throw new Error(`${version} 已经发布过了。要改更新日志用后台接口；要补包先 --unpublish ${release.id}`);
    if (!release) {
        release = await api.call('POST', '/api/releases/admin', {platform, channel, version, build, changelog: notes, min_supported_version: min});
        console.log(`建好草稿 #${release.id}`);
    } else {
        release = await api.call('PATCH', `/api/releases/admin/${release.id}`, {changelog: notes, min_supported_version: min, ...(release.published ? {} : {build})});
        console.log(`复用草稿 #${release.id}（更新日志已更新）`);
    }
    const id = release.id;

    // ---- upload
    const config = await api.call('GET', '/api/releases/admin/config');
    for (const f of files) {
        const there = release.artifacts.find(a => a.file_name === f.name.replace(/[^A-Za-z0-9._+-]/g, '_') && a.status === 'ready');
        if (there) {
            if (there.sha256 === f.sha256) { console.log(`  ${f.name} 已经传过了，跳过`); continue; }
            await api.call('DELETE', `/api/releases/admin/${id}/artifacts/${there.id}`);
        }
        process.stdout.write(`  上传 ${f.name}（${size(f.size)}）… `);
        if (config.direct_upload && !o.relay) {
            const ticket = await api.call('POST', `/api/releases/admin/${id}/artifacts/uploads`, {
                file_name: f.name, size: f.size, sha256: f.sha256, arch: f.arch, signature: f.signature,
            });
            const r = await fetch(ticket.upload.url, {
                method: ticket.upload.method,
                headers: {...ticket.upload.headers, 'content-length': String(f.size)},
                body: Readable.toWeb(createReadStream(f.path)),
                duplex: 'half',
            });
            if (!r.ok) throw new Error(`传到对象存储失败：${r.status} ${(await r.text()).slice(0, 300)}`);
            release = await api.call('POST', `/api/releases/admin/${id}/artifacts/${ticket.artifact.id}/complete`);
        } else {
            const q = new URLSearchParams({file_name: f.name, sha256: f.sha256});
            if (f.arch) q.set('arch', f.arch);
            const r = await fetch(`${api.base}/api/releases/admin/${id}/artifacts/relay?${q}`, {
                method: 'PUT',
                headers: {authorization: `Bearer ${api.token}`, 'content-type': 'application/octet-stream', 'content-length': String(f.size)},
                body: Readable.toWeb(createReadStream(f.path)),
                duplex: 'half',
            });
            const data = await r.json().catch(() => ({}));
            if (r.status !== 201) throw new Error(`中转上传失败：${r.status} ${data.error ?? ''} ${data.message ?? ''}`);
            release = data;
        }
        console.log('好了');
    }
    for (const e of externals) {
        release = await api.call('POST', `/api/releases/admin/${id}/artifacts/external`, {url: e.url, arch: e.arch});
        console.log(`  加了外链 ${e.url}`);
    }

    if (o['upload-only']) {
        console.log(`\n已上传，草稿 #${id} 还没发布。确认没问题后：node packages/desktop/scripts/publish-release.mjs --platform ${platform} --version ${version} … --publish`);
        return;
    }

    // ---- GitHub first, so the website's GitHub link works the moment the update goes out.
    if (o.github) {
        const tag = `desktop-v${version}`;
        const view = gh(['release', 'view', tag, '--json', 'tagName,isDraft'], {allowFail: true});
        const title = `Gandi 3 桌面版 ${version}`;
        if (view.status !== 0) {
            const args = ['release', 'create', tag, '--title', title, '--notes', notes || title];
            if (o.target) args.push('--target', o.target);
            if (channel === 'beta' || version.includes('-')) args.push('--prerelease');
            if (o['draft-on-github']) args.push('--draft');
            gh(args);
            console.log(`GitHub：建好 Release ${tag}`);
        }
        if (files.length) {
            gh(['release', 'upload', tag, '--clobber', ...files.map(f => f.path)]);
            console.log(`GitHub：传了 ${files.length} 个文件`);
        }
    }

    const done = await api.call('POST', `/api/releases/admin/${id}/publish`, {force: !!o.force});
    console.log(`\n✓ 已发布 #${done.id} ${done.platform}/${done.channel} ${done.version}`);
    for (const a of done.artifacts) console.log(`  ${a.url}`);
    console.log('客户端最多 30 秒后能查到。撤回：node packages/desktop/scripts/publish-release.mjs --unpublish ' + done.id);
}

main().catch(e => {
    console.error(`\n✗ ${e.message}`);
    process.exit(1);
});
