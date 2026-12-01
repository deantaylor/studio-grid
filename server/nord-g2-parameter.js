import { setTimeout as delay } from "node:timers/promises";
import { parseNordG2Patch } from "./nord-g2-patch.js";

function sameContext(a, b) {
  return a.address.type === b.address.type && a.context.version === b.context.version &&
    a.context.topology === b.context.topology && a.context.activeVariation === b.context.activeVariation;
}

export function nordG2Target(patch, address) {
  const module = patch.areas.find(({ id }) => id === address.area)?.modules.find(({ id }) => id === address.module);
  const parameter = module?.parameters.find(({ index }) => index === address.parameter);
  const value = parameter?.values[address.variation];
  if (!module || value == null) throw new Error("The Nord G2 parameter is unavailable.");
  return {
    address: { ...address, type: module.type ?? 0 }, parameter, value,
    context: { version: patch.version, topology: patch.topology, activeVariation: patch.activeVariation }
  };
}

export class NordG2ParameterAdapter {
  constructor(usb) {
    this.usb = usb;
  }

  async discover(slot) {
    const { version, sections } = await this.usb.readPatch(slot);
    return { version, ...parseNordG2Patch(sections) };
  }

  async read(address) {
    const patch = await this.discover(address.slot);
    return nordG2Target(patch, address);
  }

  async #verify(target, value) {
    const actual = await this.read(target.address);
    if (!sameContext(actual, target) || actual.value !== target.value) {
      throw new Error("The Nord G2 patch or parameter changed. Read it again before writing.");
    }
    if (!Number.isInteger(value) || !Number.isInteger(actual.parameter.min) ||
        value < actual.parameter.min || value > actual.parameter.max) {
      throw new Error("The value is outside the Nord G2 parameter’s known range.");
    }
    return actual;
  }

  async #transmit(actual, value) {
    if (value === actual.value) return actual;
    await this.usb.writeModuleParameter({ ...actual.address, version: actual.context.version }, value);
    await delay(20);
    const observed = await this.read(actual.address);
    if (!sameContext(observed, actual) || observed.value !== value) {
      throw new Error("Could not verify the Nord G2 write by reading the patch back.");
    }
    return observed;
  }

  async write(target, value) {
    return this.#transmit(await this.#verify(target, value), value);
  }

  async testAndRestore(target, value) {
    const original = await this.#verify(target, value);
    if (value === original.value) throw new Error("Enter a test value different from the current value.");
    let observed;
    let testError;
    try {
      observed = await this.#transmit(original, value);
    } catch (error) {
      testError = error;
    }
    try {
      const current = observed || await this.read(original.address);
      if (!sameContext(current, original)) throw new Error("The patch changed during the test.");
      if (current.value === value) await this.write(current, original.value);
      else if (current.value !== original.value) throw new Error("The parameter changed during the test.");
    } catch (error) {
      throw new Error(`Could not safely restore the Nord G2 parameter to ${original.value}. ${error.message}`, { cause: error });
    }
    if (testError) throw testError;
    return { tested: observed.value, restored: original.value };
  }
}
