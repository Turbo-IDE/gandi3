const StringUtil = require('../util/string-util');
const uid = require('../util/uid');
const log = require('../util/log');
const AsyncLimiter = require('../util/async-limiter');
const {loadSvgString, serializeSvgToString} = require('@turbowarp/scratch-svg-renderer');
const {parseVectorMetadata} = require('../serialization/tw-costume-import-export');
const {MEDIA_VIDEO_FORMATS, mediaKindOf, gifSize, mimeOfMedia} = require('../util/media-costume');

/** 等渲染器报出媒体造型画面尺寸的上限：解不出来的视频不一定报错，不能让作品一直卡在装载上 */
const MEDIA_READY_TIMEOUT = 15000;

const loadVector_ = function (costume, runtime, rotationCenter, optVersion) {
    return new Promise(resolve => {
        let svgString = costume.asset.decodeText();

        // TW: We allow SVGs to specify their rotation center using a special comment.
        if (typeof rotationCenter === 'undefined') {
            const parsedRotationCenter = parseVectorMetadata(svgString);
            if (parsedRotationCenter) {
                rotationCenter = parsedRotationCenter;
                costume.rotationCenterX = rotationCenter[0];
                costume.rotationCenterY = rotationCenter[1];
            }
        }

        // SVG Renderer load fixes "quirks" associated with Scratch 2 projects
        if (optVersion && optVersion === 2) {
            // scratch-svg-renderer fixes syntax that causes loading issues,
            // and if optVersion is 2, fixes "quirks" associated with Scratch 2 SVGs,
            const fixedSvgString = serializeSvgToString(loadSvgString(svgString, true /* fromVersion2 */));

            // If the string changed, put back into storage
            if (svgString !== fixedSvgString) {
                svgString = fixedSvgString;
                const storage = runtime.storage;
                costume.asset.encodeTextData(fixedSvgString, storage.DataFormat.SVG, true);
                costume.assetId = costume.asset.assetId;
                costume.md5 = `${costume.assetId}.${costume.dataFormat}`;
            }
        }

        // createSVGSkin does the right thing if rotationCenter isn't provided, so it's okay if it's
        // undefined here
        costume.skinId = runtime.renderer.createSVGSkin(svgString, rotationCenter);
        costume.size = runtime.renderer.getSkinSize(costume.skinId);
        // Now we should have a rotationCenter even if we didn't before
        if (!rotationCenter) {
            rotationCenter = runtime.renderer.getSkinRotationCenter(costume.skinId);
            costume.rotationCenterX = rotationCenter[0];
            costume.rotationCenterY = rotationCenter[1];
            costume.bitmapResolution = 1;
        }
        runtime.emit('LOAD_ASSETS_PROGRESS', costume);

        if (runtime.isPackaged) {
            costume.asset = null;
        }

        resolve(costume);
    });
};

const canvasPool = (function () {
    /**
     * A pool of canvas objects that can be reused to reduce memory
     * allocations. And time spent in those allocations and the later garbage
     * collection.
     */
    class CanvasPool {
        constructor () {
            this.pool = [];
            this.clearSoon = null;
        }

        /**
         * After a short wait period clear the pool to let the VM collect
         * garbage.
         */
        clear () {
            if (!this.clearSoon) {
                this.clearSoon = new Promise(resolve => setTimeout(resolve, 1000))
                    .then(() => {
                        this.pool.length = 0;
                        this.clearSoon = null;
                    });
            }
        }

        /**
         * Return a canvas. Create the canvas if the pool is empty.
         * @returns {HTMLCanvasElement} A canvas element.
         */
        create () {
            return this.pool.pop() || document.createElement('canvas');
        }

        /**
         * Release the canvas to be reused.
         * @param {HTMLCanvasElement} canvas A canvas element.
         */
        release (canvas) {
            this.clear();
            this.pool.push(canvas);
        }
    }

    return new CanvasPool();
}());

/**
 * @param {string} src URL of image
 * @returns {Promise<HTMLImageElement>}
 */
const readAsImageElement = src => new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = function () {
        resolve(image);
        image.onload = null;
        image.onerror = null;
    };
    image.onerror = function () {
        reject(new Error('Costume load failed. Asset could not be read.'));
        image.onload = null;
        image.onerror = null;
    };
    image.src = src;
});

/**
 * @param {Asset} asset scratch-storage asset
 * @returns {Promise<HTMLImageElement|ImageBitmap>}
 */
const _persistentReadImage = async asset => {
    // Sometimes, when a lot of images are loaded at once, especially in Chrome, reading an image
    // can throw an error even on valid images. To mitigate this, we'll retry image reading a few
    // time with delays.
    let firstError;
    for (let i = 0; i < 3; i++) {
        try {
            if (typeof createImageBitmap === 'function') {
                const imageBitmap = await createImageBitmap(
                    new Blob([asset.data.buffer], {type: asset.assetType.contentType})
                );
                // If we do too many createImageBitmap at the same time, some browsers (Chrome) will
                // sometimes resolve with undefined. We limit concurrency so this shouldn't ever
                // happen, but if it somehow does, throw an error so it can be retried or so that it
                // falls back to scratch's broken costume handling.
                if (!imageBitmap) {
                    throw new Error(`createImageBitmap resolved with ${imageBitmap}`);
                }
                return imageBitmap;
            }
            return await readAsImageElement(asset.encodeDataURI());
        } catch (e) {
            if (!firstError) {
                firstError = e;
            }
            log.warn(e);
            await new Promise(resolve => setTimeout(resolve, Math.random() * 2000));
        }
    }
    throw firstError;
};

