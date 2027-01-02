/* ── writing a criteria ─────────────────────────────────────────────────────────────── */
export type {
  CriteriaFor,
  CriteriaLike,
  OrderBy,
  WrittenLevel,
} from "@sincpro/criteria/criteria/builder";
export {
  criteria,
  CriteriaBuilder,
  plain,
  readLevel,
} from "@sincpro/criteria/criteria/builder";
export type { Shift, Window } from "@sincpro/criteria/criteria/dynamic";
export { dynamic, isDynamic, readValue } from "@sincpro/criteria/criteria/dynamic";
export type { Filter } from "@sincpro/criteria/criteria/filter";
export { readFilter, selection } from "@sincpro/criteria/criteria/filter";
export type { MeasureOf } from "@sincpro/criteria/criteria/measure";
export { measure, readMeasure } from "@sincpro/criteria/criteria/measure";
export type { Triple } from "@sincpro/criteria/criteria/triple";

/* ── what a criteria is ─────────────────────────────────────────────────────────────── */
export type {
  AnyRecord,
  Archived,
  Condition,
  CountMode,
  Criteria,
  Dynamic,
  DynamicKind,
  Expression,
  Fields,
  FromContext,
  FromField,
  Grain,
  GroupField,
  Grouping,
  Level,
  Measure,
  MeasureFunction,
  NamedPeriod,
  Now,
  Operator,
  PageStrategy,
  Pagination,
  Param,
  Part,
  Period,
  PeriodName,
  Shifted,
  Sort,
  Span,
  Specification,
  Today,
  Unit,
  Value,
  WindowPeriod,
} from "@sincpro/criteria/criteria/grammar";
export {
  ARCHIVED,
  DYNAMIC_KINDS,
  GRAINS,
  GROUP_COUNT,
  InvalidCriteria,
  isGrain,
  isOperator,
  isPart,
  MEASURE_FUNCTIONS,
  OPERATORS,
  PARTS,
  PERIODS,
  ProgrammingError,
  readFieldPath,
  UNITS,
} from "@sincpro/criteria/criteria/grammar";

/* ── reading one: a saved filter, a URL, what came back ─────────────────────────────── */
export { decodeBase64Url, encodeBase64Url } from "@sincpro/criteria/criteria/base64";
export {
  conditionsOf,
  isAll,
  isAny,
  isCondition,
  isNegate,
  readExpression,
} from "@sincpro/criteria/criteria/expression";
export { forSaving, merge, narrowedBy, resumingFrom } from "@sincpro/criteria/criteria/merge";
export { formatOrder, parseOrder } from "@sincpro/criteria/criteria/order";
export { pack, readCriteria, unpack } from "@sincpro/criteria/criteria/pack";

/* ── what the model says about itself ───────────────────────────────────────────────── */
export type {
  Contract,
  ContractProperty,
  EntityVocabulary,
  PropertyVocabulary,
} from "@sincpro/criteria/meta/contract";
export { metaFromContract, versionOf } from "@sincpro/criteria/meta/contract";
export type { DescribeOptions } from "@sincpro/criteria/meta/describe";
export { describeRows } from "@sincpro/criteria/meta/describe";
export type {
  FieldKind,
  FieldMeta,
  FieldType,
  Meta,
  ResolverMeta,
  Translated,
} from "@sincpro/criteria/meta/meta";
export {
  choiceLabelOf,
  choicesOf,
  FIELD_TYPES,
  fieldsThatFilter,
  fieldsThatGroup,
  fieldsThatSort,
  isFilterable,
  isRelational,
  labelOf,
  matching,
  MATCHING_LIMIT,
  nameOf,
  operatorsFor,
  RESOLVERS,
  searchOver,
} from "@sincpro/criteria/meta/meta";

/* ── what an answer carries ─────────────────────────────────────────────────────────── */
export type {
  Bucket,
  Count,
  Dropped,
  DropReason,
  Envelope,
  Page,
  PaginatedResponse,
  Pivot,
  PivotCell,
} from "@sincpro/criteria/page/page";
export { groupsFrom, pageFrom, recordsOf } from "@sincpro/criteria/page/page";
export type {
  FailureKind,
  FieldError,
  NextStep,
  Problem,
} from "@sincpro/criteria/page/problem";
export { FAILURE_KINDS, NEXT_STEPS, readProblem } from "@sincpro/criteria/page/problem";

/* ── checking and printing ──────────────────────────────────────────────────────────── */
export type { ExplainOptions } from "@sincpro/criteria/explain";
export { explain, explainFilter } from "@sincpro/criteria/explain";
export type { Refusal, Validation } from "@sincpro/criteria/validate";
export { validate } from "@sincpro/criteria/validate";

/* ── where rows come from, and what drives them ─────────────────────────────────────── */
export type {
  BucketsOptions,
  BucketsState,
  BucketsStatus,
} from "@sincpro/criteria/reading/buckets";
export { Buckets } from "@sincpro/criteria/reading/buckets";
export type {
  ReadingOptions,
  ReadingState,
  ReadingStatus,
} from "@sincpro/criteria/reading/reading";
export { Reading } from "@sincpro/criteria/reading/reading";
export type { Watchable } from "@sincpro/criteria/reading/store";
export type { Resource, ResourceOptions } from "@sincpro/criteria/source/resource";
export { resource } from "@sincpro/criteria/source/resource";
export type { FromRowsOptions } from "@sincpro/criteria/source/rows";
export { fromRows } from "@sincpro/criteria/source/rows";
export type { Awaitable, LiveChannel, Source } from "@sincpro/criteria/source/source";

/* ── the two the engine lends: narrowing a list already in hand ─────────────────────── */
export type { Clock } from "@sincpro/criteria/engine/answer";
export { filtered, matches } from "@sincpro/criteria/engine/evaluate";
export type { Formula } from "@sincpro/criteria/engine/formula";
export { valueOf } from "@sincpro/criteria/engine/formula";
export type { Axes } from "@sincpro/criteria/engine/pivot";
export type { ResolutionContext } from "@sincpro/criteria/engine/resolve";
export { hasDynamicValues, resolve } from "@sincpro/criteria/engine/resolve";
