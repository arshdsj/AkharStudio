// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { SelectDropdown } from '../src/renderer/components/SelectDropdown';
import { HeaderRow2 } from '../src/renderer/components/HeaderRow2';
import { ScreenplayElementMenu } from '../src/renderer/components/ScreenplayElementMenu';
import { createDefaultProject } from '../src/core/model/ProjectModel';

describe('Standardised Design-System Dropdowns (Phase 3)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  describe('1. SelectDropdown Reusable Primitive', () => {
    const options = [
      { value: 'a', label: 'Option A', meta: '1' },
      { value: 'b', label: 'Option B', disabled: true },
      { value: 'c', label: 'Option C', meta: '3' },
    ];

    it('renders combobox/listbox semantics, selects via click, and closes on outside mousedown', () => {
      const onChange = vi.fn();
      render(
        <div>
          <button type="button">Outside</button>
          <SelectDropdown value="a" options={options} onChange={onChange} ariaLabel="Test Select" />
        </div>
      );

      const trigger = screen.getByRole('combobox', { name: 'Test Select' });
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(trigger).toHaveClass('ds-select', 'ds-dropdown__trigger');

      fireEvent.click(trigger);
      expect(trigger).toHaveAttribute('aria-expanded', 'true');

      const listbox = screen.getByRole('listbox', { name: 'Test Select' });
      expect(listbox).toHaveClass('ds-menu', 'ds-dropdown__menu');
      expect(listbox).toBeVisible();

      // Disabled option cannot be selected
      const optB = screen.getByRole('option', { name: /Option B/i });
      expect(optB).toHaveAttribute('aria-disabled', 'true');
      fireEvent.click(optB);
      expect(onChange).not.toHaveBeenCalled();

      // Enabled option selects and closes
      const optC = screen.getByRole('option', { name: /Option C/i });
      fireEvent.click(optC);
      expect(onChange).toHaveBeenCalledWith('c');
      expect(trigger).toHaveAttribute('aria-expanded', 'false');

      // Reopen and dismiss via outside mousedown
      fireEvent.click(trigger);
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      fireEvent.mouseDown(screen.getByRole('button', { name: 'Outside' }));
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
    });

    it('supports keyboard navigation, skips disabled options, and closes on Escape', () => {
      const onChange = vi.fn();
      render(<SelectDropdown value="a" options={options} onChange={onChange} ariaLabel="KB Select" />);

      const trigger = screen.getByRole('combobox', { name: 'KB Select' });
      trigger.focus();

      // ArrowDown opens menu
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
      expect(trigger).toHaveAttribute('aria-expanded', 'true');

      // ArrowDown skips disabled Option B -> lands on Option C
      fireEvent.keyDown(trigger, { key: 'ArrowDown' });
      fireEvent.keyDown(trigger, { key: 'Enter' });
      expect(onChange).toHaveBeenCalledWith('c');
      expect(trigger).toHaveAttribute('aria-expanded', 'false');

      // Reopen and press Escape -> closes and keeps focus on trigger
      fireEvent.keyDown(trigger, { key: ' ' });
      expect(trigger).toHaveAttribute('aria-expanded', 'true');
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(trigger).toHaveAttribute('aria-expanded', 'false');
      expect(document.activeElement).toBe(trigger);
    });
  });

  describe('2. HeaderRow2 Page Zoom Dropdown', () => {
    it('uses standardised SelectDropdown instead of native select and updates zoom', () => {
      const onZoomChange = vi.fn();
      const project = createDefaultProject();
      render(
        <HeaderRow2
          drafts={project.drafts}
          activeDraftId={project.activeDraftId}
          onSelectDraft={vi.fn()}
          onCreateDraft={vi.fn()}
          onDeleteDraft={vi.fn()}
          hasActiveProject={true}
          onToggleTitlePage={vi.fn()}
          zoom={100}
          onZoomChange={onZoomChange}
          sidebarOpen={true}
          onToggleSidebar={vi.fn()}
          onOpenExport={vi.fn()}
        />
      );

      const zoomTrigger = screen.getByRole('combobox', { name: 'Document Zoom' });
      expect(zoomTrigger).toHaveTextContent('100%');
      fireEvent.click(zoomTrigger);

      const opt125 = screen.getByRole('option', { name: '125%' });
      fireEvent.click(opt125);
      expect(onZoomChange).toHaveBeenCalledWith(125);
    });
  });

  describe('3. ScreenplayElementMenu Canonical Menu Styling', () => {
    it('renders .ds-menu and .ds-row items with aria-selected on active element', () => {
      render(
        <ScreenplayElementMenu
          isOpen={true}
          activeType="dialogue"
          onSelectType={vi.fn()}
          onClose={vi.fn()}
        />
      );

      const menu = screen.getByRole('menu', { name: 'Screenplay Elements' });
      expect(menu).toHaveClass('ds-menu');
      const items = screen.getAllByRole('menuitem');
      expect(items.length).toBeGreaterThan(0);
      for (const item of items) {
        expect(item).toHaveClass('ds-row');
      }
      const dialogueItem = screen.getByRole('menuitem', { name: /Dialogue/i });
      expect(dialogueItem).toHaveAttribute('aria-selected', 'true');
    });
  });
});
