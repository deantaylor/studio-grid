import { normalizeLiveTrack, normalizeNativeLane, parameterAddressKey, parameterValue } from "../public/parameter-target.js";
import {
  ccAddressKey, isLauncherParameterPage, LAUNCHER_PARAMETER_LENGTH, LAUNCHER_PARAMETER_PAGE,
  normalizeAssignment, PARAMETER_LANE_COUNT
} from "../public/parameter-midi.js";
import { evaluateTrig, normalizeTrig, previewTrigIndicator } from "./trig-conditions.js";
import { hasParameterSteps, laneSteps } from "./parameter-locks.js";

// Base pitch for degree 0, octave 0 (C3). Raised one octave.
const BASE_PITCH = 48;
const TRACK_ACTIVITY_FLASH_MS = 10;
const CHAIN_WAVE_LOOP_MS = 1000;
const DEFAULT_CC = 1;
const PPQN_EXT = 24;
const PPQN_INT = 96;
const INT_MULT = PPQN_INT / PPQN_EXT;
const TICKS_PER_STEP_EXT = PPQN_EXT / 4;
const TICKS_PER_STEP_INT = TICKS_PER_STEP_EXT * INT_MULT;
const validLauncherRoute = (route) => typeof route?.outId === "string" &&
  Number.isInteger(route.channel) && route.channel >= 1 && route.channel <= 16;
const PATTERN_CONTROL_BUTTON = 15; // bottom-row button to enter pattern control view (x index)
const PATTERN_MODIFIER_BUTTON = 14;
const NOTE_VIEW_UP_BUTTON = PATTERN_CONTROL_BUTTON;
const NOTE_VIEW_DOWN_BUTTON = 13;
const NOTE_VIEW_ROW_SHIFT_MIN = -14;
const NOTE_VIEW_ROW_SHIFT_MAX = 14;
const ENABLE_OCTAVE_SHIFTING = true;
const OCTAVE_ANCHOR_LEVEL = 2;
const NOTE_EDIT_HOLD_MS = 150;
const MICRO_ROW_TOP = 0;
const MICRO_ROW_BOTTOM = 7;
const MICRO_BUTTON_VALUES = [
  -23, -19, -15, -11, -8, -5, -3, -1,
  1, 3, 5, 8, 11, 15, 19, 23
];
const OCTAVE_INDICATOR_ROWS = [2, 3, 4, 5];
const OCTAVE_INDICATOR_RIGHT_COLUMN = 15;
const OCTAVE_SHIFT_ROW_MAP = {
  "-2": 5,
  "-1": 4,
  "1": 3,
  "2": 2
};
const OCTAVE_ROW_TO_SHIFT = Object.fromEntries(
  Object.entries(OCTAVE_SHIFT_ROW_MAP).map(([value, row]) => [row, Number(value)])
);
const BASE_DEFAULT_DEVICE_COLOR = "#ffe070";
const DEFAULT_DEVICE_COLORS = Array(8).fill(BASE_DEFAULT_DEVICE_COLOR);
const MDTONAL_TRACKS = [
  null,
  { ccChannel: 1, ccNumber: 16, noteNumber: 36, noteChannel: 1 },
  { ccChannel: 1, ccNumber: 40, noteNumber: 38, noteChannel: 1 },
  { ccChannel: 1, ccNumber: 72, noteNumber: 40, noteChannel: 1 },
  { ccChannel: 1, ccNumber: 96, noteNumber: 41, noteChannel: 1 },
  { ccChannel: 2, ccNumber: 16, noteNumber: 43, noteChannel: 1 },
  { ccChannel: 2, ccNumber: 40, noteNumber: 45, noteChannel: 1 },
  { ccChannel: 2, ccNumber: 72, noteNumber: 47, noteChannel: 1 },
  { ccChannel: 2, ccNumber: 96, noteNumber: 48, noteChannel: 1 },
  { ccChannel: 3, ccNumber: 16, noteNumber: 50, noteChannel: 1 },
  { ccChannel: 3, ccNumber: 40, noteNumber: 52, noteChannel: 1 },
  { ccChannel: 3, ccNumber: 72, noteNumber: 53, noteChannel: 1 },
  { ccChannel: 3, ccNumber: 96, noteNumber: 55, noteChannel: 1 },
  { ccChannel: 4, ccNumber: 16, noteNumber: 57, noteChannel: 1 },
  { ccChannel: 4, ccNumber: 40, noteNumber: 59, noteChannel: 1 },
  { ccChannel: 4, ccNumber: 72, noteNumber: 60, noteChannel: 1 },
  { ccChannel: 4, ccNumber: 96, noteNumber: 62, noteChannel: 1 }
];

function clamp(val, min, max) {
  return Math.max(min, Math.min(max, val));
}

function octaveIndicatorColumn(noteColumn) {
  return noteColumn === OCTAVE_INDICATOR_RIGHT_COLUMN ? 0 : OCTAVE_INDICATOR_RIGHT_COLUMN;
}

function extToIntTick(tExt) {
  return tExt * INT_MULT;
}

function intToExtTick(tInt) {
  return tInt / INT_MULT;
}

function safeColor(color, fallback = BASE_DEFAULT_DEVICE_COLOR) {
  return /^#([0-9a-fA-F]{6})$/.test(color || "") ? color : fallback;
}

const OCTAVE_PULSE_LOOP_MS = 1200;
const OCTAVE_PULSE_PULSE_MIN = 0.9;


export class SGridState {
  constructor() {
    this.tempo = 120;
    this.swing = 50; // 50 = straight, 80 max swing
    this.baseDivision = 16; // base step division (1/16)
    this.gateLength = 1; // fraction of step length (0.25..1)
    this.scale = { root: 0, mode: "major" };
    this.pages = this.buildDefaultPages();
    this.launcherParameters = this.buildLauncherParameters();
    this.sequencerTypes = this.pages.map((p, i) => (i === 0 ? null : p.sequencerType));
    this.sequencerTypes = this.pages.map((p, i) => (i === 0 ? null : p.sequencerType));
    this.deviceNames = this.pages.map((p, i) => (i === 0 ? null : p.name));
    this.deviceNotes = this.pages.map((p, i) => (i === 0 ? null : p.note));
    this.deviceColors = this.pages.map((p, i) => (i === 0 ? null : p.color));
    this.deviceOrder = Array.from({ length: 8 }, (_, i) => i + 1);
    this.isomorphicModes = Array(9).fill(false);
    this.isomorphicLayout = this.sanitizeIsomorphicLayout({ base: 48, stepX: 1, stepY: 3 });
    this.deviceTabHoldTimers = Array(9).fill(null);
    this.deviceTabHoldFired = Array(9).fill(false);
    this.deviceGateWindows = Array.from({ length: 9 }, () => []);
    this.activeNoteWindows = Array.from({ length: 9 }, () => new Map());
    this.gateLedBoost = false;
    this.gateLedFlashMs = 40;
    this.setName = "default";
    this.currentPage = 1;
    this.playheads = Array(9).fill(0); // 1-indexed
    this.lastTickTime = 0;
    this.ledLevels = {
      step_on: 10,
      step_micro: 10,
      step_accent: 14,
      playhead: 15,
      pattern_active: 12,
      pattern_pending: 6,
      pattern_inactive: 4,
      device_present: 8,
      device_active: 15
    };
    this.heldStep = null; // {x,y}
    this.heldStepModified = false;
    this.heldStepPendingOff = false;
    this.midi = this.buildDefaultMidi();
    this.deviceHeld = false;
    this.patternHeld = false;
    this.consumedControlKeys = new Set();
    this.patternControlHeld = false; // holding launcher in non-latch mode
    this.pulse = false;
    this.noteOffEpsilonMs = 6; // shave a few ms to avoid zero-length clips in DAWs
    this.externalGatePadMs = 12; // extra pad to avoid external clock overlaps in DAWs
    this.gatePadMs = 0;
    this.tickCount = 0;
    this.fill = false;
    this.keyHolds = new Map(); // key -> {start, wasOn}
    this.pageTicks = Array(9).fill(0); // total ticks per page (16ths)
    this.pageTickPos = Array(9).fill(-1); // last processed step per page
    this.trigPlayback = [];
    this.earlyParameterVisits = [];
    this.earlyLauncherVisits = [];
    this.launcherTrigTicks = 0;
    this.skipNextMDNote = {};
    this.mdSlideFactor = 0.6;
    this.mdSlideCurve = 1.0;
    this.mdBaseSweep = 80;
    this.mdGlideValue = Array(9).fill(null);
    this.liveNoteHolds = Array.from({ length: 9 }, () => new Set());
    this.monoSlidePad = 0.2; // fraction of a step trimmed from slide gates
    this.patternControlMode = false; // when true, grid shows global pattern view
    this.forceLedRefresh = false; // request immediate LED refresh
    // this.pendingMuteTick = Array(9).fill(null); // target tick to apply mute/unmute (legacy mute path)
    this.pendingStopTick = Array(9).fill(null); // target tick to apply stop/start
    this.pendingPatternTick = Array(9).fill(null); // target tick to apply pending pattern
    this.patternControlLatch = true;
    this.pendingOctaveOverlays = [];
    this.noteChainSweeps = new WeakMap();
    this.enableOctaveShifting = ENABLE_OCTAVE_SHIFTING;
    this.microtiming = {
      active: false,
      row: MICRO_ROW_TOP,
      value: 0,
      column: null,
      heldKey: null
    };
    this.holdTimers = new Map(); // key -> timeout id for entering edit mode
    this.requestRender = null; // optional callback wired by server to force a render
    this.lastMultiSelectTime = 0;
  }

  getOctavePulseFactor() {
    const tMs = Date.now();
    const octPhase = (tMs % OCTAVE_PULSE_LOOP_MS) / OCTAVE_PULSE_LOOP_MS;
    const octPulse = (1 - Math.cos(octPhase * Math.PI * 2)) * 0.5;
    return OCTAVE_PULSE_PULSE_MIN + (1 - OCTAVE_PULSE_PULSE_MIN) * octPulse;
  }

  applyOctavePulse(level, shifted, factor = null) {
    if (!shifted) return level;
    const octFactor = Number.isFinite(factor) ? factor : this.getOctavePulseFactor();
    return Math.max(1, Math.round((Number(level) || 0) * octFactor));
  }

  isOctaveShiftingEnabled() {
    return !!this.enableOctaveShifting;
  }

  normalizeDeviceOrder(order) {
    const base = Array.from({ length: 8 }, (_, i) => i + 1);
    if (!Array.isArray(order)) return base;
    const clean = order
      .map((v) => Math.round(Number(v)))
      .filter((v) => v >= 1 && v <= 8);
    const unique = Array.from(new Set(clean));
    base.forEach((v) => {
      if (!unique.includes(v)) unique.push(v);
    });
    return unique.slice(0, 8);
  }

  setDeviceOrder(order) {
    this.deviceOrder = this.normalizeDeviceOrder(order);
  }

  getDeviceByColumn(col) {
    const safeCol = clamp(Math.round(col || 0), 0, 7);
    const order = this.normalizeDeviceOrder(this.deviceOrder);
    return order[safeCol] || (safeCol + 1);
  }

  setSetName(name) {
    const clean = String(name || "").trim().slice(0, 64);
    this.setName = clean || "default";
  }

  registerDeviceGate(page, delayMs, { live = false } = {}) {
    const pageIdx = Math.round(Number(page) || 0);
    if (pageIdx < 1 || pageIdx > 8) return;
    const now = Date.now();
    const startMs = now + Math.max(0, Number(delayMs) || 0);
    const flashMs = Math.max(10, Math.round(Number(this.gateLedFlashMs) || 80));
    const trackEndMs = startMs + TRACK_ACTIVITY_FLASH_MS;
    const gateEndMs = live ? startMs : startMs + flashMs;
    const endMs = Math.max(trackEndMs, gateEndMs);
    if (!Number.isFinite(endMs) || endMs <= now) return;
    if (!Array.isArray(this.deviceGateWindows[pageIdx])) {
      this.deviceGateWindows[pageIdx] = [];
    }
    this.deviceGateWindows[pageIdx].push({ startMs, endMs, trackEndMs, gateEndMs });
    this.pruneDeviceGateWindows(pageIdx, now);
    this.requestTrackActivity?.();
    if (!live && typeof this.requestRender === "function") {
      const startDelay = Math.max(0, startMs - now);
      const endDelay = Math.max(0, gateEndMs - now);
      setTimeout(() => this.requestRender?.(), startDelay);
      setTimeout(() => this.requestRender?.(), endDelay);
    }
  }

  registerActiveNote(page, pitch, delayMs, durMs) {
    const pageIdx = Math.round(Number(page) || 0);
    if (pageIdx < 1 || pageIdx > 8) return;
    const safePitch = clamp(Math.round(pitch ?? 0), 0, 127);
    if (!Number.isFinite(safePitch)) return;
    const now = Date.now();
    const startMs = now + Math.max(0, Number(delayMs) || 0);
    const duration = Math.max(1, Math.round(Number(durMs) || 0));
    const endMs = startMs + duration;
    if (!Number.isFinite(endMs) || endMs <= now) return;
    const map = this.activeNoteWindows[pageIdx];
    if (!map) return;
    const prev = map.get(safePitch) || 0;
    if (endMs > prev) map.set(safePitch, endMs);
    if (typeof this.requestRender === "function") {
      const startDelay = Math.max(0, startMs - now);
      const endDelay = Math.max(0, endMs - now);
      setTimeout(() => this.requestRender?.(), startDelay);
      setTimeout(() => this.requestRender?.(), endDelay);
    }
  }

  pruneActiveNotes(pageIdx, now = Date.now()) {
    const map = this.activeNoteWindows[pageIdx];
    if (!map || !map.size) return;
    map.forEach((endMs, pitch) => {
      if (!Number.isFinite(endMs) || endMs <= now) {
        map.delete(pitch);
      }
    });
  }

  getActiveNotesSet(pageIdx, now = Date.now()) {
    this.pruneActiveNotes(pageIdx, now);
    const map = this.activeNoteWindows[pageIdx];
    const active = new Set(map?.keys ? map.keys() : []);
    const live = this.liveNoteHolds?.[pageIdx];
    if (live && live.size) {
      live.forEach((note) => active.add(note));
    }
    return active;
  }

  setLiveNote(page, pitch, on) {
    const pageIdx = clamp(Math.round(page || 0), 1, 8);
    if (!this.liveNoteHolds?.[pageIdx]) return;
    const safePitch = clamp(Math.round(pitch ?? 0), 0, 127);
    if (!Number.isFinite(safePitch)) return;
    if (on) {
      if (!this.liveNoteHolds[pageIdx].has(safePitch)) this.registerDeviceGate(pageIdx, 0, { live: true });
      this.liveNoteHolds[pageIdx].add(safePitch);
    } else {
      this.liveNoteHolds[pageIdx].delete(safePitch);
    }
    if (typeof this.requestRender === "function") this.requestRender();
  }

  pruneDeviceGateWindows(pageIdx, now = Date.now()) {
    const windows = this.deviceGateWindows[pageIdx];
    if (!Array.isArray(windows) || !windows.length) return;
    this.deviceGateWindows[pageIdx] = windows.filter((win) => win && win.endMs > now);
  }

  isDeviceGateActive(pageIdx, now = Date.now()) {
    if (!this.gateLedBoost) return false;
    this.pruneDeviceGateWindows(pageIdx, now);
    return this.deviceGateWindows[pageIdx]?.some(({ startMs, gateEndMs }) => startMs <= now && now < gateEndMs) === true;
  }

  trackActivity(now = Date.now()) {
    let mask = 0;
    let nextAt = Infinity;
    for (let page = 1; page <= 8; page += 1) {
      this.pruneDeviceGateWindows(page, now);
      for (const { startMs, trackEndMs } of this.deviceGateWindows[page]) {
        if (now >= trackEndMs) continue;
        if (now < startMs) {
          nextAt = Math.min(nextAt, startMs);
        } else {
          mask |= 1 << (page - 1);
          nextAt = Math.min(nextAt, trackEndMs);
        }
      }
    }
    return { mask, nextAt };
  }

  pushMidiNote(midiEvents, payload) {
    midiEvents.push(payload);
    if (this.deferStepPresentation) return;
    this.presentMidiNote(payload);
  }

  presentMidiNote(payload) {
    this.registerDeviceGate(payload?.page, payload?.delayMs);
    this.registerActiveNote(payload?.page, payload?.pitch, payload?.delayMs, payload?.durMs);
  }

  patternHasPolySteps(pageIdx, patternIdx) {
    if (pageIdx < 1 || pageIdx > 8) return false;
    if (patternIdx < 1 || patternIdx > 8) return false;
    const pat = this.pages[pageIdx]?.patterns?.[patternIdx];
    if (!pat || !Array.isArray(pat.steps)) return false;
    return pat.steps.some((s) => Array.isArray(s?.notes) && s.notes.length > 1);
  }

  resetTickCounters() {
    this.playheads[0] = 0;
    this.pageTicks = Array(9).fill(0);
    this.pageTickPos = Array(9).fill(-1);
    this.skipNextNote = {};
    this.trigPlayback = [];
    this.earlyParameterVisits = [];
    this.earlyLauncherVisits = [];
    this.launcherTrigTicks = 0;
    this.skipNextMDNote = {};
    this.mdGlideValue = Array(9).fill(null);
    // this.pendingMuteTick = Array(9).fill(null); // legacy mute scheduling
    this.pendingStopTick = Array(9).fill(null);
    this.pendingPatternTick = Array(9).fill(null);
    this.tickCount = 0;
    this.pendingOctaveOverlays = [];
    this.holdTimers.forEach((t) => clearTimeout(t));
    this.holdTimers.clear();
    this.exitMicrotimingMode();
  }

  makeEmptyPattern() {
    const steps = [];
    for (let i = 0; i < 128; i++) {
      steps.push({ on: false, degree: 0, octave: 0, micro: 0, accent: false, slide: false, mdSlide: false, chain: false, tie: false, notes: [], accented: [], noteOctaves: {}, noteMicros: {}, noteSlides: {}, cc: 0 });
    }
    return {
      length_steps: 16,
      root: 0,
      scale_mode: "major",
      time_scale: 1.0,
      change_mode: "end_of_pattern",
      barView: 0,
      parameterSteps: laneSteps(),
      steps
    };
  }

  enqueueOctaveOverlay(payload) {
    if (!this.isOctaveShiftingEnabled()) return;
    if (!payload || typeof payload !== "object") return;
    if (!this.pendingOctaveOverlays) this.pendingOctaveOverlays = [];
    this.pendingOctaveOverlays.push(payload);
  }

  enqueueMicroOverlay(payload) {
    if (!payload || typeof payload !== "object") return;
    if (!this.pendingMicroOverlays) this.pendingMicroOverlays = [];
    this.pendingMicroOverlays.push(payload);
  }

  consumeOctaveOverlays() {
    const out = this.pendingOctaveOverlays ? this.pendingOctaveOverlays.slice() : [];
    this.pendingOctaveOverlays = [];
    return out;
  }

  consumeMicroOverlays() {
    const out = this.pendingMicroOverlays ? this.pendingMicroOverlays.slice() : [];
    this.pendingMicroOverlays = [];
    return out;
  }

  microtimingRowForNoteRow(y) {
    return y === MICRO_ROW_TOP ? MICRO_ROW_BOTTOM : MICRO_ROW_TOP;
  }

  microtimingValueForColumn(x) {
    const idx = clamp(Math.round(Number(x) || 0), 0, MICRO_BUTTON_VALUES.length - 1);
    return MICRO_BUTTON_VALUES[idx];
  }

  microtimingColumnForValue(value) {
    if (!Number.isFinite(value) || value === 0) return null;
    const target = Number(value);
    const exact = MICRO_BUTTON_VALUES.findIndex((v) => v === target);
    return exact >= 0 ? exact : null;
  }

  isMicrotimingActiveForKey(key) {
    return !!(this.microtiming?.active && this.microtiming.heldKey && key === this.microtiming.heldKey);
  }

  startMicrotimingMode(noteKey, row = MICRO_ROW_TOP, value = 0) {
    if (!noteKey) return false;
    const columnHint = this.microtimingColumnForValue(value);
    this.microtiming.active = true;
    this.microtiming.row = row;
    this.microtiming.heldKey = noteKey;
    this.updateMicrotimingValue(value, { forceRefresh: true, columnHint });
    return true;
  }

  updateMicrotimingValue(value, opts = {}) {
    const clamped = Number.isFinite(value) ? clamp(Math.round(value), -23, 23) : 0;
    this.microtiming.value = clamped;
    if (clamped === 0) {
      this.microtiming.column = null;
    } else if (opts.columnHint != null) {
      this.microtiming.column = clamp(Math.round(opts.columnHint), 0, 15);
    } else {
      this.microtiming.column = this.microtimingColumnForValue(clamped);
    }
    if (opts.forceRefresh) {
      this.forceLedRefresh = true;
      this.requestRender?.();
    }
  }

  exitMicrotimingMode() {
    if (!this.microtiming?.active) return false;
    this.microtiming.active = false;
    this.microtiming.heldKey = null;
    this.updateMicrotimingValue(0, { forceRefresh: true, columnHint: null });
    return true;
  }

  octaveOverlaySnapshot(opts = {}) {
    if (!this.isOctaveShiftingEnabled()) {
      return Array(9).fill(null).map(() => []);
    }
    const pages = Array(9).fill(null).map(() => []);
    for (let p = 1; p <= 8; p++) {
      const page = this.pages[p];
      if (!page) continue;
      const pat = page.patterns?.[page.active_pattern];
      if (!pat) continue;
      const bar = pat.barView || 0;
      const seqType = page.sequencerType || "mono";
      if (seqType !== "mono" && seqType !== "poly" && seqType !== "mdtonal") continue;
      const addNote = (step, x, degree, octave) => {
        const origin = this.getOctaveOrigin(step, degree, seqType);
        if (origin == null) return;
        const y = this.rowForNote(degree, octave, { ...opts, page: p });
        if (y != null) pages[p].push({ x, y, octave: octave - origin });
      };
      for (let x = 0; x < 16; x++) {
        const abs = x + bar * 16;
        if (abs >= pat.steps.length) break;
        const step = pat.steps[abs];
        if (!step?.on) continue;
        if (seqType === "poly") {
          step.notes?.forEach((degree) => addNote(step, x, degree, this.getNoteOctave(step, degree)));
        } else {
          addNote(step, x, step.degree || 0, step.octave || 0);
        }
      }
    }
    return pages;
  }

  octaveAnchorCells(opts = {}) {
    const page = this.pages[this.currentPage];
    const pat = this.getPattern();
    if (!this.isOctaveShiftingEnabled() || !pat || this.patternControlMode || this.isIsomorphicMode(this.currentPage)) return [];
    const cells = [];
    const barStart = (pat.barView || 0) * 16;
    for (let x = 0; x < 16 && barStart + x < pat.length_steps; x++) {
      const step = pat.steps[barStart + x];
      if (!step?.on || !step.octaveOrigins) continue;
      for (const degreeKey of Object.keys(step.octaveOrigins)) {
        const degree = Number(degreeKey);
        const origin = this.getOctaveOrigin(step, degree, page.sequencerType);
        if (origin == null) continue;
        const y = this.rowForNote(degree, origin, opts);
        if (y != null) cells.push(y * 16 + x);
      }
    }
    return cells;
  }

  getOctaveOrigin(step, degree, seqType) {
    const origin = step?.octaveOrigins?.[degree];
    if (!step?.on || !Number.isInteger(origin)) return null;
    if (seqType === "poly") {
      return step.notes?.includes(degree) && origin !== this.getNoteOctave(step, degree) ? origin : null;
    }
    if (seqType !== "mono" && seqType !== "mdtonal") return null;
    return step.degree === degree && origin !== (step.octave || 0) ? origin : null;
  }

  updateOctaveOrigin(step, degree, currentOctave, nextOctave) {
    const origin = step.octaveOrigins?.[degree] ?? currentOctave;
    if (origin === nextOctave) {
      delete step.octaveOrigins?.[degree];
      if (step.octaveOrigins && !Object.keys(step.octaveOrigins).length) delete step.octaveOrigins;
    } else {
      step.octaveOrigins ??= {};
      step.octaveOrigins[degree] = origin;
    }
  }

  sanitizeNoteOctaves(noteOctaves) {
    const res = {};
    if (!noteOctaves || typeof noteOctaves !== "object") return res;
    Object.entries(noteOctaves).forEach(([degRaw, octRaw]) => {
      const degNum = Number(degRaw);
      if (!Number.isFinite(degNum)) return;
      const deg = clamp(Math.round(degNum), 0, 6);
      const oct = clamp(Math.round(Number(octRaw) || 0), -3, 4);
      res[deg] = oct;
    });
    return res;
  }

  normalizeMicroValue(microRaw, opts = {}) {
    const legacy = !!opts.legacy;
    const raw = Math.round(Number(microRaw) || 0);
    const converted = legacy ? Math.round(raw / INT_MULT) : raw;
    return this.clampMicro(converted);
  }

  sanitizeNoteMicros(noteMicros, opts = {}) {
    const res = {};
    if (!noteMicros || typeof noteMicros !== "object") return res;
    Object.entries(noteMicros).forEach(([degRaw, microRaw]) => {
      const degNum = Number(degRaw);
      if (!Number.isFinite(degNum)) return;
      const safeDeg = clamp(Math.round(degNum), 0, 6);
      const safeMicro = this.normalizeMicroValue(microRaw, opts);
      if (safeMicro) res[safeDeg] = safeMicro;
    });
    return res;
  }

  sanitizeNoteSlides(noteSlides) {
    const res = {};
    if (!noteSlides || typeof noteSlides !== "object") return res;
    Object.entries(noteSlides).forEach(([degRaw, slideRaw]) => {
      const degNum = Number(degRaw);
      if (!Number.isFinite(degNum)) return;
      const safeDeg = clamp(Math.round(degNum), 0, 6);
      if (slideRaw) res[safeDeg] = true;
    });
    return res;
  }

  getNoteOctave(step, degree) {
    if (!step) return 0;
    if (step.noteOctaves && typeof step.noteOctaves === "object" && degree != null && Object.prototype.hasOwnProperty.call(step.noteOctaves, degree)) {
      const raw = step.noteOctaves[degree];
      return clamp(Number.isFinite(raw) ? Math.round(raw) : 0, -3, 4);
    }
    return clamp(step.octave || 0, -3, 4);
  }

  getDrumPitch(page, degree, octave = 0) {
    const drumMap = Array.isArray(page?.drumNotes) ? page.drumNotes : [];
    const safeDeg = clamp(Math.round(degree || 0), 0, 6);
    if (safeDeg === 0 && Number(octave) === 1) {
      return drumMap[7] ?? drumMap[0] ?? 36;
    }
    return drumMap[safeDeg] ?? drumMap[0] ?? 36;
  }

  buildDefaultMidi() {
    const midi = [null];
    for (let i = 1; i <= 8; i++) {
      midi.push({ outId: "", channel: 1 });
    }
    return midi;
  }

  buildDefaultPages() {
    const pages = [null];
    const defaultDrums = [36, 38, 41, 43, 45, 47, 55, 60]; // C1..C2 bottom->top
    const mdDrums = [36, 38, 40, 41, 43, 45, 47, 48]; // first 8 tracks
    for (let p = 1; p <= 8; p++) {
      const patterns = [null];
      for (let pat = 1; pat <= 8; pat++) {
        patterns.push(this.makeEmptyPattern());
      }
      pages.push({
        name: `${p}`,
        note: "",
        color: DEFAULT_DEVICE_COLORS[p - 1] || "#ffb703",
        active_pattern: 1,
        parameterDevice: { adapter: "midi", slot: 0 },
        parameterLanes: Array(PARAMETER_LANE_COUNT).fill(null),
        patterns,
        transpose: 0,
        noteViewOffset: 0,
        muted: false, // legacy mute flag
        pendingMute: null, // legacy pending mute flag
        sequencerStopped: false,
        pendingStop: null,
        sequencerType: "mono",
        drumNotes: mdDrums.slice(), // change to defaultDrums for default
        ccNumber: DEFAULT_CC,
        mdTrack: 1
      });
    }
    return pages;
  }

  buildLauncherParameters() {
    return Array.from({ length: PARAMETER_LANE_COUNT }, () => ({
      parameterDevice: { adapter: "midi", slot: 0 },
      parameterLanes: [null],
      route: { outId: "", channel: 1 },
      active_pattern: 1,
      sequencerStopped: false,
      patterns: [null, { length_steps: LAUNCHER_PARAMETER_LENGTH, time_scale: 1, parameterSteps: [{}], steps: [] }]
    }));
  }

  resetSet({ defaultColor, keepDeviceNames = false, keepMidi = false } = {}) {
    this.launcherParameters = this.buildLauncherParameters();
    const fallbackColor = safeColor(defaultColor, BASE_DEFAULT_DEVICE_COLOR);
    const newColors = [null];
    const newNotes = [null];
    if (!keepMidi) {
      this.midi = this.buildDefaultMidi();
    }
    const defaultNames = this.pages.map((_, idx) => (idx === 0 ? null : `${idx}`));
    if (!keepDeviceNames) {
      this.deviceNames = defaultNames;
    }
    this.sequencerTypes = this.sequencerTypes.map((_, idx) => (idx === 0 ? null : "mono"));
    for (let p = 1; p <= 8; p++) {
      const page = this.pages[p];
      if (!page) continue;
      const patterns = [null];
      for (let pat = 1; pat <= 8; pat++) {
        patterns.push(this.makeEmptyPattern());
      }
      page.patterns = patterns;
      page.parameterDevice = { adapter: "midi", slot: 0 };
      page.parameterLanes = Array(PARAMETER_LANE_COUNT).fill(null);
      page.active_pattern = 1;
      page.pending_pattern = null;
      page.pendingMute = null; // legacy mute flag
      page.pendingStop = null;
      page.muted = false; // legacy mute flag
      page.sequencerStopped = false;
      page.sequencerType = "mono";
      page.transpose = 0;
      page.noteViewOffset = 0;
      page.drumNotes = Array.isArray(page.drumNotes) ? page.drumNotes.slice(0, 8) : [36, 38, 41, 43, 45, 47, 55, 60];
      page.note = "";
      page.ccNumber = DEFAULT_CC;
      this.sequencerTypes[p] = "mono";
      page.mdTrack = 1;
      const paletteColor = DEFAULT_DEVICE_COLORS[p - 1] || fallbackColor;
      const resetColor = defaultColor ? safeColor(defaultColor, fallbackColor) : paletteColor;
      page.color = resetColor;
      newColors[p] = resetColor;
      if (!keepDeviceNames) {
        page.name = defaultNames[p];
      } else if (this.deviceNames?.[p]) {
        page.name = this.deviceNames[p];
      }
      newNotes[p] = "";
    }
    this.deviceColors = newColors;
    this.deviceNotes = newNotes;
    this.playheads = Array(9).fill(0);
    this.deviceOrder = Array.from({ length: 8 }, (_, i) => i + 1);
    this.setName = "default";
    this.currentPage = 1;
    this.heldStep = null;
    this.heldStepModified = false;
    this.heldStepPendingOff = false;
    this.deviceHeld = false;
    this.patternHeld = false;
    this.consumedControlKeys.clear();
    this.patternControlHeld = false;
    this.patternControlMode = false;
    this.forceLedRefresh = true;
    this.resetTickCounters();
    this.pageTickPos = Array(9).fill(-1);
  }

  setPatternLength(page, pattern, length, { autoFill = false } = {}) {
    if (page < 1 || page > 8) return;
    const pg = this.pages[page];
    if (!pg) return;
    if (pattern < 1 || pattern > 8) return;
    const pat = pg.patterns[pattern];
    if (!pat) return;
    const oldLen = clamp(pat.length_steps || 16, 1, 128);
    const len = clamp(length || pat.length_steps || 16, 1, 128);
    pat.length_steps = len;
    if (autoFill && len > oldLen) {
      const oldBars = Math.max(1, Math.ceil(oldLen / 16));
      const newBars = Math.max(1, Math.ceil(len / 16));
      for (let b = oldBars; b < newBars; b++) {
        // only autofill if target bar is empty to preserve previously entered data
        const start = b * 16;
        const hasData = pat.steps.slice(start, start + 16).some((s) => s?.on) || hasParameterSteps(pat, start, 16);
        if (hasData) continue;
        const src = b % oldBars;
        const snap = this.barSnapshot(page, pattern, src);
        if (snap) this.applyBarSnapshot(page, pattern, b, snap);
      }
    }
    const bars = Math.max(1, Math.ceil(len / 16));
    pat.barView = clamp(pat.barView || 0, 0, bars - 1);
    if (pattern === pg.active_pattern) {
      this.playheads[page] = this.playheads[page] % len;
      this.pageTicks[page] = this.pageTicks[page] || 0;
      this.pageTickPos[page] = -1;
    }
  }

  setPatternTimeScale(page, pattern, scale) {
    if (page < 1 || page > 8) return;
    const pg = this.pages[page];
    if (!pg) return;
    if (pattern < 1 || pattern > 8) return;
    const pat = pg.patterns[pattern];
    if (!pat) return;
    // Store a duration multiplier. The UI displays its reciprocal as a speed.
    const safe = Math.max(1, Math.min(4, Number(scale) || 1));
    pat.time_scale = safe;
    // preserve phase based on accumulated ticks; playhead will be recomputed in tick()
    this.pageTicks[page] = this.pageTicks[page] || 0;
    this.pageTickPos[page] = -1;
  }

