"""Offline tests for encrypted worker output, using only synthetic inputs."""

import base64
import gzip
import os
import unittest
from unittest.mock import patch

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

if __package__:
    from . import return_channel as channel
else:
    import return_channel as channel


CONTEXT = ("ratepro-sg-cpu-12345", "b" * 40, "d" * 64)
PAYLOAD = b'{"entries":[]}'


def frames(recipient, compressed, context=CONTEXT):
    public = serialization.load_der_public_key(base64.b64decode(recipient, validate=True))
    key = AESGCM.generate_key(bit_length=256)
    wrapped = public.encrypt(key, padding.OAEP(
        mgf=padding.MGF1(hashes.SHA256()), algorithm=hashes.SHA256(), label=None
    ))
    aad = ("ratepro-v1|" + "|".join(context)).encode()
    nonce = os.urandom(12)
    sealed = AESGCM(key).encrypt(nonce, compressed, aad)
    encoded = base64.b64encode(wrapped + nonce + sealed[-16:] + sealed[:-16]).decode()
    chunks = [encoded[i:i + 3000] for i in range(0, len(encoded), 3000)]
    return [f"RP1:{i}:{len(chunks)}:{chunk}" for i, chunk in enumerate(chunks)]


class ReturnChannelTests(unittest.TestCase):
    def test_backfill_recovers_missing_chunks_once(self):
        receiver = channel.Receiver(*CONTEXT)
        body = b'{"entries":["' + base64.b64encode(os.urandom(8000)) + b'"]}'
        lines = frames(receiver.recipient, gzip.compress(body))
        self.assertGreater(len(lines), 2)
        self.assertIsNone(receiver.feed("container startup"))
        self.assertFalse(receiver.started)
        for line in reversed(lines[1:]):
            self.assertIsNone(receiver.feed("2027-01-01T00:00:00Z stdout F " + line + "\r\n"))
            self.assertIsNone(receiver.feed(line))
        self.assertTrue(receiver.started)
        self.assertEqual(receiver.count, len(lines) - 1)
        self.assertIsNone(receiver.feed("RP1-DONE"))
        self.assertEqual(receiver.feed(lines[0]), body)
        self.assertIsNone(receiver.feed(lines[0]))
        self.assertEqual(receiver.count, len(lines))

    def test_malformed_or_conflicting_frames_fail_without_echo(self):
        receiver = channel.Receiver(*CONTEXT)
        receiver.feed("RP1-START")
        self.assertTrue(receiver.started)
        receiver.feed("RP1:0:2:" + "A" * 3000)
        for line in ["RP1-ERROR", "RP1:secret", "RP1:-1:2:AAAA", "RP1:2:2:AAAA",
                     "RP1:0:1:secret!", "RP1:0:2:AAAA", "RP1:1:2:AAA", "RP1:1:2:" + "A" * 3004,
                     "RP1:4000:4001:AAAA", "RP1:0:2:" + "B" * 3000, "RP1:2:3:AAAA",
                     "RP1:0:1:" + "A" * 5000]:
            with self.subTest(prefix=line[:12]), self.assertRaises(channel.ChannelError) as exc:
                receiver.feed(line)
            self.assertRegex(str(exc.exception), r"^(?:worker-error|return-(?:line|frame|conflict))$")
        self.assertEqual(receiver.count, 1)

    def test_reject_replay_and_wrong_context(self):
        old = channel.Receiver(*CONTEXT)
        for context in [CONTEXT, ("ratepro-sg-cpu-99999", *CONTEXT[1:]),
                        (CONTEXT[0], "c" * 40, CONTEXT[2]), (*CONTEXT[:2], "a" * 64)]:
            receiver = channel.Receiver(*CONTEXT)
            public = old.recipient if context == CONTEXT else receiver.recipient
            line, = frames(public, gzip.compress(PAYLOAD), context)
            with self.subTest(context=context), self.assertRaisesRegex(channel.ChannelError, "^return-auth$"):
                receiver.feed(line)

    def test_tampered_ciphertext_fails_before_inflation(self):
        receiver = channel.Receiver(*CONTEXT)
        line, = frames(receiver.recipient, gzip.compress(PAYLOAD))
        changed = line[:-8] + ("A" if line[-8] != "A" else "B") + line[-7:]
        with patch.object(channel.zlib, "decompressobj") as inflate:
            with self.assertRaisesRegex(channel.ChannelError, "^return-auth$"):
                receiver.feed(changed)
            inflate.assert_not_called()

    def test_single_member_and_bounded_output(self):
        compressed = gzip.compress(PAYLOAD)
        with patch.object(channel, "MAX_ENVELOPE", len(PAYLOAD)):
            for data in [compressed[:-1], compressed * 2, compressed + b"extra",
                         gzip.compress(b"Z" * 100_000), b"invalid"]:
                receiver = channel.Receiver(*CONTEXT)
                line, = frames(receiver.recipient, data)
                with self.assertRaisesRegex(channel.ChannelError, "^return-gzip$"):
                    receiver.feed(line)
            receiver = channel.Receiver(*CONTEXT)
            line, = frames(receiver.recipient, compressed)
            self.assertEqual(receiver.feed(line), PAYLOAD)
