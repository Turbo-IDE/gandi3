import React, {useEffect, useRef, useState} from 'react';
import {engine} from '@/vm/engine';
import {getCurrentQuestion, onQuestion} from '@/vm/question';
import enterIcon from './icon--enter.svg';
import './question.css';
import {t} from '@/i18n';

/**
 * "Ask and wait", drawn across the bottom of the stage.
 *
 * The block is a conversation between the runtime and whoever is watching the
 * stage: the runtime says QUESTION and blocks the thread until something says
 * ANSWER back.  With nobody listening -- which is what 3.0 did until now --
 * the script simply stops there for ever, and `answer` stays empty.
 *
 * The runtime's QUESTION listener itself lives in vm/question, installed with
 * the VM and kept there whether or not a stage is mounted: several of Gandi's
 * community extensions steal the VM through it on load, and it has to be in
 * place -- and last -- for them to install at all.  This component only
 * subscribes to it.
 */

const Question: React.FC = () => {
    const [question, setQuestion] = useState<string | null>(() => getCurrentQuestion());
    const [answer, setAnswer] = useState('');
    const input = useRef<HTMLInputElement>(null);

    useEffect(() => {
        setQuestion(getCurrentQuestion());
        return onQuestion(asked => {
            setQuestion(asked);
            setAnswer('');
        });
    }, []);

    // The stage has the keyboard while a project is running, so the box has to
    // take it back or the answer is typed into the project.
    useEffect(() => {
        if (question !== null) {
            input.current?.focus();
        }
    }, [question]);

    if (question === null) {
        return null;
    }

    const send = (): void => {
        setQuestion(null);
        engine.vm.runtime.emit('ANSWER', answer);
    };

    return (
        <div className="stage-question">
            {/* An empty question is "ask nothing and wait", which shows the
                box without a prompt above it -- as Scratch does. */}
            {question ? <div className="stage-question-ask">{question}</div> : null}
            <div className="stage-question-row">
                <input
                    ref={input}
                    className="stage-question-input"
                    value={answer}
                    onChange={e => setAnswer(e.target.value)}
                    onKeyDown={e => {
                        // Kept off the project: while the box has focus these
                        // are the user answering, not playing.
                        e.stopPropagation();
                        if (e.key === 'Enter') {
                            send();
                        }
                    }}
                    onKeyUp={e => e.stopPropagation()}
                />
                <button
                    type="button"
                    className="stage-question-send"
                    title={t('确定')}
                    onClick={send}
                >
                    <img src={enterIcon} alt="" draggable={false} />
                </button>
            </div>
        </div>
    );
};

export default Question;
