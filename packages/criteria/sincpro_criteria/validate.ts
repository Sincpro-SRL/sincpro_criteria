import type { CriteriaLike } from "@sincpro/criteria/criteria/builder";
import { plain } from "@sincpro/criteria/criteria/builder";
import { isDynamic } from "@sincpro/criteria/criteria/dynamic";
import {
  conditionsOf,
  isAll,
  isAny,
  isCondition,
} from "@sincpro/criteria/criteria/expression";
import type {
  AnyRecord,
  Condition,
  Criteria,
  Expression,
  Grouping,
  Level,
  Operator,
  Value,
} from "@sincpro/criteria/criteria/grammar";
import { GROUP_COUNT, readFieldPath } from "@sincpro/criteria/criteria/grammar";
import { emptyList, missing } from "@sincpro/criteria/engine/compare";
import { readDecimal } from "@sincpro/criteria/engine/decimal";
import { describeMeasures } from "@sincpro/criteria/engine/measure";
import { isInstant } from "@sincpro/criteria/engine/temporal";
import type { FieldMeta, FieldType, Meta } from "@sincpro/criteria/meta/meta";
import type { Dropped } from "@sincpro/criteria/page/page";

/** Something the server will reject outright, with the reason it will give. */
export interface Refusal {
  field: string;
  reason:
    | "no_such_field"
    | "not_sortable"
    | "not_groupable"
    | "unknown_total"
    | "reserved_total"
    | "bad_total"
    | "bad_dynamic_value";
  message: string;
}

/** What a model can answer of a criteria, and what it cannot. */
export interface Validation<T = AnyRecord> {
  /** The criteria as the engine will actually answer it, with values read into their types. */
  criteria: Criteria<T>;

  /**
   * Conditions and specification nodes that were removed, with the engine's own reasons.
   *
   * What falls inside an expanded relation is reported by its path — `runs.gone_field` —
   * because the same field name lives at several depths and "unknown_field: name" would not
   * say which one.
   */
  dropped: Dropped[];

  /** What would make the whole request fail. Empty means it is safe to send. */
  refused: Refusal[];
}

/** The words that say yes to a boolean, in any case. Any other word says no. */
const TRUTHY: readonly unknown[] = ["1", "true", "yes", "on", "t"];

/** The operators that compare a column with another column of the same row. */
const SAME_ROW: readonly Operator[] = ["=", "!=", "<", "<=", ">", ">="];

/** The operators that read a value as text, or as a list of texts. */
const OF_TEXT: readonly Operator[] = ["like", "starts with", "contains", "not contains"];

/** The types a grouping can cut to a month or to an hour: a text may write a date, and of a type
 *  nobody mapped nothing is known. */
const MAY_HOLD_A_DATE: readonly FieldType[] = ["date", "datetime", "text", "unknown"];

/** The types whose value is made of others: a grouping has no one value to split by. */
const HOLDS_SEVERAL: readonly FieldType[] = ["text[]", "translated", "embedded"];

/** A number as its field holds it: a text read, a boolean as 1 or 0. */
function readNumber(value: Value, field: FieldMeta): Value | undefined {
  if (typeof value === "boolean") return Number(value);
  if (typeof value === "number") return Number.isNaN(value) ? undefined : value;
  if (typeof value !== "string" || readDecimal(value) === undefined) return undefined;
  // A decimal keeps the text it travels as: through a number it could lose its last digits.
  if (field.exact === true) return value.trim();
  return field.type === "number" || /^\s*[+-]?\d+\s*$/.test(value)
    ? Number(value)
    : undefined;
}

/**
 * One value read as its field holds it, or `undefined` when no field of that type could — by the
 * rules a server reads it by, whoever wrote it: a person in a box, a URL, a JSON.
 *
 *     integer    "1000"          ->  1000
 *     integer    "", "10.0"      ->  undefined   neither is a whole number
 *     boolean    "yes"           ->  true
 *     text       7               ->  "7"
 *     datetime   "tomorrow"      ->  undefined
 *
 * A dynamic value is read when the filter runs, so there is no type to read it into yet.
 */
function readScalar(value: Value, field: FieldMeta): Value | undefined {
  if (missing(value)) return undefined;
  if (isDynamic(value)) return value;
  switch (field.type) {
    case "integer":
    case "number":
      return readNumber(value, field);
    case "boolean":
      if (typeof value === "string") return TRUTHY.includes(value.toLowerCase());
      if (value === 0 || value === 1) return value === 1;
      return typeof value === "boolean" ? value : undefined;
    case "date":
    case "datetime":
      // Not `Date.parse`: it answers "utf-8" with a day in 2001. See `engine/temporal.ts`.
      return isInstant(value) ? value : undefined;
    case "uuid":
      return readUuid(value);
    case "text":
    case "translated":
      if (value instanceof Date) return value.toISOString();
      if (typeof value === "number") return String(value);
      return typeof value === "string" && !value.includes("\0") ? value : undefined;
    default:
      return value;
  }
}

