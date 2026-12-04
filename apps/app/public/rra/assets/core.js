/* PlainLab RRA Register Tracker: shared client code (API, session, rendering helpers).
   Ported from Iris's prototype (design/prototype/assets/core.js). Every fact here comes from the API
   (/rra/api); this file only turns it into words. No inline script or style: CSP is same-origin only. */
(function (w) {
  "use strict";
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var BASE = "/rra/";
  var SRC = {
    A: { url: "https://www.gov.uk/guidance/register-your-rental-property-service-guidance-for-landlords", label: "GOV.UK guidance for landlords" },
    B: { url: "https://www.gov.uk/guidance/register-your-rental-property-service-guidance-for-letting-agents-and-property-managers", label: "GOV.UK guidance for letting agents and property managers" },
    C: { url: "https://assets.publishing.service.gov.uk/media/6adb3b992263175ac2aca36b/Regions_of_England_and_their_local_councils.pdf", label: "GOV.UK list of regions of England and their local councils (PDF)" },
    D: { url: "https://www.gov.uk/find-local-council", label: "GOV.UK Find your local council" }
  };
  var STATUSES = [
    { id: "not_started", label: "Not started", step: 1, hint: "The landlord has not started registering this property." },
    { id: "landlord_registered", label: "Landlord registered", step: 2, hint: "The landlord has registered on GOV.UK. This property is not registered yet." },
    { id: "agent_link_received", label: "Agent link received", step: 3, hint: "GOV.UK has sent us the link for this property." },
    { id: "property_registered", label: "Property registered", step: 4, hint: "The property is registered. Enter the date. This starts the 28-day clock." },
    { id: "record_complete", label: "Record complete", step: 5, hint: "The property record has been completed on GOV.UK." }
  ];
  var LET = { let: "Let", becoming_let: "Becoming let", not_let: "Not let" };
  var CONTACT = "hi@plainlab.dev";
  var NEVER = "PlainLab never stores your GOV.UK password or the links GOV.UK sends you. Keep those in your own password manager. Only record the status and dates here.";

  /* ---------- dates (whole days, UTC) ---------- */
  function dn(iso) { var p = iso.split("-"); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 864e5); }
  function fromDn(n) { return new Date(n * 864e5).toISOString().slice(0, 10); }
  function fmt(iso) { if (!iso) { return "Not set"; } var d = new Date(dn(iso) * 864e5); return d.getUTCDate() + " " + MON[d.getUTCMonth()] + " " + d.getUTCFullYear(); }
  function diff(a, b) { return dn(b) - dn(a); }
  function addDays(iso, n) { return fromDn(dn(iso) + n); }
  function days(n) { n = Math.abs(n); return n + (n === 1 ? " day" : " days"); }
  function gbp(pence) { return "£" + (pence / 100).toFixed(2); }

  /* ---------- DOM ---------- */
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  /* ---------- API ---------- */
  var csrf = "";
  /** The PlainLab sign-in page (shared by every app), coming back here afterwards. */
  function signInUrl() { return "/?next=" + encodeURIComponent(w.location.pathname + w.location.search + w.location.hash); }
  /** The Start page, going on to this page once RRA is started. */
  function startUrl() { return BASE + "?next=" + encodeURIComponent(w.location.pathname + w.location.search); }
  /** Returns { status, data }. status 0 means the network failed. A 401 sends the user to sign in; a 409
   *  not_started (signed in, but RRA not started for this account) sends them to the Start page. */
  function api(path, o) {
    o = o || {};
    var headers = {}, body;
    if (o.csv !== undefined) { headers["content-type"] = "text/csv"; body = o.csv; }
    else if (o.body !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.body); }
    var method = o.method || (body !== undefined ? "POST" : "GET");
    if (method !== "GET" && csrf) { headers["x-csrf-token"] = csrf; }
    return fetch("/rra/api" + path, { method: method, headers: headers, body: body, credentials: "same-origin", cache: "no-store" }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (res.status === 401 && !o.allow401) { w.location.replace(signInUrl()); }
        else if (res.status === 409 && data && data.error === "not_started" && !o.allow401) { w.location.replace(startUrl()); }
        return { status: res.status, data: data || {} };
      });
    }, function () { return { status: 0, data: {} }; });
  }
  function setCsrf(t) { csrf = t || ""; }

  /* ---------- derived display facts (all dates and counts come from the API row) ---------- */
  var STEP = {}; STATUSES.forEach(function (s) { STEP[s.id] = s.step; });
  function statusOf(id) { return STATUSES[STEP[id] - 1]; }
  /** win: na (not let) | done (registered) | notopen | open | closed */
  function info(r, asOf) {
    var o = { p: r, step: STEP[r.status], ll: { id: r.landlord_id, name: r.landlord_name, email: r.landlord_email }, opens: r.window_opens, closes: r.window_closes, renewal: r.renewal_date };
    if (r.let_status === "not_let") { o.win = "na"; }
    else if (r.registered) { o.win = "done"; }
    else { o.toClose = r.window_days_left; o.toOpen = r.window_opens ? diff(asOf, r.window_opens) : null; o.win = r.window_state === "not_open" ? "notopen" : r.window_state === "open" ? "open" : "closed"; }
    if (r.clock === "done") { o.clock = { state: "done", on: r.record_completed_on }; }
    else if (r.clock === "overdue") { o.clock = { state: "overdue", due: r.record_due, left: r.record_days_left }; }
    else if (r.clock === "running") { o.clock = { state: r.record_days_left < 7 ? "soon" : "running", due: r.record_due, left: r.record_days_left }; }
    else { o.clock = { state: "none" }; }
    /* Same rows as chase group 1 (window closing within 30 days, or closed), from the API's chase reasons. */
    o.due30 = !!(r.chase && (r.chase.indexOf("window_closing") >= 0 || r.chase.indexOf("window_closed") >= 0));
    o.overdue28 = r.clock === "overdue";
    o.fee = r.fee_basis === "registered" ? r.fee_estimate_pence : null;
    o.chase = r.chase && r.chase.length ? (r.chase.indexOf("record_due") >= 0 ? "clock" : "window") : null; /* same grouping as the API */
    return o;
  }

  /* ---------- rendering pieces. Status is always a mark (the badge's dot, ring, diamond or tick) plus words. ---------- */
  /** kind: neutral (hollow dot) | warn (dot) | info (ring) | bad (diamond) | ok (dot) | done (tick) */
  function badge(kind, text, sr) {
    return '<span class="badge badge-' + (kind === "done" ? "ok badge-done" : kind) + '">' + esc(text) + (sr ? '<span class="sr-only">' + esc(sr) + "</span>" : "") + "</span>";
  }
  function sub(html) { return '<span class="cell-sub">' + html + "</span>"; }
  var STEP_KIND = { 1: "neutral", 2: "warn", 3: "warn", 4: "ok", 5: "done" };
  /** The full 5-step status, for the property page, the landlord page and the chase list. */
  function statusBadge(o) {
    if (o.p.let_status === "not_let") { return badge("neutral", "Not let", ": not needed during rollout"); }
    var s = statusOf(o.p.status);
    return badge(STEP_KIND[s.step], s.label, " (step " + s.step + " of 5)");
  }
  /** Board "Registration" column: three states, with the exact step underneath so nothing is lost. */
  function regCell(o) {
    var p = o.p, s = statusOf(p.status);
    if (p.let_status === "not_let") { return badge("neutral", "Not let") + sub("Not needed during rollout"); }
    if (o.win === "done") { return badge("done", "Registered") + sub(p.registered_on ? "On " + fmt(p.registered_on) : esc(s.label)); }
    if (s.step === 1) { return badge("neutral", "Not registered") + sub("Landlord not started"); }
    return badge("warn", "Waiting for landlord") + sub(s.step === 2 ? "Landlord registered, property not yet" : "Agent link received");
  }
  /** Board "Record" column: the 28-day property record clock. */
  function recordCell(o) {
    var c = o.clock;
    if (c.state === "none") { return o.p.let_status === "not_let" ? '<span class="muted">Not needed</span>' : badge("neutral", "Not started") + sub("Starts when registered"); }
    if (c.state === "done") { return badge("done", "Done") + sub("Completed " + fmt(c.on)); }
    if (c.state === "overdue") { return badge("bad", "Overdue by " + days(c.left)) + sub("Was due " + fmt(c.due)); }
    return badge(c.state === "soon" ? "warn" : "info", c.left === 0 ? "Due today" : "Due in " + days(c.left)) + sub("Due " + fmt(c.due));
  }
  /** Board "Fee" column: the estimate, saying which date it uses. */
  function feeCell(o) {
    if (o.p.let_status === "not_let") { return '<span class="muted">Not needed</span>'; }
    if (o.fee != null) { return gbp(o.fee) + sub("Estimate"); }
    return gbp(o.p.fee_estimate_pence) + sub("If registered today");
  }
  /** Days left in the registration window, for the property page. */
  function winText(o) {
    switch (o.win) {
      case "na": return '<span class="muted">Not let: not needed during rollout</span>';
      case "done": return badge("done", "Registered", ": the window no longer matters");
      case "notopen": return badge("neutral", "Opens in " + days(o.toOpen));
      case "open":
        if (o.toClose === 0) { return badge("bad", "Closes today"); }
        return badge(o.toClose <= 30 ? "warn" : "info", days(o.toClose) + " left");
      default: return badge("bad", "Closed " + days(o.toClose) + " ago");
    }
  }
  /** The 28-day property record clock, for the property page. */
  function clockText(o) {
    var c = o.clock;
    if (o.p.let_status === "not_let" && c.state === "none") { return '<span class="muted">Not needed</span>'; }
    if (c.state === "none") { return badge("neutral", "Not started") + sub("Starts when the property is registered."); }
    if (c.state === "done") { return badge("done", "Done " + fmt(c.on)); }
    if (c.state === "overdue") { return badge("bad", "Overdue by " + days(c.left)) + sub("Was due " + fmt(c.due) + "."); }
    return badge(c.state === "soon" ? "warn" : "info", c.left === 0 ? "Due today" : days(c.left) + " left") + sub("Due " + fmt(c.due) + ".");
  }
  function srcLink(key, what) {
    return '<a class="src" href="' + SRC[key].url + '" target="_blank" rel="noopener">Source<span class="sr-only"> for ' + esc(what) + ": " + esc(SRC[key].label) + " (opens in a new tab)</span></a>";
  }
  function extLink(key, text) {
    return '<a class="src" href="' + SRC[key].url + '" target="_blank" rel="noopener">' + esc(text) + '<span class="sr-only">: ' + esc(SRC[key].label) + " (opens in a new tab)</span></a>";
  }
  /** kind: info | ok (both the teal notice) | warn | bad. role: status for news, alert for errors. */
  function noteHtml(kind, inner, role) {
    return '<div class="notice' + (kind === "warn" || kind === "bad" ? " notice-" + kind : "") + '"' + (role ? ' role="' + role + '"' : "") + ">" + inner + "</div>";
  }
  function neverHtml() { var parts = NEVER.split(". "); return "<strong>" + parts[0] + ".</strong> " + parts.slice(1).join(". "); }
  function neverNote() { return noteHtml("info", '<p class="never">' + neverHtml() + "</p>"); }

  /* ---------- flash messages (sessionStorage, this tab only) ---------- */
  var FLASH = "plainlab-rra-flash";
  function setFlash(msg, extra) { try { w.sessionStorage.setItem(FLASH, JSON.stringify({ msg: msg, extra: extra || null })); } catch (e) { /* no storage: skip the message */ } }
  function takeFlash() { try { var raw = w.sessionStorage.getItem(FLASH); w.sessionStorage.removeItem(FLASH); return raw ? JSON.parse(raw) : null; } catch (e) { return null; } }
  function flashBox(m, kind) { return m ? noteHtml(kind || "ok", "<p><strong>" + esc(m) + "</strong></p>", kind === "bad" ? "alert" : "status") : ""; }
  function announce(msg) {
    var live = $("#live"); if (!live) { return; }
    live.textContent = "";
    setTimeout(function () { live.innerHTML = '<div class="toast">' + esc(msg) + "</div>"; setTimeout(function () { live.textContent = ""; }, 4000); }, 30);
  }

  /* ---------- shell: the shared PlainLab app bar, tabs and footer (plainlab-ui.css) ---------- */
  var NAV = [["board", "board", "Properties"], ["chase", "chase", "Chase list"], ["landlords", "landlords", "Landlords"], ["import", "import", "Import"], ["fees", "fees", "Fees"]];
  function cur(on) { return on ? ' aria-current="page"' : ""; }
  function shell(active, session) {
    var count = session.chase_count || 0;
    var bar = '<header class="app-bar"><div class="wrap"><a class="logo" href="' + BASE + 'board"><img class="logo-mark" src="/favicon.svg" width="24" height="24" alt=""><span class="wordmark">Plain<span class="lab">Lab</span></span><span class="app-bar-name">RRA Register Tracker</span></a>' +
      '<nav class="app-bar-links" aria-label="Account"><a href="/">All apps</a><a href="' + BASE + 'account"' + cur(active === "account") + ">Account</a>" +
      '<button class="btn btn-line btn-sm" type="button" id="signout">Sign out</button></nav></div></header>';
    var tabs = '<nav class="app-tabs" aria-label="Main"><div class="wrap"><ul>' + NAV.map(function (n) {
      return '<li><a href="' + BASE + n[0] + '"' + cur(n[1] === active) + ">" + n[2] + (n[1] === "chase" && count ? '<span class="count">' + count + '<span class="sr-only"> to chase</span></span>' : "") + "</a></li>";
    }).join("") + "</ul></div></nav>";
    var foot = '<footer class="app-foot"><div class="wrap"><p>' + neverHtml() + "</p><p>Landlords stay legally responsible for registering. Sources: GOV.UK " + extLink("A", "guidance for landlords") + " and " + extLink("B", "guidance for agents") +
      '.</p><p>This tracker shows the dates and statuses you enter. It does not tell you whether a landlord has met any legal requirement.</p><p><a href="' + BASE + 'terms">Terms and privacy</a>. Questions? Email <a href="mailto:' + CONTACT + '">' + CONTACT + "</a>.</p></div></footer>";
    document.body.insertAdjacentHTML("afterbegin", '<a class="skip" href="#main">Skip to main content</a>' + bar + tabs);
    var main = $("main"); if (main) { main.insertAdjacentHTML("afterend", foot + '<div class="live" id="live" role="status" aria-live="polite"></div>'); }
    $("#signout").addEventListener("click", function () {
      api("/signout", { body: {} }).then(function (r) {
        if (r.status === 200) { w.location.href = "/"; }
        else { announce("We could not sign you out. Check your connection and try again."); }
      });
    });
  }

  /* ---------- page states ---------- */
  /** Loading: skeleton rows the shape of a ruled list, marked busy. */
  function skeleton(n) {
    var h = ""; for (var i = 0; i < (n || 4); i++) { h += '<li><span class="skel sk-60"></span><span class="skel sk-90"></span></li>'; }
    return '<div class="loading" aria-busy="true"><p class="sr-only" role="status">Loading…</p><ul class="rows" aria-hidden="true">' + h + "</ul></div>";
  }
  /** Page-level error: the cause, that nothing saved was lost, and Try again. status 0 = no connection. */
  function errorState(what, status) {
    var cause = status === 0 ? "PlainLab could not be reached. Check your internet connection, then try again."
      : status ? "PlainLab had a problem on its side (error " + esc(status) + "). Try again in a minute. If it keeps happening, email " + CONTACT + "."
      : "Check your connection, then try again.";
    return '<div class="notice notice-bad page-error" role="alert"><h2>We could not load ' + esc(what) + "</h2><p>" + cause + " Nothing you have saved has been lost.</p>" +
      '<p><a class="btn btn-line" href="' + esc(w.location.pathname + w.location.search) + '">Try again</a></p></div>';
  }
  function notFoundHtml(what, href, label) {
    return '<div class="empty" role="alert"><h1>We can\'t find that ' + esc(what) + "</h1><p>It may have been removed, or the link is wrong. Go back and open it from the list.</p>" + '<div class="actions"><a class="btn" href="' + href + '">' + esc(label) + "</a></div></div>";
  }

  /**
   * Shared start for signed-in pages: checks the session (sending signed-out users to sign in), draws the
   * shell and shows any flash message. Resolves with the session, or null when the page can't continue.
   */
  function start(active) {
    var root = $("#root");
    if (root) { root.innerHTML = skeleton(3); }
    return api("/session").then(function (r) {
      if (r.status !== 200) { if (root) { root.innerHTML = errorState("this page", r.status); } return null; }
      if (!r.data.signed_in) { w.location.replace(signInUrl()); return null; }
      if (!r.data.started) { w.location.replace(startUrl()); return null; }
      setCsrf(r.data.csrf);
      shell(active, r.data);
      return r.data;
    });
  }

  /* ---------- forms: label above, input, hint under it, error under that ---------- */
  function field(o) {
    var d = [];
    if (o.hint) { d.push(o.id + "-hint"); }
    return '<div class="field" data-field="' + o.id + '"><label for="' + o.id + '">' + esc(o.label) + (o.optional ? ' <span class="opt">(optional)</span>' : "") + "</label>" +
      '<input id="' + o.id + '" name="' + o.id + '" type="' + (o.type || "text") + '" value="' + esc(o.value || "") + '"' + (d.length ? ' aria-describedby="' + d.join(" ") + '"' : "") +
      (o.auto ? ' autocomplete="' + o.auto + '"' : ' autocomplete="off"') + (o.inputmode ? ' inputmode="' + o.inputmode + '"' : "") + (o.list ? ' list="' + o.list + '"' : "") +
      (o.readonly ? " readonly" : "") + (o.max ? ' max="' + o.max + '"' : "") + (o.min ? ' min="' + o.min + '"' : "") + (o.maxlength ? ' maxlength="' + o.maxlength + '"' : "") +
      (o.caps ? ' autocapitalize="characters" spellcheck="false"' : "") + (o.type === "email" ? ' spellcheck="false"' : "") + ">" +
      (o.hint ? '<p class="hint" id="' + o.id + '-hint">' + o.hint + "</p>" : "") + "</div>";
  }
  function clearErrors(form) {
    $$(".err", form).forEach(function (e) { e.remove(); });
    $$("[aria-invalid]", form).forEach(function (e) {
      e.removeAttribute("aria-invalid");
      var dd = (e.getAttribute("aria-describedby") || "").split(" ").filter(function (x) { return x && !/-err$/.test(x); }).join(" ");
      if (dd) { e.setAttribute("aria-describedby", dd); } else { e.removeAttribute("aria-describedby"); }
    });
    var s = $(".errsum", form); if (s) { s.remove(); }
  }
  function errSummary(title, inner) { return '<div class="notice notice-bad errsum" role="alert" tabindex="-1"><h2>' + esc(title) + "</h2>" + inner + "</div>"; }
  /** errs: [{ id, msg }] where id is the input's id. Shown in form order, with a summary that links to each field. */
  function showErrors(form, errs) {
    clearErrors(form);
    if (!errs.length) { return true; }
    errs.forEach(function (e) {
      var box = $('[data-field="' + e.id + '"]', form) || $("#" + e.id, form);
      e.box = box;
      e.target = $("#" + e.id, form) || (box && $("input,select,textarea", box));
    });
    errs.sort(function (a, b) { return a.box && b.box ? (a.box.compareDocumentPosition(b.box) & 4 ? -1 : a.box === b.box ? 0 : 1) : a.box ? -1 : 1; });
    errs.forEach(function (e) {
      if (e.box) { e.box.insertAdjacentHTML("beforeend", '<p class="err" id="' + e.id + '-err">' + esc(e.msg) + "</p>"); }
      if (e.target) { e.target.setAttribute("aria-invalid", "true"); e.target.setAttribute("aria-describedby", ((e.target.getAttribute("aria-describedby") || "") + " " + e.id + "-err").trim()); }
    });
    form.insertAdjacentHTML("afterbegin", errSummary(errs.length === 1 ? "There is 1 problem" : "There are " + errs.length + " problems",
      "<ul>" + errs.map(function (e) { return '<li><a href="#' + e.id + '">' + esc(e.msg) + "</a></li>"; }).join("") + "</ul>"));
    var sum = $(".errsum", form); sum.focus(); sum.scrollIntoView({ block: "start" });
    $$("a", sum).forEach(function (a, i) { a.addEventListener("click", function (ev) { ev.preventDefault(); if (errs[i].target) { errs[i].target.focus(); } }); });
    return false;
  }
  /** Maps the API's { field: message } errors onto input ids. */
  function apiErrors(errors, map) {
    return Object.keys(errors || {}).map(function (k) { return { id: (map && map[k]) || k, msg: errors[k] }; });
  }
  /** A generic problem (network, server) as a one-line error summary at the top of a form. */
  function formProblem(form, status, data) {
    var msg = status === 409 && data && data.error === "archived" ? "This property was archived, so it is read-only. Reload the page to restore it." : status === 0 ? "We could not reach PlainLab. Check your connection and try again. Nothing was saved." : "PlainLab had a problem on its side, so nothing was saved. Try again. If it keeps happening, email " + CONTACT + ".";
    clearErrors(form);
    form.insertAdjacentHTML("afterbegin", errSummary("Not saved", "<p>" + esc(msg) + "</p>"));
    $(".errsum", form).focus();
  }
  function busy(btn, on) { if (!btn) { return; } btn.disabled = on; if (on) { btn.setAttribute("aria-busy", "true"); } else { btn.removeAttribute("aria-busy"); } }

  /* ---------- plans and the paywall (all limits are enforced by the API; this only shows them) ---------- */
  /** The one quiet trial or free-plan line under the page title. Empty on a paid plan. */
  function planNoteHtml(billing, withLink) {
    if (!billing || !billing.note) { return ""; }
    var e = billing.entitlement || {}, text = esc(billing.note);
    if (e.phase === "trial" && e.trial_ends_on) {
      text = "<strong>Trial, " + days(e.trial_days_left) + " left.</strong> Every feature is unlocked, with no limit, until the end of " + fmt(addDays(e.trial_ends_on, -1)) + ". After that the free plan keeps up to " + e.free_limit + " " + esc(billing.unit) + ", and everything you've added stays readable, editable and exportable.";
    }
    return '<p class="strip trial">' + text + (withLink === false ? "" : ' <a href="' + BASE + 'account#plan">See paid plans</a>') + "</p>";
  }
  /** One row per plan, each with its own button. Plans not set up yet show as unavailable instead of failing at checkout. */
  function plansHtml(billing) {
    var plans = (billing && billing.plans) || [], any = plans.some(function (p) { return p.available; });
    return '<ul class="rows plans">' + plans.map(function (p) {
      return '<li class="plan"><div><h3>' + esc(p.name) + '</h3><p class="price">' + esc(p.price) + "</p></div>" +
        '<button type="button" class="btn btn-line" data-plan="' + esc(p.id) + '"' + (p.available ? "" : ' disabled aria-describedby="plans-off"') + ">Choose " + esc(p.name) + '<span class="sr-only"> (' + esc(p.price) + ")</span></button></li>";
    }).join("") + "</ul>" + (any ? '<p class="small">Payment is handled by Polar. You can change or cancel your plan at any time from Account.</p>' : '<p class="small" id="plans-off">Plans aren\'t available to buy yet. Everything you have added stays readable, editable and exportable.</p>');
  }
  /** Sends plan buttons inside `root` to Polar's hosted checkout. */
  function wirePlans(root) {
    $$("[data-plan]", root).forEach(function (b) {
      b.addEventListener("click", function () {
        busy(b, true);
        api("/billing/checkout", { body: { plan: b.getAttribute("data-plan") } }).then(function (r) {
          if (r.status === 200 && r.data.url) { w.location.href = r.data.url; return; }
          busy(b, false);
          var box = $(".plan-msg", root);
          var msg = r.data.message || (r.status === 0 ? "We could not reach PlainLab. Check your connection and try again." : "We could not start checkout. Try again.");
          if (box) { box.innerHTML = noteHtml("bad", "<p>" + esc(msg) + "</p>", "alert"); } else { announce(msg); }
        });
      });
    });
  }
  /** The paywall: shown when the API answers 402 plan_required. Replaces the contents of `slot`. */
  function showPaywall(slot, data) {
    var b = data.billing || {};
    slot.innerHTML = '<section class="paywall" aria-labelledby="pw-h"><h2 id="pw-h" tabindex="-1">Choose a plan to add more</h2><p>' + esc(data.message || "Your free plan is full.") + "</p>" +
      '<div class="plan-msg"></div>' + plansHtml(b) + "</section>";
    wirePlans(slot);
    var h = $("#pw-h", slot); h.focus(); h.scrollIntoView({ block: "start" });
  }

  /* ---------- CSV (client side: reading an import file, building the problems file) ---------- */
  function parseCsv(text) {
    var rows = [], row = [], cell = "", q = false, i, c;
    text = text.replace(/^﻿/, "");
    for (i = 0; i < text.length; i++) {
      c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else { q = false; } } else { cell += c; } }
      else if (c === '"') { q = true; }
      else if (c === ",") { row.push(cell); cell = ""; }
      else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") { i++; } row.push(cell); rows.push(row); row = []; cell = ""; }
      else { cell += c; }
    }
    if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }
  /* Cells starting with = + - @ are prefixed with ' so spreadsheets do not run them as formulas. */
  function toCsv(rows) {
    return rows.map(function (r) {
      return r.map(function (v) {
        var s = v == null ? "" : String(v);
        if (/^[=+\-@\t\r]/.test(s)) { s = "'" + s; }
        return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
      }).join(",");
    }).join("\r\n") + "\r\n";
  }
  function download(name, text) {
    var blob = new Blob(["﻿" + text], { type: "text/csv;charset=utf-8" }), url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  w.RRA = {
    BASE: BASE, SRC: SRC, STATUSES: STATUSES, LET: LET, NEVER: NEVER, CONTACT: CONTACT,
    fmt: fmt, diff: diff, addDays: addDays, days: days, gbp: gbp, esc: esc, $: $, $$: $$,
    api: api, setCsrf: setCsrf, signInUrl: signInUrl, info: info, statusOf: statusOf, STEP: STEP,
    badge: badge, sub: sub, statusBadge: statusBadge, regCell: regCell, recordCell: recordCell, feeCell: feeCell, winText: winText, clockText: clockText, srcLink: srcLink, noteHtml: noteHtml, neverNote: neverNote, neverHtml: neverHtml,
    setFlash: setFlash, takeFlash: takeFlash, flashBox: flashBox, announce: announce,
    start: start, skeleton: skeleton, errorState: errorState, notFoundHtml: notFoundHtml,
    planNoteHtml: planNoteHtml, plansHtml: plansHtml, wirePlans: wirePlans, showPaywall: showPaywall,
    field: field, clearErrors: clearErrors, showErrors: showErrors, apiErrors: apiErrors, formProblem: formProblem, busy: busy,
    parseCsv: parseCsv, toCsv: toCsv, download: download
  };
})(window);
