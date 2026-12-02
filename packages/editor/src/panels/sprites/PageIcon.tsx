import React from 'react';
import FileIcon from '@/files/FileIcon';

/** 积木页的图标。`root` 为真时是角色自己的第一页。样子归图标库管，见 files/icons/glyphs.ts。 */
const PageIcon: React.FC<{root?: boolean}> = ({root}) => <FileIcon slot={root ? 'pageRoot' : 'page'} />;

export default PageIcon;
