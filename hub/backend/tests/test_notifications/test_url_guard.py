"""Webhook URLs may only reach public addresses."""

import ipaddress

import pytest

from app.config import settings
from app.domain.notifications import url_guard
from app.domain.notifications.url_guard import (
    UnsafeWebhookURLError,
    check_url_shape,
    display_target,
    is_public_address,
    resolve_target,
)


@pytest.fixture
def dns(monkeypatch):
    answers: dict[str, list[str]] = {}

    async def resolve(hostname: str, port: int) -> list[str]:
        if hostname not in answers:
            raise OSError("no such host")
        return answers[hostname]

    monkeypatch.setattr(url_guard, "resolver", resolve)
    monkeypatch.setattr(settings, "webhook_allowed_private_hosts", [])
    return answers


@pytest.mark.parametrize(
    "address",
    [
        "127.0.0.1",
        "10.1.2.3",
        "172.16.0.1",
        "192.168.1.1",
        "169.254.169.254",  # cloud metadata
        "100.64.0.1",  # shared / CGNAT
        "0.0.0.0",
        "224.0.0.1",
        "::1",
        "fe80::1",
        "fc00::1",
        "::ffff:127.0.0.1",  # IPv4-mapped
        "::ffff:169.254.169.254",
        "2002:7f00:1::",  # 6to4 wrapping 127.0.0.1
        "64:ff9b::a9fe:a9fe",  # NAT64 wrapping 169.254.169.254
    ],
)
def test_internal_addresses_are_not_public(address):
    assert not is_public_address(ipaddress.ip_address(address))


@pytest.mark.parametrize("address", ["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946"])
def test_public_addresses_are_public(address):
    assert is_public_address(ipaddress.ip_address(address))


@pytest.mark.parametrize(
    ("url", "message"),
    [
        ("", "Enter a webhook URL"),
        ("ftp://hooks.example.com/x", "https:// or http://"),
        ("file:///etc/passwd", "https:// or http://"),
        ("https://user:pass@hooks.example.com/", "credentials"),
        ("https:///path", "host name"),
        ("https://hooks.example.com:99999/", "invalid port"),
        ("https://hooks.example.com/a b", "spaces"),
        ("https://hooks.example.com/#frag", "fragment"),
        ("http://localhost:8080/", "internal services"),
        ("http://metadata.google.internal/", "internal services"),
        ("http://169.254.169.254/latest/meta-data", "private or internal"),
        ("http://[::ffff:127.0.0.1]/", "private or internal"),
        ("https://hooks.example.com/" + "a" * 2100, "at most"),
    ],
)
def test_check_url_shape_refuses(url, message, dns):
    with pytest.raises(UnsafeWebhookURLError, match=message):
        check_url_shape(url)


async def test_resolve_pins_the_checked_address(dns):
    dns["hooks.example.com"] = ["93.184.216.34"]
    target = await resolve_target("https://hooks.example.com:8443/loom?x=1")
    assert target.url == "https://93.184.216.34:8443/loom?x=1"
    assert target.host == "hooks.example.com"
    assert target.host_header == "hooks.example.com:8443"


async def test_resolve_brackets_ipv6(dns):
    dns["hooks.example.com"] = ["2606:2800:220:1:248:1893:25c8:1946"]
    target = await resolve_target("https://hooks.example.com/x")
    assert target.url == "https://[2606:2800:220:1:248:1893:25c8:1946]/x"


async def test_one_private_answer_refuses_the_host(dns):
    # DNS rebinding style: a public and a private answer together.
    dns["rebind.example.com"] = ["93.184.216.34", "10.0.0.5"]
    with pytest.raises(UnsafeWebhookURLError, match="private or internal"):
        await resolve_target("https://rebind.example.com/")


async def test_name_resolving_to_metadata_is_refused(dns):
    dns["sneaky.example.com"] = ["169.254.169.254"]
    with pytest.raises(UnsafeWebhookURLError):
        await resolve_target("https://sneaky.example.com/")


async def test_unresolvable_host_is_refused(dns):
    with pytest.raises(UnsafeWebhookURLError, match="Could not resolve"):
        await resolve_target("https://nowhere.example.com/")


async def test_operator_can_allow_a_private_origin(dns, monkeypatch):
    monkeypatch.setattr(settings, "webhook_allowed_private_hosts", ["http://alerts.internal:8080"])
    dns["alerts.internal"] = ["::1", "10.0.0.7"]
    target = await resolve_target("http://ALERTS.internal:8080/hook")
    # IPv4 is preferred for allowed private hosts.
    assert target.ip == "10.0.0.7"
    # Another port on the same host is not allowed.
    with pytest.raises(UnsafeWebhookURLError):
        await resolve_target("http://alerts.internal:9090/hook")


def test_display_target_hides_path_query_and_credentials():
    # Slack, Discord and Teams put the secret in the path, so it is never shown.
    shown = display_target("https://u:p@hooks.example.com:8443/a/b?token=secret#x")
    assert shown == "https://hooks.example.com:8443/\u2026 [path 662b7b62]"
    assert "/a/b" not in shown and "secret" not in shown and "u:p" not in shown
    assert display_target("https://hooks.example.com/") == "https://hooks.example.com"
    assert display_target("https://hooks.example.com/x") != display_target(
        "https://hooks.example.com/y"
    )
