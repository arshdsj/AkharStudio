import { describe, it, expect } from 'vitest';
import {
  extractScenes,
  renameSceneInDraft,
  duplicateSceneInDraft,
  reorderScenesInDraft,
  moveSceneUpInDraft,
  moveSceneDownInDraft,
  deleteSceneFromDraft,
  restoreDeletedSceneInDraft,
  searchScenes,
  addInitialSceneToDraft,
  filterDraftBySceneIds,
} from '../src/core/model/sceneManager';
import { ScriptDraft } from '../src/types/screenplay';

describe('sceneManager pure domain operations', () => {
  const createMockDraft = (): ScriptDraft => ({
    id: 'draft-1',
    name: 'Draft 1',
    isMain: true,
    createdAt: new Date().toISOString(),
    modifiedAt: new Date().toISOString(),
    blocks: [
      { id: 's1', type: 'scene_heading', text: 'EXT. VILLAGE SQUARE - DAWN' },
      { id: 'a1', type: 'action', text: 'The sun rises over the quiet village.' },
      { id: 'c1', type: 'character', text: 'JASPREET' },
      { id: 'd1', type: 'dialogue', text: 'ਸਤਿ ਸ੍ਰੀ ਅਕਾਲ ਜੀ।' },
      { id: 's2', type: 'scene_heading', text: 'INT. SARPANCH HOUSE - DAY' },
      { id: 'a2', type: 'action', text: 'Tea brews on the stove in the kitchen.' },
      { id: 's3', type: 'scene_heading', text: 'EXT. FIELDS - MORNING' },
      { id: 'a3', type: 'action', text: 'Tractors hum across green fields.' },
    ],
  });

  it('extracts all scenes with accurate block counts and word counts', () => {
    const draft = createMockDraft();
    const scenes = extractScenes(draft);

    expect(scenes).toHaveLength(3);

    expect(scenes[0].id).toBe('s1');
    expect(scenes[0].sceneNumber).toBe(1);
    expect(scenes[0].headingText).toBe('EXT. VILLAGE SQUARE - DAWN');
    expect(scenes[0].blocks).toHaveLength(4); // s1, a1, c1, d1
    expect(scenes[0].wordCount).toBe(17); // 5 + 7 + 1 + 4 = 17

    expect(scenes[1].id).toBe('s2');
    expect(scenes[1].sceneNumber).toBe(2);
    expect(scenes[1].headingText).toBe('INT. SARPANCH HOUSE - DAY');
    expect(scenes[1].blocks).toHaveLength(2); // s2, a2

    expect(scenes[2].id).toBe('s3');
    expect(scenes[2].sceneNumber).toBe(3);
    expect(scenes[2].headingText).toBe('EXT. FIELDS - MORNING');
    expect(scenes[2].blocks).toHaveLength(2); // s3, a3
  });

  it('renames a scene heading without mutating other blocks or scenes', () => {
    const draft = createMockDraft();
    const updated = renameSceneInDraft(draft, 's2', 'INT. SARPANCH DRAWING ROOM - NOON');

    const scenes = extractScenes(updated);
    expect(scenes[1].headingText).toBe('INT. SARPANCH DRAWING ROOM - NOON');
    expect(updated.blocks.find((b) => b.id === 's2')?.text).toBe('INT. SARPANCH DRAWING ROOM - NOON');
    // Ensure subsequent action block unchanged
    expect(updated.blocks.find((b) => b.id === 'a2')?.text).toBe('Tea brews on the stove in the kitchen.');
  });

  it('duplicates a scene along with all its member blocks and generates fresh unique IDs', () => {
    const draft = createMockDraft();
    const { updatedDraft, newSceneId } = duplicateSceneInDraft(draft, 's1');

    const scenes = extractScenes(updatedDraft);
    expect(scenes).toHaveLength(4);
    expect(scenes[0].id).toBe('s1');
    expect(scenes[1].id).toBe(newSceneId);
    expect(newSceneId).not.toBe('s1');

    // Duplicate inserted right after scene 1
    expect(scenes[1].headingText).toBe('EXT. VILLAGE SQUARE - DAWN (COPY)');
    expect(scenes[1].blocks).toHaveLength(4);
    expect(scenes[1].blocks[1].text).toBe('The sun rises over the quiet village.');
    expect(scenes[1].blocks[1].id).not.toBe('a1'); // fresh ID

    // Scene 2 and 3 should now be shifted to positions 3 and 4
    expect(scenes[2].id).toBe('s2');
    expect(scenes[3].id).toBe('s3');
  });

  it('reorders scenes via drag-and-drop before a target scene', () => {
    const draft = createMockDraft();
    // Move scene 3 (Fields) before scene 1 (Village Square)
    const updated = reorderScenesInDraft(draft, 's3', 's1', 'before');
    const scenes = extractScenes(updated);

    expect(scenes.map((s) => s.id)).toEqual(['s3', 's1', 's2']);
    expect(scenes[0].headingText).toBe('EXT. FIELDS - MORNING');
    expect(scenes[0].blocks[1].text).toBe('Tractors hum across green fields.');
  });

  it('reorders scenes via drag-and-drop after a target scene', () => {
    const draft = createMockDraft();
    // Move scene 1 (Village Square) after scene 3 (Fields)
    const updated = reorderScenesInDraft(draft, 's1', 's3', 'after');
    const scenes = extractScenes(updated);

    expect(scenes.map((s) => s.id)).toEqual(['s2', 's3', 's1']);
  });

  it('moves scene up and down correctly', () => {
    const draft = createMockDraft();

    // Scene 2 up -> becomes first scene
    const movedUp = moveSceneUpInDraft(draft, 's2');
    expect(extractScenes(movedUp).map((s) => s.id)).toEqual(['s2', 's1', 's3']);

    // Attempting to move up the first scene should be a no-op
    const noopUp = moveSceneUpInDraft(movedUp, 's2');
    expect(extractScenes(noopUp).map((s) => s.id)).toEqual(['s2', 's1', 's3']);

    // Scene 2 down -> returns to second position
    const movedDown = moveSceneDownInDraft(movedUp, 's2');
    expect(extractScenes(movedDown).map((s) => s.id)).toEqual(['s1', 's2', 's3']);

    // Attempting to move down the last scene should be a no-op
    const noopDown = moveSceneDownInDraft(draft, 's3');
    expect(extractScenes(noopDown).map((s) => s.id)).toEqual(['s1', 's2', 's3']);
  });

  it('deletes a scene and restores it with exact content and position using Undo snapshot', () => {
    const draft = createMockDraft();

    // Delete scene 2
    const { updatedDraft, snapshot } = deleteSceneFromDraft(draft, 's2');
    expect(snapshot).not.toBeNull();
    expect(snapshot?.sceneNumber).toBe(2);
    expect(snapshot?.headingText).toBe('INT. SARPANCH HOUSE - DAY');
    expect(snapshot?.blocks).toHaveLength(2);

    const scenesAfterDelete = extractScenes(updatedDraft);
    expect(scenesAfterDelete).toHaveLength(2);
    expect(scenesAfterDelete.map((s) => s.id)).toEqual(['s1', 's3']);

    // Restore via undo
    const restoredDraft = restoreDeletedSceneInDraft(updatedDraft, snapshot!);
    const scenesAfterRestore = extractScenes(restoredDraft);

    expect(scenesAfterRestore).toHaveLength(3);
    expect(scenesAfterRestore.map((s) => s.id)).toEqual(['s1', 's2', 's3']);
    expect(scenesAfterRestore[1].headingText).toBe('INT. SARPANCH HOUSE - DAY');
    expect(scenesAfterRestore[1].blocks[1].text).toBe('Tea brews on the stove in the kitchen.');
  });

  it('handles search with case insensitivity and transliteration', () => {
    const draft = createMockDraft();
    const scenes = extractScenes(draft);

    // Search by English substring
    const result1 = searchScenes(scenes, 'village');
    expect(result1.matches).toHaveLength(1);
    expect(result1.matches[0].id).toBe('s1');

    // Search with transliteration mock: 'sarpanch' -> 'ਸਰਪੰਚ'
    const mockTransliterator = (input: string) => {
      if (input.toLowerCase() === 'sarpanch') return 'ਸਰਪੰਚ';
      return input;
    };

    const draftWithGurmukhi: ScriptDraft = {
      ...draft,
      blocks: [
        ...draft.blocks,
        { id: 's4', type: 'scene_heading', text: 'INT. ਸਰਪੰਚ ਦਫ਼ਤਰ - ਦਿਨ' },
      ],
    };
    const scenesWithGurmukhi = extractScenes(draftWithGurmukhi);

    const result2 = searchScenes(scenesWithGurmukhi, 'sarpanch', mockTransliterator);
    // Matches 'SARPANCH' in s2 and 'ਸਰਪੰਚ' in s4
    expect(result2.matches).toHaveLength(2);
    expect(result2.transliteratedQuery).toBe('ਸਰਪੰਚ');

    // Non-matching search
    const result3 = searchScenes(scenesWithGurmukhi, 'nonexistent');
    expect(result3.matches).toHaveLength(0);
  });

  it('adds initial scene when empty', () => {
    const emptyDraft: ScriptDraft = {
      id: 'd-empty',
      name: 'Empty Draft',
      isMain: true,
      createdAt: '',
      modifiedAt: '',
      blocks: [{ id: 'b-init', type: 'action', text: '' }],
    };

    const { updatedDraft, sceneId } = addInitialSceneToDraft(emptyDraft, 'EXT. HAVELI - DAY');
    const scenes = extractScenes(updatedDraft);
    expect(scenes).toHaveLength(1);
    expect(scenes[0].id).toBe(sceneId);
    expect(scenes[0].headingText).toBe('EXT. HAVELI - DAY');
  });

  describe('filterDraftBySceneIds', () => {
    it('selects one scene and preserves all its blocks', () => {
      const draft = createMockDraft();
      const result = filterDraftBySceneIds(draft, ['s2']);

      expect(result.selectedSceneCount).toBe(1);
      expect(result.selectedBlockCount).toBe(2);
      expect(result.draft.blocks.map((b) => b.id)).toEqual(['s2', 'a2']);
    });

    it('selects multiple non-adjacent scenes in original script order even when IDs are reversed', () => {
      const draft = createMockDraft();
      const result = filterDraftBySceneIds(draft, ['s3', 's1']);

      expect(result.selectedSceneCount).toBe(2);
      expect(result.selectedBlockCount).toBe(6);
      expect(result.draft.blocks.map((b) => b.id)).toEqual(['s1', 'a1', 'c1', 'd1', 's3', 'a3']);
    });

    it('preserves all block types, formatting, optional metadata, and authored heading text including 14A', () => {
      const richDraft: ScriptDraft = {
        id: 'draft-rich',
        name: 'Rich Draft',
        isMain: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        modifiedAt: '2026-01-01T00:00:00.000Z',
        blocks: [
          {
            id: 's14a',
            type: 'scene_heading',
            text: '14A INT. DHARAMSHALA - NIGHT',
            notes: 'Keep rain SFX',
            comment: 'Scene 14A',
            annotationLayer: 'rev-blue',
          },
          {
            id: 'a14a',
            type: 'action',
            text: 'Rain hits the roof.',
            formats: [{ type: 'bold', from: 0, to: 4 }],
          },
          { id: 'c14a', type: 'character', text: 'BABA' },
          { id: 'p14a', type: 'parenthetical', text: '(softly)' },
          { id: 'd14a', type: 'dialogue', text: 'Peace.' },
          { id: 'sh14a', type: 'shot', text: 'CLOSE ON LAMP' },
          { id: 'tr14a', type: 'transition', text: 'CUT TO:' },
          { id: 's15', type: 'scene_heading', text: '15 EXT. COURTYARD - DAY' },
        ],
      };

      const result = filterDraftBySceneIds(richDraft, ['s14a']);
      expect(result.selectedSceneCount).toBe(1);
      expect(result.selectedBlockCount).toBe(7);
      expect(result.draft.blocks[0].text).toBe('14A INT. DHARAMSHALA - NIGHT');
      expect(result.draft.blocks[0].notes).toBe('Keep rain SFX');
      expect(result.draft.blocks[0].comment).toBe('Scene 14A');
      expect(result.draft.blocks[0].annotationLayer).toBe('rev-blue');
      expect(result.draft.blocks[1].formats).toEqual([{ type: 'bold', from: 0, to: 4 }]);
      expect(result.draft.blocks.map((b) => b.type)).toEqual([
        'scene_heading',
        'action',
        'character',
        'parenthetical',
        'dialogue',
        'shot',
        'transition',
      ]);
    });

    it('excludes content before the first scene heading', () => {
      const draftWithPreContent: ScriptDraft = {
        ...createMockDraft(),
        blocks: [
          { id: 'pre1', type: 'action', text: 'FADE IN:' },
          { id: 'pre2', type: 'transition', text: 'OVER BLACK:' },
          ...createMockDraft().blocks,
        ],
      };

      const result = filterDraftBySceneIds(draftWithPreContent, ['s1']);
      expect(result.selectedSceneCount).toBe(1);
      expect(result.draft.blocks.map((b) => b.id)).toEqual(['s1', 'a1', 'c1', 'd1']);
    });

    it('handles consecutive scene headings correctly', () => {
      const consecutiveDraft: ScriptDraft = {
        id: 'd-consec',
        name: 'Consecutive',
        isMain: true,
        createdAt: '',
        modifiedAt: '',
        blocks: [
          { id: 's1', type: 'scene_heading', text: 'EXT. ROAD - DAY' },
          { id: 's2', type: 'scene_heading', text: 'INT. CAR - DAY' },
          { id: 'a2', type: 'action', text: 'Driving fast.' },
        ],
      };

      const onlyFirst = filterDraftBySceneIds(consecutiveDraft, ['s1']);
      expect(onlyFirst.selectedSceneCount).toBe(1);
      expect(onlyFirst.draft.blocks.map((b) => b.id)).toEqual(['s1']);

      const onlySecond = filterDraftBySceneIds(consecutiveDraft, ['s2']);
      expect(onlySecond.selectedSceneCount).toBe(1);
      expect(onlySecond.draft.blocks.map((b) => b.id)).toEqual(['s2', 'a2']);
    });

    it('returns empty blocks for a draft with no scene headings, empty selection, or unknown IDs', () => {
      const noHeadingsDraft: ScriptDraft = {
        id: 'd-none',
        name: 'No Headings',
        isMain: true,
        createdAt: '',
        modifiedAt: '',
        blocks: [{ id: 'a1', type: 'action', text: 'Just action.' }],
      };

      expect(filterDraftBySceneIds(noHeadingsDraft, ['a1'])).toEqual({
        draft: { ...noHeadingsDraft, blocks: [] },
        selectedSceneCount: 0,
        selectedBlockCount: 0,
      });

      const draft = createMockDraft();
      expect(filterDraftBySceneIds(draft, [])).toEqual({
        draft: { ...draft, blocks: [] },
        selectedSceneCount: 0,
        selectedBlockCount: 0,
      });

      expect(filterDraftBySceneIds(draft, ['unknown-id'])).toEqual({
        draft: { ...draft, blocks: [] },
        selectedSceneCount: 0,
        selectedBlockCount: 0,
      });
    });

    it('deduplicates repeated scene IDs and does not mutate source draft or blocks', () => {
      const draft = createMockDraft();
      const originalBlocksRef = draft.blocks;
      const originalLength = draft.blocks.length;
      const snapshot = JSON.stringify(draft);

      const result = filterDraftBySceneIds(draft, ['s2', 's2', 's1', 's2']);

      expect(result.selectedSceneCount).toBe(2);
      expect(result.selectedBlockCount).toBe(6);
      expect(result.draft).not.toBe(draft);
      expect(result.draft.blocks).not.toBe(originalBlocksRef);
      expect(draft.blocks).toBe(originalBlocksRef);
      expect(draft.blocks).toHaveLength(originalLength);
      expect(JSON.stringify(draft)).toBe(snapshot);
    });
  });
});
