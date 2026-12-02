/**
 * 输入系统的内置自动保存：玩家改过的键位存在本机，按作品区分。
 *
 * VM（runtime.input）只管读写，不知道作品是谁，所以每次装好作品由这里告诉它 key。
 * 作品的编号借版本历史那个（`gandi.configs.historyId`）：还没存过版本的作品没有编号，
 * 这时不自动保存（不为这件事往作品里写编号，那会让刚打开的作品变成「有未保存的改动」）。
 * 作品打开了「键位由作品自己保存」时 VM 自己会跳过。
 */
import {engine} from '@/vm/engine';
import {projectKey} from '@/history/local';

const apply = (): void => {
    const input = (engine.vm.runtime as {input?: {setAutosaveKey: (key: string | null) => void}}).input;
    if (!input) return;
    const key = projectKey();
    input.setAutosaveKey(key ? `gandi.input:${key}` : null);
};

engine.vm.on('PROJECT_LOADED', apply);
