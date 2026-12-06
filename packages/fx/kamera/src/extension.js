import {createBlockText} from '@gandi-engine/fx-core/src/l10n.js';
import {cameraBlocks} from './blocks.js';
import {icon} from './icon.js';
import {ID} from './id.js';

const DEFAULTS = Object.freeze({left: -240, right: 240, bottom: -180, top: 180});
const number = value => Number.isFinite(Number(value)) ? Number(value) : 0;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const targetName = target => target?.sprite?.name || target?.getName?.() || '';
const isSprite = target => target && !target.isStage;

export class KameraExtension {
    constructor(runtime) {
        this.runtime = runtime;
        this.renderer = runtime.renderer;
        this.cameraX = 0;
        this.cameraY = 0;
        this.cameraZoom = 100;
        this.cameraDirection = 90;
        this.cameraBG = '#ffffff';
        this.mapBoundaries = {...DEFAULTS};
        this.cameraBoundaries = {...DEFAULTS};
        this.following = null;
        this.tween = null;
        this.limitedTargets = new Set();
        this.fixedDrawables = new Map();
        this.config = {bubbleFixMode: 'view', touchingEdgeFixMode: 'view', onEdgeBounceFixMode: 'view'};
        this.text = createBlockText(runtime, {en: {}});
        this._baseProjection = this.renderer?._projection?.slice?.() ?? null;
        this._baseBackground = this.renderer?._backgroundColor4f?.slice?.() ?? null;
        this._tick = () => this.update();
        this._stageChanged = () => {
            this.captureBaseProjection();
            this.updateFixedProjection();
            this.updateProjection();
        };
        this._stop = () => this.reset();
        this._dispose = () => this.dispose();
        runtime.on('AFTER_EXECUTE', this._tick);
        runtime.on('STAGE_SIZE_CHANGED', this._stageChanged);
        runtime.on('PROJECT_STOP_ALL', this._stop);
        runtime.on('RUNTIME_DISPOSED', this._dispose);
        this.updateProjection();
    }

    getInfo() {
        const {blocks, menus} = cameraBlocks(this);
        return {
            id: ID,
            name: this.text('G-Kamera'),
            color1: '#6544d6',
            color2: '#5537c4',
            color3: '#452cab',
            menuIconURI: icon,
            blockIconURI: icon,
            blocks,
            menus
        };
    }

    targetFor(value, util) {
        const name = String(value ?? '');
        if (name === '__myself__' || name === '_myself_') return util?.target ?? null;
        return this.runtime.targets.find(target => isSprite(target) &&
            (target.id === name || targetName(target) === name)) ?? null;
    }

    spriteMenu() {
        return [
            {text: '我', value: '__myself__'},
            ...this.runtime.targets.filter(isSprite).map(target => ({text: targetName(target), value: target.id}))
        ];
    }

    folderMenu() {
        const folders = new Set();
        for (const target of this.runtime.targets) {
            if (isSprite(target) && target.sprite?.folder) folders.add(target.sprite.folder);
        }
        return [...folders].sort().map(folder => ({text: folder, value: folder}));
    }

    projectionForWorld(x, y, zoom, direction) {
        const renderer = this.renderer;
        const left = Number.isFinite(renderer?._xLeft) ? renderer._xLeft : DEFAULTS.left;
        const right = Number.isFinite(renderer?._xRight) ? renderer._xRight : DEFAULTS.right;
        const bottom = Number.isFinite(renderer?._yBottom) ? renderer._yBottom : DEFAULTS.bottom;
        const top = Number.isFinite(renderer?._yTop) ? renderer._yTop : DEFAULTS.top;
        const width = Math.max(1, right - left);
        const height = Math.max(1, top - bottom);
        const radians = (direction - 90) * Math.PI / 180;
        const c = Math.cos(radians);
        const s = Math.sin(radians);
        const scale = clamp(number(zoom), 10, 1000) / 100;
        const matrix = new Float32Array(16);
        matrix[0] = 2 * scale / width * c;
        matrix[1] = -2 * scale / height * s;
        matrix[4] = 2 * scale / width * s;
        matrix[5] = 2 * scale / height * c;
        matrix[10] = -1;
        matrix[12] = -2 * scale / width * (c * x + s * y);
        matrix[13] = 2 * scale / height * (s * x - c * y);
        matrix[15] = 1;
        return matrix;
    }

    captureBaseProjection() {
        if (this.renderer?._projection && this.renderer._projection !== this._projection) {
            this._baseProjection = this.renderer._projection.slice();
        }
    }

