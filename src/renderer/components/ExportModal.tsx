/**
 * ExportModal.tsx - Screenplay Export Dialog (v2)
 * Implements Export Page v2 UI, Start/End page validation, empty-highlight guard,
 * inline password row, 2x2 Other formats grid, and stacked Scene Picker dialog.
 */

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  X,
  Lock,
  Eye,
  EyeOff,
  FileText,
  AtSign,
  Package,
  Database,
  Loader2,
} from 'lucide-react';
import { PaperSize, ScriptProject, ScreenplayBlock } from '../../types/screenplay';
import { useModalTransition } from '../hooks/useModalTransition';
import { useI18n } from '../context/I18nContext';
import { extractScenes } from '../../core/model/sceneManager';
import {
  resolveAndPaginateExportDocument,
  ResolvedExportDocument,
} from '../../core/export/exportPipeline';
import {
  getTitlePagePreviewMetrics,
  isValidTitleImageSource,
  resolveTitlePageModel,
} from '../../core/export/titlePageLayout';
import { IFontMetricsProvider } from '../../core/layout/fontMetrics';
import { PaginationResult, ScreenplayPage } from '../../core/layout/paginationEngine';
import { normalizeCharacterName } from '../../core/editor/contd';

export type ExportArea =
  | 'entire_script'
  | 'selected_pages'
  | 'selected_scenes'
  | 'highlighted_text'
  | 'character_sheet';

export interface ExportSceneItem {
  id: string;
  number: string;
  heading: string;
  fromPage: number;
  toPage: number;
  length: number;
}

export interface ScopedExportOptions {
  selectedSceneIds?: string[];
}

export interface ExportPdfOptions {
  paperSize: PaperSize;
  includeTitlePage: boolean;
  exportArea: ExportArea;
  pageRange?: { from: number; to: number };
  selectedSceneIds?: string[];
  highlightedBlocks?: ScreenplayBlock[];
  password?: string;
  preserveCharacterHighlights?: boolean;
  resolvedExport?: ResolvedExportDocument;
}

interface ExportModalProps {
  isOpen: boolean;
  onClose: () => void;
  project: ScriptProject;
  currentPaperSize: PaperSize;
  totalPages?: number;
  highlightedBlocks?: ScreenplayBlock[] | null;
  scenes?: ExportSceneItem[];
  enableOriginalPageRef?: boolean;
  fontMetricsProvider?: IFontMetricsProvider;
  onBackToScript?: () => void;
  onExportPdf: (options: ExportPdfOptions) => void | Promise<void>;
  onExportText: (options?: ScopedExportOptions) => void | Promise<void>;
  onExportFountain: (options?: ScopedExportOptions) => void | Promise<void>;
  onExportNativeProject: (options?: ScopedExportOptions) => void | Promise<void>;
  onExportDatabaseBackup?: () => void | Promise<void>;
}

function plural(n: number, singular: string, pluralForm: string): string {
  return `${n} ${n === 1 ? singular : pluralForm}`;
}

function sanitizePageDigits(raw: string): string {
  return raw.replace(/\D/g, '').slice(0, 4).replace(/^0+(?=\d)/, '');
}

function validateStartEnd(
  startStr: string,
  endStr: string,
  maxPage: number
): { ok: boolean; count: number; msg: string; field: 'start' | 'end' | null } {
  if (startStr === '' || endStr === '') {
    return {
      ok: false,
      count: 0,
      msg: 'Enter a start page and an end page.',
      field: startStr === '' ? 'start' : 'end',
    };
  }
  const a = Number(startStr);
  const b = Number(endStr);
  if (a < 1 || a > maxPage) {
    return {
      ok: false,
      count: 0,
      msg: `This script has ${plural(maxPage, 'page', 'pages')}.`,
      field: 'start',
    };
  }
  if (b < 1 || b > maxPage) {
    return {
      ok: false,
      count: 0,
      msg: `This script has ${plural(maxPage, 'page', 'pages')}.`,
      field: 'end',
    };
  }
  if (a > b) {
    return {
      ok: false,
      count: 0,
      msg: 'Start page can’t be after end page.',
      field: 'start',
    };
  }
  return { ok: true, count: b - a + 1, msg: '', field: null };
}

function getFocusableElements(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return Array.from(
    container.querySelectorAll<HTMLElement>(
      'button, input, [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => {
    if ((el as HTMLButtonElement | HTMLInputElement).disabled) return false;
    if (el.closest('[hidden]')) return false;
    // In jsdom getClientRects() may be empty, so only filter hidden attributes / disabled
    return true;
  });
}

