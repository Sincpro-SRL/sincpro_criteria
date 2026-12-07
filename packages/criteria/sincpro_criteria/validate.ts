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
  Operator,
  Value,
} from "@sincpro/criteria/criteria/grammar";
import { GROUP_COUNT, MULTI_VALUED, readFieldPath } from "@sincpro/criteria/criteria/grammar";
import { isInstant } from "@sincpro/criteria/engine/temporal";
import type { FieldMeta, Meta } from "@sincpro/criteria/meta/meta";
import { isFilterable, isRelational } from "@sincpro/criteria/meta/meta";
import type { Dropped } from "@sincpro/criteria/page/page";

/** Something the server will reject outright, with the reason it will give. */
export interface Refusal {
  field: string;
  reason:
    | "no_such_field"
    | "not_sortable"
    | "unknown_total"
    | "reserved_total"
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

/**
 * What a grouping's `where_measures` and `order` name that no group answers — refused with the
 * framework's own words, and refused rather than dropped: a filter or an order that vanished
 * would answer groups nobody asked for.
 *
 * Context: the names are the measures plus `count`, and for an order a level too; `count` is
 * never a measure's name, because every group already answers it.
 */
function refusedNames(grouping: Grouping | undefined): Refusal[] {
  if (grouping === undefined) return [];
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
    const pruned = prune(criteria.selection as Expression, meta, dropped);
    if (pruned === undefined) delete checked.selection;
    else checked.selection = pruned as Expression<T>;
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
      if (isRelational(field) && field.definition == null) {
        // The definition of the other side is not here, so its node cannot be checked any
        // further. The server decides whether the relation is expandable at all.
        kept[name] = node;
        continue;
      }
      if (field.definition === undefined || field.definition === null) {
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

  const levels = criteria.grouping?.group_by;
  if (levels !== undefined) {
    // A level that is dropped has to leave the criteria too, or `criteria` would not be what
    // its own name promises: the reading the engine is going to answer.
    const kept = levels.filter((level) => {
      // An empty step is not a field the server dropped; it is a path written wrong.
      readFieldPath(level.field);
      // A path is answered by the database. Dropping it here would hide a grouping the
      // server accepts, and a memory store refuses it by name once it is asked.
      if (level.field.includes(".")) return true;
      const field = meta.fields[level.field];
      if (field === undefined) {
        dropped.push({ field: level.field, reason: "unknown_field" });
        return false;
      }
      // A to-many is never a level. A to-one is: the group's value is the other record's key.
      if (field.many === true || field.type === "one2many" || field.type === "many2many") {
        dropped.push({ field: level.field, reason: "unsupported_operator" });
        return false;
      }
      if (isRelational(field)) return true;
      if (!isFilterable(field)) {
        dropped.push({ field: level.field, reason: "unsupported_operator" });
        return false;
      }
      return true;
    });
    checked.grouping = { ...criteria.grouping, group_by: kept };
  }

  refused.push(...refusedNames(criteria.grouping as Grouping | undefined));

  return { criteria: checked, dropped, refused };
}

/**
 * The tree with every unusable leaf removed, collapsing whatever is left empty.
 *
 * A connective that loses all of its parts disappears rather than becoming empty — an empty
 * `all` matches everything and an empty `any` matches nothing, and neither was asked for.
 * Removing the node hands the decision to its parent.
 */
function prune(
  expression: Expression,
  meta: Meta,
  dropped: Dropped[],
): Expression | undefined {
  if (isCondition(expression)) {
    const kept = keep(expression, meta);
    if ("reason" in kept) {
      dropped.push({ field: kept.field ?? expression.field, reason: kept.reason });
      return undefined;
    }
    return kept.condition;
  }
  if (isAll(expression)) {
    const parts = expression.all
      .map((part) => prune(part, meta, dropped))
      .filter((part): part is Expression => part !== undefined);
    return parts.length > 1 ? { all: parts } : parts[0];
  }
  if (isAny(expression)) {
    const parts = expression.any
      .map((part) => prune(part, meta, dropped))
      .filter((part): part is Expression => part !== undefined);
    return parts.length > 1 ? { any: parts } : parts[0];
  }
  if ("through" in expression) {
    // A relation that is not there, or that no filter may cross, drops the whole crossing;
    // its selection is checked against what it points at when the definition holds it — the
    // server checks it either way — each loss named by its path (`lines.qty`).
    const relation = meta.fields[expression.through];
    if (relation === undefined || relation.navigable !== true) {
      dropped.push({
        field: expression.through,
        reason: relation === undefined ? "unknown_field" : "not_navigable",
      });
      return undefined;
    }
    if (relation.definition === undefined || relation.definition === null) return expression;
    const losses: Dropped[] = [];
    const inner = prune(expression.selection, relation.definition, losses);
    for (const one of losses) {
      dropped.push({ ...one, field: `${expression.through}.${one.field}` });
    }
    return inner === undefined
      ? undefined
      : { through: expression.through, selection: inner };
  }
  const inner = prune(expression.negate, meta, dropped);
  return inner === undefined ? undefined : { negate: inner };
}

/** The operators that compare a column with another column of the same row. */
const SAME_ROW: readonly Operator[] = ["=", "!=", "<", "<=", ">", ">="];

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

  // A value the server reads when the filter runs has no type to read it into yet, and a
  // period is a range, which `between` does not take as a pair of bounds.
  if (isDynamic(condition.value)) return { condition };

  const read = readIntoType(field, condition.operator, condition.value);
  if (read === undefined) return { reason: "bad_value" };
  return { condition: { ...condition, value: read } };
}

/**
 * The condition's value in the type its column compares against, or `undefined` when it will
 * not read.
 *
 * `is null` is the exception: its value is the question being asked, not the field's type. A
 * multi-valued operator reads every member, and `contains` asks about one member of a list,
 * so its value is a member's type.
 */
function readIntoType(field: FieldMeta, operator: Operator, value: Value): Value | undefined {
  if (operator === "is null") return readBoolean(value);

  if (operator === "between") {
    if (!Array.isArray(value) || value.length !== 2) return undefined;
    const bounds = value.map((one) => readScalar(field, one));
    return bounds.some((one) => one === undefined) ? undefined : (bounds as Value);
  }

  if (MULTI_VALUED.includes(operator)) {
    const members = Array.isArray(value) ? value : [value];
    const read = members.map((one) => readScalar(field, one));
    return read.some((one) => one === undefined) ? undefined : (read as Value);
  }

  return readScalar(field, value);
}

function readBoolean(value: Value): Value | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return undefined;
  return ["1", "true", "yes", "on", "t"].includes(value.toLowerCase());
}

