"""Stored-path handling for the media library (V1 foundations).

The library lives under ONE root folder (`settings.library_root`,
vision decision 10). Paths of content under the root are stored
RELATIVE to it, so the whole library folder can move to another host
and the catalogue still resolves; paths outside the root keep their
absolute form. Writers store with `store_path()`; every reader
resolves with `resolve_stored_path()`.
"""
from pathlib import Path
from typing import Optional, Union

from sqlalchemy import select
from sqlalchemy.orm import Session

from backend.app.core.settings import settings


def library_root() -> Path:
    """The configured library root as an absolute, resolved Path."""
    configured = settings.library_root or str(settings.data_dir / "library")
    return Path(configured).resolve()


#: Reserved folder directly under the library root: the device inbox
#: (V6a, vision decision 7). Uploads from the house's devices land in
#: `<root>/_bandeja/<device>/` to await the host's review; the
#: scanner EXCLUDES this name at the root (see services/scanner), so
#: what waits for review is never catalogued on its own — content
#: enters the catalogue only when the host accepts it into a real
#: folder (or imports loose files, V2a).
INBOX_DIRNAME = "_bandeja"


def inbox_dir(root: Optional[Path] = None) -> Path:
    """The device inbox folder under the library root."""
    return (root if root is not None else library_root()) / INBOX_DIRNAME


def store_path(path: Union[str, Path]) -> str:
    """The form to persist for `path`.

    Relative to the library root when the file lives under it,
    absolute (resolved) otherwise.
    """
    resolved = Path(path).resolve()
    try:
        return str(resolved.relative_to(library_root()))
    except ValueError:
        return str(resolved)


def resolve_stored_path(stored: Union[str, Path]) -> Path:
    """Absolute path for a stored value, against the CURRENT root.

    Absolute stored values (content outside the root, legacy rows) are
    returned untouched; relative ones hang from the current root —
    which is what makes a moved library resolve again.
    """
    path = Path(stored)
    if path.is_absolute():
        return path
    return library_root() / path


def relativize_stored_paths(db: Session) -> int:
    """Maintenance: rewrite stored paths under the root to relative form.

    Covers `MediaAsset.file_path` and the resources' `source_path` —
    the path columns the scanner writes. Returns how many rows changed
    and commits. MANUAL ONLY: nothing calls this automatically; it is
    the rehearsed step for migrating an existing library onto the root.
    """
    from backend.app.models.resource import LearningResource, MediaAsset

    def relativized(stored: str) -> Optional[str]:
        # Only ABSOLUTE stored values are candidates: a relative one is
        # already in stored form (feeding it to store_path would resolve
        # it against the process CWD, not against the root).
        if not Path(stored).is_absolute():
            return None
        candidate = store_path(stored)
        return candidate if candidate != stored else None

    changed = 0
    for asset in db.scalars(select(MediaAsset)).all():
        new_value = relativized(asset.file_path)
        if new_value is not None:
            asset.file_path = new_value
            changed += 1
    for resource in db.scalars(select(LearningResource)).all():
        if resource.source_path:
            new_value = relativized(resource.source_path)
            if new_value is not None:
                resource.source_path = new_value
                changed += 1
    db.commit()
    return changed
