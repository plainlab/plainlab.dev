/* PlainLab Short-lets front end. Plain JS, no build step, no external requests.
   The server works out every status, label and council card; this file only renders what the API
   returns and sends what the host types. No inline styles or scripts (CSP: same-origin only).
   Sign-in belongs to the shared PlainLab account: signed out (or any 401), this page sends the browser to the
   launcher at / with ?next= so it comes back to the same screen.
   Screens: #/start, #/dashboard, #/add, #/edit/:id, #/property/:id, #/register, #/export, #/account,
   #/unsubscribe/:token, #/terms, #/privacy.
   Plans: the API enforces every limit (402 plan_required); this file only shows the note and the paywall. */
(function () {
  "use strict";

  var API = "/short-lets/api";
  var CONTACT = "hi@plainlab.dev";
  var LET_TYPES_GUIDE = "https://www.gov.scot/publications/short-term-lets-licensing-scheme-part-1-guidance-hosts-operators/";
  var main = document.getElementById("main");
  var nav = document.getElementById("nav");
  var who = document.getElementById("who");
  var live = document.getElementById("live");

  var state = { session: null, meta: null, flash: null, filter: "all", editLicence: false, editCert: null, confirmDelete: false };

  // ---------- helpers ----------
  function esc(s) {
    return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function plural(n, one, many) { return n + " " + (n === 1 ? one : many || one + "s"); }
  function announce(t) { live.textContent = ""; setTimeout(function () { live.textContent = t; }, 40); }
  function ext(url, text) {
    return '<a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + text + '<span class="sr-only"> (opens in a new tab)</span></a>';
  }
  function lower(s) { s = String(s || ""); return s.charAt(0).toLowerCase() + s.slice(1); }
  // The API joins nation and council with a dot ("Scotland · Highland Council"); screens say it as a list.
  function whereText(s) { return String(s || "").split(" · ").join(", "); }

  // ---------- page parts (plainlab-ui.css) ----------
  // title and sub are HTML (already escaped by the caller); actions is button or link markup.
  function pageHead(title, actions, sub) {
    return '<div class="page-head"><div><h1>' + title + "</h1>" + (sub ? '<p class="sub">' + sub + "</p>" : "") + "</div>" +
      (actions ? '<div class="actions">' + actions + "</div>" : "") + "</div>";
  }
  function crumbs(href, text) { return '<p class="crumbs"><a href="' + href + '">' + text + "</a></p>"; }
  var LOADING = '<div class="loading" aria-busy="true"><p class="sr-only" role="status">Loading…</p><span class="skel sk-title" aria-hidden="true"></span>' +
    '<ul class="rows-dated" aria-hidden="true"><li><span class="skel sk-tile"></span><span class="skel sk-60"></span><span class="skel sk-90"></span></li>' +
    '<li><span class="skel sk-tile"></span><span class="skel sk-50"></span><span class="skel sk-80"></span></li>' +
    '<li><span class="skel sk-tile"></span><span class="skel sk-60"></span><span class="skel sk-90"></span></li></ul></div>';

  // ---------- dates and their state ----------
  // The server works out each status (passed, soon, later, none). Each one shows as a date tile, whose top bar
  // carries the state, plus a badge with words. The tile is aria-hidden: the row's text says the full date.
  var MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var STATES = {
    passed: { tile: " is-bad", badge: "badge-bad", words: "Overdue" },
    soon: { tile: "", badge: "badge-warn", words: "Due soon" },
    later: { tile: " is-ok", badge: "badge-ok badge-done", words: "In date" },
    none: { tile: " is-none", badge: "badge-neutral", words: "No date entered" }
  };
  function stateOf(st) { return STATES[st && st.key] || STATES.none; }
  function badge(st) { var s = stateOf(st); return '<span class="badge ' + s.badge + '">' + s.words + "</span>"; }
  function tile(iso, st) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || "");
    if (!m) return '<span class="date-tile is-none" aria-hidden="true"><b>–</b><span>No date</span></span>';
    return '<span class="date-tile' + stateOf(st).tile + '" aria-hidden="true"><b>' + Number(m[3]) + "</b><span>" + MONTHS[Number(m[2]) - 1] + "</span></span>";
  }
  /** One sentence: the date in words, how far away it is, then what to do. `extra` replaces the to-do. */
  function dueText(label, st, extra) {
    var k = st && st.key;
    var when = k === "soon" && st.days === 0 ? "Due today, " + label + "." : "Due " + label + ", " + lower(st && st.detail) + ".";
    var todo = extra ? extra + "." : k === "passed" ? "Renew it, then enter the new date." : k === "soon" ? "Arrange the renewal now." : "Nothing to do yet.";
    return esc(when) + " " + esc(todo);
  }

  // ---------- API ----------
  function api(method, path, body) {
    var headers = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (method !== "GET" && state.session && state.session.csrf) headers["x-csrf-token"] = state.session.csrf;
    return fetch(API + path, { method: method, headers: headers, credentials: "same-origin", body: body === undefined ? undefined : JSON.stringify(body) })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (data) {
          data = data || {};
          data.status = r.status;
          if (r.status === 401) {
            state.session = null;
            toLauncher();
            throw new Error("signed_out");
          }
          if (r.status === 409 && data.error === "not_started") {
            if (state.session) state.session.started = false;
            go("#/start");
            throw new Error("signed_out");
          }
          return data;
        });
      });
  }
  // Sign-in happens on the PlainLab launcher, which sends the browser back here afterwards.
  function launcherUrl() { return "/?next=" + encodeURIComponent("/short-lets/" + location.hash); }
  function toLauncher() { location.replace(launcherUrl()); }
  function loadMeta() {
    if (state.meta) return Promise.resolve(state.meta);
    return api("GET", "/meta").then(function (m) { if (m.ok) state.meta = m; return m; });
  }

  // ---------- errors ----------
  // errors: { field: message }. ids: { field: element id to focus }.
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
    return '<div class="notice flash' + (f.bad ? " notice-bad bad" : "") + '" role="' + (f.bad ? "alert" : "status") + '"><span>' + esc(f.text) + "</span></div>";
  }
  function focusErrors() {
    var s = document.getElementById("errsum");
    if (s) s.focus();
  }

  // ---------- routing ----------
  function route() {
    var h = location.hash.replace(/^#\/?/, "");
    var q = h.indexOf("?");
    var query = q < 0 ? "" : h.slice(q + 1);
    var parts = (q < 0 ? h : h.slice(0, q)).split("/");
    return { name: parts[0] || "", id: /^\d+$/.test(parts[1] || "") ? Number(parts[1]) : null, token: parts[1] || "", query: query };
  }
  function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }

  var VIEWS = {
    start: { auth: "start", fn: viewStart },
    unsubscribe: { auth: null, fn: viewUnsubscribe },
    account: { auth: true, fn: viewAccount },
    dashboard: { auth: true, fn: viewDashboard },
    add: { auth: true, fn: viewPropertyForm },
    edit: { auth: true, fn: viewPropertyForm },
    property: { auth: true, fn: viewProperty },
    register: { auth: true, fn: viewRegister },
    "export": { auth: true, fn: viewExport },
    terms: { auth: null, fn: viewTerms },
    privacy: { auth: null, fn: viewPrivacy }
  };

  var renderSeq = 0;
  // The first screen after page load keeps the browser's own focus, so the skip link stays the first Tab stop.
  // Later route changes move focus to the new h1 so screen readers hear the new screen.
  var firstPaint = true;
  function render(opts) {
    opts = opts || {};
    var r = route();
    var v = VIEWS[r.name];
    // auth: true = signed in and started; "start" = signed in, not started yet; null = open to everyone.
    if (!v || v.auth !== null) {
      if (!state.session) { toLauncher(); return; }
      if (!state.session.started) { if (r.name !== "start") { go("#/start"); return; } }
      else if (!v || v.auth === "start") { go("#/dashboard"); return; }
    }
    var seq = ++renderSeq;
    shell(r.name);
    if (!opts.keep) main.innerHTML = LOADING;
    Promise.resolve(v.fn(r, opts)).then(function (out) {
      if (seq !== renderSeq || !out) return;
      document.title = out.title + " · PlainLab Short-lets";
      main.innerHTML = out.html;
      var initial = firstPaint;
      firstPaint = false;
      if (opts.focus) {
        var el = document.getElementById(opts.focus);
        if (el) { el.focus(); return; }
      }
      if (document.getElementById("errsum")) { focusErrors(); return; }
      if (!opts.keep) {
        var h1 = main.querySelector("h1");
        if (h1) { h1.setAttribute("tabindex", "-1"); if (!initial) h1.focus(); }
        window.scrollTo(0, 0);
      }
    }).catch(function (e) {
      if (seq !== renderSeq || (e && e.message === "signed_out")) return;
      main.innerHTML = '<div role="alert">' + pageHead("We couldn't load this screen") +
        '<div class="notice notice-bad"><p>Your dates are safe. PlainLab didn\'t answer, or your connection dropped. Check your connection, then try again.</p></div>' +
        '<div class="actions"><button class="btn" type="button" data-action="retry">Try again</button></div></div>';
      var h1 = main.querySelector("h1");
      h1.setAttribute("tabindex", "-1");
      if (!firstPaint) h1.focus();
    });
  }
  function shell(name) {
    var started = !!(state.session && state.session.started);
    who.hidden = !state.session;
    nav.hidden = !started;
    document.getElementById("who-account").hidden = !started;
    document.getElementById("who-email").textContent = state.session ? state.session.email : "";
    var section = name === "add" || name === "edit" || name === "property" ? "dashboard" : name;
    Array.prototype.forEach.call(document.querySelectorAll("a[data-nav]"), function (a) {
      if (a.getAttribute("data-nav") === section) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
    });
  }

  // ---------- start ----------
  // A signed-in PlainLab account that hasn't started Short-lets yet agrees to the terms here once.
  function viewStart(r, o) {
    var errors = o.errors || {};
    var html = '<div class="start">' + pageHead("Start Short-lets", "", "Keep every licence and certificate date for your holiday lets in one place.") + flashHtml() +
      errSummary(errors, { terms: "terms" }, o.message) +
      '<form id="start-form" novalidate>' +
      '<div class="field"><div class="check"><input id="terms" name="terms" type="checkbox" value="1" required' + ariaFor(errors, "terms") + '>' +
      '<label for="terms">I agree to the <a href="#/terms">terms</a> and <a href="#/privacy">privacy notice</a></label></div>' + fieldErr(errors, "terms") + "</div>" +
      '<div class="actions"><button class="btn" type="submit">Start Short-lets</button></div>' +
      "</form></div>";
    return { title: "Start Short-lets", html: html };
  }
  function submitStart(form) {
    if (!form.terms.checked) { render({ errors: { terms: "Tick the box to agree to the terms and privacy notice." } }); return; }
    busy(form, true);
    api("POST", "/start", { terms: true }).then(function (d) {
      if (d.ok) {
        state.session.started = true;
        state.flash = { text: "Add your first property." };
        go("#/dashboard");
        return;
      }
      busy(form, false);
      render({ errors: d.errors || {}, message: d.errors ? null : d.message || "We couldn't start Short-lets. Try again." });
    }).catch(function (e) {
      if (e && e.message === "signed_out") return;
      busy(form, false);
      render({ message: "We couldn't reach PlainLab. Check your connection and try again." });
    });
  }
  function busy(form, on) {
    var b = form.querySelector('button[type="submit"]');
    if (b) { b.disabled = on; b.setAttribute("aria-busy", on ? "true" : "false"); }
  }

  // ---------- dashboard ----------
  function registerAside(reg) {
    return '<section class="sect" aria-labelledby="reg-h"><h2 id="reg-h">England register</h2>' +
      '<p><span class="badge badge-info">From GOV.UK</span></p>' +
      "<p><strong>Expected to begin in March 2027.</strong></p>" +
      (reg ? '<p class="small">From ' + ext(reg.url, "GOV.UK") + ". We last checked on " + esc(reg.checked) + ".</p>" : "") +
      '<p><a href="#/register">See what has changed</a></p></section>';
  }
  function viewDashboard() {
    return api("GET", "/dashboard").then(function (d) {
      if (!d.ok) throw new Error("load");
      var props = d.properties;
      var head = pageHead("Your properties", props.length ? '<a class="btn" href="#/add">Add a property</a>' : "");
      var body;
      if (!props.length) {
        body = '<div class="empty"><h2>Add your first property</h2><p>Tell us the property and which nation it is in. Then add the licence and certificate dates you already have, and we\'ll show you what is due next.</p><p>It takes about two minutes. You can leave any date blank and come back.</p><div class="actions"><a class="btn" href="#/add">Add a property</a></div></div>';
      } else {
        var list = state.filter === "due" ? props.filter(function (p) { return p.due; }) : props;
        body = '<p class="summary">' + esc(d.summary) + "</p>" +
          '<div class="filters" role="group" aria-label="Filter properties"><button type="button" data-action="filter" data-v="all" aria-pressed="' + (state.filter === "all") + '">All (' + d.counts.total + ')</button><button type="button" data-action="filter" data-v="due" aria-pressed="' + (state.filter === "due") + '">Due in 90 days (' + d.counts.due + ")</button></div>" +
          '<p class="small">"Due in 90 days" also includes overdue dates.</p>';
        body += list.length
          ? '<ul class="rows-dated" aria-label="Properties, soonest date first">' + list.map(propRow).join("") + "</ul>"
          : '<div class="empty"><h2>Nothing due in the next 90 days</h2><p>Every date you have entered is further away. Show all properties to see them.</p><div class="actions"><button class="btn btn-line" type="button" data-action="filter" data-v="all">Show all properties</button></div></div>';
      }
      return { title: "Your properties", html: head + planNoteHtml(d.billing) + flashHtml() + '<div class="layout with-aside"><div>' + body + "</div><div>" + registerAside(d.register) + "</div></div>" };
    });
  }
  // One dated row per property, for its next date: the server sorts soonest first, so overdue rows lead.
  // The row heading is an h2: the list sits straight under the page's h1 (QA 2026-12-04 L4).
  function propRow(p) {
    var n = p.next;
    return "<li>" + tile(n && n.date, n && n.status) +
      '<h2><a class="row-link" href="#/property/' + p.id + '">' + (n ? esc(n.what) + ", " + esc(p.name) : esc(p.name)) + "</a></h2>" +
      "<p>" + (n ? dueText(n.date_label, n.status, n.extra) : "No dates entered yet. Add a licence or certificate date.") + "</p>" +
      '<p class="row-meta">' + esc(whereText(p.where)) + "</p>" +
      badge(n ? n.status : null) +
      (p.reminders_covered === false ? '<p class="row-meta">No reminder emails for this property on your plan. <a class="over" href="#/account">See plans</a></p>' : "") + "</li>";
  }

  // ---------- add / edit property ----------
  function radio(name, id, value, label, checked, disabled) {
    return '<div class="check"><input type="radio" id="' + id + '" name="' + name + '" value="' + esc(value) + '"' + (checked ? " checked" : "") + (disabled ? " disabled" : "") + '><label for="' + id + '">' + label + "</label></div>";
  }
  var PROP_IDS = { name: "name", nation: "n-england", address1: "address1", town: "town", postcode: "postcode", council: "council-sc", max_guests: "max_guests", let_type: "lt-home_letting" };
  function viewPropertyForm(r, o) {
    var editing = r.name === "edit";
    var load = editing ? api("GET", "/properties/" + r.id) : Promise.resolve(null);
    var plan = editing ? Promise.resolve(null) : api("GET", "/billing").catch(function () { return null; });
    return Promise.all([loadMeta(), load, plan]).then(function (res) {
      var meta = res[0], pd = res[1], bill = res[2] && res[2].ok ? res[2] : null;
      if (editing && (!pd || !pd.ok)) return notFound();
      var p = pd ? pd.property : null;
      var v = o.vals || (p ? { name: p.name, nation: p.nation, address1: p.address1, town: p.town || "", postcode: p.postcode, council: p.council || "", max_guests: p.max_guests, let_type: p.let_type || "" }
        : { name: "", nation: "", address1: "", town: "", postcode: "", council: "", max_guests: "", let_type: "" });
      var errors = o.errors || {};
      var ids = Object.assign({}, PROP_IDS, { council: v.nation === "england" ? "council-en" : "council-sc" });
      var back = editing ? "#/property/" + p.id : "#/dashboard";
      var sc = v.nation === "scotland", en = v.nation === "england";
      var html = crumbs(back, editing ? "Back to " + esc(p.name) : "Back to your properties") +
        pageHead(editing ? "Edit property" : "Add a property") + (bill ? planNoteHtml(bill) : "") + '<div id="paywall-slot"></div>' + errSummary(errors, ids, o.message) +
        '<form class="form" id="prop-form" data-id="' + (editing ? p.id : "") + '" novalidate>' +
        '<div class="field"><label for="name">Property name</label><input id="name" name="name" type="text" autocomplete="off" maxlength="100" value="' + esc(v.name) + '"' + ariaFor(errors, "name", "name-hint") + '><p class="hint" id="name-hint">A name only you need to recognise, like "Harbour Flat".</p>' + fieldErr(errors, "name") + "</div>" +
        "<fieldset" + (errors.nation ? ' aria-invalid="true" aria-describedby="nation-err"' : "") + "><legend>Which nation is it in?</legend>" +
        radio("nation", "n-england", "england", "England", en) + radio("nation", "n-scotland", "scotland", "Scotland", sc) + fieldErr(errors, "nation") + "</fieldset>" +
        '<div class="field"><label for="address1">Address line 1</label><input id="address1" name="address1" type="text" autocomplete="section-property address-line1" maxlength="200" value="' + esc(v.address1) + '"' + ariaFor(errors, "address1") + ">" + fieldErr(errors, "address1") + "</div>" +
        '<div class="row2"><div class="field"><label for="town">Town or city <span class="opt">(optional)</span></label><input id="town" name="town" type="text" autocomplete="section-property address-level2" maxlength="100" value="' + esc(v.town) + '"' + ariaFor(errors, "town") + ">" + fieldErr(errors, "town") + "</div>" +
        '<div class="field"><label for="postcode">Postcode</label><input id="postcode" name="postcode" class="postcode" type="text" autocomplete="section-property postal-code" autocapitalize="characters" spellcheck="false" maxlength="10" value="' + esc(v.postcode) + '"' + ariaFor(errors, "postcode") + ">" + fieldErr(errors, "postcode") + "</div></div>" +
        // Scotland: council from the 32-council list
        '<div class="field" id="council-sc-wrap"' + (sc ? "" : " hidden") + '><label for="council-sc">Council</label>' +
        '<select id="council-sc" name="council"' + (sc ? "" : " disabled") + ariaFor(sc ? errors : null, "council", "council-sc-hint") + '><option value="">Choose a council</option>' +
        meta.councils.map(function (c) { return "<option" + (sc && v.council === c.name ? " selected" : "") + ' value="' + esc(c.name) + '">' + esc(c.name) + "</option>"; }).join("") + "</select>" +
        '<p class="hint" id="council-sc-hint">The council that issues your licence.</p>' + (sc ? fieldErr(errors, "council") : "") +
        '<p class="status-line" id="council-status" aria-live="polite">' + councilHint(meta, sc ? v.council : "") + "</p></div>" +
        // England: optional free text
        '<div class="field" id="council-en-wrap"' + (en ? "" : " hidden") + '><label for="council-en">Council <span class="opt">(optional)</span></label>' +
        '<input id="council-en" name="council" type="text" autocomplete="off" maxlength="100"' + (en ? "" : " disabled") + ' value="' + esc(en ? v.council : "") + '"' + ariaFor(en ? errors : null, "council", "council-en-hint") + '><p class="hint" id="council-en-hint">Type the name of your local council.</p>' + (en ? fieldErr(errors, "council") : "") + "</div>" +
        '<div class="field"><label for="max_guests">Most guests at one time</label><input id="max_guests" name="max_guests" class="short" type="number" min="1" max="99" step="1" inputmode="numeric" autocomplete="off" value="' + esc(v.max_guests) + '"' + ariaFor(errors, "max_guests", "guests-hint") + '><p class="hint" id="guests-hint">The number on your listing or licence.</p>' + fieldErr(errors, "max_guests") + "</div>" +
        '<fieldset id="lt-set"' + (sc ? "" : " hidden") + (errors.let_type ? ' aria-invalid="true"' : "") + ' aria-describedby="lt-hint' + (errors.let_type ? " let_type-err" : "") + '"><legend>Type of short-term let</legend><p class="hint" id="lt-hint">As shown on your licence. ' + ext(LET_TYPES_GUIDE, "What do these mean? (Scottish Government)") + "</p>" +
        Object.keys(meta.let_types).map(function (k) { return radio("let_type", "lt-" + k, k, esc(meta.let_types[k]), v.let_type === k, !sc); }).join("") + fieldErr(errors, "let_type") + "</fieldset>" +
        (editing && p.nation === "scotland" ? '<p class="notice notice-warn" id="move-warn" hidden>Moving this property to England removes its Scottish licence details. Certificate dates stay.</p>' : "") +
        '<div class="actions"><button class="btn" type="submit">' + (editing ? "Save changes" : "Save property") + '</button><a class="btn btn-line" href="' + back + '">Cancel</a></div></form>';
      return { title: editing ? "Edit property" : "Add a property", html: html };
    });
  }
  function councilHint(meta, name) {
    if (!name) return "";
    var c = meta.councils.filter(function (x) { return x.name === name; })[0];
    if (!c) return "";
    return c.verified
      ? '<span class="badge badge-ok badge-done">Rules checked</span><span>We\'ve checked ' + esc(name) + "'s renewal rules, so we can show them to you.</span>"
      : '<span class="badge badge-neutral">Not checked yet</span><span>We haven\'t checked ' + esc(name) + "'s renewal rules yet. We'll link you to the council's own page.</span>";
  }
  function setNation(form, nation) {
    var sc = nation === "scotland", en = nation === "england";
    document.getElementById("council-sc-wrap").hidden = !sc;
    document.getElementById("council-sc").disabled = !sc;
    document.getElementById("council-en-wrap").hidden = !en;
    document.getElementById("council-en").disabled = !en;
    document.getElementById("lt-set").hidden = !sc;
    Array.prototype.forEach.call(form.querySelectorAll('input[name="let_type"]'), function (i) { i.disabled = !sc; });
    var warn = document.getElementById("move-warn");
    if (warn) warn.hidden = !en;
  }
  function formVals(form) {
    var out = {};
    new FormData(form).forEach(function (val, key) { out[key] = typeof val === "string" ? val : ""; });
    return out;
  }
  function submitProperty(form) {
    var id = form.getAttribute("data-id");
    var vals = formVals(form);
    var body = { name: vals.name || "", nation: vals.nation || "", address1: vals.address1 || "", town: vals.town || "", postcode: vals.postcode || "", council: vals.council || "", max_guests: vals.max_guests || "", let_type: vals.let_type || null };
    busy(form, true);
    api(id ? "PUT" : "POST", id ? "/properties/" + id : "/properties", body).then(function (d) {
      if (d.ok) {
        state.flash = { text: id ? "Changes saved." : d.property.name + " added. Now add the dates you have." };
        state.openLicence = !id && d.property.nation === "scotland";
        go("#/property/" + d.property.id);
        return;
      }
      busy(form, false);
      if (d.status === 404) { go("#/dashboard"); return; }
      if (d.status === 402) { showPaywall(document.getElementById("paywall-slot"), d); return; }
      render({ keep: true, errors: d.errors || {}, message: d.errors ? null : "We couldn't save the property. Try again.", vals: Object.assign({}, body, { let_type: body.let_type || "" }) });
    }).catch(failSave(form));
  }
  function failSave(form) {
    return function (e) {
      if (e && e.message === "signed_out") return;
      busy(form, false);
      state.flash = { text: "We couldn't reach PlainLab. Check your connection and try again. Nothing was saved.", bad: true };
      var slot = document.createElement("div");
      slot.innerHTML = flashHtml();
      form.parentNode.insertBefore(slot.firstChild, form);
    };
  }

  // ---------- property page ----------
  function notFound() {
    return { title: "Property not found", html: pageHead("We couldn't find that property") + "<p>It may have been deleted, or the link is wrong.</p>" +
      '<div class="actions"><a class="btn" href="#/dashboard">Go to your properties</a></div>' };
  }
  function viewProperty(r, o) {
    return api("GET", "/properties/" + r.id).then(function (d) {
      if (d.status === 404) return notFound();
      if (!d.ok) throw new Error("load");
      var p = d.property, sc = p.nation === "scotland";
      var html = crumbs("#/dashboard", "Back to your properties") +
        pageHead(esc(p.name), '<a class="btn btn-line" href="#/edit/' + p.id + '">Edit details</a>') + flashHtml() +
        '<div class="layout with-aside"><div>' +
        '<section class="sect" aria-labelledby="det-h"><h2 id="det-h">Details</h2><dl class="facts">' +
        "<div><dt>Address</dt><dd>" + esc([p.address1, p.town, p.postcode].filter(Boolean).join(", ")) + "</dd></div>" +
        "<div><dt>Nation</dt><dd>" + esc(p.nation_label) + "</dd></div>" +
        "<div><dt>Council</dt><dd>" + (p.council ? esc(p.council) : "Not entered") + "</dd></div>" +
        "<div><dt>Most guests</dt><dd>" + esc(p.max_guests) + "</dd></div>" +
        (sc ? "<div><dt>Type</dt><dd>" + esc(p.let_type_label || "Not entered") + "</dd></div>" : "") + "</dl></section>" +
        (sc ? licenceSection(d, o) : '<section class="sect" aria-labelledby="lic-h"><h2 id="lic-h">Licence</h2><p>There is no licence to enter for England yet. The national register is expected to begin in March 2027.</p><p><a href="#/register">Read the England register status</a></p></section>') +
        certSection(d, o) +
        "</div><div>" + (sc ? councilPanel(d) : "") + deleteSection(p) + "</div></div>";
      return { title: p.name, html: html };
    });
  }

  function licenceSection(d, o) {
    var L = d.licence, p = d.property;
    if (state.editLicence) return licenceForm(d, o);
    if (!L) {
      return '<section class="sect" aria-labelledby="lic-h"><h2 id="lic-h">Licence</h2><div class="empty"><h3>No licence added yet</h3><p>Add the details exactly as printed on your licence.</p><div class="actions"><button class="btn" type="button" data-action="editlicence">Add licence details</button></div></div></section>';
    }
    var verified = d.council_card && d.council_card.state === "verified";
    var top = "";
    if (L.expiry_date) {
      var renewal = L.status === "renewal" && L.submitted_label ? "Renewal submitted " + L.submitted_label : "";
      top = '<ul class="rows-dated"><li>' + tile(L.expiry_date, L.expiry_status) + "<h3>Licence expiry date</h3><p>" + dueText(L.expiry_label, L.expiry_status, renewal) + "</p>" + badge(L.expiry_status) +
        '<p class="row-meta">This is the expiry date you typed in. We don\'t work it out.' + (verified ? " See what " + esc(p.council) + " says about renewing." : "") + "</p></li></ul>";
    }
    return '<section class="sect" aria-labelledby="lic-h"><h2 id="lic-h">Licence</h2>' + top +
      '<dl class="facts">' +
      "<div><dt>Licence number</dt><dd>" + (L.licence_number ? esc(L.licence_number) : "Not entered") + "</dd></div>" +
      "<div><dt>Status</dt><dd>" + esc(L.status_label) + (L.status === "renewal" && L.submitted_label ? " on " + esc(L.submitted_label) : "") + "</dd></div>" +
      "<div><dt>Issue date</dt><dd>" + (L.issue_label ? esc(L.issue_label) : "Not entered") + "</dd></div>" +
      (L.expiry_label ? "" : "<div><dt>Expiry date</dt><dd>" + (L.status === "exemption" ? "Not needed for an exemption" : "Not entered") + "</dd></div>") + "</dl>" +
      '<div class="actions"><button class="btn btn-line" type="button" data-action="editlicence">Edit licence details</button><button class="btn btn-quiet" type="button" data-action="removelicence">Remove licence details</button></div></section>';
  }
  var LIC_IDS = { status: "s-licensed", licence_number: "licence_number", issue_date: "issue_date", expiry_date: "expiry_date", renewal_submitted_on: "renewal_submitted_on" };
  function licenceForm(d, o) {
    var L = o.licVals || d.licence || { status: "licensed", licence_number: "", issue_date: "", expiry_date: "", renewal_submitted_on: "" };
    var errors = o.licErrors || {};
    var s = L.status || "licensed", ex = s === "exemption";
    var statuses = (state.meta && state.meta.licence_statuses) || { licensed: "Licensed", renewal: "Renewal submitted", temporary: "Temporary licence", exemption: "Exemption" };
    return '<section class="sect" aria-labelledby="lic-h"><h2 id="lic-h">' + (d.licence ? "Edit licence details" : "Add licence details") + "</h2>" + errSummary(errors, LIC_IDS) +
      '<form class="form" id="lic-form" data-id="' + d.property.id + '" novalidate>' +
      "<fieldset" + (errors.status ? ' aria-invalid="true" aria-describedby="status-err"' : "") + "><legend>Licence status</legend>" + Object.keys(statuses).map(function (k) {
        return radio("status", "s-" + k, k, esc(statuses[k]), s === k);
      }).join("") + fieldErr(errors, "status") + "</fieldset>" +
      '<div class="field" id="f-number"' + (ex ? " hidden" : "") + '><label for="licence_number">Licence number</label><input id="licence_number" name="licence_number" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="60" value="' + esc(L.licence_number) + '"' + ariaFor(errors, "licence_number", "number-hint") + '><p class="hint" id="number-hint">Copy it exactly as printed on your licence.</p>' + fieldErr(errors, "licence_number") + "</div>" +
      '<div class="field" id="f-submitted"' + (s === "renewal" ? "" : " hidden") + '><label for="renewal_submitted_on">Date you submitted the renewal</label><input id="renewal_submitted_on" name="renewal_submitted_on" type="date" autocomplete="off" value="' + esc(L.renewal_submitted_on) + '"' + ariaFor(errors, "renewal_submitted_on") + ">" + fieldErr(errors, "renewal_submitted_on") + "</div>" +
      '<div class="field"><label for="issue_date">Issue date <span class="opt">(optional)</span></label><input id="issue_date" name="issue_date" type="date" autocomplete="off" value="' + esc(L.issue_date) + '"' + ariaFor(errors, "issue_date") + ">" + fieldErr(errors, "issue_date") + "</div>" +
      '<div class="field" id="f-expiry"' + (ex ? " hidden" : "") + '><label for="expiry_date">Expiry date</label><input id="expiry_date" name="expiry_date" type="date" autocomplete="off" value="' + esc(L.expiry_date) + '"' + ariaFor(errors, "expiry_date", "expiry-hint") + '><p class="hint" id="expiry-hint">Type the date printed on your licence. PlainLab never works it out for you.</p>' + fieldErr(errors, "expiry_date") + "</div>" +
      '<div class="actions"><button class="btn" type="submit">Save licence</button><button class="btn btn-line" type="button" data-action="cancellicence">Cancel</button></div></form></section>';
  }
  function setLicenceStatus(s) {
    document.getElementById("f-number").hidden = s === "exemption";
    document.getElementById("f-expiry").hidden = s === "exemption";
    document.getElementById("f-submitted").hidden = s !== "renewal";
  }
  function submitLicence(form) {
    var id = form.getAttribute("data-id");
    var v = formVals(form);
    var body = { status: v.status || "", licence_number: v.licence_number || "", issue_date: v.issue_date || "", expiry_date: v.expiry_date || "", renewal_submitted_on: v.renewal_submitted_on || "" };
    busy(form, true);
    api("PUT", "/properties/" + id + "/licence", body).then(function (d) {
      if (d.ok) { state.editLicence = false; state.flash = { text: "Licence details saved." }; render({ keep: true, focus: "lic-h" }); return; }
      busy(form, false);
      render({ keep: true, licErrors: d.errors || { status: "We couldn't save the licence. Try again." }, licVals: body });
    }).catch(failSave(form));
  }

  function councilPanel(d) {
    var c = d.council_card, p = d.property;
    if (!c || c.state === "none") {
      return '<section class="sect" aria-labelledby="cr-h"><h2 id="cr-h">Council renewal rules</h2><p>Choose your council to see its renewal rules. <a href="#/edit/' + p.id + '">Edit property</a></p></section>';
    }
    if (c.state === "check") {
      return '<section class="sect" aria-labelledby="cr-h" data-council-state="check"><h2 id="cr-h">' + esc(c.heading) + "</h2>" +
        '<p><span class="badge badge-neutral">' + esc(c.badge) + "</span></p>" +
        "<p>We haven't checked " + esc(c.council) + "'s renewal rules yet, so we don't show them. For how long a licence lasts, how to renew and what it costs, go to the council's own page.</p>" +
        '<div class="actions"><a class="btn btn-line" href="' + esc(c.licensing_url) + '" target="_blank" rel="noopener noreferrer">Open ' + esc(c.council) + '\'s licensing page<span class="sr-only"> (opens in a new tab)</span></a></div>' +
        '<p class="src">We only show renewal rules we have read on a council\'s own website. The expiry date on this page is the one you typed in.</p></section>';
    }
    var quoteHtml = function (q) {
      return '<blockquote class="quote"><p>“' + esc(q.text) + '”</p><footer>' + (q.fees ? "Fees. " : "") + "Source: " + ext(q.url, esc(q.source)) + "</footer></blockquote>";
    };
    // The submit-before quote is shown on its own above, so it isn't repeated in the list.
    var listed = c.submit_before ? c.quotes.filter(function (q) { return q.text !== c.submit_before.text; }) : c.quotes;
    var first = listed.slice(0, 3), rest = listed.slice(3);
    var sb = c.submit_before
      ? '<div class="notice notice-warn submit-before"><p><strong>Submit before your expiry date.</strong> ' + esc(c.council) + "'s own page says:</p>" + quoteHtml(c.submit_before) + "</div>"
      : "";
    return '<section class="sect" aria-labelledby="cr-h" data-council-state="verified"><h2 id="cr-h">' + esc(c.heading) + "</h2>" +
      '<p><span class="badge badge-ok badge-done">' + esc(c.badge) + "</span></p>" + sb +
      "<h3>What the council says</h3><p class=\"small\">Word for word from the council's own pages. Open the source to read the full page.</p>" +
      first.map(quoteHtml).join("") +
      (rest.length ? '<details class="more-quotes"><summary>Show all ' + listed.length + " quotes</summary>" + rest.map(quoteHtml).join("") + "</details>" : "") +
      '<div class="actions">' + (c.renewal_url ? '<a class="btn btn-line" href="' + esc(c.renewal_url) + '" target="_blank" rel="noopener noreferrer">Go to ' + esc(c.council) + '\'s renewal form<span class="sr-only"> (opens in a new tab)</span></a>' : "") +
      '<a class="btn btn-quiet" href="' + esc(c.licensing_url) + '" target="_blank" rel="noopener noreferrer">Council licensing page<span class="sr-only"> (opens in a new tab)</span></a></div>' +
      '<p class="src">' + esc(c.page_dates) + " We read these pages on " + esc(c.checked) + ".</p>" +
      '<p class="src">Councils can change their rules. Check the council\'s page before you apply.</p></section>';
  }

  // Certificates with a date come first, soonest (so overdue) at the top; ones with no date keep the server's order.
  function byDate(a, b) {
    if (a.date && b.date) return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
    return a.date ? -1 : b.date ? 1 : 0;
  }
  function certSection(d, o) {
    return '<section class="sect" aria-labelledby="cert-h"><h2 id="cert-h">Certificates and insurance</h2><p class="muted">Add the expiry or next-due date shown on each certificate or policy. For how often you need each one, read the official guidance. We don\'t store the documents.</p><ul class="rows-dated certs" aria-label="Certificates and insurance, soonest date first">' +
      d.certificates.slice().sort(byDate).map(function (c) { return certItem(d.property, c, o); }).join("") + "</ul></section>";
  }
  function certItem(p, c, o) {
    var editing = state.editCert === c.kind;
    var errors = (editing && o.certErrors) || {};
    var vals = (editing && o.certVals) || { date: c.date || "", note: c.note || "" };
    var text = c.date ? dueText(c.date_label, c.status, "") : "Add the date shown on the certificate or policy.";
    var tools = '<div class="row-tools"><button class="btn btn-quiet" type="button" data-action="editcert" data-k="' + c.kind + '" id="ec-' + c.kind + '" aria-label="' + (c.date ? "Edit date for " : "Add date for ") + esc(c.label) + '">' + (c.date ? "Edit date" : "Add date") + "</button>" +
      (c.guidance ? ext(c.guidance.url, "Official guidance: " + esc(c.guidance.text)) : "") + "</div>";
    var ids = { date: "cd-" + c.kind, note: "cn-" + c.kind };
    var form = editing
      ? '<form data-cert="' + c.kind + '" data-id="' + p.id + '" novalidate>' + errSummary(errors, ids) +
        '<div class="field"><label for="cd-' + c.kind + '">Expiry or next-due date</label><input id="cd-' + c.kind + '" name="date" type="date" autocomplete="off" value="' + esc(vals.date) + '"' + ariaFor(errors, "date") + ">" + fieldErr(errors, "date") + "</div>" +
        '<div class="field"><label for="cn-' + c.kind + '">Note <span class="opt">(optional, up to 140 characters)</span></label><input id="cn-' + c.kind + '" name="note" type="text" autocomplete="off" maxlength="140" value="' + esc(vals.note) + '"' + ariaFor(errors, "note") + ">" + fieldErr(errors, "note") + "</div>" +
        '<div class="actions"><button class="btn" type="submit">Save</button><button class="btn btn-line" type="button" data-action="cancelcert">Cancel</button>' +
        (c.date ? '<button class="btn btn-danger" type="button" data-action="removecert" data-k="' + c.kind + '" data-id="' + p.id + '">Remove date</button>' : "") + "</div></form>"
      : "";
    return "<li>" + tile(c.date, c.status) + '<h3 id="ch-' + c.kind + '">' + esc(c.label) + "</h3><p>" + text + "</p>" + badge(c.status) +
      (c.date && c.note ? '<p class="row-meta">Note: ' + esc(c.note) + "</p>" : "") + (editing ? form : tools) + "</li>";
  }
  function submitCert(form) {
    var kind = form.getAttribute("data-cert"), id = form.getAttribute("data-id");
    var body = { date: form.date.value, note: form.note.value };
    busy(form, true);
    api("PUT", "/properties/" + id + "/certificates/" + kind, body).then(function (d) {
      if (d.ok) { state.editCert = null; state.flash = { text: d.message }; announce(d.message); render({ keep: true, focus: "ec-" + kind }); return; }
      busy(form, false);
      render({ keep: true, certErrors: d.errors || { date: "We couldn't save the date. Try again." }, certVals: body });
    }).catch(failSave(form));
  }

  function deleteSection(p) {
    if (!state.confirmDelete) {
      return '<section class="sect" aria-labelledby="del-h"><h2 id="del-h">Delete this property</h2><p class="small">Removes the property, its licence details and its certificate dates.</p>' +
        '<div class="actions"><button class="btn btn-danger" type="button" data-action="askdelete">Delete property</button></div></section>';
    }
    return '<section class="sect" aria-labelledby="del-h" role="alertdialog" aria-describedby="del-d"><h2 id="del-h" tabindex="-1">Delete ' + esc(p.name) + "?</h2>" +
      '<div class="notice notice-bad"><p id="del-d">This deletes ' + esc(p.name) + ", its licence details and all its certificate dates. You can't undo this. Export your dates first if you want a copy.</p></div>" +
      '<div class="actions"><button class="btn btn-danger" type="button" data-action="dodelete" data-id="' + p.id + '">Yes, delete ' + esc(p.name) + '</button><button class="btn btn-line" type="button" data-action="canceldelete">Cancel</button></div></section>';
  }

  // ---------- England register ----------
  function viewRegister() {
    return api("GET", "/register").then(function (d) {
      if (!d.ok) throw new Error("load");
      var u = d.updates[0];
      var html = pageHead("England short-term let register", "", "England is introducing a national register for short-term lets. Here is what GOV.UK has said so far, with the date we noted each change.") + flashHtml() +
        '<div class="layout with-aside"><div>' +
        '<section class="sect" aria-labelledby="st-h"><h2 id="st-h">Where it stands</h2><p><span class="badge badge-info">From GOV.UK</span></p>' +
        "<p><strong>Expected to begin in March 2027.</strong></p>" +
        "<p>The GOV.UK guidance page doesn't publish the cost, who must register or what you will need to provide. When it does, it will appear in the list below.</p>" +
        (u ? '<p class="small">We don\'t check whether a property needs to register. Read ' + ext(u.url, "GOV.UK's guidance") + " for that.</p>" : "") + "</section>" +
        '<section class="sect" aria-labelledby="log-h"><h2 id="log-h">What has changed</h2><ol class="log">' +
        d.updates.map(function (x) {
          return '<li><time datetime="' + esc(x.noted_on) + '">' + esc(x.noted_label) + "</time><p>" + esc(x.said) + '</p><blockquote class="quote"><p>“' + esc(x.quote) + '”</p><footer>' +
            ext(x.url, "GOV.UK: " + esc(x.page_title)) + (x.page_updated_label ? ", page last updated " + esc(x.page_updated_label) : "") + ". We checked on " + esc(x.checked_label) + ".</footer></blockquote></li>";
        }).join("") + "</ol>" +
        (d.updates.length === 1 ? '<p class="small">This is the first entry. Later changes will be added above it, newest first.</p>' : "") + "</section></div><div>" +
        '<section class="sect" aria-labelledby="alert-h"><h2 id="alert-h">Tell me when it changes</h2>' +
        '<div class="check"><input type="checkbox" id="optin" data-action="optin"' + (d.alerts ? " checked" : "") + ' aria-describedby="optin-hint"><label for="optin">Tell me when the England register changes</label></div>' +
        '<p class="hint" id="optin-hint">' + optinHint(d.alerts) + "</p></section></div></div>";
      return { title: "England register", html: html };
    });
  }
  function optinHint(on) {
    return on
      ? "Saved. We aren't sending emails yet. When alerts start, we'll email the address on your account once when something changes. Until then, check this page or add the dates to your calendar."
      : "We save your choice. We aren't sending emails yet. When alerts start, we'll email the address on your account.";
  }

  // ---------- export ----------
  function viewExport() {
    return api("GET", "/dashboard").then(function (d) {
      if (!d.ok) throw new Error("load");
      var n = d.counts.dates, can = n > 0;
      var dl = function (path, name, label, cls) {
        return can
          ? '<a class="btn' + cls + '" href="' + API + path + '" download="' + esc(name) + '">' + label + "</a>"
          : '<button class="btn' + cls + '" type="button" disabled>' + label + "</button>";
      };
      var html = pageHead("Export your dates", "", "Take your dates with you." + (can ? " You have " + plural(n, "date") + " across " + plural(d.counts.total, "property", "properties") + "." : "")) +
        (can ? "" : '<div class="notice"><p><strong>No dates to export yet.</strong> Add a licence or certificate date to a property first. <a href="#/dashboard">Go to your properties</a></p></div>') +
        '<div class="narrow-col"><section class="sect" aria-labelledby="ics-h"><h2 id="ics-h">Calendar file (.ics)</h2><p>One all-day event for every licence and certificate date you have entered. Open it in Apple Calendar, Google Calendar or Outlook to get reminders from your own calendar.</p>' +
        '<p class="small">Each event has reminders 90, 30 and 7 days before, if your calendar app supports them. PlainLab can also email you at those points: see <a href="#/account">Account</a>.</p><div class="actions">' + dl("/export.ics", d.export_names.ics, "Download calendar file (.ics)", "") + "</div></section>" +
        '<section class="sect" aria-labelledby="csv-h"><h2 id="csv-h">Spreadsheet (.csv)</h2><p>Every date with its property, nation, council, status and note. Opens in Excel, Numbers or Google Sheets.</p><div class="actions">' + dl("/export.csv", d.export_names.csv, "Download spreadsheet (.csv)", " btn-line") + "</div></section></div>";
      return { title: "Export", html: html };
    });
  }

  // ---------- plans and the paywall ----------
  // One quiet line under the page title. The trial gets a short line; the free plan keeps the server's words.
  function planNoteHtml(billing) {
    if (!billing || !billing.note) return "";
    var e = billing.entitlement || {};
    var text = e.phase === "trial" && typeof e.trial_days_left === "number"
      ? "<strong>Trial, " + plural(e.trial_days_left, "day") + " left.</strong> Add as many properties as you like. After the trial, the free plan keeps " + plural(e.free_limit, "property", "properties") + "."
      : esc(billing.note);
    return '<p class="strip trial" id="plan-note"><span>' + text + '</span> <a href="#/account">See paid plans</a></p>';
  }
  /** One row per plan in a ruled list. Plans not set up yet show as unavailable instead of failing at checkout. */
  function plansHtml(b, h) {
    var plans = (b && b.plans) || [], any = plans.some(function (p) { return p.available; });
    h = h || "h3";
    return '<ul class="plan-rows">' + plans.map(function (p) {
      return '<li class="plan-row"><' + h + ">" + esc(p.name) + "</" + h + '><p class="price">' + esc(p.price).replace(/\/([a-z]+)$/, '<span class="per">/$1</span>') + '</p><p class="small">Up to ' + plural(p.limit, "property", "properties") + ", with reminder emails for each.</p>" +
        '<button type="button" class="btn btn-line" data-action="checkout" data-plan="' + esc(p.id) + '"' + (p.available ? "" : ' disabled aria-describedby="plans-off"') + ">Choose" + '<span class="sr-only"> ' + esc(p.name) + " (" + esc(p.price) + ")</span></button></li>";
    }).join("") + "</ul>" + (any ? '<p class="small">Payment is handled by Polar. You can change or cancel your plan at any time from Account.</p>'
      : '<p class="small" id="plans-off">Plans aren\'t available to buy yet. Everything you have added stays readable, editable and exportable.</p>');
  }
  function planMsg(root, text) {
    var box = root.querySelector(".plan-msg");
    if (box) box.innerHTML = '<div class="notice notice-bad" role="alert"><p>' + esc(text) + "</p></div>";
    else announce(text);
  }
  /** A 402 from the API: the plan is full. Shows the plans with checkout above the form. */
  function showPaywall(slot, data) {
    if (!slot) return;
    slot.innerHTML = '<section class="notice paywall" aria-labelledby="pw-h"><h2 id="pw-h" tabindex="-1">Choose a plan to add more</h2><p>' + esc(data.message || "Your free plan is full.") + "</p>" +
      '<div class="plan-msg"></div>' + plansHtml(data.billing, "h3") + "</section>";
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
      planMsg(root, "We couldn't reach PlainLab. Check your connection and try again.");
    });
  }

  // ---------- account ----------
  function viewAccount(r) {
    return Promise.all([api("GET", "/account"), api("GET", "/billing")]).then(function (res) {
      var a = res[0], b = res[1];
      if (!a.ok || !b.ok) throw new Error("load");
      if (/(^|&)checkout=done(&|$)/.test(r.query)) state.flash = { text: "Thanks. Your plan starts as soon as Polar confirms the payment, usually within a minute. Reload this page to see it." };
      var e = b.entitlement, used = plural(b.used, "property", "properties");
      var now = e.phase === "paid"
        ? "<p><strong>" + esc(e.plan.name) + "</strong>: up to " + plural(e.plan.limit, "property", "properties") + ". You have " + used + "." +
          (e.plan.renews_on ? " " + (e.plan.cancels_at_period_end ? "Ends" : "Renews") + " on " + esc(e.plan.renews_on) + "." : "") +
          (e.plan.status === "past_due" ? " <strong>The last payment failed.</strong> Update your card in the billing portal." : "") + "</p>"
        : e.phase === "trial" ? "<p><strong>Free trial</strong>: every feature, with no limit, for " + plural(e.trial_days_left, "more day", "more days") + ". You have " + used + ".</p>"
        : "<p><strong>Free plan</strong>: " + plural(e.free_limit, "property", "properties") + " with reminder emails. You have " + used + ".</p>";
      var html = pageHead("Account") + flashHtml() + '<div class="narrow-col">' +
        '<section class="sect" aria-labelledby="plan-h" id="plan"><h2 id="plan-h">Plan</h2><div id="plan-body">' + now +
        (b.note ? '<p class="small">' + esc(b.note) + "</p>" : "") +
        (b.portal ? '<div class="actions"><button type="button" class="btn btn-line" data-action="portal">Manage plan, card and invoices</button></div>' : "") +
        '<div class="plan-msg"></div>' + (e.phase === "paid" ? "" : '<h3 class="plans-h">Plans</h3>' + plansHtml(b, "h4")) + "</div></section>" +
        '<section class="sect" aria-labelledby="rem-h"><h2 id="rem-h">Reminder emails</h2>' +
        '<div class="check"><input type="checkbox" id="reminders" data-action="reminders"' + (a.reminders ? " checked" : "") + ' aria-describedby="rem-hint"><label for="reminders">Email me before a licence or certificate date</label></div>' +
        '<p class="hint" id="rem-hint">At most one email a day, to ' + esc(a.user.email) + ", 90, 30 and 7 days before each licence expiry and certificate date you have entered." +
        (e.phase === "free" ? " On the free plan this covers your first property." : "") + " A licence with a renewal submitted gets no expiry reminder.</p></section>" +
        '<section class="sect" aria-labelledby="acct-h"><h2 id="acct-h">Signing in</h2><p>You sign in with your PlainLab account (' + esc(a.user.email) + ").</p>" +
        '<div class="actions"><button type="button" class="btn btn-line" data-action="signout">Sign out</button><button type="button" class="btn btn-line" data-action="signout-all">Sign out on every device</button></div><div class="signout-msg"></div></section>' +
        '<p class="small">Read the <a href="#/terms">terms</a> and <a href="#/privacy">privacy notice</a>. To close your account, email <a href="mailto:' + CONTACT + '">' + CONTACT + "</a>.</p></div>";
      return { title: "Account", html: html };
    });
  }

  // ---------- unsubscribe (link in reminder emails) ----------
  function viewUnsubscribe(r) {
    var t = /^[0-9a-f]{32}$/.test(r.token) ? r.token : "";
    var done = '<div class="start">' + pageHead("Reminder emails are off") + "<p>We won't email you about licence or certificate dates. You can turn reminders back on from Account.</p>" +
      '<p><a href="' + (state.session ? "#/account" : "/?next=" + encodeURIComponent("/short-lets/#/account")) + '">' + (state.session ? "Go to Account" : "Sign in") + "</a></p></div>";
    if (!t) return { title: "Unsubscribe", html: '<div class="start">' + pageHead("This unsubscribe link isn't complete") + "<p>Copy the whole link from the email, or sign in and turn reminders off in Account.</p></div>" };
    return api("POST", "/unsubscribe?t=" + t, {}).then(function (d) {
      if (d.status === 404) return { title: "Unsubscribe", html: '<div class="start">' + pageHead("This unsubscribe link isn't valid") + "<p>It doesn't match a PlainLab account, so nothing has changed. Sign in and turn reminder emails off in Account instead.</p>" +
        '<p><a href="' + (state.session ? "#/account" : "/?next=" + encodeURIComponent("/short-lets/#/account")) + '">' + (state.session ? "Go to Account" : "Sign in") + "</a></p></div>" };
      if (!d.ok) throw new Error("load");
      return { title: "Reminder emails are off", html: done };
    });
  }

  // ---------- terms / privacy ----------
  // PUBLISHED is set by scripts/build.mjs when the app is built.
  var PUBLISHED = "{{PUBLISHED}}";
  function legalPage(title, body) {
    var back = state.session && state.session.started ? crumbs("#/dashboard", "Back to your properties")
      : state.session ? crumbs("#/start", "Back to Start Short-lets") : crumbs("/?next=" + encodeURIComponent("/short-lets/"), "Sign in to PlainLab");
    return { title: title, html: back + pageHead(title, "", "PlainLab Short-lets. Published " + esc(PUBLISHED) + ".") +
      '<div class="doc">' + body + '<h2>Questions</h2><p>Email <a href="mailto:' + CONTACT + '">' + CONTACT + "</a>.</p></div>" };
  }
  function viewTerms() {
    return legalPage("Terms",
      "<h2>What PlainLab Short-lets does</h2><p>It keeps the licence and certificate dates you type in for your short-term lets, shows what is due next, and can email you before those dates. It shows the dates you enter. PlainLab never works out an expiry date for you, and it doesn't tell you whether a property needs a licence or a registration. It is not legal or tax advice.</p>" +
      "<p>You are responsible for the dates you enter and for checking your council's and GOV.UK's own pages.</p>" +
      "<h2>Plans and payment</h2><p>Every feature is unlocked, with no limit, for 14 days from the day you start Short-lets. After that the free plan keeps 1 property, with reminder emails for it. Paid plans are £9 a month or £79 a year for up to 5 properties, and £19 a month for up to 20.</p>" +
      "<p>If you have more properties than your plan allows, everything you have added stays readable, editable and exportable. Only adding more properties needs a plan, and reminder emails cover the properties your plan allows (the ones you added first).</p>" +
      "<p>Payments are handled by Polar on its own checkout page. PlainLab never sees your card details. You can change or cancel your plan at any time from Account.</p>" +
      "<h2>Emails</h2><p>We email you only for sign-in codes you ask for and, unless you turn them off, reminders before your licence and certificate dates. Every reminder has a link to turn them off.</p>");
  }
  function viewPrivacy() {
    return legalPage("Privacy notice",
      "<h2>What we store</h2><ul><li>Your PlainLab account: your email address and name. One account signs you in to every PlainLab app, and each app keeps its own data.</li><li>If you sign in with Google: your Google account ID and that Google has verified your email address. We never get your Google password, and we don't store your Google picture.</li><li>The property details, licence details, certificate dates and notes you enter.</li><li>Whether reminder emails are on, and which reminders we have sent.</li><li>If you take a plan: which plan, its status and renewal date, and Polar's reference for you as a customer.</li></ul>" +
      "<p>We use this only to run PlainLab Short-lets. It shows the dates you enter. It is not legal or tax advice.</p>" +
      "<h2>Cookies</h2><p>One cookie keeps you signed in to your PlainLab account. It is not used for tracking or advertising. There are no analytics or third-party scripts, and the app loads nothing from other websites.</p>" +
      "<h2>Who else handles your data</h2><ul><li>Cloudflare runs the app and its database.</li><li>If you sign in with Google, Google confirms who you are.</li><li>Resend delivers our emails, so it sees your email address and the email's content.</li><li>Polar takes payments, so it sees your email address and the details you give at checkout.</li></ul><p>We don't sell or share your data with anyone else.</p>" +
      "<h2>Deleting your data</h2><p>Deleting a property deletes its details and dates. To delete your whole account and everything in it, email us.</p>");
  }

  // ---------- events ----------
  document.addEventListener("submit", function (e) {
    var f = e.target;
    if (f.id === "start-form") { e.preventDefault(); submitStart(f); }
    else if (f.id === "prop-form") { e.preventDefault(); submitProperty(f); }
    else if (f.id === "lic-form") { e.preventDefault(); submitLicence(f); }
    else if (f.hasAttribute("data-cert")) { e.preventDefault(); submitCert(f); }
  });

  document.addEventListener("change", function (e) {
    var t = e.target;
    if (t.name === "nation" && t.form && t.form.id === "prop-form") setNation(t.form, t.value);
    else if (t.id === "council-sc") loadMeta().then(function (m) { document.getElementById("council-status").innerHTML = councilHint(m, t.value); });
    else if (t.name === "status" && t.form && t.form.id === "lic-form") setLicenceStatus(t.value);
    else if (t.getAttribute("data-action") === "reminders") {
      var rem = t.checked;
      t.disabled = true;
      api("PATCH", "/account", { reminders: rem }).then(function (d) {
        t.disabled = false;
        if (!d.ok) { t.checked = !rem; announce("We couldn't save your choice. Try again."); return; }
        announce(d.reminders ? "Saved. Reminder emails are on." : "Saved. Reminder emails are off.");
      }).catch(function () { t.disabled = false; t.checked = !rem; announce("We couldn't save your choice. Try again."); });
    }
    else if (t.getAttribute("data-action") === "optin") {
      var on = t.checked;
      t.disabled = true;
      api("PUT", "/register/alerts", { on: on }).then(function (d) {
        t.disabled = false;
        if (!d.ok) { t.checked = !on; announce("We couldn't save your choice. Try again."); return; }
        document.getElementById("optin-hint").textContent = optinHint(d.alerts);
        announce(d.alerts ? "Saved. We'll tell you when the England register changes." : "Saved. We won't tell you about register changes.");
      }).catch(function () { t.disabled = false; t.checked = !on; announce("We couldn't save your choice. Try again."); });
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
    if (a === "signout") {
      // Ends the PlainLab account session, so this browser is signed out of every app.
      b.disabled = true;
      api("POST", "/signout", {}).catch(function () { return null; }).then(function () { location.assign("/"); });
    } else if (a === "signout-all") {
      // The launcher's own API ends every session of the account, on every device.
      b.disabled = true;
      fetch("/api/auth/signout", {
        method: "POST",
        credentials: "same-origin",
        headers: { accept: "application/json", "content-type": "application/json", "x-csrf-token": state.session ? state.session.csrf : "" },
        body: JSON.stringify({ everywhere: true })
      }).then(function (r) {
        if (r.ok || r.status === 401) { location.assign("/"); return; }
        throw new Error("signout");
      }).catch(function () {
        b.disabled = false;
        var m = document.querySelector(".signout-msg");
        if (m) m.innerHTML = '<div class="notice notice-bad" role="alert"><p>We couldn\'t sign you out on every device. Check your connection, then try again.</p></div>';
      });
    } else if (a === "checkout") {
      startCheckout(b);
    } else if (a === "portal") {
      b.disabled = true;
      api("POST", "/billing/portal", {}).then(function (d) {
        if (d.ok && d.url) { location.href = d.url; return; }
        b.disabled = false;
        planMsg(document.getElementById("plan-body"), d.message || "We couldn't open the billing portal. Try again.");
      }).catch(function () { b.disabled = false; });
    } else if (a === "filter") {
      state.filter = b.getAttribute("data-v");
      render({ keep: true });
      announce(state.filter === "due" ? "Showing properties with a date due in 90 days or passed." : "Showing all properties.");
    } else if (a === "retry") {
      render();
    } else if (a === "recheck") {
      // A retry is a screen change the host asked for, so the next screen's h1 takes focus.
      b.disabled = true;
      firstPaint = false;
      checkSession(true);
    } else if (a === "editlicence") {
      state.editLicence = true; state.editCert = null; render({ keep: true, focus: "s-licensed" });
    } else if (a === "cancellicence") {
      state.editLicence = false; render({ keep: true, focus: "lic-h" });
    } else if (a === "removelicence") {
      if (!window.confirm("Remove this property's licence details? Its licence reminders stop. This can't be undone.")) return;
      var rid = route().id;
      api("DELETE", "/properties/" + rid + "/licence").then(function (d) {
        state.flash = d.ok ? { text: "Licence details removed." } : { text: "We couldn't remove the licence details. Try again.", bad: true };
        render({ keep: true, focus: "lic-h" });
      });
    } else if (a === "editcert") {
      state.editCert = b.getAttribute("data-k"); state.editLicence = false; render({ keep: true, focus: "cd-" + state.editCert });
    } else if (a === "cancelcert") {
      var k = state.editCert; state.editCert = null; render({ keep: true, focus: "ec-" + k });
    } else if (a === "removecert") {
      if (!window.confirm("Remove this date? Its reminders stop. This can't be undone.")) return;
      var kind = b.getAttribute("data-k");
      api("DELETE", "/properties/" + b.getAttribute("data-id") + "/certificates/" + kind).then(function (d) {
        state.editCert = null;
        state.flash = d.ok ? { text: d.message } : { text: "We couldn't remove the date. Try again.", bad: true };
        if (d.ok) announce(d.message);
        render({ keep: true, focus: "ec-" + kind });
      });
    } else if (a === "askdelete") {
      state.confirmDelete = true; render({ keep: true, focus: "del-h" });
    } else if (a === "canceldelete") {
      state.confirmDelete = false; render({ keep: true, focus: "del-h" });
    } else if (a === "dodelete") {
      b.disabled = true;
      api("DELETE", "/properties/" + b.getAttribute("data-id")).then(function (d) {
        state.confirmDelete = false;
        state.flash = d.ok ? { text: d.deleted.name + " deleted." } : { text: "We couldn't delete the property. Try again.", bad: true };
        go(d.ok ? "#/dashboard" : location.hash);
      }).catch(function () { b.disabled = false; });
    }
  });

  // The skip link's "#main" would be read as a route and open the default screen: move focus to main instead.
  document.querySelector(".skip").addEventListener("click", function (e) { e.preventDefault(); main.focus(); });

  window.addEventListener("hashchange", function () {
    state.editLicence = !!state.openLicence; state.openLicence = false; state.editCert = null; state.confirmDelete = false;
    render();
  });

  // ---------- boot ----------
  // Only a 200 (signed in or not) or a 401 (signed out) is an answer. Anything else, like a 500 or a network
  // failure, must not look like "signed out", or a signed-in host would think their account is gone.
  function unreachable(retry) {
    main.innerHTML = '<div role="alert">' + pageHead("We couldn't reach PlainLab") +
      '<div class="notice notice-bad"><p>Your dates are safe. PlainLab didn\'t answer, or your connection dropped. Check your connection, then try again.</p></div>' +
      '<div class="actions"><button class="btn" type="button" data-action="recheck">Try again</button></div></div>';
    var h1 = main.querySelector("h1");
    h1.setAttribute("tabindex", "-1");
    if (retry) h1.focus();
  }
  function checkSession(retry) {
    api("GET", "/session").then(function (d) {
      if (d.status !== 200 || d.ok !== true) { unreachable(retry); return; }
      // Signed out: render() sends the browser to the launcher, except on the screens open to everyone.
      state.session = d.signed_in ? { csrf: d.csrf, email: d.user.email, started: !!d.started } : null;
      render();
    }).catch(function (e) {
      if (e && e.message === "signed_out") return; // api() already sent the host to the launcher
      unreachable(retry);
    });
  }
  checkSession();
})();
