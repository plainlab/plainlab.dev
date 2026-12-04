/* app.plainlab.dev/: sign in (Google, or a code by email), then the list of apps with each one's plan
   and a Start or Open button. Talks to /api (functions/api) and to each app's /<app>/api/start. */
(function () {
  "use strict";
  var $ = function (id) { return document.getElementById(id); };
  var params = new URLSearchParams(location.search);
  var next = safeNext(params.get("next"));
  var csrf = "";
  var email = "";

  var ERRORS = {
    google_cancelled: "Google sign-in was cancelled. Try again, or get a code by email.",
    google_off: "Google sign-in isn't available here yet. Get a code by email instead.",
    email_unverified: "Google hasn't verified that email address, so we can't use it to sign in. Get a code by email instead.",
    no_email: "Google didn't share an email address, so we can't sign you in with it. Get a code by email instead.",
    state: "That sign-in took too long or was started in another browser. Try again.",
  };
  var GENERIC = "Google sign-in didn't work. Try again, or get a code by email.";

  // Same rule as the server (src/accounts/api.ts safeNext): the launcher or one of the apps.
  function safeNext(v) {
    if (!v || v.length > 300) return "/";
    if (!/^\/(?:(?:rra|short-lets|cbam)(?:\/[A-Za-z0-9/_.~=&?%#-]*)?)?(?:\?[A-Za-z0-9_.~=&%-]*)?$/.test(v)) return "/";
    if (v.indexOf("//") >= 0 || v.indexOf("/..") >= 0 || v.indexOf("\\") >= 0) return "/";
    return v;
  }

  function api(method, path, body, headers) {
    var h = Object.assign({ accept: "application/json" }, headers || {});
    if (body !== undefined) h["content-type"] = "application/json";
    if (csrf && method !== "GET") h["x-csrf-token"] = csrf;
    return fetch(path, { method: method, headers: h, body: body === undefined ? undefined : JSON.stringify(body), credentials: "same-origin" })
      .then(function (res) { return res.json().catch(function () { return {}; }).then(function (data) { return { status: res.status, data: data }; }); });
  }

  function show(el, text) { el.textContent = text; el.hidden = !text; }
  function fieldError(input, text) {
    var err = $(input.id + "-err");
    err.textContent = text || "";
    if (text) { input.setAttribute("aria-invalid", "true"); input.focus(); } else input.removeAttribute("aria-invalid");
  }
  function busy(form, on) { Array.prototype.forEach.call(form.querySelectorAll("button"), function (b) { b.disabled = on; }); }

  function signedOut(me) {
    $("home").hidden = true;
    $("signin").hidden = false;
    $("google").href = "/auth/google/start" + (next !== "/" ? "?next=" + encodeURIComponent(next) : "");
    if (me && me.google === false) $("google").parentNode.hidden = true;
    var code = params.get("error");
    if (code) show($("signin-error"), ERRORS[code] || GENERIC);
  }

  function statusText(a) {
    if (!a.started) return "Not started yet.";
    if (a.phase === "paid") return "Paid plan" + (a.plan ? ": " + a.plan : "") + ".";
    if (a.phase === "trial") return "Free trial: day " + a.trial_day + " of " + a.trial_days + ".";
    if (a.id === "cbam") return "Free period over: your records are read-only until you choose a plan.";
    return "Free plan.";
  }

  function signedIn(me) {
    if (next !== "/") { location.replace(next); return; }
    csrf = me.csrf;
    $("signin").hidden = true;
    $("home").hidden = false;
    $("who").textContent = me.user.name ? me.user.name + " (" + me.user.email + ")" : me.user.email;
    api("GET", "/api/apps").then(function (r) {
      if (r.status !== 200) { show($("home-error"), "We couldn't load your apps. Reload the page to try again."); return; }
      r.data.apps.forEach(function (a) {
        var li = document.querySelector('[data-app="' + a.id + '"]');
        if (!li) return;
        li.querySelector("[data-status]").textContent = statusText(a);
        li.querySelector("[data-open]").hidden = !a.started;
        li.querySelector("[data-start]").hidden = a.started;
      });
    });
  }

  function start(li, button) {
    button.disabled = true;
    var path = li.getAttribute("data-path");
    api("POST", path + "api/start", { terms: true }).then(function (r) {
      if (r.status === 200 || r.status === 201) { location.assign(path); return; }
      button.disabled = false;
      show($("home-error"), r.status === 401 ? "You've been signed out. Sign in again." : "That app didn't start. Try again in a moment.");
      if (r.status === 401) signedOut();
    });
  }

  $("email-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var form = e.target;
    var input = $("email");
    email = input.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { fieldError(input, "Enter an email address, like name@example.co.uk."); return; }
    fieldError(input, "");
    busy(form, true);
    api("POST", "/api/auth/email/start", { email: email }).then(function (r) {
      busy(form, false);
      if (r.status === 200) {
        form.hidden = true;
        $("code-form").hidden = false;
        $("code-sent").textContent = r.data.message;
        $("code").focus();
      } else if (r.data.errors && r.data.errors.email) fieldError(input, r.data.errors.email);
      else fieldError(input, r.data.message || "Something went wrong. Try again.");
    });
  });

  $("code-form").addEventListener("submit", function (e) {
    e.preventDefault();
    var form = e.target;
    var input = $("code");
    var code = input.value.replace(/\s+/g, "");
    if (!/^\d{6}$/.test(code)) { fieldError(input, "Enter the six-digit code from the email."); return; }
    fieldError(input, "");
    busy(form, true);
    api("POST", "/api/auth/email/verify", { email: email, code: code, next: next }).then(function (r) {
      if (r.status === 200) { location.assign(r.data.next || "/"); return; }
      busy(form, false);
      fieldError(input, (r.data.errors && r.data.errors.code) || r.data.message || "Something went wrong. Try again.");
    });
  });

  $("code-back").addEventListener("click", function () {
    $("code-form").hidden = true;
    $("email-form").hidden = false;
    $("code").value = "";
    $("email").focus();
  });

  document.addEventListener("click", function (e) {
    var b = e.target.closest && e.target.closest("[data-start]");
    if (b) start(b.closest("[data-app]"), b);
  });

  function signOut(everywhere) {
    api("POST", "/api/auth/signout", everywhere ? { everywhere: true } : {}).then(function () {
      csrf = "";
      history.replaceState(null, "", "/");
      params = new URLSearchParams();
      signedOut();
      show($("signin-error"), "");
      $("signin-h").focus();
    });
  }
  $("signout").addEventListener("click", function () { signOut(false); });
  $("signout-all").addEventListener("click", function () { signOut(true); });
  $("signin-h").tabIndex = -1;

  api("GET", "/api/me").then(function (r) {
    if (r.data.signed_in) signedIn(r.data);
    else signedOut(r.data);
  }, function () { signedOut(); });
})();
