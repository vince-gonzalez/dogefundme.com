#!/usr/bin/env node
/* ============================================================
 * dogefundme — send, request and check Dogecoin from a terminal
 *
 * This tool never holds a key, a seed, or a session, and it never moves
 * money. It resolves a handle to an address, renders a payment QR, and
 * reads the public ledger. Your own wallet signs; this only composes.
 *
 * That is a deliberate ceiling, not an unfinished feature. `npx` runs
 * whatever version is current in the registry at the moment you invoke
 * it -- a key handed to `npx <anything>` is handed to every future
 * version of that package, including ones the author did not write.
 * So there is nothing here to hand over.
 *
 * Author: Vince Gonzalez (F-Keys) · https://f-keys.com
 * ============================================================ */
'use strict';

var qr = require('../lib/qr.js');
var doge = require('../lib/doge.js');
var resolver = require('../lib/resolve.js');
var chain = require('../lib/chain.js');
var mark = require('../lib/mark.js');

var ESC = String.fromCharCode(27);
var C = {
  dim: ESC + '[2m', bold: ESC + '[1m', reset: ESC + '[0m',
  gold: ESC + '[38;5;178m', green: ESC + '[38;5;42m', red: ESC + '[38;5;203m'
};

/**
 * Does this terminal actually render ANSI?
 *
 * isTTY is not enough on Windows. Classic cmd.exe is a TTY but does not
 * enable virtual-terminal processing, so escape codes print as literal
 * text -- which is worse than no colour, because it is unreadable
 * exactly when something has gone wrong and you need to read it.
 */
function supportsColor() {
  if (process.env.NO_COLOR || process.env.NODE_DISABLE_COLORS) return false;
  if (process.env.FORCE_COLOR) return true;
  if (!process.stdout.isTTY) return false;
  if (process.platform !== 'win32') return true;
  // Windows: only trust terminals known to handle VT sequences.
  return !!(process.env.WT_SESSION ||        // Windows Terminal
            process.env.TERM_PROGRAM ||      // VS Code, Hyper, others
            process.env.ConEmuANSI === 'ON' ||
            process.env.ANSICON ||
            process.env.TERM);               // Git Bash, MSYS, Cygwin
}

var COLOR = supportsColor();
if (!COLOR) Object.keys(C).forEach(function (k) { C[k] = ''; });

function out(s) { process.stdout.write((s === undefined ? '' : s) + '\n'); }

/**
 * The mark, but never at the QR's expense. `reserve` is how many rows the
 * rest of the command still needs; if the art will not fit above that,
 * it is silently dropped. A picture that pushes a payment code off the
 * screen has made the tool worse.
 */
function banner(reserve) {
  out('');
  if (!process.stdout.isTTY) return;
  var have = (process.stdout.rows || 24) - (reserve || 0) - 2;
  var art = mark.art(process.stdout.columns || 80, have);
  if (!art) return;
  art.forEach(function (line) { out('  ' + C.gold + line + C.reset); });
  out('');
}
function die(msg) { out(''); out('  ' + C.red + '✕ ' + msg + C.reset); out(''); process.exit(1); }

function usage() {
  banner();
  out('  ' + C.bold + 'send' + C.reset + '     npx dogefundme @vince 4.2');
  out('  ' + C.bold + 'request' + C.reset + '  npx dogefundme ask 4.2 --to @vince');
  out('  ' + C.bold + 'check' + C.reset + '    npx dogefundme @vince inbox');
  out('  ' + C.bold + 'publish' + C.reset + '  npx dogefundme setup @vince D8x…');
  out('');
  out('  ' + C.dim + 'A handle resolves through public DNS. A raw D… address works too.' + C.reset);
  out('  ' + C.dim + 'No keys, no seed, no login. Your wallet signs; this only draws the QR.' + C.reset);
  out('');
  out('  ' + C.dim + 'flags   --for "note"   --domain example.com   --dns cloudflare   --no-watch   --json' + C.reset);
  out('');
}

function ecc0(uri) { return qr.chooseEcc(uri) || 'L'; }

/**
 * Set the mark to the RIGHT of the QR rather than above it.
 *
 * Vertical rows are the scarce resource -- the code needs almost all of
 * a 24-row terminal -- while the columns beside a ~41-wide QR are free.
 * Putting the mark there costs the payment code nothing, which is why
 * it can be shown at all on a normal-sized window.
 *
 * Returns the QR unchanged when the columns are not there.
 */
function besideQR(rendered, qrCols) {
  var lines = rendered.split('\n');
  var GAP = 4;
  var free = (process.stdout.columns || 80) - qrCols - GAP;
  var art = mark.BLOCK;
  var wordmark = 'dogefundme';
  var artWidth = Math.max(art[0].length, wordmark.length);
  if (free < artWidth + 1) return rendered;

  // vertically centre the mark against the code
  var top = Math.max(0, Math.floor((lines.length - (art.length + 2)) / 2));
  var pad = ' '.repeat(GAP);

  return lines.map(function (line, i) {
    var row = i - top;
    var piece = null;
    if (row >= 0 && row < art.length) piece = art[row];
    else if (row === art.length + 1) piece = wordmark;
    if (piece === null) return line;
    return line + pad + C.gold + piece + C.reset;
  }).join('\n');
}

