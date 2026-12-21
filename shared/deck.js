/* =============================================================================
   deck.js — the reusable engine for the Africa Multiple / Bayreuth deck.

   This file is GENERIC. You should not need to edit it per talk. Each deck
   only edits index.html: its slides, and the `window.DECK_CONFIG` block near
   the top of that file (presenter, talk metadata, contact links).

   What it does, in order:
     • fills every [data-contact] slot with icon links from DECK_CONFIG
     • initialises reveal.js (custom nav, no stock chrome) with plugins
     • builds the running head (current section) and persistent footer
     • builds the auto table-of-contents overlay from [data-toc] sections
     • keeps everything in sync on each slide change

   Keyboard:  ←/→ navigate · G jump to slide (type a number, Enter) · T table of
              contents · O overview · F fullscreen · S speaker notes
              Ctrl/Cmd+Shift+F search across slides · ? help · Esc closes overlays
              Page Up/Down (a presenter remote) closes an overlay and moves on
   ============================================================================= */
(function () {
  "use strict";

  var CFG = window.DECK_CONFIG || {};
  CFG.links = CFG.links || {};

  /* ---- engine UI strings, language-aware (from <html lang>; default English).
     Add a language by extending I18N; decks opt in via <html lang="xx">. Every
     string the engine shows or announces lives here — a string spelled out
     at its call site is one a new language silently misses. -------------- */
  var LANG = (CFG.lang || document.documentElement.lang || "en").slice(0, 2).toLowerCase();
  var I18N = {
    en: { contents: "Contents", overview: "overview", close: "close", prev: "Previous slide", next: "Next slide", tocOpen: "Open table of contents", tocAria: "Table of contents", closeAria: "Close", deckNav: "Slide navigation",
          copyLink: "Copy link to this slide", linkCopied: "Link copied",
          imageViewer: "Image viewer", imageClose: "Close image", imageView: "View image full screen", imagePrev: "Previous image", imageNext: "Next image",
          imageLoading: "Loading image…", imageUnavailable: "Image unavailable. Try another image.",
          embedLoading: "Loading file…", embedError: "Could not load the file.", embedSource: "View the source",
          scrollRegion: "Scrollable excerpt", pipelinePlay: "Play sequence", pipelinePause: "Pause sequence",
          frameLoading: "Loading the site…",
          frameUnavailable: "Live view unavailable — it needs a network connection.", frameOpen: "Open the site" },
    fr: { contents: "Sommaire", overview: "aperçu", close: "fermer", prev: "Diapo précédente", next: "Diapo suivante", tocOpen: "Ouvrir le sommaire", tocAria: "Sommaire", closeAria: "Fermer", deckNav: "Navigation des diapositives",
          copyLink: "Copier le lien de cette diapositive", linkCopied: "Lien copié",
          imageViewer: "Visionneuse d’images", imageClose: "Fermer l’image", imageView: "Afficher l’image en plein écran", imagePrev: "Image précédente", imageNext: "Image suivante",
          imageLoading: "Chargement de l’image…", imageUnavailable: "Image indisponible. Essayez une autre image.",
          embedLoading: "Chargement du fichier…", embedError: "Impossible de charger le fichier.", embedSource: "Voir la source",
          scrollRegion: "Extrait défilant", pipelinePlay: "Lire la séquence", pipelinePause: "Mettre en pause",
          frameLoading: "Chargement du site…",
          frameUnavailable: "Aperçu en direct indisponible — une connexion réseau est requise.", frameOpen: "Ouvrir le site" }
  };
  var STR = I18N[LANG] || I18N.en;

  /* Dev-mode flags: ?check outlines overflow + shows fit scales; ?no-fit (or
     ?audit) disables auto-fitting so authored overflow is visible raw. */
  var CHECK_MODE = /[?&](check|audit)\b/.test(location.search);
  var NO_FIT = /[?&](no-fit|audit)\b/.test(location.search);
  var PARAMS = new URLSearchParams(location.search);
  var PRINT = PARAMS.has("print-pdf") || PARAMS.get("view") === "print";
  var motionPreference = window.matchMedia("(prefers-reduced-motion: reduce)");
  var fileEmbedsReady = Promise.resolve();

  function leafSlides() {
    return Array.from(document.querySelectorAll(".reveal .slides section"))
      .filter(function (s) { return !s.querySelector(":scope > section") && !s.classList.contains("stack"); });
  }
  function leafSlideFor(el) { return el && el.closest ? el.closest("section:not(.stack)") : null; }
  function imageSource(img) { return img.currentSrc || img.getAttribute("src") || img.getAttribute("data-src") || ""; }
  function loadImage(img) {
    if (img.dataset.srcset) img.srcset = img.dataset.srcset;
    if (!img.getAttribute("src") && img.dataset.src) img.src = img.dataset.src;
    if (!img.getAttribute("src") && !img.getAttribute("srcset")) return Promise.resolve();
    return new Promise(function (resolve) {
      var timer = setTimeout(done, 10000);
      function done() { clearTimeout(timer); img.removeEventListener("load", done); img.removeEventListener("error", done); resolve(); }
      img.addEventListener("load", done); img.addEventListener("error", done);
      if (img.complete) done();
    }).then(function () { return img.complete && img.naturalWidth && img.decode ? img.decode().catch(function () {}) : null; });
  }
  async function settleSlides(slides) {
    await fileEmbedsReady;
    if (document.fonts) await document.fonts.ready;
    await Promise.all(slides.flatMap(function (s) { return Array.from(s.querySelectorAll("img")).map(loadImage); }));
    Reveal.layout();
    fitReady = true;
    slides.forEach(function (s) { fitSlide(s, true); });
    if (Reveal.isPrintView()) buildPrintImprints();
    await new Promise(function (resolve) { requestAnimationFrame(function () { requestAnimationFrame(resolve); }); });
  }
  window.DeckRuntime = { leafSlides: leafSlides, settle: function () { return settleSlides(Reveal.isPrintView() ? leafSlides() : [Reveal.getCurrentSlide()].filter(Boolean)); } };

  // Folder this script lives in (e.g. .../shared/) so engine assets resolve no
  // matter how deep the talk page sits. Captured while currentScript is valid.
  var SCRIPT_BASE = (function () {
    var s = document.currentScript;
    if (!s) {
      var all = document.getElementsByTagName("script");
      for (var i = 0; i < all.length; i++) if (/deck\.js(\?|$)/.test(all[i].src)) { s = all[i]; break; }
    }
    return s && s.src ? s.src.replace(/[^\/]*$/, "") : "";
  })();

  /* ---- inline icons (stroke icons inherit currentColor; ORCID keeps its mark) */
  var ICON = {
    prev: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>',
    next: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>',
    toc:  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="4" cy="6" r="1.4" fill="currentColor" stroke="none"/><line x1="9" y1="6" x2="20" y2="6"/><circle cx="4" cy="12" r="1.4" fill="currentColor" stroke="none"/><line x1="9" y1="12" x2="20" y2="12"/><circle cx="4" cy="18" r="1.4" fill="currentColor" stroke="none"/><line x1="9" y1="18" x2="20" y2="18"/></svg>',
    close:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>',
    link: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2"/></svg>',
    check:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="5 12.5 10 17.5 19 7"/></svg>',
    github:'<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23A11.5 11.5 0 0 1 12 5.803c1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222 0 1.606-.014 2.898-.014 3.293 0 .322.216.694.825.576C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"/></svg>',
    globe:'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9.2"/><path d="M3 12h18M12 2.8c2.6 2.6 3.9 6.2 3.9 9.2s-1.3 6.6-3.9 9.2c-2.6-2.6-3.9-6.2-3.9-9.2S9.4 5.4 12 2.8z"/></svg>',
    mail: '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="4.5" width="19" height="15" rx="2.2"/><path d="M3 6.5l9 6 9-6"/></svg>',
    orcid:'<svg viewBox="0 0 256 256" aria-hidden="true"><circle cx="128" cy="128" r="128" fill="#A6CE39"/><g fill="#fff"><path d="M86.3 186.2H70.9V79.1h15.4v107.1z"/><path d="M108.9 79.1h41.6c39.6 0 57 28.3 57 53.6 0 27.5-21.5 53.6-56.8 53.6h-41.8V79.1zm15.4 93.3h24.5c34.9 0 42.9-26.5 42.9-39.7 0-21.5-13.7-39.7-43.7-39.7h-23.7v79.4z"/><circle cx="78.6" cy="56.8" r="10.1"/></g></svg>',
    linkedin:'<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 0 1-2.063-2.065 2.064 2.064 0 1 1 2.063 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z"/></svg>'
  };

  function elem(html) {
    var t = document.createElement("template");
    t.innerHTML = html.trim();
    return t.content.firstElementChild;
  }
  /* Deck titles are author copy, and this engine builds its chrome by string
     concatenation. A title carrying &, <, or a quote would otherwise land in
     the markup as markup. */
  function escapeHTML(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function tidyUrl(u) {
    return String(u || "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/$/, "");
  }

  /* ---- contact links from DECK_CONFIG.links, into every [data-contact] slot */
  function contactHTML() {
    var L = CFG.links, out = [];
    function row(href, icon, label) {
      if (!/^(https?:|mailto:)/i.test(href)) return "";
      return '<a href="' + escapeHTML(href) + '" target="_blank" rel="noopener"><span class="ico">' + icon + "</span><span>" + escapeHTML(label) + "</span></a>";
    }
    if (L.github)  out.push(row(L.github, ICON.github, tidyUrl(L.github).replace(/^github\.com\//, "")));
    if (L.website) out.push(row(L.website, ICON.globe, tidyUrl(L.website)));
    if (L.orcid)   out.push(row(L.orcid, ICON.orcid, tidyUrl(L.orcid).replace(/^orcid\.org\//, "")));
    if (L.linkedin)out.push(row(L.linkedin, ICON.linkedin, tidyUrl(L.linkedin).replace(/^linkedin\.com\/in\//, "")));
    if (L.email)   out.push(row("mailto:" + L.email, ICON.mail, L.email));
    return out.join("");
  }

  /* ---- footer (single persistent element, updated per slide) -------------- */
  var footer, counterCur, counterTot, btnPrev, btnNext;
  function buildFooter(reveal) {
    var amLogo = CFG.logoMark || (SCRIPT_BASE + "logo-africamultiple.png");
    footer = elem(
      '<div class="deck-footer" role="contentinfo">' +
        '<div class="foot-left">' +
          (CFG.logoMark === false ? "" : '<a class="foot-logo" href="https://www.africamultiple.uni-bayreuth.de/en/index.html" target="_blank" rel="noopener" style="display:flex"><img src="' + amLogo + '" alt="Africa Multiple — Cluster of Excellence"></a>') +
          '<span class="foot-title"><b>' + escapeHTML(CFG.talkShort || CFG.talkTitle || "") + "</b>" +
            (CFG.venue ? " · " + escapeHTML(CFG.venue) : "") + "</span>" +
        "</div>" +
        '<nav class="deck-nav" aria-label="' + escapeHTML(STR.deckNav) + '">' +
          '<span class="counter"><span class="cur">1</span><span> / </span><span class="tot">1</span></span>' +
          '<button class="deck-btn prev" title="' + STR.prev + ' (←)" aria-label="' + STR.prev + '">' + ICON.prev + "</button>" +
          '<button class="deck-btn next" title="' + STR.next + ' (→)" aria-label="' + STR.next + '">' + ICON.next + "</button>" +
          '<button class="deck-btn toc-btn" title="' + STR.tocAria + ' (T)" aria-label="' + STR.tocOpen + '">' + ICON.toc + "<span>" + STR.contents + "</span></button>" +
        "</nav>" +
      "</div>"
    );
    reveal.appendChild(footer);
    counterCur = footer.querySelector(".counter .cur");
    counterTot = footer.querySelector(".counter .tot");
    btnPrev = footer.querySelector(".prev");
    btnNext = footer.querySelector(".next");
    btnPrev.addEventListener("click", function () { Reveal.prev(); });
    btnNext.addEventListener("click", function () { Reveal.next(); });
    footer.querySelector(".toc-btn").addEventListener("click", toggleTOC);
    var copy = document.createElement("button");
    copy.className = "deck-btn copy-link";
    copy.type = "button";
    copy.title = STR.copyLink;
    copy.setAttribute("aria-label", STR.copyLink);
    copy.innerHTML = ICON.link;
    var status = document.createElement("span");
    status.className = "deck-status";
    status.setAttribute("role", "status");
    footer.querySelector(".deck-nav").append(copy, status);
    /* The status line is for screen readers only, so on its own a sighted
       presenter clicked and saw nothing happen. The button answers for itself:
       its icon turns to a tick for a moment. Both then reset, so a second copy
       is announced and shown again rather than landing on text already there. */
    var copiedTimer = null;
    function resetCopied() {
      clearTimeout(copiedTimer);
      copiedTimer = null;
      copy.classList.remove("is-copied");
      copy.innerHTML = ICON.link;
      status.textContent = "";
    }
    copy.addEventListener("click", async function () {
      resetCopied();
      var canonical = document.querySelector('link[rel="canonical"]');
      var url = new URL(canonical ? canonical.href : location.href);
      url.search = "";
      url.hash = "/" + encodeURIComponent(Reveal.getCurrentSlide().id);
      try {
        await navigator.clipboard.writeText(url.href);
        copy.classList.add("is-copied");
        copy.innerHTML = ICON.check;
        status.textContent = STR.linkCopied;
        copiedTimer = setTimeout(resetCopied, 2400);
      } catch (error) {
        window.prompt(STR.copyLink, url.href);
      }
    });
  }

  /* ---- counted vs annexe slides ------------------------------------------
     A deck may keep backup material after its closing slide for questions,
     marked data-visibility="uncounted" (reveal's own attribute). Reveal still
     navigates to it and it still prints, but it must never inflate the folio
     the room reads. One folio vocabulary answers that everywhere the deck
     numbers itself — footer counter, contents list, printed imprint: counted
     slides run 1…N, annexe slides take an A-series of their own, and while an
     annexe slide is on screen the live counter holds at N / N rather than
     counting past its own total. The stronger data-visibility="hidden" needs
     nothing here — reveal removes those slides at init. */
  function isUncounted(sec) {
    return !!sec && sec.getAttribute("data-visibility") === "uncounted";
  }
  function pad2(n) { return String(n).padStart(2, "0"); }
  /* The horizontal slide a leaf belongs to: its stack, or the slide itself.
     A vertical stack is one stop on the main line, so its slides share one
     number wherever the deck numbers itself. Recorded at boot, because reveal's
     print view lifts every slide out of its stack into a page of its own. */
  var stackOf = new Map();
  function recordStacks() {
    leafSlides().forEach(function (sec) { stackOf.set(sec, sec.parentElement.closest(".slides section") || sec); });
  }
  function mainLineSlide(sec) { return stackOf.get(sec) || sec; }
  /* The counted folio at a horizontal index: {cur, total} over the counted
     slides alone. On an annexe slide cur is the last counted slide before it. */
  function countedFolio(h) {
    var cur = 0, total = 0;
    Reveal.getHorizontalSlides().forEach(function (sec, i) {
      if (isUncounted(sec)) return;
      total++;
      if (i <= h) cur = total;
    });
    return { cur: cur || 1, total: total || 1 };
  }

  /* ---- per-page imprint (PDF export only) --------------------------------- */
  /* On screen one persistent footer is right: it updates as you move. On paper
     there is nothing to update — every page is final and needs its own folio,
     so each printed page gets an imprint of its own instead.
     The PDF is the shareable record, so annexe pages print with the rest — but
     they are uncounted, so they cannot take a number out of the deck's own
     sequence. Counted pages read NN / TT against the counted total; annexe
     pages read A01, A02 … The alternative — repeating the closing page's
     "25 / 25" across every annexe page — would read as a printing fault where
     a plainly different mark reads as a decision, and this way the reader can
     see at a glance where the talk ended.
     The pages of a vertical stack share their number, as they do in the footer:
     counting them one by one put every later page of the PDF ahead of the slide
     it records, so "13" meant one slide in the room and another on paper. */
  function buildPrintImprints() {
    var pages = document.querySelectorAll(".reveal .slides .pdf-page");
    if (!pages.length) return;
    var folios = new Map(), counted = 0, annexe = 0;
    Array.prototype.forEach.call(pages, function (page) {
      var top = mainLineSlide(page.querySelector("section"));
      if (!folios.has(top)) folios.set(top, isUncounted(top) ? "A" + pad2(++annexe) : pad2(++counted));
    });
    var total = pad2(counted);
    var title = escapeHTML(CFG.talkShort || CFG.talkTitle || "");
    if (CFG.venue) title += " · " + escapeHTML(CFG.venue);
    Array.prototype.forEach.call(pages, function (page) {
      var sec = page.querySelector("section");
      if (page.querySelector(".pdf-imprint")) return; // a re-run of the pass
      var top = mainLineSlide(sec);
      var folio = folios.get(top) + (isUncounted(top) ? "" : "<span> / </span>" + total);
      var field = fieldOf(sec);
      var mark = elem(
        '<div class="pdf-imprint' + (field ? " on-dark" : "") + '"' +
          (field === "deep" ? ' data-field="deep"' : "") + ' aria-hidden="true">' +
          '<span class="pi-title">' + title + "</span>" +
          '<span class="pi-folio">' + folio + "</span>" +
        "</div>"
      );
      page.appendChild(mark);
    });
  }

  /* ---- running head (current section, like a book) ------------------------ */
  var runhead, runSec;
  var HERO = ["cover", "section", "closing", "statement", "media"];
  function buildRunhead(reveal) {
    runhead = elem('<div class="deck-runhead" aria-hidden="true"><span class="rh-sec"></span></div>');
    reveal.appendChild(runhead);
    runSec = runhead.querySelector(".rh-sec");
  }
  /* The running section is the latest section title / [data-toc] at or before the
     current slide — resolved by scanning forward so TOC jumps stay correct. */
  function sectionLabelFor(h) {
    var hSlides = Reveal.getHorizontalSlides(), label = "";
    for (var i = 0; i <= h && i < hSlides.length; i++) {
      var sec = hSlides[i];
      if (sec.classList.contains("section")) {
        var t = sec.querySelector("h2");
        label = (t ? t.textContent : sec.getAttribute("data-toc") || label).trim();
      } else if (sec.getAttribute("data-toc")) {
        label = sec.getAttribute("data-toc");
      }
    }
    return label;
  }

  /* ---- table-of-contents overlay ------------------------------------------ */
  var overlay, tocItems = [];
  function buildTOC(reveal) {
    /* Reveal's scroll view (?view=scroll) re-parents every slide out of
       `.slides > section` — the selector getHorizontalSlides() reads — so the
       list below has nothing to enumerate: it built an empty overlay on one
       deck and a one-entry one on another, and the folio it printed could not
       agree with the (equally unreachable) footer counter. The chrome for that
       view hides the Contents button; leaving the overlay unbuilt is what stops
       the T key from opening a dialog listing a deck that isn't there. */
    if (Reveal.isScrollView && Reveal.isScrollView()) return;
    var hSlides = Reveal.getHorizontalSlides();
    var entries = [];
    // The right-hand folio is the same one the footer and the printed imprint
    // spend, so an annexe entry reads A01 rather than a number the counter on
    // that very slide would contradict.
    var counted = 0, annexe = 0;
    hSlides.forEach(function (sec, h) {
      var folio = isUncounted(sec) ? "A" + pad2(++annexe) : pad2(++counted);
      var label = sec.getAttribute("data-toc");
      if (label) entries.push({ h: h, label: label, folio: folio });
    });
    if (!entries.length) return; // no TOC requested

    var rows = entries.map(function (e, i) {
      return '<li><button class="toc-item" data-h="' + e.h + '">' +
               '<span class="toc-num">' + pad2(i + 1) + "</span>" +
               '<span class="toc-label">' + escapeHTML(e.label) + "</span>" +
               '<span class="toc-dots" aria-hidden="true"></span>' +
               '<span class="toc-folio">' + e.folio + "</span>" +
             "</button></li>";
    }).join("");

    overlay = elem(
      '<div class="toc-overlay" data-prevent-swipe role="dialog" aria-modal="true" aria-label="' + STR.tocAria + '">' +
        '<div class="toc-panel">' +
          '<button class="toc-close" aria-label="' + STR.closeAria + '">' + ICON.close + "</button>" +
          '<div class="toc-head"><div>' +
            '<div class="toc-eyebrow">' + escapeHTML(CFG.tocEyebrow || STR.contents) + "</div>" +
            '<h2 class="toc-title">' + escapeHTML(CFG.talkTitle || "Overview") + "</h2>" +
          "</div></div>" +
          '<ul class="toc-list">' + rows + "</ul>" +
          '<div class="toc-foot"><span>' + escapeHTML(CFG.presenter || "") +
            "</span><span><kbd>T</kbd> " + STR.contents.toLowerCase() + " &nbsp; <kbd>O</kbd> " + STR.overview + " &nbsp; <kbd>Esc</kbd> " + STR.close + "</span></div>" +
        "</div>" +
      "</div>"
    );
    reveal.appendChild(overlay);
    tocItems = Array.prototype.slice.call(overlay.querySelectorAll(".toc-item"));
    tocItems.forEach(function (btn) {
      btn.addEventListener("click", function () {
        Reveal.slide(parseInt(btn.getAttribute("data-h"), 10), 0);
        closeTOC();
      });
    });
    overlay.querySelector(".toc-close").addEventListener("click", closeTOC);
    overlay.addEventListener("click", function (e) { if (e.target === overlay) closeTOC(); });
    setDialogHidden(overlay, true);
  }
  /* Keep an overlay's accessibility state in sync with its visual state:
     `inert` (with aria-hidden fallback) while closed, interactive while open. */
  function setDialogHidden(dialog, hiddenState) {
    if (!dialog) return;
    if ("inert" in dialog) dialog.inert = hiddenState;
    if (hiddenState) dialog.setAttribute("aria-hidden", "true");
    else dialog.removeAttribute("aria-hidden");
  }
  /* Focus an element once its dialog is actually visible: the overlays fade in
     via a visibility transition, and focus() is a no-op while the computed
     visibility is still hidden (the first frame after the class flips). */
  function focusWhenVisible(el) {
    if (!el) return;
    requestAnimationFrame(function () { requestAnimationFrame(function () { el.focus(); }); });
  }
  var tocLastFocus = null;
  function openTOC()  {
    if (!overlay) return;
    tocLastFocus = document.activeElement;
    overlay.classList.add("open");
    setDialogHidden(overlay, false);
    markCurrentTOC();
    // Move focus into the dialog (current entry if any, else the first).
    focusWhenVisible(overlay.querySelector(".toc-item.current") || overlay.querySelector(".toc-item"));
  }
  function closeTOC() {
    if (!overlay) return;
    overlay.classList.remove("open");
    setDialogHidden(overlay, true);
    if (tocLastFocus && tocLastFocus.focus) tocLastFocus.focus(); // restore focus to the trigger
    tocLastFocus = null;
  }
  function toggleTOC(){ if (overlay) (overlay.classList.contains("open") ? closeTOC() : openTOC()); }
  /* A presenter remote sends Page Down / Page Up and nothing else, so over an
     open overlay those two must still move the talk: close it, then step.
     Swallowed, they left the presenter pressing a dead button at the lectern
     (the scroll panels make the same exception). The step goes through reveal's
     own key handler, so a deck that binds the keys itself keeps its binding. */
  function remoteKey(e, close) {
    if (e.key !== "PageDown" && e.key !== "PageUp") return false;
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    e.preventDefault(); e.stopPropagation();
    close();
    Reveal.triggerKey(e.key === "PageDown" ? 34 : 33);
    return true;
  }
  /* While the TOC is open, keys must act on the DIALOG, never on the deck
     behind it: Tab is trapped inside, arrows move between entries, Escape
     closes, and everything else is stopped before reveal's own key handler.
     Runs in the capture phase on document so it wins over Reveal. */
  function tocKeydown(e) {
    if (!overlay || !overlay.classList.contains("open")) return;
    if (e.key === "Tab") { trapTOCFocus(e); e.stopPropagation(); return; }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); closeTOC(); return; }
    if (remoteKey(e, closeTOC)) return;
    // The dialog's own footer names T and O, so both have to work from inside
    // it rather than be swallowed with every other key: T is the same toggle
    // that opened the contents, and O hands over to reveal's overview.
    if (!e.ctrlKey && !e.metaKey && !e.altKey) {
      var letter = String(e.key || "").toLowerCase();
      if (letter === "t" || letter === "o") {
        e.preventDefault(); e.stopPropagation();
        closeTOC();
        if (letter === "o") Reveal.toggleOverview(true);
        return;
      }
    }
    var f = Array.prototype.slice.call(
      overlay.querySelectorAll(".toc-item")
    ).filter(function (el) { return !el.disabled && el.offsetParent !== null; });
    var idx = f.indexOf(document.activeElement);
    if (e.key === "ArrowDown" || e.key === "ArrowRight") { e.preventDefault(); if (f.length) f[(idx + 1 + f.length) % f.length].focus(); }
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") { e.preventDefault(); if (f.length) f[(idx - 1 + f.length) % f.length].focus(); }
    else if (e.key === "Home") { e.preventDefault(); if (f.length) f[0].focus(); }
    else if (e.key === "End") { e.preventDefault(); if (f.length) f[f.length - 1].focus(); }
    // Whatever the key, never let it drive the presentation behind the dialog.
    e.stopPropagation();
  }
  /* Keep Tab inside the open dialog (simple focus trap). */
  function trapTOCFocus(e) {
    if (e.key !== "Tab" || !overlay || !overlay.classList.contains("open")) return;
    var f = Array.prototype.slice.call(
      overlay.querySelectorAll(".toc-close, .toc-item")
    ).filter(function (el) { return !el.disabled && el.offsetParent !== null; });
    if (!f.length) return;
    var first = f[0], last = f[f.length - 1], a = document.activeElement;
    if (e.shiftKey && (a === first || !overlay.contains(a))) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && (a === last || !overlay.contains(a))) { e.preventDefault(); first.focus(); }
  }
  function markCurrentTOC() {
    if (!overlay) return;
    var h = Reveal.getIndices().h;
    var active = null;
    tocItems.forEach(function (btn) {
      var bh = parseInt(btn.getAttribute("data-h"), 10);
      if (bh <= h) active = btn;
      btn.classList.remove("current");
      btn.removeAttribute("aria-current");
    });
    if (active) { active.classList.add("current"); active.setAttribute("aria-current", "page"); }
  }

  /* ---- per-slide sync ----------------------------------------------------- */
  var DARK = ["section", "closing", "media"];
  /* The dark fields split into two registers by luminance (see the on-dark
     token block in the theme). The footer and the viewport live outside the
     slide, so they cannot inherit the slide's register — deck.js mirrors it
     onto them as data-field="deep". Everything else dark stays on the bright
     defaults, which are safe on any field. */
  function isDeepField(el) {
    if (!el) return false;
    if (el.classList.contains("section")) return el.classList.contains("navy");
    return el.classList.contains("closing") || el.classList.contains("media");
  }
  /* null on a paper slide, else the register the chrome over it must use.
     The live footer and the printed imprint both read it, so a slide can never
     be dark for one and light for the other. */
  function fieldOf(el) {
    if (!el) return null;
    var attr = el.getAttribute("data-footer");
    var dark = attr ? attr === "dark"
      : DARK.some(function (c) { return el.classList.contains(c); });
    if (!dark) return null;
    return isDeepField(el) ? "deep" : "bright";
  }
  function update() {
    var cur = Reveal.getCurrentSlide();
    var h = Reveal.getIndices().h;
    var folio = countedFolio(h);
    if (counterCur) counterCur.textContent = pad2(folio.cur);
    if (counterTot) counterTot.textContent = pad2(folio.total);
    if (btnPrev) btnPrev.disabled = Reveal.isFirstSlide();
    if (btnNext) btnNext.disabled = Reveal.isLastSlide();

    var field = fieldOf(cur);
    var isDark = !!field;
    var isDeep = field === "deep";
    var vp = document.querySelector(".reveal-viewport");
    [footer, vp].forEach(function (el) {
      if (!el) return;
      el.classList.toggle(el === footer ? "on-dark" : "deck-dark", isDark);
      if (isDeep) el.setAttribute("data-field", "deep");
      else el.removeAttribute("data-field");
    });

    // Running head: the current section on content slides; hidden on title
    // pages, and on any slide that authors its own .kicker (or .dateline) — one overline per
    // slide, and the author's wins over the engine's.
    if (runhead) {
      var isHero = !!(cur && HERO.some(function (c) { return cur.classList.contains(c); }));
      var hasKicker = !!(cur && cur.querySelector(".kicker, .dateline"));
      runhead.hidden = isHero || hasKicker;
      if (!runhead.hidden && runSec) runSec.textContent = sectionLabelFor(h);
    }
    markCurrentTOC();
    fitSlide(cur);
    animateCounts(cur);
  }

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

  /* ---- boot --------------------------------------------------------------- */
  /* Chrome that doesn't depend on slide content — safe to run before init. */
  function decorateChrome() {
    if (CFG.talkTitle && !document.title.trim()) document.title = CFG.talkTitle;
    injectFilters();   // make url(#duo-green) / url(#duo-navy) available deck-wide
  }

  /* Per-slide decoration: fill every [data-contact] slot from DECK_CONFIG. */
  function decorateSlides() {
    document.querySelectorAll("[data-contact]").forEach(function (slot) {
      slot.classList.add("contact");
      slot.innerHTML = contactHTML();
    });
  }

  /* Load any [data-embed-src] / [data-skill-src] panel from its vendored file
     and syntax-highlight it. Generic: optional data-error-message overrides the
     failure text, optional data-source-url adds a link to the original.
     Loading / success / failure states are exposed accessibly (aria-busy,
     role=status/alert), and the slide is re-fitted once the embed resolves. */
  function loadFileEmbeds() {
    return Promise.all(Array.from(document.querySelectorAll("[data-embed-src], [data-skill-src]")).map(function (panel) {
      var code = panel.querySelector("code");
      if (!code) return;
      var src = panel.getAttribute("data-embed-src") || panel.getAttribute("data-skill-src");
      panel.setAttribute("aria-busy", "true");
      panel.setAttribute("role", "status");
      code.textContent = STR.embedLoading;
      return fetch(src)
        .then(function (r) { if (!r.ok) throw r.status; return r.text(); })
        .then(function (text) {
          code.textContent = text;
          var hp = (typeof Reveal !== "undefined" && Reveal.getPlugin) ? Reveal.getPlugin("highlight") : null;
          var hl = window.hljs || (hp && hp.hljs);
          if (hl) {
            delete code.dataset.highlighted;
            code.classList.remove("hljs");
            try { hl.highlightElement(code); } catch (e) {}
          }
          panel.removeAttribute("aria-busy");
          // A loaded panel is a scroll region again (initScrollRegions).
          if (panel.matches(SCROLL_REGIONS)) panel.setAttribute("role", "region");
          else panel.removeAttribute("role");
          refitAfterLoad(panel);
        })
        .catch(function () {
          var msg = panel.getAttribute("data-error-message") || STR.embedError;
          var url = panel.getAttribute("data-source-url");
          code.textContent = msg + (url ? " — " + STR.embedSource + ": " + url : "");
          panel.removeAttribute("aria-busy");
          panel.setAttribute("role", "alert");
          refitAfterLoad(panel);
        });
    }));
  }

  /* ---- scroll regions: reachable from the keyboard -----------------------
     A panel that scrolls its own content — .scroll-panel, or any per-deck
     scroller that opts in with data-scroll-region="its name" — was somewhere
     a mouse wheel could reach and a keyboard could not: nothing in it takes
     focus (WCAG 2.1.1). Each becomes a named, focusable region. While one has
     focus the vertical arrows scroll it rather than reaching reveal, but
     Left/Right, Page Up/Down and Space still drive the deck — those are what
     presenter remotes send, so a panel clicked mid-talk can never capture the
     clicker. Focus is released when the slide changes, so a panel the room
     can no longer see never keeps the keys. */
  var SCROLL_REGIONS = ".scroll-panel, [data-scroll-region]";
  function initScrollRegions() {
    var regions = document.querySelectorAll(".reveal .slides :is(" + SCROLL_REGIONS + ")");
    if (!regions.length) return;
    regions.forEach(function (region) {
      if (!region.hasAttribute("tabindex")) region.setAttribute("tabindex", "0");
      if (!region.hasAttribute("aria-label") && !region.hasAttribute("aria-labelledby")) {
        region.setAttribute("aria-label", region.getAttribute("data-scroll-region") || STR.scrollRegion);
      }
      // A file embed still loading holds role=status; it takes region on load.
      if (!region.hasAttribute("role")) region.setAttribute("role", "region");
      region.addEventListener("keydown", function (e) {
        if (e.key === "ArrowUp" || e.key === "ArrowDown") e.stopPropagation();
      });
    });
    Reveal.on("slidechanged", function () {
      var active = document.activeElement;
      if (active && active.matches && active.matches(SCROLL_REGIONS)) active.blur();
    });
  }

  /* ---- image lightbox: view a figure/screenshot full-screen ----------------
     Fully keyboard-operable: every zoomable image is a focusable control that
     opens with Enter/Space; the dialog focuses its close button, traps Tab,
     navigates with the arrow keys or its previous/next buttons, closes with
     Escape, and returns focus to the originating image. hidden/inert state mirrors the visual state. ------ */
  /* Reveal 5.2+ ships a lightbox of its own, opened by data-preview-image /
     -video / -link on any element inside .slides — the way to show a screencast
     or an on-demand live site, which this viewer (images, one <img src>) cannot.
     Two viewers must never bind one element: the enhancer below stops the click
     before it reaches reveal's delegated handler on .slides, so the native
     overlay would simply never open on an element it had also promoted. The
     author's opt-in wins, and the attribute may sit on the image or on anything
     around it, because that is what reveal's own closest() lookup reads.
     data-preview-link="false" is reveal's opt-out, so it hands the element back. */
  var PREVIEW_OWNED = '[data-preview-image], [data-preview-video],' +
    ' [data-preview-link]:not([data-preview-link="false"])';

  var lightbox, lbImg;
  function buildLightbox() {
    var seen = new Set();
    var list = Array.from(document.querySelectorAll(".reveal .slides .shot, .reveal .slides .site-frame-view > img"))
      .map(function (trigger) {
        // A screenshot may use .shot on its frame rather than on the image.
        // Keep that frame as the control, but load and describe the image.
        return { trigger: trigger, img: trigger.matches("img") ? trigger : trigger.querySelector("img") };
      }).filter(function (entry) {
        if (!entry.img || entry.img.closest(PREVIEW_OWNED) || seen.has(entry.img)) return false;
        seen.add(entry.img);
        return true;
      });
    if (!list.length) return;
    lightbox = elem(
      '<div class="deck-lightbox" role="dialog" aria-modal="true" aria-label="' + STR.imageViewer + '">' +
        '<button class="lightbox-close" aria-label="' + STR.imageClose + '">' + ICON.close + "</button>" +
        (list.length > 1
          ? '<button class="lightbox-prev" aria-label="' + STR.imagePrev + '" title="' + STR.imagePrev + ' (←)">' + ICON.prev + "</button>" +
            '<button class="lightbox-next" aria-label="' + STR.imageNext + '" title="' + STR.imageNext + ' (→)">' + ICON.next + "</button>"
          : "") +
        '<figure class="lightbox-figure"><img alt=""><figcaption></figcaption></figure>' +
      "</div>"
    );
    document.body.appendChild(lightbox);
    setDialogHidden(lightbox, true);
    lbImg = lightbox.querySelector("img");
    var lbCap = lightbox.querySelector("figcaption");
    var lbClose = lightbox.querySelector(".lightbox-close");
    var lbControls = Array.from(lightbox.querySelectorAll("button"));
    [[".lightbox-prev", -1], [".lightbox-next", 1]].forEach(function (pair) {
      var button = lightbox.querySelector(pair[0]);
      if (button) button.addEventListener("click", function (e) { e.stopPropagation(); showAt(curIdx + pair[1]); });
    });
    var curIdx = -1, lbLastFocus = null, request = 0;
    lbCap.setAttribute("aria-live", "polite");
    function showAt(i) {
      curIdx = (i + list.length) % list.length;
      var img = list[curIdx].img;
      var alt = img.getAttribute("alt") || "";
      lbImg.setAttribute("alt", alt);
      lbImg.hidden = true;
      lbCap.textContent = STR.imageLoading;
      lbCap.style.display = "";
      var current = ++request;
      loadImage(img).then(function () {
        if (current !== request) return;
        if (!img.naturalWidth) {
          lbCap.textContent = STR.imageUnavailable;
          return;
        }
        lbImg.src = imageSource(img);
        lbImg.hidden = false;
        lbCap.textContent = alt;
      });
      if (!lightbox.classList.contains("open")) {
        lbLastFocus = list[curIdx].trigger;
        lightbox.classList.add("open");
        setDialogHidden(lightbox, false);
        focusWhenVisible(lbClose);
      }
    }
    function closeLightbox() {
      lightbox.classList.remove("open");
      setDialogHidden(lightbox, true);
      lbImg.removeAttribute("src");
      curIdx = -1;
      request++;
      // Return focus to the image that opened the viewer.
      if (lbLastFocus && lbLastFocus.focus) lbLastFocus.focus();
      lbLastFocus = null;
    }
    list.forEach(function (entry, i) {
      var trigger = entry.trigger;
      trigger.classList.add("is-zoomable");
      trigger.setAttribute("tabindex", "0");
      trigger.setAttribute("role", "button");
      var alt = entry.img.getAttribute("alt") || "";
      trigger.setAttribute("aria-label", STR.imageView + (alt ? ": " + alt : ""));
      trigger.addEventListener("click", function (e) {
        e.preventDefault(); e.stopPropagation();
        showAt(i);
      });
      trigger.addEventListener("keydown", function (e) {
        if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
          e.preventDefault(); e.stopPropagation();
          showAt(i);
        }
      });
    });
    lightbox.addEventListener("click", closeLightbox); // backdrop, image, or close button
    document.addEventListener("keydown", function (e) {
      if (!lightbox.classList.contains("open")) return;
      // Tab stays available so the dialog is keyboard-traversable — trap it inside.
      if (e.key === "Tab") {
        e.preventDefault(); e.stopPropagation();
        var at = lbControls.indexOf(document.activeElement);
        lbControls[(at + (e.shiftKey ? -1 : 1) + lbControls.length) % lbControls.length].focus();
        return;
      }
      if (remoteKey(e, closeLightbox)) return;
      e.stopPropagation(); // never drive the deck behind the lightbox
      if (e.key === "Escape") { e.preventDefault(); closeLightbox(); }
      else if (e.key === "ArrowRight" || e.key === "ArrowDown") { e.preventDefault(); showAt(curIdx + 1); }
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); showAt(curIdx - 1); }
    }, true);
  }

  /* ---- live iframes: lazy-load + offline fallback -------------------------
     Every .site-frame-view iframe is converted to reveal's data-src form so it
     loads only when its slide becomes visible (and unloads after).

     A live frame shows the site directly: there is no opt-in step, and the
     frame bar's Open link is the way out. What stays is what is a real
     safeguard. A load event is not evidence (it also fires for blocked and
     error documents), so the engine asks two other questions:
       · Is the site reachable at all? A no-cors request to the frame's URL
         rejects when the network is down or the request is blocked; while it
         is pending, the frame's notice stays up, and if it fails the notice
         says so and keeps its persistent external link. A frame that cannot
         load degrades to a readable ruled fallback, never a blank box.
       · May an authored saved view give way? An author's own saved view
         (img.frame-fallback, or a .frame-fallback / .viz-fallback /
         .amrc-fallback holding one) is evidence the author chose to keep. It
         gives way only when the embed sends its declared readiness message
         (data-ready-message, origin- and source-checked), or when the iframe
         declares data-frame-trusted for this page's origin (an empty value
         trusts any origin) and the site is reachable. Otherwise the saved
         view is what the room sees — which is right for a site that refuses
         to be framed here.
     A .site-frame-view.has-shot paints a saved screenshot as its background:
     the frame still shows as soon as the site answers, but while it is being
     reached, or if it cannot be, the screenshot shows instead of an opaque
     notice, and the status is announced without covering it. */
  function lazifyFrames() {
    document.querySelectorAll(".reveal .slides .site-frame-view > iframe[src]").forEach(function (f) {
      if (!f.hasAttribute("data-src")) f.setAttribute("data-src", f.getAttribute("src"));
      f.removeAttribute("src");
    });
  }
  function initFrameFallbacks() {
    var frames = document.querySelectorAll(".reveal .slides iframe");
    if (!frames.length) return;
    var fallbackTimers = new WeakMap();
    var activation = new WeakMap();
    window.addEventListener("message", function (event) {
      frames.forEach(function (f) {
        // Cheap identity checks first: only the frame that sent the message
        // is worth parsing a URL for.
        var type = f.getAttribute("data-ready-message");
        if (!type || event.source !== f.contentWindow || !event.data || event.data.type !== type) return;
        var url = new URL(frameURL(f) || f.src, location.href);
        if (event.origin === url.origin && leafSlideFor(f) === Reveal.getCurrentSlide()) {
          f.setAttribute("data-frame-ready", "");
          clearTimeout(fallbackTimers.get(f));
          hideFallback(f);
        }
      });
    });
    function frameURL(f) { return f.getAttribute("data-src") || f.getAttribute("src") || ""; }
    var FALLBACK = ".frame-fallback, .viz-fallback, .amrc-fallback";
    function anyFallback(f) { return f.parentElement.querySelector(FALLBACK); }
    function isTrusted(f) {
      if (!f.hasAttribute("data-frame-trusted")) return false;
      var v = f.getAttribute("data-frame-trusted").trim();
      return v === "" || v === location.origin;
    }
    /* A view with .has-shot paints the author's saved screenshot as its own
       background-image (the ZMO decks), so that screenshot is the saved view. */
    function hasShot(f) { return f.parentElement.classList.contains("has-shot"); }
    /* The generated notice: a ruled paper-ground fallback with the persistent
       external link. It covers the frame only while the site is being reached
       or once it has proved unreachable. Over a .has-shot view it is a status
       for assistive technology only (data-frame-notice="quiet", visually
       hidden): the screenshot stays in view, and the frame bar keeps the Open
       link, so the notice carries none of its own. */
    function generatedFallback(f) {
      var view = f.parentElement;
      var quiet = hasShot(f);
      var openLink = f.closest(".site-frame") && f.closest(".site-frame").querySelector(".site-frame-open");
      var href = quiet ? "" : f.getAttribute("data-fallback-href") || (openLink && openLink.getAttribute("href")) || frameURL(f);
      var fb = elem('<div class="frame-fallback" data-frame-notice role="status"><p></p></div>');
      if (quiet) fb.setAttribute("data-frame-notice", "quiet");
      if (href) {
        var link = document.createElement("a");
        link.href = href;
        link.target = "_blank";
        link.rel = "noopener";
        link.textContent = STR.frameOpen + " ↗";
        fb.appendChild(link);
      }
      fb.hidden = true;
      view.appendChild(fb);
      return fb;
    }
    function hideFallback(f) {
      var fb = anyFallback(f);
      if (fb) fb.hidden = true;
      f.style.visibility = "";
    }
    // Only the engine's own notice is rewritten; an author's fallback copy is
    // theirs to word.
    function markUnavailable(fb) {
      var text = fb.hasAttribute("data-frame-notice") && fb.querySelector("p");
      if (text) text.textContent = STR.frameUnavailable;
    }
    function watchCurrent() {
      frames.forEach(function (f) {
        clearTimeout(fallbackTimers.get(f));
        fallbackTimers.delete(f);
        activation.delete(f);
        f.removeAttribute("data-frame-ready");
      });
      var cur = Reveal.getCurrentSlide();
      if (!cur) return;
      cur.querySelectorAll("iframe").forEach(function (f) {
        var token = {};
        activation.set(f, token);
        var fallback = anyFallback(f) || generatedFallback(f);
        var generated = fallback.hasAttribute("data-frame-notice");
        if (generated) fallback.querySelector("p").textContent = STR.frameLoading;
        fallback.hidden = false;
        // Whatever the fallback, the frame behind it leaves the tab order and
        // the accessibility tree; over .has-shot it also uncovers the screenshot.
        f.style.visibility = "hidden";
        var handshake = f.hasAttribute("data-ready-message");
        // Reachability decides whether the frame may show; a saved view the
        // author kept gives way only on a handshake or a trust declaration.
        var mayShow = generated ? !handshake : (!handshake && isTrusted(f));
        var url = frameURL(f);
        var current = function () { return activation.get(f) === token && Reveal.getCurrentSlide() === cur; };
        var fail = function () {
          if (!current() || f.hasAttribute("data-frame-ready")) return;
          markUnavailable(fallback);
        };
        if (navigator.onLine === false || !url) fail();
        else fetch(new URL(url, location.href).href, { mode: "no-cors", cache: "no-store", credentials: "omit" })
          .then(function () { if (current() && mayShow) hideFallback(f); }, fail);
        var timer = setTimeout(function () {
          fallbackTimers.delete(f);
          if (!f.hasAttribute("data-frame-ready") && current() && !fallback.hidden && (generated || handshake)) fail();
        }, 8000);
        fallbackTimers.set(f, timer);
      });
    }
    Reveal.on("slidechanged", watchCurrent);
    if (!Reveal.isPrintView()) watchCurrent();
  }

  /* ---- syntax highlighting (plugin-independent) --------------------------- */
  /* Highlight every <pre><code> with the slim global from
     shared/highlight.min.js (~40 KB), which is what every deck loads instead of
     reveal's 921 KB bundled highlight plugin — that plugin is not vendored and
     the engine registers no highlighter. A deck with no code slides simply
     drops the script tag and this becomes a no-op. The data-highlighted guard
     is hljs's own mark, so a second pass never re-highlights a block. */
  function highlightAll() {
    var hl = window.hljs;
    if (!hl) return;
    document.querySelectorAll(".reveal .slides pre code").forEach(function (code) {
      if (code.dataset.highlighted) return;
      try { hl.highlightElement(code); } catch (e) {}
    });
  }

  /* Optional process diagrams. Authored labels are the static/readable fallback;
     the SVG vocabulary is decorative and never carries unique information. */
  function initPipelines() {
    var diagrams = Array.from(document.querySelectorAll('[data-pipeline]'));
    if (!diagrams.length) return;
    var sheet = '<rect class="pipeline-paper" x="30" y="12" width="90" height="108"/>';
    var lines = [38, 54, 70, 86, 102].map(function (y, i) {
      return '<path class="pipeline-ink pipeline-draw" style="--part:' + i + '" d="M44 ' + y + 'h' + (i % 2 ? 48 : 62) + '"/>';
    }).join('');
    var art = {
      scan: '<g class="pipeline-fan"><rect class="pipeline-paper" x="16" y="24" width="90" height="108"/></g>' +
        '<g class="pipeline-fan">' + sheet + '<path class="pipeline-ink" d="M44 34h62M44 46h62M44 62h25v40H44zM80 62h26M80 76h26M80 90h26"/></g>',
      text: sheet + lines,
      entities: sheet + lines + '<g class="pipeline-mark pipeline-draw"><path d="M40 54h58M40 86h48"/></g>',
      match: '<path class="pipeline-link pipeline-draw" d="M44 30C85 30 65 72 104 72M44 72h60M44 114C85 114 65 72 104 72"/>' +
        '<g class="pipeline-paper"><rect x="4" y="18" width="40" height="24"/><rect x="4" y="60" width="40" height="24"/><rect x="4" y="102" width="40" height="24"/><rect x="104" y="50" width="40" height="44"/></g>' +
        '<path class="pipeline-ink" d="M12 30h24M12 72h24M12 114h24M112 64h24M112 78h16"/>',
      review: sheet + '<path class="pipeline-ink" d="M44 34h62M44 50h46"/>' +
        '<path class="pipeline-check pipeline-draw" d="M47 84l15 15 34-36"/>',
      table: '<rect class="pipeline-paper" x="4" y="22" width="142" height="100"/>' +
        '<path class="pipeline-ink" d="M4 46h142M54 22v100M102 22v100"/>' + [62,86,110].map(function(y,i){
          return '<path class="pipeline-ink pipeline-draw" style="--part:' + i + '" d="M14 ' + y + 'h30M64 ' + y + 'h28M112 ' + y + 'h24"/>';
        }).join(''),
      audio: Array.from({length: 20}, function (_, i) {
        var height = 16 + Math.round(64 * Math.abs(Math.sin(i * 1.7)));
        return '<path class="pipeline-ink pipeline-draw" style="--part:' + (i % 5) + '" d="M' + (8 + i * 7) + ' ' + (72 - height / 2) + 'v' + height + '"/>';
      }).join('')
    };
    diagrams.forEach(function (diagram) {
      var slide = leafSlideFor(diagram);
      var steps = Array.from(diagram.querySelectorAll('.pipeline-step'));
      // Leave unsupported compositions as complete, readable HTML rather than
      // letting automatic playback consume another widget's fragments.
      if (!slide || steps.length < 2 || steps.length > 5 ||
          slide.querySelectorAll('[data-pipeline]').length !== 1 || slide.querySelector('.fragment')) return;
      var timer = null, playing = false, advancing = false, staticMode = null;
      var controls = document.createElement('div');
      controls.className = 'pipeline-controls';
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'pipeline-play';
      button.textContent = STR.pipelinePlay;
      controls.appendChild(button);
      diagram.appendChild(controls);
      diagram.querySelectorAll('[data-pipeline-art]').forEach(function (slot) {
        var drawing = art[slot.getAttribute('data-pipeline-art')];
        if (!drawing) return;
        slot.setAttribute('aria-hidden', 'true');
        // Only fixed, local SVG strings enter innerHTML; never authored labels.
        slot.innerHTML = '<svg viewBox="0 0 150 144" focusable="false" aria-hidden="true">' + drawing + '</svg>';
      });
      function stop() {
        clearTimeout(timer); timer = null; playing = false;
        button.textContent = STR.pipelinePlay;
        button.setAttribute('aria-pressed', 'false');
      }
      function still() {
        return PRINT || motionPreference.matches || PARAMS.get('view') === 'scroll' ||
          (Reveal.isScrollView && Reveal.isScrollView()) ||
          msOf(getComputedStyle(diagram).getPropertyValue('--draw-run'), 560) === 0;
      }
      function refresh() {
        var nextStatic = still();
        if (nextStatic === staticMode) return;
        staticMode = nextStatic;
        stop();
        diagram.classList.toggle('pipeline-static', staticMode);
        controls.hidden = staticMode;
        steps.slice(1).forEach(function (step) {
          step.classList.toggle('fragment', !staticMode);
          step.classList.toggle('custom', !staticMode);
          if (staticMode) step.classList.remove('visible', 'current-fragment');
        });
        if (Reveal.isReady()) Reveal.sync();
      }
      function schedule() {
        timer = setTimeout(function () {
          if (!playing || document.hidden || Reveal.getCurrentSlide() !== slide || still()) { stop(); return; }
          if (steps.slice(1).every(function (step) { return step.classList.contains('visible'); })) { stop(); return; }
          advancing = true;
          Reveal.nextFragment();
          advancing = false;
          schedule();
        }, 1400);
      }
      button.addEventListener('keydown', function (event) {
        if (event.key === ' ' || event.key === 'Enter') event.stopPropagation();
      });
      button.addEventListener('click', function () {
        if (playing) { stop(); return; }
        if (still() || Reveal.getCurrentSlide() !== slide) return;
        // A pipeline owns its slide's fragments, as documented in the authoring contract.
        var indices = Reveal.getIndices(slide);
        Reveal.slide(indices.h, indices.v, -1);
        playing = true;
        button.textContent = STR.pipelinePause;
        button.setAttribute('aria-pressed', 'true');
        schedule();
      });
      Reveal.on('fragmentshown', function () { if (!advancing) stop(); });
      Reveal.on('fragmenthidden', function () { if (!advancing) stop(); });
      Reveal.on('slidechanged', stop);
      Reveal.on('overviewshown', stop);
      document.addEventListener('visibilitychange', function () { if (document.hidden) stop(); });
      motionPreference.addEventListener('change', refresh);
      // Reveal toggles scroll mode on the viewport; the same observer covers
      // the deck/slide no-draw opt-out without watching fragment mutations.
      var observer = new MutationObserver(refresh);
      [document.querySelector('.reveal'), document.querySelector('.reveal-viewport'), slide].forEach(function (el) {
        if (el) observer.observe(el, { attributes: true, attributeFilter: ['class'] });
      });
      Reveal.on('ready', refresh);
      refresh();
    });
  }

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

  /* ---- dev-only slide check (?check): outline any slide whose content spills
     past the fixed 1280×720 canvas, and make auto-fitting VISIBLE — the banner
     shows the applied data-fit scale for the current slide, amber below the
     warning threshold, red below the failure threshold. Combine with ?no-fit
     (or use ?audit, which implies both) to see authored overflow before any
     scaling is applied. ------------------------------------------------------- */
  var checkModeUpdate = null;
  function enableCheckMode() {
    var banner = elem('<div class="deck-overflow-banner" style="position:fixed;top:8px;left:50%;transform:translateX(-50%);z-index:90;font:600 11px/1 ui-monospace,monospace;letter-spacing:.1em;text-transform:uppercase;padding:6px 11px;border-radius:4px;background:#c0392b;color:#fff;box-shadow:0 2px 10px rgba(0,0,0,.35);pointer-events:none">Slide overflows 1280×720</div>');
    banner.hidden = true;
    document.body.appendChild(banner);
    function check() {
      var s = Reveal.getCurrentSlide();
      if (!s) return;
      var fitted = s.hasAttribute("data-fit");
      var k = fitted ? parseFloat(s.getAttribute("data-fit")) : 1;
      // A fitted slide's layout boxes are unscaled (transforms don't change
      // scrollHeight), so the raw overflow test only applies to unfitted slides.
      var over = !fitted && (s.scrollHeight > s.clientHeight + 1 || s.scrollWidth > s.clientWidth + 1);
      var fail = s.hasAttribute("data-fit-fail") || (fitted && k < FIT_FAIL && !s.hasAttribute("data-fit-allow"));
      var warn = fitted && k < FIT_WARN;
      var msg = "", color = "#c0392b";
      if (over) msg = NO_FIT ? "Authored overflow (fitting disabled)" : "Slide overflows 1280×720";
      else if (fitted) {
        msg = "Auto-fitted ×" + k.toFixed(3) + (fail ? " — below " + FIT_FAIL : warn ? " — below " + FIT_WARN : "");
        color = fail ? "#c0392b" : warn ? "#b9770e" : "#1e8449";
      }
      var outline = over || fail ? "#c0392b" : warn ? "#b9770e" : "";
      s.style.outline = outline ? "3px solid " + outline : "";
      s.style.outlineOffset = outline ? "-3px" : "";
      banner.textContent = msg;
      banner.style.background = color;
      banner.hidden = !msg;
    }
    checkModeUpdate = check;
    Reveal.on("slidechanged", check);
    check();
  }

  function init() {
    var reveal = document.querySelector(".reveal");
    decorateChrome();
    initPipelines();
    initSteppers();   // before Reveal.initialize: their cue fragments must exist when it indexes the slides
    initToggles();
    lazifyFrames();   // live iframes load only when their slide becomes visible

    recordStacks();   // before Reveal.initialize: the print view breaks stacks up
    leafSlides().forEach(function (slide, i) {
      if (slide.id) return;
      var label = slide.dataset.toc || (slide.querySelector("h1,h2") || {}).textContent || "slide";
      var id = label.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "slide";
      var baseId = id, suffix = 2;
      while (document.getElementById(id)) id = baseId + "-" + suffix++;
      slide.id = id;
    });
    window.DeckRuntime.ready = Reveal.initialize({
      width: 1280, height: 720, margin: 0,
      minScale: 0.2, maxScale: 2.0,
      // Never switch to reveal 6's scroll view on narrow screens: the theme is
      // designed around a scaled 1280×720 canvas, and the automatic scroll mode
      // (≤435 px wide) clips two-column slides on portrait phones.
      scrollActivationWidth: null,
      center: false, hash: true,
      controls: false, progress: true, slideNumber: false,
      transition: CFG.transition || "fade",
      transitionSpeed: "default",
      autoAnimate: !motionPreference.matches,
      defaultTiming: CFG.defaultTiming || null,
      totalTime: CFG.totalTime || null,
      backgroundTransition: "fade",
      overview: true, touch: true, keyboard: true,
      // PDF export (?print-pdf): one printed page per slide. Reveal's default
      // is Infinity, so any slide even 1px over the page height spilled onto
      // extra pages — the "one slide, several pages" bug. The house style is a
      // fixed 1280×720 screen per slide, so a hard cap of 1 is always right.
      pdfSeparateFragments: false, pdfMaxPagesPerSlide: 1,
      plugins: revealPlugins()
    }).then(function () {
      decorateSlides();   // fill [data-contact] slots
      buildFooter(reveal);
      buildRunhead(reveal);
      buildTOC(reveal);
      fileEmbedsReady = loadFileEmbeds();
      initScrollRegions();
      buildLightbox();
      initFrameFallbacks();
      highlightAll();   // highlight code via global hljs (works without the bundled plugin)
      update();
      // Late-loading media (lazy data-src images, embeds) can change a slide's
      // height after the first fit pass — re-fit the slide when they arrive.
      // Images only: iframes are reloaded by the browser whenever the fit
      // wrapper reparents them, so refitting on iframe load would loop.
      document.querySelector(".slides").addEventListener("load", function (e) {
        if (e.target && e.target.nodeName === "IMG") refitAfterLoad(e.target);
      }, true);
      // If the tab hides mid-roll, rAF freezes; snap any counting numeral to its
      // final value so none is ever left reading a partial count (or 0).
      document.addEventListener("visibilitychange", function () {
        if (!document.hidden) return;
        document.querySelectorAll("[data-count]").forEach(function (el) {
          if (el._countRAF) { cancelAnimationFrame(el._countRAF); el._countRAF = null; }
          if (el._countTO) { clearTimeout(el._countTO); el._countTO = null; }
          var done = el.getAttribute("data-count-text");
          if (done !== null) el.textContent = done;
        });
      });
      if (CHECK_MODE) enableCheckMode();
      motionPreference.addEventListener("change", function () { Reveal.configure({ autoAnimate: !motionPreference.matches }); });

      // Defensive relayout: recompute the scale once the window and webfonts
      // have settled, in case the deck initialised before it had real size.
      window.addEventListener("load", function () { Reveal.layout(); fitReady = true; fitSlide(Reveal.getCurrentSlide()); });
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { Reveal.layout(); fitReady = true; fitSlide(Reveal.getCurrentSlide()); });
      // Reveal's resize event only fires when its scale changes. A CSS
      // breakpoint can change our safe area even at the same scale, so listen
      // to the viewport itself. Other slides re-check their geometry on entry.
      var resizeFitFrame = null;
      window.addEventListener("resize", function () {
        if (PRINT) return;
        if (resizeFitFrame !== null) cancelAnimationFrame(resizeFitFrame);
        resizeFitFrame = requestAnimationFrame(function () {
          resizeFitFrame = null;
          Reveal.layout();
          fitSlide(Reveal.getCurrentSlide());
        });
      });

      // PDF export (?print-pdf): every slide prints, so every slide needs the
      // overflow fit — not just the current one. Re-fit them all (force: the
      // pass may re-run once fonts settle or after reveal builds its
      // .pdf-page layout, whichever lands last).
      if (PRINT) {
        var fitAllPages = function () {
          if (!fitReady || !document.querySelector(".reveal .pdf-page")) return;
          settleSlides(leafSlides());
        };
        Reveal.on("pdf-ready", fitAllPages);
        if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitAllPages);
      }

      Reveal.addKeyBinding({ keyCode: 84, key: "T", description: "Table of contents" }, toggleTOC);
      // While the TOC dialog is open, all keys act on the dialog (capture phase,
      // before reveal's own handler): Esc closes, arrows move, Tab is trapped.
      document.addEventListener("keydown", tocKeydown, true);
    });

    Reveal.on("slidechanged", update);
    // Overview hides the footer; inert takes its buttons out of the tab order
    // and the pointer path too, so nothing invisible stays clickable.
    Reveal.on("overviewshown", function () { if (footer) { footer.style.opacity = "0"; footer.inert = true; } });
    Reveal.on("overviewhidden", function () { if (footer) { footer.style.opacity = ""; footer.inert = false; } });
  }

  function revealPlugins() {
    var p = [];
    if (window.RevealNotes) p.push(RevealNotes);
    if (window.RevealZoom) p.push(RevealZoom);
    if (window.RevealSearch) p.push(RevealSearch);
    return p;
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
