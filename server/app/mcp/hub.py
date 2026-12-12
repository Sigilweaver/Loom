"""Read-mostly access to a Loom Hub for the MCP server (opt-in with --hub-url).

The agent can list Hub workflows and look at their versions, schedules,
executions and logs. Triggering a run is offered only when the user started
the server with --allow-run (and not --read-only).

The API token comes from the LOOM_HUB_TOKEN environment variable. It is sent
only to the Hub origin given on the command line, as a bearer token, and is
never logged or returned: redirects are not followed (so it cannot be
forwarded elsewhere), ids from the agent are checked and quoted into the path,
and error messages are built from the Hub's reply without request headers.
A read-only Hub token is enough for everything but triggering runs.
"""

import ipaddress
import logging
import os
import re
import socket
from typing import Any
from urllib.parse import quote, urlsplit

import httpx

from app.domain.agent_bridge.editing import summarize_workflow

logger = logging.getLogger(__name__)

TOKEN_ENV = "LOOM_HUB_TOKEN"
API_PREFIX = "/api/v1"

_UUID = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
# Cloud instance metadata services: never a Hub, and the classic SSRF target.
_METADATA_HOSTS = {"metadata.google.internal", "metadata", "instance-data"}
_METADATA_IPS = {
    ipaddress.ip_address("169.254.169.254"),
    ipaddress.ip_address("fd00:ec2::254"),
    ipaddress.ip_address("100.100.100.200"),
}
EXECUTION_STATUSES = ("queued", "running", "completed", "failed", "cancelled")


class HubError(RuntimeError):
    """A Hub request that failed, with a message for the agent."""


class HubConfigError(ValueError):
    """--hub-url or the token is not usable."""


