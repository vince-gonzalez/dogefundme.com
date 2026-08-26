/* ============================================================
 * mark.js — Đ, the Dogecoin symbol
 *
 * U+0110 LATIN CAPITAL LETTER D WITH STROKE. A letter of the Croatian,
 * Serbian and Vietnamese alphabets that Dogecoin adopted as its symbol,
 * the way $ was adopted for dollars.
 *
 * Chosen over a Shiba drawing deliberately. The Doge meme is a
 * photograph of a specific dog and photographs carry copyright; the
 * letter Đ is a character in the Unicode standard and characters are
 * not copyrightable. It is also the symbol Dogecoin actually uses, so
 * it reads as the currency rather than as a joke about it.
 *
 * And it costs six rows instead of twelve, which the QR needs back.
 * ============================================================ */
'use strict';

var GLYPH = 'Đ';   // Đ

// The stroke crosses the STEM ONLY and overhangs to the left. Running it
// all the way across splits the bowl in two, and the result reads as a
// capital B -- which is what the first version of this did.
var BLOCK = [
  '  ██████▄  ',
  '  ██   ▀██ ',
  '  ██     ██',
  '████     ██',
  '████     ██',
  '  ██     ██',
  '  ██   ▄██ ',
  '  ██████▀  '
];

/**
 * The mark sized to the space available.
 * Returns an array of lines, or null when even the inline glyph is too
 * much — the payment code always outranks the branding.
 */
function art(cols, rowsAvailable) {
  cols = cols || 80;
  if (cols >= 30 && rowsAvailable >= BLOCK.length) return BLOCK;
  if (rowsAvailable >= 1) return [GLYPH + '  dogefundme'];
  return null;
}

module.exports = { art: art, BLOCK: BLOCK, GLYPH: GLYPH };
