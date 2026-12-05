// The waitlist form on generated pages. The only JavaScript these pages run.
// It posts the phone number to the Billett app (the same endpoint as the landing page), plus
// `source`, so the app can tell where a sign-up came from (see signupSource).
// No keys or tokens live in this file.
(function () {
  "use strict";

  function digits(v) { return v.replace(/\D/g, ""); }
  function validPhone(v) { var d = digits(v); return d.length === 10 || (d.length === 11 && d[0] === "1"); }
  function toE164(v) { var d = digits(v); return "+" + (d.length === 10 ? "1" + d : d); }
  function formatPhone(v) {
    var d = digits(v);
    if (d.length === 11 && d[0] === "1") d = d.slice(1);
    d = d.slice(0, 10);
    if (d.length > 6) return "(" + d.slice(0, 3) + ") " + d.slice(3, 6) + "-" + d.slice(6);
    if (d.length > 3) return "(" + d.slice(0, 3) + ") " + d.slice(3);
    return d;
  }

  // This page's path, plus the ?k= keyword when the link carried one (a reel's QR code, say):
  // "/teams/golden-state-warriors/?k=reel3". Only k is kept, and only a plain keyword (letters,
  // digits, - and _, up to 40), so nothing else in the URL ever leaves the page.
  function signupSource(loc) {
    var k = new URLSearchParams(loc.search).get("k");
    return loc.pathname + (k && /^[A-Za-z0-9_-]{1,40}$/.test(k) ? "?k=" + k : "");
  }

  function setUp(form) {
    var endpoint = form.getAttribute("data-endpoint");
    var pill = form.querySelector(".pill");
    var field = form.querySelector("input[type=tel]");
    var send = form.querySelector("button[type=submit]");
    var note = form.querySelector(".join-note");
    if (!endpoint || !pill || !field || !send || !note) return;
    var sending = false;
    var done = false;

    // The note is an aria-live region that is always in the page, so screen readers hear it.
    function say(msg) { note.textContent = msg || ""; }
    function refresh() { send.disabled = sending || done || !validPhone(field.value); }

    field.addEventListener("input", function () {
      field.value = formatPhone(field.value);
      field.removeAttribute("aria-invalid");
      refresh();
    });

    form.addEventListener("submit", function (e) {
      e.preventDefault();
      if (send.disabled) return;
      sending = true;
      refresh();
      say("");
      var status = 0;
      fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: toE164(field.value), source: signupSource(window.location) })
      })
        .then(function (res) { status = res.status; return res.json().catch(function () { return null; }); })
        .catch(function () { status = 0; return null; })
        .then(function (data) {
          sending = false;
          var result = status === 200 && data ? data.status : null;
          if (result === "added" || result === "already_on_waitlist") {
            done = true;
            field.value = "";
            // Read-only, not disabled: focus stays on the field instead of dropping to the page.
            field.readOnly = true;
            field.placeholder = result === "already_on_waitlist" ? "Already on the waitlist ✓" : "You're on the waitlist ✓";
            pill.classList.add("done");
            refresh();
            // The send button is hidden once done; keep keyboard focus in the form.
            if (document.activeElement === send || document.activeElement === document.body) field.focus();
            say(result === "already_on_waitlist" ? "You're already on the waitlist." : "You're on the waitlist.");
            return;
          }
          refresh();
          if (status === 400 && data && data.error === "invalid_phone") {
            field.value = "";
            field.setAttribute("aria-invalid", "true");
            refresh();
            field.focus();
            say("Hmm, that number didn't look right. Mind typing it again?");
          } else if (status === 429) {
            say("Lots of sign-ups right now. Give it a minute, then tap the arrow again.");
          } else {
            say("Hmm, that didn't go through. Tap the arrow to try again.");
          }
        });
    });

    refresh();
  }

  var forms = document.querySelectorAll("form[data-waitlist]");
  for (var i = 0; i < forms.length; i++) setUp(forms[i]);
})();
