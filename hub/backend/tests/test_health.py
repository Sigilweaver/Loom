"""Test health endpoint"""

import pytest
from httpx import ASGITransport, AsyncClient

from app.main import app


@pytest.mark.asyncio
async def test_health_endpoint():
    """Health endpoint returns healthy status"""
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test"
    ) as client:
        response = await client.get("/api/v1/health")

    assert response.status_code == 200
    data = response.json()
    assert data["status"] == "healthy"
    assert "version" in data


@pytest.mark.asyncio
async def test_root_endpoint():
    """Root endpoint returns service info"""
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test"
    ) as client:
        response = await client.get("/")

    assert response.status_code == 200
    data = response.json()
    assert data["service"] == "Sigilweaver Loom Hub"


class TestReadiness:
    """``/health/ready`` checks the database and its migrations."""

    @pytest.fixture
    async def alembic_version(self, setup_database):
        """Give the test database an alembic_version table, as a migrated Hub has."""
        from sqlalchemy import text

        from app.api.v1.routes.health import migration_heads
        from tests.conftest import TestSessionLocal

        async def set_versions(*versions: str) -> None:
            async with TestSessionLocal() as db:
                await db.execute(
                    text("CREATE TABLE IF NOT EXISTS alembic_version (version_num varchar(32))")
                )
                await db.execute(text("DELETE FROM alembic_version"))
                for version in versions:
                    await db.execute(
                        text("INSERT INTO alembic_version VALUES (:v)"), {"v": version}
                    )
                await db.commit()

        await set_versions(*migration_heads())
        yield set_versions
        async with TestSessionLocal() as db:
            await db.execute(text("DROP TABLE IF EXISTS alembic_version"))
            await db.commit()

    async def _ready(self):
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            return await client.get("/api/v1/health/ready")

    async def test_ready_when_schema_is_current(self, alembic_version):
        response = await self._ready()
        assert response.status_code == 200
        assert response.json()["status"] == "ready"
        assert response.json()["checks"] == {"database": "ok", "migrations": "ok"}

    async def test_not_ready_with_pending_migrations(self, alembic_version):
        await alembic_version("001")
        response = await self._ready()
        assert response.status_code == 503
        assert response.json()["checks"]["migrations"] == "pending"

    async def test_not_ready_when_database_is_newer(self, alembic_version):
        await alembic_version("999_from_a_newer_build")
        response = await self._ready()
        assert response.status_code == 503
        assert response.json()["checks"]["migrations"] == "ahead"

    async def test_not_ready_without_migrations(self, setup_database):
        response = await self._ready()
        assert response.status_code == 503
        assert response.json()["checks"] == {"database": "ok", "migrations": "missing"}

    async def test_not_ready_when_database_is_down(self, setup_database):
        from sqlalchemy.exc import OperationalError

        from app.db.database import get_db

        class DeadSession:
            async def execute(self, *args, **kwargs):
                raise OperationalError("SELECT 1", {}, Exception("connection refused"))

        async def dead_db():
            yield DeadSession()

        previous = app.dependency_overrides.get(get_db)
        app.dependency_overrides[get_db] = dead_db
        try:
            response = await self._ready()
        finally:
            app.dependency_overrides[get_db] = previous
        assert response.status_code == 503
        body = response.json()
        assert body["checks"] == {"database": "unavailable", "migrations": "unknown"}
        assert "connection refused" not in response.text

    async def test_ready_needs_no_sign_in(self, alembic_version):
        response = await self._ready()
        assert response.status_code == 200
