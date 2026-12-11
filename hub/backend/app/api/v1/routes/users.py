"""User management routes (API v1)"""

from datetime import UTC, datetime
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import CurrentUser, RequireAdmin, RequireAuditor
from app.db.database import get_db
from app.db.models import ApiToken, Group, User, UserGroup
from app.domain.audit.requests import log_request_event
from app.domain.auth.password import hash_password
from app.domain.auth.roles import Role, can_assign_role, can_manage_role
from app.domain.auth.sessions import SessionInfo, SessionManager
from app.domain.ownership import disable_owned_schedules, relabel_owned_rows

router = APIRouter(prefix="/users")


# Request/Response models


class UserResponse(BaseModel):
    """User info response"""

    id: UUID
    username: str
    role: str
    created_at: str
    disabled_at: str | None = Field(
        None, description="When an admin disabled the account; null while it is active"
    )
    locked_until: str | None = Field(
        None,
        description="When a sign-in lock after repeated wrong passwords ends; null when unlocked",
    )
    sso_linked: bool = Field(
        False, description="True when the account signs in with the single sign-on provider"
    )


class UserListResponse(BaseModel):
    """List of users response"""

    users: list[UserResponse]
    total: int


class CreateUserRequest(BaseModel):
    """Request to create a new user (admin only)"""

    username: str = Field(..., min_length=3, max_length=255)
    password: str = Field(..., min_length=8, max_length=128)
    role: str = Field(default=Role.USER.value)


class UpdateUserRequest(BaseModel):
    """Request to update a user (admin only)"""

    username: str | None = Field(None, min_length=3, max_length=255, description="New username")
    password: str | None = Field(None, min_length=8, max_length=128, description="New password")
    role: str | None = Field(None, description="New role for the user")
    disabled: bool | None = Field(
        None,
        description="True disables the account and signs it out everywhere; false enables it",
    )
    unlock: bool | None = Field(
        None, description="True ends a sign-in lock after repeated wrong passwords"
    )


class UserGroupResponse(BaseModel):
    """Group membership info"""

    id: UUID
    name: str
    description: str | None


class UserGroupListResponse(BaseModel):
    """List of groups the user belongs to"""

    groups: list[UserGroupResponse]
    total: int


class MessageResponse(BaseModel):
    """Simple message response"""

    message: str


# Helper functions


def _active_lock(user: User) -> str | None:
    """When the user's sign-in lock ends, or None if there is no lock in force."""
    if user.locked_until is None or user.locked_until <= datetime.now(UTC):
        return None
    return user.locked_until.isoformat()


def _user_to_response(user: User) -> UserResponse:
    """Convert User model to response"""
    return UserResponse(
        id=user.id,
        username=user.username,
        role=user.role,
        created_at=user.created_at.isoformat() if user.created_at else "",
        disabled_at=user.disabled_at.isoformat() if user.disabled_at else None,
        locked_until=_active_lock(user),
        sso_linked=user.oidc_subject is not None,
    )


async def _get_user_by_username(db: AsyncSession, username: str) -> User | None:
    """Get user by username"""
    result = await db.execute(select(User).where(User.username == username))
    return result.scalar_one_or_none()


def _membership_details(user: User, group: Group) -> dict[str, object]:
    """Audit details naming a user and a group."""
    return {
        "user_id": str(user.id),
        "username": user.username,
        "group_id": str(group.id),
        "group_name": group.name,
    }


# Routes


@router.get("", response_model=UserListResponse)
async def list_users(
    _user: SessionInfo = RequireAuditor,
    db: AsyncSession = Depends(get_db),
) -> UserListResponse:
    """List all users. Requires auditor role or higher."""
    result = await db.execute(select(User).order_by(User.created_at))
    users = result.scalars().all()

    return UserListResponse(
        users=[_user_to_response(u) for u in users],
        total=len(users),
    )


@router.get("/{user_id}", response_model=UserResponse)
async def get_user(
    user_id: UUID,
    _user: SessionInfo = RequireAuditor,
    db: AsyncSession = Depends(get_db),
) -> UserResponse:
    """Get a single user by ID. Requires auditor role or higher."""
    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )

    return _user_to_response(user)


@router.post("", response_model=UserResponse, status_code=status.HTTP_201_CREATED)
async def create_user(
    request: CreateUserRequest,
    http_request: Request,
    _admin: SessionInfo = RequireAdmin,
    db: AsyncSession = Depends(get_db),
) -> UserResponse:
    """Create a new user with specified role. Requires admin role or higher."""
    # Validate actor can assign the requested role
    if not can_assign_role(_admin.role, request.role):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Cannot assign role '{request.role}'",
        )

    # Validate role is valid
    valid_roles = {r.value for r in Role}
    if request.role not in valid_roles:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid role. Must be one of: {', '.join(valid_roles)}",
        )

    # Check if username already exists
    existing_user = await _get_user_by_username(db, request.username)
    if existing_user:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Username already exists",
        )

    # Create user
    user = User(
        username=request.username,
        password_hash=hash_password(request.password),
        role=request.role,
    )
    db.add(user)
    await db.flush()
    await log_request_event(
        db,
        http_request,
        _admin,
        "user.created",
        details={"user_id": str(user.id), "username": user.username, "role": user.role},
    )
    await db.commit()
    await db.refresh(user)

    return _user_to_response(user)


