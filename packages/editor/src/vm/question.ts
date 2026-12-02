/**
 * The QUESTION listener the community extensions steal the VM through.
 *
 * "Ask and wait" is a conversation: the runtime emits QUESTION and blocks the
 * thread until something emits ANSWER.  The stage draws the box (stage/Question)
 * and subscribes here with `onQuestion`; this module owns the one listener the
 * runtime actually sees.
 *
 * It is a module of its own, installed the moment the VM exists, because of
 * what several of Gandi's extensions do on load (高级数据结构 / moreDataTypes,
 * among others): take the **last** QUESTION listener off `runtime._events`,
 * replace `Function.prototype.apply` with an identity function, call the
 * listener, and read `props.vm` off whatever comes back -- with apply neutered,
 * a lodash-style wrapper `fn.apply(thisArg, args)` hands back its `thisArg`,
 * which in scratch-gui is the React component with the VM in its props.  Then
 * apply is put back.  A strange way to ask, and it is the way they ask.
 *
 * Two things follow, both of which used to break:
 *
 *   - The listener has to exist whether or not a stage is on screen.  When it
 *     hung off the Question component, closing the stage panel (or a layout
 *     without one) meant no listener at all; the extension called `undefined`,
 *     threw before restoring apply -- "extension left Function.prototype.apply
 *     replaced; restoring" in the console -- and refused to install.
 *   - It has to be the *last* listener.  Any other listener added after it
 *     (another extension's, say) is the one the trick finds, returns nothing
 *     with `props`, and the install fails without a word.  So whenever
 *     somebody adds a QUESTION listener, this one takes itself off and goes
 *     back on the end.
 *
 * The wrapper calls through `apply`, not `.bind`: a bound function calls its
 * target by an internal route that replacing `Function.prototype.apply` does
 * not touch, and the probe comes back undefined.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

type Handler = (question: string | null) => void;

const handlers = new Set<Handler>();
let currentQuestion: string | null = null;

/** 当前尚未被回答的询问内容；舞台面板在询问发出后才重新打开时用它恢复输入框（#698）。 */
export const getCurrentQuestion = (): string | null => currentQuestion;

/** Hear the runtime's questions.  Returns the unsubscribe. */
export const onQuestion = (handler: Handler): (() => void) => {
    handlers.add(handler);
    return () => {
        handlers.delete(handler);
    };
};

export const installQuestionCarrier = (vm: Any): void => {
    const runtime = vm.runtime;
    const carrier = {
        props: {vm},
        heard(asked: string | null): void {
            currentQuestion = asked === undefined ? null : asked;
            handlers.forEach(handler => handler(currentQuestion));
        }
    };
    const listener = function (...args: Any[]): Any {
        return carrier.heard.apply(carrier, args as [string | null]);
    } as Any;
    const clear = (): void => {
        if (currentQuestion !== null) {
            currentQuestion = null;
            handlers.forEach(handler => handler(null));
        }
    };
    runtime.addListener('QUESTION', listener);
    runtime.addListener('ANSWER', clear);
    runtime.addListener('PROJECT_STOP_ALL', clear);
    // `newListener` fires before the new one goes on, so the move has to wait
    // a tick to land behind it.
    runtime.on('newListener', (event: string, fn: Any) => {
        if (event === 'QUESTION' && fn !== listener) {
            queueMicrotask(() => {
                runtime.removeListener('QUESTION', listener);
                runtime.addListener('QUESTION', listener);
            });
        }
    });
};
