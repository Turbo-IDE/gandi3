import React from 'react';
import {t} from '@/i18n';
import {openHistory} from '@/history/open';

/**
 * A panel that throws is a broken panel, not a broken editor.
 *
 * React unmounts the whole tree when a render or a lifecycle method throws and
 * nothing catches it -- so one panel reaching for something that has gone
 * takes the entire editor with it, and what the user sees is everything
 * disappearing at once, with whatever they had not saved.  A tester hit
 * exactly that: scratch-paint's teardown touched paper.js after the global
 * scope it shares had been pulled out from under it, and the screen went
 * blank.
 *
 * So every panel body is wrapped in one of these.  The panel that failed says
 * so and offers to try again; everything else carries on.
 */

interface Props {
    /** Named in the message, so it is clear which panel gave up. */
    name: string;
    children: React.ReactNode;
}

interface State {
    error: Error | null;
    /** Bumped to build the children again from scratch. */
    attempt: number;
}

class PanelBoundary extends React.Component<Props, State> {
    constructor(props: Props) {
        super(props);
        this.state = {error: null, attempt: 0};
    }

    static getDerivedStateFromError(error: Error): Partial<State> {
        return {error};
    }

    componentDidCatch(error: Error, info: React.ErrorInfo): void {
        // Said out loud rather than swallowed: the whole point of catching it
        // is that the editor survives, not that the fault goes unrecorded.
        // eslint-disable-next-line no-console
        console.error(`面板「${this.props.name}」出错了`, error, info.componentStack);
    }

    render(): React.ReactNode {
        const {error, attempt} = this.state;
        if (!error) {
            return <React.Fragment key={attempt}>{this.props.children}</React.Fragment>;
        }
        return (
            <div className="panel-broken">
                <div className="panel-broken-what">{t('「{name}」出错', {name: this.props.name})}</div>
                <div className="panel-broken-why">{error.message}</div>
                <button
                    type="button"
                    className="panel-broken-again"
                    onClick={() => this.setState({error: null, attempt: attempt + 1})}
                >{t('重新打开')}</button>
                <button type="button" className="panel-broken-again is-quiet" onClick={openHistory}>{t('打开版本历史')}</button>
                <div className="panel-broken-note">
                    {t('编辑器的其余部分不受影响，作品未丢失。')}
                </div>
            </div>
        );
    }
}

export default PanelBoundary;
