// crypto.randomUUID only exists in secure contexts (https, localhost).  A site
// that embeds the editor can be served over plain http -- a company test
// environment on an intranet hostname is -- and there the very first call,
// made while the editor starts, throws "crypto.randomUUID is not a function".
// The editor and the engine extensions call it in a couple of dozen places, so
// it is filled in once, before any of them runs.  getRandomValues is available
// everywhere.
type CryptoWithUUID = Crypto & {randomUUID?: () => string};

const cryptoObject = globalThis.crypto as CryptoWithUUID | undefined;
if (cryptoObject && typeof cryptoObject.randomUUID !== 'function') {
    cryptoObject.randomUUID = (): `${string}-${string}-${string}-${string}-${string}` => {
        const bytes = cryptoObject.getRandomValues(new Uint8Array(16));
        // RFC 4122 version 4, variant 10xx.
        bytes[6] = (bytes[6] & 0x0f) | 0x40;
        bytes[8] = (bytes[8] & 0x3f) | 0x80;
        const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
        return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    };
}
