import { useEffect, useRef } from 'react';

/**
 * Remote-control input for the TV interface.
 *
 * Keys arrive from two places: DOM key events (D-pad, OK, digits, and every
 * key of a desktop keyboard when developing with ?tv=1) and "tvKey" events the
 * native activity forwards (channel +/-, guide, info, Back, colour keys).
 * Both are turned into RemoteEvents and offered to a stack of handlers: the
 * most recently mounted handler gets the key first, and a modal one (every
 * overlay) swallows everything it does not use.
 */

export type RemoteKeyName =
  | 'up'
  | 'down'
  | 'left'
  | 'right'
  | 'ok'
  | 'okLong'
  | 'back'
  | 'channelUp'
  | 'channelDown'
  | 'guide'
  | 'info'
  | 'menu'
  | 'playPause'
  | 'stop'
  | 'rewind'
  | 'fastForward'
  | 'lastChannel'
  | 'red'
  | 'green'
  | 'yellow'
  | 'blue'
  | 'digit';

export interface RemoteEvent {
  key: RemoteKeyName;
  /** 0-9 when key === 'digit'. */
  digit?: number;
}

type Handler = (e: RemoteEvent) => boolean | void;
interface Entry {
  fn: Handler;
  modal: boolean;
}

const stack: Entry[] = [];

export function dispatchRemote(e: RemoteEvent): boolean {
  for (let i = stack.length - 1; i >= 0; i--) {
    const entry = stack[i];
    const handled = entry.fn(e) === true;
    if (handled || entry.modal) return handled;
  }
  return false;
}

/** Native key names (MainActivity.keyName) that map 1:1. */
const NATIVE_KEYS: Record<string, RemoteKeyName> = {
  back: 'back',
  channelUp: 'channelUp',
  channelDown: 'channelDown',
  guide: 'guide',
  info: 'info',
  menu: 'menu',
  playPause: 'playPause',
  stop: 'stop',
  rewind: 'rewind',
  fastForward: 'fastForward',
  lastChannel: 'lastChannel',
  red: 'red',
  green: 'green',
  yellow: 'yellow',
  blue: 'blue',
};

export function dispatchNativeKey(name: string): boolean {
  const key = NATIVE_KEYS[name];
  return key ? dispatchRemote({ key }) : false;
}

const DOM_KEYS: Record<string, RemoteKeyName> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  Escape: 'back',
  Backspace: 'back',
  BrowserBack: 'back',
  GoBack: 'back',
  PageUp: 'channelUp',
  PageDown: 'channelDown',
  ChannelUp: 'channelUp',
  ChannelDown: 'channelDown',
  g: 'guide',
  G: 'guide',
  i: 'info',
  I: 'info',
  m: 'menu',
  M: 'menu',
  ContextMenu: 'menu',
  MediaPlayPause: 'playPause',
  MediaStop: 'stop',
  MediaRewind: 'rewind',
  MediaFastForward: 'fastForward',
  ' ': 'playPause',
  l: 'lastChannel',
  L: 'lastChannel',
};

/** Keys that repeat while held (list scrolling); everything else fires once. */
const REPEATING: ReadonlySet<RemoteKeyName> = new Set(['up', 'down', 'left', 'right']);

const LONG_PRESS_MS = 600;

const isEditable = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);

/** Installs the DOM listeners once for the TV interface. Returns the cleanup. */
export function installRemote(): () => void {
  let okDown = false;
  let okLongFired = false;
  let okTimer: number | undefined;

  const onKeyDown = (e: KeyboardEvent) => {
    if (isEditable(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;

    if (e.key === 'Enter') {
      e.preventDefault();
      if (e.repeat || okDown) return;
      okDown = true;
      okLongFired = false;
      okTimer = window.setTimeout(() => {
        okLongFired = true;
        dispatchRemote({ key: 'okLong' });
      }, LONG_PRESS_MS);
      return;
    }

    if (/^[0-9]$/.test(e.key)) {
      e.preventDefault();
      if (!e.repeat) dispatchRemote({ key: 'digit', digit: Number(e.key) });
      return;
    }

    const key = DOM_KEYS[e.key];
    if (!key) return;
    e.preventDefault();
    if (e.repeat && !REPEATING.has(key)) return;
    dispatchRemote({ key });
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    window.clearTimeout(okTimer);
    if (okDown && !okLongFired) dispatchRemote({ key: 'ok' });
    okDown = false;
  };

  const onBlur = () => {
    window.clearTimeout(okTimer);
    okDown = false;
  };

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', onBlur);
  return () => {
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('blur', onBlur);
    window.clearTimeout(okTimer);
  };
}

/**
 * Registers a key handler while `active`. `modal` (default) means nothing below
 * this handler ever sees a key: overlays are modal, the plain "watching TV"
 * layer is not. Return true when the key was used.
 */
export function useRemote(handler: Handler, opts: { modal?: boolean; active?: boolean } = {}) {
  const { modal = true, active = true } = opts;
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!active) return;
    const entry: Entry = { fn: (e) => ref.current(e), modal };
    stack.push(entry);
    return () => {
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
    };
  }, [active, modal]);
}
