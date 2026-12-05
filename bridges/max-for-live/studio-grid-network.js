const dgram = require("node:dgram");
const max = require("max-api");

const host = "127.0.0.1";
const socket = dgram.createSocket("udp4");
const pending = new Map();
let next = 0;
const operations = new Set(["hello", "tracks", "deviceNames", "parameters", "parameterDetails", "watchLayout", "value", "set", "setBatch", "listen", "test", "unlistenAll"]);
const index = (value) => Number.isSafeInteger(value) && value >= 0;

function validWrite(write) {
  return index(write?.parameterId) && write.parameterId > 0 && Number.isFinite(write.value);
}

function valid(request) {
  if (!Number.isSafeInteger(request?.id) || !operations.has(request.op)) return false;
  if (["hello", "tracks", "watchLayout", "unlistenAll"].includes(request.op)) return true;
  if (request.op === "set") return validWrite(request);
  if (request.op === "setBatch") return Array.isArray(request.writes) && request.writes.length > 0 &&
    request.writes.length <= 40 && request.writes.every(validWrite);
  if (!index(request.track)) return false;
  if (request.op === "deviceNames") return true;
  if (!index(request.device)) return false;
  return request.op === "parameters" ? index(request.start) : index(request.parameter);
}

function send(peer, value) {
  const bytes = Buffer.from(JSON.stringify(value));
  if (bytes.length > 60000) {
    return send(peer, { id: value.id, error: "This Live track exposes too many parameters to inspect at once." });
  }
  socket.send(bytes, peer.port, host, (error) => {
    if (error) max.post(error.message);
  });
}

socket.on("error", (error) => {
  max.outlet("status", error.code === "EADDRINUSE" ? "Another bridge is already listening on port 11002" : error.message);
  try { socket.close(); } catch { /* The socket may not have bound. */ }
});

socket.on("message", (bytes, peer) => {
  if (peer.address !== host || bytes.length > 4096 || pending.size >= 128) return;
  let request;
  try { request = JSON.parse(bytes.toString("utf8")); } catch { return; }
  if (!valid(request)) return;
  const target = ++next;
  pending.set(target, {
    peer, id: request.id,
    timer: setTimeout(() => {
      pending.delete(target);
      send(peer, { id: request.id, error: "The Max for Live device did not respond." });
    }, 3500)
  });
  max.outlet("request", JSON.stringify({ ...request, target, peer: peer.port }));
});

max.addHandler("reply", (json) => {
  let response;
  try { response = JSON.parse(json); } catch { return; }
  const client = pending.get(response.target);
  if (!client) return;
  clearTimeout(client.timer);
  pending.delete(response.target);
  send(client.peer, { id: client.id, result: response.result, error: response.error });
});

max.addHandler("event", (json) => {
  let event;
  try { event = JSON.parse(json); } catch { return; }
  if (!Number.isSafeInteger(event?.peer) || event.peer < 1 || event.peer > 65535) return;
  if (event.event === "layout") send({ port: event.peer }, { event: "layout" });
  else send({ port: event.peer }, { event: "value", address: event.address, value: event.value, display: event.display });
});

socket.bind(11002, host, () => max.outlet("status", "Listening on localhost · port 11002"));
