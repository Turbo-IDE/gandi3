class MouseWheel {
    constructor (runtime) {
        /**
         * Reference to the owning Runtime.
         * @type{!Runtime}
         */
        this.runtime = runtime;
    }

    /**
     * Mouse wheel DOM event handler.
     * @param  {object} data Data from DOM event.
     */
    postData (data) {
        if (this.runtime.input) this.runtime.input.onWheel(data.deltaY);
        const matchFields = {};
        if (data.deltaY < 0) {
            matchFields.KEY_OPTION = 'up arrow';
        } else if (data.deltaY > 0) {
            matchFields.KEY_OPTION = 'down arrow';
        } else {
            return;
        }

        // 滚轮和键盘一样是全局设备：只发给该收输入的场景
        this.runtime.startInputHats('event_whenkeypressed', matchFields);
    }
}

module.exports = MouseWheel;
