import React, {useEffect, useRef, useState} from 'react';
import {
    ApiError,
    desktopCollabApi,
    errorMessage,
    type InvitePreview
} from '@/collab/client/api';
import {extractInviteToken} from '@/collab/client/invite';

const PreviewCard: React.FC<{preview: InvitePreview}> = ({preview}) => (
    <div className="collab-invite-card">
        <div className="collab-invite-title">
            <b>{preview.roomName}</b>
            {preview.alreadyMember ? <span className="collab-invite-badge">已在协作中</span> : null}
        </div>
        <div className="collab-invite-meta">
            <span>发起人：{preview.ownerName}</span>
            <span aria-hidden="true">·</span>
            <span>身份：{preview.groupName}</span>
            <span aria-hidden="true">·</span>
            <span>成员 {preview.memberCount}/{preview.maxMembers}</span>
        </div>
    </div>
);

export const JoinCollabModal: React.FC<{
    serverUrl: string;
    sessionToken: string | null;
    joining: boolean;
    onClose: () => void;
    onJoin: (token: string, preview: InvitePreview | null) => Promise<void>;
}> = ({serverUrl, sessionToken, joining, onClose, onJoin}) => {
    const [input, setInput] = useState('');
    const [preview, setPreview] = useState<InvitePreview | null>(null);
    const [checking, setChecking] = useState(false);
    const [error, setError] = useState('');
    const reqSeq = useRef(0);

    useEffect(() => {
        const token = extractInviteToken(input);
        setError('');
        if (!token) {
            setPreview(null);
            setChecking(false);
            return undefined;
        }
        const seq = ++reqSeq.current;
        setChecking(true);
        const timer = window.setTimeout(() => {
            void desktopCollabApi.previewInvite(serverUrl, token, sessionToken).then(
                info => {
                    if (reqSeq.current !== seq) return;
                    setPreview(info);
                    setChecking(false);
                },
                err => {
                    if (reqSeq.current !== seq) return;
                    setPreview(null);
                    setChecking(false);
                    if (err instanceof ApiError && err.status === 404) {
                        setError('邀请链接无效、已作废，或该协作作品已被删除');
                    } else {
                        setError(`获取协作信息失败：${errorMessage(err)}`);
                    }
                }
            );
        }, 240);
        return () => window.clearTimeout(timer);
    }, [input, serverUrl, sessionToken]);

    const submit = async (e: React.FormEvent): Promise<void> => {
        e.preventDefault();
        const token = extractInviteToken(input);
        if (!token) {
            setError('请粘贴有效的协作邀请链接');
            return;
        }
        if (!sessionToken) {
            setError('请先点击左上角「登录账号」后再加入协作');
            return;
        }
        setError('');
        try {
            await onJoin(token, preview);
        } catch (err) {
            if (err instanceof ApiError && err.status === 404) {
                setError('邀请链接无效、已作废，或该协作作品已被删除');
            } else {
                setError(`加入协作失败：${errorMessage(err)}`);
            }
        }
    };

    return (
        <div className="modal-backdrop" onClick={() => { if (!joining) onClose(); }}>
            <form className="modal" onClick={e => e.stopPropagation()} onSubmit={e => { void submit(e); }}>
                <h2>加入协作</h2>
                <label className="field">
                    <span>协作邀请链接</span>
                    <input
                        type="text"
                        autoFocus
                        value={input}
                        onChange={e => setInput(e.target.value)}
                        placeholder="粘贴协作者分享的协作链接"
                        disabled={joining}
                    />
                </label>
                {checking ? <div className="modal-preview">正在解析协作信息…</div> : null}
                {preview ? <PreviewCard preview={preview} /> : null}
                {!sessionToken ? (
                    <div className="modal-preview">加入协作前，请先在项目管理器左上角登录账号。</div>
                ) : null}
                {error ? <div className="modal-error" role="alert">{error}</div> : null}
                <div className="modal-actions">
                    <button type="button" className="btn is-quiet" disabled={joining} onClick={onClose}>
                        取消
                    </button>
                    <button
                        type="submit"
                        className="btn is-main"
                        disabled={joining || checking || !extractInviteToken(input) || Boolean(error)}
                    >
                        {joining ? '正在加入…' : preview?.alreadyMember ? '打开协作作品' : '加入协作'}
                    </button>
                </div>
            </form>
        </div>
    );
};

export const ClipboardInviteModal: React.FC<{
    token: string;
    preview: InvitePreview;
    signedIn: boolean;
    joining: boolean;
    onDismiss: () => void;
    onJoin: (token: string, preview: InvitePreview) => Promise<void>;
}> = ({token, preview, signedIn, joining, onDismiss, onJoin}) => {
    const [error, setError] = useState('');

    const accept = async (): Promise<void> => {
        if (!signedIn) {
            setError('请先点击左上角「登录账号」后再加入协作');
            return;
        }
        setError('');
        try {
            await onJoin(token, preview);
        } catch (err) {
            setError(`加入协作失败：${errorMessage(err)}`);
        }
    };

    return (
        <div className="modal-backdrop" onClick={() => { if (!joining) onDismiss(); }}>
            <div className="modal" onClick={e => e.stopPropagation()} role="dialog" aria-label="发现协作链接">
                <h2>发现协作邀请</h2>
                <p className="collab-modal-desc">检测到你刚刚复制了一个协作链接，是否加入该协作作品？</p>
                <PreviewCard preview={preview} />
                {!signedIn ? (
                    <div className="modal-preview">当前未登录，请先在项目管理器左上角登录账号。</div>
                ) : null}
                {error ? <div className="modal-error" role="alert">{error}</div> : null}
                <div className="modal-actions">
                    <button type="button" className="btn is-quiet" disabled={joining} onClick={onDismiss}>
                        暂不加入
                    </button>
                    <button
                        type="button"
                        className="btn is-main"
                        disabled={joining}
                        onClick={() => { void accept(); }}
                    >
                        {joining ? '正在加入…' : '加入协作'}
                    </button>
                </div>
            </div>
        </div>
    );
};
