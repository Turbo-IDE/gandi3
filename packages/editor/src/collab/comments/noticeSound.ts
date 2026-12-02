/** 短提示音不依赖网络素材；浏览器尚未允许播放时只保留视觉通知。 */
let context: AudioContext | null = null;
let lastPlayed = -Infinity;
const KEY = 'gandi3.comments.noticeSound';
export const noticeSoundEnabled = (): boolean => {
    try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; }
};
export const setNoticeSoundEnabled = (enabled: boolean): void => {
    try { localStorage.setItem(KEY, enabled ? 'on' : 'off'); } catch { /* 私密模式不影响本次通知 */ }
};

export const unlockNoticeSound = (): void => {
    try {
        context ??= new AudioContext();
        if (context.state === 'suspended') void context.resume().catch(() => undefined);
    } catch { /* 无音频设备仍可使用评论 */ }
};

export const playNoticeSound = (): boolean => {
    if (!noticeSoundEnabled() || !context || context.state !== 'running') return false;
    const now = performance.now();
    if (now - lastPlayed < 1800) return false;
    lastPlayed = now;
    const start = context.currentTime;
    for (const [delay, frequency] of [[0, 660], [0.11, 880]]) {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        oscillator.type = 'sine';
        oscillator.frequency.value = frequency;
        gain.gain.setValueAtTime(0, start + delay);
        gain.gain.linearRampToValueAtTime(0.085, start + delay + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.001, start + delay + 0.18);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.onended = () => { oscillator.disconnect(); gain.disconnect(); };
        oscillator.start(start + delay);
        oscillator.stop(start + delay + 0.2);
    }
    return true;
};
