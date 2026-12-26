import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

const params = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const keyLength = 64;

function key(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, keyLength, params, (error, result) => error ? reject(error) : resolve(result));
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  return `scrypt:${salt.toString("hex")}:${(await key(password, salt)).toString("hex")}`;
}

export async function verifyPassword(password: string, hash: string) {
  const match = /^scrypt:([0-9a-f]{32}):([0-9a-f]{128})$/.exec(hash);
  if (!match || match[0] !== hash) return false;
  const actual = await key(password, Buffer.from(match[1], "hex"));
  return timingSafeEqual(actual, Buffer.from(match[2], "hex"));
}

export const dummyPasswordHash = `scrypt:${"0".repeat(32)}:${"0".repeat(128)}`;
