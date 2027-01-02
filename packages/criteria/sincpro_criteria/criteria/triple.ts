import type {
  AnyRecord,
  Dynamic,
  Fields,
  Operator,
  Value,
} from "@sincpro/criteria/criteria/grammar";

/** What a field holds that is compared as it is: not a record, nor a list of records. */
type Scalar = string | number | boolean | Date;

/**
 * What a field that holds `Held` is compared with: a value of its own, or one read when the filter
 * runs. A date is also its text, a text may be a number — a decimal travels as text —, and a closed
 * set of texts is only the ones it has.
 */
type Comparable<Held> =
  | Dynamic
  | (Held extends Date
      ? Date | string
      : Held extends string
        ? string extends Held
          ? string | number
          : Held | `${Held}`
        : Held);

/**
 * What may be asked of the field `Name`, by what it holds: a field nobody typed, and a relation,
 * take anything here, because only the model that publishes them says what they take.
 */
type Asked<Name, Held> = unknown extends Held
  ? readonly [Name, Operator, Value]
  : [Held] extends [Scalar]
    ? | readonly [Name, "=" | "!=", Comparable<Held> | null]
      | readonly [Name, "in" | "not in", (Comparable<Held> | null)[] | Dynamic]
      | readonly [Name, "is null", boolean]
      | ([Held] extends [boolean]
          ? never
          : | readonly [Name, ">" | ">=" | "<" | "<=", Comparable<Held>]
            | readonly [Name, "between", [Comparable<Held>, Comparable<Held>] | Dynamic])
      | ([Held] extends [string]
          ? readonly [Name, "like" | "starts with", string | number | Dynamic]
          : never)
    : [Held] extends [readonly (Scalar | null)[]]
      ? | readonly [Name, "contains" | "not contains", Comparable<NonNullable<Held[number]>>]
        | readonly [Name, "=" | "!=", Comparable<Held[number]>[] | Dynamic | null]
        | readonly [Name, "is null", boolean]
      : readonly [Name, Operator, Value];

/** One condition over a `T`, its three parts checked; over a record nobody typed, any. */
type Checked<T> = string extends keyof T
  ? readonly [string, Operator, Value]
  : { [Name in Fields<T>]-?: Asked<Name, NonNullable<T[Name]>> }[Fields<T>];

declare const undecided: unique symbol;
/** `true` of every record there is. Of a type parameter the compiler cannot tell. */
type IsKnown<T> = [T] extends [{ readonly [undecided]: true }] ? false : true;

/**
 * One condition, written the short way: field, operator, value.
 *
 * **Of a record that is known the three are checked**: the field is one it has, and the operator and
 * the value are ones that field takes. `["state", "=", "opne"]` does not compile when a state is
 * `"open" | "paid"`, and the editor offers the two.
 *
 * A template over any record (`<T extends { state: string }>`) names the fields every one of them
 * has, and its values are not checked: nobody knows yet whether that state is any text or one of
 * two. The object a widget or a server writes, `{ field, operator, value }`, is not checked either:
 * it is data, and `validate` reads it against the model.
 *
 * @example
 * ["row_count", ">", 1000]
 * ["producer_id", "is null", true]
 * ["row_count", "between", [10, 20]]
 */
export type Triple<T = AnyRecord> =
  | Checked<NoInfer<T>>
  | ([IsKnown<T>] extends [true] ? never : readonly [Fields<T>, Operator, Value]);