function showQR(uri, label) {
  var ecc = qr.chooseEcc(uri);
  if (!ecc) {
    var d = qr.dimensions(uri, 'L');
    out('  ' + C.red + 'Terminal too small for a scannable code' + C.reset);
    out('  ' + C.dim + 'needs ' + d.cols + '×' + d.rows + ', this window is ' +
        qr.termCols() + '×' + (qr.termRows() + 2) +
        (uri.length > 70 ? ' — a shorter --for note would help' : '') + C.reset);
    out('');
  } else {
    out(besideQR(qr.render(uri, { ecc: ecc, color: COLOR }), qr.dimensions(uri, ecc).cols));
    out('');
    if (!COLOR) {
      out('  ' + C.dim + 'no colour support detected — drawn for a dark terminal.' + C.reset);
      out('  ' + C.dim + 'if it will not scan, try FORCE_COLOR=1' + C.reset);
    }
  }
  if (label) { out('  ' + C.dim + label + C.reset); }
  out('  ' + uri);
  out('');
}

async function resolveOrDie(target, opts) {
  var r = await resolver.resolve(target, { domain: opts.domain, dns: opts.dns });
  if (!r.ok) die(r.error);
  return r;
}

function printResolved(r) {
  if (r.via === 'dns') {
    out('  ' + C.dim + '@' + r.handle + C.reset + '  ' + C.bold + r.address + C.reset);
  } else {
    out('  ' + C.bold + r.address + C.reset);
  }
  if (r.via === 'dns' && r.ttl !== null && r.ttl !== undefined) {
    out('  ' + C.dim + 'ttl ' + r.ttl + 's via ' + r.source +
        (r.longTtl ? '  — long: a stale copy could outlive a correction' : '') + C.reset);
  }
  out('  ' + C.dim + 'check this address — dogecoin is irreversible' + C.reset);
  out('');
}

/**
 * Print the right DNS lookup command for the platform.
 * `dig` does not ship with Windows, so telling every user to run it is
 * telling most of them to run a command they do not have.
 */
function digHint(name) {
  if (process.platform === 'win32') {
    out('  ' + C.dim + 'PowerShell ' + C.reset + 'Resolve-DnsName -Type TXT ' + name);
    out('  ' + C.dim + 'cmd        ' + C.reset + 'nslookup -type=TXT ' + name);
  } else {
    out('  ' + C.dim + '           ' + C.reset + 'dig +short TXT ' + name);
  }
}

var SPIN = ['⠋','⠙','⠹','⠸','⠼','⠴','⠦','⠧','⠇','⠏'];

async function watch(address, expect) {
  var i = 0, t = null;
  if (process.stdout.isTTY) {
    t = setInterval(function () {
      process.stdout.write('\r  ' + C.gold + SPIN[i++ % SPIN.length] + C.reset +
                           ' ' + C.dim + 'watching the chain… ctrl-c to stop' + C.reset + '   ');
    }, 120);
  } else {
    out('  watching the chain…');
  }
  var res = await chain.watchForPayment(address, { expect: expect });
  if (t) { clearInterval(t); process.stdout.write('\r' + ' '.repeat(60) + '\r'); }

  if (!res.ok) {
    if (res.timedOut) { out('  ' + C.dim + '· stopped watching (nothing arrived yet — it may still land)' + C.reset); out(''); return; }
    out('  ' + C.dim + '· ' + res.error + C.reset); out(''); return;
  }
  var p = res.payment;
  out('  ' + C.green + '✓ received ' + chain.fmt(p.doge) + ' DOGE' + C.reset +
      C.dim + (p.block ? '  block ' + p.block : '  unconfirmed') +
      '  ' + p.confirmations + ' conf' + C.reset);
  if (res.mismatch) out('  ' + C.red + '! that is not the amount requested' + C.reset);
  out('  ' + C.dim + p.txid + C.reset);
  out('');
}

/* ---------------------------------------------------------------- send */
async function cmdSend(target, amountArg, opts) {
  var r = await resolveOrDie(target, opts);
  var amt = doge.parseAmount(amountArg);
  if (!amt.ok) die(amt.error);

  var uri = doge.buildURI(r.address, amt.text, opts.for);
  if (opts.json) { out(JSON.stringify({ address: r.address, amount: amt.amount, uri: uri, via: r.via }, null, 2)); return; }

  banner(999);
  printResolved(r);
  if (amt.amount) out('  ' + C.bold + chain.fmt(amt.amount) + ' DOGE' + C.reset + (opts.for ? C.dim + '  · ' + opts.for + C.reset : ''));
  else out('  ' + C.dim + 'no amount set — the sender chooses' + C.reset);
  out('');
  showQR(uri, 'scan with your wallet');

  if (opts.watch !== false) await watch(r.address, amt.amount);
}