// Browsers break when we do too many createImageBitmap at the same time.
const readImage = new AsyncLimiter(_persistentReadImage, 25);

/**
 * Return a promise to fetch a bitmap from storage and return it as a canvas
 * If the costume has bitmapResolution 1, it will be converted to bitmapResolution 2 here (the standard for Scratch 3)
 * If the costume has a text layer asset, which is a text part from Scratch 1.4, then this function
 * will merge the two image assets. See the issue LLK/scratch-vm#672 for more information.
 * @param {!object} costume - the Scratch costume object.
 * @param {!Runtime} runtime - Scratch runtime, used to access the v2BitmapAdapter
 * @param {?object} rotationCenter - optionally passed in coordinates for the center of rotation for the image. If
 *     none is given, the rotation center of the costume will be set to the middle of the costume later on.
 * @property {number} costume.bitmapResolution - the resolution scale for a bitmap costume.
 * @returns {?Promise} - a promise which will resolve to an object {canvas, rotationCenter, assetMatchesBase},
 *     or reject on error.
 *     assetMatchesBase is true if the asset matches the base layer; false if it required adjustment
 */
const fetchBitmapCanvas_ = function (costume, runtime, rotationCenter) {
    if (!costume || !costume.asset) { // TODO: We can probably remove this check...
        // TODO: reject with an Error (breaking API change!)
        // eslint-disable-next-line prefer-promise-reject-errors
        return Promise.reject('Costume load failed. Assets were missing.');
    }
    if (!runtime.v2BitmapAdapter) {
        // TODO: reject with an Error (breaking API change!)
        // eslint-disable-next-line prefer-promise-reject-errors
        return Promise.reject('No V2 Bitmap adapter present.');
    }

    return Promise.all([costume.asset, costume.textLayerAsset].map(asset => {
        if (!asset) {
            return null;
        }

        if (typeof createImageBitmap !== 'undefined') {
            if (asset.data.length === 0) {
                asset.data = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82,
                    0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0, 31, 21, 196, 137, 0, 0,
                    0, 1, 115, 82, 71, 66, 0, 174, 206, 28, 233, 0, 0, 0, 11, 73,
                    68, 65, 84, 24, 87, 99, 96, 0, 2, 0, 0, 5, 0, 1, 170, 213, 200,
                    81, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);
                runtime.storage.onLoadCostumeError(asset.assetId);
            }
            return createImageBitmap(
                new Blob([asset.data], {type: asset.assetType.contentType})
            );
        }

        return new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = function () {
                resolve(image);
                image.onload = null;
                image.onerror = null;
            };
            image.onerror = function () {
                reject(`Costume load failed. Asset could not be read, ID: ${asset.assetId}`);
                image.onload = null;
                image.onerror = null;
            };
            image.src = asset.encodeDataURI();
        });
    }))
        .then(([baseImageElement, textImageElement]) => {
            if (!baseImageElement) {
                throw new Error('Loading bitmap costume base failed.');
            }

            const scale = costume.bitmapResolution === 1 ? 2 : 1;

            let imageOrCanvas;
            let canvas;
            if (textImageElement) {
                canvas = canvasPool.create();
                canvas.width = baseImageElement.width;
                canvas.height = baseImageElement.height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(baseImageElement, 0, 0);
                ctx.drawImage(textImageElement, 0, 0);
                imageOrCanvas = canvas;
            } else {
                imageOrCanvas = baseImageElement;
            }
            if (scale !== 1) {
                // resize() returns a new canvas.
                imageOrCanvas = runtime.v2BitmapAdapter.resize(
                    imageOrCanvas,
                    imageOrCanvas.width * scale,
                    imageOrCanvas.height * scale
                );
                // Old canvas is no longer used.
                if (canvas) {
                    canvasPool.release(canvas);
                }
            }

            // This informs TurboWarp/scratch-render that this canvas won't be reused by the canvas pool,
            // which helps it optimize memory use.
            imageOrCanvas.reusable = false;

            // By scaling, we've converted it to bitmap resolution 2
            if (rotationCenter) {
                rotationCenter[0] = rotationCenter[0] * scale;
                rotationCenter[1] = rotationCenter[1] * scale;
                costume.rotationCenterX = rotationCenter[0];
                costume.rotationCenterY = rotationCenter[1];
            }
            costume.bitmapResolution = 2;

            // Clean up the costume object
            delete costume.textLayerMD5;
            delete costume.textLayerAsset;

            runtime.emit('LOAD_ASSETS_PROGRESS', costume);

            return {
                image: imageOrCanvas,
                rotationCenter,
                // True if the asset matches the base layer; false if it required adjustment
                assetMatchesBase: scale === 1 && !textImageElement
            };
        })
        .finally(() => {
            // Clean up the text layer properties if it fails to load
            delete costume.textLayerMD5;
            delete costume.textLayerAsset;
        });
};