/** An identifier as it is stored, however it was copied: in capitals, in braces or with no dashes. */
function readUuid(value: Value): Value | undefined {
  if (typeof value !== "string") return undefined;
  const digits = value.toLowerCase().replace(/urn:|uuid:|[{}-]/g, "");
  if (!/^[0-9a-f]{32}$/.test(digits)) return undefined;
  return digits.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-");
}

/** Every member of a list read, or `undefined` when one of them is not a value of the field. */
function readEach(members: readonly Value[], field: FieldMeta): Value[] | undefined {
  const read = members.map((one) => readScalar(one, field));
  return read.every((one) => one !== undefined) ? read : undefined;
}

/**
 * The condition's value in the type its column compares against, or `undefined` when it will
 * not read. A dynamic one goes as it is: what it holds is read when the filter runs.
 *
 * 1. `is null` is the exception: its value is the question asked, not the field's type.
 * 2. Compared with nothing, `=` asks for the records without a value and `!=` for the ones with
 *    one: the question is kept as it is.
 * 3. `between` reads both of its two bounds.
 * 4. `in` and `not in` read every member; one value alone is a list of one, and nothing is no
 *    member — a list of only nothing keeps it, because `not in [null]` asks who has a value.
 * 5. A list of texts: `=` and `!=` ask about the whole list, `contains` about one member.
 * Final: any other value is read as the field's type.
 */
function readValueOf(condition: Condition, field: FieldMeta): Value | undefined {
  const { operator, value } = condition;
  if (isDynamic(value)) return value;
  if (operator === "is null") {
    if (typeof value === "string") return TRUTHY.includes(value.toLowerCase());
    return !emptyList(value) && Boolean(value);
  }
  if (missing(value) && (operator === "=" || operator === "!=")) return null;
  if (operator === "between") {
    return Array.isArray(value) && value.length === 2 ? readEach(value, field) : undefined;
  }
  if (operator === "in" || operator === "not in") {
    const listed = Array.isArray(value) ? value : [value];
    const members = listed.filter((one) => !missing(one));
    return members.length === 0 ? listed : readEach(members, field);
  }
  if (field.type !== "text[]") return readScalar(value, field);
  const member: FieldMeta = { ...field, type: "text" };
  if (operator !== "=" && operator !== "!=") return readScalar(value, member);
  return Array.isArray(value) ? readEach(value, member) : undefined;
}

/** One condition, kept and read — or the reason it cannot be, and the field it is about. */
function keep(
  condition: Condition,
  meta: Meta,
): { condition: Condition } | { reason: Dropped["reason"]; field?: string } {
  const field = meta.fields[condition.field];
  if (field === undefined) return { reason: "unknown_field" };
  if (!field.ops.includes(condition.operator)) return { reason: "unsupported_operator" };

  // A column against another needs the other to exist, to be of the same type, and an operator
  // that compares; it is not read as a value, because it is the row's own.
  if (isDynamic(condition.value) && condition.value.$ === "field") {
    const other = meta.fields[condition.value.name];
    if (other === undefined) return { reason: "unknown_field", field: condition.value.name };
    if (!SAME_ROW.includes(condition.operator) || other.type !== field.type) {
      return { reason: "bad_value" };
    }
    return { condition };
  }

  const read = readValueOf(condition, field);
  if (read === undefined) return { reason: "bad_value" };
  return { condition: { ...condition, value: read } };
}

/** A filter that crosses a relation. */
type Crossing = Extract<Expression, { through: string }>;

/**
 * The tree with each condition and each crossing as they are read, collapsing around the ones left
 * out.
 *
 * A connective that loses all of its parts disappears rather than becoming empty — an empty
 * `all` matches everything and an empty `any` matches nothing, and neither was asked for.
 * Removing the node hands the decision to its parent.
 */
function mapped(
  expression: Expression,
  read: (condition: Condition) => Condition | undefined,
  cross: (crossing: Crossing) => Crossing | undefined,
): Expression | undefined {
  const inside = (part: Expression): Expression | undefined => mapped(part, read, cross);
  if (isCondition(expression)) return read(expression);
  if ("through" in expression) return cross(expression);
  if (isAll(expression) || isAny(expression)) {
    const parts = (isAll(expression) ? expression.all : expression.any)
      .map(inside)
      .filter((part): part is Expression => part !== undefined);
    if (parts.length <= 1) return parts[0];
    return isAll(expression) ? { all: parts } : { any: parts };
  }
  const inner = inside(expression.negate);
  return inner === undefined ? undefined : { negate: inner };
}

