import { describe, it, expect } from 'vitest';
import {
  createDefaultProject,
  getActiveDraft,
} from '../src/core/model/ProjectModel';
import {
  extractScenes,
  renameSceneInDraft,
  duplicateSceneInDraft,
  reorderScenesInDraft,
  deleteSceneFromDraft,
  restoreDeletedSceneInDraft,
} from '../src/core/model/sceneManager';
import { exportToPlainText } from '../src/core/export/textExporter';
import { exportToFountain } from '../src/core/export/fountainExporter';
import { importFromFountain } from '../src/core/export/fountainImporter';
import { ScriptProject } from '../src/types/screenplay';

describe('Scene Management Architectural Integration & Persistence', () => {
  const setupProjectWithScenes = (): ScriptProject => {
    const baseProject = createDefaultProject();
    const activeDraft = getActiveDraft(baseProject);

    const blocks = [
      { id: 's1', type: 'scene_heading' as const, text: 'EXT. VILLAGE ROAD - MORNING' },
      { id: 'a1', type: 'action' as const, text: 'Dust blows across the empty asphalt.' },
      { id: 'c1', type: 'character' as const, text: 'BALKAR' },
      { id: 'd1', type: 'dialogue' as const, text: 'ਕਿੱਥੇ ਚੱਲੇ ਹੋ ਬਾਪੂ ਜੀ?' },
      { id: 's2', type: 'scene_heading' as const, text: 'INT. DHABA - DAY' },
      { id: 'a2', type: 'action' as const, text: 'Truck drivers sit drinking hot sweet tea.' },
      { id: 's3', type: 'scene_heading' as const, text: 'EXT. CANAL BANK - SUNSET' },
      { id: 'a3', type: 'action' as const, text: 'Water reflects orange twilight.' },
    ];

    const updatedDraft = {
      ...activeDraft,
      blocks,
      modifiedAt: new Date().toISOString(),
    };

    return {
      ...baseProject,
      drafts: [updatedDraft],
      revision: baseProject.revision + 1,
    };
  };

  it('1. integrates with ProjectModel revisions and history stacks for scene renames', () => {
    let project = setupProjectWithScenes();
    const history: ScriptProject[] = [];
    const future: ScriptProject[] = [];

    // Helper to commit change like App.tsx does
    const commitChange = (nextProj: ScriptProject) => {
      history.push(project);
      future.length = 0;
      project = nextProj;
    };

    // Rename scene 2
    const draft = getActiveDraft(project);
    const renamedDraft = renameSceneInDraft(draft, 's2', 'INT. GRAND DHABA - NOON');
    commitChange({
      ...project,
      drafts: [renamedDraft],
      revision: project.revision + 1,
    });

    expect(history).toHaveLength(1);
    expect(getActiveDraft(project).blocks.find((b) => b.id === 's2')?.text).toBe('INT. GRAND DHABA - NOON');

    // Undo change
    const prev = history.pop()!;
    future.unshift(project);
    project = prev;

    expect(getActiveDraft(project).blocks.find((b) => b.id === 's2')?.text).toBe('INT. DHABA - DAY');

    // Redo change
    const next = future.shift()!;
    history.push(project);
    project = next;

    expect(getActiveDraft(project).blocks.find((b) => b.id === 's2')?.text).toBe('INT. GRAND DHABA - NOON');
  });

  it('2. integrates with history stacks for scene reordering (drag-drop)', () => {
    let project = setupProjectWithScenes();
    const history: ScriptProject[] = [];

    const commitChange = (nextProj: ScriptProject) => {
      history.push(project);
      project = nextProj;
    };

    // Move scene 3 before scene 1
    const draft = getActiveDraft(project);
    const reorderedDraft = reorderScenesInDraft(draft, 's3', 's1', 'before');
    commitChange({
      ...project,
      drafts: [reorderedDraft],
      revision: project.revision + 1,
    });

    const scenesAfterMove = extractScenes(getActiveDraft(project));
    expect(scenesAfterMove.map((s) => s.id)).toEqual(['s3', 's1', 's2']);

    // Undo reorder
    project = history.pop()!;
    const scenesRestored = extractScenes(getActiveDraft(project));
    expect(scenesRestored.map((s) => s.id)).toEqual(['s1', 's2', 's3']);
  });

  it('3. integrates with history stacks for scene deletion and undo', () => {
    let project = setupProjectWithScenes();
    const history: ScriptProject[] = [];

    const commitChange = (nextProj: ScriptProject) => {
      history.push(project);
      project = nextProj;
    };

    const draft = getActiveDraft(project);
    const { updatedDraft, snapshot } = deleteSceneFromDraft(draft, 's2');
    commitChange({
      ...project,
      drafts: [updatedDraft],
      revision: project.revision + 1,
    });

    expect(extractScenes(getActiveDraft(project)).map((s) => s.id)).toEqual(['s1', 's3']);

    // Restore via snapshot
    const restoredDraft = restoreDeletedSceneInDraft(getActiveDraft(project), snapshot!);
    commitChange({
      ...project,
      drafts: [restoredDraft],
      revision: project.revision + 1,
    });

    expect(extractScenes(getActiveDraft(project)).map((s) => s.id)).toEqual(['s1', 's2', 's3']);
  });

  it('4. maintains Fountain export and import parity after scene operations', () => {
    const project = setupProjectWithScenes();
    const draft = getActiveDraft(project);

    // Duplicate Scene 1 and Move it to end
    const { updatedDraft: draftWithDup, newSceneId } = duplicateSceneInDraft(draft, 's1');
    const finalDraft = reorderScenesInDraft(draftWithDup, newSceneId, 's3', 'after');

    // Export to Fountain
    const fountainText = exportToFountain(finalDraft, project.metadata);
    expect(fountainText).toContain('EXT. VILLAGE ROAD - MORNING');
    expect(fountainText).toContain('INT. DHABA - DAY');
    expect(fountainText).toContain('EXT. CANAL BANK - SUNSET');
    expect(fountainText).toContain('EXT. VILLAGE ROAD - MORNING (COPY)');
    expect(fountainText).toContain('ਕਿੱਥੇ ਚੱਲੇ ਹੋ ਬਾਪੂ ਜੀ?');

    // Re-import from Fountain
    const { draft: importedDraft } = importFromFountain(fountainText);
    const scenes = extractScenes(importedDraft);
    expect(scenes).toHaveLength(4);
    expect(scenes[0].headingText).toBe('EXT. VILLAGE ROAD - MORNING');
    expect(scenes[3].headingText).toBe('EXT. VILLAGE ROAD - MORNING (COPY)');
  });

  it('5. maintains Plain Text export parity after scene reordering', () => {
    const project = setupProjectWithScenes();
    const draft = getActiveDraft(project);

    const reordered = reorderScenesInDraft(draft, 's3', 's1', 'before');
    const plainText = exportToPlainText(reordered, project.metadata);

    // Scene 3 should appear before Scene 1 in plain text export
    const posScene3 = plainText.indexOf('EXT. CANAL BANK - SUNSET');
    const posScene1 = plainText.indexOf('EXT. VILLAGE ROAD - MORNING');

    expect(posScene3).toBeGreaterThan(-1);
    expect(posScene1).toBeGreaterThan(-1);
    expect(posScene3).toBeLessThan(posScene1);
  });
});
