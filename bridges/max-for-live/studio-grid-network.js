const dgram = require("node:dgram");
const max = require("max-api");

const host = "127.0.0.1";
const socket = dgram.createSocket("udp4");
const pending = new Map();
let next = 0;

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
  if (peer.address !== host || bytes.length > 4096 || pending.size >= 24) return;
  let request;
  try { request = JSON.parse(bytes.toString("utf8")); } catch { return; }
  if (!Number.isSafeInteger(request?.id) || !["hello", "tracks", "devices", "test"].includes(request.op)) return;
  const target = ++next;
  pending.set(target, {
    peer, id: request.id,
    timer: setTimeout(() => {
      pending.delete(target);
      send(peer, { id: request.id, error: "The Max for Live device did not respond." });
    }, 3500)
  });
  max.outlet("request", JSON.stringify({ ...request, target }));
});

max.addHandler("reply", (json) => {
  let response;
  try { response = JSON.parse(json); } catch { return; }
  const client = pending.get(response.target);
  if (!client) return;
  clearTimeout(client.timer);
  pending.delete(response.target);
  send(client.peer, { id: client.id, result: response.result, error: response.error });
  if (response.error) max.outlet("status", response.error);
});

socket.bind(11002, host, () => max.outlet("status", "Listening on localhost · port 11002"));
