import { NordG1 } from "./nord-g1.js";

const keyFor = (area, module, index) => `${area}/${module}/${index}`;
const keyForNative = ({ area, module, parameter }) => keyFor(area, module, parameter);
const ECHO_MS = 100;
const VALUE_POLL_MS = 500;
const EMULATOR_PC_PORT = "G1-Emu PC Port";

async function patchTopology(areas) {
  const shape = areas.map(({ id, modules }) => [id, modules.map(({ id, type }) => [id, type]).sort((a, b) => a[0] - b[0])]);
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(shape)));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function mountNordG1Browser({ form, connections, midi, requestMidiAccessSysex, slot, active, status, changed,
  slotsInUse, running, nearStep, owner, restore }) {
  const { g1Slot, g1Parameter } = form.elements;
  const g1Input = connections.querySelector("[name=g1Input]");
  const g1Output = connections.querySelector("[name=g1Output]");
  const connect = connections.querySelector("[data-g1-connect]");
  const disconnect = connections.querySelector("[data-g1-disconnect]");
  const connectionStatus = connections.querySelector("[data-g1-connection]");
  const refresh = form.querySelector("[data-g1-refresh]");
  const patches = new Map();
  const wanted = new Set();
  const revisions = new Map();
  let session = null;
  let busy = false;
  let error = "";
  let portList = "";
  let version = 0;
  let displayed = null;
  let selection = null;
  let polling = false;
  let pollTimer;
  let pollIndex = 0;
  let activity = 0;
  const connected = () => !!session?.device && !session.closed;

  function target(lane) {
    const patch = patches.get(lane.slot);
    if (!lane.native || !patch || lane.native.topology !== patch.topology) return null;
    const parameter = patch.parameters.get(keyForNative(lane.native));
    if (parameter?.native.type !== lane.native.type || parameter.native.min !== lane.native.min ||
        parameter.native.max !== lane.native.max) return null;
    return { patch, parameter };
  }

  function showPatch() {
    const patch = patches.get(slot()) || null;
    if (displayed === patch) return;
    displayed = patch;
    const options = [new Option("Select a parameter", "")];
    for (const area of patch?.areas || []) {
      for (const module of area.modules) {
        const group = document.createElement("optgroup");
        group.label = `${area.name} — ${module.name} [${module.id}]`;
        for (const parameter of module.parameters) {
          const key = keyFor(area.id, module.id, parameter.index);
          if (patch.parameters.has(key)) group.append(new Option(parameter.name, key));
        }
        if (group.children.length) options.push(group);
      }
    }
    g1Parameter.replaceChildren(...options);
    const selected = selection?.topology === patch?.topology && selection ? keyForNative(selection) : "";
    g1Parameter.value = patch?.parameters.has(selected) ? selected : "";
  }

  async function pump() {
    if (busy || polling || !session?.device || session.closed) return;
    const current = session;
    busy = true;
    try {
      for (const selected of wanted) {
        wanted.delete(selected);
        if (current !== session || selected >= current.device.slots) continue;
        const revision = revisions.get(selected);
        error = "";
        status();
        try {
          const { pid, areas } = await current.readPatch(selected);
          const topology = await patchTopology(areas);
          if (session !== current || current.closed || revision !== revisions.get(selected)) continue;
          const parameters = new Map();
          for (const area of areas) for (const module of area.modules) for (const parameter of module.parameters) {
            const { index, min, max, value, name } = parameter;
            if (value < min || value > max) continue;
            parameters.set(keyFor(area.id, module.id, index), {
              native: { area: area.id, module: module.id, parameter: index, type: module.type, topology, min, max },
              name, value, echoed: []
            });
          }
          patches.set(selected, { pid, areas, parameters, topology, version: ++version });
          changed();
        } catch (reason) {
          if (session === current && selected === slot()) error = reason.message;
        }
      }
    } finally {
      busy = false;
      status();
    }
  }

  function read(force = false) {
    if (!connected()) return;
    for (const selected of active() ? [slot(), ...slotsInUse()] : slotsInUse()) {
      if (!patches.has(selected) || (force && selected === slot())) wanted.add(selected);
    }
    void pump();
  }

  function patchChanged(selected) {
    revisions.set(selected, (revisions.get(selected) || 0) + 1);
    const hadPatch = patches.delete(selected);
    if (hadPatch) changed();
    if ((active() && slot() === selected) || slotsInUse().includes(selected)) {
      wanted.add(selected);
      void pump();
    }
  }

  function valuesChanged(selected, pid, values, snapshot = false) {
    const patch = patches.get(selected);
    if (!patch || patch.pid !== pid) return;
    const now = performance.now();
    let updated = false;
    for (const { area, module, index, value } of values) {
      const target = patch.parameters.get(keyFor(area, module, index));
      if (!target || value < target.native.min || value > target.native.max) continue;
      target.echoed = target.echoed.filter(({ until }) => until >= now);
      if (target.echoed.some((entry) => entry.value === value)) continue;
      // A section dump includes held locks as well as edited controls.
      if (snapshot && target.lastWrite === value) continue;
      if (target.value === value && target.lastWrite == null) continue;
      target.lastWrite = null;
      target.value = value;
      target.observation = (target.observation || 0) + 1;
      updated = true;
    }
    if (updated) {
      activity++;
      changed();
    }
  }

  function schedulePoll(delay = VALUE_POLL_MS) {
    clearTimeout(pollTimer);
    if (session?.device && !session.closed) pollTimer = setTimeout(pollValues, delay);
  }

  async function pollValues() {
    const current = session;
    if (!current?.device || current.closed) return;
    if (busy || !owner()) return schedulePoll();
    if (running()) {
      // The emulator has virtual ports. Physical PC MIDI can serialize reads
      // and writes on a DIN connection, so use incoming feedback there.
      if (current.input.name !== EMULATOR_PC_PORT || current.output.name !== EMULATOR_PC_PORT) return schedulePoll();
      if (nearStep()) return schedulePoll(25);
    }
    const slots = new Set(active() ? [slot(), ...slotsInUse()] : slotsInUse());
    const areas = [];
    for (const selected of slots) {
      const patch = patches.get(selected);
      for (const area of patch?.areas || []) {
        if (area.modules.some((module) => module.parameters.length)) areas.push({ selected, patch, area: area.id });
      }
    }
    if (!areas.length) return schedulePoll();
    const { selected, patch, area } = areas[pollIndex++ % areas.length];
    polling = true;
    const activityAtRequest = activity;
    let delay = VALUE_POLL_MS;
    try {
      const values = await current.readParameterValues(selected, area);
      if (session === current && patches.get(selected) === patch && activity === activityAtRequest) {
        valuesChanged(selected, patch.pid, values, true);
      }
    } catch {
      delay = 2500;
    } finally {
      polling = false;
      if (wanted.size) void pump();
      if (session === current) schedulePoll(delay);
    }
  }

  function syncPorts() {
    const collect = (ports) => [...(ports?.values() || [])]
      .filter((port) => port.state === "connected").map(({ id, name }) => [id, name || id]);
    const ports = [collect(midi()?.inputs), collect(midi()?.outputs)];
    const list = JSON.stringify(ports);
    if (list === portList) return;
    portList = list;
    for (const [index, select] of [g1Input, g1Output].entries()) {
      const current = select.value || localStorage.getItem(`studio_grid_${select.name}`);
      select.replaceChildren(new Option("Select a port", ""), ...ports[index].map(([id, name]) => new Option(name, id)));
      if (ports[index].some(([id]) => id === current)) select.value = current;
    }
  }

  connect.onclick = async () => {
    busy = true;
    error = "";
    status();
    try {
      const inputId = g1Input.value;
      const outputId = g1Output.value;
      const access = await requestMidiAccessSysex();
      const input = access.inputs.get(inputId);
      const output = access.outputs.get(outputId);
      if (input?.state !== "connected" || output?.state !== "connected") {
        throw new Error("Select the Nord G1’s PC MIDI input and output.");
      }
      session = new NordG1(input, output, patchChanged, undefined, valuesChanged, () => {
        clearTimeout(pollTimer);
        wanted.clear();
        patches.clear();
        queueMicrotask(changed);
      });
      await session.connect();
      localStorage.setItem("studio_grid_g1Input", input.id);
      localStorage.setItem("studio_grid_g1Output", output.id);
    } catch (reason) {
      session?.close();
      session = null;
      error = reason.message;
    } finally {
      busy = false;
      status();
    }
    if (session) {
      read();
      schedulePoll();
    }
  };

  disconnect.onclick = () => {
    error = "";
    restore();
    session.close();
    session = null;
    status();
  };
  refresh.onclick = () => read(true);
  g1Input.onchange = g1Output.onchange = status;
  g1Parameter.onchange = status;

  return {
    connected,
    syncConnection() {
      syncPorts();
      const online = connected();
      g1Input.disabled = g1Output.disabled = busy || online;
      connect.classList.toggle("hidden", online);
      connect.disabled = !owner() || busy || !g1Input.value || !g1Output.value;
      disconnect.classList.toggle("hidden", !online);
      disconnect.disabled = busy;
      const label = error || (online ? `Connected · OS ${session.device.version}` : busy ? "Connecting…" : "Disconnected");
      if (connectionStatus.textContent !== label) connectionStatus.textContent = label;
    },
    sync(trackBusy) {
      const online = connected();
      g1Slot.disabled = busy || trackBusy;
      for (const option of g1Slot.options) option.disabled = Number(option.value) >= (session?.device?.slots ?? 4);
      refresh.disabled = !online || busy || trackBusy || running();
      showPatch();
      const patch = patches.get(slot());
      g1Parameter.disabled = !online || trackBusy || !patch?.parameters.size;
      if (error) return error;
      if (!online) return "Connect Nord G1 in Settings → Adapters.";
      if (!patch) return busy ? "Reading the Nord G1 patch…" : `Connected · OS ${session.device.version}`;
      const selected = patch.parameters.get(g1Parameter.value);
      return `Slot ${"ABCD"[slot()]}${selected ? ` · Default ${selected.value}` : ` · ${patch.parameters.size} parameters`}`;
    },
    select(lane) {
      selection = lane?.native || null;
      const live = lane && target(lane);
      g1Parameter.value = live ? keyForNative(selection) : "";
    },
    selected() { return patches.get(slot())?.parameters.get(g1Parameter.value); },
    resolve(lane) {
      const live = target(lane);
      return live ? { ...lane, baseline: { ...lane.baseline, value: live.parameter.value },
        live: { version: live.patch.version, observation: live.parameter.observation } } : lane;
    },
    output: () => session?.output,
    write(lane, value, timestamp) {
      const live = target(lane);
      if (!live || lane.live?.version !== live.patch.version || !session || session.closed) return false;
      const now = performance.now();
      live.parameter.echoed = live.parameter.echoed.filter(({ until }) => until >= now);
      const echo = { value, until: Math.max(now, timestamp || 0) + ECHO_MS };
      live.parameter.echoed.push(echo);
      const previousWrite = live.parameter.lastWrite;
      live.parameter.lastWrite = value;
      activity++;
      try {
        if (session.writeParameter(lane.slot, live.patch.pid, lane.native, value, timestamp)) return true;
      } catch {
        // The next editor session must read the patch again.
        session.close();
      }
      live.parameter.lastWrite = previousWrite;
      live.parameter.echoed = live.parameter.echoed.filter((entry) => entry !== echo);
      return false;
    },
    read
  };
}
