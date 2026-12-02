import React from 'react';
import {t} from '@/i18n';

/**
 * 错误隔离：里面的东西抛了错，只有这一块变成一句提示加「重试」，外面照常。
 *
 *     <ErrorBoundary label="光照" onError={(err, info) => markBroken('section', 'lighting', err)}>
 *         <SectionView … />
 *     </ErrorBoundary>
 *
 * - `label`：出错时提示里说「哪一块」；不给就只说「出错了」。
 * - `onError(error, info)`：抓到错时回调一次（记账、标红工具按钮用）。
 * - `onRetry()`：点「重试」时回调（清标红）；重试就是把错清掉重挂一遍子树。
 * - `resetKey`：它一变就自动清错重挂 —— 换了角色、换了选中，上一块的错不该赖在屏幕上。
 * - `fallback(error, retry)`：想自己画就给这个，默认是 .eng-note 一句话 + 重试按钮。
 *
 * 同一个 `${label}:${message}` 只 console.error 一次：一个坏工具每帧抛一样的错，
 * 控制台不该被刷成瀑布。
 */

interface Props {
    label?: string;
    onError?: (error: Error, info: React.ErrorInfo) => void;
    onRetry?: () => void;
    resetKey?: unknown;
    fallback?: (error: Error, retry: () => void) => React.ReactNode;
    children?: React.ReactNode;
}

interface State {
    error: Error | null;
}

const reported = new Set<string>();

export class ErrorBoundary extends React.Component<Props, State> {
    state: State = {error: null};

    static getDerivedStateFromError(error: Error): State {
        return {error};
    }

    componentDidCatch(error: Error, info: React.ErrorInfo): void {
        const key = `${this.props.label ?? ''}:${error?.message ?? ''}`;
        if (!reported.has(key)) {
            reported.add(key);
            console.error(`[engine] ${this.props.label ?? ''} 出错`, error, info.componentStack);
        }
        this.props.onError?.(error, info);
    }

    componentDidUpdate(prev: Props): void {
        if (this.state.error && prev.resetKey !== this.props.resetKey) {
            this.setState({error: null});
        }
    }

    retry = (): void => {
        this.props.onRetry?.();
        this.setState({error: null});
    };

    render(): React.ReactNode {
        const {error} = this.state;
        if (!error) {
            return this.props.children;
        }
        if (this.props.fallback) {
            return this.props.fallback(error, this.retry);
        }
        const what = this.props.label ? t('{p}出错', {p: this.props.label}) : t('出错');
        return (
            <div className="eng-note rig-broken" role="alert">
                <span className="rig-broken-msg" title={error.stack ?? error.message}>
                    {what}
                    {error.message ? `：${error.message}` : ''}
                </span>
                <button type="button" className="eng-btn" onClick={this.retry}>{t('重试')}</button>
            </div>
        );
    }
}

export default ErrorBoundary;
