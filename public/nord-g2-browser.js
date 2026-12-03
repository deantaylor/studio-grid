export function mountNordG2Browser(send) {
  const dialog = document.getElementById("g2-browser");
  const slot = dialog.querySelector("[name=slot]");
  const area = dialog.querySelector("[name=area]");
  const variation = dialog.querySelector("[name=variation]");
  const module = dialog.querySelector("[name=module]");
  const parameter = dialog.querySelector("[name=parameter]");
  const testValue = dialog.querySelector("[name=test-value]");
  const test = dialog.querySelector("[data-test]");
  const status = dialog.querySelector("[role=status]");
  const values = dialog.querySelector(".g2-parameter-values");
  const opener = document.getElementById("g2-open-browser");
  let serial = 0;
  let patch = null;
  let timeout = null;
  let reading = false;

  function selectedModule() {
    return patch?.areas.find((entry) => entry.id === Number(area.value))?.modules
      .find((entry) => entry.id === Number(module.value));
  }

  function renderValues() {
    const selected = selectedModule();
    values.replaceChildren();
    for (const parameter of selected?.parameters || []) {
      const label = document.createElement("dt");
      label.textContent = parameter.name;
      const value = document.createElement("dd");
      const current = parameter.values[variation.value];
      value.textContent = current ?? "—";
      if (Number.isInteger(parameter.min)) value.title = `Native range ${parameter.min}–${parameter.max}`;
      if (parameter.midiCC) label.title = `MIDI CC ${parameter.midiCC.join(", ")}`;
      values.append(label, value);
    }
    parameter.replaceChildren(...(selected?.parameters || [])
      .filter((entry) => Number.isInteger(entry.min) && entry.values[variation.value] != null)
      .map((entry) => new Option(entry.name, entry.index)));
    resetTestValue();
  }

  function selectedParameter() {
    return parameter.value === "" ? null : selectedModule()?.parameters
      .find((entry) => entry.index === Number(parameter.value));
  }

  function updateTest() {
    const selected = selectedParameter();
    parameter.disabled = reading || !parameter.options.length;
    testValue.disabled = reading || !selected;
    test.disabled = testValue.disabled || !testValue.checkValidity() ||
      !Number.isInteger(testValue.valueAsNumber) || selected.values[variation.value] === testValue.valueAsNumber;
  }

  function resetTestValue() {
    const selected = selectedParameter();
    testValue.value = selected?.values[variation.value] ?? "";
    testValue.min = selected?.min ?? "";
    testValue.max = selected?.max ?? "";
    updateTest();
  }

  function renderModules() {
    const group = patch?.areas.find((entry) => entry.id === Number(area.value));
    module.replaceChildren(...(group?.modules || []).map((entry) => new Option(entry.name, entry.id)));
    module.disabled = !module.options.length;
    renderValues();
  }

  function setReading(pending) {
    reading = pending;
    area.disabled = pending || !area.options.length;
    variation.disabled = pending || !variation.options.length;
    module.disabled = pending || !module.options.length;
    updateTest();
    if (!pending) {
      clearTimeout(timeout);
      timeout = null;
    }
  }

  function clearPatch() {
    patch = null;
    area.replaceChildren();
    variation.replaceChildren();
    area.disabled = true;
    variation.disabled = true;
    renderModules();
  }

  function request(data, busyMessage) {
    const sent = send({ ...data, slot: Number(slot.value), requestId: ++serial });
    status.textContent = sent ? busyMessage : "Studio Grid is disconnected.";
    if (sent) {
      setReading(true);
      timeout = setTimeout(() => {
        serial++;
        setReading(false);
        status.textContent = "Studio Grid did not receive the Nord G2 reply. Try reading the slot again.";
      }, 9500);
    }
  }

  function read() {
    clearPatch();
    request({ type: "g2_read_patch" }, "Reading the loaded patch over USB…");
  }

  test.onclick = () => {
    const selected = selectedParameter();
    if (test.disabled || !selected) return;
    const target = {
      address: { slot: Number(slot.value), area: Number(area.value), module: Number(module.value),
        parameter: selected.index, variation: Number(variation.value), type: selectedModule().type ?? 0 },
      context: { version: patch.version, topology: patch.topology, activeVariation: patch.activeVariation },
      value: selected.values[variation.value]
    };
    request({ type: "g2_test_parameter", target, value: testValue.valueAsNumber }, "Testing and restoring the Nord G2 value…");
  };
  parameter.onchange = resetTestValue;
  testValue.oninput = updateTest;

  opener.onclick = () => {
    slot.value = opener.dataset.slot;
    dialog.showModal();
    read();
  };
  for (const close of dialog.querySelectorAll("[data-close]")) close.onclick = () => dialog.close();
  dialog.onclose = () => { serial++; setReading(false); };
  area.onchange = renderModules;
  module.onchange = variation.onchange = renderValues;
  function showPatch(next) {
    const previous = patch?.topology === next.topology && {
      area: area.value, module: module.value, parameter: parameter.value, variation: variation.value,
      test: testValue.valueAsNumber, original: selectedParameter()?.values[variation.value]
    };
    patch = next;
    area.replaceChildren(...patch.areas.filter((group) => group.modules.length).map((group) => new Option(group.name, group.id)));
    variation.replaceChildren(...patch.variations.map((index) => new Option(String(index + 1), index)));
    if (previous) area.value = previous.area;
    variation.value = previous && patch.variations.includes(Number(previous.variation)) ?
      previous.variation : String(patch.activeVariation);
    area.disabled = !area.options.length;
    variation.disabled = !variation.options.length;
    status.textContent = area.options.length ? "Parameter values and defaults from the loaded patch." : "This slot contains no module parameters.";
    renderModules();
    if (previous && [...module.options].some((option) => option.value === previous.module)) {
      module.value = previous.module;
      renderValues();
      if ([...parameter.options].some((option) => option.value === previous.parameter)) {
        parameter.value = previous.parameter;
        resetTestValue();
        if (Number.isInteger(previous.test) && previous.test !== previous.original) {
          testValue.value = previous.test;
          updateTest();
        }
      }
    }
  }
  return {
    updatePatch({ slot: currentSlot, patch: next }) {
      if (!dialog.open || reading || Number(slot.value) !== currentSlot) return;
      if (next) showPatch(next);
      else {
        clearPatch();
        status.textContent = "The loaded patch or variation changed.";
      }
    },
    receive(message) {
      if (!dialog.open || message.requestId !== serial) return;
      setReading(false);
      if (message.error) {
        status.textContent = message.error;
        return;
      }
      if (message.test) {
        status.textContent = `Read back ${message.test.tested} and restored ${message.test.restored}.`;
        resetTestValue();
        return;
      }
      showPatch(message.patch);
    }
  };
}