    updateProjection() {
        if (!this.renderer) return;
        const projection = this.projectionForWorld(this.cameraX, this.cameraY, this.cameraZoom, this.cameraDirection);
        this._projection = projection;
        this.renderer._projection = projection;
        this.renderer.dirty = true;
        this.runtime.requestRedraw?.();
    }

    updateFixedProjection() {
        for (const [id, entry] of this.fixedDrawables) {
            const drawable = this.renderer?._allDrawables?.[id];
            if (drawable && drawable.customizedProjection === entry.projection && this._baseProjection) {
                drawable.customizedProjection = this._baseProjection.slice();
                entry.projection = drawable.customizedProjection;
            }
        }
    }

    fixTarget(target, fixed) {
        const drawable = this.renderer?._allDrawables?.[target?.drawableID];
        if (!drawable) return;
        if (fixed) {
            if (!this.fixedDrawables.has(target.drawableID)) {
                const projection = this._baseProjection?.slice?.() ?? null;
                if (!projection) return;
                const previous = drawable.customizedProjection ?? null;
                drawable.customizedProjection = projection;
                this.fixedDrawables.set(target.drawableID, {projection, previous});
            }
        } else {
            const entry = this.fixedDrawables.get(target.drawableID);
            if (entry && drawable.customizedProjection === entry.projection) {
                drawable.customizedProjection = entry.previous;
            }
            this.fixedDrawables.delete(target.drawableID);
        }
        this.renderer.dirty = true;
    }

    setCanvasFollowing(args, util) {
        const target = util?.target;
        if (target) this.fixTarget(target, args.MODE === 'unfollow');
    }

    setPenFollowing(args) {
        const skin = this.renderer?._allSkins?.[this.renderer?._penSkinId];
        if (!skin) return;
        for (let id = 0; id < (this.renderer?._allDrawables?.length ?? 0); id++) {
            if (this.renderer._allDrawables[id]?.skin === skin) {
                this.fixTarget({drawableID: id}, args.FOLLOW === 'unfollow');
            }
        }
    }

    setFixedOneSprite(args, util) {
        const target = this.targetFor(args.SPRITE, util);
        if (target) this.fixTarget(target, args.FOLLOW === 'unfollow');
    }

    setFixedSprite(args) {
        for (const target of this.runtime.targets) {
            if (isSprite(target) && target.sprite?.folder === args.FOLDER) {
                this.fixTarget(target, args.FOLLOW === 'unfollow');
            }
        }
    }

    setBubbleFixMode(args) { this.config.bubbleFixMode = String(args.MODE); }
    setTouchingEdgeFixMode(args) { this.config.touchingEdgeFixMode = String(args.MODE); }
    setOnEdgeBounceFixMode(args) { this.config.onEdgeBounceFixMode = String(args.MODE); }
    moveSteps(args) {
        const angle = (this.cameraDirection - 90) * Math.PI / 180;
        const distance = number(args.VAL);
        this.cameraX += Math.cos(angle) * distance;
        this.cameraY += Math.sin(angle) * distance;
        this.updateProjection();
    }
    rotateCW(args) { this.setDirection({VAL: this.cameraDirection + number(args.VAL)}); }
    rotateCCW(args) { this.setDirection({VAL: this.cameraDirection - number(args.VAL)}); }
    setBoth(args) { this.cameraX = number(args.X); this.cameraY = number(args.Y); this.updateProjection(); }
    setDirection(args) { this.cameraDirection = number(args.VAL); this.updateProjection(); }
    changeX(args) { this.setX({VAL: this.cameraX + number(args.VAL)}); }
    setX(args) { this.cameraX = number(args.VAL); this.updateProjection(); }
    changeY(args) { this.setY({VAL: this.cameraY + number(args.VAL)}); }
    setY(args) { this.cameraY = number(args.VAL); this.updateProjection(); }
    getX() { return this.cameraX; }
    getY() { return this.cameraY; }
    getDirection() { return this.cameraDirection; }

    mouseInMap(axis) {
        const mouse = this.runtime.ioDevices?.mouse;
        const sx = number(mouse?.getScratchX?.());
        const sy = number(mouse?.getScratchY?.());
        const scale = Math.max(0.1, this.cameraZoom / 100);
        const angle = (90 - this.cameraDirection) * Math.PI / 180;
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        return axis === 'x'
            ? this.cameraX + (c * sx - s * sy) / scale
            : this.cameraY + (s * sx + c * sy) / scale;
    }
    getMouseXInMap() { return this.mouseInMap('x'); }
    getMouseYInMap() { return this.mouseInMap('y'); }

