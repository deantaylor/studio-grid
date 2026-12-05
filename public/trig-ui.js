const conditions = [
  ["none", "None"], ["probability", "PROB"], ["fill", "FILL"], ["not_fill", "NOT FILL"],
  ["cycle", "A:B"], ["not_cycle", "NOT A:B"],
  ["pre", "PRE"], ["not_pre", "NOT PRE"], ["nei", "NEI"], ["not_nei", "NOT NEI"],
  ["first", "1ST"], ["not_first", "NOT 1ST"], ["last", "LST"], ["not_last", "NOT LST"]
];

export function trigKeyLabel(trig) {
  const rule = trig.condition === "none" && trig.pitch ? trig.pitch : trig;
  const inverted = rule.condition.startsWith("not_");
  const condition = inverted ? rule.condition.slice(4) : rule.condition;
  const text = condition === "cycle" ? `${rule.a}:${rule.b}`
    : condition === "probability" ? `${rule.probability}%`
    : condition === "none" ? "" : conditions.find(([value]) => value === condition)?.[1] || "";
  return { text, inverted };
}

export function mountTrigEditor({ read, send }) {
  const dialog = document.getElementById("trig-editor");
  const form = dialog.querySelector("form");
  const title = document.getElementById("trig-editor-title");
  const pitchToggle = form.elements.pitchEnabled;
  const pitchFields = form.querySelector("[data-pitch]");
  let target;

  function mountRule(group, defaultLabel = "None") {
    const condition = group.querySelector("select");
    const cycle = group.querySelector("[data-cycle]");
    const probabilityField = group.querySelector("[data-probability]");
    const probability = probabilityField.querySelector("input");
    condition.replaceChildren(...conditions.map(([value, label]) => new Option(value === "none" ? defaultLabel : label, value)));

    let a = 1;
    let b = 1;
    function makeNumberButtons(parameter, select) {
      const row = cycle.querySelector(`[data-cycle-${parameter.toLowerCase()}]`);
      return Array.from({ length: 8 }, (_, index) => {
        const value = index + 1;
        const button = document.createElement("button");
        button.type = "button";
        button.className = "icon-btn icon-btn-plain";
        button.setAttribute("aria-label", `${parameter} = ${value}`);
        const icon = document.createElement("i");
        icon.className = `iconoir-number-${value}-square`;
        icon.setAttribute("aria-hidden", "true");
        button.append(icon);
        button.onclick = () => {
          select(value);
          renderNumbers();
        };
        row.append(button);
        return button;
      });
    }

    const aButtons = makeNumberButtons("A", (value) => {
      a = value;
      b = Math.max(a, b);
    });
    const bButtons = makeNumberButtons("B", (value) => {
      b = value;
      a = Math.min(a, b);
    });

    function renderNumbers() {
      aButtons.forEach((button, index) => button.setAttribute("aria-pressed", String(a === index + 1)));
      bButtons.forEach((button, index) => button.setAttribute("aria-pressed", String(b === index + 1)));
    }

    function updateFields() {
      cycle.hidden = !condition.value.endsWith("cycle");
      probabilityField.hidden = probability.disabled = condition.value !== "probability";
    }

    condition.onchange = updateFields;
    return {
      load(rule) {
        condition.value = rule?.condition || "none";
        a = rule?.a ?? 1;
        b = rule?.b ?? 1;
        probability.value = rule?.probability ?? 100;
        renderNumbers();
        updateFields();
      },
      value() {
        if (condition.value.endsWith("cycle")) return { condition: condition.value, a, b };
        if (condition.value === "probability") return { condition: condition.value, probability: probability.valueAsNumber };
        return { condition: condition.value };
      }
    };
  }

  const gate = mountRule(form.querySelector("[data-gate]"));
  const pitch = mountRule(pitchFields, "Same as execution");
  function showPitch() {
    pitchFields.hidden = !pitchToggle.checked;
    pitchFields.disabled = !pitchToggle.checked || pitchToggle.disabled;
  }
  pitchToggle.onchange = showPitch;
  form.querySelector("[data-cancel]").onclick = () => dialog.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    const trig = gate.value();
    if (pitchToggle.checked) trig.pitch = { ...pitch.value(), semitones: form.elements.semitones.valueAsNumber };
    else if (pitchToggle.disabled && target.trig?.pitch) trig.pitch = target.trig.pitch;
    if (send({ type: "set_trig", page: target.page, pattern: target.pattern, step: target.step, trig })) dialog.close();
  };

  return ({ page, pattern, step }, { pitched = false } = {}) => {
    if (dialog.open || document.querySelector("dialog[open]")) return;
    const trig = read(page, pattern, step);
    target = { page, pattern, step, trig };
    title.textContent = `Step ${step + 1} conditions`;
    gate.load(trig);
    pitch.load(trig?.pitch);
    pitchToggle.closest("label").hidden = !pitched;
    pitchToggle.disabled = !pitched;
    pitchToggle.checked = pitched && !!trig?.pitch;
    form.elements.semitones.value = trig?.pitch?.semitones ?? 12;
    showPitch();
    dialog.showModal();
  };
}

export function mountFill(send) {
  const button = document.getElementById("fill-btn");
  let press = null;

  function beginPress(id) {
    if (press !== null) return false;
    press = id;
    send({ type: "fill_hold", active: true });
    return true;
  }

  function endPress(id) {
    if (press === null || press !== id) return;
    press = null;
    send({ type: "fill_hold", active: false });
  }

  function cancelPress() {
    endPress(press);
  }

  button.onpointerdown = (event) => {
    if (event.button === 0 && beginPress(event.pointerId)) button.setPointerCapture(event.pointerId);
  };
  button.onpointerup = button.onpointercancel = button.onlostpointercapture = (event) => endPress(event.pointerId);
  button.onkeydown = (event) => {
    if (event.key !== " " && event.key !== "Enter") return;
    event.preventDefault();
    if (!event.repeat) beginPress(event.key);
  };
  window.addEventListener("keyup", (event) => endPress(event.key));
  button.onblur = cancelPress;
  window.addEventListener("blur", cancelPress);
  window.addEventListener("pagehide", cancelPress);
  return ({ active }) => button.setAttribute("aria-pressed", String(active));
}
