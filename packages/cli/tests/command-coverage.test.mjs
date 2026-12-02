import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {commandHelp} from '../lib/project-guides.mjs';
import {guides, guideIndex} from '../lib/guides.mjs';
import {toolDescriptors} from '../lib/tool-contract.mjs';

const source = fs.readFileSync(fileURLToPath(new URL('../bin/gandi.mjs', import.meta.url)), 'utf8');
const table = source.slice(source.indexOf('const commandSchemas = {'));
const commands = [...new Set([...table.slice(0, table.indexOf('};')).matchAll(/(?:^|[\s,{])'?([a-z][a-z-]*)'?: \[/g)].map(match => match[1]))];

// An agent that has never seen the CLI finds things through --help: a command without targeted help, or an editor
// tool reachable only through `gandi call`, is a capability it will report as missing.
test('every command has its own --help', () => {
    assert.ok(commands.length > 40, 'the schema table was not parsed');
    const missing = commands.filter(name => name !== 'help' && !commandHelp[name]);
    assert.deepEqual(missing, []);
});

test('every editor tool has a command', () => {
    const unreachable = toolDescriptors.map(tool => tool.name).filter(name => !source.includes(`'${name}'`));
    assert.deepEqual(unreachable, []);
});

test('every offline guide is listed in the task index', () => {
    const listed = new Set(guideIndex.map(([topic]) => topic));
    const unlisted = Object.keys(guides).filter(topic => topic !== 'index' && !listed.has(topic));
    assert.deepEqual(unlisted, []);
    for (const [topic] of guideIndex) assert.ok(guides[topic], `index names a guide that does not exist: ${topic}`);
});

test('every option a command accepts is named in its --help', async () => {
    const {execFileSync} = await import('node:child_process');
    const bin = fileURLToPath(new URL('../bin/gandi.mjs', import.meta.url));
    const body = table.slice(0, table.indexOf('\n};'));
    const groups = {jsonOptions: ['--json', '--args-file'], contentOptions: ['--file', '--stdin']};
    const undocumented = [];
    for (const [, name, optionText] of body.matchAll(/(?:^|[\s,{])'?([a-z][a-z-]*)'?: \[(\{[^\]]*?\}|[a-zA-Z]+), \d+, \d+\]/gs)) {
        if (name === 'help') continue;
        const options = [...optionText.matchAll(/'(--[a-z-]+)'/g)].map(match => match[1]);
        for (const [group, list] of Object.entries(groups)) if (optionText.includes(group)) options.push(...list);
        const help = execFileSync(process.execPath, [bin, name, '--help'], {encoding: 'utf8'});
        for (const option of options) if (!help.includes(option)) undocumented.push(`${name} ${option}`);
    }
    assert.deepEqual(undocumented, []);
});
