import type {OperationContext} from './operation';
// Trust is attached only by the authenticated transport, never by tool arguments or project data.
const operations = new WeakMap<OperationContext, {active(): boolean}>();
export const authorizeDeviceOperation = (context: OperationContext, active: () => boolean): void => {
    context.check(); operations.set(context, {active});
};
export const hasDeviceAuthorization = (context?: OperationContext): boolean => {
    if (!context) return false;
    context.check(); return operations.get(context)?.active() === true;
};
