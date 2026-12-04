// UK CBAM £50,000 threshold calculator: the page's UI (plainlab.dev/cbam/calculator/).
// Ported from Iris's prototype (design/prototype/assets/calculator.js). The rules and wording live in
// the tested modules in src/cbam/ (copied next to this file by the build); this file only reads the
// page, calls them and draws the result. No libraries, no network calls (the two sign-up forms are
// handled by /assets/forms.js), no inline styles. Every user-supplied string is written with
// textContent, never innerHTML. Data lives in localStorage under plainlab.cbam.*.v1 and nowhere else.
import { POLICY_URL, START_DATE, WORK_OUT_URL, EXCLUSIONS_URL, isISODate } from "./calc.js?v=fd33e5d2";
import { buildGoodsIndex } from "./calc.js?v=fd33e5d2";
import { buildCountries } from "./countries.js?v=d7b90dd7";
import {
  COLLECTION_URL, GOODS_URL, INFERRED_7204, RECORDS_URL, SAMPLE_AS_OF, THRESHOLD_LABEL, TARIFF_URL,
  codeCheckView, computeResult, hasFullMonthlyCheck, parseProcedure, countFrom, describeRow, forwardDefault, groupCode, kgText, longDate, makeRecord, money,
  needsFullCodeText, plural, recordResultWords, runForward, sampleRows, shortDate, todayIso, validateForm,
} from "./logic.js?v=fb9f13a7";
import { MAX_BYTES, readCsv, toCsv } from "./csv.js?v=b2b5537e";
import { createStore } from "./store.js?v=4043af32";
import goodsData from "./goods-data.js?v=b23b4a07";
import countriesData from "./countries-data.js?v=7d035c16";

const index = buildGoodsIndex(goodsData);
const countries = buildCountries(countriesData);
const knownCodes = new Set(countries.all.map((c) => c.code));

/* ---------- tiny DOM helpers ---------- */
const $ = (id) => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`calculator: missing #${id}`);
  return el;
};
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (v !== false && v !== null && v !== undefined) el.setAttribute(k, v === true ? "" : v);
  }
  append(el, kids);
  return el;
}
function append(el, kid) {
  if (kid === null || kid === undefined || kid === false) return;
  if (Array.isArray(kid)) kid.forEach((k) => append(el, k));
  else el.appendChild(typeof kid === "string" ? document.createTextNode(kid) : kid);
}
const link = (href, text, label) => h("a", { href, rel: "noopener", "aria-label": label ?? null, text });
const empty = (el) => { el.replaceChildren(); return el; };
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 10));

/* ---------- storage ---------- */
let storage = null;
try { storage = window.localStorage; } catch { storage = null; }
const store = createStore(storage, (code) => knownCodes.has(code));
let rows = store.loadRows();
let records = store.loadRecords();
const warnIfBlocked = () => { if (store.blocked()) $("storage-warning").hidden = false; };
const saveRows = () => { const ok = store.saveRows(rows); warnIfBlocked(); return ok; };
const saveRecords = () => { const ok = store.saveRecords(records); warnIfBlocked(); return ok; };
warnIfBlocked();

/* ---------- state ---------- */
const state = { editing: null, fwd: null, showAllChecks: false, undo: null };
const asOfInput = $("asof");
// A year past 2100 (a typo like 9999) is ignored, like an empty field: the result uses today.
const asOf = () => (isISODate(asOfInput.value) && asOfInput.value <= "2100-12-31" ? asOfInput.value : todayIso());

function setStatus(el, kind, content) {
  empty(el);
  el.className = "status" + (kind ? " " + kind : "");
  append(el, content);
  el.hidden = !content;
}
const focusStatus = (el) => { el.hidden = false; el.focus(); };
const hideStatus = (el) => { el.hidden = true; empty(el); };

/* ---------- rows: list ---------- */
const describe = (r) => describeRow(r, index, countries);
function reasonNode(d) {
  const span = h("span", { class: "reason" }, "Why: ");
  d.reasons.forEach((r, i) => {
    if (i) span.append("; ");
    span.append(r.text + " (", link(r.url, "HMRC rule", "HMRC rule: " + r.text), ")");
  });
  span.append(".");
  return span;
}
function warningNodes(d) {
  return d.warnings.map((w) => h("span", { class: "reason warn-line" }, "Check: " + w.text + " ", link(w.url, "HMRC's list", "HMRC's iron and steel goods list"), "."));
}
const pillFor = (d) => (d.counts ? h("span", { class: "pill pill-ok", text: "Counts" }) : h("span", { class: "pill pill-no", text: "Doesn't count" }));
const procText = (r) => (r.procedure === "temporary_or_special" ? "Temporary admission or special procedure" : "Normal import");
const rowLabel = (r) => money(r.valuePence) + " on " + shortDate(r.date);
const byDateDesc = (a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0);
const reasonsText = (d) => d.reasons.map((x) => x.text).join("; ");

