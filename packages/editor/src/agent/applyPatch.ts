/**
 * apply_patch：一个补丁改多个文件，全部检查通过才一起写（见 transaction.ts）。
 */
import {applyHunks, parsePatch} from './patch';
import {Transaction, type TransactionResult} from './transaction';
import {FileError, type VirtualFiles} from './virtualFiles';

export interface PatchOptions {
    /** 只检查、不写 */
    dryRun?: boolean;
    /** 路径（或 id）→ 读取时拿到的 rev；没给的用补丁开始时的当前版本 */
    baseRevs?: Record<string, string>;
}

/** 把补丁暂存进一个事务（不提交）；沙箱脚本里的 apply_patch 也走这里，和脚本的其它写入同批提交 */
export const stagePatch = async (transaction: Transaction, patch: string,
    baseRevs: Record<string, string> = {}, files?: VirtualFiles): Promise<void> => {
    for (const op of parsePatch(patch)) {
        if (op.op === 'add') {
            await transaction.stage({op: 'write', ref: op.path, content: op.content, baseRev: null});
            continue;
        }
        const current = await transaction.read(op.path);
        const baseRev = baseRevs[op.path] ?? baseRevs[current.id] ?? current.rev;
        if (op.op === 'delete') {
            await transaction.stage({op: 'delete', ref: op.path, baseRev});
            continue;
        }
        if (current.encoding !== 'utf8' && op.hunks) {
            throw new FileError('E_PATCH', `${op.path}: hunks only apply to text files; replace base64 content whole`, op.path);
        }
        const next = op.hunks ? applyHunks(current.content, op.hunks, op.path) : op.replace ?? current.content;
        if (op.moveTo && op.moveTo !== op.path && files?.canMove(current.id)) {
            // 积木页、积木页文件夹：原地挪（积木 id、被盖住的值都不变），内容有改动的挪完再写
            await transaction.stage({op: 'move', ref: op.path, to: op.moveTo, baseRev,
                content: next !== current.content ? next : undefined});
        } else if (op.moveTo && op.moveTo !== op.path) {
            // 改名 = 在新路径建、删旧的；只有能删的文件（自动化脚本、代码文件）行
            await transaction.stage({op: 'write', ref: op.moveTo, content: next, baseRev: null});
            await transaction.stage({op: 'delete', ref: op.path, baseRev});
        } else {
            await transaction.stage({op: 'write', ref: op.path, content: next, baseRev});
        }
    }
};

export const applyPatch = async (files: VirtualFiles, patch: string, options: PatchOptions = {}):
Promise<TransactionResult> => {
    const transaction = new Transaction(files);
    await stagePatch(transaction, patch, options.baseRevs, files);
    return transaction.commit(!!options.dryRun);
};
