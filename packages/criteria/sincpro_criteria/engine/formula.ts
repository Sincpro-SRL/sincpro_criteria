import type { AnyRecord } from "@sincpro/criteria/criteria/grammar";
import type { Decimal } from "@sincpro/criteria/engine/decimal";
import {
  decimalText,
  minus,
  plus,
  readDecimal,
  times,
} from "@sincpro/criteria/engine/decimal";
import { isWhole, recordsIn } from "@sincpro/criteria/engine/related";

/**
 * What a computed field returns, written down by the server when its computation is simple
 * enough (`x-sincpro.computes`): `+`, `-`, `*` over the record's own fields and literal numbers,
 * and a sum over the records a field holds.
 *
 *     {"$": "field", "name": "qty"}                    a field of the record
 *     12, "12.50"                                      a literal; a text is an exact decimal
 *     {"op": "+" | "-" | "*", "args": [a, b, …]}       left to right; "-" with one negates
 *     {"op": "sum", "of": "lines", "each": formula, "from": 0 | "0"}
 */
export type Formula =
  | { $: "field"; name: string }
  | number
  | string
  | { op: "+" | "-" | "*"; args: Formula[] }
  | { op: "sum"; of: string; each: Formula; from: number | string };

/** What a part of a formula reads to: `undefined` is what the record in hand does not say. */
type Value = number | Decimal | null | undefined;

function read(value: unknown): Value {
  return value === null || typeof value === "number" ? value : readDecimal(value);
}

/**
 * `left operator right`: whole numbers stay whole; a decimal makes it exact, its places as Python's.
 * Nothing on either side answers nothing, and what is not in hand leaves the rest unknown.
 */
function applied(operator: "+" | "-" | "*", left: Value, right: Value): Value {
  if (left === null || right === null) return null;
  if (typeof left === "number" && typeof right === "number") {
    if (operator === "+") return left + right;
    return operator === "-" ? left - right : left * right;
  }
  const mine = typeof left === "number" ? readDecimal(left) : left;
  const theirs = typeof right === "number" ? readDecimal(right) : right;
  if (mine === undefined || theirs === undefined) return undefined;
  if (operator === "+") return plus(mine, theirs);
  return operator === "-" ? minus(mine, theirs) : times(mine, theirs);
}

function evaluated(formula: Formula, record: AnyRecord): Value {
  if (typeof formula === "number" || typeof formula === "string") return read(formula);
  if ("$" in formula) return read(record[formula.name]);
  if (formula.op === "sum") {
    const held = record[formula.of];
    if (held === undefined || !isWhole(held)) return undefined;
    return recordsIn(held).reduce<Value>(
      (total, one) => applied("+", total, evaluated(formula.each, one as AnyRecord)),
      read(formula.from),
    );
  }
  const [first, ...rest] = formula.args.map((part) => evaluated(part, record));
  if (formula.op === "-" && rest.length === 0) return applied("-", 0, first);
  return rest.reduce<Value>((answered, one) => applied(formula.op, answered, one), first);
}

/**
 * What `formula` answers over `record` — what the server's computation returns, exactly: a
 * decimal as its text with the places Python's `Decimal` gives it (`2 * "12.50"` is `"25.00"`),
 * whole numbers as numbers.
 *
 * `null` when a field it reads is empty. `undefined` when the record in hand does not say: a field
 * or a relation it did not bring, or the first page of many lines. A sum over the lines at hand
 * would be a wrong total, so whoever asked knows to ask the server.
 *
 * @example
 * const { computes } = meta.fields.amount;
 * valueOf(computes, { qty: 2, price: "12.50" }); // "25.00"
 * valueOf(computes, { qty: null, price: "12.50" }); // null
 * valueOf(computes, { price: "12.50" }); // undefined — nobody brought the quantity
 */
export function valueOf(
  formula: Formula,
  record: AnyRecord,
): number | string | null | undefined {
  const answered = evaluated(formula, record);
  return typeof answered === "object" && answered !== null ? decimalText(answered) : answered;
}
