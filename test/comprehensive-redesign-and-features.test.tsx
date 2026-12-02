// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import crypto from 'crypto';

import { HumanVerificationService } from '../src/main/cloud/HumanVerificationService';
import { ExportModal } from '../src/renderer/components/ExportModal';
import { WelcomeScreen } from '../src/renderer/components/WelcomeScreen';
import { LeftFormattingToolbar } from '../src/renderer/components/LeftFormattingToolbar';
import { LeftSidebar } from '../src/renderer/components/LeftSidebar';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import {
  getProjectPagePosition,
  saveProjectPagePosition,
  resolveTargetBlockForRestoration,
} from '../src/renderer/utils/lastPageStorage';
import { defaultTransliterator } from '../src/core/transliteration/defaultEngine';
import { ScreenplayBlock } from '../src/types/screenplay';

function solveChallengeForTest(ch: ReturnType<HumanVerificationService['createChallenge']>): string {
  for (let n = 0; n <= ch.maxnumber; n++) {
    const h = crypto.createHash('sha256').update(`${ch.salt}${n}`).digest('hex');
    if (h === ch.challenge) {
      return Buffer.from(
        JSON.stringify({
          algorithm: ch.algorithm,
          challenge: ch.challenge,
          number: n,
          salt: ch.salt,
          signature: ch.signature,
          expiresAt: ch.expiresAt,
        })
      ).toString('base64');
    }
  }
  throw new Error('Could not solve test challenge');
}

