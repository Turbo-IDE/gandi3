import {toast} from '@/ui/toast';
import {askChoice} from '@/ui/askChoice';
import {t} from '@/i18n';
import {MAX_FILE_BYTES, planBySize} from './fileTypes';

const mb = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/**
 * 所有上传入口（选文件、拖进来、角色栏上传、造型 / 声音拖入）共用的大小检查，别各写各的。
 *
 * 超过 50 MB 的（单个，或一批里累计超出的那个及之后）拒绝并 toast；超过 5 MB 的合并成一个确认框，
 * 继续 = 全部照传，取消 = 只是这几个大文件不传、其余照传。返回最终该传的文件，顺序不变。
 */
export const checkUploadSizes = async <T extends {name: string; size: number}>(files: T[]): Promise<T[]> => {
    const plan = planBySize(files);
    if (plan.rejected.length > 0) {
        const list = plan.rejected.map(f => `${f.name}（${mb(f.size)}）`).join('、');
        toast.error(t('最大不能上传 {max}MB 的内容：{list}', {max: MAX_FILE_BYTES / 1024 / 1024, list}));
    }
    let keepBig = plan.big;
    if (plan.big.length > 0) {
        const one = plan.big.length === 1;
        const answer = await askChoice(
            one
                ? t('{name} 大小为 {size}', {name: plan.big[0].name, size: mb(plan.big[0].size)})
                : t('有 {n} 个较大的文件', {n: plan.big.length}),
            (
                <div>
                    {one ? null : plan.big.map(f => (
                        <div key={f.name + f.size}>{f.name}（{mb(f.size)}）</div>
                    ))}
                    <div>{t('较大的文件会增大作品体积，并使保存和协作变慢。是否继续上传？')}</div>
                </div>
            ),
            [
                {key: 'go', label: t('继续'), primary: true},
                {key: 'cancel', label: t('取消')}
            ],
            'cancel'
        );
        if (answer !== 'go') {
            keepBig = [];
        }
    }
    const keep = new Set<T>([...plan.small, ...keepBig]);
    return files.filter(f => keep.has(f));
};
