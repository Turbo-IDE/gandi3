/**
 * Which costume editor is the live one.
 *
 * paper.js is a singleton.  Its project, its view and its tool all hang off
 * one global scope, and scratch-paint reaches for that global everywhere --
 * `paper.project.layers`, `paper.view.matrix`, `paper.tool`.  Two costume
 * editors on screen at once therefore do not get one each: the second one's
 * `paper.setup` leaves `paper.project` pointing at itself, so the first one's
 * drawing goes into the second one's project; and whichever closes first calls
 * `paper.remove()`, which takes the scope away from the other and turns its
 * next action into `Cannot read properties of null (reading 'layers')`.  That
 * threw during an unmount, which React answers by tearing down everything --
 * the whole editor vanished, which is what a tester reported.
 *
 * So exactly one costume editor is live, and the rest say where it is.  Which
 * one it is follows the obvious rule: the one most recently opened or asked
 * for.  Everything else about a costume panel -- the list of costumes, the
 * name, the buttons -- carries on working in every panel; it is only the paper
 * canvas that is single.
 *
 * The stage has the same shape of problem and the same shape of answer: one
 * canvas, moved to whichever panel is showing it.
 */

const listeners = new Set<() => void>();
/** Every costume panel on screen, oldest first. */
const panels: string[] = [];
let owner: string | null = null;

const announce = (): void => {
    for (const fn of [...listeners]) {
        fn();
    }
};

export const onPaintOwnerChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const paintOwner = (): string | null => owner;

/**
 * A costume panel appeared.  It takes the editor, because opening one is
 * asking to draw in it.
 */
export const claimPaint = (id: string): void => {
    if (!panels.includes(id)) {
        panels.push(id);
    }
    if (owner !== id) {
        owner = id;
        announce();
    }
};

/** A costume panel went away; the editor goes back to whoever is left. */
export const releasePaint = (id: string): void => {
    const at = panels.indexOf(id);
    if (at !== -1) {
        panels.splice(at, 1);
    }
    if (owner === id) {
        owner = panels.length > 0 ? panels[panels.length - 1] : null;
        announce();
    }
};

/** How many costume panels are on screen, so one of them can say so. */
export const paintPanelCount = (): number => panels.length;
