import { ccAddressKey, ccValue } from "./parameter-midi.js";

export function parameterAddressKey(lane) {
  const { native } = lane;
  if (lane.adapter === "live") return JSON.stringify(["live", lane.liveTrack?.index, native.device, native.parameter]);
  return native ? JSON.stringify([lane.adapter || "g2", lane.slot, native.area, native.module, native.parameter]) : ccAddressKey(lane);
}

export function normalizeLiveTrack(track) {
  if (!Number.isSafeInteger(track?.index) || track.index < 0 || typeof track.name !== "string") return null;
  return { index: track.index, name: track.name };
}

export function parameterValue(lane, raw) {
  return lane?.native ? Math.max(lane.native.min, Math.min(lane.native.max, Math.round(raw))) : ccValue(raw);
}

export function normalizeNativeLane(raw, adapter = "g2") {
  const native = raw?.native;
  if (adapter === "live") {
    if (typeof raw?.id !== "string" || !raw.id || !native ||
        ![native.device, native.parameter].every((index) => Number.isSafeInteger(index) && index >= 0) ||
        typeof native.deviceName !== "string" || typeof native.parameterName !== "string") return null;
    return {
      adapter, id: raw.id, name: typeof raw.name === "string" ? raw.name.trim().slice(0, 64) : "",
      native: { device: native.device, parameter: native.parameter, deviceName: native.deviceName,
        parameterName: native.parameterName, min: 0, max: 127 },
      baseline: null,
      ...(raw.inactive === true && { inactive: true })
    };
  }
  if (!native || typeof raw.id !== "string" || !raw.id || typeof native.topology !== "string" ||
      !/^[0-9a-f]{64}$/.test(native.topology)) return null;
  const { area, module, parameter, type, min, max, topology } = native;
  if ([[area, 0, adapter === "g1" ? 1 : 2], [module, 1, 127], [parameter, 0, 126], [type, 0, 255],
    [min, 0, 127], [max, min, 127], [raw.baseline?.value, min, max]]
    .some(([value, low, high]) => !Number.isInteger(value) || value < low || value > high)) return null;
  return {
    id: raw.id, name: typeof raw.name === "string" ? raw.name.trim().slice(0, 64) : "",
    ...(adapter === "g1" && { adapter }),
    native: { area, module, parameter, type, min, max, topology },
    baseline: { value: raw.baseline.value, source: "device", at: Number(raw.baseline.at) || 0 }
  };
}
