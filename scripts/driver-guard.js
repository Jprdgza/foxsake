/**
 * Whether zen-driver.js answers a request. Browsers attach Origin to cross-site requests and can't add custom
 * headers without a CORS preflight (which the driver never approves), so web pages can't drive the test browser.
 * The Host check stops a website whose name was pointed at 127.0.0.1 (DNS rebinding), which counts as same-site.
 */
export function allowed({ method, headers }, port) {
  return method === "POST" && !headers.origin && headers["x-foxsake-driver"] === "1" &&
    [`127.0.0.1:${port}`, `localhost:${port}`].includes(headers.host);
}
