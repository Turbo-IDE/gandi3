/**
 * @fileoverview
 * One account of the GPU memory the costume textures take, with a ceiling.
 *
 * Every whole-picture texture (SVGSkin's per-scale renderings) and every tile is entered here with
 * its size and the frame it was last drawn in. When a new one would push the total past the limit,
 * the least recently drawn go first -- anything drawn in the current frame is never touched, so what
 * is on screen stays exactly as it is, and whatever was let go of is simply rasterised again the next
 * time it is wanted.
 *
 * Before this, whole-picture textures were kept for as long as their costume existed: a project that
 * had walked through a few levels at full screen held hundreds of megabytes of pictures nobody was
 * looking at, and when the browser could not find room for the next one the whole GPU process went
 * down ("Error allocating Texture2D", then "context lost via Skia OOM") and the stage froze.
 *
 * The same object paces rasterisation: a frame gets a few milliseconds of it (see mayRasterise), so
 * a camera moving onto several big pictures at once spreads the work -- and the memory it briefly
 * needs -- over a few frames instead of asking for all of it inside one.
 */

/**
 * @typedef {object} TextureBudget.Entry
 * @property {number} bytes - What the texture takes, estimated as width x height x 4.
 * @property {number} used - The renderer frame it was last drawn in.
 * @property {function} release - Deletes the texture and forgets it wherever its owner keeps it.
 * @property {string} kind - 'mip', 'tile' or 'slice' (a composite costume's pass), for the statistics.
 */

class TextureBudget {
    constructor () {
        /** @type {Set<TextureBudget.Entry>} */
        this._entries = new Set();

        /** Sum of the entries' bytes. */
        this.bytes = 0;

        /** Bytes by kind, for getMemoryStats. */
        this.byKind = {mip: 0, tile: 0, slice: 0};

        /**
         * Above this, the least recently drawn entries are let go of before anything new is made.
         * Set from the size of the drawing buffer; see setViewport.
         */
        this.limit = TextureBudget.MIN_LIMIT;

        /**
         * Never above this, even for things drawn this frame: past it a costume is drawn from the
         * closest picture it already has rather than a new one being made.
         */
        this.hardLimit = TextureBudget.MIN_LIMIT * 2;

        /**
         * Multiplies both limits; lowered after the context has been lost once. Carried over to
         * the next budget of the page, since the editor makes a new renderer after a loss.
         */
        this.pressure = TextureBudget.sessionPressure;

        /** The renderer's frame counter, as of the frame being drawn. */
        this.frame = 0;

        /** When rasterising has to stop for this frame; see mayRasterise. */
        this.deadline = 0;

        /** How many rasterisations this frame has done. */
        this.rasterisedThisFrame = 0;

        /** Something was drawn from a stand-in this frame, so the next frame has to be drawn too. */
        this.pending = false;

        /** Counters for the statistics. */
        this.evicted = 0;
        this.refused = 0;
    }

    /**
     * Size the limits to the drawing buffer. A bigger stage shows bigger pictures, and what is on
     * screen at once grows with its area.
     * @param {number} width - Drawing buffer width in pixels.
     * @param {number} height - Drawing buffer height in pixels.
     */
    setViewport (width, height) {
        const screen = Math.max(1, width * height) * 4;
        const limit = Math.min(TextureBudget.MAX_LIMIT,
            Math.max(TextureBudget.MIN_LIMIT, screen * TextureBudget.SCREENS)) * this.pressure;
        this.limit = limit;
        this.hardLimit = Math.min(TextureBudget.MAX_HARD_LIMIT * this.pressure, limit * 2);
    }

    /**
     * Start a frame: the clock for rasterisation starts, and entries drawn from now on count as
     * this frame's.
     * @param {number} frame - The renderer's new frame number.
     */
    beginFrame (frame) {
        this.frame = frame;
        this.rasterisedThisFrame = 0;
        this.deadline = (typeof performance === 'undefined' ? 0 : performance.now()) + TextureBudget.RASTER_BUDGET_MS;
    }

    /**
     * Whether there is time left in this frame to rasterise something. The first one of a frame
     * always may, so a stage that keeps changing still converges.
     * @returns {boolean} true if a rasterisation may happen now.
     */
    mayRasterise () {
        if (this.rasterisedThisFrame === 0) return true;
        return typeof performance === 'undefined' || performance.now() < this.deadline;
    }

    /**
     * Whether the frame's rasterising time is not used up yet, first rasterisation or not. For work
     * that is only worth doing with time to spare (making textures ahead of time).
     * @returns {boolean} true before the deadline.
     */
    hasTimeLeft () {
        return typeof performance === 'undefined' || performance.now() < this.deadline;
    }

    /**
     * Whether a texture this size fits under the soft limit as things are, without letting go of
     * anything.
     * @param {number} bytes - Its size.
     * @returns {boolean} true if it fits.
     */
    fits (bytes) {
        return this.bytes + bytes <= this.limit;
    }

    /** Note that a rasterisation happened. */
    noteRasterised () {
        this.rasterisedThisFrame++;
    }

