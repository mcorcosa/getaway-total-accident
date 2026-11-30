import { Rectangle } from '../vendor/pixi.mjs';
import { browseGarage, garageView, newGarageSelection } from './garage.mjs';
import { advanceLossClock, markLossHeadline } from './renderer.mjs';
import { startDrive } from './simulation.mjs';
import { vehicles } from './vehicles.mjs';
import { failureHeadline, showCard } from './pixi/card.mjs';
import { showDrive } from './pixi/drive.mjs';
import { showMenu } from './pixi/menu.mjs';
import { button, clamp, clear, colors, graphics, group, panel, text } from './pixi/primitives.mjs';

const menus = new Set(['home', 'garage', 'shop', 'daily']);
const dialogs = new Set(['briefing', 'pause', 'success', 'failure', 'bonus-briefing']);
const escapeAction = { driving: 'pause', pause: 'resume', briefing: 'home', 'bonus-briefing': 'cancel-bonus', failure: 'home', garage: 'home' };
const statusInput = new WeakMap();

function pointerPresses(refresh) {
  const held = new Map();

  function release(id) {
    const press = held.get(id);
    if (!press) return;
    held.delete(id);
    if (![...held.values()].some(other => other.control === press.control)) press.control.setPressed(false);
    refresh();
  }

  function clearHeld() {
    for (const { control } of held.values()) control.setPressed(false);
    if (held.size) {
      held.clear();
      refresh();
    }
  }

  return {
    bind(control, swipeThreshold = Infinity) {
      control.node.on('pointerdown', event => {
        if (event.button !== 0 || held.has(event.pointerId)) return;
        held.set(event.pointerId, { control, y: event.global.y, swipeThreshold });
        control.setPressed(true);
        refresh();
      });
      control.node.on('pointerupoutside', event => release(event.pointerId));
    },
    move(event) {
      const press = held.get(event.pointerId);
      if (!press) return;
      const { node } = press.control;
      const local = node.toLocal(event.global);
      if (Math.abs(event.global.y - press.y) >= press.swipeThreshold || !node.hitArea.contains(local.x, local.y)) {
        release(event.pointerId);
      }
    },
    release,
    clearHeld,
  };
}

export function statusScene(app, title, detail, fixtureLink, retry = false) {
  const { width, height } = app.screen;
  const previous = statusInput.get(app);
  previous?.events.abort();
  clear(app.stage);
  app.stage.eventMode = 'static';
  app.stage.hitArea = new Rectangle(0, 0, width, height);
  text(app.stage, title, 18, Math.min(height * .16, 72), {
    size: clamp(width * .061, 22, 37), width: width - 36, label: 'loading-title',
  });
  if (detail) text(app.stage, detail, 18, Math.min(height * .16, 72) + 81, {
    size: 15, width: Math.min(width - 36, 570), color: colors.faded,
  });
  if (fixtureLink || retry) {
    const x = 18;
    const y = height - 83;
    const w = Math.min(252, width - 36);
    const caption = retry ? 'Retry' : 'Open engineering fixture';
    const control = button(app.stage, [], {
      id: retry ? 'retry-startup' : 'open-fixture', name: caption, caption,
      primary: 'aqua', x, y, w, h: 44,
    });
    const ring = graphics(app.stage, 'fixture-focus').roundRect(x - 3, y - 3, w + 6, 50, 10)
      .stroke({ width: 2, color: colors.aqua });
    ring.visible = Boolean(previous?.focused);
    const events = new AbortController();
    const options = { signal: events.signal };
    const state = { events, focused: ring.visible };
    statusInput.set(app, state);
    function showFocus(focused) {
      state.focused = ring.visible = focused;
      app.render();
    }
    const open = () => retry ? location.reload() : location.assign('?fixture=1');
    const presses = pointerPresses(() => app.render());
    presses.bind(control);
    control.node.on('globalpointermove', presses.move);
    control.node.on('pointertap', open);
    app.canvas.addEventListener('pointerdown', () => { if (state.focused) showFocus(false); }, { ...options, capture: true });
    app.canvas.addEventListener('pointerleave', event => presses.release(event.pointerId), options);
    for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      window.addEventListener(name, event => presses.release(event.pointerId), { ...options, capture: true });
    }
    app.canvas.addEventListener('keydown', event => {
      if (event.code === 'Tab' && !state.focused) {
        event.preventDefault();
        showFocus(true);
      } else if (state.focused && (event.code === 'Enter' || event.code === 'Space')) {
        event.preventDefault();
        if (!event.repeat) open();
      }
    }, options);
    app.canvas.addEventListener('blur', () => {
      presses.clearHeld();
      showFocus(false);
    }, options);
    if (!previous) app.canvas.focus({ preventScroll: true });
  }
  app.render();
}

