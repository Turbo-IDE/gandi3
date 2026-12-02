/**
 * @fileoverview Load a .sb3 into the workspace so performance can be measured
 * against a real project rather than a synthetic one.
 *
 * An .sb3 is a ZIP whose project.json holds Scratch 3's block format.  Only
 * project.json is read; assets are skipped, since nothing here draws costumes.
 * The blocks are converted to Blockly XML, which is what the editor loads.
 *
 * Anything this cannot represent -- an opcode from an extension that is not
 * loaded, a malformed input -- is skipped and counted rather than throwing, so
 * a project that is 95% convertible still gives a useful measurement.
 */
'use strict';

var Sb3Import = (function() {

  // --- minimal ZIP reader -------------------------------------------------

  /**
   * Pull one file out of a ZIP.  Only the stored and deflate methods exist in
   * practice, and DecompressionStream handles the latter.
   * @param {!ArrayBuffer} buffer The ZIP.
   * @param {string} wanted Path inside the archive.
   * @return {!Promise<!Uint8Array>} The file's bytes.
   */
  function readZipEntry(buffer, wanted) {
    var bytes = new Uint8Array(buffer);
    var view = new DataView(buffer);

    // The end-of-central-directory record is at the tail, after an optional
    // comment, so scan backwards for its signature.
    var eocd = -1;
    for (var i = bytes.length - 22; i >= 0 && i > bytes.length - 65558; i--) {
      if (view.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) {
      return Promise.reject(new Error('不是有效的 zip（找不到中央目录）'));
    }
    var count = view.getUint16(eocd + 10, true);
    var dirOffset = view.getUint32(eocd + 16, true);

    var p = dirOffset;
    for (var n = 0; n < count; n++) {
      if (view.getUint32(p, true) !== 0x02014b50) {
        break;
      }
      var method = view.getUint16(p + 10, true);
      var compressedSize = view.getUint32(p + 20, true);
      var nameLen = view.getUint16(p + 28, true);
      var extraLen = view.getUint16(p + 30, true);
      var commentLen = view.getUint16(p + 32, true);
      var localOffset = view.getUint32(p + 42, true);
      var name = new TextDecoder().decode(
          bytes.subarray(p + 46, p + 46 + nameLen));
      if (name === wanted) {
        // Local header repeats the name and extra fields with its own lengths.
        var lNameLen = view.getUint16(localOffset + 26, true);
        var lExtraLen = view.getUint16(localOffset + 28, true);
        var start = localOffset + 30 + lNameLen + lExtraLen;
        var data = bytes.subarray(start, start + compressedSize);
        if (method === 0) {
          return Promise.resolve(data);
        }
        if (method !== 8) {
          return Promise.reject(new Error('不支持的压缩方式: ' + method));
        }
        if (typeof DecompressionStream === 'undefined') {
          return Promise.reject(
              new Error('这个浏览器没有 DecompressionStream，无法解压'));
        }
        var stream = new Blob([data]).stream()
            .pipeThrough(new DecompressionStream('deflate-raw'));
        return new Response(stream).arrayBuffer().then(function(out) {
          return new Uint8Array(out);
        });
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    return Promise.reject(new Error('压缩包里没有 ' + wanted));
  }

  // --- sb3 block format ---------------------------------------------------

  // Scratch's compressed input primitives.  The value is the block type they
  // stand for and the field that carries the value.
  var PRIMITIVES = {
    4: ['math_number', 'NUM'],
    5: ['math_positive_number', 'NUM'],
    6: ['math_whole_number', 'NUM'],
    7: ['math_integer', 'NUM'],
    8: ['math_angle', 'NUM'],
    9: ['colour_picker', 'COLOUR'],
    10: ['text', 'TEXT'],
    11: ['event_broadcast_menu', 'BROADCAST_OPTION'],
    12: ['data_variable', 'VARIABLE'],
    13: ['data_listcontents', 'LIST']
  };

  var VARIABLE_TYPE = {11: 'broadcast_msg', 12: '', 13: 'list'};

  function escapeXml(text) {
    return String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /**
   * Converter for one target's block soup.
   * @param {!Object} blocks The target's blocks, keyed by id.
   * @param {!Object} stats Counters to report back.
   * @constructor
   */
  function Converter(blocks, stats, offsetX) {
    this.blocks = blocks;
    this.stats = stats;
    this.offsetX = offsetX || 0;
  }

  /** @return {boolean} Whether this editor build knows the opcode. */
  Converter.prototype.known = function(opcode) {
    return !!(Blockly.Blocks && Blockly.Blocks[opcode]);
  };

  /**
   * Render a compressed primitive.
   * @param {!Array} prim The primitive array.
   * @param {boolean=} opt_asShadow Render as <shadow> rather than <block>.
   * @return {string} XML, or '' if it cannot be represented.
   */
  Converter.prototype.primitive = function(prim, opt_asShadow) {
    var spec = PRIMITIVES[prim[0]];
    if (!spec || !this.known(spec[0])) {
      this.stats.skippedInputs++;
      return '';
    }
    var type = spec[0];
    var fieldName = spec[1];
    var value = prim[1];
    var attrs = '';
    if (VARIABLE_TYPE[prim[0]] !== undefined) {
      // Variable-like primitives carry the id and type on the field.
      attrs = ' id="' + escapeXml(prim[2] || '') + '" variabletype="' +
          escapeXml(VARIABLE_TYPE[prim[0]]) + '"';
    }
    // A <value> holds at most one shadow, so emitting both the real value and
    // the shadow it obscures as <shadow> made the second overwrite the first.
    // Every variable reporter in an input disappeared that way, leaving the
    // empty oval of the literal underneath it.
    var tag = opt_asShadow ? 'shadow' : 'block';
    return '<' + tag + ' type="' + type + '"><field name="' + fieldName + '"' +
        attrs + '>' + escapeXml(value) + '</field></' + tag + '>';
  };

  /**
   * Render whatever an input slot points at: a block id or a primitive.
   * @param {*} item Second or third element of an input array.
   * @param {boolean} asShadow Render a block reference as a <shadow>.
   * @return {string} XML.
   */
  Converter.prototype.inputItem = function(item, asShadow) {
    if (item === null || item === undefined) {
      return '';
    }
    if (Array.isArray(item)) {
      return this.primitive(item, asShadow);
    }
    return this.block(item, asShadow);
  };

  /**
   * Render one block and everything under it.
   * @param {string} id Block id.
   * @param {boolean=} opt_forceShadow Render as <shadow>.
   * @return {string} XML, or '' if the block is unusable.
   */
  Converter.prototype.block = function(id, opt_forceShadow) {
    var b = this.blocks[id];
    if (!b) {
      return '';
    }
    if (Array.isArray(b)) {
      // A bare primitive sitting on the workspace.
      return this.primitive(b);
    }
    if (!this.known(b.opcode)) {
      this.stats.skippedByOpcode++;
      this.stats.unknownOpcodes[b.opcode] =
          (this.stats.unknownOpcodes[b.opcode] || 0) + 1;
      // Carry on down the next-chain so one unknown block does not drop the
      // rest of the script.
      return b.next ? this.block(b.next) : '';
    }

    var isShadow = opt_forceShadow || b.shadow;
    var tag = isShadow ? 'shadow' : 'block';
    var out = '<' + tag + ' type="' + escapeXml(b.opcode) + '"';
    if (b.topLevel && typeof b.x === 'number') {
      // Each target uses its own coordinate space, so shift them apart.
      out += ' x="' + Math.round(b.x + this.offsetX) + '" y="' +
          Math.round(b.y) + '"';
    }
    out += '>';

    if (b.mutation) {
      out += this.mutation(b.mutation);
    }

    for (var name in b.fields) {
      var field = b.fields[name];
      var attrs = '';
      if (field[1]) {
        attrs = ' id="' + escapeXml(field[1]) + '"';
        if (name === 'VARIABLE') attrs += ' variabletype=""';
        else if (name === 'LIST') attrs += ' variabletype="list"';
        else if (name === 'BROADCAST_OPTION') {
          attrs += ' variabletype="broadcast_msg"';
        }
      }
      out += '<field name="' + escapeXml(name) + '"' + attrs + '>' +
          escapeXml(field[0]) + '</field>';
    }

    for (var inputName in b.inputs) {
      var input = b.inputs[inputName];
      var body = '';
      // An input is [1, literal] for a plain editable slot, [2, blockId] for
      // one filled with a block, or [3, value, literal] for a block sitting on
      // top of the literal it obscures.  Only the literal is a shadow; the
      // value in slot 1 is a real block even when it arrives as a compressed
      // primitive, which is how variable reporters are encoded.
      var shadowOnly = input[0] === 1;
      var main = this.inputItem(input[1], shadowOnly);
      var shadow = input.length > 2 ? this.inputItem(input[2], true) : '';
      body = main + shadow;
      if (!body) {
        continue;
      }
      // A statement input holds a stack; a value input holds a reporter.  The
      // block definition knows which, so ask it.
      var tagName = this.isStatementInput(b.opcode, inputName) ?
          'statement' : 'value';
      out += '<' + tagName + ' name="' + escapeXml(inputName) + '">' + body +
          '</' + tagName + '>';
    }

    if (b.next) {
      var nextXml = this.block(b.next);
      if (nextXml) {
        out += '<next>' + nextXml + '</next>';
      }
    }
    out += '</' + tag + '>';
    this.stats.converted++;
    return out;
  };

  /**
   * Statement inputs are named SUBSTACK by convention in Scratch, and custom
   * blocks have none.  Checking the definition would mean instantiating it,
   * so go by the name.
   * @param {string} opcode Block opcode.
   * @param {string} inputName Input name.
   * @return {boolean} True if the input takes a stack.
   */
  Converter.prototype.isStatementInput = function(opcode, inputName) {
    return inputName.indexOf('SUBSTACK') === 0;
  };

  /** @return {string} Mutation XML for procedure blocks. */
  Converter.prototype.mutation = function(m) {
    var out = '<mutation';
    for (var key in m) {
      if (key === 'children' || key === 'tagName') {
        continue;
      }
      var v = m[key];
      out += ' ' + key + '="' + escapeXml(
          typeof v === 'string' ? v : JSON.stringify(v)) + '"';
    }
    return out + '></mutation>';
  };

  // --- entry point --------------------------------------------------------

  /**
   * Convert a parsed project.json into Blockly XML.
   * @param {!Object} project The project.
   * @param {number} targetIndex Which target to load, or -1 for all.
   * @return {!Object} {xml, stats}
   */
  function projectToXml(project, targetIndex) {
    var stats = {converted: 0, skippedByOpcode: 0, skippedInputs: 0,
                 unknownOpcodes: {}, targets: 0, topLevel: 0};
    var variables = [];
    var body = [];
    var targets = project.targets || [];
    var chosen = targetIndex >= 0 ? [targets[targetIndex]] : targets;

    // Lay targets out side by side.  A fixed gap is not enough: a real
    // project's scripts already span thousands of workspace units, so each
    // target is pushed past the actual extent of the one before it.
    var offsetX = 0;
    chosen.forEach(function(target) {
      if (!target) return;
      stats.targets++;
      var maxX = 0;
      for (var probeId in target.blocks) {
        var probe = target.blocks[probeId];
        if (probe && !Array.isArray(probe) && probe.topLevel &&
            typeof probe.x === 'number' && probe.x > maxX) {
          maxX = probe.x;
        }
      }

      function declare(map, type) {
        for (var id in map) {
          var entry = map[id];
          variables.push('<variable type="' + type + '" id="' + escapeXml(id) +
              '" islocal="' + (!target.isStage) + '" iscloud="false">' +
              escapeXml(entry[0]) + '</variable>');
        }
      }
      declare(target.variables || {}, '');
      declare(target.lists || {}, 'list');
      declare(target.broadcasts || {}, 'broadcast_msg');

      var conv = new Converter(target.blocks || {}, stats, offsetX);
      for (var id in target.blocks) {
        var b = target.blocks[id];
        if (!b || Array.isArray(b) || !b.topLevel || b.shadow) {
          continue;
        }
        var xml = conv.block(id);
        if (xml) {
          stats.topLevel++;
          body.push(xml);
        }
      }
      // Leave a gap past this target's rightmost script.
      offsetX += maxX + 1200;
    });

    var xml = '<xml xmlns="http://www.w3.org/1999/xhtml">' +
        (variables.length ? '<variables>' + variables.join('') + '</variables>' : '') +
        body.join('') + '</xml>';
    return {xml: xml, stats: stats};
  }

  /**
   * Read an .sb3 and return the project.json it contains.
   * @param {!ArrayBuffer} buffer File contents.
   * @return {!Promise<!Object>} The parsed project.
   */
  function readProject(buffer) {
    return readZipEntry(buffer, 'project.json').then(function(bytes) {
      return JSON.parse(new TextDecoder().decode(bytes));
    });
  }

  return {
    readProject: readProject,
    projectToXml: projectToXml
  };
})();
