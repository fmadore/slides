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
