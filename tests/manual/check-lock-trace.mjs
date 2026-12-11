import console from "node:console";
import process from "node:process";
import { parseArgs } from "node:util";
import { checkLockTrace, readLockTrace } from "./lock-trace-report.mjs";

const usage = `Usage: npm run locks:trace -- --adapter g2|live [--mode notes|slides]
  [--lanes N] [--samples N] [--budget-ms N] <capture.log> [more captures...]

Notes mode checks the last boundary write against each MIDI note deadline.
Slides mode checks completed write gaps per address and requires --budget-ms.
Defaults: notes mode, 1 lane, 32 samples, 0 ms of allowed lateness.`;

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      adapter: { type: "string" },
      mode: { type: "string", default: "notes" },
      lanes: { type: "string", default: "1" },
      samples: { type: "string", default: "32" },
      "budget-ms": { type: "string" },
      help: { type: "boolean" }
    }
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const { adapter, mode } = values;
  const lanes = Number(values.lanes);
  const samples = Number(values.samples);
  const budgetMs = Number(values["budget-ms"] ?? (mode === "notes" ? 0 : NaN));
  if (!["g2", "live"].includes(adapter) || !["notes", "slides"].includes(mode) ||
      !Number.isSafeInteger(lanes) || lanes < 1 || !Number.isSafeInteger(samples) || samples < 1 ||
      !Number.isFinite(budgetMs) || budgetMs < 0 || !positionals.length) {
    throw new Error(usage);
  }
  const options = { adapter, mode, lanes, samples, budgetMs };
  const reports = [];
  for (const file of positionals) {
    try {
      reports.push({ file, ...checkLockTrace(await readLockTrace(file), options) });
    } catch (error) {
      reports.push({ file, passed: false, error: error.message });
    }
  }
  console.log(JSON.stringify({ options, reports }, null, 2));
  if (reports.some(({ passed }) => !passed)) process.exitCode = 1;
}

await main().catch((error) => {
  console.error(error.message);
  process.exitCode = 2;
});
