const CONDITIONS = new Set([
  "probability", "fill", "not_fill", "cycle", "not_cycle",
  "pre", "not_pre", "nei", "not_nei", "first", "not_first", "last", "not_last"
]);

function normalizeRule(rule) {
  const validProbability = Number.isInteger(rule?.probability) && rule.probability >= 0 && rule.probability <= 100;
  let condition = CONDITIONS.has(rule?.condition) ? rule.condition : "none";
  if (condition === "none" && rule && Object.hasOwn(rule, "fill")) {
    // Migrate old combined rules by keeping the explicit condition, then probability, then Fill.
    if (validProbability) condition = "probability";
    else if (rule.fill === "fill" || rule.fill === "not_fill") condition = rule.fill;
  }
  if (condition === "probability") return { condition, probability: validProbability ? rule.probability : 100 };
  if (condition === "cycle" || condition === "not_cycle") {
    const b = Number.isInteger(rule.b) && rule.b >= 1 && rule.b <= 8 ? rule.b : 1;
    const a = Number.isInteger(rule.a) && rule.a >= 1 && rule.a <= b ? rule.a : 1;
    return { condition, a, b };
  }
  return { condition };
}

export function normalizeTrig(value) {
  const gate = normalizeRule(value);
  const semitones = Number.isInteger(value?.pitch?.semitones)
    ? Math.max(-127, Math.min(127, value.pitch.semitones)) : 0;
  if (gate.condition === "none" && !semitones) return undefined;
  return { ...gate, ...(semitones && { pitch: { ...normalizeRule(value.pitch), semitones } }) };
}

function matches(rule, { iteration, last, pre, nei, fill }) {
  const inverted = rule.condition.startsWith("not_");
  let match = true;
  switch (inverted ? rule.condition.slice(4) : rule.condition) {
    case "probability":
      return rule.probability === 100 || (rule.probability > 0 && Math.random() * 100 < rule.probability);
    case "fill": match = fill; break;
    case "cycle": match = (iteration - 1) % rule.b === rule.a - 1; break;
    case "pre": match = pre; break;
    case "nei": match = nei; break;
    case "first": match = iteration === 1; break;
    case "last": match = last; break;
  }
  return inverted ? !match : match;
}

function previewRule(rule, context) {
  if (!rule) return false;
  switch (rule.condition) {
    case "pre": case "not_pre": case "nei": case "not_nei":
      return false;
    case "probability":
      return rule.probability === 100;
    default:
      return matches(rule, context);
  }
}

export function previewTrigIndicator(trig, context) {
  const pitch = context.pitched === false ? null : trig.pitch;
  if (trig.condition === "none") return previewRule(pitch, context);
  return previewRule(trig, context) || (!!pitch && pitch.condition !== "none" && previewRule(pitch, context));
}

export function evaluateTrig(trig, context) {
  if (!trig) return { passed: true, transpose: 0 };
  const executionPassed = matches(trig, context);
  const pitch = context.pitched === false ? null : trig.pitch;
  const pitchPassed = !!pitch && (pitch.condition === "none" ? executionPassed : matches(pitch, context));
  return {
    passed: executionPassed || pitchPassed,
    reference: ["none", "pre", "not_pre"].includes(trig.condition) ? undefined : executionPassed,
    transpose: pitchPassed ? pitch.semitones : 0
  };
}