const toDataURL = imageOrCanvas => {
    if (imageOrCanvas instanceof HTMLCanvasElement) {
        return imageOrCanvas.toDataURL();
    }
    const canvas = canvasPool.create();
    canvas.width = imageOrCanvas.width;
    canvas.height = imageOrCanvas.height;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(imageOrCanvas, 0, 0);
    const url = canvas.toDataURL();
    canvasPool.release(canvas);
    return url;
};

/**
 * 位图被放大到 2x 或合并了文字层之后，造型上的字节要换成新画出来的这份，md5 随之改变。
 * @param {!object} costume - 造型
 * @param {!Runtime} runtime - 运行时，用它的 storage 与 v2BitmapAdapter
 * @param {string} dataURI - 新位图的 data URI
 * @returns {?Promise} 没有 bitmap adapter 时返回 rejected promise
 */
const reencodeBitmapAsset_ = function (costume, runtime, dataURI) {
    if (!runtime.v2BitmapAdapter) {
        // TODO: This might be a bad practice since the returned
        // promise isn't acted on. If this is something we should be
        // creating a rejected promise for we should also catch it
        // somewhere and act on that error (like logging).
        //
        // Return a rejection to stop executing updateCostumeAsset.
        // TODO: reject with an Error (breaking API change!)
        // eslint-disable-next-line prefer-promise-reject-errors
        return Promise.reject('No V2 Bitmap adapter present.');
    }

    const storage = runtime.storage;
    costume.asset = storage.createAsset(
        storage.AssetType.ImageBitmap,
        storage.DataFormat.PNG,
        runtime.v2BitmapAdapter.convertDataURIToBinary(dataURI),
        null,
        true // generate md5
    );
    costume.dataFormat = storage.DataFormat.PNG;
    costume.assetId = costume.asset.assetId;
    costume.md5 = `${costume.assetId}.${costume.dataFormat}`;
    return null;
};

const loadBitmap_ = function (costume, runtime, _rotationCenter) {
    return fetchBitmapCanvas_(costume, runtime, _rotationCenter)
        .then(fetched => {
            if (!fetched.assetMatchesBase) {
                reencodeBitmapAsset_(costume, runtime, toDataURL(fetched.image));
            }

            return fetched;
        })
        .then(({image, rotationCenter}) => {
            // createBitmapSkin does the right thing if costume.rotationCenter is undefined.
            // That will be the case if you upload a bitmap asset or create one by taking a photo.
            let center;
            if (rotationCenter) {
                // fetchBitmapCanvas will ensure that the costume's bitmap resolution is 2 and its rotation center is
                // scaled to match, so it's okay to always divide by 2.
                center = [
                    rotationCenter[0] / 2,
                    rotationCenter[1] / 2
                ];
            }

            // TODO: costume.bitmapResolution will always be 2 at this point because of fetchBitmapCanvas_, so we don't
            // need to pass it in here.
            costume.skinId = runtime.renderer.createBitmapSkin(image, costume.bitmapResolution, center);
            const renderSize = runtime.renderer.getSkinSize(costume.skinId);
            costume.size = [renderSize[0] * 2, renderSize[1] * 2]; // Actual size, since all bitmaps are resolution 2

            if (!rotationCenter) {
                rotationCenter = runtime.renderer.getSkinRotationCenter(costume.skinId);
                // Actual rotation center, since all bitmaps are resolution 2
                costume.rotationCenterX = rotationCenter[0] * 2;
                costume.rotationCenterY = rotationCenter[1] * 2;
                costume.bitmapResolution = 2;
            }

            if (runtime.isPackaged) {
                costume.asset = null;
            }

            return costume;
        });
};

/**
 * 这张造型是不是媒体造型（会动的 GIF / 视频），是的话字节原样交给渲染器播放，不走位图管线。
 * 字节还没到的（非阻塞装载的占位）、空文件、带着 sb2 文字层要合成的都不算，照旧当位图处理。
 * @param {?object} costume 造型
 * @returns {?string} 'gif' / 'video'，不是为 null
 */
const mediaKindOfCostume_ = function (costume) {
    if (!costume || costume.assetUnInit || costume.textLayerAsset) return null;
    const asset = costume.asset;
    if (!asset || !asset.data || !asset.data.length) return null;
    return mediaKindOf(costume.dataFormat || asset.dataFormat, asset.data);
};

/**
 * 渲染器会不会放媒体造型。无头环境没有渲染器，老渲染器没有这几个方法：都当不会，只记数据不建皮肤。
 * @param {?object} renderer 渲染器
 * @returns {boolean} 会不会
 */
const canPlayMedia_ = renderer => Boolean(renderer) &&
    typeof renderer.createMediaSkin === 'function' &&
    typeof renderer.updateMediaSkin === 'function';

/**
 * 媒体造型的分辨率（一个舞台单位几个像素）。媒体造型不会被放大成 2x，没写就是 1。
 * @param {!object} costume 造型
 * @returns {number} 分辨率
 */
const mediaResolutionOf_ = costume => (
    (typeof costume.bitmapResolution === 'number' && costume.bitmapResolution > 0) ? costume.bitmapResolution : 1
);