  setBarView(page, pattern, bar) {
    if (page < 1 || page > 8) return;
    const pg = this.pages[page];
    if (!pg) return;
    if (pattern < 1 || pattern > 8) return;
    const pat = pg.patterns[pattern];
    if (!pat) return;
    const bars = Math.max(1, Math.ceil((pat.length_steps || 16) / 16));
    const target = clamp(bar ?? 0, 0, bars - 1);
    pat.barView = target;
  }

  setMidiConfig(page, cfg) {
    if (page < 1 || page > 8) return;
    const before = this.midi[page];
    if (!before || !this.pages[page]) return;
    const after = { ...before, ...cfg };
    if (before.outId !== after.outId || before.channel !== after.channel) {
      this.pages[page].parameterLanes = this.pages[page].parameterLanes.map((lane) =>
        lane?.baseline && !lane.native ? { ...lane, stale: true } : lane);
    }
    this.midi[page] = after;
  }

  reservedParameterAddresses() {
    const reserved = [];
    for (let page = 1; page <= 8; page++) {
      const { outId, channel } = this.midi[page];
      if (!outId) continue;
      const track = this.pages[page];
      if (track.sequencerType === "cc") reserved.push(ccAddressKey({ outId, channel, cc: track.ccNumber }));
      if (track.sequencerType === "mdtonal") {
        const { ccNumber, ccChannel } = this.mdTrackConfig(page);
        reserved.push(ccAddressKey({ outId, channel: ccChannel, cc: ccNumber }));
      }
    }
    return reserved;
  }

  parameterTrack(page) {
    if (!Number.isInteger(page)) return null;
    return isLauncherParameterPage(page) ? this.launcherParameters[page - LAUNCHER_PARAMETER_PAGE] : this.pages[page];
  }

  parameterTracks() {
    return [...this.pages, ...this.launcherParameters];
  }

  parameterRoute(page) {
    return this.parameterTrack(page)?.route ?? this.midi[page];
  }

  setParameterDevice(page, adapter, slot = 0, liveTrack = null) {
    const track = this.parameterTrack(page);
    if (!track || !["midi", "g2", "g1", "live"].includes(adapter) || !Number.isInteger(slot) || slot < 0 || slot > 3 ||
        (adapter === "live" && (slot !== 0 || (liveTrack !== null && !normalizeLiveTrack(liveTrack))))) {
      return "Select a valid track adapter and slot.";
    }
    const before = track.parameterDevice;
    if (before.adapter !== adapter || (adapter !== "midi" && before.slot !== slot) ||
        (adapter === "live" && (before.liveTrack?.index !== liveTrack?.index || before.liveTrack?.name !== liveTrack?.name))) {
      track.parameterDevice = adapter === "live" ? { adapter, slot: 0, liveTrack: normalizeLiveTrack(liveTrack) } : { adapter, slot };
      track.parameterLanes.fill(null);
    }
    return null;
  }

  parameterLaneAddress(page, lane, route = this.parameterRoute(page)) {
    const { slot, liveTrack } = this.parameterTrack(page).parameterDevice;
    return parameterAddressKey({ ...lane, ...route, slot, liveTrack });
  }

  setParameterAssignment(page, lane, raw, launcherRoute) {
    const track = this.parameterTrack(page);
    if (!track || !Number.isInteger(lane) || lane < 0 || lane >= track.parameterLanes.length) return "Invalid parameter lane.";
    if (raw === null) {
      track.parameterLanes[lane] = null;
      return null;
    }
    const { adapter } = track.parameterDevice;
    if (launcherRoute !== undefined && (!isLauncherParameterPage(page) || adapter !== "midi" ||
        !validLauncherRoute(launcherRoute))) {
      return "Choose a MIDI output and channel for this launcher lane.";
    }
    const route = launcherRoute ?? this.parameterRoute(page);
    if (isLauncherParameterPage(page) && adapter === "midi" && !route.outId) {
      return "Choose a MIDI output for this launcher lane.";
    }
    if (adapter === "live" && !track.parameterDevice.liveTrack) return "Choose a Live track before assigning a parameter.";
    const native = adapter !== "midi";
    const assignment = native ? normalizeNativeLane(raw, adapter) : normalizeAssignment(raw, route.channel);
    if (!assignment) return adapter === "live" ? "Select a valid Live parameter." :
      native ? `Select a valid Nord ${adapter.toUpperCase()} parameter.` : "Enter a valid CC for this lane.";
    const address = this.parameterLaneAddress(page, assignment, route);
    if (this.reservedParameterAddresses().includes(address)) return "That destination is used by an existing CC sequencer.";
    if (this.parameterTracks().some((other, index) => other?.parameterLanes.some((entry, slot) =>
      entry && (index !== page || slot !== lane) && (entry.id === assignment.id ||
        ((native || route.outId || index === page) && this.parameterLaneAddress(index, entry) === address))))) {
      return "That destination is already assigned to another lane.";
    }
    if (launcherRoute) track.route = { outId: route.outId, channel: route.channel };
    track.parameterLanes[lane] = assignment;
    return null;
  }

  setParameterStep(page, pattern, lane, step, edit) {
    const track = this.parameterTrack(page);
    const pat = track?.patterns[pattern];
    if (!Number.isInteger(lane) || lane < 0 || lane >= PARAMETER_LANE_COUNT) return;
    const steps = pat?.parameterSteps[lane];
    if (!steps || !Number.isInteger(step) || step < 0 || step >= pat.length_steps) return;
    const assignment = track.parameterLanes[lane];
    if (assignment?.native && Number.isInteger(edit.lock)) edit = { ...edit, lock: parameterValue(assignment, edit.lock) };
    const result = edit.lock === null ? undefined : laneSteps([{ [step]: { ...steps[step], ...edit } }])[0][step];
    if (result) steps[step] = result;
    else delete steps[step];
    if (!this.hasTrig(pat, step) && pat.steps[step]) delete pat.steps[step].trig;
  }

  hasTrig(pattern, step) {
    return !!pattern?.steps[step]?.on || !!pattern?.parameterSteps.some((lane) => lane[step]?.lock != null);
  }

  setTrig(page, pattern, step, value) {
    const pat = this.parameterTrack(page)?.patterns[pattern];
    if (!pat || !Number.isInteger(pattern) || !Number.isInteger(step) || step < 0 ||
        step >= pat.length_steps || !this.hasTrig(pat, step)) return false;
    const trig = normalizeTrig(value);
    if (trig) (pat.steps[step] ??= {}).trig = trig;
    else if (pat.steps[step]) delete pat.steps[step].trig;
    return true;
  }

  trigRules(pattern) {
    const rules = {};
    pattern.steps.forEach((step, index) => {
      if (step?.trig) rules[index] = step.trig;
    });
    return Object.keys(rules).length ? rules : null;
  }

  visitTrig(page, pattern, step, offset, cycleTicks, last = false) {
    const playback = this.trigPlayback[page] ??= { iteration: 1, offset, reference: false };
    if (offset > playback.offset && offset % cycleTicks === 0) playback.iteration++;
    playback.offset = offset;
    const trig = pattern.steps[step]?.trig;
    if (!trig || !this.hasTrig(pattern, step)) return { passed: true, transpose: 0 };
    const result = evaluateTrig(trig, {
      iteration: playback.iteration,
      last,
      pre: playback.reference,
      nei: this.trigPlayback[page - 1]?.reference ?? false,
      fill: this.fill,
      pitched: !!pattern.steps[step]?.on && this.pages[page]?.sequencerType !== "cc"
    });
    if (result.reference !== undefined) playback.reference = result.reference;
    return result;
  }

  recordTrigIndicator(page, pattern, step, offset, cycleTicks, rule, result) {
    const playback = this.trigPlayback[page];
    const cycle = Math.floor(offset / cycleTicks);
    const bar = Math.floor(step / 16);
    const indicator = playback.indicator;
    if (indicator?.pattern !== pattern || indicator.bar !== bar || indicator.cycle !== cycle) {
      playback.indicator = { pattern, bar, cycle, iteration: playback.iteration, fired: new Map() };
    }
    playback.indicator.step = step;
    if (rule && (rule.condition === "none" ? result.transpose !== 0 : result.passed)) {
      playback.indicator.fired.set(step, rule);
    } else {
      playback.indicator.fired.delete(step);
    }
  }

  activeTrigSteps(page, pattern, bar) {
    const track = this.pages[page];
    const pat = track?.patterns[pattern];
    const indicator = this.trigPlayback[page]?.indicator;
    if (!indicator || indicator.pattern !== pat || indicator.bar !== bar || track.sequencerStopped) return [];
    const active = [];
    const scale = Math.max(1, Math.round(pat.time_scale || 1));
    const cycleTicks = pat.length_steps * scale;
    const clockTick = (this.tickCount + 1023) % 1024;
    const trackTick = this.pageTicks[page] - 1;
    const last = this.isLastTrigIteration(page, clockTick, trackTick, cycleTicks);
    const changeIn = track.pending_pattern ? 16 - clockTick % 16 : Infinity;
    const start = bar * 16;
    const end = Math.min(start + 16, pat.length_steps);
    for (let step = start; step < end; step++) {
      const rule = pat.steps[step]?.trig;
      if (!rule) continue;
      if (step <= indicator.step) {
        if (indicator.fired.get(step) === rule) active.push(step);
        continue;
      }
      const offset = indicator.cycle * cycleTicks + step * scale;
      const pitched = !!pat.steps[step]?.on && track.sequencerType !== "cc";
      if (offset - trackTick < changeIn
          && previewTrigIndicator(rule, { iteration: indicator.iteration, last, fill: this.fill, pitched })) active.push(step);
    }
    return active;
  }

  parameterConfig() {
    return {
      swing: this.swing,
      tracks: this.parameterTracks().map((track, page) => track && ({
        device: track.parameterDevice,
        lanes: track.parameterLanes.map((lane) => lane && (lane.native
          ? { ...lane, slot: track.parameterDevice.slot, ...(lane.adapter === "live" && { liveTrack: track.parameterDevice.liveTrack }) }
          : { ...lane, ...this.parameterRoute(page) })),
        ...(track.route && { route: track.route }),
        pattern: track.active_pattern,
        stopped: track.sequencerStopped,
        length: track.patterns[track.active_pattern]?.length_steps,
        scale: track.patterns[track.active_pattern]?.time_scale,
        steps: track.patterns.map((pat) => hasParameterSteps(pat) ? pat.parameterSteps : null),
        trigs: track.patterns.map((pat) => pat && this.trigRules(pat))
      })),
      reserved: this.reservedParameterAddresses()
    };
  }

  setMDSlideFactor(val) {
    const safe = clamp(Number(val) || this.mdSlideFactor || 0.6, 0.1, 2.0);
    this.mdSlideFactor = safe;
  }

  setMDSlideParams({ factor, curve }) {
    if (factor !== undefined) {
      this.mdSlideFactor = clamp(Number(factor) || this.mdSlideFactor || 0.6, 0.1, 2.0);
    }
    if (curve !== undefined) {
      this.mdSlideCurve = clamp(Number(curve) || this.mdSlideCurve || 1.0, 0.2, 3.0);
    }
    if (arguments[0] && arguments[0].baseMs !== undefined) {
      this.mdBaseSweep = clamp(Math.round(arguments[0].baseMs) || this.mdBaseSweep || 80, 20, 200);
    }
  }

  setMonoSlidePad(val) {
    const num = Number(val);
    const safe = clamp(Number.isFinite(num) ? num : (this.monoSlidePad || 0.1), 0, 0.5);
    this.monoSlidePad = safe;
  }

  mdGlide(p, current, target, delayMs, baseSweepMs) {
    const events = [];
    if (current == null) current = target;
    const tau = Math.max(10, Math.round((this.mdSlideFactor || 1) * (baseSweepMs || this.mdBaseSweep || 80)));
    const dt = 8; // ms per control tick
    const steps = Math.max(2, Math.round(tau / dt));
    let val = current;
    const alpha = 1 - Math.exp(-dt / tau);
    for (let i = 0; i < steps; i++) {
      val = val + alpha * (target - val);
      const tDelay = delayMs + i * dt;
      events.push({ delay: tDelay, value: Math.round(val) });
    }
    // ensure final target
    events.push({ delay: delayMs + Math.round(tau), value: Math.round(target) });
    this.mdGlideValue[p] = target;
    return events;
  }

  setLedLevels(levels) {
    const keys = Object.keys(this.ledLevels);
    keys.forEach((k) => {
      if (levels[k] !== undefined) {
        const v = clamp(Math.round(levels[k]), 0, 15);
        this.ledLevels[k] = v;
      }
    });
  }

  setTempo(bpm) {
    this.tempo = clamp(bpm || 120, 20, 300);
  }

  setBaseDivision(div) {
    const options = [12, 16, 24, 32]; // note denominators (1/12..1/32)
    const fallback = 16;
    let val = Number(div) || fallback;
    // backward compat: old values were "per beat" (4=1/16, 2=1/8, 1=1/4, 3=triplet-ish)
    if (val <= 4) val = val * 4; // 1->4, 2->8, 3->12, 4->16
    if (val === 6) val = 24; // map 6 (old 6/beat) to 1/24th denom
    if (val === 8 || val === 16) {
      // keep as-is
    } else if (val === 32 || val === 24 || val === 12) {
      // allowed higher resolutions
    } else {
      val = fallback;
    }
    this.baseDivision = options.includes(val) ? val : fallback;
  }

  setGateLength(length) {
    const options = [0.25, 0.5, 0.75, 1];
    let val = Number(length);
    if (!Number.isFinite(val)) val = 1;
    if (val > 1.01) val = val / 100;
    val = Math.round(val * 100) / 100;
    this.gateLength = options.includes(val) ? val : 1;
  }

  setSwing(val) {
    this.swing = clamp(Math.round(val || 50), 50, 80);
  }

  sanitizeIsomorphicLayout(layout = {}) {
    const base = clamp(Math.round(layout.base ?? 24), 0, 127);
    const stepX = clamp(Math.round(layout.stepX ?? 2), -24, 24);
    const stepY = clamp(Math.round(layout.stepY ?? 7), -24, 24);
    return { base, stepX, stepY };
  }

  getIsomorphicLayoutDefaults(scaleMode, base) {
    const safeBase = clamp(Math.round(base ?? this.isomorphicLayout?.base ?? 24), 0, 127);
    return { base: safeBase, stepX: 1, stepY: 3 };
  }

  setIsomorphicLayout(layout = {}) {
    const next = this.sanitizeIsomorphicLayout(layout);
    const prev = this.isomorphicLayout || {};
    if (prev.base === next.base && prev.stepX === next.stepX && prev.stepY === next.stepY) return false;
    this.isomorphicLayout = next;
    this.forceLedRefresh = true;
    if (typeof this.requestRender === "function") this.requestRender();
    return true;
  }

  setScale(root, mode) {
    const modes = ["major", "minor", "dorian", "mixolydian", "lydian", "phrygian", "locrian", "harmonic_minor", "melodic_minor", "whole_tone", "chromatic"];
    const safeMode = modes.includes(mode) ? mode : (this.scale.mode || "major");
    this.scale = { root: clamp(root ?? this.scale.root ?? 0, -24, 24), mode: safeMode };
    this.setIsomorphicLayout(this.getIsomorphicLayoutDefaults(safeMode, this.isomorphicLayout?.base));
    this.forceLedRefresh = true;
    if (typeof this.requestRender === "function") this.requestRender();
  }

  setTranspose(page, semitones) {
    if (page < 1 || page > 8) return;
    // transpose is per-octave only, clamped to +/-2 octaves
    const oct = clamp(Math.round((semitones || 0) / 12), -2, 2);
    this.pages[page].transpose = oct * 12;
  }

  getNoteViewOffset(page = this.currentPage) {
    const idx = clamp(Math.round(page || this.currentPage), 1, 8);
    const raw = this.pages[idx]?.noteViewOffset;
    return Math.round(Number(raw) || 0);
  }

  *noteViewNotes(page = this.currentPage) {
    const device = this.pages[page];
    const type = device?.sequencerType || "mono";
    const pattern = device?.patterns?.[device.active_pattern];
    if (!pattern || type === "cc" || this.isIsomorphicMode(page)) return;
    const start = (pattern.barView || 0) * 16;
    const end = Math.min(start + 16, pattern.length_steps, pattern.steps.length);
    const isPoly = type === "poly" || type === "drum";
    for (let index = start; index < end; index++) {
      const step = pattern.steps[index];
      if (!step?.on) continue;
      const degrees = isPoly && step.notes?.length ? step.notes : [step.degree || 0];
      for (const degree of degrees) {
        const octave = isPoly ? this.getNoteOctave(step, degree) : (step.octave || 0);
        yield { x: index - start, degree, octave };
      }
    }
  }

  noteViewPitches(page = this.currentPage) {
    const pitches = new Set();
    for (const { degree, octave } of this.noteViewNotes(page)) pitches.add(octave * 7 + degree);
    return [...pitches].sort((a, b) => a - b);
  }

  noteViewActiveCells(opts = {}) {
    const type = this.pages[this.currentPage]?.sequencerType;
    if (this.patternControlMode || this.patternControlHeld || this.patternHeld || this.microtiming.active
        || type === "cc" || this.isIsomorphicMode()) return null;
    const cells = [];
    for (const { x, degree, octave } of this.noteViewNotes()) {
      const y = this.rowForNote(degree, octave, opts);
      if (y != null) cells.push(y * 16 + x);
    }
    return cells;
  }

  setNoteViewOffset(page = this.currentPage, nextOffset = 0) {
    const idx = clamp(Math.round(page || this.currentPage), 1, 8);
    const pg = this.pages[idx];
    if (!pg) return false;
    if ((pg.sequencerType || "mono") === "cc") return false;
    const next = clamp(Math.round(Number(nextOffset) || 0), NOTE_VIEW_ROW_SHIFT_MIN, NOTE_VIEW_ROW_SHIFT_MAX);
    const prev = this.getNoteViewOffset(idx);
    if (next === prev) return false;
    pg.noteViewOffset = next;
    this.forceLedRefresh = true;
    if (idx === this.currentPage) {
      this.heldStep = null;
      this.heldStepModified = false;
      this.holdTargetDegree = null;
      this.keyHolds.clear();
      this.holdTimers.forEach((timer) => clearTimeout(timer));
      this.holdTimers.clear();
      this.exitMicrotimingMode();
      this.enqueueOctaveOverlay({ page: idx, clearAll: true });
    }
    if (typeof this.requestRender === "function") this.requestRender();
    return true;
  }

  resetGridInput() {
    this.heldStep = null;
    this.heldStepModified = false;
    this.heldStepPendingOff = false;
    this.holdTargetDegree = null;
    this.holdStart = 0;
    this.keyHolds.clear();
    this.holdTimers.forEach(clearTimeout);
    this.holdTimers.clear();
    this.deviceTabHoldTimers.forEach(clearTimeout);
    this.deviceTabHoldTimers.fill(null);
    this.deviceTabHoldFired.fill(false);
    this.patternHeld = false;
    this.consumedControlKeys.clear();
    const closeLauncher = this.patternControlHeld && this.patternControlMode;
    this.patternControlHeld = false;
    if (closeLauncher) this.patternControlMode = false;
    this.exitMicrotimingMode();
    this.enqueueOctaveOverlay({ page: this.currentPage, clearAll: true });
    return closeLauncher;
  }

  shiftNoteView(page = this.currentPage, delta = 0) {
    const idx = clamp(Math.round(page || this.currentPage), 1, 8);
    const shift = Math.sign(Math.round(Number(delta) || 0));
    if (!shift) return null;
    const prev = clamp(this.getNoteViewOffset(idx), NOTE_VIEW_ROW_SHIFT_MIN, NOTE_VIEW_ROW_SHIFT_MAX);
    const next = clamp(prev + shift, NOTE_VIEW_ROW_SHIFT_MIN, NOTE_VIEW_ROW_SHIFT_MAX);
    if (!this.setNoteViewOffset(idx, next)) return null;
    return this.getNoteViewOffset(idx);
  }

  rowForNote(degree, octave = 0, opts = {}) {
    const uiMode = !!opts.uiMode;
    const page = Number.isFinite(opts.page) ? opts.page : this.currentPage;
    const safeDegree = clamp(Math.round(Number(degree) || 0), 0, 6);
    const safeOctave = Math.round(Number(octave) || 0);
    const rowShift = this.getNoteViewOffset(page);
    const noteIndex = safeOctave * 7 + safeDegree;
    if (uiMode) {
      if (noteIndex === rowShift + 7) return 0;
      const rel = noteIndex - rowShift;
      const y = 7 - rel;
      if (y >= 1 && y <= 7) return y;
      return null;
    }
    const rel = noteIndex - rowShift;
    const y = 6 - rel;
    if (y >= 0 && y <= 6) return y;
    return null;
  }

  setDeviceName(page, name) {
    if (page < 1 || page > 8) return;
    const clean = String(name || "").trim().slice(0, 24) || `Device ${page}`;
    this.pages[page].name = clean;
    this.deviceNames[page] = clean;
  }

  setDeviceNote(page, note) {
    if (page < 1 || page > 8) return;
    const text = String(note || "").slice(0, 400);
    this.pages[page].note = text;
    this.deviceNotes[page] = text;
  }

  setDeviceColor(page, color) {
    if (page < 1 || page > 8) return;
    const clean = /^#([0-9a-fA-F]{6})$/.test(color || "") ? color : "#ffb703";
    this.pages[page].color = clean;
    this.deviceColors[page] = clean;
  }

  setSequencerType(page, type) {
    if (page < 1 || page > 8) return;
    if (!["mono", "poly", "drum", "cc", "mdtonal"].includes(type)) return;
    const pg = this.pages[page];
    if (!pg) return;
    const prevType = pg.sequencerType || "mono";
    pg.sequencerType = type;
    this.sequencerTypes[page] = type;
    if (type === "mdtonal") {
      // translate existing mono slides into mdSlide so glide intent carries over
      pg.patterns.forEach((pat, idx) => {
        if (!pat || idx === 0 || !Array.isArray(pat.steps)) return;
        pat.steps.forEach((s) => {
          if (s?.slide) s.mdSlide = true;
        });
      });
    } else if (type === "poly" && prevType !== "poly") {
      pg.patterns.forEach((pat, idx) => {
        if (!pat || idx === 0 || !Array.isArray(pat.steps)) return;
        pat.steps.forEach((s) => {
          if (!s?.slide) return;
          const deg = s.degree ?? 0;
          if (!s.noteSlides || typeof s.noteSlides !== "object") s.noteSlides = {};
          s.noteSlides[deg] = true;
          s.slide = false;
        });
      });
    } else if (type === "mono" && prevType === "mdtonal") {
      // translate mdSlides back into mono slides when leaving mdtonal
      pg.patterns.forEach((pat, idx) => {
        if (!pat || idx === 0 || !Array.isArray(pat.steps)) return;
        pat.steps.forEach((s) => {
          if (s?.mdSlide) {
            s.slide = true;
            s.mdSlide = false;
          }
        });
      });
    }
  }

  setDrumNote(page, row, note) {
    if (page < 1 || page > 8) return;
    if (row < 0 || row > 7) return;
    const pg = this.pages[page];
    if (!pg) return;
    if (!Array.isArray(pg.drumNotes)) pg.drumNotes = [36, 38, 42, 46, 49, 51, 57, 60];
    const val = clamp(Math.round(note || 0), 0, 127);
    pg.drumNotes[row] = val;
  }

  setCCNumber(page, cc) {
    if (page < 1 || page > 8) return;
    const pg = this.pages[page];
    if (!pg) return;
    const val = clamp(Math.round(cc ?? DEFAULT_CC), 0, 127);
    pg.ccNumber = val;
  }

  setMDTrack(page, track) {
    if (page < 1 || page > 8) return;
    const pg = this.pages[page];
    if (!pg) return;
    const safe = clamp(Math.round(track || 1), 1, 16);
    pg.mdTrack = safe;
  }

  snapshot() {
    // deep-ish copy of state for export
    const pages = this.pages.map((p, idx) => {
      if (idx === 0 || !p) return null;
      const patterns = p.patterns.map((pat, pi) => {
        if (pi === 0 || !pat) return null;
        if (!this.patternHasData(idx, pi)) return null;
        return {
          length_steps: pat.length_steps,
          root: pat.root,
          scale_mode: pat.scale_mode,
          time_scale: pat.time_scale,
          change_mode: pat.change_mode,
          barView: pat.barView || 0,
          ...(hasParameterSteps(pat) && { parameterSteps: laneSteps(pat.parameterSteps) }),
          steps: pat.steps.map((s) => ({
            on: !!s.on,
            ...(s.trig && { trig: normalizeTrig(s.trig) }),
            degree: s.degree || 0,
            octave: s.octave || 0,
            micro: this.clampMicro(s.micro || 0),
            accent: !!s.accent,
            slide: !!s.slide,
            mdSlide: !!s.mdSlide,
            chain: !!s.chain,
            tie: !!s.tie,
            cc: clamp(Math.round(s.cc || 0), 0, 127),
            notes: Array.isArray(s.notes) ? s.notes.slice() : [],
            accented: Array.isArray(s.accented) ? s.accented.slice() : [],
            noteOctaves: this.sanitizeNoteOctaves(s.noteOctaves),
            ...(s.octaveOrigins && { octaveOrigins: this.sanitizeNoteOctaves(s.octaveOrigins) }),
            noteMicros: this.sanitizeNoteMicros(s.noteMicros),
            noteSlides: this.sanitizeNoteSlides(s.noteSlides)
          }))
        };
      });
        return {
          name: p.name,
          note: p.note,
          color: p.color,
          active_pattern: 1,
          sequencerStopped: false,
          muted: !!p.muted, // legacy export
          transpose: p.transpose || 0,
          noteViewOffset: this.getNoteViewOffset(idx),
          sequencerType: p.sequencerType || "mono",
        drumNotes: Array.isArray(p.drumNotes) ? p.drumNotes.slice(0, 8) : undefined,
        ccNumber: clamp(Math.round(p.ccNumber ?? DEFAULT_CC), 0, 127),
        mdTrack: clamp(Math.round(p.mdTrack || 1), 1, 16),
        ...(p.parameterDevice.adapter !== "midi" && { parameterDevice: { ...p.parameterDevice } }),
        ...(p.parameterLanes.some(Boolean) && { parameterLanes: p.parameterLanes.map((lane) =>
          lane && (lane.native ? normalizeNativeLane(lane, p.parameterDevice.adapter) : normalizeAssignment(lane, this.midi[idx].channel))) }),
        patterns
      };
    });
    return {
      setName: this.setName,
      tempo: this.tempo,
      swing: this.swing,
      microFormat: "int96",
      parameterLockVersion: 1,
      launcherParameters: this.launcherParameters.map((track) => ({
        parameterDevice: structuredClone(track.parameterDevice),
        parameterLanes: structuredClone(track.parameterLanes),
        route: { ...track.route },
        steps: laneSteps(track.patterns[1].parameterSteps),
        ...(this.trigRules(track.patterns[1]) && { trigs: this.trigRules(track.patterns[1]) })
      })),
      scale: this.scale,
      sequencerTypes: this.pages.map((p, idx) => (idx === 0 ? null : p?.sequencerType || "mono")),
      pages,
      deviceNames: this.deviceNames,
      deviceNotes: this.deviceNotes,
      deviceColors: this.deviceColors,
      deviceOrder: this.deviceOrder,
      midi: this.midi,
      ccNumbers: this.pages.map((p, idx) => (idx === 0 ? null : clamp(Math.round(p?.ccNumber ?? DEFAULT_CC), 0, 127))),
      mdTracks: this.pages.map((p, idx) => (idx === 0 ? null : clamp(Math.round(p?.mdTrack || 1), 1, 16))),
    };
  }

  loadSnapshot(snap) {
    if (!snap || typeof snap !== "object") return false;
    const legacyMicro = snap.microFormat !== "int96";
    if (typeof snap.setName === "string") {
      this.setSetName(snap.setName);
    }
    if (snap.tempo) this.tempo = clamp(Number(snap.tempo) || 120, 20, 300);
    if (snap.swing) this.swing = clamp(Number(snap.swing) || 50, 50, 80);
    if (snap.scale && typeof snap.scale === "object") {
      this.scale = {
        root: clamp(Number(snap.scale.root) || 0, -24, 24),
        mode: snap.scale.mode || "major"
      };
    }
    if (Array.isArray(snap.deviceNames)) this.deviceNames = snap.deviceNames.slice(0, 9);
    if (Array.isArray(snap.deviceNotes)) this.deviceNotes = snap.deviceNotes.slice(0, 9);
    if (Array.isArray(snap.deviceColors)) this.deviceColors = snap.deviceColors.slice(0, 9);
    if (Array.isArray(snap.deviceOrder)) this.deviceOrder = this.normalizeDeviceOrder(snap.deviceOrder);
    const midiSnap = Array.isArray(snap.midi) ? snap.midi : (Array.isArray(snap.midiSettings) ? snap.midiSettings : null);
    if (midiSnap) {
      const base = this.buildDefaultMidi();
      const next = base.map((entry, idx) => {
        if (idx === 0) return null;
        const raw = midiSnap[idx] || {};
        const outId = typeof raw.outId === "string" ? raw.outId : (entry?.outId || "");
        const channel = clamp(Math.round(raw.channel || entry?.channel || 1), 1, 16);
        return { outId, channel };
      });
      this.midi = next.slice(0, 9);
    }
    if (Array.isArray(snap.ccNumbers)) {
      snap.ccNumbers.forEach((cc, idx) => {
        if (idx >= 1 && idx <= 8 && this.pages[idx]) {
          this.pages[idx].ccNumber = clamp(Math.round(cc ?? this.pages[idx].ccNumber ?? DEFAULT_CC), 0, 127);
        }
      });
    }
    if (Array.isArray(snap.mdTracks)) {
      snap.mdTracks.forEach((t, idx) => {
        if (idx >= 1 && idx <= 8 && this.pages[idx]) {
          this.pages[idx].mdTrack = clamp(Math.round(t || 1), 1, 16);
        }
      });
    }

    for (let p = 1; p <= 8; p++) {
      const route = this.midi[p];
      const device = snap.pages?.[p]?.parameterDevice;
      const live = device?.adapter === "live";
      const native = ["g1", "g2"].includes(device?.adapter) && Number.isInteger(device.slot) && device.slot >= 0 && device.slot < 4;
      const liveTrack = live ? normalizeLiveTrack(device.liveTrack) : null;
      this.pages[p].parameterDevice = live ? { adapter: "live", slot: 0, liveTrack } :
        native ? { adapter: device.adapter, slot: device.slot } : { adapter: "midi", slot: 0 };
      this.pages[p].parameterLanes = Array.from({ length: PARAMETER_LANE_COUNT }, (_, lane) => {
        if (snap.parameterLockVersion !== 1) return null;
        const raw = snap.pages?.[p]?.parameterLanes?.[lane];
        if (live) return liveTrack ? normalizeNativeLane(raw, "live") : null;
        if (native) return normalizeNativeLane(raw, device.adapter);
        const assignment = normalizeAssignment(raw, route.channel);
        if (assignment?.baseline && typeof raw.outId === "string" &&
            (raw.outId !== route.outId || raw.channel !== route.channel)) assignment.stale = true;
        return assignment;
      });
      for (const pat of this.pages[p].patterns) {
        if (pat) pat.parameterSteps = laneSteps();
      }
    }
    if (Array.isArray(snap.pages)) {
      for (let p = 1; p <= 8; p++) {
        const pageSnap = snap.pages[p];
        if (!pageSnap) continue;
        const page = this.pages[p];
        page.name = pageSnap.name || page.name;
        page.note = pageSnap.note || page.note;
        page.color = pageSnap.color || page.color;
        // page.muted = typeof pageSnap.muted === "boolean" ? pageSnap.muted : !!page.muted; // legacy mute restore
        page.sequencerStopped = false;
        page.pendingStop = null;
        page.pendingMute = null; // legacy mute flag
        page.sequencerType = pageSnap.sequencerType || page.sequencerType || "mono";
        this.sequencerTypes[p] = page.sequencerType;
        page.transpose = clamp(pageSnap.transpose || 0, -24, 24);
        page.noteViewOffset = clamp(Math.round(Number(pageSnap.noteViewOffset) || 0), NOTE_VIEW_ROW_SHIFT_MIN, NOTE_VIEW_ROW_SHIFT_MAX);
        page.ccNumber = clamp(Math.round(pageSnap.ccNumber ?? page.ccNumber ?? DEFAULT_CC), 0, 127);
        page.mdTrack = clamp(Math.round(pageSnap.mdTrack || page.mdTrack || 1), 1, 16);
        if (Array.isArray(pageSnap.drumNotes)) page.drumNotes = pageSnap.drumNotes.slice(0, 8).map((n) => clamp(Number(n) || 0, 0, 127));
        page.active_pattern = 1;
        page.pending_pattern = null;
        if (Array.isArray(pageSnap.patterns)) {
          for (let pi = 1; pi <= 8; pi++) {
            const patSnap = pageSnap.patterns[pi];
            if (!patSnap) {
              page.patterns[pi] = this.makeEmptyPattern();
              continue;
            }
            const pat = page.patterns[pi] || this.makeEmptyPattern();
            page.patterns[pi] = pat;
            if (snap.parameterLockVersion === 1) pat.parameterSteps = laneSteps(patSnap.parameterSteps);
            pat.length_steps = clamp(patSnap.length_steps || pat.length_steps, 1, 128);
            pat.root = patSnap.root || 0;
            pat.scale_mode = patSnap.scale_mode || "major";
            const snapScale = patSnap.time_scale || pat.time_scale || 1;
            pat.time_scale = Math.max(1, Math.min(4, Number(snapScale) || 1));
            pat.change_mode = patSnap.change_mode || pat.change_mode;
            pat.barView = clamp(patSnap.barView || 0, 0, Math.max(0, Math.ceil(pat.length_steps / 16) - 1));
            const seqType = page.sequencerType || "mono";
            if (Array.isArray(patSnap.steps)) {
              for (let si = 0; si < pat.steps.length && si < patSnap.steps.length; si++) {
                const ss = patSnap.steps[si];
                if (!ss) continue;
                const slide = !!ss.slide;
                const mdSlide = !!ss.mdSlide || (seqType === "mdtonal" && slide);
                pat.steps[si] = {
                  on: !!ss.on,
                  ...(ss.trig && { trig: normalizeTrig(ss.trig) }),
                  degree: clamp(ss.degree || 0, 0, 6),
                  octave: clamp(ss.octave || 0, -3, 4),
                  micro: this.normalizeMicroValue(ss.micro || 0, { legacy: legacyMicro }),
                  accent: !!ss.accent,
                  slide: seqType === "mdtonal" ? false : slide,
                  mdSlide,
                  chain: !!ss.chain,
                  tie: !!ss.tie,
                  cc: clamp(Math.round(ss.cc || 0), 0, 127),
                  notes: Array.isArray(ss.notes) ? ss.notes.map((n) => clamp(n, 0, 6)) : [],
                  accented: Array.isArray(ss.accented) ? ss.accented.map((n) => clamp(n, 0, 6)) : [],
                  noteOctaves: this.sanitizeNoteOctaves(ss.noteOctaves),
                  ...(ss.octaveOrigins && { octaveOrigins: this.sanitizeNoteOctaves(ss.octaveOrigins) }),
                  noteMicros: this.sanitizeNoteMicros(ss.noteMicros, { legacy: legacyMicro }),
                  noteSlides: this.sanitizeNoteSlides(ss.noteSlides)
                };
              }
            }
          }
        }
      }
    }
    this.launcherParameters = this.buildLauncherParameters();
    if (snap.parameterLockVersion === 1) {
      this.launcherParameters.forEach((track, index) => {
        const saved = snap.launcherParameters?.[index];
        if (!saved) return;
        const page = LAUNCHER_PARAMETER_PAGE + index;
        const device = saved.parameterDevice;
        if (this.setParameterDevice(page, device?.adapter, device?.slot, normalizeLiveTrack(device?.liveTrack))) return;
        if (validLauncherRoute(saved.route)) track.route = { outId: saved.route.outId, channel: saved.route.channel };
        const lane = saved.parameterLanes?.[0];
        if (device.adapter === "midi" && track.route.outId) {
          track.parameterLanes[0] = normalizeAssignment(lane, track.route.channel);
        } else if (device.adapter !== "midi" && (device.adapter !== "live" || track.parameterDevice.liveTrack)) {
          track.parameterLanes[0] = normalizeNativeLane(lane, device.adapter);
        }
        const [steps] = laneSteps(saved.steps, 0, LAUNCHER_PARAMETER_LENGTH);
        track.patterns[1].parameterSteps[0] = steps;
        for (const step of Object.keys(steps)) this.setTrig(page, 1, Number(step), saved.trigs?.[step]);
      });
    }
    this.trigPlayback = [];
    this.launcherTrigTicks = 0;
    return true;
  }

