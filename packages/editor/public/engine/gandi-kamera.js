globalThis.__GANDI_ENGINE_BUILD__ = '2026-12-15T08:53:01.140Z';
(() => {
  // packages/fx/core/src/l10n.js
  function createBlockText(runtime, tables = {}) {
    const localeNow = () => {
      try {
        const fm = runtime?.getOriginalFormatMessage?.();
        return String(fm?.setup?.().locale || "zh-cn").toLowerCase();
      } catch {
        return "zh-cn";
      }
    };
    const slotsOf = (text) => {
      const names = [];
      for (const match of String(text).matchAll(/\[([^\]]+)\]/g)) {
        names.push(match[1]);
      }
      return names.join(",");
    };
    const warned = /* @__PURE__ */ new Set();
    const checked = (text, translated) => {
      if (!text.includes("[") || slotsOf(text) === slotsOf(translated)) {
        return translated;
      }
      if (!warned.has(text)) {
        warned.add(text);
        console.warn(`[l10n] \u8BD1\u6587\u91CC\u53C2\u6570\u7684\u5148\u540E\u548C\u539F\u6587\u4E0D\u4E00\u6837\uFF0C\u5148\u7528\u539F\u6587\uFF1A\u300C${text}\u300D\u2192\u300C${translated}\u300D`);
      }
      return text;
    };
    return (text) => {
      const locale = localeNow();
      const exact = tables[locale];
      if (exact && typeof exact[text] === "string") {
        return checked(text, exact[text]);
      }
      if (locale.startsWith("zh")) {
        return text;
      }
      const language = tables[locale.split("-")[0]];
      if (language && typeof language[text] === "string") {
        return checked(text, language[text]);
      }
      const english = tables.en;
      return english && typeof english[text] === "string" ? checked(text, english[text]) : text;
    };
  }

  // packages/fx/kamera/src/blocks.js
  var num = (defaultValue = 0) => ({ type: "number", defaultValue });
  var str = (menu, defaultValue) => ({ type: "string", menu, ...defaultValue === void 0 ? {} : { defaultValue } });
  var options = (rows) => rows.map(([value, text]) => ({ value, text }));
  var FOLLOW = [["follow", "\u8DDF\u968F"], ["unfollow", "\u4E0D\u8DDF\u968F"]];
  var ALGORITHMS = [["hardFollow", "\u76F4\u63A5\u8DDF\u968F"], ["linear", "\u5E73\u6ED1\u8DDF\u968F"], ["soft", "\u67D4\u548C\u8DDF\u968F"]];
  var BOUNDARIES = [["top", "\u4E0A"], ["bottom", "\u4E0B"], ["left", "\u5DE6"], ["right", "\u53F3"]];
  var EDGE_MODES = [["view", "\u89C6\u91CE"], ["map", "\u5730\u56FE"], ["off", "\u5173\u95ED"]];
  var CURVES = [["linear", "\u5300\u901F"], ["easeIn", "\u6E10\u5FEB"], ["easeOut", "\u6E10\u6162"], ["easeInOut", "\u6E10\u5FEB\u6E10\u6162"]];
  var cameraBlocks = (ext) => {
    const T = ext.text;
    const cmd = (opcode, text, arguments_ = {}, extra = {}) => ({
      opcode,
      blockType: "command",
      text: T(text),
      arguments: arguments_,
      ...extra
    });
    const rep = (opcode, text, arguments_ = {}) => ({
      opcode,
      blockType: "reporter",
      text: T(text),
      arguments: arguments_,
      disableMonitor: true
    });
    const boo = (opcode, text, arguments_ = {}) => ({
      opcode,
      blockType: "Boolean",
      text: T(text),
      arguments: arguments_,
      disableMonitor: true
    });
    const items = options;
    return {
      blocks: [
        cmd("setCanvasFollowing", "\u8BBE\u7F6E\u5F53\u524D\u89D2\u8272\u753B\u5E03 [MODE]", { MODE: str("canvasMode", "follow") }),
        cmd("setPenFollowing", "\u8BA9\u753B\u7B14 [FOLLOW] \u8DDF\u968F\u76F8\u673A", { FOLLOW: str("follow", "follow") }),
        cmd("setFixedOneSprite", "\u8BA9\u89D2\u8272 [SPRITE] [FOLLOW] \u76F8\u673A", { SPRITE: str("sprites", "__myself__"), FOLLOW: str("follow", "unfollow") }),
        cmd("setFixedSprite", "\u8BA9\u6587\u4EF6\u5939 [FOLDER] [FOLLOW] \u76F8\u673A", { FOLDER: str("folders"), FOLLOW: str("follow", "unfollow") }),
        cmd("setBubbleFixMode", "\u8BBE\u7F6E\u5BF9\u8BDD\u6846\u4FEE\u6B63\u6A21\u5F0F [MODE]", { MODE: str("edgeMode", "view") }),
        cmd("setTouchingEdgeFixMode", "\u8BBE\u7F6E\u78B0\u5230\u8FB9\u7F18\u4FEE\u6B63\u6A21\u5F0F [MODE]", { MODE: str("edgeMode", "view") }),
        cmd("setOnEdgeBounceFixMode", "\u8BBE\u7F6E\u78B0\u5230\u8FB9\u7F18\u53CD\u5F39\u4FEE\u6B63\u6A21\u5F0F [MODE]", { MODE: str("edgeMode", "view") }),
        cmd("moveSteps", "\u76F8\u673A\u6CBF\u65B9\u5411\u79FB\u52A8 [VAL] \u6B65", { VAL: num(10) }),
        cmd("rotateCW", "\u76F8\u673A\u987A\u65F6\u9488\u65CB\u8F6C [VAL] \u5EA6", { VAL: num(15) }),
        cmd("rotateCCW", "\u76F8\u673A\u9006\u65F6\u9488\u65CB\u8F6C [VAL] \u5EA6", { VAL: num(15) }),
        cmd("setBoth", "\u5C06\u76F8\u673A\u4F4D\u7F6E\u8BBE\u4E3A x: [X] y: [Y]", { X: num(), Y: num() }),
        cmd("setDirection", "\u5C06\u76F8\u673A\u65B9\u5411\u8BBE\u4E3A [VAL]", { VAL: num(90) }),
        cmd("changeX", "\u5C06\u76F8\u673A x \u589E\u52A0 [VAL]", { VAL: num(10) }),
        cmd("setX", "\u5C06\u76F8\u673A x \u8BBE\u4E3A [VAL]", { VAL: num() }),
        cmd("changeY", "\u5C06\u76F8\u673A y \u589E\u52A0 [VAL]", { VAL: num(10) }),
        cmd("setY", "\u5C06\u76F8\u673A y \u8BBE\u4E3A [VAL]", { VAL: num() }),
        rep("getX", "\u76F8\u673A x"),
        rep("getY", "\u76F8\u673A y"),
        rep("getMouseXInMap", "\u5730\u56FE\u4E2D\u7684\u9F20\u6807 x"),
        rep("getMouseYInMap", "\u5730\u56FE\u4E2D\u7684\u9F20\u6807 y"),
        cmd("setBoundaries", "\u8BBE\u7F6E\u5730\u56FE\u8FB9\u754C\uFF1A\u4E0A [T] \u4E0B [B] \u5DE6 [L] \u53F3 [R]", {
          T: num(180),
          B: num(-180),
          L: num(-240),
          R: num(240)
        }),
        cmd("setBoundary", "\u8BBE\u7F6E\u5730\u56FE [TYPE] \u8FB9\u754C\u4E3A [COORD]", { TYPE: str("boundary", "top"), COORD: num() }),
        cmd("removeBoundary", "\u79FB\u9664\u5730\u56FE [TYPE] \u8FB9\u754C", { TYPE: str("boundary", "top") }),
        rep("getBoundary", "[OBJECT] \u7684 [TYPE] \u8FB9\u754C", { OBJECT: str("boundaryObject", "map"), TYPE: str("boundary", "top") }),
        cmd("setLimitedByBoundary", "\u8BA9\u89D2\u8272 [SPRITE] \u53D7\u5730\u56FE\u8FB9\u754C\u9650\u5236 [TYPE]", {
          SPRITE: str("sprites", "__myself__"),
          TYPE: str("switch", "on")
        }),
        boo("isTouchingBounds", "\u89D2\u8272 [SPRITE] \u78B0\u5230 [OBJECT] \u8FB9\u754C\uFF1F", {
          SPRITE: str("sprites", "__myself__"),
          OBJECT: str("boundaryObject", "map")
        }),
        boo("isOutOfBounds", "\u89D2\u8272 [SPRITE] \u8D85\u51FA [OBJECT]\uFF1F", {
          SPRITE: str("sprites", "__myself__"),
          OBJECT: str("boundaryObject", "map")
        }),
        boo("isCoordOutOfBounds", "\u5750\u6807 x: [X] y: [Y] \u8D85\u51FA [OBJECT]\uFF1F", {
          X: num(),
          Y: num(),
          OBJECT: str("boundaryObject", "map")
        }),
        rep("getDirection", "\u76F8\u673A\u65B9\u5411"),
        cmd("changeZoom", "\u5C06\u76F8\u673A\u7F29\u653E\u589E\u52A0 [VAL]", { VAL: num(10) }),
        cmd("setZoom", "\u5C06\u76F8\u673A\u7F29\u653E\u8BBE\u4E3A [VAL] %", { VAL: num(100) }),
        rep("getZoom", "\u76F8\u673A\u7F29\u653E"),
        cmd("setCol", "\u5C06\u80CC\u666F\u989C\u8272\u8BBE\u4E3A [VAL]", { VAL: { type: "color", defaultValue: "#ffffff" } }),
        rep("getCol", "\u80CC\u666F\u989C\u8272"),
        cmd("moveTo", "\u5728 [T] \u79D2\u5185\u4EE5 [CURVE] \u79FB\u52A8\u76F8\u673A\u5230 x: [X] y: [Y] \u7F29\u653E [Z]%", {
          T: num(1),
          CURVE: str("curves", "linear"),
          X: num(),
          Y: num(),
          Z: num(100)
        }),
        cmd("cameraAutoFollow", "\u76F8\u673A\u8DDF\u968F [SPRITE] \u504F\u79FB x: [X] y: [Y] \u6A21\u5F0F [ALG]", {
          SPRITE: str("sprites", "__myself__"),
          X: num(),
          Y: num(),
          ALG: str("algorithms", "hardFollow")
        }),
        cmd("stopTween", "\u505C\u6B62\u76F8\u673A\u79FB\u52A8"),
        cmd("spriteMotion", "\u5728 [T] \u79D2\u5185\u4EE5 [CURVE] \u79FB\u52A8\u89D2\u8272 [SPRITE] \u5230 x: [X] y: [Y] \u5E76\u7F29\u653E\u76F8\u673A [Z]%", {
          T: num(1),
          CURVE: str("curves", "linear"),
          SPRITE: str("sprites", "__myself__"),
          X: num(),
          Y: num(),
          Z: num(100)
        }),
        cmd("changeFolderXY", "\u5C06\u6587\u4EF6\u5939 [FOLDER] \u4E2D\u89D2\u8272\u7684 x \u589E\u52A0 [X] y \u589E\u52A0 [Y]", {
          FOLDER: str("folders"),
          X: num(),
          Y: num()
        }),
        cmd("setFolderVisibility", "\u5C06\u6587\u4EF6\u5939 [FOLDER] \u8BBE\u4E3A [VISIBILITY]", {
          FOLDER: str("folders"),
          VISIBILITY: str("visibility", "show")
        }),
        cmd("setFolderEffect", "\u5C06\u6587\u4EF6\u5939 [FOLDER] \u7684 [EFFECT] \u7279\u6548\u8BBE\u4E3A [VALUE]", {
          FOLDER: str("folders"),
          EFFECT: str("effects", "ghost"),
          VALUE: num()
        }),
        cmd("changeFolderEffect", "\u5C06\u6587\u4EF6\u5939 [FOLDER] \u7684 [EFFECT] \u7279\u6548\u589E\u52A0 [VALUE]", {
          FOLDER: str("folders"),
          EFFECT: str("effects", "ghost"),
          VALUE: num(10)
        }),
        cmd("clearFolderEffects", "\u6E05\u9664\u6587\u4EF6\u5939 [FOLDER] \u7684\u56FE\u5F62\u7279\u6548", { FOLDER: str("folders") })
      ],
      menus: {
        follow: { items: items(FOLLOW) },
        canvasMode: { items: items([["follow", "\u8DDF\u968F\u76F8\u673A"], ["unfollow", "\u4E0D\u8DDF\u968F\u76F8\u673A"]]) },
        edgeMode: { items: items(EDGE_MODES) },
        boundary: { items: items(BOUNDARIES) },
        boundaryObject: { items: items([["map", "\u5730\u56FE"], ["camera", "\u89C6\u91CE"]]) },
        switch: { items: items([["on", "\u662F"], ["off", "\u5426"]]) },
        curves: { items: items(CURVES) },
        algorithms: { items: items(ALGORITHMS) },
        sprites: { acceptReporters: true, items: "spriteMenu" },
        folders: { acceptReporters: true, items: "folderMenu" },
        visibility: { items: items([["show", "\u663E\u793A"], ["hide", "\u9690\u85CF"]]) },
        effects: { items: items(["color", "fisheye", "whirl", "pixelate", "mosaic", "brightness", "ghost"].map((value) => [value, value])) }
      }
    };
  };

  // packages/fx/kamera/src/icon.js
  var icon = "data:image/svg+xml," + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect x="5" y="12" width="54" height="40" rx="8" fill="#5937c9"/><circle cx="32" cy="32" r="13" fill="#fff"/><circle cx="32" cy="32" r="7" fill="#5937c9"/><path d="M19 12l4-7h18l4 7" fill="#8068ed"/><path d="M32 2v9M2 32h9m42 0h9M32 53v9" stroke="#f8d96b" stroke-width="3"/></svg>'
  );

  // packages/fx/kamera/src/id.js
  var ID = "GandiKamera";

  // packages/fx/kamera/src/extension.js
  var DEFAULTS = Object.freeze({ left: -240, right: 240, bottom: -180, top: 180 });
  var number = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
  var clamp = (value, min, max) => Math.min(max, Math.max(min, value));
  var targetName = (target) => target?.sprite?.name || target?.getName?.() || "";
  var isSprite = (target) => target && !target.isStage;
  var KameraExtension = class {
    constructor(runtime) {
      this.runtime = runtime;
      this.renderer = runtime.renderer;
      this.cameraX = 0;
      this.cameraY = 0;
      this.cameraZoom = 100;
      this.cameraDirection = 90;
      this.cameraBG = "#ffffff";
      this.mapBoundaries = { ...DEFAULTS };
      this.cameraBoundaries = { ...DEFAULTS };
      this.following = null;
      this.tween = null;
      this.limitedTargets = /* @__PURE__ */ new Set();
      this.fixedDrawables = /* @__PURE__ */ new Map();
      this.config = { bubbleFixMode: "view", touchingEdgeFixMode: "view", onEdgeBounceFixMode: "view" };
      this.text = createBlockText(runtime, { en: {} });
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
      runtime.on("AFTER_EXECUTE", this._tick);
      runtime.on("STAGE_SIZE_CHANGED", this._stageChanged);
      runtime.on("PROJECT_STOP_ALL", this._stop);
      runtime.on("RUNTIME_DISPOSED", this._dispose);
      this.updateProjection();
    }
    getInfo() {
      const { blocks, menus } = cameraBlocks(this);
      return {
        id: ID,
        name: this.text("G-Kamera"),
        color1: "#6544d6",
        color2: "#5537c4",
        color3: "#452cab",
        menuIconURI: icon,
        blockIconURI: icon,
        blocks,
        menus
      };
    }
    targetFor(value, util) {
      const name = String(value ?? "");
      if (name === "__myself__" || name === "_myself_") return util?.target ?? null;
      return this.runtime.targets.find((target) => isSprite(target) && (target.id === name || targetName(target) === name)) ?? null;
    }
    spriteMenu() {
      return [
        { text: "\u6211", value: "__myself__" },
        ...this.runtime.targets.filter(isSprite).map((target) => ({ text: targetName(target), value: target.id }))
      ];
    }
    folderMenu() {
      const folders = /* @__PURE__ */ new Set();
      for (const target of this.runtime.targets) {
        if (isSprite(target) && target.sprite?.folder) folders.add(target.sprite.folder);
      }
      return [...folders].sort().map((folder) => ({ text: folder, value: folder }));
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
      const scale = clamp(number(zoom), 10, 1e3) / 100;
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
          this.fixedDrawables.set(target.drawableID, { projection, previous });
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
      if (target) this.fixTarget(target, args.MODE === "unfollow");
    }
    setPenFollowing(args) {
      const skin = this.renderer?._allSkins?.[this.renderer?._penSkinId];
      if (!skin) return;
      for (let id = 0; id < (this.renderer?._allDrawables?.length ?? 0); id++) {
        if (this.renderer._allDrawables[id]?.skin === skin) {
          this.fixTarget({ drawableID: id }, args.FOLLOW === "unfollow");
        }
      }
    }
    setFixedOneSprite(args, util) {
      const target = this.targetFor(args.SPRITE, util);
      if (target) this.fixTarget(target, args.FOLLOW === "unfollow");
    }
    setFixedSprite(args) {
      for (const target of this.runtime.targets) {
        if (isSprite(target) && target.sprite?.folder === args.FOLDER) {
          this.fixTarget(target, args.FOLLOW === "unfollow");
        }
      }
    }
    setBubbleFixMode(args) {
      this.config.bubbleFixMode = String(args.MODE);
    }
    setTouchingEdgeFixMode(args) {
      this.config.touchingEdgeFixMode = String(args.MODE);
    }
    setOnEdgeBounceFixMode(args) {
      this.config.onEdgeBounceFixMode = String(args.MODE);
    }
    moveSteps(args) {
      const angle = (this.cameraDirection - 90) * Math.PI / 180;
      const distance = number(args.VAL);
      this.cameraX += Math.cos(angle) * distance;
      this.cameraY += Math.sin(angle) * distance;
      this.updateProjection();
    }
    rotateCW(args) {
      this.setDirection({ VAL: this.cameraDirection + number(args.VAL) });
    }
    rotateCCW(args) {
      this.setDirection({ VAL: this.cameraDirection - number(args.VAL) });
    }
    setBoth(args) {
      this.cameraX = number(args.X);
      this.cameraY = number(args.Y);
      this.updateProjection();
    }
    setDirection(args) {
      this.cameraDirection = number(args.VAL);
      this.updateProjection();
    }
    changeX(args) {
      this.setX({ VAL: this.cameraX + number(args.VAL) });
    }
    setX(args) {
      this.cameraX = number(args.VAL);
      this.updateProjection();
    }
    changeY(args) {
      this.setY({ VAL: this.cameraY + number(args.VAL) });
    }
    setY(args) {
      this.cameraY = number(args.VAL);
      this.updateProjection();
    }
    getX() {
      return this.cameraX;
    }
    getY() {
      return this.cameraY;
    }
    getDirection() {
      return this.cameraDirection;
    }
    mouseInMap(axis) {
      const mouse = this.runtime.ioDevices?.mouse;
      const sx = number(mouse?.getScratchX?.());
      const sy = number(mouse?.getScratchY?.());
      const scale = Math.max(0.1, this.cameraZoom / 100);
      const angle = (90 - this.cameraDirection) * Math.PI / 180;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      return axis === "x" ? this.cameraX + (c * sx - s * sy) / scale : this.cameraY + (s * sx + c * sy) / scale;
    }
    getMouseXInMap() {
      return this.mouseInMap("x");
    }
    getMouseYInMap() {
      return this.mouseInMap("y");
    }
    setBoundaries(args) {
      this.mapBoundaries = { top: number(args.T), bottom: number(args.B), left: number(args.L), right: number(args.R) };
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
    boundariesFor(object) {
      return object === "camera" ? this.cameraBoundaries : this.mapBoundaries;
    }
    getBoundary(args) {
      return this.boundariesFor(args.OBJECT)?.[args.TYPE] ?? 0;
    }
    setLimitedByBoundary(args, util) {
      const target = this.targetFor(args.SPRITE, util);
      if (!target) return;
      if (args.TYPE === "on") this.limitedTargets.add(target.id);
      else this.limitedTargets.delete(target.id);
    }
    targetBounds(target) {
      const bounds = this.renderer?.getBounds?.(target?.drawableID);
      return bounds ? { left: bounds.left, right: bounds.right, top: bounds.top, bottom: bounds.bottom } : { left: target.x, right: target.x, top: target.y, bottom: target.y };
    }
    isTouchingBounds(args, util) {
      const target = this.targetFor(args.SPRITE, util);
      if (!target) return false;
      const bounds = this.targetBounds(target);
      const boundary = this.boundariesFor(args.OBJECT);
      return bounds.left <= boundary.left || bounds.right >= boundary.right || bounds.bottom <= boundary.bottom || bounds.top >= boundary.top;
    }
    isOutOfBounds(args, util) {
      const target = this.targetFor(args.SPRITE, util);
      if (!target) return false;
      const bounds = this.targetBounds(target);
      const boundary = this.boundariesFor(args.OBJECT);
      return bounds.right < boundary.left || bounds.left > boundary.right || bounds.top < boundary.bottom || bounds.bottom > boundary.top;
    }
    isCoordOutOfBounds(args) {
      const boundary = this.boundariesFor(args.OBJECT);
      return number(args.X) < boundary.left || number(args.X) > boundary.right || number(args.Y) < boundary.bottom || number(args.Y) > boundary.top;
    }
    changeZoom(args) {
      this.setZoom({ VAL: this.cameraZoom + number(args.VAL) });
    }
    setZoom(args) {
      this.cameraZoom = clamp(number(args.VAL), 10, 1e3);
      this.updateProjection();
    }
    getZoom() {
      return this.cameraZoom;
    }
    setCol(args) {
      const color = String(args.VAL || "#ffffff");
      const match = /^#?([0-9a-f]{6})$/i.exec(color);
      if (!match) return;
      this.cameraBG = `#${match[1].toLowerCase()}`;
      const value = Number.parseInt(match[1], 16);
      this.renderer?.setBackgroundColor?.((value >> 16 & 255) / 255, (value >> 8 & 255) / 255, (value & 255) / 255);
      this.renderer.dirty = true;
    }
    getCol() {
      return this.cameraBG;
    }
    cameraAutoFollow(args, util) {
      const target = this.targetFor(args.SPRITE, util);
      this.following = target ? {
        target,
        offsetX: number(args.X),
        offsetY: number(args.Y),
        algorithm: String(args.ALG || "hardFollow")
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
      const from = { x: this.cameraX, y: this.cameraY, zoom: this.cameraZoom };
      const to = { x: number(args.X), y: number(args.Y), zoom: number(args.Z) };
      const duration = Math.max(0, number(args.T)) * 1e3;
      if (duration === 0) {
        Object.assign(this, { cameraX: to.x, cameraY: to.y, cameraZoom: to.zoom });
        this.updateProjection();
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        this.tween = { from, to, start: Date.now(), duration, curve: String(args.CURVE), resolve };
      });
    }
    spriteMotion(args, util) {
      const target = this.targetFor(args.SPRITE, util);
      if (!target) return Promise.resolve();
      this.stopTween();
      this.following = null;
      const from = { x: number(target.x), y: number(target.y), zoom: this.cameraZoom };
      const to = { x: number(args.X), y: number(args.Y), zoom: number(args.Z) };
      const duration = Math.max(0, number(args.T)) * 1e3;
      if (!duration) {
        target.setXY?.(to.x, to.y);
        this.setZoom({ VAL: to.zoom });
        return Promise.resolve();
      }
      return new Promise((resolve) => {
        this.tween = { from, to, target, start: Date.now(), duration, curve: String(args.CURVE), resolve };
      });
    }
    interpolate(value, curve) {
      if (curve === "easeIn") return value * value;
      if (curve === "easeOut") return 1 - (1 - value) * (1 - value);
      if (curve === "easeInOut") return value < 0.5 ? 2 * value * value : 1 - Math.pow(-2 * value + 2, 2) / 2;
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
      else {
        this.cameraX = x;
        this.cameraY = y;
      }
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
        const { target, offsetX, offsetY, algorithm } = this.following;
        if (!this.runtime.targets.includes(target)) this.following = null;
        else {
          const amount = algorithm === "hardFollow" ? 1 : algorithm === "soft" ? 0.12 : 0.35;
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
      return this.runtime.targets.filter((target) => isSprite(target) && target.sprite?.folder === folder);
    }
    changeFolderXY(args) {
      for (const target of this.targetsInFolder(args.FOLDER)) {
        target.setXY?.(number(target.x) + number(args.X), number(target.y) + number(args.Y));
      }
    }
    setFolderVisibility(args) {
      for (const target of this.targetsInFolder(args.FOLDER)) target.setVisible?.(args.VISIBILITY === "show");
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
      this.cameraBG = "#ffffff";
      if (this._baseBackground) this.renderer?.setBackgroundColor?.(...this._baseBackground.slice(0, 3));
      this.following = null;
      this.limitedTargets.clear();
      this.updateProjection();
    }
    dispose() {
      this.stopTween();
      this.runtime.off?.("AFTER_EXECUTE", this._tick);
      this.runtime.off?.("STAGE_SIZE_CHANGED", this._stageChanged);
      this.runtime.off?.("PROJECT_STOP_ALL", this._stop);
      this.runtime.off?.("RUNTIME_DISPOSED", this._dispose);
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
  };

  // packages/fx/kamera/src/index.js
  var NAME_KEY = `${ID}.name`;
  var DESCRIPTION_KEY = `${ID}.description`;
  globalThis.tempExt = {
    Extension: KameraExtension,
    info: {
      name: NAME_KEY,
      description: DESCRIPTION_KEY,
      extensionId: ID,
      iconURL: icon,
      insetIconURL: icon,
      featured: true,
      disabled: false,
      collaboratorList: [
        { collaborator: "Shawn", collaboratorURL: "https://www.ccw.site/student/59fff36eefd0bf7679686631" },
        { collaborator: "DT" }
      ]
    },
    l10n: {
      "zh-cn": {
        [NAME_KEY]: "Turbo-IDE \u76F8\u673A v0.2",
        [DESCRIPTION_KEY]: "\u672C\u5730\u517C\u5BB9\u5B9E\u73B0\uFF1A\u76F8\u673A\u79FB\u52A8\u3001\u8DDF\u968F\u3001\u7F29\u653E\u3001\u8FB9\u754C\u548C\u6587\u4EF6\u5939\u5DE5\u5177\u3002"
      },
      en: {
        [NAME_KEY]: "Turbo-IDE Kamera v0.2",
        [DESCRIPTION_KEY]: "Local compatible camera controls for scrolling and open-world games."
      },
      vi: {
        [NAME_KEY]: "Turbo-IDE Kamera v0.2",
        [DESCRIPTION_KEY]: "\u0110i\u1EC1u khi\u1EC3n camera c\u1EE5c b\u1ED9: di chuy\u1EC3n, b\xE1m m\u1EE5c ti\xEAu, thu ph\xF3ng, gi\u1EDBi h\u1EA1n khung h\xECnh v\xE0 c\xF4ng c\u1EE5 th\u01B0 m\u1EE5c."
      }
    }
  };
})();
//# sourceMappingURL=gandi-kamera.js.map
