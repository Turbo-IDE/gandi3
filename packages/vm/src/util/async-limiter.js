class AsyncLimiter {
    constructor (callback, maxConcurrent) {
        this.callback = callback;
        this.maxConcurrent = maxConcurrent;
        this._current = 0;
        this._queue = [];
    }

    do (...args) {
        return new Promise((resolve, reject) => {
            this._queue.push([resolve, reject, args]);
            this._startNext();
        });
    }

    _startNext () {
        if (this._current >= this.maxConcurrent || this._queue.length === 0) {
            return;
        }
        this._current++;
        const [resolve, reject, args] = this._queue.shift();
        /*
         * Called, not `.apply`d, and the result wrapped rather than assumed.
         *
         * Extensions run in this page and some of them reach for the editor by
         * replacing `Function.prototype.apply` with a function that hands back
         * its first argument, calling something to see what `this` was, and
         * putting `apply` back afterwards. If whatever they call throws -- and
         * it does, on any editor that is not the one they were written for --
         * `apply` is never put back, because there is no try/finally around
         * it. From then on every `.apply` in the page returns its first
         * argument, so this line handed back `null` and the queue stopped dead
         * with "Cannot read properties of null (reading 'then')": no costume
         * finished loading, and the project hung half-open with no error.
         *
         * Spread does not go through `Function.prototype.apply`, and
         * Promise.resolve copes with a callback that has been made to return
         * something other than a promise.
         */
        Promise.resolve(this.callback(...args))
            .then(result => {
                resolve(result);
                this._current--;
                this._startNext();
            })
            .catch(error => {
                reject(error);
                this._current--;
                this._startNext();
            });
    }
}

module.exports = AsyncLimiter;
