// Piece: externally_connectable for other extensions. Chrome only delivers external messages and connections
// from extensions the manifest allows; Firefox has no such setting and lets every installed add-on in.
// Listeners registered from here on only see allowed senders (sender.id is set by the browser): other
// messages are dropped and other ports disconnected. Loaded right after foxsake-check, whose own listener is
// already on the real event, and before the website bridge, whose messages don't use these events.
{
  const allowedIds = new Set(FOXSAKE.externalIds || []);
  const isAllowed = (sender) => !!sender && typeof sender.id === "string" && allowedIds.has(sender.id);
  const guard = (rt, name, wrapListener) => {
    const ev = rt && rt[name];
    if (!ev) return;
    const wrapped = new WeakMap();
    const wrap = (fn) => {
      let w = wrapped.get(fn);
      if (!w) wrapped.set(fn, (w = wrapListener(fn)));
      return w;
    };
    define(rt, name, {
      addListener: (fn) => ev.addListener(wrap(fn)),
      removeListener: (fn) => ev.removeListener(wrapped.get(fn) || fn),
      hasListener: (fn) => ev.hasListener(wrapped.get(fn) || fn),
      hasListeners: () => (typeof ev.hasListeners === "function" ? ev.hasListeners() : false),
    });
  };
  for (const t of TARGETS) {
    guard(t.runtime, "onMessageExternal", (fn) => function (msg, sender, ...rest) {
      return isAllowed(sender) ? fn.call(this, msg, sender, ...rest) : undefined;
    });
    guard(t.runtime, "onConnectExternal", (fn) => function (port, ...rest) {
      if (isAllowed(port && port.sender)) return fn.call(this, port, ...rest);
      try { port.disconnect(); } catch (e) { /* already closed */ }
      return undefined;
    });
  }
}
