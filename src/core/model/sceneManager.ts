/**
 * sceneManager.ts - Pure Domain Model & Operations for Screenplay Scenes
 *
 * In Akhar Studio screenplays:
 * A scene is defined by a `scene_heading` block and includes all subsequent blocks
 * up to the next `scene_heading` block (or the end of the screenplay).
 */

import { ScriptDraft, ScreenplayBlock } from '../../types/screenplay';
import { generateId } from './ProjectModel';

export interface SceneItem {
  /** The unique ID of the scene_heading block */
  id: string;
  /** 1-based scene sequence number (1, 2, 3...) */
  sceneNumber: number;
  /** Text content of the scene heading */
  headingText: string;
  /** Index of the scene_heading block in draft.blocks */
  startIndex: number;
  /** Exclusive end index in draft.blocks */
  endIndex: number;
  /** All screenplay blocks belonging to this scene (heading + content) */
  blocks: ScreenplayBlock[];
  /** Total word count of all blocks within this scene */
  wordCount: number;
}

export interface DeletedSceneSnapshot {
  sceneId: string;
  sceneNumber: number;
  headingText: string;
  originalStartIndex: number;
  blocks: ScreenplayBlock[];
  timestamp: number;
}

/**
 * Calculates word count from block text.
 */
function countWords(text: string): number {
  if (!text) return 0;
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return trimmed.split(/\s+/).filter(Boolean).length;
}

/**
 * Extracts all scenes from a ScriptDraft.
 */
export function extractScenes(draft: ScriptDraft): SceneItem[] {
  const blocks = draft.blocks || [];
  const scenes: SceneItem[] = [];

  const headingIndices: number[] = [];
  for (let i = 0; i < blocks.length; i++) {
    if (blocks[i].type === 'scene_heading') {
      headingIndices.push(i);
    }
  }

  for (let sIdx = 0; sIdx < headingIndices.length; sIdx++) {
    const startIndex = headingIndices[sIdx];
    const endIndex = sIdx + 1 < headingIndices.length ? headingIndices[sIdx + 1] : blocks.length;
    const sceneBlocks = blocks.slice(startIndex, endIndex);
    const headingBlock = blocks[startIndex];

    let wordCount = 0;
    for (const b of sceneBlocks) {
      wordCount += countWords(b.text);
    }

    scenes.push({
      id: headingBlock.id,
      sceneNumber: sIdx + 1,
      headingText: headingBlock.text || 'UNTITLED SCENE',
      startIndex,
      endIndex,
      blocks: sceneBlocks,
      wordCount,
    });
  }

  return scenes;
}

/**
 * Renames a scene heading block in a draft.
 */
export function renameSceneInDraft(
  draft: ScriptDraft,
  sceneBlockId: string,
  newHeading: string
): ScriptDraft {
  const updatedBlocks = draft.blocks.map((block) => {
    if (block.id === sceneBlockId && block.type === 'scene_heading') {
      return {
        ...block,
        text: newHeading,
      };
    }
    return block;
  });

  return {
    ...draft,
    modifiedAt: new Date().toISOString(),
    blocks: updatedBlocks,
  };
}

/**
 * Duplicates a scene (its heading and all its member blocks).
 * The duplicate is inserted immediately after the original scene.
 * All duplicated blocks receive newly generated unique IDs.
 */
export function duplicateSceneInDraft(
  draft: ScriptDraft,
  sceneBlockId: string
): { updatedDraft: ScriptDraft; newSceneId: string } {
  const scenes = extractScenes(draft);
  const targetScene = scenes.find((s) => s.id === sceneBlockId);

  if (!targetScene) {
    return { updatedDraft: draft, newSceneId: sceneBlockId };
  }

  // Clone all blocks in the scene with fresh IDs
  const clonedBlocks: ScreenplayBlock[] = targetScene.blocks.map((b, idx) => {
    const newId = generateId();
    let text = b.text;
    if (idx === 0) {
      // Append a duplicate indicator if desired or keep clean heading
      text = b.text ? `${b.text} (COPY)` : 'UNTITLED SCENE (COPY)';
    }
    return {
      ...b,
      id: newId,
      text,
      formats: b.formats ? JSON.parse(JSON.stringify(b.formats)) : undefined,
    };
  });

  const newSceneId = clonedBlocks[0].id;
  const insertIndex = targetScene.endIndex;

  const nextBlocks = [
    ...draft.blocks.slice(0, insertIndex),
    ...clonedBlocks,
    ...draft.blocks.slice(insertIndex),
  ];

  return {
    updatedDraft: {
      ...draft,
      modifiedAt: new Date().toISOString(),
      blocks: nextBlocks,
    },
    newSceneId,
  };
}

