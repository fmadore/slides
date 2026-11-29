  /* ---- stepped diagrams and two-state toggles (#35) --------------------------
     Two widgets decks had been writing in their own <script>: a figure that
     builds stage by stage as the presenter advances, and a pair of buttons that
     swap what a panel shows. Both are declarative: markup only, no deck script.

     STEPPER — <div data-stepper> … <g data-step="2"> … </div>
       Every [data-step="n"] inside is hidden until the stage reaches step n.
       The engine adds one empty fragment per step to the figure, so the deck's
       own → / ← (and a presenter remote) drive it, and it shares the slide's
       fragment order with anything else that steps in. Parts with
       data-step="0" (or none) are always shown. The stepper carries the
       current step as data-at, for CSS that keys a later state off it
       ([data-at="4"] .verdict). A jump of more than one step (arriving on the
       slide, the overview, a link) applies without transitions. Print, the
       scroll view and the reading edition show the figure complete.

     TOGGLE — <div data-toggle> <button data-mode="a">…</button>
                                <button data-mode="b">…</button>
                                <div data-panel="a">…</div> <div data-panel="b">…</div>
       A click on a button shows the panels of its mode and hides the rest; the
       pressed button carries aria-pressed. The first button's mode is shown on
       load, or the one named by data-toggle="b". Print shows that initial
       mode; the reading edition (no script, no buttons) lists every panel, so
       author the panels without a hidden attribute. ------------------------- */
  function wholeView() {
    var view = PARAMS.get("view") || "";
    return PRINT || /^(print|scroll|reader)$/.test(view) ||
      (typeof Reveal.isScrollView === "function" && Reveal.isScrollView()) ||
      !!document.querySelector(".reveal-scroll");
  }
  function initSteppers() {
    Array.prototype.forEach.call(document.querySelectorAll("[data-stepper]"), function (stepper) {
      var parts = Array.prototype.slice.call(stepper.querySelectorAll("[data-step]"));
      var last = parts.reduce(function (max, part) { return Math.max(max, parseInt(part.getAttribute("data-step"), 10) || 0); }, 0);
      var slide = leafSlideFor(stepper);
      if (!slide || !last) return;
      var cues = [];
      for (var i = 0; i < last; i++) {
        var cue = document.createElement("span");
        cue.className = "fragment stepper-cue";
        cue.setAttribute("aria-hidden", "true");
        stepper.appendChild(cue);
        cues.push(cue);
      }
      // Starting two steps away makes the first sync a jump: later stages are
      // hidden on load without a visible fade-out.
      var at = -2;
      function show(step) {
        var jump = Math.abs(step - at) > 1;
        at = step;
        if (jump) stepper.classList.add("stepper-instant");
        stepper.setAttribute("data-at", String(at));
        parts.forEach(function (part) {
          part.classList.toggle("step-off", (parseInt(part.getAttribute("data-step"), 10) || 0) > at);
        });
        if (jump) {
          void stepper.offsetHeight;
          requestAnimationFrame(function () { stepper.classList.remove("stepper-instant"); });
        }
      }
      function sync() {
        show(wholeView() ? last : cues.filter(function (cue) { return cue.classList.contains("visible"); }).length);
      }
      ["ready", "pdf-ready", "slidechanged", "fragmentshown", "fragmenthidden"].forEach(function (e) { Reveal.on(e, sync); });
      sync();
    });
  }
  function initToggles() {
    var toggles = document.querySelectorAll("[data-toggle]");
    if (!toggles.length) return;
    function setMode(toggle, mode) {
      toggle.setAttribute("data-mode", mode);
      Array.prototype.forEach.call(toggle.querySelectorAll("button[data-mode]"), function (button) {
        button.setAttribute("aria-pressed", String(button.getAttribute("data-mode") === mode));
      });
      Array.prototype.forEach.call(toggle.querySelectorAll("[data-panel]"), function (panel) {
        panel.hidden = panel.getAttribute("data-panel") !== mode;
      });
      refitAfterLoad(toggle);   // the other panel may be taller
    }
    Array.prototype.forEach.call(toggles, function (toggle) {
      var first = toggle.querySelector("button[data-mode]");
      var mode = toggle.getAttribute("data-toggle") || (first && first.getAttribute("data-mode"));
      Array.prototype.forEach.call(toggle.querySelectorAll("button[data-mode]"), function (button) {
        if (!button.hasAttribute("type")) button.type = "button";
      });
      if (mode) setMode(toggle, mode);
    });
    // Space and Enter on a focused toggle press it; they must not also reach
    // reveal's document listener and advance the deck. Stopped in the capture
    // phase, the button's own activation still runs.
    document.addEventListener("keydown", function (event) {
      if ((event.key === " " || event.key === "Enter") && event.target.closest &&
          event.target.closest("[data-toggle] button[data-mode]")) event.stopPropagation();
    }, true);
    document.addEventListener("click", function (event) {
      var button = event.target.closest && event.target.closest("[data-toggle] button[data-mode]");
      if (!button) return;
      setMode(button.closest("[data-toggle]"), button.getAttribute("data-mode"));
    });
  }
