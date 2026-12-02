// 测试用：把 @gandi-engine/<包>/ 指到同级的 packages/<包>/（不依赖 node_modules 里的链接）
import {pathToFileURL, fileURLToPath} from 'node:url';
import path from 'node:path';

const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

export async function resolve(specifier, context, next) {
    const m = /^@gandi-engine\/([^/]+)\/(.*)$/.exec(specifier);
    if (m) {
        return next(pathToFileURL(path.join(packages, m[1], m[2])).href, context);
    }
    return next(specifier, context);
}
