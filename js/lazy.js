/* Unfold v2 lazy loading: paints the first lesson's cover early, and fetches CodeMirror and KaTeX when a step needs them.
   Async, because deferred scripts wait for every stylesheet: this one asks for the cover's picture straight away.
   So it can run before or after any other module, and each part below allows for both. */
(function () {
  "use strict";
  const $ = id => document.getElementById(id);
  const after = (src, isDone, run) => isDone() ? run() :
    document.addEventListener("load", event => { if (event.target.matches?.(`script[src="${src}"]`)) run(); }, true);
  const params = new URLSearchParams(location.search);
  const cover = !location.hash && !params.has("lesson") && !params.has("step");
  // The largest thing on the first screen. The stylesheet would ask for it only after layout, behind every script.
  if (cover) Object.assign(new Image(), {fetchPriority: "high", src: "assets/cart-loop.svg"});

  /* Buttons show before the engine is wired. Keep the latest early press and replay it. */
  let pressed = null;
  const early = event => { pressed = event.target.closest("button") || pressed; };
  document.addEventListener("click", early);
  document.addEventListener("DOMContentLoaded", () => {
    document.removeEventListener("click", early);
    if (pressed && window.Unfold?.engine) pressed.click();
  }, {once: true});

  /* ---------- libraries ---------- */
  function add(tag, props) {
    return new Promise((resolve, reject) => {
      const node = Object.assign(document.createElement(tag), props);
      node.onload = () => resolve();
      node.onerror = () => { node.remove(); reject(new Error("Could not load " + (props.src || props.href))); };
      // Library styles go ahead of the app's own, so the app's rules keep winning.
      if (tag === "link") document.querySelector('link[rel="stylesheet"]').before(node); else document.head.append(node);
    });
  }
  /* {now, load}: now is the library once all of it is in, else null. load() fetches it, once.
     Scripts download together and run in order. Only the first script is essential: without a mode, that language is
     uncoloured. If it fails, the load is forgotten, so the next step that needs it tries again. */
  function library(name, style, scripts) {
    let pending = null;
    const lib = {
      now: null,
      load() {
        if (pending) return pending;
        pending = Promise.all([
          add("link", {rel: "stylesheet", href: style}).catch(() => {}),
          ...scripts.map((src, i) => i ? add("script", {src, async: false}).catch(() => {}) : add("script", {src, async: false}))
        ]).then(() => lib.now = window[name]);
        pending.catch(() => { pending = null; });
        return pending;
      }
    };
    return lib;
  }
  const cm = "vendor/codemirror/";
  const lazy = {
    codemirror: library("CodeMirror", cm + "codemirror.css",
      ["codemirror", "runmode", "mode/javascript", "mode/python", "mode/xml", "mode/css", "mode/htmlmixed", "mode/clike"]
        .map(file => cm + file + ".js")),
    katex: library("katex", "vendor/katex/katex.min.css", ["vendor/katex/katex.min.js"])
  };
  after("js/core.js", () => window.Unfold, () => { window.Unfold.lazy = lazy; });
  /* Once the page is up, fetch both while the viewer reads, the editor first. */
  const warm = () => {
    const next = () => lazy.katex.load().catch(() => {});
    lazy.codemirror.load().then(next, next);
  };
  if (document.readyState === "complete") warm(); else addEventListener("load", warm);

  /* ---------- the first lesson's cover ---------- */
  if (cover) after("js/demo-bug.js", () => window.Unfold?.demos.length, () => {
    if (window.Unfold.engine) return;   // the engine got here first and has drawn it
    const {demos: [first], util: {el}} = window.Unfold, player = $("ufPlayer");
    player.toggleAttribute("data-cart", true);
    player.classList.add("uf-fresh");
    $("ufKind").textContent = first.kind;
    $("ufTitle").textContent = first.title;
    // The first lesson's tab holds the row's height, so the card does not jump when the engine fills the rest in.
    const tab = el("button", "uf-tab");
    tab.type = "button";
    tab.setAttribute("aria-pressed", "true");
    tab.append(el("i", null, "</>"), el("small", null, first.kind), el("span", null, first.title));
    tab.firstChild.setAttribute("aria-hidden", "true");
    tab.lastChild.style.minHeight = "2lh";   // other lessons' titles take two lines
    $("ufTabs").append(tab);
  });
})();
