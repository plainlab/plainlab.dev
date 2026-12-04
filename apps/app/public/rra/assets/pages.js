/* PlainLab RRA Register Tracker: page controllers. Each page's frame is in its own .html file; this file
   loads its data from /rra/api, fills it in and wires the forms. Ported from Iris's prototype pages.js. */
(function () {
  "use strict";
  var R = window.RRA, $ = R.$, $$ = R.$$, esc = R.esc, B = R.BASE;
  var page = document.body.getAttribute("data-page");
  var q = new URLSearchParams(window.location.search);
  var MIN_FEE_DATE = "2026-12-15";

  function backLink(href, text) { return '<nav class="crumbs" aria-label="Back"><a href="' + href + '">← ' + esc(text) + "</a></nav>"; }
  function showFlash() {
    var f = R.takeFlash(), slot = $("#flash");
    if (f && slot) { slot.innerHTML = R.flashBox(f.msg); }
    return f;
  }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many); }
  /** The id in ?id=, or null if it is missing or not a number. */
  function idParam() { var v = q.get("id"); return v && /^\d{1,12}$/.test(v) ? v : null; }
  /** Only ever return to a page inside the tracker after signing in. */
  function nextUrl() { var n = q.get("next") || ""; return /^\/rra\/[a-z-]*(\?[A-Za-z0-9=&%._-]*)?$/.test(n) ? n : B + "board"; }
  var metaCache = null;
  function meta() { if (!metaCache) { metaCache = R.api("/meta"); } return metaCache; }
  function councilMap(m) { var o = {}; (m.councils || []).forEach(function (c) { o[c.name.toLowerCase()] = c; }); return o; }
  function fail(root, what) { root.innerHTML = R.errorState(what); }
  /** The trial / free-plan note, under the flash messages. */
  function planNote(s) { var slot = $("#flash"); if (slot && s && s.billing) { slot.insertAdjacentHTML("afterend", '<div id="plan-note">' + R.planNoteHtml(s.billing) + "</div>"); } }
  /** A 402 from the API: the free plan (or the current plan) is full. Shows the plans with checkout. */
  function paywall(r) { if (r.status !== 402) { return false; } R.showPaywall($("#flash"), r.data); return true; }

  /* ================= SIGN IN / SIGN UP ================= */
  function pwToggle() {
    var b = $("#pw-toggle"); if (!b) { return; }
    b.addEventListener("click", function () { var i = $("#password"), show = i.type === "password"; i.type = show ? "text" : "password"; b.textContent = show ? "Hide" : "Show"; b.setAttribute("aria-pressed", String(show)); b.setAttribute("aria-label", show ? "Hide password" : "Show password"); });
  }
  function authLogo() { var slot = $("#logo-slot"); if (slot) { slot.innerHTML = R.logoHtml(B); } }
  function signInPage() {
    authLogo(); pwToggle(); showFlash();
    var f = $("#signin");
    if (q.get("next")) { $("#flash").insertAdjacentHTML("beforeend", R.noteHtml("info", "info", "<p>Sign in to carry on.</p>")); }
    R.api("/session", { allow401: true }).then(function (r) { if (r.status === 200 && r.data.signed_in) { window.location.replace(nextUrl()); } });
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      var errs = [], em = $("#email").value.trim(), pw = $("#password").value, btn = $("button[type=submit]", f);
      if (!em) { errs.push({ id: "email", msg: "Enter your email address." }); }
      if (!pw) { errs.push({ id: "password", msg: "Enter your password." }); }
      if (!R.showErrors(f, errs)) { return; }
      busy(btn, true);
      R.api("/signin", { body: { email: em, password: pw }, allow401: true }).then(function (r) {
        busy(btn, false);
        if (r.status === 200) { window.location.href = nextUrl(); return; }
        if (r.status === 401) { R.showErrors(f, [{ id: "password", msg: "Email or password is not right. Check them and try again, or reset your password." }]); return; }
        if (r.status === 429) { R.clearErrors(f); $("#flash").innerHTML = R.noteHtml("bad", "err", "<p><strong>Too many attempts.</strong> Wait 15 minutes and try again.</p>", "alert"); return; }
        if (r.status === 400 && r.data.errors) { R.showErrors(f, R.apiErrors(r.data.errors)); return; }
        R.formProblem(f, r.status);
      });
    });
  }
  function signUpPage() {
    authLogo(); pwToggle();
    var f = $("#signup");
    R.api("/session", { allow401: true }).then(function (r) { if (r.status === 200 && r.data.signed_in) { window.location.replace(B + "board"); } });
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      var errs = [], name = $("#agency").value.trim(), em = $("#email").value.trim(), pw = $("#password").value, btn = $("button[type=submit]", f);
      if (!name) { errs.push({ id: "agency", msg: "Enter your agency name." }); }
      if (!em) { errs.push({ id: "email", msg: "Enter an email address." }); }
      if (pw.length < 10) { errs.push({ id: "password", msg: "Password must be at least 10 characters." }); }
      if (!$("#terms").checked) { errs.push({ id: "terms", msg: "Tick the box to agree to the terms and privacy notice." }); }
      if (!R.showErrors(f, errs)) { return; }
      busy(btn, true);
      R.api("/signup", { body: { agency_name: name, email: em, password: pw, terms: true }, allow401: true }).then(function (r) {
        busy(btn, false);
        if (r.status === 201) { R.setFlash("Account created. Add your first property, or import a CSV."); window.location.href = B + "board"; return; }
        if ((r.status === 400 || r.status === 409) && r.data.errors) { R.showErrors(f, R.apiErrors(r.data.errors, { agency_name: "agency" })); return; }
        if (r.status === 429) { R.formProblem(f, 429); return; }
        R.formProblem(f, r.status);
      });
    });
  }
  var busy = R.busy;

  /* ================= BOARD ================= */
  var SORTS = {
    closes: ["Window closes (soonest first)", "window_closes", function (o) { return (o.closes || "9999") + o.p.address.toLowerCase(); }],
    address: ["Address (A to Z)", "address", function (o) { return o.p.address.toLowerCase(); }],
    region: ["Region (A to Z)", "region", function (o) { return o.p.region + o.p.address.toLowerCase(); }],
    status: ["Status (least progress first)", "status", function (o) { return o.step + o.p.address.toLowerCase(); }],
    clock: ["28-day clock (soonest due first)", "record_days_left", function (o) { return (o.clock.due || (o.clock.state === "done" ? "9998" : "9999")) + o.p.address.toLowerCase(); }]
  };
  function propHref(id) { return B + "property?id=" + id; }
  function boardRow(o) {
    var p = o.p;
    return '<tr><td class="addr"><a href="' + propHref(p.id) + '">' + esc(p.address) + '</a><span class="subline">' + esc(p.postcode) + "</span></td><td>" + esc(o.ll.name) + "</td><td>" + esc(p.region) + "</td><td>" + R.fmt(o.opens) + "</td><td>" + R.fmt(o.closes) + "</td><td>" + R.winText(o) + "</td><td>" + R.pill(o) + "</td><td>" + R.clockText(o) + "</td><td>" + R.fmt(o.renewal) + "</td></tr>";
  }
  function boardCard(o) {
    var p = o.p;
    return '<li class="pcard"><div class="pcard-head"><h3><a href="' + propHref(p.id) + '">' + esc(p.address) + "</a></h3>" + R.pill(o) + '</div><p class="who2">' + esc(p.postcode) + " · " + esc(o.ll.name) + "</p>" +
      '<dl class="kv"><div><dt>Region</dt><dd>' + esc(p.region) + "</dd></div><div><dt>Window</dt><dd>" + R.fmt(o.opens) + " to " + R.fmt(o.closes) + "</dd></div><div><dt>Days left</dt><dd>" + R.winText(o) + "</dd></div><div><dt>28-day clock</dt><dd>" + R.clockText(o) +
      "</dd></div><div><dt>Landlord renewal</dt><dd>" + R.fmt(o.renewal) + "</dd></div></dl></li>";
  }
  function undoFlash(f) {
    if (!f || !f.extra || !f.extra.undo) { return; }
    var slot = $("#flash");
    slot.innerHTML = R.noteHtml("ok", "check", '<div class="undo-row"><p><strong>' + esc(f.msg) + '</strong></p><button type="button" class="btn btn-line" id="undo">Undo</button></div>', "status");
    $("#undo").addEventListener("click", function (e) {
      var btn = e.currentTarget; busy(btn, true);
      R.api("/properties/" + encodeURIComponent(f.extra.undo) + "/restore", { body: {} }).then(function (r) {
        if (r.status === 200) { R.setFlash("Restored. " + (r.data.property ? r.data.property.address : "The property") + " is back on the board."); window.location.reload(); return; }
        busy(btn, false);
        if (paywall(r)) { return; }
        slot.innerHTML = R.noteHtml("bad", "err", "<p><strong>We could not undo that.</strong> " + esc((r.data.errors && r.data.errors.address) || "Open the Archived filter and restore it from there.") + "</p>", "alert");
      });
    });
  }
  function boardPage() {
    var root = $("#root");
    R.start("board").then(function (s) {
      if (!s) { return null; }
      planNote(s);
      undoFlash(showFlash());
      return Promise.all([R.api("/board" + (q.get("archived") === "1" ? "?archived=1" : "")), meta()]);
    }).then(function (res) {
      if (!res) { return; }
      if (res[0].status !== 200) { $("#head-actions").hidden = true; fail(root, "your properties"); return; }
      drawBoard(res[0].data, res[1].status === 200 ? res[1].data : { regions: [] });
    });
    function drawBoard(data, m) {
      var archived = !!data.archived, asOf = data.as_of;
      var all = data.rows.map(function (r) { return R.info(r, asOf); });
      if (!all.length && !archived) {
        $("#head-actions").hidden = true;
        root.innerHTML = '<div class="state"><h2>Add your first property</h2><p>The board shows every property you manage, which region window applies, and what is still missing. Start with one property, or bring them all in from a spreadsheet.</p>' +
          '<div class="actions"><a class="btn" href="' + B + 'property-new">' + R.ICON.plus + 'Add a property</a><a class="btn btn-line" href="' + B + 'import">Import a CSV</a></div>' +
          '<p class="small mt16">Not sure which council? Use <a href="' + R.SRC.D.url + '" target="_blank" rel="noopener">GOV.UK Find your local council<span class="sr"> (opens in a new tab)</span></a>. <a href="' + B + 'board?archived=1">View archived properties</a></p></div>';
        return;
      }
      var f = { region: q.get("region") || "", status: q.get("status") || "", due30: q.get("due30") === "1", overdue28: q.get("overdue28") === "1" };
      var sort = { key: SORTS[q.get("sort")] ? q.get("sort") : "closes", dir: q.get("dir") === "desc" ? -1 : 1 };
      var regions = (m.regions || []).map(function (r) { return r.region; });
      if (f.region && regions.indexOf(f.region) < 0) { f.region = ""; }
      if (f.status && !R.STEP[f.status]) { f.status = ""; }
      root.innerHTML = (archived ? R.noteHtml("info", "info", "<p><strong>Archived properties.</strong> These are not on the board, chase list or fee totals. Open one to restore it.</p>") : "") +
        '<section class="filters" aria-labelledby="f-h"><h2 id="f-h" class="sr">Filter and sort</h2><div class="frow">' +
        '<div class="field"><label for="f-region">Region</label><select id="f-region"><option value="">All regions</option>' + regions.map(function (r) { return "<option" + (r === f.region ? " selected" : "") + ">" + esc(r) + "</option>"; }).join("") + "</select></div>" +
        '<div class="field"><label for="f-status">Status</label><select id="f-status"><option value="">All statuses</option>' + R.STATUSES.map(function (s) { return '<option value="' + s.id + '"' + (s.id === f.status ? " selected" : "") + ">" + s.label + "</option>"; }).join("") + "</select></div>" +
        '<div class="field"><label for="f-sort">Sort by</label><select id="f-sort">' + Object.keys(SORTS).map(function (k) { return '<option value="' + k + '"' + (k === sort.key ? " selected" : "") + ">" + SORTS[k][0] + "</option>"; }).join("") + "</select></div></div>" +
        '<div class="chips" role="group" aria-label="Quick filters"><button type="button" class="chip" id="c-due30" aria-pressed="' + f.due30 + '">Window closing or closed</button><button type="button" class="chip" id="c-od" aria-pressed="' + f.overdue28 + '">28-day clock overdue</button>' +
        '<button type="button" class="chip chip-archived" id="c-arch" aria-pressed="' + archived + '">Archived</button></div></section>' +
        '<div class="result-line"><span id="count" role="status" aria-live="polite"></span><button type="button" class="btn btn-quiet" id="clear" hidden>Clear filters</button></div><div id="results"></div>';
      function match(o) { return (!f.region || o.p.region === f.region) && (!f.status || o.p.status === f.status) && (!f.due30 || o.due30) && (!f.overdue28 || o.overdue28); }
      function syncUrl() {
        var u = new URLSearchParams();
        if (archived) { u.set("archived", "1"); }
        if (f.region) { u.set("region", f.region); } if (f.status) { u.set("status", f.status); }
        if (f.due30) { u.set("due30", "1"); } if (f.overdue28) { u.set("overdue28", "1"); }
        if (sort.key !== "closes") { u.set("sort", sort.key); } if (sort.dir === -1) { u.set("dir", "desc"); }
        var s = u.toString();
        window.history.replaceState(null, "", B + "board" + (s ? "?" + s : ""));
        var e = new URLSearchParams(u); e.set("sort", SORTS[sort.key][1]); if (sort.dir === -1) { e.set("dir", "desc"); }
        var x = $("#export"); if (x) { x.href = "/rra/api/export.csv?" + e.toString(); }
      }
      function draw() {
        var rows = all.filter(match);
        var fn = SORTS[sort.key][2]; rows.sort(function (a, b) { var x = fn(a), y = fn(b); return (x < y ? -1 : x > y ? 1 : 0) * sort.dir; });
        var any = f.region || f.status || f.due30 || f.overdue28;
        $("#count").textContent = "Showing " + rows.length + " of " + plural(all.length, archived ? "archived property" : "property", archived ? "archived properties" : "properties");
        $("#clear").hidden = !any;
        syncUrl();
        if (!all.length) { $("#results").innerHTML = '<div class="state"><h2>No archived properties</h2><p>When you archive a property it moves here, and you can restore it.</p><div class="actions"><a class="btn" href="' + B + 'board">Back to the board</a></div></div>'; return; }
        if (!rows.length) { $("#results").innerHTML = '<div class="state"><h2>No properties match these filters</h2><p>Try removing a filter.</p><div class="actions"><button type="button" class="btn" id="clear2">Clear filters</button></div></div>'; $("#clear2").addEventListener("click", clear); return; }
        function th(key, label) { var cur = sort.key === key; return '<th scope="col" aria-sort="' + (cur ? (sort.dir === 1 ? "ascending" : "descending") : "none") + '"><button type="button" class="thbtn" data-sort="' + key + '">' + label + '<span class="arrow" aria-hidden="true">' + (cur ? (sort.dir === 1 ? "▲" : "▼") : "↕") + "</span></button></th>"; }
        $("#results").innerHTML = '<ul class="cardlist" aria-label="Properties">' + rows.map(boardCard).join("") + "</ul>" +
          '<div class="tablewrap"><div class="scroll"><table><caption class="sr">Properties, ' + rows.length + " shown</caption><thead><tr>" + th("address", "Property") + '<th scope="col">Landlord</th>' + th("region", "Region") + '<th scope="col">Window opens</th>' + th("closes", "Window closes") + '<th scope="col">Days left</th>' + th("status", "Status") + th("clock", "28-day clock") + '<th scope="col">Landlord renewal</th></tr></thead><tbody>' + rows.map(boardRow).join("") + "</tbody></table></div></div>";
        $$(".thbtn").forEach(function (b) { b.addEventListener("click", function () { var k = b.getAttribute("data-sort"); sort.dir = sort.key === k ? -sort.dir : 1; sort.key = k; $("#f-sort").value = k; draw(); var nb = $('.thbtn[data-sort="' + k + '"]'); if (nb) { nb.focus(); } }); });
      }
      function clear() { f = { region: "", status: "", due30: false, overdue28: false }; $("#f-region").value = ""; $("#f-status").value = ""; $("#c-due30").setAttribute("aria-pressed", "false"); $("#c-od").setAttribute("aria-pressed", "false"); draw(); $("#f-region").focus(); }
      $("#f-region").addEventListener("change", function (e) { f.region = e.target.value; draw(); });
      $("#f-status").addEventListener("change", function (e) { f.status = e.target.value; draw(); });
      $("#f-sort").addEventListener("change", function (e) { sort = { key: e.target.value, dir: 1 }; draw(); });
      [["c-due30", "due30"], ["c-od", "overdue28"]].forEach(function (x) { $("#" + x[0]).addEventListener("click", function (e) { f[x[1]] = !f[x[1]]; e.currentTarget.setAttribute("aria-pressed", String(f[x[1]])); draw(); }); });
      $("#clear").addEventListener("click", clear);
      $("#c-arch").addEventListener("click", function () { window.location.href = B + "board" + (archived ? "" : "?archived=1"); });
      $("#export").addEventListener("click", function () { R.announce("Downloading " + plural(all.filter(match).length, "property", "properties") + " as CSV."); });
      draw();
    }
  }

  /* ================= PROPERTY: add, detail + edit ================= */
  function landlordOptions(landlords, selected, allowNew) {
    return '<option value="">Choose a landlord</option>' + landlords.map(function (l) { return '<option value="' + l.id + '"' + (String(l.id) === String(selected) ? " selected" : "") + ">" + esc(l.name) + " (" + esc(l.email) + ")</option>"; }).join("") +
      (allowNew ? '<option value="__new">Add a new landlord…</option>' : "");
  }
  function detailsForm(p, landlords, councils, isNew) {
    var cm = councilMap({ councils: councils }), c = p.council ? cm[p.council.toLowerCase()] : null;
    return '<form id="details" novalidate>' +
      R.field({ id: "address", label: "Address", hint: "First line and town, for example 1 Example Road, Exampleton.", value: p.address }) +
      R.field({ id: "postcode", label: "Postcode", value: p.postcode, caps: true }) +
      R.field({ id: "council", label: "Local council", hint: 'Start typing, then pick from the list. Not sure? <a href="' + R.SRC.D.url + '" target="_blank" rel="noopener">GOV.UK Find your local council<span class="sr"> (opens in a new tab)</span></a>.', value: p.council, list: "councils" }) +
      '<datalist id="councils">' + councils.map(function (x) { return '<option value="' + esc(x.name) + '"></option>'; }).join("") + "</datalist>" +
      '<div class="field"><span class="label" id="region-l">Region</span><p class="hint" id="region-h">Filled in from the council. ' + R.srcLink("C", "which region each council is in") + '</p><div id="region" class="pill pill-na region-pill" aria-labelledby="region-l" aria-describedby="region-h" aria-live="polite">' + (c ? esc(c.region) : p.region ? esc(p.region) : "Choose a council first") + "</div></div>" +
      '<div class="field" data-field="landlord"><label for="landlord">Landlord</label>' + (isNew ? "" : '<p class="hint" id="landlord-h">To add a landlord who is not in the list, <a href="' + B + 'landlord">add the landlord first</a>.</p>') +
      '<select id="landlord" name="landlord"' + (isNew ? "" : ' aria-describedby="landlord-h"') + ">" + landlordOptions(landlords, p.landlord_id, isNew) + "</select></div>" +
      (isNew ? '<div class="reveal" id="newll" hidden><h3>New landlord</h3>' + R.field({ id: "nl-name", label: "Name" }) + R.field({ id: "nl-email", label: "Email", type: "email", inputmode: "email" }) +
        R.field({ id: "nl-phone", label: "Phone", type: "tel", optional: true }) + R.field({ id: "nl-number", label: "Landlord number", optional: true, hint: "Looks like L-1234-5678. " + R.srcLink("B", "landlord number format"), caps: true }) + "</div>" : "") +
      '<fieldset data-field="let" id="let"><legend>Is it let?</legend><p class="hint" id="let-h">During the rollout, GOV.UK says only properties that are let (or becoming let) must be registered. ' + R.srcLink("A", "which properties must be registered during rollout") + "</p>" +
      Object.keys(R.LET).map(function (k) { return '<div class="choice"><input type="radio" id="let-' + k + '" name="let" value="' + k + '"' + (p.let_status === k ? " checked" : "") + ' aria-describedby="let-h"><label for="let-' + k + '">' + R.LET[k] + "</label></div>"; }).join("") + "</fieldset>" +
      '<div class="actions"><button class="btn" type="submit">' + (isNew ? "Save property" : "Save details") + "</button>" + (isNew ? '<a class="btn btn-line" href="' + B + 'board">Cancel</a>' : "") + "</div></form>";
  }
  var DETAIL_ERR = { let_status: "let", landlord_id: "landlord", "new_landlord.name": "nl-name", "new_landlord.email": "nl-email", "new_landlord.phone": "nl-phone", "new_landlord.landlord_number": "nl-number" };
  function wireDetails(councils, isNew, onSave) {
    var f = $("#details"), cm = councilMap({ councils: councils });
    function sync() {
      var c = cm[$("#council").value.trim().toLowerCase()];
      $("#region").textContent = c ? c.region : $("#council").value.trim() ? "Checked when you save" : "Choose a council first";
      if (isNew) { $("#newll").hidden = $("#landlord").value !== "__new"; }
    }
    $("#council").addEventListener("input", sync); $("#council").addEventListener("change", sync); $("#landlord").addEventListener("change", sync);
    sync();
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      var errs = [], addr = $("#address").value.trim(), pc = $("#postcode").value.trim(), cn = $("#council").value.trim(), ll = $("#landlord").value, letv = ($('input[name="let"]:checked', f) || {}).value;
      if (!addr) { errs.push({ id: "address", msg: "Enter the property address." }); }
      if (!pc) { errs.push({ id: "postcode", msg: "Enter the postcode." }); }
      if (!cn) { errs.push({ id: "council", msg: "Choose the local council." }); }
      if (!ll) { errs.push({ id: "landlord", msg: "Choose a landlord or add a new one." }); }
      var body = { address: addr, postcode: pc, council: cn, let_status: letv || "" };
      if (ll === "__new") {
        var n = $("#nl-name").value.trim(), em = $("#nl-email").value.trim();
        if (!n) { errs.push({ id: "nl-name", msg: "Enter the landlord's name." }); }
        if (!em) { errs.push({ id: "nl-email", msg: "Enter the landlord's email address." }); }
        body.new_landlord = { name: n, email: em, phone: $("#nl-phone").value.trim(), landlord_number: $("#nl-number").value.trim() };
      } else if (ll) { body.landlord_id = Number(ll); }
      if (!letv) { errs.push({ id: "let", msg: "Choose whether the property is let, becoming let or not let." }); }
      if (!R.showErrors(f, errs)) { return; }
      var btn = $("button[type=submit]", f); busy(btn, true);
      onSave(body).then(function (r) {
        busy(btn, false);
        if (r.status === 400 && r.data.errors) { R.showErrors(f, R.apiErrors(r.data.errors, DETAIL_ERR)); return; }
        if (paywall(r)) { R.clearErrors(f); return; }
        if (r.status !== 200 && r.status !== 201) { R.formProblem(f, r.status, r.data); }
      });
    });
  }
  function propertyNewPage() {
    var root = $("#root");
    R.start("board").then(function (s) {
      if (!s) { return null; }
      planNote(s);
      return Promise.all([R.api("/landlords"), meta()]);
    }).then(function (res) {
      if (!res) { return; }
      if (res[0].status !== 200 || res[1].status !== 200) { fail(root, "the form"); return; }
      var landlords = res[0].data.landlords, councils = res[1].data.councils, pre = q.get("landlord");
      root.innerHTML = backLink(B + "board", "All properties") + '<div class="page-head"><h1>Add a property</h1></div><div class="panel narrow">' +
        detailsForm({ address: "", postcode: "", council: "", landlord_id: pre || (landlords.length ? "" : "__new"), let_status: "" }, landlords, councils, true) + "</div>" +
        '<div class="panel narrow">' + R.neverNote() + "</div>";
      if (!landlords.length) { $("#landlord").value = "__new"; }
      wireDetails(councils, true, function (body) {
        return R.api("/properties", { body: body }).then(function (r) {
          if (r.status === 201) { R.setFlash("Property added. Its status is Not started."); window.location.href = propHref(r.data.property.id); }
          return r;
        });
      });
    });
  }
  function propertyPage() {
    var root = $("#root"), id = idParam();
    R.start("board").then(function (s) {
      if (!s) { return null; }
      if (!id) { root.innerHTML = R.notFoundHtml("property", B + "board", "Back to the board"); return null; }
      return Promise.all([R.api("/properties/" + id), R.api("/landlords"), meta(), R.api("/properties/" + id + "/history")]);
    }).then(function (res) {
      if (!res) { return; }
      if (res[0].status === 404) { root.innerHTML = R.notFoundHtml("property", B + "board", "Back to the board"); return; }
      if (res[0].status !== 200 || res[1].status !== 200 || res[2].status !== 200) { fail(root, "this property"); return; }
      showFlash();
      drawProperty(res[0].data.property, res[0].data.as_of, res[1].data.landlords, res[2].data.councils, res[3].status === 200 ? res[3].data.history : null);
    });
    function drawProperty(p, asOf, landlords, councils, hist) {
      var o = R.info(p, asOf), cur = o.step;
      document.title = p.address + " · PlainLab RRA Register Tracker";
      var head = backLink(B + "board" + (p.archived_at ? "?archived=1" : ""), p.archived_at ? "Archived properties" : "All properties") +
        '<div class="page-head"><div><h1>' + esc(p.address) + '</h1><p class="sub">' + esc(p.postcode) + " · " + esc(p.council) + " · " + esc(p.region) + '</p><p class="sub">Landlord: <a href="' + B + "landlord?id=" + p.landlord_id + '">' + esc(p.landlord_name) + "</a></p></div>" + R.pill(o) + "</div>";
      var stepper = '<ol class="stepper" aria-label="Registration progress">' + R.STATUSES.map(function (s) {
        var cls = s.step < cur ? "done" : s.step === cur ? "current" : "todo";
        return '<li class="' + cls + '"' + (cls === "current" ? ' aria-current="step"' : "") + '><span class="dot" aria-hidden="true">' + (cls === "done" ? "✓" : s.step) + "</span><span>" + (cls === "current" ? "<strong>" : "") + s.label + (cls === "current" ? "</strong>" : "") + '<span class="sr">' + (cls === "done" ? " (done)" : cls === "current" ? " (current step)" : " (not yet)") + "</span></span></li>";
      }).join("") + "</ol>";
      var ren = o.renewal ? R.fmt(o.renewal) : "Set when this landlord's first property is registered";
      var facts = '<dl class="facts"><div><dt>Registration window for ' + esc(p.region) + "</dt><dd>" + R.fmt(o.opens) + " to " + R.fmt(o.closes) + " " + R.srcLink("A", "the region registration window") + "</dd></div>" +
        "<div><dt>Days left in window</dt><dd>" + R.winText(o) + "</dd></div>" +
        "<div><dt>28-day property record clock</dt><dd>" + R.clockText(o) + ' <span class="subline">GOV.UK says the property record must be completed within 28 days of registering. ' + R.srcLink("A", "the 28-day rule") + "</span></dd></div>" +
        "<div><dt>Landlord renewal date</dt><dd>" + ren + ' <span class="subline">One year from the landlord\'s first property registration. ' + R.srcLink("A", "renewal date") + "</span></dd></div>" +
        (p.property_number ? "<div><dt>Property number</dt><dd>" + esc(p.property_number) + "</dd></div>" : "") +
        (p.let_status === "not_let" ? '<div><dt>Not let</dt><dd>Not needed during rollout <span class="subline">GOV.UK says only properties that are let (or becoming let) must be registered during the rollout. ' + R.srcLink("A", "which properties must be registered") + "</span></dd></div>" : "") + "</dl>";
      var histHtml = hist && hist.length ? '<section class="panel" aria-labelledby="h-hist"><h2 id="h-hist">Status history</h2><ol class="history">' + hist.map(function (h) {
        return "<li>" + R.fmt(String(h.changed_at).slice(0, 10)) + ": " + (h.from_status ? esc(R.statusOf(h.from_status).label) + " → " : "Added as ") + esc(R.statusOf(h.to_status).label) + "</li>";
      }).join("") + "</ol></section>" : "";
      var feeDefault = p.registered_on && p.registered_on >= MIN_FEE_DATE ? p.registered_on : asOf >= MIN_FEE_DATE ? asOf : MIN_FEE_DATE;
      var feePanel = '<section class="panel" aria-labelledby="h-fee"><h2 id="h-fee">Fee estimate</h2>' + feeCalc(feeDefault) + "</section>";

      if (p.archived_at) {
        var letLabel = (R.LET[p.let_status] || p.let_status);
        root.innerHTML = head + R.noteHtml("warn", "warn", '<div class="undo-row" id="archived-note"><p><strong>This property is archived and read-only.</strong> It is not on the board, chase list or fee totals. Restore to edit its details or change its status.</p><button type="button" class="btn" id="restore">Restore to edit</button></div>', "status") +
          '<div class="grid2"><div><section class="panel" aria-labelledby="h-status"><h2 id="h-status">Registration status</h2>' + stepper + "</section>" +
          '<section class="panel" aria-labelledby="h-details"><h2 id="h-details">Property details</h2><dl class="facts"><div><dt>Address</dt><dd>' + esc(p.address) + "</dd></div><div><dt>Postcode</dt><dd>" + esc(p.postcode) + "</dd></div><div><dt>Local council</dt><dd>" + esc(p.council) + "</dd></div><div><dt>Is it let?</dt><dd>" + esc(letLabel) + "</dd></div>" +
          (p.notes ? "<div><dt>Note</dt><dd>" + esc(p.notes) + "</dd></div>" : "") + "</dl></section></div>" +
          '<div><section class="panel" aria-labelledby="h-dates"><h2 id="h-dates">Key dates</h2>' + facts + "</section>" + histHtml + "</div></div>";
        $("#restore").addEventListener("click", function (e) {
          var btn = e.currentTarget; busy(btn, true);
          R.api("/properties/" + id + "/restore", { body: {} }).then(function (r) {
            if (r.status === 200 || (r.status === 409 && r.data.error === "not_archived")) { R.setFlash("Restored. The property is back on the board and can be edited."); window.location.reload(); return; }
            busy(btn, false);
            if (paywall(r)) { return; }
            $("#flash").innerHTML = R.noteHtml("bad", "err", "<p><strong>Not restored.</strong> " + esc((r.data.errors && r.data.errors.address) || "Check your connection and try again.") + "</p>", "alert");
          });
        });
        return;
      }

      var radios = R.STATUSES.map(function (s) {
        return '<div class="choice"><input type="radio" id="st-' + s.id + '" name="status" value="' + s.id + '"' + (s.id === p.status ? " checked" : "") + ' aria-describedby="st-' + s.id + '-h"><label for="st-' + s.id + '">' + s.label + '</label><p class="hint" id="st-' + s.id + '-h">' + s.hint + "</p></div>";
      }).join("");
      root.innerHTML = head +
        '<div class="grid2"><div><section class="panel" aria-labelledby="h-status"><h2 id="h-status">Registration status</h2>' + stepper +
        '<form id="status" novalidate><fieldset data-field="status" id="status-f"><legend>Update status</legend>' + radios + "</fieldset>" +
        '<div class="reveal" id="rv-reg" hidden>' + R.field({ id: "reg-on", label: "Registered on", type: "date", value: p.registered_on, hint: "The date GOV.UK shows for the property registration. This starts the 28-day clock.", max: asOf }) +
        R.field({ id: "pnum", label: "Property number", optional: true, value: p.property_number, caps: true, hint: "Looks like P-1234-5678. " + R.srcLink("B", "property number format") }) + "</div>" +
        '<div class="reveal" id="rv-done" hidden>' + R.field({ id: "done-on", label: "Record completed on", type: "date", value: p.record_completed_on, max: asOf }) + "</div>" +
        '<p class="hint" id="clear-warn" hidden></p>' +
        '<div class="field" data-field="note"><label for="note">Note <span class="opt">(optional)</span></label><p class="hint" id="note-h">For your team. Do not paste GOV.UK passwords or links here.</p><textarea id="note" name="note" aria-describedby="note-h" maxlength="2000">' + esc(p.notes || "") + "</textarea></div>" +
        '<div class="actions"><button class="btn" type="submit">Save status</button></div></form><div class="mt16">' + R.neverNote() + "</div></section>" +
        '<section class="panel" aria-labelledby="h-details"><h2 id="h-details">Property details</h2>' + detailsForm(p, landlords, councils, false) + "</section></div>" +
        '<div><section class="panel" aria-labelledby="h-dates"><h2 id="h-dates">Key dates</h2>' + facts + "</section>" + feePanel + histHtml +
        '<section class="panel" aria-labelledby="h-arch"><h2 id="h-arch">Archive</h2><p>Archive a property you no longer manage. It leaves the board, chase list and fee totals. You can undo this.</p><div class="actions"><button type="button" class="btn btn-line" id="archive">Archive property</button></div></section></div></div>';

      var warn = $("#clear-warn");
      function syncStatus() {
        var s = R.STEP[($('input[name="status"]:checked') || {}).value || p.status];
        $("#rv-reg").hidden = s < 4; $("#rv-done").hidden = s < 5;
        var msgs = [];
        if (s < 4 && (p.registered_on || p.property_number)) { msgs.push("Saving will remove the registered date and property number."); }
        if (s < 5 && p.record_completed_on) { msgs.push("Saving will remove the completed date."); }
        warn.hidden = !msgs.length; warn.textContent = msgs.join(" ");
      }
      $$('input[name="status"]').forEach(function (r) { r.addEventListener("change", syncStatus); }); syncStatus();
      wireFee(id);
      wireDetails(councils, false, function (body) {
        return R.api("/properties/" + id, { method: "PATCH", body: body }).then(function (r) {
          if (r.status === 200) { R.setFlash("Details saved."); window.location.reload(); }
          return r;
        });
      });
      $("#status").addEventListener("submit", function (e) {
        e.preventDefault();
        var f = e.currentTarget, sid = ($('input[name="status"]:checked', f) || {}).value, s = R.STEP[sid], errs = [];
        var reg = $("#reg-on").value, done = $("#done-on").value;
        if (!sid) { errs.push({ id: "status-f", msg: "Choose a status." }); }
        if (s >= 4 && !reg) { errs.push({ id: "reg-on", msg: "Enter the date the property was registered." }); }
        if (s === 5 && !done) { errs.push({ id: "done-on", msg: "Enter the date the record was completed." }); }
        if (!R.showErrors(f, errs)) { return; }
        var body = { status: sid, note: $("#note").value };
        if (s >= 4) { body.registered_on = reg; body.property_number = $("#pnum").value.trim(); }
        if (s === 5) { body.record_completed_on = done; }
        var btn = $("button[type=submit]", f); busy(btn, true);
        R.api("/properties/" + id + "/status", { body: body }).then(function (r) {
          busy(btn, false);
          if (r.status === 200) {
            var np = r.data.property;
            R.setFlash(sid === "property_registered" && np.registered_on ? "Saved. The 28-day clock started. Complete the property record by " + R.fmt(R.addDays(np.registered_on, 28)) + "." : sid === "record_complete" ? "Saved. Record marked complete on " + R.fmt(np.record_completed_on) + "." : "Status saved.");
            window.location.reload(); return;
          }
          if (r.status === 400 && r.data.errors) { R.showErrors(f, R.apiErrors(r.data.errors, { status: "status-f", registered_on: "reg-on", property_number: "pnum", record_completed_on: "done-on" })); return; }
          R.formProblem(f, r.status, r.data);
        });
      });
      $("#archive").addEventListener("click", function (e) {
        var btn = e.currentTarget; busy(btn, true);
        R.api("/properties/" + id + "/archive", { body: {} }).then(function (r) {
          if (r.status === 200) { R.setFlash("Archived " + p.address + ".", { undo: id }); window.location.href = B + "board"; return; }
          if (r.status === 409 && r.data.error === "already_archived") { window.location.reload(); return; }
          busy(btn, false); R.announce("Not archived. Check your connection and try again.");
        });
      });
    }
  }
  function feeCalc(def) {
    return '<p class="hint">Estimate, from GOV.UK\'s formula: £65 a year per property, pro-rated, ignoring days before 15 Nov 2027. ' + R.srcLink("A", "the fee and pro-rating") + "</p>" +
      '<form id="fee-form" novalidate><div class="field" data-field="fee-date"><label for="fee-date">If registered on</label><input id="fee-date" name="fee-date" type="date" value="' + esc(def) + '" min="' + MIN_FEE_DATE + '"></div></form>' +
      '<p id="fee-out" class="fee-out" role="status" aria-live="polite"></p><p class="small mt8">GOV.UK sets the fee. The landlord pays it. Check the amount on GOV.UK.</p>';
  }
  function wireFee(propertyId) {
    var input = $("#fee-date"), out = $("#fee-out"), timer = null, seq = 0;
    function run() {
      var v = input.value, n = ++seq;
      if (!v) { out.textContent = "Enter a date on or after 15 Dec 2026."; return; }
      if (v < MIN_FEE_DATE) { out.textContent = "Enter a date on or after 15 Dec 2026."; return; }
      out.textContent = "Working it out…";
      R.api("/fee?registered_on=" + encodeURIComponent(v) + (propertyId ? "&property_id=" + propertyId : "")).then(function (r) {
        if (n !== seq) { return; }
        if (r.status === 200) { out.textContent = r.data.fee + " (estimate)"; }
        else if (r.status === 400 && r.data.errors) { out.textContent = r.data.errors.registered_on || "Enter a date on or after 15 Dec 2026."; }
        else { out.textContent = "We could not work out the estimate. Try again."; }
      });
    }
    input.addEventListener("input", function () { clearTimeout(timer); timer = setTimeout(run, 250); });
    input.addEventListener("change", function () { clearTimeout(timer); run(); });
    $("#fee-form").addEventListener("submit", function (e) { e.preventDefault(); run(); });
    run();
  }

  /* ================= LANDLORDS ================= */
  function landlordsPage() {
    var root = $("#root");
    R.start("landlords").then(function (s) {
      if (!s) { return null; }
      showFlash();
      return R.api("/landlords");
    }).then(function (r) {
      if (!r) { return; }
      if (r.status !== 200) { fail(root, "your landlords"); return; }
      var ls = r.data.landlords;
      if (!ls.length) { $("#head-actions").hidden = true; root.innerHTML = '<div class="state"><h2>No landlords yet</h2><p>Add a landlord here, or add one while you add a property. Importing a CSV creates landlords too.</p><div class="actions"><a class="btn" href="' + B + 'landlord">' + R.ICON.plus + 'Add a landlord</a><a class="btn btn-line" href="' + B + 'import">Import a CSV</a></div></div>'; return; }
      root.innerHTML = '<p class="muted">' + plural(ls.length, "landlord", "landlords") + "</p>" + '<ul class="cardlist always" aria-label="Landlords">' + ls.map(function (l) {
        return '<li class="pcard"><div class="pcard-head"><h3><a href="' + B + "landlord?id=" + l.id + '">' + esc(l.name) + "</a></h3></div>" +
          '<dl class="kv"><div><dt>Email</dt><dd>' + esc(l.email) + "</dd></div><div><dt>Phone</dt><dd>" + esc(l.phone || "—") + "</dd></div><div><dt>Landlord number</dt><dd>" + esc(l.landlord_number || "—") + "</dd></div><div><dt>Properties</dt><dd>" + l.property_count + "</dd></div><div><dt>Renewal date</dt><dd>" + R.fmt(l.renewal_date) + "</dd></div></dl></li>";
      }).join("") + "</ul>";
    });
  }
  function landlordPage() {
    var root = $("#root"), id = idParam(), isNew = !q.get("id");
    R.start("landlords").then(function (s) {
      if (!s) { return null; }
      if (isNew) { return [{ status: 200, data: { landlord: { name: "", email: "", phone: "", landlord_number: "" }, properties: [], archived_count: 0 } }]; }
      if (!id) { root.innerHTML = R.notFoundHtml("landlord", B + "landlords", "Back to landlords"); return null; }
      return Promise.all([R.api("/landlords/" + id)]);
    }).then(function (res) {
      if (!res) { return; }
      var r = res[0];
      if (r.status === 404) { root.innerHTML = R.notFoundHtml("landlord", B + "landlords", "Back to landlords"); return; }
      if (r.status !== 200) { fail(root, "this landlord"); return; }
      showFlash();
      var l = r.data.landlord, props = r.data.properties.map(function (x) { return R.info(x, r.data.as_of); }), arch = r.data.archived_count || 0;
      if (!isNew) { document.title = l.name + " · PlainLab RRA Register Tracker"; }
      root.innerHTML = backLink(B + "landlords", "All landlords") + '<div class="page-head"><h1>' + (isNew ? "Add a landlord" : esc(l.name)) + "</h1></div>" +
        '<div class="grid2"><section class="panel" aria-labelledby="h-ll"><h2 id="h-ll">' + (isNew ? "Landlord details" : "Details") + '</h2><form id="llform" novalidate>' +
        R.field({ id: "name", label: "Name", value: l.name }) + R.field({ id: "email", label: "Email", type: "email", value: l.email, inputmode: "email" }) +
        R.field({ id: "phone", label: "Phone", type: "tel", value: l.phone, optional: true }) + R.field({ id: "number", label: "Landlord number", value: l.landlord_number, optional: true, caps: true, hint: "Looks like L-1234-5678. " + R.srcLink("B", "landlord number format") }) +
        '<div class="actions"><button class="btn" type="submit">' + (isNew ? "Save landlord" : "Save details") + "</button>" + (isNew ? '<a class="btn btn-line" href="' + B + 'landlords">Cancel</a>' : "") + "</div></form></section>" +
        (isNew ? "" : '<section class="panel" aria-labelledby="h-lp"><h2 id="h-lp">Properties (' + props.length + ")</h2>" +
          (props.length ? '<ul class="plain">' + props.map(function (o) { return '<li><a href="' + propHref(o.p.id) + '">' + esc(o.p.address) + "</a> " + R.pill(o) + "</li>"; }).join("") + "</ul>" : "<p>No properties on the board.</p>") +
          (arch ? '<p class="small">' + plural(arch, "archived property is", "archived properties are") + ' not shown. <a href="' + B + 'board?archived=1">View archived properties</a></p>' : "") +
          '<p class="mt12"><strong>Renewal date:</strong> ' + (l.renewal_date ? R.fmt(l.renewal_date) : "set when the first property is registered") + " " + R.srcLink("A", "renewal date") + "</p>" +
          '<div class="actions"><a class="btn btn-line" href="' + B + "property-new?landlord=" + l.id + '">' + R.ICON.plus + "Add a property for " + esc(l.name) + "</a>" +
          (!props.length && !arch ? '<button type="button" class="btn btn-quiet" id="del">Delete landlord</button>' : "") + "</div></section>") + "</div>";
      $("#llform").addEventListener("submit", function (e) {
        e.preventDefault();
        var f = e.currentTarget, errs = [], n = $("#name").value.trim(), em = $("#email").value.trim();
        if (!n) { errs.push({ id: "name", msg: "Enter the landlord's name." }); }
        if (!em) { errs.push({ id: "email", msg: "Enter the landlord's email address." }); }
        if (!R.showErrors(f, errs)) { return; }
        var btn = $("button[type=submit]", f); busy(btn, true);
        var body = { name: n, email: em, phone: $("#phone").value.trim(), landlord_number: $("#number").value.trim() };
        R.api(isNew ? "/landlords" : "/landlords/" + id, { method: isNew ? "POST" : "PATCH", body: body }).then(function (r2) {
          busy(btn, false);
          if (r2.status === 200 || r2.status === 201) { R.setFlash(isNew ? "Landlord added." : "Details saved."); window.location.href = B + "landlord?id=" + r2.data.landlord.id; return; }
          if ((r2.status === 400 || r2.status === 409) && r2.data.errors) { R.showErrors(f, R.apiErrors(r2.data.errors, { landlord_number: "number" })); return; }
          R.formProblem(f, r2.status);
        });
      });
      var del = $("#del");
      if (del) {
        del.addEventListener("click", function () {
          if (!window.confirm("Delete " + l.name + "? This can't be undone.")) { return; }
          busy(del, true);
          R.api("/landlords/" + id, { method: "DELETE" }).then(function (r3) {
            if (r3.status === 200) { R.setFlash("Landlord deleted."); window.location.href = B + "landlords"; return; }
            busy(del, false); R.announce(r3.data.message || "Not deleted. Try again.");
          });
        });
      }
    });
  }

  /* ================= CHASE LIST ================= */
  function chasePage() {
    var root = $("#root");
    R.start("chase").then(function (s) { return s ? R.api("/chase") : null; }).then(function (r) {
      if (!r) { return; }
      if (r.status !== 200) { fail(root, "your chase list"); return; }
      var d = r.data, asOf = d.as_of;
      if (!d.properties) { root.innerHTML = '<div class="state"><h2>Nothing to chase yet</h2><p>Add properties and they will appear here when a window is about to close or a 28-day clock is running low.</p><div class="actions"><a class="btn" href="' + B + 'property-new">' + R.ICON.plus + 'Add a property</a><a class="btn btn-line" href="' + B + 'import">Import a CSV</a></div></div>'; return; }
      if (!d.rows.length) { root.innerHTML = '<div class="state"><h2>Nothing to chase today</h2><p>A property appears here when its region window closes within 30 days (or has closed) and it is not registered, or when its 28-day clock has fewer than 7 days left.</p><div class="actions"><a class="btn" href="' + B + 'board">Back to the board</a></div></div>'; return; }
      var all = d.rows.map(function (x) { var o = R.info(x, asOf); o.group = x.group; o.message = x.message; return o; });
      var win = all.filter(function (o) { return o.group === "window"; }), clk = all.filter(function (o) { return o.group === "clock"; });
      function item(o) {
        var why = o.group === "window"
          ? (o.win === "closed" ? R.flag("urgent", "Window closed " + R.days(o.toClose) + " ago (" + R.fmt(o.closes) + ")") : R.flag("soon", o.toClose === 0 ? "Window closes today" : "Window closes in " + R.days(o.toClose) + " (" + R.fmt(o.closes) + ")"))
          : (o.clock.state === "overdue" ? R.flag("urgent", "28-day clock overdue by " + R.days(o.clock.left) + " (was due " + R.fmt(o.clock.due) + ")") : R.flag("soon", "28-day clock: " + (o.clock.left === 0 ? "due today" : R.days(o.clock.left) + " left") + " (due " + R.fmt(o.clock.due) + ")"));
        var pid = o.p.id;
        return '<li class="chase-item"><h3><a href="' + propHref(pid) + '">' + esc(o.p.address) + '</a></h3><p class="small m0">' + esc(o.p.postcode) + " · " + esc(o.ll.name) + " · " + esc(o.ll.email) + '</p><p class="why">' + why + " " + R.pill(o) + "</p>" +
          '<button class="btn copy" type="button" data-id="' + pid + '">Copy chaser message<span class="sr"> for ' + esc(o.p.address) + '</span></button><span class="copied" role="status"></span>' +
          '<details><summary>Preview and edit message<span class="sr"> for ' + esc(o.p.address) + '</span></summary><div class="field"><label for="m-' + pid + '">Message</label><textarea id="m-' + pid + '" rows="12">' + esc(o.message) + "</textarea></div></details></li>";
      }
      root.innerHTML = (d.chaser_email ? "" : R.noteHtml("warn", "warn", '<p>The messages say <strong>[agency email]</strong> where your email should go. <a href="' + B + 'account">Set the email to quote in chaser messages</a>.</p>')) +
        '<p class="muted">' + (all.length === 1 ? "1 property needs" : all.length + " properties need") + " chasing. Messages are not sent from here: copy one and paste it into your own email.</p>" +
        (win.length ? "<h2>Registration window closing or closed (" + win.length + ')</h2><p class="hint">The window closes within 30 days, or has closed, and the property is not registered. ' + R.srcLink("A", "the region windows") + '</p><ul class="chase">' + win.map(item).join("") + "</ul>" : "") +
        (clk.length ? "<h2>28-day property record clock (" + clk.length + ')</h2><p class="hint">Registered, record not complete, fewer than 7 days left or overdue. ' + R.srcLink("A", "the 28-day rule") + '</p><ul class="chase">' + clk.map(item).join("") + "</ul>" : "");
      $$(".copy").forEach(function (b) {
        b.addEventListener("click", function () {
          var ta = $("#m-" + b.getAttribute("data-id")), tag = b.nextElementSibling;
          function done() { tag.textContent = "Copied"; R.announce("Message copied. Paste it into your email."); setTimeout(function () { tag.textContent = ""; }, 3000); }
          function manual() { ta.closest("details").open = true; ta.focus(); ta.select(); try { if (document.execCommand("copy")) { done(); return; } } catch (e) { /* fall through */ } tag.textContent = "Select the text and copy it"; }
          if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(ta.value).then(done, manual); } else { manual(); }
        });
      });
    });
  }

  /* ================= FEES ================= */
  function feesPage() {
    var root = $("#root");
    R.start("fees").then(function (s) { return s ? R.api("/board?sort=address") : null; }).then(function (r) {
      if (!r) { return; }
      if (r.status !== 200) { fail(root, "fee estimates"); return; }
      var asOf = r.data.as_of, all = r.data.rows.map(function (x) { return R.info(x, asOf); });
      var need = all.filter(function (o) { return o.p.let_status !== "not_let"; });
      var calc = '<section class="panel narrow" aria-labelledby="h-calc"><h2 id="h-calc">Fee calculator</h2>' + feeCalc(asOf >= MIN_FEE_DATE ? asOf : MIN_FEE_DATE) + "</section>";
      var intro = R.noteHtml("info", "info", "<p><strong>Estimate, from GOV.UK's formula.</strong> £65 per property per year, no VAT, pro-rated, ignoring days before 15 Nov 2027. GOV.UK sets the fee and the landlord pays it. " + R.srcLink("A", "the fee and pro-rating") + "</p>");
      if (!need.length) {
        root.innerHTML = intro + '<div class="state"><h2>No fee estimates yet</h2><p>Estimates appear once a let property has a registered date. You can still try a date in the calculator.</p><div class="actions"><a class="btn" href="' + B + 'property-new">Add a property</a></div></div>' + calc;
        wireFee(null); return;
      }
      var total = 0, counted = 0; need.forEach(function (o) { if (o.fee != null) { total += o.fee; counted++; } });
      var skipped = all.length - need.length;
      root.innerHTML = intro +
        '<div class="scroll"><table><caption class="sr">Fee estimates per property</caption><thead><tr><th scope="col">Property</th><th scope="col">Registered on</th><th scope="col" class="num">Estimate</th></tr></thead><tbody>' +
        need.map(function (o) { return '<tr><td class="addr"><a href="' + propHref(o.p.id) + '">' + esc(o.p.address) + '</a><span class="subline">' + esc(o.ll.name) + "</span></td><td>" + (o.p.registered && o.p.registered_on ? R.fmt(o.p.registered_on) : '<span class="muted">Not registered yet</span>') + '</td><td class="num">' + (o.fee == null ? '<span class="muted">—</span>' : R.gbp(o.fee)) + "</td></tr>"; }).join("") +
        '</tbody><tfoot><tr><th scope="row" colspan="2">Total estimate (' + counted + " of " + plural(need.length, "property", "properties") + ')</th><td class="num" id="fee-total">' + R.gbp(total) + "</td></tr></tfoot></table></div>" +
        '<p class="small mt12">Properties without a registered date are left out of the total. Each estimate is rounded down to the penny, then added up.' + (skipped ? " " + plural(skipped, "property that is not let is", "properties that are not let are") + " not listed." : "") + "</p>" +
        calc +
        '<details class="panel how"><summary>How we estimate</summary><p>Fee = £65 × (days from the later of the registration date and 15 Nov 2027, up to one year after the landlord\'s first registration) ÷ (days in that year). This matches both GOV.UK examples: £5.34 for 15 Dec 2026 and £39.60 for 25 Jun 2027. ' + R.srcLink("A", "the fee examples") + "</p></details>";
      wireFee(null);
    });
  }

  /* ================= IMPORT ================= */
  var COLS = [["landlord_name", "Yes", "Text"], ["landlord_email", "Yes", "name@example.com"], ["landlord_phone", "No", "Digits, spaces and + ( ) -"], ["landlord_number", "No", "L-1234-5678"], ["address", "Yes", "1 Example Road, Exampleton"], ["postcode", "Yes", "AB1 2CD"], ["council", "Yes", "As in the council list"], ["let_status", "Yes", "let, becoming let or not let"]];
  function importPage() {
    var root = $("#root");
    R.start("import").then(function (s) { if (s) { planNote(s); intro(); } });
    function intro() {
      root.innerHTML = '<ol class="steps"><li><div><h2>Download the template</h2><p>One row per property. Landlords are matched by email, so a landlord with several properties repeats their details on each row.</p>' +
        '<a class="btn btn-line" id="tpl" href="/rra/api/import/template.csv" download="plainlab-rra-import-template.csv">' + R.ICON.down + "Download CSV template</a>" +
        '<div class="scroll mt12" tabindex="0" role="region" aria-label="Template columns (scrolls sideways)"><table><caption class="sr">Template columns</caption><thead><tr><th scope="col">Column</th><th scope="col">Required</th><th scope="col">Format</th></tr></thead><tbody>' +
        COLS.map(function (r) { return "<tr><td><code>" + r[0] + "</code></td><td>" + r[1] + "</td><td>" + r[2] + "</td></tr>"; }).join("") +
        '</tbody></table></div><p class="small mt8">Up to 1,000 rows and 1 MB. Every imported property starts as Not started: set the status on each property afterwards. ' + R.srcLink("C", "which council is in which region") + "</p></div></li>" +
        '<li><div><h2>Choose your file</h2><form id="up" novalidate><div class="field" data-field="file"><label for="file">CSV file</label><input id="file" name="file" type="file" accept=".csv,text/csv"></div><div class="actions"><button class="btn" type="submit">Check file</button></div></form></div></li></ol>' + R.neverNote();
      $("#up").addEventListener("submit", function (e) {
        e.preventDefault();
        var fl = $("#file").files[0], f = e.currentTarget;
        if (!fl) { R.showErrors(f, [{ id: "file", msg: "Choose a CSV file first." }]); return; }
        if (fl.size > 1048576) { R.showErrors(f, [{ id: "file", msg: "This file is bigger than 1 MB. Split it into smaller files." }]); return; }
        var btn = $("button[type=submit]", f); busy(btn, true);
        var rd = new FileReader();
        rd.onload = function () {
          var text = String(rd.result);
          R.api("/import?dry_run=1", { csv: text }).then(function (r) {
            busy(btn, false);
            if (r.status === 200) { review(text, r.data); return; }
            if (r.status === 400 && r.data.error === "invalid_file") { fatal(r.data.message); return; }
            if (r.status === 413) { R.showErrors(f, [{ id: "file", msg: "This file is bigger than 1 MB. Split it into smaller files." }]); return; }
            if (r.status === 400 || r.status === 415) { R.showErrors(f, [{ id: "file", msg: "We could not read this file. Save it as CSV (comma separated) and try again." }]); return; }
            R.formProblem(f, r.status);
          });
        };
        rd.onerror = function () { busy(btn, false); R.showErrors(f, [{ id: "file", msg: "We could not read this file. Save it as a CSV and try again." }]); };
        rd.readAsText(fl);
      });
    }
    function fatal(msg) {
      root.innerHTML = R.noteHtml("bad", "err", "<p><strong>We can't import this file.</strong> " + esc(msg) + "</p>", "alert") + '<div class="actions"><button type="button" class="btn" id="again">Choose a different file</button></div>';
      $("#again").addEventListener("click", intro); $("#again").focus();
    }
    /** The rows that were skipped, as they were in the file, with a "problem" column. */
    function problemsCsv(text, errors) {
      var table = R.parseCsv(text), byRow = {};
      errors.forEach(function (e) { if (e.row > 1) { (byRow[e.row] = byRow[e.row] || []).push((e.column ? e.column + ": " : "") + e.message); } });
      var out = [["row"].concat(table[0] || [], ["problem"])];
      Object.keys(byRow).map(Number).sort(function (a, b) { return a - b; }).forEach(function (n) { out.push([n].concat(table[n - 1] || [], [byRow[n].join(" ")])); });
      return R.toCsv(out);
    }
    /* Rows that import, but where a saved landlord's phone or L-number was kept instead of the file's. */
    function rowWarnings(res) {
      var w = (res.warnings || []).filter(function (x) { return x.row > 1; });
      if (!w.length) { return ""; }
      return '<div class="mt12" id="import-warnings">' + R.noteHtml("info", "info", "<p><strong>" + plural(w.length, "note", "notes") + ".</strong> " + (w.length === 1 ? "This row is imported" : "These rows are imported") + ": your saved landlord details were kept. Nothing to fix.</p><ul>" +
        w.slice(0, 50).map(function (x) { return "<li>Row " + x.row + (x.column ? " (<code>" + esc(x.column) + "</code>)" : "") + ": " + esc(x.message) + "</li>"; }).join("") + "</ul>" +
        (w.length > 50 ? "<p>Showing the first 50 of " + w.length + ".</p>" : "")) + "</div>";
    }
    function errorsTable(errors) {
      var shown = errors.slice(0, 50);
      return '<div class="scroll"><table><caption class="sr">Row problems</caption><thead><tr><th scope="col">Row</th><th scope="col">Column</th><th scope="col">Problem</th></tr></thead><tbody>' +
        shown.map(function (e) { return "<tr><td>" + e.row + "</td><td><code>" + esc(e.column || "—") + "</code></td><td>" + esc(e.message) + "</td></tr>"; }).join("") + "</tbody></table></div>" +
        (errors.length > shown.length ? '<p class="small">Showing the first 50 of ' + errors.length + " problems. Download the problems file for the rest.</p>" : "") + '<p class="small">Row numbers match your spreadsheet: row 1 is the header.</p>';
    }
    function review(text, res) {
      var warnings = res.errors.filter(function (e) { return e.row === 1; }), rowErrs = res.errors.filter(function (e) { return e.row > 1; });
      var kept = rowWarnings(res);
      root.innerHTML = '<h2 id="rv" tabindex="-1">Check before importing</h2><ul class="tally"><li><strong>' + res.total + "</strong>rows read</li><li><strong>" + res.ready + "</strong>ready to import</li><li><strong>" + res.skipped + "</strong>with problems</li></ul>" +
        (warnings.length ? R.noteHtml("warn", "warn", warnings.map(function (w) { return "<p>" + esc(w.message) + "</p>"; }).join("")) : "") +
        (rowErrs.length ? "<p>Rows with problems are skipped. Fix them in your file and import them again, or import the ready rows now.</p>" + errorsTable(rowErrs) : R.noteHtml("ok", "check", "<p><strong>No problems found.</strong></p>")) +
        kept +
        (res.needs_plan ? R.noteHtml("warn", "warn", "<p><strong>This file has more properties than your plan allows.</strong> You can add " + plural(res.plan_room || 0, "more property", "more properties") + " now. Remove rows from the file, or choose a plan to import them all.</p>", "status") : "") +
        (res.ready ? "<p>" + plural(res.new_landlords, "new landlord", "new landlords") + " will be added, and " + plural(res.matched_landlords, "landlord", "landlords") + " already on your list will be matched by email.</p>" : "") +
        '<div class="actions"><button type="button" class="btn" id="go"' + (res.ready ? "" : " disabled") + ">Import " + plural(res.ready, "property", "properties") + "</button>" +
        (rowErrs.length ? '<button type="button" class="btn btn-line" id="errcsv">' + R.ICON.down + "Download problems (CSV)</button>" : "") + '<button type="button" class="btn btn-quiet" id="again">Choose a different file</button></div>';
      $("#rv").focus(); $("#again").addEventListener("click", intro);
      if (rowErrs.length) { $("#errcsv").addEventListener("click", function () { R.download("import-problems.csv", problemsCsv(text, rowErrs)); }); }
      $("#go").addEventListener("click", function (e) {
        var btn = e.currentTarget; busy(btn, true);
        R.api("/import", { csv: text }).then(function (r) {
          if (r.status === 200) { done(text, r.data); return; }
          busy(btn, false);
          if (paywall(r)) { return; }
          if (r.status === 400 && r.data.error === "invalid_file") { fatal(r.data.message); return; }
          root.insertAdjacentHTML("afterbegin", R.noteHtml("bad", "err", "<p><strong>Nothing was imported.</strong> Check your connection and try again.</p>", "alert"));
        });
      });
    }
    function done(text, res) {
      var rowErrs = res.errors.filter(function (e) { return e.row > 1; });
      root.innerHTML = R.noteHtml("ok", "check", '<p id="done-msg" tabindex="-1"><strong>Imported ' + plural(res.imported, "property", "properties") + ".</strong> " + plural(res.new_landlords, "new landlord", "new landlords") + " added, " + res.matched_landlords + " matched by email. " +
        (res.skipped ? plural(res.skipped, "row was", "rows were") + " skipped." : "No rows were skipped.") + " Every imported property starts as Not started.</p>", "status") + rowWarnings(res) +
        '<div class="actions"><a class="btn" href="' + B + 'board">View the board</a>' + (rowErrs.length ? '<button type="button" class="btn btn-line" id="errcsv">' + R.ICON.down + "Download problems (CSV)</button>" : "") + '<button type="button" class="btn btn-quiet" id="again">Import another file</button></div>';
      $("#done-msg").focus(); $("#again").addEventListener("click", intro);
      if (rowErrs.length) { $("#errcsv").addEventListener("click", function () { R.download("import-problems.csv", problemsCsv(text, rowErrs)); }); }
    }
  }

  /* ================= ACCOUNT ================= */
  function accountPage() {
    var root = $("#root");
    R.start("account").then(function (s) { return s ? R.api("/account") : null; }).then(function (r) {
      if (!r) { return; }
      if (r.status !== 200) { fail(root, "your account"); return; }
      showFlash();
      if (q.get("checkout") === "done") { $("#flash").innerHTML = R.flashBox("Thanks. Your plan starts as soon as Polar confirms the payment, usually within a minute. Reload this page to see it."); }
      var a = r.data.agency, u = r.data.user;
      root.innerHTML = '<div class="page-head"><h1>Account</h1></div><div class="panel narrow"><form id="acct" novalidate>' +
        R.field({ id: "agency", label: "Agency name", value: a.name, auto: "organization" }) + R.field({ id: "login", label: "Sign-in email", value: u.email, readonly: true, hint: "One shared login for your agency." }) +
        R.field({ id: "msg", label: "Email to quote in chaser messages", type: "email", value: a.chaser_email || "", inputmode: "email", hint: "The email landlords give GOV.UK when they register a property. " + R.srcLink("B", "landlords giving the agency's email") }) +
        '<div class="actions"><button class="btn" type="submit">Save</button></div></form></div>' +
        '<section class="panel narrow" id="plan" aria-labelledby="plan-h"><h2 id="plan-h">Plan</h2><div id="plan-body"><p>Loading…</p></div></section>' +
        '<section class="panel narrow" aria-labelledby="rem-h"><h2 id="rem-h">Reminder emails</h2><form id="rem" novalidate><div class="choice"><input type="checkbox" id="reminders"' + (r.data.reminders ? " checked" : "") + ' aria-describedby="rem-hint"><label for="reminders">Email me when a registration window is closing</label></div>' +
        '<p class="hint" id="rem-hint">One email a day at most, to ' + esc(u.email) + ", 30, 7 and 1 day before a let property's window closes while it is still unregistered.</p>" +
        '<div class="actions"><button class="btn btn-line" type="submit">Save reminder setting</button></div></form></section>' +
        '<section class="panel narrow" aria-labelledby="pw-h2"><h2 id="pw-h2">Password</h2><p>To change your password, we email you a link that works once, for one hour.</p><div class="actions"><a class="btn btn-line" href="' + B + "forgot?email=" + encodeURIComponent(u.email) + '">Reset password by email</a></div></section>' +
        '<div class="panel narrow">' + R.neverNote() + '<p><a href="' + B + 'terms">Terms and privacy</a></p></div>';
      drawPlan();
      $("#rem").addEventListener("submit", function (e) {
        e.preventDefault();
        var btn = $("button[type=submit]", e.currentTarget), on = $("#reminders").checked; busy(btn, true);
        R.api("/account", { method: "PATCH", body: { reminders: on } }).then(function (r3) {
          busy(btn, false);
          if (r3.status === 200) { R.announce(on ? "Reminder emails are on." : "Reminder emails are off."); return; }
          R.formProblem(e.currentTarget, r3.status);
        });
      });
      $("#acct").addEventListener("submit", function (e) {
        e.preventDefault();
        var f = e.currentTarget, errs = [], n = $("#agency").value.trim(), em = $("#msg").value.trim();
        if (!n) { errs.push({ id: "agency", msg: "Enter your agency name." }); }
        if (!em) { errs.push({ id: "msg", msg: "Enter an email address." }); }
        if (!R.showErrors(f, errs)) { return; }
        var btn = $("button[type=submit]", f); busy(btn, true);
        R.api("/account", { method: "PATCH", body: { agency_name: n, chaser_email: em } }).then(function (r2) {
          busy(btn, false);
          if (r2.status === 200) { R.setFlash("Account saved."); window.location.reload(); return; }
          if (r2.status === 400 && r2.data.errors) { R.showErrors(f, R.apiErrors(r2.data.errors, { agency_name: "agency", chaser_email: "msg" })); return; }
          R.formProblem(f, r2.status);
        });
      });
    });
  }

  function drawPlan() {
    var body = $("#plan-body");
    R.api("/billing").then(function (r) {
      if (r.status !== 200) { body.innerHTML = "<p>We could not load your plan. Reload the page to try again.</p>"; return; }
      var b = r.data, e = b.entitlement, used = plural(b.used, "active property", "active properties");
      var now = e.phase === "paid"
        ? "<p><strong>" + esc(e.plan.name) + "</strong>: up to " + e.plan.limit + " " + esc(b.unit) + ". You have " + used + "." + (e.plan.renews_on ? " " + (e.plan.cancels_at_period_end ? "Ends" : "Renews") + " on " + R.fmt(e.plan.renews_on) + "." : "") + (e.plan.status === "past_due" ? " <strong>The last payment failed.</strong> Update your card in the billing portal." : "") + "</p>"
        : e.phase === "trial" ? "<p><strong>Free trial</strong>: every feature, with no limit, for " + R.days(e.trial_days_left) + " more. You have " + used + ".</p>"
        : "<p><strong>Free plan</strong>: up to " + e.free_limit + " " + esc(b.unit) + ". You have " + used + ".</p>";
      body.innerHTML = now + (b.note ? "<p class=\"small\">" + esc(b.note) + "</p>" : "") +
        (b.portal ? '<div class="actions"><button type="button" class="btn btn-line" id="portal">Manage plan, card and invoices</button></div>' : "") +
        '<div class="plan-msg"></div>' + (e.phase === "paid" ? "" : "<h3 class=\"mt16\">Plans</h3>" + R.plansHtml(b));
      R.wirePlans(body);
      if (b.portal) {
        $("#portal").addEventListener("click", function (ev) {
          var btn = ev.currentTarget; busy(btn, true);
          R.api("/billing/portal", { body: {} }).then(function (r2) {
            if (r2.status === 200 && r2.data.url) { window.location.href = r2.data.url; return; }
            busy(btn, false);
            $(".plan-msg", body).innerHTML = R.noteHtml("bad", "err", "<p>" + esc(r2.data.message || "We could not open the billing portal. Try again.") + "</p>", "alert");
          });
        });
      }
    });
  }

  /* ================= PASSWORD RESET, UNSUBSCRIBE (public) ================= */
  function forgotPage() {
    authLogo();
    var f = $("#forgot");
    if (q.get("email")) { $("#email").value = q.get("email"); }
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      var em = $("#email").value.trim(), btn = $("button[type=submit]", f);
      if (!R.showErrors(f, em ? [] : [{ id: "email", msg: "Enter your email address." }])) { return; }
      busy(btn, true);
      R.api("/password/forgot", { body: { email: em }, allow401: true }).then(function (r) {
        busy(btn, false);
        if (r.status === 200) { $("#root-forgot").innerHTML = R.noteHtml("ok", "check", '<p id="sent" tabindex="-1">' + esc(r.data.message) + "</p>", "status") + '<p><a href="' + B + '">Back to sign in</a></p>'; $("#sent").focus(); return; }
        if (r.status === 429) { R.clearErrors(f); $("#flash").innerHTML = R.noteHtml("bad", "err", "<p><strong>Too many requests.</strong> Wait a while and try again.</p>", "alert"); return; }
        if (r.status === 400 && r.data.errors) { R.showErrors(f, R.apiErrors(r.data.errors)); return; }
        R.formProblem(f, r.status);
      });
    });
  }
  function resetPage() {
    authLogo(); pwToggle();
    var f = $("#reset"), token = (window.location.hash.match(/token=([A-Za-z0-9_-]+)/) || [])[1] || "";
    /* The token stays in the fragment (never sent in a URL to the server); drop it from the address bar. */
    if (window.history.replaceState) { window.history.replaceState(null, "", window.location.pathname); }
    if (!token) { $("#flash").innerHTML = R.noteHtml("bad", "err", '<p>This link is incomplete. <a href="' + B + 'forgot">Ask for a new reset link</a>.</p>', "alert"); f.hidden = true; return; }
    f.addEventListener("submit", function (e) {
      e.preventDefault();
      var pw = $("#password").value, btn = $("button[type=submit]", f), errs = [];
      if (pw.length < 10) { errs.push({ id: "password", msg: "Use at least 10 characters." }); }
      if (!R.showErrors(f, errs)) { return; }
      busy(btn, true);
      R.api("/password/reset", { body: { token: token, password: pw }, allow401: true }).then(function (r) {
        busy(btn, false);
        if (r.status === 200) { R.setFlash("Password changed. You are signed in, and any other devices were signed out."); window.location.href = B + "board"; return; }
        if (r.status === 400 && r.data.errors && r.data.errors.password) { R.showErrors(f, [{ id: "password", msg: r.data.errors.password }]); return; }
        if (r.status === 400) { R.clearErrors(f); f.hidden = true; $("#flash").innerHTML = R.noteHtml("bad", "err", "<p>" + esc(r.data.message || "This reset link has expired or was already used.") + ' <a href="' + B + 'forgot">Get a new link</a>.</p>', "alert"); return; }
        R.formProblem(f, r.status);
      });
    });
  }
  function unsubscribePage() {
    authLogo();
    var t = q.get("t") || "", btn = $("#unsub");
    if (window.history.replaceState) { window.history.replaceState(null, "", window.location.pathname + (t ? "?t=" + encodeURIComponent(t) : "")); }
    btn.addEventListener("click", function () {
      busy(btn, true);
      R.api("/unsubscribe?t=" + encodeURIComponent(t), { body: {}, allow401: true }).then(function (r) {
        busy(btn, false);
        $("#flash").innerHTML = r.status === 200 ? R.noteHtml("ok", "check", "<p><strong>Reminder emails are off.</strong> You can turn them back on from Account.</p>", "status") : R.noteHtml("bad", "err", "<p>We could not turn reminders off. Check your connection and try again.</p>", "alert");
        if (r.status === 200) { btn.hidden = true; }
      });
    });
  }

  /* ================= TERMS (public) ================= */
  function termsPage() { authLogo(); }

  /* ---------- boot ---------- */
  var pages = { signin: signInPage, signup: signUpPage, board: boardPage, property: propertyPage, "property-new": propertyNewPage, landlords: landlordsPage, landlord: landlordPage, chase: chasePage, fees: feesPage, import: importPage, account: accountPage, terms: termsPage, forgot: forgotPage, reset: resetPage, unsubscribe: unsubscribePage };
  if (pages[page]) { pages[page](); }
})();
