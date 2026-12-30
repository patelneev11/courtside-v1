const primes = (count: number) => {
  const found: number[] = [];
  for (let n = 2; found.length < count; n++) if (found.every((p) => n % p)) found.push(n);
  return found;
};
const fraction = (value: number) => ((value % 1) * 2 ** 32) >>> 0;
const k = primes(64).map((p) => fraction(Math.cbrt(p)));
const rotate = (x: number, n: number) => (x >>> n) | (x << (32 - n));

/** SHA-256 of an ASCII string as unpadded base64url, for the PKCE S256 challenge. Hermes has no WebCrypto digest. */
export function sha256Base64Url(text: string) {
  const bytes = [...text].map((c) => c.charCodeAt(0));
  const bits = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(Math.floor(bits / 2 ** (8 * i)) & 0xff);
  const hash = primes(8).map((p) => fraction(Math.sqrt(p)));
  for (let block = 0; block < bytes.length; block += 64) {
    const w: number[] = [];
    for (let t = 0; t < 64; t++) {
      const i = block + t * 4;
      if (t < 16) w[t] = ((bytes[i]! << 24) | (bytes[i + 1]! << 16) | (bytes[i + 2]! << 8) | bytes[i + 3]!) >>> 0;
      else {
        const a = w[t - 15]!, b = w[t - 2]!;
        w[t] = (w[t - 16]! + (rotate(a, 7) ^ rotate(a, 18) ^ (a >>> 3)) + w[t - 7]! + (rotate(b, 17) ^ rotate(b, 19) ^ (b >>> 10))) >>> 0;
      }
    }
    let [a, b, c, d, e, f, g, h] = hash as [number, number, number, number, number, number, number, number];
    for (let t = 0; t < 64; t++) {
      const t1 = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + k[t]! + w[t]!) >>> 0;
      const t2 = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    [a, b, c, d, e, f, g, h].forEach((value, i) => { hash[i] = (hash[i]! + value) >>> 0; });
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const digest = hash.flatMap((v) => [v >>> 24, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff]);
  let out = "";
  for (let i = 0; i < digest.length; i += 3) {
    const chunk = (digest[i]! << 16) | ((digest[i + 1] ?? 0) << 8) | (digest[i + 2] ?? 0);
    const chars = Math.min(4, Math.ceil(((digest.length - i) * 8) / 6));
    for (let j = 0; j < chars; j++) out += alphabet[(chunk >>> (18 - 6 * j)) & 63];
  }
  return out;
}
