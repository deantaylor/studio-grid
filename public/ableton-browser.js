const matchesTrack = (a, b) => a?.index === b?.index && a?.name === b?.name;
const parameterKey = ({ device, parameter }) => `${device}/${parameter}`;
const portName = (name) => name?.replace(/[():]/g, " ").trim().replace(/\s+/g, " ").toLowerCase();

export function mountAbletonBrowser({ root, form, send, changed, allowAllTracks = () => false, enableAllTracks }) {
  const status = root.querySelector("[data-live-connection]");
  const refresh = form.querySelector("[data-live-refresh]");
  const browseAll = form.querySelector("[data-live-browse-all]");
  const { liveTrack: track, liveParameter: parameter } = form.elements;
  let version = "";
  let nextRequest = 0;
  let pending;
  let catalogDirty = false;
  let tracks = null;
  let choices = [];
  let route;
  let desiredTrack = null;
  let desiredParameter = null;
  let loadedTrack = null;
  let error = "";
  let connectionError = "";
  let active = false;
  const parameters = new Map();

  root.querySelector("[data-live-reconnect]").onclick = () => send({ type: "live_reconnect" });
  browseAll.onclick = enableAllTracks;

  function update() {
    const text = connectionError || (version ? "Connected via Max for Live" : "Waiting for Studio Grid Bridge in Live");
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
    const found = choices.find((entry) => matchesTrack(entry, desiredTrack));
    track.value = found ? String(found.index) : "";
  }

  function matchMidiRoute() {
    return !allowAllTracks() && !route?.launcher && !!route?.outId;
  }

  function updateTrackChoices() {
    if (route?.launcher && !allowAllTracks()) {
      // The bridge appends the Main track after regular and return tracks.
      choices = tracks?.slice(-1) || [];
    } else if (matchMidiRoute()) {
      const port = portName(route.port);
      choices = (tracks || []).filter(({ midiInput }) => port && midiInput && !midiInput.allPorts &&
        Number.isInteger(midiInput.channel) && midiInput.channel === route.channel && portName(midiInput.port) === port);
    } else {
      choices = tracks || [];
    }
    track.replaceChildren(new Option("Select a Live track", ""), ...choices.map(({ index, name }) =>
      new Option(`${index + 1}. ${name}`, String(index))));
    restoreTrackChoice();
  }

  function preselectMatch() {
    if (!active || desiredTrack) return;
    const match = route?.launcher ? tracks?.at(-1) : matchMidiRoute() && choices.length === 1 ? choices[0] : null;
    if (!match) return;
    track.value = String(match.index);
    track.onchange?.();
  }

  function restoreParameterChoice() {
    const choice = desiredParameter && parameters.get(parameterKey(desiredParameter));
    parameter.value = choice && choice.native.deviceName === desiredParameter.deviceName &&
      choice.native.parameterName === desiredParameter.parameterName ? parameterKey(desiredParameter) : "";
  }

  function load() {
    if (!active || !version || pending || error) return;
    if (!tracks) return request("live_list_tracks");
    if (desiredTrack && !matchesTrack(loadedTrack, desiredTrack) && choices.some((entry) => matchesTrack(entry, desiredTrack))) {
      request("live_read_devices", { track: desiredTrack.index });
    }
  }

  function reload() {
    if (pending) {
      catalogDirty = true;
      return;
    }
    catalogDirty = false;
    tracks = null;
    error = "";
    updateTrackChoices();
    clearParameters();
    load();
  }
  refresh.onclick = reload;
  parameter.onchange = changed;

  function reset() {
    cancelRequest();
    catalogDirty = false;
    version = error = connectionError = "";
    tracks = null;
    updateTrackChoices();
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
    connection({ version: connected, error: detail }) {
      if (!connected && version) reset();
      version = connected;
      connectionError = detail || "";
      update();
      load();
    },
    connected: () => !!version,
    trackChoice: () => track.value === "" ? null : choices.find((entry) => entry.index === Number(track.value)),
    restoreTrackChoice,
    selected: () => parameters.get(parameter.value),
    show(liveTrack, assignment, midiRoute) {
      const reopening = !active && tracks;
      active = true;
      if (!matchesTrack(desiredTrack, liveTrack)) {
        clearParameters();
        error = "";
      }
      desiredTrack = liveTrack;
      desiredParameter = assignment?.native;
      route = midiRoute;
      if (reopening) return reload();
      updateTrackChoices();
      preselectMatch();
      restoreParameterChoice();
      load();
    },
    sync(busy, assigned, deviceChoice) {
      const needsBridgeUpdate = version && !pending && !error && matchMidiRoute() && tracks?.length &&
        !tracks.some((entry) => Object.hasOwn(entry, "midiInput"));
      browseAll.hidden = !needsBridgeUpdate;
      browseAll.disabled = busy;
      track.disabled = busy || !!pending || !choices.length;
      parameter.disabled = busy || !!pending || !parameters.size || track.value === "";
      refresh.disabled = busy || !!pending || !version;
      if (!version) return "Add Studio Grid Bridge to a MIDI track in Live.";
      if (pending) return "Waiting for Live…";
      if (error) return error;
      if (!tracks?.length) return "This Live Set has no tracks.";
      if (needsBridgeUpdate) {
        return "The Studio Grid Bridge.amxd loaded in Ableton Live uses an older version. Load the updated Max for Live device for automatic MIDI matching, or allow all Live tracks to choose manually.";
      }
      if (matchMidiRoute() && !route.port) return "Reconnect the configured MIDI output to match its Live track.";
      if (!choices.length) return "No Live track is set to this MIDI output and channel.";
      if (!allowAllTracks() && desiredTrack && track.value === "" && tracks.some((entry) => matchesTrack(entry, desiredTrack))) {
        if (route?.launcher) return "Choose the Main track for launcher locks, or allow all Live tracks in Settings.";
        return "The saved Live track is outside this MIDI route. Choose a matching track or enable access to all tracks in Settings.";
      }
      if (desiredTrack && track.value === "") return "The saved Live track has changed. Select it again.";
      if (!desiredTrack) return "Choose a Live track.";
      const selected = parameters.get(parameter.value);
      if (assigned?.inactive && (!selected || parameterKey(assigned.native) === parameter.value)) return "This lane is inactive. Choose a parameter and Save to reassign it.";
      if (assigned?.liveProblem && (!selected || parameterKey(assigned.native) === parameter.value)) return assigned.liveProblem;
      if (parameters.size && deviceChoice === "") return "Choose a Live device.";
      if (parameters.size && deviceChoice !== undefined && deviceChoice !== String(selected?.native.device)) return "Choose a Live parameter.";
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
        updateTrackChoices();
        preselectMatch();
      }
      if (reply.devices && previous.track === desiredTrack?.index) {
        clearParameters();
        loadedTrack = desiredTrack;
        for (const device of reply.devices) {
          const group = document.createElement("optgroup");
          group.label = device.name;
          group.dataset.deviceIndex = String(device.index);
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
