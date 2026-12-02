const Timer = require('../util/timer');

class Clock {
    constructor (runtime) {
        // 作品级的时钟：暂停某一个场景不影响 timer 报告器（currentMSecs 在执行期
        // 是线程所属场景的时钟，读它会让 timer 在暂停过的场景里跳变）
        this._projectTimer = new Timer({now: () => runtime.projectMSecs});
        this._projectTimer.start();
        this._pausedTime = null;
        this._paused = false;
        /**
         * Reference to the owning Runtime.
         * @type{!Runtime}
         */
        this.runtime = runtime;
    }

    projectTimer () {
        if (this._paused) {
            return this._pausedTime / 1000;
        }
        return this._projectTimer.timeElapsed() / 1000;
    }

    pause () {
        this._paused = true;
        this._pausedTime = this._projectTimer.timeElapsed();
    }

    resume () {
        this._paused = false;
        const dt = this._projectTimer.timeElapsed() - this._pausedTime;
        this._projectTimer.startTime += dt;
    }

    resetProjectTimer () {
        this._projectTimer.start();
    }
}

module.exports = Clock;
