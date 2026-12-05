const { contextBridge, ipcRenderer, webFrame } = require("electron");

// Style the desktop window chrome without changing the browser version.
webFrame.insertCSS(`
  html, body { scrollbar-width: none !important; }
  html::-webkit-scrollbar, body::-webkit-scrollbar { display: none !important; }
  body {
    --window-chrome-height: 28px;
    padding-block-start: var(--window-chrome-height);
  }
  body::before {
    content: "";
    position: fixed;
    inset: 0 0 auto;
    height: var(--window-chrome-height);
    z-index: 10000;
    background: var(--bg, #151515);
    -webkit-app-region: drag;
    user-select: none;
  }
`, { cssOrigin: "user" });

contextBridge.exposeInMainWorld("electronAPI", {
  resizeForScale: (scale) => ipcRenderer.send("ui-scale-changed", scale),
  saveSet: (payload) => ipcRenderer.invoke("save-set", payload),
  getNiBridgeSetting: () => ipcRenderer.invoke("get-ni-bridge-setting"),
  setNiBridgeSetting: (enabled) => ipcRenderer.invoke("set-ni-bridge-setting", enabled),
  setNiBridgePreview: (visible) => ipcRenderer.invoke("set-ni-bridge-preview", visible),
  onNiBridgeStatus: (handler) => ipcRenderer.on("ni-bridge-status", (_event, status) => handler(status)),
  setDirty: (dirty) => ipcRenderer.send("dirty-changed", { dirty: !!dirty }),
  onSaveBeforeQuit: (handler) => ipcRenderer.on("save-before-quit", handler),
  respondSaveBeforeQuit: (ok) => ipcRenderer.send("save-before-quit-result", { ok: !!ok }),
  onAppUndoRedo: (handler) => ipcRenderer.on("app-undo-redo", (_event, payload) => handler(payload)),
  onAppMenuAction: (handler) => ipcRenderer.on("app-menu-action", (_event, payload) => handler(payload))
});
