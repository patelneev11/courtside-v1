export class SpendOverflowError extends RangeError {
  constructor() {
    super('Ledger amount exceeds safe integer range');
  }
}

export function addLedgerAmounts(a: number, b: number): number {
  if (!Number.isSafeInteger(a) || a < 0 || !Number.isSafeInteger(b) || b < 0 || b > Number.MAX_SAFE_INTEGER - a) {
    throw new SpendOverflowError();
  }
  return a + b;
}
