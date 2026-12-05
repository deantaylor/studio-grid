// Runs in Max's JavaScript engine, on Live's main thread.
autowatch = 0;
inlets = 1;
outlets = 1;

var ready = false;
var ownDevice = 0;
var activeTest = null;
// This catalog entry keeps its address when devices are inserted or removed.
var sendDeviceIndex = 2147483647;

function init() {
  ownDevice = Number(new LiveAPI(null, "this_device").id);
  ready = ownDevice > 0;
}

function object(id) {
  return new LiveAPI(null, "id " + id);
}

function scalar(api, property) {
  var value = api.get(property);
  return Array.isArray(value) ? value[0] : value;
}

function objectIds(atoms) {
  var ids = [];
  if (!Array.isArray(atoms)) return ids;
  for (var i = 0; i + 1 < atoms.length; i++) {
    if (atoms[i] === "id" && Number(atoms[i + 1]) > 0) ids.push(Number(atoms[++i]));
  }
  return ids;
}

function children(api, name) {
  return objectIds(api.get(name));
}

var subscriptions = {};
var layoutPeers = {};
var layoutObservers = {};
var layoutTask = null;

function queueLayoutChange() {
  if (layoutTask) return;
  layoutTask = new Task(function () {
    layoutTask = null;
    refreshLayoutObservers();
    Object.keys(layoutPeers).forEach(function (peer) {
      outlet(0, "event", JSON.stringify({ peer: Number(peer), event: "layout" }));
    });
  }, this);
  layoutTask.schedule(30);
}

function watchList(api, property, wanted) {
  var key = api.id + "/" + property;
  var ids = children(api, property);
  wanted[key] = true;
  if (!layoutObservers[key]) {
    var entry = { items: ids.join("/") };
    entry.api = new LiveAPI(function (atoms) {
      if (atoms[0] !== property) return;
      var items = objectIds(atoms).join("/");
      if (entry.items === items) return;
      entry.items = items;
      queueLayoutChange();
    }, "id " + api.id);
    layoutObservers[key] = entry;
    entry.api.property = property;
  } else {
    layoutObservers[key].items = ids.join("/");
  }
  return ids;
}

function watchDevices(container, wanted) {
  watchList(container, "devices", wanted).forEach(function (id) {
    var device = object(id);
    if (Number(scalar(device, "can_have_chains")) !== 1) return;
    watchList(device, "chains", wanted).concat(watchList(device, "return_chains", wanted)).forEach(function (chainId) {
      watchDevices(object(chainId), wanted);
    });
  });
}

function refreshLayoutObservers() {
  var wanted = {};
  if (Object.keys(layoutPeers).length) {
    var song = new LiveAPI(null, "live_set");
    var ids = watchList(song, "tracks", wanted).concat(watchList(song, "return_tracks", wanted), children(song, "master_track"));
    ids.forEach(function (id) { watchDevices(object(id), wanted); });
  }
  Object.keys(layoutObservers).forEach(function (key) {
    if (wanted[key]) return;
    layoutObservers[key].api.property = "";
    delete layoutObservers[key];
  });
}

function trackIds() {
  var song = new LiveAPI(null, "live_set");
  return children(song, "tracks").concat(children(song, "return_tracks"), children(song, "master_track"));
}

function tracks() {
  return trackIds().map(function (id, index) {
    var track = object(id);
    return { index: index, name: String(scalar(track, "name")), midiInput: midiInput(track) };
  });
}

function routingName(track, property) {
  var raw = track.get(property);
  if (Array.isArray(raw)) {
    raw = raw[0] === "dictionary" ? new Dict(raw[1]).stringify() : raw.join(" ");
  }
  var routing = typeof raw === "string" ? JSON.parse(raw) : raw;
  return String((routing[property] || routing).display_name || "").trim();
}

function midiInput(track) {
  if (Number(scalar(track, "has_midi_input")) !== 1) return null;
  try {
    var port = routingName(track, "input_routing_type");
    var channelName = routingName(track, "input_routing_channel");
    var match = /^(?:ch(?:annel)?\.?\s*)?(\d+)$/i.exec(channelName);
    var channel = match ? Number(match[1]) : null;
    if (!port || /^no input$/i.test(port) ||
        (channel === null ? !/^all channels$/i.test(channelName) : channel < 1 || channel > 16)) return null;
    return { port: port, channel: channel, allPorts: /^all ins$/i.test(port) };
  } catch (error) {
    return null;
  }
}