/**
 * Reorders a scene, placing it before or after a target scene.
 */
export function reorderScenesInDraft(
  draft: ScriptDraft,
  sourceSceneId: string,
  targetSceneId: string,
  position: 'before' | 'after'
): ScriptDraft {
  if (sourceSceneId === targetSceneId) {
    return draft;
  }

  const scenes = extractScenes(draft);
  const sourceScene = scenes.find((s) => s.id === sourceSceneId);
  const targetScene = scenes.find((s) => s.id === targetSceneId);

  if (!sourceScene || !targetScene) {
    return draft;
  }

  // Check if draft has pre-scene blocks
  const firstSceneStart = scenes[0]?.startIndex ?? 0;
  const preSceneBlocks = draft.blocks.slice(0, firstSceneStart);

  // Group scenes in current order
  const sceneList = scenes.map((s) => s);
  const sourceIndex = sceneList.findIndex((s) => s.id === sourceSceneId);
  const [removed] = sceneList.splice(sourceIndex, 1);

  const targetIndex = sceneList.findIndex((s) => s.id === targetSceneId);
  if (targetIndex === -1) {
    return draft;
  }

  const destinationIndex = position === 'before' ? targetIndex : targetIndex + 1;
  sceneList.splice(destinationIndex, 0, removed);

  // Flatten blocks
  const allBlocks: ScreenplayBlock[] = [...preSceneBlocks];
  for (const sc of sceneList) {
    allBlocks.push(...sc.blocks);
  }

  return {
    ...draft,
    modifiedAt: new Date().toISOString(),
    blocks: allBlocks,
  };
}

/**
 * Moves a scene up by one position in the scene list.
 */
export function moveSceneUpInDraft(draft: ScriptDraft, sceneBlockId: string): ScriptDraft {
  const scenes = extractScenes(draft);
  const sceneIdx = scenes.findIndex((s) => s.id === sceneBlockId);
  if (sceneIdx <= 0) return draft; // Already first scene

  const prevScene = scenes[sceneIdx - 1];
  return reorderScenesInDraft(draft, sceneBlockId, prevScene.id, 'before');
}

/**
 * Moves a scene down by one position in the scene list.
 */
export function moveSceneDownInDraft(draft: ScriptDraft, sceneBlockId: string): ScriptDraft {
  const scenes = extractScenes(draft);
  const sceneIdx = scenes.findIndex((s) => s.id === sceneBlockId);
  if (sceneIdx < 0 || sceneIdx >= scenes.length - 1) return draft; // Already last scene

  const nextScene = scenes[sceneIdx + 1];
  return reorderScenesInDraft(draft, sceneBlockId, nextScene.id, 'after');
}

/**
 * Deletes a scene and all its content blocks from the draft.
 * Returns the updated draft and a snapshot for undo restoration.
 */
export function deleteSceneFromDraft(
  draft: ScriptDraft,
  sceneBlockId: string
): { updatedDraft: ScriptDraft; snapshot: DeletedSceneSnapshot | null } {
  const scenes = extractScenes(draft);
  const targetScene = scenes.find((s) => s.id === sceneBlockId);

  if (!targetScene) {
    return { updatedDraft: draft, snapshot: null };
  }

  const snapshot: DeletedSceneSnapshot = {
    sceneId: targetScene.id,
    sceneNumber: targetScene.sceneNumber,
    headingText: targetScene.headingText,
    originalStartIndex: targetScene.startIndex,
    blocks: targetScene.blocks.map((b) => ({ ...b })),
    timestamp: Date.now(),
  };

  const nextBlocks = [
    ...draft.blocks.slice(0, targetScene.startIndex),
    ...draft.blocks.slice(targetScene.endIndex),
  ];

  // If deleting leaves zero blocks, ensure at least one empty block remains
  const finalBlocks =
    nextBlocks.length > 0 ? nextBlocks : [{ id: generateId(), type: 'action' as const, text: '' }];

  return {
    updatedDraft: {
      ...draft,
      modifiedAt: new Date().toISOString(),
      blocks: finalBlocks,
    },
    snapshot,
  };
}