    setBoundaries(args) {
        this.mapBoundaries = {top: number(args.T), bottom: number(args.B), left: number(args.L), right: number(args.R)};
        this.updateProjection();
    }
    setBoundary(args) {
        const key = String(args.TYPE);
        if (Object.hasOwn(this.mapBoundaries, key)) {
            this.mapBoundaries[key] = number(args.COORD);
            this.updateProjection();
        }
    }
    removeBoundary(args) {
        const key = String(args.TYPE);
        if (Object.hasOwn(this.mapBoundaries, key)) this.mapBoundaries[key] = DEFAULTS[key];
    }
    boundariesFor(object) { return object === 'camera' ? this.cameraBoundaries : this.mapBoundaries; }
    getBoundary(args) { return this.boundariesFor(args.OBJECT)?.[args.TYPE] ?? 0; }
    setLimitedByBoundary(args, util) {
        const target = this.targetFor(args.SPRITE, util);
        if (!target) return;
        if (args.TYPE === 'on') this.limitedTargets.add(target.id);
        else this.limitedTargets.delete(target.id);
    }
    targetBounds(target) {
        const bounds = this.renderer?.getBounds?.(target?.drawableID);
        return bounds ? {left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom} :
            {left: target.x, right: target.x, top: target.y, bottom: target.y};
    }
    isTouchingBounds(args, util) {
        const target = this.targetFor(args.SPRITE, util);
        if (!target) return false;
        const bounds = this.targetBounds(target);
        const boundary = this.boundariesFor(args.OBJECT);
        return bounds.left <= boundary.left || bounds.right >= boundary.right ||
            bounds.bottom <= boundary.bottom || bounds.top >= boundary.top;
    }
    isOutOfBounds(args, util) {
        const target = this.targetFor(args.SPRITE, util);
        if (!target) return false;
        const bounds = this.targetBounds(target);
        const boundary = this.boundariesFor(args.OBJECT);
        return bounds.right < boundary.left || bounds.left > boundary.right ||
            bounds.top < boundary.bottom || bounds.bottom > boundary.top;
    }
    isCoordOutOfBounds(args) {
        const boundary = this.boundariesFor(args.OBJECT);
        return number(args.X) < boundary.left || number(args.X) > boundary.right ||
            number(args.Y) < boundary.bottom || number(args.Y) > boundary.top;
    }

    changeZoom(args) { this.setZoom({VAL: this.cameraZoom + number(args.VAL)}); }
    setZoom(args) { this.cameraZoom = clamp(number(args.VAL), 10, 1000); this.updateProjection(); }
    getZoom() { return this.cameraZoom; }
    setCol(args) {
        const color = String(args.VAL || '#ffffff');
        const match = /^#?([0-9a-f]{6})$/i.exec(color);
        if (!match) return;
        this.cameraBG = `#${match[1].toLowerCase()}`;
        const value = Number.parseInt(match[1], 16);
        this.renderer?.setBackgroundColor?.((value >> 16 & 255) / 255, (value >> 8 & 255) / 255, (value & 255) / 255);
        this.renderer.dirty = true;
    }
    getCol() { return this.cameraBG; }

    cameraAutoFollow(args, util) {
        const target = this.targetFor(args.SPRITE, util);
        this.following = target ? {
            target, offsetX: number(args.X), offsetY: number(args.Y),
            algorithm: String(args.ALG || 'hardFollow')
        } : null;
    }

    stopTween() {
        if (this.tween) {
            this.tween.resolve();
            this.tween = null;
        }
    }

    moveTo(args) {
        this.stopTween();
        this.following = null;
        const from = {x: this.cameraX, y: this.cameraY, zoom: this.cameraZoom};
        const to = {x: number(args.X), y: number(args.Y), zoom: number(args.Z)};
        const duration = Math.max(0, number(args.T)) * 1000;
        if (duration === 0) {
            Object.assign(this, {cameraX: to.x, cameraY: to.y, cameraZoom: to.zoom});
            this.updateProjection();
            return Promise.resolve();
        }
        return new Promise(resolve => {
            this.tween = {from, to, start: Date.now(), duration, curve: String(args.CURVE), resolve};
        });
    }

    spriteMotion(args, util) {
        const target = this.targetFor(args.SPRITE, util);
        if (!target) return Promise.resolve();
        this.stopTween();
        this.following = null;
        const from = {x: number(target.x), y: number(target.y), zoom: this.cameraZoom};
        const to = {x: number(args.X), y: number(args.Y), zoom: number(args.Z)};
        const duration = Math.max(0, number(args.T)) * 1000;
        if (!duration) {
            target.setXY?.(to.x, to.y);
            this.setZoom({VAL: to.zoom});
            return Promise.resolve();
        }
        return new Promise(resolve => {
            this.tween = {from, to, target, start: Date.now(), duration, curve: String(args.CURVE), resolve};
        });
    }