/**
 * 交给渲染器的那份内容。
 * @param {!object} costume 造型
 * @param {string} kind 'gif' / 'video'
 * @returns {{kind: string, data: Uint8Array, mime: string}} 内容
 */
const mediaSourceOf_ = (costume, kind) => ({
    kind,
    data: costume.asset.data,
    mime: mimeOfMedia(costume.dataFormat || costume.asset.dataFormat)
});

/** 一个透明像素：视频的海报帧取不到时的替身。 */
const BLANK_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

/**
 * 给视频造型的 asset 换一个 encodeDataURI：返回一张海报帧。
 *
 * 编辑器里各处的缩略图都拿 asset.encodeDataURI() 当图片地址用。对视频，原来那个方法给的是
 * 「data:image/png;base64, + 整段视频」——<img> 放不出来，几十 MB 的串还被 storage 按 assetId 永久缓存。
 * 要等海报帧到手才算装载完成：缩略图的地址是按 md5 缓存的，晚到的话缓存里留的就是放不出来的那个。
 * @param {!object} renderer 渲染器
 * @param {number} skinId 媒体皮肤
 * @param {?object} asset 这张造型的 asset
 * @returns {Promise} 换好了（取不到海报帧也算，那时给一个透明像素）
 */
const attachVideoPoster_ = function (renderer, skinId, asset) {
    if (!asset || asset.mediaPoster || typeof renderer.mediaSkinPoster !== 'function') return Promise.resolve();
    return Promise.resolve()
        .then(() => renderer.mediaSkinPoster(skinId, 320))
        .catch(error => {
            log.warn('Could not take a poster frame for a video costume: ', error);
            return BLANK_PNG;
        })
        .then(uri => {
            asset.mediaPoster = uri;
            asset.encodeDataURI = () => uri;
        });
};

/**
 * 等渲染器报出画面的像素尺寸，带超时。渲染器没有这个方法就当尺寸未知。
 * 视频顺带等一张海报帧，见 attachVideoPoster_。
 * @param {!object} renderer 渲染器
 * @param {number} skinId 媒体皮肤
 * @param {?object} asset 这张造型的 asset
 * @param {?string} kind 'gif' / 'video'
 * @returns {Promise<?{width: number, height: number}>} 尺寸；解不出来或超时则 reject
 */
const waitMediaReady_ = function (renderer, skinId, asset, kind) {
    if (typeof renderer.mediaSkinReady !== 'function') return Promise.resolve(null);
    if (kind === 'video') {
        return waitMediaReady_(renderer, skinId).then(size =>
            attachVideoPoster_(renderer, skinId, asset).then(() => size));
    }
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
            reject(new Error('Media costume took too long to decode.'));
        }, MEDIA_READY_TIMEOUT);
        Promise.resolve()
            .then(() => renderer.mediaSkinReady(skinId))
            .then(size => {
                clearTimeout(timer);
                resolve(size);
            }, error => {
                clearTimeout(timer);
                reject(error);
            });
    });
};

/**
 * 把画面尺寸记到造型上。和位图一样，size 与旋转中心都以像素计（除以分辨率才是舞台单位）。
 * 渲染器没给出尺寸时：GIF 从文件头读，视频记 [0, 0]。
 * @param {!object} costume 造型
 * @param {string} kind 'gif' / 'video'
 * @param {?{width: number, height: number}} measured 渲染器量出来的尺寸
 * @param {boolean} hadCenter 造型本来就有旋转中心；没有就取画面中心，和渲染器的缺省一致
 */
const applyMediaSize_ = function (costume, kind, measured, hadCenter) {
    let size = measured;
    if (!size || !(size.width > 0) || !(size.height > 0)) {
        size = (kind === 'gif' && costume.asset && gifSize(costume.asset.data)) || {width: 0, height: 0};
    }
    costume.size = [size.width, size.height];
    // 尺寸未知时不猜中心：留空，等有渲染器的那次装载再取画面中心
    if (!hadCenter && size.width > 0 && size.height > 0) {
        costume.rotationCenterX = size.width / 2;
        costume.rotationCenterY = size.height / 2;
    }
};

/**
 * 销毁一张没人穿过的媒体皮肤（解码失败、或者等的工夫造型已经换了内容）。
 * @param {!object} renderer 渲染器
 * @param {number} skinId 皮肤
 */
const discardMediaSkin_ = function (renderer, skinId) {
    if (typeof skinId !== 'number' || typeof renderer.destroySkin !== 'function') return;
    try {
        renderer.destroySkin(skinId);
    } catch (error) {
        log.warn('Failed to destroy media skin: ', error);
    }
};

/**
 * 装载一张媒体造型。字节、后缀、md5 都不动；有渲染器就建媒体皮肤并等它报出画面尺寸。
 *
 * 皮肤等尺寸出来了才挂到造型上：等的这段时间造型和别的没装完的造型一样穿空皮肤，解不出来时
 * 这张皮肤没人用过，可以直接销毁，再由调用方换成灰问号。
 * @param {!object} costume 造型
 * @param {!Runtime} runtime 运行时
 * @param {?Array<number>} rotationCenter 造型已有的旋转中心（像素）；没有就取画面中心
 * @param {string} kind 'gif' / 'video'
 * @returns {Promise<object>} 造型；解不出来或超时则 reject
 */
