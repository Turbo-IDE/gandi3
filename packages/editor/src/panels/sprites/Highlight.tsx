import React from 'react';

/**
 * 搜索命中处的字加粗：名字里和搜索框里的字（已转小写、去空白）对得上的那一段。
 * 没在搜索、或者这个名字是因为别的原因被留下的（比如它的子行命中了），原样输出。
 */
const Highlight: React.FC<{text: string; query: string}> = ({text, query}) => {
    if (!query) {
        return <>{text}</>;
    }
    const at = text.toLowerCase().indexOf(query);
    if (at < 0) {
        return <>{text}</>;
    }
    return (
        <>
            {text.slice(0, at)}
            <b className="sx-hit">{text.slice(at, at + query.length)}</b>
            {text.slice(at + query.length)}
        </>
    );
};

export default Highlight;
