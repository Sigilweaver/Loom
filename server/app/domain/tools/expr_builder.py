"""
Expression builder for unified execution and code generation.

This module provides a way to define Polars transformations once
and use them for both runtime execution and Python code generation.
"""

import re
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from itertools import pairwise
from typing import Any, Literal, get_args

import polars as pl

from app.utils.errors import ToolError

_JOIN_HOW: dict[str, Literal["inner", "left", "right", "full"]] = {
    "inner": "inner",
    "left": "left",
    "right": "right",
    "outer": "full",  # "outer" is spelled "full" in Polars 2
}


def _polars_join_how(join_type: str) -> Literal["inner", "left", "right", "full"]:
    """Map a tool join type to a Polars `how`."""
    return _JOIN_HOW.get(join_type, "inner")


PivotAgg = Literal["first", "last", "sum", "mean", "median", "min", "max", "len"]
_PIVOT_AGGS: dict[str, PivotAgg] = {name: name for name in get_args(PivotAgg)}


def _q(name: str) -> str:
    """Render a column name as a double-quoted Python string literal."""
    escaped = (
        name.replace("\\", "\\\\")
        .replace('"', '\\"')
        .replace("\n", "\\n")
        .replace("\r", "\\r")
        .replace("\t", "\\t")
    )
    return f'"{escaped}"'


class ExprNode(ABC):
    """Base class for expression AST nodes."""

    @abstractmethod
    def to_polars(self) -> pl.Expr:
        """Convert to actual Polars expression for execution."""
        pass

    @abstractmethod
    def to_code(self) -> str:
        """Convert to Python code string."""
        pass


@dataclass
class ColRef(ExprNode):
    """Reference to a column."""

    name: str

    def to_polars(self) -> pl.Expr:
        return pl.col(self.name)

    def to_code(self) -> str:
        escaped = self.name.replace("\\", "\\\\").replace('"', '\\"')
        return f'pl.col("{escaped}")'


@dataclass
class Cast(ExprNode):
    """Cast expression to a type."""

    expr: ExprNode
    dtype: str  # e.g., "Float64", "Int32"

    # Mapping from string to Polars type
    DTYPE_MAP: dict[str, type] = field(
        default_factory=lambda: {
            "Int8": pl.Int8,
            "Int16": pl.Int16,
            "Int32": pl.Int32,
            "Int64": pl.Int64,
            "UInt8": pl.UInt8,
            "UInt16": pl.UInt16,
            "UInt32": pl.UInt32,
            "UInt64": pl.UInt64,
            "Float32": pl.Float32,
            "Float64": pl.Float64,
            "Boolean": pl.Boolean,
            "Utf8": pl.Utf8,
            "String": pl.String,
            "Date": pl.Date,
            "Datetime": pl.Datetime,
            "Time": pl.Time,
            "Duration": pl.Duration,
            "Categorical": pl.Categorical,
        },
        repr=False,
    )

    def to_polars(self) -> pl.Expr:
        polars_type = self.DTYPE_MAP.get(self.dtype)
        if polars_type:
            return self.expr.to_polars().cast(polars_type)
        return self.expr.to_polars()

    def to_code(self) -> str:
        if self.dtype in self.DTYPE_MAP:
            return f"{self.expr.to_code()}.cast(pl.{self.dtype})"
        return self.expr.to_code()


@dataclass
class StrHead(ExprNode):
    """Truncate string to first n characters."""

    expr: ExprNode
    n: int

    def to_polars(self) -> pl.Expr:
        return self.expr.to_polars().str.head(self.n)

    def to_code(self) -> str:
        return f"{self.expr.to_code()}.str.head({self.n})"


@dataclass
class Alias(ExprNode):
    """Rename expression output."""

    expr: ExprNode
    name: str

    def to_polars(self) -> pl.Expr:
        return self.expr.to_polars().alias(self.name)

    def to_code(self) -> str:
        escaped = self.name.replace("\\", "\\\\").replace('"', '\\"')
        return f'{self.expr.to_code()}.alias("{escaped}")'


@dataclass
class Filter(ExprNode):
    """Filter expression (boolean)."""

    expr_str: str  # Raw Polars expression string

    def to_polars(self) -> pl.Expr:
        from app.utils.expression import parse_polars_expression

        return parse_polars_expression(self.expr_str)

    def to_code(self) -> str:
        from app.utils.expression import normalize_expression

        return normalize_expression(self.expr_str)


# Higher-level operation builders


@dataclass
class SelectOperation:
    """Represents a full select operation with multiple columns."""

    expressions: list[ExprNode] = field(default_factory=list)

    def execute(self, lf: pl.LazyFrame) -> pl.LazyFrame:
        """Execute the select operation."""
        if not self.expressions:
            return lf
        polars_exprs = [expr.to_polars() for expr in self.expressions]
        return lf.select(polars_exprs)

    def to_code(self, input_var: str, output_var: str) -> list[str]:
        """Generate Python code for this operation."""
        if not self.expressions:
            return [f"{output_var} = {input_var}"]

        if len(self.expressions) == 1:
            return [f"{output_var} = {input_var}.select({self.expressions[0].to_code()})"]

        lines = [f"{output_var} = {input_var}.select(["]
        for expr in self.expressions:
            lines.append(f"    {expr.to_code()},")
        lines.append("])")
        return lines


@dataclass
class FilterOperation:
    """Represents a filter operation with true/false outputs."""

    expr_str: str

    def execute(self, lf: pl.LazyFrame) -> tuple[pl.LazyFrame, pl.LazyFrame]:
        """Execute filter, returning (true_output, false_output)."""
        if not self.expr_str or self.expr_str.strip() == "":
            return lf, lf.clear()

        from app.utils.expression import parse_polars_expression

        # A null predicate is "not true": those rows belong on the False output.
        # Without fill_null they would match neither branch and silently vanish.
        filter_expr = parse_polars_expression(self.expr_str)
        return lf.filter(filter_expr), lf.filter(~filter_expr.fill_null(False))

    def to_code(self, input_var: str, var_t: str, var_f: str) -> list[str]:
        """Generate Python code for filter operation."""
        if not self.expr_str or self.expr_str.strip() == "":
            return [
                f"{var_t} = {input_var}",
                f"{var_f} = {input_var}.clear()",
            ]

        from app.utils.expression import normalize_expression

        expr_code = normalize_expression(self.expr_str)
        return [
            f"{var_t} = {input_var}.filter({expr_code})",
            f"{var_f} = {input_var}.filter(~({expr_code}).fill_null(False))",
        ]


@dataclass
class FormulaOperation:
    """Represents adding/replacing a calculated column."""

    column_name: str
    expr_str: str

    def execute(self, lf: pl.LazyFrame) -> pl.LazyFrame:
        """Execute formula operation."""
        if not self.column_name or not self.expr_str:
            return lf

        from app.utils.expression import parse_polars_expression

        expr = parse_polars_expression(self.expr_str)
        return lf.with_columns(expr.alias(self.column_name))

    def to_code(self, input_var: str, output_var: str) -> list[str]:
        """Generate Python code for formula operation."""
        if not self.column_name or not self.expr_str:
            return [f"{output_var} = {input_var}"]

        from app.utils.expression import normalize_expression

        expr_code = normalize_expression(self.expr_str)
        escaped_name = self.column_name.replace("\\", "\\\\").replace('"', '\\"')
        return [f'{output_var} = {input_var}.with_columns({expr_code}.alias("{escaped_name}"))']


@dataclass
class SortColumn:
    """Configuration for a single sort column."""

    column: str
    descending: bool = False
    nulls_last: bool = True


@dataclass
class SortOperation:
    """Represents a sort operation."""

    columns: list[SortColumn] = field(default_factory=list)

    def execute(self, lf: pl.LazyFrame) -> pl.LazyFrame:
        """Execute sort operation."""
        if not self.columns:
            return lf

        by_columns = [c.column for c in self.columns]
        descending = [c.descending for c in self.columns]
        nulls_last = [c.nulls_last for c in self.columns]

        return lf.sort(
            by=by_columns,
            descending=descending,
            nulls_last=nulls_last,
            maintain_order=True,
        )

    def to_code(self, input_var: str, output_var: str) -> list[str]:
        """Generate Python code for sort operation."""
        if not self.columns:
            return [f"{output_var} = {input_var}"]

        by_str = ", ".join(_q(c.column) for c in self.columns)
        desc_str = ", ".join("True" if c.descending else "False" for c in self.columns)
        nulls_str = ", ".join("True" if c.nulls_last else "False" for c in self.columns)

        return [
            f"{output_var} = {input_var}.sort(",
            f"    by=[{by_str}],",
            f"    descending=[{desc_str}],",
            f"    nulls_last=[{nulls_str}],",
            "    maintain_order=True,",
            ")",
        ]


# Sample modes that require blocking (full data scan)
BLOCKING_SAMPLE_MODES = {"LastN", "Random", "RandomPercent", "FirstPercent"}


def _first_percent_rows(total: int, percent: float) -> int:
    """Rows kept by FirstPercent: floor of the share, at least one row when percent > 0."""
    n_rows = int(total * percent / 100.0)
    if percent > 0 and total:
        return max(n_rows, 1)
    return n_rows


@dataclass
class SampleOperation:
    """Represents a sample operation with multiple modes."""

    mode: str = "FirstN"  # FirstN, LastN, EveryN, Random, RandomPercent, FirstPercent
    n: int = 100  # Number of rows (for FirstN, LastN, Random) or interval (for EveryN)
    percent: float = 10.0  # Percentage for RandomPercent, FirstPercent
    offset: int = 0  # Offset for EveryN mode
    seed: int | None = None  # Random seed for reproducibility

    def is_blocking(self) -> bool:
        """Check if this mode requires full data scan."""
        return self.mode in BLOCKING_SAMPLE_MODES

    def collects_input(self) -> bool:
        """Whether :meth:`execute` collects its input eagerly (random and
        percent modes). Callers can collect it off the event loop first."""
        return self.mode in {"Random", "RandomPercent", "FirstPercent"}

    def execute(self, lf: pl.LazyFrame) -> pl.LazyFrame:
        """Execute sample operation."""
        if self.mode == "FirstN":
            return lf.head(self.n)

        elif self.mode == "LastN":
            return lf.tail(self.n)

        elif self.mode == "EveryN":
            return lf.gather_every(self.n, offset=self.offset)

        elif self.mode == "Random":
            # Random sampling requires collect() - blocking
            df = lf.collect()
            return df.sample(n=min(self.n, len(df)), seed=self.seed).lazy()

        elif self.mode == "RandomPercent":
            # Random percent sampling requires collect() - blocking
            fraction = self.percent / 100.0
            df = lf.collect()
            return df.sample(fraction=min(fraction, 1.0), seed=self.seed).lazy()

        elif self.mode == "FirstPercent":
            # First N% requires knowing row count - blocking
            df = lf.collect()
            return df.head(_first_percent_rows(len(df), self.percent)).lazy()

        else:
            # Unknown mode - pass through
            return lf

    def to_code(self, input_var: str, output_var: str) -> list[str]:
        """Generate Python code for sample operation."""
        if self.mode == "FirstN":
            return [f"{output_var} = {input_var}.head({self.n})"]

        elif self.mode == "LastN":
            return [f"{output_var} = {input_var}.tail({self.n})"]

        elif self.mode == "EveryN":
            if self.offset > 0:
                return [f"{output_var} = {input_var}.gather_every({self.n}, offset={self.offset})"]
            return [f"{output_var} = {input_var}.gather_every({self.n})"]

        elif self.mode == "Random":
            seed_arg = f", seed={self.seed}" if self.seed is not None else ""
            return [
                f"_df_temp = {input_var}.collect()",
                f"{output_var} = _df_temp.sample(n=min({self.n}, len(_df_temp)){seed_arg}).lazy()",
            ]

        elif self.mode == "RandomPercent":
            fraction = self.percent / 100.0
            seed_arg = f", seed={self.seed}" if self.seed is not None else ""
            return [
                f"_df_temp = {input_var}.collect()",
                f"{output_var} = _df_temp.sample(fraction=min({fraction}, 1.0){seed_arg}).lazy()",
            ]

        elif self.mode == "FirstPercent":
            lines = [
                f"_df_temp = {input_var}.collect()",
                f"_n_rows = int(len(_df_temp) * {self.percent} / 100.0)",
            ]
            if self.percent > 0:
                lines.append("_n_rows = max(_n_rows, 1) if len(_df_temp) else 0")
            lines.append(f"{output_var} = _df_temp.head(_n_rows).lazy()")
            return lines

        else:
            return [f"{output_var} = {input_var}"]


