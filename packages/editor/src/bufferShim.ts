// scratch-vm reads .sb3 archives with Node's Buffer, which a bundler is
// expected to provide.  webpack does it without being asked; Vite does not,
// and the failure is a bare "Buffer is not defined" from deep inside the
// deserializer.  A module of its own so that it can be imported first: an
// import is evaluated before the body of the module that imports it, so the
// statement sitting between imports in main.tsx ran after the engine had
// already been evaluated.
import {Buffer} from 'buffer';

(globalThis as unknown as {Buffer: typeof Buffer}).Buffer ??= Buffer;