const loadMedia_ = function (costume, runtime, rotationCenter, kind) {
    const renderer = runtime.renderer;
    const asset = costume.asset;
    const resolution = mediaResolutionOf_(costume);
    const hadCenter = Boolean(rotationCenter);
    costume.bitmapResolution = resolution;
    const finish = () => {
        runtime.emit('LOAD_ASSETS_PROGRESS', costume);
        if (runtime.isPackaged && costume.asset === asset) {
            costume.asset = null;
        }
        return costume;
    };
    if (!canPlayMedia_(renderer)) {
        applyMediaSize_(costume, kind, null, hadCenter);
        return Promise.resolve(finish());
    }
    const skinIdBefore = costume.skinId;
    let skinId = null;
    return new Promise(resolve => {
        // 渲染器的旋转中心以舞台单位计
        const center = hadCenter ? [rotationCenter[0] / resolution, rotationCenter[1] / resolution] : void 0;
        skinId = renderer.createMediaSkin(mediaSourceOf_(costume, kind), resolution, center);
        resolve(waitMediaReady_(renderer, skinId, asset, kind));
    }).then(size => {
        if (costume.asset !== asset || costume.skinId !== skinIdBefore) {
            // 等的工夫造型被换了内容，或者别处已经给它建好了皮肤：这张多余
            discardMediaSkin_(renderer, skinId);
            if (costume.asset !== asset) return finish();
        } else {
            costume.skinId = skinId;
        }
        applyMediaSize_(costume, kind, size, hadCenter);
        return finish();
    }, error => {
        discardMediaSkin_(renderer, skinId);
        // 内容已经换掉的话，这次失败说的是旧内容，不算数
        if (costume.asset !== asset) return finish();
        throw error;
    });
};

/**
 * Handle all manner of costume errors with a Gray Question Mark (default costume)
 * and preserve as much of the original costume data as possible.
 * Returns a promise of a costume.
 *
 * @param {Object} costume - The costume object that failed to load.
 * @param {Object} runtime - The runtime environment.
 * @param {Object} runtime.storage - Storage related methods and properties.
 * @param {Function} runtime.emit - Function to emit events.
 * @returns {Promise<Object>} A promise that resolves to the loaded costume.
 */
const handleCostumeLoadError = function (costume, runtime) {
    // Keep track of the old asset information until we're done loading the default costume
    const oldAsset = costume.asset; // could be null
    const oldAssetId = costume.assetId;
    const oldRotationX = costume.rotationCenterX;
    const oldRotationY = costume.rotationCenterY;
    const oldBitmapResolution = costume.bitmapResolution;
    const oldDataFormat = costume.dataFormat;

    runtime.emit('LOAD_ASSET_FAILED', {assetType: 'costume', name: costume.name, assetId: costume.assetId});

    const AssetType = runtime.storage.AssetType;
    const isVector = costume.dataFormat === AssetType.ImageVector.runtimeFormat;

    // Use default asset if original fails to load
    costume.assetId = isVector ?
        runtime.storage.defaultAssetId.ImageVector :
        runtime.storage.defaultAssetId.ImageBitmap;
    costume.asset = runtime.storage.get(costume.assetId);
    costume.md5 = `${costume.assetId}.${costume.asset.dataFormat}`;
    // 视频造型只凭后缀认：换上灰问号以后后缀得跟着换，不然之后重建皮肤时会把这张图当视频交给渲染器，
    // 再失败一次就把 broken 里记着的原文件冲掉了。原来的后缀在 broken.dataFormat 里，存盘用的是它
    if (typeof oldDataFormat === 'string' && MEDIA_VIDEO_FORMATS.indexOf(oldDataFormat.toLowerCase()) >= 0) {
        costume.dataFormat = costume.asset.dataFormat;
    }

    const defaultCostumePromise = (isVector) ?
        loadVector_(costume, runtime) : loadBitmap_(costume, runtime);

    return defaultCostumePromise.then(loadedCostume => {
        loadedCostume.broken = {};
        loadedCostume.broken.assetId = oldAssetId;
        loadedCostume.broken.md5 = `${oldAssetId}.${oldDataFormat}`;

        // Should be null if we got here because the costume was missing
        loadedCostume.broken.asset = oldAsset;
        loadedCostume.broken.dataFormat = oldDataFormat;

        loadedCostume.broken.rotationCenterX = oldRotationX;
        loadedCostume.broken.rotationCenterY = oldRotationY;
        loadedCostume.broken.bitmapResolution = oldBitmapResolution;
        return loadedCostume;
    });
};

/**
 * Initialize a costume from an asset asynchronously.
 * Do not call this unless there is a renderer attached.
 * @param {!object} costume - the Scratch costume object.
 * @property {int} skinId - the ID of the costume's render skin, once installed.
 * @property {string=} id Optional uid for costume; a new one will be generated if
 *     not provided.
 * @property {number} rotationCenterX - the X component of the costume's origin.
 * @property {number} rotationCenterY - the Y component of the costume's origin.
 * @property {number} [bitmapResolution] - the resolution scale for a bitmap costume.
 * @property {!Asset} costume.asset - the asset of the costume loaded from storage.
 * @param {!Runtime} runtime - Scratch runtime, used to access the storage module.
 * @param {?int} optVersion - Version of Scratch that the costume comes from. If this is set
 *     to 2, scratch 3 will perform an upgrade step to handle quirks in SVGs from Scratch 2.0.
 * @returns {Promise} - a promise which will resolve after skinId is set, or null on error.
 */
