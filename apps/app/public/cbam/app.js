/* PlainLab CBAM Records front end. Plain JS, no build step, no external requests.
   The server works out every result, label and reason with the calculator's own rules; this file only
   renders what the API returns and sends what the user types or uploads. No inline styles or scripts
   (CSP: same-origin only).
   Signing in happens on the PlainLab launcher (/): signed out, this page sends you there with ?next= set
   to come back to the same screen. An account that hasn't started CBAM Records yet sees #/start.
   Screens: #/start, #/log, #/add, #/edit/:id, #/import, #/checks, #/account, #/unsubscribe/:token,
   #/terms, #/privacy.
   Plan: the API enforces it (402 plan_required); this file only shows the note and the paywall. */
(function () {
  "use strict";

  var API = "/cbam/api";
  var CONTACT = "hi@plainlab.dev";
  var CALCULATOR = "https://plainlab.dev/cbam/calculator/";
  var NOT_ADVICE = "General information, not tax advice.";
  var main = document.getElementById("main");
  var nav = document.getElementById("nav");
  var who = document.getElementById("who");
  var live = document.getElementById("live");

  var state = { session: null, meta: null, flash: null, asOf: "", confirm: null, upload: null, paywall: null };

  // ---------- helpers ----------
  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function plural(n, one, many) { return n.toLocaleString("en-GB") + " " + (n === 1 ? one : many || one + "s"); }
  function announce(t) { live.textContent = ""; setTimeout(function () { live.textContent = t; }, 40); }
  function ext(url, text) {
    return '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + text + '<span class="sr-only"> (opens in a new tab)</span></a>';
  }
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var LONG_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  /** "2027-02-01" → "1 Feb 2027" (or "1 February 2027" with long). */
  function fmtDate(iso, long) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
    if (!m) return "";
    return Number(m[3]) + " " + (long ? LONG_MONTHS : MONTHS)[Number(m[2]) - 1] + " " + m[1];
  }
  /** A stored timestamp in the user's own time: "4 Jan 2027, 10:00". */
  function fmtTime(isoTime) {
    var d = new Date(isoTime);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  }

  /** Integer pence as the server writes money: "£31,240", or "£31,240.50" when there are pence. */
  var GBP0 = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", maximumFractionDigits: 0 });
  var GBP2 = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP", minimumFractionDigits: 2 });
  function money(pence) { return pence % 100 === 0 ? GBP0.format(pence / 100) : GBP2.format(pence / 100); }
  /** HMRC's threshold: £50,000 of CBAM goods in the rolling 12 months (src/cbam/calc.js THRESHOLD_PENCE). */
  var THRESHOLD_PENCE = 5000000;
  var THRESHOLD = "£50,000";
  /** At or above this share of the threshold (and below it), the check is "Close to threshold". */
  var CLOSE_SHARE = 0.8;
  /** "2027-02-17" minus n days, as ISO. */
  function addDays(iso, n) {
    var d = new Date(iso + "T12:00:00Z");
    if (isNaN(d.getTime())) return "";
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }

  // ---------- API ----------
  function request(method, path, body, contentType) {
    var headers = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = contentType;
    if (method !== "GET" && state.session && state.session.csrf) headers["x-csrf-token"] = state.session.csrf;
    return fetch(API + path, { method: method, headers: headers, credentials: "same-origin", body: body })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          data = data || {};
          data.status = r.status;
          if (r.status === 401 && data.error === "signed_out") {
            state.session = null;
            toLauncher();
            throw new Error("signed_out");
          }
          if (r.status === 409 && data.error === "not_started" && state.session) {
            state.session.started = false;
            go("#/start");
            throw new Error("signed_out");
          }
          return data;
        });
      });
  }
  function api(method, path, body) { return request(method, path, body === undefined ? undefined : JSON.stringify(body), "application/json"); }
  function apiCsv(path, text) { return request("POST", path, text, "text/csv"); }
  function loadMeta() {
    if (state.meta) return Promise.resolve(state.meta);
    return api("GET", "/meta").then(function (m) { if (m.ok) state.meta = m; return m; });
  }

  // ---------- errors ----------
  function errSummary(errors, ids, extra) {
    var keys = Object.keys(errors || {});
    var items = keys.map(function (k) { return '<li><a href="#' + esc(ids[k] || k) + '" data-focus="' + esc(ids[k] || k) + '">' + esc(errors[k]) + "</a></li>"; });
    if (extra) items.push("<li>" + esc(extra) + "</li>");
    if (!items.length) return "";
    return '<div class="notice notice-bad errsum" role="alert" tabindex="-1" id="errsum"><h2>' + (items.length === 1 ? "There is a problem" : "There are " + items.length + " problems") + "</h2><ul>" + items.join("") + "</ul></div>";
  }
  function fieldErr(errors, name) {
    if (!errors || !errors[name]) return "";
    return '<p class="err" id="' + esc(name) + '-err"><span><span class="sr-only">Error: </span>' + esc(errors[name]) + "</span></p>";
  }
  function ariaFor(errors, name, hintId) {
    var bad = errors && errors[name];
    var by = [hintId, bad ? name + "-err" : ""].filter(Boolean).join(" ");
    return (bad ? ' aria-invalid="true"' : "") + (by ? ' aria-describedby="' + esc(by) + '"' : "");
  }
  function flashHtml() {
    if (!state.flash) return "";
    var f = state.flash; state.flash = null;
    return '<div class="notice flash' + (f.bad ? " notice-bad bad" : "") + '" role="status"><p>' + esc(f.text) + "</p></div>";
  }
  function notice(text, bad) {
    return '<div class="notice' + (bad ? " notice-bad" : "") + '"' + (bad ? ' role="alert"' : "") + "><p>" + esc(text) + "</p></div>";
  }
  var OFFLINE = "We couldn't reach PlainLab. Check your connection and try again.";

  // ---------- routing ----------
  function route() {
    var h = location.hash.replace(/^#\/?/, "");
    var q = h.indexOf("?");
    var query = q < 0 ? "" : h.slice(q + 1);
    var parts = (q < 0 ? h : h.slice(0, q)).split("/");
    return { name: parts[0] || "", id: /^\d+$/.test(parts[1] || "") ? Number(parts[1]) : null, token: parts[1] || "", query: query };
  }
  function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
  /** Signed out: sign in on the PlainLab launcher, which comes back to this screen. */
  function toLauncher(hash) { location.replace("/?next=" + encodeURIComponent("/cbam/" + (hash === undefined ? location.hash : hash))); }

  var VIEWS = {
    start: { auth: "account", fn: viewStart },
    unsubscribe: { auth: null, fn: viewUnsubscribe },
    log: { auth: true, fn: viewLog },
    add: { auth: true, fn: viewRowForm },
    edit: { auth: true, fn: viewRowForm },
    "import": { auth: true, fn: viewImport },
    checks: { auth: true, fn: viewChecks },
    account: { auth: true, fn: viewAccount },
    terms: { auth: null, fn: viewTerms },
    privacy: { auth: null, fn: viewPrivacy }
  };

  /** Skeletons the shape of a page: the title, the key panel and three table rows. */
  var LOADING = '<div class="loading" aria-busy="true"><span class="sr-only" role="status">Loading</span><span class="skel sk-h1"></span><span class="skel sk-key"></span><span class="skel sk-row"></span><span class="skel sk-row"></span><span class="skel sk-row"></span></div>';

  var renderSeq = 0;
  var firstPaint = true;
  function render(opts) {
    opts = opts || {};
    var r = route();
    var v = VIEWS[r.name];
    // Unknown and retired screens (the old #/signin, #/signup, #/forgot and #/reset links included).
    if (!v) { if (!state.session) toLauncher(""); else go(state.session.started ? "#/log" : "#/start"); return; }
    if (v.auth && !state.session) { toLauncher(); return; }
    if (v.auth === true && !state.session.started) { go("#/start"); return; }
    if (v.auth === "account" && state.session.started) { go("#/log"); return; }
    var seq = ++renderSeq;
    shell(r.name);
    if (!opts.keep) main.innerHTML = LOADING;
    Promise.resolve(v.fn(r, opts)).then(function (out) {
      if (seq !== renderSeq || !out) return;
      document.title = out.title + " · PlainLab CBAM Records";
      main.innerHTML = out.html;
      var initial = firstPaint;
      firstPaint = false;
      // A 402 that arrived while re-rendering (e.g. a confirm on the log): draw it into the new page.
      if (state.paywall) { var pw = state.paywall; state.paywall = null; showPaywall(pw); return; }
      if (opts.focus) {
        var el = document.getElementById(opts.focus);
        if (el) { el.focus(); return; }
      }
      var sum = document.getElementById("errsum");
      if (sum) { sum.focus(); return; }
      if (!opts.keep) {
        var h1 = main.querySelector("h1");
        if (h1) { h1.setAttribute("tabindex", "-1"); if (!initial) h1.focus(); }
        window.scrollTo(0, 0);
      }
    }).catch(function (e) {
      if (seq !== renderSeq || (e && e.message === "signed_out")) return;
      main.innerHTML = '<div class="page-error"><h1 tabindex="-1">We couldn\'t load this page</h1><div class="notice notice-bad" role="alert"><p>Your log is safe. Your connection dropped, or PlainLab had a problem on its side. Try again in a moment.</p></div><div class="actions"><button class="btn" type="button" data-action="retry">Try again</button></div></div>';
      if (!firstPaint) main.querySelector("h1").focus();
    });
  }
  function shell(name) {
    var signedIn = !!state.session, started = signedIn && state.session.started;
    who.hidden = !signedIn;
    nav.hidden = !started;
    document.getElementById("nav-account").hidden = !started;
    document.getElementById("who-email").textContent = signedIn ? state.session.email : "";
    var section = name === "add" || name === "edit" ? "log" : name;
    Array.prototype.forEach.call(document.querySelectorAll("a[data-nav]"), function (a) {
      if (a.getAttribute("data-nav") === section) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
  }
  function busy(form, on) {
    var b = form.querySelector('button[type="submit"]');
    if (b) { b.disabled = on; b.setAttribute("aria-busy", on ? "true" : "false"); }
  }

  // ---------- start (first visit with a PlainLab account) ----------
  function viewStart(r, o) {
    var errors = o.errors || {};
    var html = '<div class="single">' + flashHtml() + "<h1>Start CBAM Records</h1>" +
      '<p class="lede">Keep your CBAM import log, a monthly check and a saved record of each check in one place.</p>' +
      "<p>Every feature is free for 45 days. Then £19 a month to keep adding; your log and saved checks stay readable and exportable either way.</p>" +
      errSummary(errors, { terms: "terms" }, o.message) +
      '<form id="start-form" novalidate>' +
      '<div class="field"><div class="check"><input type="checkbox" id="terms" name="terms" required' + ariaFor(errors, "terms") + '><label for="terms">I agree to the <a href="#/terms">terms</a> and <a href="#/privacy">privacy notice</a></label></div>' + fieldErr(errors, "terms") + "</div>" +
      '<button class="btn btn-block" type="submit">Start CBAM Records</button>' +
      '<p class="small actions">Free for the first 45 days.</p>' +
      "</form></div>";
    return { title: "Start CBAM Records", html: html };
  }
  function submitStart(form) {
    if (!form.terms.checked) { render({ errors: { terms: "Tick the box to agree to the terms and privacy notice." } }); return; }
    busy(form, true);
    api("POST", "/start", { terms: true }).then(function (d) {
      if (d.ok) {
        state.session.started = true;
        state.flash = { text: "CBAM Records is ready. Upload the calculator's CSV or add your imports to start your log." };
        go("#/log");
        return;
      }
      busy(form, false);
      render({ errors: d.errors || {}, message: d.errors ? null : d.message || "We couldn't start CBAM Records. Nothing was saved. Try again." });
    }).catch(function (e) { if (e && e.message === "signed_out") return; busy(form, false); render({ message: OFFLINE }); });
  }

  // ---------- plan note and paywall ----------
  /** The one quiet line under the page title: the free days left, or read and export only after them. */
  function planNoteHtml(billing) {
    if (!billing || !billing.note) return "";
    var e = billing.entitlement || {}, last = fmtDate(addDays(e.trial_ends_on, -1));
    var text = !last ? esc(billing.note)
      : e.phase === "trial" ? "Free trial, <strong>" + plural(e.trial_days_left, "day") + " left</strong>. Every feature until the end of " + esc(last) + "."
      : "<strong>Read and export only.</strong> Your 45 free days ended on " + esc(last) + ". Your log and saved checks stay readable and exportable.";
    return '<p class="strip trial" id="plan-note"><span>' + text + '</span><a href="#/account">See the plan</a></p>';
  }
  /** "£19/month" as "£19" with a smaller "/month". */
  function priceHtml(price) {
    var m = /^([^/]+)(\/.+)$/.exec(price || "");
    return m ? esc(m[1]) + '<span class="per">' + esc(m[2]) + "</span>" : esc(price);
  }
  function plansHtml(b) {
    var plans = (b && b.plans) || [], any = plans.some(function (p) { return p.available; });
    return '<ul class="plans">' + plans.map(function (p) {
      return '<li><div class="plan-text"><h3>' + esc(p.name) + '</h3><p class="small">Change the log, record new checks and get the reminder on the 1st of each month.</p></div><p class="plan-price">' + priceHtml(p.price) + "</p>" +
        '<button type="button" class="btn" data-action="checkout" data-plan="' + esc(p.id) + '"' + (p.available ? "" : ' disabled aria-describedby="plans-off"') + ">Choose" + '<span class="sr-only"> ' + esc(p.name) + " (" + esc(p.price) + ")</span></button></li>";
    }).join("") + "</ul>" + (any ? '<p class="small">Payment is handled by Polar. You can cancel at any time from Account.</p>'
      : '<p class="small" id="plans-off">The plan isn\'t available to buy yet.</p>');
  }
  function planMsg(root, text) {
    var box = root.querySelector(".plan-msg");
    if (box) box.innerHTML = notice(text, true);
    else announce(text);
  }
  /** A 402 from the API: after the free days, writing needs the plan. Shows it with checkout. */
  function showPaywall(data) {
    var slot = document.getElementById("pay-slot");
    if (!slot) { state.flash = { text: data.message, bad: true }; go("#/account"); return; }
    slot.innerHTML = '<section class="notice paywall" aria-labelledby="pw-h"><h2 id="pw-h" tabindex="-1">Choose the plan to keep going</h2><p>' + esc(data.message) + "</p>" +
      '<div class="plan-msg"></div>' + plansHtml(data.billing) + "</section>";
    var h = document.getElementById("pw-h"); h.focus(); h.scrollIntoView({ block: "start" });
  }
  function startCheckout(b) {
    var root = b.closest(".paywall, #plan-body") || main;
    b.disabled = true; b.setAttribute("aria-busy", "true");
    api("POST", "/billing/checkout", { plan: b.getAttribute("data-plan") }).then(function (d) {
      if (d.ok && d.url) { location.href = d.url; return; }
      b.disabled = false; b.setAttribute("aria-busy", "false");
      planMsg(root, d.message || "We couldn't start checkout. Try again.");
    }).catch(function (e) {
      if (e && e.message === "signed_out") return;
      b.disabled = false; b.setAttribute("aria-busy", "false");
      planMsg(root, OFFLINE);
    });
  }

  // ---------- the import log ----------
  /** The check's state as a mark plus words. */
  function checkBadge(r) {
    var c = r.check;
    if (c.reached) return '<span class="badge badge-bad">Threshold reached</span>';
    if (r.first) return '<span class="badge badge-bad">Reached on ' + esc(fmtDate(r.first.reachedOn)) + "</span>";
    if (c.totalPence >= THRESHOLD_PENCE * CLOSE_SHARE) return '<span class="badge badge-warn">Close to threshold</span>';
    return '<span class="badge badge-ok badge-done">Below threshold</span>';
  }
  /** The key figure first: the rolling 12-month total against £50,000, then the check's result and "Record this check". */
  function resultHtml(d) {
    var r = d.result, c = r.check;
    var recorded = '<p class="small">' + (d.last_check ? "Last recorded " + esc(fmtTime(d.last_check.saved_at)) + " (as of " + esc(fmtDate(d.last_check.as_of)) + "). " : "") +
      'A recorded check keeps this result and the rows behind it, with the time. It can\'t be changed. See <a href="#/checks">Saved checks</a>.</p>' +
      '<div class="actions"><button class="btn btn-line" type="button" data-action="record">Record this check</button></div>';
    var fig, side;
    if (r.beforeStart || !c) {
      fig = '<div><h2 id="res-h" tabindex="-1">First monthly check</h2><p class="key-fig key-date">1 January 2027</p>' +
        "<p class=\"small\">HMRC's monthly checks start on 1 January 2027. Imports dated before then don't count. To see a later check, choose its date in \"Check as of\" below.</p></div>";
      side = '<div class="key-side"><p class="key-label">Monthly check</p><p><span class="badge badge-neutral">No check yet</span></p>' +
        "<p>Based on what you entered, there's no monthly check yet: the first one is on 1 January 2027. Your log has " + plural(r.rowCount, "import") + ", " + plural(r.countingCount, "of which counts", "of which count") + " toward the threshold.</p>" + recorded + "</div>";
    } else {
      var total = c.totalPence, pct = Math.floor(total * 100 / THRESHOLD_PENCE);
      var barText = pct + "% of the " + THRESHOLD + " threshold. " + (c.reached ? (total > THRESHOLD_PENCE ? esc(money(total - THRESHOLD_PENCE)) + " over." : "") : esc(r.labels.shortfall) + " left.");
      fig = '<div><h2 id="res-h" tabindex="-1">Rolling 12-month total</h2><p class="key-fig">' + esc(r.labels.total) + "</p>" +
        '<progress class="key-bar' + (c.reached ? " is-over" : "") + '" max="' + THRESHOLD_PENCE / 100 + '" value="' + Math.min(total, THRESHOLD_PENCE) / 100 + '" aria-labelledby="key-bar-text"></progress>' +
        '<p class="small" id="key-bar-text">' + barText + "</p>" +
        '<p class="small">At the ' + esc(fmtDate(c.checkDate, true)) + " check, from " + plural(r.countingCount, "import") + " that count, of " + plural(r.rowCount, "import") + " in your log.</p></div>";
      side = '<div class="key-side"><p class="key-label">' + (d.as_of === d.today ? "Latest monthly check" : "Monthly check on " + esc(fmtDate(c.checkDate, true))) + "</p>" +
        "<p>" + checkBadge(r) + "</p><p>" + esc(r.sentence) + "</p>" + recorded + "</div>";
    }
    return '<section class="key" aria-labelledby="res-h">' + fig + side + "</section>" +
      '<form class="asof" id="asof-form" novalidate><div class="field"><label for="asof">Check as of</label><input id="asof" name="as_of" type="date" autocomplete="off" min="' + esc(state.meta ? state.meta.as_of.min : "") + '" max="' + esc(state.meta ? state.meta.as_of.max : "") + '" value="' + esc(d.as_of) + '"></div>' +
      '<button class="btn btn-line" type="submit">Show</button>' + (d.as_of !== d.today ? '<button class="btn btn-quiet" type="button" data-action="today">Back to today</button>' : "") + "</form>" +
      '<p class="fine">' + NOT_ADVICE + " The rules are the same as the " + ext(CALCULATOR, "free calculator") + "'s, which links each one to HMRC's guidance.</p>" +
      (r.labels && r.labels.needs_full_code ? notice(r.labels.needs_full_code, false) : "");
  }
  function rowsTable(rows) {
    return '<div class="scroll" tabindex="0" role="region" aria-label="Import log (scrolls sideways)"><table class="log"><caption>' + plural(rows.length, "import") + ' in your log</caption><thead><tr><th scope="col">Date</th><th scope="col">Goods</th><th scope="col">Origin</th><th scope="col" class="num">Value</th><th scope="col">Threshold</th><th scope="col"><span class="sr-only">Actions</span></th></tr></thead><tbody>' +
      rows.map(function (x) {
        var why = x.reasons.map(function (re) { return esc(re.text); }).join("; ");
        var confirming = state.confirm === "row-" + x.id;
        var which = '<span class="sr-only"> the ' + esc(fmtDate(x.date)) + " import</span>";
        return '<tr><td class="nowrap">' + esc(fmtDate(x.date)) + "</td><td>" + (x.desc ? esc(x.desc) : '<span class="muted">No description</span>') + '<span class="cell-sub">Code ' + esc(x.code) + "</span>" + (x.notes ? '<span class="cell-sub">' + esc(x.notes) + "</span>" : "") + "</td><td>" + esc(x.country || x.origin) + '</td><td class="num">' + esc(x.value_label) + "</td><td>" +
          (x.counts ? '<span class="badge badge-ok badge-done">Counts</span>' : '<span class="badge badge-neutral">Doesn\'t count</span><span class="cell-sub">' + why + "</span>") + '</td><td class="tools">' +
          (confirming
            ? '<div class="row-tools"><button type="button" class="btn btn-danger" data-action="dodelrow" data-id="' + x.id + '" id="del-' + x.id + '">Delete' + which + '</button><button type="button" class="btn btn-quiet" data-action="cancel" data-focus-after="ask-' + x.id + '">Cancel</button></div>'
            : '<div class="row-tools"><a class="btn btn-quiet" href="#/edit/' + x.id + '">Edit' + which + '</a><button type="button" class="btn btn-quiet" data-action="askdelrow" data-id="' + x.id + '" id="ask-' + x.id + '">Delete' + which + "</button></div>") +
          "</td></tr>";
      }).join("") + "</tbody></table></div>";
  }
  function viewLog() {
    var q = state.asOf ? "?as_of=" + encodeURIComponent(state.asOf) : "";
    return Promise.all([loadMeta(), api("GET", "/log" + q)]).then(function (res) {
      var d = res[1];
      if (d.status === 400 && state.asOf) { state.asOf = ""; state.flash = { text: d.errors && d.errors.as_of || "Enter a real date.", bad: true }; return viewLog(); }
      if (!d.ok) throw new Error("load");
      var rows = d.rows;
      var html = flashHtml() + '<div class="page-head"><h1>Import log</h1>' + (rows.length ? '<div class="actions"><a class="btn" href="#/add">Add an import</a><a class="btn btn-line" href="#/import">Upload CSV</a></div>' : "") + "</div>" +
        planNoteHtml(d.billing) + '<div id="pay-slot"></div>';
      if (!rows.length) {
        html += '<section class="empty" aria-labelledby="res-h"><h2 id="res-h" tabindex="-1">No imports yet</h2><p>In the ' + ext(CALCULATOR, "calculator") + ', use "Download CSV" to save your rows, then upload that file here. Or add your imports one at a time. Your monthly check shows here as soon as there is one.</p>' +
          '<div class="actions"><a class="btn" href="#/import">Upload CSV</a><a class="btn btn-line" href="#/add">Add an import</a></div>' +
          '<p class="sample-line">Want to look around first? <button class="btn btn-quiet" type="button" data-action="sample">Try it with fake sample data</button></p></section>';
      } else {
        html += resultHtml(d) + rowsTable(rows) +
          '<div class="actions actions-end"><a class="btn btn-line" href="' + API + '/export.csv" download>Download the log (.csv)</a>' +
          (state.confirm === "clear"
            ? '<button type="button" class="btn btn-danger" data-action="doclear" id="clear-yes">Yes, delete all ' + plural(rows.length, "row") + '</button><button type="button" class="btn btn-quiet" data-action="cancel" data-focus-after="clear-ask">Cancel</button>'
            : '<button type="button" class="btn btn-quiet" data-action="askclear" id="clear-ask">Delete the whole log</button>') + "</div>" +
          (state.confirm === "clear" ? '<p class="small">Saved checks keep their own copy of the rows, so they aren\'t changed.</p>' : "");
      }
      return { title: "Import log", html: html };
    });
  }

  // ---------- add / edit an import ----------
  var ROW_IDS = { date: "f-date", code: "f-code", desc: "f-desc", value: "f-value", kg: "f-kg", country: "f-country", procedure: "p-normal", notes: "f-notes" };
  function viewRowForm(r, o) {
    var editing = r.name === "edit";
    var load = editing ? api("GET", "/log") : Promise.resolve(null);
    return Promise.all([loadMeta(), load]).then(function (res) {
      var meta = res[0];
      var row = null;
      if (editing) {
        row = (res[1].rows || []).filter(function (x) { return x.id === r.id; })[0];
        if (!row) return { title: "Not found", html: '<h1>That import isn\'t in your log</h1><div class="empty"><h2>It may have been deleted</h2><p>The import you tried to edit isn\'t in your log any more. Your other imports are unchanged.</p><div class="actions"><a class="btn" href="#/log">Go to the import log</a></div></div>' };
      }
      var errors = o.errors || {};
      var v = o.vals || (row ? { date: row.date, code: row.code, desc: row.desc, value: String(row.valuePence / 100), kg: row.kg == null ? "" : String(row.kg), country: row.origin, procedure: row.procedure === "normal" ? "normal" : "special", notes: row.notes } : { procedure: "normal" });
      var proc = v.procedure === "normal" || !v.procedure ? "normal" : "special";
      var input = function (name, label, attrs, hint, opt) {
        var hid = hint ? ROW_IDS[name] + "-hint" : "";
        return '<div class="field"><label for="' + ROW_IDS[name] + '">' + label + (opt ? ' <span class="opt">(optional)</span>' : "") + "</label>" +
          '<input id="' + ROW_IDS[name] + '" name="' + name + '" ' + attrs + ' value="' + esc(v[name]) + '"' + ariaFor(errors, name, hid) + ">" + (hint ? '<p class="hint" id="' + hid + '">' + hint + "</p>" : "") + fieldErr(errors, name) + "</div>";
      };
      var html = '<p class="crumbs"><a href="#/log">Back to the import log</a></p><div class="page-head"><h1>' + (editing ? "Edit an import" : "Add an import") + "</h1></div>" + '<div id="pay-slot"></div>' +
        errSummary(errors, ROW_IDS, o.message) +
        '<form class="narrow-form" id="row-form" data-id="' + (editing ? r.id : "") + '" novalidate>' +
        input("date", "Tax-point date", 'type="date" autocomplete="off"', "The tax-point date HMRC asks you to record.") +
        input("code", "Commodity code", 'type="text" inputmode="numeric" autocomplete="off" maxlength="16"', "8 to 10 digits, like 7318 15 90.") +
        input("desc", "Description", 'type="text" maxlength="200" autocomplete="off"', "", true) +
        input("value", "Value in £", 'type="text" inputmode="decimal" autocomplete="off" maxlength="20" class="short"', "The value of the goods, like 9800 or 9,800.50.") +
        input("kg", "Net weight in kg", 'type="text" inputmode="decimal" autocomplete="off" maxlength="20" class="short"', "Not needed for the total.", true) +
        '<div class="field"><label for="f-country">Country of origin</label><select id="f-country" name="country" autocomplete="off"' + ariaFor(errors, "country") + '><option value="">Choose a country</option>' +
        meta.countries.map(function (c) { return '<option value="' + esc(c.code) + '"' + (v.country === c.code ? " selected" : "") + ">" + esc(c.name) + "</option>"; }).join("") + "</select>" + fieldErr(errors, "country") + "</div>" +
        "<fieldset" + (errors.procedure ? ' aria-invalid="true"' : "") + ' aria-describedby="p-hint' + (errors.procedure ? " procedure-err" : "") + '"><legend>Procedure</legend><p class="hint" id="p-hint">HMRC says goods under temporary admission or another special procedure don\'t count until they\'re released into free circulation with duty due.</p>' +
        '<div class="check"><input type="radio" id="p-normal" name="procedure" value="normal"' + (proc === "normal" ? " checked" : "") + '><label for="p-normal">Normal import</label></div>' +
        '<div class="check"><input type="radio" id="p-special" name="procedure" value="special"' + (proc === "special" ? " checked" : "") + '><label for="p-special">Temporary admission or another special procedure</label></div>' + fieldErr(errors, "procedure") + "</fieldset>" +
        '<div class="field"><label for="f-notes">Notes <span class="opt">(optional)</span></label><textarea id="f-notes" name="notes" maxlength="300"' + ariaFor(errors, "notes") + ">" + esc(v.notes) + "</textarea>" + fieldErr(errors, "notes") + "</div>" +
        '<div class="form-actions"><button class="btn" type="submit">' + (editing ? "Save changes" : "Add to the log") + '</button><a class="btn btn-quiet" href="#/log">Cancel</a></div></form>';
      return { title: editing ? "Edit an import" : "Add an import", html: html };
    });
  }
  function submitRow(form) {
    var vals = {};
    new FormData(form).forEach(function (val, key) { vals[key] = typeof val === "string" ? val : ""; });
    var id = form.getAttribute("data-id");
    busy(form, true);
    api(id ? "PUT" : "POST", id ? "/log/rows/" + id : "/log/rows", vals).then(function (d) {
      if (d.ok) {
        state.flash = { text: id ? "Import saved." : "Import added to the log." + (d.row.counts ? "" : " It doesn't count toward the threshold: " + d.row.reasons.map(function (x) { return x.text; }).join("; ") + ".") };
        go("#/log");
        return;
      }
      busy(form, false);
      if (d.status === 402) { showPaywall(d); return; }
      render({ errors: d.errors || {}, message: d.errors ? null : d.message || "We couldn't save the import. Your log is unchanged. Try again.", vals: vals });
    }).catch(function (e) { if (e && e.message === "signed_out") return; busy(form, false); render({ message: OFFLINE, vals: vals }); });
  }

  // ---------- CSV upload ----------
  function viewImport(r, o) {
    return Promise.all([loadMeta(), api("GET", "/billing")]).then(function (res) {
      var meta = res[0], b = res[1];
      var u = state.upload;
      var html = flashHtml() + '<div class="page-head"><h1>Upload a CSV</h1></div>' + planNoteHtml(b) + '<div id="pay-slot"></div>' +
        (o.message ? '<div class="notice notice-bad" role="alert" id="up-msg"><p>' + esc(o.message) + "</p></div>" : "") +
        '<div class="ruled"><section aria-labelledby="up-h"><h2 id="up-h">Choose your file</h2>' +
        "<p>Use the file from the " + ext(CALCULATOR, "calculator") + "'s \"Download CSV\" button, or fill in the template. Up to " + plural(meta.max_rows, "row") + " and 1 MB.</p>" +
        '<form id="upload-form" novalidate><div class="field"><label for="csv-file">CSV file</label><input id="csv-file" name="file" type="file" accept=".csv,text/csv"' + (o.message ? ' aria-invalid="true" aria-describedby="up-msg"' : "") + "></div>" +
        '<div class="form-actions"><button class="' + (u && u.preview.ready ? "btn btn-line" : "btn") + '" type="submit">Check the file</button><button class="btn btn-quiet" type="button" data-action="template">Download the template</button></div></form>' +
        '<p class="small">Nothing changes until you choose to add the rows. Rows with problems are skipped and listed, so you can fix them in your file.</p></section>';
      if (u) {
        var p = u.preview;
        html += '<section class="preview" aria-labelledby="pv-h"><h2 id="pv-h" tabindex="-1">' + esc(u.name) + "</h2>" +
          "<p>" + plural(p.total, "row") + " read. <strong>" + plural(p.ready, "row") + " can be added</strong>" + (p.skipped ? ", " + plural(p.skipped, "row") + " will be skipped" : "") + ".</p>" +
          (p.errors.length ? "<ul>" + p.errors.map(function (e) { return "<li>" + esc(e) + "</li>"; }).join("") + "</ul>" + (p.error_count > p.errors.length ? '<p class="small">And ' + plural(p.error_count - p.errors.length, "more problem") + ".</p>" : "") : "") +
          (p.ready ? '<div class="form-actions"><button class="btn" type="button" data-action="import" data-mode="add">Add ' + plural(p.ready, "row") + " to the log</button>" +
            (p.current ? '<button class="btn btn-line" type="button" data-action="import" data-mode="replace">Replace the ' + plural(p.current, "row") + " in the log</button>" : "") + "</div>" : "<p>Fix the rows in your file, then choose it again.</p>") +
          "</section>";
      }
      html += "</div>";
      return { title: "Upload a CSV", html: html };
    });
  }
  function submitUpload(form) {
    var f = form.file.files && form.file.files[0];
    if (!f) { state.upload = null; render({ message: "Choose a CSV file." }); return; }
    if (f.size > (state.meta ? state.meta.max_csv_bytes : 1048576)) { state.upload = null; render({ message: "That file is over 1 MB. Split it into smaller files." }); return; }
    busy(form, true);
    f.text().then(function (text) {
      return apiCsv("/log/import?preview=1", text).then(function (d) {
        busy(form, false);
        if (!d.ok) { state.upload = null; render({ message: d.message || "We couldn't read that file. Check it's a CSV." }); return; }
        state.upload = { name: f.name, text: text, preview: d };
        render({ focus: "pv-h" });
        announce(plural(d.ready, "row") + " can be added.");
      });
    }).catch(function (e) { if (e && e.message === "signed_out") return; busy(form, false); render({ message: OFFLINE }); });
  }
  function doImport(b) {
    var u = state.upload, mode = b.getAttribute("data-mode");
    if (!u) return;
    b.disabled = true; b.setAttribute("aria-busy", "true");
    apiCsv("/log/import?mode=" + mode, u.text).then(function (d) {
      if (d.ok) {
        state.upload = null;
        state.flash = { text: (mode === "replace" ? "Log replaced: " : "Added ") + plural(d.added, "row") + (d.skipped ? ". " + plural(d.skipped, "row") + " skipped." : ".") };
        go("#/log");
        return;
      }
      b.disabled = false; b.setAttribute("aria-busy", "false");
      if (d.status === 402) { showPaywall(d); return; }
      state.upload = null;
      render({ message: d.message || "We couldn't add the rows. Your log is unchanged. Choose the file and try again." });
    }).catch(function (e) { if (e && e.message === "signed_out") return; b.disabled = false; announce(OFFLINE); });
  }
  function downloadTemplate() {
    loadMeta().then(function (m) {
      var url = URL.createObjectURL(new Blob([m.template_csv], { type: "text/csv" }));
      var a = document.createElement("a");
      a.href = url; a.download = "cbam-import-log-template.csv";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    });
  }

  // ---------- saved checks ----------
  function savedBadge(c) {
    if (!c.check_date) return '<span class="badge badge-neutral">Before checks start</span>';
    if (c.reached) return '<span class="badge badge-bad">Threshold reached</span>';
    if (c.total_pence >= THRESHOLD_PENCE * CLOSE_SHARE) return '<span class="badge badge-warn">Close to threshold</span>';
    return '<span class="badge badge-ok badge-done">Below threshold</span>';
  }
  function viewChecks() {
    return api("GET", "/checks").then(function (d) {
      if (!d.ok) throw new Error("load");
      var list = d.checks;
      var html = flashHtml() + '<div class="page-head"><div><h1>Saved checks</h1>' +
        '<p class="sub">Each check you record keeps its result and the rows it was worked out from, with the time you recorded it. Saved checks can\'t be changed or deleted. ' + NOT_ADVICE + "</p></div>" +
        (list.length ? '<div class="actions"><a class="btn btn-line" href="' + API + '/checks.csv" download>Download all saved checks (.csv)</a></div>' : "") + "</div>" + planNoteHtml(d.billing);
      if (!list.length) {
        html += '<section class="empty" aria-labelledby="empty-h"><h2 id="empty-h">No saved checks yet</h2><p>In the import log, choose "Record this check". The result, the rows behind it and the time are kept here, and can be downloaded at any time.</p>' +
          '<div class="actions"><a class="btn" href="#/log">Go to the import log</a></div></section>';
      } else {
        html += '<div class="scroll" tabindex="0" role="region" aria-label="Saved checks (scrolls sideways)"><table><caption>' + plural(list.length, "saved check") + '</caption><thead><tr><th scope="col">Recorded</th><th scope="col">As of</th><th scope="col">Monthly check</th><th scope="col" class="num">Rolling total</th><th scope="col">Result</th><th scope="col">Imports</th><th scope="col"><span class="sr-only">Download</span></th></tr></thead><tbody>' +
          list.map(function (c) {
            return '<tr><td class="nowrap">' + esc(fmtTime(c.saved_at)) + '</td><td class="nowrap">' + esc(fmtDate(c.as_of)) + '</td><td class="nowrap">' + esc(c.check_date ? fmtDate(c.check_date) : "None yet") + '</td><td class="num">' + (c.check_date ? esc(money(c.total_pence)) : '<span class="muted">None</span>') + "</td><td>" + savedBadge(c) +
              (c.sentence ? '<span class="cell-sub">' + esc(c.sentence) + "</span>" : "") + '</td><td class="nowrap">' + c.counting_count + " of " + c.row_count + " count</td>" +
              '<td class="tools"><div class="row-tools"><a class="btn btn-quiet" href="' + API + "/checks/" + c.id + '/rows.csv" download>Rows (.csv)<span class="sr-only"> for the check recorded ' + esc(fmtTime(c.saved_at)) + "</span></a></div></td></tr>";
          }).join("") + "</tbody></table></div>";
      }
      return { title: "Saved checks", html: html };
    });
  }
  function recordCheck(b) {
    b.disabled = true; b.setAttribute("aria-busy", "true");
    api("POST", "/checks", state.asOf ? { as_of: state.asOf } : {}).then(function (d) {
      if (d.ok) { state.flash = { text: "Check recorded: " + d.check.words + ", as of " + fmtDate(d.check.as_of) + "." }; render({ keep: true, focus: "res-h" }); return; }
      b.disabled = false; b.setAttribute("aria-busy", "false");
      if (d.status === 402) { showPaywall(d); return; }
      announce(d.message || "We couldn't record the check. Try again.");
    }).catch(function (e) { if (e && e.message === "signed_out") return; b.disabled = false; announce(OFFLINE); });
  }

  // ---------- account ----------
  function viewAccount(r) {
    return Promise.all([api("GET", "/account"), api("GET", "/billing")]).then(function (res) {
      var a = res[0], b = res[1];
      if (!a.ok || !b.ok) throw new Error("load");
      if (/(^|&)checkout=done(&|$)/.test(r.query)) state.flash = { text: "Thanks. Your plan starts as soon as Polar confirms the payment, usually within a minute. Reload this page to see it." };
      var e = b.entitlement, p = e.plan;
      var badge = e.phase === "paid"
        ? (p.status === "past_due" ? '<span class="badge badge-bad">Payment needed</span>'
          : '<span class="badge badge-ok badge-done">Paid' + (p.renews_on ? ", " + (p.cancels_at_period_end ? "ends " : "renews ") + esc(fmtDate(p.renews_on)) : "") + "</span>")
        : e.phase === "trial" ? '<span class="badge badge-warn">Free trial, ' + plural(e.trial_days_left, "day") + " left</span>"
        : b.can_write ? '<span class="badge badge-ok badge-done">Every feature</span>'
        : '<span class="badge badge-bad">Read and export only</span>';
      var now = e.phase === "paid"
        ? "<p><strong>" + esc(p.name) + "</strong>: every feature." + (p.renews_on ? " " + (p.cancels_at_period_end ? "Ends" : "Renews") + " on " + esc(fmtDate(p.renews_on)) + "." : "") +
          (p.status === "past_due" ? " <strong>The last payment failed.</strong> Update your card in the billing portal." : "") + "</p>"
        : ""; // the badge says it; the note below has the detail
      var html = flashHtml() + '<div class="page-head"><h1>Account</h1></div><div class="ruled">' +
        '<section aria-labelledby="plan-h" id="plan"><h2 id="plan-h">Plan</h2><div id="plan-body"><div class="plan-now">' + badge + now + "</div>" +
        (b.note ? '<p class="small">' + esc(b.note) + "</p>" : "") +
        (b.portal ? '<div class="actions"><button type="button" class="btn btn-line" data-action="portal">Manage plan, card and invoices</button></div>' : "") +
        '<div class="plan-msg"></div>' + (e.phase === "paid" ? "" : "<h3>The plan</h3>" + plansHtml(b)) + "</div></section>" +
        '<section aria-labelledby="rem-h"><h2 id="rem-h">Monthly reminder</h2>' +
        '<div class="check"><input type="checkbox" id="reminders" data-action="reminders"' + (a.reminders ? " checked" : "") + ' aria-describedby="rem-hint"><label for="reminders">Email me on the 1st of each month</label></div>' +
        '<p class="hint" id="rem-hint">One email on the 1st of each month to ' + esc(a.user.email) + ", with that month's check worked out from your log." + (b.can_write ? "" : " After the free days it needs the plan.") + "</p></section>" +
        '<section aria-labelledby="acct-h"><h2 id="acct-h">Signing in</h2><p>You sign in with your PlainLab account (' + esc(a.user.email) + ").</p>" +
        '<div class="actions"><button type="button" class="btn btn-line" data-action="signout">Sign out</button><button type="button" class="btn btn-line" data-action="signout-all">Sign out on every device</button></div><div class="signout-msg"></div></section>' +
        '<section aria-labelledby="close-h"><h2 id="close-h">Your data</h2><p>Read the <a href="#/terms">terms</a> and the <a href="#/privacy">privacy notice</a>. To close your account and delete everything, including saved checks, email <a href="mailto:' + CONTACT + '">' + CONTACT + "</a>.</p></section></div>";
      return { title: "Account", html: html };
    });
  }

  // ---------- unsubscribe (link in reminder emails) ----------
  function viewUnsubscribe(r) {
    var t = /^[0-9a-f]{32}$/.test(r.token) ? r.token : "";
    if (!t) return { title: "Unsubscribe", html: '<div class="single"><h1>This unsubscribe link isn\'t complete</h1><div class="notice notice-warn"><p>Part of the link is missing, so the reminder is still on. Copy the whole link from the email, or turn the reminder off in Account.</p></div><div class="actions"><a class="btn" href="#/account">Go to Account</a></div></div>' };
    return api("POST", "/unsubscribe?t=" + t, {}).then(function (d) {
      if (d.status === 404) return { title: "Unsubscribe", html: '<div class="single"><h1>This unsubscribe link isn\'t valid</h1><div class="notice notice-warn"><p>It doesn\'t match a PlainLab account, so nothing has changed. Turn the reminder off in Account instead.</p></div><div class="actions"><a class="btn" href="#/account">Go to Account</a></div></div>' };
      if (!d.ok) throw new Error("load");
      return { title: "Monthly reminder is off", html: '<div class="single"><h1>The monthly reminder is off</h1><p>We won\'t email you on the 1st of the month. You can turn it back on from Account.</p><div class="actions"><a class="btn btn-line" href="#/account">Go to Account</a></div></div>' };
    });
  }

  // ---------- terms / privacy ----------
  // PUBLISHED is set by scripts/build.mjs when the app is built.
  var PUBLISHED = "{{PUBLISHED}}";
  function legalPage(title, body) {
    var back = state.session && state.session.started ? '<a href="#/log">Back to the import log</a>' : state.session ? '<a href="#/start">Back to Start CBAM Records</a>' : '<a href="/?next=%2Fcbam%2F">Sign in to CBAM Records</a>';
    return { title: title, html: '<p class="crumbs">' + back + '</p><div class="page-head"><div><h1>' + title + '</h1><p class="sub">PlainLab CBAM Records. Published ' + esc(PUBLISHED) + ".</p></div></div>" +
      '<div class="doc">' + body + '<h2>Questions</h2><p>Email <a href="mailto:' + CONTACT + '">' + CONTACT + "</a>.</p></div>" };
  }
  function viewTerms() {
    return legalPage("Terms",
      "<p>These are extra terms for PlainLab CBAM Records. They form part of the " + ext("https://plainlab.dev/terms/", "PlainLab terms of use") + ".</p>" +
      "<h2>What CBAM Records does</h2><p>It keeps the import log you upload or type in, works out the monthly check of the UK CBAM £50,000 threshold from it with the same rules as the free calculator, records the checks you choose to save, and can email you on the 1st of each month. Every result is based on what you entered. It is general information, not legal or tax advice, and it doesn't tell you whether you must register or what you owe.</p>" +
      "<p>You are responsible for what you enter and for checking HMRC's own guidance for your situation.</p>" +
      "<h2>Plan and payment</h2><p>Every feature is free for 45 days from sign-up. After that, your log and saved checks stay readable and exportable for free, and you can still delete rows or the whole log. Adding or editing rows, recording new checks and the monthly reminder email need the plan, which is £19 a month.</p>" +
      "<p>Payments are handled by Polar on its own checkout page. PlainLab never sees your card details. You can cancel at any time from Account.</p>" +
      "<h2>Saved checks</h2><p>A saved check keeps the result, the rows it was worked out from and the time you recorded it. It can't be changed afterwards, so it shows what the log said at that time.</p>" +
      "<h2>Emails</h2><p>We email you only for sign-in codes you ask for and, unless you turn it off, the reminder on the 1st of each month. Every reminder has a link to turn it off.</p>");
  }
  function viewPrivacy() {
    return legalPage("Privacy notice",
      "<p>This notice covers PlainLab CBAM Records. The " + ext("https://plainlab.dev/privacy/", "PlainLab privacy notice") + " covers the rest of plainlab.dev.</p>" +
      "<h2>What we store</h2><ul><li>Your PlainLab account: your email address and name. If you sign in with Google, also your Google account ID and that Google has verified your email address. We never see your Google password, and we don't store your Google picture. If you sign in with a one-time code by email, we keep only a hash of the code until it is used or expires.</li><li>You use one PlainLab account across PlainLab apps. Each app keeps its own data: CBAM Records doesn't share your import log or checks with the other apps.</li><li>The import rows you upload or enter: dates, commodity codes, descriptions, values, weights, countries of origin, procedures and notes.</li><li>The checks you record, with the rows behind each one.</li><li>Whether the monthly reminder is on, and which reminders we have sent.</li><li>If you take the plan: its status and renewal date, and Polar's reference for you as a customer.</li></ul>" +
      "<p>We use this only to run PlainLab CBAM Records. Every result is based on what you entered. It is general information, not legal or tax advice.</p>" +
      "<h2>Cookies</h2><p>One cookie keeps you signed in to your PlainLab account, for every PlainLab app. It is not used for tracking or advertising. There are no analytics or third-party scripts, and the app loads nothing from other websites.</p>" +
      "<h2>Who else handles your data</h2><ul><li>Cloudflare runs the app and its database.</li><li>Google, if you choose to sign in with it, confirms who you are and tells us your email address and name.</li><li>Resend delivers our emails, so it sees your email address and the email's content.</li><li>Polar takes payments, so it sees your email address and the details you give at checkout.</li></ul><p>We don't sell or share your data with anyone else.</p>" +
      "<h2>Deleting your data</h2><p>You can delete rows or the whole log at any time, with or without the plan. To delete your whole account, including saved checks, email us.</p>");
  }

  // ---------- events ----------
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (f.id === "start-form") { e.preventDefault(); submitStart(f); }
    else if (f.id === "row-form") { e.preventDefault(); submitRow(f); }
    else if (f.id === "upload-form") { e.preventDefault(); submitUpload(f); }
    else if (f.id === "asof-form") {
      e.preventDefault();
      state.asOf = f.as_of.value;
      render({ keep: true, focus: "res-h" });
    }
  });

  document.addEventListener("change", function (e) {
    var t = e.target;
    if (t.getAttribute("data-action") === "reminders") {
      var rem = t.checked;
      t.disabled = true;
      api("PATCH", "/account", { reminders: rem }).then(function (d) {
        t.disabled = false;
        if (!d.ok) { t.checked = !rem; announce("We couldn't save your choice. Try again."); return; }
        announce(d.reminders ? "Saved. The monthly reminder is on." : "Saved. The monthly reminder is off.");
      }).catch(function () { t.disabled = false; t.checked = !rem; announce("We couldn't save your choice. Try again."); });
    }
  });

  document.addEventListener("click", function (e) {
    var focusLink = e.target.closest("[data-focus]");
    if (focusLink) {
      e.preventDefault();
      var el = document.getElementById(focusLink.getAttribute("data-focus"));
      if (el) { el.focus(); el.scrollIntoView({ block: "center" }); }
      return;
    }
    var b = e.target.closest("[data-action]");
    if (!b || b.tagName === "INPUT") return;
    var a = b.getAttribute("data-action");
    if (a === "signout" || a === "signout-all") {
      signOut(b, a === "signout-all");
    } else if (a === "checkout") {
      startCheckout(b);
    } else if (a === "portal") {
      b.disabled = true;
      api("POST", "/billing/portal", {}).then(function (d) {
        if (d.ok && d.url) { location.href = d.url; return; }
        b.disabled = false;
        planMsg(document.getElementById("plan-body"), d.message || "We couldn't open the billing portal. Try again.");
      }).catch(function () { b.disabled = false; });
    } else if (a === "retry") {
      render();
    } else if (a === "recheck") {
      b.disabled = true;
      firstPaint = false;
      checkSession(true);
    } else if (a === "today") {
      state.asOf = ""; render({ keep: true, focus: "res-h" });
    } else if (a === "record") {
      recordCheck(b);
    } else if (a === "sample") {
      b.disabled = true;
      api("POST", "/log/sample", {}).then(function (d) {
        if (d.status === 402) { b.disabled = false; showPaywall(d); return; }
        if (d.ok) { state.asOf = d.as_of; state.flash = { text: "Fake sample data added, shown as of " + fmtDate(d.as_of) + ". Delete it before you add your own imports." }; }
        render({ keep: true, focus: "res-h" });
      }).catch(function () { b.disabled = false; });
    } else if (a === "askdelrow") {
      state.confirm = "row-" + b.getAttribute("data-id"); render({ keep: true, focus: "del-" + b.getAttribute("data-id") });
    } else if (a === "askclear") {
      state.confirm = "clear"; render({ keep: true, focus: "clear-yes" });
    } else if (a === "cancel") {
      state.confirm = null; render({ keep: true, focus: b.getAttribute("data-focus-after") });
    } else if (a === "dodelrow") {
      b.disabled = true;
      api("DELETE", "/log/rows/" + b.getAttribute("data-id")).then(function (d) {
        state.confirm = null;
        if (d.status === 402) { state.paywall = d; render({ keep: true }); return; }
        state.flash = d.ok ? { text: "Import deleted." } : { text: "We couldn't delete the import. Try again.", bad: true };
        render({ keep: true, focus: "res-h" });
      }).catch(function () { b.disabled = false; });
    } else if (a === "doclear") {
      b.disabled = true;
      api("DELETE", "/log").then(function (d) {
        state.confirm = null;
        if (d.status === 402) { state.paywall = d; render({ keep: true }); return; }
        state.flash = d.ok ? { text: "The log is empty. Saved checks are unchanged." } : { text: "We couldn't delete the log. Try again.", bad: true };
        render({ keep: true, focus: "res-h" });
      }).catch(function () { b.disabled = false; });
    } else if (a === "import") {
      doImport(b);
    } else if (a === "template") {
      downloadTemplate();
    }
  });

  // Signing out ends the PlainLab account session, so it signs this browser out of every app; "every
  // device" ends all of the account's sessions (the launcher's API). Then back to the launcher.
  function signOut(b, everywhere) {
    b.disabled = true;
    var done = function (d) {
      if (d && d.ok) { state.session = null; location.assign("/"); return; }
      b.disabled = false;
      var box = document.querySelector(".signout-msg");
      var text = "We couldn't sign you out. Try again.";
      if (box) box.innerHTML = notice(text, true); else announce(text);
    };
    var p = everywhere
      ? fetch("/api/auth/signout", { method: "POST", credentials: "same-origin", headers: { accept: "application/json", "content-type": "application/json", "x-csrf-token": state.session ? state.session.csrf : "" }, body: JSON.stringify({ everywhere: true }) })
          .then(function (r) { return r.status === 401 ? { ok: true } : r.json().catch(function () { return {}; }); })
      : api("POST", "/signout", {});
    p.then(done).catch(function (e) { if (e && e.message === "signed_out") return; done(null); });
  }

  // The skip link's "#main" would be read as a route and open the default screen: move focus to main instead.
  document.querySelector(".skip").addEventListener("click", function (e) { e.preventDefault(); main.focus(); });

  window.addEventListener("hashchange", function () {
    state.confirm = null;
    if (route().name !== "import") state.upload = null;
    render();
  });

  // ---------- start ----------
  // Only a 200 (signed in or not) or a 401 (signed out) is an answer. Anything else must not look like
  // "signed out", or a signed-in user would think their account is gone.
  function unreachable(retry) {
    main.innerHTML = '<div class="page-error"><h1>We couldn\'t reach PlainLab</h1><div class="notice notice-bad" role="alert"><p>Your log is safe. Check your connection, then try again.</p></div><div class="actions"><button class="btn" type="button" data-action="recheck">Try again</button></div></div>';
    var h1 = main.querySelector("h1");
    h1.setAttribute("tabindex", "-1");
    if (retry) h1.focus();
  }
  function checkSession(retry) {
    api("GET", "/session").then(function (d) {
      if (d.status === 401) { state.session = null; render(); return; }
      if (d.status !== 200 || d.ok !== true) { unreachable(retry); return; }
      state.session = d.signed_in ? { csrf: d.csrf, email: d.user.email, name: d.user.name, started: d.started === true } : null;
      render();
    }).catch(function (e) {
      if (e && e.message === "signed_out") return;
      unreachable(retry);
    });
  }
  checkSession();
})();