// Preserve the indexes of top-level devices in saved assignments.
function appendDevices(container, prefix, result, nested) {
  children(container, "devices").forEach(function (id) {
    var device = object(id);
    var name = prefix + String(scalar(device, "name"));
    result.push({ id: id, name: name });
    if (Number(scalar(device, "can_have_chains")) !== 1) return;
    children(device, "chains").concat(children(device, "return_chains")).forEach(function (chainId) {
      var chain = object(chainId);
      appendDevices(chain, name + " / " + String(scalar(chain, "name")) + " / ", nested, nested);
    });
  });
}

function trackDevices(index) {
  var id = trackIds()[index];
  if (!id) throw Error("The Live track is no longer available.");
  var nested = [];
  var top = [];
  appendDevices(object(id), "", top, nested);
  return top.concat(nested);
}

function parameterIds(track, device) {
  if (device === sendDeviceIndex) {
    var trackId = trackIds()[track];
    if (!trackId) return [];
    var mixer = children(object(trackId), "mixer_device")[0];
    return mixer ? children(object(mixer), "sends") : [];
  }
  var entry = trackDevices(track)[device];
  if (!entry || entry.id === ownDevice) return [];
  return children(object(entry.id), "parameters");
}

function canWrite(parameter) {
  return Number(scalar(parameter, "is_enabled")) === 1 && [0, 1].indexOf(Number(scalar(parameter, "state"))) !== -1 &&
    Number(scalar(parameter, "automation_state")) === 0;
}

function parameterDetails(parameter, index, device) {
  var name = String(scalar(parameter, "name"));
  if (device === sendDeviceIndex) {
    var returnId = children(new LiveAPI(null, "live_set"), "return_tracks")[index];
    if (returnId) name = "Send " + String.fromCharCode(65 + index) + " — " + String(scalar(object(returnId), "name"));
  }
  return {
    index: index, id: Number(parameter.id), name: name,
    value: Number(scalar(parameter, "value")), min: Number(scalar(parameter, "min")),
    max: Number(scalar(parameter, "max")), quantized: Number(scalar(parameter, "is_quantized")) === 1,
    writable: canWrite(parameter)
  };
}

function readParameters(track, device, start) {
  var ids = parameterIds(track, device);
  var end = Math.min(start + 48, ids.length);
  var parameters = [];
  for (var index = start; index < end; index++) parameters.push(parameterDetails(object(ids[index]), index, device));
  return { parameters: parameters, next: end < ids.length ? end : null };
}

function addressedParameter(data) {
  var id = parameterIds(data.track, data.device)[data.parameter];
  if (!id || (data.parameterId && data.parameterId !== id)) throw Error("The Live parameter moved. Refresh its assignment.");
  return object(id);
}

function selectedParameter(data) {
  var parameter = addressedParameter(data);
  if (!canWrite(parameter)) throw Error("Choose an enabled parameter without active Live automation.");
  return parameter;
}

function requestedValue(parameter, value) {
  if (typeof value !== "number" || !isFinite(value) ||
      value < Number(scalar(parameter, "min")) || value > Number(scalar(parameter, "max"))) {
    throw Error("Enter a value within the parameter's range.");
  }
  return Number(scalar(parameter, "is_quantized")) === 1 ? Math.round(value) : value;
}

function observeParameter(data) {
  var address = [data.track, data.device, data.parameter];
  var key = [data.peer].concat(address).join("/");
  var watched = subscriptions[key];
  if (watched) {
    watched.property = "";
    delete subscriptions[key];
  }
  if (!data.enabled) return;
  var parameter = addressedParameter(data);
  var id = Number(parameter.id);
  var observer = new LiveAPI(function (atoms) {
    if (atoms[0] !== "value" || typeof atoms[1] !== "number" || !isFinite(atoms[1])) return;
    var display;
    try {
      display = parameter.call("str_for_value", atoms[1]);
      if (Array.isArray(display)) display = display.join(" ");
    } catch (error) { /* The raw value is still available. */ }
    outlet(0, "event", JSON.stringify({ peer: data.peer, address: address, value: atoms[1], display: display }));
  }, "id " + id);
  subscriptions[key] = observer;
  observer.property = "value";
}

