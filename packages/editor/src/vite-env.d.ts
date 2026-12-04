/// <reference types="vite/client" />

// 构建配置，说明在 gandi-gui-3.0/.env.example；读法见 src/config/site.ts。
interface ImportMetaEnv {
    readonly VITE_GANDI_EXTENSION_SERVICES?: string;
    readonly VITE_GANDI_ASSET_HOST?: string;
    readonly VITE_GANDI_MARKETPLACE_LOOKUP?: string;
    readonly VITE_GANDI_MARKETPLACE_PAGE?: string;
    readonly VITE_GANDI_EXTENSION_DOCS?: string;
    readonly VITE_GANDI_CLI_TRUSTED_SITES?: string;
    readonly VITE_COLLAB_URL?: string;
    readonly VITE_GANDI_COLLAB_INVITE_BASE?: string;
    readonly VITE_GANDI_WORKSHOP?: string;
}

// The engine packages ship no types; they are used through thin wrappers in
// src/vm, which is where the shapes we rely on are declared.
declare module 'scratch-vm';
declare module 'scratch-render';
declare module 'scratch-paint';
declare module 'scratch-blocks';
declare module 'scratch-storage';
// One object per locale, each a table of extension strings.
declare module 'scratch-l10n/locales/extensions-msgs.js';
declare module 'scratch-svg-renderer';

// scratch-paint and its intl helper ship no types; they are only used by the
// costume editor, which states the shapes it relies on itself.
declare module 'scratch-paint';
declare module 'react-intl-redux';
declare module 'scratch-svg-renderer';
declare module 'scratch-audio';

// 注释里的代码块高亮只用到 Prism.languages / Prism.highlight 两个,不值得为它装
// 一整包类型。
declare module 'prismjs';