  syncPlayheads(tickIndex) {
    const idx = Math.max(0, Math.floor(tickIndex || 0));
    this.playheads[0] = idx % LAUNCHER_PARAMETER_LENGTH;
    for (let p = 1; p <= 8; p++) {
      const pat = this.pages[p]?.patterns[this.pages[p]?.active_pattern];
      if (!pat) continue;
      const len = Math.max(1, pat.length_steps);
      this.playheads[p] = idx % len;
    }
  }

  getRowInfo(y, opts = {}) {
    const rowPage = Number.isFinite(opts.page) ? clamp(Math.round(opts.page), 1, 8) : this.currentPage;
    const uiMode = !!opts.uiMode;
    const seqType = opts.seqType || this.pages[rowPage]?.sequencerType || "mono";
    const rowShift = this.getNoteViewOffset(rowPage);
    const degreeFromIndex = (idx) => ((idx % 7) + 7) % 7;
    const octaveFromIndex = (idx) => Math.floor(idx / 7);
    if (!Number.isFinite(y)) {
      return { stepRow: false, controlRow: false, degree: null, octaveOffset: 0, topRow: false, uiMode };
    }
    if (!uiMode) {
      if (y === 7) return { stepRow: false, controlRow: true, degree: null, octaveOffset: 0, topRow: false, uiMode };
      if (y >= 0 && y < 7) {
        if (seqType === "cc") {
          return { stepRow: true, controlRow: false, degree: clamp(6 - y, 0, 6), octaveOffset: 0, topRow: false, uiMode };
        }
        const noteIndex = (6 - y) + rowShift;
        return {
          stepRow: true,
          controlRow: false,
          degree: degreeFromIndex(noteIndex),
          octaveOffset: octaveFromIndex(noteIndex),
          topRow: false,
          uiMode
        };
      }
      return { stepRow: false, controlRow: false, degree: null, octaveOffset: 0, topRow: false, uiMode };
    }
    if (y < 0 || y > 7) {
      return { stepRow: false, controlRow: false, degree: null, octaveOffset: 0, topRow: false, uiMode };
    }
    if (seqType === "cc") {
      // Row 7 is disabled (bottom row) when grid is not connected; workspace stays at rows 0-6
      if (y === 7) return { stepRow: false, controlRow: false, degree: null, octaveOffset: 0, topRow: false, uiMode };
      const ccRow = clamp(y, 0, 6);
      return { stepRow: true, controlRow: false, degree: clamp(6 - ccRow, 0, 6), octaveOffset: 0, topRow: false, uiMode };
    }
    const rowIndex = y === 0 ? 7 : (7 - y);
    const noteIndex = rowIndex + rowShift;
    return {
      stepRow: true,
      controlRow: false,
      degree: degreeFromIndex(noteIndex),
      octaveOffset: octaveFromIndex(noteIndex),
      topRow: y === 0,
      uiMode
    };
  }

  noteMatchesRow(step, degree, seqType, rowInfo) {
    if (!step || degree == null) return false;
    if (seqType === "poly" || seqType === "drum") {
      if (!Array.isArray(step.notes) || !step.notes.includes(degree)) return false;
      const oct = this.getNoteOctave(step, degree) || 0;
      return oct === (rowInfo?.octaveOffset || 0);
    }
    if (!step.on || step.degree !== degree) return false;
    const oct = step.octave || 0;
    return oct === (rowInfo?.octaveOffset || 0);
  }

  applySlideChainGesture(x, y, opts = {}) {
    const held = this.heldStep;
    if (!held || held.y !== y) return null;
    const range = this.createChainFromRange(held.x, x, y, { ...opts, allowMicrotiming: true });
    if (!range) return null;
    const { startX, endX, degree, octave } = range;
    const events = [];
    for (let cx = startX; cx < endX; cx++) {
      events.push({ type: "slide", x: cx, y, slide: true });
    }
    events.push({ type: "note_chain_created", startX, endX, degree, octave });
    return events;
  }

  noteChainSpans(opts = {}) {
    const page = this.pages[this.currentPage];
    const pat = this.getPattern();
    const seqType = page?.sequencerType || "mono";
    if (!pat || this.patternControlMode || this.microtiming.active || this.isIsomorphicMode(this.currentPage)) return [];
    if (seqType !== "mono" && seqType !== "poly") return [];
    const barStart = (pat.barView || 0) * 16;
    const length = Math.min(pat.length_steps || 16, pat.steps.length);
    const linkEnd = Math.min(barStart + 16, length - 1);
    const spans = [];
    const lastByRow = [];
    // Include the incoming link so a chain that crosses a bar boundary stays outlined.
    for (let abs = Math.max(0, barStart - 1); abs < linkEnd; abs++) {
      const step = pat.steps[abs];
      const next = pat.steps[abs + 1];
      if (!step?.on || !next?.on) continue;
      const degrees = seqType === "poly" ? (step.notes || []) : (step.chain ? [step.degree] : []);
      for (const degree of degrees) {
        if (seqType === "poly" && !this.hasPolyNoteSlide(step, degree)) continue;
        const octave = seqType === "poly" ? this.getNoteOctave(step, degree) : step.octave || 0;
        if (!this.noteMatchesRow(next, degree, seqType, { octaveOffset: octave })) continue;
        const y = this.rowForNote(degree, octave, opts);
        if (y == null) continue;
        const x = abs - barStart;
        const endX = Math.min(x + 1, 15);
        const prev = lastByRow[y];
        if (prev?.endX === x) {
          prev.endX = endX;
        } else {
          const span = { startX: Math.max(0, x), endX, y };
          lastByRow[y] = span;
          spans.push(span);
        }
        if (x < 0) lastByRow[y].continuesLeft = true;
        if (x === 15) lastByRow[y].continuesRight = true;
      }
    }
    return spans;
  }

  handleMicroGridPress(x, y, opts = {}) {
    const held = this.heldStep;
    if (!held) return null;
    const pat = opts.pat || this.getPattern();
    if (!pat) return null;
    const page = opts.page || this.pages[this.currentPage];
    const abs = Number.isFinite(held.abs) ? held.abs : (held.x + (pat.barView || 0) * 16);
    const step = pat.steps[abs];
    if (!step?.on) return null;
    const heldKey = `${held.x},${held.y}`;
    const heldInfo = opts.heldInfo || (heldKey ? this.keyHolds.get(heldKey) : null);
    const seqTypeHeld = page?.sequencerType || "mono";
    const heldDeg = this.holdTargetDegree != null
      ? clamp(this.holdTargetDegree, 0, 6)
      : this.getRowInfo(held.y, opts).degree;
    const currentMicro = this.getNoteMicroOffset(step, heldDeg, seqTypeHeld);
    const targetValue = this.microtimingValueForColumn(x);
    let delta = targetValue - currentMicro;
    if (targetValue !== 0 && targetValue === currentMicro) {
      delta = -currentMicro;
    }
    const res = this.setStepMicroOffset(held.x, held.y, delta, {
      uiMode: opts.uiMode, abs: held.abs, sourceOctave: this.getHeldNoteEdit()?.options.sourceOctave
    });
    const microValue = res ? res.microOffset : this.getNoteMicroOffset(step, heldDeg, seqTypeHeld);
    this.updateMicrotimingValue(microValue, { forceRefresh: true });
    this.heldStepModified = true;
    if (heldInfo) {
      heldInfo.action = "micro";
      heldInfo.actionDone = false;
      heldInfo.microEdit = true;
      this.keyHolds.set(heldKey, heldInfo);
    }
    if (!res) return null;
    const rawY = opts.uiMode ? (held.y === 0 ? 6 : held.y - 1) : held.y;
    const heldOct = (seqTypeHeld === "poly" || seqTypeHeld === "drum")
      ? this.getNoteOctave(step, heldDeg)
      : (step?.octave || 0);
    return {
      type: "micro",
      x: held.x,
      y: held.y,
      rawY,
      octave: heldOct,
      microOffset: microValue,
      delta: res.delta
    };
  }

  handleMicroGridRelease(x, y, opts = {}) {
    if (!this.microtiming.active) return null;
    // keep current selection lit so the user can re-enter micro mode and see it
    this.updateMicrotimingValue(this.microtiming.value, { forceRefresh: true });
    return null;
  }

