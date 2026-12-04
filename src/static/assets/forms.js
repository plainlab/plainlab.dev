/* Waitlist forms (form.js-waitlist). Without JavaScript the form posts normally and the server
   redirects to /thanks/, or back here to #waitlist-invalid or #waitlist-rate (shown by CSS :target). With JavaScript: checks the fields in the
   browser, adds the referrer and UTM tags, posts JSON and shows the result in the form (a form's data-ok attribute replaces the default thank-you text). No cookies,
   no storage, no third parties. */
(function () {
  "use strict";
  var EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i; // same as server/waitlist.ts
  var MSG = {
    email: "Enter an email address, like name@example.co.uk.",
    consent: "Tick the box so we can email you about this project.",
    fix: "Please fix the highlighted fields.",
    ok: "Thanks, you're on the list. We'll email you when there's news. You can unsubscribe at any time.",
    rate: "Too many sign-ups from your connection. Please wait 10 minutes and try again.",
    fail: "Something went wrong and your details weren't sent. Please try again, or email hi@plainlab.dev.",
  };

  function status(form, kind, text) {
    var el = form.querySelector(".status");
    el.className = "status " + kind;
    el.textContent = text;
    el.hidden = !text;
    return el;
  }

  function clear(form) {
    form.querySelectorAll(".err").forEach(function (n) { n.remove(); });
    form.querySelectorAll("[aria-invalid]").forEach(function (f) {
      f.removeAttribute("aria-invalid");
      f.removeAttribute("aria-describedby");
    });
    form.querySelectorAll(".nojs-msg").forEach(function (n) { n.hidden = true; });
    status(form, "", "");
  }

  function mark(form, errors) {
    var first = null;
    Object.keys(errors).forEach(function (name) {
      var field = form.querySelector('[name="' + name + '"]:not([type="hidden"])');
      if (!field) return;
      var msg = document.createElement("span");
      msg.className = "err";
      msg.id = field.id + "-err";
      msg.textContent = errors[name];
      field.setAttribute("aria-invalid", "true");
      field.setAttribute("aria-describedby", msg.id);
      field.closest(".field, .check").appendChild(msg);
      if (!first) first = field;
    });
    status(form, "bad", MSG.fix);
    if (first) first.focus();
  }

  var params = new URLSearchParams(location.search);

  document.querySelectorAll("form.js-waitlist").forEach(function (form) {
    // Without JavaScript the browser checks the required fields; with it, this script does.
    form.noValidate = true;
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      clear(form);
      var errors = {};
      if (!EMAIL_RE.test(form.elements.email.value.trim())) errors.email = MSG.email;
      if (!form.elements.consent.checked) errors.consent = MSG.consent;
      if (Object.keys(errors).length) return mark(form, errors);

      var body = {};
      new FormData(form).forEach(function (v, k) { if (typeof v === "string") body[k] = v; });
      if (document.referrer) body.referrer = document.referrer;
      ["utm_source", "utm_medium", "utm_campaign"].forEach(function (k) { if (params.get(k)) body[k] = params.get(k); });

      var button = form.querySelector('[type="submit"]');
      button.disabled = true;
      fetch(form.action, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(body),
      })
        .then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (d) { d.status = r.status; return d; });
        })
        .then(function (d) {
          if (d.ok) {
            Array.prototype.forEach.call(form.children, function (c) { if (!c.classList.contains("status")) c.hidden = true; });
            var el = status(form, "ok", form.getAttribute("data-ok") || MSG.ok);
            el.tabIndex = -1;
            el.focus();
          } else if (d.status === 429) {
            status(form, "bad", MSG.rate);
          } else if (d.status === 400 && d.errors) {
            mark(form, d.errors);
          } else {
            status(form, "bad", MSG.fail);
          }
        })
        .catch(function () { status(form, "bad", MSG.fail); })
        .finally(function () { button.disabled = false; });
    });
  });
})();
