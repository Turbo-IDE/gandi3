/**
 * Minimal static server for the test pages.
 *
 *   node tests/serve.js
 *   -> http://localhost:8080/tests/perf_bench.html
 *
 * The uncompressed Blockly loader resolves Closure's dependency paths through
 * the server's host name, so requests arrive as /localhost:8080/core/foo.js;
 * that prefix is stripped below.  ../closure-library is served under
 * /closure-library.
 */
'use strict';

var http = require('http');
var fs = require('fs');
var path = require('path');

var ROOT = path.resolve(__dirname, '..');
var CLOSURE = path.resolve(ROOT, 'node_modules/google-closure-library');
var PORT = Number(process.env.PORT) || 8081;

var MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.cur': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf'
};

if (!fs.existsSync(path.join(CLOSURE, 'closure/goog/base.js'))) {
  console.error('Closure Library not found at ' + CLOSURE);
  console.error('Get it with:  npm install google-closure-library@20190301.0.0');
  process.exit(1);
}

http.createServer(function(req, res) {
  var url = decodeURIComponent(req.url.split('?')[0]);
  // Closure's dependency paths come through prefixed with the server's host
  // name, so requests arrive as /localhost:8081/core/foo.js.  Strip whatever
  // host this request actually used, not just localhost, so the page also
  // works when reached through a tunnel or from another machine.
  var host = String(req.headers.host || '').toLowerCase();
  if (host && url.toLowerCase().indexOf('/' + host + '/') === 0) {
    url = url.slice(host.length + 1);
  }
  url = url.replace(/^\/(?:localhost|127\.0\.0\.1)(?::\d+)?\//, '/');

  // Keep the served tree inside the repository.  Without this a request for
  // /../../<anything> walks straight out of it, which matters the moment this
  // is reachable from outside this machine.
  var file = path.resolve(ROOT, '.' + path.posix.normalize('/' + url));
  if (file !== ROOT && file.indexOf(ROOT + path.sep) !== 0) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  fs.readFile(file, function(err, data) {
    if (err) {
      res.writeHead(404);
      res.end('Not found: ' + url);
      return;
    }
    res.writeHead(200,
        {'Content-Type': MIME[path.extname(file)] || 'application/octet-stream'});
    res.end(data);
  });
}).listen(PORT, function() {
  console.log('scratch-blocks test server');
  console.log('  benchmark:  http://localhost:' + PORT + '/tests/perf_bench.html');
  console.log('  playground: http://localhost:' + PORT + '/tests/vertical_playground.html');
});
