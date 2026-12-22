/* The one enhancement of a reading edition: copy buttons for its citation.
   The page is complete without this file; the buttons stay hidden. */
(function () {
  "use strict";
  document.querySelectorAll("button[data-copy]").forEach(function (button) {
    var source = document.getElementById(button.dataset.copy);
    var label = button.textContent;
    var timer = 0;
    if (!source) return;
    button.hidden = false;
    function say(text) {
      clearTimeout(timer);
      button.textContent = text;
      timer = setTimeout(function () { button.textContent = label; }, 2400);
    }
    function select() {     // no clipboard access: leave the text ready to copy
      var range = document.createRange();
      range.selectNodeContents(source);
      var selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      say(button.dataset.selected);
    }
    button.addEventListener("click", function () {
      if (!navigator.clipboard) return select();
      navigator.clipboard.writeText(source.textContent.trim()).then(function () { say(button.dataset.copied); }, select);
    });
  });
})();
