export const PARAMETER_LANE_COUNT = 4;
// Launcher lanes have their own destinations, so each uses a separate playback track.
export const LAUNCHER_PARAMETER_PAGE = 9;
export const LAUNCHER_PARAMETER_LENGTH = 16;
export const isLauncherParameterPage = (page) => Number.isInteger(page) &&
  page >= LAUNCHER_PARAMETER_PAGE && page < LAUNCHER_PARAMETER_PAGE + PARAMETER_LANE_COUNT;
export const SPECIAL_CONTROLLERS = new Set([0, 6, 32, 38, 64, 65, 66, 67, 68, 69, 96, 97, 98, 99, 100, 101, 122]);
const inRange = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
export const ccValue = (value) => Math.max(0, Math.min(127, Math.round(value)));
export const ccAddressKey = ({ outId, channel, cc }) => JSON.stringify([outId, channel, cc]);
export const isLockCC = (cc) => inRange(cc, 0, 119);

export function normalizeAssignment(raw, trackChannel = 1) {
  if (!raw || typeof raw.id !== "string" || !raw.id || !isLockCC(raw.cc) ||
      (SPECIAL_CONTROLLERS.has(raw.cc) && !raw.specialConfirmed)) return null;
  const source = raw.baseline?.source;
  const baseline = inRange(raw.baseline?.value, 0, 127) && (source === "observed" || source === "manual")
    ? { value: raw.baseline.value, source, at: Number(raw.baseline.at) || 0 } : null;
  return {
    id: raw.id,
    name: typeof raw.name === "string" ? raw.name.trim().slice(0, 64) : "",
    cc: raw.cc,
    inputId: typeof raw.inputId === "string" ? raw.inputId : "",
    inputChannel: inRange(raw.inputChannel, 1, 16) ? raw.inputChannel : trackChannel,
    inputCC: isLockCC(raw.inputCC) ? raw.inputCC : raw.cc,
    echo: !!raw.echo,
    specialConfirmed: !!raw.specialConfirmed,
    baseline,
    stale: raw.stale === true
  };
}

export function parseControlChange(bytes) {
  if (bytes?.length !== 3 || (bytes[0] & 0xf0) !== 0xb0 ||
      !isLockCC(bytes[1]) || !inRange(bytes[2], 0, 127)) return null;
  return { channel: (bytes[0] & 0x0f) + 1, cc: bytes[1], value: bytes[2] };
}

export function createCCAdapter(send) {
  return {
    normalize: ccValue,
    write(address, value, timing) {
      return send(address, [0xb0 | (address.channel - 1), address.cc, value], timing);
    }
  };
}
