const matchesTrack = (a, b) => a?.index === b?.index && a?.name === b?.name;
const parameterKey = ({ device, parameter }) => `${device}/${parameter}`;

export function mountAbletonBrowser({ root, form, send, changed }) {
  const status = root.querySelector("[data-live-connection]");
  const refresh = form.querySelector("[data-live-refresh]");
  const { liveTrack: track, liveParameter: parameter } = form.elements;
  let version = "";
  let bridge = "";
  let nextRequest = 0;
  let pending;
  let catalogDirty = false;
  let tracks = null;
  let desiredTrack = null;
  let desiredParameter = null;
  let loadedTrack = null;
  let error = "";
  let connectionError = "";
  let active = false;
  const parameters = new Map();

  root.querySelector("[data-live-reconnect]").onclick = () => send({ type: "live_reconnect" });

  function update() {
    const text = connectionError || (version ?
      bridge ? `Connected via ${bridge}` : `Connected · Live ${version}` :
      "Waiting for Studio Grid Bridge or AbletonOSC in Live");
    if (status.textContent !== text) status.textContent = text;
    changed();
  }

  function cancelRequest() {
    clearTimeout(pending?.timer);
    pending = null;
  }

  function request(type, args = {}) {
    if (pending) return;
    const requestId = ++nextRequest;
    if (!send({ type, requestId, ...args })) {
      error = "Sequencer disconnected.";
      connectionError = error;
      return update();
    }
    const timer = setTimeout(() => {
      cancelRequest();
      if (catalogDirty) return reload();
      error = "The Live request timed out.";
      update();
    }, 35000);
    pending = { requestId, type, timer, ...args };
    update();
  }

  function clearParameters() {
    loadedTrack = null;
    parameters.clear();
    parameter.replaceChildren(new Option("Select a parameter", ""));
  }

  function restoreTrackChoice() {
    const found = tracks?.find((entry) => matchesTrack(entry, desiredTrack));
    track.value = found ? String(found.index) : "";
  }

  function restoreParameterChoice() {
    const choice = desiredParameter && parameters.get(parameterKey(desiredParameter));
    parameter.value = choice && choice.native.deviceName === desiredParameter.deviceName &&
      choice.native.parameterName === desiredParameter.parameterName ? parameterKey(desiredParameter) : "";
  }

  function load() {
    if (!active || !version || pending || error) return;
    if (!tracks) return request("live_list_tracks");
    if (desiredTrack && !matchesTrack(loadedTrack, desiredTrack) && tracks.some((entry) => matchesTrack(entry, desiredTrack))) {
      request("live_read_devices", { track: desiredTrack.index });
    }
  }

  function reload() {
    if (pending) return;
    catalogDirty = false;
    tracks = null;
    error = "";
    track.replaceChildren(new Option("Select a Live track", ""));
    clearParameters();
    load();
  }
  refresh.onclick = reload;
  parameter.onchange = changed;

  function reset() {
    cancelRequest();
    catalogDirty = false;
    version = bridge = error = connectionError = "";
    tracks = null;
    track.replaceChildren(new Option("Select a Live track", ""));
    clearParameters();
    update();
  }
  reset();

  return {
    reset,
    reload,
    catalogChanged() {
      if (pending) catalogDirty = true;
      else reload();
    },
    hide() { active = false; },
    connection({ version: connected, bridge: adapter, error: detail }) {
      if (!connected && version) reset();
      version = connected;
      bridge = adapter || "";
      connectionError = detail || "";
      update();
      load();
    },
    connected: () => !!version,
    trackChoice: () => track.value === "" ? null : tracks?.find((entry) => entry.index === Number(track.value)),
    restoreTrackChoice,
    selected: () => parameters.get(parameter.value),
    show(liveTrack, assignment) {
      active = true;
      if (!matchesTrack(desiredTrack, liveTrack)) {
        clearParameters();
        error = "";
      }
      desiredTrack = liveTrack;
      desiredParameter = assignment?.native;
      restoreTrackChoice();
      restoreParameterChoice();
      load();
    },
    sync(busy, assigned) {
      track.disabled = busy || !!pending || !tracks?.length;
      parameter.disabled = busy || !!pending || !parameters.size;
      refresh.disabled = busy || !!pending || !version;
      if (!version) return "Add Studio Grid Bridge to Live or enable the AbletonOSC control surface.";
      if (pending) return "Waiting for Live…";
      if (error) return error;
      if (!tracks?.length) return "This Live Set has no tracks.";
      if (desiredTrack && track.value === "") return "The saved Live track has changed. Select it again.";
      if (!desiredTrack) return "Choose a Live track.";
      const selected = parameters.get(parameter.value);
      if (assigned?.inactive && (!selected || parameterKey(assigned.native) === parameter.value)) return "This lane is inactive. Choose a parameter and Save to reassign it.";
      if (assigned?.liveProblem && (!selected || parameterKey(assigned.native) === parameter.value)) return assigned.liveProblem;
      if (selected && assigned?.live && parameterKey(assigned.native) === parameter.value) {
        return `Default ${Number(assigned.live.value.toPrecision(7))} · Range ${assigned.live.min}–${assigned.live.max}`;
      }
      return selected ? `Current value ${selected.value} · Range ${selected.min}–${selected.max}` :
        parameters.size ? "Choose a Live parameter." : "This track has no exposed parameters.";
    },
    receive(reply) {
      if (pending?.requestId !== reply.requestId) return;
      const previous = pending;
      cancelRequest();
      if (catalogDirty || reply.retry) return reload();
      if (reply.error) {
        error = reply.error;
        return update();
      }
      if (reply.tracks) {
        tracks = reply.tracks;
        track.replaceChildren(new Option("Select a Live track", ""), ...tracks.map(({ index, name }) =>
          new Option(`${index + 1}. ${name}`, String(index))));
        restoreTrackChoice();
      }
      if (reply.devices && previous.track === desiredTrack?.index) {
        clearParameters();
        loadedTrack = desiredTrack;
        for (const device of reply.devices) {
          const group = document.createElement("optgroup");
          group.label = device.name;
          for (const entry of device.parameters) {
            const native = { device: device.index, parameter: entry.index, deviceName: device.name, parameterName: entry.name };
            const id = parameterKey(native);
            parameters.set(id, { ...entry, native });
            const option = new Option(entry.name, id);
            option.disabled = entry.writable === false;
            group.append(option);
          }
          if (group.children.length) parameter.append(group);
        }
        restoreParameterChoice();
      }
      update();
      if (reply.tracks || reply.devices) load();
    }
  };
}
