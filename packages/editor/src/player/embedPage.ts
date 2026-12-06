/*
 * Gandi 3 playback page (player.html), used by TurboShare project embeds.
 *
 * Loading starts automatically. Browser autoplay policy may defer project audio until
 * the viewer interacts with the page.
 */
import {mountPlayer} from './index';
import type {PlayerHandle} from './types';

const params = new URLSearchParams(location.search);
const projectUrl = params.get('project_url') ?? '';
const assetHost = params.get('assetHost') ?? undefined;

const stage = document.getElementById('stage');
const overlay = document.getElementById('overlay');
const statusLine = document.getElementById('status');
const logo = document.getElementById('logo');
const flagButton = document.getElementById('flag');
const pauseButton = document.getElementById('pause');
const stopButton = document.getElementById('stop');

let player: PlayerHandle | null = null;
let loading = false;
let loaded = false;

const setStatus = (text: string): void => {
    if (statusLine) statusLine.textContent = text;
};

const fail = (message: string): void => {
    setStatus(message);
    if (overlay) overlay.hidden = false;
};

const setPauseControl = (paused: boolean): void => {
    if (!pauseButton) return;
    pauseButton.setAttribute('aria-pressed', String(paused));
    pauseButton.setAttribute('aria-label', paused ? 'Tiếp tục' : 'Tạm dừng');
    pauseButton.title = paused ? 'Tiếp tục' : 'Tạm dừng';
};

const loadAndPlay = async (target: HTMLElement): Promise<void> => {
    if (loading) return;
    loading = true;
    setStatus('Đang tải…');
    try {
        const response = await fetch(projectUrl);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const buffer = await response.arrayBuffer();
        if (!player) {
            player = await mountPlayer(target, {
                assetBase: new URL('./', location.href).href,
                assetHost
            });
            player.on('progress', data => {
                const d = data as {loaded?: number; total?: number} | undefined;
                if (d && d.total) setStatus(`Đang tải… ${Math.round((d.loaded ?? 0) / d.total * 100)}%`);
            });
            player.on('error', data => fail(String(data ?? 'Không mở được tác phẩm.')));
        }
        setStatus('Đang dựng sân khấu…');
        await player.load(buffer);
        loaded = true;
        player.start();
        if (overlay) overlay.hidden = true;
        if (logo) logo.hidden = true;
        setStatus('');
    } catch (error) {
        fail(String((error as {message?: string})?.message ?? error));
    } finally {
        loading = false;
    }
};

if (!projectUrl) {
    fail('Thiếu project_url.');
} else if (!stage) {
    fail('Không tìm thấy sân khấu.');
} else {
    flagButton?.addEventListener('click', () => {
        if (loaded && player) {
            if (player.isPaused()) player.setPaused(false);
            setPauseControl(false);
            player.start();
        } else {
            void loadAndPlay(stage);
        }
    });
    pauseButton?.addEventListener('click', () => {
        if (!loaded || !player) return;
        const paused = !player.isPaused();
        player.setPaused(paused);
        setPauseControl(paused);
    });
    stopButton?.addEventListener('click', () => {
        if (!loaded || !player) return;
        player.stop();
        if (player.isPaused()) player.setPaused(false);
        setPauseControl(false);
    });
    void loadAndPlay(stage);
}
