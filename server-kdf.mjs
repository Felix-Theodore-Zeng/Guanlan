import * as crypto from 'node:crypto';
import {credentialKey} from './prototype/account-crypto.js';

// A public compatibility fixture from the original web implementation.
// Select the implementation once, before listening, never retry a real password.
const expected = '98c8f325e2cded4b8cbfe94840dd15df494ccc84e1e67bda62568913a8c93940';

export async function selectServerKdf({
  enabled = !process.parentPort && process.env.GUANLAN_NATIVE_KDF !== '0',
  argon2 = crypto.argon2,
  warn = console.warn,
} = {}) {
  if (!enabled) return undefined;
  if (typeof argon2 !== 'function') {
    warn('Native Argon2 unavailable. Using the compatible WebAssembly implementation.');
    return undefined;
  }
  async function derive({password, salt, algorithm, memorySize, parallelism, iterations, hashLength}) {
    const message = Buffer.from(password, 'utf8');
    try {
      return await new Promise((resolve, reject) => {
        argon2(algorithm, {
          message, nonce: salt, memory: memorySize, parallelism,
          passes: iterations, tagLength: hashLength,
        }, (err, key) => {
          if (err || !Buffer.isBuffer(key) || key.length !== hashLength) {
            if (Buffer.isBuffer(key)) key.fill(0);
            reject(new Error('Credential derivation failed'));
          } else {
            resolve(key);
          }
        });
      });
    } finally {
      message.fill(0);
    }
  }

  let result;
  try {
    result = await credentialKey('guanlan-compat', 'synthetic-test-only-2027', derive);
    if (crypto.timingSafeEqual(result, Buffer.from(expected, 'hex'))) return derive;
  } catch {
    // Avoid logging platform error details or input data.
  } finally {
    result?.fill(0);
  }
  warn('Native Argon2 self-test failed. Using the compatible WebAssembly implementation.');
  return undefined;
}
