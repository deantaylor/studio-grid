## Install Studio Grid

- **macOS** — Download the DMG ending in `-arm64.dmg` for Apple silicon, or the DMG without that suffix for Intel. Open the disk image, drag Studio Grid into **Applications**, and launch it from there.
- **Windows** — Download the `Setup.exe` installer, run it, and open Studio Grid from the Start menu.

The macOS beta is unsigned and has no Apple notarization. If macOS blocks the first launch and you trust the copy you downloaded from this release, open **System Settings → Privacy & Security**, select **Open Anyway**, and confirm. [Apple’s instructions](https://support.apple.com/en-us/102445)

## Set up the Max for Live bridge

1. Download `studiogrid_bridge.amxd` and save it under **User Library → Presets** in Ableton Live. [Ableton’s User Library guide](https://help.ableton.com/hc/en-us/articles/209774085-The-User-Library)
2. In a Live Set with Max for Live available, create a dedicated MIDI track for the bridge. Drag `studiogrid_bridge.amxd` from the User Library onto that track. Use one instance per Live Set and keep it enabled.
3. Check that the device says **Listening on localhost**. Stop Studio Grid playback, then choose **Reconnect** in **Settings → Adapters → Ableton Live**. Open the Ableton Live parameter editor in Studio Grid to browse devices and assign parameter locks.
