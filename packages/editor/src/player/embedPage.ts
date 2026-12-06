/*
 * Gandi 3 播放器嵌入页（gandi.html）：一个只播放的舞台，给 TurboShare 的作品详情页用。
 *
 *   https://studio2.turboshare.org.uk/gandi?project_url=<sb3 地址>
 *
 * 打开后先画 logo + 播放按钮（用户手势里 start() 才允许出声），点下按钮才去取作品、装好、开跑。
 * 取作品用 fetch，跨域要对方（/api/project）给 Access-Control-Allow-Origin。
 * 素材都在 sb3 里，assetHost 可给可不给；给了就 `<assetHost>/<md5>.<ext>`。
 */
import {mountPlayer} from './index';
import type {PlayerHandle} from './types';

const params = new URLSearchParams(location.search);
const projectUrl = params.get('project_url') ?? '';
const assetHost = params.get('assetHost') ?? undefined;

const stage = document.getElementById('stage');
const playButton = document.getElementById('play');
const overlay = document.getElementById('overlay');
const statusLine = document.getElementById('status');
const logo = document.getElementById('logo');

const setStatus = (text: string): void => {
    if (statusLine) statusLine.textContent = text;
};

const fail = (message: string): void => {
    setStatus(message);
    if (overlay) overlay.hidden = false;
    if (playButton) {
        playButton.hidden = false;
        playButton.textContent = 'Thử lại';
    }
};

if (!projectUrl) {
    fail('Thiếu project_url.');
} else if (!stage || !playButton) {
    fail('Không tìm thấy sân khấu.');
} else {
    let player: PlayerHandle | null = null;
    let loading = false;

    const play = async (): Promise<void> => {
        if (loading) return;
        loading = true;
        if (playButton) playButton.hidden = true;
        setStatus('Đang tải…');
        try {
            const response = await fetch(projectUrl);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const buffer = await response.arrayBuffer();
            if (!player) {
                player = await mountPlayer(stage, {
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

    playButton.addEventListener('click', () => { void play(); });
}