# Aggregation method mapping
AGGREGATION_METHODS = {
    "Sum": ("sum", ".sum()"),
    "Mean": ("mean", ".mean()"),
    "Median": ("median", ".median()"),
    "Min": ("min", ".min()"),
    "Max": ("max", ".max()"),
    "Std": ("std", ".std()"),
    "Var": ("var", ".var()"),
    "Count": ("count", ".count()"),
    "CountDistinct": ("n_unique", ".drop_nulls().n_unique()"),
    "First": ("first", ".first()"),
    "Last": ("last", ".last()"),
    "Concat": ("str.join", '.str.join(", ")'),
}


@dataclass
class AggregationExpr:
    """Configuration for a single aggregation."""

    column: str
    operation: str
    output_name: str = ""

    def to_polars(self) -> pl.Expr:
        """Build Polars aggregation expression."""
        expr = pl.col(self.column)

        if self.operation == "Sum":
            expr = expr.sum()
        elif self.operation == "Mean":
            expr = expr.mean()
        elif self.operation == "Median":
            expr = expr.median()
        elif self.operation == "Min":
            expr = expr.min()
        elif self.operation == "Max":
            expr = expr.max()
        elif self.operation == "Std":
            expr = expr.std()
        elif self.operation == "Var":
            expr = expr.var()
        elif self.operation == "Count":
            expr = expr.count()
        elif self.operation == "CountDistinct":
            # Nulls are not a value: Count skips them, so CountDistinct does too.
            expr = expr.drop_nulls().n_unique()
        elif self.operation == "First":
            expr = expr.first()
        elif self.operation == "Last":
            expr = expr.last()
        elif self.operation == "Concat":
            # Polars 2 removed str.concat; str.join skips nulls the same way.
            expr = expr.str.join(", ")
        else:
            expr = expr.sum()  # fallback

        # Apply alias
        default_alias = f"{self.column}_{self.operation}"
        out_name = self.output_name.strip() if self.output_name else ""
        alias = out_name if out_name else default_alias
        return expr.alias(alias)

    def to_code(self) -> str:
        """Generate code for this aggregation."""
        escaped_col = self.column.replace("\\", "\\\\").replace('"', '\\"')
        expr_str = f'pl.col("{escaped_col}")'

        method_code = AGGREGATION_METHODS.get(self.operation, ("sum", ".sum()"))[1]
        expr_str += method_code

        default_alias = f"{self.column}_{self.operation}"
        out_name = self.output_name.strip() if self.output_name else ""
        alias = out_name if out_name else default_alias
        escaped_alias = alias.replace("\\", "\\\\").replace('"', '\\"')
        expr_str += f'.alias("{escaped_alias}")'

        return expr_str


@dataclass
class SummarizeOperation:
    """Represents a summarize (group by + aggregate) operation."""

    group_by_columns: list[str] = field(default_factory=list)
    aggregations: list[AggregationExpr] = field(default_factory=list)

    def execute(self, lf: pl.LazyFrame) -> pl.LazyFrame:
        """Execute summarize operation."""
        # Group-by only (distinct values)
        if not self.aggregations:
            if not self.group_by_columns:
                return lf
            return lf.select(self.group_by_columns).unique(maintain_order=True)

        # Build aggregation expressions
        agg_exprs = [agg.to_polars() for agg in self.aggregations]

        if self.group_by_columns:
            return lf.group_by(self.group_by_columns, maintain_order=True).agg(agg_exprs)
        else:
            return lf.select(agg_exprs)

    def to_code(self, input_var: str, output_var: str) -> list[str]:
        """Generate Python code for summarize operation."""
        # Group-by only (distinct values)
        if not self.aggregations:
            if not self.group_by_columns:
                return [f"{output_var} = {input_var}"]
            cols_str = ", ".join(_q(c) for c in self.group_by_columns)
            return [f"{output_var} = {input_var}.select([{cols_str}]).unique(maintain_order=True)"]

        # Build aggregation code
        agg_code_parts = [agg.to_code() for agg in self.aggregations]

        if self.group_by_columns:
            group_by_str = ", ".join(_q(c) for c in self.group_by_columns)
            lines = [
                f"{output_var} = {input_var}.group_by("
                f"[{group_by_str}], maintain_order=True).agg(["
            ]
        else:
            lines = [f"{output_var} = {input_var}.select(["]

        for i, expr_str in enumerate(agg_code_parts):
            comma = "," if i < len(agg_code_parts) - 1 else ""
            lines.append(f"    {expr_str}{comma}")

        lines.append("])")
        return lines


@dataclass
class JoinOperation:
    """Represents a join operation with three outputs."""

    left_keys: list[str] = field(default_factory=list)
    right_keys: list[str] = field(default_factory=list)
    right_suffix: str = "_right"
    join_type: str = "inner"

    def execute(
        self, left_lf: pl.LazyFrame | None, right_lf: pl.LazyFrame | None
    ) -> tuple[pl.LazyFrame, pl.LazyFrame, pl.LazyFrame]:
        """Execute join, returning (unmatched_left, matched, unmatched_right)."""
        empty = pl.LazyFrame([])

        if left_lf is None and right_lf is None:
            return empty, empty, empty

        if left_lf is None:
            # right_lf cannot be None here (checked above)
            assert right_lf is not None
            return empty, empty, right_lf

        if right_lf is None:
            return left_lf, empty, empty

        # Cross join when no keys are specified
        if not self.left_keys or not self.right_keys:
            matched = left_lf.join(
                right_lf,
                how="cross",
                suffix=self.right_suffix,
            )
            return empty, matched, empty

        # Use the configured join type for the matched output
        # The tool config keeps "outer" for saved workflows; Polars 2 calls it "full".
        how = _polars_join_how(self.join_type)

        matched = left_lf.join(
            right_lf,
            left_on=self.left_keys,
            right_on=self.right_keys,
            how=how,
            suffix=self.right_suffix,
            coalesce=True,
            maintain_order="left" if how != "right" else "right",
        )

        # Anti-join for unmatched rows
        # For left/outer joins, unmatched_left is empty (already included in matched)
        if how in ("left", "full"):
            unmatched_left = empty
        else:
            unmatched_left = left_lf.join(
                right_lf,
                left_on=self.left_keys,
                right_on=self.right_keys,
                how="anti",
                maintain_order="left",
            )

        # For right/outer joins, unmatched_right is empty (already included in matched)
        if how in ("right", "full"):
            unmatched_right = empty
        else:
            unmatched_right = right_lf.join(
                left_lf,
                left_on=self.right_keys,
                right_on=self.left_keys,
                how="anti",
                maintain_order="left",
            )

        return unmatched_left, matched, unmatched_right

    def to_code(
        self,
        left_var: str | None,
        right_var: str | None,
        left_out_var: str,
        match_out_var: str,
        right_out_var: str,
    ) -> list[str]:
        """Generate Python code for join operation."""
        lines: list[str] = []

        if not left_var and not right_var:
            lines.append(f"{left_out_var} = pl.LazyFrame([])")
            lines.append(f"{match_out_var} = pl.LazyFrame([])")
            lines.append(f"{right_out_var} = pl.LazyFrame([])")
        elif not left_var:
            lines.append(f"{left_out_var} = pl.LazyFrame([])")
            lines.append(f"{match_out_var} = pl.LazyFrame([])")
            lines.append(f"{right_out_var} = {right_var}")
        elif not right_var:
            lines.append(f"{left_out_var} = {left_var}")
            lines.append(f"{match_out_var} = pl.LazyFrame([])")
            lines.append(f"{right_out_var} = pl.LazyFrame([])")
        elif not self.left_keys or not self.right_keys:
            # Cross join when no keys specified
            lines.append("# Cross join: Cartesian product of both datasets")
            lines.append(
                f"{match_out_var} = {left_var}.join("
                f"{right_var}, "
                f'how="cross", '
                f'suffix="{self.right_suffix}")'
            )
            lines.append(f"{left_out_var} = pl.LazyFrame([])")
            lines.append(f"{right_out_var} = pl.LazyFrame([])")
        else:
            left_keys_str = repr(self.left_keys)
            right_keys_str = repr(self.right_keys)
            how = _polars_join_how(self.join_type)

            lines.append(f"# Join: {how} join for matches")
            lines.append(
                f"{match_out_var} = {left_var}.join("
                f"{right_var}, "
                f"left_on={left_keys_str}, "
                f"right_on={right_keys_str}, "
                f'how="{how}", '
                f'suffix="{self.right_suffix}", '
                f"coalesce=True, "
                f'maintain_order="{"right" if how == "right" else "left"}")'
            )

            if how in ("left", "full"):
                lines.append(
                    f"{left_out_var} = pl.LazyFrame([])  # unmatched left already in {how} join"
                )
            else:
                lines.append("")
                lines.append("# Join: unmatched left rows (anti-join)")
                lines.append(
                    f"{left_out_var} = {left_var}.join("
                    f"{right_var}, "
                    f"left_on={left_keys_str}, "
                    f"right_on={right_keys_str}, "
                    f'how="anti", maintain_order="left")'
                )

            if how in ("right", "full"):
                lines.append(
                    f"{right_out_var} = pl.LazyFrame([])  # unmatched right already in {how} join"
                )
            else:
                lines.append("")
                lines.append("# Join: unmatched right rows (anti-join)")
                lines.append(
                    f"{right_out_var} = {right_var}.join("
                    f"{left_var}, "
                    f"left_on={right_keys_str}, "
                    f"right_on={left_keys_str}, "
                    f'how="anti", maintain_order="left")'
                )

        return lines


def _check_union_dtypes(frames: list[pl.LazyFrame]) -> None:
    """Reject column type mismatches that the relaxed concat would hide.

    The relaxed concat modes widen to a common supertype. That is wanted for
    numbers (Int32 + Int64, Int64 + Float64) but would silently turn an Int64
    column unioned with a String column into strings. Numeric widening,
    widening within one dtype family (Datetime units) and all-null columns are
    allowed; any other mismatch raises.
    """
    seen: dict[str, pl.DataType] = {}
    for frame in frames:
        for name, dtype in frame.collect_schema().items():
            first = seen.setdefault(name, dtype)
            if dtype == first or dtype == pl.Null or first == pl.Null:
                if first == pl.Null:
                    seen[name] = dtype
                continue
            if first.is_numeric() and dtype.is_numeric():
                continue
            if type(first) is type(dtype):
                # Same family with different parameters (Datetime units or
                # time zones, Decimal precision): the supertype keeps the values.
                continue
            raise ToolError(
                f"Union column '{name}' has incompatible types {first} and {dtype}. "
                "Cast the columns to one type first, for example with a Select tool."
            )


