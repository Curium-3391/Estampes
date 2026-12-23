// Browser stand-in for node:crypto, only for what src/canvas-state.js uses: a
// short content tag for marks. It is not a cryptographic hash.
export function createHash() {
  let text = "";
  const api = {
    update(part) { text += part; return api; },
    digest() {
      let out = "";
      for (let seed = 0; seed < 8; seed++) {
        let h = 0x811c9dc5 ^ seed;
        for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
        out += (h >>> 0).toString(16).padStart(8, "0");
      }
      return out;
    },
  };
  return api;
}
