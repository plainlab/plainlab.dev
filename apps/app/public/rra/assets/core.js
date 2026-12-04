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
  function fmt(iso) { if (!iso) { return "—"; } var d = new Date(dn(iso) * 864e5); return d.getUTCDate() + " " + MON[d.getUTCMonth()] + " " + d.getUTCFullYear(); }
  function diff(a, b) { return dn(b) - dn(a); }
  function addDays(iso, n) { return fromDn(dn(iso) + n); }
  function days(n) { n = Math.abs(n); return n + (n === 1 ? " day" : " days"); }
  function gbp(pence) { return "£" + (pence / 100).toFixed(2); }

  /* ---------- DOM ---------- */
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  var ICON = {
    warn: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3 2 21h20L12 3Z"/><path d="M12 10v5M12 18h.01"/></svg>',
    clock: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
    check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 5 5 9-10"/></svg>',
    info: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.5h.01"/></svg>',
    err: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v6M12 16.5h.01"/></svg>',
    plus: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    down: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v12M7 11l5 5 5-5M4 20h16"/></svg>',
    board: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M9 10v10"/></svg>',
    chase: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 21V4M5 4h12l-2.5 4L17 12H5"/></svg>',
    people: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-4 3-6 7-6s7 2 7 6"/></svg>',
    up: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5M4 20h16"/></svg>',
    pound: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M17 6.5C16 5 14.5 4.5 13 4.5 10.5 4.5 9 6.3 9 8.5V12m0 0H6.5M9 12h5M9 12v4.5c0 1.5-.8 2.5-2.5 3H18"/></svg>'
  };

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

  /* ---------- rendering pieces ---------- */
  function progressGlyph(step) {
    var base = '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/>';
    if (step === 1) { return base + "</svg>"; }
    if (step === 5) { return '<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="m4.8 8.2 2.2 2.2 4.2-4.6" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>'; }
    var f = (step - 1) / 4, a = 2 * Math.PI * f, x = (8 + 6.25 * Math.sin(a)).toFixed(2), y = (8 - 6.25 * Math.cos(a)).toFixed(2);
    return base + '<path d="M8 8V1.75A6.25 6.25 0 ' + (f > 0.5 ? 1 : 0) + " 1 " + x + " " + y + 'Z" fill="currentColor"/></svg>';
  }
  function pill(o) {
    if (o.p.let_status === "not_let") { return '<span class="pill pill-na">Not let</span>'; }
    var s = statusOf(o.p.status);
    return '<span class="pill pill-' + s.step + '">' + progressGlyph(s.step) + esc(s.label) + '<span class="sr"> (step ' + s.step + " of 5)</span></span>";
  }
  function flag(kind, text) { return '<span class="flag flag-' + kind + '">' + (kind === "urgent" ? ICON.warn : kind === "soon" ? ICON.clock : kind === "ok" ? ICON.check : "") + esc(text) + "</span>"; }
  function winText(o) {
    switch (o.win) {
      case "na": return '<span class="muted">Not let<span class="sr">: not needed during rollout</span></span>';
      case "done": return '<span class="muted">Registered<span class="sr">: window no longer matters</span></span>';
      case "notopen": return '<span class="muted">Opens in ' + days(o.toOpen) + "</span>";
      case "open":
        if (o.toClose === 0) { return flag("urgent", "Closes today"); }
        return o.toClose <= 30 ? flag("soon", days(o.toClose) + " left") : "<span>" + days(o.toClose) + " left</span>";
      default: return flag("urgent", "Closed " + days(o.toClose) + " ago");
    }
  }
  function clockText(o) {
    var c = o.clock;
    if (o.p.let_status === "not_let" && c.state === "none") { return '<span class="muted">—</span>'; }
    if (c.state === "none") { return '<span class="muted">Starts when registered</span>'; }
    if (c.state === "done") { return flag("ok", "Done " + fmt(c.on)); }
    if (c.state === "overdue") { return flag("urgent", "Overdue by " + days(c.left)) + '<span class="subline">was due ' + fmt(c.due) + "</span>"; }
    var t = c.left === 0 ? "Due today" : days(c.left) + " left";
    return (c.state === "soon" ? flag("soon", t) : "<span>" + t + "</span>") + '<span class="subline">due ' + fmt(c.due) + "</span>";
  }
  function srcLink(key, what) {
    return '<a class="src" href="' + SRC[key].url + '" target="_blank" rel="noopener">Source<span class="sr"> for ' + esc(what) + ": " + esc(SRC[key].label) + " (opens in a new tab)</span></a>";
  }
  function extLink(key, text) {
    return '<a class="src" href="' + SRC[key].url + '" target="_blank" rel="noopener">' + esc(text) + '<span class="sr">: ' + esc(SRC[key].label) + " (opens in a new tab)</span></a>";
  }
  function noteHtml(kind, icon, inner, role) {
    return '<div class="notice notice-' + kind + '"' + (role ? ' role="' + role + '"' : "") + ">" + ICON[icon] + "<div>" + inner + "</div></div>";
  }
  function neverHtml() { var parts = NEVER.split(". "); return "<strong>" + parts[0] + ".</strong> " + parts.slice(1).join(". "); }
  function neverNote() { return noteHtml("info", "info", '<p class="never">' + neverHtml() + "</p>"); }
  var MARK = '<svg class="logo-mark" viewBox="0 0 256 256" aria-hidden="true"><defs><clipPath id="lm"><path d="M84.1 34h87.8v14.6h-20.5v41L207 209.6c0 7.8-4.9 11.7-14.6 11.7H63.6c-9.7 0-14.6-3.9-14.6-11.7l55.6-120V48.6H84.1V34Z"/></clipPath></defs><rect width="256" height="256" rx="56" fill="#F5F5F0"/><path d="M84.1 34h87.8v14.6h-20.5v41L207 209.6c0 7.8-4.9 11.7-14.6 11.7H63.6c-9.7 0-14.6-3.9-14.6-11.7l55.6-120V48.6H84.1V34Z" fill="#0A0A0A"/><g clip-path="url(#lm)"><path d="M72.4 156.9h111.2l35.1 76.1H37.3l35.1-76.1Z" fill="#14B8A6"/></g></svg>';
  function logoHtml(href) { return '<a class="logo" href="' + href + '" aria-label="PlainLab RRA Register Tracker home">' + MARK + '<span><span class="wordmark-plain">Plain</span><span class="wordmark-lab">Lab</span></span><span class="product">RRA Register Tracker</span></a>'; }

  /* ---------- flash messages (sessionStorage, this tab only) ---------- */
  var FLASH = "plainlab-rra-flash";
  function setFlash(msg, extra) { try { w.sessionStorage.setItem(FLASH, JSON.stringify({ msg: msg, extra: extra || null })); } catch (e) { /* no storage: skip the message */ } }
  function takeFlash() { try { var raw = w.sessionStorage.getItem(FLASH); w.sessionStorage.removeItem(FLASH); return raw ? JSON.parse(raw) : null; } catch (e) { return null; } }
  function flashBox(m, kind) { return m ? noteHtml(kind || "ok", kind === "bad" ? "err" : "check", "<p><strong>" + esc(m) + "</strong></p>", "status") : ""; }
  function announce(msg) {
    var live = $("#live"); if (!live) { return; }
    live.textContent = "";
    setTimeout(function () { live.innerHTML = '<div class="toast">' + esc(msg) + "</div>"; setTimeout(function () { live.textContent = ""; }, 4000); }, 30);
  }

  /* ---------- shell ---------- */
  var NAV = [["board", "board", "Board", "board"], ["chase", "chase", "Chase list", "chase"], ["landlords", "landlords", "Landlords", "people"], ["import", "import", "Import", "up"], ["fees", "fees", "Fees", "pound"]];
  function shell(active, session) {
    var count = session.chase_count || 0;
    var top = '<header class="app-top"><div class="wrap">' + logoHtml(BASE + "board") + '<div class="who"><a class="agency" href="' + BASE + 'account"' + (active === "account" ? ' aria-current="page"' : "") + '><span class="agency-name">' + esc(session.agency.name) + '</span><span class="agency-short">Account</span></a><button type="button" class="linkbtn" id="signout">Sign out</button></div></div></header>';
    var nav = '<nav class="app-nav" aria-label="Main"><ul>' + NAV.map(function (n) {
      return '<li><a href="' + BASE + n[0] + '"' + (n[1] === active ? ' aria-current="page"' : "") + ">" + ICON[n[3]] + "<span>" + n[2] + "</span>" + (n[1] === "chase" && count ? '<span class="count">' + count + '<span class="sr"> to chase</span></span>' : "") + "</a></li>";
    }).join("") + "</ul></nav>";
    var foot = '<footer class="foot"><div class="wrap"><p>' + neverHtml() + '</p><p>Landlords stay legally responsible for registering. Sources: ' + extLink("A", "guidance for landlords") + " · " + extLink("B", "guidance for agents") +
      '</p><p>This tracker shows the dates and statuses you enter. It does not tell you whether a landlord has met any legal requirement.</p><p><a href="' + BASE + 'terms">Terms and privacy</a> · Questions? <a href="mailto:' + CONTACT + '">' + CONTACT + "</a></p></div></footer>";
    document.body.classList.add("has-nav");
    document.body.insertAdjacentHTML("afterbegin", '<a class="skip" href="#main">Skip to main content</a>' + top + nav);
    var main = $("main"); if (main) { main.insertAdjacentHTML("afterend", foot + '<div class="live" id="live" role="status" aria-live="polite"></div>'); }
    $("#signout").addEventListener("click", function () {
      api("/signout", { body: {} }).then(function (r) {
        if (r.status === 200) { w.location.href = "/"; }
        else { announce("We could not sign you out. Check your connection and try again."); }
      });
    });
  }

  /* ---------- page states ---------- */
  function skeleton(n) {
    var h = ""; for (var i = 0; i < (n || 4); i++) { h += '<li class="pcard" aria-hidden="true"><div class="skel w60"></div><div class="skel w40"></div><div class="skel w80"></div></li>'; }
    return '<div role="status" aria-live="polite"><p class="sr">Loading…</p></div><ul class="cardlist always">' + h + "</ul>";
  }
  function errorState(what) {
    return '<div class="state state-error" role="alert"><h2>We could not load ' + esc(what) + "</h2><p>Check your connection and try again. Nothing you have saved has been lost.</p>" +
      '<div class="actions"><a class="btn" href="' + esc(w.location.pathname + w.location.search) + '">Try again</a></div></div>';
  }
  function notFoundHtml(what, href, label) {
    return '<div class="state state-error" role="alert"><h1>We can\'t find that ' + esc(what) + "</h1><p>It may have been removed, or the link is wrong.</p>" + '<div class="actions"><a class="btn" href="' + href + '">' + esc(label) + "</a></div></div>";
  }

  /**
   * Shared start for signed-in pages: checks the session (sending signed-out users to sign in), draws the
   * shell and shows any flash message. Resolves with the session, or null when the page can't continue.
   */
  function start(active) {
    var root = $("#root");
    if (root) { root.innerHTML = skeleton(3); }
    return api("/session").then(function (r) {
      if (r.status !== 200) { if (root) { root.innerHTML = errorState("this page"); } return null; }
      if (!r.data.signed_in) { w.location.replace(signInUrl()); return null; }
      if (!r.data.started) { w.location.replace(startUrl()); return null; }
      setCsrf(r.data.csrf);
      shell(active, r.data);
      return r.data;
    });
  }

  /* ---------- forms ---------- */
  function field(o) {
    var d = [];
    if (o.hint) { d.push(o.id + "-hint"); }
    return '<div class="field" data-field="' + o.id + '"><label for="' + o.id + '">' + esc(o.label) + (o.optional ? ' <span class="opt">(optional)</span>' : "") + "</label>" +
      (o.hint ? '<p class="hint" id="' + o.id + '-hint">' + o.hint + "</p>" : "") +
      '<input id="' + o.id + '" name="' + o.id + '" type="' + (o.type || "text") + '" value="' + esc(o.value || "") + '"' + (d.length ? ' aria-describedby="' + d.join(" ") + '"' : "") +
      (o.auto ? ' autocomplete="' + o.auto + '"' : ' autocomplete="off"') + (o.inputmode ? ' inputmode="' + o.inputmode + '"' : "") + (o.list ? ' list="' + o.list + '"' : "") +
      (o.readonly ? " readonly" : "") + (o.max ? ' max="' + o.max + '"' : "") + (o.min ? ' min="' + o.min + '"' : "") + (o.caps ? ' autocapitalize="characters" spellcheck="false"' : "") + "></div>";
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
      if (e.box) { e.box.insertAdjacentHTML("beforeend", '<div class="err" id="' + e.id + '-err">' + ICON.err + "<span>" + esc(e.msg) + "</span></div>"); }
      if (e.target) { e.target.setAttribute("aria-invalid", "true"); e.target.setAttribute("aria-describedby", ((e.target.getAttribute("aria-describedby") || "") + " " + e.id + "-err").trim()); }
    });
    form.insertAdjacentHTML("afterbegin", '<div class="errsum" role="alert" tabindex="-1"><h2>' + (errs.length === 1 ? "There is 1 problem" : "There are " + errs.length + " problems") + "</h2><ul>" +
      errs.map(function (e) { return '<li><a href="#' + e.id + '">' + esc(e.msg) + "</a></li>"; }).join("") + "</ul></div>");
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
    var msg = status === 409 && data && data.error === "archived" ? "This property was archived, so it is read-only. Reload the page to restore it." : status === 0 ? "We could not reach PlainLab. Check your connection and try again. Nothing was saved." : "Something went wrong on our side. Try again. If it keeps happening, email " + CONTACT + ".";
    clearErrors(form);
    form.insertAdjacentHTML("afterbegin", '<div class="errsum" role="alert" tabindex="-1"><h2>Not saved</h2><p class="m0">' + esc(msg) + "</p></div>");
    $(".errsum", form).focus();
  }
  function busy(btn, on) { if (!btn) { return; } btn.disabled = on; if (on) { btn.setAttribute("aria-busy", "true"); } else { btn.removeAttribute("aria-busy"); } }

  /* ---------- plans and the paywall (all limits are enforced by the API; this only shows them) ---------- */
  /** The gentle note before the line (trial or free plan). Empty on a paid plan. */
  function planNoteHtml(billing, withLink) {
    if (!billing || !billing.note) { return ""; }
    return noteHtml("info", "info", "<p>" + esc(billing.note) + (withLink === false ? "" : ' <a href="' + BASE + 'account#plan">See plans</a>') + "</p>");
  }
  /** One button per plan. Plans not set up yet show as unavailable instead of failing at checkout. */
  function plansHtml(billing) {
    var plans = (billing && billing.plans) || [], any = plans.some(function (p) { return p.available; });
    return '<ul class="plans">' + plans.map(function (p) {
      return '<li class="plan"><h3>' + esc(p.name) + '</h3><p class="price">' + esc(p.price) + '</p><p class="small">Up to ' + p.limit + " " + esc(billing.unit) + ".</p>" +
        '<button type="button" class="btn" data-plan="' + esc(p.id) + '"' + (p.available ? "" : ' disabled aria-describedby="plans-off"') + ">Choose " + esc(p.name) + '<span class="sr"> (' + esc(p.price) + ")</span></button></li>";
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
          if (box) { box.innerHTML = noteHtml("bad", "err", "<p>" + esc(msg) + "</p>", "alert"); } else { announce(msg); }
        });
      });
    });
  }
  /** The paywall: shown when the API answers 402 plan_required. Replaces the contents of `slot`. */
  function showPaywall(slot, data) {
    var b = data.billing || {};
    slot.innerHTML = '<section class="panel paywall" aria-labelledby="pw-h"><h2 id="pw-h" tabindex="-1">Choose a plan to add more</h2><p>' + esc(data.message || "Your free plan is full.") + "</p>" +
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
    BASE: BASE, SRC: SRC, STATUSES: STATUSES, LET: LET, ICON: ICON, NEVER: NEVER, CONTACT: CONTACT,
    fmt: fmt, diff: diff, addDays: addDays, days: days, gbp: gbp, esc: esc, $: $, $$: $$,
    api: api, setCsrf: setCsrf, signInUrl: signInUrl, info: info, statusOf: statusOf, STEP: STEP,
    pill: pill, flag: flag, winText: winText, clockText: clockText, srcLink: srcLink, noteHtml: noteHtml, neverNote: neverNote, neverHtml: neverHtml, logoHtml: logoHtml,
    setFlash: setFlash, takeFlash: takeFlash, flashBox: flashBox, announce: announce,
    start: start, skeleton: skeleton, errorState: errorState, notFoundHtml: notFoundHtml,
    planNoteHtml: planNoteHtml, plansHtml: plansHtml, wirePlans: wirePlans, showPaywall: showPaywall,
    field: field, clearErrors: clearErrors, showErrors: showErrors, apiErrors: apiErrors, formProblem: formProblem, busy: busy,
    parseCsv: parseCsv, toCsv: toCsv, download: download
  };
})(window);
