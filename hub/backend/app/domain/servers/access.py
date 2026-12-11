"""Which Servers a user may run work on.

A Server with no group assignments is open to every user. Once a Server is
assigned to one or more groups, only members of those groups may run work on
it. Admins and the owner may use every Server.

The rule is one SQL condition, :func:`usable_by_condition`, so listing,
automatic selection and explicit choices all apply the same check.
"""

from uuid import UUID

from sqlalchemy import ColumnElement, exists, not_, or_, select, true
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Server, ServerGroup, User, UserGroup
from app.domain.auth.roles import Role, get_role_level


class ServerAccessDeniedError(Exception):
    """Raised when a user names a Server they may not run work on."""


def bypasses_server_groups(role: str | None) -> bool:
    """Return True for roles that may use every Server (admin and owner)."""
    return role is not None and get_role_level(role) <= get_role_level(Role.ADMIN)


def usable_by_condition(user_id: UUID | None, role: str | None) -> ColumnElement[bool]:
    """SQL condition on ``Server`` that is true where the user may run work.

    ``user_id`` None (no known user) allows only Servers with no groups.
    """
    if bypasses_server_groups(role):
        return true()
    has_groups = exists().where(ServerGroup.server_id == Server.id)
    if user_id is None:
        return not_(has_groups)
    shares_group = exists().where(
        ServerGroup.server_id == Server.id,
        UserGroup.group_id == ServerGroup.group_id,
        UserGroup.user_id == user_id,
    )
    return or_(not_(has_groups), shares_group)


async def user_role(db: AsyncSession, user_id: UUID | None) -> str | None:
    """Return the current role of a user, or None if there is no such user."""
    if user_id is None:
        return None
    result = await db.execute(select(User.role).where(User.id == user_id))
    return result.scalar_one_or_none()


async def can_use_server(
    db: AsyncSession, server_id: UUID, user_id: UUID | None, role: str | None
) -> bool:
    """Return True if the user may run work on the Server."""
    result = await db.execute(
        select(Server.id).where(Server.id == server_id, usable_by_condition(user_id, role))
    )
    return result.scalar_one_or_none() is not None


async def require_server_access(
    db: AsyncSession, server_id: UUID, user_id: UUID | None, role: str | None
) -> None:
    """Raise :class:`ServerAccessDeniedError` unless the user may use the Server."""
    if not await can_use_server(db, server_id, user_id, role):
        raise ServerAccessDeniedError(
            "This Server is limited to its groups, and you are not in any of them"
        )