export const ExportModal: React.FC<ExportModalProps> = ({
  isOpen,
  onClose,
  project,
  currentPaperSize,
  totalPages = 1,
  highlightedBlocks = null,
  scenes: scenesProp,
  enableOriginalPageRef = false,
  fontMetricsProvider,
  onBackToScript,
  onExportPdf,
  onExportText,
  onExportFountain,
  onExportNativeProject,
  onExportDatabaseBackup,
}) => {
  const { t } = useI18n();
  const [fullPaginationResult, setFullPaginationResult] = useState<PaginationResult | null>(null);
  const [resolvedExport, setResolvedExport] = useState<ResolvedExportDocument | null>(null);
  const [paginationError, setPaginationError] = useState<string | null>(null);
  const [titleImageError, setTitleImageError] = useState<boolean>(false);

  const safeTotalPages = Math.max(
    1,
    fullPaginationResult?.totalPages ??
      (resolvedExport?.paginationResult ? resolvedExport.totalPages : totalPages)
  );

  const [paperSize, setPaperSize] = useState<PaperSize>(currentPaperSize);
  const [includeTitlePage, setIncludeTitlePage] = useState(true);
  const [exportArea, setExportArea] = useState<ExportArea>('entire_script');
  const [startPage, setStartPage] = useState<string>('1');
  const [endPage, setEndPage] = useState<string>(String(safeTotalPages));
  const [rangeTouched, setRangeTouched] = useState<boolean>(false);
  const [rangeSubmitted, setRangeSubmitted] = useState<boolean>(false);

  const [selectedSceneIds, setSelectedSceneIds] = useState<string[]>([]);
  const [askedScenes, setAskedScenes] = useState<boolean>(false);
  const [pickerOpen, setPickerOpen] = useState<boolean>(false);
  const [draftSceneSel, setDraftSceneSel] = useState<Record<string, boolean>>({});
  const [sceneQuery, setSceneQuery] = useState<string>('');
  const [sceneAnchor, setSceneAnchor] = useState<number>(-1);
  const [focusedRowIndex, setFocusedRowIndex] = useState<number>(0);

  const [originalPageRef, setOriginalPageRef] = useState<boolean>(false);
  const [isPasswordProtected, setIsPasswordProtected] = useState<boolean>(false);
  const [password, setPassword] = useState<string>('');
  const [passwordError, setPasswordError] = useState<string>('');
  const [showPassword, setShowPassword] = useState<boolean>(false);
  const [preserveCharacterHighlights, setPreserveCharacterHighlights] = useState<boolean>(() =>
    Boolean(project?.settings?.highlightCharacters?.enabled)
  );
  const [isExporting, setIsExporting] = useState(false);
  const [footStatus, setFootStatus] = useState<{ type: 'idle' | 'ok' | 'err'; text?: string }>({
    type: 'idle',
  });

  // Custom dropdown state
  const [menuOpen, setMenuOpen] = useState(false);
  const [activeOptionIndex, setActiveOptionIndex] = useState(0);

  const dialogRef = useRef<HTMLDivElement>(null);
  const pickerDialogRef = useRef<HTMLDivElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const startInputRef = useRef<HTMLInputElement>(null);
  const endInputRef = useRef<HTMLInputElement>(null);
  const passwordInputRef = useRef<HTMLInputElement>(null);
  const sceneBtnRef = useRef<HTMLButtonElement>(null);
  const pickerSearchRef = useRef<HTMLInputElement>(null);
  const pickerRowRefs = useRef<(HTMLLIElement | null)[]>([]);
  const scrimDownRef = useRef(false);
  const pickerScrimDownRef = useRef(false);
  const returnFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setPaperSize(currentPaperSize);
  }, [currentPaperSize]);

  useEffect(() => {
    const rawImg = project?.metadata?.titleImageUrl?.trim();
    if (rawImg && !isValidTitleImageSource(rawImg)) {
      setTitleImageError(true);
    } else {
      setTitleImageError(false);
    }
  }, [isOpen, project?.metadata?.titleImageUrl]);

  useEffect(() => {
    if (isOpen) {
      returnFocusRef.current = document.activeElement as HTMLElement | null;
      setExportArea('entire_script');
      setStartPage('1');
      setEndPage(String(safeTotalPages));
      setRangeTouched(false);
      setRangeSubmitted(false);
      setSelectedSceneIds([]);
      setAskedScenes(false);
      setPickerOpen(false);
      setOriginalPageRef(false);
      setIsPasswordProtected(false);
      setPassword('');
      setPasswordError('');
      setShowPassword(false);
      setPreserveCharacterHighlights(Boolean(project?.settings?.highlightCharacters?.enabled));
      setMenuOpen(false);
      setActiveOptionIndex(0);
      setIsExporting(false);
      setFootStatus({ type: 'idle' });
      setTimeout(() => triggerRef.current?.focus(), 20);
    }
  }, [isOpen, safeTotalPages, project?.settings?.highlightCharacters?.enabled]);

  const handleClose = useCallback(() => {
    setPickerOpen(false);
    setMenuOpen(false);
    onClose();
    const prev = returnFocusRef.current;
    if (prev && typeof prev.focus === 'function') {
      setTimeout(() => prev.focus(), 0);
    }
  }, [onClose]);

  // Close dropdown on outside mousedown
  useEffect(() => {
    if (!menuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [menuOpen]);

  // Escape key: close topmost layer (picker -> listbox -> export dialog)
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (pickerOpen) {
          setPickerOpen(false);
          setTimeout(() => sceneBtnRef.current?.focus(), 0);
        } else if (menuOpen) {
          setMenuOpen(false);
          triggerRef.current?.focus();
        } else {
          handleClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, pickerOpen, menuOpen, handleClose]);

  const { mounted, scrimClassName } = useModalTransition(isOpen);

  const activeDraft = useMemo(
    () => project?.drafts?.find((d) => d.id === project.activeDraftId) || project?.drafts?.[0],
    [project]
  );

  const projectId = project?.id;
  const activeDraftId = activeDraft?.id;

  // Clear committed and temporary scene selection if project or active draft identity changes
  useEffect(() => {
    setSelectedSceneIds([]);
    setDraftSceneSel({});
    setSceneQuery('');
    setSceneAnchor(-1);
    setFocusedRowIndex(0);
    setAskedScenes(false);
    setPickerOpen(false);
  }, [projectId, activeDraftId]);

  // Shared renderer-side pagination for both Export Preview and Final PDF
  useEffect(() => {
    if (!isOpen || !project) {
      setFullPaginationResult(null);
      setResolvedExport(null);
      setPaginationError(null);
      return;
    }

    let cancelled = false;
    setPaginationError(null);

    const runPagination = async () => {
      try {
        // 1. Always keep full-script pagination for the active paperSize so scenes & page ranges stay accurate
        const fullRes = await resolveAndPaginateExportDocument({
          project,
          paperSize,
          exportArea: 'entire_script',
          includeTitlePage,
          preserveCharacterHighlights,
          fontMetricsProvider,
        });
        if (cancelled) return;
        setFullPaginationResult(fullRes.paginationResult);

        // 2. Resolve the exact export area (or reuse fullRes if entire_script / selected_pages)
        let activeRes: ResolvedExportDocument;
        if (exportArea === 'entire_script') {
          activeRes = fullRes;
        } else if (exportArea === 'selected_pages') {
          activeRes = {
            ...fullRes,
            exportArea: 'selected_pages',
            includeTitlePage: false,
          };
        } else {
          activeRes = await resolveAndPaginateExportDocument({
            project,
            paperSize,
            exportArea,
            includeTitlePage,
            preserveCharacterHighlights,
            selectedSceneIds,
            highlightedBlocks: highlightedBlocks || undefined,
            fontMetricsProvider,
          });
        }
        if (cancelled) return;
        setResolvedExport(activeRes);
        setPaginationError(null);
      } catch (err) {
        if (cancelled) return;
        const message =
          err instanceof Error
            ? err.message
            : 'Unable to calculate accurate font metrics for PDF export.';
        setResolvedExport(null);
        setPaginationError(message);
      }
    };

    void runPagination();
    return () => {
      cancelled = true;
    };
  }, [
    isOpen,
    project,
    paperSize,
    exportArea,
    includeTitlePage,
    preserveCharacterHighlights,
    selectedSceneIds,
    highlightedBlocks,
    fontMetricsProvider,
  ]);

  // Keep endPage synced when paperSize changes and fullPaginationResult updates
  useEffect(() => {
    if (!isOpen) return;
    if (fullPaginationResult) {
      const maxPages = Math.max(1, fullPaginationResult.totalPages);
      setEndPage((prev) => {
        const prevNum = Number(prev);
        if (!prev || prevNum > maxPages) return String(maxPages);
        return prev;
      });
    }
  }, [isOpen, paperSize, fullPaginationResult]);

  // Real scenes from prop or project activeDraft (using real PaginationResult blockPageMap when available)
  const scenes: ExportSceneItem[] = useMemo(() => {
    if (scenesProp) return scenesProp;
    if (!activeDraft) return [];
    const extracted = extractScenes(activeDraft);
    const totalBlocks = Math.max(1, activeDraft.blocks?.length || 1);
    const blockPageMap = fullPaginationResult?.blockPageMap;

    return extracted.map((sc) => {
      if (blockPageMap && activeDraft.blocks) {
        let minPage = Infinity;
        let maxPage = 0;
        for (let idx = sc.startIndex; idx < sc.endIndex; idx++) {
          const blk = activeDraft.blocks[idx];
          if (!blk) continue;
          const pagesForBlk = blockPageMap.get(blk.id);
          if (pagesForBlk && pagesForBlk.length > 0) {
            for (const p of pagesForBlk) {
              if (p < minPage) minPage = p;
              if (p > maxPage) maxPage = p;
            }
          }
        }
        if (minPage !== Infinity && maxPage > 0) {
          return {
            id: sc.id,
            number: String(sc.sceneNumber),
            heading: sc.headingText,
            fromPage: minPage,
            toPage: maxPage,
            length: Math.max(1, maxPage - minPage + 1),
          };
        }
      }

      const fromPage = Math.max(
        1,
        Math.min(safeTotalPages, Math.floor((sc.startIndex / totalBlocks) * safeTotalPages) + 1)
      );
      const toPage = Math.max(
        fromPage,
        Math.min(safeTotalPages, Math.floor((Math.max(sc.startIndex, sc.endIndex - 1) / totalBlocks) * safeTotalPages) + 1)
      );
      return {
        id: sc.id,
        number: String(sc.sceneNumber),
        heading: sc.headingText,
        fromPage,
        toPage,
        length: Math.max(0.5, toPage - fromPage + 1),
      };
    });
  }, [scenesProp, activeDraft, safeTotalPages, fullPaginationResult]);

  const hasSelectedText = Boolean(
    highlightedBlocks &&
      highlightedBlocks.length > 0 &&
      highlightedBlocks.some((b) => b.text && b.text.trim().length > 0)
  );

  const highlightPassageCount = useMemo(() => {
    if (!hasSelectedText || !highlightedBlocks) return 0;
    return highlightedBlocks.filter((b) => b.text && b.text.trim().length > 0).length;
  }, [hasSelectedText, highlightedBlocks]);

  const highlightPageCount = useMemo(() => {
    if (!hasSelectedText || !highlightedBlocks) return 0;
    if (exportArea === 'highlighted_text' && resolvedExport?.paginationResult) {
      return Math.max(1, resolvedExport.totalPages);
    }
    return 1;
  }, [hasSelectedText, highlightedBlocks, exportArea, resolvedExport]);

  const characterStats = useMemo(() => {
    const counts = new Map<string, number>();
    if (activeDraft?.blocks) {
      let lastChar = '';
      for (const b of activeDraft.blocks) {
        if (b.type === 'character') {
          lastChar = b.text.replace(/\s*\(.*?\)\s*/g, '').trim();
          if (lastChar) counts.set(lastChar, counts.get(lastChar) || 0);
        } else if (b.type === 'dialogue' && lastChar) {
          counts.set(lastChar, (counts.get(lastChar) || 0) + 1);
        }
      }
    }
    const list = Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6);
    const pages = Math.max(1, Math.ceil(Math.max(1, counts.size) / 30));
    return { list, pages };
  }, [activeDraft]);

  const rangeCheck = useMemo(
    () => validateStartEnd(startPage, endPage, safeTotalPages),
    [startPage, endPage, safeTotalPages]
  );

  const selectedSceneSet = useMemo(() => new Set(selectedSceneIds), [selectedSceneIds]);

  const selectedScenesList = useMemo(
    () => scenes.filter((s) => selectedSceneSet.has(s.id)),
    [scenes, selectedSceneSet]
  );

  const estimatedScenePages = useMemo(() => {
    if (!selectedScenesList.length) return 0;
    if (exportArea === 'selected_scenes' && resolvedExport?.paginationResult) {
      return Math.max(1, resolvedExport.totalPages);
    }
    const sum = selectedScenesList.reduce((acc, s) => acc + (s.length || 1), 0);
    return Math.max(1, Math.ceil(sum));
  }, [selectedScenesList, exportArea, resolvedExport]);

  const areaOptions: { value: ExportArea; label: string; meta: string; badgeMeta: string }[] =
    useMemo(
      () => [
        {
          value: 'entire_script',
          label: 'Entire script',
          meta: plural(safeTotalPages, 'page', 'pages'),
          badgeMeta: plural(safeTotalPages, 'page', 'pages'),
        },
        {
          value: 'selected_pages',
          label: 'Selected pages',
          meta:
            exportArea === 'selected_pages'
              ? rangeCheck.ok
                ? plural(rangeCheck.count, 'page', 'pages')
                : ''
              : 'Choose pages',
          badgeMeta: rangeCheck.ok ? plural(rangeCheck.count, 'page', 'pages') : '',
        },
        {
          value: 'selected_scenes',
          label: 'Selected scenes',
          meta: selectedScenesList.length
            ? `${selectedScenesList.length} of ${scenes.length}`
            : 'Choose scenes',
          badgeMeta: selectedScenesList.length
            ? `${selectedScenesList.length} of ${scenes.length}`
            : 'Choose scenes',
        },
        {
          value: 'highlighted_text',
          label: 'Highlighted text',
          meta: hasSelectedText ? plural(highlightPassageCount, 'passage', 'passages') : 'None yet',
          badgeMeta: hasSelectedText
            ? plural(highlightPassageCount, 'passage', 'passages')
            : 'None yet',
        },
        {
          value: 'character_sheet',
          label: 'Character sheet',
          meta: plural(characterStats.pages, 'page', 'pages'),
          badgeMeta: plural(characterStats.pages, 'page', 'pages'),
        },
      ],
      [
        safeTotalPages,
        exportArea,
        rangeCheck.ok,
        rangeCheck.count,
        selectedScenesList.length,
        scenes.length,
        hasSelectedText,
        highlightPassageCount,
        characterStats.pages,
      ]
    );

  const selectedAreaOption =
    areaOptions.find((o) => o.value === exportArea) || areaOptions[0];

  const previewBlocks = useMemo(() => {
    return (activeDraft?.blocks || []).filter((b) => b.text.trim().length > 0).slice(0, 6);
  }, [activeDraft]);

  const previewHighlightedBlockIds = useMemo(() => {
    const ids = new Set<string>();
    const hl = resolvedExport?.highlightCharacters;
    if (
      !resolvedExport?.preserveCharacterHighlights ||
      !hl?.enabled ||
      !hl.selectedCharacters?.length
    ) {
      return ids;
    }
    const selectedSet = new Set(hl.selectedCharacters.map((c) => c.toUpperCase().trim()));
    let currentSpeaker: string | null = null;
    for (const blk of resolvedExport.draft.blocks) {
      if (blk.type === 'scene_heading') {
        currentSpeaker = null;
      } else if (blk.type === 'character') {
        const charName = normalizeCharacterName(blk.text);
        if (charName && selectedSet.has(charName)) {
          currentSpeaker = charName;
          ids.add(blk.id);
        } else {
          currentSpeaker = null;
        }
      } else if (currentSpeaker && (blk.type === 'dialogue' || blk.type === 'parenthetical')) {
        ids.add(blk.id);
      } else {
        currentSpeaker = null;
      }
    }
    return ids;
  }, [resolvedExport]);

  const activePreviewPage: ScreenplayPage | null = useMemo(() => {
    const pages = resolvedExport?.paginationResult?.pages;
    if (!pages || pages.length === 0) return null;
    if (exportArea === 'selected_pages' && rangeCheck.ok) {
      const idx = Math.min(Math.max(0, Number(startPage) - 1), pages.length - 1);
      return pages[idx] || pages[0];
    }
    return pages[0];
  }, [resolvedExport, exportArea, rangeCheck.ok, startPage]);

  // Scene Picker filtered rows
  const visibleScenes = useMemo(() => {
    const q = sceneQuery.trim().toLowerCase();
    if (!q) return scenes;
    return scenes.filter((s) => `${s.number} ${s.heading}`.toLowerCase().includes(q));
  }, [scenes, sceneQuery]);

  const draftSelectedCount = useMemo(
    () => scenes.filter((s) => draftSceneSel[s.id]).length,
    [scenes, draftSceneSel]
  );

  const openPicker = useCallback(() => {
    const nextDraft: Record<string, boolean> = {};
    selectedSceneIds.forEach((id) => {
      nextDraft[id] = true;
    });
    setDraftSceneSel(nextDraft);
    setSceneQuery('');
    setSceneAnchor(-1);
    setFocusedRowIndex(0);
    setPickerOpen(true);
    setTimeout(() => {
      if (scenes.length > 0 && pickerRowRefs.current[0]) {
        pickerRowRefs.current[0]?.focus();
      } else {
        pickerSearchRef.current?.focus();
      }
    }, 30);
  }, [selectedSceneIds, scenes.length]);

  const closePicker = useCallback((commit: boolean) => {
    if (commit) {
      const orderedIds = scenes
        .filter((s) => draftSceneSel[s.id])
        .map((s) => s.id);
      setSelectedSceneIds(orderedIds);
      setAskedScenes(true);
    }
    setPickerOpen(false);
    setTimeout(() => sceneBtnRef.current?.focus(), 0);
  }, [scenes, draftSceneSel]);

  if (!mounted) return null;

  const isPartialArea =
    exportArea === 'selected_pages' ||
    exportArea === 'selected_scenes' ||
    exportArea === 'highlighted_text';

  const showOriginalPageRefOption = Boolean(enableOriginalPageRef) && isPartialArea;

  const blockedReason =
    exportArea === 'highlighted_text' && !hasSelectedText
      ? 'Highlight text in your script first.'
      : exportArea === 'selected_scenes' && selectedScenesList.length === 0
      ? 'Choose at least one scene.'
      : exportArea !== 'character_sheet' && paginationError
      ? paginationError
      : exportArea === 'entire_script' &&
        includeTitlePage &&
        project?.metadata?.titleImageUrl &&
        titleImageError
      ? 'Title page artwork failed to load. Replace or remove it before exporting.'
      : '';

  const isExportDisabled =
    isExporting ||
    Boolean(blockedReason);

  const previewView =
    exportArea === 'character_sheet'
      ? 'chars'
      : exportArea === 'highlighted_text'
      ? hasSelectedText
        ? 'mark'
        : 'markempty'
      : exportArea === 'selected_scenes'
      ? selectedScenesList.length > 0
        ? 'scenes'
        : 'sceneempty'
      : exportArea === 'entire_script' && includeTitlePage
      ? 'title'
      : 'script';

  const paperLabel = paperSize === 'a4' ? 'A4' : 'US Letter';
  let captionMain = `${paperLabel} · ${plural(safeTotalPages, 'page', 'pages')}`;
  if (exportArea === 'selected_pages') {
    captionMain = rangeCheck.ok
      ? `${paperLabel} · ${plural(rangeCheck.count, 'page', 'pages')}`
      : `${paperLabel} · check the range`;
  } else if (exportArea === 'selected_scenes') {
    captionMain =
      selectedScenesList.length > 0
        ? `${paperLabel} · ${plural(estimatedScenePages, 'page', 'pages')}`
        : `${paperLabel} · no scenes chosen`;
  } else if (exportArea === 'highlighted_text') {
    captionMain = hasSelectedText
      ? `${paperLabel} · ${plural(highlightPageCount, 'page', 'pages')}`
      : `${paperLabel} · nothing to export`;
  } else if (exportArea === 'character_sheet') {
    captionMain = `${paperLabel} · ${plural(characterStats.pages, 'page', 'pages')}`;
  }

  const safeTitle = (project?.title || 'Untitled Screenplay').trim() || 'Untitled Screenplay';
  let fileSuffix = '';
  if (!blockedReason) {
    if (exportArea === 'selected_pages' && rangeCheck.ok) {
      fileSuffix = ` (pages ${startPage}-${endPage})`;
    } else if (exportArea === 'selected_scenes') {
      fileSuffix = ' (selected scenes)';
    } else if (exportArea === 'highlighted_text') {
      fileSuffix = ' (highlights)';
    } else if (exportArea === 'character_sheet') {
      fileSuffix = ' (characters)';
    }
  }
  const displayFilename = `${safeTitle}${fileSuffix}.pdf`;

  const showRangeError = !rangeCheck.ok && (rangeTouched || rangeSubmitted);

  const selectOption = (idx: number) => {
    const opt = areaOptions[idx];
    if (!opt) return;
    setExportArea(opt.value);
    setRangeTouched(false);
    setRangeSubmitted(false);
    setMenuOpen(false);
    setFootStatus({ type: 'idle' });
    triggerRef.current?.focus();

    if (opt.value === 'selected_scenes' && selectedSceneIds.length === 0 && !askedScenes) {
      setAskedScenes(true);
      setTimeout(() => openPicker(), 60);
    } else if (opt.value === 'selected_pages') {
      setTimeout(() => {
        startInputRef.current?.focus();
        startInputRef.current?.select();
      }, 30);
    }
  };

  const handleComboKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>) => {
    const k = e.key;
    if (k === 'ArrowDown' || k === 'ArrowUp') {
      e.preventDefault();
      if (!menuOpen) {
        const cur = areaOptions.findIndex((o) => o.value === exportArea);
        setActiveOptionIndex(cur >= 0 ? cur : 0);
        setMenuOpen(true);
        return;
      }
      setActiveOptionIndex((prev) =>
        k === 'ArrowDown'
          ? (prev + 1) % areaOptions.length
          : (prev + areaOptions.length - 1) % areaOptions.length
      );
    } else if (k === 'Home' && menuOpen) {
      e.preventDefault();
      setActiveOptionIndex(0);
    } else if (k === 'End' && menuOpen) {
      e.preventDefault();
      setActiveOptionIndex(areaOptions.length - 1);
    } else if ((k === 'Enter' || k === ' ') && menuOpen) {
      e.preventDefault();
      selectOption(activeOptionIndex);
    } else if (k === 'Tab' && menuOpen) {
      setMenuOpen(false);
    } else if (k.length === 1 && /\S/.test(k)) {
      const hit = areaOptions.findIndex(
        (a) => a.label[0].toLowerCase() === k.toLowerCase()
      );
      if (hit > -1) {
        if (!menuOpen) setMenuOpen(true);
        setActiveOptionIndex(hit);
      }
    }
  };

  const handlePageKeyDown = (
    field: 'start' | 'end',
    e: React.KeyboardEvent<HTMLInputElement>
  ) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    const curVal = field === 'start' ? startPage : endPage;
    const base = parseInt(curVal, 10) || (field === 'start' ? 1 : safeTotalPages);
    const next = Math.min(safeTotalPages, Math.max(1, base + (e.key === 'ArrowUp' ? 1 : -1)));
    if (field === 'start') {
      setStartPage(String(next));
    } else {
      setEndPage(String(next));
    }
  };

  const handleBackToScriptClick = () => {
    handleClose();
    onBackToScript?.();
  };

  const handleExportPdfClick = async () => {
    if (isExporting) return;

    // Handler-level guard when blocked (empty highlights or zero scenes)
    if (blockedReason) {
      if (exportArea === 'selected_scenes') {
        openPicker();
      }
      return;
    }

    let ok = true;
    if (exportArea === 'selected_pages') {
      setRangeSubmitted(true);
      if (!rangeCheck.ok) {
        if (rangeCheck.field === 'start') {
          startInputRef.current?.focus();
        } else {
          endInputRef.current?.focus();
        }
        ok = false;
      }
    }

    if (isPasswordProtected && !password.trim()) {
      setPasswordError('Enter a password, or turn this off.');
      if (ok) {
        passwordInputRef.current?.focus();
      }
      ok = false;
    }

    if (!ok) return;

    setPasswordError('');
    setIsExporting(true);
    setFootStatus({ type: 'idle' });

    try {
      await onExportPdf({
        paperSize,
        includeTitlePage: exportArea === 'entire_script' ? includeTitlePage : false,
        exportArea,
        pageRange:
          exportArea === 'selected_pages'
            ? { from: Number(startPage), to: Number(endPage) }
            : undefined,
        selectedSceneIds:
          exportArea === 'selected_scenes'
            ? selectedScenesList.map((s) => s.id)
            : undefined,
        highlightedBlocks:
          exportArea === 'highlighted_text' ? highlightedBlocks || undefined : undefined,
        password: isPasswordProtected ? password : undefined,
        preserveCharacterHighlights,
        resolvedExport: resolvedExport || undefined,
      });
      setFootStatus({ type: 'ok', text: 'Exported PDF' });
    } catch {
      setFootStatus({
        type: 'err',
        text: 'Couldn’t export. Check disk space and try again.',
      });
    } finally {
      setIsExporting(false);
    }
  };

  // Focus trap handler for dialogs
  const handleDialogKeyDown = (
    container: HTMLElement | null,
    e: React.KeyboardEvent<HTMLDivElement>
  ) => {
    if (e.key !== 'Tab') return;
    const focusables = getFocusableElements(container);
    if (!focusables.length) return;
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  };

  // Scene Picker helpers
  const togglePickerRow = (idx: number, isShift: boolean) => {
    const row = visibleScenes[idx];
    if (!row) return;
    setDraftSceneSel((prev) => {
      const next = { ...prev };
      const nextVal = !prev[row.id];
      if (isShift && sceneAnchor > -1 && sceneAnchor < visibleScenes.length) {
        const a = Math.min(sceneAnchor, idx);
        const b = Math.max(sceneAnchor, idx);
        const anchorVal = Boolean(prev[visibleScenes[sceneAnchor].id]);
        for (let k = a; k <= b; k++) {
          next[visibleScenes[k].id] = anchorVal || nextVal;
        }
      } else {
        next[row.id] = nextVal;
        setSceneAnchor(idx);
      }
      return next;
    });
  };

  const selectAllVisible = (on: boolean) => {
    setDraftSceneSel((prev) => {
      const next = { ...prev };
      visibleScenes.forEach((s) => {
        next[s.id] = on;
      });
      return next;
    });
  };

  const focusPickerRow = (idx: number) => {
    if (!visibleScenes.length) return;
    const clamped = Math.max(0, Math.min(visibleScenes.length - 1, idx));
    setFocusedRowIndex(clamped);
    const el = pickerRowRefs.current[clamped];
    if (el) {
      el.focus();
      el.scrollIntoView?.({ block: 'nearest' });
    }
  };

  const handlePickerListKeyDown = (e: React.KeyboardEvent<HTMLUListElement>) => {
    if (!visibleScenes.length) return;
    const idx = pickerRowRefs.current.findIndex((el) => el === document.activeElement);
    const current = idx >= 0 ? idx : focusedRowIndex;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const nextIdx = Math.min(visibleScenes.length - 1, current + 1);
      if (e.shiftKey) {
        const curScene = visibleScenes[current];
        const nextScene = visibleScenes[nextIdx];
        if (sceneAnchor < 0) setSceneAnchor(current);
        setDraftSceneSel((prev) => ({
          ...prev,
          ...(curScene ? { [curScene.id]: true } : {}),
          ...(nextScene ? { [nextScene.id]: true } : {}),
        }));
      }
      focusPickerRow(nextIdx);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prevIdx = Math.max(0, current - 1);
      if (e.shiftKey) {
        const curScene = visibleScenes[current];
        const prevScene = visibleScenes[prevIdx];
        if (sceneAnchor < 0) setSceneAnchor(current);
        setDraftSceneSel((prev) => ({
          ...prev,
          ...(curScene ? { [curScene.id]: true } : {}),
          ...(prevScene ? { [prevScene.id]: true } : {}),
        }));
      }
      focusPickerRow(prevIdx);
    } else if (e.key === 'Home') {
      e.preventDefault();
      focusPickerRow(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      focusPickerRow(visibleScenes.length - 1);
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      togglePickerRow(current, false);
    } else if ((e.key === 'a' || e.key === 'A') && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      selectAllVisible(true);
    }
  };

  return (
    <>
      <div
        className={scrimClassName}
        id="export-scrim"
        onMouseDown={(e) => {
          scrimDownRef.current = e.target === e.currentTarget;
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget && scrimDownRef.current) handleClose();
        }}
      >
        <div
          ref={dialogRef}
          className="ds-dialog ex"
          role="dialog"
          aria-modal="true"
          aria-labelledby="dlg-title"
          onKeyDown={(e) => handleDialogKeyDown(dialogRef.current, e)}
        >
          {/* Header */}
          <div className="ds-dialog__header">
            <span id="dlg-title">{t('export.title')}</span>
            <button
              type="button"
              onClick={handleClose}
              className="ds-icon-btn"
              aria-label="Close"
              title="Close dialog (Escape)"
            >
              <X size={16} strokeWidth={1.5} />
            </button>
          </div>

          {/* Body: Live Stage + Form */}
          <div className="ex__body">
            {/* Left Stage */}
            <div className="ex__stage" aria-hidden="true">
              <div
                className="ex__sheet"
                style={
                  {
                    '--ar': paperSize === 'a4' ? '210 / 297' : '8.5 / 11',
                  } as React.CSSProperties
                }
              >
                <div className="ex__paper" key={previewView} data-swap="1">
                  <span className="ex-pref" hidden={!showOriginalPageRefOption || !originalPageRef}>
                    Script p. 1
                  </span>

                  {previewView === 'title' && (() => {
                    const titleModel = resolveTitlePageModel(project?.metadata, {
                      fallbackTitle: project?.title,
                      paperSize,
                    });
                    const titleMetrics = getTitlePagePreviewMetrics(
                      paperSize,
                      Boolean(titleModel.titleImageUrl && !titleImageError)
                    );
                    return (
                      <div
                        className="ex-pg ex-pg--title"
                        data-view="title"
                        data-testid="export-title-page-preview"
                        style={{ paddingTop: titleMetrics.topSpacerCqw }}
                      >
                        {titleModel.titleImageUrl && !titleImageError && (
                          <div className="ex-artwork-wrap">
                            <img
                              src={titleModel.titleImageUrl}
                              alt="Script Title Artwork"
                              className="ex-artwork"
                              style={{
                                maxWidth: titleMetrics.imageMaxWidthPct,
                                maxHeight: titleMetrics.imageMaxHeightCqw,
                              }}
                              onError={() => setTitleImageError(true)}
                            />
                          </div>
                        )}
                        {titleModel.titleImageUrl && titleImageError && (
                          <div className="ex-artwork-error" role="alert">
                            Title artwork failed to load
                          </div>
                        )}
                        <p className="ex-t" lang="pa">
                          {titleModel.title}
                        </p>
                        <p className="ex-by">{titleModel.creditLine}</p>
                        {titleModel.author && <p className="ex-au">{titleModel.author}</p>}
                        {(titleModel.rights || titleModel.contact) && (
                          <div className="ex-title-bottom">
                            {titleModel.rights && <p className="ex-rg">{titleModel.rights}</p>}
                            {titleModel.contact && <p className="ex-ct">{titleModel.contact}</p>}
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {(previewView === 'script' || previewView === 'scenes' || previewView === 'mark') && (
                    <div className="ex-pg" data-view={previewView}>
                      {paginationError ? (
                        <div className="ex-empty-paper" role="alert">
                          {paginationError}
                        </div>
                      ) : activePreviewPage ? (
                        <>
                          {activePreviewPage.hasHeader && (
                            <span className="ex-pn">
                              {activePreviewPage.headerText || `${activePreviewPage.pageNumber}.`}
                            </span>
                          )}
                          {activePreviewPage.slots.slice(0, 14).map((slot, idx) => {
                            if (slot.kind === 'blank_line') {
                              return <div key={`blank-${idx}`} style={{ height: '1.2em' }} />;
                            }
                            if (slot.kind === 'more') {
                              return (
                                <p key={`more-${idx}`} className="ex-ch">
                                  {slot.presentationText || '(MORE)'}
                                </p>
                              );
                            }
                            if (slot.kind === 'contd') {
                              return (
                                <p key={`contd-${idx}`} className="ex-ch" lang="pa">
                                  {slot.presentationText || ''}
                                </p>
                              );
                            }
                            const lineText = slot.line?.text ?? slot.presentationText ?? '';
                            const cls =
                              slot.blockType === 'scene_heading'
                                ? 'ex-sh'
                                : slot.blockType === 'character'
                                ? 'ex-ch'
                                : slot.blockType === 'dialogue'
                                ? 'ex-dl'
                                : 'ex-ac';
                            const isHl =
                              previewView === 'mark' ||
                              previewHighlightedBlockIds.has(slot.blockId);
                            return (
                              <p key={`${slot.blockId}-${slot.slotIndex}-${idx}`} lang="pa" className={cls}>
                                {isHl ? <mark>{lineText}</mark> : lineText}
                              </p>
                            );
                          })}
                        </>
                      ) : previewView === 'scenes' ? (
                        <>
                          <span className="ex-pn">1.</span>
                          {selectedScenesList.slice(0, 2).map((sc, idx) => (
                            <React.Fragment key={sc.id}>
                              <p
                                className="ex-sh"
                                lang="pa"
                                style={idx > 0 ? { marginTop: '3cqw' } : undefined}
                              >
                                <span className="ex-sn">{sc.number}</span> {sc.heading}
                              </p>
                              <p className="ex-ac" lang="pa">
                                {sc.toPage !== sc.fromPage
                                  ? `Pages ${sc.fromPage}–${sc.toPage}`
                                  : `Page ${sc.fromPage}`}
                              </p>
                            </React.Fragment>
                          ))}
                        </>
                      ) : previewView === 'mark' ? (
                        <>
                          <span className="ex-pn">1.</span>
                          {hasSelectedText &&
                            highlightedBlocks &&
                            highlightedBlocks.slice(0, 5).map((b) => (
                              <p
                                key={b.id}
                                lang="pa"
                                className={
                                  b.type === 'scene_heading'
                                    ? 'ex-sh'
                                    : b.type === 'character'
                                    ? 'ex-ch'
                                    : b.type === 'dialogue'
                                    ? 'ex-dl'
                                    : 'ex-ac'
                                }
                              >
                                <mark>{b.text}</mark>
                              </p>
                            ))}
                        </>
                      ) : (
                        <>
                          <span className="ex-pn">1.</span>
                          {previewBlocks.length > 0 ? (
                            previewBlocks.map((b) => (
                              <p
                                key={b.id}
                                lang="pa"
                                className={
                                  b.type === 'scene_heading'
                                    ? 'ex-sh'
                                    : b.type === 'character'
                                    ? 'ex-ch'
                                    : b.type === 'dialogue'
                                    ? 'ex-dl'
                                    : 'ex-ac'
                                }
                              >
                                {b.text}
                              </p>
                            ))
                          ) : (
                            <>
                              <p className="ex-sh" lang="pa">
                                INT. ਸਟੇਸ਼ਨ – ਰਾਤ
                              </p>
                              <p className="ex-ac" lang="pa">
                                ਪਲੇਟਫਾਰਮ ਸੁੰਨਾ ਹੈ। ਇੱਕ ਬੈਂਚ ’ਤੇ ਜੱਸੀ ਬੈਠੀ ਹੈ।
                              </p>
                              <p className="ex-ch" lang="pa">
                                ਜੱਸੀ
                              </p>
                              <p className="ex-dl" lang="pa">
                                ਗੱਡੀ ਅਜੇ ਨਹੀਂ ਆਈ?
                              </p>
                            </>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {previewView === 'sceneempty' && (
                    <div data-view="sceneempty">
                      <div className="ex-empty-paper">No scenes chosen</div>
                    </div>
                  )}

                  {previewView === 'markempty' && (
                    <div data-view="markempty">
                      <div className="ex-empty-paper">No highlighted text</div>
                    </div>
                  )}

                  {previewView === 'chars' && (
                    <div className="ex-pg ex-pg--chars" data-view="chars">
                      <h4>CHARACTERS</h4>
                      {characterStats.list.length > 0 ? (
                        characterStats.list.map(([name, count]) => (
                          <p className="ex-cr" lang="pa" key={name}>
                            <span>{name}</span>
                            <span>{count} lines</span>
                          </p>
                        ))
                      ) : (
                        <p className="ex-cr">
                          <span>No characters yet</span>
                          <span>0 lines</span>
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {isPasswordProtected && (
                <div className="ex__lock">
                  <Lock size={16} strokeWidth={1.5} />
                </div>
              )}

              <p className="ex__cap">
                <span className="ex__cap-main">{captionMain}</span>
                <span className="ex__cap-sub">Fonts embedded · nothing to install</span>
              </p>
            </div>

            {/* Right Form */}
            <div className="ex__form">
              <section className="ds-section ex-main">
                <h3 className="ds-section__title">Screenplay PDF</h3>

                {/* Custom Export Area Dropdown */}
                <div className="ex-field" ref={dropdownRef}>
                  <span className="ds-label" id="ex-area-l">
                    Export area
                  </span>
                  <div className="ds-dropdown">
                    <button
                      ref={triggerRef}
                      type="button"
                      className="ds-select ds-dropdown__trigger ex-combo"
                      role="combobox"
                      aria-haspopup="listbox"
                      aria-expanded={menuOpen}
                      aria-controls="ex-list"
                      aria-labelledby="ex-area-l ex-area-v"
                      aria-activedescendant={
                        menuOpen ? `ex-opt-${activeOptionIndex}` : undefined
                      }
                      onClick={() => {
                        const cur = areaOptions.findIndex((o) => o.value === exportArea);
                        setActiveOptionIndex(cur >= 0 ? cur : 0);
                        setMenuOpen((o) => !o);
                      }}
                      onKeyDown={handleComboKeyDown}
                    >
                      <span id="ex-area-v" className="ds-dropdown__value ex-combo__label">
                        {selectedAreaOption.label}
                      </span>
                      {selectedAreaOption.badgeMeta && (
                        <span className="ds-dropdown__meta ex-combo__meta">
                          {selectedAreaOption.badgeMeta}
                        </span>
                      )}
                    </button>

                    <div
                      className="ds-menu ds-dropdown__menu ex-list"
                      id="ex-list"
                      role="listbox"
                      aria-labelledby="ex-area-l"
                      hidden={!menuOpen}
                    >
                      {areaOptions.map((opt, idx) => (
                        <div
                          key={opt.value}
                          id={`ex-opt-${idx}`}
                          role="option"
                          aria-selected={exportArea === opt.value}
                          className={`ds-row ${activeOptionIndex === idx ? 'is-active' : ''}`}
                          onMouseDown={(e) => e.preventDefault()}
                          onMouseMove={() => setActiveOptionIndex(idx)}
                          onClick={() => selectOption(idx)}
                        >
                          <span className="ds-row__label">{opt.label}</span>
                          <span className="ds-row__meta">{opt.meta}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Reserved Area Slot */}
                <div className="ex-slot" aria-live="polite">
                  {exportArea === 'entire_script' && (
                    <p className="ds-help" data-slot="entire">
                      Every scene, in order. Includes the title page unless you turn it off below.
                    </p>
                  )}

                  {exportArea === 'selected_pages' && (
                    <div data-slot="pages">
                      <div className="ex-range">
                        <div className="ex-num">
                          <label className="ds-label" htmlFor="ex-start">
                            Start page
                          </label>
                          <input
                            ref={startInputRef}
                            className="ds-input"
                            id="ex-start"
                            inputMode="numeric"
                            autoComplete="off"
                            maxLength={4}
                            value={startPage}
                            aria-invalid={
                              showRangeError && rangeCheck.field === 'start' ? 'true' : undefined
                            }
                            aria-describedby="ex-range-e"
                            onFocus={(e) => {
                              const target = e.currentTarget;
                              setTimeout(() => target.select(), 0);
                            }}
                            onBlur={() => setRangeTouched(true)}
                            onKeyDown={(e) => handlePageKeyDown('start', e)}
                            onChange={(e) => setStartPage(sanitizePageDigits(e.target.value))}
                          />
                          <span className="ex-num__of">of {safeTotalPages}</span>
                        </div>

                        <div className="ex-num">
                          <label className="ds-label" htmlFor="ex-end">
                            End page
                          </label>
                          <input
                            ref={endInputRef}
                            className="ds-input"
                            id="ex-end"
                            inputMode="numeric"
                            autoComplete="off"
                            maxLength={4}
                            value={endPage}
                            aria-invalid={
                              showRangeError && rangeCheck.field === 'end' ? 'true' : undefined
                            }
                            aria-describedby="ex-range-e"
                            onFocus={(e) => {
                              const target = e.currentTarget;
                              setTimeout(() => target.select(), 0);
                            }}
                            onBlur={() => setRangeTouched(true)}
                            onKeyDown={(e) => handlePageKeyDown('end', e)}
                            onChange={(e) => setEndPage(sanitizePageDigits(e.target.value))}
                          />
                          <span className="ex-num__of">of {safeTotalPages}</span>
                        </div>
                      </div>
                      <p
                        className="ex-err"
                        id="ex-range-e"
                        role="alert"
                        hidden={!showRangeError}
                        style={{ marginTop: 'var(--space-2)' }}
                      >
                        {showRangeError ? rangeCheck.msg : ''}
                      </p>
                    </div>
                  )}

                  {exportArea === 'selected_scenes' && (
                    <div data-slot="scenes">
                      <button
                        ref={sceneBtnRef}
                        type="button"
                        className="ds-select ex-scenebtn"
                        aria-haspopup="dialog"
                        onClick={openPicker}
                      >
                        <span className="ex-scenebtn__label">
                          {selectedScenesList.length > 0
                            ? `${selectedScenesList.length} of ${scenes.length} scenes`
                            : 'No scenes chosen'}
                        </span>
                        <span className="ex-scenebtn__meta">
                          {selectedScenesList.length > 0 ? 'Change' : 'Choose…'}
                        </span>
                      </button>
                      <p
                        className="ds-help ex-scene-help"
                        style={{ marginTop: 'var(--space-2)' }}
                      >
                        {selectedScenesList.length > 0
                          ? 'Keeps your scene numbers; pages restart at 1. Also applies to Plain text, Fountain and Native project.'
                          : 'Pick the scenes to include. Your script is never changed.'}
                      </p>
                    </div>
                  )}

                  {exportArea === 'highlighted_text' && hasSelectedText && (
                    <p className="ds-help" data-slot="highlight-ok">
                      Only the highlighted passages are exported, in script order.
                    </p>
                  )}

                  {exportArea === 'highlighted_text' && !hasSelectedText && (
                    <div className="ex-note" data-slot="highlight-none" role="status">
                      <p className="ex-note__t">Nothing is highlighted yet</p>
                      <p className="ex-note__b">
                        Go back to your script, highlight the text you want to export, then open
                        Export again.
                        <button
                          type="button"
                          className="ex-link"
                          data-backtoscript
                          onClick={handleBackToScriptClick}
                        >
                          Back to script
                        </button>
                      </p>
                    </div>
                  )}

                  {exportArea === 'character_sheet' && (
                    <p className="ds-help" data-slot="characters">
                      One page listing every character with their line count.
                    </p>
                  )}
                </div>

                {/* Paper Size Segmented Control */}
                <div className="ex-field">
                  <span className="ds-label" id="ex-paper-l">
                    Paper size
                  </span>
                  <div className="ds-seg" role="radiogroup" aria-labelledby="ex-paper-l">
                    <button
                      type="button"
                      className="ds-seg__item"
                      role="radio"
                      aria-checked={paperSize === 'a4'}
                      tabIndex={paperSize === 'a4' ? 0 : -1}
                      onClick={() => setPaperSize('a4')}
                    >
                      A4 · 210 × 297 mm
                    </button>
                    <button
                      type="button"
                      className="ds-seg__item"
                      role="radio"
                      aria-checked={paperSize === 'letter'}
                      tabIndex={paperSize === 'letter' ? 0 : -1}
                      onClick={() => setPaperSize('letter')}
                    >
                      US Letter · 8.5 × 11 in
                    </button>
                  </div>
                </div>

                {/* Include Title Page (Entire script only) */}
                {exportArea === 'entire_script' && (
                  <div className="ex-opt ex-title-opt">
                    <label className="ds-check">
                      <input
                        type="checkbox"
                        id="ex-title"
                        checked={includeTitlePage}
                        onChange={(e) => setIncludeTitlePage(e.target.checked)}
                      />
                      <span className="ds-check__box" />
                      <span className="ex-opt__text">
                        <span>Include title page</span>
                        <span className="ex-opt__sub">
                          Title, author and contact on page one.
                        </span>
                      </span>
                    </label>
                  </div>
                )}

                {/* Show Original Page Numbers (Flagged off by default) */}
                {showOriginalPageRefOption && (
                  <div className="ex-opt ex-pref-opt">
                    <label className="ds-check">
                      <input
                        type="checkbox"
                        id="ex-pref"
                        checked={originalPageRef}
                        onChange={(e) => setOriginalPageRef(e.target.checked)}
                      />
                      <span className="ds-check__box" />
                      <span className="ex-opt__text">
                        <span>Show original page numbers</span>
                        <span className="ex-opt__sub">
                          Prints “Script p. 14” in the margin so you can find it in the full script.
                        </span>
                      </span>
                    </label>
                  </div>
                )}

                {/* Preserve Character Highlights (if enabled in project) */}
                {project?.settings?.highlightCharacters?.enabled && (
                  <div className="ex-opt">
                    <label className="ds-check">
                      <input
                        type="checkbox"
                        id="ex-preserve-hl"
                        checked={preserveCharacterHighlights}
                        onChange={(e) => setPreserveCharacterHighlights(e.target.checked)}
                      />
                      <span className="ds-check__box" />
                      <span className="ex-opt__text">
                        <span>Preserve character highlights</span>
                        <span className="ex-opt__sub">
                          Keep character colour highlights in the PDF.
                        </span>
                      </span>
                    </label>
                  </div>
                )}

                {/* Inline Password Row */}
                <div className="ex-opt ex-pwrow">
                  <label className="ds-check">
                    <input
                      type="checkbox"
                      id="ex-lock"
                      checked={isPasswordProtected}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setIsPasswordProtected(checked);
                        setPasswordError('');
                        if (!checked) {
                          setPassword('');
                        } else {
                          setTimeout(() => passwordInputRef.current?.focus(), 0);
                        }
                      }}
                    />
                    <span className="ds-check__box" />
                    <span className="ex-opt__text">
                      <span>Password-protect this PDF</span>
                      <span
                        className="ex-opt__sub"
                        id="ex-pw-sub"
                        role={passwordError ? 'alert' : undefined}
                        style={passwordError ? { color: 'var(--text-danger)' } : undefined}
                      >
                        {passwordError
                          ? passwordError
                          : isPasswordProtected
                          ? 'We can’t recover it. Keep a copy safe.'
                          : 'Anyone opening it will need the password.'}
                      </span>
                    </span>
                  </label>

                  <div className="ex-pw ex-pw-wrap" hidden={!isPasswordProtected}>
                    <input
                      ref={passwordInputRef}
                      className="ds-input"
                      id="ex-pw"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="Password"
                      aria-label="PDF password"
                      aria-invalid={passwordError ? 'true' : undefined}
                      aria-describedby="ex-pw-sub"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        if (passwordError && e.target.value.trim()) {
                          setPasswordError('');
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="ds-icon-btn ex-reveal"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      aria-pressed={showPassword}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setShowPassword((s) => !s)}
                    >
                      {showPassword ? (
                        <EyeOff size={16} strokeWidth={1.5} />
                      ) : (
                        <Eye size={16} strokeWidth={1.5} />
                      )}
                    </button>
                  </div>
                </div>
              </section>

              {/* Other Formats (Compact 2x2 Grid) */}
              <section className="ds-section ex-bottom">
                <h3 className="ds-section__title">{t('export.otherFormats')}</h3>
                <div className="ds-list ex-formats">
                  <button
                    type="button"
                    className="ds-row ds-row--two-line"
                    onClick={() => {
                      if (exportArea === 'selected_scenes') {
                        if (selectedScenesList.length === 0) {
                          openPicker();
                          return;
                        }
                        void onExportText({ selectedSceneIds: selectedScenesList.map((s) => s.id) });
                        return;
                      }
                      void onExportText();
                    }}
                  >
                    <FileText size={16} strokeWidth={1.5} className="ds-row__icon" />
                    <span className="ds-row__label">
                      <span>Plain text</span>
                      <span className="ds-row__sub">
                        {exportArea === 'selected_scenes' && selectedScenesList.length > 0
                          ? `${plural(selectedScenesList.length, 'scene', 'scenes')} · .txt`
                          : '.txt formatted screenplay'}
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    className="ds-row ds-row--two-line"
                    onClick={() => {
                      if (exportArea === 'selected_scenes') {
                        if (selectedScenesList.length === 0) {
                          openPicker();
                          return;
                        }
                        void onExportFountain({
                          selectedSceneIds: selectedScenesList.map((s) => s.id),
                        });
                        return;
                      }
                      void onExportFountain();
                    }}
                  >
                    <AtSign size={16} strokeWidth={1.5} className="ds-row__icon" />
                    <span className="ds-row__label">
                      <span>Fountain</span>
                      <span className="ds-row__sub">
                        {exportArea === 'selected_scenes' && selectedScenesList.length > 0
                          ? `${plural(selectedScenesList.length, 'scene', 'scenes')} · .fountain`
                          : '.fountain with @ cues'}
                      </span>
                    </span>
                  </button>

                  <button
                    type="button"
                    className="ds-row ds-row--two-line"
                    onClick={() => {
                      if (exportArea === 'selected_scenes') {
                        if (selectedScenesList.length === 0) {
                          openPicker();
                          return;
                        }
                        void onExportNativeProject({
                          selectedSceneIds: selectedScenesList.map((s) => s.id),
                        });
                        return;
                      }
                      void onExportNativeProject();
                    }}
                  >
                    <Package size={16} strokeWidth={1.5} className="ds-row__icon" />
                    <span className="ds-row__label">
                      <span>Native project</span>
                      <span className="ds-row__sub">
                        {exportArea === 'selected_scenes' && selectedScenesList.length > 0
                          ? `${plural(selectedScenesList.length, 'scene', 'scenes')} · .scriptproject`
                          : '.scriptproject bundle'}
                      </span>
                    </span>
                  </button>

                  {onExportDatabaseBackup && (
                    <button
                      type="button"
                      className="ds-row ds-row--two-line"
                      onClick={() => void onExportDatabaseBackup()}
                    >
                      <Database size={16} strokeWidth={1.5} className="ds-row__icon" />
                      <span className="ds-row__label">
                        <span>Full database backup</span>
                        <span className="ds-row__sub">
                          {exportArea === 'selected_scenes'
                            ? 'Always the full database'
                            : '.akharbackup archive'}
                        </span>
                      </span>
                    </button>
                  )}
                </div>
              </section>
            </div>
          </div>

          {/* Footer */}
          <footer className="ds-dialog__footer">
            <div
              className="ex__foot-note"
              role={paginationError && exportArea !== 'character_sheet' ? 'alert' : 'status'}
            >
              {blockedReason ? (
                <span>{blockedReason}</span>
              ) : footStatus.type === 'ok' ? (
                <span className="ex-ok">{footStatus.text}</span>
              ) : footStatus.type === 'err' ? (
                <span style={{ color: 'var(--text-danger)' }}>{footStatus.text}</span>
              ) : (
                <>
                  Saves as <b>{displayFilename}</b>
                </>
              )}
            </div>
            <button type="button" className="ds-btn ds-btn--lg" onClick={handleClose}>
              Cancel
            </button>
            <button
              type="button"
              className="ds-btn ds-btn--primary ds-btn--lg ex-go"
              aria-busy={isExporting}
              aria-disabled={isExportDisabled}
              onClick={() => void handleExportPdfClick()}
            >
              <Loader2 className="ex-spin" size={14} strokeWidth={1.75} />
              <span className="ex-go__label">
                {isExporting ? t('export.exporting') : t('export.exportPdf')}
              </span>
            </button>
          </footer>
        </div>
      </div>

      {/* Stacked Scene Picker Dialog */}
      {pickerOpen && (
        <div
          className="ds-scrim sp-scrim is-open"
          id="scene-scrim"
          onMouseDown={(e) => {
            pickerScrimDownRef.current = e.target === e.currentTarget;
          }}
          onClick={(e) => {
            if (e.target === e.currentTarget && pickerScrimDownRef.current) {
              closePicker(false);
            }
          }}
        >
          <div
            ref={pickerDialogRef}
            className="ds-dialog sp"
            role="dialog"
            aria-modal="true"
            aria-labelledby="sp-h"
            onKeyDown={(e) => handleDialogKeyDown(pickerDialogRef.current, e)}
          >
            <header className="ds-dialog__header">
              <h2 id="sp-h" style={{ margin: 0, font: 'inherit' }}>
                Select scenes
              </h2>
              <button
                type="button"
                className="ds-icon-btn"
                aria-label="Close"
                onClick={() => closePicker(false)}
              >
                <X size={16} strokeWidth={1.5} />
              </button>
            </header>

            <div className="sp__bar">
              <input
                ref={pickerSearchRef}
                className="ds-input sp__search"
                type="search"
                placeholder="Filter by number or heading"
                aria-label="Filter scenes"
                autoComplete="off"
                value={sceneQuery}
                onChange={(e) => {
                  setSceneQuery(e.target.value);
                  setSceneAnchor(-1);
                  setFocusedRowIndex(0);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'ArrowDown' && visibleScenes.length > 0) {
                    e.preventDefault();
                    focusPickerRow(0);
                  } else if (e.key === 'Escape' && sceneQuery) {
                    e.stopPropagation();
                    setSceneQuery('');
                  }
                }}
              />
              <button
                type="button"
                className="ds-btn ds-btn--quiet"
                data-sp="all"
                onClick={() => selectAllVisible(true)}
              >
                Select all
              </button>
              <button
                type="button"
                className="ds-btn ds-btn--quiet"
                data-sp="none"
                disabled={draftSelectedCount === 0}
                onClick={() => selectAllVisible(false)}
              >
                Clear
              </button>
            </div>

            <ul
              className="sp__list"
              role="listbox"
              aria-multiselectable="true"
              aria-label="Scenes"
              onKeyDown={handlePickerListKeyDown}
            >
              {visibleScenes.length === 0 ? (
                <li className="sp__none" role="presentation">
                  {scenes.length === 0
                    ? 'No scenes in this script yet.'
                    : `No scene matches “${sceneQuery}”.`}
                </li>
              ) : (
                visibleScenes.map((s, idx) => {
                  const isSelected = Boolean(draftSceneSel[s.id]);
                  const pageLabel =
                    s.toPage && s.toPage !== s.fromPage
                      ? `Pages ${s.fromPage}–${s.toPage}`
                      : `Page ${s.fromPage}`;
                  return (
                    <li
                      key={s.id}
                      ref={(el) => {
                        pickerRowRefs.current[idx] = el;
                      }}
                      className="sp-row ds-check"
                      role="option"
                      aria-selected={isSelected}
                      tabIndex={idx === focusedRowIndex ? 0 : -1}
                      onClick={(e) => {
                        e.preventDefault();
                        togglePickerRow(idx, e.shiftKey);
                        focusPickerRow(idx);
                      }}
                    >
                      <input
                        type="checkbox"
                        tabIndex={-1}
                        aria-hidden="true"
                        checked={isSelected}
                        readOnly
                      />
                      <span className="ds-check__box" />
                      <span className="sp-num">{s.number}</span>
                      <span className="sp-txt">
                        <span className="sp-h" lang="pa">
                          {s.heading}
                        </span>
                        <span className="sp-sub">{pageLabel}</span>
                      </span>
                    </li>
                  );
                })
              )}
            </ul>

            <footer className="ds-dialog__footer">
              <div className="sp__foot-note" role="status">
                <b>{draftSelectedCount}</b> of {scenes.length} selected
              </div>
              <button
                type="button"
                className="ds-btn ds-btn--lg"
                onClick={() => closePicker(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="ds-btn ds-btn--primary ds-btn--lg"
                data-sp="done"
                onClick={() => closePicker(true)}
              >
                Done
              </button>
            </footer>
          </div>
        </div>
      )}
    </>
  );
};
