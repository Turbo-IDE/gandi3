export type DslGuideTopic = 'syntax' | 'procedures' | 'frames' | 'comments';
export const dslGuides: Readonly<Record<DslGuideTopic, string>>;
export function getDslGuide(topic: string): string;
export function hasDslGuide(topic: string): topic is DslGuideTopic;
export const dslGuideTopics: readonly DslGuideTopic[];
export const dslGuideMetadata: Readonly<{scope: 'static-grammar'; offline: true;
    runtimeQuery: string; topics: readonly DslGuideTopic[]}>;
