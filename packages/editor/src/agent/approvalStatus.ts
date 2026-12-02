/** Trusted UI approval telemetry. Tool arguments never control this channel. */
export type ApprovalPhase = 'waiting-approval' | 'running';
interface Observation {
    waiting: number;
    report: (phase: ApprovalPhase) => void;
}
const observations = new WeakMap<AbortSignal, Observation>();

/** Bind only at the transport boundary, before invoking the tool with this exact signal. */
export const observeApproval = (signal: AbortSignal, report: (phase: ApprovalPhase) => void): (() => void) => {
    const observation: Observation = {waiting: 0, report};
    observations.set(signal, observation);
    return () => {
        if (observations.get(signal) === observation) observations.delete(signal);
    };
};

/** Called by the real confirmation queue, including requests waiting behind another dialog. */
export const approvalWaiting = (signal?: AbortSignal): (() => void) => {
    const observation = signal ? observations.get(signal) : undefined;
    if (!observation || signal?.aborted) return () => {};
    if (observation.waiting++ === 0) observation.report('waiting-approval');
    let finished = false;
    return () => {
        if (finished) return;
        finished = true;
        if (--observation.waiting === 0 && !signal?.aborted && observations.get(signal!) === observation) {
            observation.report('running');
        }
    };
};
