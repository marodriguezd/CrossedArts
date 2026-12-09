"""Domain failures that carry the HTTP answer they deserve. The code is part of the error, never guessed from its message; a non-`DomainError` failure stays a 500."""


class DomainError(ValueError):
    """Base class for a failure with a stable public code and status."""

    code = "DOMAIN_ERROR"
    http_status = 422
