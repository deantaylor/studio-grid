import { PARAMETER_LANE_COUNT } from "../public/parameter-midi.js";

export function laneSteps(raw, start = 0, count = 128) {
  return Array.from({ length: PARAMETER_LANE_COUNT }, (_, lane) => {
    const steps = {};
    for (const [key, step] of Object.entries(raw?.[lane] || {})) {
      const index = Number(key);
      if (!Number.isInteger(index) || index < start || index >= start + count) continue;
      const lock = Number.isInteger(step?.lock) && step.lock >= 0 && step.lock <= 127 ? step.lock : null;
      if (lock !== null || step?.slide === true) steps[index - start] = { lock, slide: step.slide === true };
    }
    return steps;
  });
}

export function hasParameterSteps(pattern, start = 0, count = 128) {
  return pattern?.parameterSteps?.some((lane) =>
    Object.keys(lane).some((key) => Number(key) >= start && Number(key) < start + count)) || false;
}
