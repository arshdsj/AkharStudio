export type VkbMode = 'normal' | 'shift' | 'alt';

export interface VkbMods {
  shift?: boolean;
  alt?: boolean;
  altgr?: boolean;
  caps?: boolean;
  ctrl?: boolean;
}

export interface VkbCharKey {
  t: 'char';
  id: string;
  h: string;
  hs?: string | null;
  n: [string, string];
  s: [string, string];
  a: [string, string] | null;
  w?: number;
}

export interface VkbFnKey {
  t: 'fn';
  id: string;
  w: number;
  label?: string;
  icon?: 'shift' | 'back' | 'enter' | 'left' | 'right' | 'up' | 'down' | 'x';
  mod?: 'shift' | 'alt' | 'altgr' | 'caps' | 'ctrl';
  al?: 'l' | 'r';
  aria?: string;
}

export interface VkbSpaceKey {
  t: 'space';
  id: string;
  w: number;
  aria?: string;
}

export type VkbKey = VkbCharKey | VkbFnKey | VkbSpaceKey;

export interface VkbLayout {
  rows: VkbKey[][];
}

export interface VkbMountOptions {
  layout: VkbLayout;
  lang?: 'pa' | 'hi';
  title?: string;
  mode?: VkbMode;
  mods?: VkbMods | null;
  showSecondary?: boolean;
  open?: boolean;
  modeLabels?: {
    status?: Partial<Record<VkbMode, string>>;
    close?: string;
  };
  onKey?: (info: { id: string; glyph: string | null; mode: VkbMode }) => void;
  onClose?: () => void;
}

export interface VkbInstance {
  el: HTMLElement;
  open: () => void;
  close: (done?: () => void) => void;
  setMode: (mode: VkbMode, mods?: VkbMods | null) => void;
  setMods: (mods: VkbMods | null) => void;
  press: (id: string) => void;
  release: (id: string) => void;
  setLayout: (layout: VkbLayout, lang?: 'pa' | 'hi') => void;
}

declare global {
  interface Window {
    VKB?: {
      mount: (root: HTMLElement, opts: VkbMountOptions) => VkbInstance;
    };
    Motion?: {
      open: (el: HTMLElement) => void;
      close: (el: HTMLElement, done?: () => void) => void;
      transition: (update: () => void) => unknown;
      reduced: () => boolean;
    };
  }
}

declare module '../components/vkb.js' {}
declare module './vkb.js' {}
declare module '../utils/motion.js' {}