@dataclass
class UnionOperation:
    """Represents a union operation."""

    mode: str = "ByName"  # "ByName" or "ByPosition"

    def execute(self, frames: list[pl.LazyFrame]) -> pl.LazyFrame:
        """Execute union operation."""
        if not frames:
            return pl.LazyFrame([])

        if len(frames) == 1:
            return frames[0]

        if self.mode == "ByName":
            _check_union_dtypes(frames)
            return pl.concat(frames, how="diagonal_relaxed")
        elif self.mode == "ByPosition":
            first_frame = frames[0]
            target_cols = first_frame.collect_schema().names()

            processed_frames = [first_frame]
            for i in range(1, len(frames)):
                current_frame = frames[i]
                current_cols = current_frame.collect_schema().names()
                rename_map = {old: new for old, new in zip(current_cols, target_cols)}
                processed_frames.append(current_frame.rename(rename_map))

            _check_union_dtypes(processed_frames)
            return pl.concat(processed_frames, how="vertical_relaxed")
        else:
            _check_union_dtypes(frames)
            return pl.concat(frames, how="vertical_relaxed")

    def to_code(self, input_vars: list[str], output_var: str) -> list[str]:
        """Generate Python code for union operation."""
        if not input_vars:
            return [f"{output_var} = pl.LazyFrame([])"]

        if len(input_vars) == 1:
            return [f"{output_var} = {input_vars[0]}"]

        frames_str = ", ".join(input_vars)

        if self.mode == "ByName":
            return [f'{output_var} = pl.concat([{frames_str}], how="diagonal_relaxed")']
        elif self.mode == "ByPosition":
            return [
                "# Union by position - align columns to first frame",
                f"_union_frames = [{frames_str}]",
                "_first_cols = _union_frames[0].collect_schema().names()",
                "_processed = [_union_frames[0]]",
                "for _frame in _union_frames[1:]:",
                "    _curr_cols = _frame.collect_schema().names()",
                "    _rename_map = {old: new for old, new in zip(_curr_cols, _first_cols)}",
                "    _processed.append(_frame.rename(_rename_map))",
                f'{output_var} = pl.concat(_processed, how="vertical_relaxed")',
            ]
        else:
            return [f'{output_var} = pl.concat([{frames_str}], how="vertical_relaxed")']


@dataclass
class UniqueOperation:
    """Represents a unique/deduplicate operation with two outputs.

    Modes:
    - "First" (Alteryx-style): Unique = first occurrence of each value,
                               Duplicate = subsequent occurrences
    - "Strict": Unique = ONLY values appearing exactly once,
                Duplicate = ALL rows where value appears more than once
    """

    columns: list[str] = field(default_factory=list)  # Empty = all columns
    mode: str = "First"  # "First" or "Strict"

    def execute(self, lf: pl.LazyFrame) -> tuple[pl.LazyFrame, pl.LazyFrame]:
        """Execute unique operation, returning (unique_output, duplicate_output)."""
        # Build the key expression - use struct for multiple columns
        if self.columns:
            key_expr = pl.struct(self.columns)
        else:
            # Use all columns
            all_cols = lf.collect_schema().names()
            key_expr = pl.struct(all_cols)

        if self.mode == "Strict":
            # Strict mode: unique = values appearing exactly once
            # duplicate = all rows where value appears more than once
            mask_expr = key_expr.is_unique()
        else:
            # First mode (default): unique = first occurrence
            # duplicate = subsequent occurrences
            mask_expr = key_expr.is_first_distinct()

        unique_output = lf.filter(mask_expr)
        duplicate_output = lf.filter(~mask_expr)
        return unique_output, duplicate_output

    def to_code(self, input_var: str, unique_var: str, duplicate_var: str) -> list[str]:
        """Generate Python code for unique operation."""
        lines: list[str] = []

        # Build key expression code
        if self.columns:
            cols_str = ", ".join(_q(c) for c in self.columns)
            key_code = f"pl.struct([{cols_str}])"
        else:
            lines.append(f"_all_cols = {input_var}.collect_schema().names()")
            key_code = "pl.struct(_all_cols)"

        if self.mode == "Strict":
            lines.append(f"_unique_mask = {key_code}.is_unique()")
        else:
            lines.append(f"_unique_mask = {key_code}.is_first_distinct()")

        lines.append(f"{unique_var} = {input_var}.filter(_unique_mask)")
        lines.append(f"{duplicate_var} = {input_var}.filter(~_unique_mask)")
        return lines


@dataclass
class UnpivotOperation:
    """Represents an unpivot (melt) operation - wide to long format.

    Transforms columns into rows. Selected columns become values in a single column,
    with a new column indicating which original column each value came from.
    """

    on: list[str]  # Columns to unpivot (their values become rows)
    index: list[str] = field(default_factory=list)  # Columns to keep as identifiers
    variable_name: str = "variable"  # Name for the column storing original column names
    value_name: str = "value"  # Name for the column storing the values

    def execute(self, lf: pl.LazyFrame) -> pl.LazyFrame:
        """Execute unpivot operation."""
        return lf.unpivot(
            on=self.on,
            index=self.index if self.index else None,
            variable_name=self.variable_name,
            value_name=self.value_name,
        )

    def to_code(self, input_var: str, output_var: str) -> list[str]:
        """Generate Python code for unpivot operation."""
        on_str = ", ".join(_q(c) for c in self.on)
        var_escaped = self.variable_name.replace("\\", "\\\\").replace('"', '\\"')
        val_escaped = self.value_name.replace("\\", "\\\\").replace('"', '\\"')

        if self.index:
            index_str = ", ".join(_q(c) for c in self.index)
            return [
                f"{output_var} = {input_var}.unpivot(",
                f"    on=[{on_str}],",
                f"    index=[{index_str}],",
                f'    variable_name="{var_escaped}",',
                f'    value_name="{val_escaped}",',
                ")",
            ]
        else:
            return [
                f"{output_var} = {input_var}.unpivot(",
                f"    on=[{on_str}],",
                f'    variable_name="{var_escaped}",',
                f'    value_name="{val_escaped}",',
                ")",
            ]


@dataclass
class PivotOperation:
    """Represents a pivot operation - long to wide format.

    Transforms row values into columns. Values from one column become column headers,
    values from another column fill those new columns.
    """

    on: str  # Column whose values become new column headers
    index: list[str]  # Columns to group by (preserved as-is)
    values: str  # Column whose values fill the new columns
    aggregate_function: str = "first"  # How to aggregate duplicate values

    def _agg(self) -> PivotAgg:
        """Polars aggregate for this pivot (unknown names were rejected by validation)."""
        return _PIVOT_AGGS.get(self.aggregate_function, "first")

    def execute(self, lf: pl.LazyFrame) -> pl.LazyFrame:
        """Execute pivot operation.

        Note: Pivot is an eager operation in Polars. This collects the LazyFrame,
        performs the pivot on the DataFrame, then returns as a LazyFrame.
        The PivotTool is_blocking() returns True to ensure proper execution.
        """
        agg_func = self._agg()
        # Pivot requires eager execution - collect, pivot, return lazy
        df = lf.collect()
        result = df.pivot(
            on=self.on,
            index=self.index if self.index else None,
            values=self.values,
            aggregate_function=agg_func,
        )
        return result.lazy()

    def to_code(self, input_var: str, output_var: str) -> list[str]:
        """Generate Python code for pivot operation.

        Note: Pivot requires eager execution (DataFrame.pivot has different signature
        than LazyFrame.pivot). We collect, pivot, then return lazy.
        """
        on_escaped = self.on.replace("\\", "\\\\").replace('"', '\\"')
        values_escaped = self.values.replace("\\", "\\\\").replace('"', '\\"')
        agg_func = self._agg()

        lines = [f"_df_pivot_temp = {input_var}.collect()"]

        if self.index:
            index_str = ", ".join(_q(c) for c in self.index)
            lines.extend(
                [
                    f"{output_var} = _df_pivot_temp.pivot(",
                    f'    on="{on_escaped}",',
                    f"    index=[{index_str}],",
                    f'    values="{values_escaped}",',
                    f'    aggregate_function="{agg_func}",',
                    ").lazy()",
                ]
            )
        else:
            lines.extend(
                [
                    f"{output_var} = _df_pivot_temp.pivot(",
                    f'    on="{on_escaped}",',
                    f'    values="{values_escaped}",',
                    f'    aggregate_function="{agg_func}",',
                    ").lazy()",
                ]
            )
        return lines


def build_select_expr(col_config: dict[str, Any]) -> ExprNode | None:
    """Build a select expression from column configuration."""
    name = col_config.get("name")
    selected = col_config.get("selected", True)
    rename = col_config.get("rename")
    target_type = col_config.get("targetType")
    size = col_config.get("size")

    if not name or not selected:
        return None

    # Start with column reference
    expr: ExprNode = ColRef(name)

    # Apply type cast if specified
    if target_type:
        expr = Cast(expr, target_type)

    # Apply string truncation if specified
    if size is not None and size > 0:
        if target_type in ("String", "Utf8") or target_type is None:
            expr = StrHead(expr, size)

    # Apply rename/alias
    output_name = rename.strip() if rename and rename.strip() else name
    expr = Alias(expr, output_name)

    return expr


SplitMode = Literal["columns", "rows"]
SplitExtra = Literal["drop", "keep_in_last"]


@dataclass
class SplitTextOperation:
    """Split one text column by a literal delimiter, into columns or into rows.

    - "columns": ``count`` new String columns ``<column>_1 .. <column>_<count>``
      are placed where the column was (after it when ``keep_original``).
      Missing pieces are null. Pieces past ``count`` are dropped, or with
      ``extra="keep_in_last"`` the last column keeps the rest of the text.
    - "rows": each piece becomes its own row; the column keeps its name and the
      other columns are repeated. A null value stays one row with null, and so
      does a value with no pieces left after ``skip_empty``.

    ``trim`` strips leading and trailing whitespace from every piece. The
    delimiter is always literal text, never a regular expression.
    """

    column: str
    delimiter: str
    mode: SplitMode = "columns"
    count: int = 2
    extra: SplitExtra = "drop"
    keep_original: bool = True
    trim: bool = True
    skip_empty: bool = False

    def output_names(self) -> list[str]:
        """Names of the generated columns in "columns" mode."""
        return [f"{self.column}_{i + 1}" for i in range(self.count)]

    def _source(self) -> pl.Expr:
        return pl.col(self.column).cast(pl.String)

    def _fields_n(self) -> int:
        # splitn(n) keeps the remainder in field n-1. For "drop" ask for one
        # more field than needed and never read it, so it absorbs the rest.
        return self.count if self.extra == "keep_in_last" else self.count + 1

    def column_exprs(self) -> list[pl.Expr]:
        """The new columns for "columns" mode, in order."""
        split = self._source().str.splitn(self.delimiter, self._fields_n())
        exprs: list[pl.Expr] = []
        for i, name in enumerate(self.output_names()):
            piece = split.struct.field(f"field_{i}")
            if self.trim:
                piece = piece.str.strip_chars()
            exprs.append(piece.alias(name))
        return exprs

    def pieces_expr(self) -> pl.Expr:
        """The list of pieces per row for "rows" mode (named after the column)."""
        pieces = self._source().str.split(self.delimiter, literal=True)
        if self.trim:
            pieces = pieces.list.eval(pl.element().str.strip_chars())
        if self.skip_empty:
            pieces = pieces.list.filter(pl.element() != "")
        return pieces.alias(self.column)

    def execute(self, lf: pl.LazyFrame) -> pl.LazyFrame:
        """Execute the split, keeping the plan lazy."""
        if self.mode == "rows":
            return lf.with_columns(self.pieces_expr()).explode(
                self.column, empty_as_null=True, keep_nulls=True
            )

        names = lf.collect_schema().names()
        pos = names.index(self.column)
        selection: list[pl.Expr] = [pl.col(c) for c in names[:pos]]
        if self.keep_original:
            selection.append(pl.col(self.column))
        selection.extend(self.column_exprs())
        selection.extend(pl.col(c) for c in names[pos + 1 :])
        return lf.select(selection)

    def to_code(self, input_var: str, output_var: str) -> list[str]:
        """Generate Python code for the split."""
        col = _q(self.column)
        delim = _q(self.delimiter)
        source = f"pl.col({col}).cast(pl.String)"

        if self.mode == "rows":
            lines = [f"_pieces = {source}.str.split({delim}, literal=True)"]
            if self.trim:
                lines.append("_pieces = _pieces.list.eval(pl.element().str.strip_chars())")
            if self.skip_empty:
                lines.append('_pieces = _pieces.list.filter(pl.element() != "")')
            lines.append(
                f"{output_var} = {input_var}.with_columns(_pieces.alias({col}))"
                f".explode({col}, empty_as_null=True, keep_nulls=True)"
            )
            return lines

        strip = ".str.strip_chars()" if self.trim else ""
        prefix = _q(f"{self.column}_")
        keep = [f"    + [pl.col({col})]"] if self.keep_original else []
        return [
            f"_split = {source}.str.splitn({delim}, {self._fields_n()})",
            "_split_cols = [",
            f'    _split.struct.field(f"field_{{i}}"){strip}.alias({prefix} + str(i + 1))',
            f"    for i in range({self.count})",
            "]",
            f"_names = {input_var}.collect_schema().names()",
            f"_pos = _names.index({col})",
            f"{output_var} = {input_var}.select(",
            "    [pl.col(c) for c in _names[:_pos]]",
            *keep,
            "    + _split_cols",
            "    + [pl.col(c) for c in _names[_pos + 1 :]]",
            ")",
        ]


