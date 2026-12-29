"""P4 parity: the scandir `iter_files_bounded` yields the historical sequence.

The reference below is a verbatim copy of the pre-P4 os.walk
implementation. Both walks run over the same edge-case tree and their
yielded sequences must be identical, element by element, for every
depth and extension set — with exactly one decided divergence: since
P5 (decision by Miguel, 2026-12-29) file symlinks, broken ones
included, are omitted by the current walk, so the legacy sequence is
compared minus its symlinked files. Non-regular files (the FIFO) are
still yielded by both.
"""
import os
from pathlib import Path
from typing import Iterator, List

import pytest

from backend.app.services.scanner import (
    BOOK_EXTENSIONS,
    VIDEO_EXTENSIONS,
    iter_files_bounded,
)


def _iter_files_bounded_legacy(
    path: Path, extensions: List[str], max_depth: int
) -> Iterator[Path]:
    """Verbatim copy of the pre-P4 os.walk implementation (reference)."""
    path = Path(path)
    if not path.is_dir():
        return
    root_depth = len(path.parts)
    for root_dir, dirnames, filenames in os.walk(path):
        current_depth = len(Path(root_dir).parts) - root_depth
        # Stay within the depth limit and never follow symlinks.
        dirnames[:] = sorted(
            d for d in dirnames if not (Path(root_dir) / d).is_symlink()
        )
        if current_depth >= max_depth:
            dirnames[:] = []
        for filename in sorted(filenames):
            candidate = Path(root_dir) / filename
            if candidate.suffix.lower() in extensions:
                yield candidate


def _without_file_symlinks(paths: List[Path]) -> List[Path]:
    """The legacy sequence minus the files P5 omits: file symlinks."""
    return [p for p in paths if not p.is_symlink()]


def _touch(path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x")


@pytest.fixture(name="tree")
def tree_fixture(tmp_path: Path) -> Path:
    root = tmp_path / "lib"
    root.mkdir()
    # Root files: suffix edge cases and codepoint sort order.
    for name in (
        "b.mp4", "A.MP4", "a.mkv", "noext", ".mp4", "clip.", "..mp4",
        "x.tar.mp4", "z.txt", "book.pdf", "book.epub",
    ):
        _touch(root / name)
    # Subdirectories in an order where codepoint sort differs from
    # case-insensitive and numeric sort: '10' < '2' < 'B' < 'a'.
    _touch(root / "10" / "f10.mp4")
    _touch(root / "2" / "f2.mp4")
    _touch(root / "B" / "fb.mp4")
    _touch(root / "a" / "fa.mp4")
    _touch(root / "dir.with.dots" / "inner.mp4")
    (root / "vacio").mkdir()
    # Depth chain under B: d1=2, d2=3, d3=4, d4=5 (root is depth 0).
    for i in range(1, 5):
        _touch(root / "B" / Path(*[f"d{j}" for j in range(1, i + 1)]) / f"deep{i}.mp4")
    # Symlinks: to a directory (never descended), to a file and broken
    # (yielded by the legacy walk; omitted by the current one since P5).
    os.symlink(root / "B", root / "link-dir")
    os.symlink(root / "b.mp4", root / "link-file.mp4")
    os.symlink(root / "missing.mp4", root / "broken.mp4")
    if hasattr(os, "mkfifo"):
        os.mkfifo(root / "pipe.mp4")
    # Unreadable directory: both walks skip it in silence.
    _touch(root / "unreadable" / "secret.mp4")
    (root / "unreadable").chmod(0)
    try:
        yield root
    finally:
        (root / "unreadable").chmod(0o755)


@pytest.mark.parametrize("max_depth", [0, 1, 2, 3, 5, 8])
@pytest.mark.parametrize(
    "extensions",
    [VIDEO_EXTENSIONS, BOOK_EXTENSIONS, [".mp4"], [".txt"], []],
)
def test_scandir_sequence_matches_legacy(tree: Path, extensions, max_depth):
    expected = _without_file_symlinks(
        list(_iter_files_bounded_legacy(tree, extensions, max_depth))
    )
    actual = list(iter_files_bounded(tree, extensions, max_depth))
    assert actual == expected


def test_root_level_files_at_depth_zero(tree: Path):
    # The golden set is derived through pathlib on purpose: the suffix
    # rule is the running runtime's ('..mp4' has a suffix on 3.11 and
    # none on 3.14; 'clip.' the reverse). What this test pins is WHICH
    # root entries are files for the walk (the FIFO included, symlinks
    # and directories excluded) and their sorted order.
    # A root entry is a candidate file iff is_dir() (following links)
    # is False and it is not a symlink — the same classification the
    # walk applies.
    expected = sorted(
        p.name for p in tree.iterdir()
        if not p.is_dir() and not p.is_symlink()
        and Path(p.name).suffix.lower() in VIDEO_EXTENSIONS
    )
    names = [p.name for p in iter_files_bounded(tree, VIDEO_EXTENSIONS, 0)]
    assert names == expected
    assert "pipe.mp4" in names  # non-regular files are yielded
    assert "link-file.mp4" not in names  # file symlinks omitted since P5
    assert "broken.mp4" not in names  # broken symlinks omitted too


def test_symlinked_directory_is_never_descended(tree: Path):
    yielded = list(iter_files_bounded(tree, VIDEO_EXTENSIONS, 8))
    assert yielded  # sanity: the tree does yield files
    assert all("link-dir" not in p.parts for p in yielded)


def test_root_may_be_a_symlink_to_a_directory(tree: Path):
    link_root = tree / "link-dir"
    expected = _without_file_symlinks(
        list(_iter_files_bounded_legacy(link_root, VIDEO_EXTENSIONS, 3))
    )
    actual = list(iter_files_bounded(link_root, VIDEO_EXTENSIONS, 3))
    assert actual == expected
    assert actual  # the target's files are walked through the link root


def test_non_directory_roots_yield_nothing(tree: Path, tmp_path: Path):
    a_file = tree / "b.mp4"
    missing = tmp_path / "does-not-exist"
    for root in (a_file, missing):
        assert list(iter_files_bounded(root, VIDEO_EXTENSIONS, 3)) == []
        assert list(_iter_files_bounded_legacy(root, VIDEO_EXTENSIONS, 3)) == []


def test_root_as_string_path(tree: Path):
    expected = _without_file_symlinks(
        list(_iter_files_bounded_legacy(tree, VIDEO_EXTENSIONS, 2))
    )
    actual = list(iter_files_bounded(str(tree), VIDEO_EXTENSIONS, 2))
    assert actual == expected
