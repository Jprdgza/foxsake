// Piece: keeps webRequestBlocking to what Chrome allows. In Manifest V3, Chrome's webRequestAuthProvider
// only lets an extension answer login prompts (onAuthRequired). Firefox needs webRequestBlocking for that,
// which would also let it block, redirect and change every request. So "blocking" listeners are refused on
// every other event, the way Chrome does it: an error in the console, and the listener isn't added.
{
  const isBlocking = (list) => list.some((s) => /blocking/i.test(s));
  for (const t of TARGETS) {
    const wr = t.webRequest;
    if (!wr) continue;
    for (const name of Object.keys(wr)) {
      const ev = wr[name];
      if (name === "onAuthRequired" || !/^on[A-Z]/.test(name) || !ev || typeof ev.addListener !== "function") continue;
      const guarded = {
        addListener: (fn, filter, spec, ...rest) => {
          // Copied first, so the list that's checked is the list that's used.
          const copy = spec == null ? spec : Array.from(spec, String);
          if (copy && isBlocking(copy)) {
            console.error(`[foxsake] webRequest.${name}: this extension may not use blocking webRequest listeners (Chrome doesn't allow it either).`);
            return undefined;
          }
          return copy == null ? ev.addListener(fn, filter) : ev.addListener(fn, filter, copy, ...rest);
        },
        removeListener: (fn) => ev.removeListener(fn),
        hasListener: (fn) => ev.hasListener(fn),
        hasListeners: () => (typeof ev.hasListeners === "function" ? ev.hasListeners() : false),
      };
      define(wr, name, guarded);
    }
  }
}