WindowFunction = Literal[
    "running_sum",
    "running_mean",
    "running_count",
    "row_number",
    "lag",
    "lead",
    "rank",
    "moving_average",
    "moving_sum",
]
WINDOW_FUNCTIONS: tuple[str, ...] = get_args(WindowFunction)
# Functions that need a numeric column.
NUMERIC_WINDOW_FUNCTIONS = frozenset(
    {"running_sum", "running_mean", "moving_average", "moving_sum"}
)
# Functions that read no column.
COLUMNLESS_WINDOW_FUNCTIONS = frozenset({"row_number"})
# Functions whose totals are taken over a widened integer column (see below).
_SUM_WINDOW_FUNCTIONS = frozenset({"running_sum", "running_mean", "moving_sum"})

WindowRankMethod = Literal["ordinal", "dense", "min"]
WINDOW_RANK_METHODS: tuple[str, ...] = get_args(WindowRankMethod)

# Name of the temporary row index used to put rows back in their input order.
_WINDOW_ROW = "__window_row"


def window_row_index_name(names: list[str]) -> str:
    """A row index name that is not an input column or a new column's name."""
    name = _WINDOW_ROW
    while name in names:
        name = "_" + name
    return name


def _widen_for_sum(dtype: pl.DataType) -> bool:
    """Integer columns narrower than 64 bits are summed as Int64.

    Polars keeps Int32 and UInt32 for a cumulative or rolling sum, where a long
    running total wraps around. UInt64 stays as it is.
    """
    return dtype.is_integer() and dtype != pl.UInt64


# The same rule as _widen_for_sum, for exported code (``_schema`` is defined first).
_SUM_SOURCE_CODE = (
    "_sum_src = lambda c: pl.col(c).cast(pl.Int64) "
    "if _schema[c].is_integer() and _schema[c] != pl.UInt64 else pl.col(c)"
)


@dataclass
class WindowOrder:
    """One order-by key for the Window tool. Nulls always sort last."""

    column: str
    descending: bool = False


@dataclass
class WindowCalculation:
    """One new column computed over ordered rows of each group.

    - running_sum / running_mean / running_count: total, mean or count of the
      non-null values from the first row of the group to this one. A null value
      carries the total and mean over from the row before (null until the first
      value).
    - row_number: 1, 2, 3 ... within the group.
    - lag / lead: the value ``offset`` rows before or after; null past the edge
      of the group.
    - rank: rank of the column's value within the group (``method`` ordinal,
      dense or min; ``descending`` ranks the largest value first). Ordinal ties
      are broken by the window order. Null values get a null rank.
    - moving_average / moving_sum: over this row and the ``window_size - 1``
      rows before it, once at least ``min_periods`` of them hold a value
      (default: the whole window).
    """

    function: WindowFunction
    output_name: str
    column: str = ""
    offset: int = 1
    method: WindowRankMethod = "min"
    descending: bool = False
    window_size: int = 3
    min_periods: int | None = None

    def _min_samples(self) -> int:
        return self.window_size if self.min_periods is None else self.min_periods

    def base_expr(self, schema: pl.Schema) -> pl.Expr:
        """The calculation without its partition or name."""
        fn = self.function
        if fn == "row_number":
            return pl.int_range(1, pl.len() + 1, dtype=pl.UInt32)

        col = pl.col(self.column)
        src = col
        if fn in _SUM_WINDOW_FUNCTIONS and _widen_for_sum(schema[self.column]):
            src = col.cast(pl.Int64)

        if fn == "running_sum":
            return src.cum_sum().forward_fill()
        if fn == "running_mean":
            return src.cum_sum().forward_fill() / col.cum_count()
        if fn == "running_count":
            return col.cum_count()
        if fn == "lag":
            return col.shift(self.offset)
        if fn == "lead":
            return col.shift(-self.offset)
        if fn == "rank":
            return col.rank(self.method, descending=self.descending)
        if fn == "moving_average":
            return col.rolling_mean(self.window_size, min_samples=self._min_samples())
        if fn == "moving_sum":
            return src.rolling_sum(self.window_size, min_samples=self._min_samples())
        raise ToolError(f"Window: unknown function '{fn}'")

    def base_code(self) -> str:
        """Code for base_expr (needs ``_sum_src`` for the sum functions)."""
        fn = self.function
        if fn == "row_number":
            return "pl.int_range(1, pl.len() + 1, dtype=pl.UInt32)"

        col = f"pl.col({_q(self.column)})"
        src = f"_sum_src({_q(self.column)})"
        window = f"{self.window_size}, min_samples={self._min_samples()}"

        if fn == "running_sum":
            return f"{src}.cum_sum().forward_fill()"
        if fn == "running_mean":
            # Parenthesized so a following .over() applies to the whole ratio.
            return f"({src}.cum_sum().forward_fill() / {col}.cum_count())"
        if fn == "running_count":
            return f"{col}.cum_count()"
        if fn == "lag":
            return f"{col}.shift({self.offset})"
        if fn == "lead":
            return f"{col}.shift(-{self.offset})"
        if fn == "rank":
            return f"{col}.rank({_q(self.method)}, descending={self.descending})"
        if fn == "moving_average":
            return f"{col}.rolling_mean({window})"
        if fn == "moving_sum":
            return f"{src}.rolling_sum({window})"
        raise ToolError(f"Window: unknown function '{fn}'")


@dataclass
class WindowOperation:
    """Add columns computed over ordered rows, optionally per group.

    Rows are put in ``order_by`` order (stable, nulls last) for the calculation
    and then returned to their input order, so the output has the input rows in
    the input order with the new columns at the end. With no ``order_by`` the
    calculations follow the input order. With no ``group_by`` the whole table
    is one group.
    """

    group_by: list[str] = field(default_factory=list)
    order_by: list[WindowOrder] = field(default_factory=list)
    calculations: list[WindowCalculation] = field(default_factory=list)

    def exprs(self, schema: pl.Schema) -> list[pl.Expr]:
        """The new columns, each over the groups and named."""
        result: list[pl.Expr] = []
        for calc in self.calculations:
            expr = calc.base_expr(schema)
            if self.group_by:
                expr = expr.over(self.group_by)
            result.append(expr.alias(calc.output_name))
        return result

    def execute(self, lf: pl.LazyFrame) -> pl.LazyFrame:
        """Execute the window calculations, keeping the plan lazy."""
        schema = lf.collect_schema()
        exprs = self.exprs(schema)
        if not self.order_by:
            return lf.with_columns(exprs)

        taken = schema.names() + [c.output_name for c in self.calculations]
        row = window_row_index_name(taken)
        return (
            lf.with_row_index(row)
            .sort(
                [o.column for o in self.order_by],
                descending=[o.descending for o in self.order_by],
                nulls_last=True,
                maintain_order=True,
            )
            .with_columns(exprs)
            .sort(row)
            .drop(row)
        )

    def to_code(self, input_var: str, output_var: str) -> list[str]:
        """Generate Python code for the window calculations."""
        over = ""
        if self.group_by:
            over = f".over([{', '.join(_q(c) for c in self.group_by)}])"

        sums = any(c.function in _SUM_WINDOW_FUNCTIONS for c in self.calculations)
        lines: list[str] = []
        if sums or self.order_by:
            lines.append(f"_schema = {input_var}.collect_schema()")
        if sums:
            lines.append(_SUM_SOURCE_CODE)
        lines.append("_window_cols = [")
        for calc in self.calculations:
            lines.append(f"    {calc.base_code()}{over}.alias({_q(calc.output_name)}),")
        lines.append("]")

        if not self.order_by:
            lines.append(f"{output_var} = {input_var}.with_columns(_window_cols)")
            return lines

        by = ", ".join(_q(o.column) for o in self.order_by)
        outs = ", ".join(_q(c.output_name) for c in self.calculations)
        desc = ", ".join(str(o.descending) for o in self.order_by)
        lines.extend(
            [
                f"_row = {_q(_WINDOW_ROW)}",
                f"while _row in _schema.names() + [{outs}]:",
                '    _row = "_" + _row',
                f"{output_var} = (",
                f"    {input_var}.with_row_index(_row)",
                f"    .sort([{by}], descending=[{desc}], nulls_last=True, maintain_order=True)",
                "    .with_columns(_window_cols)",
                "    .sort(_row)",
                "    .drop(_row)",
                ")",
            ]
        )
        return lines


CleanseTrim = Literal["none", "both", "start", "end"]
CLEANSE_TRIM_MODES: tuple[str, ...] = get_args(CleanseTrim)
CleanseCase = Literal["none", "upper", "lower", "title"]
CLEANSE_CASES: tuple[str, ...] = get_args(CleanseCase)

# ASCII digits 0 to 9. Digits of other scripts are kept.
CLEANSE_DIGIT_PATTERN = "[0-9]"
# The 32 ASCII punctuation characters: ! " # $ % & ' ( ) * + , - . / : ; < = >
# ? @ [ \ ] ^ _ ` { | } ~ (the POSIX class, which Polars' regex engine reads as
# ASCII only). Punctuation of other scripts, such as ¿ or …, is kept.
CLEANSE_PUNCTUATION_PATTERN = "[[:punct:]]"
# A run of whitespace, Unicode included (tabs, line breaks, no-break spaces).
CLEANSE_WHITESPACE_PATTERN = r"\s+"

_CLEANSE_TRIM_METHODS = {
    "both": "strip_chars",
    "start": "strip_chars_start",
    "end": "strip_chars_end",
}
_CLEANSE_CASE_METHODS = {
    "upper": "to_uppercase",
    "lower": "to_lowercase",
    "title": "to_titlecase",
}


