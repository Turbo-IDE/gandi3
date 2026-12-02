export type DevelopmentGuideTopic = 'development' | 'recommended-extensions' | 'organization' | 'layout' | 'project-settings';
export const developmentGuides: Readonly<Record<DevelopmentGuideTopic, string>>;
export const developmentGuideTopics: readonly DevelopmentGuideTopic[];
export const developmentGuideMetadata: Readonly<{scope: 'development-policy'; offline: true; runtimeQuery: string; topics: readonly DevelopmentGuideTopic[]}>;
export function getDevelopmentGuide(topic: string): string | null;