function renderRows() {
  const region = empty($("rows-region"));
  $("sample-remove-btn").hidden = !rows.some((r) => r.sample);
  if (!rows.length) {
    region.append(h("div", { class: "empty" },
      h("h3", { text: "No imports yet" }),
      h("p", { text: "Add your first import, or import a CSV. To see how the result looks first, try fake sample data." }),
      h("div", { class: "actions" },
        h("button", { type: "button", class: "btn", onclick: () => openForm() }, "Add your first import"),
        h("button", { type: "button", class: "btn btn-line", onclick: loadSample }, "Try fake sample data"))));
    return;
  }
  const list = [...rows].sort(byDateDesc);
  const described = new Map(list.map((r) => [r.id, describe(r)]));
  const nCount = list.filter((r) => described.get(r.id).counts).length;
  region.append(h("div", { class: "list-head" },
    h("h3", { text: plural(rows.length, "import") + " in your list" }),
    h("p", { class: "small", text: `${nCount} of ${rows.length} count toward the total.` })));

  const cards = h("ul", { class: "rows-cards", "aria-label": "Your imports" });
  for (const r of list) {
    const d = described.get(r.id);
    cards.append(h("li", { class: "row-card" },
      h("div", { class: "row-top" }, h("strong", { text: shortDate(r.date) }), h("span", { class: "money", text: money(r.valuePence) })),
      h("p", { class: "row-sub", text: [groupCode(r.code), r.desc, countries.name(r.origin), r.kg !== null ? kgText(r.kg) : ""].filter(Boolean).join(" · ") }),
      h("p", { class: "row-sub", text: procText(r) + (r.notes ? " · Note: " + r.notes : "") }),
      h("p", null, pillFor(d), d.counts ? null : reasonNode(d), warningNodes(d)),
      rowActions(r)));
  }
  region.append(cards);

  const body = h("tbody");
  for (const r of list) {
    const d = described.get(r.id);
    body.append(h("tr", null,
      h("th", { scope: "row", text: shortDate(r.date) }),
      h("td", { text: groupCode(r.code) }),
      h("td", null, r.desc || h("span", { class: "muted", text: "No description" }),
        h("span", { class: "small", text: [r.kg !== null ? kgText(r.kg) : "", procText(r), r.notes ? "Note: " + r.notes : ""].filter(Boolean).join(" · ") })),
      h("td", { text: countries.name(r.origin) }),
      h("td", { class: "num", text: money(r.valuePence) }),
      h("td", null, pillFor(d), d.counts ? null : reasonNode(d), warningNodes(d)),
      h("td", null, rowActions(r))));
  }
  region.append(h("div", { class: "rows-table" },
    h("div", { class: "scroll", role: "region", "aria-label": "Your imports, as a table", tabindex: "0" },
      h("table", null,
        h("thead", null, h("tr", null, ["Tax-point date", "Commodity code", "Description", "Origin", "Value", "Counts toward the total?", "Actions"].map((t) => h("th", { scope: "col", text: t })))),
        body))));
}
function rowActions(r) {
  return h("div", { class: "row-actions" },
    h("button", { type: "button", class: "btn btn-line btn-sm", "aria-label": "Edit import of " + rowLabel(r), onclick: () => openForm(r) }, "Edit"),
    h("button", { type: "button", class: "btn btn-line btn-sm btn-danger", "aria-label": "Delete import of " + rowLabel(r), onclick: () => deleteRow(r) }, "Delete"));
}

/* ---------- rows: add / edit ---------- */
const form = $("row-form");
(function fillCountries() {
  const sel = $("f-country");
  sel.append(h("option", { value: "", text: "Choose a country" }));
  const groups = [
    ["European Union", (c) => c.group === "EU"],
    ["EEA (not in the EU) and Switzerland", (c) => c.group === "EEA" || c.group === "CH"],
    ["Other countries", (c) => c.group !== "EU" && c.group !== "EEA" && c.group !== "CH"],
  ];
  for (const [label, test] of groups) {
    sel.append(h("optgroup", { label }, countries.all.filter(test).map((c) => h("option", { value: c.code, text: c.name }))));
  }
})();

function clearErrors(f) {
  f.querySelectorAll(".err").forEach((n) => n.remove());
  f.querySelectorAll("[aria-invalid]").forEach((el) => {
    el.removeAttribute("aria-invalid");
    const d = el.getAttribute("data-desc");
    if (d !== null) { if (d) el.setAttribute("aria-describedby", d); else el.removeAttribute("aria-describedby"); }
  });
}
function markError(id, msg) {
  const el = $(id);
  const err = h("span", { class: "err", id: id + "-err", text: msg });
  if (!el.hasAttribute("data-desc")) el.setAttribute("data-desc", el.getAttribute("aria-describedby") ?? "");
  el.setAttribute("aria-invalid", "true");
  el.setAttribute("aria-describedby", ((el.getAttribute("data-desc") ?? "") + " " + err.id).trim());
  el.closest(".field").append(err);
  return el;
}
function readForm() {
  return {
    date: $("f-date").value, code: $("f-code").value, desc: $("f-desc").value, value: $("f-value").value, kg: $("f-kg").value,
    country: $("f-country").value, procedure: form.elements.namedItem("procedure").value, notes: $("f-notes").value,
  };
}
const poundsText = (pence) => (pence % 100 === 0 ? String(pence / 100) : (pence / 100).toFixed(2));

