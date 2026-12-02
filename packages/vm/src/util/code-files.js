/**
 * A sprite's scripts, kept in files.
 *
 * Scratch gives a sprite one endless canvas and leaves the tidying to the
 * user, which stops being workable somewhere around the point where a project
 * becomes a game: everything a sprite does is in one heap, and finding the
 * jump code means panning around looking for it.  An editor can offer the
 * arrangement every other editor offers -- files, in folders -- as long as the
 * project it saves is still an ordinary Scratch project.
 *
 * So the scripts stay exactly where Scratch expects them, all in the one
 * target, and what is recorded alongside them is only which file each script
 * belongs to.  Scratch reads the scripts and ignores the record; this editor
 * reads both.  Nothing about the running project changes -- the files are a
 * way of looking at it.
 *
 * The one thing that would be unpleasant for someone opening the project in
 * Scratch is every file's scripts piled on top of each other at the same
 * coordinates, so on the way out the files are laid side by side: each file
 * gets a stretch of canvas of its own, wide enough for what is in it. The
 * offset used is written down, and taken off again on the way back in, so
 * inside this editor every file starts at its own origin.
 */

/** Blank canvas between one file's scripts and the next one's. */
const FILE_GAP = 480;

/**
 * What a sprite's scripts are called before anyone has said otherwise.
 *
 * The first page is the sprite's own and its name is empty until someone gives it one; older
 * projects stored "main" for it, which loading turns into the empty name (util/folder-tree).
 * Kept for readers that still want a name to show a page that has none.
 */
const DEFAULT_FILE_NAME = 'main';

/**
 * @typedef {object} CodeFile
 * @property {string} id - Never changes; what assignments point at.
 * @property {string} path - Where it sits in the tree, e.g. "battle/melee"; the last segment is its
 *     name.  The sprite's own first page may have an empty one.
 * @property {number} order - Position among its siblings.
 * @property {number} [x] - The offset it was last saved at; see above.
 */

/**
 * @typedef {object} CodeFiles
 * @property {Array.<CodeFile>} files
 * @property {Object.<string, string>} assign - Top-level block id to file id.
 *
 * Folders -- the empty ones included -- are no longer kept here: every target has one list of
 * them for everything it holds (`target.folders`, see util/folder-tree).
 */

/**
 * @param {?object} data Anything that claims to be a file record.
 * @return {CodeFiles} A record with every field present.
 */
const normalizeCodeFiles = function (data) {
    const files = Array.isArray(data && data.files) ? data.files : [];
    return {
        files: files
            .filter(file => file && typeof file.id === 'string')
            .map((file, index) => ({
                id: file.id,
                path: typeof file.path === 'string' ? file.path : DEFAULT_FILE_NAME,
                order: typeof file.order === 'number' ? file.order : index,
                x: typeof file.x === 'number' ? file.x : 0
            })),
        assign: (data && typeof data.assign === 'object' && data.assign) ? data.assign : {}
    };
};

/**
 * The top-level blocks of a container, by id.
 * @param {!object} blocks A Blocks container.
 * @return {Array.<object>} The blocks that start a script.
 */
const topLevelBlocks = function (blocks) {
    // Either a Blocks container or the plain dictionary of blocks that
    // serialization works with; both turn up here.
    const all = blocks._blocks || blocks;
    const tops = [];
    for (const id in all) {
        if (Object.prototype.hasOwnProperty.call(all, id) && all[id].topLevel && !all[id].shadow) {
            tops.push(all[id]);
        }
    }
    return tops;
};

/**
 * The block at the head of the script a block belongs to.
 *
 * Only heads are filed, so a comment stuck to a block halfway down a script
 * has to look up to find out which file it is in.
 * @param {!object} blocks A Blocks container, or the plain dictionary.
 * @param {string} blockId The block to start from.
 * @return {?string} The id of its script's first block, if there is one.
 */
const topOfBlock = function (blocks, blockId) {
    const all = (blocks && blocks._blocks) || blocks || {};
    const seen = new Set();
    let id = blockId;
    while (id && all[id] && !seen.has(id)) {
        if (all[id].topLevel) {
            return id;
        }
        seen.add(id);
        id = all[id].parent;
    }
    return null;
};

/**
 * Which file a comment belongs to, or null if nothing says.
 *
 * A loose comment is filed in its own right; one attached to a script is
 * wherever that script is.  Both sides of the round trip ask this, which is
 * what keeps what is added on the way out and taken off on the way in the
 * same number.
 * @param {!object} assign The file assignments.
 * @param {!object} blocks The sprite's blocks.
 * @param {string} commentId The comment's id.
 * @param {!object} comment The comment.
 * @return {?string} The file's id.
 */
const fileOfComment = function (assign, blocks, commentId, comment) {
    if (assign[commentId]) {
        return assign[commentId];
    }
    if (comment && comment.blockId) {
        const top = topOfBlock(blocks, comment.blockId);
        if (top && assign[top]) {
            return assign[top];
        }
    }
    return null;
};

/**
 * Which file a code frame is drawn on.
 *
 * 跟编辑器那边 files/codeFiles.ts 的 pageOfFrame 同一套规则：框自己登记过、登记的
 * 那个文件还在，就是它；没登记的跟着它第一块还在的积木走；空框归第一个文件。存档时
 * 框要跟它那一页的积木挪同样的距离，否则在 Scratch / Gandi IDE 里打开，积木和框就错开
 * 了 —— 积木挪了，框没挪。
 * @param {!CodeFiles} codeFiles The sprite's files.
 * @param {!object} blocks The sprite's blocks, a container or the plain dictionary.
 * @param {string} frameId The frame's id.
 * @param {!object} frame The frame's record.
 * @return {?string} The file's id, or null when the sprite has no files.
 */
