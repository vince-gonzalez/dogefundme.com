/* ============================================================
 * shiba.js — an original ASCII shiba inu
 *
 * Drawn from scratch, not traced from the Kabosu photograph. That photo
 * is a copyrighted work owned by its photographer; "the meme is
 * everywhere" is a statement about enforcement, not about rights. A
 * generic shiba face is our own drawing and carries no such question.
 *
 * Two sizes: `big` when there is room, `small` when there is not.
 * ============================================================ */
'use strict';

var BIG = [
  '        ▄▄▄▄        ▄▄▄▄        ',
  '      ▄█▀  ▀█▄▄▄▄▄▄█▀  ▀█▄      ',
  '     █▀   ▄▄▄▄▄▄▄▄▄▄▄▄   ▀█     ',
  '    █▀  ▄█▀          ▀█▄  ▀█    ',
  '    █  █▀   ▄▄    ▄▄   ▀█  █    ',
  '   █▀  █   ▐██▌  ▐██▌   █  ▀█   ',
  '   █   █    ▀▀    ▀▀    █   █   ',
  '   █   █▄     ▄▄▄▄     ▄█   █   ',
  '   ▀█   ▀█▄  ▀▄▄▄▄▀  ▄█▀   █▀   ',
  '    ▀█▄   ▀▀▄▄▄▄▄▄▄▄▀▀   ▄█▀    ',
  '      ▀▀█▄▄▄        ▄▄▄█▀▀      ',
  '           ▀▀▀▀▀▀▀▀▀            '
];

var SMALL = [
  '   ▄▄      ▄▄   ',
  '  █▀▀█▄▄▄▄█▀▀█  ',
  ' █  ▄▄    ▄▄  █ ',
  ' █ ▐██▌  ▐██▌ █ ',
  ' █    ▄▄▄▄    █ ',
  '  █▄  ▀▄▄▀  ▄█  ',
  '   ▀▀█▄▄▄▄█▀▀   '
];

/**
 * Return the art sized to the terminal, or null when there is no room.
 * A picture is never worth pushing the QR off screen.
 */
function art(cols) {
  cols = cols || 80;
  if (cols >= 46) return BIG;
  if (cols >= 26) return SMALL;
  return null;
}

module.exports = { art: art, BIG: BIG, SMALL: SMALL };