const loadCostumeFromAsset = function (costume, runtime, optVersion) {
    costume.id = costume.id || uid();
    costume.assetId = costume.asset.assetId;
    // 造型的 md5 到这里才定型（位图重编码、sb2 修复、加载失败换默认资源都在前面），
    // 资源库要等它定型之后再按 md5 归并；只标脏，重建在下一个 tick 从活对象扫。
    // _transient 是资源库归一化用的临时造型，不属于任何角色，不必通知。
    const notifyLibrary = loaded => {
        if (runtime.library && !loaded.isRuntimeAsyncLoad && !loaded._transient) runtime.library.invalidate();
        return loaded;
    };
    const renderer = runtime.renderer;
    let rotationCenter;
    // Use provided rotation center and resolution if they are defined. Bitmap resolution
    // should only ever be 1 or 2.
    if (typeof costume.rotationCenterX === 'number' && !isNaN(costume.rotationCenterX) &&
            typeof costume.rotationCenterY === 'number' && !isNaN(costume.rotationCenterY)) {
        rotationCenter = [costume.rotationCenterX, costume.rotationCenterY];
    }
    // 媒体造型（会动的 GIF / 视频）在位图管线之前分出去：位图那条路只取首帧，还会把字节重编码成 PNG
    const mediaKind = mediaKindOfCostume_(costume);
    if (!renderer) {
        log.warn('No rendering module present; cannot load costume: ', costume.name);
        if (mediaKind) {
            // 没有渲染器也把能定的数据定下来：分辨率，以及 GIF 文件头里的画面尺寸
            costume.bitmapResolution = mediaResolutionOf_(costume);
            applyMediaSize_(costume, mediaKind, null, Boolean(rotationCenter));
        }
        return Promise.resolve(costume).then(notifyLibrary);
    }
    const AssetType = runtime.storage.AssetType;
    if (mediaKind) {
        return loadMedia_(costume, runtime, rotationCenter, mediaKind)
            .catch(error => {
                log.warn(`Error loading media costume: ${error}`);
                return handleCostumeLoadError(costume, runtime);
            })
            .then(notifyLibrary);
    }
    if (costume.asset.assetType.runtimeFormat === AssetType.ImageVector.runtimeFormat) {
        return loadVector_(costume, runtime, rotationCenter, optVersion)
            .catch(error => {
                log.warn(`Error loading vector image: ${error}`);
                return handleCostumeLoadError(costume, runtime);
            })
            .then(notifyLibrary);
    }
    return loadBitmap_(costume, runtime, rotationCenter, optVersion)
        .catch(error => {
            log.warn(`Error loading bitmap image: ${error}`);
            return handleCostumeLoadError(costume, runtime);
        })
        .then(notifyLibrary);
};

/**
 * 给一张已经在角色里的造型重建 / 更新皮肤，资源库的替换与传播、渲染器晚到时的补皮肤都走这里。
 *
 * 有皮肤就同 id 原地换内容（渲染器的 _reskin 会把所有 drawable 重指并释放旧对象，克隆体跟着换图）；
 * 没有皮肤就新建一张，再让正穿着这张造型的克隆体重新 setCostume。没有渲染器时只改数据。
 * 媒体造型（会动的 GIF / 视频）把字节原样交给渲染器，等它报出画面尺寸才 resolve；解不出来则 reject，
 * 造型上的字节不动。
 * @param {!object} costume - 造型，asset / dataFormat / bitmapResolution / rotationCenter 已经写好
 * @param {Sprite} sprite - 造型所属的 sprite，用来找克隆体
 * @param {!Runtime} runtime - 运行时
 * @param {?object} content - 现成的内容：{svg, rotationCenter} 或 {imageData, rotationCenter, bitmapResolution}；
 *     缺省从 costume.asset 解码
 * @returns {Promise<object>} 皮肤就绪后 resolve 造型
 */
