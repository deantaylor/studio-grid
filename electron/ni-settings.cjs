const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { promisify } = require("node:util");

const run = promisify(execFile);
const hostAgent = "/Library/Application Support/Native Instruments/Hardware/NIHostIntegrationAgent.app";

async function startNiHostAgent() {
  try {
    await fs.access(hostAgent);
    await run("/usr/bin/open", ["-g", "-a", hostAgent], { timeout: 3000 });
  } catch (cause) {
    // Some controllers use NIHardwareAgent instead.
    if (cause.code !== "ENOENT") console.warn("NI Host Integration Agent could not start:", cause.message);
  }
}

function createNiSettings(app, onStatus = () => {}) {
  const supported = process.platform === "darwin";
  let preferences = { enabled: false, showDisplays: false };
  let enabled = false;
  let showDisplays = false;
  let bridge = null;
  let bridgeVisible = false;
  let error = "";
  let stopping = false;
  let task = Promise.resolve();

  const preferencePath = () => path.join(app.getPath("userData"), "ni-bridge.json");
  const status = () => ({ supported, enabled, showDisplays, error });

  async function update(url, active, visible = false) {
    error = "";
    if (bridge && (!active || bridgeVisible !== visible)) {
      const current = bridge;
      bridge = null;
      await current.close();
    }
    if (!active || bridge || stopping) return;

    const binary = app.isPackaged
      ? path.join(process.resourcesPath, "ni", "studio-grid-ni")
      : path.join(app.getAppPath(), "bridges", "ni", "target", "debug", "studio-grid-ni");
    try {
      await fs.access(binary, fs.constants.X_OK);
      const entry = path.join(app.getAppPath(), "bridges", "ni", "bridge.mjs");
      const { startNiBridge } = await import(pathToFileURL(entry));
      await startNiHostAgent();
      const current = startNiBridge({ url, binary, visible });
      bridge = current;
      bridgeVisible = visible;
      current.closed.then(async (code) => {
        if (bridge !== current) return;
        bridge = null;
        if (visible && code === 0 && !stopping) {
          // Closing the preview should leave the controller connected.
          await setPreference(url, "showDisplays", false);
        } else {
          error = "The Native Instruments bridge stopped. Turn it off and on to retry.";
        }
        onStatus(status());
      });
      await current.ready;
    } catch (cause) {
      console.error("NI bridge could not start:", cause);
      bridge = null;
      error = app.isPackaged
        ? "The Native Instruments bridge could not start."
        : "Build the Native Instruments bridge with npm run ni:build.";
    }
  }

  function setPreference(url, key, value) {
    if (!supported || stopping || typeof value !== "boolean") return status();
    task = task.then(async () => {
      if (stopping) return status();
      const next = { ...preferences, [key]: value };
      try {
        const file = preferencePath();
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(`${file}.tmp`, JSON.stringify(next), "utf8");
        await fs.rename(`${file}.tmp`, file);
      } catch (cause) {
        console.error("NI bridge preference could not be saved:", cause);
        error = "The Native Instruments setting could not be saved.";
        return status();
      }
      preferences = next;
      if (key === "enabled") enabled = value;
      else showDisplays = value;
      await update(url, enabled, showDisplays);
      return status();
    });
    return task;
  }

  return {
    status,
    async start(url) {
      if (!supported) return;
      try {
        const saved = JSON.parse(await fs.readFile(preferencePath(), "utf8"));
        preferences = { enabled: saved.enabled === true, showDisplays: saved.showDisplays === true };
      } catch (cause) {
        if (cause.code !== "ENOENT") console.error("NI bridge preference could not be read:", cause);
      }
      enabled = preferences.enabled || process.env.STUDIO_GRID_NI === "1";
      showDisplays = preferences.showDisplays || process.env.STUDIO_GRID_NI_PREVIEW === "1";
      await update(url, enabled, showDisplays);
    },
    setEnabled(url, value) {
      return setPreference(url, "enabled", value);
    },
    setShowDisplays(url, value) {
      return setPreference(url, "showDisplays", value);
    },
    async stop() {
      stopping = true;
      await task;
      await update(null, false);
    }
  };
}

module.exports = { createNiSettings };