/* ----------------------------------------------------------------- ask */
async function cmdAsk(amountArg, opts) {
  if (!opts.to) die('who is being paid? add --to @yourhandle or --to D8x…');
  var r = await resolveOrDie(opts.to, opts);
  var amt = doge.parseAmount(amountArg);
  if (!amt.ok) die(amt.error);

  var uri = doge.buildURI(r.address, amt.text, opts.for);
  if (opts.json) { out(JSON.stringify({ address: r.address, amount: amt.amount, uri: uri }, null, 2)); return; }

  banner(999);
  out('  ' + C.bold + 'requesting ' + (amt.amount ? chain.fmt(amt.amount) + ' DOGE' : 'any amount') + C.reset +
      (opts.for ? C.dim + '  · ' + opts.for + C.reset : ''));
  out('  ' + C.dim + 'to ' + doge.shorten(r.address) + C.reset);
  out('');
  showQR(uri, 'share this — anyone who scans it pays you');

  if (opts.watch !== false) await watch(r.address, amt.amount);
}

/* --------------------------------------------------------------- inbox */
async function cmdInbox(target, opts) {
  var r = await resolveOrDie(target, opts);
  var res = await chain.fetchAddress(r.address, { limit: opts.limit || 10 });
  if (!res.ok) die(res.error);

  if (opts.json) { out(JSON.stringify(res, null, 2)); return; }

  banner();
  printResolved(r);
  out('  ' + C.bold + chain.fmt(res.balance) + ' DOGE' + C.reset + C.dim + '  balance' + C.reset);
  out('  ' + C.dim + chain.fmt(res.received) + ' DOGE received over ' + res.txCount + ' transactions' + C.reset);
  out('');
  if (!res.incoming.length) {
    out('  ' + C.dim + 'nothing has arrived yet' + C.reset);
  } else {
    res.incoming.slice(0, opts.limit || 10).forEach(function (t) {
      var when = t.at ? String(t.at).slice(0, 16).replace('T', ' ') : 'pending';
      out('  ' + C.green + '↓ ' + C.reset + C.bold + chain.fmt(t.doge).padStart(14) + ' DOGE' + C.reset +
          C.dim + '   ' + when + '   ' + (t.confirmations ? t.confirmations + ' conf' : 'unconfirmed') + C.reset);
    });
  }
  out('');
  out('  ' + C.dim + 'This reads the public ledger. Anyone can run it for any address.' + C.reset);
  out('');
}

/* --------------------------------------------------------------- setup */
function cmdSetup(handle, address, opts) {
  if (!handle || !address) die('usage: npx dogefundme setup @vince D8x…');
  var h = String(handle).replace(/^@/, '').toLowerCase();
  var v = doge.validateAddress(address);
  if (!v.ok) die('that address is not valid: ' + v.error);

  var domain = opts.domain || resolver.DEFAULT_DOMAIN;
  banner();
  out('  Publish this TXT record and @' + h + ' resolves for everyone:');
  out('');
  out('  ' + C.dim + 'name ' + C.reset + C.bold + resolver.recordName(h, domain) + C.reset);
  out('  ' + C.dim + 'type ' + C.reset + 'TXT');
  out('  ' + C.dim + 'data ' + C.reset + C.bold + 'dogecoin:' + address + C.reset);
  out('');
  out('  ' + C.dim + 'Public on purpose. Anyone can dig it, so the mapping cannot be' + C.reset);
  out('  ' + C.dim + 'changed quietly — including by whoever runs the domain.' + C.reset);
  out('');
  out('  ' + C.dim + 'verify it from anywhere:' + C.reset);
  digHint(resolver.recordName(h, domain));
  out('');
}

/* ----------------------------------------------------------------- cli */
function parse(argv) {
  var opts = { watch: true }, rest = [];
  for (var i = 0; i < argv.length; i++) {
    var a = argv[i];
    if (a === '--for') opts.for = argv[++i];
    else if (a === '--to') opts.to = argv[++i];
    else if (a === '--domain') opts.domain = argv[++i];
    else if (a === '--dns') opts.dns = argv[++i];
    else if (a === '--limit') opts.limit = parseInt(argv[++i], 10);
    else if (a === '--no-watch') opts.watch = false;
    else if (a === '--json') { opts.json = true; opts.watch = false; }
    else if (a === '-h' || a === '--help') opts.help = true;
    else if (a === '-v' || a === '--version') opts.version = true;
    else rest.push(a);
  }
  return { opts: opts, args: rest };
}

async function main() {
  var p = parse(process.argv.slice(2));
  var a = p.args, o = p.opts;

  if (o.version) { out(require('../package.json').version); return; }
  if (o.help || !a.length) { usage(); return; }

  var cmd = a[0];
  if (cmd === 'setup') return cmdSetup(a[1], a[2], o);
  if (cmd === 'ask') return await cmdAsk(a[1], o);
  if (a[1] === 'inbox' || cmd === 'inbox') return await cmdInbox(cmd === 'inbox' ? a[1] : a[0], o);
  return await cmdSend(a[0], a[1], o);
}

main().catch(function (e) { die(e && e.message ? e.message : String(e)); });
