"""Receive a single encrypted capture from one verified Pod's log stream."""

import base64
import re
import zlib

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM


MAX_ENVELOPE = 10_670_000  # Same uncompressed bound as verify.ts.
MAX_CHUNKS = 4_000
CHARS = 3_000
FRAME = re.compile(r"RP1:(0|[1-9][0-9]{0,3}):([1-9][0-9]{0,3}):([A-Za-z0-9+/]+={0,2})")


class ChannelError(Exception):
    """Only fixed error codes may reach the controller."""


class Receiver:
    def __init__(self, name, sha, worker_hash):
        self._aad = f"ratepro-v1|{name}|{sha}|{worker_hash}".encode("utf-8")
        self._private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        der = self._private.public_key().public_bytes(
            serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo
        )
        self.recipient = base64.b64encode(der).decode("ascii")
        self.started = False
        self._total = None
        self._chunks = {}

    @property
    def count(self):
        return len(self._chunks)

    def feed(self, line: str) -> bytes | None:
        # Some container runtimes prepend a timestamp or a stdout label.
        if not isinstance(line, str) or len(line) > 4096:
            raise ChannelError("return-line")
        line = line.strip()
        marker = re.search(r"(?<!\S)RP1[:-]", line)
        if marker is None:
            return None
        line = line[marker.start():]
        if line == "RP1-ERROR":
            raise ChannelError("worker-error")
        if line == "RP1-START":
            self.started = True
            return None
        if line == "RP1-DONE":
            # Backfill can arrive out of order. Only a complete capture counts.
            return None

        match = FRAME.fullmatch(line)
        if not match:
            raise ChannelError("return-frame")
        index, total, chunk = match.groups()
        index, total = int(index), int(total)
        if (not index < total <= MAX_CHUNKS or len(chunk) > CHARS or len(chunk) % 4
                or (index < total - 1 and (len(chunk) != CHARS or "=" in chunk))):
            raise ChannelError("return-frame")
        if self._total is not None and total != self._total:
            raise ChannelError("return-conflict")
        if index in self._chunks:
            if self._chunks[index] != chunk:
                raise ChannelError("return-conflict")
            return None
        self.started = True
        self._total = total
        self._chunks[index] = chunk
        if self.count < total:
            return None

        encoded = "".join(self._chunks[i] for i in range(total))
        try:
            return self._open(encoded)
        finally:
            self._private = None

    def _open(self, encoded):
        # RSA-OAEP wrapped key (256 bytes), IV (12), GCM tag (16), ciphertext.
        try:
            data = base64.b64decode(encoded, validate=True)
            if len(data) <= 284 or base64.b64encode(data).decode("ascii") != encoded:
                raise ChannelError("return-frame")
            key = self._private.decrypt(data[:256], padding.OAEP(
                mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None
            ))
            if len(key) != 32:
                raise ChannelError("return-auth")
            compressed = AESGCM(key).decrypt(data[256:268], data[284:] + data[268:284], self._aad)
        except (ValueError, InvalidTag):
            raise ChannelError("return-auth") from None

        # Authenticate first, then allow exactly one bounded gzip member.
        decoder = zlib.decompressobj(16 + zlib.MAX_WBITS)
        try:
            payload = decoder.decompress(compressed, MAX_ENVELOPE + 1)
        except zlib.error:
            raise ChannelError("return-gzip") from None
        if not payload or len(payload) > MAX_ENVELOPE or not decoder.eof or decoder.unused_data:
            raise ChannelError("return-gzip")
        # Leave untrusted JSON parsing to the credential-free verifier.
        return payload