const reloadCostumeSkin = function (costume, sprite, runtime, content) {
    const renderer = runtime.renderer;
    if (!renderer || !costume) return Promise.resolve(costume);
    const isNumber = value => typeof value === 'number' && !isNaN(value);
    const hasSkin = typeof costume.skinId === 'number' &&
        Boolean(renderer._allSkins && renderer._allSkins[costume.skinId]);
    const syncClones = () => {
        if (!sprite || !Array.isArray(sprite.clones)) return;
        for (const clone of sprite.clones) {
            if (clone.renderer && sprite.costumes[clone.currentCostume] === costume) {
                clone.setCostume(clone.currentCostume);
            }
        }
    };
    const providedSvg = content && typeof content.svg === 'string' ? content.svg : null;
    const providedImage = content && content.imageData ? content.imageData : null;
    let center;
    if (content && Array.isArray(content.rotationCenter)) {
        center = [content.rotationCenter[0], content.rotationCenter[1]];
    } else if (isNumber(costume.rotationCenterX) && isNumber(costume.rotationCenterY)) {
        center = [costume.rotationCenterX, costume.rotationCenterY];
    }

    // 媒体造型没有「现成内容」这回事，字节就是内容：原样交给渲染器。调用方给了 svg / 位图说明这张造型
    // 已经被存成静态图了，走下面的老路（渲染器会把媒体皮肤原地换成位图 / 矢量皮肤）
    const mediaKind = (providedSvg === null && providedImage === null) ? mediaKindOfCostume_(costume) : null;
    if (mediaKind) {
        const asset = costume.asset;
        const resolution = mediaResolutionOf_(costume);
        const hadCenter = Boolean(center);
        costume.bitmapResolution = resolution;
        if (!canPlayMedia_(renderer)) {
            // 老渲染器放不了：不建皮肤也不退回位图那条路（那条路会把字节重编码成 PNG）
            applyMediaSize_(costume, mediaKind, null, hadCenter);
            return Promise.resolve(costume);
        }
        const skinCenter = hadCenter ? [center[0] / resolution, center[1] / resolution] : void 0;
        if (hasSkin) {
            const editSeq = costume.editSeq;
            return new Promise(resolve => {
                renderer.updateMediaSkin(costume.skinId, mediaSourceOf_(costume, mediaKind), resolution, skinCenter);
                resolve(waitMediaReady_(renderer, costume.skinId, asset, mediaKind));
            }).then(size => {
                // 等的工夫又换了内容的话，尺寸由后面那次来记。位图保存是先换皮肤、等编码完才换字节，
                // 那段时间字节还是这一份，所以编辑序号也要比
                if (costume.asset === asset && costume.editSeq === editSeq) {
                    applyMediaSize_(costume, mediaKind, size, hadCenter);
                }
                return costume;
            });
        }
        // 没有皮肤：等尺寸出来了再挂上去，解不出来就销毁，造型照旧穿空皮肤（见 loadMedia_）
        // 造型上可能留着一个已经销毁的旧皮肤 id（删了又撤销）：拿它当「没人动过」的记号
        const staleSkinId = costume.skinId;
        let skinId = null;
        return new Promise(resolve => {
            skinId = renderer.createMediaSkin(mediaSourceOf_(costume, mediaKind), resolution, skinCenter);
            resolve(waitMediaReady_(renderer, skinId, asset, mediaKind));
        }).then(size => {
            if (costume.asset !== asset || costume.skinId !== staleSkinId) {
                // 等的工夫造型被换了内容，或者别处已经给它建好了皮肤：这张多余
                discardMediaSkin_(renderer, skinId);
                return costume;
            }
            costume.skinId = skinId;
            applyMediaSize_(costume, mediaKind, size, hadCenter);
            syncClones();
            return costume;
        }, error => {
            discardMediaSkin_(renderer, skinId);
            throw error;
        });
    }

    if (!hasSkin && !providedSvg && !providedImage) {
        // 没有皮肤也没有现成内容：走标准装载，位图的重编码、旋转中心补齐都在那里
        if (!costume.asset) return Promise.resolve(costume);
        return loadCostumeFromAsset(costume, runtime).then(loaded => {
            syncClones();
            return loaded;
        });
    }

    const AssetType = runtime.storage && runtime.storage.AssetType;
    const isVector = providedSvg !== null || (
        providedImage === null && (
            costume.dataFormat === 'svg' ||
            Boolean(costume.asset && AssetType && costume.asset.assetType &&
                costume.asset.assetType.runtimeFormat === AssetType.ImageVector.runtimeFormat)
        )
    );

    if (isVector) {
        return new Promise(resolve => {
            const svgString = providedSvg === null ? costume.asset.decodeText() : providedSvg;
            if (hasSkin) {
                renderer.updateSVGSkin(costume.skinId, svgString, center);
            } else {
                costume.skinId = renderer.createSVGSkin(svgString, center);
            }
            costume.size = renderer.getSkinSize(costume.skinId);
            if (center) {
                costume.rotationCenterX = center[0];
                costume.rotationCenterY = center[1];
            } else {
                const skinCenter = renderer.getSkinRotationCenter(costume.skinId);
                costume.rotationCenterX = skinCenter[0];
                costume.rotationCenterY = skinCenter[1];
                costume.bitmapResolution = 1;
            }
            if (!hasSkin) syncClones();
            resolve(costume);
        });
    }

    const applyBitmap = image => {
        const resolution = (content && isNumber(content.bitmapResolution)) ?
            content.bitmapResolution :
            (isNumber(costume.bitmapResolution) ? costume.bitmapResolution : 2);
        let skinCenter;
        if (center) skinCenter = [center[0] / resolution, center[1] / resolution];
        if (hasSkin) {
            renderer.updateBitmapSkin(costume.skinId, image, resolution, skinCenter);
        } else {
            costume.skinId = renderer.createBitmapSkin(image, resolution, skinCenter);
        }
        const renderSize = renderer.getSkinSize(costume.skinId);
        costume.size = [renderSize[0] * resolution, renderSize[1] * resolution];
        costume.bitmapResolution = resolution;
        if (center) {
            costume.rotationCenterX = center[0];
            costume.rotationCenterY = center[1];
        } else {
            const geometric = renderer.getSkinRotationCenter(costume.skinId);
            costume.rotationCenterX = geometric[0] * resolution;
            costume.rotationCenterY = geometric[1] * resolution;
        }
        if (!hasSkin) syncClones();
        return costume;
    };

    if (providedImage) return Promise.resolve(applyBitmap(providedImage));
    // 从字节解码：bitmapResolution 为 1 的位图会在这里被放大成 2x，字节也要跟着换
    let centerCopy;
    if (center) centerCopy = [center[0], center[1]];
    return fetchBitmapCanvas_(costume, runtime, centerCopy)
        .then(fetched => {
            if (fetched.rotationCenter) center = fetched.rotationCenter;
            if (!fetched.assetMatchesBase) {
                reencodeBitmapAsset_(costume, runtime, toDataURL(fetched.image));
            }
            return applyBitmap(fetched.image);
        });
};


