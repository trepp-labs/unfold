/* Unfold v2 lazy loading: paints the first lesson's cover early, and fetches CodeMirror and KaTeX when a step needs them.
   Runs right after core.js and the first demo, ahead of every other module. */
(function () {
  "use strict";
  const U = window.Unfold;
  if (!U) return;
  const $ = id => document.getElementById(id);

  /* ---------- libraries ---------- */
  const firstSheet = document.querySelector('link[rel="stylesheet"]');
  function add(tag, props) {
    return new Promise((resolve, reject) => {
      const node = Object.assign(document.createElement(tag), props);
      node.onload = () => resolve();
      node.onerror = () => { node.remove(); reject(new Error("Could not load " + (props.src || props.href))); };
      // Library styles go ahead of the app's own, so the app's rules keep winning.
      if (tag === "link") firstSheet.before(node); else document.head.append(node);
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
  U.lazy = {
    codemirror: library("CodeMirror", cm + "codemirror.css",
      ["codemirror", "runmode", "mode/javascript", "mode/python", "mode/xml", "mode/css", "mode/htmlmixed", "mode/clike"]
        .map(file => cm + file + ".js")),
    katex: library("katex", "vendor/katex/katex.min.css", ["vendor/katex/katex.min.js"])
  };
  /* Once the page is up, fetch both while the viewer reads, the editor first. */
  addEventListener("load", () => {
    const next = () => U.lazy.katex.load().catch(() => {});
    U.lazy.codemirror.load().then(next, next);
  });

  /* ---------- the first lesson's cover ---------- */
  const params = new URLSearchParams(location.search);
  if (location.hash || params.has("lesson") || params.has("step")) return;
  const first = U.demos[0], player = $("ufPlayer"), start = $("ufBigPlay");
  new Image().src = "assets/cart-loop.svg";   // the stylesheet asks for it only after layout
  player.toggleAttribute("data-cart", true);
  player.classList.add("uf-fresh");
  $("ufKind").textContent = first.kind;
  $("ufTitle").textContent = first.title;
  // The first lesson's tab holds the row's height, so the card does not jump when the engine fills the rest in.
  const tab = U.util.el("button", "uf-tab");
  tab.type = "button";
  tab.setAttribute("aria-pressed", "true");
  tab.append(U.util.el("i", null, "</>"), U.util.el("small", null, first.kind), U.util.el("span", null, first.title));
  tab.firstChild.setAttribute("aria-hidden", "true");
  tab.lastChild.style.minHeight = "2lh";   // other lessons' titles take two lines
  $("ufTabs").append(tab);

  /* Start shows before the engine is wired. Keep an early press and replay it. */
  let pressed = false;
  const early = () => { pressed = true; };
  start.addEventListener("click", early);
  document.addEventListener("DOMContentLoaded", () => {
    start.removeEventListener("click", early);
    if (pressed && U.engine) start.click();
  }, {once: true});
})();
