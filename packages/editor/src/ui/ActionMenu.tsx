import React, {useRef, useState} from 'react';
import './action-menu.css';

/**
 * The round button that grows a column of choices when the pointer arrives --
 * Gandi 2.0's, and Scratch's before it.
 *
 * Clicking the button itself does the most common thing; the rest wait above
 * it until they are wanted, which is what keeps a corner of the editor to one
 * button instead of five.
 *
 * It closes on a delay rather than the moment the pointer leaves, because the
 * pointer travels over the gaps between the buttons on its way up the column.
 */

const CLOSE_DELAY = 300;

export interface ActionItem {
    title: string;
    icon: string;
    onClick: () => void;
}

const ActionMenu: React.FC<{
    /** The main button: what it looks like, and what clicking it does. */
    icon: string;
    title: string;
    onClick: () => void;
    items: ActionItem[];
    /** 40 in the asset lists, 44 in the sprite pane, as in 2.0. */
    size?: number;
}> = ({icon, title, onClick, items, size = 44}) => {
    const [open, setOpen] = useState(false);
    const closing = useRef<number | null>(null);

    const cancelClose = (): void => {
        if (closing.current !== null) {
            window.clearTimeout(closing.current);
            closing.current = null;
        }
    };

    return (
        <div
            className={`action-menu${open ? ' is-open' : ''}`}
            style={{['--action-menu-size' as string]: `${size}px`}}
            onMouseEnter={() => {
                cancelClose();
                setOpen(true);
            }}
            onMouseLeave={() => {
                cancelClose();
                closing.current = window.setTimeout(() => setOpen(false), CLOSE_DELAY);
            }}
        >
            <div className="action-menu-more-outer">
                <div className="action-menu-more">
                    {items.map(item => (
                        <button
                            key={item.title}
                            type="button"
                            className="action-menu-btn is-more"
                            title={item.title}
                            onClick={() => {
                                setOpen(false);
                                item.onClick();
                            }}
                        >
                            <img src={item.icon} alt="" draggable={false} />
                        </button>
                    ))}
                </div>
            </div>
            <button
                type="button"
                className="action-menu-btn is-main"
                title={title}
                onClick={onClick}
            >
                <img src={icon} alt="" draggable={false} />
            </button>
        </div>
    );
};

export default ActionMenu;