describe('Comprehensive Redesign, Security, Persistence & Transliteration Suite', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  // =========================================================================
  // 1. HumanVerificationService Security
  // =========================================================================
  describe('1. HumanVerificationService (ALTCHA-compatible PoW)', () => {
    it('accepts a valid signed challenge solution and rejects replay (single-use)', () => {
      const svc = new HumanVerificationService({ hmacKey: 'test-secret-key', maxNumber: 1000 });
      const ch = svc.createChallenge();
      const token = solveChallengeForTest(ch);

      const first = svc.verifySolution({ humanToken: token, hp: '', elapsedMs: 2500 });
      expect(first.valid).toBe(true);

      // Reused token must be rejected
      const replay = svc.verifySolution({ humanToken: token, hp: '', elapsedMs: 2500 });
      expect(replay.valid).toBe(false);
      expect(replay.code).toBe('reused');
    });

    it('rejects missing, tampered, expired, honeypot, and too-fast submissions', () => {
      const svc = new HumanVerificationService({ hmacKey: 'test-secret-key', maxNumber: 1000 });
      const ch = svc.createChallenge();
      const token = solveChallengeForTest(ch);

      // Missing token
      expect(svc.verifySolution({ hp: '', elapsedMs: 3000 }).code).toBe('missing');

      // Honeypot filled
      expect(
        svc.verifySolution({ humanToken: token, hp: 'http://spam.bot', elapsedMs: 3000 }).code
      ).toBe('bot_detected');

      // Too fast or omitted elapsedMs
      expect(svc.verifySolution({ humanToken: token, hp: '', elapsedMs: 400 }).code).toBe(
        'bot_detected'
      );
      expect(svc.verifySolution({ humanToken: token, hp: '' }).code).toBe('bot_detected');

      // Tampered signature
      const decoded = JSON.parse(Buffer.from(token, 'base64').toString('utf8'));
      decoded.signature = '0'.repeat(64);
      const forgedToken = Buffer.from(JSON.stringify(decoded)).toString('base64');
      expect(svc.verifySolution({ humanToken: forgedToken, hp: '', elapsedMs: 3000 }).code).toBe(
        'invalid'
      );

      // Expired token
      const expiredPayload = { ...decoded, expiresAt: Date.now() - 1000 };
      const expiredToken = Buffer.from(JSON.stringify(expiredPayload)).toString('base64');
      expect(svc.verifySolution({ humanToken: expiredToken, hp: '', elapsedMs: 3000 }).code).toBe(
        'expired'
      );
    });
  });

  // =========================================================================
  // 2. ExportModal & Custom Dropdown Redesign
  // =========================================================================
  describe('2. ExportModal & Custom Dropdown', () => {
    it('renders live stage, custom listbox dropdown, keyboard navigation, and range/password validation', () => {
      const onExportPdf = vi.fn();
      const project = createDefaultProject();
      render(
        <ExportModal
          isOpen={true}
          onClose={vi.fn()}
          project={project}
          currentPaperSize="a4"
          totalPages={24}
          onExportPdf={onExportPdf}
          onExportText={vi.fn()}
          onExportFountain={vi.fn()}
          onExportNativeProject={vi.fn()}
        />
      );

      // Custom combobox trigger instead of native select
      const combo = screen.getByRole('combobox', { name: /Export area/i });
      expect(combo).toHaveAttribute('aria-expanded', 'false');

      // Open listbox
      fireEvent.click(combo);
      expect(combo).toHaveAttribute('aria-expanded', 'true');
      const listbox = screen.getByRole('listbox');
      expect(listbox).toBeVisible();

      // Select Selected pages
      const selectedOpt = screen.getByRole('option', { name: /Selected pages/i });
      fireEvent.click(selectedOpt);
      expect(combo).toHaveAttribute('aria-expanded', 'false');

      // Enter invalid range
      const startInput = screen.getByLabelText('Start page');
      const endInput = screen.getByLabelText('End page');
      fireEvent.change(startInput, { target: { value: '9' } });
      fireEvent.change(endInput, { target: { value: '99' } });
      fireEvent.click(screen.getByRole('button', { name: 'Export PDF' }));
      expect(screen.getByText(/This script has 24 pages\./i)).toBeInTheDocument();
      expect(onExportPdf).not.toHaveBeenCalled();

      // Enter valid range
      fireEvent.change(startInput, { target: { value: '3' } });
      fireEvent.change(endInput, { target: { value: '12' } });
      fireEvent.click(screen.getByRole('button', { name: 'Export PDF' }));
      expect(onExportPdf).toHaveBeenCalledWith(
        expect.objectContaining({
          exportArea: 'selected_pages',
          pageRange: { from: 3, to: 12 },
        })
      );
    });

    it('requires PDF password when password protection is enabled', () => {
      const onExportPdf = vi.fn();
      const project = createDefaultProject();
      render(
        <ExportModal
          isOpen={true}
          onClose={vi.fn()}
          project={project}
          currentPaperSize="letter"
          totalPages={5}
          onExportPdf={onExportPdf}
          onExportText={vi.fn()}
          onExportFountain={vi.fn()}
          onExportNativeProject={vi.fn()}
        />
      );

      fireEvent.click(screen.getByLabelText(/Password-protect this PDF/i));
      fireEvent.click(screen.getByRole('button', { name: 'Export PDF' }));
      expect(screen.getByText('Enter a password, or turn this off.')).toBeInTheDocument();
      expect(onExportPdf).not.toHaveBeenCalled();

      fireEvent.change(screen.getByLabelText('PDF password'), { target: { value: 'secret123' } });
      fireEvent.click(screen.getByRole('button', { name: 'Export PDF' }));
      expect(onExportPdf).toHaveBeenCalledWith(
        expect.objectContaining({ password: 'secret123' })
      );
    });
  });

  // =========================================================================
  // 3. WelcomeScreen Redesign
  // =========================================================================
  describe('3. WelcomeScreen Redesign', () => {
    it('renders sentence-case controls, proper plurals, thousands separators, and context menu', () => {
      const onOpenRecent = vi.fn();
      const onNew = vi.fn();
      render(
        <WelcomeScreen
          isOpen={true}
          logoMode="en"
          recentProjects={[
            {
              id: 'p1',
              title: 'Baba Balak Nath',
              source: 'database',
              pageCount: 1,
              wordCount: 5190,
              modifiedAt: new Date().toISOString(),
              lastOpenedAt: new Date().toISOString(),
            },
          ]}
          onNewDatabaseProject={onNew}
          onOpenExternalFile={vi.fn()}
          onOpenRecent={onOpenRecent}
          onRestoreBackup={vi.fn()}
          onDeleteProjectDirectly={vi.fn()}
        />
      );

      expect(screen.getByText('Today · 1 page')).toBeInTheDocument();
      expect(screen.getByText('1 screenplay')).toBeInTheDocument();
      expect(screen.getByText('5,190')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /New screenplay/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Open file…/i })).toBeInTheDocument();

      // Context menu via more button
      fireEvent.click(screen.getByLabelText('More actions for Baba Balak Nath'));
      expect(screen.getByRole('menuitem', { name: /Open screenplay/i })).toBeInTheDocument();
      expect(screen.getByRole('menuitem', { name: /Delete screenplay/i })).toBeInTheDocument();
    });
  });

  // =========================================================================
  // 4. LeftFormattingToolbar Visual Consistency & Character Highlight Cleanup
  // =========================================================================
  describe('4. LeftFormattingToolbar & Character Highlight Cleanup', () => {
    it('LeftFormattingToolbar uses .ds-palette without hardcoded #2e2e2e border', () => {
      const { container } = render(
        <LeftFormattingToolbar
          activeBlock={null}
          isTitleEditing={false}
          onApplyFormat={vi.fn()}
          onToggleCase={vi.fn()}
          onCopy={vi.fn()}
        />
      );
      const nav = container.querySelector('nav.left-formatting-toolbar');
      expect(nav).toHaveClass('ds-palette');
      expect(nav).toHaveClass('ds-rail');
      expect((nav as HTMLElement).style.border).toBe('');
      expect(container.querySelectorAll('[role="separator"]')).toHaveLength(0);
    });

    it('LeftSidebar opens Choose characters in side panel without any popup trigger', () => {
      const project = createDefaultProject();
      render(
        <LeftSidebar
          isOpen={true}
          onClose={vi.fn()}
          inputMode="pa"
          onToggleInputMode={vi.fn()}
          paperSize="a4"
          onPaperSizeChange={vi.fn()}
          contdSetting="none"
          onContdSettingChange={vi.fn()}
          draft={project.drafts[0]}
          theme="dark"
          onOpenHelp={vi.fn()}
          onOpenDiagnostics={vi.fn()}
          onOpenLibrary={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('tab', { name: 'Tools' }));
      fireEvent.click(screen.getByRole('button', { name: 'Choose characters' }));
      // Side panel character view renders inline with Back to Tools button
      expect(screen.getByRole('button', { name: /Back to Tools/i })).toBeInTheDocument();
    });

    it('enabling Highlight characters switch auto-opens character selection and preserves enabled on cancel', () => {
      const project = createDefaultProject();
      project.drafts[0].blocks = [
        { id: 'c1', type: 'character', text: 'HARPREET' },
        { id: 'd1', type: 'dialogue', text: 'Hello' },
      ];
      const onHighlightChange = vi.fn();
      render(
        <LeftSidebar
          isOpen={true}
          onClose={vi.fn()}
          inputMode="pa"
          onToggleInputMode={vi.fn()}
          paperSize="a4"
          onPaperSizeChange={vi.fn()}
          contdSetting="none"
          onContdSettingChange={vi.fn()}
          draft={project.drafts[0]}
          theme="dark"
          highlightCharactersSetting={{ enabled: false, color: '#fef08a', selectedCharacters: [] }}
          onHighlightCharactersSettingChange={onHighlightChange}
          onOpenHelp={vi.fn()}
          onOpenDiagnostics={vi.fn()}
          onOpenLibrary={vi.fn()}
        />
      );

      fireEvent.click(screen.getByRole('tab', { name: 'Tools' }));
      const toggle = screen.getByRole('switch', { name: /Highlight characters/i });
      fireEvent.click(toggle);

      expect(onHighlightChange).toHaveBeenCalledWith(
        expect.objectContaining({ enabled: true })
      );
      expect(screen.getByRole('button', { name: /Back to Tools/i })).toBeInTheDocument();
      expect(screen.getByLabelText('Find a character')).toBeInTheDocument();

      // Closing/cancelling without choosing must not disable Highlight characters
      fireEvent.click(screen.getByRole('button', { name: /Back to Tools/i }));
      expect(onHighlightChange).toHaveBeenCalledTimes(1);
    });
  });

  // =========================================================================
  // 5. Last-Opened Page Restoration Per Project
  // =========================================================================
  describe('5. Per-Project Last-Page Restoration', () => {
    const makeBlocks = (count: number): ScreenplayBlock[] =>
      Array.from({ length: count }, (_, i) => ({
        id: `blk-${i + 1}`,
        type: 'action',
        text: `Action block ${i + 1} with enough text to occupy lines on the screenplay page.`,
      }));

    it('persists independent page positions for Project A and Project B and restores them', () => {
      const blocksA = makeBlocks(120);
      const blocksB = makeBlocks(60);

      saveProjectPagePosition('proj-A', { blockId: 'blk-85', pageNumber: 5 });
      saveProjectPagePosition('proj-B', { blockId: 'blk-22', pageNumber: 2 });

      const savedA = getProjectPagePosition('proj-A');
      const savedB = getProjectPagePosition('proj-B');

      expect(savedA?.pageNumber).toBe(5);
      expect(savedB?.pageNumber).toBe(2);

      expect(resolveTargetBlockForRestoration(blocksA, savedA)?.id).toBe('blk-85');
      expect(resolveTargetBlockForRestoration(blocksB, savedB)?.id).toBe('blk-22');
    });

    it('falls back gracefully when saved block is deleted or draft is empty', () => {
      const blocks = makeBlocks(100).filter((b) => b.id !== 'blk-50');
      saveProjectPagePosition('proj-del', { blockId: 'blk-50', pageNumber: 3 });

      const resolved = resolveTargetBlockForRestoration(blocks, getProjectPagePosition('proj-del'));
      expect(resolved).not.toBeNull();
      expect(blocks.some((b) => b.id === resolved!.id)).toBe(true);

      // Empty blocks returns null without crashing
      expect(resolveTargetBlockForRestoration([], getProjectPagePosition('proj-del'))).toBeNull();

      // New project without saved position returns null (defaults to page 1)
      expect(resolveTargetBlockForRestoration(blocks, getProjectPagePosition('proj-new'))).toBeNull();
    });
  });

  // =========================================================================
  // 6. Punjabi Transliteration Mappings & Exact Candidate Ordering
  // =========================================================================
  describe('6. Punjabi Transliteration Mappings & Candidate Priority', () => {
    const topWords = (roman: string, limit = 10) =>
      defaultTransliterator.suggest(roman, limit);

    it('resolves ladua and laddua to ਲੱਡੂਆਂ first', () => {
      expect(topWords('ladua')[0]).toBe('ਲੱਡੂਆਂ');
      expect(topWords('laddua')[0]).toBe('ਲੱਡੂਆਂ');
    });

    it('ranks ladu as ਲੱਡੂ, ਲੜੂ, ਲੜੂੰ in exact priority order', () => {
      expect(topWords('ladu').slice(0, 3)).toEqual(['ਲੱਡੂ', 'ਲੜੂ', 'ਲੜੂੰ']);
    });

    it('resolves ladun to ਲੜੂੰ first', () => {
      expect(topWords('ladun')[0]).toBe('ਲੜੂੰ');
    });

    it('resolves khadu and khadhun to ਖੜ੍ਹੂੰ first', () => {
      expect(topWords('khadu')[0]).toBe('ਖੜ੍ਹੂੰ');
      expect(topWords('khadhun')[0]).toBe('ਖੜ੍ਹੂੰ');
    });

    it('includes ਦਬੇ, ਦੱਬੇ, ਡੱਬੇ for dabe in priority order', () => {
      expect(topWords('dabe').slice(0, 3)).toEqual(['ਦਬੇ', 'ਦੱਬੇ', 'ਡੱਬੇ']);
    });

    it('resolves khusi to ਖੁਸ਼ੀ first', () => {
      expect(topWords('khusi')[0]).toBe('ਖੁਸ਼ੀ');
    });

    it('ranks nu as ਨੂੰ, ਨੂ, ਨੁ, ਣੂ with bare consonant ਨ as the lowest-priority option', () => {
      const words = topWords('nu', 10);
      expect(words.slice(0, 4)).toEqual(['ਨੂੰ', 'ਨੂ', 'ਨੁ', 'ਣੂ']);
      const bareIdx = words.indexOf('ਨ');
      if (bareIdx !== -1) {
        expect(bareIdx).toBeGreaterThan(words.indexOf('ਣੂ'));
        expect(bareIdx).toBe(words.length - 1);
      }
    });

    it('ranks ohna with ਓਹਨਾਂ above ਓਹਨਾ', () => {
      const words = topWords('ohna');
      expect(words[0]).toBe('ਓਹਨਾਂ');
      expect(words.indexOf('ਓਹਨਾਂ')).toBeLessThan(words.indexOf('ਓਹਨਾ'));
    });

    it('ranks hai, banda, lala first for their respective inputs', () => {
      expect(topWords('hai')[0]).toBe('ਹੈ');
      expect(topWords('banda')[0]).toBe('ਬੰਦਾ');
      expect(topWords('lala')[0]).toBe('ਲਾਲਾ');
    });

    it('ranks diya in exact priority order ਦੀਆਂ, ਦੀਆ, ਦਿਆ, ਦੀਯਾ, ਡਿਆ', () => {
      expect(topWords('diya').slice(0, 5)).toEqual(['ਦੀਆਂ', 'ਦੀਆ', 'ਦਿਆ', 'ਦੀਯਾ', 'ਡਿਆ']);
    });

    it('ranks a as ਆਂ, ਐ, ਆ and an as ਆਂ first', () => {
      expect(topWords('a').slice(0, 3)).toEqual(['ਆਂ', 'ਐ', 'ਆ']);
      expect(topWords('an')[0]).toBe('ਆਂ');
    });
  });
});
