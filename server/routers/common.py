"""Small helpers shared by the routers."""
from fastapi import HTTPException

import db


def require_token(user_token: str) -> None:
    """503 if the database is not configured, 400 if user_token is blank."""
    if db.engine is None:
        raise HTTPException(status_code=503, detail="Database not configured.")
    if not user_token.strip():
        raise HTTPException(status_code=400, detail="user_token is required.")


def _yyyymmdd_to_iso(s: str | None) -> str | None:
    """'20260517' → '2026-05-17'. Pass-through for already-ISO strings."""
    if not s:
        return None
    s = s.strip()
    if len(s) == 8 and s.isdigit():
        return f"{s[0:4]}-{s[4:6]}-{s[6:8]}"
    return s
