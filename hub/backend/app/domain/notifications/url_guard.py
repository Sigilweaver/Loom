"""Keep webhook deliveries away from private and internal networks.

A webhook URL is checked twice: when it is saved, and again just before each
delivery, because what a name resolves to can change. Every address a name
resolves to must be public; a single private answer refuses the target. The
delivery then connects to the address that was checked (the Host header and
TLS server name keep the original name), so a second lookup cannot swap in an
internal address.

An operator can allow a target on their own network by listing its origin in
WEBHOOK_ALLOWED_PRIVATE_HOSTS.

The rules follow the Server's guard for AI model endpoints
(server/app/api/routes/ai.py); Hub cannot import Server code, so they are
repeated here.
"""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import socket
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from urllib.parse import urlsplit, urlunsplit

from app.config import settings

MAX_URL_LENGTH = 2048

_NAT64_PREFIX = ipaddress.ip_network("64:ff9b::/96")
_BLOCKED_HOSTNAMES = frozenset(
    {"localhost", "localhost.localdomain", "metadata.google.internal", "instance-data"}
)
_PRIVATE_HINT = (
    " To deliver to a service on your own network, the Hub operator can add its origin"
    " (for example http://alerts.internal:8080) to WEBHOOK_ALLOWED_PRIVATE_HOSTS."
)

IPAddress = ipaddress.IPv4Address | ipaddress.IPv6Address
Resolver = Callable[[str, int], Awaitable[list[str]]]


class UnsafeWebhookURLError(ValueError):
    """The URL is malformed or points somewhere webhooks may not go."""


@dataclass(frozen=True)
class PinnedTarget:
    """A checked target: connect to ``url`` (host replaced by ``ip``) and send ``host``."""

    url: str
    host: str
    ip: str
    host_header: str


async def _system_resolver(hostname: str, port: int) -> list[str]:
    loop = asyncio.get_running_loop()
    infos = await loop.getaddrinfo(hostname, port, proto=socket.IPPROTO_TCP)
    return [str(info[4][0]) for info in infos]


# Replaced in tests so no real DNS lookups happen.
resolver: Resolver = _system_resolver


def _embedded_ipv4(addr: IPAddress) -> ipaddress.IPv4Address | None:
    """The IPv4 address an IPv6 address carries (IPv4-mapped, 6to4, NAT64), if any."""
    if not isinstance(addr, ipaddress.IPv6Address):
        return None
    if addr.ipv4_mapped is not None:
        return addr.ipv4_mapped
    if addr.sixtofour is not None:
        return addr.sixtofour
    if addr in _NAT64_PREFIX:
        return ipaddress.IPv4Address(int(addr) & 0xFFFFFFFF)
    return None


def is_public_address(addr: IPAddress) -> bool:
    """Whether an address, and any IPv4 address it wraps, is globally routable.

    Anything not global is refused, which also covers the shared/CGNAT range
    (100.64.0.0/10) that is neither "private" nor "reserved" to ``ipaddress``.
    """
    embedded = _embedded_ipv4(addr)
    candidates = [addr] if embedded is None else [addr, embedded]
    return all(
        not (
            candidate.is_private
            or candidate.is_loopback
            or candidate.is_link_local
            or candidate.is_reserved
            or candidate.is_multicast
            or candidate.is_unspecified
            or not candidate.is_global
        )
        for candidate in candidates
    )


def _origin(url: str) -> str:
    """scheme://host:port of a URL, lower-cased, with the default port filled in."""
    parts = urlsplit(url.strip())
    scheme = (parts.scheme or "http").lower()
    try:
        port = parts.port or (443 if scheme == "https" else 80)
    except ValueError:
        return ""
    return f"{scheme}://{(parts.hostname or '').lower()}:{port}"


def _is_allowed_private(url: str) -> bool:
    origin = _origin(url)
    return bool(origin) and any(
        _origin(allowed) == origin for allowed in settings.webhook_allowed_private_hosts
    )


