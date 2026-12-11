"""Personal API tokens of the signed-in user (API v1).

Every route here needs a session from a password sign-in: an API token
cannot list, create or revoke tokens. See app/domain/auth/api_tokens.py.
"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.dependencies import SignedInUser
from app.api.v1.routes.auth import MessageResponse
from app.db.database import get_db
from app.db.models import ApiToken
from app.db.utils import rows_affected
from app.domain.audit.requests import log_request_event
from app.domain.auth.api_tokens import (
    DISPLAY_PREFIX_LENGTH,
    MAX_LIFETIME_DAYS,
    MAX_TOKENS_PER_USER,
    generate_api_token,
)
from app.domain.auth.sessions import hash_token

router = APIRouter(prefix="/auth/tokens")


class ApiTokenResponse(BaseModel):
    """An API token as listed: never the token itself."""

    id: str
    name: str
    prefix: str = Field(description="The first characters of the token, to tell tokens apart")
    scope: Literal["read", "write"]
    created_at: str
    expires_at: str
    last_used_at: str | None


class CreateApiTokenRequest(BaseModel):
    name: str = Field(min_length=1, max_length=100, description="What the token is for")
    scope: Literal["read", "write"] = Field(
        description="read: GET requests only. write: everything the user can do, "
        "except managing their own account"
    )
    expires_in_days: int = Field(ge=1, le=MAX_LIFETIME_DAYS, description="Days until it expires")


class CreatedApiTokenResponse(ApiTokenResponse):
    token: str = Field(description="The token. Shown once; Hub keeps only a hash")


def _to_response(row: ApiToken) -> ApiTokenResponse:
    return ApiTokenResponse(
        id=str(row.id),
        name=row.name,
        prefix=row.token_prefix,
        scope="write" if row.scope == "write" else "read",
        created_at=row.created_at.isoformat(),
        expires_at=row.expires_at.isoformat(),
        last_used_at=row.last_used_at.isoformat() if row.last_used_at else None,
    )


@router.get("", response_model=list[ApiTokenResponse])
async def list_api_tokens(
    current_user: SignedInUser,
    db: AsyncSession = Depends(get_db),
) -> list[ApiTokenResponse]:
    """List your API tokens that have not expired, newest first."""
    rows = (
        await db.execute(
            select(ApiToken)
            .where(ApiToken.user_id == current_user.user_id)
            .where(ApiToken.expires_at > datetime.now(UTC))
            .order_by(ApiToken.created_at.desc())
        )
    ).scalars().all()
    return [_to_response(row) for row in rows]


@router.post("", response_model=CreatedApiTokenResponse, status_code=status.HTTP_201_CREATED)
async def create_api_token(
    request: CreateApiTokenRequest,
    current_user: SignedInUser,
    http_request: Request,
    db: AsyncSession = Depends(get_db),
) -> CreatedApiTokenResponse:
    """Create an API token. The response is the only time the token is shown."""
    now = datetime.now(UTC)
    # Expired tokens are of no use; clear them so they do not count.
    await db.execute(
        delete(ApiToken)
        .where(ApiToken.user_id == current_user.user_id)
        .where(ApiToken.expires_at <= now)
    )
    count = (
        await db.execute(
            select(func.count())
            .select_from(ApiToken)
            .where(ApiToken.user_id == current_user.user_id)
        )
    ).scalar_one()
    if count >= MAX_TOKENS_PER_USER:
        await db.rollback()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"You already have {MAX_TOKENS_PER_USER} API tokens. Revoke one first.",
        )

    token = generate_api_token()
    row = ApiToken(
        id=uuid.uuid4(),
        user_id=current_user.user_id,
        name=request.name.strip() or "API token",
        token_prefix=token[:DISPLAY_PREFIX_LENGTH],
        token_hash=hash_token(token),
        scope=request.scope,
        created_at=now,
        expires_at=now + timedelta(days=request.expires_in_days),
    )
    db.add(row)
    await log_request_event(
        db,
        http_request,
        current_user,
        "auth.api_token_created",
        details={
            "token_id": str(row.id),
            "name": row.name,
            "scope": row.scope,
            "expires_at": row.expires_at.isoformat(),
        },
    )
    await db.commit()
    return CreatedApiTokenResponse(**_to_response(row).model_dump(), token=token)


@router.delete("/{token_id}", response_model=MessageResponse)
async def revoke_api_token(
    token_id: uuid.UUID,
    current_user: SignedInUser,
    http_request: Request,
    db: AsyncSession = Depends(get_db),
) -> MessageResponse:
    """Revoke one of your API tokens. It stops working at once."""
    result = await db.execute(
        delete(ApiToken)
        .where(ApiToken.id == token_id)
        .where(ApiToken.user_id == current_user.user_id)
    )
    if rows_affected(result) == 0:
        await db.rollback()
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="API token not found")
    await log_request_event(
        db, http_request, current_user, "auth.api_token_revoked",
        details={"token_id": str(token_id)},
    )
    await db.commit()
    return MessageResponse(message="API token revoked")
