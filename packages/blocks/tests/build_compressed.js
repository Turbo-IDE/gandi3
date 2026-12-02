/**
 * Build the compressed vertical bundles without build.py.
 *
 *   node tests/build_compressed.js
 *
 * build.py needs Python 2, which is not available everywhere, so the
 * optimisation work in PERFORMANCE.md could not be checked against the build
 * production actually ships.  This drives the same compiler jar that is already
 * in node_modules, with the settings build.py uses:
 *
 *   compilation_level SIMPLE, language_in ECMASCRIPT_2017,
 *   language_out ECMASCRIPT5, rewrite_polyfills false, goog.DEBUG=false
 *
 * SIMPLE does not rename properties, which is what makes the added state --
 * beingDragged_, cullWindowTop_, blankMark_, and the blockly* expandos on DOM
 * nodes -- safe under compilation.
 *
 * Outputs (all gitignored):
 *   blockly_compressed_vertical.js
 *   blocks_compressed_vertical.js
 *   blocks_compressed.js
 *   tests/perf_bench_compressed.html   the bench page, loading those bundles
 */
'use strict';

var fs = require('fs');
var path = require('path');
var execFileSync = require('child_process').execFileSync;

var ROOT = path.resolve(__dirname, '..');
var CLOSURE = path.join(ROOT, 'node_modules/google-closure-library');
var COMPILER = path.join(ROOT, 'node_modules/google-closure-compiler/compiler.jar');
var FLAGS = path.join(ROOT, 'build', 'closure.flags');

if (!fs.existsSync(COMPILER)) {
  console.error('Compiler not found at ' + COMPILER);
  console.error('  npm install --no-save google-closure-compiler@20180402.0.0');
  process.exit(1);
}

/** @return {string} A path the compiler's flagfile parser accepts. */
function quote(p) {
  return '"' + p.split(path.sep).join('/') + '"';
}

/**
 * Run the compiler.  Paths go through a flagfile: a thousand of them do not fit
 * on a command line.
 * @param {!Array.<string>} flags Compiler flags, already quoted where needed.
 * @param {string} what Name to report on failure.
 * @return {boolean} True on success.
 */
function compile(flags, what) {
  fs.mkdirSync(path.dirname(FLAGS), {recursive: true});
  fs.writeFileSync(FLAGS, flags.join('\n'));
  try {
    execFileSync('java', ['-jar', COMPILER, '--flagfile', FLAGS],
        {encoding: 'utf8', stdio: 'pipe', maxBuffer: 64 * 1024 * 1024});
    return true;
  } catch (e) {
    console.error(what + ' failed:');
    console.error(String(e.stderr || e.stdout || e.message)
        .split('\n').slice(0, 30).join('\n'));
    return false;
  }
}

/** @return {!Array.<string>} Every .js file below dir. */
function walk(dir, out) {
  fs.readdirSync(dir, {withFileTypes: true}).forEach(function(e) {
    var full = path.join(dir, e.name);
    if (e.isDirectory()) {
      walk(full, out);
    } else if (e.name.slice(-3) === '.js' && e.name.slice(-8) !== '_test.js' &&
               full.indexOf(path.sep + 'demos' + path.sep) === -1) {
      out.push(full);
    }
  });
  return out;
}

function buildCore() {
  var core = fs.readdirSync(path.join(ROOT, 'core'))
      .filter(function(f) {
        // The other orientation's renderer is excluded, as build.py does.
        return f.slice(-3) === '.js' && f !== 'block_render_svg_horizontal.js';
      })
      .sort()
      .map(function(f) { return path.join(ROOT, 'core', f); });
  var goog = walk(path.join(CLOSURE, 'closure/goog'), []);
  var out = path.join(ROOT, 'blockly_compressed_vertical.js');
  var flags = [
    '--compilation_level', 'SIMPLE',
    '--language_in', 'ECMASCRIPT_2017',
    '--language_out', 'ECMASCRIPT5',
    '--rewrite_polyfills', 'false',
    '--define', 'goog.DEBUG=false',
    '--warning_level', 'QUIET',
    // The closure library has to be on the path, pruned to what Blockly
    // reaches, or the whole of it lands in the output.
    '--dependency_mode', 'STRICT',
    '--entry_point', 'Blockly',
    '--js_output_file', quote(out)
  ];
  goog.concat(core).forEach(function(f) { flags.push('--js', quote(f)); });
  console.log('core: ' + core.length + ' files + ' + goog.length + ' closure files');
  if (!compile(flags, 'blockly_compressed_vertical.js')) return false;
  console.log('  -> blockly_compressed_vertical.js  ' +
      (fs.statSync(out).size / 1048576).toFixed(2) + ' MB');
  return true;
}

function buildBlocks(dir, target) {
  var files = fs.readdirSync(path.join(ROOT, dir))
      .filter(function(f) { return f.slice(-3) === '.js'; })
      .sort()
      .map(function(f) { return path.join(ROOT, dir, f); });
  // Colours and constants are pulled in the same way build.py pulls them.
  files.push(path.join(ROOT, 'core/colours.js'));
  files.push(path.join(ROOT, 'core/constants.js'));
  var out = path.join(ROOT, target);
  var flags = [
    '--compilation_level', 'SIMPLE',
    '--warning_level', 'QUIET',
    '--js_output_file', quote(out),
    // A stub Blockly.Blocks keeps the compiler happy; it is stripped below so
    // the bundle cannot clobber the real Blockly.
    '--js', quote(path.join(ROOT, 'build/gen_blocks.js'))
  ];
  files.forEach(function(f) { flags.push('--js', quote(f)); });
  if (!compile(flags, target)) return false;
  var js = fs.readFileSync(out, 'utf8');
  var stub = 'var Blockly={Blocks:{}};';
  if (js.lastIndexOf(stub, 0) === 0) {
    fs.writeFileSync(out, js.slice(stub.length));
  }
  console.log('  -> ' + target + '  ' +
      (fs.statSync(out).size / 1024).toFixed(0) + ' KB');
  return true;
}

/** Rewrite the bench page to load the bundles instead of every source file. */
function buildBenchPage() {
  var src = path.join(ROOT, 'tests/perf_bench.html');
  var html = fs.readFileSync(src, 'utf8');
  html = html.replace(
      /[ \t]*<script src="\.\.\/blockly_uncompressed_vertical\.js"><\/script>\r?\n/,
      '    <script src="../blockly_compressed_vertical.js"></script>\n');
  html = html.replace(
      /[ \t]*<script src="\.\.\/blocks_(vertical|common)\/[^"]+\.js"><\/script>\r?\n/g, '');
  html = html.replace(/(<script src="\.\.\/msg\/scratch_msgs\.js"><\/script>)/,
      '$1\n    <script src="../blocks_compressed.js"></script>' +
      '\n    <script src="../blocks_compressed_vertical.js"></script>');
  var out = path.join(ROOT, 'tests/perf_bench_compressed.html');
  fs.writeFileSync(out, html);
  console.log('  -> tests/perf_bench_compressed.html');
}

if (buildCore() &&
    buildBlocks('blocks_vertical', 'blocks_compressed_vertical.js') &&
    buildBlocks('blocks_common', 'blocks_compressed.js')) {
  buildBenchPage();
  console.log('done');
} else {
  process.exit(1);
}