    interpolate(value, curve) {
        if (curve === 'easeIn') return value * value;
        if (curve === 'easeOut') return 1 - (1 - value) * (1 - value);
        if (curve === 'easeInOut') return value < 0.5 ? 2 * value * value : 1 - Math.pow(-2 * value + 2, 2) / 2;
        return value;
    }

    updateTween() {
        const tween = this.tween;
        if (!tween) return;
        const amount = clamp((Date.now() - tween.start) / tween.duration, 0, 1);
        const at = this.interpolate(amount, tween.curve);
        const x = tween.from.x + (tween.to.x - tween.from.x) * at;
        const y = tween.from.y + (tween.to.y - tween.from.y) * at;
        const zoom = tween.from.zoom + (tween.to.zoom - tween.from.zoom) * at;
        if (tween.target) tween.target.setXY?.(x, y);
        else { this.cameraX = x; this.cameraY = y; }
        this.cameraZoom = zoom;
        this.updateProjection();
        if (amount === 1) {
            this.tween = null;
            tween.resolve();
        }
    }

    update() {
        this.updateTween();
        if (this.following) {
            const {target, offsetX, offsetY, algorithm} = this.following;
            if (!this.runtime.targets.includes(target)) this.following = null;
            else {
                const amount = algorithm === 'hardFollow' ? 1 : algorithm === 'soft' ? 0.12 : 0.35;
                this.cameraX += (number(target.x) + offsetX - this.cameraX) * amount;
                this.cameraY += (number(target.y) + offsetY - this.cameraY) * amount;
                this.updateProjection();
            }
        }
        for (const target of this.runtime.targets) {
            if (!this.limitedTargets.has(target.id)) continue;
            target.setXY?.(
                clamp(number(target.x), this.mapBoundaries.left, this.mapBoundaries.right),
                clamp(number(target.y), this.mapBoundaries.bottom, this.mapBoundaries.top)
            );
        }
    }

    targetsInFolder(folder) {
        return this.runtime.targets.filter(target => isSprite(target) && target.sprite?.folder === folder);
    }
    changeFolderXY(args) {
        for (const target of this.targetsInFolder(args.FOLDER)) {
            target.setXY?.(number(target.x) + number(args.X), number(target.y) + number(args.Y));
        }
    }
    setFolderVisibility(args) {
        for (const target of this.targetsInFolder(args.FOLDER)) target.setVisible?.(args.VISIBILITY === 'show');
    }
    setFolderEffect(args) {
        for (const target of this.targetsInFolder(args.FOLDER)) target.setEffect?.(args.EFFECT, number(args.VALUE));
    }
    changeFolderEffect(args) {
        for (const target of this.targetsInFolder(args.FOLDER)) {
            target.setEffect?.(args.EFFECT, number(target.effects?.[args.EFFECT]) + number(args.VALUE));
        }
    }
    clearFolderEffects(args) {
        for (const target of this.targetsInFolder(args.FOLDER)) target.clearEffects?.();
    }

    reset() {
        this.stopTween();
        this.cameraX = 0;
        this.cameraY = 0;
        this.cameraZoom = 100;
        this.cameraDirection = 90;
        this.cameraBG = '#ffffff';
        if (this._baseBackground) this.renderer?.setBackgroundColor?.(...this._baseBackground.slice(0, 3));
        this.following = null;
        this.limitedTargets.clear();
        this.updateProjection();
    }

    dispose() {
        this.stopTween();
        this.runtime.off?.('AFTER_EXECUTE', this._tick);
        this.runtime.off?.('STAGE_SIZE_CHANGED', this._stageChanged);
        this.runtime.off?.('PROJECT_STOP_ALL', this._stop);
        this.runtime.off?.('RUNTIME_DISPOSED', this._dispose);
        for (const [id, entry] of this.fixedDrawables) {
            const drawable = this.renderer?._allDrawables?.[id];
            if (drawable?.customizedProjection === entry.projection) drawable.customizedProjection = entry.previous;
        }
        this.fixedDrawables.clear();
        if (this._baseBackground && this.renderer?._backgroundColor4f) {
            this.renderer.setBackgroundColor?.(...this._baseBackground.slice(0, 3));
        }
        if (this.renderer?._projection === this._projection && this._baseProjection) {
            this.renderer._projection = this._baseProjection;
            this.renderer.dirty = true;
        }
    }
}
export const CAMERA_DEFAULTS = DEFAULTS;