function openForm(row) {
  state.editing = row ? row.id : null;
  clearErrors(form);
  form.reset();
  $("row-form-error").hidden = true;
  empty($("row-preview"));
  $("row-form-title").textContent = row ? "Edit import" : "Add an import";
  $("row-save").textContent = row ? "Save changes" : "Save import";
  if (row) {
    $("f-date").value = row.date;
    $("f-code").value = groupCode(row.code);
    $("f-desc").value = row.desc;
    $("f-value").value = poundsText(row.valuePence);
    $("f-kg").value = row.kg === null ? "" : String(row.kg);
    $("f-country").value = row.origin;
    $("f-notes").value = row.notes;
    form.elements.namedItem("procedure").value = row.procedure === "normal" ? "normal" : "special";
    previewRow();
  }
  hideStatus($("rows-status"));
  form.hidden = false;
  $("add-btn").setAttribute("aria-expanded", "true");
  $("csv-panel").hidden = true;
  $("csv-btn").setAttribute("aria-expanded", "false");
  form.scrollIntoView({ block: "nearest" });
  $("f-date").focus();
}
function closeForm(focusEl) {
  form.hidden = true;
  state.editing = null;
  $("add-btn").setAttribute("aria-expanded", "false");
  if (focusEl) focusEl.focus();
}
function previewRow() {
  const v = readForm();
  const box = empty($("row-preview"));
  const code = v.code.replace(/[\s.-]/g, "");
  if (!isISODate(v.date) || !/^\d{8,10}$/.test(code) || !v.country) return;
  const d = describe({ date: v.date, code, valuePence: 1, origin: v.country, procedure: parseProcedure(v.procedure) ?? "normal" });
  if (d.counts) box.append(h("p", null, h("strong", { text: "This import counts toward your total." }), warningNodes(d)));
  else box.append(h("p", null, h("strong", { text: "This import won't count toward your total. " }), cap(reasonsText(d)) + ".", warningNodes(d)));
}
for (const id of ["f-date", "f-code", "f-country"]) $(id).addEventListener("change", previewRow);
form.querySelectorAll('input[name="procedure"]').forEach((r) => r.addEventListener("change", previewRow));

form.addEventListener("submit", (e) => {
  e.preventDefault();
  clearErrors(form);
  const res = validateForm(readForm(), countries);
  if ("errors" in res) {
    let first = null;
    for (const [field, msg] of res.errors) {
      const el = markError("f-" + field, msg);
      first ??= el;
    }
    const box = $("row-form-error");
    box.textContent = "Please fix the highlighted fields.";
    box.hidden = false;
    first.focus();
    return;
  }
  $("row-form-error").hidden = true;
  const editing = Boolean(state.editing);
  const row = { id: state.editing ?? uid(), ...res.row };
  if (editing) rows = rows.map((r) => (r.id === row.id ? row : r));
  else rows.push(row);
  const saved = saveRows();
  closeForm();
  state.undo = null;
  const d = describe(row);
  setStatus($("rows-status"), saved ? "ok" : "bad",
    (editing ? "Saved changes to the import of " : "Added the import of ") + rowLabel(row) + ". " +
    (d.counts ? "It counts toward your total." : "It doesn't count: " + reasonsText(d) + ".") +
    (saved ? "" : " We couldn't save it in this browser, so it will be lost when you close the page. Export a CSV to keep it."));
  renderAll();
  focusStatus($("rows-status"));
});
$("add-btn").addEventListener("click", () => (form.hidden ? openForm() : closeForm($("add-btn"))));
$("row-cancel").addEventListener("click", () => closeForm($("add-btn")));

function deleteRow(r) {
  const at = rows.findIndex((x) => x.id === r.id);
  rows = rows.filter((x) => x.id !== r.id);
  saveRows();
  state.undo = { kind: "row", item: r, at };
  setStatus($("rows-status"), "info", [
    "Deleted the import of " + rowLabel(r) + ". ",
    h("button", { type: "button", class: "btn btn-line btn-sm", onclick: undo }, "Undo"),
  ]);
  renderAll();
  focusStatus($("rows-status"));
}
function undo() {
  const u = state.undo;
  if (!u) return;
  if (u.kind === "row") { rows.splice(Math.min(u.at, rows.length), 0, u.item); saveRows(); }
  else { records.splice(Math.min(u.at, records.length), 0, u.item); saveRecords(); }
  state.undo = null;
  const target = u.kind === "row" ? $("rows-status") : $("record-status");
  setStatus(target, "ok", u.kind === "row" ? "Restored the import of " + rowLabel(u.item) + "." : "Restored the record for " + longDate(u.item.asOf) + ".");
  renderAll();
  focusStatus(target);
}

