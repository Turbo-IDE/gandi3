class Joystick {
    constructor (runtime) {
        /**
         * Reference to the owning Runtime.
         * @type{!Runtime}
         */
        this.runtime = runtime;

        this._cache = {};
    }

    /**
     * Joystick event handler.
     * @param  {object} data Data from custom joystick event.
     */
    postData (data) {
        this._cache[data.id] = {direction: data.direction, distance: data.distance};

        // 摇杆和键盘一样是全局设备：只发给该收输入的场景
        this.runtime.startInputHats('GandiJoystick_whenJoystickMoved',
            {JOYSTICK: data.id}, this._cache[data.id]);
    }

    getJoystickData (dataId) {
        return this._cache[dataId];
    }
}

module.exports = Joystick;