/**
 * Restores a deleted scene back to its original position in the draft.
 */
export function restoreDeletedSceneInDraft(
  draft: ScriptDraft,
  snapshot: DeletedSceneSnapshot
): ScriptDraft {
  const blocks = [...draft.blocks];

  // If scene is already present in draft, return draft without duplicating
  if (blocks.some((b) => b.id === snapshot.sceneId)) {
    return draft;
  }

  // If draft only contains a solitary empty action block introduced when empty, replace it
  if (blocks.length === 1 && blocks[0].type === 'action' && !blocks[0].text) {
    return {
      ...draft,
      modifiedAt: new Date().toISOString(),
      blocks: snapshot.blocks.map((b) => ({ ...b })),
    };
  }

  const insertIndex = Math.max(0, Math.min(snapshot.originalStartIndex, blocks.length));

  blocks.splice(insertIndex, 0, ...snapshot.blocks.map((b) => ({ ...b })));

  return {
    ...draft,
    modifiedAt: new Date().toISOString(),
    blocks,
  };
}

/**
 * Searches scenes by heading text, matching both raw query and transliterated Punjabi query.
 */
export function searchScenes(
  scenes: SceneItem[],
  query: string,
  transliterator?: (input: string) => string
): { matches: SceneItem[]; transliteratedQuery?: string } {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return { matches: scenes };
  }

  let transliterated: string | undefined;
  if (transliterator && /^[a-zA-Z]/.test(trimmed)) {
    try {
      const converted = transliterator(trimmed);
      if (converted && converted !== trimmed) {
        transliterated = converted;
      }
    } catch {
      // ignore transliteration errors
    }
  }

  const transliteratedLower = transliterated?.toLowerCase();

  const matches = scenes.filter((scene) => {
    const textLower = scene.headingText.toLowerCase();
    if (textLower.includes(trimmed)) return true;
    if (transliteratedLower && textLower.includes(transliteratedLower)) return true;
    return false;
  });

  return {
    matches,
    transliteratedQuery: transliterated,
  };
}

/**
 * Adds an initial scene heading block to an empty or existing draft.
 */
export function addInitialSceneToDraft(
  draft: ScriptDraft,
  headingText = 'EXT. NEW SCENE - DAY'
): { updatedDraft: ScriptDraft; sceneId: string } {
  const newId = generateId();
  const newBlock: ScreenplayBlock = {
    id: newId,
    type: 'scene_heading',
    text: headingText,
  };

  const currentBlocks = draft.blocks || [];
  // If only one blank action block, replace it
  const isOnlyBlank =
    currentBlocks.length === 1 && currentBlocks[0].type === 'action' && !currentBlocks[0].text;

  const nextBlocks = isOnlyBlank ? [newBlock] : [...currentBlocks, newBlock];

  return {
    updatedDraft: {
      ...draft,
      modifiedAt: new Date().toISOString(),
      blocks: nextBlocks,
    },
    sceneId: newId,
  };
}

export interface FilteredDraftResult {
  draft: ScriptDraft;
  selectedSceneCount: number;
  selectedBlockCount: number;
}

/**
 * Pure, non-destructive filter that returns a new ScriptDraft containing only
 * the blocks belonging to the selected scene heading IDs, in original script order.
 */
export function filterDraftBySceneIds(
  draft: ScriptDraft,
  selectedSceneIds: readonly string[]
): FilteredDraftResult {
  if (!selectedSceneIds.length) {
    return {
      draft: {
        ...draft,
        blocks: [],
      },
      selectedSceneCount: 0,
      selectedBlockCount: 0,
    };
  }

  const selectedSet = new Set(selectedSceneIds);
  const scenes = extractScenes(draft);
  const filteredBlocks: ScreenplayBlock[] = [];
  let selectedSceneCount = 0;

  for (const scene of scenes) {
    if (selectedSet.has(scene.id)) {
      selectedSceneCount++;
      filteredBlocks.push(...scene.blocks);
    }
  }

  return {
    draft: {
      ...draft,
      blocks: filteredBlocks,
    },
    selectedSceneCount,
    selectedBlockCount: filteredBlocks.length,
  };
}