const fileOfFrame = function (codeFiles, blocks, frameId, frame) {
    const ordered = codeFiles.files.slice().sort((a, b) => a.order - b.order);
    if (ordered.length === 0) {
        return null;
    }
    const exists = id => ordered.some(file => file.id === id);
    if (codeFiles.assign[frameId] && exists(codeFiles.assign[frameId])) {
        return codeFiles.assign[frameId];
    }
    const all = (blocks && blocks._blocks) || blocks || {};
    const members = Array.isArray(frame && frame.blocks) ? frame.blocks : [];
    const first = members.find(id => all[id]);
    return (first && codeFiles.assign[first]) || ordered[0].id;
};

/**
 * How far to the right each file's scripts should be pushed so that the files
 * do not overlap when the project is opened in Scratch.
 *
 * Measured from what is actually in each file rather than assumed: a file with
 * one wide script needs more room than a file with ten short ones, and a fixed
 * stride would either waste canvas or overlap.
 * @param {!CodeFiles} codeFiles The sprite's files.
 * @param {!object} blocks The sprite's blocks.
 * @return {Object.<string, number>} File id to x offset.
 */
const layOutFiles = function (codeFiles, blocks) {
    const offsets = {};
    const ordered = codeFiles.files.slice().sort((a, b) => a.order - b.order);
    const tops = topLevelBlocks(blocks);

    let cursor = 0;
    for (const file of ordered) {
        const mine = tops.filter(block => codeFiles.assign[block.id] === file.id);
        if (mine.length === 0) {
            offsets[file.id] = cursor;
            continue;
        }
        let left = Infinity;
        let right = -Infinity;
        for (const block of mine) {
            const x = block.x || 0;
            left = Math.min(left, x);
            // The width of a script is not known here -- the blocks carry no
            // size -- so a generous constant stands in for it.  Being too
            // generous only spreads the files further apart in Scratch.
            right = Math.max(right, x + 1200);
        }
        // Each file starts where the last one ended, however its own scripts
        // are placed inside it.
        offsets[file.id] = cursor - left;
        cursor += (right - left) + FILE_GAP;
    }
    return offsets;
};

/**
 * The offset to add to a top-level block's x when saving it.
 * @param {?CodeFiles} codeFiles The sprite's files, if it has any.
 * @param {!object} offsets What layOutFiles worked out.
 * @param {string} blockId The block being saved.
 * @return {number} Pixels to add.
 */
const offsetForBlock = function (codeFiles, offsets, blockId) {
    if (!codeFiles) {
        return 0;
    }
    const fileId = codeFiles.assign[blockId];
    return (fileId && offsets[fileId]) || 0;
};

/**
 * Undo the laying out, and work out where anything unaccounted for belongs.
 *
 * A script with no file is one that Scratch, or another editor, added to the
 * project since it was last saved here.  Where it sits says which file it was
 * meant for -- it is in the stretch of canvas that file was given -- so it is
 * filed there rather than being swept into a pile.
 * @param {!CodeFiles} codeFiles The record as it was saved.
 * @param {!object} blocks The sprite's blocks, already loaded.
 * @return {CodeFiles} The record, with the strays filed.
 */
const stripLayout = function (codeFiles, blocks, optComments) {
    const ordered = codeFiles.files.slice().sort((a, b) => a.order - b.order);
    if (ordered.length === 0) {
        return codeFiles;
    }
    const assign = Object.assign({}, codeFiles.assign);

    for (const block of topLevelBlocks(blocks)) {
        let file = assign[block.id] &&
            ordered.find(candidate => candidate.id === assign[block.id]);
        if (!file) {
            // Whichever file's stretch of canvas it is standing in.  The
            // files are in order, so the last one that starts to its left owns
            // the ground it is on.
            file = ordered[0];
            for (const candidate of ordered) {
                if ((candidate.x || 0) <= (block.x || 0)) {
                    file = candidate;
                }
            }
            assign[block.id] = file.id;
        }
        block.x = (block.x || 0) - (file.x || 0);
    }

    // Comments were laid out with whatever they are about; the same offset
    // comes off them -- and only that offset.  Taking one off a comment that
    // never had one added is what makes a note walk across the canvas a
    // little further on every save, and change page once it has walked far
    // enough, so a comment nothing accounts for is left exactly where it is.
    for (const commentId in (optComments || {})) {
        if (!Object.prototype.hasOwnProperty.call(optComments, commentId)) {
            continue;
        }
        const comment = optComments[commentId];
        if (typeof comment.x !== 'number') {
            // Never placed: scratch-blocks puts it beside its block when the
            // project opens, and there is no offset in a place nobody chose.
            continue;
        }
        const fileId = fileOfComment(assign, blocks, commentId, comment);
        let file = fileId && ordered.find(candidate => candidate.id === fileId);
        if (!file) {
            if (comment.blockId) {
                // Stuck to a script that no file claims -- and the loop above
                // has already filed every script it could -- so its block is
                // one this project does not have.  Nothing was added to it.
                continue;
            }
            // A loose one goes by where it is standing: whichever file's
            // stretch of canvas it is in.
            file = ordered[0];
            for (const candidate of ordered) {
                if ((candidate.x || 0) <= comment.x) {
                    file = candidate;
                }
            }
            assign[commentId] = file.id;
        }
        comment.x = comment.x - (file.x || 0);
    }
    return Object.assign({}, codeFiles, {assign});
};

module.exports = {
    DEFAULT_FILE_NAME,
    FILE_GAP,
    normalizeCodeFiles,
    topLevelBlocks,
    fileOfComment,
    fileOfFrame,
    layOutFiles,
    offsetForBlock,
    stripLayout
};
