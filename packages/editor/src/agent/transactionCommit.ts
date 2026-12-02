import {FileError, type MutationReceipt, type VirtualFiles} from './virtualFiles';
/** Best-effort, exact-post-state rollback. Deleted entities lack safe resurrection provenance and are skipped. */
export const rollbackReceipts = async (files: VirtualFiles, done: MutationReceipt[]):
Promise<Array<{ref: string; ok: boolean; error?: string; reason?: string}>> => {
    const result: Array<{ref: string; ok: boolean; error?: string; reason?: string}> = [];
    // Inverses themselves produce new revisions (including new entity identities); chain only our own receipts.
    const revisions = new Map<string, string>();
    const blocked = new Set<string>();
    for (const receipt of [...done].reverse()) {
        try {
            files.assertCurrent();
            if (blocked.has(receipt.id)) throw new FileError('E_CONFLICT', 'A later inverse for this entity was skipped', receipt.path);
            if (receipt.postRev === null) throw new FileError('E_ROLLBACK_UNSUPPORTED',
                'Deleted entity cannot be safely recreated without an identity-preserving source restore API', receipt.path);
            const baseRev = revisions.get(receipt.id) ?? receipt.postRev;
            const options = {observe: false, onCommitted: (inverse: MutationReceipt) => {
                if (inverse.postRev) {
                    revisions.set(receipt.id, inverse.postRev);
                    revisions.set(inverse.id, inverse.postRev);
                    if (receipt.before) revisions.set(receipt.before.id, inverse.postRev);
                }
            }};
            if (!receipt.before) await files.remove(receipt.id, baseRev, options);
            else if (receipt.op === 'move') await files.move(receipt.id, receipt.before.path, baseRev, options);
            else if (receipt.before.snapshot !== undefined && files.source(receipt.id)?.restore)
                await files.restore(receipt.id, receipt.before.snapshot, baseRev, options);
            else {
                const content = receipt.before.content;
                let text: string;
                if (typeof content === 'string') text = content;
                else {
                    let binary = '';
                    for (let at = 0; at < content.length; at += 0x8000)
                        binary += String.fromCharCode(...content.subarray(at, at + 0x8000));
                    text = btoa(binary);
                }
                await files.write(receipt.id, text, baseRev, options);
            }
            result.push({ref: receipt.id, ok: true});
        } catch (error) {
            const cause = error as Partial<FileError>;
            result.push({ref: receipt.id, ok: false, error: cause.message ?? String(error), reason: cause.code ?? 'E_ROLLBACK'});
            // Do not allow a later inverse of the same entity to adopt an intervening human edit.
            revisions.delete(receipt.id);
            blocked.add(receipt.id);
        }
    }
    return result;
};