import { animationPhase, beatDurationMs } from "./sequencer-animation.js";
import {
  isLauncherParameterPage, isLockCC, LAUNCHER_PARAMETER_PAGE, PARAMETER_LANE_COUNT, SPECIAL_CONTROLLERS
} from "./parameter-midi.js";
import { parameterSlideDistance } from "./parameter-engine.js";
import { formatParameterValue, parameterAddressKey, parameterValue } from "./parameter-target.js";
import { mountNordG1Browser } from "./nord-g1-browser.js";

const DRAG_DISTANCE = 4;
const DRAG_RANGE = 160;
const FINE_DRAG_MULTIPLIER = 0.25;
const SNAP_DISTANCE = 3;

function fillRatio(lane, value) {
  const min = lane?.native?.min ?? 0;
  const max = lane?.native?.max ?? 127;
  return (value - min) / (max - min || 1);
}

export function mountParameterUI({ view, playback, ableton, midi, requestMidiAccessSysex, g1Changed, nearStep, listen, send, editTrig, report, syncSelect, buildSelect }) {
  const strip = document.getElementById("parameter-strip");
  const toggle = document.getElementById("parameter-toggle");
  const reveal = document.getElementById("parameter-strip-reveal");
  const selectors = document.getElementById("parameter-lanes");
  const columns = document.getElementById("parameter-steps");
  const menu = document.getElementById("parameter-step-menu");
  const slideMenu = menu.querySelector("[data-slide]");
  const conditionsMenu = menu.querySelector("[data-conditions]");
  function openStepMenu(button, index) {
    const target = targetAt(index);
    const track = playback.tracks[target.page];
    const step = track?.steps[target.pattern]?.[target.lane]?.[target.step];
    const hasLock = track?.steps[target.pattern]?.some((lane) => lane[target.step]?.lock != null);
    context = { target, slide: !step?.slide };
    slideMenu.textContent = step?.slide ? "Remove Slide" : "Slide";
    conditionsMenu.hidden = !hasLock;
    menu.style.left = `${button.offsetLeft}px`;
    menu.hidden = false;
    slideMenu.focus();
  }

  const dialog = document.getElementById("parameter-settings");
  const form = dialog.querySelector("form");
  const fields = form.elements;
  fields.controller.replaceChildren(new Option("Select a CC", ""),
    ...Array.from({ length: 120 }, (_, cc) => new Option(`CC ${cc}`, String(cc))));
  fields.launcherChannel.replaceChildren(...Array.from({ length: 16 }, (_, index) => new Option(index + 1)));
  const selectedCC = () => fields.controller.value === "" ? NaN : Number(fields.controller.value);
  const launcherMidiFields = form.querySelectorAll("[data-launcher-midi]");
  const assignmentList = form.querySelector(".parameter-assignment-list");
  const save = form.querySelector('[type="submit"]');
  const closeButtons = form.querySelectorAll("[data-close]");
  const adapterButtons = form.querySelectorAll("[data-adapter]");
  const status = form.querySelector("[data-status]");
  const midiStatus = form.querySelector("[data-midi-status]");
  const message = form.querySelector("[data-message]");
  const learn = form.querySelector("[data-learn]");
  const capture = form.querySelector("[data-capture]");
  const refresh = form.querySelector("[data-refresh]");
  const connections = document.getElementById("settings-panel-adapters");
  const connectG2 = connections.querySelector("[data-g2-connect]");
  const disconnectG2 = connections.querySelector("[data-g2-disconnect]");
  const g2Connection = connections.querySelector("[data-g2-connection]");
  const inspectG2 = document.getElementById("g2-open-browser");
  const g1Track = form.querySelector("[data-g1-track]");
  const g2Patches = new Map();
  const g2Options = new Map();
  let g2Authorized = false;
  let g2Request = 0;
  let g2Pending = null;
  let g2Error = "";
  let g2Disconnecting = false;
  const pickerNames = { midi: "controller", g2: "g2Parameter", g1: "g1Parameter", live: "liveParameter" };
  const catalogVersions = new Map();
  for (const name of Object.values(pickerNames)) {
    catalogVersions.set(name, 0);
    new MutationObserver(() => {
      catalogVersions.set(name, catalogVersions.get(name) + 1);
      if (dialog.open) updateStatus();
    }).observe(fields[name], { childList: true, subtree: true });
  }
  let activeRow = 0;
  let drafts = [];
  let devices = new Map();
  let saveQueue = null;
  const selection = Array(9).fill(0);
  let editingPage = null;
  let editingLane = 0;
  let assigned = null;
  let learning = false;
  let feedback = null;
  let observed = null;
  let captured = null;
  let pointer = null;
  let selectedLocks = new Set();
  const marquee = document.createElement("div");
  marquee.className = "parameter-marquee";
  marquee.hidden = true;
  columns.append(marquee);
  let context = null;
  let identity = "";
  let defaultFill = "";
  let visibleSlides = false;
  const g1 = mountNordG1Browser({
    form, connections, midi, requestMidiAccessSysex, slot: () => editingDevice().slot,
    active: () => dialog.open && editingDevice().adapter === "g1", status: updateStatus,
    changed: g1Changed, nearStep, running: () => view().running, owner: () => playback.owner,
    slotsInUse: () => [...new Set(playback.tracks.filter((track) =>
      track?.device.adapter === "g1" && track.lanes.some(Boolean)).map((track) => track.device.slot))],
    restore: () => playback.releaseAdapter("g1")
  });
  function edit(target, changes) {
    return laneAt(target) && send({ type: "set_parameter_step", ...target, ...changes });
  }

  function targetAt(index) {
    const { page, pattern, bar } = view();
    return { ...laneTarget(page, selection[page]), pattern, step: bar * 16 + index };
  }

  function laneTarget(page, lane) {
    return page === 0 ? { page: LAUNCHER_PARAMETER_PAGE + lane, lane: 0 } : { page, lane };
  }

  function finishPointer() {
    pointer = null;
    marquee.hidden = true;
  }

  function updateMarquee(x, y) {
    const { bounds, x: startX, y: startY, fills } = pointer;
    const left = Math.max(bounds.left, Math.min(startX, x));
    const top = Math.max(bounds.top, Math.min(startY, y));
    const right = Math.min(bounds.right, Math.max(startX, x));
    const bottom = Math.min(bounds.bottom, Math.max(startY, y));
    const scaleX = columns.offsetWidth / bounds.width;
    const scaleY = columns.offsetHeight / bounds.height;
    marquee.style.left = `${(left - bounds.left) * scaleX}px`;
    marquee.style.top = `${(top - bounds.top) * scaleY}px`;
    marquee.style.width = `${(right - left) * scaleX}px`;
    marquee.style.height = `${(bottom - top) * scaleY}px`;
    marquee.hidden = false;
    selectedLocks = new Set(fills.filter(([, rect]) =>
      rect.left <= right && rect.right >= left && rect.top <= bottom && rect.bottom >= top
    ).map(([step]) => step));
    render();
  }

  function updateLocks(values) {
    const changed = values.filter(({ step, lock }) => pointer.values.get(step) !== lock);
    if (!changed.length) return;
    const sent = changed.length === 1
      ? edit({ ...pointer.target, step: changed[0].step }, { lock: changed[0].lock })
      : send({ type: "set_parameter_steps", ...pointer.target, edits: changed });
    if (sent) {
      for (const { step, lock } of changed) pointer.values.set(step, lock);
      render();
    }
  }

  function updatePointer(event) {
    if (pointer.wheeled) return;
    const dx = event.clientX - pointer.x;
    const dy = event.clientY - pointer.y;
    if (pointer.selecting ? Math.hypot(dx, dy) >= DRAG_DISTANCE : Math.abs(dy) >= DRAG_DISTANCE) pointer.drag = true;
    if (!pointer.drag) return;
    if (pointer.selecting) {
      updateMarquee(event.clientX, event.clientY);
      return;
    }
    const { lane, bounds, absolute, initial, anchors, startValue, rangePixels } = pointer;
    if (!absolute && event.clientY === pointer.lastY) return;
    const min = lane.native?.min ?? 0;
    const max = lane.native?.max ?? 127;
    const low = min - Math.min(...initial.values());
    const high = max - Math.max(...initial.values());
    const fine = !absolute && (event.metaKey || event.ctrlKey);
    const scale = (max - min) / rangePixels * (fine ? FINE_DRAG_MULTIPLIER : 1);
    const rawDelta = absolute
      ? min - startValue + (bounds.bottom - event.clientY) * scale
      : pointer.delta + (pointer.lastY - event.clientY) * scale;
    pointer.delta = Math.max(low, Math.min(high, rawDelta));
    pointer.lastY = event.clientY;
    let aligned = Math.round(pointer.delta);
    if (!fine) {
      let closest = SNAP_DISTANCE * scale;
      for (const anchor of anchors) {
        for (const value of initial.values()) {
          const candidate = anchor - value;
          const distance = Math.abs(candidate - rawDelta);
          if (candidate < low || candidate > high || distance > closest) continue;
          aligned = candidate;
          closest = distance;
        }
      }
    }
    updateLocks(Array.from(initial, ([step, value]) => ({ step, lock: value + aligned })));
  }

  function laneAt({ page, lane }) {
    return playback.tracks[page]?.lanes[lane];
  }

  function laneIcon(index) {
    const icon = document.createElement("i");
    icon.className = `iconoir-number-${index + 1}-square`;
    icon.setAttribute("aria-hidden", "true");
    return icon;
  }

  const rows = Array.from({ length: PARAMETER_LANE_COUNT }, (_, index) => {
    const row = document.createElement("div");
    row.className = "parameter-assignment-row";
    const number = document.createElement("button");
    number.type = "button";
    number.className = "parameter-row-number label label-text";
    number.setAttribute("aria-label", `Edit lane ${index + 1}`);
    number.textContent = String(index + 1);
    number.onclick = () => focusRow(index);
    function laneSelect(label) {
      const wrap = document.createElement("div");
      wrap.className = "select-wrap";
      const select = document.createElement("select");
      select.setAttribute("aria-label", `Lane ${index + 1} ${label}`);
      wrap.append(select);
      wrap.addEventListener("focusin", () => focusRow(index));
      wrap.addEventListener("click", (event) => {
        if (event.target.closest(".custom-select-trigger")) focusRow(index);
      }, true);
      return { wrap, select };
    }
    const { wrap: deviceWrap, select: devicePicker } = laneSelect("device");
    const { wrap: parameterWrap, select: picker } = laneSelect("parameter");
    deviceWrap.classList.add("parameter-device-wrap");
    deviceWrap.hidden = true;
    devicePicker.onchange = () => {
      const choice = devicePicker.value;
      focusRow(index);
      drafts[index].liveDeviceChoice = choice;
      updateStatus();
    };
    picker.onchange = () => chooseParameter(index, picker.value);
    const pickers = document.createElement("div");
    pickers.className = "parameter-row-pickers";
    pickers.append(deviceWrap, parameterWrap);
    const clear = document.createElement("button");
    clear.type = "button";
    clear.className = "icon-btn icon-btn-plain parameter-clear";
    clear.title = `Clear lane ${index + 1}`;
    clear.setAttribute("aria-label", clear.title);
    const cross = document.createElement("i");
    cross.className = "iconoir-xmark";
    cross.setAttribute("aria-hidden", "true");
    clear.append(cross);
    clear.onclick = () => {
      focusRow(index);
      resetRow(drafts[index], drafts[index].original !== null);
      loadAssignment();
    };
    row.append(number, pickers, clear);
    assignmentList.append(row);
    buildSelect(devicePicker, { searchLabel: "Search devices", noResultsLabel: "No matching devices" });
    buildSelect(picker, { searchLabel: "Search parameters" });
    return { number, deviceWrap, devicePicker, picker, clear };
  });
  const laneButtons = Array.from({ length: PARAMETER_LANE_COUNT }, (_, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "parameter-lane-selector";
    button.append(laneIcon(index));
    button.onclick = () => {
      selection[view().page] = index;
      render();
    };
    selectors.append(button);
    return button;
  });
  const stepButtons = Array.from({ length: 16 }, (_, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "parameter-step";
    const fill = document.createElement("span");
    fill.className = "parameter-fader-fill";
    const knob = document.createElement("span");
    knob.className = "parameter-knob-dial";
    knob.setAttribute("aria-hidden", "true");
    const readout = document.createElement("span");
    readout.className = "parameter-knob-value";
    readout.setAttribute("aria-hidden", "true");
    button.append(fill, knob, readout);
    button.ondblclick = () => {
      const target = targetAt(index);
      if (releases.some((release) => release.adjusted || release.step !== target.step)) return;
      const step = playback.tracks[target.page]?.steps[target.pattern]?.[target.lane]?.[target.step];
      if (!button.disabled && step?.lock != null) edit(target, { lock: null });
    };
    button.oncontextmenu = (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (!button.disabled && laneAt(targetAt(index))) openStepMenu(button, index);
    };
    button.onkeydown = (event) => {
      event.stopPropagation();
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        edit(targetAt(index), { lock: null });
      }
      if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        event.preventDefault();
        const target = targetAt(index);
        const delta = event.key === "ArrowUp" ? 1 : -1;
        edit(target, { lock: parameterValue(laneAt(target), Number(button.dataset.value || 0) + delta) });
      }
    };
    columns.append(button);
    return button;
  });

  const releases = [];
  columns.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || pointer) return;
    const button = event.target.closest(".parameter-step");
    const index = stepButtons.indexOf(button);
    const target = targetAt(Math.max(index, 0));
    const lane = laneAt(target);
    if (!lane) return;
    const { length, bar } = view();
    const steps = playback.tracks[target.page].steps[target.pattern]?.[target.lane] ?? {};
    const editable = index >= 0 && !button.disabled;
    const locked = editable && steps[target.step]?.lock != null;
    const fine = editable && (event.metaKey || event.ctrlKey);
    const absolute = editable && event.altKey && !fine;
    const inSelection = locked && selectedLocks.has(target.step);
    const knobs = strip.dataset.controlStyle === "knobs";
    const onKnob = knobs && editable;
    const onFill = !knobs && locked && event.clientY >= button.firstElementChild.getBoundingClientRect().top;
    const selecting = event.shiftKey || !(absolute || fine || onKnob || onFill);
    if (!selecting && (absolute || fine)) event.preventDefault();
    const indices = !selecting && inSelection ? [...selectedLocks] : [target.step];
    const startValue = parameterValue(lane, steps[target.step]?.lock ?? lane.baseline?.value ?? lane.native?.min ?? 0);
    const initial = new Map(indices.map((step) => [step, parameterValue(lane, steps[step]?.lock ?? startValue)]));
    const anchors = Object.entries(steps).filter(([step, entry]) =>
      Number(step) < length && entry.lock != null && !initial.has(Number(step))
    ).map(([, entry]) => parameterValue(lane, entry.lock));
    const fills = selecting ? stepButtons.flatMap((column, i) => {
      const step = bar * 16 + i;
      if (column.disabled || steps[step]?.lock == null) return [];
      const face = knobs ? column.querySelector(".parameter-knob-dial") : column.firstElementChild;
      return [[step, face.getBoundingClientRect()]];
    }) : [];
    const bounds = (selecting ? columns : button).getBoundingClientRect();
    pointer = {
      id: event.pointerId, button, target, lane, absolute, selecting, startValue, initial, anchors, fills,
      x: event.clientX, y: event.clientY, lastY: event.clientY, delta: 0, bounds,
      rangePixels: selecting || absolute ? bounds.height : DRAG_RANGE * bounds.height / button.offsetHeight,
      values: new Map(locked && !selecting ? initial : [])
    };
    (button || columns).setPointerCapture(event.pointerId);
  });
  document.addEventListener("pointermove", (event) => {
    if (pointer?.id === event.pointerId) updatePointer(event);
  }, true);
  document.addEventListener("pointerup", (event) => {
    if (pointer?.id !== event.pointerId) return;
    updatePointer(event);
    const { target, selecting, drag, wheeled } = pointer;
    if (!drag && !wheeled && (selecting || !selectedLocks.has(target.step))) selectedLocks.clear();
    releases.push({ step: target.step, adjusted: drag || wheeled });
    if (releases.length > 2) releases.shift();
    finishPointer();
    render();
  }, true);
  for (const type of ["pointercancel", "lostpointercapture"]) {
    columns.addEventListener(type, (event) => {
      if (pointer?.id !== event.pointerId) return;
      finishPointer();
      render();
    });
  }
  columns.addEventListener("wheel", (event) => {
    if (!pointer || !event.deltaY || pointer.drag) return;
    const { button, target, lane, startValue, values } = pointer;
    if (!button || button.disabled) return;
    event.preventDefault();
    pointer.wheeled = true;
    const value = values.get(target.step) ?? startValue;
    updateLocks([{ step: target.step, lock: parameterValue(lane, value + Math.sign(event.deltaY)) }]);
  }, { passive: false });

  slideMenu.onclick = () => {
    if (context) edit(context.target, { slide: context.slide });
    menu.hidden = true;
  };
  conditionsMenu.onclick = () => {
    if (context && laneAt(context.target)) editTrig(context.target);
    menu.hidden = true;
  };
  document.addEventListener("pointerdown", (event) => {
    if (!menu.contains(event.target)) menu.hidden = true;
  });
  menu.onkeydown = (event) => {
    if (event.key === "Escape") menu.hidden = true;
  };

  function paint(button, value, readout, filled, lane) {
    const text = value == null ? "" : String(value);
    if (button.dataset.value !== text) button.dataset.value = text;
    if (button.lastElementChild.textContent !== readout) button.lastElementChild.textContent = readout;
    button.classList.toggle("unknown", value == null);
    if (filled) {
      const fill = String(fillRatio(lane, value));
      if (button.style.getPropertyValue("--parameter-lock-fill") !== fill) {
        button.style.setProperty("--parameter-lock-fill", fill);
      }
    }
  }

  function render() {
    const { page, pattern, bar, length, playheadColumn, playheadColor, trackColor, running } = view();
    if (reveal.inert) return;
    columns.classList.toggle("transport-running", running);
    if (!running) columns.style.removeProperty("--parameter-slide-opacity");
    const selected = selection[page];
    const nextIdentity = `${page}/${pattern}/${bar}/${selected}`;
    const viewChanged = identity !== nextIdentity;
    if (viewChanged) {
      finishPointer();
      selectedLocks.clear();
      releases.length = 0;
      menu.hidden = true;
      identity = nextIdentity;
    }
    const target = laneTarget(page, selected);
    const track = playback.tracks[target.page];
    const lane = track?.lanes[target.lane];
    if (!lane) {
      finishPointer();
      selectedLocks.clear();
      context = null;
      menu.hidden = true;
    }
    const laneStatus = playback.status(target.page, target.lane);
    const baseline = lane?.baseline?.value;
    const displayedBaseline = formatParameterValue(lane, baseline, { baseline: true });
    const baselineLabel = baseline == null ? "Default unknown" :
      laneStatus.valid ? `Default ${displayedBaseline}` : `Saved default ${displayedBaseline}, confirmation required`;
    const steps = { ...track?.steps[pattern]?.[target.lane] };
    for (const [step, lock] of pointer?.values ?? []) steps[step] = { ...steps[step], lock };
    const trigs = track?.trigs?.[pattern];
    const intermediate = new Map();
    for (const [key, source] of Object.entries(steps)) {
      const step = Number(key);
      if (step >= length || !source.slide || source.lock == null) continue;
      const distance = parameterSlideDistance(steps, step, length, trigs);
      if (distance < 2) continue;
      const from = parameterValue(lane, source.lock);
      const to = parameterValue(lane, steps[(step + distance) % length].lock);
      if (from === to) continue;
      for (let offset = 1; offset < distance; offset++) {
        intermediate.set((step + offset) % length, from + (to - from) * offset / distance);
      }
    }
    if (strip.style.getPropertyValue("--parameter-track-color") !== trackColor) {
      strip.style.setProperty("--parameter-track-color", trackColor);
    }
    if (playheadColor && columns.style.getPropertyValue("--parameter-playhead-color") !== playheadColor) {
      columns.style.setProperty("--parameter-playhead-color", playheadColor);
    }
    const fill = String(baseline == null ? 0 : fillRatio(lane, baseline));
    if (defaultFill !== fill) {
      defaultFill = fill;
      columns.style.setProperty("--parameter-default-fill", fill);
    }
    laneButtons.forEach((button, index) => {
      const assignment = laneAt(laneTarget(page, index));
      const label = assignment?.name ? `Lane ${index + 1}, ${assignment.name}` :
        `Lane ${index + 1}${assignment ? "" : ", empty"}`;
      button.classList.toggle("assigned", !!assignment);
      const pressed = String(index === selected);
      if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
      if (button.title !== label) {
        button.title = label;
        button.setAttribute("aria-label", label);
      }
    });
    visibleSlides = false;
    stepButtons.forEach((button, index) => {
      const abs = bar * 16 + index;
      const step = steps?.[abs];
      const locked = step?.lock != null;
      const inPattern = abs < length;
      const disabled = !inPattern || !lane;
      if (button.disabled !== disabled) button.disabled = disabled;
      const sliding = locked && !!step.slide && inPattern;
      const conditional = locked && !!trigs?.[abs];
      const slideValue = intermediate.get(abs);
      visibleSlides ||= sliding || slideValue !== undefined;
      if (!locked || disabled) selectedLocks.delete(abs);
      button.classList.toggle("selected", selectedLocks.has(abs));
      button.classList.toggle("interpolating", slideValue !== undefined);
      button.classList.toggle("trig-conditioned", conditional);
      button.classList.toggle("sliding", sliding);
      button.classList.toggle("playing", inPattern && index === playheadColumn);
      const value = locked ? parameterValue(lane, step.lock) : slideValue ?? baseline;
      const readout = formatParameterValue(lane, value, { baseline: !locked && slideValue === undefined });
      const detail = !lane ? "lane unassigned" : locked ? `lock ${readout}` :
        slideValue !== undefined ? `slide ${readout}` : baselineLabel;
      const title = `Step ${abs + 1}, ${detail}${sliding ? ", slide" : ""}${conditional ? ", conditional" : ""}`;
      if (button.title !== title) {
        button.title = title;
        button.setAttribute("aria-label", title);
      }
      paint(button, value, readout, locked || slideValue !== undefined, lane);
      button.classList.toggle("locked", locked);
    });
  }

  toggle.onclick = () => send({ type: "set_parameter_playback_enabled", enabled: reveal.inert });

  function setExpanded(expanded) {
    if (reveal.inert === !expanded) return;
    if (!expanded) {
      if (reveal.contains(document.activeElement) || document.activeElement === menu) toggle.focus();
      menu.hidden = true;
      finishPointer();
      selectedLocks.clear();
    }
    reveal.inert = !expanded;
    toggle.setAttribute("aria-expanded", String(expanded));
    render();
  }

  function syncInputListening() {
    listen({ armed: learning, inputId: feedback?.inputId });
  }

  function editingDevice() {
    return devices.get(editingPage)?.draft ?? playback.tracks[editingPage]?.device ?? { adapter: "midi", slot: 0 };
  }

  function syncDeviceFields() {
    const { adapter, slot } = editingDevice();
    fields.g2Slot.value = String(slot);
    fields.g1Slot.value = String(slot);
    for (const field of [fields.g2Slot, fields.g1Slot]) syncSelect(field);
    inspectG2.dataset.slot = String(slot);
    if (adapter === "live") {
      ableton.restoreTrackChoice();
      syncSelect(fields.liveTrack);
    }
  }

  function pickerValue(assignment, adapter) {
    const native = assignment?.native;
    if (adapter === "midi") return String(assignment?.cc ?? "");
    if (!native) return "";
    return adapter === "live" ? `${native.device}/${native.parameter}` :
      `${native.area}/${native.module}/${native.parameter}`;
  }

  function syncRows(busy) {
    rows.forEach((controls, index) => {
      const { number, deviceWrap, devicePicker, picker, clear } = controls;
      const row = drafts[index];
      const device = devices.get(row.page).draft;
      const live = device.adapter === "live";
      const name = pickerNames[device.adapter];
      const canonical = fields[name];
      const sameDestination = row.page === editingPage || device.adapter === "midi";
      const savedDevice = live && row.assignment?.native ? String(row.assignment.native.device) : "";
      const deviceChoice = live ? row.liveDeviceChoice ?? savedDevice : "";
      const value = live && deviceChoice !== savedDevice ? "" : pickerValue(row.assignment, device.adapter);
      const version = sameDestination ? `${name}/${catalogVersions.get(name)}` : "";
      deviceWrap.hidden = !live;
      const deviceVersion = live ? `${version}/${savedDevice}/${row.assignment?.native?.deviceName || ""}` : "";
      if (controls.deviceVersion !== deviceVersion) {
        controls.deviceVersion = deviceVersion;
        const options = [new Option("Select a device", "")];
        if (live && sameDestination) {
          for (const group of canonical.querySelectorAll("optgroup")) {
            options.push(new Option(group.label, group.dataset.deviceIndex));
          }
        }
        if (savedDevice && !options.some((option) => option.value === savedDevice)) {
          options.push(new Option(row.assignment.native.deviceName, savedDevice));
        }
        devicePicker.replaceChildren(...options);
      }
      if (devicePicker.value !== deviceChoice) devicePicker.value = deviceChoice;
      const parameterVersion = `${version}/${deviceChoice}`;
      if (controls.version !== parameterVersion) {
        controls.version = parameterVersion;
        controls.value = null;
        const group = live && sameDestination && deviceChoice
          ? canonical.querySelector(`optgroup[data-device-index="${deviceChoice}"]`) : null;
        const options = live
          ? [new Option("Select a parameter", ""), ...Array.from(group?.children || [], (option) => option.cloneNode(true))]
          : sameDestination ? Array.from(canonical.children, (option) => option.cloneNode(true)) : [];
        if (live) options[0].disabled = true;
        picker.replaceChildren(...(options.length ? options : [new Option("Select a parameter", "")]));
      }
      if (controls.value !== value) {
        controls.value = value;
        controls.savedOption?.remove();
        controls.savedOption = null;
        if (value && !Array.from(picker.options).some((option) => option.value === value)) {
          controls.savedOption = new Option(row.assignment.name || "Saved parameter", value);
          picker.append(controls.savedOption);
        }
      }
      if (picker.value !== value) {
        picker.value = value;
        syncSelect(picker);
      }
      const active = String(index === activeRow);
      if (number.getAttribute("aria-pressed") !== active) number.setAttribute("aria-pressed", active);
      number.disabled = busy;
      devicePicker.disabled = busy || (sameDestination && canonical.disabled);
      const disabled = busy || (live && !deviceChoice) ||
        (sameDestination && (live || index === activeRow) && canonical.disabled);
      if (picker.disabled !== disabled) picker.disabled = disabled;
      clear.disabled = busy || !row.assignment;
    });
  }

  function rebuildG2Picker(keepSelection = false) {
    const { slot } = editingDevice();
    const patch = g2Patches.get(slot);
    const native = assigned?.native;
    const selected = keepSelection && fields.g2Parameter.value ||
      (native?.topology === patch?.topology && native ? `${native.area}/${native.module}/${native.parameter}` : "");
    const options = [new Option("Select a parameter", "")];
    g2Options.clear();
    for (const id of [1, 0, 2]) {
      const area = patch?.areas.find((entry) => entry.id === id);
      for (const module of area?.modules || []) {
        const group = document.createElement("optgroup");
        group.label = `${area.name} — ${module.name}${id === 2 ? "" : ` [${module.id}]`}`;
        for (const parameter of module.parameters) {
          const value = parameter.values[patch.activeVariation];
          const available = Number.isInteger(parameter.min) && Number.isInteger(parameter.max) &&
            Number.isInteger(value) && value >= parameter.min && value <= parameter.max;
          const key = `${id}/${module.id}/${parameter.index}`;
          const option = new Option(available ? parameter.name : `${parameter.name} (unavailable)`, key);
          option.disabled = !available;
          group.append(option);
          if (available) g2Options.set(key, { patch, area, module, parameter, value });
        }
        if (group.children.length) options.push(group);
      }
    }
    const picker = fields.g2Parameter;
    if (picker.innerHTML !== options.map((option) => option.outerHTML).join("")) picker.replaceChildren(...options);
    const value = g2Options.has(selected) ? selected : "";
    if (picker.value !== value) picker.value = value;
  }

  function finishG2Request() {
    clearTimeout(g2Pending?.timer);
    g2Pending = null;
  }

  function readG2(connecting) {
    if (g2Pending) return;
    const slot = connecting ? 0 : editingDevice().slot;
    const requestId = --g2Request;
    if (!send({ type: connecting ? "g2_connect" : "g2_read_patch", requestId, slot, target: connecting })) return;
    const timer = setTimeout(() => {
      finishG2Request();
      g2Error = "The Nord G2 did not reply.";
      if (dialog.open) message.textContent = g2Error;
      updateStatus();
    }, 9500);
    g2Pending = { slot, requestId, timer };
    g2Error = "";
    message.textContent = "";
    updateStatus();
  }

  function updateStatus() {
    if (!dialog.open && connections.closest(".modal").classList.contains("hidden")) return;
    g1.syncConnection();
    connectG2.classList.toggle("hidden", g2Authorized);
    disconnectG2.classList.toggle("hidden", !g2Authorized);
    connectG2.disabled = !!g2Pending || !playback.owner;
    disconnectG2.disabled = !!g2Pending || g2Disconnecting;
    const connectionLabel = g2Error || (g2Disconnecting ? "Disconnecting…" : g2Authorized ? "Connected" :
      g2Pending ? "Connecting…" : "Disconnected");
    if (g2Connection.textContent !== connectionLabel) g2Connection.textContent = connectionLabel;
    if (!dialog.open) return;
    const { adapter, slot } = editingDevice();
    const native = adapter === "g2";
    const g1Selected = adapter === "g1";
    const liveSelected = adapter === "live";
    const trackBusy = !!saveQueue;
    const connected = { midi: true, g1: g1.connected(), g2: g2Authorized, live: ableton.connected() };
    for (const button of adapterButtons) {
      const id = button.dataset.adapter;
      button.setAttribute("aria-pressed", String(id === adapter));
      button.disabled = trackBusy || !connected[id];
      button.setAttribute("aria-label", connected[id] ? button.textContent : `${button.textContent} (disconnected)`);
    }
    fields.g2Slot.disabled = trackBusy || !!g2Pending;
    inspectG2.disabled = trackBusy || !!g2Pending || !g2Patches.has(slot);
    for (const button of closeButtons) button.disabled = trackBusy;
    form.querySelector("[data-g2-track]").hidden = !native;
    g1Track.hidden = !g1Selected;
    form.querySelector("[data-live-track-field]").hidden = !liveSelected;
    form.querySelector("[data-generic-lane]").hidden = adapter !== "midi";
    const launcherMidi = isLauncherParameterPage(editingPage) && adapter === "midi";
    for (const field of launcherMidiFields) field.hidden = !launcherMidi;
    if (launcherMidi) {
      syncLauncherOutputs(fields.launcherOutput.value);
      fields.launcherOutput.disabled = trackBusy;
      fields.launcherChannel.disabled = trackBusy;
    }
    fields.g2Parameter.disabled = !g2Authorized || !!g2Pending || !g2Options.size;
    save.disabled = trackBusy;
    let statusText = "";
    if (liveSelected) {
      const current = laneAt(drafts[activeRow]);
      statusText = ableton.sync(trackBusy, current?.id === assigned?.id ? current : assigned,
        drafts[activeRow].liveDeviceChoice ?? (assigned?.native ? String(assigned.native.device) : ""));
    }
    if (g1Selected) statusText = g1.sync(trackBusy);
    syncRows(trackBusy);
    if (native && g2Pending) statusText = "Reading the Nord G2 over USB…";
    if (native && !g2Authorized) statusText = "Connect Nord G2 in Settings → Adapters.";
    if (status.textContent !== statusText) status.textContent = statusText;
    if (adapter !== "midi") return;
    if (learning && view().running) {
      learning = false;
      syncInputListening();
      message.textContent = "MIDI Learn stopped when playback started.";
    }
    const current = playback.status(editingPage, editingLane);
    const observedValue = observed?.value;
    const baseline = assigned?.baseline;
    const baselineText = baseline ? `${baseline.value} (${baseline.source}${current.defaultConfirmed ? "" : ", confirm to restore"})` : "Unknown";
    const midiText = `${feedback ? `Observed ${observedValue ?? "unknown"} · ` : ""}Last sent ${current.lastSent ?? "—"} · Default ${baselineText}`;
    if (midiStatus.textContent !== midiText) midiStatus.textContent = midiText;
    capture.hidden = !feedback;
    capture.disabled = current.automating || !observed;
    refresh.disabled = !baseline && !current.suspended;
    refresh.textContent = baseline ? "Refresh default" : "Confirm MIDI output";
    const learnLabel = learning ? "Cancel Learn" : "MIDI Learn";
    if (learn.textContent !== learnLabel) learn.textContent = learnLabel;
  }

  function syncLauncherOutputs(selected = "") {
    const options = [new Option("Select a MIDI output", "")];
    for (const port of midi()?.outputs.values() || []) {
      if (port.state === "connected") options.push(new Option(port.name || port.id, port.id));
    }
    if (selected && !options.some((option) => option.value === selected)) {
      options.push(new Option("Saved MIDI output (disconnected)", selected));
    }
    if (fields.launcherOutput.innerHTML !== options.map((option) => option.outerHTML).join("")) {
      fields.launcherOutput.replaceChildren(...options);
    }
    if (fields.launcherOutput.value !== selected) {
      fields.launcherOutput.value = selected;
      syncSelect(fields.launcherOutput);
    }
  }

  function rememberMidiOptions() {
    const row = drafts[activeRow];
    if (!row || editingDevice().adapter !== "midi") return;
    if (isLauncherParameterPage(editingPage)) {
      row.route = { outId: fields.launcherOutput.value, channel: Number(fields.launcherChannel.value) };
    }
    if (!row.assignment) return;
    const value = fields.baseline.valueAsNumber;
    const existing = row.assignment.baseline;
    row.assignment = {
      ...row.assignment,
      name: fields.parameterName.value,
      ...feedback,
      inputId: feedback?.inputId || "",
      baseline: Number.isFinite(value) ? (existing?.value === value && !captured ? existing :
        { value, source: captured ? "observed" : "manual", at: Date.now() }) : null
    };
  }

  function loadAssignment() {
    const row = drafts[activeRow];
    ({ page: editingPage, lane: editingLane } = row);
    assigned = row.assignment;
    const { adapter, liveTrack } = editingDevice();
    if (isLauncherParameterPage(editingPage) && adapter === "midi") {
      syncLauncherOutputs(row.route.outId);
      fields.launcherChannel.value = String(row.route.channel);
      syncSelect(fields.launcherChannel);
    }
    if (adapter === "live") {
      const { outId, channel } = view().route(editingPage) || {};
      const output = midi()?.outputs.get(outId);
      ableton.show(liveTrack, assigned, {
        outId, port: output?.state === "connected" ? output.name : "", channel,
        launcher: isLauncherParameterPage(editingPage)
      });
    } else ableton.hide();
    syncDeviceFields();
    if (adapter === "g2") {
      rebuildG2Picker();
      if (g2Authorized && !g2Patches.has(editingDevice().slot)) readG2(false);
    }
    if (adapter === "g1") {
      g1.select(assigned);
    }
    fields.parameterName.value = assigned?.name || "";
    fields.controller.value = assigned?.cc ?? "";
    feedback = assigned?.inputId ? {
      inputId: assigned.inputId, inputChannel: assigned.inputChannel,
      inputCC: assigned.inputCC, echo: assigned.echo
    } : null;
    fields.baseline.value = assigned?.baseline?.value ?? "";
    learning = false;
    captured = null;
    observed = playback.status(editingPage, editingLane).observed;
    syncInputListening();
    updateStatus();
  }

  function resetRow(row, dirty = false) {
    row.assignment = null;
    row.dirty = dirty;
  }

  function focusRow(index) {
    if (index === activeRow || saveQueue) return;
    rememberMidiOptions();
    const previousPage = editingPage;
    activeRow = index;
    loadAssignment();
    if (previousPage !== editingPage && editingDevice().adapter === "g1") void g1.read();
  }

  function open(page = view().page, lane = selection[page]) {
    if (saveQueue) return;
    const setupPage = isLauncherParameterPage(page) ? 0 : page;
    activeRow = isLauncherParameterPage(page) ? page - LAUNCHER_PARAMETER_PAGE : lane;
    devices = new Map();
    drafts = rows.map((_, index) => {
      const target = laneTarget(setupPage, index);
      const original = laneAt(target) || null;
      const device = playback.tracks[target.page]?.device || { adapter: "midi", slot: 0 };
      devices.set(target.page, { original: device, draft: device });
      return { ...target, original, assignment: original, dirty: false,
        route: { outId: "", channel: 1, ...view().route(target.page) } };
    });
    message.textContent = "";
    form.querySelector("[data-generic-lane]").open = false;
    loadAssignment();
    if (!dialog.open) dialog.showModal();
    if (editingDevice().adapter === "g1") void g1.read();
    updateStatus();
  }
  document.getElementById("parameter-configure").onclick = () => open();

  function chooseParameter(index, value) {
    focusRow(index);
    rememberMidiOptions();
    const row = drafts[index];
    const { adapter, slot } = editingDevice();
    if (!value) {
      resetRow(row, !!row.original);
      loadAssignment();
      return;
    }
    const picker = fields[pickerNames[adapter]];
    picker.value = value;
    if (!picker.value) return;
    const id = (adapter !== "live" && row.assignment?.id) || Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
    let assignment;
    if (adapter === "midi") {
      const cc = selectedCC();
      if (!isLockCC(cc)) return;
      const same = row.assignment?.cc === cc;
      assignment = same ? row.assignment : { id, cc, name: "", baseline: null };
      if (!same) {
        feedback = null;
        captured = null;
      }
    } else if (adapter === "live") {
      const choice = ableton.selected();
      if (choice) assignment = { id, name: choice.name, native: choice.native };
    } else if (adapter === "g1") {
      const choice = g1.selected();
      if (choice) assignment = { id, slot, name: choice.name, native: choice.native, baseline: { value: choice.value, at: Date.now() } };
    } else {
      const choice = g2Options.get(value);
      if (choice) {
        const { patch, area, module, parameter } = choice;
        assignment = { id, name: parameter.name, native: {
          area: area.id, module: module.id, parameter: parameter.index, topology: patch.topology,
          type: module.type ?? 0, min: parameter.min, max: parameter.max
        } };
      }
    }
    if (!assignment) return;
    row.assignment = assignment;
    row.dirty = true;
    loadAssignment();
  }

  function changeDevice(adapter, slot, liveTrack = null) {
    const device = devices.get(editingPage);
    const current = device.draft;
    if (current.adapter === adapter && current.slot === slot &&
        current.liveTrack?.index === liveTrack?.index && current.liveTrack?.name === liveTrack?.name) return;
    const original = device.original;
    const restoring = original.adapter === adapter && original.slot === slot &&
      original.liveTrack?.index === liveTrack?.index && original.liveTrack?.name === liveTrack?.name;
    device.draft = restoring ? original : { adapter, slot, liveTrack };
    for (const row of drafts) {
      if (row.page !== editingPage) continue;
      resetRow(row);
      delete row.liveDeviceChoice;
      if (restoring) row.assignment = row.original;
    }
    loadAssignment();
    if (adapter === "g1") void g1.read();
  }

  for (const button of adapterButtons) {
    button.onclick = () => {
      const adapter = button.dataset.adapter;
      if (adapter !== editingDevice().adapter) changeDevice(adapter, 0);
    };
  }
  fields.g2Slot.onchange = () => changeDevice("g2", Number(fields.g2Slot.value));
  fields.g1Slot.onchange = () => changeDevice("g1", Number(fields.g1Slot.value));
  fields.liveTrack.onchange = () => changeDevice("live", 0, ableton.trackChoice());
  fields.launcherOutput.onchange = fields.launcherChannel.onchange = () => {
    fields.baseline.value = "";
    feedback = null;
    captured = null;
    rememberMidiOptions();
    drafts[activeRow].dirty = !!drafts[activeRow].assignment;
    updateStatus();
  };
  connectG2.onclick = () => readG2(true);
  disconnectG2.onclick = () => {
    if (send({ type: "g2_disconnect" })) {
      g2Disconnecting = true;
      updateStatus();
    }
  };
  dialog.oncancel = (event) => {
    if (saveQueue) event.preventDefault();
  };
  dialog.onclose = () => {
    if (dialog.open) return;
    ableton.hide();
    learning = false;
    listen();
  };
  for (const button of closeButtons) button.onclick = () => dialog.close();
  learn.onclick = () => {
    if (!playback.owner) {
      message.textContent = "Use MIDI Learn in the window that owns parameter output.";
      return;
    }
    if (!learning && view().running) {
      message.textContent = "Stop playback before learning a MIDI control.";
      return;
    }
    if (!learning && !Array.from(midi()?.inputs.values() || []).some((input) => input.state === "connected")) {
      message.textContent = "No MIDI inputs connected. You can enter the CC and default manually.";
      return;
    }
    learning = !learning;
    syncInputListening();
    message.textContent = learning ? "Move a MIDI control to learn its CC." : "";
    updateStatus();
  };
  capture.onclick = () => {
    if (!observed || playback.status(editingPage, editingLane).automating) return;
    drafts[activeRow].dirty = !!assigned;
    fields.baseline.value = observed.value;
    captured = observed;
    message.textContent = "Save to accept the observed value as the default.";
    updateStatus();
  };
  refresh.onclick = () => {
    if (!assigned) return;
    drafts[activeRow].dirty = true;
    if (assigned.baseline) {
      fields.baseline.value = assigned.baseline.value;
      message.textContent = "Check the device value, then save to confirm the default.";
    } else {
      message.textContent = "Check the MIDI output and channel, then save to resume CC playback.";
    }
    updateStatus();
  };
  for (const field of [fields.baseline, fields.parameterName]) {
    field.oninput = () => {
      if (field === fields.baseline) captured = null;
      drafts[activeRow].dirty = !!drafts[activeRow].assignment;
    };
  }

  function assignmentMessage(row) {
    const { page, lane, assignment } = row;
    const { adapter } = devices.get(page).draft;
    const data = { type: "set_parameter_assignment", page, lane, assignment };
    if (!assignment) return data;
    if (adapter === "g2") {
      const { id, name, native } = assignment;
      return { type: "g2_bind_lane", page, lane, id, name, topology: native.topology, native };
    }
    if (adapter !== "midi") return data;
    const launcherRoute = isLauncherParameterPage(page) ? row.route : undefined;
    const route = launcherRoute ?? view().route(page);
    if (launcherRoute && !launcherRoute.outId) {
      throw new Error(`Select a MIDI output for lane ${page - LAUNCHER_PARAMETER_PAGE + 1}.`);
    }
    const { cc, baseline } = assignment;
    const specialConfirmed = SPECIAL_CONTROLLERS.has(cc) &&
      ((row.original?.cc === cc && row.original.specialConfirmed) ||
        window.confirm(`CC ${cc} has a special MIDI function. Use it for parameter locks?`));
    if (SPECIAL_CONTROLLERS.has(cc) && !specialConfirmed) return null;
    if (((baseline || route?.outId) && (route?.outId !== row.route.outId || route?.channel !== row.route.channel)) ||
        (baseline && midi()?.outputs.get(route?.outId)?.state !== "connected")) {
      throw new Error("Check the MIDI output and channel, then save again.");
    }
    return { ...data, assignment: { ...assignment, specialConfirmed }, launcherRoute,
      confirmBaseline: !!baseline, expectedRoute: route?.outId ? route : undefined };
  }

  function validateDraftDestinations() {
    const destinations = new Map();
    for (const [index, row] of drafts.entries()) {
      if (!row.assignment) continue;
      const { adapter, slot, liveTrack } = devices.get(row.page).draft;
      const route = isLauncherParameterPage(row.page) ? row.route : view().route(row.page);
      if (adapter === "midi" && !route?.outId && isLauncherParameterPage(row.page)) continue;
      const address = parameterAddressKey({ ...row.assignment, ...route, adapter, slot, liveTrack });
      if (destinations.has(address)) {
        throw new Error(`Lanes ${destinations.get(address)} and ${index + 1} use the same destination.`);
      }
      destinations.set(address, index + 1);
    }
  }

  function sendNext() {
    const next = saveQueue[0];
    if (!next) {
      saveQueue = null;
      dialog.close();
      return;
    }
    if (!send(next)) failSave("The sequencer disconnected. Reconnect and save the remaining changes.");
  }

  function finishChange() {
    if (!saveQueue) return;
    const completed = saveQueue.shift();
    if (completed.type === "set_parameter_device") {
      devices.get(completed.page).original = devices.get(completed.page).draft;
      for (const row of drafts) {
        if (row.page === completed.page) row.original = null;
      }
    } else {
      const row = drafts.find(({ page, lane }) => page === completed.page && lane === completed.lane);
      row.original = laneAt(row) || null;
      row.dirty = false;
    }
    sendNext();
  }

  function failSave(error) {
    saveQueue = null;
    message.textContent = error;
    updateStatus();
  }

  form.onsubmit = (event) => {
    event.preventDefault();
    if (saveQueue) return;
    rememberMidiOptions();
    const deviceChanges = [...devices].filter(([, device]) => device.draft !== device.original)
      .map(([page, { draft }]) => ({ type: "set_parameter_device", page, ...draft }));
    let laneChanges;
    try {
      validateDraftDestinations();
      laneChanges = drafts.filter((row) => row.dirty).map(assignmentMessage);
    } catch (error) {
      failSave(error.message);
      return;
    }
    if (laneChanges.includes(null)) return;
    const clears = laneChanges.filter((change) => change.assignment === null);
    const assignments = laneChanges.filter((change) => change.assignment !== null);
    saveQueue = [...deviceChanges, ...clears, ...assignments];
    learning = false;
    syncInputListening();
    message.textContent = saveQueue.length ? "Saving…" : "";
    updateStatus();
    sendNext();
  };

  return {
    render,
    setAnimationTempo(bpm) {
      const duration = `${beatDurationMs(bpm)}ms`;
      if (columns.style.getPropertyValue("--parameter-beat-duration") !== duration) {
        columns.style.setProperty("--parameter-beat-duration", duration);
      }
    },
    setSlideBeat(beat) {
      if (reveal.inert || !visibleSlides || !Number.isFinite(beat)) return;
      const phase = animationPhase(beat, 2);
      const opacity = 0.7 - 0.3 * Math.cos(phase * 2 * Math.PI);
      columns.style.setProperty("--parameter-slide-opacity", opacity.toFixed(3));
    },
    setExpanded,
    updateStatus, open,
    adapterConnected: (adapter) => adapter === "live" ? ableton.connected() : adapter === "g1" ? g1.connected() : adapter === "g2" && g2Authorized,
    refreshG1: g1.read,
    resolveG1: g1.resolve,
    writeG1: g1.write,
    g1Output: g1.output,
    deviceSaved: finishChange,
    disconnected() {
      finishPointer();
      render();
      if (saveQueue) failSave("The sequencer disconnected. Reconnect and verify the saved lanes.");
    },
    g2Patch(reply) {
      if (g2Pending?.requestId !== reply.requestId) return;
      const { slot } = g2Pending;
      finishG2Request();
      g2Authorized = !!reply.connected;
      if (reply.patch) {
        g2Authorized = true;
        g2Patches.set(slot, reply.patch);
        rebuildG2Picker(true);
      } else {
        g2Error = reply.error || "Could not read the selected Nord G2 slot.";
        g2Patches.delete(slot);
        rebuildG2Picker();
        if (dialog.open) message.textContent = reply.error || "Could not read the selected Nord G2 slot.";
      }
      updateStatus();
      const { adapter, slot: activeSlot } = editingDevice();
      if (dialog.open && g2Authorized && adapter === "g2" && activeSlot !== slot && !g2Patches.has(activeSlot)) {
        readG2(false);
      }
    },
    g2SlotUpdate({ slot, patch }) {
      g2Authorized = true;
      g2Error = "";
      if (patch) g2Patches.set(slot, patch);
      else g2Patches.delete(slot);
      if (dialog.open && editingDevice().slot === slot && editingDevice().adapter === "g2") {
        rebuildG2Picker(true);
        updateStatus();
      }
    },
    g2Disconnected() {
      finishG2Request();
      g2Authorized = false;
      g2Disconnecting = false;
      disconnectG2.disabled = false;
      g2Patches.clear();
      rebuildG2Picker();
      if (message.textContent === "Disconnecting Nord G2…") message.textContent = "";
      updateStatus();
    },
    clearG2Patches() {
      g2Patches.clear();
      rebuildG2Picker();
      updateStatus();
    },
    saved() {
      finishChange();
      render();
    },
    error(error) {
      if (dialog.open) failSave(error);
      else report(error);
    },
    receive(observation) {
      if (!dialog.open || !observation) return;
      if (observation.contextChanged) {
        if (observation.inputId === feedback?.inputId && observation.channel === feedback.inputChannel) {
          if (captured) fields.baseline.value = "";
          observed = null;
          captured = null;
          message.textContent = "The MIDI program changed. Check the device before confirming the default.";
          updateStatus();
        }
        return;
      }
      if (learning && !view().running) {
        chooseParameter(activeRow, String(observation.cc));
        learning = false;
        fields.controller.value = observation.cc;
        feedback = { inputId: observation.inputId, inputChannel: observation.channel, inputCC: observation.cc, echo: true };
        captured = null;
        syncInputListening();
        message.textContent = `Learned CC ${observation.cc}.`;
      }
      if (observation.inputId === feedback?.inputId && observation.channel === feedback.inputChannel &&
          observation.cc === feedback.inputCC) observed = observation;
      updateStatus();
    },
    confirmPaste(clipboard) {
      const lanes = playback.tracks[view().page]?.lanes;
      const mismatched = clipboard.parameterSteps?.some((steps, index) =>
        Object.keys(steps).length && (clipboard.parameterAddresses?.[index] ?? null) !==
          (lanes?.[index] ? parameterAddressKey(lanes[index]) : null));
      return !mismatched || window.confirm("The copied locks use different lane assignments. Paste them into this track’s lanes?");
    }
  };
}
