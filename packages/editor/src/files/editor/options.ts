/**
 * Monaco 编辑器的选项：体验优化的那一批开关，和设置项（`fileMinimap` 等）对应的几项。
 */
import type {editor as MonacoEditor} from 'monaco-editor';
import {normalizeFileFontSize, type Settings} from '@/settings';
import {fontFamily} from './theme';

/** 跟设置无关、一次定下来的选项。 */
export const baseOptions = (): MonacoEditor.IStandaloneEditorConstructionOptions => ({
    automaticLayout: true,
    scrollBeyondLastLine: false,
    renderLineHighlight: 'line',
    renderLineHighlightOnlyWhenFocus: true,
    roundedSelection: true,
    // 行号栏窄一点、和正文之间留一道呼吸，不画线
    lineNumbersMinChars: 3,
    lineDecorationsWidth: 8,
    padding: {top: 10, bottom: 10},
    // 括号配对着色 + 缩进参考线 + 当前括号对的竖线
    bracketPairColorization: {enabled: true, independentColorPoolPerBracketType: false},
    guides: {bracketPairs: 'active', indentation: true, highlightActiveIndentation: true},
    matchBrackets: 'always',
    // 折叠
    folding: true,
    foldingHighlight: true,
    showFoldingControls: 'mouseover',
    // 粘性滚动：嵌套很深时把外层的函数 / 块头固定在顶上
    stickyScroll: {enabled: true, maxLineCount: 4},
    // 平滑
    smoothScrolling: true,
    cursorSmoothCaretAnimation: 'on',
    cursorBlinking: 'smooth',
    // 自动闭合与整理
    autoClosingBrackets: 'languageDefined',
    autoClosingQuotes: 'languageDefined',
    autoClosingOvertype: 'auto',
    autoSurround: 'languageDefined',
    autoIndent: 'full',
    formatOnPaste: true,
    formatOnType: true,
    // 多光标：Alt+点击、Ctrl+D、Alt+Shift+拖列选都是 Monaco 默认，这里写明
    multiCursorModifier: 'alt',
    columnSelection: false,
    // 补全
    quickSuggestions: {other: true, comments: false, strings: true},
    suggestOnTriggerCharacters: true,
    acceptSuggestionOnEnter: 'smart',
    tabCompletion: 'on',
    parameterHints: {enabled: true},
    // 其它
    renderWhitespace: 'selection',
    mouseWheelZoom: false,
    fixedOverflowWidgets: true,
    contextmenu: true,
    find: {addExtraSpaceOnTop: false, seedSearchStringFromSelection: 'selection', autoFindInSelection: 'multiline'},
    scrollbar: {useShadows: false, verticalScrollbarSize: 12, horizontalScrollbarSize: 12},
    overviewRulerBorder: false,
    hideCursorInOverviewRuler: true,
    accessibilitySupport: 'off'
});

/** 设置项对应的选项：设置一变就 `editor.updateOptions(settingsOptions(...))`。 */
export const settingsOptions = (settings: Settings, readOnly: boolean): MonacoEditor.IEditorOptions => ({
    fontSize: normalizeFileFontSize(settings.fileFontSize),
    fontFamily: fontFamily(),
    fontLigatures: settings.fileLigatures,
    wordWrap: settings.fileWordWrap ? 'on' : 'off',
    minimap: {enabled: settings.fileMinimap, renderCharacters: false, maxColumn: 100},
    readOnly
});
