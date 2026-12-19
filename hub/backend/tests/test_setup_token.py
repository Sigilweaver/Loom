"""The setup token guards a new Hub's first account (the Owner)."""

import logging

import pytest
from sqlalchemy import func, select

from app.config import settings
from app.db.models import User
from app.domain.auth import setup_token as setup_token_module
from app.domain.auth.setup_token import (
    announce_setup_token,
    setup_token,
    setup_token_matches,
)
from tests.conftest import SETUP_TOKEN, TestSessionLocal, create_user_direct, new_client


async def _register(body: dict, headers: dict | None = None):
    async with new_client() as client:
        return await client.post("/api/v1/auth/register", json=body, headers=headers or {})


async def _user_count() -> int:
    async with TestSessionLocal() as db:
        return (await db.execute(select(func.count()).select_from(User))).scalar_one()


@pytest.fixture
def derived_token(monkeypatch):
    """No SETUP_TOKEN configured: Hub derives the token from SESSION_SECRET."""
    monkeypatch.setattr(settings, "setup_token", "")
    monkeypatch.setattr(settings, "session_secret", "a-session-secret")


class TestFirstRegistration:
    async def test_needs_the_setup_token(self, setup_database):
        response = await _register({"username": "mallory", "password": "password123"})

        assert response.status_code == 403
        assert "setup token" in response.json()["detail"]
        assert await _user_count() == 0

    async def test_refuses_a_wrong_setup_token(self, setup_database):
        response = await _register(
            {"username": "mallory", "password": "password123", "setup_token": "guess"}
        )

        assert response.status_code == 403
        assert await _user_count() == 0

    async def test_creates_the_owner_with_the_setup_token(self, setup_database):
        response = await _register(
            {"username": "ada", "password": "password123", "setup_token": f" {SETUP_TOKEN}\n"}
        )

        assert response.status_code == 201
        assert response.json()["user"]["role"] == "owner"

    async def test_is_not_needed_once_the_owner_exists(self, setup_database):
        _, token = await create_user_direct("owner", "owner")

        response = await _register(
            {"username": "bob", "password": "password123"},
            headers={"Authorization": f"Bearer {token}"},
        )

        assert response.status_code == 201
        assert response.json()["user"]["role"] == "user"

    async def test_does_not_let_anyone_register_once_the_owner_exists(self, setup_database):
        await create_user_direct("owner", "owner")

        response = await _register(
            {"username": "mallory", "password": "password123", "setup_token": SETUP_TOKEN}
        )

        assert response.status_code == 401

    async def test_works_with_the_derived_token(self, setup_database, derived_token):
        response = await _register(
            {"username": "ada", "password": "password123", "setup_token": setup_token()}
        )

        assert response.status_code == 201


class TestSetupTokenValue:
    def test_configured_token_wins(self, monkeypatch):
        monkeypatch.setattr(settings, "setup_token", "  chosen-token ")
        assert setup_token() == "chosen-token"
        assert setup_token_matches("chosen-token")
        assert not setup_token_matches("chosen")
        assert not setup_token_matches(None)
        assert not setup_token_matches("")

    def test_derived_token_is_stable_and_follows_the_session_secret(self, derived_token):
        first = setup_token()
        assert first == setup_token()
        assert len(first.replace("-", "")) == 32
        assert settings.session_secret not in first

        settings.session_secret = "another-session-secret"
        assert setup_token() != first


class TestAnnouncement:
    async def test_logs_the_token_while_there_are_no_users(self, setup_database, caplog):
        with caplog.at_level(logging.WARNING, logger=setup_token_module.__name__):
            await announce_setup_token(TestSessionLocal)

        assert f"Setup token: {SETUP_TOKEN}" in caplog.text
        assert "create-owner" in caplog.text

    async def test_says_nothing_once_there_are_users(self, setup_database, caplog):
        await create_user_direct("owner", "owner")

        with caplog.at_level(logging.INFO, logger=setup_token_module.__name__):
            await announce_setup_token(TestSessionLocal)

        assert SETUP_TOKEN not in caplog.text


async def test_status_does_not_count_users(setup_database):
    await create_user_direct("owner", "owner")
    async with new_client() as client:
        response = await client.get("/api/v1/auth/status")

    assert response.json() == {"initialized": True, "registration_open": False}