    /**
     * Make room for a new texture of this size, letting go of the least recently drawn if needed.
     * @param {number} bytes - The size of the texture about to be made.
     * @param {boolean} [force] - Make room even past the hard limit (nothing else to draw with).
     * @returns {boolean} true if it may be made.
     */
    reserve (bytes, force = false) {
        if (this.bytes + bytes <= this.limit) return true;
        /*
         * Over the soft limit: let go of what has not been drawn for a while. Not of what was drawn a
         * frame or two ago -- a costume animation cycles through its frames, a scene is drawn in two
         * passes, and letting those go only means rasterising them again at once (measured: six
         * hundred evictions a second on a scrolling level, each one a picture made again).
         */
        this.evict(this.bytes + bytes - this.limit, this.frame - TextureBudget.GRACE_FRAMES);
        if (this.bytes + bytes <= this.hardLimit) return true;
        // Over the hard limit: anything not drawn this very frame may go.
        this.evict(this.bytes + bytes - this.hardLimit, this.frame);
        if (this.bytes + bytes <= this.hardLimit || force) return true;
        this.refused++;
        return false;
    }

    /**
     * Let go of entries last drawn before a frame, oldest first, until `need` bytes are freed or
     * none are left to free.
     * @param {number} need - Bytes to free.
     * @param {number} before - Only entries last drawn before this frame may go.
     */
    evict (need, before) {
        if (need <= 0) return;
        const candidates = [];
        for (const entry of this._entries) {
            if (entry.used < before) candidates.push(entry);
        }
        if (candidates.length === 0) return;
        candidates.sort((a, b) => a.used - b.used);
        // A little more than asked, so the next few textures do not each run this again.
        const target = need + (this.limit * TextureBudget.EVICT_SLACK);
        let freed = 0;
        for (let i = 0; i < candidates.length && freed < target; i++) {
            const entry = candidates[i];
            freed += entry.bytes;
            this.remove(entry);
            entry.release();
            this.evicted++;
        }
    }

    /**
     * Enter a texture.
     * @param {TextureBudget.Entry} entry - The entry.
     * @returns {TextureBudget.Entry} The same entry.
     */
    add (entry) {
        entry.used = this.frame;
        this._entries.add(entry);
        this.bytes += entry.bytes;
        this.byKind[entry.kind] = (this.byKind[entry.kind] || 0) + entry.bytes;
        return entry;
    }

    /**
     * Take an entry out of the account. Its owner deletes the texture.
     * @param {TextureBudget.Entry} entry - The entry.
     */
    remove (entry) {
        if (!this._entries.delete(entry)) return;
        this.bytes -= entry.bytes;
        this.byKind[entry.kind] -= entry.bytes;
    }

    /** @returns {number} How many textures are entered. */
    get count () {
        return this._entries.size;
    }

    /**
     * Lower the limits for the rest of the session, after the browser has had to take the GPU
     * context away once: whatever the machine has room for, it is less than was assumed.
     */
    tighten () {
        this.pressure = Math.max(TextureBudget.MIN_PRESSURE, this.pressure / 2);
        TextureBudget.sessionPressure = Math.min(TextureBudget.sessionPressure, this.pressure);
    }

    /**
     * What there is to know about it, for getMemoryStats.
     * @returns {object} Sizes in bytes and counters.
     */
    stats () {
        return {
            bytes: this.bytes,
            mipBytes: this.byKind.mip || 0,
            tileBytes: this.byKind.tile || 0,
            sliceBytes: this.byKind.slice || 0,
            count: this._entries.size,
            limit: this.limit,
            hardLimit: this.hardLimit,
            pressure: this.pressure,
            evicted: this.evicted,
            refused: this.refused
        };
    }
}

/** The pressure every new budget starts at; see tighten. */
TextureBudget.sessionPressure = 1;

/** Screens' worth of RGBA the soft limit allows: layers, clones in several costumes, a margin. */
TextureBudget.SCREENS = 10;

/** The soft limit never goes below this (a small stage still has costumes to cache). */
TextureBudget.MIN_LIMIT = 96 * 1024 * 1024;

/** Nor above this. */
TextureBudget.MAX_LIMIT = 384 * 1024 * 1024;

/** The hard limit's ceiling. */
TextureBudget.MAX_HARD_LIMIT = 768 * 1024 * 1024;

/** How far tighten may go. */
TextureBudget.MIN_PRESSURE = 0.25;

/**
 * Frames an entry has to go undrawn before the soft limit may let go of it: two seconds at the
 * usual 30. See reserve.
 */
TextureBudget.GRACE_FRAMES = 60;

/** Share of the limit freed beyond what was asked, per eviction. */
TextureBudget.EVICT_SLACK = 0.1;

/**
 * Milliseconds per frame for rasterising pictures and tiles, after the first one. What misses it is
 * drawn from the closest picture already there and finished on the next frames.
 * @type {number}
 */
TextureBudget.RASTER_BUDGET_MS = 6;

module.exports = TextureBudget;