/* ---------- rows: export, sample data ---------- */
function download(name, text) {
  const a = h("a", { href: URL.createObjectURL(new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" })), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$("export-btn").addEventListener("click", () => {
  if (!rows.length) {
    setStatus($("rows-status"), "info", "There's nothing to export yet. Add an import first.");
    return focusStatus($("rows-status"));
  }
  download(`plainlab-cbam-imports-${todayIso()}.csv`, toCsv(rows, describe));
  setStatus($("rows-status"), "ok", "Downloaded " + plural(rows.length, "import") + " as a CSV file. You can import the same file again later.");
  focusStatus($("rows-status"));
});
function loadSample() {
  rows.push(...sampleRows(uid));
  saveRows();
  asOfInput.value = SAMPLE_AS_OF;
  setStatus($("rows-status"), "ok", `Added 10 fake sample imports and set the check date to ${longDate(SAMPLE_AS_OF)}. Remove them with “Remove sample rows”.`);
  renderAll();
  focusStatus($("rows-status"));
}
$("sample-remove-btn").addEventListener("click", () => {
  const n = rows.filter((r) => r.sample).length;
  rows = rows.filter((r) => !r.sample);
  saveRows();
  asOfInput.value = todayIso();
  setStatus($("rows-status"), "ok", "Removed " + plural(n, "sample row") + ".");
  renderAll();
  focusStatus($("rows-status"));
});

/* ---------- rows: CSV import ---------- */
const csvFile = $("csv-file");
const csvOut = $("csv-result");
$("csv-btn").addEventListener("click", () => {
  const open = $("csv-panel").hidden;
  $("csv-panel").hidden = !open;
  $("csv-btn").setAttribute("aria-expanded", String(open));
  if (open) {
    closeForm();
    empty(csvOut);
    csvFile.value = "";
    $("csv-panel").scrollIntoView({ block: "nearest" });
    csvFile.focus();
  }
});
$("csv-close").addEventListener("click", () => {
  $("csv-panel").hidden = true;
  $("csv-btn").setAttribute("aria-expanded", "false");
  $("csv-btn").focus();
});
const csvBad = (msg) => csvOut.append(h("div", { class: "tool-result bad" }, h("p", null, h("strong", { text: "We couldn't read that file." })), h("p", { text: msg })));
csvFile.addEventListener("change", () => {
  const file = csvFile.files && csvFile.files[0];
  empty(csvOut);
  if (!file) return;
  if (file.size > MAX_BYTES) return csvBad(`It's ${(file.size / 1048576).toFixed(1)} MB. The calculator takes files up to 1 MB.`);
  if (!/\.csv$/i.test(file.name) && !/csv|text\/plain/.test(file.type)) return csvBad("That doesn't look like a CSV file. In Excel or Sheets, choose Save as or Download, then CSV.");
  csvOut.append(h("p", { class: "muted", text: `Checking ${file.name}…` }));
  file.text().then(
    (text) => { empty(csvOut); showCsvPreview(readCsv(text, countries)); },
    () => { empty(csvOut); csvBad("Your browser couldn't open it. Try saving it again as a CSV."); },
  );
});
function showCsvPreview(res) {
  if ("fileError" in res) return csvBad(res.fileError);
  const good = res.rows.length;
  const badN = res.total - good;
  const box = h("div", { class: "tool-result " + (good ? (badN ? "partial" : "in") : "bad") });
  box.append(h("p", null, h("strong", {
    text: good
      ? `We read ${plural(res.total, "row")}. ${good.toLocaleString("en-GB")} ${good === 1 ? "is" : "are"} ready to add` + (badN ? `, and ${badN.toLocaleString("en-GB")} ${badN === 1 ? "has" : "have"} a problem.` : ".")
      : `None of the ${plural(res.total, "row")} can be added.`,
  })));
  if (res.errors.length) {
    const shown = res.errors.slice(0, 20);
    box.append(h("details", { open: true },
      h("summary", { text: `Problems we found (${res.errors.length.toLocaleString("en-GB")})` }),
      h("ul", { class: "list-plain" }, shown.map((m) => h("li", { text: m }))),
      res.errors.length > shown.length ? h("p", { class: "small", text: `…and ${(res.errors.length - shown.length).toLocaleString("en-GB")} more. Fix these first and the rest will show.` }) : null));
    box.append(h("p", { class: "small", text: good ? "Rows with problems are skipped. Fix them in your file and import it again, or add them one at a time." : "Fix the rows in your file and choose it again." }));
  }
  if (good) {
    let mode = "add";
    if (rows.length) {
      box.append(h("fieldset", { class: "choice" },
        h("legend", { text: `What should happen to your current ${plural(rows.length, "row")}?` }),
        h("label", { class: "radio" }, h("input", { type: "radio", name: "csvmode", value: "add", checked: true, onchange: () => { mode = "add"; } }), " Keep them and add these rows"),
        h("label", { class: "radio" }, h("input", { type: "radio", name: "csvmode", value: "replace", onchange: () => { mode = "replace"; } }), " Replace them with these rows"),
        h("p", { class: "hint", text: "If you're importing a corrected version of a file you've already imported, choose Replace so rows aren't added twice." })));
    }
    box.append(h("div", { class: "actions" },
      h("button", {
        type: "button", class: "btn", onclick: () => {
          const before = rows.length;
          const added = res.rows.map((r) => ({ id: uid(), ...r }));
          rows = mode === "replace" ? added : rows.concat(added);
          const saved = saveRows();
          state.undo = null;
          $("csv-panel").hidden = true;
          $("csv-btn").setAttribute("aria-expanded", "false");
          csvFile.value = "";
          empty(csvOut);
          setStatus($("rows-status"), saved ? "ok" : "bad",
            (mode === "replace" ? `Replaced ${plural(before, "row")} with ` : "Added ") + plural(good, "import") + " from your file." +
            (badN ? ` ${plural(badN, "row")} ${badN === 1 ? "was" : "were"} skipped.` : "") +
            (saved ? "" : " We couldn't save them in this browser, so they will be lost when you close the page."));
          renderAll();
          focusStatus($("rows-status"));
        },
      }, "Add " + plural(good, "import") + (rows.length ? " from the file" : "")),
      h("button", { type: "button", class: "btn btn-line", onclick: () => { empty(csvOut); csvFile.value = ""; csvFile.focus(); } }, "Cancel")));
  }
  csvOut.append(box);
}

/* ---------- commodity code check ---------- */
const codeInput = $("code-input");
$("code-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const out = empty($("code-result"));
  const v = codeCheckView(codeInput.value, index);
  if (v.tone === "bad") codeInput.setAttribute("aria-invalid", "true");
  else codeInput.removeAttribute("aria-invalid");
  const box = h("div", { class: "tool-result " + v.tone }, h("h3", { text: v.title }));
  v.body.forEach((p) => box.append(h("p", { text: p })));
  if (v.notListed) {
    box.append(h("p", null, "Check the code on your import record, or look it up in the ", link(TARIFF_URL, "UK Integrated Online Tariff"), ". Then check HMRC's ", link(GOODS_URL, "CBAM goods lists"), " yourself."));
  }
  if (v.link) box.append(h("p", null, link(v.link.href, v.link.text)));
  if (v.warning) box.append(h("p", { class: "warn" }, h("strong", { text: "Check this. " }), v.warning.text + " ", link(v.warning.url, "HMRC's iron and steel goods list"), "."));
  out.append(box);
});

/* ---------- result ---------- */
const compute = () => computeResult(rows, index, asOf(), state.fwd);
const workOutLink = (text = "HMRC, Work out the date you'll need to register for CBAM") => link(WORK_OUT_URL, text);
const pillTotal = (reached) => (reached ? h("span", { class: "pill pill-reached", text: THRESHOLD_LABEL + " or more" }) : h("span", { class: "pill pill-below", text: "Below " + THRESHOLD_LABEL }));

function renderResult(r) {
  const card = empty($("result-card"));
  card.className = "result-card" + (r.first ? " reached" : !r.rowCount ? " empty" : "");
  if (!r.rowCount) {
    card.append(
      h("h3", { text: "No result yet" }),
      h("p", { class: "verdict", text: "Add your imports to see your result." }),
      h("p", { text: "HMRC's monthly check starts on 1 January 2027. Imports before that date don't count." }));
    return;
  }
  card.append(h("h3", { text: "Result as of " + longDate(r.asOf) }), h("p", { class: "verdict", text: r.sentence }));
  if (r.beforeStart || !r.check) {
    card.append(h("p", { text: `HMRC's 12-month check starts on 1 January 2027, so there's no total to show as of ${longDate(r.asOf)}.` }));
  } else {
    const c = r.check;
    card.append(h("div", { class: "figure" }, h("span", { class: "big", text: money(c.totalPence) }), pillTotal(c.reached)));
    card.append(h("p", {
      text: `Imports that count in the 12 months to ${longDate(c.checkDate)} (from ${longDate(countFrom(c))}).` +
        (c.checkDate !== r.asOf ? ` That's the latest monthly check on or before ${longDate(r.asOf)}.` : "") +
        (r.shortfallPence ? ` That's ${money(r.shortfallPence)} short of ${THRESHOLD_LABEL}.` : ""),
    }));
  }
  if (r.first) {
    card.append(h("p", null, "HMRC's guidance says you “may be liable to register for CBAM from the date your imports met the £50,000 registration threshold”. Registration opens on 1 January 2028. Source: ", workOutLink(), "."));
  } else {
    card.append(h("p", null, "Source: ", workOutLink(), "."));
  }
  card.append(h("p", { class: "small", text: `${r.countingCount} of ${plural(r.rowCount, "import")} count.` + (r.countingCount < r.rowCount ? " Each row in your list says why it doesn't." : "") }));
  const fullCode = needsFullCodeText(r);
  if (fullCode) card.append(h("p", { class: "warn", id: "needs-full-code" }, h("strong", { text: "Check this. " }), fullCode));
  if (r.earliest) {
    card.append(h("p", null, h("strong", { text: "Both tests are met on what you entered. " }),
      `The earlier of the two dates is ${longDate(r.earliest.date)}. HMRC's guidance explains which date to use when both apply: `, workOutLink("Work out the date you'll need to register"), "."));
  }
  if (rows.some((row) => describe(row).warnings.length)) {
    card.append(h("p", { class: "warn" }, h("strong", { text: "Check this. " }), INFERRED_7204.text + " ", link(INFERRED_7204.url, "HMRC's iron and steel goods list"), "."));
  }
}

function renderMonthly(r) {
  const region = empty($("monthly-region"));
  if (!r.rowCount) { region.append(h("p", { class: "muted", text: "Your monthly checks will appear here once you've added imports." })); return; }
  if (!r.checks.length) { region.append(h("p", { class: "muted", text: "The first monthly check is on 1 January 2027." })); return; }
  const firstDate = r.first?.checkDate;
  const shown = state.showAllChecks ? r.checks : r.checks.slice(-12);
  const body = h("tbody");
  for (const c of shown) {
    const isFirst = c.checkDate === firstDate;
    body.append(h("tr", { class: isFirst ? "first" : null },
      h("th", { scope: "row", text: longDate(c.checkDate) }),
      h("td", { class: "num", text: money(c.totalPence) }),
      h("td", null, pillTotal(c.reached), isFirst ? h("span", { class: "sub", text: "First check at or above " + THRESHOLD_LABEL }) : null)));
  }
  region.append(h("div", { class: "scroll tight", role: "region", "aria-labelledby": "monthly-cap", tabindex: "0" },
    h("table", { class: "monthly" },
      h("caption", { id: "monthly-cap", text: "Monthly checks from 1 January 2027" }),
      h("thead", null, h("tr", null, h("th", { scope: "col", text: "Check date" }), h("th", { scope: "col", class: "num", text: "Counting imports in the previous 12 months" }), h("th", { scope: "col", text: "Result" }))),
      body)));
  if (r.checks.length > 12) {
    region.append(h("p", { class: "more-row" }, h("button", {
      type: "button", class: "btn btn-line btn-sm", "aria-pressed": String(state.showAllChecks),
      onclick: () => { state.showAllChecks = !state.showAllChecks; renderMonthly(compute()); },
    }, state.showAllChecks ? "Show only the latest 12 checks" : `Show all ${r.checks.length} checks`)));
  }
  region.append(h("p", { class: "src" },
    "Each total covers the 12 months to the check date, starting the day before the same date a year earlier. HMRC's example: for 1 April 2028, from 31 March 2027 up to and including 1 April 2028. ",
    link(WORK_OUT_URL, "Source: HMRC"), "."));
}

/* ---------- forward test ---------- */
$("fwd-from").value = forwardDefault(todayIso());
$("fwd-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = $("fwd-form");
  const out = empty($("fwd-result"));
  clearErrors(f);
  const res = runForward($("fwd-amount").value, $("fwd-from").value);
  if ("errors" in res) {
    let first = null;
    for (const [field, msg] of res.errors) {
      const el = markError("fwd-" + field, msg);
      first ??= el;
    }
    first.focus();
    state.fwd = null;
    renderResult(compute());
    return;
  }
  const fw = res.forward;
  state.fwd = fw;
  const box = h("div", { class: "tool-result " + (fw.reached ? "in" : "partial") });
  if (fw.reached) {
    box.append(
      h("p", null, h("strong", { text: `Based on what you entered, you expect ${money(fw.amountPence)} of CBAM goods in the 30 days from ${longDate(fw.from)}. That's ${THRESHOLD_LABEL} or more.` })),
      h("p", null, "HMRC's guidance says you must register if you expect to import that much within the next 30 days. ", workOutLink("HMRC, Work out the date you'll need to register"), "."));
  } else {
    box.append(
      h("p", null, h("strong", { text: `Based on what you entered, you expect ${money(fw.amountPence)} in the 30 days from ${longDate(fw.from)}, which is below ${THRESHOLD_LABEL}.` })),
      h("p", { text: "The forward test isn't met on these figures. Run it again if your plans change." }));
  }
  out.append(box);
  renderResult(compute());
});