def check_url_shape(url: str) -> str:
    """Check a URL's form without any network lookup and return it trimmed.

    Raises:
        UnsafeWebhookURLError: if it is not an http(s) URL with a host, carries
            credentials, or names a blocked host or a non-public IP address.
    """
    url = url.strip()
    if not url:
        raise UnsafeWebhookURLError("Enter a webhook URL.")
    if len(url) > MAX_URL_LENGTH:
        raise UnsafeWebhookURLError(f"The webhook URL must be at most {MAX_URL_LENGTH} characters.")
    if any(ch.isspace() for ch in url):
        raise UnsafeWebhookURLError("The webhook URL must not contain spaces.")
    parts = urlsplit(url)
    if parts.scheme.lower() not in ("http", "https"):
        raise UnsafeWebhookURLError("The webhook URL must start with https:// or http://.")
    if parts.username is not None or parts.password is not None:
        raise UnsafeWebhookURLError(
            "Put credentials in the signing secret, not in the webhook URL."
        )
    hostname = parts.hostname
    if not hostname:
        raise UnsafeWebhookURLError("The webhook URL needs a host name.")
    try:
        _ = parts.port
    except ValueError as exc:
        raise UnsafeWebhookURLError("The webhook URL has an invalid port.") from exc
    if parts.fragment:
        raise UnsafeWebhookURLError("The webhook URL must not contain a #fragment.")
    if _is_allowed_private(url):
        return url
    if hostname.lower().rstrip(".") in _BLOCKED_HOSTNAMES:
        raise UnsafeWebhookURLError("Webhooks must not target internal services." + _PRIVATE_HINT)
    try:
        literal = ipaddress.ip_address(hostname)
    except ValueError:
        return url
    if not is_public_address(literal):
        raise UnsafeWebhookURLError(
            "Webhooks must not target private or internal networks." + _PRIVATE_HINT
        )
    return url


async def resolve_target(url: str) -> PinnedTarget:
    """Check a URL, resolve its host and return the address to connect to.

    Raises:
        UnsafeWebhookURLError: if the URL fails ``check_url_shape``, the host does
            not resolve, or any address it resolves to is not public (unless
            the operator allowed its origin).
    """
    url = check_url_shape(url)
    parts = urlsplit(url)
    hostname = parts.hostname or ""
    allowed = _is_allowed_private(url)
    try:
        literal = ipaddress.ip_address(hostname)
    except ValueError:
        literal = None
    if literal is not None:
        ip = str(literal)
    else:
        port = parts.port or (443 if parts.scheme.lower() == "https" else 80)
        try:
            answers = await resolver(hostname, port)
        except (OSError, UnicodeError) as exc:
            raise UnsafeWebhookURLError(f"Could not resolve the webhook host {hostname}.") from exc
        if not answers:
            raise UnsafeWebhookURLError(f"Could not resolve the webhook host {hostname}.")
        addresses: list[IPAddress] = []
        for answer in answers:
            try:
                addresses.append(ipaddress.ip_address(answer.split("%", 1)[0]))
            except ValueError as exc:
                raise UnsafeWebhookURLError(
                    f"The webhook host {hostname} resolved to an unreadable address."
                ) from exc
        if not allowed and not all(is_public_address(a) for a in addresses):
            raise UnsafeWebhookURLError(
                f"The webhook host {hostname} resolves to a private or internal address."
                + _PRIVATE_HINT
            )
        if allowed:
            # "localhost" often resolves to ::1 first while services listen on IPv4.
            addresses.sort(key=lambda a: 0 if isinstance(a, ipaddress.IPv4Address) else 1)
        ip = str(addresses[0])
    netloc = f"[{ip}]" if ":" in ip else ip
    if parts.port:
        netloc = f"{netloc}:{parts.port}"
    pinned = urlunsplit(parts._replace(netloc=netloc))
    host_header = f"[{hostname}]" if ":" in hostname else hostname
    if parts.port:
        host_header = f"{host_header}:{parts.port}"
    return PinnedTarget(url=pinned, host=hostname, ip=ip, host_header=host_header)


def display_target(url: str) -> str:
    """The URL's scheme, host and port, for the delivery log and audit log.

    Many webhook services (Slack, Discord, Teams) carry their secret in the
    path, so the path is never shown: it is replaced by a short hash that still
    tells two targets on the same host apart. Query, fragment and credentials
    are dropped.
    """
    parts = urlsplit(url.strip())
    host = parts.hostname or ""
    if ":" in host:
        host = f"[{host}]"
    try:
        port = parts.port
    except ValueError:
        port = None
    netloc = f"{host}:{port}" if port else host
    shown = urlunsplit((parts.scheme, netloc, "", "", ""))
    if parts.path not in ("", "/"):
        digest = hashlib.sha256(parts.path.encode("utf-8")).hexdigest()[:8]
        shown = f"{shown}/\u2026 [path {digest}]"
    return shown[:MAX_URL_LENGTH]
