const uid = require('../util/uid');
const log = require('../util/log');
class Gandi {
    /**
     * Constructor for the Gandi class.
     * @constructor
     * @param {Object} runtime - The runtime object.
     */
    constructor (runtime) {
        /**
         * The runtime object.
         * @member {Object}
         */
        this.runtime = runtime;

        /**
         * Array to store properties.
         * @member {Array}
         */
        this.properties = ['assets', 'wildExtensions', 'configs', 'dynamicMenuItems', 'spine'];
        // const AssetType = runtime.storage.AssetType;
        /**
         * default supported asset types
         */
        this._supportedAssetTypes = [];
        this.setup();
    }

    /**
     * 文件放在哪。
     *
     * 一个文件可以挂在某个角色（`owner` 是角色 id）和那个角色下的某个文件夹（`folder`，
     * 如 `武器` 或 `武器/近战`）里；都没有就是根目录，和 Gandi 2.0 一样。`owner` 指向的
     * 角色已经不存在时也当根目录：删角色的人不一定有改文件的权限，文件不能因此丢掉。
     * 根目录没有文件夹，所以根目录文件的 `folder` 一律当空。
     * @param {object} file Gandi 文件
     * @returns {{owner: string, folder: string}} 实际所在的位置
     */
    placeOf (file) {
        const owner = file.owner && this._targetOf(file.owner) ? String(file.owner) : '';
        return {owner, folder: owner && file.folder ? String(file.folder) : ''};
    }

    _targetOf (targetId) {
        const rt = this.runtime;
        return (rt.scenes && rt.scenes.getTargetInAnyScene ?
            rt.scenes.getTargetInAnyScene(targetId) :
            rt.getTargetById(targetId)) || null;
    }

    /**
     * 文件的路径：根目录的文件就是 `名字.扩展名`，其余是 `角色名/文件夹/名字.扩展名`。
     * @param {object} file Gandi 文件
     * @returns {string} 路径
     */
    pathOf (file) {
        const {owner, folder} = this.placeOf(file);
        const fileName = `${file.name}.${file.dataFormat}`;
        if (!owner) {
            return fileName;
        }
        const target = this._targetOf(owner);
        return `${target.isStage ? '舞台' : target.getName()}/${folder ? `${folder}/` : ''}${fileName}`;
    }

    /**
     * 按路径找文件。
     *
     * 不带 `/` 的名字只在根目录里找：旧版扩展按文件名读文件，读到的永远是根目录的那一个，
     * 文件挪进文件夹之后读不到是预期，不会再去别处碰运气。舞台的名字写 `舞台`。
     * @param {string} path 路径
     * @returns {?object} 文件
     */
    findAssetByPath (path) {
        const want = String(path);
        // 根目录的文件名里可以带 `/`（资源库的代码片段叫 `snippets/xxx.json`），所以先按整串
        // 当文件名找根目录，找不到再当路径找。
        const atRoot = this.assets.find(file =>
            !this.placeOf(file).owner && `${file.name}.${file.dataFormat}` === want);
        if (atRoot || want.indexOf('/') === -1) {
            return atRoot || null;
        }
        return this.assets.find(file => this.placeOf(file).owner && this.pathOf(file) === want) || null;
    }

    /**
     * 同一个位置里有没有同名同类型的文件。
     * @param {string} name 名字（不带扩展名）
     * @param {string} dataFormat 扩展名
     * @param {{owner?: string, folder?: string}} place 位置
     * @param {string} [exceptId] 不算这个 id 的文件（改名、移动时排除自己）
     * @returns {?object} 重名的那个文件
     */
    findAtPlace (name, dataFormat, place, exceptId) {
        const owner = place && place.owner && this._targetOf(place.owner) ? String(place.owner) : '';
        const folder = owner && place.folder ? String(place.folder) : '';
        return this.assets.find(file => {
            if (file.id === exceptId || file.name !== name || file.dataFormat !== dataFormat) {
                return false;
            }
            const at = this.placeOf(file);
            return at.owner === owner && at.folder === folder;
        }) || null;
    }

    /**
     * 角色没了，它名下的文件挪到根目录。重名的加数字，和合并时的改名办法一致。
     * @param {string} targetId 被删的角色 id
     * @returns {Array.<object>} 挪动了的文件
     */
    releaseOwner (targetId) {
        const moved = [];
        for (const file of this.assets) {
            if (file.owner !== targetId) {
                continue;
            }
            file.owner = '';
            file.folder = '';
            let name = file.name;
            let i = 1;
            while (this.findAtPlace(name, file.dataFormat, {}, file.id)) {
                i++;
                name = `${file.name}_${i}`;
            }
            file.name = name;
            moved.push(file);
        }
        return moved;
    }

