/**
 * Exact decimals: how a `Decimal` of the server is read, compared and computed here.
 *
 * It travels as text so no digit is lost on the way (`"10.50"`), and a JavaScript number has no
 * exact form for most fractions: `0.1 + 0.2` is `0.30000000000000004`. So nothing here goes
 * through `Number`.
 */

/** An exact decimal: its digits, and how many of them are decimals — Python's `Decimal`. */
export interface Decimal {
  digits: bigint;
  scale: number;
}

/**
 * How a decimal is written: a sign, digits with a point, and the exponent Python writes a zero of
 * many places with (`"0E-8"`). Four digits of exponent hold any number a column can.
 */
const WRITTEN = /^\s*([+-]?)(\d*)\.?(\d*)(?:e([+-]?\d{1,4}))?\s*$/i;

/** How many places a division gives an answer that never ends: a third is 28 threes. */
const PLACES = 28;

/**
 * A value read as an exact decimal, or `undefined` when it is not one.
 *
 * @example
 * readDecimal("10.50"); // { digits: 1050n, scale: 2 }
 * readDecimal("0E-8"); // { digits: 0n, scale: 8 }
 * readDecimal("1.2.3"); // undefined — an account code, not a number
 */
export function readDecimal(value: unknown): Decimal | undefined {
  if (typeof value !== "number" && typeof value !== "string") return undefined;
  const parts = WRITTEN.exec(String(value));
  if (parts === null) return undefined;
  const [, sign, whole = "", fraction = "", exponent = "0"] = parts;
  if (whole === "" && fraction === "") return undefined;
  const magnitude = BigInt(`${whole}${fraction}`);
  const digits = sign === "-" ? -magnitude : magnitude;
  const scale = fraction.length - Number(exponent);
  return scale < 0 ? { digits: digits * 10n ** BigInt(-scale), scale: 0 } : { digits, scale };
}

/**
 * A decimal as its text, with the places it has: `{ digits: 1050n, scale: 2 }` is `"10.50"`.
 */
export function decimalText({ digits, scale }: Decimal): string {
  const negative = digits < 0n;
  const written = (negative ? -digits : digits).toString().padStart(scale + 1, "0");
  const whole = written.slice(0, written.length - scale);
  const fraction = written.slice(written.length - scale);
  return `${negative ? "-" : ""}${whole}${scale > 0 ? `.${fraction}` : ""}`;
}

/** The digits of a decimal written with `scale` places, which is no fewer than it has. */
function widened(one: Decimal, scale: number): bigint {
  return scale === one.scale ? one.digits : one.digits * 10n ** BigInt(scale - one.scale);
}

export function plus(left: Decimal, right: Decimal): Decimal {
  const scale = Math.max(left.scale, right.scale);
  return { digits: widened(left, scale) + widened(right, scale), scale };
}

export function minus(left: Decimal, right: Decimal): Decimal {
  return plus(left, { digits: -right.digits, scale: right.scale });
}

export function times(left: Decimal, right: Decimal): Decimal {
  return { digits: left.digits * right.digits, scale: left.scale + right.scale };
}

/**
 * A decimal without the zeros that change nothing: the one writing every equal decimal shares.
 *
 * @example
 * decimalText(shortest({ digits: 1050n, scale: 2 })); // "10.5"
 */
export function shortest({ digits, scale }: Decimal): Decimal {
  if (digits === 0n) return { digits, scale: 0 };
  while (scale > 0 && digits % 10n === 0n) {
    digits /= 10n;
    scale -= 1;
  }
  return { digits, scale };
}

/** A decimal shared among `count`: exact when it ends, and rounded at {@link PLACES} when not. */
export function shared(whole: Decimal, count: number): Decimal {
  const among = BigInt(count);
  if (whole.digits % among === 0n)
    return { digits: whole.digits / among, scale: whole.scale };
  const scale = Math.max(whole.scale, PLACES);
  const half = whole.digits < 0n ? -among / 2n : among / 2n;
  return shortest({ digits: (widened(whole, scale) + half) / among, scale });
}

/** Where one decimal falls against another: negative, zero or positive. */
export function sideOf(left: Decimal, right: Decimal): number {
  const scale = Math.max(left.scale, right.scale);
  const mine = widened(left, scale);
  const theirs = widened(right, scale);
  return mine < theirs ? -1 : Number(mine > theirs);
}

/**
 * Where one written decimal falls against another: negative, zero or positive — exactly, as a
 * `NUMERIC` column compares. `undefined` when either side is not a decimal.
 *
 * @example
 * compareDecimals("10.00", "9.5"); // 1 — as text, "10.00" sorts before "9.5"
 * compareDecimals("10.0", "10.00"); // 0
 */
export function compareDecimals(mine: unknown, theirs: unknown): number | undefined {
  const left = readDecimal(mine);
  const right = readDecimal(theirs);
  return left === undefined || right === undefined ? undefined : sideOf(left, right);
}
