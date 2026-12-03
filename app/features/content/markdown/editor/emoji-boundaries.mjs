// The browser build lowers Unicode sets in JavaScript modules for older engines.
/** @param {string} source */
export function match_emoji(source) {
  return source.matchAll(/\p{RGI_Emoji}(?!\uFE0E)/gv)
}
