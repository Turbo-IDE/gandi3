/**
 * Where costumes, sounds and loose project files are fetched from.
 *
 * Every asset a project refers to but does not carry is named by md5 and
 * nothing else, so the only question is which host to ask.  Scratch's own
 * `assets.scratch.mit.edu` is the obvious answer and the wrong one here: it is
 * not reachable from mainland China, and the editor's whole opening sequence
 * waits on it -- a new project waits for its backdrop, a new sprite waits for
 * the cat, and every tile in the sprite library waits for a picture.  On a
 * connection that has to get out of the country first, that is the difference
 * between an editor that opens and one that appears to hang.
 *
 * A deployment can therefore name its own asset host -- a mirror of the stock
 * library, which is also where its saved projects keep their assets -- through
 * the host page or `VITE_GANDI_ASSET_HOST` (see config/site.ts).  When it does,
 * that host is asked first and Scratch's is kept behind it: an asset the
 * mirror does not have (a project made elsewhere, a library entry added
 * upstream since the mirror was filled) still loads, just more slowly.  When it
 * does not, Scratch's is the only one, and `gandiAssetUrl` falls through to it.
 *
 * The fallback is what scratch-storage's WebHelper does with several stores
 * for one asset type -- it tries them in the order they were registered and
 * moves on when one comes back empty.  A miss on the mirror redirects to a 404,
 * which `FetchTool` turns into `null` rather than an error, which is exactly
 * the "try the next one" signal.  Requests made outside storage -- library
 * thumbnails, which are plain `img` tags -- have to arrange their own; see
 * `thumbnailUrl` and its use in LibraryPicker.
 *
 */

import {assetHost} from '@/config/site';

/** The deployment's asset host, or '' when it has none.  Read once at startup. */
export const GANDI_ASSET_HOST: string = assetHost();

/** Scratch's, kept as the fallback for anything the mirror does not have. */
export const SCRATCH_ASSET_HOST = 'https://assets.scratch.mit.edu';

/** Scratch wraps the same name in its internal asset API. */
export const scratchAssetUrl = (md5ext: string): string =>
    `${SCRATCH_ASSET_HOST}/internalapi/asset/${md5ext}/get/`;

/**
 * The deployment stores assets under their bare `<md5>.<ext>`.  Without a host
 * of its own this is Scratch's address, so every caller that lists "ours, then
 * Scratch's" simply asks Scratch twice instead of asking nowhere.
 */
export const gandiAssetUrl = (md5ext: string): string =>
    GANDI_ASSET_HOST ? `${GANDI_ASSET_HOST}/${md5ext}` : scratchAssetUrl(md5ext);

/** The name storage knows an asset by, as one string. */
export const md5ext = (asset: {assetId: string; dataFormat: string}): string =>
    `${asset.assetId}.${asset.dataFormat}`;
