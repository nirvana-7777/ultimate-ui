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
  | 'leftLong'
  | 'rightLong'
  | 'downLong'
  | 'rewindLong'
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
  holds: () => readonly HoldKey[];
}

/** Keys that can have a long press. A screen lists the ones it wants (useRemote's `holds`). */
export type HoldKey = 'left' | 'right' | 'down' | 'rewind';

const stack: Entry[] = [];

/** Long Left opens this from every screen that lists 'left' in its holds. */
let longLeft: (() => void) | null = null;

export function useMainMenuShortcut(open: () => void) {
  useEffect(() => {
    longLeft = open;
    return () => {
      longLeft = null;
    };
  }, [open]);
}

export function dispatchRemote(e: RemoteEvent): boolean {
  if (e.key === 'leftLong') {
    longLeft?.();
    return true;
  }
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
  // Rewind arrives as two events (MainActivity), so that a long press can be told from a short one.
  if (name === 'rewindDown') {
    press('rewind', false);
    return true;
  }
  if (name === 'rewindUp') {
    release('rewind');
    return true;
  }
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

const topEntry = (): Entry | undefined => stack[stack.length - 1];

/** A pressed key whose short action waits for the release, because holding it means something else. */
let held: { key: HoldKey; timer: number; fired: boolean } | null = null;
/** The screen on which the last arrow press started: its repeats must not reach another one. */
let pressedOn: Entry | undefined;

function cancelHeld() {
  if (held) window.clearTimeout(held.timer);
  held = null;
}

function press(key: RemoteKeyName, repeat: boolean) {
  if (held) {
    if (held.key === key) return;
    // Another key while one is still down: the first one was a short press.
    release(held.key);
  }
  const top = topEntry();
  if (repeat) {
    if (REPEATING.has(key) && top === pressedOn) dispatchRemote({ key });
    return;
  }
  pressedOn = top;
  const hold = top?.holds().find((h) => h === key);
  if (!hold) {
    dispatchRemote({ key });
    return;
  }
  const state = { key: hold, fired: false, timer: 0 };
  state.timer = window.setTimeout(() => {
    state.fired = true;
    dispatchRemote({ key: `${hold}Long` });
  }, LONG_PRESS_MS);
  held = state;
}

function release(key: RemoteKeyName) {
  if (!held || held.key !== key) return;
  const { fired } = held;
  cancelHeld();
  if (!fired) dispatchRemote({ key });
}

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
    press(key, e.repeat);
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key !== 'Enter') {
      const key = DOM_KEYS[e.key];
      if (key) release(key);
      return;
    }
    e.preventDefault();
    window.clearTimeout(okTimer);
    if (okDown && !okLongFired) dispatchRemote({ key: 'ok' });
    okDown = false;
  };

  const onBlur = () => {
    window.clearTimeout(okTimer);
    okDown = false;
    cancelHeld();
  };

  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('keyup', onKeyUp, true);
  window.addEventListener('blur', onBlur);
  return () => {
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('blur', onBlur);
    window.clearTimeout(okTimer);
    cancelHeld();
  };
}

/**
 * Registers a key handler while `active`. `modal` (default) means nothing below
 * this handler ever sees a key: overlays are modal, the plain "watching TV"
 * layer is not. Return true when the key was used.
 */
export function useRemote(
  handler: Handler,
  opts: { modal?: boolean; active?: boolean; holds?: readonly HoldKey[] } = {}
) {
  const { modal = true, active = true, holds = [] } = opts;
  const holdsRef = useRef(holds);
  holdsRef.current = holds;
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!active) return;
    const entry: Entry = { fn: (e) => ref.current(e), modal, holds: () => holdsRef.current };
    stack.push(entry);
    return () => {
      const i = stack.indexOf(entry);
      if (i >= 0) stack.splice(i, 1);
    };
  }, [active, modal]);
}
