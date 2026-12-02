export class EventQueue {
    constructor(capacity = 2048) {
        this.capacity = capacity;
        this.values = new Array(capacity);
        this.start = 0;
        this.count = 0;
        this.dropped = 0;
    }
    push(event) {
        if (this.count === this.capacity) {
            this.dropped++;
            return false;
        }
        this.values[(this.start + this.count) % this.capacity] = Object.freeze(event);
        this.count++;
        this.onPush?.(event);
        return true;
    }
    take(limit = this.capacity) {
        const output = [];
        while (this.count && output.length < limit) {
            output.push(this.values[this.start]);
            this.values[this.start] = undefined;
            this.start = (this.start + 1) % this.capacity;
            this.count--;
        }
        return output;
    }
    clear() {
        this.values.fill(undefined);
        this.start = this.count = 0;
    }
}
