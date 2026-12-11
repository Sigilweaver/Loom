"""Accounts lock for a while after repeated wrong passwords."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update

from app.config import settings
from app.db.models import AuditEvent, User
from tests.conftest import TestSessionLocal, create_user_direct, new_client

pytestmark = pytest.mark.usefixtures("setup_database")

PASSWORD = "password123"  # every conftest user's password
THRESHOLD = 3


@pytest.fixture(autouse=True)
def _small_threshold(monkeypatch):
    monkeypatch.setattr(settings, "login_lockout_threshold", THRESHOLD)
    monkeypatch.setattr(settings, "login_lockout_minutes", 15)


async def _login(username: str, password: str) -> int:
    async with new_client() as client:
        response = await client.post(
            "/api/v1/auth/login", json={"username": username, "password": password}
        )
    return response.status_code


async def _user(username: str) -> User:
    async with TestSessionLocal() as db:
        return (await db.execute(select(User).where(User.username == username))).scalar_one()


async def _events(event_type: str) -> list[AuditEvent]:
    async with TestSessionLocal() as db:
        query = select(AuditEvent).where(AuditEvent.event_type == event_type)
        return list((await db.execute(query.order_by(AuditEvent.timestamp))).scalars().all())


async def _fail(username: str, times: int) -> None:
    for _ in range(times):
        assert await _login(username, "wrong-password") == 401


class TestLockout:
    async def test_locks_after_threshold_and_refuses_the_right_password(self):
        await create_user_direct("alice", "user")
        await _fail("alice", THRESHOLD)

        # Same 401 as a wrong password, so a guesser learns nothing.
        assert await _login("alice", PASSWORD) == 401
        user = await _user("alice")
        assert user.locked_until is not None
        assert user.locked_until > datetime.now(UTC) + timedelta(minutes=14)
        assert user.failed_login_count == 0

        (locked,) = await _events("auth.account_locked")
        assert locked.actor_type == "system"
        assert locked.details is not None
        assert locked.details["username"] == "alice"
        assert locked.details["failed_attempts"] == THRESHOLD
        reasons = [e.details["reason"] for e in await _events("auth.login_failed") if e.details]
        assert reasons[-1] == "account_locked"
        assert "wrong-password" not in str(locked.details)

    async def test_wrong_passwords_during_a_lock_do_not_extend_it(self):
        await create_user_direct("alice", "user")
        await _fail("alice", THRESHOLD)
        first = (await _user("alice")).locked_until
        await _fail("alice", THRESHOLD * 2)
        user = await _user("alice")
        assert user.locked_until == first
        assert user.failed_login_count == 0
        assert len(await _events("auth.account_locked")) == 1

    async def test_sign_in_works_again_once_the_lock_ends(self):
        await create_user_direct("alice", "user")
        await _fail("alice", THRESHOLD)
        async with TestSessionLocal() as db:
            await db.execute(
                update(User)
                .where(User.username == "alice")
                .values(locked_until=datetime.now(UTC) - timedelta(seconds=1))
            )
            await db.commit()
        assert await _login("alice", PASSWORD) == 200
        user = await _user("alice")
        assert user.locked_until is None
        assert user.failed_login_count == 0

    async def test_a_good_sign_in_resets_the_count(self):
        await create_user_direct("alice", "user")
        await _fail("alice", THRESHOLD - 1)
        assert await _login("alice", PASSWORD) == 200
        await _fail("alice", THRESHOLD - 1)
        assert await _login("alice", PASSWORD) == 200
        assert (await _user("alice")).locked_until is None

    async def test_other_accounts_are_not_affected(self):
        await create_user_direct("alice", "user")
        await create_user_direct("bob", "user")
        await _fail("alice", THRESHOLD)
        assert await _login("bob", PASSWORD) == 200

    async def test_unknown_usernames_are_not_counted(self):
        await create_user_direct("alice", "user")
        await _fail("nobody", THRESHOLD * 2)
        assert await _events("auth.account_locked") == []
        assert await _login("alice", PASSWORD) == 200

    async def test_threshold_zero_turns_lockout_off(self, monkeypatch):
        monkeypatch.setattr(settings, "login_lockout_threshold", 0)
        await create_user_direct("alice", "user")
        await _fail("alice", 10)
        assert await _login("alice", PASSWORD) == 200
        assert (await _user("alice")).failed_login_count == 0


class TestAdminUnlock:
    async def test_admin_sees_the_lock_and_unlocks(self):
        _, owner_token = await create_user_direct("owner", "owner")
        alice, _ = await create_user_direct("alice", "user")
        await _fail("alice", THRESHOLD)
        headers = {"Authorization": f"Bearer {owner_token}"}

        async with new_client() as client:
            listed = await client.get("/api/v1/users", headers=headers)
            row = next(u for u in listed.json()["users"] if u["username"] == "alice")
            assert row["locked_until"] is not None

            response = await client.patch(
                f"/api/v1/users/{alice.id}", json={"unlock": True}, headers=headers
            )
        assert response.status_code == 200
        assert response.json()["locked_until"] is None
        assert await _login("alice", PASSWORD) == 200
        (event,) = await _events("user.unlocked")
        assert event.actor_identity == "owner"

    async def test_password_reset_unlocks(self):
        _, owner_token = await create_user_direct("owner", "owner")
        alice, _ = await create_user_direct("alice", "user")
        await _fail("alice", THRESHOLD)
        async with new_client() as client:
            response = await client.patch(
                f"/api/v1/users/{alice.id}",
                json={"password": "a-new-password"},
                headers={"Authorization": f"Bearer {owner_token}"},
            )
        assert response.status_code == 200
        assert await _login("alice", "a-new-password") == 200
        assert len(await _events("user.unlocked")) == 1

    async def test_unlock_on_an_unlocked_account_records_nothing(self):
        _, owner_token = await create_user_direct("owner", "owner")
        alice, _ = await create_user_direct("alice", "user")
        async with new_client() as client:
            response = await client.patch(
                f"/api/v1/users/{alice.id}",
                json={"unlock": True},
                headers={"Authorization": f"Bearer {owner_token}"},
            )
        assert response.status_code == 200
        assert await _events("user.unlocked") == []

    async def test_admin_cannot_unlock_the_owner(self):
        owner, _ = await create_user_direct("owner", "owner")
        _, admin_token = await create_user_direct("admin", "admin")
        async with new_client() as client:
            response = await client.patch(
                f"/api/v1/users/{owner.id}",
                json={"unlock": True},
                headers={"Authorization": f"Bearer {admin_token}"},
            )
        assert response.status_code == 403
