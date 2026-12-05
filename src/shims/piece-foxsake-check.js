// Piece: Fox Sake's replacement check. Fox Sake (and only Fox Sake: sender ID button@foxsake) asks the
// add-on for the random nonce of the build it installed. A same-version file built somewhere else can't
// know it, so Fox Sake notices the swap. The check message is hidden from the extension's own
// onMessageExternal listeners.
{
  const FOXSAKE_ID = "button@foxsake";
  const isCheck = (msg, sender) =>
    !!(sender && sender.id === FOXSAKE_ID && msg && typeof msg === "object" && msg.type === "foxsake-check");
  if (RUNTIME && RUNTIME.onMessageExternal) {
    // Registered before any extension code runs, on the real event.
    RUNTIME.onMessageExternal.addListener((msg, sender) =>
      isCheck(msg, sender) ? Promise.resolve({ foxsakeNonce: FOXSAKE.nonce }) : undefined);
    for (const t of TARGETS) {
      const rt = t.runtime;
      const ev = rt && rt.onMessageExternal;
      if (!ev) continue;
      const wrapped = new WeakMap();
      const wrap = (fn) => {
        let w = wrapped.get(fn);
        if (!w) {
          w = function (msg, sender, ...rest) { return isCheck(msg, sender) ? undefined : fn.call(this, msg, sender, ...rest); };
          wrapped.set(fn, w);
        }
        return w;
      };
      define(rt, "onMessageExternal", {
        addListener: (fn) => ev.addListener(wrap(fn)),
        removeListener: (fn) => ev.removeListener(wrapped.get(fn) || fn),
        hasListener: (fn) => ev.hasListener(wrapped.get(fn) || fn),
        hasListeners: () => (typeof ev.hasListeners === "function" ? ev.hasListeners() : false),
      });
    }
  }
}
