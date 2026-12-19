"""Workflow executor - orchestrates tool execution"""

import asyncio
import logging
import time
from collections.abc import Collection
from pathlib import Path
from typing import Any

import polars as pl

from app.config import settings
from app.domain.execution.cache_manager import CacheManager
from app.domain.execution.cancellation import (
    RunCancelledError,
    check_cancelled,
    collect_cancellable,
)
from app.domain.execution.planner import ExecutionPlan, ExecutionPlanner
from app.domain.models.common import DataSchema
from app.domain.models.workflow import Tool, Workflow
from app.domain.profiling.profiler import ColumnProfiler, ProfileMetrics
from app.domain.tools.registry import ToolRegistry
from app.utils.errors import (
    ExecutionError,
    ExecutionTimeoutError,
    ToolError,
    ToolRuntimeError,
    ValidationError,
)
from app.utils.type_mapping import dataframe_to_dict_list, schema_from_polars

logger = logging.getLogger(__name__)


class WorkflowExecutor:
    """
    Execute workflows by running tools in dependency order.

    Stores intermediate LazyFrames in memory and passes them between tools.
    Delegates caching decisions to CacheManager and execution planning to
    ExecutionPlanner.
    """

    def __init__(self) -> None:
        self.results: dict[str, dict[str, pl.LazyFrame]] = {}
        self.archive_dir: Path | None = None
        self._default_engine: str = "core/polars"
        # Lock guards self.results during parallel execution levels.
        # Asyncio is single-threaded so dict ops are atomic in practice,
        # but the lock makes the contract explicit and future-proof.
        self._results_lock = asyncio.Lock()

    async def execute_workflow(
        self,
        workflow: Workflow,
        target_tool_id: str | None = None,
        preview_limit: int | None = None,
        force_refresh: bool = False,
        *,
        preview_only: bool = False,
    ) -> dict[str, Any]:
        """
        Execute entire workflow or up to a specific tool.

        Args:
            workflow: Workflow to execute
            target_tool_id: Optional tool ID to stop at
            preview_limit: Optional row limit for preview results
            force_refresh: If True, clears cache before execution
            preview_only: Skip Output tools so previews cannot write destinations.

        Returns:
            Dict with execution results, schemas, and metrics
        """
        start_time = time.time()
        execution_log = self._create_execution_log(target_tool_id, preview_limit, force_refresh)

        # Store default engine for tool resolution
        self._default_engine = workflow.meta.default_engine

        # Initialize archive if enabled
        self._init_archive(workflow, execution_log)

        # Initialize cache manager
        cache_mgr = CacheManager(workflow.meta.workflow_id, force_refresh)
        if force_refresh and cache_mgr.is_enabled:
            execution_log["cache_cleared"] = True

        try:
            # Structural validation covers the whole graph; per-tool config
            # validation then covers only the tools that will actually run, so an
            # unrelated broken branch cannot block a partial execution.
            planner = ExecutionPlanner(workflow)
            validation_errors = planner.validate()
            if validation_errors:
                return self._handle_validation_failure(execution_log, validation_errors, start_time)

            plan = planner.create_plan(target_tool_id)
            if not plan.execution_order:
                raise ValidationError("Workflow contains no tools")
            final_tool_id = target_tool_id or plan.execution_order[-1]
            skipped_outputs = [
                tool_id for tool_id in plan
                if preview_only and plan.get_tool(tool_id).type.rsplit("::", 1)[-1] == "Output"
            ]
            if preview_only:
                plan = self._without_outputs(plan)
            config_errors = await self._tool_config_errors(workflow, tool_ids=plan.execution_order)
            if config_errors:
                return self._handle_validation_failure(
                    execution_log,
                    [_format_config_error(*error) for error in config_errors],
                    start_time,
                    tool_id=config_errors[0][0],
                )
            config_warnings = self._unknown_config_key_warnings(
                workflow, tool_ids=plan.execution_order
            )
            for warning in config_warnings:
                logger.warning("Tool config: %s", warning)
            if config_warnings:
                execution_log["config_warnings"] = config_warnings

            execution_log["execution_order"] = list(plan.execution_order)
            execution_log["tool_count"] = len(plan)

            tool_logs, cache_hits = await self._run_plan(plan, cache_mgr)
            execution_log["tool_executions"] = tool_logs
            execution_log["cache_hits"] = cache_hits
            execution_log["skipped_outputs"] = skipped_outputs
            async with self._results_lock:
                for tool_id in skipped_outputs:
                    self.results[tool_id] = {}

            # Format results. Collecting runs the lazy plans, so a mistake in
            # any tool can surface here: name the tool to blame.
            try:
                result = await self._format_results(final_tool_id, preview_limit)
            except pl.exceptions.PolarsError as e:
                raise self._runtime_failure(e, plan, plan.get_tool(final_tool_id)) from e
            if config_warnings:
                result["config_warnings"] = config_warnings

            execution_log["status"] = "completed"
            execution_log["result_summary"] = {
                "tool_id": result["tool_id"],
                "output_count": len(result["outputs"]),
            }
            self._save_execution_log(execution_log, start_time)
            return result

        except Exception as e:
            # Stable error id for log/response correlation. Re-raise after
            # logging so the caller can map this to an HTTPException carrying
            # the same id.
            if isinstance(e, ExecutionError):
                error_id = e.error_id
            else:
                import uuid as _uuid

                error_id = _uuid.uuid4().hex
            if isinstance(e, RunCancelledError):
                execution_log["status"] = "stopped"
            elif isinstance(e, ExecutionTimeoutError):
                execution_log["status"] = "timed_out"
                execution_log["timeout_seconds"] = settings.max_execution_time_seconds
            else:
                execution_log["status"] = "failed"
            execution_log["error"] = str(e)
            execution_log["error_type"] = type(e).__name__
            execution_log["error_id"] = error_id
            if isinstance(e, RunCancelledError):
                # Stopping a run on request is not a failure.
                logger.info("workflow execution stopped", extra={"error_id": error_id})
            else:
                logger.error(
                    "workflow execution failed",
                    exc_info=True,
                    extra={"error_id": error_id, "error_type": type(e).__name__},
                )
            self._save_execution_log(execution_log, start_time)
            raise

    async def execute_single_tool(
        self,
        workflow: Workflow,
        tool_id: str,
        socket_id: str,
        preview_limit: int | None = None,
        force_refresh: bool = False,
    ) -> dict[str, Any]:
        """Execute a single tool and its dependencies."""
        result = await self.execute_workflow(
            workflow,
            target_tool_id=tool_id,
            preview_limit=preview_limit,
            force_refresh=force_refresh,
            preview_only=True,
        )

        socket_key = str(socket_id)
        if socket_key not in result.get("outputs", {}):
            raise ExecutionError(f"Socket {socket_id} not found in tool {tool_id} outputs")

        socket_output = result["outputs"][socket_key]
        return {
            "tool_id": tool_id,
            "socket_id": socket_id,
            "data_schema": socket_output.get("data_schema"),
            "data": socket_output.get("data"),
            "row_count": socket_output.get("row_count"),
        }

    async def preview_all_tools(
        self,
        workflow: Workflow,
        preview_limit: int = 100,
        force_refresh: bool = False,
    ) -> dict[str, Any]:
        """Return tool previews without executing Output writers."""
        await self.execute_workflow(
            workflow, preview_limit=preview_limit, force_refresh=force_refresh,
            preview_only=True,
        )

        all_results = {}
        for tool_id, tool_outputs in self.results.items():
            outputs = {}
            for socket_id, lf in tool_outputs.items():
                df = await collect_cancellable(lf.head(preview_limit))
                outputs[str(socket_id)] = {
                    "data_schema": schema_from_polars(df),
                    "data": dataframe_to_dict_list(df),
                    "row_count": len(df),
                }
            all_results[tool_id] = {"outputs": outputs}

        return {"tools": all_results}

    async def _run_upstream(
        self,
        workflow: Workflow,
        tool_id: str,
        include_target: bool = False,
    ) -> ExecutionPlan:
        """Execute what feeds ``tool_id`` (and optionally the tool itself).

        Shared by the schema, metadata and profile paths so they run under the
        same execution budget, parallelism and result locking as a full
        workflow run. Only the target's ancestors run; unrelated branches are
        skipped.

        Returns the plan including the target, so callers can read its inputs.
        """
        self._default_engine = workflow.meta.default_engine
        plan = ExecutionPlanner(workflow).create_plan(tool_id)
        to_run = plan if include_target else plan.without_tool(tool_id)
        await self._run_plan(self._without_outputs(to_run), CacheManager(workflow.meta.workflow_id))
        return plan

    @staticmethod
    def _without_outputs(plan: ExecutionPlan) -> ExecutionPlan:
        """Exclude file writers from every preview/schema/profile execution path."""
        for tool_id in plan.execution_order:
            if plan.get_tool(tool_id).type.rsplit("::", 1)[-1] == "Output":
                plan = plan.without_tool(tool_id)
        return plan

    async def get_tool_schema(
        self,
        workflow: Workflow,
        tool_id: str,
        socket_id: str,
    ) -> dict[str, Any]:
        """Get output schema for a tool without full execution."""
        tool = self._get_tool(workflow, tool_id)
        engine = workflow.get_engine_for_tool(tool)
        tool_impl = ToolRegistry.get(tool.type, engine=engine)

        # Execute upstream tools to get input schemas
        plan = await self._run_upstream(workflow, tool_id)

        # Get input schemas for target tool
        input_schemas = self._build_input_schemas(tool_id, plan)
        output_schemas = await tool_impl.get_output_schema(tool.config, input_schemas)

        socket_key = str(socket_id)
        if socket_key not in output_schemas:
            raise ExecutionError(f"Socket {socket_id} not found in tool {tool_id} output schemas")

        return {
            "tool_id": tool_id,
            "socket_id": socket_id,
            "data_schema": output_schemas[socket_key],
        }

    async def get_tool_io_schemas(
        self,
        workflow: Workflow,
        tool_id: str,
    ) -> dict[str, Any]:
        """The columns on each input and output socket of a tool.

        Runs the tool and its upstream tools (never Output writers) and reads
        the schemas of the resulting lazy frames, so no rows are collected.

        Returns ``{"inputs": {socket: [(source_tool, source_socket, DataSchema)]},
        "outputs": {socket: DataSchema}}``. An Output tool has no outputs.
        """
        self._get_tool(workflow, tool_id)
        plan = await self._run_upstream(workflow, tool_id, include_target=True)
        inputs: dict[str, list[tuple[str, str, DataSchema]]] = {}
        for socket_id, sources in plan.get_inputs(tool_id).items():
            inputs[socket_id] = [
                (src_tool, src_socket, schema_from_polars(self.results[src_tool][src_socket]))
                for src_tool, src_socket in sources
                if src_socket in self.results.get(src_tool, {})
            ]
        outputs = {
            str(socket_id): schema_from_polars(lf)
            for socket_id, lf in self.results.get(tool_id, {}).items()
        }
        return {"inputs": inputs, "outputs": outputs}

    async def get_tool_metadata(
        self,
        workflow: Workflow,
        tool_id: str,
        socket_id: str | None = None,
    ) -> dict[str, Any]:
        """Get metadata for a tool for autocomplete suggestions."""
        plan = await self._run_upstream(workflow, tool_id)

        # Get input schemas grouped by socket
        tool_inputs = plan.get_inputs(tool_id)
        if socket_id:
            sockets_to_process = {socket_id: tool_inputs.get(socket_id, [])}
        else:
            sockets_to_process = tool_inputs

        inputs_metadata: dict[str, list[dict[str, Any]]] = {}
        for sid, source_list in sockets_to_process.items():
            socket_columns = []
            for source_tool_id, source_socket_id in source_list:
                if source_tool_id in self.results:
                    lf = self.results[source_tool_id][source_socket_id]
                    schema = schema_from_polars(lf)
                    for col in schema.columns:
                        col_info = {
                            "name": col.name,
                            "dtype": col.dtype.value,
                            "nullable": col.nullable,
                        }
                        if col_info not in socket_columns:
                            socket_columns.append(col_info)
            inputs_metadata[sid] = socket_columns

        return {
            "tool_id": tool_id,
            "socket_id": socket_id,
            "columns": inputs_metadata.get(socket_id, []) if socket_id else None,
            "inputs": inputs_metadata,
        }

    async def profile_columns(
        self,
        workflow: Workflow,
        tool_id: str,
        socket_id: str,
        columns: list[str] | None = None,
        metrics: list[str] | None = None,
        row_limit: int | None = None,
    ) -> dict[str, Any]:
        """
        Profile columns for data quality and statistics.

        Executes the tool and profiles at most max_profile_rows from its
        output socket. The response identifies when statistics are sampled.

        Note: The frontend always sends output socket IDs. For input sockets,
        the frontend traces back to the upstream tool's output socket before
        calling this endpoint.

        Args:
            workflow: Workflow containing the tool
            tool_id: Tool to execute and profile
            socket_id: Output socket ID to profile
            columns: Specific columns to profile (None = all columns)
            metrics: Specific metrics to compute (None = all metrics)
            row_limit: Profile at most this many rows (never more than
                max_profile_rows; None = max_profile_rows)

        Returns:
            Dictionary with column profiles and metadata
        """
        timeout_s = settings.max_execution_time_seconds
        budget = (
            float(timeout_s)
            if isinstance(timeout_s, (int, float))
            and not isinstance(timeout_s, bool) and timeout_s > 0
            else None
        )
        try:
            async with asyncio.timeout(budget):
                return await self._profile_columns(
                    workflow, tool_id, socket_id, columns, metrics, row_limit
                )
        except TimeoutError as exc:
            raise ExecutionTimeoutError(f"Column profiling exceeded {timeout_s}s budget") from exc

    async def _profile_columns(
        self,
        workflow: Workflow,
        tool_id: str,
        socket_id: str,
        columns: list[str] | None,
        metrics: list[str] | None,
        row_limit: int | None = None,
    ) -> dict[str, Any]:
        # Execute the target and everything upstream of it.
        await self._run_upstream(workflow, tool_id, include_target=True)

        # Get the LazyFrame from the tool's output socket
        if tool_id not in self.results:
            raise ExecutionError(f"Tool {tool_id} has not been executed")
        if socket_id not in self.results[tool_id]:
            raise ExecutionError(
                f"Socket {socket_id} not found in tool {tool_id} outputs. "
                f"Available sockets: {list(self.results[tool_id].keys())}"
            )

        lf = self.results[tool_id][socket_id]

        # Parse metrics if provided
        parsed_metrics: list[ProfileMetrics] | None = None
        if metrics:
            parsed_metrics = []
            for m in metrics:
                try:
                    parsed_metrics.append(ProfileMetrics(m))
                except ValueError:
                    logger.warning(f"Unknown profile metric: {m}")

        def collect_profile() -> dict[str, Any]:
            # One extra row detects truncation without counting the whole source.
            # Keep collection and statistics off the event loop so the request's
            # budget also covers this work. Running Polars work cannot be killed
            # mid-operation after the await is cancelled.
            limit = settings.max_profile_rows
            if row_limit is not None:
                limit = max(1, min(int(row_limit), limit))
            collected = lf.head(limit + 1).collect()
            sampled = len(collected) > limit
            df = collected.head(limit)
            profiler = ColumnProfiler(metrics=parsed_metrics)
            return {
                "tool_id": tool_id,
                "socket_id": socket_id,
                "row_count": len(df),
                "column_count": len(df.columns),
                "sampled": sampled,
                "sample_limit": limit,
                "columns": profiler.profile_columns(df, columns),
            }

        return await asyncio.to_thread(collect_profile)

    # --- Private methods ---

    async def _run_plan(
        self,
        plan: ExecutionPlan,
        cache_mgr: CacheManager,
    ) -> tuple[list[dict[str, Any]], int]:
        """
        Execute all tools in the plan under the wall-clock budget.

        The single entry point for running tools: sequential or parallel mode
        is chosen from settings.execution_mode, and every path shares the same
        timeout. Polars work and eager reads run off the event loop
        (collect_cancellable, run_blocking), so the budget fires while they
        run: in-memory queries are interrupted, and work Polars or Python
        cannot interrupt (a streaming sink, an eager read) is abandoned and
        finishes in the background.

        Raises:
            ExecutionTimeoutError: If the budget is exceeded.
        """
        timeout_s = settings.max_execution_time_seconds
        # Defensively skip enforcement when the setting is not a positive
        # number (e.g. tests patching settings with a MagicMock, or an
        # explicit 0/None disabling the budget).
        if not isinstance(timeout_s, (int, float)) or isinstance(timeout_s, bool) or timeout_s <= 0:
            return await self._execute_plan(plan, cache_mgr)

        try:
            async with asyncio.timeout(timeout_s):
                return await self._execute_plan(plan, cache_mgr)
        except TimeoutError as exc:
            raise ExecutionTimeoutError(f"Workflow execution exceeded {timeout_s}s budget") from exc

    async def _execute_plan(
        self,
        plan: ExecutionPlan,
        cache_mgr: CacheManager,
    ) -> tuple[list[dict[str, Any]], int]:
        """Run the plan level by level; levels are serial when not in parallel mode."""
        if settings.execution_mode == "parallel":
            return await self._execute_plan_parallel(plan, cache_mgr)
        return await self._execute_plan_sequential(plan, cache_mgr)

    async def _execute_plan_sequential(
        self,
        plan: ExecutionPlan,
        cache_mgr: CacheManager,
    ) -> tuple[list[dict[str, Any]], int]:
        """Execute all tools sequentially in dependency order."""
        tool_logs: list[dict[str, Any]] = []
        cache_hits = 0

        for tool_id in plan:
            check_cancelled()
            entry = await self._execute_single_tool_tracked(tool_id, plan, cache_mgr)
            tool_logs.append(entry)
            if entry["from_cache"]:
                cache_hits += 1

        return tool_logs, cache_hits

    async def _execute_plan_parallel(
        self,
        plan: ExecutionPlan,
        cache_mgr: CacheManager,
    ) -> tuple[list[dict[str, Any]], int]:
        """
        Execute tools in parallel where possible.

        Tools at the same execution level (no inter-dependencies) are
        executed concurrently using asyncio.gather. This provides speedup
        when the workflow has independent branches.

        Note: Cache manager operations are not thread-safe, so we use
        asyncio (cooperative multitasking) not threading.
        """
        tool_logs: list[dict[str, Any]] = []
        cache_hits = 0
        execution_levels = plan.get_execution_levels()

        max_concurrent = settings.max_parallel_tools or len(plan)

        for level_idx, level_tools in enumerate(execution_levels):
            check_cancelled()
            level_start = time.time()
            logger.debug(
                f"Executing level {level_idx + 1}/{len(execution_levels)} "
                f"with {len(level_tools)} tools: {level_tools}"
            )

            # Execute tools at this level concurrently
            raw_results: list[dict[str, Any] | BaseException]
            if len(level_tools) == 1:
                # Single tool - no need for gather
                raw_results = [
                    await self._execute_single_tool_tracked(level_tools[0], plan, cache_mgr)
                ]
            else:
                # Multiple tools - execute concurrently with semaphore
                semaphore = asyncio.Semaphore(max_concurrent)

                async def limited_execute(tool_id: str) -> dict[str, Any]:
                    async with semaphore:
                        check_cancelled()
                        return await self._execute_single_tool_tracked(tool_id, plan, cache_mgr)

                raw_results = await asyncio.gather(
                    *[limited_execute(tid) for tid in level_tools],
                    return_exceptions=True,
                )

            # Process results
            for i, result in enumerate(raw_results):
                if isinstance(result, BaseException):
                    # Re-raise the first exception encountered
                    raise result
                tool_logs.append(result)
                if result.get("from_cache"):
                    cache_hits += 1

            logger.debug(
                f"Level {level_idx + 1} completed in {(time.time() - level_start) * 1000:.1f}ms"
            )

        return tool_logs, cache_hits

    async def _execute_single_tool_tracked(
        self,
        tool_id: str,
        plan: ExecutionPlan,
        cache_mgr: CacheManager,
    ) -> dict[str, Any]:
        """Execute a single tool and return tracking info."""
        tool_start = time.time()
        tool = plan.get_tool(tool_id)
        inputs = self._gather_inputs(tool_id, plan)
        outputs, from_cache = await self._execute_tool_with_cache(tool, inputs, plan, cache_mgr)

        async with self._results_lock:
            self.results[tool_id] = outputs

        return {
            "tool_id": tool_id,
            "tool_type": tool.type,
            "execution_time_ms": (time.time() - tool_start) * 1000,
            "status": "success",
            "from_cache": from_cache,
        }

    async def _execute_tool_with_cache(
        self,
        tool: Tool,
        inputs: dict[str, pl.LazyFrame | list[pl.LazyFrame]],
        plan: ExecutionPlan,
        cache_mgr: CacheManager,
    ) -> tuple[dict[str, pl.LazyFrame], bool]:
        """Execute a single tool with cache support."""
        # Compute lineage hash (needed for all tools, even non-cached)
        lineage_hash = cache_mgr.compute_lineage_hash(tool, plan)

        # Check cache
        if cache_mgr.should_cache_tool(tool):
            cached = cache_mgr.check_cache(tool, lineage_hash)
            if cached:
                cache_mgr.record_lineage_hash(tool.id, lineage_hash)
                logger.debug(f"Cache hit for tool {tool.id}")
                return cached, True

        # Execute tool
        try:
            engine = tool.get_engine(self._default_engine)
            tool_impl = ToolRegistry.get(tool.type, engine=engine)
            outputs = await tool_impl.execute(tool.config, inputs)
        except ToolError as e:
            # Tool already raised a typed error - let it propagate with its
            # original class so callers can map it (e.g. ToolConfigError -> 400),
            # naming the tool that raised it.
            if e.tool_id is None:
                e.tool_id = tool.id
            raise
        except (pl.exceptions.PolarsError, OSError, ValueError, TypeError, KeyError) as e:
            raise self._runtime_failure(e, plan, tool) from e

        # Store in cache if appropriate. Caching collects the data, so a
        # failure in the lazy plan above can surface here.
        if cache_mgr.should_cache_tool(tool):
            try:
                outputs = await cache_mgr.store_in_cache(tool, lineage_hash, outputs)
            except pl.exceptions.PolarsError as e:
                raise self._runtime_failure(e, plan, tool) from e

        # Record lineage hash for downstream tools
        cache_mgr.record_lineage_hash(tool.id, lineage_hash)
        return outputs, False

    def _runtime_failure(
        self, error: Exception, plan: ExecutionPlan, tool: Tool
    ) -> ToolRuntimeError:
        """A ToolRuntimeError naming the tool to blame for ``error``.

        Plans are lazy, so a mistake in an upstream tool (a column it names
        that does not exist) can surface only when a later tool collects. When
        the error is a Polars one, blame the first tool already run whose plan
        no longer resolves; otherwise, or when every upstream plan resolves (a
        data error found while reading rows), blame ``tool``.
        """
        failing = tool
        if isinstance(error, pl.exceptions.PolarsError):
            upstream = self._first_unresolvable_tool(plan)
            if upstream is not None:
                failing = plan.get_tool(upstream)
        logger.error(
            "tool runtime failure",
            exc_info=error,
            extra={
                "tool_id": failing.id,
                "tool_type": failing.type,
                "running_tool_id": tool.id,
                "error_class": type(error).__name__,
            },
        )
        return ToolRuntimeError(
            f"Failed to execute tool {failing.id} ({failing.type}): {str(error)}",
            tool_id=failing.id,
        )

    def _first_unresolvable_tool(self, plan: ExecutionPlan) -> str | None:
        """The first tool already run, in execution order, whose output plan no
        longer resolves to a schema. Resolving reads no rows."""
        for tool_id in plan.execution_order:
            for lf in self.results.get(tool_id, {}).values():
                if not isinstance(lf, pl.LazyFrame):
                    continue
                try:
                    lf.collect_schema()
                except pl.exceptions.PolarsError:
                    return tool_id
        return None

    def _gather_inputs(
        self,
        tool_id: str,
        plan: ExecutionPlan,
    ) -> dict[str, pl.LazyFrame | list[pl.LazyFrame]]:
        """Gather inputs for a tool from previous results."""
        inputs: dict[str, pl.LazyFrame | list[pl.LazyFrame]] = {}
        tool_inputs = plan.get_inputs(tool_id)

        for socket_id, source_list in tool_inputs.items():
            if len(source_list) == 1:
                source_tool_id, source_socket_id = source_list[0]
                if source_tool_id not in self.results:
                    raise ExecutionError(
                        f"Tool {tool_id} depends on {source_tool_id} but it hasn't been executed"
                    )
                inputs[socket_id] = self.results[source_tool_id][source_socket_id]
            elif len(source_list) > 1:
                frames = []
                for source_tool_id, source_socket_id in source_list:
                    if source_tool_id not in self.results:
                        raise ExecutionError(
                            f"Tool {tool_id} depends on {source_tool_id} "
                            "but it hasn't been executed"
                        )
                    frames.append(self.results[source_tool_id][source_socket_id])
                inputs[socket_id] = frames

        return inputs

    def _build_input_schemas(
        self,
        tool_id: str,
        plan: ExecutionPlan,
    ) -> dict[str, DataSchema | list[DataSchema]]:
        """Build input schemas for a tool from executed results."""
        input_schemas: dict[str, DataSchema | list[DataSchema]] = {}
        tool_inputs = plan.get_inputs(tool_id)

        for sid, source_list in tool_inputs.items():
            if not source_list:
                continue
            if len(source_list) > 1:
                schemas = []
                for source_tool_id, source_socket_id in source_list:
                    if source_tool_id in self.results:
                        lf = self.results[source_tool_id][source_socket_id]
                        schemas.append(schema_from_polars(lf))
                input_schemas[sid] = schemas
            else:
                source_tool_id, source_socket_id = source_list[0]
                if source_tool_id in self.results:
                    lf = self.results[source_tool_id][source_socket_id]
                    input_schemas[sid] = schema_from_polars(lf)

        return input_schemas

    async def _format_results(
        self, target_tool_id: str, preview_limit: int | None = None
    ) -> dict[str, Any]:
        """Format execution results for API response."""
        if target_tool_id not in self.results:
            raise ExecutionError(f"Tool {target_tool_id} was not executed")

        outputs = {}
        for socket_id, lf in self.results[target_tool_id].items():
            df = await collect_cancellable(lf.head(preview_limit) if preview_limit else lf)
            outputs[str(socket_id)] = {
                "data_schema": schema_from_polars(df),
                "data": dataframe_to_dict_list(df),
                "row_count": len(df),
            }

        return {"tool_id": target_tool_id, "outputs": outputs}

    def _get_tool(self, workflow: Workflow, tool_id: str) -> Tool:
        """Get tool by ID from workflow."""
        for tool in workflow.tools:
            if tool.id == tool_id:
                return tool
        raise ValidationError(f"Tool {tool_id} not found in workflow")

    def _create_execution_log(
        self,
        target_tool_id: str | None,
        preview_limit: int | None,
        force_refresh: bool,
    ) -> dict[str, Any]:
        """Create initial execution log."""
        return {
            "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
            "target_tool_id": target_tool_id,
            "preview_limit": preview_limit,
            "force_refresh": force_refresh,
            "status": "started",
        }

    def _init_archive(self, workflow: Workflow, execution_log: dict[str, Any]) -> None:
        """Initialize archive if enabled."""
        if not settings.archive_enabled:
            return
        try:
            from app.domain.workflow.archive import WorkflowArchive

            archive = WorkflowArchive(settings.archive_path)
            self.archive_dir = archive.create_archive(workflow)
            archive_rel = str(self.archive_dir.relative_to(archive.archive_root))
            execution_log["archive_path"] = archive_rel
            logger.info(f"Workflow archived to: {self.archive_dir}")
        except (OSError, ImportError) as e:
            logger.error("Failed to create workflow archive: %s", e, exc_info=True)
            self.archive_dir = None

    async def _validate_tool_configs(
        self, workflow: Workflow, tool_ids: Collection[str] | None = None
    ) -> list[str]:
        """Run each tool's own config validation before execution begins.

        `BaseTool.validate_config` (and per-tool overrides such as
        `FilterTool.validate_config`) parse the config through the tool's
        Pydantic `config_model` and return per-field errors. Nothing on the
        execution path invoked it, so malformed or drifted configs executed
        with silently-wrong results instead of failing. This enforces the same
        contract published at `GET /api/workflow/tool/{type}/schema`.

        When ``tool_ids`` is given only those tools are checked: a partial run
        must not fail because of an unrelated branch.

        Returns a flat list of `"<tool_id> (<type>): <message>"` errors; empty
        when every checked tool config is valid.
        """
        return [
            _format_config_error(*error)
            for error in await self._tool_config_errors(workflow, tool_ids)
        ]

    async def _tool_config_errors(
        self, workflow: Workflow, tool_ids: Collection[str] | None = None
    ) -> list[tuple[str, str, str]]:
        """The config errors of `_validate_tool_configs` as
        ``(tool_id, tool_type, message)``, in workflow order."""
        errors: list[tuple[str, str, str]] = []
        for tool in workflow.tools:
            if tool_ids is not None and tool.id not in tool_ids:
                continue
            engine = workflow.get_engine_for_tool(tool)
            try:
                tool_impl = ToolRegistry.get(tool.type, engine=engine)
            except ToolError as exc:
                errors.append((tool.id, tool.type, str(exc)))
                continue
            for message in await tool_impl.validate_config(tool.config):
                errors.append((tool.id, tool.type, message))
        return errors

    def _unknown_config_key_warnings(
        self, workflow: Workflow, tool_ids: Collection[str]
    ) -> list[str]:
        """Describe config keys the engine will not read, one entry per key.

        Unknown keys on tools with an open config model are not errors (Studio
        and older workflow files carry keys the engine never read), but they
        are not dropped silently either: each one is reported so drift such as
        a misspelt field name is visible on the run. See
        `BaseTool.unknown_config_keys` for the per-tool rules.
        """
        warnings: list[str] = []
        for tool in workflow.tools:
            if tool.id not in tool_ids:
                continue
            tool_impl = ToolRegistry.get(tool.type, engine=workflow.get_engine_for_tool(tool))
            for key in tool_impl.unknown_config_keys(tool.config):
                warnings.append(f"{tool.id} ({tool.type}): unknown config key '{key}' is ignored")
        return warnings

    def _handle_validation_failure(
        self,
        execution_log: dict[str, Any],
        validation_errors: list[str],
        start_time: float,
        tool_id: str | None = None,
    ) -> dict[str, Any]:
        """Handle workflow validation failure."""
        error_msg = f"Workflow validation failed: {', '.join(validation_errors)}"
        execution_log["status"] = "validation_failed"
        execution_log["error"] = error_msg
        execution_log["validation_errors"] = validation_errors
        self._save_execution_log(execution_log, start_time)
        raise ValidationError(error_msg, tool_id=tool_id)

    def _save_execution_log(self, log_data: dict[str, Any], start_time: float) -> None:
        """Save execution log to archive."""
        if not self.archive_dir or not settings.archive_enabled:
            return
        try:
            log_data["execution_time_ms"] = (time.time() - start_time) * 1000
            from app.domain.workflow.archive import WorkflowArchive

            archive = WorkflowArchive(settings.archive_path)
            archive.save_execution_log(self.archive_dir, log_data)
        except (OSError, ImportError) as e:
            logger.error("Failed to save execution log: %s", e, exc_info=True)


def _format_config_error(tool_id: str, tool_type: str, message: str) -> str:
    """One config error as ``"<tool_id> (<type>): <message>"``."""
    return f"{tool_id} ({tool_type}): {message}"