/* ---------- record, print, history ---------- */
const stamp = (iso) => {
  const d = new Date(iso);
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) + " at " + d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
};
const fwdWords = (f) => `${money(f.amountPence)} expected from ${longDate(f.from)}, ${f.reached ? THRESHOLD_LABEL + " or more" : "below " + THRESHOLD_LABEL}`;
$("record-btn").addEventListener("click", () => {
  const rec = makeRecord(compute(), state.fwd, uid(), new Date());
  const offerBefore = hasFullMonthlyCheck(records);
  records.unshift(rec);
  const ok = saveRecords();
  state.undo = null;
  const offerNow = !offerBefore && hasFullMonthlyCheck(records);
  setStatus($("record-status"), ok ? "ok" : "bad", `Recorded: check as of ${longDate(rec.asOf)}, ${recordResultWords(rec)}. ` +
    (ok ? `Saved in this browser on ${stamp(rec.savedAt)}.` : "We couldn't save it in this browser. Print a summary to keep a copy.") +
    (offerNow ? " Below your records: an optional Records vault that keeps them on file for you." : ""));
  renderRecords();
  renderVault();
  renderData();
  focusStatus($("record-status"));
});
function renderRecords() {
  const region = empty($("records-region"));
  if (!records.length) {
    region.append(h("div", { class: "empty" }, h("h3", { text: "No checks recorded yet" }), h("p", { text: "After you've added your imports, press “Record this check” to save today's result here." })));
    return;
  }
  region.append(h("h3", { class: "list-head", text: plural(records.length, "recorded check") }));
  const ul = h("ul", { class: "record-list", "aria-label": "Recorded checks" });
  for (const r of records) {
    ul.append(h("li", { class: "record" },
      h("h3", { text: "Check as of " + longDate(r.asOf) }),
      h("p", {
        text: `Recorded ${stamp(r.savedAt)}. Total ${recordResultWords(r)}` + (r.first ? `. First reached ${THRESHOLD_LABEL} on ${longDate(r.first)}` : "") +
          `. ${plural(r.rowCount, "import")} entered, ${r.countingCount} counting.` + (r.fwd ? ` Forward test: ${fwdWords(r.fwd)}.` : ""),
      }),
      h("button", {
        type: "button", class: "btn btn-line btn-sm btn-danger", "aria-label": `Delete the record for ${longDate(r.asOf)}, saved ${stamp(r.savedAt)}`,
        onclick: () => {
          const at = records.findIndex((x) => x.id === r.id);
          records = records.filter((x) => x.id !== r.id);
          saveRecords();
          state.undo = { kind: "record", item: r, at };
          setStatus($("record-status"), "info", [`Deleted the record for ${longDate(r.asOf)}. `, h("button", { type: "button", class: "btn btn-line btn-sm", onclick: undo }, "Undo")]);
          renderRecords();
          renderVault();
          renderData();
          focusStatus($("record-status"));
        },
      }, "Delete record")));
  }
  region.append(ul);
}

