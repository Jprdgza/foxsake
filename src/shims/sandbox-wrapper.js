// Fox Sake: stands in for a page from the manifest's `sandbox.pages` on Firefox before 154. Shows the real page
// in a sandboxed iframe (own opaque origin, no extension APIs) and passes messages between it and the page
// that opened this one. Each direction only accepts messages from the window it belongs to.
(() => {
  "use strict";
  const outer = window.parent !== window ? window.parent : window.opener;
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox", "allow-scripts"); // before src, and never allow-same-origin
  frame.src = document.body.dataset.foxsakePage + location.search + location.hash;
  for (const e of [document.documentElement, document.body, frame]) {
    e.style.cssText = "margin:0;padding:0;border:0;width:100%;height:100%;display:block;overflow:hidden;background:transparent";
  }
  let sameExtension = false;
  try { sameExtension = !!outer && outer.location.origin === location.origin; } catch (e) { /* a website */ }
  window.addEventListener("message", (e) => {
    if (e.source === null) return;
    if (e.source === frame.contentWindow) {
      if (outer) outer.postMessage(e.data, sameExtension ? location.origin : "*", [...e.ports]);
    } else if (outer && e.source === outer) {
      // The sandboxed page's origin is opaque, so "*" is the only target that reaches it; it goes to that frame only.
      frame.contentWindow.postMessage(e.data, "*", [...e.ports]);
    }
  });
  window.addEventListener("hashchange", () => { frame.src = document.body.dataset.foxsakePage + location.search + location.hash; });
  document.body.appendChild(frame);
})();
