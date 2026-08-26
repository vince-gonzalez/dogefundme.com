/* ============================================================
 * qr.js — render a QR code as scannable half-blocks in a terminal
 *
 * Why half-blocks: a terminal cell is roughly twice as tall as it is
 * wide. Drawing one module per cell produces a stretched QR that is
 * 90-146 columns wide for a payment payload -- too wide for an
 * 80-column terminal, and distorted. Packing two module ROWS into one
 * cell with the block glyphs cancels the aspect ratio and halves the
 * width. That is the whole trick, and it is why this scans.
 *
 * Colour is forced to black-on-white with ANSI. An unforced QR inherits
 * the user's theme, and on a dark terminal it renders inverted -- many
 * phone scanners will not read an inverted code.
 * ============================================================ */
'use strict';

var qrcode = require('./qrcode-generator.js');

var RESET = '[0m';
var BLACK_ON_WHITE = '[48;5;15m[38;5;0m';

var BOTH  = '█';   // full block   - both modules dark
var UPPER = '▀';   // upper half   - top dark, bottom light
var LOWER = '▄';   // lower half   - top light, bottom dark
var NONE  = ' ';        // both light

var QUIET = 4;          // modules of quiet zone, required by the spec

/**
 * Build the module matrix, padded with the quiet zone.
 * Returns { size, dark(row,col) }.
 */
function matrix(text, ecc) {
  var qr = qrcode(0, ecc || 'M');   // type 0 = auto-fit smallest version
  qr.addData(text);
  qr.make();
  var count = qr.getModuleCount();
  var size = count + QUIET * 2;
  return {
    size: size,
    dark: function (row, col) {
      var r = row - QUIET, c = col - QUIET;
      if (r < 0 || c < 0 || r >= count || c >= count) return false;
      return qr.isDark(r, c);
    }
  };
}

/**
 * Render to a string of lines. Two module rows per text row.
 *
 * opts.color  — terminal renders ANSI. Forces black-on-white, which is
 *               always correctly polarised regardless of the user's theme.
 * opts.invert — no ANSI available. Swap glyph polarity so the code reads
 *               correctly on a DARK terminal, where a bare '█' is a light
 *               pixel. Without this a QR on a dark theme is inverted, and
 *               most phone scanners refuse an inverted code.
 */
function render(text, opts) {
  opts = opts || {};
  var color = opts.color !== false;
  var flip = !color && opts.invert !== false;   // dark terminal is the default
  var m = matrix(text, opts.ecc);
  var lines = [];

  for (var row = 0; row < m.size; row += 2) {
    var out = color ? BLACK_ON_WHITE : '';
    for (var col = 0; col < m.size; col++) {
      var top = m.dark(row, col);
      // an odd final row pairs with a light module, not with nothing
      var bottom = (row + 1 < m.size) ? m.dark(row + 1, col) : false;
      if (flip) { top = !top; bottom = !bottom; }
      out += top ? (bottom ? BOTH : UPPER) : (bottom ? LOWER : NONE);
    }
    lines.push(out + (color ? RESET : ''));
  }
  return lines.join('\n');
}

/**
 * Columns and rows this QR will occupy, so a caller can warn before
 * printing something that will not fit and therefore will not scan.
 */
function dimensions(text, ecc) {
  var m = matrix(text, ecc);
  return { cols: m.size, rows: Math.ceil(m.size / 2) };
}

/**
 * True if the terminal is big enough to show the whole code at once.
 * A QR split across a scroll boundary does not scan.
 */
function fits(text, ecc) {
  var d = dimensions(text, ecc);
  return d.cols <= termCols() && d.rows <= termRows();
}

function termCols() { return process.stdout.columns || 80; }
/** Leave a couple of rows so the code is not flush against the prompt. */
function termRows() { return (process.stdout.rows || 24) - 2; }

/**
 * Pick the strongest error correction that still fits on screen.
 *
 * Higher ECC survives a smudged or partly covered code, but costs
 * modules -- and a QR that overflows the terminal scrolls, and a QR
 * split across a scroll boundary scans at 0%. Fitting beats robustness
 * here, because the code lives on a screen for ten seconds, not on a
 * sticker for a year. Returns null if even 'L' will not fit.
 */
function chooseEcc(text) {
  var order = ['Q', 'M', 'L'];
  for (var i = 0; i < order.length; i++) {
    if (fits(text, order[i])) return order[i];
  }
  return null;
}

module.exports = {
  render: render,
  dimensions: dimensions,
  fits: fits,
  chooseEcc: chooseEcc,
  termCols: termCols,
  termRows: termRows
};