@dataclass
class CleanseOperation:
    """Clean many columns in place: same names, same order, same types.

    ``columns`` lists the columns to clean; ``None`` means every String column.
    Text options apply to the String columns among them, in this order:

    1. remove digits (0-9) and punctuation (ASCII punctuation)
    2. trim whitespace at both ends, the start or the end
    3. collapse each run of whitespace inside the text to one space
    4. change the case to upper, lower or title case
    5. turn an empty string into null, or a null into an empty string

    ``nulls_to_zero`` applies to the number columns among them: a null becomes
    0 of the column's own type. Columns of other types, and columns that are
    not chosen, are left as they are.
    """

    columns: list[str] | None = None
    trim: CleanseTrim = "both"
    collapse_whitespace: bool = False
    remove_digits: bool = False
    remove_punctuation: bool = False
    case: CleanseCase = "none"
    blanks_to_null: bool = False
    nulls_to_blank: bool = False
    nulls_to_zero: bool = False

    def _string_steps(self) -> list[tuple[str, tuple[str, ...]]]:
        """The ``.str`` methods to call in order, with their arguments."""
        steps: list[tuple[str, tuple[str, ...]]] = []
        if self.remove_digits:
            steps.append(("replace_all", (CLEANSE_DIGIT_PATTERN, "")))
        if self.remove_punctuation:
            steps.append(("replace_all", (CLEANSE_PUNCTUATION_PATTERN, "")))
        if self.trim in _CLEANSE_TRIM_METHODS:
            steps.append((_CLEANSE_TRIM_METHODS[self.trim], ()))
        if self.collapse_whitespace:
            steps.append(("replace_all", (CLEANSE_WHITESPACE_PATTERN, " ")))
        if self.case in _CLEANSE_CASE_METHODS:
            steps.append((_CLEANSE_CASE_METHODS[self.case], ()))
        return steps

    def has_text_steps(self) -> bool:
        return bool(self._string_steps()) or self.blanks_to_null or self.nulls_to_blank

    def is_noop(self) -> bool:
        """True when no option is on, so the data passes through unchanged."""
        return not self.has_text_steps() and not self.nulls_to_zero

    def chosen(self, schema: pl.Schema) -> list[str]:
        """The chosen columns, in input order for ``columns=None``."""
        if self.columns is None:
            return [name for name, dtype in schema.items() if dtype == pl.String]
        return list(self.columns)

    def text_expr(self, name: str) -> pl.Expr:
        """The cleaned String column ``name``."""
        expr = pl.col(name)
        for method, args in self._string_steps():
            expr = getattr(expr.str, method)(*args)
        if self.blanks_to_null:
            expr = expr.replace("", None)
        elif self.nulls_to_blank:
            expr = expr.fill_null("")
        return expr

    def exprs(self, schema: pl.Schema) -> list[pl.Expr]:
        """One expression per column that changes, each keeping its name."""
        result: list[pl.Expr] = []
        text = self.has_text_steps()
        for name in self.chosen(schema):
            dtype = schema[name]
            if text and dtype == pl.String:
                result.append(self.text_expr(name))
            elif self.nulls_to_zero and dtype.is_numeric():
                result.append(pl.col(name).fill_null(pl.lit(0).cast(dtype)))
        return result

    def execute(self, lf: pl.LazyFrame) -> pl.LazyFrame:
        """Clean the columns, keeping the plan lazy and the column order."""
        exprs = self.exprs(lf.collect_schema())
        return lf.with_columns(exprs) if exprs else lf

    def text_code(self) -> str:
        """Code for text_expr, with ``c`` as the column name."""
        code = "pl.col(c)"
        for method, args in self._string_steps():
            code += f".str.{method}({', '.join(_q(a) for a in args)})"
        if self.blanks_to_null:
            code += '.replace("", None)'
        elif self.nulls_to_blank:
            code += '.fill_null("")'
        return code

    def to_code(self, input_var: str, output_var: str) -> list[str]:
        """Generate Python code for the clean-up."""
        if self.is_noop():
            return [f"{output_var} = {input_var}"]

        if self.columns is None:
            chosen = "[c for c, t in _schema.items() if t == pl.String]"
        else:
            chosen = f"[{', '.join(_q(c) for c in self.columns)}]"
        lines = [
            f"_schema = {input_var}.collect_schema()",
            f"_cleanse_cols = {chosen}",
            "_cleanse_exprs = []",
        ]
        if self.has_text_steps():
            lines.extend(
                [
                    "_cleanse_exprs += [",
                    f"    {self.text_code()}",
                    "    for c in _cleanse_cols",
                    "    if _schema[c] == pl.String",
                    "]",
                ]
            )
        if self.nulls_to_zero:
            lines.extend(
                [
                    "_cleanse_exprs += [",
                    "    pl.col(c).fill_null(pl.lit(0).cast(_schema[c]))",
                    "    for c in _cleanse_cols",
                    "    if _schema[c].is_numeric()",
                    "]",
                ]
            )
        lines.append(f"{output_var} = {input_var}.with_columns(_cleanse_exprs)")
        return lines


TopNTies = Literal["exact", "include"]
TOP_N_TIES: tuple[str, ...] = get_args(TopNTies)

# A frame cannot hold more rows than this, so a larger n keeps every row.
# Polars refuses a head() past it, so n is capped here.
TOP_N_MAX_ROWS = 2**63 - 1

# Names of the temporary columns used to keep tied rows (ties "include").
_TOP_N_POSITION = "__top_n_pos"
_TOP_N_BLOCK = "__top_n_block"


def _free_name(base: str, names: list[str]) -> str:
    """``base`` with underscores in front until it is not one of ``names``."""
    name = base
    while name in names:
        name = "_" + name
    return name


def top_n_helper_names(names: list[str]) -> tuple[str, str]:
    """Names for the position and tie-block columns that no input column has."""
    return _free_name(_TOP_N_POSITION, names), _free_name(_TOP_N_BLOCK, names)


@dataclass
class TopNOperation:
    """Keep the first ``n`` rows of each group in ``order_by`` order.

    Rows are sorted by the group columns (ascending, nulls last) and then by
    ``order_by`` (each key ascending or descending, nulls last), with ties kept
    in input order. That sort is also the output order, so each group's rows
    are together, best first. With no ``group_by`` the whole table is one
    group.

    ``ties``:
    - ``exact``: exactly ``n`` rows per group (fewer if the group is smaller);
      rows tied on every order column are taken in input order.
    - ``include``: also every row tied with the ``n``-th row on every order
      column, so a group can return more than ``n`` rows. Nulls tie with
      nulls.
    """

    n: int = 5
    order_by: list[WindowOrder] = field(default_factory=list)
    group_by: list[str] = field(default_factory=list)
    ties: TopNTies = "exact"

    def _limit(self) -> int:
        return min(self.n, TOP_N_MAX_ROWS)

    def _keys(self) -> list[str]:
        return [*self.group_by, *(o.column for o in self.order_by)]

    def _descending(self) -> list[bool]:
        return [False] * len(self.group_by) + [o.descending for o in self.order_by]

    def execute(self, lf: pl.LazyFrame) -> pl.LazyFrame:
        """Keep the top rows, keeping the plan lazy."""
        if not self.order_by:
            raise ToolError("Top N: choose at least one column to order by")
        limit = self._limit()
        ordered = lf.sort(
            self._keys(),
            descending=self._descending(),
            nulls_last=True,
            maintain_order=True,
        )

        position = pl.int_range(pl.len())
        if self.group_by:
            position = position.over(self.group_by)

        if self.ties == "exact":
            if not self.group_by:
                return ordered.head(limit)
            return ordered.filter(position < limit)

        # Rows tied on every group and order column form one block (the sort
        # puts them next to each other); a block is kept when its first row is
        # within the limit. ne_missing makes two nulls equal.
        pos, block = top_n_helper_names(lf.collect_schema().names())
        changed = pl.any_horizontal(
            [pl.col(c).ne_missing(pl.col(c).shift(1)) for c in self._keys()]
        )
        return (
            ordered.with_columns(
                position.alias(pos),
                changed.cast(pl.UInt64).cum_sum().alias(block),
            )
            .filter(pl.col(pos).min().over(block) < limit)
            .drop(pos, block)
        )

    def to_code(self, input_var: str, output_var: str) -> list[str]:
        """Generate Python code for the top rows."""
        if not self.order_by:
            raise ToolError("Top N: choose at least one column to order by")
        limit = self._limit()
        keys = ", ".join(_q(c) for c in self._keys())
        desc = ", ".join(str(d) for d in self._descending())
        sort = (
            f"{input_var}.sort([{keys}], descending=[{desc}], nulls_last=True, "
            "maintain_order=True)"
        )

        position = "pl.int_range(pl.len())"
        if self.group_by:
            position += f".over([{', '.join(_q(c) for c in self.group_by)}])"

        if self.ties == "exact":
            if not self.group_by:
                return [f"{output_var} = {sort}.head({limit})"]
            return [
                f"{output_var} = (",
                f"    {sort}",
                f"    .filter({position} < {limit})",
                ")",
            ]

        return [
            f"_names = {input_var}.collect_schema().names()",
            f"_pos = {_q(_TOP_N_POSITION)}",
            "while _pos in _names:",
            '    _pos = "_" + _pos',
            f"_block = {_q(_TOP_N_BLOCK)}",
            "while _block in _names:",
            '    _block = "_" + _block',
            "_changed = pl.any_horizontal(",
            f"    [pl.col(c).ne_missing(pl.col(c).shift(1)) for c in [{keys}]]",
            ")",
            f"{output_var} = (",
            f"    {sort}",
            "    .with_columns(",
            f"        {position}.alias(_pos),",
            "        _changed.cast(pl.UInt64).cum_sum().alias(_block),",
            "    )",
            f"    .filter(pl.col(_pos).min().over(_block) < {limit})",
            "    .drop(_pos, _block)",
            ")",
        ]


FindReplaceUnmatched = Literal["keep", "null"]
FIND_REPLACE_UNMATCHED: tuple[str, ...] = get_args(FindReplaceUnmatched)

# Names of the temporary columns: the match key, the replacement value and a
# flag that is true on rows that found a match.
_FIND_REPLACE_KEY = "__find_replace_key"
_FIND_REPLACE_VALUE = "__find_replace_value"
_FIND_REPLACE_HIT = "__find_replace_hit"


def find_replace_helper_names(names: list[str]) -> tuple[str, str, str]:
    """Names for the key, value and match-flag columns that none of ``names`` has."""
    return (
        _free_name(_FIND_REPLACE_KEY, names),
        _free_name(_FIND_REPLACE_VALUE, names),
        _free_name(_FIND_REPLACE_HIT, names),
    )


