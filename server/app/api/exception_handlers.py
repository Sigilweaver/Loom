"""Application-level exception handlers for workflow errors."""

from typing import Any

from fastapi import Request
from fastapi.responses import JSONResponse

from app.domain.execution.cancellation import RUN_STOPPED_ERROR_TYPE, RunCancelledError
from app.utils.errors import (
    ExecutionError,
    ExecutionTimeoutError,
    FileAccessDeniedError,
    FileAccessError,
    FileNotFoundAccessError,
    ToolConfigError,
    ToolError,
    ValidationError,
)


def _with_tool_id(content: dict[str, Any], exc: Exception) -> dict[str, Any]:
    """Add the failing tool's id, when the error names one, so Studio can
    mark and select that tool."""
    tool_id = getattr(exc, "tool_id", None)
    if tool_id:
        content["tool_id"] = tool_id
    return content


async def validation_error_handler(request: Request, exc: Exception) -> JSONResponse:
    return JSONResponse(
        status_code=400, content=_with_tool_id({"detail": f"Validation error: {exc}"}, exc)
    )


async def tool_config_error_handler(request: Request, exc: Exception) -> JSONResponse:
    return JSONResponse(
        status_code=400, content=_with_tool_id({"detail": f"Tool config error: {exc}"}, exc)
    )


async def tool_error_handler(request: Request, exc: Exception) -> JSONResponse:
    return JSONResponse(
        status_code=400, content=_with_tool_id({"detail": f"Tool error: {exc}"}, exc)
    )


async def file_access_error_handler(request: Request, exc: Exception) -> JSONResponse:
    """Map path-validation failures to the status codes clients already rely on."""
    if isinstance(exc, FileAccessDeniedError):
        status_code = 403
    elif isinstance(exc, FileNotFoundAccessError):
        status_code = 404
    else:
        status_code = 400
    return JSONResponse(status_code=status_code, content={"detail": str(exc)})


async def execution_error_handler(request: Request, exc: Exception) -> JSONResponse:
    assert isinstance(exc, ExecutionError)
    if isinstance(exc, RunCancelledError):
        # Stopped on request: not a server error, and no tool to blame.
        return JSONResponse(
            status_code=409,
            content={"detail": str(exc), "error_type": RUN_STOPPED_ERROR_TYPE},
        )
    is_timeout = isinstance(exc, ExecutionTimeoutError)
    return JSONResponse(
        status_code=504 if is_timeout else 500,
        content={
            "detail": {
                "error": "Execution timeout" if is_timeout else "Execution error",
                "error_id": exc.error_id,
                "message": str(exc),
            }
        },
    )


WORKFLOW_EXCEPTION_HANDLERS = {
    ValidationError: validation_error_handler,
    ToolConfigError: tool_config_error_handler,
    ToolError: tool_error_handler,
    ExecutionError: execution_error_handler,
    FileAccessError: file_access_error_handler,
}
