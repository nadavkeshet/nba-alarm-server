"""Small helpers shared by the routers and by the endpoints still in main.py."""
from fastapi import HTTPException

import db


def require_token(user_token: str) -> None:
    """503 if the database is not configured, 400 if user_token is blank."""
    if db.engine is None:
        raise HTTPException(status_code=503, detail="Database not configured.")
    if not user_token.strip():
        raise HTTPException(status_code=400, detail="user_token is required.")
