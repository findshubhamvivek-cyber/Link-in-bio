(function () {
  var d = document;
  var dlg = d.querySelector("[data-ll-chat-dialog]");
  var fab = d.querySelector("[data-ll-chat-open]");
  if (!dlg || !fab || dlg.hasAttribute("data-ll-chat-ready")) return;
  dlg.setAttribute("data-ll-chat-ready", "1");

  var pid = dlg.getAttribute("data-ll-chat-pid") || "";
  var maxHistAttr = Number(dlg.getAttribute("data-ll-chat-max-hist") || "12");
  var maxHistMsgs = Number.isFinite(maxHistAttr) && maxHistAttr >= 2 ? Math.floor(maxHistAttr) : 12;
  var log = dlg.querySelector("[data-ll-chat-log]");
  var form = dlg.querySelector("[data-ll-chat-form]");
  var inp = dlg.querySelector("[data-ll-chat-input]");
  var btn = dlg.querySelector("[data-ll-chat-send]");
  var err = dlg.querySelector("[data-ll-chat-err]");
  var hist = [];
  var tsLoaded = false;

  function loadTurnstile() {
    if (tsLoaded) return;
    var src = dlg.getAttribute("data-ll-ts-src");
    if (!src) return;
    tsLoaded = true;
    var sc = d.createElement("script");
    sc.src = src;
    sc.async = true;
    sc.defer = true;
    d.head.appendChild(sc);
  }

  function addMessage(role, text) {
    var msg = d.createElement("div");
    msg.className = "ll-chat-msg " + (role === "user" ? "ll-chat-msg-usr" : "ll-chat-msg-bot");
    msg.textContent = text;
    if (log) {
      log.appendChild(msg);
      log.scrollTop = log.scrollHeight;
    }
    return msg;
  }

  function openDialog() {
    loadTurnstile();
    if (dlg.showModal) {
      try {
        dlg.showModal();
      } catch {
        dlg.setAttribute("open", "");
      }
    } else {
      dlg.setAttribute("open", "");
    }
    if (inp) inp.focus();
  }

  function closeDialog() {
    if (dlg.close) {
      try {
        dlg.close();
      } catch {
        dlg.removeAttribute("open");
      }
    } else {
      dlg.removeAttribute("open");
    }
  }

  fab.addEventListener("click", openDialog);

  dlg.addEventListener("click", function (e) {
    var target = e.target;
    if (target === dlg || (target && target.closest && target.closest("[data-ll-chat-close]"))) {
      closeDialog();
      return;
    }
    var chip = target && target.closest && target.closest("[data-ll-chat-chip]");
    if (chip && inp) {
      inp.value = chip.textContent || "";
      if (form && form.requestSubmit) {
        form.requestSubmit();
      }
    }
  });

  if (form) {
    form.addEventListener("submit", function (e) {
      e.preventDefault();
      var message = ((inp && inp.value) || "").trim();
      if (!message || !pid) return;
      if (err) err.textContent = "";
      addMessage("user", message);
      if (inp) inp.value = "";
      if (btn) btn.disabled = true;

      var fd = new FormData(form);
      var hp = String(fd.get("_hp") || "");
      var ts = String(fd.get("cf-turnstile-response") || "");
      var pending = addMessage("assistant", "Thinking...");

      fetch("/api/public/chat/" + encodeURIComponent(pid), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: message,
          history: hist.slice(-maxHistMsgs),
          _hp: hp,
          turnstileToken: ts || undefined,
        }),
      })
        .then(function (r) {
          return r
            .json()
            .catch(function () {
              return {};
            })
            .then(function (j) {
              return { ok: r.ok, j: j };
            });
        })
        .then(function (res) {
          if (!res.ok || !res.j.reply) {
            pending.remove();
            if (err) err.textContent = (res.j && res.j.error) || "Assistant unavailable.";
            return;
          }
          pending.textContent = res.j.reply;
          hist.push(
            { role: "user", content: message },
            { role: "assistant", content: res.j.reply }
          );
          if (hist.length > maxHistMsgs) hist = hist.slice(-maxHistMsgs);
        })
        .catch(function () {
          pending.remove();
          if (err) err.textContent = "Network error. Please retry.";
        })
        .finally(function () {
          if (btn) btn.disabled = false;
          if (window.turnstile && typeof window.turnstile.reset === "function") {
            try {
              window.turnstile.reset();
            } catch {
              // Ignore widget reset errors if widget is not yet mounted
            }
          }
        });
    });
  }

  // Loaded lazily on first click of Ask AI -> open immediately
  openDialog();
})();
