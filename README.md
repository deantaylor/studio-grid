# studiogrid

studiogrid is a MIDI step sequencer for hardware synths, drum machines, and software instruments. Write and play patterns on the desktop grid or a Monome. Each set has eight tracks, each with its own MIDI output and channel, eight patterns, and up to 128 steps per pattern.

[Download the beta](https://github.com/deantaylor/studio-grid/releases) · [Installation](docs/beta-install.md) · [Full manual](docs/manual/README.md)

![studiogrid showing a 16-step drum pattern on Track 1](docs/screens/track-one-drum-grid.png)

## Make your first pattern

1. **Connect an instrument.** Open studiogrid and select a track tab. Set **MIDI Out** to the output that reaches your instrument and **Ch** to the instrument’s receive channel.
2. **Choose a track type.** Use **Mono** for a bassline or melody, **Poly** for chords, or **Drum** for a kit. **Control Change** sends MIDI CC values, and **MDTonal** sequences an Elektron Machinedrum track.
3. **Enter steps.** Select **Pattern 1** below the grid and click cells to add notes or drum hits. Columns are steps and rows are pitches or drum sounds. Click an active cell again to clear it.
4. **Play and save.** Press **Play** to hear the pattern. Use **Save set** in the top bar to save your patterns and MIDI routes as a `.studiogrid` file. Use **Load set** to reopen it.

**Machinedrum setup for MDTonal.** If incoming MIDI notes launch patterns on the Machinedrum, open **Control → Map Editor** in the Global setup you use and clear the **PAT A–H** assignments for those notes. You can configure this in any Global setup. [Elektron Machinedrum manual](https://www.elektron.se/wp-content/uploads/2024/09/machinedrum_manual_OS1.63.pdf#page=67)

## Basic manual

- **Edit notes and timing.** Right-click an active step for the options available on that track, such as accent, slide, or conditions. Hold or hover over a note to access octave and microtiming controls. [Sequencing guide](docs/manual/sequencing.md)
- **Build longer patterns.** Use **Length** to extend a pattern and the bar dots to choose which 16-step section to edit. Use **Copy Bar** or **Copy Pattern** to build a variation. Open the **Pattern Launcher** to switch patterns across tracks.
- **Change sounds per step.** Open the parameter strip with **+** below the grid. Click **…** to assign a parameter, then set values on individual steps. A saved value on a step is called a parameter lock. [Parameter locks guide](docs/manual/parameter-locks.md)
- **Sync and connect controllers.** Set tempo and swing in the app, or select a MIDI clock input in **Settings → MIDI**. To use a Monome, start `serialosc`. The macOS app also supports compatible Native Instruments controllers through the NI bridge. [Monome setup](docs/manual/hardware-and-troubleshooting.md) · [NI controller setup](docs/manual/ni-controller.md)
- **Work with external patterns.** Use the TD-3 controls to import or export `.seq` patterns. [Project files and TD-3 guide](docs/manual/projects-and-io.md)

![Expanded parameter strip showing kick decay locks on Track 1](docs/screens/parameter-locks.png)

![Pattern Launcher showing patterns across eight tracks and the global parameter lock lane](docs/screens/launcher-global-locks.png)

## License

studiogrid is licensed under the GNU General Public License, version 3 or later. The notice preserves the MIT notice for portions previously released under that license. [License](LICENSE) · [Notice](NOTICE)

[Development and builds](docs/manual/development.md)
