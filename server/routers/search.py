"""Free-text search across teams, leagues and players."""
from fastapi import APIRouter


router = APIRouter()


@router.get("/search")
def search_endpoint(q: str = "", limit: int = 10):
    """Free-text search across teams, leagues, and players.

    Used by the iOS top-bar search overlay. Scores in-process against
    the basketball roster cache and the soccer team accumulator (which
    is seeded as soccer matches are fetched). Static league catalog is
    always searchable regardless of cache state.
    """
    import search_index as _si
    limit = max(1, min(20, int(limit)))
    return _si.search(q or "", limit=limit)
