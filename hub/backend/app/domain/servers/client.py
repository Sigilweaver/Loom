"""HTTP client for communicating with Sigilweaver Loom Server instances"""

import json
import logging
from dataclasses import dataclass
from typing import Any

import httpx

from app.config import settings

logger = logging.getLogger(__name__)


@dataclass
class HealthResponse:
    """Response from server health endpoint"""

    status: str
    version: str | None = None


@dataclass
class ServerError:
    """Error from server communication.

    ``tool_id``, ``error_type`` and ``error_id`` are filled in when the
    Server's error response names them, so the Hub can log which tool failed
    and correlate the failure with the Server's own log.
    """

    message: str
    status_code: int | None = None
    tool_id: str | None = None
    error_type: str | None = None
    error_id: str | None = None


def _error_fields(body: object) -> tuple[str, str | None, str | None, str | None]:
    """Read the message and the optional ids from a Server error body.

    The Server answers tool and validation errors with
    ``{"detail": str, "tool_id"?: str}``, a stopped run with
    ``{"detail": str, "error_type": "run_stopped"}``, and an execution error
    with ``{"detail": {"error", "error_id", "message"}}``.
    """
    if not isinstance(body, dict):
        return str(body), None, None, None
    tool_id = body.get("tool_id")
    error_type = body.get("error_type")
    error_id = body.get("error_id")
    detail = body.get("detail", body)
    if isinstance(detail, dict):
        error_id = error_id or detail.get("error_id")
        error_type = error_type or detail.get("error_type")
        message = detail.get("message") or detail.get("error") or str(detail)
    else:
        message = str(detail)

    def text(value: object) -> str | None:
        return str(value) if isinstance(value, (str, int)) and str(value) else None

    return str(message), text(tool_id), text(error_type), text(error_id)


class ServerClient:
    """HTTP client for a single Sigilweaver Loom Server instance"""

    def __init__(self, endpoint_url: str, auth_token: str | None = None):
        """Initialize client for a server.

        Args:
            endpoint_url: Base URL of the server (e.g., "http://server:25811")
            auth_token: Optional auth token for the server
        """
        self.endpoint_url = endpoint_url.rstrip("/")
        self.auth_token = auth_token
        self.timeout = settings.server_timeout_seconds

    def _get_headers(self) -> dict[str, str]:
        """Get headers for requests, including auth if configured"""
        headers = {"Accept": "application/json"}
        if self.auth_token:
            headers["Authorization"] = f"Bearer {self.auth_token}"
        return headers

    async def health(self) -> HealthResponse | ServerError:
        """Check server health.

        Returns:
            HealthResponse if successful, ServerError if failed
        """
        try:
            async with httpx.AsyncClient(
                timeout=self.timeout, follow_redirects=True
            ) as client:
                response = await client.get(
                    f"{self.endpoint_url}/api/health/",
                    headers=self._get_headers(),
                )

                if response.status_code == 200:
                    data = response.json()
                    if not isinstance(data, dict):
                        return ServerError(message="Health response is not a JSON object")
                    version = data.get("version")
                    return HealthResponse(
                        status=str(data.get("status", "ok")),
                        version=str(version) if version is not None else None,
                    )
                else:
                    return ServerError(
                        message=f"Server returned {response.status_code}",
                        status_code=response.status_code,
                    )

        except httpx.ConnectError as e:
            logger.debug("Connection error to %s: %s", self.endpoint_url, e)
            return ServerError(message="Connection refused")

        except httpx.TimeoutException:
            logger.debug("Timeout connecting to %s", self.endpoint_url)
            return ServerError(message="Connection timeout")

        except (httpx.HTTPError, httpx.InvalidURL, ValueError) as e:
            logger.warning("Unexpected error polling %s: %s", self.endpoint_url, e)
            return ServerError(message=str(e) or type(e).__name__)

    async def execute(self, workflow_content: bytes) -> dict[str, Any] | ServerError:
        """Execute a workflow on this server.

        Args:
            workflow_content: Raw .swwf file content (JSON bytes)

        Returns:
            Execution result dict if successful, ServerError if failed
        """
        try:
            # Parse workflow content and wrap in ExecuteWorkflowRequest format
            workflow_dict = json.loads(workflow_content.decode("utf-8"))
            request_body = {"workflow": workflow_dict}

            async with httpx.AsyncClient(
                timeout=settings.server_timeout_seconds * 10
            ) as client:
                response = await client.post(
                    f"{self.endpoint_url}/api/workflow/execute",
                    headers={**self._get_headers(), "Content-Type": "application/json"},
                    json=request_body,
                )

                if response.status_code == 200:
                    result = response.json()
                    if not isinstance(result, dict):
                        return ServerError(message="Execution response is not a JSON object")
                    return result
                else:
                    # Include response body for better error messages
                    tool_id = error_type = error_id = None
                    try:
                        detail_str, tool_id, error_type, error_id = _error_fields(
                            response.json()
                        )
                    except ValueError:
                        detail_str = (
                            response.text[:500] if response.text else "No details"
                        )

                    return ServerError(
                        message=f"Execution failed ({response.status_code}): {detail_str}",
                        status_code=response.status_code,
                        tool_id=tool_id,
                        error_type=error_type,
                        error_id=error_id,
                    )

        except json.JSONDecodeError as e:
            return ServerError(message=f"Invalid workflow JSON: {e}")

        except httpx.TimeoutException:
            return ServerError(message="Execution timeout")

        except (httpx.HTTPError, httpx.InvalidURL, ValueError) as e:
            logger.error("Execution error on %s: %s", self.endpoint_url, e)
            return ServerError(message=str(e) or type(e).__name__)

    async def get_connections(self) -> list[dict[str, Any]] | ServerError:
        """Get available connections from the server.

        Returns:
            List of connection info dicts if successful, ServerError if failed
        """
        try:
            async with httpx.AsyncClient(timeout=self.timeout) as client:
                response = await client.get(
                    f"{self.endpoint_url}/api/connections",
                    headers=self._get_headers(),
                )

                if response.status_code == 200:
                    connections: list[dict[str, Any]] = response.json()
                    return connections
                else:
                    return ServerError(
                        message=f"Failed to get connections: {response.status_code}",
                        status_code=response.status_code,
                    )

        except (httpx.HTTPError, httpx.InvalidURL, ValueError) as e:
            return ServerError(message=str(e) or type(e).__name__)