@router.patch("/{user_id}", response_model=UserResponse)
async def update_user(
    user_id: UUID,
    request: UpdateUserRequest,
    current_user: CurrentUser,
    http_request: Request,
    db: AsyncSession = Depends(get_db),
) -> UserResponse:
    """Update a user's username, password, and/or role.

    Requires admin role or higher.
    Users cannot update themselves or users with equal/higher privileges.
    """
    # Find the user to update
    result = await db.execute(select(User).where(User.id == user_id))
    target_user = result.scalar_one_or_none()

    if target_user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )

    # Cannot update yourself via this endpoint (use PATCH /auth/me instead)
    if target_user.id == current_user.user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot update your own account via this endpoint. Use PATCH /auth/me instead.",
        )

    # Check permission to manage this user's current role
    if not can_manage_role(current_user.role, target_user.role):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Insufficient permissions to update this user",
        )

    # Check if at least one field is being updated
    if (
        request.username is None
        and request.password is None
        and request.role is None
        and request.disabled is None
        and not request.unlock
    ):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="No changes provided. Specify username, password, role, disabled or unlock.",
        )

    changed: list[str] = []
    details: dict[str, object] = {
        "user_id": str(target_user.id),
        "username": target_user.username,
        "fields": changed,
    }

    # Update username if provided
    if request.username is not None and request.username != target_user.username:
        # Check if new username already exists
        existing = await _get_user_by_username(db, request.username)
        if existing:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Username already exists",
            )
        details["old_username"] = target_user.username
        details["new_username"] = request.username
        target_user.username = request.username
        await relabel_owned_rows(db, target_user.id, request.username)
        changed.append("username")

    # Update password if provided. A new password also ends a sign-in lock.
    was_locked = _active_lock(target_user) is not None
    if request.password is not None:
        target_user.password_hash = hash_password(request.password)
        changed.append("password")
    if request.unlock or request.password is not None:
        target_user.failed_login_count = 0
        target_user.locked_until = None
        if was_locked:
            changed.append("unlocked")

    # Update role if provided
    if request.role is not None:
        # Validate role is valid
        valid_roles = {r.value for r in Role}
        if request.role not in valid_roles:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid role. Must be one of: {', '.join(valid_roles)}",
            )

        # Validate actor can assign the new role
        if not can_assign_role(current_user.role, request.role):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Cannot assign role '{request.role}'",
            )

        if request.role != target_user.role:
            details["role_from"] = target_user.role
            details["role_to"] = request.role
            changed.append("role")
        target_user.role = request.role

    # Disable or enable the account. Disabling keeps everything the user owns.
    newly_disabled = False
    if request.disabled is not None and request.disabled != (target_user.disabled_at is not None):
        target_user.disabled_at = datetime.now(UTC) if request.disabled else None
        newly_disabled = request.disabled
        changed.append("disabled")

    if changed:
        await log_request_event(db, http_request, current_user, "user.updated", details=details)
        if "unlocked" in changed:
            await log_request_event(
                db,
                http_request,
                current_user,
                "user.unlocked",
                details={"user_id": str(target_user.id), "username": target_user.username},
            )
        if "disabled" in changed:
            await log_request_event(
                db,
                http_request,
                current_user,
                "user.disabled" if request.disabled else "user.enabled",
                details={"user_id": str(target_user.id), "username": target_user.username},
            )

    await db.commit()
    await db.refresh(target_user)

    if newly_disabled:
        # A disable also revokes the account's API tokens, so enabling the
        # account later does not bring back credentials that may have leaked.
        await db.execute(delete(ApiToken).where(ApiToken.user_id == target_user.id))
        await db.commit()
    if request.password is not None or newly_disabled:
        # A password reset or a disable ends every session of that account,
        # so whoever was using it is signed out at once.
        await SessionManager(db).invalidate_all_user_sessions(target_user.id)

    return _user_to_response(target_user)


@router.delete("/{user_id}/sessions", status_code=status.HTTP_204_NO_CONTENT)
async def revoke_user_sessions(
    user_id: UUID,
    current_user: CurrentUser,
    http_request: Request,
    db: AsyncSession = Depends(get_db),
) -> None:
    """Sign a user out everywhere by ending all of their sessions and API tokens.

    Owners can sign out anyone but other owners; admins can sign out auditors
    and users. To end your own other sessions use the /auth/sessions endpoints.
    """
    result = await db.execute(select(User).where(User.id == user_id))
    target_user = result.scalar_one_or_none()
    if target_user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    if target_user.id == current_user.user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot sign yourself out everywhere via this endpoint.",
        )
    if not can_manage_role(current_user.role, target_user.role):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Insufficient permissions to manage this user",
        )

    await log_request_event(
        db,
        http_request,
        current_user,
        "user.sessions_revoked",
        details={"user_id": str(target_user.id), "username": target_user.username},
    )
    await db.execute(delete(ApiToken).where(ApiToken.user_id == target_user.id))
    await db.commit()
    await SessionManager(db).invalidate_all_user_sessions(target_user.id)


