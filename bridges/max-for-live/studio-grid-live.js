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

function routingName(api, property) {
  var atoms = api.get(property);
  if (Array.isArray(atoms) && atoms[0] === "dictionary" && atoms[1]) {
    return String(new Dict(atoms[1]).get("display_name") || "");
  }
  var raw = Array.isArray(atoms) ? atoms.join(" ") : String(atoms);
  if (raw.indexOf("dictionary ") === 0) return String(new Dict(raw.slice(11)).get("display_name") || "");
  try {
    var route = JSON.parse(raw);
    return String(route.display_name || "");
  } catch (error) {
    return "";
  }
}

function trackIds() {
  return children(new LiveAPI(null, "live_set"), "tracks");
}

function tracks() {
  var ids = trackIds();
  var result = [];
  for (var i = 0; i < ids.length; i++) {
    var track = object(ids[i]);
    if (Number(scalar(track, "has_midi_input")) !== 1) continue;
    result.push({
      index: ids[i], name: String(scalar(track, "name")),
      source: routingName(track, "input_routing_type"), channel: routingName(track, "input_routing_channel")
    });
  }
  return result;
}

function trackFor(id) {
  if (trackIds().indexOf(id) === -1) throw Error("The Live track is no longer available.");
  var track = object(id);
  if (Number(scalar(track, "has_midi_input")) !== 1) throw Error("Choose a Live MIDI track.");
  return track;
}

function deviceList(container, prefix, result) {
  var ids = children(container, "devices");
  for (var i = 0; i < ids.length; i++) {
    if (ids[i] === ownDevice) continue;
    var device = object(ids[i]);
    var name = prefix + String(scalar(device, "name"));
    result.push({ id: ids[i], name: name });
    if (Number(scalar(device, "can_have_chains")) === 1) {
      var chains = children(device, "chains");
      for (var c = 0; c < chains.length; c++) {
        var chain = object(chains[c]);
        deviceList(chain, name + " / " + String(scalar(chain, "name")) + " / ", result);
      }
    }
  }
}

function canWrite(parameter) {
  return Number(scalar(parameter, "is_enabled")) === 1 && Number(scalar(parameter, "state")) === 0 &&
    Number(scalar(parameter, "automation_state")) === 0;
}

function devices(track) {
  var list = [];
  deviceList(trackFor(track), "", list);
  return list.map(function (entry) {
    var parameters = children(object(entry.id), "parameters").map(function (id) {
      var parameter = object(id);
      return {
        id: id, device: entry.id, track: track, name: String(scalar(parameter, "name")),
        value: Number(scalar(parameter, "value")), min: Number(scalar(parameter, "min")),
        max: Number(scalar(parameter, "max")), quantized: Number(scalar(parameter, "is_quantized")) === 1,
        writable: canWrite(parameter)
      };
    }).filter(function (parameter) {
      return isFinite(parameter.value) && isFinite(parameter.min) && isFinite(parameter.max);
    });
    return { name: entry.name, parameters: parameters };
  });
}

function selectedParameter(data) {
  var list = [];
  deviceList(trackFor(data.track), "", list);
  if (!list.some(function (device) { return device.id === data.device; })) throw Error("The Live device moved. Inspect the track again.");
  if (children(object(data.device), "parameters").indexOf(data.parameter) === -1) throw Error("The parameter is no longer available.");
  var parameter = object(data.parameter);
  if (!canWrite(parameter)) throw Error("Choose an enabled parameter without Live automation.");
  return parameter;
}

function reply(target, result, error) {
  outlet(0, "reply", JSON.stringify({ target: target, result: result, error: error }));
}

function testParameter(data) {
  if (activeTest) throw Error("Finish the current parameter test first.");
  var parameter = selectedParameter(data);
  var original = Number(scalar(parameter, "value"));
  var min = Number(scalar(parameter, "min"));
  var max = Number(scalar(parameter, "max"));
  var requested = Number(data.value);
  if (!isFinite(requested) || requested < min || requested > max) throw Error("Enter a value within the parameter's range.");
  if (Number(scalar(parameter, "is_quantized")) === 1) requested = Math.round(requested);
  if (requested === original) throw Error("Enter a value different from the current value.");
  parameter.set("value", requested);
  // Let Live apply the test value before reading back and restoring.
  activeTest = new Task(function () {
    try {
      var current = object(data.parameter);
      if (Number(current.id) !== data.parameter) throw Error("The parameter was removed during the test.");
      var tested = Number(scalar(current, "value"));
      if (!canWrite(current)) throw Error("Live took control of the parameter during the test.");
      if (tested !== original && Math.abs(tested - requested) > Math.max(0.000001, Math.abs(requested) * 0.000001)) {
        throw Error("The parameter changed during the test. Its new value was kept.");
      }
      if (tested !== original) current.set("value", original);
      activeTest = new Task(function () {
        try {
          var restored = Number(scalar(object(data.parameter), "value"));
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
    if (data.op === "hello") reply(data.target, { protocol: 1 });
    else if (data.op === "tracks") reply(data.target, tracks());
    else if (data.op === "devices") reply(data.target, devices(data.track));
    else if (data.op === "test") testParameter(data);
  } catch (error) {
    if (data) reply(data.target, null, error.message);
  }
}