function renderPrint(r) {
  const box = empty($("print-summary"));
  const table = (head, bodyRows) => h("div", { class: "scroll" }, h("table", null, h("thead", null, h("tr", null, head.map((t) => h("th", { scope: "col", text: t })))), h("tbody", null, bodyRows)));
  box.append(
    h("h2", { class: "print-title", text: "UK CBAM £50,000 threshold check: summary" }),
    h("p", { text: `Prepared on ${longDate(todayIso())} with the PlainLab UK CBAM threshold calculator (plainlab.dev/cbam/calculator/). Check as of ${longDate(r.asOf)}.` }));
  if (!r.rowCount) box.append(h("p", { text: "No imports have been entered." }));
  else {
    box.append(h("h3", { text: "Result" }), h("p", null, h("strong", { text: r.sentence })));
    if (r.check) box.append(h("p", { text: `Counting imports in the 12 months to ${longDate(r.check.checkDate)}: ${money(r.check.totalPence)} (${r.check.reached ? THRESHOLD_LABEL + " or more" : "below " + THRESHOLD_LABEL}).` }));
    box.append(h("p", { text: `${r.countingCount} of ${plural(r.rowCount, "import")} count. Values are the values entered by the user.` }));
    const fullCode = needsFullCodeText(r);
    if (fullCode) box.append(h("p", { text: fullCode }));
    if (state.fwd) box.append(h("p", { text: `Forward test: ${money(state.fwd.amountPence)} expected in the 30 days from ${longDate(state.fwd.from)} (${state.fwd.reached ? THRESHOLD_LABEL + " or more" : "below " + THRESHOLD_LABEL}).` }));
    if (r.checks.length) {
      box.append(h("h3", { text: "Monthly checks from 1 January 2027" }));
      box.append(table(["Check date", "Counting imports in the previous 12 months", "Result"], r.checks.map((c) =>
        h("tr", null, h("th", { scope: "row", text: longDate(c.checkDate) }), h("td", { class: "num", text: money(c.totalPence) }), h("td", { text: c.reached ? THRESHOLD_LABEL + " or more" : "Below " + THRESHOLD_LABEL })))));
    }
    box.append(h("h3", { text: "Imports entered" }));
    box.append(table(["Tax-point date", "Code", "Description", "Origin", "Net kg", "Value", "Counts?"], [...rows].sort((a, b) => -byDateDesc(a, b)).map((row) => {
      const d = describe(row);
      return h("tr", null,
        h("th", { scope: "row", class: "nowrap", text: shortDate(row.date) }), h("td", { class: "nowrap", text: groupCode(row.code) }), h("td", { class: "desc", text: row.desc }),
        h("td", { text: countries.name(row.origin) }), h("td", { class: "num", text: row.kg === null ? "" : row.kg.toLocaleString("en-GB") }),
        h("td", { class: "num", text: money(row.valuePence) }), h("td", { text: d.counts ? "Yes" : "No: " + reasonsText(d) }));
    })));
  }
  if (records.length) {
    box.append(h("h3", { text: "Recorded checks" }));
    box.append(table(["Recorded on", "Check as of", "Total", "Result"], records.map((rec) =>
      h("tr", null, h("th", { scope: "row", text: stamp(rec.savedAt) }), h("td", { text: longDate(rec.asOf) }), h("td", { class: "num", text: money(rec.totalPence) }),
        h("td", { text: !rec.checkDate ? "Before monthly checks start" : rec.reached ? THRESHOLD_LABEL + " or more" : "Below " + THRESHOLD_LABEL })))));
  }
  box.append(h("h3", { text: "Rules used, from HMRC guidance (checked 4 December 2026)" }));
  box.append(h("ul", null,
    h("li", null, "Monthly check, 12-month window, first-reached date and 30-day forward test: ", link(WORK_OUT_URL, WORK_OUT_URL)),
    h("li", null, "Goods from the EU, EEA or Switzerland, and special procedures, don't count: ", link(EXCLUSIONS_URL, EXCLUSIONS_URL)),
    h("li", null, "Goods in scope: ", link(GOODS_URL, GOODS_URL)),
    h("li", null, "Value: we haven't confirmed which measure of value HMRC uses. See the policy summary: ", link(POLICY_URL, POLICY_URL)),
    h("li", null, "Records to keep: ", link(RECORDS_URL, RECORDS_URL)),
    h("li", null, "Registration: ", link(COLLECTION_URL, COLLECTION_URL))));
  box.append(h("p", null, h("strong", { text: "General information, not tax advice." }), " Based on what the user entered. Not checked by HMRC or PlainLab."));
}
$("print-btn").addEventListener("click", () => { renderPrint(compute()); window.print(); });
window.addEventListener("beforeprint", () => renderPrint(compute()));