@router.delete("/{user_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_user(
    user_id: UUID,
    current_user: CurrentUser,
    http_request: Request,
    db: AsyncSession = Depends(get_db),
) -> None:
    """Delete a user.

    Requires admin role or higher.
    Users cannot delete themselves or users with equal/higher privileges.
    """
    # Find the user to delete
    result = await db.execute(select(User).where(User.id == user_id))
    target_user = result.scalar_one_or_none()

    if target_user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )

    # Cannot delete yourself
    if target_user.id == current_user.user_id:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Cannot delete your own account",
        )

    # Check permission to manage this user's role
    if not can_manage_role(current_user.role, target_user.role):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Insufficient permissions to delete this user",
        )

    # Their schedules have no one to run as once they are gone. Workflows,
    # schedules and executions keep their rows; the owner id becomes NULL.
    await disable_owned_schedules(db, target_user.id)

    # Delete the user (sessions will cascade delete)
    await log_request_event(
        db,
        http_request,
        current_user,
        "user.deleted",
        details={
            "user_id": str(target_user.id),
            "username": target_user.username,
            "role": target_user.role,
        },
    )
    await db.delete(target_user)
    await db.commit()


# User group membership routes (moved from groups.py)


@router.get("/{user_id}/groups", response_model=UserGroupListResponse)
async def list_user_groups(
    user_id: UUID,
    _user: SessionInfo = RequireAuditor,
    db: AsyncSession = Depends(get_db),
) -> UserGroupListResponse:
    """List groups that a user belongs to. Requires auditor role or higher."""
    # Verify user exists
    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )

    # Get groups for this user
    groups_result = await db.execute(
        select(Group)
        .join(UserGroup)
        .where(UserGroup.user_id == user_id)
        .order_by(Group.name)
    )
    groups = groups_result.scalars().all()

    return UserGroupListResponse(
        groups=[
            UserGroupResponse(id=g.id, name=g.name, description=g.description) for g in groups
        ],
        total=len(groups),
    )


@router.post("/{user_id}/groups/{group_id}", status_code=status.HTTP_201_CREATED)
async def add_user_to_group(
    user_id: UUID,
    group_id: UUID,
    http_request: Request,
    _admin: SessionInfo = RequireAdmin,
    db: AsyncSession = Depends(get_db),
) -> MessageResponse:
    """Add a user to a group. Requires admin role or higher.

    Only regular users can be added to groups.
    Owners, admins, and auditors cannot be group members.
    """
    # Verify user exists
    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )

    # Only regular users can be added to groups
    if user.role != Role.USER.value:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Cannot add {user.role} to a group. Only regular users can be group members.",
        )

    # Verify group exists
    group_result = await db.execute(select(Group).where(Group.id == group_id))
    group = group_result.scalar_one_or_none()

    if group is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Group not found",
        )

    # Check if already a member
    result = await db.execute(
        select(UserGroup).where(UserGroup.user_id == user_id, UserGroup.group_id == group_id)
    )
    existing = result.scalar_one_or_none()

    if existing:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="User is already a member of this group",
        )

    # Add membership
    membership = UserGroup(user_id=user_id, group_id=group_id)
    db.add(membership)
    await log_request_event(
        db,
        http_request,
        _admin,
        "group.member_added",
        details=_membership_details(user, group),
    )
    await db.commit()

    return MessageResponse(message="User added to group")


@router.delete("/{user_id}/groups/{group_id}", status_code=status.HTTP_204_NO_CONTENT)
async def remove_user_from_group(
    user_id: UUID,
    group_id: UUID,
    http_request: Request,
    _admin: SessionInfo = RequireAdmin,
    db: AsyncSession = Depends(get_db),
) -> None:
    """Remove a user from a group. Requires admin role or higher."""
    # Verify user exists
    result = await db.execute(select(User).where(User.id == user_id))
    user = result.scalar_one_or_none()

    if user is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User not found",
        )

    # Verify group exists
    group_result = await db.execute(select(Group).where(Group.id == group_id))
    group = group_result.scalar_one_or_none()

    if group is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Group not found",
        )

    # Find and delete membership
    result = await db.execute(
        select(UserGroup).where(UserGroup.user_id == user_id, UserGroup.group_id == group_id)
    )
    membership = result.scalar_one_or_none()

    if membership is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="User is not a member of this group",
        )

    await log_request_event(
        db,
        http_request,
        _admin,
        "group.member_removed",
        details=_membership_details(user, group),
    )
    await db.delete(membership)
    await db.commit()