def _embedded_ipv4(
    addr: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> ipaddress.IPv4Address | None:
    if isinstance(addr, ipaddress.IPv6Address):
        return addr.ipv4_mapped or addr.sixtofour or (addr.teredo[1] if addr.teredo else None)
    return None


def _check_address(addr: ipaddress.IPv4Address | ipaddress.IPv6Address, host: str) -> None:
    """Refuse addresses no Hub lives at: link-local (metadata), multicast, unspecified, reserved.

    Loopback and private addresses are allowed on purpose: a Hub usually runs
    on the same machine or the company network, and the user named it.
    """
    candidates: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = [addr]
    embedded = _embedded_ipv4(addr)
    if embedded is not None:
        candidates.append(embedded)
    for candidate in candidates:
        if (
            candidate in _METADATA_IPS
            or candidate.is_link_local
            or candidate.is_multicast
            or candidate.is_unspecified
            or (candidate.is_reserved and not candidate.is_private)
        ):
            raise HubConfigError(
                f"--hub-url host {host} resolves to {candidate}, which cannot be a Hub "
                "(link-local, metadata, multicast or reserved address)"
            )


def validate_hub_url(url: str, *, resolve: bool = True) -> str:
    """Check --hub-url and return its origin (scheme://host[:port], no trailing slash).

    https is required, except for a Hub on this machine (loopback), so the
    token never crosses a network in clear text. No credentials, query or
    fragment in the URL. With `resolve`, every address the host resolves to is
    checked as well, so a name pointing at a metadata service is refused.
    """
    parts = urlsplit(url.strip())
    if parts.scheme not in ("http", "https") or not parts.hostname:
        raise HubConfigError("--hub-url must be an http(s) URL such as https://hub.example.com")
    if parts.username or parts.password:
        raise HubConfigError("--hub-url must not contain a user name or password")
    if parts.query or parts.fragment:
        raise HubConfigError("--hub-url must not contain a query or fragment")
    if parts.path not in ("", "/"):
        raise HubConfigError("--hub-url is the Hub's address without a path")
    host = parts.hostname.lower()
    if host in _METADATA_HOSTS:
        raise HubConfigError(f"--hub-url host {host} is a cloud metadata service, not a Hub")
    try:
        port = parts.port
    except ValueError as exc:
        raise HubConfigError(f"--hub-url has an invalid port: {exc}") from exc

    addresses: list[ipaddress.IPv4Address | ipaddress.IPv6Address] = []
    try:
        addresses.append(ipaddress.ip_address(host))
    except ValueError:
        if resolve:
            try:
                infos = socket.getaddrinfo(host, port or 443, proto=socket.IPPROTO_TCP)
            except socket.gaierror as exc:
                raise HubConfigError(f"Could not resolve the --hub-url host {host}") from exc
            addresses.extend(ipaddress.ip_address(str(info[4][0])) for info in infos)
    for addr in addresses:
        _check_address(addr, host)

    loopback = host == "localhost" or (bool(addresses) and all(a.is_loopback for a in addresses))
    if parts.scheme == "http" and not loopback:
        raise HubConfigError(
            "--hub-url must use https unless the Hub runs on this machine, "
            "so the API token is never sent in clear text"
        )
    netloc = f"[{host}]" if ":" in host else host
    if port:
        netloc = f"{netloc}:{port}"
    return f"{parts.scheme}://{netloc}"


def read_token(environ: dict[str, str] | None = None) -> str:
    token = (environ if environ is not None else os.environ).get(TOKEN_ENV, "").strip()
    if not token:
        raise HubConfigError(
            f"--hub-url needs a Hub API token in the {TOKEN_ENV} environment variable "
            "(create one in the Hub from the account menu, API tokens; read access is enough "
            "unless you also pass --allow-run)"
        )
    return token


def _id(value: str, what: str) -> str:
    if not isinstance(value, str) or not _UUID.match(value):
        raise HubError(f"{what} must be a Hub id (a UUID such as those hub_list_* returns)")
    return quote(value, safe="")


def _detail(response: httpx.Response) -> str:
    try:
        body = response.json()
    except ValueError:
        return f"HTTP {response.status_code}"
    detail = body.get("detail", body) if isinstance(body, dict) else body
    if isinstance(detail, dict):
        detail = detail.get("message") or detail.get("detail") or detail
    if isinstance(detail, list):
        detail = "; ".join(str(d.get("msg", d)) if isinstance(d, dict) else str(d) for d in detail)
    return f"HTTP {response.status_code}: {str(detail)[:300]}"


class HubClient:
    """A small client for the Hub endpoints the MCP tools use."""

    def __init__(
        self,
        base_url: str,
        token: str,
        *,
        allow_run: bool = False,
        transport: httpx.AsyncBaseTransport | None = None,
        timeout: float = 30.0,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.allow_run = allow_run
        self._client = httpx.AsyncClient(
            base_url=f"{self.base_url}{API_PREFIX}",
            headers={"Authorization": f"Bearer {token}", "Accept": "application/json"},
            timeout=timeout,
            follow_redirects=False,
            transport=transport,
        )

    async def _request(
        self, method: str, path: str, *, params: dict[str, Any] | None = None, **kwargs: Any
    ) -> Any:
        clean = {k: v for k, v in (params or {}).items() if v is not None}
        try:
            response = await self._client.request(method, path, params=clean, **kwargs)
        except httpx.HTTPError as exc:
            # The exception names the URL, never the headers.
            raise HubError(f"Could not reach the Hub at {self.base_url}: {type(exc).__name__}")
        if response.is_redirect:
            raise HubError(
                f"The Hub answered with a redirect (HTTP {response.status_code}); redirects "
                "are not followed so the token stays with the Hub. Check --hub-url."
            )
        if response.status_code == 401:
            raise HubError(f"The Hub refused the token in {TOKEN_ENV} (expired or revoked?)")
        if response.status_code == 403:
            raise HubError(
                f"The Hub does not allow this for your account or token: {_detail(response)}"
            )
        if response.status_code == 404:
            raise HubError(f"Not found on the Hub: {_detail(response)}")
        if response.status_code >= 400:
            raise HubError(f"The Hub could not do that: {_detail(response)}")
        try:
            return response.json()
        except ValueError as exc:
            raise HubError("The Hub sent a reply that is not JSON") from exc

    async def status(self) -> dict[str, Any]:
        me = await self._request("GET", "/auth/me")
        user = me if isinstance(me, dict) else {}
        return {
            "url": self.base_url,
            "connected": True,
            "user": user.get("username") or user.get("email"),
            "role": user.get("role"),
            "runAllowed": self.allow_run,
        }

    async def list_workflows(
        self, search: str | None = None, folder: str | None = None, tag: str | None = None
    ) -> dict[str, Any]:
        data = await self._request(
            "GET", "/workflows", params={"search": search, "folder": folder, "tag": tag}
        )
        workflows = [
            {
                k: w.get(k)
                for k in (
                    "id",
                    "name",
                    "description",
                    "folder_path",
                    "tags",
                    "updated_at",
                    "uploaded_by",
                )
            }
            for w in data.get("workflows", [])
        ]
        return {"total": data.get("total", len(workflows)), "workflows": workflows}

    async def get_workflow(self, workflow_id: str, include_content: bool) -> dict[str, Any]:
        wid = _id(workflow_id, "workflow_id")
        result: dict[str, Any] = {"workflow": await self._request("GET", f"/workflows/{wid}")}
        if include_content:
            content = await self._request("GET", f"/workflows/{wid}/content")
            result["summary"] = summarize_workflow(content)
            result["content"] = content
        return result

    async def list_versions(self, workflow_id: str) -> dict[str, Any]:
        wid = _id(workflow_id, "workflow_id")
        data = await self._request("GET", f"/workflows/{wid}/revisions")
        return data if isinstance(data, dict) else {"revisions": data}

    async def list_schedules(
        self, workflow_id: str | None, enabled: bool | None, limit: int
    ) -> dict[str, Any]:
        params: dict[str, Any] = {"enabled": enabled, "limit": limit}
        if workflow_id:
            params["workflow_id"] = _id(workflow_id, "workflow_id")
        data = await self._request("GET", "/schedules", params=params)
        return data if isinstance(data, dict) else {"schedules": data}

    async def list_executions(
        self, workflow_id: str | None, status: str | None, limit: int
    ) -> dict[str, Any]:
        if status is not None and status not in EXECUTION_STATUSES:
            raise HubError(f"status must be one of {', '.join(EXECUTION_STATUSES)}")
        params: dict[str, Any] = {"status": status, "limit": limit}
        if workflow_id:
            params["workflow_id"] = _id(workflow_id, "workflow_id")
        data = await self._request("GET", "/executions", params=params)
        return data if isinstance(data, dict) else {"executions": data}

    async def get_execution(self, execution_id: str, include_logs: bool) -> dict[str, Any]:
        eid = _id(execution_id, "execution_id")
        result: dict[str, Any] = {"execution": await self._request("GET", f"/executions/{eid}")}
        if include_logs:
            try:
                result["logs"] = (await self.get_logs(execution_id))["logs"]
            except HubError as exc:
                # A queued or running execution has no record yet; say so instead of failing.
                result["logs"] = []
                result["logsNote"] = str(exc)
        return result

    async def get_logs(self, execution_id: str) -> dict[str, Any]:
        eid = _id(execution_id, "execution_id")
        data = await self._request("GET", f"/executions/{eid}/logs")
        logs = data.get("logs", []) if isinstance(data, dict) else data
        return {"executionId": execution_id, "logs": logs}

    async def trigger_run(self, workflow_id: str, server_id: str | None) -> dict[str, Any]:
        if not self.allow_run:
            raise HubError("Triggering Hub runs is off; start loom-mcp with --allow-run")
        body: dict[str, Any] = {"workflow_id": workflow_id}
        _id(workflow_id, "workflow_id")
        if server_id is not None:
            _id(server_id, "server_id")
            body["server_id"] = server_id
        result: dict[str, Any] = await self._request("POST", "/executions", json=body)
        return result

    async def close(self) -> None:
        await self._client.aclose()