    merge (data) {
        if (!data) {
            return null;
        }
        if (data.configs) {
            this.configs = Object.assign(this.configs || {}, data.configs);
        }
        if (data.wildExtensions) {
            this.wildExtensions = Object.assign(this.wildExtensions || {}, data.wildExtensions);
        }
        if (data.dynamicMenuItems) {
            this.dynamicMenuItems = Object.assign(this.dynamicMenuItems || {}, data.dynamicMenuItems);
        }
        if (data.spine) {
            this.spine = Object.assign(this.spine || {}, data.spine);
        }

        // Check if the asset is a duplicate
        // 重名只在同一个位置里算：别的角色、别的文件夹里的同名文件互不相干。
        const isDuplicateAsset = b =>
            this.assets.find(obj => obj.name === b.name && obj.dataFormat === b.dataFormat && obj.md5 === b.md5 &&
                (obj.owner || '') === (b.owner || '') && (obj.folder || '') === (b.folder || ''));

        const isDuplicateFilename = (name, obj) =>
            this.findAtPlace(name, obj.dataFormat, obj);

        const isDuplicateId = id =>
            this.assets.find(obj => obj.id === id);

        // TODO: should allow duplicate asset content but not the same assetId?
        const newAssets = data.assets.filter(obj => !isDuplicateAsset(obj));
        newAssets.forEach(obj => {
            let newName = `${obj.name}`;
            let i = 1;
            while (isDuplicateFilename(newName, obj)) {
                i++;
                newName = `${obj.name}_${i}`;
            }
            if (i > 1) {
                log.warn(`Duplicate asset found: ${obj.name}.${obj.dataFormat}. Renaming to ${newName}.${obj.dataFormat}`);
                obj.name = newName;
            }
            if (isDuplicateId(obj.id)) {
                log.warn(`Duplicate asset id found: ${obj.id}. Regenerating id`);
                obj.id = uid();
            }
        });
        this.assets = this.assets.concat(newAssets);

        return {assets: newAssets, wildExtensions: data.wildExtensions};
    }

    setup () {
        /**
         * Array to store assets.
         * @member {Array}
         */
        this.assets = [];

        /**
         * Object to store wild extensions.
         * @member {Object}
         */
        this.wildExtensions = {};

        /**
         * Object to store configurations.
         * @member {Object}
         */
        this.configs = {};

        /**
         * Object to store dynamic menu items.
         * @member {Object}
         */
        this.dynamicMenuItems = {};

        /**
         * Gandi 2 的 Spine 骨骼扩展存的数据（atlas / json 文件名表）。Gandi 3 不支持骨骼动画，
         * 这里只原样带着：读进来什么就存回去什么，作品拿回 Gandi 2 打开时不丢。
         * @member {Object}
         */
        this.spine = {};
    }

    get supportedAssetTypes () {
        return this._supportedAssetTypes;
    }

    set supportedAssetTypes (types) {
        // now support only works before loading assets
        // change supported asset types after loading assets will not change existed assets
        // maybe it needs to reload assets in the future
        this._supportedAssetTypes = types;
    }

    clear () {
        this.setup();
    }

    /**
     * Checks if all properties are empty.
     * @method
     * @returns {boolean} - True if all properties are empty, false otherwise.
     */
    isEmpty () {
        return this.properties.every(key => this.isEmptyObject(this[key]));
    }

    /**
     * Checks if a specific property is empty.
     * @method
     * @param {string} propertyName - The name of the property to check.
     * @returns {boolean} - True if the property is empty, false otherwise.
     */
    istPropertyEmpty (propertyName) {
        return this.isEmptyObject(this[propertyName]);
    }

    /**
     * Serializes Gandi assets.
     * @method
     * @param {Set} extensions - Set of extensions.
     * @returns {Array} - Serialized Gandi assets.
     */
    serializeGandiAssets (extensions) {
        return this.assets.reduce(
            (acc, gandiAsset) => {
                const item = Object.create(null);
                item.id = gandiAsset.id;
                item.assetId = gandiAsset.assetId;
                item.name = gandiAsset.name;
                item.md5ext = gandiAsset.md5;
                item.dataFormat = gandiAsset.dataFormat.toLowerCase();
                // 根目录的文件不写这两个字段，老编辑器打开新作品时全当根目录文件。
                const {owner, folder} = this.placeOf(gandiAsset);
                if (owner) {
                    item.owner = owner;
                    if (folder) {
                        item.folder = folder;
                    }
                }
                if (item.dataFormat === 'py') {
                    // py and json file need GandiPython extension to run
                    extensions.add('GandiPython');
                }
                return [...acc, item];
            }, []
        );
    }

    /**
     * Checks if an object is empty.
     * @method
     * @param {Object} object - The object to check.
     * @returns {boolean} - True if the object is empty, false otherwise.
     */
    isEmptyObject (object) {
        return typeof object === 'object' ?
            Object.keys(object).length === 0 :
            Boolean(object);
    }