function reply(target, result, error) {
  outlet(0, "reply", JSON.stringify({ target: target, result: result, error: error }));
}

function testParameter(data) {
  if (activeTest) throw Error("Finish the current parameter test first.");
  var parameter = selectedParameter(data);
  var original = Number(scalar(parameter, "value"));
  var requested = requestedValue(parameter, data.value);
  var id = Number(parameter.id);
  if (requested === original) throw Error("Enter a value different from the current value.");
  parameter.set("value", requested);
  // Let Live apply the test value before reading back and restoring.
  activeTest = new Task(function () {
    try {
      var current = object(id);
      if (Number(current.id) !== id) throw Error("The parameter was removed during the test.");
      var tested = Number(scalar(current, "value"));
      if (!canWrite(current)) throw Error("Live took control of the parameter during the test.");
      if (tested !== original && Math.abs(tested - requested) > Math.max(0.000001, Math.abs(requested) * 0.000001)) {
        throw Error("The parameter changed during the test. Its new value was kept.");
      }
      if (tested !== original) current.set("value", original);
      activeTest = new Task(function () {
        try {
          var restored = Number(scalar(object(id), "value"));
          if (restored !== original) throw Error("Live did not confirm restoration of the original value.");
          if (tested === original) throw Error("Live did not apply the test value.");
          reply(data.target, { tested: tested, restored: restored });
        } catch (error) {
          reply(data.target, null, error.message);
        } finally {
          activeTest = null;
        }
      }, this);
      activeTest.schedule(60);
      return;
    } catch (error) {
      reply(data.target, null, error.message);
      activeTest = null;
    }
  }, this);
  activeTest.schedule(100);
}

function writeParameter(data) {
  // A saved address is pinned to this Live object before playback.
  var target = object(data.parameterId);
  if (Number(target.id) !== data.parameterId || target.type !== "DeviceParameter" || !canWrite(target)) throw Error("The parameter is unavailable for editing.");
  target.set("value", requestedValue(target, data.value));
}

function request(json) {
  var data;
  try {
    data = JSON.parse(json);
    if (!ready) init();
    if (!ready) throw Error("Open the bridge as a device in a Live Set.");
    if (data.op === "hello") reply(data.target, { protocol: 2, device: ownDevice, liveCatalog: true, batchWrites: true, sendDeviceIndex: sendDeviceIndex });
    else if (data.op === "tracks") reply(data.target, tracks());
    else if (data.op === "deviceNames") reply(data.target, trackDevices(data.track).map(function (entry) { return entry.name; }));
    else if (data.op === "parameters") reply(data.target, readParameters(data.track, data.device, data.start));
    else if (data.op === "parameterDetails") reply(data.target, parameterDetails(addressedParameter(data), data.parameter, data.device));
    else if (data.op === "watchLayout") {
      var watching = Object.keys(layoutPeers).length > 0;
      layoutPeers[data.peer] = true;
      if (!watching) refreshLayoutObservers();
      reply(data.target, true);
    } else if (data.op === "value") {
      var parameter = addressedParameter(data);
      reply(data.target, { id: Number(parameter.id), value: Number(scalar(parameter, "value")) });
    } else if (data.op === "set") {
      writeParameter(data);
      reply(data.target, true);
    } else if (data.op === "setBatch") {
      var errors = data.writes.map(function (write) {
        try {
          writeParameter(write);
          return null;
        } catch (error) {
          return error.message;
        }
      });
      reply(data.target, errors);
    } else if (data.op === "listen") {
      observeParameter(data);
      reply(data.target, true);
    } else if (data.op === "unlistenAll") {
      delete layoutPeers[data.peer];
      if (!Object.keys(layoutPeers).length) refreshLayoutObservers();
      var prefix = data.peer + "/";
      Object.keys(subscriptions).forEach(function (key) {
        if (key.indexOf(prefix) !== 0) return;
        subscriptions[key].property = "";
        delete subscriptions[key];
      });
      reply(data.target, true);
    } else if (data.op === "test") testParameter(data);
  } catch (error) {
    if (data) reply(data.target, null, error.message);
  }
}
