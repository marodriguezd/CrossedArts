import uuid
from datetime import datetime, timezone


def utc_now_naive() -> datetime:
    """Returns a timezone-naive UTC datetime for safe SQLite interaction."""
    return datetime.now(timezone.utc).replace(tzinfo=None)


def host_wake_mac() -> str | None:
    """The host's Wake-on-LAN MAC address, or None when none is readable.

    `uuid.getnode()` returns a 48-bit integer, but its contract has a
    trap: when it cannot find a real hardware address it fabricates
    one with the multicast bit set (the low bit of the first octet,
    bit 40 here). A fabricated value must never be published as a
    MAC — devices would broadcast their wake packets at an address
    that belongs to nobody, and the host would never wake. Only a
    non-zero unicast value is formatted, as lowercase
    `aa:bb:cc:dd:ee:ff`.
    """
    node = uuid.getnode()
    if node == 0 or node & (1 << 40):
        return None
    return ":".join(
        f"{(node >> shift) & 0xFF:02x}" for shift in (40, 32, 24, 16, 8, 0)
    )
