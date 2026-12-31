"""Watched library folder (V1 foundations, vision decision 6).

A watchdog observer watches the library root recursively. Events are
coalesced with a quiet window: each burst (re)arms ONE timer, and when
the window elapses with no new events a single `scan_directory` pass
runs over the root in its own session. The pass is atomic (P2), so a
burst that lands mid-copy simply catalogs what is complete and the
rest enters on the next burst; the watcher records the outcome and
keeps watching either way — a failed pass never kills the watcher.

Every pass, whatever triggered it (the watcher's own debounce, a
manual request or a loose-file import — V2a), runs through the same
`run_scan` and is appended to a bounded in-memory history so the
magic stays inspectable: what ran, when, from where, and how it went.
"""
import threading
from collections import deque
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable, Optional

from watchdog.events import FileSystemEvent, FileSystemEventHandler
from watchdog.observers import Observer
from watchdog.observers.api import BaseObserver

from backend.app.core.library_paths import library_root
from backend.app.core.logging import get_logger
from backend.app.services.scanner import ScannerManager, ScanResult

logger = get_logger("services.library_watcher")

DEFAULT_DEBOUNCE_SECONDS = 2.0

# How many passes the in-memory history keeps (V2a). Bounded on
# purpose: it is a recent-activity window, not an audit log.
HISTORY_LIMIT = 20

# Who can trigger a pass. The watcher itself is the default; the API
# passes "manual" / "import" so the history says where a pass came from.
ORIGIN_WATCHER = "watcher"
ORIGIN_MANUAL = "manual"
ORIGIN_IMPORT = "import"


@dataclass(frozen=True)
class ScanPassRecord:
    """One executed pass: when, who triggered it, and how it went.

    `result` is None when the pass itself blew up (session factory,
    database) before `scan_directory` could return; `error` carries
    the failure in that case. Per-resource problems are NOT this:
    they live inside `result.errors` (the atomic pass rolls back).
    """

    scanned_at: datetime
    origin: str
    result: Optional[ScanResult]
    error: Optional[str]


class _CoalescingHandler(FileSystemEventHandler):
    """Every filesystem event just pokes the watcher's debounce timer."""

    def __init__(self, watcher: "LibraryWatcher"):
        super().__init__()
        self._watcher = watcher

    def on_any_event(self, event: FileSystemEvent) -> None:
        self._watcher.notify_event()


class LibraryWatcher:
    """Debounced auto-cataloguing over the library root."""

    def __init__(
        self,
        root: Optional[Path] = None,
        session_factory: Optional[Callable] = None,
        debounce_seconds: float = DEFAULT_DEBOUNCE_SECONDS,
    ):
        self._root_override = Path(root) if root is not None else None
        self._session_factory = session_factory
        self._debounce_seconds = debounce_seconds
        self._observer: Optional[BaseObserver] = None
        self._timer: Optional[threading.Timer] = None
        self._lock = threading.Lock()
        self._scan_lock = threading.Lock()
        self._history: deque[ScanPassRecord] = deque(maxlen=HISTORY_LIMIT)
        self.last_scan_at: Optional[datetime] = None
        self.last_result: Optional[ScanResult] = None
        self.last_error: Optional[str] = None
        self.last_origin: Optional[str] = None

    @property
    def root(self) -> Path:
        return self._root_override or library_root()

    @property
    def is_running(self) -> bool:
        return self._observer is not None and self._observer.is_alive()

    def start(self) -> None:
        with self._lock:
            if self.is_running:
                return
            root = self.root
            root.mkdir(parents=True, exist_ok=True)
            observer = Observer()
            observer.schedule(_CoalescingHandler(self), str(root), recursive=True)
            observer.start()
            self._observer = observer
            logger.info("Vigilante de biblioteca activo sobre %s", root)

    def stop(self) -> None:
        with self._lock:
            timer, self._timer = self._timer, None
            observer, self._observer = self._observer, None
        if timer is not None:
            timer.cancel()
        if observer is not None:
            observer.stop()
            observer.join(timeout=5)

    def notify_event(self) -> None:
        """(Re)arm the debounce timer: one scan per quiet window."""
        with self._lock:
            if self._timer is not None:
                self._timer.cancel()
            timer = threading.Timer(self._debounce_seconds, self._debounce_fired)
            timer.daemon = True
            self._timer = timer
            timer.start()

    def _debounce_fired(self) -> None:
        with self._lock:
            self._timer = None
        self.run_scan()

    @property
    def history(self) -> list[ScanPassRecord]:
        """Recorded passes, newest first (at most HISTORY_LIMIT)."""
        return list(reversed(self._history))

    def run_scan(self, origin: str = ORIGIN_WATCHER) -> Optional[ScanResult]:
        """Run one cataloguing pass over the root in its own session.

        The single execution path for every pass — the debounce, a
        manual request and an import all land here, and every run is
        appended to the history with its `origin`. Passes serialise
        on a lock: a burst that fires while an import scan is running
        waits its turn instead of interleaving sessions.

        Never raises: the outcome is recorded (`last_result` /
        `last_error`, plus the history entry) and the watcher keeps
        watching.
        """
        with self._scan_lock:
            return self._run_scan(origin)

    def _run_scan(self, origin: str) -> Optional[ScanResult]:
        session = None
        result: Optional[ScanResult] = None
        error: Optional[str] = None
        try:
            session = self._new_session()
            result = ScannerManager(session).scan_directory(str(self.root))
            self.last_result = result
            self.last_error = None
            if result.errors:
                logger.warning(
                    "Pasada de biblioteca (%s) con errores: %s", origin, result.errors
                )
        except Exception as e:  # The watcher must survive any pass failure.
            error = str(e)
            self.last_error = error
            logger.error("Error en la pasada de biblioteca (%s): %s", origin, e)
            result = None
        finally:
            scanned_at = datetime.now(timezone.utc)
            self.last_scan_at = scanned_at
            self.last_origin = origin
            if session is not None:
                session.close()
        self._history.append(
            ScanPassRecord(
                scanned_at=scanned_at, origin=origin, result=result, error=error
            )
        )
        return result

    def _new_session(self):
        if self._session_factory is not None:
            return self._session_factory()
        # Importada al llamar: los tests parchean la factoría con su BD.
        from backend.app.core.database import SessionLocal

        return SessionLocal()


# App-wide singleton, started/stopped from the FastAPI lifespan.
library_watcher = LibraryWatcher()