/* ---------- your data ---------- */
function renderData() {
  $("data-summary").textContent = rows.length || records.length
    ? `You have ${plural(rows.length, "import")} and ${plural(records.length, "recorded check")} saved in this browser.`
    : "You have no imports or recorded checks saved in this browser.";
}
$("delete-all-btn").addEventListener("click", () => {
  hideStatus($("delete-status"));
  if (!rows.length && !records.length) {
    setStatus($("delete-status"), "ok", "There's nothing saved in this browser to delete.");
    return focusStatus($("delete-status"));
  }
  $("delete-text").textContent = `This removes ${plural(rows.length, "import")} and ${plural(records.length, "recorded check")} from this browser. It can't be undone, so export a CSV first if you want a copy. If you joined the reminder list or asked about the Records vault, we keep that email separately: write to hi@plainlab.dev to have it removed.`;
  $("delete-confirm").hidden = false;
  $("delete-all-btn").setAttribute("aria-expanded", "true");
  $("delete-title").focus();
});
$("delete-no").addEventListener("click", () => {
  $("delete-confirm").hidden = true;
  $("delete-all-btn").setAttribute("aria-expanded", "false");
  $("delete-all-btn").focus();
});
$("delete-yes").addEventListener("click", () => {
  rows = [];
  records = [];
  const ok = store.deleteAll();
  warnIfBlocked();
  state.fwd = null;
  state.undo = null;
  asOfInput.value = todayIso();
  $("fwd-form").reset();
  empty($("fwd-result"));
  $("fwd-from").value = forwardDefault(todayIso());
  hideStatus($("rows-status"));
  hideStatus($("record-status"));
  $("delete-confirm").hidden = true;
  $("delete-all-btn").setAttribute("aria-expanded", "false");
  closeForm();
  setStatus($("delete-status"), ok ? "ok" : "bad", ok
    ? "All your imports and recorded checks have been deleted from this browser."
    : "We've cleared your imports and recorded checks from this page, but your browser didn't let us confirm they were removed from storage. Clear this site's data in your browser settings to be sure.");
  renderAll();
  focusStatus($("delete-status"));
});

