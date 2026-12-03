// Runs in Max's JavaScript engine, on Live's main thread.
autowatch = 0;
inlets = 1;
outlets = 1;

var ready = false;
var ownDevice = 0;
var activeTest = null;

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

function children(api, name) {
  var atoms = api.get(name);
  var ids = [];
  if (!Array.isArray(atoms)) return ids;
  for (var i = 0; i + 1 < atoms.length; i++) {
    if (atoms[i] === "id" && Number(atoms[i + 1]) > 0) ids.push(Number(atoms[++i]));
  }
  return ids;
}

var subscriptions = {};

function trackIds() {
  var song = new LiveAPI(null, "live_set");
  return children(song, "tracks").concat(children(song, "return_tracks"), children(song, "master_track"));
}

function tracks() {
  return trackIds().map(function (id, index) {
    return { index: index, name: String(scalar(object(id), "name")) };
  });
}

// Keep top-level device indexes compatible with AbletonOSC. Append nested devices.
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
  var entry = trackDevices(track)[device];
  if (!entry || entry.id === ownDevice) return [];
  return children(object(entry.id), "parameters");
}

function canWrite(parameter) {
  return Number(scalar(parameter, "is_enabled")) === 1 && [0, 1].indexOf(Number(scalar(parameter, "state"))) !== -1 &&
    Number(scalar(parameter, "automation_state")) === 0;
}

function readParameters(track, device, start) {
  var ids = parameterIds(track, device);
  var end = Math.min(start + 48, ids.length);
  var parameters = [];
  for (var index = start; index < end; index++) {
    var parameter = object(ids[index]);
    parameters.push({
      index: index, name: String(scalar(parameter, "name")),
      value: Number(scalar(parameter, "value")), min: Number(scalar(parameter, "min")),
      max: Number(scalar(parameter, "max")), quantized: Number(scalar(parameter, "is_quantized")) === 1,
      writable: canWrite(parameter)
    });
  }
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
  var id = Number(addressedParameter(data).id);
  var observer = new LiveAPI(function (atoms) {
    if (atoms[0] !== "value" || typeof atoms[1] !== "number" || !isFinite(atoms[1])) return;
    outlet(0, "event", JSON.stringify({ peer: data.peer, address: address, value: atoms[1] }));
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

function request(json) {
  var data;
  try {
    data = JSON.parse(json);
    if (!ready) init();
    if (!ready) throw Error("Open the bridge as a device in a Live Set.");
    if (data.op === "hello") reply(data.target, { protocol: 2, device: ownDevice });
    else if (data.op === "tracks") reply(data.target, tracks());
    else if (data.op === "deviceNames") reply(data.target, trackDevices(data.track).map(function (entry) { return entry.name; }));
    else if (data.op === "parameters") reply(data.target, readParameters(data.track, data.device, data.start));
    else if (data.op === "value") {
      var parameter = addressedParameter(data);
      reply(data.target, { id: Number(parameter.id), value: Number(scalar(parameter, "value")) });
    } else if (data.op === "set") {
      // The server pins Live's object ID after resolving the saved address. Never
      // resolve a realtime write to a different object if the track has moved.
      var target = object(data.parameterId);
      if (Number(target.id) !== data.parameterId || target.type !== "DeviceParameter" || !canWrite(target)) throw Error("The parameter is unavailable for editing.");
      target.set("value", requestedValue(target, data.value));
      reply(data.target, true);
    } else if (data.op === "listen") {
      observeParameter(data);
      reply(data.target, true);
    } else if (data.op === "unlistenAll") {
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
