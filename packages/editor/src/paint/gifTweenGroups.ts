export interface GifTweenGroup {id: string; frames: number[]}

/** Editing-session metadata only: never part of GifDocument or encoded GIF bytes. */
export const remapGifTweenGroups = (
    groups: GifTweenGroup[], indexMap: Map<number, number>, added: number[] = [], inheritAt?: number
): GifTweenGroup[] => groups.flatMap(group => {
    const mapped = group.frames.flatMap(at => { const to = indexMap.get(at); return to === undefined ? [] : [to]; });
    if (inheritAt !== undefined && group.frames.includes(inheritAt)) mapped.push(...added);
    const frames = [...new Set(mapped)].sort((a, b) => a - b);
    // A reordering that pulls a frame out of a group dissolves that bracket, not pixels.
    if (!frames.length || frames.some((at, i) => i > 0 && at !== frames[i - 1] + 1)) return [];
    return [{...group, frames}];
});

export const gifGroupsAt = (groups: GifTweenGroup[], at: number): GifTweenGroup[] =>
    groups.filter(group => group.frames.includes(at)).sort((a, b) => b.frames.length - a.frames.length);

export const removeGifGroupMetadata = (groups: GifTweenGroup[], id: string): GifTweenGroup[] =>
    groups.filter(group => group.id !== id);

/** Save completion must be explicit; failure/cancellation/export are not completion. */
export const groupsAfterGifSave = (groups: GifTweenGroup[], success: boolean): GifTweenGroup[] =>
    success ? [] : groups;
