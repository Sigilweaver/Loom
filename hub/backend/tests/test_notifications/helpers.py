"""Fake DNS and a fake HTTP target for webhook tests (no real network)."""

from collections.abc import Callable
from dataclasses import dataclass, field

import httpx

from app.domain.notifications import delivery, url_guard

PUBLIC_IP = "93.184.216.34"


@dataclass
class FakeTarget:
    """Records each webhook request and answers with ``responses`` in turn."""

    dns: dict[str, list[str]] = field(default_factory=lambda: {"hooks.example.com": [PUBLIC_IP]})
    responses: list[int | Exception] = field(default_factory=list)
    requests: list[httpx.Request] = field(default_factory=list)
    on_request: Callable[[httpx.Request], None] | None = None

    async def resolve(self, hostname: str, port: int) -> list[str]:
        if hostname not in self.dns:
            raise OSError(f"unknown host {hostname}")
        return self.dns[hostname]

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.on_request is not None:
            self.on_request(request)
        answer = self.responses.pop(0) if self.responses else 204
        if isinstance(answer, Exception):
            raise answer
        headers = {"location": "http://169.254.169.254/"} if 300 <= answer < 400 else {}
        return httpx.Response(answer, headers=headers, text="body that is never stored")


def install(monkeypatch, target: FakeTarget) -> FakeTarget:  # type: ignore[no-untyped-def]
    monkeypatch.setattr(url_guard, "resolver", target.resolve)
    monkeypatch.setattr(delivery, "transport", httpx.MockTransport(target.handle))
    monkeypatch.setattr(delivery, "RETRY_DELAY_SECONDS", 0.0)
    return target
