// What integrity.json's hashes are made from, shared by the build and the add-on's own check.
// Mozilla's signing rewrites manifest.json with different spacing and line breaks, so that file is compared by its
// content; every other file is compared byte for byte.
export function comparableBytes(path, bytes) {
  if (path !== "manifest.json") return bytes;
  try {
    return new TextEncoder().encode(JSON.stringify(JSON.parse(new TextDecoder().decode(bytes))));
  } catch {
    return bytes; // not JSON: won't match
  }
}
