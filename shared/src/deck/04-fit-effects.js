  /* ---- auto-fit: scale a slide's content down ONLY if it overflows the safe
     area (gold-rule clearance on hero slides; footer reserve below). Slides that
     already fit are never touched; an overflowing one is wrapped in an absolutely
     placed .fit box and scaled to fit. Runs once per slide, after webfonts settle
     so the measurement is real — and again (forced) when delayed content such as
     an image or a file embed resolves and changes the slide's height.

     Fitting is VISIBLE, not silent: every fitted slide carries data-fit with the
     applied scale; a scale below FIT_WARN logs a warning; below FIT_FAIL the
     slide is stamped data-fit-fail (a validation failure) unless the author
     explicitly allows it with a data-fit-allow attribute on the <section>.
     ?no-fit / ?audit disables fitting entirely so raw overflow can be seen. --- */
  var FIT_WARN = 0.95, FIT_FAIL = 0.90;
  var fitReady = !(document.fonts && document.fonts.ready);
  var FIT_SEEN = new WeakMap();
  /* Layouts that centre content vertically: their .fit box spans the whole safe
     area and keeps the content centred while it scales. */
  var CENTERED = ["cover", "section", "statement", "closing", "metric", "center", "balance"];
  function unwrapFit(sec) {
    var fit = sec.querySelector(":scope > .fit");
    if (!fit) return;
    while (fit.firstChild) sec.insertBefore(fit.firstChild, fit);
    sec.removeChild(fit);
    sec.removeAttribute("data-fit");
    sec.removeAttribute("data-fit-fail");
  }
  function fitSlide(sec, force) {
    if (!sec || !fitReady || NO_FIT) return;
    var cs = getComputedStyle(sec);
    var rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    // The narrow chrome changes the slide's padding and footer reserve. Cache
    // the safe area's geometry, not just the slide: a rotation must not leave
    // an old fit in place, or leave a previously fitting slide overflowing.
    var geometry = [sec.clientWidth, sec.clientHeight, cs.paddingTop, cs.paddingBottom,
      cs.paddingLeft, cs.paddingRight, rem].join("|");
    if (!force && FIT_SEEN.get(sec) === geometry) return;
    unwrapFit(sec);
    var padT = parseFloat(cs.paddingTop) || 0, padB = parseFloat(cs.paddingBottom) || 0;
    var padL = parseFloat(cs.paddingLeft) || 0, padR = parseFloat(cs.paddingRight) || 0;
    var hasRule = sec.classList.contains("section") || sec.classList.contains("closing");  // gold plate-rule at top
    var clearance = hasRule ? 1.8 * rem : 0;   // breathing room below the gold plate-rule
    var kids = [].slice.call(sec.children).filter(function (c) {
      if (c.nodeName === "ASIDE" || (c.classList && c.classList.contains("fit")) || c.offsetParent === null) return false;
      var pos = getComputedStyle(c).position;   // leave absolutely-placed decor (QR, media fill) in place
      return pos !== "absolute" && pos !== "fixed";
    });
    if (!kids.length) { FIT_SEEN.set(sec, geometry); return; }
    var topMost = Infinity, topMargin = 0, botMost = -Infinity, leftMost = Infinity, rightMost = -Infinity;
    kids.forEach(function (c) {
      if (c.offsetTop < topMost) { topMost = c.offsetTop; topMargin = Math.max(0, parseFloat(getComputedStyle(c).marginTop) || 0); }
      botMost = Math.max(botMost, c.offsetTop + c.offsetHeight);
      leftMost = Math.min(leftMost, c.offsetLeft);
      rightMost = Math.max(rightMost, c.offsetLeft + c.offsetWidth);
    });
    // The space a slide needs runs from its top child's margin edge, not its
    // border edge: that margin sits inside the safe area too (#40).
    var H = botMost - topMost + topMargin, W = rightMost - leftMost;
    var boxTop = padT + clearance;
    var safeH = sec.clientHeight - boxTop - padB;
    var safeW = sec.clientWidth - padL - padR;
    var needFit = (H > safeH + 3) || (W > safeW + 3) || (hasRule && topMost < boxTop - 3);
    if (needFit && safeH > 40 && H > 0) {
      var centered = CENTERED.some(function (c) { return sec.classList.contains(c); });
      var fit = document.createElement("div");
      fit.className = "fit";
      while (kids.length) fit.appendChild(kids.shift());
      sec.insertBefore(fit, sec.firstChild);
      // Scale what is actually scaled: inside the flex column the children's
      // margins stop collapsing and the top child's margin is kept, so the
      // wrapper is taller than the block-flow extent measured above. Measure
      // it unscaled, at the safe width, before choosing k. The last child's
      // bottom margin paints nothing, so the extent stops at its border edge.
      fit.style.cssText = "position:absolute;top:" + boxTop + "px;left:" + padL + "px;width:" + safeW +
        "px;margin:0;display:flex;flex-direction:column;";
      [].forEach.call(fit.children, function (c) { H = Math.max(H, c.offsetTop + c.offsetHeight); });
      W = Math.max(W, fit.scrollWidth);
      var k = Math.max(0.55, Math.min(1, safeH / H, W > 0 ? safeW / W : 1));
      if (PRINT) {
        // Transforms apply after print fragmentation: text outside the
        // unscaled page can disappear even when its painted bounds fit.
        // Chromium's layout zoom scales before pagination instead.
        var applyZoom = function (z) {
          var printLeft = padL + (centered ? safeW * (1 - z) / 2 : 0);
          var printTop = boxTop + (centered ? safeH * (1 - z) / 2 : 0);
          fit.style.cssText = "position:absolute;top:" + (printTop / z) + "px;left:" + (printLeft / z) +
            "px;width:" + safeW + "px;margin:0;display:flex;flex-direction:column;zoom:" + z.toFixed(4) + ";" +
            (centered ? "height:" + safeH + "px;justify-content:center;" : "");
        };
        applyZoom(k);
        // Zoom does not scale layout uniformly: Chromium 159 resolves `ch` (and
        // other font-relative lengths) from the rounded zoomed font size, so a
        // line that fit its cap unzoomed can wrap once the zoom lands and the
        // block grows past the extent k was chosen for (#43). Measure what was
        // actually painted and lower k until it fits, a few passes at most.
        for (var pass = 0; pass < 3 && k > 0.55; pass++) {
          var used = paintedExtent(sec, fit, topMargin * k);
          var over = Math.max(used.h / safeH, used.w / safeW);
          if (!(used.h > safeH + 3 || used.w > safeW + 3)) break;
          k = Math.max(0.55, k / over * 0.995);
          applyZoom(k);
        }
      } else fit.style.cssText = "position:absolute;top:" + boxTop + "px;left:" + padL + "px;right:" + padR +
        "px;margin:0;display:flex;flex-direction:column;" +
        (centered
          ? "bottom:" + padB + "px;justify-content:center;transform-origin:center center;"
          : "transform-origin:top left;") +
        "transform:scale(" + k.toFixed(4) + ");";
      sec.setAttribute("data-fit", k.toFixed(3));
      if (k < FIT_FAIL && !sec.hasAttribute("data-fit-allow")) {
        sec.setAttribute("data-fit-fail", k.toFixed(3));
        console.error("deck: slide " + slideRef(sec) + " auto-fitted to ×" + k.toFixed(3) +
          " (below the " + FIT_FAIL + " readability threshold). Trim the slide or add data-fit-allow.");
      } else if (k < FIT_WARN) {
        console.warn("deck: slide " + slideRef(sec) + " auto-fitted to ×" + k.toFixed(3) + " — consider trimming it.");
      }
    }
    FIT_SEEN.set(sec, geometry);
    if (checkModeUpdate) checkModeUpdate();
  }
  /* The painted size of a print-zoomed .fit block, in the slide's own CSS
     pixels: from the top child's margin edge to the furthest child edge.
     getBoundingClientRect already includes the zoom; dividing by the slide's
     own painted scale removes any transform reveal puts on the page. */
  function paintedExtent(sec, fit, topMarginPainted) {
    var s = sec.offsetHeight ? sec.getBoundingClientRect().height / sec.offsetHeight : 1;
    if (!s) s = 1;
    var top = Infinity, bot = -Infinity, left = Infinity, right = -Infinity;
    [].forEach.call(fit.children, function (c) {
      var r = c.getBoundingClientRect();
      if (!r.width && !r.height) return;
      top = Math.min(top, r.top); bot = Math.max(bot, r.bottom);
      left = Math.min(left, r.left); right = Math.max(right, r.right);
    });
    if (top === Infinity) return { h: 0, w: 0 };
    return { h: (bot - top) / s + topMarginPainted, w: (right - left) / s };
  }
  function slideRef(sec) {
    var hSlides = Reveal.getHorizontalSlides ? Reveal.getHorizontalSlides() : [];
    var i = hSlides.indexOf(mainLineSlide(sec));
    var title = sec.querySelector("h1, h2, h3");
    return "#" + (i >= 0 ? i + 1 : "?") + (title ? " (“" + title.textContent.trim().slice(0, 40) + "”)" : "");
  }
  /* Re-fit a slide when late-loading content (images, embeds, iframes) changes
     its measured height after the first pass. */
  function refitAfterLoad(el) {
    var sec = leafSlideFor(el);
    if (!sec || !fitReady) return;
    if ((FIT_SEEN && FIT_SEEN.has(sec)) || sec.querySelector(":scope > .fit")) fitSlide(sec, true);
  }

  /* ---- duotone filters (Move 2): inject the green/navy duotone SVG filters
     once so any deck can drop class="duotone" or a .plate figure and reference
     url(#duo-green) without hand-pasting the filter into every index.html. ---- */
  function injectFilters() {
    if (document.getElementById("duo-green")) return;
    var DESAT = '<feColorMatrix type="matrix" values="0.33 0.34 0.33 0 0  0.33 0.34 0.33 0 0  0.33 0.34 0.33 0 0  0 0 0 1 0"></feColorMatrix>';
    var svg = elem(
      '<svg width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">' +
        '<filter id="duo-green" color-interpolation-filters="sRGB">' + DESAT +
          '<feComponentTransfer><feFuncR type="table" tableValues="0.03 0.93"></feFuncR><feFuncG type="table" tableValues="0.17 0.95"></feFuncG><feFuncB type="table" tableValues="0.12 0.91"></feFuncB></feComponentTransfer>' +
        '</filter>' +
        '<filter id="duo-navy" color-interpolation-filters="sRGB">' + DESAT +
          '<feComponentTransfer><feFuncR type="table" tableValues="0.02 0.90"></feFuncR><feFuncG type="table" tableValues="0.05 0.93"></feFuncG><feFuncB type="table" tableValues="0.20 0.99"></feFuncB></feComponentTransfer>' +
        '</filter>' +
      '</svg>'
    );
    document.body.appendChild(svg);
  }

  /* ---- figures that count (Move 3): animate any [data-count] numeral up from
     zero when its slide arrives. Opt-in per element; the element's authored text
     is the exact final value (so "14,700+", "28.1M", ranges all render right).
       data-count="14700"            target number
       data-count-decimals="1"       fixed decimals during the roll (default 0)
       data-count-prefix / -suffix   glued on each frame (e.g. "+", "M", "×")
     Runs on the theme's own motion tokens, and stills with the rest of the
     signature. ---------------------------------------------------------------- */
  /* A CSS time token as a number of milliseconds ("560ms", "0s", "0.9s"). */
  function msOf(value, fallback) {
    var v = String(value || "").trim();
    var n = parseFloat(v);
    if (isNaN(n)) return fallback;
    return /ms$/.test(v) ? n : (/s$/.test(v) ? n * 1000 : n);
  }
  function animateCounts(slide) {
    if (!slide || typeof requestAnimationFrame !== "function") return;
    /* Counting up is the third movement of the signature the theme draws in CSS,
       so it asks the same switch whether to run at all: --draw-run resolves to 0s
       under print, the ?print-pdf preview, prefers-reduced-motion, and on a
       .no-draw deck or slide. Reading the property rather than re-deriving those
       four conditions here is what stops the JS half from stilling a different
       set of things than the CSS half — which is how the opt-out came to reach
       the bars but not the numbers standing on them. One condition CSS cannot
       express is added on top: in a hidden tab rAF is paused, so a rolling
       numeral would sit at 0 until the tab came back. */
    var cs = getComputedStyle(slide);
    var still = msOf(cs.getPropertyValue("--draw-run"), 560) === 0 || document.hidden || PRINT;
    var dur = msOf(cs.getPropertyValue("--count"), 900);
    slide.querySelectorAll("[data-count]").forEach(function (el) {
      var target = parseFloat(el.getAttribute("data-count"));
      if (isNaN(target)) return;
      var dec = parseInt(el.getAttribute("data-count-decimals") || "0", 10) || 0;
      var pre = el.getAttribute("data-count-prefix") || "";
      var suf = el.getAttribute("data-count-suffix") || "";
      var done = el.getAttribute("data-count-text");
      if (done === null) { done = el.textContent; el.setAttribute("data-count-text", done); }
      if (still) {
        if (el._countRAF) { cancelAnimationFrame(el._countRAF); el._countRAF = null; }
        if (el._countTO) { clearTimeout(el._countTO); el._countTO = null; }
        el.textContent = done; return;
      }
      if (el._countRAF) return;   // a roll is already running — never reset it back to 0
      var loc = document.documentElement.lang || "en";   // group digits in the deck's language
      function fmt(v) { return pre + v.toLocaleString(loc, { minimumFractionDigits: dec, maximumFractionDigits: dec }) + suf; }
      var t0 = null;
      function tick(ts) {
        if (t0 === null) t0 = ts;
        var p = Math.min(1, (ts - t0) / dur);
        el.textContent = fmt(target * (1 - Math.pow(1 - p, 3)));   // ease-out-cubic
        if (p < 1) el._countRAF = requestAnimationFrame(tick);
        else { el.textContent = done; el._countRAF = null; if (el._countTO) { clearTimeout(el._countTO); el._countTO = null; } }
      }
      // Safety net: if frames stop arriving (tab hidden mid-roll), force the
      // final value so a numeral can never be left reading 0. setTimeout still
      // fires when rAF is throttled.
      el._countTO = setTimeout(function () { if (el._countRAF) { cancelAnimationFrame(el._countRAF); el._countRAF = null; } el.textContent = done; }, dur + 600);
      /* Hold the numeral at its final width while it rolls: "0" is narrower
         than "3,975", so a growing numeral took room from the label beside it
         in a .stat-grid row, rewrapped the label and shifted every row below.
         offsetWidth is layout width, unaffected by the deck's scale. */
      el.textContent = done;
      el.style.minWidth = el.offsetWidth + "px";
      el.textContent = fmt(0);
      el._countRAF = requestAnimationFrame(tick);
    });
  }