    /**
     * Serializes Gandi data.
     * @method
     * @param {Object} object - The object to serialize.
     * @param {Set} extensions - Set of extensions.
     */
    serialize (extensions) {
        let gandiObj;
        const usedExt = {};
        Object.values(this.wildExtensions).forEach(ext => {
            if (extensions.has(ext.id)) {
                usedExt[ext.id] = ext;
            }
        });
        if (usedExt && Object.keys(usedExt).length > 0) {
            gandiObj = Object.assign(gandiObj || {}, {wildExtensions: usedExt});
        }
        if (this.spine && Object.keys(this.spine).length > 0) {
            gandiObj = Object.assign(gandiObj || {}, {spine: this.spine});
        }
        if (this.dynamicMenuItems && Object.keys(this.dynamicMenuItems).length > 0) {
            gandiObj = Object.assign(gandiObj || {}, {dynamicMenuItems: this.dynamicMenuItems});
        }
        if (this.configs && Object.keys(this.configs).length > 0) {
            gandiObj = Object.assign(gandiObj || {}, {configs: this.configs});
        }
        const assets = this.serializeGandiAssets(extensions);
        if (assets.length > 0) {
            gandiObj = Object.assign(gandiObj || {}, {assets});
        }
        return gandiObj;
    }

    /**
     * Sets the value of a configuration item.
     * @param {string} key - The key of the configuration item.
     * @param {*} value - The value to set.
     * @returns {void}
     */
    setConfig (key, value) {
        if (key && this.configs[key] !== value) {
            this.configs[key] = value;
            this.runtime.emitGandiConfigsUpdate(key, value);
            this.runtime.emitProjectChanged();
        }
    }

    /**
     * Gets the value of a specified configuration item.
     * @param {string} key - The key of the configuration item to retrieve the value.
     * @returns {*} The value of the specified configuration item, or undefined if it doesn't exist.
     */
    getConfig (key) {
        return this.configs[key];
    }

    /**
     * Adds a dynamic menu item.
     * @method
     * @param {string} menuName - The name of the dynamic menu.
     * @param {Object} menuItem - The dynamic menu item to add.
     */
    addDynamicMenuItem (menuName, menuItem) {
        if (!this.dynamicMenuItems[menuName]) {
            this.dynamicMenuItems[menuName] = [];
        }
        this.dynamicMenuItems[menuName].push(menuItem);
        this.runtime.emitGandiDynamicMenuItemsUpdate('add', menuName, menuItem);
        this.runtime.emitProjectChanged();
    }

    /**
     * Gets dynamic menu items by name.
     * @method
     * @param {string} menuName - The name of the dynamic menu.
     * @returns {Array} - Array of dynamic menu items.
     */
    getDynamicMenuItems (menuName) {
        return this.dynamicMenuItems[menuName] || [];
    }

    /**
     * Deletes dynamic menu items.
     * @method
     * @param {string} menuName - The name of the dynamic menu.
     * @param {string} id - The id of the dynamic menu item to delete.
     * @throws Will throw an error if the menu name is not provided.
     */
    deleteDynamicMenuItems (menuName, id) {
        if (menuName) {
            if (id) {
                const menus = this.dynamicMenuItems[menuName];
                if (menus) {
                    const idx = menus.findIndex(i => i.value === id);
                    menus.split(idx, 1);
                } else {
                    throw new Error(`Can not find dynamic menu: ${menuName}`);
                }
            } else {
                delete this.dynamicMenuItems[menuName];
            }
            this.runtime.emitGandiDynamicMenuItemsUpdate('delete', [menuName, id]);
        } else {
            throw new Error('The menu name must be provided.');
        }
        this.runtime.emitProjectChanged();
    }

    /**
     * Adds a wild extension.
     * @method
     * @param {Object} data - The data for the wild extension.
     */
    addWildExtension ({id, url}) {
        const eventType = this.wildExtensions[id] ? 'update' : 'add';
        this.wildExtensions[id] = {id, url};
        this.runtime.emitGandiWildExtensionsChanged([eventType, id, {id, url}]);
    }

    /**
        * Deletes a wild extension.
        * @method
        * @param {string} id - The id of the wild extension to delete.
        */
    deleteWildExtension (id) {
        if (this.wildExtensions[id]) {
            delete this.wildExtensions[id];
            this.runtime.emitGandiWildExtensionsChanged(['delete', id]);
        }
    }

    getExtensionAssets () {
                const AssetType = this.runtime.storage.AssetType;
        return this.assets.filter(item => {
            const type = item.asset?.assetType?.name || item.assetType?.name;
            return type === AssetType.Extension.name;
        });
    }

    isExtensionURLInGandiAssets (url) {
        const sb3Exts = this.getExtensionAssets();
        return sb3Exts.find(v => url.endsWith(v.md5));
    }

    addAsset (asset) {
        // check if the asset is already in the assets
        const isDuplicateAsset = b =>
            this.assets.find(obj => obj.name === b.name && obj.dataFormat === b.dataFormat && obj.md5 === b.md5 &&
                (obj.owner || '') === (b.owner || '') && (obj.folder || '') === (b.folder || ''));
        if (isDuplicateAsset(asset)) {
            log.warn(`addAsset - Duplicate asset found: ${asset.name}.${asset.dataFormat}. Skipping`);
            return false;
        }
        this.assets.push(asset);
        return true;
    }
}

module.exports = Gandi;