/** The part of a filter the model can answer, what it cannot noted in `dropped`. */
function accepted(
  expression: Expression,
  meta: Meta,
  dropped: Dropped[],
): Expression | undefined {
  const read = (condition: Condition): Condition | undefined => {
    const kept = keep(condition, meta);
    if ("condition" in kept) return kept.condition;
    dropped.push({ field: kept.field ?? condition.field, reason: kept.reason });
    return undefined;
  };
  // A relation that is not there, or that no filter may cross, drops the whole crossing; its
  // selection is checked against what it points at when the definition holds it — the server
  // checks it either way — each loss named by its path (`lines.qty`).
  const cross = (crossing: Crossing): Crossing | undefined => {
    const relation = meta.fields[crossing.through];
    if (relation?.navigable !== true) {
      const reason = relation === undefined ? "unknown_field" : "not_navigable";
      dropped.push({ field: crossing.through, reason });
      return undefined;
    }
    if (relation.definition == null) return crossing;
    const losses: Dropped[] = [];
    const selection = accepted(crossing.selection, relation.definition, losses);
    for (const one of losses) {
      dropped.push({ ...one, field: `${crossing.through}.${one.field}` });
    }
    return selection && { through: crossing.through, selection };
  };
  return mapped(expression, read, cross);
}

/**
 * Why a level cannot split a model's rows, or `undefined` when it can: a field that is not there, a
 * relation to many, a value made of others, or a unit of time asked of a field that holds no date.
 *
 * Refused rather than dropped: without the level, the groups would be others than the ones asked. A
 * path is the database's to follow, so it is kept as it is.
 */
function refusedLevel(level: Level, meta: Meta): Refusal | undefined {
  // An empty step is a path written wrong, and it says so.
  readFieldPath(level.field);
  if (level.field.includes(".")) return undefined;
  const refused = (reason: Refusal["reason"], message: string): Refusal => ({
    field: level.field,
    reason,
    message,
  });

  const field = meta.fields[level.field];
  if (field === undefined) {
    return refused("no_such_field", `'${level.field}': no such field on ${meta.aggregate}`);
  }
  if (HOLDS_SEVERAL.includes(field.type)) {
    return refused(
      "not_groupable",
      `cannot group by '${level.field}': a list, a translation or an embedded value is not one ` +
        "value to split by",
    );
  }
  if (field.many === true || field.type === "one2many" || field.type === "many2many") {
    return refused(
      "not_groupable",
      `${meta.aggregate}.${level.field} is a to-many relation: grouping across it would put a ` +
        "record in as many groups as it holds, and fold its measures once per related record — " +
        "group the related records instead",
    );
  }
  const cut = level.grain ?? level.part;
  if (cut == null || MAY_HOLD_A_DATE.includes(field.type)) return undefined;
  return refused(
    "not_groupable",
    `'${level.field}' holds a value of type ${field.type}, no date: it cannot be cut to its ${cut}`,
  );
}

/** The names a filter over the groups reads, which must be measures of the grouping, or `count`. */
function namesIn(expression: Expression | undefined): string[] {
  if (expression === undefined) return [];
  if (isCondition(expression)) return [expression.field];
  if (isAll(expression)) return expression.all.flatMap(namesIn);
  if (isAny(expression)) return expression.any.flatMap(namesIn);
  if ("through" in expression) return [expression.through];
  return namesIn(expression.negate);
}

/**
 * What a grouping's `where_measures` and `order` name that no group answers — refused with the
 * framework's own words, and refused rather than dropped: a filter or an order that vanished
 * would answer groups nobody asked for.
 *
 * Context: the names are the measures plus `count`, and for an order a level too; `count` is
 * never a measure's name, because every group already answers it.
 */
function refusedNames(grouping: Grouping): Refusal[] {
  const refused: Refusal[] = [];
  const measures = Object.keys(grouping.measures ?? {});
  if (measures.includes(GROUP_COUNT)) {
    refused.push({
      field: GROUP_COUNT,
      reason: "reserved_total",
      message: `'${GROUP_COUNT}' is how many rows a group holds; name the measure otherwise`,
    });
  }
  const folded = new Set([GROUP_COUNT, ...measures]);
  for (const name of namesIn(grouping.where_measures)) {
    if (folded.has(name)) continue;
    refused.push({
      field: name,
      reason: "unknown_total",
      message:
        `'${name}' is not something a group folded; \`where_measures\` reads ` +
        `${[...folded].sort().join(", ")} — a filter over the rows is \`where\``,
    });
  }
  const levels = new Set((grouping.group_by ?? []).map((level) => level.field as string));
  for (const sort of grouping.order ?? []) {
    if (folded.has(sort.field) || levels.has(sort.field)) continue;
    refused.push({
      field: sort.field,
      reason: "unknown_total",
      message:
        "a grouping is ordered by a level, by a total or by count; " +
        `'${sort.field}' is none of those`,
    });
  }
  return refused;
}