  createChainFromSelection(steps = [], opts = {}) {
    const pat = this.getPattern();
    const page = this.pages[this.currentPage];
    const seqType = page?.sequencerType || "mono";
    const uiMode = !!opts.uiMode;
    if (!pat) return { ok: false, reason: "no_pattern" };
    if (!(seqType === "mono" || seqType === "poly")) return { ok: false, reason: "seq_type" };
    if (!Array.isArray(steps) || steps.length < 2) return { ok: false, reason: "steps" };
    const bar = pat.barView || 0;
    const len = Math.max(1, pat.length_steps || 16);
    const seen = new Set();
    let degree = null;
    let octave = null;
    let startX = Infinity;
    let endX = -Infinity;
    for (const item of steps) {
      const x = Number(item?.x);
      const y = Number(item?.y);
      if (!Number.isInteger(x) || !Number.isInteger(y)) return { ok: false, reason: "steps" };
      if (x < 0 || x >= 16) return { ok: false, reason: "range" };
      const key = `${x}:${y}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const rowInfo = this.getRowInfo(y, { uiMode });
      if (!rowInfo?.stepRow) return { ok: false, reason: "row" };
      if (degree == null) degree = rowInfo.degree;
      if (degree !== rowInfo.degree) return { ok: false, reason: "degree" };
      const abs = x + bar * 16;
      if (abs < 0 || abs >= len) return { ok: false, reason: "range" };
      const step = pat.steps[abs];
      if (!step?.on) return { ok: false, reason: "off" };
      if (!this.noteMatchesRow(step, rowInfo.degree, seqType, rowInfo)) return { ok: false, reason: "note" };
      const stepOct = seqType === "poly" ? this.getNoteOctave(step, rowInfo.degree) : (step.octave || 0);
      if (octave == null) octave = stepOct;
      if (octave !== stepOct) return { ok: false, reason: "octave" };
      startX = Math.min(startX, x);
      endX = Math.max(endX, x);
    }
    if (!Number.isFinite(startX) || !Number.isFinite(endX)) return { ok: false, reason: "steps" };
    const expected = endX - startX + 1;
    if (expected < 2 || seen.size !== expected) return { ok: false, reason: "gap" };
    this.linkNoteRange(pat, seqType, startX, endX, degree, { trimPolyTail: true });
    this.startNoteChainSweep(pat, startX, endX, degree, octave);
    return { ok: true, startX, endX, degree, octave };
  }

  createChainFromRange(startX, endX, y, opts = {}) {
    const pat = this.getPattern();
    const seqType = this.pages[this.currentPage]?.sequencerType || "mono";
    if (!pat || this.patternControlMode || this.isIsomorphicMode()) return null;
    if (this.microtiming.active && !opts.allowMicrotiming) return null;
    if (seqType !== "mono" && seqType !== "poly") return null;
    if (![startX, endX, y].every(Number.isInteger) || startX < 0 || startX >= endX || endX >= 16) return null;
    const row = this.getRowInfo(y, opts);
    if (!row.stepRow) return null;
    const barStart = (pat.barView || 0) * 16;
    if (barStart + endX >= Math.min(pat.length_steps, pat.steps.length)) return null;
    const { degree, octaveOffset: octave } = row;
    const prev = pat.steps[barStart + startX - 1];
    if (seqType === "mono" && prev?.chain && !this.noteMatchesRow(prev, degree, seqType, row)) {
      prev.chain = false;
    }
    for (let x = startX; x <= endX; x++) {
      const abs = barStart + x;
      const step = pat.steps[abs];
      if (seqType === "poly" && step.on && step.slide && step.degree !== degree
          && this.hasPolyNoteSlide(step, step.degree)) {
        step.noteSlides ??= {};
        step.noteSlides[step.degree] = true;
      }
      if (step.on && this.noteMatchesRow(step, degree, seqType, row)) continue;
      if (seqType === "poly") {
        if (step.notes?.includes(degree)) {
          const previous = pat.steps[abs - 1];
          if (this.hasPolyNoteSlide(previous, degree) && this.getNoteOctave(previous, degree) !== octave) {
            previous.noteSlides ??= {};
            previous.noteSlides[degree] = false;
          }
          delete step.octaveOrigins?.[degree];
          if (step.noteMicros) step.noteMicros[degree] = 0;
        } else {
          this.toggleStep(x, y, degree);
        }
        step.noteOctaves ??= {};
        step.noteOctaves[degree] = octave;
      } else {
        if (step.on) this.clearStep(pat, abs, this.currentPage, { skipAutoClear: true, skipChainClear: true });
        Object.assign(step, { on: true, degree, octave, notes: [degree] });
      }
    }
    this.linkNoteRange(pat, seqType, startX, endX, degree);
    this.startNoteChainSweep(pat, startX, endX, degree, octave);
    return { ok: true, startX, endX, degree, octave };
  }

  canShortenNoteChain(startX, fromX, endX, y, opts = {}) {
    if (!Number.isInteger(endX) || endX < startX || endX >= fromX) return false;
    return this.noteChainSpans(opts).some((candidate) =>
      candidate.y === y && candidate.startX === startX && candidate.endX === fromX && !candidate.continuesRight
    );
  }

  shortenNoteChain(startX, fromX, endX, y, opts = {}) {
    if (!this.canShortenNoteChain(startX, fromX, endX, y, opts)) return false;
    const pat = this.getPattern();
    const barStart = (pat.barView || 0) * 16;
    const endAbs = barStart + endX;
    const endStep = pat.steps[endAbs];
    if (this.pages[this.currentPage].sequencerType === "poly") {
      const { degree } = this.getRowInfo(y, opts);
      endStep.noteSlides ??= {};
      endStep.noteSlides[degree] = false;
      for (let abs = endAbs + 1; abs <= barStart + fromX; abs++) {
        const step = pat.steps[abs];
        if (step.degree === degree) step.slide = false;
        this.removePolyNoteFromStep(pat, abs, degree);
      }
    } else {
      endStep.chain = false;
      for (let abs = endAbs + 1; abs <= barStart + fromX; abs++) {
        this.clearStep(pat, abs, this.currentPage, { skipChainClear: true, skipAutoClear: true });
      }
    }
    return true;
  }

  linkNoteRange(pat, seqType, startX, endX, degree, { trimPolyTail = false } = {}) {
    const bar = pat.barView || 0;
    for (let cx = startX; cx < endX; cx++) {
      const abs = cx + bar * 16;
      const step = pat.steps[abs];
      if (!step) continue;
      if (seqType === "poly") {
        if (!step.noteSlides || typeof step.noteSlides !== "object") step.noteSlides = {};
        step.noteSlides[degree] = true;
        step.slide = false;
        if (Array.isArray(step.accented)) {
          step.accented = step.accented.filter((n) => n !== degree);
        }
      } else {
        step.chain = true;
        step.slide = false;
        step.tie = false;
        step.accent = false;
      }
    }
    const endAbs = endX + bar * 16;
    const endStep = pat.steps[endAbs];
    if (seqType === "poly") {
      if (endStep?.noteSlides && Object.prototype.hasOwnProperty.call(endStep.noteSlides, degree)) {
        delete endStep.noteSlides[degree];
      }
      if (endStep) {
        endStep.slide = false;
        if (Array.isArray(endStep.accented)) {
          endStep.accented = endStep.accented.filter((n) => n !== degree);
        }
      }
      if (trimPolyTail) {
        const len = Math.max(1, pat.length_steps || 16);
        for (let idx = endAbs + 1; idx < len; idx++) {
          const tailStep = pat.steps[idx];
          if (!tailStep?.on || !Array.isArray(tailStep.notes) || !tailStep.notes.includes(degree)) break;
          if (!tailStep.noteSlides || !Object.prototype.hasOwnProperty.call(tailStep.noteSlides, degree)) break;
          delete tailStep.noteSlides[degree];
        }
      }
    } else if (endStep) {
      if (endStep.chain) endStep.chain = false;
      endStep.slide = false;
      endStep.tie = false;
      endStep.accent = false;
    }
  }

  startNoteChainSweep(pat, startX, endX, degree, octave) {
    const now = Date.now();
    const startsAt = now + 32;
    const bar = pat.barView || 0;
    const sweepMs = Math.min(410, 100 + 22 * (endX - startX + 1));
    const sweeps = (this.noteChainSweeps.get(pat) || []).filter((sweep) =>
      sweep.endsAt > now && !(sweep.bar === bar && sweep.degree === degree && sweep.octave === octave
        && sweep.startX <= endX && startX <= sweep.endX)
    );
    sweeps.push({ bar, startX, endX, degree, octave, startsAt, sweepMs, endsAt: startsAt + sweepMs + 70 + 360 });
    this.noteChainSweeps.set(pat, sweeps);
  }

  renderNoteChainSweeps(frame, pat, time, opts = {}) {
    if (!pat || this.patternHeld || this.patternControlHeld) return;
    const sweeps = (this.noteChainSweeps.get(pat) || []).filter((sweep) => sweep.endsAt > time);
    if (!sweeps.length) return;
    const spans = this.noteChainSpans(opts);
    for (const sweep of sweeps) {
      if (sweep.bar !== (pat.barView || 0)) continue;
      const { startX, endX, degree, octave, sweepMs, endsAt } = sweep;
      const y = this.rowForNote(degree, octave, opts);
      if (!spans.some((span) => span.y === y && span.startX <= startX && span.endX >= endX)) continue;
      const travel = clamp((time - sweep.startsAt) / sweepMs, 0, 1);
      const fade = Math.min(1, (endsAt - time) / 360) ** 2;
      const edge = travel * (endX - startX + 1);
      for (let x = startX; x <= endX; x++) {
        const i = y * 16 + x;
        const revealed = clamp(edge - (x - startX), 0, 1);
        frame[i] = Math.round(15 * revealed * fade + frame[i] * (1 - fade));
      }
    }
  }

  renderMonomeFrame(time, { uiMode = false, ...opts } = {}) {
    const frame = uiMode ? this.renderUIFrame(time, opts) : this.renderLED(time, opts);
    if (this.patternControlMode || this.isIsomorphicMode()) return frame;
    const pat = this.getPattern();
    const held = this.heldStep;
    if (held && this.keyHolds.size === 1 && held.bar === (pat?.barView || 0)) {
      const hold = this.keyHolds.get(`${held.x},${held.y}`);
      if (hold?.pendingChainLED && hold.pattern === pat && !hold.action && !hold.niEdited) {
        const { degree, octaveOffset } = this.getRowInfo(held.y, { uiMode: hold.uiMode });
        const row = this.rowForNote(degree, octaveOffset, { uiMode });
        if (row != null) frame[row * 16 + held.x] = 0;
      }
    }
    if (!this.microtiming.active) this.renderNoteChainSweeps(frame, pat, time, { uiMode });
    return frame;
  }

  handleGridKey(x, y, s, opts = {}) {
    if (opts.forcePatternControl) return this.handlePatternControlKey(x, y, s);
    const uiMode = !!opts.uiMode;
    const patternLauncher = !!opts.patternLauncher;
    const launcherKey = y === 7 && x === PATTERN_CONTROL_BUTTON;
    if (this.patternControlMode && !launcherKey) return this.handlePatternControlKey(x, y, s);
    const page = this.pages[this.currentPage];
    const pat = this.getPattern();
    const heldKey = this.heldStep ? `${this.heldStep.x},${this.heldStep.y}` : null;
    const heldInfo = heldKey ? this.keyHolds.get(heldKey) : null;
    if (!patternLauncher && heldInfo?.octaveAnchor && heldKey === `${x},${y}`) {
      if (s === 0) {
        clearTimeout(this.holdTimers.get(heldKey));
        this.holdTimers.delete(heldKey);
        this.keyHolds.delete(heldKey);
        this.heldStep = null;
        this.holdTargetDegree = null;
        this.heldStepModified = false;
        if (heldInfo.editMode) {
          this.forceLedRefresh = true;
          this.enqueueOctaveOverlay({ page: this.currentPage, clear: true });
        }
      }
      return null;
    }
    if (!patternLauncher && !uiMode && y === 7) {
      if (s === 0 && this.consumedControlKeys.delete(x)) return null;
      if (s === 0 && x === PATTERN_MODIFIER_BUTTON && this.patternHeld) {
        this.patternHeld = false;
        return null;
      }
      if (heldInfo?.octaveAnchor && heldInfo.editMode) {
        if (s === 1) this.consumedControlKeys.add(x);
        return null;
      }
      if (s === 1 && this.patternHeld && (x === NOTE_VIEW_UP_BUTTON || x === NOTE_VIEW_DOWN_BUTTON)) {
        this.consumedControlKeys.add(x);
        const delta = x === NOTE_VIEW_UP_BUTTON ? 1 : -1;
        const offset = this.shiftNoteView(this.currentPage, delta);
        return offset == null ? null : { type: "note_view_offset", page: this.currentPage, offset };
      }
    }
    const microModeActive = !!(this.microtiming.active && heldKey && heldKey === this.microtiming.heldKey);
    if (!patternLauncher && microModeActive && y === this.microtiming.row) {
      if (s === 1) {
        return this.handleMicroGridPress(x, y, { page, pat, heldInfo, uiMode });
      }
      if (s === 0) {
        return this.handleMicroGridRelease(x, y, { page, pat, heldInfo, uiMode });
      }
    }
    if (!uiMode && this.isIsomorphicMode(this.currentPage)) {
      if (y >= 0 && y < 7) {
        const page = this.pages[this.currentPage];
        const info = this.getIsomorphicNoteInfo(x, y, page);
        if (info && Number.isFinite(info.midi)) {
          return { type: "isomorphic_note", page: this.currentPage, note: info.midi, on: s === 1 };
        }
        return null;
      }
    }
    const allowPatternControlKey = patternLauncher || !uiMode || this.patternControlMode;
    if (allowPatternControlKey && launcherKey) {
      if (this.patternControlLatch) {
        if (s === 1) {
          const opening = !this.patternControlMode;
          this.resetGridInput();
          this.patternControlMode = opening;
          this.forceLedRefresh = true;
          if (!this.patternControlMode) {
            // this.pendingMuteTick = Array(9).fill(null); // legacy mute scheduling
            this.pendingStopTick = Array(9).fill(null);
            this.pendingPatternTick = Array(9).fill(null);
          }
          return { type: "pattern_control", enabled: this.patternControlMode };
        }
        return null;
      }
      if (s === 1) {
        if (this.patternControlMode) return null;
        this.resetGridInput();
        this.patternControlMode = true;
        this.patternControlHeld = true;
        this.forceLedRefresh = true;
        return { type: "pattern_control", enabled: this.patternControlMode };
      }
      if (s === 0) {
        this.patternControlMode = false;
        this.patternControlHeld = false;
        // this.pendingMuteTick = Array(9).fill(null); // legacy mute scheduling
        this.pendingStopTick = Array(9).fill(null);
        this.pendingPatternTick = Array(9).fill(null);
        this.forceLedRefresh = true;
        return { type: "pattern_control", enabled: this.patternControlMode };
      }
      return null;
    }

    if (heldInfo?.octaveAnchor && heldInfo.pattern !== pat) return null;

    const indicatorCol = this.heldStep ? octaveIndicatorColumn(this.heldStep.x) : null;
    const indicatorShift = OCTAVE_ROW_TO_SHIFT[y];
    const octaveKeyPressed = s === 1 && heldInfo?.editMode && pat && x === indicatorCol
      && indicatorShift != null && this.isOctaveShiftingEnabled();
    if (s === 1 && !patternLauncher && heldInfo?.editMode && heldInfo.pattern === pat && heldInfo.uiMode === uiMode
        && !heldInfo.octaveAnchor && this.keyHolds.size === 1 && this.heldStep.bar === (pat?.barView || 0)) {
      if (heldInfo.action === "chain") return null;
      if (!octaveKeyPressed && !heldInfo.actionDone && this.heldStep.y === y && x > this.heldStep.x) {
        const events = this.applySlideChainGesture(x, y, { uiMode });
        if (events) {
          clearTimeout(this.holdTimers.get(heldKey));
          this.holdTimers.delete(heldKey);
          heldInfo.action = "chain";
          heldInfo.actionDone = true;
          this.heldStepModified = true;
          this.exitMicrotimingMode();
          this.enqueueOctaveOverlay({ page: this.currentPage, clear: true });
          return events;
        }
      }
    }

    if (octaveKeyPressed) {
      const heldRowInfo = this.getRowInfo(this.heldStep.y, { uiMode });
      const targetDegree = heldRowInfo?.degree ?? 0;
      const seqType = page?.sequencerType || "mono";
      const heldAbs = Number.isFinite(this.heldStep?.abs)
        ? this.heldStep.abs
        : (this.heldStep.x + (pat.barView || 0) * 16);
      const heldStepObj = pat.steps[heldAbs];
      if (heldStepObj?.on) {
        const currentOct = seqType === "poly"
          ? this.getNoteOctave(heldStepObj, targetDegree)
          : (heldStepObj.octave || 0);
        let delta = indicatorShift - currentOct;
        if (delta === 0 && currentOct) {
          delta = -currentOct;
        }
        if (delta !== 0) {
          const res = this.setStepOctave(this.heldStep.x, this.heldStep.y, delta, {
            uiMode, abs: this.heldStep.abs, barView: this.heldStep.bar, sourceOctave: heldInfo.shiftedOctave
          });
          if (res) {
            if (heldInfo) {
              heldInfo.octaveChanged = true;
              heldInfo.shiftedOctave = res.octave;
              heldInfo.action = "octave";
              heldInfo.actionDone = false;
              this.keyHolds.set(heldKey, heldInfo);
            }
            this.heldStepModified = true;
            this.enqueueOctaveOverlay({
              page: this.currentPage,
              x: this.heldStep.x,
              y: this.heldStep.y,
              octave: res.octave,
              delta: res.delta
            });
            return { type: "octave", x: this.heldStep.x, y: this.heldStep.y, octave: res.octave, delta: res.delta };
          }
        }
      }
      return null;
    }

    if (heldInfo?.octaveAnchor && (y < 7 || uiMode)) {
      if (s === 1 && uiMode && heldInfo.editMode && x === this.heldStep.x && Math.abs(y - this.heldStep.y) === 1) {
        return this.handleNeighborGesture(x, y, { uiMode });
      }
      return null;
    }

    // bottom row y=7 for controls
    if (!uiMode && y === 7) {
      if (x >= 9 && x <= 12) {
        if (s !== 1) return null;
        if (this.patternHeld) {
          const lengths = [16, 32, 48, 64];
          const target = x - 9;
          const nextLen = lengths[target];
          if (!nextLen) return null;
          return { type: "pattern_length", page: this.currentPage, pattern: this.pages[this.currentPage]?.active_pattern || 1, length: nextLen };
        }
        const page = this.pages[this.currentPage];
        const patIdx = page?.active_pattern || 1;
        const pat = page?.patterns?.[patIdx];
        if (!pat) return null;
        const bars = Math.max(1, Math.ceil((pat.length_steps || 16) / 16));
        const maxBars = Math.min(4, bars);
        const target = x - 9;
        if (target >= maxBars) return null;
        this.setBarView(this.currentPage, patIdx, target);
        return { type: "bar_view", page: this.currentPage, pattern: patIdx, bar: target };
      }
      if (x === PATTERN_MODIFIER_BUTTON) {
        // pattern switch modifier (immediate)
        this.patternHeld = s === 1;
        return null;
      }
      if (x >= 0 && x <= 7 && !this.patternHeld) {
        const idx = x + 1;
        if (s === 1) {
          if (idx !== this.currentPage) {
            this.setPage(idx);
            return null;
          }
          if (this.deviceTabHoldTimers[idx]) {
            clearTimeout(this.deviceTabHoldTimers[idx]);
            this.deviceTabHoldTimers[idx] = null;
          }
          this.deviceTabHoldFired[idx] = false;
          this.deviceTabHoldTimers[idx] = setTimeout(() => {
            this.deviceTabHoldTimers[idx] = null;
            this.deviceTabHoldFired[idx] = true;
            const res = this.setIsomorphicMode(idx, !this.isIsomorphicMode(idx));
            if (res !== false) {
              this.forceLedRefresh = true;
            }
          }, 300);
          return null;
        }
        if (s === 0) {
          if (this.deviceTabHoldTimers[idx]) {
            clearTimeout(this.deviceTabHoldTimers[idx]);
            this.deviceTabHoldTimers[idx] = null;
          }
          const wasHold = this.deviceTabHoldFired[idx];
          this.deviceTabHoldFired[idx] = false;
          if (wasHold || idx === this.currentPage) return null;
          return null;
        }
      }
      if (s !== 1) return;
      const idx = x + 1;
      if (idx >= 1 && idx <= 8) {
        if (this.patternHeld) {
          this.setPattern(idx, this.currentPage);
          return { type: "pattern_status", page: this.currentPage };
        } else {
          const pageIdx = this.getDeviceByColumn(x);
          this.setPage(pageIdx);
        }
      }
      return;
    }
    const rowInfo = this.getRowInfo(y, { uiMode });
    if (rowInfo.stepRow) {
      const len = Math.max(1, pat?.length_steps || 16);
      const abs = pat ? x + pat.barView * 16 : -1;
      if (abs < 0 || abs >= len) return null;
      const step = pat && abs >= 0 ? pat.steps[abs] : null;
      const seqType = page?.sequencerType || "mono";
      if (seqType === "cc") {
        return this.handleCCKey(x, y, s, pat);
      }
      const targetDegree = rowInfo.degree;
      const targetOctave = rowInfo.octaveOffset || 0;
      const key = `${x},${y}`;
      if (s === 1) {
        const now = Date.now();
        if (!heldInfo?.editMode && this.getOctaveOrigin(step, targetDegree, seqType) === targetOctave) {
          if (this.keyHolds.size) return null;
          const heldStep = { x, y, bar: pat.barView || 0, abs };
          const hold = { editMode: false, octaveAnchor: true, pattern: pat, uiMode };
          this.heldStep = heldStep;
          this.holdTargetDegree = targetDegree;
          this.heldStepModified = true;
          this.keyHolds.set(key, hold);
          this.holdTimers.set(key, setTimeout(() => {
            this.holdTimers.delete(key);
            if (this.heldStep !== heldStep || this.patternControlMode || this.getPattern() !== pat || pat.barView !== heldStep.bar) return;
            if (this.getOctaveOrigin(pat.steps[abs], targetDegree, seqType) !== targetOctave) return;
            hold.editMode = true;
            this.enqueueOctaveOverlay({ page: this.currentPage, x, y, uiMode, fromHold: true, octaveAnchor: true });
            this.forceLedRefresh = true;
            this.requestRender?.();
          }, NOTE_EDIT_HOLD_MS));
          return null;
        }
        const heldAbs = this.heldStep && pat
          ? (Number.isFinite(this.heldStep?.abs) ? this.heldStep.abs : (this.heldStep.x + (pat.barView || 0) * 16))
          : -1;
        const heldStepObj = heldAbs >= 0 ? pat?.steps[heldAbs] : null;
        const multiHoldAny = this.keyHolds.size > 1;
        if (multiHoldAny) {
          this.holdTimers.forEach((t) => clearTimeout(t));
          this.holdTimers.clear();
        }
        const multiHoldActive = this.keyHolds.size > 0 && !this.keyHolds.has(key);
        if (multiHoldActive) this.lastMultiSelectTime = now;
        if (multiHoldAny && heldInfo?.editMode) {
          heldInfo.editMode = false;
          heldInfo.action = null;
          heldInfo.actionDone = false;
          this.keyHolds.set(heldKey, heldInfo);
          this.enqueueOctaveOverlay({ page: this.currentPage, clear: true });
        }
        if (multiHoldActive && !heldInfo?.editMode) {
          this.holdTimers.forEach((t) => clearTimeout(t));
          this.holdTimers.clear();
          this.enqueueOctaveOverlay({ page: this.currentPage, clear: true });
        }
        const wasOn = heldInfo?.wasOn || !!heldStepObj?.on;
        const heldDuration = heldInfo?.start ? (Date.now() - heldInfo.start) : 0;
        const currentAction = heldInfo?.action || null;
        const sameCell = this.heldStep && this.heldStep.x === x && this.heldStep.y === y;
        const upDownNeighbor = this.heldStep && this.heldStep.x === x && Math.abs(this.heldStep.y - y) === 1;
        const leftNeighbor = this.heldStep && this.heldStep.x - 1 === x && this.heldStep.y === y;
        const rightNeighbor = this.heldStep && this.heldStep.x + 1 === x && this.heldStep.y === y;
        // slide must come from a diagonal press in the next column
        const rightDiagonal = this.heldStep && this.heldStep.x + 1 === x && Math.abs(this.heldStep.y - y) === 1;
        const editGesture = sameCell || upDownNeighbor || leftNeighbor || rightNeighbor || rightDiagonal;
        if (heldInfo?.editMode && this.heldStep && !editGesture) {
          return null;
        }
        const multiRecent = now - (this.lastMultiSelectTime || 0) < 150;
        let inEdit = this.heldStep && !multiHoldAny && (heldInfo?.editMode || (heldDuration >= NOTE_EDIT_HOLD_MS && !multiRecent));
        if (this.heldStep && heldInfo && !heldInfo.editMode && heldDuration >= NOTE_EDIT_HOLD_MS && !multiHoldAny && !multiRecent) {
          heldInfo.editMode = true;
          this.keyHolds.set(heldKey, heldInfo);
          inEdit = true;
          // entering edit mode: surface current octave for UI/overlay consistency
          if (pat && step?.on) {
            const seqTypeCur = page?.sequencerType || "mono";
            const curOct = seqTypeCur === "poly"
              ? this.getNoteOctave(step, targetDegree)
              : (step.octave || 0);
            const curMicro = this.getNoteMicroOffset(step, targetDegree, seqTypeCur);
            if (!this.microtiming.active) {
              const row = this.microtimingRowForNoteRow(this.heldStep.y);
              this.startMicrotimingMode(key, row, curMicro);
              this.heldStepModified = true;
            }
            this.enqueueOctaveOverlay({ page: this.currentPage, x: this.heldStep.x, y: this.heldStep.y, uiMode, fromHold: true });
            const rawY = uiMode ? (this.heldStep.y === 0 ? 6 : this.heldStep.y - 1) : this.heldStep.y;
            this.enqueueMicroOverlay({
              page: this.currentPage,
              x: this.heldStep.x,
              y: this.heldStep.y,
              rawY,
              microOffset: curMicro,
              delta: 0,
              octave: curOct,
              showZero: true
            });
          }
        }
        // once an edit action is taken, block further presses until the held note is released
        if (inEdit && heldInfo?.actionDone) {
          return null;
        }
        if (inEdit && !(sameCell || upDownNeighbor || leftNeighbor || rightNeighbor || rightDiagonal)) {
          return null;
        }
        const seqTypeSlide = page?.sequencerType || "mono";
        const slideAllowed = seqTypeSlide === "mono" &&
          inEdit && rightDiagonal && heldStepObj?.on;
        const mdSlideAllowed = seqTypeSlide === "mdtonal" &&
          inEdit && rightDiagonal && heldStepObj?.on;
        if (slideAllowed) {
          heldStepObj.slide = !heldStepObj.slide;
          if (heldInfo) {
            heldInfo.slideTriggered = true;
            heldInfo.action = "slide";
            heldInfo.actionDone = false;
            this.keyHolds.set(heldKey, heldInfo);
          }
          this.heldStepModified = true;
          return { type: "slide", x: this.heldStep.x, y: this.heldStep.y, slide: heldStepObj.slide };
        }
        if (mdSlideAllowed) {
          heldStepObj.mdSlide = !heldStepObj.mdSlide;
          if (heldInfo) {
            heldInfo.slideTriggered = true;
            heldInfo.action = "mdslide";
            heldInfo.actionDone = false;
            this.keyHolds.set(heldKey, heldInfo);
          }
          this.heldStepModified = true;
          return { type: "slide", x: this.heldStep.x, y: this.heldStep.y, slide: heldStepObj.mdSlide };
        }
        const allowNeighborGesture = this.isOctaveShiftingEnabled()
          && uiMode && inEdit && wasOn && upDownNeighbor && (page?.sequencerType || "mono") !== "drum";
        if (allowNeighborGesture) {
          if (heldInfo) {
            heldInfo.action = "octave";
            heldInfo.actionDone = false;
            this.keyHolds.set(heldKey, heldInfo);
          }
          const res = this.handleNeighborGesture(x, y, { uiMode });
          this.heldStepModified = true;
          if (res?.type === "octave") {
            this.enqueueOctaveOverlay({ page: this.currentPage, ...res });
          }
          return res;
        }
        if (inEdit) {
          return null;
        }
        if (!inEdit) {
          const now = Date.now();
          const seqTypeCur = page?.sequencerType || "mono";
          const noteWasOn = this.noteMatchesRow(step, targetDegree, seqTypeCur, rowInfo);
          const holdAbs = x + (pat?.barView || 0) * 16;
          this.keyHolds.set(key, {
            start: now,
            wasOn: noteWasOn,
            pendingChainLED: opts.monome && !noteWasOn && !multiHoldActive
              && (seqTypeCur === "mono" || seqTypeCur === "poly") && x < 15 && abs + 1 < len,
            editMode: false,
            action: null,
            actionDone: false,
            microEdit: false,
            uiMode,
            pattern: pat,
            abs: holdAbs
          });
          this.holdStart = now;
          if (!multiHoldActive) {
            // schedule entry into edit mode after hold threshold
            const timer = setTimeout(() => {
              const info = this.keyHolds.get(key);
              if (!info || info.editMode || this.keyHolds.size > 1) return;
              info.editMode = true;
              this.keyHolds.set(key, info);
              // surface current octave immediately
              const curPat = this.getPattern();
              const curPage = this.pages[this.currentPage];
              const seqTypeNow = curPage?.sequencerType || "mono";
              const absNow = Number.isFinite(info?.abs)
                ? info.abs
                : (curPat ? x + (curPat.barView || 0) * 16 : -1);
            const stepNow = curPat && absNow >= 0 ? curPat.steps[absNow] : null;
            if (stepNow?.on) {
              const curOct = seqTypeNow === "poly" ? this.getNoteOctave(stepNow, targetDegree) : (stepNow.octave || 0);
              if (seqTypeNow !== "drum") {
                this.enqueueOctaveOverlay({ page: this.currentPage, x, y, uiMode, fromHold: true });
              }
              const curMicro = this.getNoteMicroOffset(stepNow, targetDegree, seqTypeNow);
              const rawY = uiMode ? (y === 0 ? 6 : y - 1) : y;
              this.enqueueMicroOverlay({
                page: this.currentPage,
                x,
                y,
                rawY,
                microOffset: curMicro,
                delta: 0,
                octave: curOct,
                showZero: true
              });
              if (!this.microtiming.active) {
                const row = this.microtimingRowForNoteRow(y);
                this.startMicrotimingMode(key, row, curMicro);
              this.heldStepModified = true;
              }
            }
          }, NOTE_EDIT_HOLD_MS);
            this.holdTimers.set(key, timer);
          }
        }
        this.holdTargetDegree = targetDegree;
        // change/add note on existing step without toggling if pressing a different row in same column
        if (uiMode && step && step.on && (seqType === "poly" || seqType === "drum")) {
          if (Array.isArray(step.notes) && step.notes.includes(targetDegree)) {
            const currentOct = this.getNoteOctave(step, targetDegree);
            if (currentOct !== targetOctave) {
              if (!step.noteOctaves || typeof step.noteOctaves !== "object") step.noteOctaves = {};
              step.noteOctaves[targetDegree] = targetOctave;
              delete step.octaveOrigins?.[targetDegree];
              this.heldStep = { x, y, bar: pat?.barView || 0, abs: x + (pat?.barView || 0) * 16 };
              this.heldStepModified = true;
              return null;
            }
          }
        }
        const rowMatch = step ? this.noteMatchesRow(step, targetDegree, seqType, rowInfo) : false;
        const prevHeld = this.heldStep && this.heldStep.x === x ? this.heldStep : null;
        const prevHeldY = prevHeld ? prevHeld.y : null;
        const prevRawY = Number.isFinite(prevHeldY)
          ? (uiMode ? (prevHeldY === 0 ? 6 : prevHeldY - 1) : prevHeldY)
          : null;
        const nextRawY = uiMode ? (y === 0 ? 6 : y - 1) : y;
        const queueMicroOverlayShift = (stepObj, seqTypeNow) => {
          if (!stepObj) return;
          if (Number.isFinite(prevRawY) && prevRawY !== nextRawY) {
            this.enqueueMicroOverlay({
              page: this.currentPage,
              x,
              y: prevHeldY,
              rawY: prevRawY,
              microOffset: 0,
              delta: 0,
              showZero: false
            });
          }
          const microOffset = this.getNoteMicroOffset(stepObj, targetDegree, seqTypeNow);
          if (!microOffset) return;
          const octave = (seqTypeNow === "poly" || seqTypeNow === "drum")
            ? this.getNoteOctave(stepObj, targetDegree)
            : (stepObj.octave || 0);
          this.enqueueMicroOverlay({
            page: this.currentPage,
            x,
            y,
            rawY: nextRawY,
            microOffset,
            delta: 0,
            octave
          });
        };
        if (step && step.on && !rowMatch) {
          const prevDegree = step.degree || 0;
          const prevOctave = step.octave || 0;
          const seqTypeCur = page?.sequencerType || "mono";
          if (seqTypeCur === "poly" || seqTypeCur === "drum") {
            if (!Array.isArray(step.notes)) step.notes = [];
            if (step.notes.includes(targetDegree)) {
              if (this.getNoteOctave(step, targetDegree) !== targetOctave) {
                if (!step.noteOctaves || typeof step.noteOctaves !== "object") step.noteOctaves = {};
                step.noteOctaves[targetDegree] = targetOctave;
                delete step.octaveOrigins?.[targetDegree];
                this.heldStep = { x, y, bar: pat?.barView || 0, abs: x + (pat?.barView || 0) * 16 };
                this.heldStepModified = true;
                return null;
              }
              // note already present; just enter hold/edit for this note
              this.heldStep = { x, y, bar: pat?.barView || 0, abs: x + (pat?.barView || 0) * 16 };
              this.heldStepModified = false;
              queueMicroOverlayShift(step, seqTypeCur);
              return null;
            }
            step.notes.push(targetDegree);
            step.degree = step.notes[0] ?? targetDegree;
            if (seqTypeCur === "drum") step.slide = false;
            step.accent = false; // per-note accent only
            if (!step.noteOctaves || typeof step.noteOctaves !== "object") step.noteOctaves = {};
            if (!Object.prototype.hasOwnProperty.call(step.noteOctaves, targetDegree)) {
              step.noteOctaves[targetDegree] = targetOctave;
            }
            if (!step.noteMicros || typeof step.noteMicros !== "object") step.noteMicros = {};
            if (!Object.prototype.hasOwnProperty.call(step.noteMicros, targetDegree)) {
              step.noteMicros[targetDegree] = 0;
            }
            if (!step.noteMicros || typeof step.noteMicros !== "object") step.noteMicros = {};
            if (!Object.prototype.hasOwnProperty.call(step.noteMicros, targetDegree)) {
              step.noteMicros[targetDegree] = 0;
            }
            if (!step.noteSlides || typeof step.noteSlides !== "object") step.noteSlides = {};
          } else {
            step.degree = targetDegree;
            step.notes = [targetDegree];
            step.octave = targetOctave;
            delete step.octaveOrigins;
            if (seqTypeCur === "mono") {
              this.breakChainAtStep(pat, abs, this.currentPage, seqTypeCur);
            }
          }
          step.micro = 0;
          if (seqTypeCur !== "poly" && seqTypeCur !== "drum") {
            if (prevOctave) {
              this.enqueueOctaveOverlay({ page: this.currentPage, x, y: clamp(6 - prevDegree, 0, 6), clear: true });
            }
            if (step.octave) {
              this.enqueueOctaveOverlay({ page: this.currentPage, x, y: clamp(6 - step.degree, 0, 6), octave: step.octave, delta: 0 });
            }
          }
          queueMicroOverlayShift(step, seqTypeCur);
          // if previous step was a tie into this step and pitch now changes, convert previous to slide
          const prevStep = abs > 0 ? pat.steps[abs - 1] : null;
          if ((page?.sequencerType || "mono") === "mono" && prevStep && prevStep.on && prevStep.tie) {
            const modeCur = (this.scale && this.scale.mode) || "major";
            const prevPitch = this.calcPitch(pat.root || 0, modeCur, prevStep.degree || 0, prevStep.octave || 0) + (page?.transpose || 0);
            const curPitch = this.calcPitch(pat.root || 0, modeCur, step.degree || 0, step.octave || 0) + (page?.transpose || 0);
            if (prevPitch !== curPitch) {
              prevStep.tie = false;
              prevStep.slide = true;
            }
          }
          this.heldStep = { x, y, bar: pat?.barView || 0, abs: x + (pat?.barView || 0) * 16 };
          this.heldStepModified = true;
          return null;
        } else if (step && !step.on) {
          // immediate turn-on on press
          step.on = true;
          if ((page?.sequencerType || "mono") === "poly" || (page?.sequencerType || "mono") === "drum") {
            step.notes = [targetDegree];
            step.degree = targetDegree;
            step.slide = false;
            step.accent = false; // per-note accent only
            if (!step.noteOctaves || typeof step.noteOctaves !== "object") step.noteOctaves = {};
            if (!Object.prototype.hasOwnProperty.call(step.noteOctaves, targetDegree)) {
              step.noteOctaves[targetDegree] = targetOctave;
            }
            if (!step.noteMicros || typeof step.noteMicros !== "object") step.noteMicros = {};
            if (!Object.prototype.hasOwnProperty.call(step.noteMicros, targetDegree)) {
              step.noteMicros[targetDegree] = 0;
            }
            if (!step.noteSlides || typeof step.noteSlides !== "object") step.noteSlides = {};
          } else {
            step.degree = targetDegree;
            step.notes = [targetDegree];
            step.slide = false;
            step.octave = targetOctave;
          }
          step.accent = false;
        }
        // begin hold (for octave or accent detection) when not already consumed
        if (!this.heldStep || !this.heldStepModified) {
          this.heldStep = { x, y, bar: pat?.barView || 0, abs: x + (pat?.barView || 0) * 16 };
          this.heldStepModified = false;
        }
        return null;
      } else if (s === 0) {
        const key = `${x},${y}`;
        const activeKey = this.heldStep ? `${this.heldStep.x},${this.heldStep.y}` : null;
        const activeHold = activeKey ? this.keyHolds.get(activeKey) : null;
        const microActive = !!(this.microtiming.active && activeKey && this.microtiming.heldKey === activeKey);
        if (microActive && key !== activeKey) {
          this.keyHolds.delete(key);
          return null;
        }
        if (key === activeKey) {
          this.exitMicrotimingMode();
        }
        const holdInfo = this.keyHolds.get(key) || (key === activeKey ? activeHold : null);
        const t = this.holdTimers.get(key);
        if (t) {
          clearTimeout(t);
          this.holdTimers.delete(key);
        }
        // while in edit mode, block other releases from changing state
        if (activeKey && key !== activeKey && activeHold?.editMode && !activeHold?.actionDone) {
          this.keyHolds.delete(key);
          return null;
        }
        if (!holdInfo) {
          this.keyHolds.delete(key);
          return null;
        }
        const seqType = page?.sequencerType || "mono";
        const hasEditAction = !!(holdInfo?.octaveChanged || holdInfo?.slideTriggered || holdInfo?.microEdit || (holdInfo?.action && holdInfo.action !== "accent"));
        const keepEdit = holdInfo?.editMode && !holdInfo?.actionDone && !hasEditAction && key !== activeKey;
        if (!keepEdit) this.keyHolds.delete(key);
        const duration = Date.now() - ((holdInfo && holdInfo.start) || this.holdStart || 0);
        this.holdStart = 0;
        const pat2 = this.getPattern();
        const hx = x;
        const hy = y;
        const abs2 = pat2 ? hx + pat2.barView * 16 : -1;
        const step2 = pat2 && abs2 >= 0 ? pat2.steps[abs2] : null;
        if (!keepEdit) {
          this.heldStep = null;
          this.holdTargetDegree = null;
          this.enqueueOctaveOverlay({ page: this.currentPage, clear: true });
        } else {
          // remain in edit mode waiting for a valid action
          this.heldStep = { x, y, bar: pat?.barView || 0, abs: x + (pat?.barView || 0) * 16 };
          return null;
        }
        if (!pat2 || abs2 < 0 || !step2) {
          this.heldStepModified = false;
          return null;
        }
        if (holdInfo.pattern !== pat2 || holdInfo.niEdited) {
          this.heldStepModified = false;
          return null;
        }
        const targetDeg = rowInfo.degree;
        // long press toggles accent (as long as no other edit action was taken)
        if (duration >= NOTE_EDIT_HOLD_MS && holdInfo?.wasOn && step2.on && !hasEditAction) {
          if (seqType === "poly" || seqType === "drum") {
            if (!Array.isArray(step2.accented)) step2.accented = [];
            const idx = step2.accented.indexOf(targetDeg);
            if (idx === -1) step2.accented.push(targetDeg);
            else step2.accented.splice(idx, 1);
            // keep step2.accent global off for poly; per-note accents only
            step2.accent = false;
          } else {
            step2.accent = !step2.accent;
          }
          if (holdInfo) {
            holdInfo.action = "accent";
            holdInfo.actionDone = true;
          }
          this.heldStepModified = false;
          return { type: "accent", x: hx, y: hy, accent: seqType === "poly" ? step2.accented.includes(targetDeg) : step2.accent };
        }
        if (this.heldStepModified) {
          const noEditAction = holdInfo?.editMode
            && !holdInfo?.action
            && !holdInfo?.actionDone
            && !holdInfo?.octaveChanged
            && !holdInfo?.slideTriggered;
          const actionBlocksClear = !noEditAction && (holdInfo?.action === "micro"
            || holdInfo?.action === "chain"
            || holdInfo?.action === "slide"
            || holdInfo?.action === "mdslide"
            || holdInfo?.octaveChanged
            || holdInfo?.slideTriggered);
          if (actionBlocksClear) {
            this.heldStepModified = false;
            return null;
          }
          if (noEditAction) {
            this.heldStepModified = false;
          }
        }
        if (!holdInfo?.wasOn && step2.on) {
          // if we just turned it on this press, leave it on
          this.heldStepModified = false;
          return null;
        }
        if (holdInfo?.octaveChanged || holdInfo?.slideTriggered) {
          this.heldStepModified = false;
          return null; // keep note on after octave/slide
        }
        if (holdInfo?.wasOn && step2.on) {
          if (seqType === "poly" || seqType === "drum") {
            if (!Array.isArray(step2.notes)) step2.notes = [];
            const idx = step2.notes.indexOf(targetDeg);
            const rowMatch = this.noteMatchesRow(step2, targetDeg, seqType, rowInfo);
            if (idx !== -1 && rowMatch) {
              const prevStep = abs2 > 0 ? pat2.steps[abs2 - 1] : null;
              const inChain = seqType === "poly" && (this.hasPolyNoteSlide(step2, targetDeg) || this.hasPolyNoteSlide(prevStep, targetDeg));
              const chainEndAbs = inChain ? this.polyChainEnd(pat2, abs2, targetDeg) : abs2;
              const prevOct = this.getNoteOctave(step2, targetDeg);
              step2.notes.splice(idx, 1);
              if (Array.isArray(step2.accented)) step2.accented = step2.accented.filter((n) => n !== targetDeg);
              if (step2.noteOctaves && typeof step2.noteOctaves === "object") {
                delete step2.noteOctaves[targetDeg];
              }
              delete step2.octaveOrigins?.[targetDeg];
              if (step2.noteMicros && typeof step2.noteMicros === "object") {
                delete step2.noteMicros[targetDeg];
              }
              if (step2.noteSlides && typeof step2.noteSlides === "object") {
                delete step2.noteSlides[targetDeg];
              }
              if (prevOct) {
                const clearY = clamp(6 - targetDeg, 0, 6);
                this.enqueueOctaveOverlay({ page: this.currentPage, x: hx, y: clearY, clear: true });
              }
              if (seqType === "poly" && inChain) {
                if (prevStep?.noteSlides && Object.prototype.hasOwnProperty.call(prevStep.noteSlides, targetDeg)) {
                  delete prevStep.noteSlides[targetDeg];
                }
                for (let idx2 = abs2 + 1; idx2 <= chainEndAbs; idx2++) {
                  this.removePolyNoteFromStep(pat2, idx2, targetDeg, this.currentPage);
                }
              }
            }
            if (!step2.notes.length) {
              this.clearStep(pat2, abs2);
            } else {
              step2.degree = step2.notes[0];
              step2.accent = false; // per-note accent only in poly
            }
          } else {
            // short tap release on previously active note toggles off
            this.clearStep(pat2, abs2);
          }
        }
        this.heldStepModified = false;
        return null;
      }
    }
    return null;
  }

  isIsomorphicMode(page = this.currentPage) {
    const idx = clamp(Math.round(page || 0), 0, 8);
    return !!this.isomorphicModes?.[idx];
  }

  setIsomorphicMode(page, enabled) {
    const idx = clamp(Math.round(page || 0), 1, 8);
    const next = !!enabled;
    if (!this.isomorphicModes || this.isomorphicModes[idx] === next) return false;
    this.isomorphicModes[idx] = next;
    if (!next && this.liveNoteHolds?.[idx]) {
      this.liveNoteHolds[idx].clear();
    }
    if (typeof this.requestRender === "function") this.requestRender();
    return true;
  }

  toggleIsomorphicMode(page) {
    const idx = clamp(Math.round(page || 0), 1, 8);
    const next = !this.isIsomorphicMode(idx);
    return this.setIsomorphicMode(idx, next);
  }

  getStepInfo(x, y, opts = {}) {
    const rowInfo = this.getRowInfo(y, opts);
    if (!rowInfo.stepRow) return { exists: false, on: false };
    if (Number.isInteger(opts.sourceOctave)) rowInfo.octaveOffset = opts.sourceOctave;
    const page = this.pages[this.currentPage];
    const pat = this.getPattern();
    if (!pat) return { exists: false, on: false };
    const abs = x + (pat.barView || 0) * 16;
    if (abs < 0 || abs >= pat.steps.length) return { exists: false, on: false };
    const step = pat.steps[abs];
    const nextStep = pat.steps[abs + 1];
    const seqType = page?.sequencerType || "mono";
    const degree = rowInfo.degree;
    const isNoteOn = this.noteMatchesRow(step, degree, seqType, rowInfo);
    const octaveOrigin = this.getOctaveOrigin(step, degree, seqType);
    const accent = (seqType === "poly" || seqType === "drum")
      ? (isNoteOn && Array.isArray(step?.accented) && step.accented.includes(degree))
      : (isNoteOn && !!step?.accent);
    const slideProp = seqType === "mdtonal" ? "mdSlide" : "slide";
    const canSlide = seqType === "mono" || seqType === "mdtonal";
    const canAccent = seqType !== "cc" && seqType !== "drum";
    const noteSlide = seqType === "poly"
      ? (!!step?.noteSlides?.[degree] || (!step?.noteSlides && step?.slide && degree === (step.degree || 0)))
      : !!step?.[slideProp];
    return {
      exists: !!step,
      on: isNoteOn,
      trig: step?.trig,
      octaveOrigin,
      octaveAnchor: octaveOrigin === rowInfo.octaveOffset,
      octave: this.getNoteOctave(step, degree),
      microOffset: this.getNoteMicroOffset(step, degree, seqType),
      accent,
      slide: noteSlide,
      seqType,
      degree,
      canSlide: isNoteOn && canSlide,
      nextOn: !!nextStep?.on,
      canAccent: isNoteOn && canAccent
    };
  }

  getHeldNoteEdit() {
    const held = this.heldStep;
    if (!held || this.patternControlMode || this.isIsomorphicMode() || this.keyHolds.size !== 1) return null;
    const key = `${held.x},${held.y}`;
    const hold = this.keyHolds.get(key);
    const pattern = this.getPattern();
    if (!hold?.editMode || hold.action === "chain" || hold.pattern !== pattern || held.bar !== pattern?.barView) return null;
    const row = this.getRowInfo(held.y, { uiMode: hold.uiMode });
    const seqType = this.pages[this.currentPage]?.sequencerType;
    const step = pattern.steps[held.abs];
    if (!row.stepRow || !step?.on) return null;
    const sourceOctave = this.getNoteOctave(step, row.degree);
    if (!this.noteMatchesRow(step, row.degree, seqType, row)
        && this.getOctaveOrigin(step, row.degree, seqType) !== row.octaveOffset) return null;
    const options = { uiMode: hold.uiMode, abs: held.abs, sourceOctave };
    const info = this.getStepInfo(held.x, held.y, options);
    return { held, hold, options, info, canSlide: info.canSlide || (info.seqType === "poly" && info.on) };
  }

  editHeldNote(action) {
    const target = this.getHeldNoteEdit();
    if (!target) return null;
    const { held: { x, y }, hold, options, info, canSlide } = target;
    if (action === "accent" && info.canAccent) {
      const result = this.setStepAccent(x, y, !info.accent, options);
      if (!result) return null;
      hold.niEdited = true;
      return { type: "accent", x, y, accent: result.accent };
    }
    if (action === "slide" && canSlide) {
      const result = this.setStepSlide(x, y, !info.slide, options);
      if (!result) return null;
      hold.niEdited = true;
      return { type: "slide", x, y, slide: result.slide };
    }
    if (action !== "octave_up" && action !== "octave_down") return null;
    const result = this.setStepOctave(x, y, action === "octave_up" ? 1 : -1, options);
    if (!result) return null;
    hold.niEdited = true;
    hold.octaveChanged = true;
    hold.shiftedOctave = result.octave;
    return { type: "octave", x, y, octave: result.octave, delta: result.delta };
  }

  setStepAccent(x, y, value, opts = {}) {
    const info = this.getStepInfo(x, y, opts);
    if (!info.exists || !info.on || !info.canAccent) return null;
    const pat = this.getPattern();
    const abs = x + (pat.barView || 0) * 16;
    const step = pat?.steps?.[abs];
    if (!step) return null;
    const targetDeg = info.degree;
    const nextVal = !!value;
    if (info.seqType === "poly" || info.seqType === "drum") {
      if (!Array.isArray(step.accented)) step.accented = [];
      const idx = step.accented.indexOf(targetDeg);
      if (nextVal && idx === -1) step.accented.push(targetDeg);
      if (!nextVal && idx !== -1) step.accented.splice(idx, 1);
      step.accent = false;
      return { accent: step.accented.includes(targetDeg) };
    }
    step.accent = nextVal;
    return { accent: step.accent };
  }

  setStepSlide(x, y, value, opts = {}) {
    const pat = this.getPattern();
    const page = this.pages[this.currentPage];
    const seqType = page?.sequencerType || "mono";
    const rowInfo = this.getRowInfo(y, opts);
    if (!pat || !rowInfo.stepRow) return null;
    if (Number.isInteger(opts.sourceOctave)) rowInfo.octaveOffset = opts.sourceOctave;
    const abs = x + (pat.barView || 0) * 16;
    if (abs < 0 || abs >= pat.steps.length) return null;
    const step = pat.steps[abs];
    if (!this.noteMatchesRow(step, rowInfo.degree, seqType, rowInfo)) return null;
    if (seqType === "poly") {
      if (!step.noteSlides || typeof step.noteSlides !== "object") step.noteSlides = {};
      if (value) step.noteSlides[rowInfo.degree] = true;
      else delete step.noteSlides[rowInfo.degree];
      step.slide = false;
      return { slide: !!step.noteSlides[rowInfo.degree] };
    }
    if (seqType !== "mono" && seqType !== "mdtonal") return null;
    const prop = seqType === "mdtonal" ? "mdSlide" : "slide";
    step[prop] = !!value;
    return { slide: step[prop] };
  }

  setStepOctave(x, y, delta, opts = {}) {
    if (!this.isOctaveShiftingEnabled()) return null;
    if (!Number.isInteger(x) || x < 0 || x >= 16 || !Number.isInteger(y) || !Number.isInteger(delta)) return null;
    const pat = this.getPattern();
    const page = this.pages[this.currentPage];
    const seqType = page?.sequencerType || "mono";
    const rowInfo = this.getRowInfo(y, opts);
    const skipChainClear = !!opts.skipChainClear;
    if (!pat || !rowInfo.stepRow) return null;
    if (seqType === "drum" || seqType === "cc") return null;
    const abs = Number.isFinite(opts.abs)
      ? opts.abs
      : (x + (Number.isFinite(opts.barView) ? opts.barView : (pat.barView || 0)) * 16);
    if (abs < 0 || abs >= pat.steps.length) return null;
    const step = pat.steps[abs];
    const targetDeg = rowInfo.degree;
    // A Monome edit stays anchored to the held key after the note changes rows.
    const isOctaveAnchor = this.getOctaveOrigin(step, targetDeg, seqType) === rowInfo.octaveOffset;
    if (Number.isInteger(opts.sourceOctave)) rowInfo.octaveOffset = opts.sourceOctave;
    if (!isOctaveAnchor && !this.noteMatchesRow(step, targetDeg, seqType, rowInfo)) return null;
    if (seqType === "poly") {
      if (!Array.isArray(step.notes) || !step.notes.includes(targetDeg)) return null;
      if (!step.noteOctaves || typeof step.noteOctaves !== "object") step.noteOctaves = {};
      const currentOct = this.getNoteOctave(step, targetDeg);
      const nextOct = clamp((currentOct || 0) + (delta || 0), -2, 2);
      if (nextOct === currentOct) return null;
      this.forceLedRefresh = true;
      const prevStep = abs > 0 ? pat.steps[abs - 1] : null;
      const hasSlideChain = this.hasPolyNoteSlide(step, targetDeg) || this.hasPolyNoteSlide(prevStep, targetDeg);
      const prevInChain = prevStep?.on && this.hasPolyNoteSlide(prevStep, targetDeg)
        && Array.isArray(prevStep.notes) && prevStep.notes.includes(targetDeg)
        && this.getNoteOctave(prevStep, targetDeg) === currentOct;
      const chainStart = hasSlideChain && !prevInChain;
      if (opts.trackOrigin !== false) this.updateOctaveOrigin(step, targetDeg, currentOct, nextOct);
      step.noteOctaves[targetDeg] = nextOct;
      const chainEndAbs = hasSlideChain ? this.polyChainEnd(pat, abs, targetDeg) : abs;
      if (!skipChainClear) {
        if (chainStart && chainEndAbs > abs) {
          const barBase = (Number.isFinite(opts.barView) ? opts.barView : (pat.barView || 0)) * 16;
          for (let idx = abs + 1; idx <= chainEndAbs; idx++) {
            const step2 = pat.steps[idx];
            if (!step2?.on || !Array.isArray(step2.notes) || !step2.notes.includes(targetDeg)) break;
            if (!step2.noteOctaves || typeof step2.noteOctaves !== "object") step2.noteOctaves = {};
            if (opts.trackOrigin !== false) this.updateOctaveOrigin(step2, targetDeg, this.getNoteOctave(step2, targetDeg), nextOct);
            step2.noteOctaves[targetDeg] = nextOct;
            if (idx >= barBase && idx < barBase + 16) {
              const x2 = idx - barBase;
              this.enqueueOctaveOverlay({ page: this.currentPage, x: x2, y, octave: nextOct, delta: delta || 0 });
            }
          }
          this.enqueueOctaveOverlay({ page: this.currentPage, x, y, octave: nextOct, delta: delta || 0 });
          return { octave: nextOct, delta: delta || 0 };
        }
        if (step.noteSlides && Object.prototype.hasOwnProperty.call(step.noteSlides, targetDeg)) {
          delete step.noteSlides[targetDeg];
        }
        if (prevStep?.noteSlides && Object.prototype.hasOwnProperty.call(prevStep.noteSlides, targetDeg)) {
          delete prevStep.noteSlides[targetDeg];
        }
        if (hasSlideChain) {
          for (let idx = abs + 1; idx <= chainEndAbs; idx++) {
            this.removePolyNoteFromStep(pat, idx, targetDeg, this.currentPage);
          }
        }
      }
      this.enqueueOctaveOverlay({ page: this.currentPage, x, y, octave: nextOct, delta: delta || 0 });
      return { octave: nextOct, delta: delta || 0 };
    }
    // keep octave offsets within a musical window
    const nextOct = clamp((step.octave || 0) + (delta || 0), -2, 2);
    if (nextOct === (step.octave || 0)) return null;
    this.forceLedRefresh = true;
    const slideProp = seqType === "mdtonal" ? "mdSlide" : "slide";
    let endAbs = abs;
    if ((seqType === "mono" && step.chain) || (seqType !== "mono" && step[slideProp])) {
      const len = Math.max(1, pat.length_steps || 16);
      while (endAbs < len - 1) {
        const curStep = pat.steps[endAbs];
        const nextStep = pat.steps[endAbs + 1];
        if (seqType === "mono") {
          if (!curStep?.chain || !nextStep?.on) break;
        } else if (!curStep?.[slideProp] || !nextStep?.on) {
          break;
        }
        endAbs += 1;
      }
    }
    if (opts.trackOrigin !== false) this.updateOctaveOrigin(step, targetDeg, step.octave || 0, nextOct);
    step.octave = nextOct;
    if (!skipChainClear) {
      if (seqType === "mono") {
        const prevStep = abs > 0 ? pat.steps[abs - 1] : null;
        const isChainStart = step.chain && !(prevStep?.on && prevStep.chain);
        if (step.chain && isChainStart && endAbs > abs) {
          const barBase = (pat.barView || 0) * 16;
          for (let idx = abs + 1; idx <= endAbs; idx++) {
            const step2 = pat.steps[idx];
            if (!step2?.on) break;
            if (opts.trackOrigin !== false) this.updateOctaveOrigin(step2, step2.degree || 0, step2.octave || 0, nextOct);
            step2.octave = nextOct;
            if (idx >= barBase && idx < barBase + 16) {
              const x2 = idx - barBase;
              this.enqueueOctaveOverlay({ page: this.currentPage, x: x2, y, octave: nextOct, delta: delta || 0 });
            }
          }
        } else {
          if (step.chain) step.chain = false;
          if (prevStep?.on && prevStep.chain) prevStep.chain = false;
          if (endAbs > abs) {
            for (let idx = abs + 1; idx <= endAbs; idx++) {
              this.clearStep(pat, idx, this.currentPage, { skipChainClear: true, skipAutoClear: true });
            }
          }
        }
      } else {
        if (step[slideProp]) step[slideProp] = false;
        if (abs > 0) {
          const prevStep = pat.steps[abs - 1];
          if (prevStep?.on && prevStep[slideProp]) prevStep[slideProp] = false;
        }
      }
    }
    this.enqueueOctaveOverlay({ page: this.currentPage, x, y, octave: step.octave, delta: delta || 0 });
    return { octave: step.octave, delta: delta || 0 };
  }

  setStepMicroOffset(x, y, delta, opts = {}) {
    const pat = this.getPattern();
    const page = this.pages[this.currentPage];
    const seqType = page?.sequencerType || "mono";
    const rowInfo = this.getRowInfo(y, opts);
    if (!pat || !rowInfo.stepRow) return null;
    if (Number.isInteger(opts.sourceOctave)) rowInfo.octaveOffset = opts.sourceOctave;
    const abs = Number.isFinite(opts.abs)
      ? opts.abs
      : (x + (pat.barView || 0) * 16);
    if (abs < 0 || abs >= pat.steps.length) return null;
    const step = pat.steps[abs];
    if (!this.noteMatchesRow(step, rowInfo.degree, seqType, rowInfo)) return null;
    const degree = rowInfo.degree;
    const current = this.getNoteMicroOffset(step, degree, seqType);
    const next = this.setNoteMicroOffset(step, degree, seqType, current + (delta || 0));
    if (next === current) return null;
    const rawY = opts.uiMode ? (y === 0 ? 6 : y - 1) : y;
    const octave = (seqType === "poly" || seqType === "drum")
      ? this.getNoteOctave(step, degree)
      : (step?.octave || 0);
    this.enqueueMicroOverlay({
      page: this.currentPage,
      x,
      y,
      rawY,
      microOffset: next,
      delta: delta || 0,
      octave,
      showZero: true
    });
    return { microOffset: next, delta: delta || 0 };
  }

  moveSteps(steps = [], dx = 0, dy = 0, opts = {}) {
    if (!Array.isArray(steps) || !steps.length) return { ok: false, reason: "empty" };
    const pat = this.getPattern();
    if (!pat) return { ok: false, reason: "no_pattern" };
    const uiMode = !!opts.uiMode;
    const seqType = this.pages[this.currentPage]?.sequencerType || "mono";
    // CC always has 7 active rows; other types get an extra row when in uiMode (grid disconnected)
    const rows = (uiMode && seqType !== "cc") ? 8 : 7;
    const wrapIndex = (val, max) => {
      if (!max) return 0;
      const mod = val % max;
      return mod < 0 ? mod + max : mod;
    };
    const moves = [];
    for (const step of steps) {
      const x = Number(step?.x);
      const y = Number(step?.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const info = this.getStepInfo(x, y, { uiMode });
      if (!info?.on) continue;
      const nx = wrapIndex(x + dx, 16);
      const ny = wrapIndex(y + dy, rows);
      const srcRow = this.getRowInfo(y, { uiMode });
      const dstRow = this.getRowInfo(ny, { uiMode });
      moves.push({ x, y, nx, ny, info, srcRow, dstRow });
    }
    if (!moves.length) return { ok: false, reason: "empty" };

    const absFor = (x) => x + (pat.barView || 0) * 16;
    const clampOctave = (seqType, val) => {
      if (seqType === "poly" || seqType === "drum") return clamp(val, -3, 4);
      return clamp(val, -2, 2);
    };

    moves.forEach((move) => {
      const abs = absFor(move.x);
      const step = pat.steps[abs];
      if (!step) return;
      if (move.info.seqType === "poly" || move.info.seqType === "drum") {
        this.clearStepNoteFromPoly(step, move.info.degree);
        const clearY = clamp(6 - move.info.degree, 0, 6);
        this.enqueueOctaveOverlay({ page: this.currentPage, clears: [{ x: move.x, y: clearY }], clear: true });
        this.enqueueMicroOverlay({ page: this.currentPage, x: move.x, y: clearY, rawY: clearY, microOffset: 0, delta: 0, showZero: false });
        if (!step.notes.length) {
          this.clearStep(pat, abs);
        } else {
          step.degree = step.notes[0];
          step.on = true;
          step.accent = false;
        }
      } else if (this.noteMatchesRow(step, move.info.degree, move.info.seqType, move.srcRow)) {
        this.clearStep(pat, abs);
      }
    });

    moves.forEach((move) => {
      const abs = absFor(move.nx);
      const step = pat.steps[abs];
      if (!step) return;
      const targetDeg = move.dstRow.degree;
      const offsetDelta = (move.dstRow.octaveOffset || 0) - (move.srcRow.octaveOffset || 0);
      const nextOct = clampOctave(move.info.seqType, (move.info.octave || 0) + offsetDelta);
      this.applyMoveOrCopyToStep(step, move, targetDeg, nextOct);
    });

    this.forceLedRefresh = true;
    return { ok: true, moved: moves.length };
  }

  copySteps(steps = [], dx = 0, dy = 0, opts = {}) {
    if (!Array.isArray(steps) || !steps.length) return { ok: false, reason: "empty" };
    const pat = this.getPattern();
    if (!pat) return { ok: false, reason: "no_pattern" };
    const uiMode = !!opts.uiMode;
    const seqType = this.pages[this.currentPage]?.sequencerType || "mono";
    const rows = (uiMode && seqType !== "cc") ? 8 : 7;
    const wrapIndex = (val, max) => {
      if (!max) return 0;
      const mod = val % max;
      return mod < 0 ? mod + max : mod;
    };
    const moves = [];
    for (const step of steps) {
      const x = Number(step?.x);
      const y = Number(step?.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const info = this.getStepInfo(x, y, { uiMode });
      if (!info?.on) continue;
      const nx = wrapIndex(x + dx, 16);
      const ny = wrapIndex(y + dy, rows);
      const srcRow = this.getRowInfo(y, { uiMode });
      const dstRow = this.getRowInfo(ny, { uiMode });
      moves.push({ x, y, nx, ny, info, srcRow, dstRow });
    }
    if (!moves.length) return { ok: false, reason: "empty" };

    const absFor = (x) => x + (pat.barView || 0) * 16;
    const clampOctave = (seqType, val) => {
      if (seqType === "poly" || seqType === "drum") return clamp(val, -3, 4);
      return clamp(val, -2, 2);
    };

    moves.forEach((move) => {
      const abs = absFor(move.nx);
      const step = pat.steps[abs];
      if (!step) return;
      const targetDeg = move.dstRow.degree;
      const offsetDelta = (move.dstRow.octaveOffset || 0) - (move.srcRow.octaveOffset || 0);
      const nextOct = clampOctave(move.info.seqType, (move.info.octave || 0) + offsetDelta);
      this.applyMoveOrCopyToStep(step, move, targetDeg, nextOct);
    });

    this.forceLedRefresh = true;
    return { ok: true, moved: moves.length };
  }

  toggleOrSetPattern(n) {
    if (n < 1 || n > 8) return;
    const page = this.pages[this.currentPage];
    if (!page) return;
    const current = page.active_pattern;
    if (current === n) return;
    this.setPattern(n);
  }

  cyclePattern() {
    const page = this.pages[this.currentPage];
    if (!page) return;
    const next = (page.active_pattern % 8) + 1;
    this.toggleOrSetPattern(next);
  }

  // Legacy mute controls retained for reference.
  // toggleDeviceMute(idx) {
  //   const page = this.pages[idx];
  //   if (!page) return;
  //   page.muted = !page.muted;
  //   page.pendingMute = null;
  // }
  //
  // queueDeviceMuteToggle(idx) {
  //   if (idx < 1 || idx > 8) return null;
  //   const page = this.pages[idx];
  //   if (!page) return null;
  //   if (this.tickCount === 0) {
  //     page.muted = !page.muted;
  //     page.pendingMute = null;
  //     this.pendingMuteTick[idx] = null;
  //     return { page: idx, muted: page.muted, immediate: true };
  //   }
  //   const target = page.pendingMute != null ? !page.pendingMute : !page.muted;
  //   page.pendingMute = target;
  //   this.pendingMuteTick[idx] = this.computePendingMuteTick(idx);
  //   return { page: idx, muted: target, pending: true };
  // }
  //
  // queueDeviceMuteSet(idx, muted) {
  //    if (idx < 1 || idx > 8) return null;
  //    const page = this.pages[idx];
  //    if (!page) return null;
  //    if (this.tickCount === 0) {
  //      page.muted = !!muted;
  //      page.pendingMute = null;
  //      this.pendingMuteTick[idx] = null;
  //      return { page: idx, muted: page.muted, immediate: true };
  //    }
  //    page.pendingMute = !!muted;
  //    this.pendingMuteTick[idx] = this.computePendingMuteTick(idx);
  //    return { page: idx, muted: page.pendingMute, pending: true };
  // }
  //
  // computePendingMuteTick(pageIdx) {
  //   const page = this.pages[pageIdx];
  //   if (!page) return null;
  //   return this.computeNextGlobalBarTick();
  // }

  toggleDeviceSequencer(idx) {
    const page = this.pages[idx];
    if (!page) return;
    page.sequencerStopped = !page.sequencerStopped;
    page.pendingStop = null;
  }

  queueDeviceSequencerToggle(idx) {
    if (idx < 1 || idx > 8) return null;
    const page = this.pages[idx];
    if (!page) return null;
    if (this.tickCount === 0) {
      const target = !page.sequencerStopped;
      if (target && !this.deviceHasData(idx)) return null;
      page.sequencerStopped = target;
      page.pendingStop = null;
      this.pendingStopTick[idx] = null;
      return { page: idx, stopped: page.sequencerStopped, immediate: true };
    }
    const target = page.pendingStop != null ? !page.pendingStop : !page.sequencerStopped;
    if (target && !this.deviceHasData(idx)) return null;
    page.pendingStop = target;
    this.pendingStopTick[idx] = this.computePendingStopTick(idx);
    return { page: idx, stopped: target, pending: true };
  }

  queueDeviceSequencerSet(idx, stopped) {
    if (idx < 1 || idx > 8) return null;
    const page = this.pages[idx];
    if (!page) return null;
    const target = !!stopped;
    if (target && !this.deviceHasData(idx)) return null;
    if (this.tickCount === 0) {
      page.sequencerStopped = target;
      page.pendingStop = null;
      this.pendingStopTick[idx] = null;
      return { page: idx, stopped: page.sequencerStopped, immediate: true };
    }
    page.pendingStop = target;
    this.pendingStopTick[idx] = this.computePendingStopTick(idx);
    return { page: idx, stopped: page.pendingStop, pending: true };
  }

  computePendingStopTick(pageIdx) {
    const page = this.pages[pageIdx];
    if (!page) return null;
    return this.computeNextGlobalBarTick();
  }

  computeNextGlobalBarTick() {
    // tickCount is advanced near start of tick(); schedule for next multiple of 16 ticks
    const base = this.tickCount;
    const nextBar = Math.floor(base / 16 + 1) * 16;
    return nextBar;
  }

  handlePatternControlKey(x, y, s) {
    // columns 0..7 -> devices 1..8, rows 0..6 -> patterns 1..7 (top to bottom)
    if (x < 0 || x > 15 || y < 0 || y > 7) return null;
    if (y === 7) {
      // pattern modifier is inert in pattern control view; don't alter mutes/patterns
      if (x === 15) return null;
      if (s !== 1) return null;
      if (x >= 0 && x < 8) {
        const pageIdx = this.getDeviceByColumn(x);
        const stopRes = this.queueDeviceSequencerToggle(pageIdx);
        return stopRes ? { type: "device_sequencer", page: pageIdx } : null;
      }
      return null;
    }
    if (x >= 0 && x < 8 && y >= 0 && y <= 6 && s === 1) {
      const patternIdx = y + 1; // top row = pattern 1
      const pageIdx = this.getDeviceByColumn(x);
      const hasData = this.patternHasData(pageIdx, patternIdx);
      if (hasData) {
        this.setPattern(patternIdx, pageIdx);
        const restart = this.queueDeviceSequencerSet(pageIdx, false);
        return restart ? [{ type: "pattern_status", page: pageIdx }, { type: "device_sequencer", page: pageIdx }] : { type: "pattern_status", page: pageIdx };
      } else {
        const stopRes = this.queueDeviceSequencerSet(pageIdx, true);
        return stopRes ? { type: "device_sequencer", page: pageIdx } : null;
      }
    }
    return null;
  }

  handleNeighborGesture(nx, ny, opts = {}) {
    if (!this.isOctaveShiftingEnabled()) return null;
    const pat = this.getPattern();
    if (!pat) return;
    const dy = ny - this.heldStep.y;
    if (dy === 0) return null;
    const delta = dy < 0 ? 1 : -1;
    const key = `${this.heldStep.x},${this.heldStep.y}`;
    const info = this.keyHolds.get(key) || {};
    // reuse setStepOctave so the same path is used for monome/UI updates
    const res = this.setStepOctave(this.heldStep.x, this.heldStep.y, delta, {
      ...opts, abs: this.heldStep.abs, barView: this.heldStep.bar, sourceOctave: info.shiftedOctave
    });
    if (res) {
      info.octaveChanged = true;
      info.shiftedOctave = res.octave;
      this.keyHolds.set(key, info);
      this.heldStepModified = true;
      this.enqueueOctaveOverlay({ page: this.currentPage, x: this.heldStep.x, y: this.heldStep.y, octave: res.octave, delta: res.delta });
      return { type: "octave", x: this.heldStep.x, y: this.heldStep.y, octave: res.octave, delta: res.delta };
    }
    return null;
  }

  handleCCKey(x, y, s, pat) {
    if (!pat) return null;
    const abs = x + (pat.barView || 0) * 16;
    const len = Math.max(1, pat.length_steps || 16);
    if (abs < 0 || abs >= len) return null;
    const step = pat.steps[abs];
    if (!step) return null;
    if (s === 1) {
      const value = this.ccValueFromRow(y);
      if (step.on && step.cc === value) {
        this.clearStep(pat, abs);
      } else {
        step.on = true;
        step.cc = value;
        step.degree = clamp(6 - y, 0, 6);
        step.notes = [];
        step.accented = [];
        step.accent = false;
        step.slide = false;
        step.octave = 0;
        step.micro = 0;
        step.noteOctaves = {};
        delete step.octaveOrigins;
        step.noteMicros = {};
      }
      this.heldStep = null;
      this.heldStepModified = false;
      this.keyHolds.clear();
      return null;
    }
    if (s === 0) {
      const key = `${x},${y}`;
      this.keyHolds.delete(key);
      this.heldStep = null;
      this.heldStepModified = false;
      return null;
    }
    return null;
  }

  setPattern(n, pageIdx = this.currentPage) {
    if (n < 1 || n > 8) return;
    if (pageIdx < 1 || pageIdx > 8) return;
    const page = this.pages[pageIdx];
    if (!page) return;
    if (page.active_pattern === n) {
      page.pending_pattern = null;
      this.pendingPatternTick[pageIdx] = null;
      return;
    }
    // If stopped (no ticks yet), swap immediately so the user can edit.
    if (this.tickCount === 0 && this.launcherTrigTicks === 0) {
      page.active_pattern = n;
      page.pending_pattern = null;
      this.pendingPatternTick[pageIdx] = null;
      page.patterns[page.active_pattern].barView = 0;
      this.playheads[pageIdx] = 0;
      this.pageTicks[pageIdx] = 0;
      this.pageTickPos[pageIdx] = -1;
      this.resetTrackTrigPlayback(pageIdx);
    } else {
      page.pending_pattern = n; // queue until pattern end
      this.pendingPatternTick[pageIdx] = this.computeNextGlobalBarTick();
    }
  }


  setPage(n) {
    if (n < 1 || n > 8) return false;
    if (this.currentPage === n) return false;
    this.currentPage = n;
    this.forceLedRefresh = true;
    return true;
  }

  getPattern() {
    const page = this.pages[this.currentPage];
    if (!page) return null;
    return page.patterns[page.active_pattern];
  }

  cycleBar() {
    const pat = this.getPattern();
    if (!pat) return;
    const bars = Math.max(1, Math.ceil(pat.length_steps / 16));
    pat.barView = (pat.barView + 1) % bars;
  }

  toggleStep(x, y, targetDegree) {
    const pat = this.getPattern();
    const page = this.pages[this.currentPage];
    const seqType = page?.sequencerType || "mono";
    if (!pat) return null;
    const abs = x + pat.barView * 16;
    const step = pat.steps[abs];
    if (!step) return null;
    const tgt = targetDegree ?? clamp(6 - y, 0, 6); // bottom = lowest
    if (seqType === "poly" || seqType === "drum") {
      if (!Array.isArray(step.notes)) step.notes = [];
      if (!step.noteOctaves || typeof step.noteOctaves !== "object") step.noteOctaves = {};
      const exists = step.notes.includes(tgt);
      if (exists) {
        step.notes = step.notes.filter((n) => n !== tgt);
        if (Array.isArray(step.accented)) step.accented = step.accented.filter((n) => n !== tgt);
        delete step.noteOctaves[tgt];
        delete step.octaveOrigins?.[tgt];
        if (step.noteMicros && typeof step.noteMicros === "object") {
          delete step.noteMicros[tgt];
        }
        if (!step.notes.length) {
          this.clearStep(pat, abs);
        } else {
          step.degree = step.notes[0];
          step.on = true;
          step.accent = false; // per-note accent only in poly
        }
        this.enqueueOctaveOverlay({ page: this.currentPage, clears: [{ x: abs % 16, y: clamp(6 - tgt, 0, 6) }], clear: true });
        return null;
      }
      step.notes.push(tgt);
      step.on = true;
      step.degree = step.notes[0];
      step.accent = false;
      step.slide = false; // slides disabled in poly
      if (!Object.prototype.hasOwnProperty.call(step.noteOctaves, tgt)) step.noteOctaves[tgt] = 0;
      if (!step.noteMicros || typeof step.noteMicros !== "object") step.noteMicros = {};
      if (!Object.prototype.hasOwnProperty.call(step.noteMicros, tgt)) step.noteMicros[tgt] = 0;
      if (!Array.isArray(step.accented)) step.accented = [];
      return null;
    } else {
      if (!step.on) {
        step.on = true;
        step.degree = tgt;
        step.accent = false;
        step.mdSlide = false;
        return null;
      }
      this.clearStep(pat, abs);
      return null;
    }
  }

  clearStep(pat, abs, pageIdx = this.currentPage, opts = {}) {
    const step = pat.steps[abs];
    if (!step) return;
    const { skipAutoClear = false, patternIdx = null, skipChainClear = false } = opts || {};
    const page = this.pages[pageIdx];
    const seqType = page?.sequencerType || "mono";
    const slideProp = seqType === "mdtonal" ? "mdSlide" : "slide";
    if (!skipChainClear && step.on && seqType === "poly") {
      const degrees = Array.isArray(step.notes) ? step.notes.slice() : [];
      degrees.forEach((deg) => {
        const prevStep = abs > 0 ? pat.steps[abs - 1] : null;
        const inChain = this.hasPolyNoteSlide(step, deg) || this.hasPolyNoteSlide(prevStep, deg);
        if (inChain) {
          this.clearPolyChainTail(pat, abs, deg, pageIdx);
        }
      });
    }
    const chainSeqType = (seqType === "mono" || seqType === "mdtonal") ? seqType : null;
    if (!skipChainClear && chainSeqType) {
      if (this.clearChainFromStart(pat, abs, pageIdx, { skipAutoClear, patternIdx }, chainSeqType)) {
        return;
      }
    }
    if (!skipChainClear && chainSeqType) {
      this.clearChainFromMiddle(pat, abs, pageIdx, { skipAutoClear, patternIdx }, chainSeqType);
    }
    if (abs > 0 && chainSeqType === "mono") {
      const prevStep = pat.steps[abs - 1];
      const prop = this.getChainProp(chainSeqType);
      if (prevStep?.on && prop && prevStep[prop]) {
        prevStep[prop] = false;
      }
    }
    const prevDeg = step.degree || 0;
    const yPos = clamp(6 - prevDeg, 0, 6);
    const xPos = abs % 16;
    // clear slide/tie on this step only; preserve previous links when clearing/moving targets
    step.slide = false;
    step.chain = false;
    step.mdSlide = false;
    step.on = false;
    if (!this.hasTrig(pat, abs)) delete step.trig;
    step.degree = 0;
    step.octave = 0;
    step.micro = 0;
    step.accent = false;
    step.tie = false;
    step.cc = 0;
    const prevNotes = Array.isArray(step.notes) ? step.notes.slice() : [];
    step.notes = [];
    step.accented = [];
    step.noteOctaves = {};
    delete step.octaveOrigins;
    step.noteMicros = {};
    step.noteSlides = {};
    // clear overlays for the notes that existed on this step
    const clears = [];
    if (prevNotes.length) {
      prevNotes.forEach((deg) => clears.push({ x: xPos, y: clamp(6 - deg, 0, 6) }));
    } else {
      clears.push({ x: xPos, y: yPos });
    }
    this.enqueueOctaveOverlay({ page: pageIdx, clears, clear: true });
    this.enqueueMicroOverlay({ page: pageIdx, x: xPos, y: yPos, rawY: yPos, microOffset: 0, delta: 0, showZero: false });
    if (skipAutoClear) return;
    const len = Math.max(1, pat.length_steps || 16);
    const hasDataInLength = pat.steps.slice(0, len).some((s) => s?.on);
    if (!hasDataInLength) {
      const hasHiddenData = pat.steps.slice(len).some((s) => s?.on);
      if (hasHiddenData) {
        const pg = this.pages[pageIdx];
        const targetPattern = patternIdx || pg?.active_pattern;
        if (targetPattern) this.clearPattern(pageIdx, targetPattern, { notesOnly: true });
      }
    }
  }

  patternSnapshot(page, pattern) {
    if (page < 1 || page > 8) return null;
    const pg = this.pages[page];
    if (!pg) return null;
    const pat = pg.patterns[pattern];
    if (!pat) return null;
    return {
      length_steps: pat.length_steps,
      time_scale: pat.time_scale,
      barView: pat.barView || 0,
      parameterSteps: laneSteps(pat.parameterSteps),
      parameterAddresses: pg.parameterLanes.map((lane) => lane && this.parameterLaneAddress(page, lane)),
      steps: pat.steps.map((s) => ({
        on: !!s.on,
        ...(s.trig && { trig: normalizeTrig(s.trig) }),
        degree: s.degree || 0,
        octave: s.octave || 0,
        micro: this.clampMicro(s.micro || 0),
        accent: !!s.accent,
        slide: !!s.slide,
        chain: !!s.chain,
        tie: !!s.tie,
        cc: clamp(Math.round(s.cc || 0), 0, 127),
        mdSlide: !!s.mdSlide,
        notes: Array.isArray(s.notes) ? s.notes.slice() : [],
        accented: Array.isArray(s.accented) ? s.accented.slice() : [],
        noteOctaves: this.sanitizeNoteOctaves(s.noteOctaves),
        ...(s.octaveOrigins && { octaveOrigins: this.sanitizeNoteOctaves(s.octaveOrigins) }),
        noteMicros: this.sanitizeNoteMicros(s.noteMicros),
        noteSlides: this.sanitizeNoteSlides(s.noteSlides)
      }))
    };
  }

  applyPatternSnapshot(page, pattern, snap) {
    if (!snap) return;
    if (page < 1 || page > 8) return;
    const pg = this.pages[page];
    if (!pg || pattern < 1 || pattern > 8) return;
    const pat = pg.patterns[pattern];
    if (!pat) return;
    pat.length_steps = clamp(snap.length_steps || pat.length_steps, 1, 128);
    if (snap.time_scale !== undefined) {
      pat.time_scale = Math.max(1, Math.min(4, Number(snap.time_scale) || 1));
    }
    pat.parameterSteps = laneSteps(snap.parameterSteps);
    pat.barView = clamp(snap.barView || 0, 0, Math.max(0, Math.ceil(pat.length_steps / 16) - 1));
    for (let i = 0; i < pat.steps.length && i < snap.steps.length; i++) {
      const s = snap.steps[i];
      if (!s) continue;
      pat.steps[i] = {
        on: !!s.on,
        ...(s.trig && { trig: normalizeTrig(s.trig) }),
        degree: clamp(s.degree || 0, 0, 6),
        octave: clamp(s.octave || 0, -3, 4),
        micro: this.clampMicro(s.micro || 0),
        accent: !!s.accent,
        slide: !!s.slide,
        tie: !!s.tie,
        mdSlide: !!s.mdSlide,
        chain: !!s.chain,
        cc: clamp(Math.round(s.cc || 0), 0, 127),
        notes: Array.isArray(s.notes) ? s.notes.map((n) => clamp(n, 0, 6)) : [],
        accented: Array.isArray(s.accented) ? s.accented.map((n) => clamp(n, 0, 6)) : [],
        noteOctaves: this.sanitizeNoteOctaves(s.noteOctaves),
        ...(s.octaveOrigins && { octaveOrigins: this.sanitizeNoteOctaves(s.octaveOrigins) }),
        noteMicros: this.sanitizeNoteMicros(s.noteMicros),
        noteSlides: this.sanitizeNoteSlides(s.noteSlides)
      };
    }
    if (pattern === pg.active_pattern) {
      this.playheads[page] = this.playheads[page] % pat.length_steps;
      this.pageTicks[page] = this.pageTicks[page] || 0;
      this.pageTickPos[page] = -1;
    }
  }

  barSnapshot(page, pattern, bar) {
    const snap = this.patternSnapshot(page, pattern);
    if (!snap) return null;
    const start = (bar || 0) * 16;
    const end = Math.min(start + 16, snap.steps.length);
    return {
      length_steps: snap.length_steps,
      bar,
      parameterSteps: laneSteps(snap.parameterSteps, start, 16),
      parameterAddresses: snap.parameterAddresses,
      steps: snap.steps.slice(start, end)
    };
  }

  applyBarSnapshot(page, pattern, bar, snap) {
    if (!snap) return;
    const pg = this.pages[page];
    if (!pg || pattern < 1 || pattern > 8) return;
    const pat = pg.patterns[pattern];
    if (!pat) return;
    const len = Math.max(1, pat.length_steps || 16);
    const bars = Math.max(1, Math.ceil(len / 16));
    const barIdx = clamp(bar || 0, 0, bars - 1);
    const start = barIdx * 16;
    const copiedLanes = laneSteps(snap.parameterSteps, 0, 16);
    pat.parameterSteps.forEach((lane, index) => {
      for (let i = 0; i < 16; i++) {
        const entry = copiedLanes[index][i];
        if (entry) lane[start + i] = entry;
        else delete lane[start + i];
      }
    });
    for (let i = 0; i < 16 && (start + i) < pat.steps.length; i++) {
      const s = snap.steps?.[i];
      if (!s) {
        this.clearStep(pat, start + i, page, { skipAutoClear: true });
        continue;
      }
      pat.steps[start + i] = {
        on: !!s.on,
        ...(s.trig && { trig: normalizeTrig(s.trig) }),
        degree: clamp(s.degree || 0, 0, 6),
        octave: clamp(s.octave || 0, -3, 4),
        micro: this.clampMicro(s.micro || 0),
        accent: !!s.accent,
        slide: !!s.slide,
        tie: !!s.tie,
        mdSlide: !!s.mdSlide,
        chain: !!s.chain,
        cc: clamp(Math.round(s.cc || 0), 0, 127),
        notes: Array.isArray(s.notes) ? s.notes.map((n) => clamp(n, 0, 6)) : [],
        accented: Array.isArray(s.accented) ? s.accented.map((n) => clamp(n, 0, 6)) : [],
        noteOctaves: this.sanitizeNoteOctaves(s.noteOctaves),
        ...(s.octaveOrigins && { octaveOrigins: this.sanitizeNoteOctaves(s.octaveOrigins) }),
        noteMicros: this.sanitizeNoteMicros(s.noteMicros),
        noteSlides: this.sanitizeNoteSlides(s.noteSlides)
      };
    }
  }

  patternHasData(pageIdx, patternIdx) {
    if (pageIdx < 1 || pageIdx > 8) return false;
    if (patternIdx < 1 || patternIdx > 8) return false;
    const pat = this.pages[pageIdx]?.patterns?.[patternIdx];
    if (!pat || !Array.isArray(pat.steps)) return false;
    return pat.steps.some((s) => s?.on) || hasParameterSteps(pat);
  }

  patternSelectorLevel(pageIdx, patternIdx) {
    const page = this.pages[pageIdx];
    const pattern = page.patterns[patternIdx];
    const { pattern_active: active, pattern_inactive: inactive, pattern_pending: pending } = this.ledLevels;
    const occupied = this.patternHasData(pageIdx, patternIdx);
    const dataLevel = Math.max(inactive + 2, Math.min(15, Math.round(active * 0.75)));
    if (page.pending_pattern === patternIdx) return this.pulse ? active : pending;
    if (page.active_pattern === patternIdx) return this.pulse || !occupied ? active : dataLevel;
    if (!occupied) return inactive;
    const bars = Math.max(1, Math.ceil((pattern?.length_steps || 16) / 16));
    return bars > 1 ? Math.min(15, dataLevel + (bars - 1) * 2) : dataLevel;
  }

  deviceHasData(pageIdx) {
    if (pageIdx < 1 || pageIdx > 8) return false;
    const track = this.pages[pageIdx];
    if (track?.parameterLanes.some(Boolean)) return true;
    const patterns = track?.patterns;
    if (!Array.isArray(patterns)) return false;
    return patterns.some((pat, idx) => idx > 0 && (pat?.steps.some((s) => s?.on) || hasParameterSteps(pat)));
  }

  clearPattern(page, pattern, { notesOnly = false } = {}) {
    if (page < 1 || page > 8) return;
    const pg = this.pages[page];
    if (!pg || pattern < 1 || pattern > 8) return;
    const pat = pg.patterns[pattern];
    if (!pat) return;
    if (!notesOnly) pat.parameterSteps = laneSteps();
    pat.steps.forEach((_, idx) => this.clearStep(pat, idx, page, { skipAutoClear: true, patternIdx: pattern }));
    this.enqueueOctaveOverlay({ page, clearAll: true });
  }

  clearBar(page, pattern, bar) {
    if (page < 1 || page > 8) return;
    const pg = this.pages[page];
    if (!pg || pattern < 1 || pattern > 8) return;
    const pat = pg.patterns[pattern];
    if (!pat) return;
    const len = Math.max(1, pat.length_steps || 16);
    const bars = Math.max(1, Math.ceil(len / 16));
    const barIdx = clamp(bar || 0, 0, bars - 1);
    const start = barIdx * 16;
    for (let i = 0; i < 16 && (start + i) < pat.steps.length; i++) {
      for (const lane of pat.parameterSteps) delete lane[start + i];
      this.clearStep(pat, start + i, page, { skipAutoClear: true, patternIdx: pattern });
    }
    const hasDataInLength = pat.steps.slice(0, len).some((s) => s?.on);
    if (!hasDataInLength) {
      this.clearPattern(page, pattern, { notesOnly: true });
      return;
    }
    this.enqueueOctaveOverlay({ page, clearAll: true });
  }

  shiftPattern(page = this.currentPage, pattern = this.pages[this.currentPage]?.active_pattern || 1, opts = {}) {
    if (page < 1 || page > 8) return false;
    if (pattern < 1 || pattern > 8) return false;
    const pg = this.pages[page];
    if (!pg) return false;
    const pat = pg.patterns[pattern];
    if (!pat) return false;
    const len = Math.max(1, pat.length_steps || 16);
    if (!len) return false;
    const seqType = pg.sequencerType || "mono";
    const dxRaw = Number.isFinite(Number(opts.dx)) ? Math.round(Number(opts.dx)) : 0;
    const dyRaw = Number.isFinite(Number(opts.dy)) ? Math.round(Number(opts.dy)) : 0;
    const barRaw = Number.isFinite(Number(opts.bar)) ? Math.round(Number(opts.bar)) : null;
    const bars = Math.max(1, Math.ceil(len / 16));
    const barIdx = barRaw == null ? null : clamp(barRaw, 0, bars - 1);
    const barStart = barIdx == null ? 0 : barIdx * 16;
    const barLen = barIdx == null ? len : Math.max(0, Math.min(16, len - barStart));
    let changed = false;

    // shift horizontally (wrap within the active pattern length)
    if (dxRaw) {
      const span = barIdx == null ? len : barLen;
      if (span <= 0) return false;
      const norm = ((dxRaw % span) + span) % span;
      if (norm) {
        const nextSteps = pat.steps.slice();
        const start = barIdx == null ? 0 : barStart;
        for (let i = 0; i < span; i++) {
          const dest = start + ((i + norm) % span);
          nextSteps[dest] = pat.steps[start + i];
        }
        pat.steps = nextSteps;
        pat.parameterSteps = pat.parameterSteps.map((lane) => Object.fromEntries(
          Object.entries(lane).map(([key, value]) => {
            const index = Number(key);
            const destination = index >= start && index < start + span
              ? start + (index - start + norm) % span : index;
            return [destination, value];
          })
        ));
        changed = true;
      }
    }

    // shift vertically (wrap rows) except for CC sequencer
    if (dyRaw && seqType !== "cc") {
      const degreeDelta = -dyRaw; // up arrow = +degree
      const wrapDegree = (deg) => {
        const next = ((deg + degreeDelta) % 7 + 7) % 7;
        return clamp(next, 0, 6);
      };
      const start = barIdx == null ? 0 : barStart;
      const end = barIdx == null ? len : barStart + barLen;
      for (let i = start; i < end; i++) {
        const step = pat.steps[i];
        if (!step?.on) continue;
        if (step.octaveOrigins) {
          step.octaveOrigins = Object.fromEntries(
            Object.entries(step.octaveOrigins).map(([degree, origin]) => [wrapDegree(Number(degree)), origin])
          );
        }
        if (seqType === "poly" || seqType === "drum") {
          const notes = Array.isArray(step.notes) ? step.notes : [];
          const newNotes = notes.map((n) => wrapDegree(n));
          const newOctaves = {};
          const newMicros = {};
          if (step.noteOctaves && typeof step.noteOctaves === "object") {
            Object.entries(step.noteOctaves).forEach(([degRaw, oct]) => {
              const baseDeg = clamp(Math.round(Number(degRaw) || 0), 0, 6);
              const mapped = wrapDegree(baseDeg);
              newOctaves[mapped] = oct;
            });
          }
          if (step.noteMicros && typeof step.noteMicros === "object") {
            Object.entries(step.noteMicros).forEach(([degRaw, micro]) => {
              const baseDeg = clamp(Math.round(Number(degRaw) || 0), 0, 6);
              const mapped = wrapDegree(baseDeg);
              const nextMicro = this.clampMicro(micro);
              if (nextMicro) newMicros[mapped] = nextMicro;
            });
          }
          step.notes = newNotes;
          step.degree = newNotes[0] ?? wrapDegree(step.degree || 0);
          if (Array.isArray(step.accented)) {
            step.accented = step.accented.map((n) => wrapDegree(n));
          }
          step.noteOctaves = newOctaves;
          step.noteMicros = newMicros;
        } else {
          const nextDeg = wrapDegree(step.degree || 0);
          step.degree = nextDeg;
          step.notes = [nextDeg];
        }
      }
      changed = true;
    }

    if (changed) {
      this.enqueueOctaveOverlay({ page, clearAll: true });
      const overlays = this.octaveOverlaySnapshot?.();
      const pageOverlays = Array.isArray(overlays?.[page]) ? overlays[page] : [];
      pageOverlays.forEach((ov) => {
        if (!ov) return;
        this.enqueueOctaveOverlay({ page, x: ov.x, y: ov.y, rawY: ov.y, octave: ov.octave, delta: 0, silent: true });
      });
      this.heldStep = null;
      this.heldStepModified = false;
      this.heldStepPendingOff = false;
      this.keyHolds.clear();
      this.holdTimers.forEach((t) => clearTimeout(t));
      this.holdTimers.clear();
    }
    return changed;
  }

  resetTrackTrigPlayback(page) {
    delete this.trigPlayback[page];
    delete this.earlyParameterVisits[page];
    delete this.skipNextNote?.[page];
    delete this.skipNextMDNote[page];
    this.mdGlideValue[page] = null;
  }

  isLastTrigIteration(page, clockTick, trackTick, cycleTicks) {
    // The global bar can cut the track's final local iteration short.
    return !!this.pages[page].pending_pattern && 16 - clockTick % 16 <= cycleTicks - trackTick % cycleTicks;
  }

  trigNoteDegrees(step, type) {
    return (type === "poly" || type === "drum") && step.notes?.length ? step.notes : [step.degree || 0];
  }

  emitConditionalStep(midiEvents, { page, pattern, step, result, baseTick, swing,
    duration, early = false, alreadyScheduled = false }) {
    if (!result.passed || !step?.on) return;
    const track = this.pages[page];
    const type = track.sequencerType || "mono";
    const channel = clamp(this.midi[page]?.channel || 1, 1, 16);
    const mode = this.scale?.mode || "major";
    const transpose = (track.transpose || 0) + result.transpose;
    for (const degree of this.trigNoteDegrees(step, type)) {
      const offset = swing + this.getNoteMicroOffset(step, degree, type);
      if ((early && offset >= 0) || (alreadyScheduled && offset < 0)) continue;
      const tick = baseTick + (early ? offset : Math.max(0, offset));
      if (type === "cc") {
        midiEvents.push({
          type: "midi_cc", page, tick, chan: channel, delayMs: 0,
          cc: clamp(Math.round(track.ccNumber ?? DEFAULT_CC), 0, 127),
          value: clamp(Math.round(step.cc ?? 0), 0, 127)
        });
        continue;
      }
      const octave = this.getNoteOctave(step, degree);
      const accent = type === "poly" || type === "drum" ? !!step.accented?.includes(degree) : !!step.accent;
      let pitch;
      let chan = channel;
      let durMs = this.gateDurationMs(duration);
      if (type === "mdtonal") {
        const { ccChannel, ccNumber, noteNumber, noteChannel } = this.mdTrackConfig(page);
        const value = this.mdCCFromDegree(degree, transpose, octave, !!result.transpose);
        if (value == null) continue;
        midiEvents.push({ type: "midi_cc", page, tick, cc: ccNumber, value, delayMs: 0, chan: ccChannel });
        this.mdGlideValue[page] = value;
        pitch = noteNumber;
        chan = noteChannel;
        durMs = this.gateDurationMs(duration * 0.5);
      } else {
        pitch = type === "drum" ? this.getDrumPitch(track, degree, octave) + result.transpose
          : this.calcPitch(pattern.root || 0, mode, degree, octave) + transpose;
      }
      this.pushMidiNote(midiEvents, {
        type: "midi_note", page, tick, pitch: result.transpose ? clamp(pitch, 0, 127) : pitch,
        vel: accent ? 120 : 96, durMs, delayMs: 0, chan, accent, td3Slide: false
      });
    }
  }

  queueEarlyConditionalTrigs(midiEvents, parameterVisits, clockTick, baseTick, swingTicks, externalStepMs) {
    // Look ahead only for trigs whose first note falls before the next
    // boundary. The cached result also gates any notes due at that boundary.
    const upcoming = [];
    for (let page = 1; page <= 8; page++) {
      const track = this.pages[page];
      if (!track || track.sequencerStopped || (track.pending_pattern && clockTick % 16 === 0)) continue;
      const stopTick = this.pendingStopTick[page];
      if (track.pendingStop === true && (stopTick == null ? clockTick % 16 === 0 : clockTick >= stopTick)) continue;
      const pattern = track.patterns[track.active_pattern];
      const length = Math.max(1, pattern.length_steps);
      const scale = Math.max(1, Math.round(pattern.time_scale || 1));
      const offset = this.pageTicks[page];
      if (offset % scale !== 0) continue;
      const pos = (offset / scale) % length;
      const step = pattern.steps[pos];
      if (!step?.trig || !step.on) continue;
      const type = track.sequencerType || "mono";
      const swing = pos % 2 ? swingTicks : 0;
      const earliest = swing + Math.min(...this.trigNoteDegrees(step, type)
        .map((degree) => this.getNoteMicroOffset(step, degree, type)));
      if (earliest < 0) upcoming.push({ page, track, pattern, length, scale, offset, pos, step, swing, earliest });
    }
    upcoming.sort((a, b) => a.earliest - b.earliest || a.page - b.page);
    for (const { page, track, pattern, length, scale, offset, pos, step, swing, earliest } of upcoming) {
      const cycleTicks = length * scale;
      const last = this.isLastTrigIteration(page, clockTick, offset, cycleTicks);
      const result = this.visitTrig(page, pattern, pos, offset, cycleTicks, last);
      this.trigPlayback[page].early = { pattern, offset, pos, rule: step.trig, step: structuredClone(step), result };
      if (!result.passed) continue;
      const duration = externalStepMs ? externalStepMs * scale : this.stepDurationMs(scale);
      const firstEvent = midiEvents.length;
      this.emitConditionalStep(midiEvents, { page, pattern, step, result, baseTick, swing, duration, early: true });
      const visit = track.parameterLanes.some(Boolean) ? {
          type: "parameter_step", page, pattern: track.active_pattern, step: pos, length,
          hasNote: track.sequencerType !== "cc", tick: baseTick + earliest, baseTick,
          stepTicks: TICKS_PER_STEP_INT * scale, swingTicks
        } : null;
      this.linkParameterVisit(visit, midiEvents, firstEvent, baseTick);
      if (visit) parameterVisits.push(visit);
    }
  }

  linkParameterVisit(visit, midiEvents, firstEvent, baseTick) {
    let firstNote = null;
    for (let i = firstEvent; i < midiEvents.length; i++) {
      const event = midiEvents[i];
      if (event.type !== "midi_note") continue;
      event.triggerTick = baseTick;
      const delayMs = event.delayMs || 0;
      if (!firstNote || event.tick < firstNote.tick || (event.tick === firstNote.tick && delayMs < firstNote.delayMs)) {
        firstNote = { tick: event.tick, delayMs };
      }
    }
    if (firstNote && visit) {
      visit.tick = firstNote.tick;
      visit.offsetMs = firstNote.delayMs;
    }
    return firstNote != null;
  }

  visitLauncherParameters(parameterVisits, midiEvents, step, offset, baseTick, swingTicks, early = false) {
    this.launcherParameters.forEach((track, index) => {
      if (!track.parameterLanes[0]) return;
      const page = LAUNCHER_PARAMETER_PAGE + index;
      if (this.earlyLauncherVisits[index] === baseTick) return;
      const pattern = track.patterns[1];
      let note;
      if (track.parameterDevice.adapter === "midi" && track.route.outId && pattern.parameterSteps[0][step]?.lock != null) {
        for (const event of midiEvents) {
          if (event.type !== "midi_note" || event.triggerTick !== baseTick ||
              this.midi[event.page]?.outId !== track.route.outId || event.chan !== track.route.channel) continue;
          if (!note || event.tick < note.tick || (event.tick === note.tick && (event.delayMs || 0) < (note.delayMs || 0))) note = event;
        }
      }
      if (early && !note) return;
      if (early) this.earlyLauncherVisits[index] = baseTick;
      const result = this.visitTrig(page, pattern, step, offset, LAUNCHER_PARAMETER_LENGTH);
      if (!result.passed) return;
      parameterVisits.push({
        type: "parameter_step", page, pattern: 1, step, length: LAUNCHER_PARAMETER_LENGTH, hasNote: false,
        tick: note?.tick ?? baseTick + (step % 2 ? swingTicks : 0), baseTick, stepTicks: TICKS_PER_STEP_INT, swingTicks,
        ...(note && { pairedPage: note.page, offsetMs: note.delayMs || 0 })
      });
    });
  }

  tick(follow = false, externalStepMs = null, transportTick = null) {
    const barChanges = [];
    const barPlayheadChanges = [];
    const midiEvents = [];
    const parameterVisits = [];
    let parameterContextChanged = false;
    this.gatePadMs = externalStepMs ? this.externalGatePadMs : 0;
    this.lastTickTime = Date.now();
    const currentTick = this.tickCount; // use pre-increment tick for alignment
    const baseTickExt = Number.isFinite(transportTick) ? transportTick : (this.tickCount * TICKS_PER_STEP_EXT);
    const baseTick = extToIntTick(baseTickExt);
    this.pulse = (currentTick % 4) === 0; // pulse on quarter notes (assuming 1/16 ticks)
    const isGlobalBarBoundary = (currentTick % 16) === 0;
    const patternSwitches = [];
    const changedTracks = new Set();
    const swingAmount = Math.max(0, Math.min(0.5, ((this.swing || 50) - 50) / 60));
    const swingTicks = Math.round(TICKS_PER_STEP_INT * swingAmount);
    const launcherStep = currentTick % LAUNCHER_PARAMETER_LENGTH;
    this.playheads[0] = launcherStep;
    if (this.launcherTrigTicks === 0) this.launcherTrigTicks = currentTick;
    for (let p = 1; p <= 8; p++) {
      const page = this.pages[p];
      if (!page) continue;

      // apply pending pattern/mute at bar boundary before processing steps
      if (page.pending_pattern && (isGlobalBarBoundary || (this.pendingPatternTick[p] != null && currentTick >= this.pendingPatternTick[p]))) {
        const nextPat = page.patterns[page.pending_pattern];
        if (nextPat) {
          page.active_pattern = page.pending_pattern;
          parameterContextChanged = true;
          changedTracks.add(p);
          page.pending_pattern = null;
          this.pendingPatternTick[p] = null;
          page.patterns[page.active_pattern].barView = 0;
          this.playheads[p] = 0;
          this.pageTicks[p] = 0;
          this.pageTickPos[p] = -1;
          this.resetTrackTrigPlayback(p);
          patternSwitches.push({ page: p, active: page.active_pattern });
          barChanges.push({ page: p, pattern: page.active_pattern, bar: 0 });
        }
      }
      if (page.pendingStop != null) {
        const targetTick = this.pendingStopTick[p];
        const shouldApplyStop = (targetTick == null && isGlobalBarBoundary) || (targetTick != null && currentTick >= targetTick);
        if (shouldApplyStop) {
          const targetStop = !!page.pendingStop;
          if (targetStop && !this.deviceHasData(p)) {
            page.pendingStop = null;
            this.pendingStopTick[p] = null;
          } else {
            page.sequencerStopped = targetStop;
            parameterContextChanged = true;
            changedTracks.add(p);
            page.pendingStop = null;
            this.pendingStopTick[p] = null;
            if (!page.sequencerStopped) {
              this.pageTicks[p] = 0;
              this.pageTickPos[p] = -1;
              this.playheads[p] = 0;
              this.resetTrackTrigPlayback(p);
            }
          }
        }
      }

      const pat = page.patterns[page.active_pattern];
      if (!pat) continue;
      if (page.sequencerStopped) {
        continue; // skip processing while stopped; playhead stays parked
      }
      const scaleFactor = Math.max(1, Math.round(pat.time_scale || 1));
      const currentTicks = this.pageTicks[p] || 0;
      const len = Math.max(1, pat.length_steps);
      const stepPos = Math.floor(currentTicks / scaleFactor) % len;
      const prevPos = this.pageTickPos[p] ?? -1;
      const canWrapSlide = prevPos === (len - 1);
      this.pageTicks[p] = currentTicks + 1;
      const stepChanged = prevPos !== stepPos;
      const singleStepLoop = len === 1 && currentTicks % scaleFactor === 0;
      const programmedStep = pat.steps[stepPos];
      if (!stepChanged && !singleStepLoop) continue;
      const playback = this.trigPlayback[p];
      const early = playback?.early?.pattern === pat && playback.early.offset === currentTicks
        && playback.early.pos === stepPos
        ? playback.early : null;
      if (playback?.early) delete playback.early;
      const conditional = !!(programmedStep?.trig || early);
      const cycleTicks = len * scaleFactor;
      const last = this.isLastTrigIteration(p, currentTick, currentTicks, cycleTicks);
      const result = early?.result ?? this.visitTrig(p, pat, stepPos, currentTicks, cycleTicks, last);
      this.recordTrigIndicator(p, pat, stepPos, currentTicks, cycleTicks, early?.rule ?? programmedStep?.trig, result);
      const earlyParameter = this.earlyParameterVisits[p];
      if (earlyParameter) delete this.earlyParameterVisits[p];
      const parameterAlreadyVisited = earlyParameter?.pattern === page.active_pattern && earlyParameter.baseTick === baseTick;
      let parameterVisit;
      if (result.passed && !early && !parameterAlreadyVisited && page.parameterLanes.some(Boolean)) {
        parameterVisit = {
          type: "parameter_step", page: p, pattern: page.active_pattern, step: stepPos, length: len,
          hasNote: (stepChanged || conditional) && page.sequencerType !== "cc" && !!programmedStep?.on,
          tick: baseTick + (stepPos % 2 ? swingTicks : 0), baseTick, stepTicks: TICKS_PER_STEP_INT * scaleFactor,
          swingTicks, firstStepTicks: (scaleFactor - currentTicks % scaleFactor) * TICKS_PER_STEP_INT
        };
        parameterVisits.push(parameterVisit);
      }
      if (!stepChanged && !conditional) continue;
      const currentBar = Math.floor(stepPos / 16);
      const prevBar = prevPos >= 0 ? Math.floor(prevPos / 16) : null;
      if (prevBar == null || currentBar !== prevBar) {
        barPlayheadChanges.push({ page: p, pattern: page.active_pattern, bar: currentBar });
      }
      this.pageTickPos[p] = stepPos;
      this.playheads[p] = stepPos;
      const pos = stepPos;
      const next = pat.steps[(pos + 1) % len];
      const previous = pat.steps[(pos - 1 + len) % len];
      // A conditional boundary starts its own note. An earlier gate or glide
      // cannot play or consume a trig before the condition has been evaluated.
      const nextStep = !next?.trig && next;
      const prevStep = !previous?.trig && !conditional && previous;
      const step = next?.trig
        ? { ...programmedStep, slide: false, mdSlide: false, chain: false, tie: false, noteSlides: {} }
        : programmedStep;
      const seqTypePlay = page.sequencerType || "mono";
      const skipCurrentStep = this.skipNextNote?.[p] === pos;
      const skipMdNote = seqTypePlay === "mdtonal" && this.skipNextMDNote[p] === pos;
      if (parameterVisit && (skipCurrentStep || skipMdNote) && !conditional) parameterVisit.hasNote = false;
      if (skipCurrentStep) delete this.skipNextNote[p];
      if (skipMdNote) delete this.skipNextMDNote[p];
      const baseDur = externalStepMs ? (externalStepMs * scaleFactor) : this.stepDurationMs(scaleFactor);
      const swingOffsetTicks = pos % 2 === 1 ? swingTicks : 0;
      const chan = clamp(this.midi[p]?.channel || 1, 1, 16);
      const firstCurrentEvent = midiEvents.length;
      if (conditional) {
        this.emitConditionalStep(midiEvents, {
          page: p, pattern: pat, step: early?.step ?? programmedStep, result, baseTick, swing: swingOffsetTicks,
          duration: baseDur, alreadyScheduled: !!early
        });
      } else if (!skipCurrentStep) {
        if (seqTypePlay === "mdtonal") {
          if (step?.on) {
            const trackCfg = this.mdTrackConfig(p);
            const pageTranspose = page.transpose || 0;
            const value = this.mdCCFromDegree(step.degree || 0, pageTranspose, step.octave || 0);
            const microOffset = this.getNoteMicroOffset(step, step.degree || 0, seqTypePlay);
            const eventTick = baseTick + swingOffsetTicks + microOffset;
            const emit = microOffset >= 0;
            const delayMs = 0;
            if (value != null) {
              const slideActive = step.mdSlide && nextStep?.on;
              if (slideActive) {
                const nextValue = this.mdCCFromDegree(nextStep.degree || 0, pageTranspose, nextStep.octave || 0);
                const fromVal = value;
                const targetVal = nextValue != null ? nextValue : value;
                // ensure the first slide step sets its own pitch immediately
                if (emit) {
                  midiEvents.push({
                    type: "midi_cc",
                    page: p,
                    tick: eventTick,
                    cc: trackCfg.ccNumber,
                    value: fromVal,
                    delayMs,
                    chan: trackCfg.ccChannel
                  });
                }
                this.mdGlideValue[p] = fromVal;
                const glideEvents = this.mdGlide(p, fromVal, targetVal, baseDur, this.mdBaseSweep);
                if (emit) {
                  glideEvents.forEach((ev) => {
                    midiEvents.push({
                      type: "midi_cc",
                      page: p,
                      tick: eventTick,
                      cc: trackCfg.ccNumber,
                      value: ev.value,
                      delayMs: ev.delay,
                      chan: trackCfg.ccChannel
                    });
                  });
                }
                this.skipNextMDNote = this.skipNextMDNote || {};
                this.skipNextMDNote[p] = (pos + 1) % len;
              } else {
                if (emit) {
                  midiEvents.push({
                    type: "midi_cc",
                    page: p,
                    tick: eventTick,
                    cc: trackCfg.ccNumber,
                    value,
                    delayMs,
                    chan: trackCfg.ccChannel
                  });
                }
                this.mdGlideValue[p] = value;
              }
              if (!skipMdNote) {
                const noteDur = this.gateDurationMs(baseDur * 0.5);
                if (emit) {
                  this.pushMidiNote(midiEvents, {
                    type: "midi_note",
                    page: p,
                    tick: eventTick,
                    pitch: trackCfg.noteNumber,
                    vel: step.accent ? 120 : 96,
                    durMs: noteDur,
                    delayMs,
                    chan: trackCfg.noteChannel,
                    accent: !!step.accent,
                    td3Slide: false
                  });
                }
              }
            }
          }
        } else if (seqTypePlay === "cc") {
          if (step?.on) {
            const chan = clamp(this.midi[p]?.channel || 1, 1, 16);
            const ccNum = clamp(Math.round(page.ccNumber ?? DEFAULT_CC), 0, 127);
            const value = clamp(Math.round(step.cc ?? 0), 0, 127);
            const microOffset = this.getNoteMicroOffset(step, step.degree || 0, seqTypePlay);
            const eventTick = baseTick + swingOffsetTicks + microOffset;
            const emit = microOffset >= 0;
            if (emit) {
              midiEvents.push({ type: "midi_cc", page: p, tick: eventTick, cc: ccNum, value, delayMs: 0, chan });
            }
          }
        } else if (step?.on) {
          // Note duration should stay at base 16th regardless of pattern time scale
          {
            const degrees = (seqTypePlay === "poly" || seqTypePlay === "drum") && Array.isArray(step.notes) && step.notes.length
              ? step.notes
              : [step.degree || 0];
            const mode = (this.scale && this.scale.mode) || "major";
            if (seqTypePlay === "mono") {
              // DO NOT CHANGE LOGIC: TD-3 slide playback behavior depends on this exact block.
              const pageTranspose = this.pages[p].transpose || 0;
              const pitchCur = this.calcPitch(pat.root || 0, mode, step.degree || 0, step.octave || 0) + pageTranspose;
              const lastStep = pos === 0 ? prevStep : null;
              const wrapSlidesHere = pos === 0 && canWrapSlide && lastStep?.on && lastStep.slide
                && (this.calcPitch(pat.root || 0, mode, lastStep.degree || 0, lastStep.octave || 0) + pageTranspose) === pitchCur;
              const prevSlidesHere = (pos > 0 && prevStep?.on && (prevStep?.slide || prevStep?.chain)) || wrapSlidesHere;
              const isSlideStart = step.slide || step.chain;
              const chainLen = step.chain ? this.slideChainLength(pat, pos, { seqType: "mono", stopAtTrig: true }) : (step.slide ? 2 : 1);
              const noteVel = step.accent ? 120 : 96;
              const microOffset = this.getNoteMicroOffset(step, step.degree || 0, seqTypePlay);
              const eventTick = baseTick + swingOffsetTicks + microOffset;
              const emit = microOffset >= 0;
              if (prevSlidesHere) {
                const pitchPrev = this.calcPitch(pat.root || 0, mode, prevStep.degree || 0, prevStep.octave || 0) + pageTranspose;
                const samePitch = pitchPrev === pitchCur;
                if (samePitch) {
                  if (parameterVisit) parameterVisit.hasNote = false;
                  continue; // already held by previous slide gate
                }
                if (!step.slide && !step.chain) {
                  const durMs = this.gateDurationMs(baseDur); // slide ended; play target at normal length
                  if (emit) {
                    this.pushMidiNote(midiEvents, {
                      type: "midi_note",
                      page: p,
                      tick: eventTick,
                      pitch: pitchCur,
                      vel: noteVel,
                      durMs,
                      delayMs: 0,
                      chan,
                      accent: !!step.accent,
                      td3Slide: false
                    });
                  }
                  continue;
                }
                // Trim by swing/epsilon plus a small margin so the slide gate doesn't run past the following note.
                const chainDurMs = baseDur * Math.max(1, chainLen);
                const durMs = step.chain
                  ? Math.max(1, Math.round(chainDurMs - this.noteOffEpsilonMs))
                  : (() => {
                      const slidePad = this.monoSlidePad || 0;
                      const gatedChainMs = this.applyGateLength(chainDurMs);
                      const padMs = this.noteOffEpsilonMs + Math.round(gatedChainMs * slidePad);
                      return Math.max(1, Math.round(gatedChainMs - padMs));
                    })();
                if (emit) {
                  this.pushMidiNote(midiEvents, {
                    type: "midi_note",
                    page: p,
                    tick: eventTick,
                    pitch: pitchCur,
                    vel: noteVel,
                    durMs,
                    delayMs: 0,
                    chan,
                    accent: !!step.accent,
                    td3Slide: !!step.slide || !!step.chain
                  });
                }
                continue;
              }
              if (isSlideStart) {
                const chainDurMs = baseDur * Math.max(1, chainLen);
                const durMs = step.chain
                  ? Math.max(1, Math.round(chainDurMs - this.noteOffEpsilonMs))
                  : (() => {
                      const slidePad = this.monoSlidePad || 0;
                      const gatedChainMs = this.applyGateLength(chainDurMs);
                      const padMs = this.noteOffEpsilonMs + Math.round(gatedChainMs * slidePad);
                      return Math.max(1, Math.round(gatedChainMs - padMs));
                    })(); // hold through the chain without overshooting
                if (emit) {
                  this.pushMidiNote(midiEvents, {
                    type: "midi_note",
                    page: p,
                    tick: eventTick,
                    pitch: pitchCur,
                    vel: noteVel,
                    durMs,
                    delayMs: 0,
                    chan,
                    accent: !!step.accent,
                    td3Slide: !!step.slide || !!step.chain
                  });
                }
                continue;
              }
              if (step.tie) {
                const durMs = this.gateDurationMs(baseDur * 2); // tie adds one step
                if (emit) {
                  this.pushMidiNote(midiEvents, {
                    type: "midi_note",
                    page: p,
                    tick: eventTick,
                    pitch: pitchCur,
                    vel: noteVel,
                    durMs,
                    delayMs: 0,
                    chan,
                    accent: !!step.accent,
                    td3Slide: false
                  });
                }
                this.skipNextNote = this.skipNextNote || {};
                this.skipNextNote[p] = (pos + 1) % len;
                continue;
              }
            }
            let heldNotes = 0;
            degrees.forEach((deg) => {
              if (seqTypePlay === "poly") {
                const octave = this.getNoteOctave(step, deg);
                const lastStep = pos === 0 ? prevStep : null;
                const wrapSlidesHere = pos === 0 && canWrapSlide && lastStep?.on && this.hasPolyNoteSlide(lastStep, deg)
                  && Array.isArray(lastStep.notes) && lastStep.notes.includes(deg)
                  && this.getNoteOctave(lastStep, deg) === octave;
                const prevSlidesHere = (prevStep?.on && this.hasPolyNoteSlide(prevStep, deg)
                  && Array.isArray(prevStep.notes) && prevStep.notes.includes(deg)
                  && this.getNoteOctave(prevStep, deg) === octave) || wrapSlidesHere;
                if (prevSlidesHere) {
                  heldNotes++;
                  return;
                }
                const pageTranspose = this.pages[p].transpose || 0;
                const pitch = this.calcPitch(pat.root || 0, mode, deg || 0, octave) + pageTranspose;
                const microOffset = this.getNoteMicroOffset(step, deg, seqTypePlay);
                const eventTick = baseTick + swingOffsetTicks + microOffset;
                const emit = microOffset >= 0;
                const hasChain = this.hasPolyNoteSlide(step, deg);
                const chainLen = hasChain ? this.slideChainLength(pat, pos, { seqType: "poly", degree: deg, stopAtTrig: true }) : 1;
                const chainDurMs = baseDur * Math.max(1, chainLen);
                const durMs = hasChain
                  ? Math.max(1, Math.round(chainDurMs - this.noteOffEpsilonMs))
                  : this.gateDurationMs(baseDur);
                const noteVel = Array.isArray(step.accented) && step.accented.includes(deg) ? 120 : 96;
                if (emit) {
                  this.pushMidiNote(midiEvents, {
                    type: "midi_note",
                    page: p,
                    tick: eventTick,
                    pitch,
                    vel: noteVel,
                    durMs,
                    delayMs: 0,
                    chan,
                    accent: noteVel >= 120,
                    td3Slide: false
                  });
                }
                return;
              }
              let pitch;
              if (seqTypePlay === "drum") {
                const drumOct = this.getNoteOctave(step, deg);
                pitch = this.getDrumPitch(page, deg, drumOct);
              } else {
                const pageTranspose = this.pages[p].transpose || 0;
                const octave = this.getNoteOctave(step, deg || 0);
                pitch = this.calcPitch(pat.root || 0, mode, deg || 0, octave) + pageTranspose;
              }
              const microOffset = this.getNoteMicroOffset(step, deg, seqTypePlay);
              const eventTick = baseTick + swingOffsetTicks + microOffset;
              const emit = microOffset >= 0;
              const durMs = this.gateDurationMs(baseDur); // default one step with slight shorten
              const noteVel = seqTypePlay === "mono"
                ? (step.accent ? 120 : 96)
                : (Array.isArray(step.accented) && step.accented.includes(deg) ? 120 : 96);
              if (emit) {
                this.pushMidiNote(midiEvents, {
                  type: "midi_note",
                  page: p,
                  tick: eventTick,
                  pitch,
                  vel: noteVel,
                  durMs,
                  delayMs: 0,
                  chan,
                  accent: noteVel >= 120,
                  td3Slide: false
                });
              }
            });
            if (parameterVisit && heldNotes === degrees.length) parameterVisit.hasNote = false;
          }
        }
      }
      this.linkParameterVisit(parameterVisit, midiEvents, firstCurrentEvent, baseTick);
      const firstUpcomingEvent = midiEvents.length;
      const nextPos = (pos + 1) % len;
      const upcoming = pat.steps[nextPos];
      const following = pat.steps[(nextPos + 1) % len];
      const nextStepObj = !upcoming?.trig && following?.trig
        ? { ...upcoming, slide: false, mdSlide: false, chain: false, tie: false, noteSlides: {} }
        : upcoming;
      const nextSwingOffsetTicks = nextPos % 2 === 1 ? swingTicks : 0;
      const nextBaseTick = baseTick + TICKS_PER_STEP_INT;
      if (nextStepObj?.on && !nextStepObj.trig) {
        if (seqTypePlay === "mdtonal") {
          if (!(this.skipNextMDNote && this.skipNextMDNote[p] === nextPos)) {
            const trackCfg = this.mdTrackConfig(p);
            const pageTranspose = this.pages[p]?.transpose || 0;
            const value = this.mdCCFromDegree(nextStepObj.degree || 0, pageTranspose, nextStepObj.octave || 0);
            const microOffset = this.getNoteMicroOffset(nextStepObj, nextStepObj.degree || 0, seqTypePlay);
            if (microOffset < 0 && value != null) {
              const eventTick = nextBaseTick + nextSwingOffsetTicks + microOffset;
              const slideActive = nextStepObj.mdSlide && pat.steps[(nextPos + 1) % len]?.on;
              if (slideActive) {
                const nextValue = this.mdCCFromDegree(pat.steps[(nextPos + 1) % len]?.degree || 0, pageTranspose, pat.steps[(nextPos + 1) % len]?.octave || 0);
                const fromVal = value;
                const targetVal = nextValue != null ? nextValue : value;
                midiEvents.push({
                  type: "midi_cc",
                  page: p,
                  tick: eventTick,
                  cc: trackCfg.ccNumber,
                  value: fromVal,
                  delayMs: 0,
                  chan: trackCfg.ccChannel
                });
                const glideEvents = this.mdGlide(p, fromVal, targetVal, baseDur, this.mdBaseSweep);
                glideEvents.forEach((ev) => {
                  midiEvents.push({
                    type: "midi_cc",
                    page: p,
                    tick: eventTick,
                    cc: trackCfg.ccNumber,
                    value: ev.value,
                    delayMs: ev.delay,
                    chan: trackCfg.ccChannel
                  });
                });
              } else {
                midiEvents.push({
                  type: "midi_cc",
                  page: p,
                  tick: eventTick,
                  cc: trackCfg.ccNumber,
                  value,
                  delayMs: 0,
                  chan: trackCfg.ccChannel
                });
              }
              const noteDur = this.gateDurationMs(baseDur * 0.5);
              this.pushMidiNote(midiEvents, {
                type: "midi_note",
                page: p,
                tick: eventTick,
                pitch: trackCfg.noteNumber,
                vel: nextStepObj.accent ? 120 : 96,
                durMs: noteDur,
                delayMs: 0,
                chan: trackCfg.noteChannel,
                accent: !!nextStepObj.accent,
                td3Slide: false
              });
            }
          }
        } else if (seqTypePlay === "cc") {
          const microOffset = this.getNoteMicroOffset(nextStepObj, nextStepObj.degree || 0, seqTypePlay);
          if (microOffset < 0) {
            const eventTick = nextBaseTick + nextSwingOffsetTicks + microOffset;
            const chan = clamp(this.midi[p]?.channel || 1, 1, 16);
            const ccNum = clamp(Math.round(page.ccNumber ?? DEFAULT_CC), 0, 127);
            const value = clamp(Math.round(nextStepObj.cc ?? 0), 0, 127);
            midiEvents.push({ type: "midi_cc", page: p, tick: eventTick, cc: ccNum, value, delayMs: 0, chan });
          }
        } else {
            const degrees = (seqTypePlay === "poly" || seqTypePlay === "drum") && Array.isArray(nextStepObj.notes) && nextStepObj.notes.length
              ? nextStepObj.notes
              : [nextStepObj.degree || 0];
            const mode = (this.scale && this.scale.mode) || "major";
          if (seqTypePlay === "mono") {
            const pageTranspose = this.pages[p].transpose || 0;
            const pitchCur = this.calcPitch(pat.root || 0, mode, nextStepObj.degree || 0, nextStepObj.octave || 0) + pageTranspose;
            const wrapSlidesHere = nextPos === 0 && pos === (len - 1) && step?.on && step.slide
              && (this.calcPitch(pat.root || 0, mode, step.degree || 0, step.octave || 0) + pageTranspose) === pitchCur;
            const prevSlidesHere = (nextPos > 0 && step?.on && (step?.slide || step?.chain)) || wrapSlidesHere;
            const isSlideStart = nextStepObj.slide || nextStepObj.chain;
            const chainLen = nextStepObj.chain ? this.slideChainLength(pat, nextPos, { seqType: "mono", stopAtTrig: true }) : (nextStepObj.slide ? 2 : 1);
            const noteVel = nextStepObj.accent ? 120 : 96;
            const microOffset = this.getNoteMicroOffset(nextStepObj, nextStepObj.degree || 0, seqTypePlay);
            if (microOffset < 0 && !(this.skipNextNote && this.skipNextNote[p] === nextPos)) {
              const eventTick = nextBaseTick + nextSwingOffsetTicks + microOffset;
              if (prevSlidesHere) {
                const pitchPrev = this.calcPitch(pat.root || 0, mode, step.degree || 0, step.octave || 0) + pageTranspose;
                const samePitch = pitchPrev === pitchCur;
                if (samePitch) {
                  // held by previous slide gate
                } else if (!nextStepObj.slide && !nextStepObj.chain) {
                  const durMs = this.gateDurationMs(baseDur);
                  this.pushMidiNote(midiEvents, {
                    type: "midi_note",
                    page: p,
                    tick: eventTick,
                    pitch: pitchCur,
                    vel: noteVel,
                    durMs,
                    delayMs: 0,
                    chan,
                    accent: !!nextStepObj.accent,
                    td3Slide: false
                  });
                } else {
                  const chainDurMs = baseDur * Math.max(1, chainLen);
                  const durMs = nextStepObj.chain
                    ? Math.max(1, Math.round(chainDurMs - this.noteOffEpsilonMs))
                    : (() => {
                        const slidePad = this.monoSlidePad || 0;
                        const gatedChainMs = this.applyGateLength(chainDurMs);
                        const padMs = this.noteOffEpsilonMs + Math.round(gatedChainMs * slidePad);
                        return Math.max(1, Math.round(gatedChainMs - padMs));
                      })();
                  this.pushMidiNote(midiEvents, {
                    type: "midi_note",
                    page: p,
                    tick: eventTick,
                    pitch: pitchCur,
                    vel: noteVel,
                    durMs,
                    delayMs: 0,
                    chan,
                    accent: !!nextStepObj.accent,
                    td3Slide: !!nextStepObj.slide || !!nextStepObj.chain
                  });
                }
              } else if (isSlideStart) {
                const chainDurMs = baseDur * Math.max(1, chainLen);
                const durMs = nextStepObj.chain
                  ? Math.max(1, Math.round(chainDurMs - this.noteOffEpsilonMs))
                  : (() => {
                      const slidePad = this.monoSlidePad || 0;
                      const gatedChainMs = this.applyGateLength(chainDurMs);
                      const padMs = this.noteOffEpsilonMs + Math.round(gatedChainMs * slidePad);
                      return Math.max(1, Math.round(gatedChainMs - padMs));
                    })();
                this.pushMidiNote(midiEvents, {
                  type: "midi_note",
                  page: p,
                  tick: eventTick,
                  pitch: pitchCur,
                  vel: noteVel,
                  durMs,
                  delayMs: 0,
                  chan,
                  accent: !!nextStepObj.accent,
                  td3Slide: !!nextStepObj.slide || !!nextStepObj.chain
                });
              } else if (nextStepObj.tie) {
                const durMs = this.gateDurationMs(baseDur * 2);
                this.pushMidiNote(midiEvents, {
                  type: "midi_note",
                  page: p,
                  tick: eventTick,
                  pitch: pitchCur,
                  vel: noteVel,
                  durMs,
                  delayMs: 0,
                  chan,
                  accent: !!nextStepObj.accent,
                  td3Slide: false
                });
              } else {
                const durMs = this.gateDurationMs(baseDur);
                this.pushMidiNote(midiEvents, {
                  type: "midi_note",
                  page: p,
                  tick: eventTick,
                  pitch: pitchCur,
                  vel: noteVel,
                  durMs,
                  delayMs: 0,
                  chan,
                  accent: !!nextStepObj.accent,
                  td3Slide: false
                });
              }
            }
          } else {
            degrees.forEach((deg) => {
              const microOffset = this.getNoteMicroOffset(nextStepObj, deg, seqTypePlay);
              if (microOffset >= 0) return;
              if (seqTypePlay === "poly") {
                const octave = this.getNoteOctave(nextStepObj, deg);
                const prevSlidesHere = step?.on && this.hasPolyNoteSlide(step, deg)
                  && Array.isArray(step.notes) && step.notes.includes(deg)
                  && this.getNoteOctave(step, deg) === octave;
                if (prevSlidesHere) return;
                const eventTick = nextBaseTick + nextSwingOffsetTicks + microOffset;
                const pageTranspose = this.pages[p].transpose || 0;
                const pitch = this.calcPitch(pat.root || 0, mode, deg || 0, octave) + pageTranspose;
                const hasChain = this.hasPolyNoteSlide(nextStepObj, deg);
                const chainLen = hasChain ? this.slideChainLength(pat, nextPos, { seqType: "poly", degree: deg, stopAtTrig: true }) : 1;
                const chainDurMs = baseDur * Math.max(1, chainLen);
                const durMs = hasChain
                  ? Math.max(1, Math.round(chainDurMs - this.noteOffEpsilonMs))
                  : this.gateDurationMs(baseDur);
                const noteVel = Array.isArray(nextStepObj.accented) && nextStepObj.accented.includes(deg) ? 120 : 96;
                this.pushMidiNote(midiEvents, {
                  type: "midi_note",
                  page: p,
                  tick: eventTick,
                  pitch,
                  vel: noteVel,
                  durMs,
                  delayMs: 0,
                  chan,
                  accent: noteVel >= 120,
                  td3Slide: false
                });
                return;
              }
              const eventTick = nextBaseTick + nextSwingOffsetTicks + microOffset;
              let pitch;
              if (seqTypePlay === "drum") {
                const drumOct = this.getNoteOctave(nextStepObj, deg);
                pitch = this.getDrumPitch(page, deg, drumOct);
              } else {
                const pageTranspose = this.pages[p].transpose || 0;
                const octave = this.getNoteOctave(nextStepObj, deg || 0);
                pitch = this.calcPitch(pat.root || 0, mode, deg || 0, octave) + pageTranspose;
              }
              const durMs = this.gateDurationMs(baseDur);
              const noteVel = seqTypePlay === "mono"
                ? (nextStepObj.accent ? 120 : 96)
                : (Array.isArray(nextStepObj.accented) && nextStepObj.accented.includes(deg) ? 120 : 96);
              this.pushMidiNote(midiEvents, {
                type: "midi_note",
                page: p,
                tick: eventTick,
                pitch,
                vel: noteVel,
                durMs,
                delayMs: 0,
                chan,
                accent: noteVel >= 120,
                td3Slide: false
              });
            });
          }
        }
      }
      if (midiEvents.length > firstUpcomingEvent) {
        const stepTicks = TICKS_PER_STEP_INT * scaleFactor;
        const visit = page.parameterLanes.some(Boolean) ? {
          type: "parameter_step", page: p, pattern: page.active_pattern, step: nextPos, length: len,
          hasNote: true, tick: nextBaseTick + nextSwingOffsetTicks, baseTick: baseTick + stepTicks,
          stepTicks, swingTicks
        } : null;
        if (this.linkParameterVisit(visit, midiEvents, firstUpcomingEvent, baseTick + stepTicks) && visit) {
          this.earlyParameterVisits[p] = visit;
          parameterVisits.push(visit);
        }
      }
      // pattern/mute changes handled before step processing for tighter LED alignment
    }
    this.visitLauncherParameters(parameterVisits, midiEvents, launcherStep, this.launcherTrigTicks, baseTick, swingTicks);
    this.queueEarlyConditionalTrigs(midiEvents, parameterVisits, (currentTick + 1) % 1024,
      baseTick + TICKS_PER_STEP_INT, swingTicks, externalStepMs);
    this.visitLauncherParameters(parameterVisits, midiEvents, (launcherStep + 1) % LAUNCHER_PARAMETER_LENGTH,
      this.launcherTrigTicks + 1, baseTick + TICKS_PER_STEP_INT, swingTicks, true);
    this.launcherTrigTicks++;
    this.tickCount = (this.tickCount + 1) % 1024;
    if (follow) {
      barChanges.push(...this.applyFollowToPlayhead());
    }
    const ledFrame = this.deferStepPresentation ? null : this.renderLED();
    return { midiEvents, parameterVisits, parameterContextChanged, changedTracks: [...changedTracks], ledFrame, patternSwitches, barChanges, barPlayheadChanges };
  }

  applyFollowToPlayhead() {
    const changes = [];
    const page = this.pages[this.currentPage];
    if (!page || page.sequencerStopped) return changes;
    const pat = page.patterns[page.active_pattern];
    if (!pat) return changes;
    const len = Math.max(1, pat.length_steps || 16);
    const bars = Math.max(1, Math.ceil(len / 16));
    const pos = (this.playheads[this.currentPage] ?? 0) % len;
    const bar = Math.min(bars - 1, Math.floor(pos / 16));
    if (pat.barView !== bar) {
      pat.barView = bar;
      changes.push({ page: this.currentPage, pattern: page.active_pattern, bar });
    }
    return changes;
  }

  mdCCFromDegree(degree, transpose = 0, octave = 0, clampPitch = false) {
    const deg = clamp(Math.round(degree || 0), 0, 6);
    const mode = (this.scale && this.scale.mode) || "major";
    const pitch = this.calcPitch(0, mode, deg, octave || 0) + (transpose || 0) - 12; // transpose down one octave, plus page transpose
    const midi = Math.round(pitch || 0);
    // map pitch 25 (C#1) .. 88 (E6) to even CC values 0..126
    if (!clampPitch && (midi < 25 || midi > 88)) return null;
    return (clamp(midi, 25, 88) - 25) * 2;
  }

  mdTrackConfig(page) {
    const track = clamp(Math.round(this.pages[page]?.mdTrack || 1), 1, 16);
    return MDTONAL_TRACKS[track] || MDTONAL_TRACKS[1];
  }

  ccValueFromRow(y) {
    const row = clamp(y, 0, 6);
    const t = (6 - row) / 6;
    return clamp(Math.round(t * 127), 0, 127);
  }

  ccRowFromValue(val) {
    const v = clamp(Math.round(val || 0), 0, 127);
    return clamp(6 - Math.round((v / 127) * 6), 0, 6);
  }

  getScaleIntervals(scale_mode) {
    const scales = {
      "major": [0, 2, 4, 5, 7, 9, 11],
      "minor": [0, 2, 3, 5, 7, 8, 10],
      "dorian": [0, 2, 3, 5, 7, 9, 10],
      "mixolydian": [0, 2, 4, 5, 7, 9, 10],
      "lydian": [0, 2, 4, 6, 7, 9, 11],
      "phrygian": [0, 1, 3, 5, 7, 8, 10],
      "locrian": [0, 1, 3, 5, 6, 8, 10],
      "harmonic_minor": [0, 2, 3, 5, 7, 8, 11],
      "melodic_minor": [0, 2, 3, 5, 7, 9, 11],
      "whole_tone": [0, 2, 4, 6, 8, 10],
      "chromatic": [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]
    };
    const globalScale = this.scale || { root: 0, mode: "major" };
    return scales[scale_mode] || scales[globalScale.mode] || scales.major;
  }

  calcPitch(root, scale_mode, degree, octave) {
    const globalScale = this.scale || { root: 0, mode: "major" };
    const scale = this.getScaleIntervals(scale_mode);
    const deg = clamp(degree, 0, scale.length - 1);
    return BASE_PITCH + (globalScale.root || 0) + root + scale[deg] + (octave || 0) * 12;
  }

  findNearestOctaveForDegree(targetMidi, degree, scale, basePitch) {
    const safeMidi = clamp(Math.round(targetMidi || 0), 0, 127);
    const safeScale = Array.isArray(scale) && scale.length ? scale : [0];
    const base = Number.isFinite(basePitch) ? basePitch : BASE_PITCH;
    const deg = clamp(Math.round(degree || 0), 0, safeScale.length - 1);
    const approxOct = Math.floor((safeMidi - base) / 12);
    let best = { diff: Infinity, octave: approxOct, midi: base + safeScale[deg] + approxOct * 12 };
    for (let oct = approxOct - 2; oct <= approxOct + 2; oct += 1) {
      const candidate = base + safeScale[deg] + oct * 12;
      const diff = Math.abs(safeMidi - candidate);
      if (diff < best.diff || (diff === best.diff && candidate < best.midi)) {
        best = { diff, octave: oct, midi: candidate };
      }
    }
    return best.octave;
  }

  getIsomorphicNoteInfo(x, y, page) {
    const safeX = clamp(Math.round(x || 0), 0, 15);
    const safeY = clamp(Math.round(y || 0), -1, 7);
    const layout = this.sanitizeIsomorphicLayout(this.isomorphicLayout || {});
    const gridY = 6 - safeY; // bottom row = 0
    const mode = (this.scale && this.scale.mode) || "major";
    const scale = this.getScaleIntervals(mode);
    const root = page?.patterns?.[page.active_pattern]?.root || 0;
    const basePitch = BASE_PITCH + (this.scale?.root || 0) + root;
    const baseOctave = this.findNearestOctaveForDegree(layout.base, 0, scale, basePitch);
    const stepDegX = clamp(Math.round(layout.stepX || 0), -12, 12) || 1;
    const stepDegY = clamp(Math.round(layout.stepY || 0), -12, 12) || 3;
    const degreeCount = Math.max(1, scale.length);
    const totalDeg = safeX * stepDegX + gridY * stepDegY;
    const octaveShift = Math.floor(totalDeg / degreeCount);
    const degree = ((totalDeg % degreeCount) + degreeCount) % degreeCount;
    const octave = baseOctave + octaveShift;
    const midi = this.calcPitch(root, mode, degree, octave);
    const rawMidi = layout.base + safeX * layout.stepX + gridY * layout.stepY;
    const safeMidi = clamp(Math.round(rawMidi || 0), 0, 127);
    const mapped = { degree, octave, midi, pitchClass: ((midi - basePitch) % 12 + 12) % 12 };
    return {
      degree: mapped.degree,
      octave: mapped.octave,
      midi: mapped.midi,
      rawMidi: safeMidi,
      pitchClass: mapped.pitchClass
    };
  }

  gateLengthFactor() {
    return clamp(Number(this.gateLength) || 1, 0.25, 1);
  }

  applyGateLength(rawMs) {
    return Math.max(1, Math.round(rawMs * this.gateLengthFactor()));
  }

  gateDurationMs(rawMs) {
    const gated = this.applyGateLength(rawMs);
    const pad = this.noteOffEpsilonMs + (Number(this.gatePadMs) || 0);
    return Math.max(1, Math.round(gated - pad));
  }

  stepDurationMs(time_scale) {
    const div = Math.max(1, this.baseDivision || 16); // denominator of note length (1/div)
    return (60000 / this.tempo) * 4 / div * (time_scale || 1);
  }

  clampMicro(micro) {
    const stepsPerBeat = Math.max(1, Math.round((this.baseDivision || 16) / 4));
    const ticksPerStepInt = Math.round(PPQN_INT / stepsPerBeat);
    const max = Math.max(1, ticksPerStepInt - 1);
    return clamp(Math.round(Number(micro) || 0), -max, max);
  }

  getNoteMicroOffset(step, degree, seqType = "mono") {
    if (!step) return 0;
    if (seqType === "poly" || seqType === "drum") {
      const micros = step.noteMicros || {};
      if (Object.prototype.hasOwnProperty.call(micros, degree)) {
        return this.clampMicro(micros[degree]);
      }
      return 0;
    }
    return this.clampMicro(step.micro || 0);
  }

  setNoteMicroOffset(step, degree, seqType = "mono", microOffset = 0) {
    if (!step) return 0;
    const next = this.clampMicro(microOffset);
    if (seqType === "poly" || seqType === "drum") {
      if (!step.noteMicros || typeof step.noteMicros !== "object") step.noteMicros = {};
      if (next) step.noteMicros[degree] = next;
      else delete step.noteMicros[degree];
      return next;
    }
    step.micro = next;
    return next;
  }

  hasPolyNoteSlide(step, degree) {
    if (!step) return false;
    if (step.noteSlides && Object.prototype.hasOwnProperty.call(step.noteSlides, degree)) {
      return !!step.noteSlides[degree];
    }
    return !!(step.slide && (step.degree || 0) === degree);
  }

  polyChainEnd(pat, startIdx, degree) {
    if (!pat || !Array.isArray(pat.steps)) return startIdx;
    const len = Math.max(1, Math.min(pat.length_steps || 16, pat.steps.length));
    let idx = startIdx;
    while (idx < len - 1) {
      const cur = pat.steps[idx];
      const next = pat.steps[idx + 1];
      if (!this.hasPolyNoteSlide(cur, degree)) break;
      if (!next?.on || !Array.isArray(next.notes) || !next.notes.includes(degree)) break;
      if (this.getNoteOctave(cur, degree) !== this.getNoteOctave(next, degree)) break;
      idx += 1;
    }
    return idx;
  }

  removePolyNoteFromStep(pat, abs, degree, pageIdx = this.currentPage) {
    const step = pat?.steps?.[abs];
    if (!step || !Array.isArray(step.notes)) return;
    const idx = step.notes.indexOf(degree);
    if (idx === -1) return;
    const prevOct = this.getNoteOctave(step, degree);
    step.notes.splice(idx, 1);
    if (Array.isArray(step.accented)) step.accented = step.accented.filter((n) => n !== degree);
    if (step.noteOctaves && typeof step.noteOctaves === "object") {
      delete step.noteOctaves[degree];
    }
    delete step.octaveOrigins?.[degree];
    if (step.noteMicros && typeof step.noteMicros === "object") {
      delete step.noteMicros[degree];
    }
    if (step.noteSlides && typeof step.noteSlides === "object") {
      delete step.noteSlides[degree];
    }
    if (prevOct) {
      const x = abs % 16;
      const clearY = clamp(6 - degree, 0, 6);
      this.enqueueOctaveOverlay({ page: pageIdx, x, y: clearY, clear: true });
    }
    if (!step.notes.length) {
      this.clearStep(pat, abs, pageIdx, { skipChainClear: true, skipAutoClear: true });
    } else {
      step.degree = step.notes[0];
      step.accent = false;
    }
  }

  clearPolyChainTail(pat, abs, degree, pageIdx = this.currentPage) {
    const endAbs = this.polyChainEnd(pat, abs, degree);
    for (let idx = abs + 1; idx <= endAbs; idx++) {
      this.removePolyNoteFromStep(pat, idx, degree, pageIdx);
    }
  }

  slideChainLength(pat, startIdx, opts = {}) {
    if (!pat || !Array.isArray(pat.steps)) return 1;
    const seqType = opts.seqType || "mono";
    const degree = opts.degree;
    const len = Math.max(1, Math.min(pat.length_steps || 16, pat.steps.length));
    let span = 1;
    let idx = startIdx;
    while (span < len) {
      const cur = pat.steps[idx];
      if (opts.stopAtTrig && pat.steps[idx + 1]?.trig) break;
      if (seqType === "mono") {
        if (!cur?.chain) break;
        const nextIdx = idx + 1;
        if (nextIdx >= len) break;
        const nextStep = pat.steps[nextIdx];
        if (!nextStep?.on) break;
        if ((cur.octave || 0) !== (nextStep.octave || 0)) break;
        span += 1;
        if (!nextStep.chain) break;
        idx = nextIdx;
        continue;
      }
      if (seqType === "poly") {
        if (!this.hasPolyNoteSlide(cur, degree)) break;
        const nextIdx = idx + 1;
        if (nextIdx >= len) break;
        const nextStep = pat.steps[nextIdx];
        if (!nextStep?.on || !Array.isArray(nextStep.notes) || !nextStep.notes.includes(degree)) break;
        if (this.getNoteOctave(cur, degree) !== this.getNoteOctave(nextStep, degree)) break;
        span += 1;
        if (!this.hasPolyNoteSlide(nextStep, degree)) break;
        idx = nextIdx;
        continue;
      }
      const slideProp = seqType === "mdtonal" ? "mdSlide" : "slide";
      if (!cur?.[slideProp]) break;
      const nextIdx = idx + 1;
      if (nextIdx >= len) break;
      const nextStep = pat.steps[nextIdx];
      if (!nextStep?.on) break;
      span += 1;
      if (!nextStep[slideProp]) break; // stop after adding target if chain ends there
      idx = nextIdx;
    }
    return span;
  }

  getChainProp(seqType) {
    if (seqType === "mono") return "chain";
    if (seqType === "mdtonal") return "mdSlide";
    return null;
  }

  clearStepNoteFromPoly(step, degree) {
    if (!Array.isArray(step.notes)) step.notes = [];
    step.notes = step.notes.filter((n) => n !== degree);
    if (Array.isArray(step.accented)) step.accented = step.accented.filter((n) => n !== degree);
    if (step.noteOctaves && typeof step.noteOctaves === "object") delete step.noteOctaves[degree];
    delete step.octaveOrigins?.[degree];
    if (step.noteMicros && typeof step.noteMicros === "object") delete step.noteMicros[degree];
    if (step.noteSlides && typeof step.noteSlides === "object") delete step.noteSlides[degree];
  }

  applyMoveOrCopyToStep(step, move, targetDeg, nextOct, opts = {}) {
    if (!step) return;
    const isPoly = move.info.seqType === "poly" || move.info.seqType === "drum";
    if (move.info.trig) step.trig = normalizeTrig(move.info.trig);
    else if (!isPoly && step.on) delete step.trig;
    if (isPoly) delete step.octaveOrigins?.[targetDeg];
    else delete step.octaveOrigins;
    if (move.info.octaveOrigin != null) {
      const origin = nextOct + move.info.octaveOrigin - move.info.octave;
      if (origin >= -3 && origin <= 4) this.updateOctaveOrigin(step, targetDeg, origin, nextOct);
    }
    if (isPoly) {
      if (!Array.isArray(step.notes)) step.notes = [];
      if (!step.noteOctaves || typeof step.noteOctaves !== "object") step.noteOctaves = {};
      if (!step.noteMicros || typeof step.noteMicros !== "object") step.noteMicros = {};
      if (!step.noteSlides || typeof step.noteSlides !== "object") step.noteSlides = {};
      if (!step.notes.includes(targetDeg)) step.notes.push(targetDeg);
      step.on = true;
      step.degree = step.notes[0];
      step.accent = false;
      step.slide = false;
      step.mdSlide = false;
      step.noteOctaves[targetDeg] = nextOct;
      step.noteMicros[targetDeg] = this.clampMicro(move.info.microOffset || 0);
      if (move.info.seqType === "poly" && move.info.slide) step.noteSlides[targetDeg] = true;
      if (!Array.isArray(step.accented)) step.accented = [];
      if (move.info.accent && !step.accented.includes(targetDeg)) step.accented.push(targetDeg);
      return;
    }
    step.on = true;
    step.degree = targetDeg;
    step.octave = nextOct;
    step.micro = this.clampMicro(move.info.microOffset || 0);
    step.accent = !!move.info.accent;
    step.slide = false;
    step.mdSlide = false;
    const slideProp = move.info.seqType === "mdtonal" ? "mdSlide" : "slide";
    step[slideProp] = !!move.info.slide;
    step.tie = false;
    if (move.info.seqType === "cc") {
      // targetDeg = clamp(6 - ccRow, 0, 6), so cc value = round(targetDeg / 6 * 127)
      step.cc = Math.round((targetDeg / 6) * 127);
    }
  }

  clearChainFromStart(pat, abs, pageIdx, opts, seqType) {
    const prop = this.getChainProp(seqType);
    if (!prop) return false;
    const step = pat.steps[abs];
    if (!step?.on || !step[prop]) return false;
    const prevStep = abs > 0 ? pat.steps[abs - 1] : null;
    if (prevStep?.on && prevStep[prop]) return false;
    const len = Math.max(1, pat.length_steps || 16);
    const chainLen = this.slideChainLength(pat, abs, { seqType });
    const endAbs = clamp(abs + Math.max(1, chainLen) - 1, 0, len - 1);
    for (let idx = abs; idx <= endAbs; idx++) {
      this.clearStep(pat, idx, pageIdx, { skipAutoClear: true, skipChainClear: true, patternIdx: opts.patternIdx });
    }
    if (!opts.skipAutoClear) {
      const hasDataInLength = pat.steps.slice(0, len).some((s) => s?.on);
      if (!hasDataInLength) {
        const hasHiddenData = pat.steps.slice(len).some((s) => s?.on);
        if (hasHiddenData) {
          const pg = this.pages[pageIdx];
          const targetPattern = opts.patternIdx || pg?.active_pattern;
          if (targetPattern) this.clearPattern(pageIdx, targetPattern, { notesOnly: true });
        }
      }
    }
    return true;
  }

  clearChainFromMiddle(pat, abs, pageIdx, opts, seqType) {
    const prop = this.getChainProp(seqType);
    if (!prop) return false;
    const prevStep = abs > 0 ? pat.steps[abs - 1] : null;
    if (!prevStep?.on || !prevStep[prop]) return false;
    const len = Math.max(1, pat.length_steps || 16);
    const chainLen = this.slideChainLength(pat, abs, { seqType });
    const endAbs = clamp(abs + Math.max(1, chainLen) - 1, 0, len - 1);
    for (let idx = abs + 1; idx <= endAbs; idx++) {
      this.clearStep(pat, idx, pageIdx, { skipAutoClear: true, skipChainClear: true, patternIdx: opts.patternIdx });
    }
    return true;
  }

  breakChainAtStep(pat, abs, pageIdx, seqType) {
    const prop = this.getChainProp(seqType);
    if (!prop) return false;
    const step = pat.steps[abs];
    if (!step) return false;
    if (step[prop]) {
      const len = Math.max(1, pat.length_steps || 16);
      const chainLen = this.slideChainLength(pat, abs, { seqType });
      const endAbs = clamp(abs + Math.max(1, chainLen) - 1, 0, len - 1);
      if (endAbs > abs) {
        for (let idx = abs + 1; idx <= endAbs; idx++) {
          this.clearStep(pat, idx, pageIdx, { skipChainClear: true, skipAutoClear: true });
        }
      }
    }
    if (abs > 0) {
      const prevStep = pat.steps[abs - 1];
      if (prevStep?.on && prevStep[prop]) prevStep[prop] = false;
    }
    step[prop] = false;
    return true;
  }

  hasSlidePairs() {
    const page = this.pages[this.currentPage];
    const pat = page?.patterns?.[page.active_pattern];
    if (!pat) return false;
    const bar = pat.barView || 0;
    const seqType = page?.sequencerType || "mono";
    for (let x = 0; x < 16; x++) {
      const abs = x + bar * 16;
      if (abs >= pat.steps.length) break;
      const step = pat.steps[abs];
      if (!step?.on) continue;
      const nextStep = pat.steps[abs + 1];
      if (seqType === "mono" && (step.slide || step.chain || step.tie)) return true;
      if (seqType === "mdtonal" && step.mdSlide) return true;
    }
    return false;
  }

  hasWaveChains() {
    return this.noteChainSpans({ uiMode: true }).length > 0;
  }

  hasOctaveShifts() {
    const page = this.pages[this.currentPage];
    const pat = page?.patterns?.[page.active_pattern];
    if (!pat) return false;
    const bar = pat.barView || 0;
    const seqType = page?.sequencerType || "mono";
    for (let x = 0; x < 16; x++) {
      const abs = x + bar * 16;
      if (abs >= pat.steps.length) break;
      const step = pat.steps[abs];
      if (!step?.on || !step.octaveOrigins) continue;
      if (Object.keys(step.octaveOrigins).some((degree) => this.getOctaveOrigin(step, Number(degree), seqType) != null)) return true;
    }
    return false;
  }

  consumeForceRefresh() {
    const flag = this.forceLedRefresh;
    this.forceLedRefresh = false;
    return flag;
  }

  renderPatternControlLED() {
    const WIDTH = 16;
    const HEIGHT = 8;
    const OFF = 0;
    const tMs = Date.now();
    const PATTERN_ACTIVE = this.ledLevels.pattern_active;
    const PATTERN_INACTIVE = this.ledLevels.pattern_inactive;
    const PATTERN_PENDING = this.ledLevels.pattern_pending;
    const PATTERN_MUTED = Math.max(1, Math.min(15, Math.round(PATTERN_ACTIVE * 0.4)));
    const PATTERN_HAS_DATA = Math.max(PATTERN_INACTIVE + 2, Math.min(15, Math.round(PATTERN_ACTIVE * 0.75)));
    const DEVICE_PRESENT = this.ledLevels.device_present;
    const DEVICE_ACTIVE = this.ledLevels.device_active;
    const GATE_LED_BUMP = 4;
    const DEVICE_HAS_DATA = Math.max(DEVICE_PRESENT - 2, PATTERN_HAS_DATA);
    const PLAYHEAD = this.ledLevels.playhead;
    const frame = new Array(WIDTH * HEIGHT).fill(OFF);
    for (let col = 0; col < 8; col++) {
      const pageIdx = this.getDeviceByColumn(col);
      const page = this.pages[pageIdx];
      if (!page) continue;
      const active = page.active_pattern;
      const pending = page.pending_pattern;
      for (let patIdx = 1; patIdx <= 7; patIdx++) {
        const row = patIdx - 1; // y position (0 top)
        const hasData = this.patternHasData(pageIdx, patIdx);
        let level = OFF;
        if (hasData) {
          level = PATTERN_HAS_DATA;
          if (active === patIdx) {
            const activeLevel = this.pulse ? PATTERN_ACTIVE : PATTERN_HAS_DATA;
            // level = page.muted ? PATTERN_MUTED : activeLevel;
            level = page.sequencerStopped ? PATTERN_MUTED : activeLevel;
          } else if (pending === patIdx) {
            level = this.pulse ? PATTERN_ACTIVE : PATTERN_PENDING;
          }
        }
        frame[row * WIDTH + col] = level;
      }
      const devHasData = page?.patterns?.some((pat, idx) => idx > 0 && pat?.steps?.some((s) => s.on));
      // const pendingMute = page.pendingMute;
      // let muteLevel = page.muted ? PATTERN_MUTED : (devHasData ? DEVICE_HAS_DATA : DEVICE_PRESENT);
      // if (pendingMute != null) {
      //   muteLevel = this.pulse ? PATTERN_ACTIVE : PATTERN_PENDING;
      // } else if (!page.muted) {
      //   muteLevel = devHasData ? DEVICE_HAS_DATA : DEVICE_PRESENT;
      // }
      const pendingStop = page.pendingStop;
      let stopLevel = page.sequencerStopped ? PATTERN_MUTED : (devHasData ? DEVICE_HAS_DATA : DEVICE_PRESENT);
      if (pendingStop != null) {
        stopLevel = this.pulse ? PATTERN_ACTIVE : PATTERN_PENDING;
      } else if (!page.sequencerStopped) {
        stopLevel = devHasData ? DEVICE_HAS_DATA : DEVICE_PRESENT;
      }
      if (this.isDeviceGateActive(pageIdx, tMs)) {
        stopLevel = Math.min(15, stopLevel + GATE_LED_BUMP);
      }
      frame[7 * WIDTH + col] = stopLevel;
    }
    // indicator for control mode toggle: only bright when pattern control is active/held
    // keep the button dark when inactive; only light when pressed/latched
    const ctlActive = this.patternControlMode || this.patternControlHeld;
    const ctlLevel = ctlActive ? PATTERN_ACTIVE : OFF;
    frame[7 * WIDTH + PATTERN_CONTROL_BUTTON] = ctlLevel;
    // dim other control buttons (exclude the control button itself)
    frame[7 * WIDTH + 14] = OFF;
    return frame;
  }

  renderPatternControlBinaryLED(tMs = Date.now()) {
    const WIDTH = 16;
    const HEIGHT = 8;
    const OFF = 0;
    const frame = new Array(WIDTH * HEIGHT).fill(OFF);
    const blinkFast = Math.floor(tMs / 150) % 2 === 0;
    const blinkSlow = Math.floor(tMs / 320) % 2 === 0;
    for (let col = 0; col < 8; col++) {
      const pageIdx = this.getDeviceByColumn(col);
      const page = this.pages[pageIdx];
      if (!page) continue;
      const active = page.active_pattern;
      const pending = page.pending_pattern;
      for (let patIdx = 1; patIdx <= 7; patIdx++) {
        const row = patIdx - 1; // y position (0 top)
        const hasData = this.patternHasData(pageIdx, patIdx);
        if (!hasData) continue;
        let on = true;
        const stopped = !!page.sequencerStopped;
        if (!stopped) {
          if (active === patIdx) {
            on = blinkSlow;
          } else if (pending === patIdx) {
            on = blinkFast;
          }
        }
        frame[row * WIDTH + col] = on ? 1 : 0;
      }
      const devHasData = page?.patterns?.some((pat, idx) => idx > 0 && pat?.steps?.some((s) => s.on));
      const pendingStop = page.pendingStop;
      let stopLevel = devHasData ? 1 : 0;
      if (pendingStop != null) {
        stopLevel = blinkFast ? 1 : 0;
      } else if (page.sequencerStopped) {
        stopLevel = 0; // turn off bottom row when stopped
      }
      if (this.isDeviceGateActive(pageIdx, tMs)) {
        stopLevel = 1;
      }
      frame[7 * WIDTH + col] = stopLevel;
    }
    // pattern control button indicator (col 15) not visible on 8x8 crop but keep it consistent
    const ctlActive = this.patternControlMode || this.patternControlHeld;
    frame[7 * WIDTH + PATTERN_CONTROL_BUTTON] = ctlActive && blinkSlow ? 1 : 0;
    return frame;
  }

  visiblePlayheadColumn() {
    const page = this.pages[this.currentPage];
    const pattern = page?.patterns[page.active_pattern];
    if (!pattern || page.sequencerStopped) return null;
    const step = Math.max(0, Math.floor(this.playheads[this.currentPage] ?? 0)) % Math.max(1, pattern.length_steps);
    return Math.floor(step / 16) === (pattern.barView || 0) ? step % 16 : null;
  }

  isomorphicPlayheadLevel() {
    return Math.max(1, Math.round((this.ledLevels.playhead || 15) * 0.25));
  }

  gridPlayhead() {
    if (this.patternControlMode) {
      return { page: 0, pattern: 1, bar: 0, column: this.playheads[0], level: this.ledLevels.playhead };
    }
    const column = this.visiblePlayheadColumn();
    if (column === null) return null;
    const page = this.pages[this.currentPage];
    const pattern = page.active_pattern;
    const bar = page.patterns[pattern].barView || 0;
    const stepLevel = this.ledLevels.step_on || 10;
    let level = this.isIsomorphicMode(this.currentPage)
      ? Math.max(Math.round(stepLevel * 0.35), this.isomorphicPlayheadLevel())
      : this.ledLevels.playhead;
    if (this.microtiming.active) {
      level = Math.min(level, Math.max(1, Math.min(15, Math.round(stepLevel * 0.2))));
    }
    return { page: this.currentPage, pattern, bar, column, level };
  }

  renderIsomorphicLED(slideTimeMs, opts = {}) {
    const WIDTH = 16;
    const STEP_ROWS = 7;
    const baseFrame = this.renderLED(slideTimeMs, { ...opts, ignoreIsomorphic: true });
    const page = this.pages[this.currentPage];
    if (!page) return baseFrame;
    const baseLevel = Math.max(1, Math.round((this.ledLevels.step_on || 10) * 0.35));
    const rootLevel = Math.max(baseLevel + 1, Math.round((this.ledLevels.step_on || 10) * 0.7));
    const activeLevel = this.ledLevels.step_on || 10;
    const noteInfos = Array.from({ length: STEP_ROWS }, () => Array(WIDTH).fill(null));
    for (let y = 0; y < STEP_ROWS; y += 1) {
      for (let x = 0; x < WIDTH; x += 1) {
        const info = this.getIsomorphicNoteInfo(x, y, page);
        const idx = y * WIDTH + x;
        noteInfos[y][x] = info;
        baseFrame[idx] = info.degree === 0 ? rootLevel : baseLevel;
      }
    }
    const column = this.visiblePlayheadColumn();
    if (column !== null) {
      const playLevel = this.isomorphicPlayheadLevel();
      for (let yy = 0; yy < STEP_ROWS; yy += 1) {
        const idx = yy * WIDTH + column;
        baseFrame[idx] = Math.max(baseFrame[idx] || 0, playLevel);
      }
    }
    const activeMidi = this.getActiveNotesSet(this.currentPage);
    if (activeMidi.size) {
      for (let y = 0; y < STEP_ROWS; y += 1) {
        for (let x = 0; x < WIDTH; x += 1) {
          const info = noteInfos[y][x];
          if (!info || !Number.isFinite(info.midi)) continue;
          if (activeMidi.has(info.midi)) {
            baseFrame[y * WIDTH + x] = activeLevel;
          }
        }
      }
    }
    return baseFrame;
  }

  renderIsomorphicUIFrame(slideTimeMs) {
    const WIDTH = 16;
    const HEIGHT = 8;
    const page = this.pages[this.currentPage];
    if (!page) return new Array(WIDTH * HEIGHT).fill(0);
    const baseLevel = Math.max(1, Math.round((this.ledLevels.step_on || 10) * 0.35));
    const rootLevel = Math.max(baseLevel + 1, Math.round((this.ledLevels.step_on || 10) * 0.7));
    const activeLevel = this.ledLevels.step_on || 10;
    const frame = new Array(WIDTH * HEIGHT).fill(0);
    const noteInfos = Array.from({ length: HEIGHT }, () => Array(WIDTH).fill(null));
    for (let y = 0; y < HEIGHT; y += 1) {
      const isoY = y - 1;
      for (let x = 0; x < WIDTH; x += 1) {
        const info = this.getIsomorphicNoteInfo(x, isoY, page);
        noteInfos[y][x] = info;
        frame[y * WIDTH + x] = info.degree === 0 ? rootLevel : baseLevel;
      }
    }
    const column = this.visiblePlayheadColumn();
    if (column !== null) {
      const playLevel = this.isomorphicPlayheadLevel();
      for (let yy = 0; yy < HEIGHT; yy += 1) {
        const idx = yy * WIDTH + column;
        frame[idx] = Math.max(frame[idx] || 0, playLevel);
      }
    }
    const activeMidi = this.getActiveNotesSet(this.currentPage);
    if (activeMidi.size) {
      for (let y = 0; y < HEIGHT; y += 1) {
        for (let x = 0; x < WIDTH; x += 1) {
          const info = noteInfos[y][x];
          if (!info || !Number.isFinite(info.midi)) continue;
          if (activeMidi.has(info.midi)) {
            frame[y * WIDTH + x] = activeLevel;
          }
        }
      }
    }
    return frame;
  }

  renderUIFrame(slideTimeMs, opts = {}) {
    const frameTime = slideTimeMs ?? Date.now();
    const WIDTH = 16;
    const HEIGHT = 8;
    const STEP_ROWS = 7;
    const ignorePatternControl = !!opts.ignorePatternControl;
    if (this.patternControlMode && !ignorePatternControl) return this.renderPatternControlLED();
    if (this.microtiming.active) return this.renderMicrotimingFrame(slideTimeMs, { ...opts, uiMode: true });
    const prevPatternControl = this.patternControlMode;
    if (ignorePatternControl && prevPatternControl) {
      this.patternControlMode = false;
    }
    if (this.isIsomorphicMode(this.currentPage)) {
      const frame = this.renderIsomorphicUIFrame(slideTimeMs);
      if (ignorePatternControl && prevPatternControl) {
        this.patternControlMode = prevPatternControl;
      }
      return frame;
    }
    const baseFrame = this.renderLED(frameTime, {
      includeOctaveHint: false,
      includeMicroHint: opts.includeMicroHint,
      includeOctaveAnchors: false,
      ignorePatternHoldDim: opts.ignorePatternHoldDim
    });
    if (ignorePatternControl && prevPatternControl) {
      this.patternControlMode = prevPatternControl;
    }
    const uiFrame = new Array(WIDTH * HEIGHT).fill(0);
    const currentSeqType = this.pages[this.currentPage]?.sequencerType || "mono";
    for (let y = 0; y < STEP_ROWS; y++) {
      for (let x = 0; x < WIDTH; x++) {
        // CC keeps workspace at rows 0-6 (row 7 is disabled); other types shift up by 1
        const destY = currentSeqType === "cc" ? y : y + 1;
        uiFrame[destY * WIDTH + x] = baseFrame[y * WIDTH + x] || 0;
      }
    }
    const page = this.pages[this.currentPage];
    const pat = page?.patterns[page?.active_pattern];
    if (!page || !pat) {
      return uiFrame;
    }

    let topFrame = null;
    if (currentSeqType !== "cc") {
      const prevOffset = this.getNoteViewOffset(this.currentPage);
      const prevPatternControlMode = this.patternControlMode;
      this.pages[this.currentPage].noteViewOffset = prevOffset + 7;
      if (ignorePatternControl && prevPatternControlMode) this.patternControlMode = false;
      try {
        topFrame = this.renderLED(frameTime, {
          includeOctaveHint: false,
          includeMicroHint: opts.includeMicroHint,
          includeOctaveAnchors: false,
          ignorePatternHoldDim: opts.ignorePatternHoldDim
        });
      } finally {
        this.pages[this.currentPage].noteViewOffset = prevOffset;
        if (ignorePatternControl && prevPatternControlMode) this.patternControlMode = prevPatternControlMode;
      }
    }
    // CC workspace occupies rows 0-6; skip the row-0 overwrite that blanks it for non-topFrame types
    if (currentSeqType !== "cc") {
      for (let x = 0; x < WIDTH; x += 1) {
        uiFrame[x] = topFrame ? (topFrame[6 * WIDTH + x] || 0) : 0;
      }
    }
    const playheadColumn = this.visiblePlayheadColumn();
    this.octaveAnchorCells({ uiMode: true }).forEach((index) => {
      uiFrame[index] = OCTAVE_ANCHOR_LEVEL;
    });
    if (playheadColumn != null) {
      const chains = this.noteChainSpans({ uiMode: true });
      const playRows = currentSeqType === "cc" ? STEP_ROWS : HEIGHT;
      for (let y = 0; y < playRows; y++) {
        if (chains.some((span) => span.y === y && span.startX <= playheadColumn && span.endX >= playheadColumn)) continue;
        uiFrame[y * WIDTH + playheadColumn] = this.ledLevels.playhead;
      }
    }
    if (opts.includeOctaveHint !== false && this.getHeldNoteEdit()) {
      this.renderOctaveEditFrame(uiFrame, page, pat);
    }
    return uiFrame;
  }

  renderOctaveEditFrame(frame, page, pat) {
    if (!this.isOctaveShiftingEnabled() || !pat || !this.heldStep || page?.sequencerType === "drum") return;
    const WIDTH = 16;
    const STEP_ON = this.ledLevels.step_on;
    const STEP_MICRO = this.ledLevels.step_micro;
    const bar = pat.barView || 0;
    const editDim = Math.max(1, Math.min(15, Math.round((STEP_ON || 10) * 0.2)));
    const heldIdx = this.heldStep.y * WIDTH + this.heldStep.x;
    for (let idx = 0; idx < frame.length; idx++) {
      if (idx === heldIdx) continue;
      const current = frame[idx] || 0;
      if (current > 0) frame[idx] = Math.min(current, editDim);
    }
    frame[heldIdx] = Math.max(frame[heldIdx] || 0, STEP_ON || 10);

    const seqTypeHint = page?.sequencerType || "mono";
    const indicatorCol = octaveIndicatorColumn(this.heldStep.x);
    const indicatorDim = Math.max(1, Math.round(STEP_MICRO * 0.45) - 2);
    const indicatorLevel = page?.sequencerStopped
      ? Math.max(1, Math.round(indicatorDim * 0.4))
      : indicatorDim;
    OCTAVE_INDICATOR_ROWS.forEach((row) => {
      const idx = row * WIDTH + indicatorCol;
      frame[idx] = Math.max(frame[idx] || 0, indicatorLevel);
    });
    const hx = this.heldStep.x;
    const hy = this.heldStep.y;
    const absHeld = Number.isFinite(this.heldStep?.abs)
      ? this.heldStep.abs
      : (hx + bar * 16);
    const heldStepObj = pat.steps[absHeld];
    const targetDegree = this.holdTargetDegree != null
      ? clamp(this.holdTargetDegree, 0, 6)
      : clamp(6 - hy, 0, 6);
    let octaveShift = heldStepObj?.octave || 0;
    if (seqTypeHint === "poly" && Array.isArray(heldStepObj?.notes) && heldStepObj.notes.includes(targetDegree)) {
      octaveShift = this.getNoteOctave(heldStepObj, targetDegree);
    }
    const normalizedShift = clamp(Math.round(Number(octaveShift) || 0), -2, 2);
    const shiftRow = OCTAVE_SHIFT_ROW_MAP[String(normalizedShift)];
    if (shiftRow != null) {
      const highlightLevel = page?.sequencerStopped
        ? Math.max(1, Math.round((STEP_ON || 10) * 0.35))
        : (STEP_ON || 10);
      const idx = shiftRow * WIDTH + indicatorCol;
      frame[idx] = Math.max(frame[idx] || 0, highlightLevel);
    }
  }

  renderMicrotimingFrame(slideTimeMs, opts = {}) {
    const WIDTH = 16;
    const HEIGHT = 8;
    const STEP_ROWS = 7;
    const STEP_MICRO = this.ledLevels.step_micro || 10;
    const STEP_ON = this.ledLevels.step_on || 10;
    const STEP_ACCENT = this.ledLevels.step_accent || STEP_ON;
    const rowLevel = Math.max(1, Math.round(STEP_MICRO * 0.45) - 2);
    const selectionLevel = Math.max(STEP_MICRO, rowLevel + 1);
    const octFactor = this.getOctavePulseFactor();
    const activeRow = Number.isFinite(this.microtiming?.row)
      ? clamp(this.microtiming.row, 0, HEIGHT - 1)
      : MICRO_ROW_TOP;
    const prevMicroActive = !!this.microtiming?.active;
    let baseFrame = new Array(WIDTH * HEIGHT).fill(0);
    if (prevMicroActive) {
      try {
        this.microtiming.active = false;
        const baseOptions = {
          includeOctaveHint: false,
          includeMicroHint: false,
          includeOctaveAnchors: opts.includeOctaveAnchors,
          ignorePatternHoldDim: true,
          ignoreIsomorphic: true
        };
        baseFrame = opts.uiMode ? this.renderUIFrame(slideTimeMs, baseOptions) : this.renderLED(slideTimeMs, baseOptions);
      } finally {
        this.microtiming.active = prevMicroActive;
      }
    }
    const frame = Array.isArray(baseFrame) ? baseFrame.slice() : new Array(WIDTH * HEIGHT).fill(0);
    const page = this.pages[this.currentPage];
    const pat = page?.patterns[page?.active_pattern];
    const bar = pat?.barView || 0;
    const dimLevel = Math.max(1, Math.min(15, Math.round((this.ledLevels.step_on || 10) * 0.2)));
    const heldIdx = this.heldStep ? (this.heldStep.y * WIDTH + this.heldStep.x) : null;
    for (let idx = 0; idx < frame.length; idx += 1) {
      const row = Math.floor(idx / WIDTH);
      if (row === activeRow) continue;
      const current = frame[idx] || 0;
      if (current > 0) frame[idx] = Math.min(current, dimLevel);
    }
    const heldBase = this.ledLevels.step_on || 10;
    const microActive = Number.isFinite(this.microtiming?.value) && this.microtiming.value !== 0;
    if (heldIdx != null) {
      const heldLevel = microActive
        ? this.applyOctavePulse(heldBase, true, octFactor)
        : heldBase;
      frame[heldIdx] = Math.max(frame[heldIdx] || 0, heldLevel);
    }
    if (!opts.uiMode) frame.fill(0, (HEIGHT - 1) * WIDTH);
    const midCols = new Set([7, 8]);
    for (let x = 0; x < WIDTH; x += 1) {
      const idx = activeRow * WIDTH + x;
      const midBoost = midCols.has(x) ? (rowLevel + 3) : rowLevel;
      frame[idx] = Math.max(frame[idx] || 0, midBoost);
    }
    const highlighted = Number.isFinite(this.microtiming?.column)
      ? clamp(this.microtiming.column, 0, WIDTH - 1)
      : null;
    if (highlighted != null) {
      frame[activeRow * WIDTH + highlighted] = Math.max(frame[activeRow * WIDTH + highlighted] || 0, selectionLevel);
    }

    if (opts.includeOctaveHint !== false && this.isOctaveShiftingEnabled() && pat && this.heldStep && page?.sequencerType !== "drum") {
      const indicatorCol = octaveIndicatorColumn(this.heldStep.x);
      const indicatorDim = Math.max(1, Math.round(STEP_MICRO * 0.45) - 2);
      const indicatorLevel = page?.sequencerStopped
        ? Math.max(1, Math.round(indicatorDim * 0.4))
        : indicatorDim;
      OCTAVE_INDICATOR_ROWS.forEach((row) => {
        const idx = row * WIDTH + indicatorCol;
        frame[idx] = Math.max(frame[idx] || 0, indicatorLevel);
      });
      const hx = this.heldStep.x;
      const hy = this.heldStep.y;
      const absHeld = Number.isFinite(this.heldStep?.abs)
        ? this.heldStep.abs
        : (hx + bar * 16);
      const heldStepObj = pat.steps[absHeld];
      const targetDegree = this.holdTargetDegree != null
        ? clamp(this.holdTargetDegree, 0, 6)
        : clamp(6 - hy, 0, 6);
      let octaveShift = heldStepObj?.octave || 0;
      const seqTypeHint = page?.sequencerType || "mono";
      if (seqTypeHint === "poly" && Array.isArray(heldStepObj?.notes) && heldStepObj.notes.includes(targetDegree)) {
        octaveShift = this.getNoteOctave(heldStepObj, targetDegree);
      }
      const normalizedShift = clamp(Math.round(Number(octaveShift) || 0), -2, 2);
      const shiftRow = OCTAVE_SHIFT_ROW_MAP[String(normalizedShift)];
      if (shiftRow != null) {
        const highlightLevel = page?.sequencerStopped
          ? Math.max(1, Math.round((STEP_ON || 10) * 0.35))
          : (STEP_ON || 10);
        const idx = shiftRow * WIDTH + indicatorCol;
        frame[idx] = Math.max(frame[idx] || 0, highlightLevel);
      }
    }
    return frame;
  }

  // DO NOT CHANGE LOGIC: monome LED frame generation depends on this exact pipeline.
  renderLED(slideTimeMs, opts = {}) {
    if (this.patternControlMode) return this.renderPatternControlLED();
    const ignoreIsomorphic = !!opts.ignoreIsomorphic;
    const includeOctaveHint = opts.includeOctaveHint !== false;
    const ignorePatternHoldDim = !!opts.ignorePatternHoldDim;
    const WIDTH = 16;
    const HEIGHT = 8;
    const STEP_ROWS = 7;
    const OFF = 0;
    const STEP_ON = this.ledLevels.step_on;
    const STEP_MICRO = this.ledLevels.step_micro;
    const STEP_ACCENT = this.ledLevels.step_accent;
    const PLAYHEAD = this.ledLevels.playhead;
    const PATTERN_ACTIVE = this.ledLevels.pattern_active;
    const PATTERN_INACTIVE = this.ledLevels.pattern_inactive;
    const PATTERN_PENDING = this.ledLevels.pattern_pending;
    const PATTERN_MUTED = Math.max(1, Math.min(15, Math.round(PATTERN_ACTIVE * 0.4)));
    const PATTERN_HAS_DATA = Math.max(PATTERN_INACTIVE + 2, Math.min(15, Math.round(PATTERN_ACTIVE * 0.75)));
    const DEVICE_PRESENT = this.ledLevels.device_present;
    const DEVICE_ACTIVE = this.ledLevels.device_active;
    const GATE_LED_BUMP = 2;
    const DEVICE_HAS_DATA = Math.max(DEVICE_PRESENT - 2, PATTERN_HAS_DATA);
    const octFactor = this.getOctavePulseFactor();
    const applyOctavePulse = (level, shifted) => this.applyOctavePulse(level, shifted, octFactor);
    const frame = new Array(WIDTH * HEIGHT).fill(OFF);
    const tMs = Date.now();
    const page = this.pages[this.currentPage];
    if (this.microtiming.active) {
      return this.renderMicrotimingFrame(slideTimeMs, { includeOctaveHint, includeOctaveAnchors: opts.includeOctaveAnchors });
    }
    if (!ignoreIsomorphic && this.isIsomorphicMode(this.currentPage)) {
      return this.renderIsomorphicLED(slideTimeMs, opts);
    }
    const pat = page?.patterns[page?.active_pattern];
    const bar = pat?.barView || 0;
    const heldKey = this.heldStep ? `${this.heldStep.x},${this.heldStep.y}` : null;
    const heldInfo = heldKey ? this.keyHolds.get(heldKey) : null;
    const multiHoldAny = this.keyHolds.size > 1;
    const multiRecent = Date.now() - (this.lastMultiSelectTime || 0) < 150;
    const inEditMode = this.heldStep && heldInfo && heldInfo.action !== "chain" && !multiHoldAny
      && (heldInfo.editMode || (!multiRecent && heldInfo.start && (Date.now() - heldInfo.start) >= NOTE_EDIT_HOLD_MS));
    let playheadColumn = null;
    if (pat) {
      const slideStarts = [];
      for (let x = 0; x < 16; x++) {
        const abs = x + bar * 16;
        if (abs >= pat.steps.length) break;
        const step = pat.steps[abs];
        if (step.on) {
          const seqType = page?.sequencerType || "mono";
          if (seqType === "cc") {
            const row = this.ccRowFromValue(step.cc);
            const intensity = Math.max(0.2, clamp(step.cc || 0, 0, 127) / 127);
            const baseLevel = Math.max(1, Math.round(STEP_ON * intensity));
            // const level = page?.muted ? Math.max(1, Math.round(baseLevel * 0.4)) : baseLevel;
            const level = page?.sequencerStopped ? Math.max(1, Math.round(baseLevel * 0.4)) : baseLevel;
            const idx = row * WIDTH + x;
            frame[idx] = Math.max(frame[idx], level);
          } else if (seqType === "mdtonal") {
            const row = this.rowForNote(step.degree || 0, step.octave || 0, { uiMode: false });
            if (row == null) continue;
            const baseLevel = step.accent ? STEP_ACCENT : STEP_ON;
            const hasOctShift = this.getOctaveOrigin(step, step.degree || 0, seqType) != null;
            const pulsed = applyOctavePulse(baseLevel, hasOctShift);
            // const level = page?.muted ? Math.max(1, Math.round(pulsed * 0.4)) : pulsed;
            const level = page?.sequencerStopped ? Math.max(1, Math.round(pulsed * 0.4)) : pulsed;
            const idx = row * WIDTH + x;
            frame[idx] = Math.max(frame[idx], level);
            if (step.mdSlide) {
              slideStarts.push({
                x1: x,
                y1: row,
                accent1: !!step.accent
              });
            }
          } else {
            const degrees = ((page.sequencerType === "poly" || page.sequencerType === "drum") && Array.isArray(step.notes) && step.notes.length)
              ? step.notes
              : [step.degree || 0];
            degrees.forEach((deg) => {
              const noteOctave = (page.sequencerType === "poly" || page.sequencerType === "drum")
                ? this.getNoteOctave(step, deg)
                : (step.octave || 0);
              const y = this.rowForNote(deg, noteOctave, { uiMode: false });
              if (y == null) return;
              const level = (page.sequencerType === "poly" || page.sequencerType === "drum")
                ? (Array.isArray(step.accented) && step.accented.includes(deg) ? STEP_ACCENT : STEP_ON)
                : (step.accent ? STEP_ACCENT : STEP_ON);
              const hasOctShift = this.getOctaveOrigin(step, deg, seqType) != null;
              const pulsed = applyOctavePulse(level, hasOctShift);
              // if (page?.muted) {
              if (page?.sequencerStopped) {
                frame[y * WIDTH + x] = Math.max(1, Math.round(pulsed * 0.4));
              } else {
                frame[y * WIDTH + x] = pulsed;
              }
            });
            const seq = page?.sequencerType || "mono";
            if ((seq === "mono" && (step.slide || step.chain || step.tie)) || (seq === "mdtonal" && step.mdSlide)) {
              const yStart = this.rowForNote(step.degree || 0, step.octave || 0, { uiMode: false });
              if (yStart == null) continue;
              slideStarts.push({
                x1: x,
                y1: yStart,
                accent1: !!step.accent
              });
            }
          }
        }
      }
      playheadColumn = this.visiblePlayheadColumn();
      if (playheadColumn !== null) {
        for (let yy = 0; yy < STEP_ROWS; yy++) {
          frame[yy * WIDTH + playheadColumn] = PLAYHEAD;
        }
      }
      const chainCells = new Set();
      const t = slideTimeMs ?? Date.now();
      const phase = (t % CHAIN_WAVE_LOOP_MS) / CHAIN_WAVE_LOOP_MS;

      for (const { startX, endX, y } of this.noteChainSpans()) {
        const step = pat.steps[bar * WIDTH + startX];
        const { degree } = this.getRowInfo(y);
        const accented = page.sequencerType === "poly" ? step.accented?.includes(degree) : step.accent;
        const bright = accented ? STEP_ACCENT : STEP_ON;
        const size = endX - startX + 1;
        const shortness = Math.max(0, (8 - size) / 6);
        const front = size * (0.44 + 0.06 * shortness);
        const tail = size - front;
        const peak = Math.min(15, Math.max(2, bright * 1.3));
        const trough = Math.min(2, peak / 2);
        const crest = phase * size;

        for (let x = startX; x <= endX; x++) {
          chainCells.add(`${x},${y}`);
          const idx = y * WIDTH + x;
          const distance = crest - (x - startX);
          const behind = (distance + size) % size;
          const falloff = Math.min(behind / tail, (size - behind) / front);
          const wave = (1 + Math.cos(Math.PI * falloff)) * 0.5;
          frame[idx] = Math.round(trough + (peak - trough) * wave);
        }
      }
      // slide/tie indication: pulse only the originating step
      if (slideStarts.length) {
        const loopMs = 900; // ~0.9s pulse
        const t = slideTimeMs !== undefined ? slideTimeMs : Date.now();
        const phase = (t % loopMs) / loopMs; // 0..1
        const pulse = (1 - Math.cos(phase * Math.PI * 2)) * 0.5; // cosine ease 0..1..0
        slideStarts.forEach((sp) => {
          if (chainCells.has(`${sp.x1},${sp.y1}`)) return;
          const bright = sp.accent1 ? STEP_ACCENT : STEP_ON;
          const dim = Math.max(1, Math.round(bright * 0.4));
          const level = Math.round(dim + (bright - dim) * pulse);
          frame[sp.y1 * WIDTH + sp.x1] = level;
        });
      }
    }
    if (opts.includeOctaveAnchors !== false) {
      this.octaveAnchorCells().forEach((index) => {
        if (index % WIDTH !== playheadColumn) frame[index] = OCTAVE_ANCHOR_LEVEL;
      });
    }
    if (includeOctaveHint && inEditMode) {
      this.renderOctaveEditFrame(frame, page, pat);
    }
    if (this.patternHeld && !ignorePatternHoldDim) {
      for (let yy = 0; yy < STEP_ROWS; yy++) {
        for (let xx = 0; xx < WIDTH; xx++) {
          const idx = yy * WIDTH + xx;
          if (frame[idx] > 0) {
            frame[idx] = PATTERN_INACTIVE;
          }
        }
      }
    }
    if (heldInfo?.octaveAnchor && heldInfo.editMode) {
      frame.fill(OFF, STEP_ROWS * WIDTH);
      return frame;
    }
    if ((this.patternControlMode || this.patternControlHeld || this.patternHeld) && page) {
      // show patterns when holding pattern button
      for (let i = 0; i < 8; i++) {
        frame[7 * WIDTH + i] = this.patternSelectorLevel(this.currentPage, i + 1);
      }
      // visualize bars of current pattern on subsequent buttons
      const activePat = page.patterns[page.active_pattern];
      if (activePat) {
        const patHasData = this.patternHasData(this.currentPage, page.active_pattern);
        if (patHasData) {
          const bars = Math.max(1, Math.ceil((activePat.length_steps || 16) / 16));
          const phLen = Math.max(1, activePat.length_steps || 16);
          const currentBar = page.sequencerStopped ? null : Math.min(bars - 1, Math.floor((this.playheads[this.currentPage] % phLen) / 16));
          const baseIdx = page.active_pattern - 1;
          const patternPulse = this.pulse ? PLAYHEAD : PATTERN_ACTIVE;
          for (let b = 0; b < bars && (baseIdx + b) < 8; b++) {
            const idx = baseIdx + b;
            const isActivePattern = (b === 0);
            const isPlayingBar = currentBar != null && currentBar === b;
            const level = isActivePattern
              ? patternPulse
              : (isPlayingBar
                ? (this.pulse ? Math.min(PLAYHEAD, Math.round(PATTERN_ACTIVE * 0.7)) : Math.round(PATTERN_HAS_DATA * 0.8))
                : Math.round(PATTERN_HAS_DATA * 0.7));
            frame[7 * WIDTH + idx] = level;
          }
        }
      }
      const ctlLevel = (this.patternControlMode || this.patternControlHeld) ? PATTERN_ACTIVE : PATTERN_INACTIVE;
      frame[7 * WIDTH + 14] = OFF;
      frame[7 * WIDTH + PATTERN_CONTROL_BUTTON] = ctlLevel;
    } else {
      for (let i = 0; i < 8; i++) {
        const pageIdx = this.getDeviceByColumn(i);
        const dev = this.pages[pageIdx];
        const isCurrent = this.currentPage === pageIdx;
        const isDevStopped = dev?.sequencerStopped;
        const hasData = dev?.patterns?.some((pat, idx) => idx > 0 && pat?.steps?.some((s) => s.on));
        const pendingStop = dev?.pendingStop;
        // const pendingMute = dev?.pendingMute;
        let level;
        if (pendingStop != null) {
          level = this.pulse ? PATTERN_ACTIVE : PATTERN_PENDING;
        } else if (isCurrent) {
          level = isDevStopped ? PATTERN_MUTED : DEVICE_ACTIVE;
        } else if (isDevStopped) {
          level = PATTERN_INACTIVE;
        } else {
          level = hasData ? DEVICE_HAS_DATA : DEVICE_PRESENT;
        }
        if (this.isDeviceGateActive(pageIdx, tMs)) {
          level = Math.min(15, level + GATE_LED_BUMP);
        }
        frame[7 * WIDTH + i] = level;
      }
      // const isPending = page && page.pending_pattern;
      // const isMuted = page?.muted;
      // const isStopped = page?.sequencerStopped;
      const ctlLevel = (this.patternControlMode || this.patternControlHeld) ? PATTERN_ACTIVE : PATTERN_INACTIVE;
      frame[7 * WIDTH + 14] = PATTERN_INACTIVE;
      frame[7 * WIDTH + PATTERN_CONTROL_BUTTON] = ctlLevel;
    }
    if (page?.patterns?.[page.active_pattern]) {
      const barPat = page.patterns[page.active_pattern];
      const bars = Math.max(1, Math.ceil((barPat.length_steps || 16) / 16));
      const maxBars = Math.min(4, bars);
      const storedBar = barPat.barView || 0;
      const playingBar = (!page.sequencerStopped && Number.isFinite(this.playheads[this.currentPage]))
        ? Math.min(bars - 1, Math.floor((this.playheads[this.currentPage] % Math.max(1, barPat.length_steps || 16)) / 16))
        : null;
      for (let i = 0; i < 4; i++) {
        const idx = 7 * WIDTH + (9 + i);
        if (this.patternHeld) {
          frame[idx] = i < maxBars ? PATTERN_HAS_DATA : PATTERN_INACTIVE;
          continue;
        }
        if (i >= maxBars) {
          frame[idx] = OFF;
          continue;
        }
        let level = PATTERN_INACTIVE;
        if (playingBar === i) {
          level = this.pulse ? PATTERN_PENDING : PATTERN_INACTIVE;
        } else if (storedBar === i) {
          level = PATTERN_HAS_DATA;
        }
        frame[idx] = level;
      }
    }
    if (!this.patternControlMode && !this.patternControlHeld && this.patternHeld) {
      frame[7 * WIDTH + NOTE_VIEW_UP_BUTTON] = OFF;
      frame[7 * WIDTH + NOTE_VIEW_DOWN_BUTTON] = OFF;
    }
    return frame;
  }
}
// studio grid server-side state: tracks pages, patterns, playback, clock, MIDI events, monome LED frames, and import/export snapshots.