export function gameUI(app, content, textures, game, effects) {
  const { stage, canvas } = app;
  const storyCanvasLabel = canvas.getAttribute('aria-label');
  const { state } = game;
  const scroll = { offset: 0, min: null, max: null };
  const swipe = new Set();
  const drivingPointers = new Map();
  const presses = pointerPresses(effects.invalidate);
  let drag;
  let previous;
  let lastMission;
  let knownClear = -1;
  let map;
  let driveView;
  let controls;
  let focus = null;
  let focusRing;
  let keyboardFocus = false;
  let vehicleOpen = false;
  let garageSelection = newGarageSelection();
  let notice = '';
  let wasCleared = false;
  let staticDrive;
  let loss;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function holdingLoss() {
    return state.phase === 'failure' && Boolean(loss && !loss.complete);
  }

  function lossFrame() {
    const progress = reducedMotion.matches ? 1 : loss.progress;
    return { progress, headline: progress >= 1 && !loss.complete };
  }

  function suspendLoss() {
    if (holdingLoss()) loss.last = undefined;
  }

  function presented(now) {
    if (state.phase === 'driving') {
      driveView?.presented(document.hidden || document.activeElement !== canvas ? undefined : now);
    }
    if (!holdingLoss() || document.hidden) return;
    loss.last ??= now;
    if (lossFrame().headline) markLossHeadline(loss, now);
  }

  function advanceLoss(now) {
    if (!holdingLoss()) return;
    if (document.hidden) return suspendLoss();
    if (advanceLossClock(loss, now)) {
      loss.complete = true;
      show();
    } else draw(effects.input());
  }

  function focusCanvas() {
    if (document.activeElement !== canvas) canvas.focus({ preventScroll: true });
  }

  function drawFocus() {
    focusRing.clear();
    focusRing.visible = false;
    if (!keyboardFocus || document.activeElement !== canvas) return;
    const control = controls.find(item => item.id === focus);
    if (!control?.node.visible) return;
    const area = control.node.hitArea;
    const start = control.node.toGlobal({ x: 0, y: 0 });
    const end = control.node.toGlobal({ x: area.width, y: area.height });
    focusRing.visible = true;
    focusRing.roundRect(start.x - 2.5, start.y - 2.5, end.x - start.x + 5, end.y - start.y + 5, 10)
      .stroke({ color: colors.aqua, width: 2.5 });
  }

  function focusModality(keyboard) {
    if (keyboardFocus === keyboard) return;
    keyboardFocus = keyboard;
    if (focusRing) drawFocus();
    effects.invalidate();
  }

  function focusOn(id, reveal = false) {
    focus = id;
    const control = controls.find(item => item.id === id);
    if (reveal && control?.reveal && control.node.eventMode !== 'static') control.reveal();
    drawFocus();
    effects.invalidate();
  }

  function chooseVehicle(value) {
    vehicleOpen = false;
    effects.act('vehicle', value);
    focusOn('vehicle-picker');
  }

  function toggleVehicle() {
    vehicleOpen = !vehicleOpen;
    show(true);
    const option = vehicleOpen && controls.find(item => item.role === 'option' && item.selected);
    focusOn(option ? option.id : 'vehicle-picker');
  }

  function activate(control) {
    if (control?.enter) control.enter();
    else if (control?.action) effects.act(control.action, control.value);
  }

  function bindControl(control) {
    if (!control.enabled) return;
    const { node } = control;
    if (vehicleOpen && control.role !== 'option' && control.role !== 'combobox') {
      node.eventMode = 'none';
      return;
    }
    if (control.drive) {
      node.on('pointerdown', e => {
        if (e.button !== 0 || state.phase !== 'driving' || drivingPointers.has(e.pointerId)) return;
        if (control.touchOnly && e.pointerType !== 'touch') return;
        focusCanvas();
        effects.capture(e.pointerId);
        drivingPointers.set(e.pointerId, control.drive);
        draw(effects.input());
      });
    } else if (control.action || control.enter) {
      const swipeThreshold = map && control.action === 'open' ? 7 : state.phase === 'garage' && control.reveal ? 8 : Infinity;
      presses.bind(control, swipeThreshold);
      node.on('pointertap', e => {
        if (e.button !== 0 || swipe.delete(e.pointerId)) return;
        focusCanvas();
        activate(control);
      });
    }
  }

  function show(preserve = false) {
    const { phase, run } = state;
    if (phase !== previous && (phase === 'garage' || previous === 'garage')) {
      canvas.setAttribute('aria-label', phase === 'garage' ? 'Garage. Tab moves between game controls.' : storyCanvasLabel);
    }
    if (phase !== 'failure') loss = undefined;
    else if (loss?.failure !== state.failure || loss?.drive !== run.drive) {
      loss = { failure: state.failure, drive: run.drive, progress: 0, hold: 0 };
    }
    const locked = holdingLoss();
    const size = { width: app.screen.width, height: app.screen.height };
    if (run) {
      lastMission = run.mission.id;
      wasCleared ||= run.firstClear;
    }
    if (phase !== previous && phase !== 'briefing') vehicleOpen = false;
    presses.clearHeld();
    clear(stage);
    stage.eventMode = locked ? 'none' : 'static';
    stage.hitArea = new Rectangle(0, 0, size.width, size.height);
    controls = [];
    map = null;
    driveView = null;

    if (menus.has(phase)) {
      const root = group(stage, `menu:${phase}`);
      const garage = phase === 'garage' ? {
        view: garageView(state.progress, garageSelection), invalidate: effects.invalidate,
        browse(action, value) {
          const next = browseGarage(state.progress, garageSelection, action, value);
          if (next === garageSelection) return;
          garageSelection = next;
          show(true);
        },
      } : undefined;
      map = showMenu(root, textures, content, phase, state.progress, size, controls, scroll, garage);
    } else {
      if (phase !== 'briefing') {
        if (!run.drive && (!staticDrive || phase !== previous && previous === 'home')) {
          staticDrive = startDrive(run.mission, game.mapFor(run.mission.id), vehicles[run.vehicleId], run.damage);
        }
        const drive = run.drive ?? staticDrive;
        const base = group(stage, loss ? 'loss-scene' : 'drive-scene');
        const active = phase === 'driving';
        const touch = size.width < 680 || effects.hasTouchInput();
        let safeArea;
        if (touch) {
          const style = getComputedStyle(canvas);
          const inset = edge => parseFloat(style.getPropertyValue(`--drive-safe-${edge}`)) || 0;
          safeArea = { left: inset('left'), right: inset('right'), bottom: inset('bottom') };
        }
        const cinematic = loss && { title: failureHeadline(state.failure.reason), frame: lossFrame };
        driveView = showDrive(base, drive, size, active ? controls : null, { touch, safeArea, loss: cinematic });
        if (!active) base.eventMode = 'none';
      }
      if (dialogs.has(phase) && !locked) {
        const root = group(stage, `dialog:${phase}`);
        showCard(root, textures, content, game, size, controls, { vehicleOpen, toggleVehicle, chooseVehicle });
      }
    }

    controls.forEach(bindControl);
    const noticeLayer = group(stage, 'save-status');
    if (notice && !locked) {
      const width = Math.min(size.width - 16, 400);
      const x = size.width - width - 8;
      const copy = text(noticeLayer, notice, x + 10, 9, { size: 13, width: width - 20, label: 'save-notice' });
      const backing = panel(noticeLayer, x, 4, width, copy.height + 12, 0x231833, colors.gold, 7);
      noticeLayer.setChildIndex(backing, 0);
    }
    focusRing = graphics(stage, 'keyboard-focus');
    if (phase !== previous && !preserve) focus = null;
    if (phase === 'garage' && previous !== 'garage') focus = 'garage:story';
    if (phase === 'garage' && focus && !controls.some(item => item.enabled && item.id === focus)) {
      focus = `garage:tab:${garageSelection.tab}`;
    }
    if (phase === 'home' && previous === 'garage') focus = 'nav:garage';
    if (map) {
      const count = state.progress.cleared.length;
      const initial = knownClear < 0;
      const newlyCleared = wasCleared || (!initial && count > knownClear);
      const active = controls.find(item => item.status === 'play') ?? controls.filter(item => item.action === 'open').at(-1);
      if (initial || newlyCleared) {
        active?.reveal();
        if (newlyCleared) focus = count === content.chapter.missions.length ? 'story-map' : active?.id;
      } else if (!preserve && ['briefing', 'failure', 'pause', 'success'].includes(previous)) {
        focus = `mission:${lastMission}`;
      }
      knownClear = count;
      wasCleared = false;
    }
    if (!controls.some(item => item.id === focus)) focus = null;
    // Rebuilding Story on resize should keep the chosen viewport, even if its focused pin is offscreen.
    if (focus) focusOn(focus, !preserve || !map);
    previous = phase;
    if (phase === 'driving' || dialogs.has(phase)) focusCanvas();
    drawFocus();
    draw(effects.input());
    // Commit the new screen before subsequent pointer events can hit it.
    effects.present();
  }

  function draw(input) {
    driveView?.draw(input);
    effects.invalidate();
  }

  function visibleControls() {
    return controls.filter(item => {
      if (!item.enabled || item.touchOnly) return false;
      if (vehicleOpen) return item.role === 'option';
      return true;
    });
  }

  function scrollMapTo(offset) {
    if (!map?.position(offset)) return;
    drawFocus();
    effects.invalidate();
  }

  function key(event) {
    if (holdingLoss()) return true;
    const { code, repeat } = event;
    if (code === 'Escape' && vehicleOpen) {
      if (!repeat) toggleVehicle();
      return true;
    }
    if (code === 'Escape' && escapeAction[state.phase]) {
      if (!repeat) effects.act(escapeAction[state.phase]);
      return true;
    }
    const enabled = visibleControls();
    const current = enabled.findIndex(item => item.id === focus);
    const control = enabled[current];
    if (code === 'Tab') {
      if (!enabled.length) return false;
      focusModality(true);
      const change = event.shiftKey ? -1 : 1;
      const initial = event.shiftKey ? enabled.length - 1 : 0;
      if (!dialogs.has(state.phase) && current >= 0 && (current + change < 0 || current + change >= enabled.length)) {
        focusOn(null);
        return false;
      }
      const index = current < 0 ? initial : (current + change + enabled.length) % enabled.length;
      focusOn(enabled[index].id, true);
      return true;
    }
    if (vehicleOpen && ['ArrowUp', 'ArrowDown'].includes(code) && enabled.length) {
      focusModality(true);
      const next = (current + (code === 'ArrowUp' ? -1 : 1) + enabled.length) % enabled.length;
      focusOn(enabled[next].id);
      return true;
    }
    if (control?.role === 'tab' && ['ArrowLeft', 'ArrowRight'].includes(code)) {
      focusModality(true);
      const tabs = enabled.filter(item => item.role === 'tab');
      const i = tabs.indexOf(control);
      const tab = tabs[(i + (code === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length];
      focusOn(tab.id);
      if (state.phase === 'garage') activate(tab);
      return true;
    }
    if (map) {
      const { offset } = scroll;
      const page = app.screen.height * .7;
      const destinations = {
        ArrowUp: offset - 65, ArrowDown: offset + 65, PageUp: offset - page, PageDown: offset + page,
        Home: scroll.min, End: scroll.max,
      };
      if (Object.hasOwn(destinations, code)) {
        focusModality(true);
        scrollMapTo(destinations[code]);
        return true;
      }
    }
    if ((code === 'Space' || code === 'Enter') && control) {
      focusModality(true);
      if (control.drive && state.phase === 'driving') effects.press(code, control.drive, repeat);
      else if (!repeat) activate(control);
      return true;
    }
    return false;
  }

  stage.on('pointerdown', e => {
    swipe.delete(e.pointerId);
    if (map && !drag && e.button === 0 && e.global.y < app.screen.height - 58) {
      focusCanvas();
      drag = { start: e.global.y, last: e.global.y, id: e.pointerId };
      effects.capture(e.pointerId);
    }
  });
  stage.on('globalpointermove', e => {
    presses.move(e);
    if (!drag || drag.id !== e.pointerId) return;
    if (swipe.has(e.pointerId) || Math.abs(e.global.y - drag.start) >= 7) {
      swipe.add(e.pointerId);
      scrollMapTo(scroll.offset + (drag.last - e.global.y));
      drag.last = e.global.y;
    }
  });

  function release(id) {
    presses.release(id);
    if (drag?.id === id) drag = undefined;
    return drivingPointers.delete(id);
  }

  canvas.addEventListener('wheel', event => {
    if (!map || event.ctrlKey) return;
    event.preventDefault();
    const multiplier = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? app.screen.height : 1;
    scrollMapTo(scroll.offset + event.deltaY * multiplier);
  }, { passive: false });
  canvas.addEventListener('pointerdown', () => focusModality(false), { capture: true });
  canvas.addEventListener('pointerleave', event => presses.release(event.pointerId));
  canvas.addEventListener('focus', () => { if (focusRing) drawFocus(); effects.invalidate(); });
  canvas.addEventListener('blur', () => {
    presses.clearHeld();
    driveView?.presented?.();
    if (focusRing) drawFocus();
    effects.invalidate();
  });

  return {
    show, draw, key, release, holdingLoss, advanceLoss, suspendLoss, presented,
    heldDirections: () => drivingPointers.values(),
    cancel() { drag = undefined; swipe.clear(); drivingPointers.clear(); presses.clearHeld(); },
    notice(value) { notice = value; },
    observation: () => ({ controls, focus, scroll, modal: dialogs.has(state.phase) && !holdingLoss() ? state.phase : null }),
  };
}
