from fastapi import APIRouter

from backend.app.services.library_watcher import library_watcher

router = APIRouter(prefix="/library", tags=["Library"])


@router.get("/status")
def library_status():
    """Library foundations status (V1): root, watcher, last automatic pass."""
    result = library_watcher.last_result
    return {
        "library_root": str(library_watcher.root),
        "watching": library_watcher.is_running,
        "last_scan_at": (
            library_watcher.last_scan_at.isoformat()
            if library_watcher.last_scan_at
            else None
        ),
        "last_scan": (
            {
                "discovered": result.discovered,
                "created": result.created,
                "updated": result.updated,
                "errors": result.errors,
                "warnings": result.warnings,
            }
            if result is not None
            else None
        ),
        "last_error": library_watcher.last_error,
    }