/**
 * The filter over the groups with each value read as what its measure answers: `"10"` is ten
 * against a count. A value no measure could be is noted in `refused`, as the server refuses it.
 */
function readTotals(
  grouping: Grouping,
  meta: Meta,
  refused: Refusal[],
): Expression | undefined {
  const answered = describeMeasures(grouping, meta);
  const read = (asked: Condition): Condition => {
    const { field, operator, value } = asked;
    const measure = answered.fields[field];
    if (measure === undefined || (isDynamic(value) && value.$ === "field")) return asked;
    const takesIt = !OF_TEXT.includes(operator) || measure.ops.includes(operator);
    const compared = takesIt ? readValueOf(asked, measure) : undefined;
    if (compared !== undefined) return { ...asked, value: compared };
    const written = typeof value === "string" ? `'${value}'` : JSON.stringify(value);
    refused.push({
      field,
      reason: "bad_total",
      message: `a group answers '${field}' as ${measure.type}; it cannot be ${operator} ${written}`,
    });
    return asked;
  };
  return (
    grouping.where_measures && mapped(grouping.where_measures, read, (crossing) => crossing)
  );
}

/**
 * Checks a criteria against a model definition.
 *
 * @param written - the criteria, as an object or a builder
 * @param meta - the definition of the model, read from its published contract (`metaFromContract`)
 *
 * @example
 * const { criteria, dropped, refused } = validate(q, metaFromContract(contract));
 * if (refused.length === 0) await read(criteria);
 */
export function validate<T = AnyRecord>(written: CriteriaLike<T>, meta: Meta): Validation<T> {
  const criteria = plain(written);
  const dropped: Dropped[] = [];
  const refused: Refusal[] = [];
  const checked: Criteria<T> = { ...criteria };

  if (criteria.selection !== undefined) {
    const answerable = accepted(criteria.selection as Expression, meta, dropped);
    if (answerable === undefined) delete checked.selection;
    else checked.selection = answerable as Expression<T>;
  }

  for (const leaf of conditionsOf(criteria.selection as Expression | undefined)) {
    if (isDynamic(leaf.value) && leaf.value.$ === "period" && leaf.operator !== "between") {
      refused.push({
        field: leaf.field,
        reason: "bad_dynamic_value",
        message:
          `a period is a range and takes the operator 'between'; ` +
          `'${leaf.field}' asked it with '${leaf.operator}'`,
      });
    }
  }

  for (const sort of criteria.order ?? []) {
    const field = meta.fields[sort.field];
    if (field === undefined) {
      refused.push({
        field: sort.field,
        reason: "no_such_field",
        message: `'${sort.field}': no such field on ${meta.aggregate}`,
      });
    } else if (!field.sortable) {
      refused.push({
        field: sort.field,
        reason: "not_sortable",
        message:
          `cannot order by '${sort.field}': a list, a translation, a relation or an embedded ` +
          "value has no order to page by",
      });
    }
  }

  if (criteria.specification !== undefined) {
    const kept: Record<string, Criteria> = {};
    for (const [name, node] of Object.entries(criteria.specification) as [
      string,
      Criteria,
    ][]) {
      const field = meta.fields[name];
      if (field === undefined) {
        dropped.push({ field: name, reason: "unknown_field" });
        continue;
      }
      if (field.definition == null) {
        // The definition of the other side is not here, so its node cannot be checked any
        // further. The server decides whether the relation is expandable at all.
        kept[name] = node;
        continue;
      }
      const inner = validate(node, field.definition);
      dropped.push(
        ...inner.dropped.map((one) => ({ ...one, field: `${name}.${one.field}` })),
      );
      refused.push(
        ...inner.refused.map((one) => ({ ...one, field: `${name}.${one.field}` })),
      );
      kept[name] = inner.criteria;
    }
    checked.specification = kept as Criteria<T>["specification"];
  }

  if (criteria.grouping !== undefined) {
    const grouping = criteria.grouping as Grouping;
    for (const level of grouping.group_by ?? []) {
      const loss = refusedLevel(level, meta);
      if (loss !== undefined) refused.push(loss);
    }
    refused.push(...refusedNames(grouping));
    const totals = readTotals(grouping, meta, refused);
    if (totals !== undefined) {
      checked.grouping = { ...grouping, where_measures: totals } as Criteria<T>["grouping"];
    }
  }

  return { criteria: checked, dropped, refused };
}