@dataclass
class FindReplaceOperation:
    """Replace values of ``column`` that equal a find value with its replace value.

    The lookup is cut to its find key and replace value, de-duplicated on the
    key keeping the first row (first match wins), and left-joined to the data
    on the key with the data's row order kept. A data row matches at most one
    lookup row, so the row count and order of the data never change, and no
    lookup column reaches the output.

    Keys are compared as they are when ``column`` and ``find_column`` have the
    same type, and as text (cast to String) when the types differ. Without
    ``case_sensitive`` both keys are cast to String and lowercased. A null
    never matches, not even a null find value.

    ``unmatched``:
    - ``keep``: rows with no match keep their value. The result has the
      replace column's type when it is the data column's type, and is String
      otherwise (both sides cast to text).
    - ``null``: rows with no match get null. The result has the replace
      column's type.

    The result overwrites ``column`` in place, or is added at the end as
    ``output_column`` when that is set.
    """

    column: str
    find_column: str
    replace_column: str
    output_column: str = ""
    case_sensitive: bool = True
    unmatched: FindReplaceUnmatched = "keep"

    def _target(self) -> str:
        return self.output_column or self.column

    def _key(self, name: str, cast: bool) -> pl.Expr:
        expr = pl.col(name)
        if cast or not self.case_sensitive:
            expr = expr.cast(pl.String)
        if not self.case_sensitive:
            expr = expr.str.to_lowercase()
        return expr

    def execute(self, data: pl.LazyFrame, lookup: pl.LazyFrame) -> pl.LazyFrame:
        """Replace the matched values, keeping the plan lazy."""
        data_schema = data.collect_schema()
        lookup_schema = lookup.collect_schema()
        data_dtype = data_schema[self.column]
        cast_keys = data_dtype != lookup_schema[self.find_column]
        cast_result = self.unmatched == "keep" and lookup_schema[self.replace_column] != data_dtype

        key, value, hit = find_replace_helper_names([*data_schema.names(), self._target()])
        table = lookup.select(
            self._key(self.find_column, cast_keys).alias(key),
            pl.col(self.replace_column).alias(value),
            pl.lit(True).alias(hit),
        ).unique(subset=[key], keep="first", maintain_order=True)

        if self.unmatched == "keep":
            new, old = pl.col(value), pl.col(self.column)
            if cast_result:
                new, old = new.cast(pl.String), old.cast(pl.String)
            result = pl.when(pl.col(hit)).then(new).otherwise(old)
        else:
            result = pl.col(value)

        return (
            data.with_columns(self._key(self.column, cast_keys).alias(key))
            .join(table, on=key, how="left", nulls_equal=False, maintain_order="left")
            .with_columns(result.alias(self._target()))
            .drop(key, value, hit)
        )

    def to_code(self, data_var: str, lookup_var: str, output_var: str) -> list[str]:
        """Generate Python code that does what execute() does.

        The types decide how keys are compared and the result's type, so the
        code reads them from the frames' schemas, as execute() does.
        """
        column, find, replace = _q(self.column), _q(self.find_column), _q(self.replace_column)
        target = _q(self._target())
        lines = [
            f"_data_schema = {data_var}.collect_schema()",
            f"_lookup_schema = {lookup_var}.collect_schema()",
            f"_names = [*_data_schema.names(), {target}]",
            f"_fr_key = {_q(_FIND_REPLACE_KEY)}",
            "while _fr_key in _names:",
            '    _fr_key = "_" + _fr_key',
            f"_fr_value = {_q(_FIND_REPLACE_VALUE)}",
            "while _fr_value in _names:",
            '    _fr_value = "_" + _fr_value',
            f"_fr_hit = {_q(_FIND_REPLACE_HIT)}",
            "while _fr_hit in _names:",
            '    _fr_hit = "_" + _fr_hit',
        ]
        if self.case_sensitive:
            lines += [
                "# Different types are compared as text",
                f"_cast = _data_schema[{column}] != _lookup_schema[{find}]",
                f"_data_key = pl.col({column}).cast(pl.String) if _cast else pl.col({column})",
                f"_find_key = pl.col({find}).cast(pl.String) if _cast else pl.col({find})",
            ]
        else:
            lines += [
                "# Case-insensitive: compare lowercase text",
                f"_data_key = pl.col({column}).cast(pl.String).str.to_lowercase()",
                f"_find_key = pl.col({find}).cast(pl.String).str.to_lowercase()",
            ]
        if self.unmatched == "keep":
            lines += [
                "# Unmatched rows keep their value; mixed types become text",
                "_new = pl.col(_fr_value)",
                f"_old = pl.col({column})",
                f"if _lookup_schema[{replace}] != _data_schema[{column}]:",
                "    _new = _new.cast(pl.String)",
                "    _old = _old.cast(pl.String)",
                "_result = pl.when(pl.col(_fr_hit)).then(_new).otherwise(_old)",
            ]
        else:
            lines.append("_result = pl.col(_fr_value)  # unmatched rows get null")
        lines += [
            "# First match wins: one lookup row per find value",
            "_table = (",
            f"    {lookup_var}.select(",
            "        _find_key.alias(_fr_key),",
            f"        pl.col({replace}).alias(_fr_value),",
            "        pl.lit(True).alias(_fr_hit),",
            "    )",
            '    .unique(subset=[_fr_key], keep="first", maintain_order=True)',
            ")",
            f"{output_var} = (",
            f"    {data_var}.with_columns(_data_key.alias(_fr_key))",
            '    .join(_table, on=_fr_key, how="left", nulls_equal=False, maintain_order="left")',
            f"    .with_columns(_result.alias({target}))",
            "    .drop(_fr_key, _fr_value, _fr_hit)",
            ")",
        ]
        return lines


BinMethod = Literal["equalWidth", "quantile", "breaks"]
BIN_METHODS: tuple[str, ...] = get_args(BinMethod)
BinOutput = Literal["number", "label"]
BIN_OUTPUTS: tuple[str, ...] = get_args(BinOutput)

# The most bins a Bin tool makes: count for equal width and quantile, break
# points + 1 for breaks.
BIN_MAX_BINS = 1000

# A struct field that holds the label while it is built (bin_intervals and
# bin_quantiles name their fields bin, left and right).
_BIN_LABEL_FIELD = "label"


def bin_break_text(value: int | float) -> str:
    """A break point as it appears in a label: 10 for an int, 2.5 for a float."""
    return repr(value)


def bin_break_labels(breaks: list[int | float], left_closed: bool) -> list[str]:
    """Labels of the len(breaks) + 1 bins that ``breaks`` make, lowest first.

    Right-closed (the default) bins read ``(-inf, a]``, ``(a, b]`` ... ``(z, inf]``;
    left-closed ones ``[-inf, a)``, ``[a, b)`` ... ``[z, inf)``. The open ends are
    written -inf and inf, as for equal width and quantile bins.
    """
    opening, closing = ("[", ")") if left_closed else ("(", "]")
    edges = ["-inf", *(bin_break_text(b) for b in breaks), "inf"]
    return [f"{opening}{lo}, {hi}{closing}" for lo, hi in pairwise(edges)]


def bin_normalize_breaks(breaks: list[int | float]) -> list[int] | list[float]:
    """Polars wants break points of one type: whole numbers stay ints unless a
    float is among them, then all are floats."""
    if any(isinstance(b, float) for b in breaks):
        return [float(b) for b in breaks]
    return [int(b) for b in breaks]


@dataclass
class BinOperation:
    """Add a column with the bin each row's ``column`` value falls in.

    - ``equalWidth``: ``count`` bins of equal width from the smallest to the
      largest value (``bin_intervals(count)``). The first and last bins are
      open-ended, so the smallest value is in bin 1 and the largest in bin
      ``count``. When every value is the same there is nothing to split and
      every row is in bin 1. NaN and infinite values of a float column are not
      on that range, so their bin is null.
    - ``quantile``: ``count`` tiles with about the same number of rows
      (``bin_quantiles(count)``). Equal values always share a tile, so with
      many repeated values some tiles are empty and the numbers in use can
      skip (only tiles 1 and 4, say). NaN gets a null tile.
    - ``breaks``: the given ascending break points make ``len(breaks) + 1``
      bins: values up to the first break are bin 1, values past the last are
      bin ``len(breaks) + 1``. NaN gets a null bin.

    Bins are right-closed, ``(a, b]``, unless ``left_closed``: ``[a, b)``.
    ``group_by`` computes equal width and quantile bins within each group
    (breaks are the same for every row). Nulls stay null. ``output`` is the
    1-based bin ``number`` (UInt32) or its interval ``label`` as text, such as
    ``(0, 10]``. Rows and their order are unchanged; the new column is added at
    the end.
    """

    column: str
    method: BinMethod = "equalWidth"
    count: int = 4
    breaks: list[int | float] = field(default_factory=list)
    group_by: list[str] = field(default_factory=list)
    output: BinOutput = "number"
    output_column: str = "Bin"
    left_closed: bool = False

    def _check(self) -> None:
        if self.method == "breaks":
            if not self.breaks:
                raise ToolError("Bin: enter at least one break point")
        elif not 1 <= self.count <= BIN_MAX_BINS:
            raise ToolError(f"Bin: the number of bins must be from 1 to {BIN_MAX_BINS}")

    def _closing(self) -> tuple[str, str]:
        return ("[", ")") if self.left_closed else ("(", "]")

    def _label_field(self) -> pl.Expr:
        """Label text from the bin, left and right fields (nulls at open ends)."""
        opening, closing = self._closing()
        text = pl.concat_str(
            [
                pl.lit(opening),
                pl.field("left").cast(pl.String).fill_null("-inf"),
                pl.lit(", "),
                pl.field("right").cast(pl.String).fill_null("inf"),
                pl.lit(closing),
            ]
        )
        return pl.when(pl.field("bin").is_not_null()).then(text).alias(_BIN_LABEL_FIELD)

    def _label_field_code(self) -> str:
        opening, closing = self._closing()
        return (
            'pl.when(pl.field("bin").is_not_null()).then(pl.concat_str(['
            f'pl.lit("{opening}"), pl.field("left").cast(pl.String).fill_null("-inf"), '
            'pl.lit(", "), pl.field("right").cast(pl.String).fill_null("inf"), '
            f'pl.lit("{closing}")])).alias({_q(_BIN_LABEL_FIELD)})'
        )

    def _source(self, schema: pl.Schema) -> pl.Expr:
        """The column, with NaN (and for equal width infinity) as null.

        Only float columns hold NaN or infinity; Decimal refuses the checks.
        """
        col = pl.col(self.column)
        if not schema[self.column].is_float():
            return col
        if self.method == "equalWidth":
            return pl.when(col.is_finite()).then(col)
        return col.fill_nan(None)

    def _source_code(self, input_var: str) -> list[str]:
        """Lines that define ``_bin_src``, as _source does."""
        clean = (
            "pl.when(_bin_src.is_finite()).then(_bin_src)"
            if self.method == "equalWidth"
            else "_bin_src.fill_nan(None)"
        )
        return [
            f"_bin_src = pl.col({_q(self.column)})",
            f"if {input_var}.collect_schema()[{_q(self.column)}].is_float():",
            f"    _bin_src = {clean}",
        ]

    def expr(self, schema: pl.Schema) -> pl.Expr:
        """The new column, named."""
        self._check()
        src = self._source(schema)
        right_closed = not self.left_closed

        if self.method == "breaks":
            breaks = bin_normalize_breaks(self.breaks)
            if self.output == "label":
                labels = bin_break_labels(self.breaks, self.left_closed)
                result = src.bin_intervals(
                    breaks, labels=labels, right_closed=right_closed
                ).cast(pl.String)
            else:
                result = src.bin_intervals(breaks, labels=False, right_closed=right_closed) + 1
            return result.alias(self.output_column)

        binner = src.bin_intervals if self.method == "equalWidth" else src.bin_quantiles
        if self.output == "label":
            binned = binner(
                self.count, labels=False, include_intervals=True, right_closed=right_closed
            )
            if self.group_by:
                binned = binned.over(self.group_by)
            result = binned.struct.with_fields(self._label_field()).struct.field(_BIN_LABEL_FIELD)
            return result.alias(self.output_column)

        index = binner(self.count, labels=False, right_closed=right_closed)
        if self.method == "equalWidth":
            # All values equal: bin_intervals puts them in the last bin when
            # left-closed; every row is bin 1 instead, either way.
            index = (
                pl.when((src.min() == src.max()) & src.is_not_null())
                .then(pl.lit(0, dtype=pl.UInt32))
                .otherwise(index)
            )
        if self.group_by:
            index = index.over(self.group_by)
        return (index + 1).alias(self.output_column)

    def execute(self, lf: pl.LazyFrame) -> pl.LazyFrame:
        """Add the bin column, keeping the plan lazy."""
        return lf.with_columns(self.expr(lf.collect_schema()))

    def to_code(self, input_var: str, output_var: str) -> list[str]:
        """Generate Python code for the bin column."""
        self._check()
        right_closed = not self.left_closed
        out = _q(self.output_column)
        lines = self._source_code(input_var)

        if self.method == "breaks":
            breaks = repr(bin_normalize_breaks(self.breaks))
            if self.output == "label":
                labels = repr(bin_break_labels(self.breaks, self.left_closed))
                expr = (
                    f"_bin_src.bin_intervals({breaks}, labels={labels}, "
                    f"right_closed={right_closed}).cast(pl.String)"
                )
            else:
                expr = (
                    f"(_bin_src.bin_intervals({breaks}, labels=False, "
                    f"right_closed={right_closed}) + 1)"
                )
            lines.append(f"{output_var} = {input_var}.with_columns({expr}.alias({out}))")
            return lines

        binner = (
            "_bin_src.bin_intervals" if self.method == "equalWidth" else "_bin_src.bin_quantiles"
        )
        over = ""
        if self.group_by:
            over = f".over([{', '.join(_q(c) for c in self.group_by)}])"

        if self.output == "label":
            lines.extend(
                [
                    f"_bin = {binner}({self.count}, labels=False, include_intervals=True, "
                    f"right_closed={right_closed}){over}",
                    f"_bin = _bin.struct.with_fields({self._label_field_code()})",
                    f"{output_var} = {input_var}.with_columns("
                    f"_bin.struct.field({_q(_BIN_LABEL_FIELD)}).alias({out}))",
                ]
            )
            return lines

        lines.append(f"_bin = {binner}({self.count}, labels=False, right_closed={right_closed})")
        if self.method == "equalWidth":
            lines.extend(
                [
                    "_bin = (",
                    "    pl.when((_bin_src.min() == _bin_src.max()) & _bin_src.is_not_null())",
                    "    .then(pl.lit(0, dtype=pl.UInt32))",
                    "    .otherwise(_bin)",
                    ")",
                ]
            )
        lines.append(f"{output_var} = {input_var}.with_columns((_bin{over} + 1).alias({out}))")
        return lines


