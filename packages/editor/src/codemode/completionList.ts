import type {editor, languages} from 'monaco-editor';
import {codeCompletionItems, completionOpcode} from './languageServices';
import {blockPreview} from './blockPreview';

/** Own listbox: no Monaco private DOM or private suggestion model dependency. */
export const installCodeCompletionList = (view: editor.IStandaloneCodeEditor): (() => void) => {
    const node = document.createElement('div');
    node.className = 'cm-completion-list';
    node.setAttribute('role', 'listbox');
    node.hidden = true;
    let items: languages.CompletionItem[] = [], index = 0, version = 0;
    node.id = `cm-completion-${view.getId().replace(/[^a-zA-Z0-9_-]/g, '-')}`;
    const input = view.getDomNode()?.querySelector('textarea');
    const oldControls = input?.getAttribute('aria-controls');
    let composing = false;
    let accepting = false;
    const widget: editor.IContentWidget = {getId: () => 'gandi.dsl.completionList', getDomNode: () => node,
        getPosition: () => node.hidden ? null : {position: view.getPosition(), preference: [2, 1]}, allowEditorOverflow: true};
    view.addContentWidget(widget);
    const thumbs = new IntersectionObserver(entries => {
        for (const entry of entries) if (entry.isIntersecting) {
            const row = entry.target as HTMLElement;
            const opcode = row.dataset.opcode;
            if (opcode) {
                const image = blockPreview(opcode);
                if (image) { const img = document.createElement('img'); img.src = image; img.alt = ''; row.appendChild(img); }
                delete row.dataset.opcode;
            }
            thumbs.unobserve(row);
        }
    }, {root: node});
    const hide = (): void => { node.hidden = true; items = []; input?.removeAttribute('aria-activedescendant');
        input?.setAttribute('aria-expanded', 'false'); view.layoutContentWidget(widget); };
    const select = (): void => {
        [...node.children].forEach((row, at) => row.setAttribute('aria-selected', String(at === index)));
        const selected = node.children[index] as HTMLElement | undefined;
        if (selected) {
            input?.setAttribute('aria-controls', node.id);
            input?.setAttribute('aria-expanded', 'true');
            input?.setAttribute('aria-activedescendant', selected.id);
            if (selected.offsetTop < node.scrollTop) node.scrollTop = selected.offsetTop;
            else if (selected.offsetTop + selected.offsetHeight > node.scrollTop + node.clientHeight)
                node.scrollTop = selected.offsetTop + selected.offsetHeight - node.clientHeight;
        }
    };
    const accept = (): void => {
        const model = view.getModel(), item = items[index];
        if (!model || !item || model.getVersionId() !== version || view.getRawOptions().readOnly) { hide(); return; }
        const range = 'insert' in item.range ? item.range.replace : item.range;
        hide();
        accepting = true;
        try {
        const snippets = view.getContribution('snippetController2') as {insert(text: string): void} | null;
        // A missing snippet controller must not consume the selection or insert raw placeholders.
        if (item.insertTextRules && (item.insertTextRules & 4) && !snippets) return;
        view.pushUndoStop();
        view.setSelection(range);
        if (item.insertTextRules && (item.insertTextRules & 4)) {
            snippets!.insert(item.insertText);
        } else { view.executeEdits('gandi.dsl.complete', [{range, text: item.insertText}]); }
        view.pushUndoStop();
        view.focus();
        } finally { accepting = false; }
    };
    const show = (manual = false): void => {
        if (accepting) return;
        const model = view.getModel(), position = view.getPosition();
        if (!model || !position || composing || !view.hasTextFocus() || view.getRawOptions().readOnly) { hide(); return; }
        const before = model.getLineContent(position.lineNumber).slice(0, position.column - 1);
        const prefix = /[\p{L}\p{N}_$.["'-]+$/u.exec(before)?.[0] ?? '';
        if (!manual && !prefix) { hide(); return; }
        const result = codeCompletionItems(model, position);
        items = (result?.suggestions ?? []).filter(item => {
            const range = 'insert' in item.range ? item.range.insert : item.range;
            const query = model.getValueInRange({...range, endLineNumber: position.lineNumber, endColumn: position.column});
            const label = typeof item.label === 'string' ? item.label : item.label.label;
            return manual || `${label} ${item.filterText ?? ''}`.toLocaleLowerCase().includes(query.toLocaleLowerCase());
        }).slice(0, 60);
        result?.dispose?.();
        if (!items.length) { hide(); return; }
        version = model.getVersionId(); index = 0;
        thumbs.disconnect();
        node.replaceChildren();
        items.forEach((item, at) => {
            const row = document.createElement('div');
            row.className = 'cm-completion-row'; row.id = `${node.id}-${at}`; row.setAttribute('role', 'option');
            const label = document.createElement('span');
            label.textContent = typeof item.label === 'string' ? item.label : item.label.label;
            row.appendChild(label);
            const opcode = completionOpcode(item);
            if (opcode) {row.dataset.opcode = opcode; thumbs.observe(row);}
            row.title = item.detail ?? label.textContent;
            row.addEventListener('mousedown', event => { event.preventDefault(); index = at; accept(); });
            node.appendChild(row);
        });
        node.hidden = false; select(); view.layoutContentWidget(widget);
    };
    view.updateOptions({quickSuggestions: false, suggestOnTriggerCharacters: false});
    const events = [view.onDidChangeModelContent(() => show()), view.onDidChangeModel(hide),
        view.onDidBlurEditorText(hide), view.onDidScrollChange(hide),
        view.onDidChangeCursorPosition(() => { if (!node.hidden) show(); }),
        view.onDidCompositionStart(() => {composing = true; hide();}), view.onDidCompositionEnd(() => {composing = false; show();}),
        view.onKeyDown(event => {
            if (event.ctrlKey && event.code === 'Space') {event.preventDefault(); event.stopPropagation(); show(true); return;}
            if (node.hidden) return;
            if (event.code === 'Escape') {event.preventDefault(); event.stopPropagation(); hide();}
            else if (['ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(event.code)) {
                event.preventDefault(); event.stopPropagation();
                if (event.code === 'ArrowDown') index = (index + 1) % items.length;
                else if (event.code === 'ArrowUp') index = (index + items.length - 1) % items.length;
                else {accept(); return;}
                select();
            }
        })];
    return () => {hide(); thumbs.disconnect(); events.forEach(event => event.dispose());
        if (oldControls === null || oldControls === undefined) input?.removeAttribute('aria-controls');
        else input?.setAttribute('aria-controls', oldControls);
        input?.removeAttribute('aria-expanded'); view.removeContentWidget(widget); node.remove();};
};
