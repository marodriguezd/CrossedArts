"""Watched library folder (V1 foundations, vision decision 6).

A watchdog observer watches the library root recursively. Events are
coalesced with a quiet window: each burst (re)arms ONE timer, and when
the window elapses with no new events a single `scan_directory` pass
runs over the root in its own session. The pass is atomic (P2), so a
burst that lands mid-copy simply catalogs what is complete and the
rest enters on the next burst; the watcher records the outcome and
keeps watching either way — a failed pass never kills the watcher.
"""
import threading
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
        self.last_scan_at: Optional[datetime] = None
        self.last_result: Optional[ScanResult] = None
        self.last_error: Optional[str] = None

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

    def run_scan(self) -> Optional[ScanResult]:
        """Run one cataloguing pass over the root in its own session.

        Never raises: the outcome is recorded (`last_result` /
        `last_error`) and the watcher keeps watching.
        """
        session = None
        try:
            session = self._new_session()
            result = ScannerManager(session).scan_directory(str(self.root))
            self.last_result = result
            self.last_error = None
            if result.errors:
                logger.warning(
                    "Pasada automática de biblioteca con errores: %s", result.errors
                )
            return result
        except Exception as e:  # The watcher must survive any pass failure.
            self.last_error = str(e)
            logger.error("Error en la pasada automática de biblioteca: %s", e)
            return None
        finally:
            self.last_scan_at = datetime.now(timezone.utc)
            if session is not None:
                session.close()

    def _new_session(self):
        if self._session_factory is not None:
            return self._session_factory()
        # Importada al llamar: los tests parchean la factoría con su BD.
        from backend.app.core.database import SessionLocal

        return SessionLocal()


# App-wide singleton, started/stopped from the FastAPI lifespan.
library_watcher = LibraryWatcher()