/**
 * Load a costume's asset into memory asynchronously.
 * Do not call this unless there is a renderer attached.
 * @param {!string} md5ext - the MD5 and extension of the costume to be loaded.
 * @param {!object} costume - the Scratch costume object.
 * @property {int} skinId - the ID of the costume's render skin, once installed.
 * @property {number} rotationCenterX - the X component of the costume's origin.
 * @property {number} rotationCenterY - the Y component of the costume's origin.
 * @property {number} [bitmapResolution] - the resolution scale for a bitmap costume.
 * @param {!Runtime} runtime - Scratch runtime, used to access the storage module.
 * @param {?int} optVersion - Version of Scratch that the costume comes from. If this is set
 *     to 2, scratch 3 will perform an upgrade step to handle quirks in SVGs from Scratch 2.0.
 * @returns {Promise} - a promise which will resolve after skinId is set, or null on error.
 */
const loadCostume = function (md5ext, costume, runtime, optVersion) {
    const idParts = StringUtil.splitFirst(md5ext, '.');
    const md5 = idParts[0];
    const ext = idParts[1].toLowerCase();
    costume.dataFormat = ext;

    if (costume.asset) {
        // Costume comes with asset. It could be coming from image upload, drag and drop, or file
        return loadCostumeFromAsset(costume, runtime, optVersion);
    }

    // Need to load the costume from storage. The server should have a reference to this md5.
    if (!runtime.storage) {
        log.warn('No storage module present; cannot load costume asset: ', md5ext);
        return Promise.resolve(costume);
    }

    if (!runtime.storage.defaultAssetId) {
        log.warn(`No default assets found`);
        return Promise.resolve(costume);
    }

    const AssetType = runtime.storage.AssetType;
    // 视频造型（mp4 / webm）也按 ImageBitmap 取：storage 没有专门的类型，后缀另外给
    const assetType = (ext === 'svg') ? AssetType.ImageVector : AssetType.ImageBitmap;

    const loadCostumePromise = (asyncLoading, loadSeq) => {
        // 延迟装载期间造型可能已被资源库替换 / 传播过（loadSeq 变了）：那份旧字节作废，什么都不改
        const superseded = () => typeof loadSeq === 'number' && costume.loadSeq !== loadSeq;
        const costumePromise = runtime.storage.load(assetType, md5, ext);
        if (!costumePromise) {
            log.error(`Couldn't fetch costume asset: ${md5ext}`);
            return Promise.reject();
        }

        let textLayerPromise;
        if (costume.textLayerMD5) {
            textLayerPromise = runtime.storage.load(AssetType.ImageBitmap, costume.textLayerMD5, 'png');
        } else {
            textLayerPromise = Promise.resolve(null);
        }
        return Promise.all([costumePromise, textLayerPromise])
            .then(assetArray => {
                if (superseded()) return costume;
                if (assetArray[0]) {
                    costume.asset = assetArray[0];
                    costume.assetUnInit = false;
                } else {
                    return handleCostumeLoadError(costume, runtime);
                }
                if (assetArray[1]) {
                    costume.textLayerAsset = assetArray[1];
                }
                if (asyncLoading) {
                    return () => (superseded() ?
                        Promise.resolve(costume) :
                        loadCostumeFromAsset(costume, runtime, optVersion));
                }
                return loadCostumeFromAsset(costume, runtime, optVersion);
            })
            .catch(error => {
                // Handle case where storage.load rejects with errors
                // instead of resolving null
                log.warn('Error loading costume: ', error);
                if (superseded()) return costume;
                return handleCostumeLoadError(costume, runtime);
            });
    };

    if (runtime.isLoadProjectAssetsNonBlocking) {
        const loadSeq = costume.loadSeq = (costume.loadSeq || 0) + 1;
        costume.assetUnInit = true;
        costume.asset = runtime.storage.createAsset(
            assetType,
            assetType.runtimeFormat,
            new Uint8Array([]),
            uid(),
            false
        );
        runtime.addWaitingLoadCallback(asyncLoading => loadCostumePromise(asyncLoading, loadSeq));
        return Promise.resolve(costume);
    }
    return loadCostumePromise();
};

module.exports = {
    loadCostume,
    loadCostumeFromAsset,
    reloadCostumeSkin,
    fetchBitmapCanvas_
};
