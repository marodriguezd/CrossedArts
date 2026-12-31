"""Stream ladder execution (V5a): pipe slots and the ffmpeg pipe.

Decision 8 of the vision caps simultaneous playbacks to protect the
host's CPU: two at a time when they are light, transcoding one at a
time. The rungs that cost CPU are the PIPED ones — remux (stream copy
through ffmpeg) and transcode (a full re-encode). Serving the file
as-is is a static FileResponse (sendfile, no process, no pipe), so it
does not consume a slot: the rule's cost is the host's CPU and that is
what the caps ration. The caps are therefore:

* piped streams (remux + transcode together): at most 2 active;
* transcodes: at most 1 active.

A request that arrives at the cap is refused BEFORE ffmpeg starts
(the API answers 429 `STREAM_BUSY`), and every acquired slot is
released when its stream ends — by exhaustion, by error or by the
client going away.
"""
from __future__ import annotations

import subprocess
import threading
from pathlib import Path
from typing import Iterator, List, Optional

from backend.app.services.media_probe import (
    VIA_REMUX,
    VIA_TRANSCODE,
    MediaProbe,
    Rung,
)

MAX_PIPED_STREAMS = 2
MAX_TRANSCODE_STREAMS = 1

_CHUNK_SIZE = 64 * 1024

#: Fragmented MP4: the only MP4 flavour that can be written to a pipe
#: (the index travels in fragments instead of a final `moov` atom).
FRAGMENTED_MP4_FLAGS = "frag_keyframe+empty_moov+default_base_moof"

#: 720p ceiling for transcodes, never upscaling: the ladder's job is
#: making playback possible on a house device, not re-mastering. The
#: comma inside `min()` is escaped: ffmpeg's filtergraph parser would
#: otherwise read it as a filter separator even in argv form.
TRANSCODE_SCALE_FILTER = "scale=-2:min(720\\,ih)"
TRANSCODE_PRESET = "veryfast"


class StreamSlots:
    """Thread-safe counters for the piped rungs (see module docstring)."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._piped = 0
        self._transcodes = 0

    def acquire(self, via: str) -> bool:
        """Take a slot for `via` (remux/transcode); False when at the cap."""
        with self._lock:
            if via not in (VIA_REMUX, VIA_TRANSCODE):
                return True  # serve never consumes a slot
            if self._piped >= MAX_PIPED_STREAMS:
                return False
            if via == VIA_TRANSCODE and self._transcodes >= MAX_TRANSCODE_STREAMS:
                return False
            self._piped += 1
            if via == VIA_TRANSCODE:
                self._transcodes += 1
            return True

    def release(self, via: str) -> None:
        """Give a slot back; releasing an untaken slot is a no-op."""
        with self._lock:
            if via not in (VIA_REMUX, VIA_TRANSCODE):
                return
            if self._piped > 0:
                self._piped -= 1
            if via == VIA_TRANSCODE and self._transcodes > 0:
                self._transcodes -= 1

    def snapshot(self) -> dict:
        with self._lock:
            return {"piped": self._piped, "transcodes": self._transcodes}


#: The one slot manager of the process: the caps are per host, not
#: per request, so the counters must be shared by every stream.
stream_slots = StreamSlots()


def build_ffmpeg_command(
    binary: str, source: Path, via: str, rung: Rung, probe: MediaProbe
) -> List[str]:
    """The ffmpeg invocation for one piped rung, writing to stdout.

    Remux is a stream copy into the rung's target container.
    Transcode always lands on H.264/AAC in fragmented MP4 (audio-only
    sources get an audio-only MP4), scaled down to the 720p ceiling.
    """
    command = [binary, "-nostdin", "-v", "error", "-i", str(source)]
    has_video = probe.video_codec is not None
    if via == VIA_REMUX:
        command += ["-c", "copy"]
        if rung.target_container == "webm":
            command += ["-f", "webm", "pipe:1"]
        else:
            command += ["-movflags", FRAGMENTED_MP4_FLAGS, "-f", "mp4", "pipe:1"]
        return command
    # Transcode.
    if has_video:
        command += [
            "-c:v", "libx264",
            "-preset", TRANSCODE_PRESET,
            "-vf", TRANSCODE_SCALE_FILTER,
            "-c:a", "aac",
        ]
    else:
        command += ["-vn", "-c:a", "aac"]
    command += ["-movflags", FRAGMENTED_MP4_FLAGS, "-f", "mp4", "pipe:1"]
    return command


def start_pipe(
    binary: str, source: Path, via: str, rung: Rung, probe: MediaProbe
) -> subprocess.Popen:
    """Start ffmpeg for a piped rung. Raises OSError when it cannot start."""
    command = build_ffmpeg_command(binary, source, via, rung, probe)
    return subprocess.Popen(
        command,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )


def pipe_stream(proc: subprocess.Popen, via: str, slots: Optional[StreamSlots] = None) -> Iterator[bytes]:
    """Yield ffmpeg's stdout; ALWAYS reap the process and free the slot.

    The `finally` is the contract: it runs when the pipe is exhausted
    (ffmpeg finished), when the response is closed early (the client
    disconnected and Starlette closes the generator) and when reading
    fails — so neither a zombie ffmpeg nor a leaked slot can outlive
    a stream.
    """
    manager = slots if slots is not None else stream_slots
    try:
        assert proc.stdout is not None
        while True:
            chunk = proc.stdout.read(_CHUNK_SIZE)
            if not chunk:
                break
            yield chunk
    finally:
        try:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait(timeout=5)
        finally:
            manager.release(via)
