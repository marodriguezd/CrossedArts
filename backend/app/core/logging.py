"""CrossedArts structured logging. Never log API keys, secrets, personal data, or full file/model contents."""
import logging
import os

_ROOT_LOGGER_NAME = "crossedarts"
_configured = False


def configure_logging(level: str | None = None) -> None:
    """Configure the project root logger exactly once."""
    global _configured
    if _configured:
        return

    resolved_level = (level or os.getenv("CROSSEDARTS_LOG_LEVEL", "INFO")).upper()
    handler = logging.StreamHandler()
    handler.setFormatter(
        logging.Formatter(
            fmt="%(asctime)s %(levelname)-7s [%(name)s] %(message)s",
            datefmt="%H:%M:%S",
        )
    )

    root = logging.getLogger(_ROOT_LOGGER_NAME)
    root.setLevel(getattr(logging, resolved_level, logging.INFO))
    root.addHandler(handler)
    # No propagation: avoids duplicate messages when the host app already
    # configured the Python root logger.
    root.propagate = False
    _configured = True


def get_logger(name: str) -> logging.Logger:
    """Return a project logger (`crossedarts.<name>`)."""
    configure_logging()
    return logging.getLogger(f"{_ROOT_LOGGER_NAME}.{name}")
