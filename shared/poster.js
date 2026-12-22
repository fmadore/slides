/* =============================================================================
   BROADSHEET POSTER — Interactive screen viewer & overflow diagnostics
   ============================================================================= */
(function () {
  "use strict";

  var SIZES = {
    "a0-portrait":  { label: "A0 portrait",  dims: "841 × 1189 mm" },
    "a0-landscape": { label: "A0 landscape", dims: "1189 × 841 mm" },
    "a1-portrait":  { label: "A1 portrait",  dims: "594 × 841 mm" },
    "a1-landscape": { label: "A1 landscape", dims: "841 × 594 mm" },
  };

  function escapeHTML(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(url) {
    if (!url || typeof url !== "string") return "";
    var trimmed = url.trim();
    if (/^(?:javascript|data|vbscript):/i.test(trimmed)) return "";
    return trimmed;
  }

  var sheet = document.querySelector(".poster-sheet");
  if (!sheet) return;

  var cfg = window.POSTER_CONFIG || {};
  var lang = (document.documentElement.lang || "en").toLowerCase();
  var isFr = lang.indexOf("fr") === 0;
  var sizeKey = (document.body.dataset.size || "a0").toLowerCase() + "-" +
    (document.body.dataset.orientation || "portrait").toLowerCase();
  var sizeMeta = SIZES[sizeKey] || SIZES["a0-portrait"];

  // Wrap the physical sheet in .poster-viewport > .poster-frame so scaling it
  // for screen reading never leaves phantom horizontal or vertical overflow.
  var viewport = document.querySelector(".poster-viewport");
  var frame = document.querySelector(".poster-frame");
  if (!viewport) {
    viewport = document.createElement("div");
    viewport.className = "poster-viewport";
    frame = document.createElement("div");
    frame.className = "poster-frame";
    sheet.parentNode.insertBefore(viewport, sheet);
    frame.appendChild(sheet);
    viewport.appendChild(frame);
  } else if (!frame) {
    frame = document.createElement("div");
    frame.className = "poster-frame";
    sheet.parentNode.insertBefore(frame, sheet);
    frame.appendChild(sheet);
  }

  // Build accessible viewer toolbar (hidden in print).
  var toolbar = document.createElement("header");
  toolbar.className = "poster-toolbar";
  toolbar.setAttribute("role", "banner");
  toolbar.setAttribute("aria-label", isFr ? "Commandes du poster" : "Poster viewer controls");

  var archiveUrl = safeUrl(cfg.archiveUrl || "../../");
  var pdfHref = safeUrl(cfg.pdfUrl || "poster.pdf");
  var readHref = safeUrl(cfg.readUrl || "read.html");
  var slidesHref = safeUrl(cfg.slidesUrl || "");
  var shortTitle = cfg.shortTitle || cfg.title || document.title;

  var slidesAction = slidesHref
    ? '<a class="poster-tb-link" href="' + escapeHTML(slidesHref) + '">' + (isFr ? "Diapos" : "Slides") + "</a>"
    : "";

  toolbar.innerHTML =
    '<div class="poster-toolbar-left">' +
      '<a class="poster-toolbar-back" href="' + escapeHTML(archiveUrl) + '">' +
        "← Archive" +
      "</a>" +
      '<span class="poster-toolbar-title">' + escapeHTML(shortTitle) + "</span>" +
      '<span class="poster-toolbar-badge">' + escapeHTML(sizeMeta.label + " · " + sizeMeta.dims) + "</span>" +
    "</div>" +
    '<div class="poster-toolbar-right">' +
      '<div class="poster-zoom-group" role="group" aria-label="' + (isFr ? "Zoom" : "Zoom controls") + '">' +
        '<button type="button" class="poster-tb-btn" data-zoom-mode="fit" aria-pressed="true">' + (isFr ? "Page" : "Fit") + "</button>" +
        '<button type="button" class="poster-tb-btn" data-zoom-mode="width" aria-pressed="false">' + (isFr ? "Largeur" : "Width") + "</button>" +
        '<button type="button" class="poster-tb-btn" data-zoom-step="-1" aria-label="' + (isFr ? "Zoom arrière" : "Zoom out") + '">−</button>' +
        '<span class="poster-zoom-readout" aria-live="polite">100%</span>' +
        '<button type="button" class="poster-tb-btn" data-zoom-step="1" aria-label="' + (isFr ? "Zoom avant" : "Zoom in") + '">+</button>' +
      "</div>" +
      slidesAction +
      // The sheet is about a tenth of its size on a phone, so there the reading
      // edition is the useful way in: the stylesheet moves the accent to it.
      '<a class="poster-tb-link read" href="' + escapeHTML(readHref) + '">' + (isFr ? "Lire" : "Read") + "</a>" +
      '<a class="poster-tb-link primary" href="' + escapeHTML(pdfHref) + '">PDF</a>' +
      '<button type="button" class="poster-tb-btn" data-poster-print>' + (isFr ? "Imprimer" : "Print") + "</button>" +
    "</div>";

  document.body.insertBefore(toolbar, viewport);

  var readout = toolbar.querySelector(".poster-zoom-readout");
  var btnFit = toolbar.querySelector('[data-zoom-mode="fit"]');
  var btnWidth = toolbar.querySelector('[data-zoom-mode="width"]');
  var mode = "fit";
  var currentZoom = 1;

  function sheetNaturalSize() {
    return {
      width: sheet.offsetWidth,
      height: sheet.offsetHeight,
    };
  }

  function applyZoom(zoom) {
    var natural = sheetNaturalSize();
    if (!natural.width || !natural.height) return;
    currentZoom = Math.max(0.1, Math.min(2.0, zoom));
    sheet.style.setProperty("--poster-zoom", String(currentZoom));
    frame.style.width = Math.ceil(natural.width * currentZoom) + "px";
    frame.style.height = Math.ceil(natural.height * currentZoom) + "px";
    readout.textContent = Math.round(currentZoom * 100) + "%";
    btnFit.setAttribute("aria-pressed", mode === "fit" ? "true" : "false");
    btnWidth.setAttribute("aria-pressed", mode === "width" ? "true" : "false");
  }

  function fit(nextMode) {
    if (nextMode) mode = nextMode;
    var natural = sheetNaturalSize();
    if (!natural.width || !natural.height) return;
    var vpStyle = getComputedStyle(viewport);
    var padX = (parseFloat(vpStyle.paddingLeft) || 0) + (parseFloat(vpStyle.paddingRight) || 0);
    var padY = (parseFloat(vpStyle.paddingTop) || 0) + (parseFloat(vpStyle.paddingBottom) || 0);
    var availW = Math.max(120, document.documentElement.clientWidth - padX - 2);
    var availH = Math.max(160, window.innerHeight - toolbar.offsetHeight - padY - 2);
    var byW = availW / natural.width;
    var byH = availH / natural.height;
    if (mode === "width") {
      applyZoom(byW);
    } else if (mode === "fit") {
      applyZoom(Math.min(byW, byH));
    } else {
      applyZoom(currentZoom);
    }
  }

  function metrics() {
    var body = sheet.querySelector(".poster-body");
    var sheetOverflowX = Math.max(0, sheet.scrollWidth - sheet.clientWidth);
    var sheetOverflowY = Math.max(0, sheet.scrollHeight - sheet.clientHeight);
    var bodyOverflowX = body ? Math.max(0, body.scrollWidth - body.clientWidth) : 0;
    var bodyOverflowY = body ? Math.max(0, body.scrollHeight - body.clientHeight) : 0;
    var contentBottom = 0;
    if (body) {
      var bodyRect = body.getBoundingClientRect();
      var scale = currentZoom || 1;
      Array.prototype.forEach.call(body.children, function (child) {
        var r = child.getBoundingClientRect();
        var relBottom = (r.bottom - bodyRect.top) / scale;
        if (relBottom > contentBottom) contentBottom = relBottom;
      });
    }
    var fillRatio = body && body.clientHeight ? Math.min(1.5, contentBottom / body.clientHeight) : 0;
    return {
      size: sizeKey,
      naturalWidth: sheet.offsetWidth,
      naturalHeight: sheet.offsetHeight,
      zoom: currentZoom,
      sheetOverflowX: sheetOverflowX,
      sheetOverflowY: sheetOverflowY,
      bodyOverflowX: bodyOverflowX,
      bodyOverflowY: bodyOverflowY,
      overflow: sheetOverflowX > 2 || sheetOverflowY > 2 || bodyOverflowX > 2 || bodyOverflowY > 2,
      fillPercent: Math.round(fillRatio * 100),
    };
  }

  var params = new URLSearchParams(window.location.search);
  var checkBadge = null;
  function updateCheckBadge() {
    if (!params.has("check")) return;
    if (!checkBadge) {
      checkBadge = document.createElement("div");
      checkBadge.className = "poster-check-badge";
      document.body.appendChild(checkBadge);
    }
    var m = metrics();
    checkBadge.classList.toggle("overflow", m.overflow);
    checkBadge.textContent = m.overflow
      ? "OVERFLOW · sheet +" + m.sheetOverflowX + "×" + m.sheetOverflowY + "px · body +" + m.bodyOverflowX + "×" + m.bodyOverflowY + "px"
      : "FIT OK · " + m.size + " · body fill " + m.fillPercent + "%";
  }

  toolbar.addEventListener("click", function (event) {
    var modeBtn = event.target.closest("[data-zoom-mode]");
    if (modeBtn) {
      fit(modeBtn.getAttribute("data-zoom-mode"));
      updateCheckBadge();
      return;
    }
    var stepBtn = event.target.closest("[data-zoom-step]");
    if (stepBtn) {
      mode = "manual";
      var dir = Number(stepBtn.getAttribute("data-zoom-step"));
      applyZoom(currentZoom + dir * 0.1);
      updateCheckBadge();
      return;
    }
    if (event.target.closest("[data-poster-print]")) {
      window.print();
    }
  });

  document.addEventListener("keydown", function (event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    var tag = event.target && event.target.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (event.key === "0") { fit("fit"); updateCheckBadge(); }
    else if (event.key === "1") { mode = "manual"; applyZoom(1); updateCheckBadge(); }
    else if (event.key === "+" || event.key === "=") { mode = "manual"; applyZoom(currentZoom + 0.1); updateCheckBadge(); }
    else if (event.key === "-") { mode = "manual"; applyZoom(currentZoom - 0.1); updateCheckBadge(); }
  });

  window.addEventListener("resize", function () {
    if (mode === "fit" || mode === "width") fit(mode);
    updateCheckBadge();
  });

  var ready = (document.fonts ? document.fonts.ready : Promise.resolve()).then(function () {
    fit(window.innerWidth <= 640 ? "width" : "fit");
    updateCheckBadge();
    return metrics();
  });

  window.PosterRuntime = {
    ready: ready,
    fit: fit,
    setZoom: function (z) { mode = "manual"; applyZoom(z); updateCheckBadge(); },
    metrics: metrics,
  };
})();
