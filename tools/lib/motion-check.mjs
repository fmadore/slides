import assert from 'node:assert/strict';
import { hermeticContext, openDeck } from './pages.mjs';

/** In the page: show every slide and read what is animated on it. */
function walkMarks() {
  const ms = value => {
    const n = parseFloat(value);
    return isNaN(n) ? 0 : (/ms$/.test(String(value).trim()) ? n : n * 1000);
  };
  const label = (el, pseudo) => {
    const cls = el.getAttribute && el.getAttribute('class');
    return `${el.tagName.toLowerCase()}${cls ? '.' + cls.trim().split(/\s+/).join('.') : ''}${pseudo || ''}`;
  };
  // Every animated mark on a slide, including the ::before/::after the
  // signature actually draws its rules and plates with.
  const marksOn = slide => {
    const out = [];
    for (const el of [slide, ...slide.querySelectorAll('*')]) {
      for (const pseudo of [null, '::before', '::after']) {
        const cs = getComputedStyle(el, pseudo);
        if (!cs.animationName || cs.animationName === 'none') continue;
        out.push({
          what: label(el, pseudo),
          name: cs.animationName,
          longest: Math.max(...cs.animationDuration.split(',').map(ms)),
        });
      }
    }
    return out;
  };
  const walk = () => {
    const slides = [];
    const hs = Reveal.getHorizontalSlides();
    for (let h = 0; h < hs.length; h++) {
      Reveal.slide(h, 0);
      while (Reveal.nextFragment()) { /* fragment-revealed marks count too */ }
      const slide = Reveal.getCurrentSlide();
      slides.push({
        h: h + 1,
        drawRun: getComputedStyle(slide).getPropertyValue('--draw-run').trim(),
        marks: marksOn(slide),
        // deck.js reads the same property before starting a count, so the JS
        // half is measured here too: nothing may still be rolling.
        rolling: [...slide.querySelectorAll('[data-count]')]
          .filter(el => el._countRAF)
          .map(el => label(el, null)),
        counts: slide.querySelectorAll('[data-count]').length,
      });
    }
    return slides;
  };
  return walk();
}

/** The one stiller has to reach every animated mark.
 *  `--draw-run` is the single property print, `?print-pdf`, reduced motion and
 *  .no-draw all throw, and the promise is that throwing it stills the whole
 *  signature. The opt-out no deck applies is the opt-out nothing exercises, so
 *  this measures the catalogue with motion on, under .no-draw, and under
 *  reduced motion: a mark that stopped reading the switch shows up, and so does
 *  a theme that quietly lost its motion — a walk that counts no running mark
 *  proves nothing and fails. Every other pass runs still, so this is also where
 *  a numeral is watched rolling to the value its author wrote. */
export async function checkMotionSwitch(browser, base, diagnostics = null, deck = '_showcase') {
  const ctx = await hermeticContext(browser, base, { diagnostics, label: 'motion-switch',
    viewport: { width: 1280, height: 720 }, reducedMotion: 'no-preference' });
  try {
    const page = await ctx.newPage();
    await openDeck(page, base, `talks/${deck}`);
    const moving = await page.evaluate(walkMarks);
    const counted = await page.evaluate(async () => {
      const wrong = [];
      let rolled = 0;
      for (const slide of new Set([...document.querySelectorAll('.slides [data-count]')].map(el => el.closest('section')))) {
        // Leave and return: the walk above has already started this slide's roll.
        const { h, v = 0 } = Reveal.getIndices(slide);
        Reveal.slide(h === 0 ? 1 : 0, 0);
        Reveal.slide(h, v);
        const numerals = [...slide.querySelectorAll('[data-count]')];
        const until = performance.now() + 10000;
        for (let frames = 0; frames < 5 || numerals.some(el => el._countRAF); frames++) {
          if (performance.now() > until) break;
          rolled += frames === 0 ? 0 : numerals.filter(el => el._countRAF && el.textContent !== el.getAttribute('data-count-text')).length;
          await new Promise(requestAnimationFrame);
        }
        for (const el of numerals) {
          const authored = el.getAttribute('data-count-text');
          if (el._countRAF || el.textContent !== authored) wrong.push(`#${h + 1} reads ${el.textContent}, not ${authored}`);
        }
      }
      return { wrong, rolled };
    });
    await page.evaluate(() => document.querySelector('.reveal').classList.add('no-draw'));
    const still = { '.no-draw': await page.evaluate(walkMarks) };
    await page.evaluate(() => document.querySelector('.reveal').classList.remove('no-draw'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    still['reduced motion'] = await page.evaluate(walkMarks);

    // Reduced motion's backstop leaves 0.001ms where it cuts a duration to nothing.
    const running = slides => slides.flatMap(slide => slide.marks
      .filter(mark => mark.longest >= 1).map(mark => `#${slide.h} ${mark.what} (${mark.name})`));
    const drew = running(moving).length;
    const counters = moving.reduce((n, slide) => n + slide.counts, 0);
    assert.ok(drew, 'no animated mark runs: nothing to still, so this check would pass on a theme with no signature left');
    assert.ok(counters && counted.rolled, `no [data-count] numeral rolls (${counters} found)`);
    assert.deepEqual(counted.wrong, [], 'numerals that did not roll to their authored value');
    for (const [name, slides] of Object.entries(still)) {
      assert.deepEqual(slides.filter(slide => slide.drawRun !== '0s').map(slide => `#${slide.h} (${slide.drawRun})`), [], `${name} left --draw-run running`);
      assert.deepEqual(running(slides), [], `${name} did not reach these marks`);
      assert.deepEqual(slides.flatMap(slide => slide.rolling.map(what => `#${slide.h} ${what}`)), [], `a count is still rolling under ${name}`);
    }
    return `.no-draw and reduced motion each still all ${drew} animated mark(s) and ${counters} count(s); numerals roll to their authored value`;
  } catch (error) {
    diagnostics?.capture('motion switch', error.stack || String(error));
    throw error;
  } finally {
    await ctx.close();
  }
}
