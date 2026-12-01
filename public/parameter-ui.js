import {
  isLauncherParameterPage, isLockCC, LAUNCHER_PARAMETER_PAGE, PARAMETER_LANE_COUNT, SPECIAL_CONTROLLERS
} from "./parameter-midi.js";
import { parameterAddressKey, parameterValue } from "./parameter-target.js";
import { mountNordG1Browser } from "./nord-g1-browser.js";

const DRAG_DISTANCE = 4;

function fillRatio(lane, value) {
  const min = lane?.native?.min ?? 0;
  const max = lane?.native?.max ?? 127;
  return (value - min) / (max - min || 1);
}

export function mountParameterUI({ view, playback, ableton, midi, requestMidiAccessSysex, g1Changed, nearStep, listen, send, resize, report, syncSelect }) {
  const strip = document.getElementById("parameter-strip");
  const toggle = document.getElementById("parameter-toggle");
  const reveal = document.getElementById("parameter-strip-reveal");
  const selectors = document.getElementById("parameter-lanes");
  const columns = document.getElementById("parameter-steps");
  const menu = document.getElementById("parameter-step-menu");
  const dialog = document.getElementById("parameter-settings");
  const form = dialog.querySelector("form");
  const fields = form.elements;
  fields.controller.replaceChildren(new Option("Select a CC", ""),
    ...Array.from({ length: 120 }, (_, cc) => new Option(`CC ${cc}`, String(cc))));
  fields.launcherChannel.replaceChildren(...Array.from({ length: 16 }, (_, index) => new Option(index + 1)));
  const selectedCC = () => fields.controller.value === "" ? NaN : Number(fields.controller.value);
  const launcherMidiFields = form.querySelectorAll("[data-launcher-midi]");
  const destinationLegend = form.querySelector("[data-parameter-destination]");

  const save = form.querySelector('[type="submit"]');
  const status = dialog.querySelector("[data-status]");
  const message = dialog.querySelector("[data-message]");
  const learn = dialog.querySelector("[data-learn]");
  const capture = dialog.querySelector("[data-capture]");
  const refresh = dialog.querySelector("[data-refresh]");
  const connections = document.getElementById("settings-panel-adapters");
  const connectG2 = connections.querySelector("[data-g2-connect]");
  const disconnectG2 = connections.querySelector("[data-g2-disconnect]");
  const g2Connection = connections.querySelector("[data-g2-connection]");
  const inspectG2 = document.getElementById("g2-open-browser");
  const g1Track = form.querySelector("[data-g1-track]");
  const clear = dialog.querySelector("[data-clear]");
  const confirmation = dialog.querySelector("[data-track-confirmation]");
  const confirmationMessage = confirmation.querySelector("[data-confirmation-message]");
  const cancelConfirmation = confirmation.querySelector("[data-confirmation-cancel]");
  const applyConfirmation = confirmation.querySelector("[data-confirmation-apply]");
  const g2Patches = new Map();
  const g2Options = new Map();
  let g2Authorized = false;
  let g2Request = 0;
  let g2Pending = null;
  let g2Error = "";
  let g2Disconnecting = false;
  let devicePending = false;
  let trackConfirmation = null;
  const selection = Array(9).fill(0);
  let editingPage = null;
  let editingLane = 0;
  let editingRoute = null;
  let assigned = null;
  let learning = false;
  let feedback = null;
  let draftCC = NaN;
  let observed = null;
  let captured = null;
  let pointer = null;
  let context = null;
  let identity = "";
  let defaultFill = "";
  const g1 = mountNordG1Browser({
    form, connections, midi, requestMidiAccessSysex, slot: () => editingDevice().slot,
    active: () => dialog.open && editingDevice().adapter === "g1", status: updateStatus,
    changed: g1Changed, nearStep, running: () => view().running, owner: () => playback.owner,
    slotsInUse: () => [...new Set(playback.tracks.filter((track) =>
      track?.device.adapter === "g1" && track.lanes.some(Boolean)).map((track) => track.device.slot))],
    restore: () => playback.releaseAdapter("g1")
  });
  // Track the same layout animation that moves the toolbar below the lane.
  let revealHeight = 0;
  new ResizeObserver(([entry]) => {
    const height = entry.contentRect.height;
    if (height === revealHeight) return;
    revealHeight = height;
    resize();
  }).observe(reveal);

  function edit(target, changes) {
    send({ type: "set_parameter_step", ...target, ...changes });
  }

  function targetAt(index) {
    const { page, pattern, bar } = view();
    return { ...laneTarget(page, selection[page]), pattern, step: bar * 16 + index };
  }

  function laneTarget(page, lane) {
    return page === 0 ? { page: LAUNCHER_PARAMETER_PAGE + lane, lane: 0 } : { page, lane };
  }

  function updatePointer(event, button) {
    if (Math.abs(event.clientY - pointer.y) >= DRAG_DISTANCE) pointer.drag = true;
    if (!pointer.drag) return;
    const rect = button.getBoundingClientRect();
    const lane = laneAt(pointer.target);
    const min = lane?.native?.min ?? 0;
    const max = lane?.native?.max ?? 127;
    pointer.value = parameterValue(lane, min + (rect.bottom - event.clientY) / rect.height * (max - min));
    paint(button, pointer.value, true, lane);
  }

  function laneAt({ page, lane }) {
    return playback.tracks[page]?.lanes[lane];
  }

  const laneButtons = Array.from({ length: PARAMETER_LANE_COUNT }, (_, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "parameter-lane-selector";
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
    button.append(document.createElement("span"));
    button.onpointerdown = (event) => {
      if (event.button !== 0 || !(event.metaKey || event.ctrlKey)) return;
      event.preventDefault();
      pointer = { id: event.pointerId, target: targetAt(index), y: event.clientY, drag: false };
      button.setPointerCapture(event.pointerId);
    };
    button.onpointermove = (event) => {
      if (pointer?.id === event.pointerId) updatePointer(event, button);
    };
    button.onpointerup = (event) => {
      if (pointer?.id !== event.pointerId) return;
      updatePointer(event, button);
      const { target, drag, value } = pointer;
      pointer = null;
      edit(target, { lock: drag ? value : null });
      render();
    };
    button.onlostpointercapture = button.onpointercancel = () => {
      if (!pointer) return;
      pointer = null;
      render();
    };
    button.oncontextmenu = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const target = targetAt(index);
      const step = playback.tracks[target.page]?.steps[target.pattern]?.[target.lane]?.[target.step];
      context = { target, slide: !step?.slide };
      menu.textContent = step?.slide ? "Remove Slide" : "Slide";
      menu.style.left = `${button.offsetLeft}px`;
      menu.hidden = false;
      menu.focus();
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

  menu.onclick = () => {
    if (context) edit(context.target, { slide: context.slide });
    menu.hidden = true;
  };
  document.addEventListener("pointerdown", (event) => {
    if (event.target !== menu) menu.hidden = true;
  });
  menu.onkeydown = (event) => {
    if (event.key === "Escape") menu.hidden = true;
  };

  function paint(button, value, locked, lane) {
    const text = value == null ? "" : String(value);
    if (button.dataset.value !== text) button.dataset.value = text;
    button.classList.toggle("locked", locked);
    button.classList.toggle("unknown", value == null);
    if (locked) {
      const fill = String(fillRatio(lane, value));
      if (button.style.getPropertyValue("--parameter-lock-fill") !== fill) {
        button.style.setProperty("--parameter-lock-fill", fill);
      }
    }
  }

  function render() {
    const { page, pattern, bar, length, playheadColumn, playheadColor, trackColor } = view();
    if (reveal.inert) return;
    const selected = selection[page];
    const nextIdentity = `${page}/${pattern}/${bar}/${selected}`;
    const viewChanged = identity !== nextIdentity;
    if (viewChanged) {
      pointer = null;
      menu.hidden = true;
      identity = nextIdentity;
    }
    const target = laneTarget(page, selected);
    const track = playback.tracks[target.page];
    const lane = track?.lanes[target.lane];
    const laneStatus = playback.status(target.page, target.lane);
    const baseline = lane?.baseline?.value;
    const displayedBaseline = lane?.adapter === "live" && lane.live
      ? Number(lane.live.value.toPrecision(7)) : baseline;
    const baselineLabel = baseline == null ? "Default unknown" :
      laneStatus.valid ? `Default ${displayedBaseline}` : `Saved default ${displayedBaseline}, confirmation required`;
    const steps = track?.steps[pattern]?.[target.lane];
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
      const label = laneAt(laneTarget(page, index))?.name || `Lane ${index + 1}`;
      const pressed = String(index === selected);
      if (button.getAttribute("aria-pressed") !== pressed) button.setAttribute("aria-pressed", pressed);
      if (button.title !== label) {
        button.title = label;
        button.setAttribute("aria-label", label);
      }
    });
    stepButtons.forEach((button, index) => {
      const abs = bar * 16 + index;
      const step = steps?.[abs];
      const locked = step?.lock != null;
      const disabled = abs >= length;
      if (button.disabled !== disabled) button.disabled = disabled;
      const sliding = locked && !!step.slide && !disabled;
      button.classList.toggle("sliding", sliding);
      button.classList.toggle("playing", !disabled && index === playheadColumn);
      const value = locked ? parameterValue(lane, step.lock) : baseline;
      const title = `Step ${abs + 1}, ${locked ? `lock ${value}` : baselineLabel}${sliding ? ", slide" : ""}`;
      if (button.title !== title) {
        button.title = title;
        button.setAttribute("aria-label", title);
      }
      if (pointer?.target.step !== abs) paint(button, value, locked, lane);
    });
  }

  toggle.onclick = () => {
    const expanded = reveal.inert;
    if (!expanded) {
      if (reveal.contains(document.activeElement) || document.activeElement === menu) toggle.focus();
      menu.hidden = true;
      pointer = null;
    }
    reveal.inert = !expanded;
    toggle.setAttribute("aria-expanded", String(expanded));
    render();
  };

  function syncInputListening() {
    listen({ armed: learning, inputId: feedback?.inputId });
  }

  function editingDevice() {
    return playback.tracks[editingPage]?.device || { adapter: "midi", slot: 0 };
  }

  function syncDeviceFields() {
    const { adapter, slot } = editingDevice();
    fields.adapter.value = adapter;
    fields.g2Slot.value = String(slot);
    fields.g1Slot.value = String(slot);
    inspectG2.dataset.slot = String(slot);
    if (adapter === "live") ableton.restoreTrackChoice();
  }

  function confirmTrackChange(label, detail, action, field) {
    trackConfirmation = { action, field };
    confirmationMessage.textContent = detail;
    applyConfirmation.textContent = label;
    updateStatus();
    cancelConfirmation.focus();
  }

  function closeTrackConfirmation() {
    const field = trackConfirmation?.field;
    trackConfirmation = null;
    if (field) syncDeviceFields();
    updateStatus();
    return field;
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
    const adapters = [["midi", "Generic MIDI", true], ["g1", "Nord G1", g1.connected()], ["g2", "Nord G2", g2Authorized],
      ["live", "Ableton Live", ableton.connected()]];
    const options = adapters.filter(([id, , online]) => online || id === adapter).map(([id, label, online]) => {
      const option = new Option(online ? label : `${label} (disconnected)`, id);
      option.disabled = !online;
      return option;
    });
    if (fields.adapter.innerHTML !== options.map((option) => option.outerHTML).join("")) {
      fields.adapter.replaceChildren(...options);
      fields.adapter.value = adapter;
    }
    const trackBusy = devicePending || !!g2Pending || !!trackConfirmation;
    g1Track.hidden = !g1Selected;
    confirmation.hidden = !trackConfirmation;
    fields.adapter.disabled = trackBusy;
    fields.g2Slot.disabled = fields.adapter.disabled;
    inspectG2.disabled = trackBusy || !g2Patches.has(slot);
    clear.disabled = !assigned || trackBusy;
    fields.lane.disabled = trackBusy;
    for (const field of form.querySelectorAll("[data-g2-track]")) field.hidden = !native || !g2Authorized;
    for (const field of form.querySelectorAll("[data-g2-lane]")) field.hidden = !native;
    for (const field of form.querySelectorAll("[data-g1-lane]")) field.hidden = !g1Selected;
    for (const field of form.querySelectorAll("[data-live-track-field], [data-live-lane]")) field.hidden = !liveSelected;
    for (const field of form.querySelectorAll("[data-generic-lane]")) field.hidden = adapter !== "midi";
    const launcherMidi = isLauncherParameterPage(editingPage) && adapter === "midi";
    for (const field of launcherMidiFields) field.hidden = !launcherMidi;
    if (launcherMidi) {
      syncLauncherOutputs(fields.launcherOutput.value);
      fields.launcherOutput.disabled = trackBusy;
      fields.launcherChannel.disabled = trackBusy;
    }
    fields.g2Parameter.disabled = trackBusy || !g2Options.size;
    if (liveSelected) {
      const liveStatus = ableton.sync(trackBusy, playback.tracks[editingPage]?.lanes[editingLane]);
      if (status.textContent !== liveStatus) status.textContent = liveStatus;
      capture.hidden = true;
      save.textContent = "Save";
      save.disabled = fields.liveParameter.disabled || !ableton.selected();
      return;
    }
    if (g1Selected) {
      const deviceStatus = g1.sync(trackBusy);
      if (status.textContent !== deviceStatus) status.textContent = deviceStatus;
      capture.hidden = true;
      save.textContent = "Save";
      save.disabled = fields.g1Parameter.disabled || !g1.selected();
      return;
    }
    if (native) {
      const patch = g2Patches.get(slot);
      const selected = g2Options.get(fields.g2Parameter.value);
      const patchStatus = patch ? `Slot ${"ABCD"[slot]} · Variation ${patch.activeVariation + 1}` : "Waiting for the selected slot…";
      status.textContent = g2Pending ? "Reading the Nord G2 over USB…" : !g2Authorized ? "Connect Nord G2 in Settings → Adapters." :
        selected ? `${patchStatus} · Default ${selected.value}` : patchStatus;
      capture.hidden = true;
      save.textContent = "Save";
      save.disabled = fields.g2Parameter.disabled || !selected;
      return;
    }
    save.disabled = trackBusy;
    if (learning && view().running) {
      learning = false;
      syncInputListening();
      message.textContent = "MIDI Learn stopped when playback started.";
    }
    const current = playback.status(editingPage, editingLane);
    const observedValue = observed?.value;
    const baseline = assigned?.baseline;
    const baselineText = baseline ? `${baseline.value} (${baseline.source}${current.valid ? "" : ", confirm before playback"})` : "Unknown";
    const statusText = `${feedback ? `Observed ${observedValue ?? "unknown"} · ` : ""}Last sent ${current.lastSent ?? "—"} · Default ${baselineText}`;
    const saveText = !view().running && fields.baseline.value !== "" ? "Save & Send" : "Save";
    if (save.textContent !== saveText) save.textContent = saveText;
    if (status.textContent !== statusText) status.textContent = statusText;
    capture.hidden = !feedback;
    capture.disabled = current.automating || !observed;
    refresh.disabled = !baseline;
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

  function loadAssignment() {
    assigned = playback.tracks[editingPage]?.lanes[editingLane] || null;
    const { adapter, liveTrack } = editingDevice();
    editingRoute = adapter === "midi" ? { ...view().route(editingPage) } : null;
    const launcher = isLauncherParameterPage(editingPage);
    const legend = launcher ? "Launcher lane destination" : "Track";
    if (destinationLegend.textContent !== legend) destinationLegend.textContent = legend;
    fields.lane.value = String(launcher ? editingPage - LAUNCHER_PARAMETER_PAGE : editingLane);
    syncSelect(fields.lane);
    if (launcher && adapter === "midi") {
      syncLauncherOutputs(editingRoute.outId);
      fields.launcherChannel.value = String(editingRoute.channel || 1);
      syncSelect(fields.launcherChannel);
    }
    syncDeviceFields();
    if (adapter === "live") ableton.show(liveTrack, assigned);
    else ableton.hide();
    rebuildG2Picker();
    g1.select(adapter === "g1" ? assigned : null);
    fields.parameterName.value = assigned?.name || "";
    fields.controller.value = assigned?.cc ?? "";
    draftCC = selectedCC();
    feedback = assigned?.inputId ? {
      inputId: assigned.inputId, inputChannel: assigned.inputChannel,
      inputCC: assigned.inputCC, echo: assigned.echo
    } : null;
    fields.baseline.value = assigned?.baseline?.value ?? "";
    learning = false;
    captured = null;
    observed = playback.status(editingPage, editingLane).observed;
    message.textContent = "";
    updateStatus();
  }

  function open(page = view().page, lane = selection[page]) {
    const target = laneTarget(page, lane);
    editingPage = target.page;
    editingLane = target.lane;
    loadAssignment();
    const { adapter } = editingDevice();
    if (!dialog.open) dialog.showModal();
    syncInputListening();
    updateStatus();
    if (adapter === "g1") void g1.read();
    if (adapter === "g2" && g2Authorized && !g2Patches.has(editingDevice().slot)) readG2(false);
  }
  document.getElementById("parameter-configure").onclick = () => open();
  fields.lane.onchange = () => {
    open(isLauncherParameterPage(editingPage) ? 0 : editingPage, Number(fields.lane.value));
  };
  fields.launcherOutput.onchange = fields.launcherChannel.onchange = () => {
    fields.baseline.value = "";
    feedback = null;
    learning = false;
    observed = null;
    captured = null;
    syncInputListening();
    updateStatus();
  };
  function changeDevice(adapter, slot, liveTrack = null) {
    const current = editingDevice();
    if (current.adapter === adapter && current.slot === slot &&
        current.liveTrack?.index === liveTrack?.index && current.liveTrack?.name === liveTrack?.name) return;
    const sendChange = () => {
      devicePending = !!send({ type: "set_parameter_device", page: editingPage, adapter, slot, liveTrack });
      if (!devicePending) syncDeviceFields();
      message.textContent = devicePending ? "Updating the destination…" : "The sequencer is disconnected. Try again after it reconnects.";
      updateStatus();
    };
    if (playback.tracks[editingPage]?.lanes.some(Boolean)) {
      const switchingAdapter = adapter !== current.adapter;
      confirmTrackChange(switchingAdapter ? "Switch adapter" : adapter === "live" ? "Change Live track" : "Change slot",
        isLauncherParameterPage(editingPage) ? "This clears this lane’s assignment and keeps its step locks." :
          "This clears the track’s lane assignments and keeps its step locks.", sendChange,
        switchingAdapter ? fields.adapter : adapter === "live" ? fields.liveTrack : adapter === "g1" ? fields.g1Slot : fields.g2Slot);
    } else {
      sendChange();
    }
  }
  fields.adapter.onchange = () => {
    const adapter = fields.adapter.value;
    if (adapter === editingDevice().adapter) return;
    changeDevice(adapter, adapter === "g1" || adapter === "g2" ? editingDevice().slot : 0);
  };
  fields.g2Slot.onchange = () => changeDevice("g2", Number(fields.g2Slot.value));
  fields.g1Slot.onchange = () => changeDevice("g1", Number(fields.g1Slot.value));
  fields.liveTrack.onchange = () => changeDevice("live", 0, ableton.trackChoice());
  connectG2.onclick = () => readG2(true);
  disconnectG2.onclick = () => {
    if (send({ type: "g2_disconnect" })) {
      g2Disconnecting = true;
      updateStatus();
    }
  };
  cancelConfirmation.onclick = () => {
    const field = closeTrackConfirmation();
    (field?.__customSelect?.trigger || field)?.focus();
  };
  applyConfirmation.onclick = () => {
    const action = trackConfirmation?.action;
    trackConfirmation = null;
    action?.();
    updateStatus();
  };
  fields.g2Parameter.onchange = updateStatus;
  dialog.onclose = () => {
    ableton.hide();
    closeTrackConfirmation();
    learning = false;
    listen();
  };
  for (const close of dialog.querySelectorAll("[data-close]")) close.onclick = () => dialog.close();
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
    fields.baseline.value = observed.value;
    captured = observed;
    message.textContent = "Save to accept the observed value as the default.";
    updateStatus();
  };
  refresh.onclick = () => {
    if (!assigned?.baseline) return;
    fields.baseline.value = assigned.baseline.value;
    message.textContent = "Check the device value, then save to confirm the default.";
    updateStatus();
  };
  clear.onclick = () => {
    if (send({ type: "set_parameter_assignment", page: editingPage, lane: editingLane, assignment: null })) {
      message.textContent = "Saving…";
    }
  };
  fields.controller.onchange = () => {
    if (feedback && selectedCC() !== draftCC) {
      feedback = null;
      syncInputListening();
    }
    observed = null;
    captured = null;
    fields.baseline.value = "";
    updateStatus();
  };
  fields.baseline.oninput = () => {
    captured = null;
    updateStatus();
  };
  form.onsubmit = (event) => {
    event.preventDefault();
    if (save.disabled) return;
    const id = (editingDevice().adapter !== "live" && assigned?.id) || Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
    if (editingDevice().adapter === "live") {
      const selected = ableton.selected();
      if (selected && send({ type: "set_parameter_assignment", page: editingPage, lane: editingLane,
        assignment: { id, name: fields.parameterName.value || selected.name, native: selected.native }
      })) message.textContent = "Saving…";
      return;
    }
    if (editingDevice().adapter === "g2") {
      const selected = g2Options.get(fields.g2Parameter.value);
      if (!selected || save.disabled) return;
      const { patch, area, module, parameter } = selected;
      if (send({ type: "g2_bind_lane", page: editingPage, lane: editingLane, id,
        name: fields.parameterName.value, topology: patch.topology,
        native: { area: area.id, module: module.id, parameter: parameter.index,
          type: module.type ?? 0, min: parameter.min, max: parameter.max }
      })) message.textContent = "Saving…";
      return;
    }
    if (editingDevice().adapter === "g1") {
      const selected = g1.selected();
      if (!selected) return;
      const { native, name, value } = selected;
      if (send({ type: "set_parameter_assignment", page: editingPage, lane: editingLane,
        assignment: { id, name: fields.parameterName.value || name, native, baseline: { value, at: Date.now() } }
      })) message.textContent = "Saving…";
      return;
    }
    const cc = selectedCC();
    if (!isLockCC(cc)) {
      message.textContent = "Select a MIDI CC.";
      return;
    }
    const launcherRoute = isLauncherParameterPage(editingPage)
      ? { outId: fields.launcherOutput.value, channel: Number(fields.launcherChannel.value) } : undefined;
    const { outId, channel } = launcherRoute ?? view().route(editingPage) ?? {};
    if (launcherRoute && !outId) {
      message.textContent = "Select a MIDI output for this launcher lane.";
      return;
    }
    const same = assigned?.cc === cc && assigned.outId === outId && assigned.channel === channel;
    const specialConfirmed = SPECIAL_CONTROLLERS.has(cc) ?
      !!(same && assigned.specialConfirmed) || window.confirm(`CC ${cc} has a special MIDI function. Use it for parameter locks?`) : false;
    if (SPECIAL_CONTROLLERS.has(cc) && !specialConfirmed) return;
    const value = fields.baseline.valueAsNumber;
    const currentBaseline = same ? assigned.baseline : null;
    const baseline = Number.isFinite(value) ? (currentBaseline?.value === value && !captured ? currentBaseline :
      { value, source: captured ? "observed" : "manual", at: Date.now() }) : null;
    const confirmBaseline = !!baseline;
    if (confirmBaseline && !launcherRoute && (outId !== editingRoute.outId || channel !== editingRoute.channel)) {
      message.textContent = "The track’s MIDI output changed. Reopen the editor to check its default.";
      return;
    }
    if (confirmBaseline && midi()?.outputs.get(outId)?.state !== "connected") {
      message.textContent = launcherRoute ? "Select a connected MIDI output to confirm the default." :
        "Set a connected MIDI output on the track to confirm its default.";
      return;
    }
    const assignment = {
      cc, id, name: fields.parameterName.value, specialConfirmed, baseline,
      ...feedback
    };
    learning = false;
    syncInputListening();
    if (send({
      type: "set_parameter_assignment", page: editingPage, lane: editingLane, assignment,
      launcherRoute, confirmBaseline, expectedRoute: confirmBaseline ? { outId, channel } : undefined
    })) message.textContent = "Saving…";
  };

  return {
    render, updateStatus, open,
    adapterConnected: (adapter) => adapter === "live" ? ableton.connected() : adapter === "g1" ? g1.connected() : adapter === "g2" && g2Authorized,
    refreshG1: g1.read,
    resolveG1: g1.resolve,
    writeG1: g1.write,
    deviceSaved() {
      devicePending = false;
      if (dialog.open) {
        loadAssignment();
        syncInputListening();
        const { adapter, slot } = editingDevice();
        if (adapter === "g2" && g2Authorized) readG2(false);
        if (adapter === "g1") void g1.read();
      }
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
    },
    g2SlotUpdate({ slot, patch }) {
      g2Authorized = true;
      g2Error = "";
      g2Patches.set(slot, patch);
      if (dialog.open && editingDevice().slot === slot && editingDevice().adapter === "g2") {
        rebuildG2Picker(true);
        updateStatus();
      }
    },
    g2Disconnected() {
      devicePending = false;
      closeTrackConfirmation();
      syncDeviceFields();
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
      if (dialog.open && message.textContent === "Saving…") {
        loadAssignment();
        dialog.close();
      }
      render();
    },
    error(error) {
      if (devicePending) {
        devicePending = false;
        syncDeviceFields();
        updateStatus();
      }
      if (dialog.open) message.textContent = error;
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
        learning = false;
        if (selectedCC() !== observation.cc || captured) fields.baseline.value = "";
        fields.controller.value = observation.cc;
        draftCC = observation.cc;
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