GenerateRowsKind = Literal["number", "date", "datetime"]
GENERATE_ROWS_KINDS: tuple[str, ...] = get_args(GenerateRowsKind)


@dataclass
class GenerateRowsOperation:
    """One column of evenly spaced values, built from range expressions.

    The values are checked and the row count is worked out by the Generate
    Rows tool before this operation is made, so it never builds more rows
    than the tool allows.

    Numbers: ``count`` values ``start + i * step`` for ``i`` from 0, over an
    integer range, so floats do not drift by repeated addition. With
    ``integer`` they are Int64, otherwise Float64. ``last`` (floats only) is
    the end value, used for the last row when the sequence lands on the end
    so that row is exactly the end rather than ``start + i * step`` rounded.
    The integer range is made once, as the column, and the values are worked
    out from it in a second step (a range used twice in one expression fails
    in a streaming sink).

    Dates and datetimes: ``pl.date_range`` or ``pl.datetime_range`` (time
    unit ``us``, no time zone) from ``start`` to ``end``, both included, every
    ``interval`` (Polars duration text, already checked against an allowlist).
    """

    kind: GenerateRowsKind
    column: str
    count: int = 0
    start: Any = None
    end: Any = None
    step: int | float = 1
    integer: bool = True
    last: float | None = None
    interval: str = "1d"

    def _value_expr(self) -> pl.Expr:
        """Numbers: the value worked out from the index in the column."""
        index = pl.col(self.column)
        if self.integer:
            result: pl.Expr = index * int(self.step) + int(self.start)
            return result
        value = pl.lit(float(self.start), dtype=pl.Float64) + index.cast(pl.Float64) * float(
            self.step
        )
        if self.last is None:
            return value
        return (
            pl.when(index == self.count - 1)
            .then(pl.lit(self.last, dtype=pl.Float64))
            .otherwise(value)
        )

    def execute(self) -> pl.LazyFrame:
        """The generated rows as a LazyFrame (nothing is built until collected)."""
        if self.kind == "number":
            index = pl.int_range(0, self.count, dtype=pl.Int64).alias(self.column)
            return pl.LazyFrame().select(index).select(self._value_expr().alias(self.column))
        if self.kind == "date":
            expr = pl.date_range(self.start, self.end, self.interval, closed="both")
        else:
            expr = pl.datetime_range(
                self.start, self.end, self.interval, closed="both", time_unit="us"
            )
        return pl.LazyFrame().select(expr.alias(self.column))

    def _value_code(self) -> str:
        index = f"pl.col({_q(self.column)})"
        if self.integer:
            return f"{index} * {self.step!r} + {self.start!r}"
        value = (
            f"pl.lit({float(self.start)!r}, dtype=pl.Float64) + "
            f"{index}.cast(pl.Float64) * {float(self.step)!r}"
        )
        if self.last is None:
            return f"({value})"
        return (
            f"pl.when({index} == {self.count - 1})"
            f".then(pl.lit({self.last!r}, dtype=pl.Float64))"
            f".otherwise({value})"
        )

    def _range_code(self) -> str:
        if self.kind == "date":
            start = f"pl.date({self.start.year}, {self.start.month}, {self.start.day})"
            end = f"pl.date({self.end.year}, {self.end.month}, {self.end.day})"
            return f'pl.date_range({start}, {end}, {_q(self.interval)}, closed="both")'

        def moment(value: Any) -> str:
            return (
                f"pl.datetime({value.year}, {value.month}, {value.day}, "
                f'{value.hour}, {value.minute}, {value.second}, time_unit="us")'
            )

        return (
            f"pl.datetime_range({moment(self.start)}, {moment(self.end)}, "
            f'{_q(self.interval)}, closed="both", time_unit="us")'
        )

    def to_code(self, output_var: str) -> list[str]:
        """Generate Python code that builds the same rows."""
        name = _q(self.column)
        if self.kind == "number":
            return [
                f"{output_var} = (",
                "    pl.LazyFrame()",
                f"    .select(pl.int_range(0, {self.count}, dtype=pl.Int64).alias({name}))",
                f"    .select(({self._value_code()}).alias({name}))",
                ")",
            ]
        return [
            f"{output_var} = pl.LazyFrame().select(",
            f"    {self._range_code()}.alias({name})",
            ")",
        ]


JsonFieldType = Literal["string", "integer", "float", "boolean", "json"]
JSON_FIELD_TYPES: tuple[str, ...] = get_args(JsonFieldType)

# A path segment is a key made of ASCII letters, digits, underscores and
# hyphens, or (all digits) an array index. Nothing else ever reaches the
# JSONPath given to Polars, so no quote, bracket, wildcard, filter or "$" can.
_JSON_SEGMENT = re.compile(r"[A-Za-z0-9_-]+", re.ASCII)
_JSON_INDEX = re.compile(r"[0-9]+", re.ASCII)
JSON_PATH_MAX_LENGTH = 500
JSON_INDEX_MAX_DIGITS = 9


def json_path_error(path: object) -> str | None:
    """Why ``path`` is not a valid dotted field path, or None when it is."""
    if not isinstance(path, str) or path == "":
        return "enter a field path, such as address.city"
    if len(path) > JSON_PATH_MAX_LENGTH:
        return f"the path is longer than {JSON_PATH_MAX_LENGTH} characters"
    for segment in path.split("."):
        if segment == "":
            return (
                f"'{path}' has an empty part. Separate keys with single dots, with no dot at "
                "the start or end"
            )
        if not _JSON_SEGMENT.fullmatch(segment):
            return (
                f"'{path}' can only use letters, digits, underscores, hyphens and dots "
                "(for example items.0.price)"
            )
        if _JSON_INDEX.fullmatch(segment) and len(segment) > JSON_INDEX_MAX_DIGITS:
            return f"'{path}' has an array index longer than {JSON_INDEX_MAX_DIGITS} digits"
    return None


def json_path_query(path: str) -> str:
    """The JSONPath for a dotted field path checked by ``json_path_error``.

    Keys become ``['key']`` and digit-only segments become ``[index]``.
    """
    error = json_path_error(path)
    if error is not None:
        raise ToolError(f"JSON Parse: {error}")
    parts = []
    for segment in path.split("."):
        if _JSON_INDEX.fullmatch(segment):
            parts.append(f"[{int(segment)}]")
        else:
            parts.append(f"['{segment}']")
    return "$" + "".join(parts)


def json_default_name(path: str) -> str:
    """The output column name for a field with no name: dots become underscores."""
    return path.replace(".", "_")


@dataclass
class JsonField:
    """One value to pull out of the JSON text."""

    path: str
    name: str
    type: JsonFieldType = "string"


_JSON_CASTS: dict[str, tuple[pl.DataType, str]] = {
    "integer": (pl.Int64(), "pl.Int64"),
    "float": (pl.Float64(), "pl.Float64"),
}


@dataclass
class JsonParseOperation:
    """Pull fields out of a String column of JSON text into new columns.

    Each field is ``str.json_path_match`` with a JSONPath built from its
    checked dotted path, so the value comes back as text: objects and arrays
    as JSON text, strings without their quotes. It is then cast:
    ``integer`` (Int64) and ``float`` (Float64) with ``strict=False``, so text
    that is not such a number becomes null; ``boolean`` is true for the text
    ``true``, false for ``false`` and null otherwise; ``string`` and ``json``
    keep the text. Invalid JSON, a missing key or index and a JSON null all
    give null for that row; json_path_match never fails on a row. New columns
    are placed after the JSON column, or in its place when ``keep_original``
    is false.
    """

    column: str
    fields: list[JsonField]
    keep_original: bool = True

    def output_names(self) -> list[str]:
        return [f.name for f in self.fields]

    def _field_expr(self, json_field: JsonField) -> pl.Expr:
        matched = pl.col(self.column).str.json_path_match(json_path_query(json_field.path))
        if json_field.type in _JSON_CASTS:
            matched = matched.cast(_JSON_CASTS[json_field.type][0], strict=False)
        elif json_field.type == "boolean":
            matched = pl.when(matched == "true").then(True).when(matched == "false").then(False)
        return matched.alias(json_field.name)

    def _field_code(self, json_field: JsonField) -> str:
        matched = f"_json.str.json_path_match({_q(json_path_query(json_field.path))})"
        if json_field.type in _JSON_CASTS:
            matched += f".cast({_JSON_CASTS[json_field.type][1]}, strict=False)"
        elif json_field.type == "boolean":
            matched = (
                f'pl.when({matched} == "true").then(True).when({matched} == "false").then(False)'
            )
        return f"{matched}.alias({_q(json_field.name)})"

    def field_exprs(self) -> list[pl.Expr]:
        """The new columns, in order."""
        return [self._field_expr(f) for f in self.fields]

    def execute(self, lf: pl.LazyFrame) -> pl.LazyFrame:
        """Add the field columns, keeping the plan lazy."""
        names = lf.collect_schema().names()
        pos = names.index(self.column)
        selection: list[pl.Expr] = [pl.col(c) for c in names[:pos]]
        if self.keep_original:
            selection.append(pl.col(self.column))
        selection.extend(self.field_exprs())
        selection.extend(pl.col(c) for c in names[pos + 1 :])
        return lf.select(selection)

    def to_code(self, input_var: str, output_var: str) -> list[str]:
        """Generate Python code for the parse."""
        col = _q(self.column)
        keep = [f"    + [pl.col({col})]"] if self.keep_original else []
        return [
            f"_json = pl.col({col})",
            "_json_fields = [",
            *(f"    {self._field_code(f)}," for f in self.fields),
            "]",
            f"_names = {input_var}.collect_schema().names()",
            f"_pos = _names.index({col})",
            f"{output_var} = {input_var}.select(",
            "    [pl.col(c) for c in _names[:_pos]]",
            *keep,
            "    + _json_fields",
            "    + [pl.col(c) for c in _names[_pos + 1 :]]",
            ")",
        ]


