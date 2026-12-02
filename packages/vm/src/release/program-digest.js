/**
 * @fileoverview A digest of a compiled program, for hosts that decide whom to trust by content.
 *
 * A compiled release carries JavaScript source. Whoever loads it is running that source, so the VM runs it only for a
 * host that said it trusts this very program (compiled-program.js, `runtime.trustCompiledPrograms`). The simplest
 * policy that needs no server is "this page was built around exactly this program": the exporter computes
 * `programDigest(program)` once, writes it into the page, and the page trusts only a program with that digest, even if
 * somebody drags another project file onto it. `trustDigest` builds that policy.
 *
 * SHA-256 is implemented here, synchronously, because the policy has to work wherever a player runs (file:// pages,
 * app web views, node) and `crypto.subtle` is not available in all of them.
 */

const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
]);

/**
 * @param {string} text Text to hash (as UTF-8).
 * @returns {string} 64 lowercase hex digits.
 */
const sha256Hex = text => {
    const encoded = new TextEncoder().encode(text);
    const bitLength = encoded.length * 8;
    const paddedLength = (((encoded.length + 9 + 63) >> 6) << 6);
    const data = new Uint8Array(paddedLength);
    data.set(encoded);
    data[encoded.length] = 0x80;
    const view = new DataView(data.buffer);
    view.setUint32(paddedLength - 8, Math.floor(bitLength / 4294967296), false);
    view.setUint32(paddedLength - 4, bitLength >>> 0, false);

    const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
    const w = new Uint32Array(64);
    const rotr = (x, n) => (x >>> n) | (x << (32 - n));
    for (let offset = 0; offset < paddedLength; offset += 64) {
        for (let i = 0; i < 16; i++) w[i] = view.getUint32(offset + (i * 4), false);
        for (let i = 16; i < 64; i++) {
            const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
            const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
            w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
        }
        let [a, b, c, d, e, f, g, hh] = h;
        for (let i = 0; i < 64; i++) {
            const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0;
            const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
            hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
    }
    return Array.from(h, x => x.toString(16).padStart(8, '0')).join('');
};

/**
 * JSON with object keys in sorted order, so that two programs with the same content have the same text however
 * their keys were ordered when they were written.
 * @param {*} value A JSON value.
 * @returns {string} Canonical JSON.
 */
const canonicalJSON = value => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return `[${value.map(canonicalJSON).join(',')}]`;
    return `{${Object.keys(value).sort()
        .filter(key => value[key] !== undefined)
        .map(key => `${JSON.stringify(key)}:${canonicalJSON(value[key])}`)
        .join(',')}}`;
};

/**
 * @param {object} program A compiled program.
 * @returns {string} SHA-256 (hex) of its canonical JSON. Any change to any script, field or name changes it.
 */
const programDigest = program => sha256Hex(canonicalJSON(program));

/**
 * A trust policy for `runtime.trustCompiledPrograms`: trust exactly the program whose digest is given.
 * @param {string} digest Hex digest from programDigest, written by whoever built the page.
 * @returns {function(object): boolean} The policy.
 */
const trustDigest = digest => {
    const wanted = String(digest || '').toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(wanted)) throw new Error('trustDigest needs a 64-digit SHA-256 hex digest');
    return program => {
        let actual;
        try {
            actual = programDigest(program);
        } catch (e) {
            return false;
        }
        // Equal-length hex strings; the comparison is not secret (the digest is public), so no timing concern.
        return actual === wanted;
    };
};

module.exports = {sha256Hex, canonicalJSON, programDigest, trustDigest};
