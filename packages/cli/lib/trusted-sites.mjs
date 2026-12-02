/**
 * Online sites whose editor may connect to this CLI (loopback editors are allowed separately).
 * The editor keeps the same kind of list (src/agent/deviceConnection.ts TRUSTED_SITES, extended at build time with
 * VITE_GANDI_CLI_TRUSTED_SITES); change both together.
 * This is only the first gate: each site is still approved once by the person on the local authorization page.
 *
 * Only the project's own site is built in. Anyone running the editor somewhere else adds exact origins with
 * GANDI_CLI_TRUSTED_SITES (comma separated, e.g. "https://editor.example.com"); anything that is not a bare
 * https origin is ignored.
 */
const BUILT_IN = ['https://gandi.kuke.ink'];

const exactHttpsOrigin = value => {
    try {
        const url = new URL(value);
        return url.protocol === 'https:' && url.origin === value && !url.username && !url.password;
    } catch { return false; }
};

const fromEnv = (process.env.GANDI_CLI_TRUSTED_SITES ?? '').split(',').map(s => s.trim()).filter(exactHttpsOrigin);

export const TRUSTED_SITES = Object.freeze([...new Set([...BUILT_IN, ...fromEnv])]);

export const isTrustedSite = origin => TRUSTED_SITES.includes(origin);

/** The online editors on those sites, as a human opens them. Prompts that tell the human where to connect list all of them. */
export const ONLINE_EDITORS = Object.freeze([
    {name: 'Gandi', url: 'https://gandi.kuke.ink/editor/'},
    ...fromEnv.map(origin => ({name: new URL(origin).hostname, url: `${origin}/`}))
]);
export const onlineEditorsText = ONLINE_EDITORS.map(editor => `${editor.url} (${editor.name})`).join(' or ');
/** Where the button is: the gear in the editor's top bar, then the CLI page. */
export const CONNECT_STEP = '"连接 CLI / Connect CLI" in Settings (gear, top right) > CLI';