/* ---------- records vault offer ---------- */
// Offered only once the user has recorded a full monthly check (mvp-spec "Paywall rule"). Before
// that, nothing about it shows. The calculator itself never gets a limit.
function renderVault() {
  const show = hasFullMonthlyCheck(records);
  $("vault").hidden = !show;
  if (!show) {
    $("vault-form").hidden = true;
    $("vault-btn").setAttribute("aria-expanded", "false");
  }
}
$("vault-btn").addEventListener("click", () => {
  const f = $("vault-form");
  const open = f.hidden;
  f.hidden = !open;
  $("vault-btn").setAttribute("aria-expanded", String(open));
  if (open) $("vt-email").focus();
});

/* ---------- wiring ---------- */
asOfInput.value = todayIso();
asOfInput.addEventListener("change", renderAll);
function renderAll() {
  const r = compute();
  renderRows();
  renderResult(r);
  renderMonthly(r);
  renderRecords();
  renderVault();
  renderData();
  if (document.body.classList.contains("view-print")) renderPrint(r);
}
const params = new URLSearchParams(location.search);
if (params.get("view") === "print") document.body.classList.add("view-print");
if (params.has("sample") && !rows.length) { loadSample(); hideStatus($("rows-status")); }
// START_DATE is the first monthly check: the as-of field can't usefully go below 1990 either way.
asOfInput.min = "1990-01-01";
asOfInput.max = "2100-12-31";
asOfInput.dataset.start = START_DATE;
renderAll();
