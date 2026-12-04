/* app.plainlab.dev/: sign in (Google, or a code by email), then one row per app with its plan and an
   Open or Start button. Talks to /api (functions/api) and to each app's /<app>/api/start. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.search);
  var next = safeNext(params.get("next"));
  var csrf = "";
  var email = "";

  var ERRORS = {
    google_cancelled: "Google sign-in didn't finish. Nothing was changed. Try again, or use an email code.",
    google_off: "Google sign-in isn't available here yet. Use an email code instead.",
    email_unverified: "Google hasn't verified that email address, so we can't use it to sign in. Use an email code instead.",
    no_email: "Google didn't share an email address, so we can't sign you in with it. Use an email code instead.",
    state: "That sign-in took too long or was started in another browser. Nothing was changed. Try again.",
  };
  var GENERIC = "Google sign-in didn't finish. Nothing was changed. Try again, or use an email code.";
  var DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

  // Same rule as the server (src/accounts/api.ts safeNext): the launcher or one of the apps.
  function safeNext(v) {
    if (!v || v.length > 300) return "/";
    if (!/^\/(?:(?:rra|short-lets|cbam)(?:\/[A-Za-z0-9/_.~=&?%#-]*)?)?(?:\?[A-Za-z0-9_.~=&%-]*)?$/.test(v)) return "/";
    if (v.indexOf("//") >= 0 || v.indexOf("/..") >= 0 || v.indexOf("\\") >= 0) return "/";
    return v;
  }

  function api(method, path, body) {
    var h = { accept: "application/json" };
    if (body !== undefined) h["content-type"] = "application/json";
    if (csrf && method !== "GET") h["x-csrf-token"] = csrf;
    return fetch(path, { method: method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), credentials: "same-origin" })
      .then(function (res) { return res.json().catch(function () { return {}; }).then(function (data) { return { status: res.status, data: data }; }); })
      .catch(function () { return { status: 0, data: { message: "We couldn't reach PlainLab. Check your connection, then try again." } }; });
  }

  function show(el, text) { el.textContent = text; el.hidden = !text; }
  function fieldError(input, text) {
    var err = $(input.id + "-err");
    show(err, text || "");
    if (text) { input.setAttribute("aria-invalid", "true"); input.focus(); } else input.removeAttribute("aria-invalid");
  }
  function busy(form, on, label) {
    Array.prototype.forEach.call(form.querySelectorAll("button[type=submit]"), function (b) {
      if (on) { b.dataset.label = b.textContent; b.textContent = label; } else if (b.dataset.label) b.textContent = b.dataset.label;
      b.disabled = on;
    });
  }
  function rows() { return Array.prototype.slice.call(document.querySelectorAll("[data-app]")); }

  function signedOut(me) {
    document.title = "Sign in · PlainLab";
    $("signin").hidden = false;
    $("main").classList.remove("gate-single");
    $("who-bar").hidden = true;
    $("home-terms").hidden = true;
    $("home-error").hidden = true;
    $("apps").removeAttribute("aria-busy");
    rows().forEach(function (li) { li.querySelector("[data-state]").hidden = true; });
    setHomeHeading("h2", "Your PlainLab apps", "Each app is a small, focused tool. One sign-in opens all of them, and each has its own free trial.");
    $("google").href = "/auth/google/start" + (next !== "/" ? "?next=" + encodeURIComponent(next) : "");
    if (me && me.google === false) $("google-wrap").hidden = true;
    var code = params.get("error");
    if (code) show($("signin-error"), ERRORS[code] || GENERIC);
  }

  // The page has one h1: the sign-in card's when signed out, "Your apps" when signed in.
  function setHomeHeading(tag, text, lede) {
    var old = $("home-h");
    if (old.tagName.toLowerCase() !== tag) {
      var h = document.createElement(tag);
      h.id = "home-h";
      h.className = "gate-h";
      h.tabIndex = -1;
      old.parentNode.replaceChild(h, old);
      old = h;
      // App names sit one level below it: h3 under "Your PlainLab apps" (h2), h2 under "Your apps" (h1) (QA L4).
      var sub = tag === "h1" ? "h2" : "h3";
      Array.prototype.forEach.call(document.querySelectorAll(".app-name"), function (n) {
        var m = document.createElement(sub);
        m.className = n.className;
        while (n.firstChild) m.appendChild(n.firstChild);
        n.parentNode.replaceChild(m, n);
      });
    }
    old.textContent = text;
    show($("home-lede"), lede);
  }

  // Badge class and words for an app's plan. Status is a mark and words, never colour alone.
  function plan(a) {
    if (!a.started) return ["badge-neutral", "Not started"];
    if (a.phase === "paid") return ["badge-ok badge-done", a.plan ? "Paid, " + a.plan : "Paid plan"];
    if (a.phase === "trial") {
      // Days left counts today, as each app's own trial note does: day 1 of 14 is "14 days left".
      var left = Math.max(1, (a.trial_days || 0) - (a.trial_day || 0) + 1);
      var ends = a.trial_ends_on ? ", ends " + DATE.format(new Date(a.trial_ends_on + "T12:00:00Z")) : "";
      return ["badge-warn", left === 1 ? "Trial, last day" : "Trial, " + left + " days left" + (left <= 3 ? ends : "")];
    }
    if (a.id === "cbam") return ["badge-bad", "Read-only, choose a plan"];
    return ["badge-info", "Free plan"];
  }

  function loading(on) {
    if (on) $("apps").setAttribute("aria-busy", "true");
    else $("apps").removeAttribute("aria-busy");
    rows().forEach(function (li) {
      var state = li.querySelector("[data-state]");
      var badge = li.querySelector("[data-status]");
      state.hidden = false;
      badge.className = on ? "skel sk-60" : "badge";
      if (on) { badge.textContent = ""; li.querySelector("[data-open]").hidden = true; li.querySelector("[data-start]").hidden = true; }
    });
  }

  function loadApps() {
    $("home-error").hidden = true;
    loading(true);
    api("GET", "/api/apps").then(function (r) {
      loading(false);
      if (r.status === 401) { signedOut(); return; }
      if (r.status !== 200 || !r.data.apps) {
        rows().forEach(function (li) { li.querySelector("[data-state]").hidden = true; });
        $("home-error").hidden = false;
        return;
      }
      r.data.apps.forEach(function (a) {
        var li = document.querySelector('[data-app="' + a.id + '"]');
        if (!li) return;
        var p = plan(a);
        var badge = li.querySelector("[data-status]");
        badge.className = "badge " + p[0];
        badge.textContent = p[1];
        li.querySelector("[data-open]").hidden = !a.started;
        li.querySelector("[data-start]").hidden = a.started;
      });
    });
  }

  function signedIn(me) {
    if (next !== "/") { location.replace(next); return; }
    csrf = me.csrf;
    document.title = "Your apps · PlainLab";
    $("signin").hidden = true;
    $("main").classList.add("gate-single");
    $("who-bar").hidden = false;
    $("home-terms").hidden = false;
    $("who-name").textContent = me.user.name || me.user.email;
    $("who-email").textContent = me.user.name ? me.user.email : "";
    setHomeHeading("h1", "Your apps", "");
    loadApps();
  }

  function start(li, button) {
    button.disabled = true;
    button.textContent = "Starting…";
    var path = li.getAttribute("data-path");
    api("POST", path + "api/start", { terms: true }).then(function (r) {
      if (r.status === 200 || r.status === 201) { location.assign(path); return; }
      button.disabled = false;
      button.textContent = "Start free with " + li.querySelector(".app-name").textContent;
      if (r.status === 401) { signedOut(); show($("signin-error"), "You've been signed out. Sign in again to start the app."); return; }
      $("home-error").firstElementChild.textContent = "That app didn't start. Nothing was changed. Try again in a moment.";
      $("home-error").hidden = false;
    });
  }

  function sendCode(form, then) {
    busy(form, true, "Sending…");
    return api("POST", "/api/auth/email/start", { email: email }).then(function (r) {
      busy(form, false);
      then(r);
    });
  }

  $("email-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var form = e.target;
    var input = $("email");
    email = input.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { fieldError(input, "Enter an email address, like name@example.co.uk."); return; }
    fieldError(input, "");
    sendCode(form, function (r) {
      if (r.status === 200) {
        $("email-step").hidden = true;
        $("code-step").hidden = false;
        $("code-sent").textContent = r.data.message;
        $("code").value = "";
        fieldError($("code"), "");
        $("code").focus();
      } else if (r.data.errors && r.data.errors.email) fieldError(input, r.data.errors.email);
      else fieldError(input, r.data.message || "Something went wrong. Try again.");
    });
  });

  // People paste codes with spaces or dashes; keep the digits.
  $("code").addEventListener("input", function (e) {
    var digits = e.target.value.replace(/\D+/g, "").slice(0, 6);
    if (digits !== e.target.value) e.target.value = digits;
  });

  $("code-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var form = e.target;
    var input = $("code");
    var code = input.value.replace(/\D+/g, "");
    if (!/^\d{6}$/.test(code)) { fieldError(input, "Enter the six-digit code from the email."); return; }
    fieldError(input, "");
    busy(form, true, "Signing in…");
    api("POST", "/api/auth/email/verify", { email: email, code: code, next: next }).then(function (r) {
      if (r.status === 200) { location.assign(r.data.next || "/"); return; }
      busy(form, false);
      fieldError(input, (r.data.errors && r.data.errors.code) || r.data.message || "Something went wrong. Try again.");
    });
  });

  $("code-back").addEventListener("click", function () {
    $("code-step").hidden = true;
    $("email-step").hidden = false;
    $("email").focus();
  });

  $("code-resend").addEventListener("click", function () {
    sendCode($("code-form"), function (r) {
      $("code").value = "";
      if (r.status === 200) { fieldError($("code"), ""); $("code-sent").textContent = "We've sent a new code to " + email + ". Use the newest one. It works for 10 minutes."; $("code").focus(); }
      else fieldError($("code"), r.data.message || "We couldn't send a new code. Try again in a moment.");
    });
  });

  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-start]");
    if (b) start(b.closest("[data-app]"), b);
  });
  $("home-retry").addEventListener("click", loadApps);

  function signOut(everywhere) {
    api("POST", "/api/auth/signout", everywhere ? { everywhere: true } : {}).then(function () {
      csrf = "";
      history.replaceState(null, "", "/");
      params = new URLSearchParams();
      signedOut();
      $("code-step").hidden = true;
      $("email-step").hidden = false;
      show($("signin-error"), "");
      $("signin-h").focus();
    });
  }
  $("signout").addEventListener("click", function () { signOut(false); });
  $("signout-all").addEventListener("click", function () { signOut(true); });

  api("GET", "/api/me").then(function (r) {
    if (r.data.signed_in) signedIn(r.data);
    else signedOut(r.data);
  });
})();
