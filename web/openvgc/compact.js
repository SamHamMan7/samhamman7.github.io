// A compact copy of the practice network, built on this device from the files it already has: the big weight tables go
// from 32 to 8 bits. It takes a third of the memory and runs faster, and it plays as well (see build-compact-recipe.py).
// The recipe names every byte, and the result is checked against its hash.
export async function compact(full, recipe) {
  const out = new Uint8Array(recipe.bytes), rest = Uint8Array.from(atob(recipe.rest), c => c.charCodeAt(0)), whole = full.byteOffset % 4 ? full.slice() : full;
  let at = 0, used = 0;
  for (const [kind, a, n, scale, columns] of recipe.steps) {
    if (kind === 'l') { out.set(rest.subarray(used, used + a), at); used += a; at += a; continue; }
    if (kind === 'c') { out.set(whole.subarray(a, a + n), at); at += n; continue; }
    // 'q': same order as the original. 't': the original is stored by columns, `columns` of them.
    const w = new Float32Array(whole.slice(a, a + n * 4).buffer), to = new Int8Array(out.buffer, at, n), rows = columns ? n / columns : 0;
    for (let i = 0; i < n; i++) { const x = Math.fround(w[i] / scale), r = Math.round(x), even = r - x === 0.5 && r % 2 ? r - 1 : r; to[columns ? (i % columns) * rows + (i / columns | 0) : i] = even > 127 ? 127 : even < -128 ? -128 : even; }
    at += n;
  }
  const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', out))].map(x => x.toString(16).padStart(2, '0')).join('');
  if (sha !== recipe.sha256) throw Error('The compact network came out wrong.');
  return out;
}