/**
 * One value read into the field's type. Anything that is not a string is already read and
 * comes back untouched — which is how a `Date` survives.
 */
function readScalar(field: FieldMeta, value: Value): Value | undefined {
  if (typeof value !== "string") return value;
  switch (field.type) {
    case "integer": {
      // Blank first: `Number("")` is 0 and `Number(" ")` is 0, so an empty box in a filter
      // form would silently become "greater than zero" instead of being dropped.
      if (value.trim().length === 0) return undefined;
      const read = Number(value);
      return Number.isInteger(read) ? read : undefined;
    }
    case "number": {
      if (value.trim().length === 0) return undefined;
      const read = Number(value);
      return Number.isFinite(read) ? read : undefined;
    }
    case "boolean":
      return readBoolean(value);
    case "date":
    case "datetime":
      // Not `Date.parse`: it answers "utf-8" with a day in 2001, so a date field would accept
      // any text at all. See `engine/temporal.ts`.
      return isInstant(value) ? value : undefined;
    default:
      return value;
  }
}

/** The names a `having` filter reads, which must be totals of the grouping, or `count`. */
function namesIn(expression: Expression | undefined): string[] {
  if (expression === undefined) return [];
  if (isCondition(expression)) return [expression.field];
  if (isAll(expression)) return expression.all.flatMap(namesIn);
  if (isAny(expression)) return expression.any.flatMap(namesIn);
  if ("through" in expression) return [expression.through];
  return namesIn(expression.negate);
}