NearestJoinDirection = Literal["backward", "forward", "nearest"]
NEAREST_JOIN_DIRECTIONS: tuple[str, ...] = get_args(NearestJoinDirection)

# A duration tolerance is one or more parts, each a whole number (at most nine
# digits) and a unit: w (weeks), d (days), h (hours), m (minutes), s
# (seconds), ms (milliseconds) or us (microseconds). "15m", "2d", "1h30m".
# Only text that matches this pattern in full is passed to Polars.
NEAREST_JOIN_DURATION_PATTERN = re.compile(r"(?:[0-9]{1,9}(?:ms|us|w|d|h|m|s))+")
_NEAREST_JOIN_DURATION_PART = re.compile(r"([0-9]{1,9})(ms|us|w|d|h|m|s)")
_NEAREST_JOIN_UNIT_MICROSECONDS = {
    "w": 7 * 86_400_000_000,
    "d": 86_400_000_000,
    "h": 3_600_000_000,
    "m": 60_000_000,
    "s": 1_000_000,
    "ms": 1_000,
    "us": 1,
}
# The largest duration tolerance. Nanosecond date-times cannot hold much more
# than 106,751 days, so a longer one could overflow inside Polars.
NEAREST_JOIN_MAX_TOLERANCE_DAYS = 100_000

# Names of the temporary columns: the left row number (to put the rows back in
# their input order), the key both sides are compared on, and the right row
# number (to choose between right rows with the same key).
_NEAREST_JOIN_ROW = "__nearest_row"
_NEAREST_JOIN_KEY = "__nearest_key"
_NEAREST_JOIN_RIGHT_ROW = "__nearest_right_row"


def nearest_duration_microseconds(text: str) -> int | None:
    """The length of a duration tolerance in microseconds, or None when the
    text is not one (see ``NEAREST_JOIN_DURATION_PATTERN``)."""
    if not isinstance(text, str) or NEAREST_JOIN_DURATION_PATTERN.fullmatch(text) is None:
        return None
    return sum(
        int(number) * _NEAREST_JOIN_UNIT_MICROSECONDS[unit]
        for number, unit in _NEAREST_JOIN_DURATION_PART.findall(text)
    )


def nearest_key_type(left: pl.DataType, right: pl.DataType) -> pl.DataType | None:
    """The type both key columns are compared as, or None to compare them as
    they are.

    Polars matches two whole-number types itself. A float or decimal with any
    other number type is compared as Float64 (Polars refuses the mix, and its
    tolerance does not work on Decimal). Two date-times or two durations with
    different time units are compared at the finer unit. Other pairs are
    refused by the tool before this is used.
    """
    if isinstance(left, pl.Decimal) or isinstance(right, pl.Decimal):
        return pl.Float64()
    if left == right or (left.is_integer() and right.is_integer()):
        return None
    if left.is_numeric() and right.is_numeric():
        return pl.Float64()
    if isinstance(left, pl.Datetime) and isinstance(right, pl.Datetime):
        return pl.Datetime(_finer_unit(left.time_unit, right.time_unit), left.time_zone)
    if isinstance(left, pl.Duration) and isinstance(right, pl.Duration):
        return pl.Duration(_finer_unit(left.time_unit, right.time_unit))
    return None


def _finer_unit(a: str, b: str) -> Literal["ns", "us", "ms"]:
    order: list[Literal["ns", "us", "ms"]] = ["ns", "us", "ms"]
    return min((u for u in order if u in (a, b)), key=order.index)


# The same rule as nearest_key_type, for exported code (_lt and _rt are the
# left and right key types).
_NEAREST_KEY_TYPE_CODE = [
    "_units = ['ns', 'us', 'ms']",
    "if isinstance(_lt, pl.Decimal) or isinstance(_rt, pl.Decimal):",
    "    _kt = pl.Float64()",
    "elif _lt == _rt or (_lt.is_integer() and _rt.is_integer()):",
    "    _kt = None",
    "elif _lt.is_numeric() and _rt.is_numeric():",
    "    _kt = pl.Float64()",
    "elif isinstance(_lt, pl.Datetime) and isinstance(_rt, pl.Datetime):",
    "    _kt = pl.Datetime(min(_lt.time_unit, _rt.time_unit, key=_units.index), _lt.time_zone)",
    "elif isinstance(_lt, pl.Duration) and isinstance(_rt, pl.Duration):",
    "    _kt = pl.Duration(min(_lt.time_unit, _rt.time_unit, key=_units.index))",
    "else:",
    "    _kt = None",
]


def nearest_join_helper_names(
    left_names: list[str], right_names: list[str], suffix: str
) -> tuple[str, str, str]:
    """Names for the row, key and right row helper columns that no input
    column, and no suffixed right column, has."""
    taken = [*left_names, *right_names, *(c + suffix for c in right_names)]
    row = _free_name(_NEAREST_JOIN_ROW, taken)
    key = _free_name(_NEAREST_JOIN_KEY, [*taken, row])
    right_row = _free_name(_NEAREST_JOIN_RIGHT_ROW, [*taken, row, key])
    return row, key, right_row


@dataclass
class NearestJoinOperation:
    """Match each left row to the nearest right row on an ordered key.

    For each left row, the right rows with the same ``by_left``/``by_right``
    values are searched for the one whose ``right_on`` key is nearest to the
    left row's ``left_on`` key:

    - ``backward``: the last right key at or before the left key
    - ``forward``: the first right key at or after the left key
    - ``nearest``: the closest right key either way; when an earlier and a
      later key are equally close, the later one

    ``allow_exact_matches`` False makes "at or before"/"at or after" strict.
    ``tolerance`` limits how far the keys may be apart: a number for number
    keys, a duration text such as "1h" for date, date-time and duration keys.

    When several right rows have the matched key, the first of them in the
    right input's order is used. Right rows with a null key or a null match
    value never match; a left row with one gets nulls.

    Every left row appears once, in its input order, with its columns first;
    then the right columns except ``by_right`` (they equal the left ones),
    ``right_suffix`` added to a name the left side already has. The right key
    column is kept, so the matched key can be seen. A left row with no match
    has nulls in the right columns.
    """

    left_on: str
    right_on: str
    by_left: list[str] = field(default_factory=list)
    by_right: list[str] = field(default_factory=list)
    direction: NearestJoinDirection = "backward"
    tolerance: int | float | str | None = None
    allow_exact_matches: bool = True
    right_suffix: str = "_right"

    def execute(self, left: pl.LazyFrame, right: pl.LazyFrame) -> pl.LazyFrame:
        """Join, keeping the plan lazy."""
        left_schema = left.collect_schema()
        right_schema = right.collect_schema()
        row, key, right_row = nearest_join_helper_names(
            left_schema.names(), right_schema.names(), self.right_suffix
        )

        key_type = nearest_key_type(left_schema[self.left_on], right_schema[self.right_on])
        left_key = pl.col(self.left_on)
        right_key = pl.col(self.right_on)
        if key_type is not None:
            left_key = left_key.cast(key_type)
            right_key = right_key.cast(key_type)

        # Match values of two different whole-number types: a right value the
        # left type cannot hold becomes null, and so matches nothing.
        right_by = [
            pl.col(r).cast(left_schema[lc], strict=False)
            for lc, r in zip(self.by_left, self.by_right, strict=True)
            if left_schema[lc] != right_schema[r]
        ]

        # Rows with the same key are put last-in-input-order first, except for
        # forward, so the row Polars picks (the last for backward and nearest,
        # the first for forward) is the first one in the right input.
        right_sorted = (
            right.with_row_index(right_row)
            .with_columns(right_key.alias(key), *right_by)
            .drop_nulls([key, *self.by_right])
            .sort([key, right_row], descending=[False, self.direction != "forward"])
            .drop(right_row)
        )
        left_sorted = left.with_row_index(row).with_columns(left_key.alias(key)).sort(key)

        joined = left_sorted.join_asof(
            right_sorted,
            on=key,
            by_left=self.by_left or None,
            by_right=self.by_right or None,
            strategy=self.direction,
            suffix=self.right_suffix,
            tolerance=self.tolerance,
            allow_exact_matches=self.allow_exact_matches,
            coalesce=True,
            # Both sides were just sorted. Polars cannot check the order within
            # by groups and warns when asked to.
            check_sortedness=not self.by_left,
        )
        return joined.sort(row).drop(row, key)

    def to_code(self, left_var: str, right_var: str, output_var: str) -> list[str]:
        """Generate Python code for the join."""
        by_left = "[" + ", ".join(_q(c) for c in self.by_left) + "]"
        by_right = "[" + ", ".join(_q(c) for c in self.by_right) + "]"
        suffix = _q(self.right_suffix)
        lines = [
            f"_ls = {left_var}.collect_schema()",
            f"_rs = {right_var}.collect_schema()",
            f"_taken = [*_ls.names(), *_rs.names(), *(c + {suffix} for c in _rs.names())]",
            f"_row = {_q(_NEAREST_JOIN_ROW)}",
            "while _row in _taken:",
            '    _row = "_" + _row',
            f"_key = {_q(_NEAREST_JOIN_KEY)}",
            "while _key in _taken + [_row]:",
            '    _key = "_" + _key',
            f"_rrow = {_q(_NEAREST_JOIN_RIGHT_ROW)}",
            "while _rrow in _taken + [_row, _key]:",
            '    _rrow = "_" + _rrow',
            f"_lt, _rt = _ls[{_q(self.left_on)}], _rs[{_q(self.right_on)}]",
            *_NEAREST_KEY_TYPE_CODE,
            f"_lkey = pl.col({_q(self.left_on)})",
            f"_rkey = pl.col({_q(self.right_on)})",
            "if _kt is not None:",
            "    _lkey, _rkey = _lkey.cast(_kt), _rkey.cast(_kt)",
            "_right_by = [",
            "    pl.col(r).cast(_ls[c], strict=False)",
            f"    for c, r in zip({by_left}, {by_right})",
            "    if _ls[c] != _rs[r]",
            "]",
            f"{output_var} = (",
            f"    {left_var}.with_row_index(_row)",
            "    .with_columns(_lkey.alias(_key))",
            "    .sort(_key)",
            "    .join_asof(",
            f"        {right_var}.with_row_index(_rrow)",
            "        .with_columns(_rkey.alias(_key), *_right_by)",
            f"        .drop_nulls([_key, *{by_right}])",
            f"        .sort([_key, _rrow], descending=[False, {self.direction != 'forward'}])",
            "        .drop(_rrow),",
            "        on=_key,",
            f"        by_left={by_left if self.by_left else None},",
            f"        by_right={by_right if self.by_right else None},",
            f"        strategy={_q(self.direction)},",
            f"        suffix={suffix},",
            f"        tolerance={self._tolerance_code()},",
            f"        allow_exact_matches={self.allow_exact_matches},",
            "        coalesce=True,",
            f"        check_sortedness={not self.by_left},",
            "    )",
            "    .sort(_row)",
            "    .drop(_row, _key)",
            ")",
        ]
        return lines

    def _tolerance_code(self) -> str:
        if isinstance(self.tolerance, str):
            return _q(self.tolerance)
        return repr(self.tolerance)
