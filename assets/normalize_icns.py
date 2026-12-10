"""Canonicalize the chunk order emitted by Tauri's ICNS icon generator."""

import struct
import sys
from pathlib import Path


def normalize(path: Path) -> None:
    data = path.read_bytes()
    if data[:4] != b"icns" or len(data) < 8:
        raise ValueError(f"not an ICNS image: {path}")

    expected_size, = struct.unpack_from(">I", data, 4)
    if expected_size != len(data):
        raise ValueError(f"invalid ICNS image size: {path}")

    chunks = []
    offset = 8
    while offset < len(data):
        if offset + 8 > len(data):
            raise ValueError(f"truncated ICNS chunk header: {path}")
        size, = struct.unpack_from(">I", data, offset + 4)
        if size < 8 or offset + size > len(data):
            raise ValueError(f"invalid ICNS chunk size: {path}")
        chunks.append(data[offset:offset + size])
        offset += size

    chunks.sort(key=lambda chunk: (chunk[:4], chunk[8:]))
    canonical = b"".join(chunks)
    path.write_bytes(b"icns" + struct.pack(">I", len(canonical) + 8) + canonical)


if __name__ == "__main__":
    normalize(Path(sys.argv[1]))
