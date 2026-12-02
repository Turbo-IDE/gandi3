import React from 'react';
import {Gizmos, type GizmoTool} from './Gizmos';
import type {Effect} from './model';
import {stageSize, type Preview} from './usePreview';

/**
 * 铺满整页的预览：粒子引擎自己的一块画布，上面叠一层手柄（摆位置、拉方向、开散布、改形状、拖重力）。
 * 卡片都浮在它上面。滚轮以鼠标底下那一点为中心缩放，空白处拖是平移，双击空白处回到整个舞台。
 */
export const PreviewCanvas: React.FC<{
    preview: Preview;
    effect: Effect;
    hidden: string[];
    selectedId: string;
    readOnly: boolean;
    tool: GizmoTool;
    onSelect: (id: string) => void;
    onEdit: (id: string, patch: Record<string, unknown>, key: string) => void;
    onPathPoint: (x: number, y: number) => void;
    onContext: (at: {x: number; y: number}, layerId: string | null, client: {x: number; y: number}) => void;
}> = ({preview, effect, hidden, selectedId, readOnly, tool, onSelect, onEdit, onPathPoint, onContext}) => {
    const [stageW, stageH] = stageSize();
    return (
        <div className={`ped-canvas pe-stage is-${preview.backdrop}`} onPointerMove={preview.touch} onPointerDown={preview.touch}
            onWheel={e => {
                const r = e.currentTarget.getBoundingClientRect();
                preview.zoomBy(e.deltaY > 0 ? 1 / 1.15 : 1.15, {x: e.clientX - r.left, y: e.clientY - r.top});
            }}
            onDoubleClick={e => {
                // 双击手柄不算
                if (!(e.target as Element).closest('.pe-gz-emitter, .pe-gz-handle, .pe-gz-force')) {
                    preview.fitStage();
                }
            }}>
            <div className="pe-canvas" ref={preview.boxRef}>
                <canvas ref={preview.canvasRef} />
                {preview.size.w ? (
                    <Gizmos
                        view={{w: preview.size.w, h: preview.size.h, zoom: preview.viewZoom, cx: preview.center.x, cy: preview.center.y, stageW, stageH}}
                        emitters={effect.layers}
                        hidden={hidden}
                        selectedId={selectedId}
                        rootId={effect.main}
                        tool={tool}
                        readOnly={readOnly}
                        labels="others"
                        onSelect={onSelect}
                        onEdit={onEdit}
                        onPlace={() => undefined}
                        onPathPoint={onPathPoint}
                        onPan={preview.pan}
                        onActivity={preview.touch}
                        onContext={onContext}
                    />
                ) : null}
                {preview.error ? <div className="pe-error">{preview.error}</div> : null}
            </div>
        </div>
    );
};
