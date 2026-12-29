import asyncio
import os
import sqlite3
import sys
import tempfile
import threading
import time
import unittest
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

DESKTOP_DIR = Path(__file__).resolve().parent.parent / "desktop"
if str(DESKTOP_DIR) not in sys.path:
    sys.path.insert(0, str(DESKTOP_DIR))


class MailboxPerfTests(unittest.TestCase):
    def test_open_with_focus_checks_and_migrates_each_inode_once(self):
        import mailbox

        with tempfile.TemporaryDirectory() as td:
            db = Path(td) / "mailbox.db"
            now = 1_700_000_000.0
            mailbox.observe("reminder", "Check deploy", path=db)
            mailbox.focus_set(topic="deploy", now=now - 30, path=db)
            with closing(sqlite3.connect(db)) as conn:
                for column in ("work_id", "kept", "revision"):
                    conn.execute(f"ALTER TABLE items DROP COLUMN {column}")

            statements = []
            connect = sqlite3.connect

            def traced(*args, **kwargs):
                conn = connect(*args, **kwargs)
                conn.set_trace_callback(statements.append)
                return conn

            with mock.patch.object(mailbox, "_CHECKED_INODES", set()), mock.patch.object(sqlite3, "connect", traced):
                for ts in (now, now + 5):
                    focus, items = mailbox.open_with_focus(ts, touch=True, path=db)
                    self.assertEqual(focus["topic"], "deploy")
                    self.assertEqual([item["summary"] for item in items], ["Check deploy"])
                    self.assertEqual([items[0][key] for key in ("work_id", "kept", "revision")], [None, False, 1])
                st = db.stat()
                self.assertIn((st.st_dev, st.st_ino, mailbox.SCHEMA_VERSION), mailbox._CHECKED_INODES)
                self.assertEqual(statements.count("PRAGMA quick_check(1)"), 1)
                self.assertEqual(statements.count("PRAGMA journal_mode"), 1)
                self.assertEqual(statements.count("PRAGMA synchronous = NORMAL"), 2)
                self.assertEqual(statements.count("PRAGMA foreign_keys = ON"), 2)
                with closing(connect(db)) as conn:
                    columns = {row[1] for row in conn.execute("PRAGMA table_info(items)")}
                    self.assertTrue({"work_id", "kept", "revision"} <= columns)

                replacement = db.with_name("replacement.db")
                with closing(connect(replacement)) as conn:
                    conn.execute(f"PRAGMA user_version = {mailbox.SCHEMA_VERSION}")
                replacement.replace(db)
                with self.assertRaisesRegex(mailbox.Unavailable, "incomplete"):
                    mailbox.open_with_focus(now, path=db)
                self.assertEqual(statements.count("PRAGMA quick_check(1)"), 2)
                replacement.write_bytes(b"not sqlite")
                replacement.replace(db)
                with self.assertRaises(mailbox.Unavailable):
                    mailbox.open_with_focus(now, path=db)

    def test_single_asks_retries_after_a_locked_open(self):
        import mailbox

        with tempfile.TemporaryDirectory() as td, mock.patch.object(mailbox, "_CHECKED_INODES", set()), \
             mock.patch.object(mailbox, "_single_asks", wraps=mailbox._single_asks,
                               side_effect=[sqlite3.OperationalError("locked"), mock.DEFAULT]) as single, \
             mock.patch.object(mailbox, "_say_once"):
            db = Path(td) / "mailbox.db"
            mailbox.open_with_focus(None, path=db)
            self.assertFalse(mailbox._CHECKED_INODES)
            mailbox.open_with_focus(None, path=db)
            self.assertTrue(mailbox._CHECKED_INODES)
            mailbox.open_with_focus(None, path=db)
            self.assertEqual(single.call_count, 2)


class MacHotPathTests(unittest.IsolatedAsyncioTestCase):
    def test_mac_pid_commands_uses_libproc_without_spawning_ps(self):
        import desk

        if not desk.IS_MAC:
            self.skipTest("macOS-only libproc path")
        with mock.patch("subprocess.run") as run:
            commands = desk._mac_pid_commands([os.getpid()])
        run.assert_not_called()
        self.assertIn("python", commands[os.getpid()].lower())

    def test_mac_pid_commands_only_asks_ps_for_unresolved_pids(self):
        import desk

        with mock.patch.object(desk, "IS_MAC", True), \
             mock.patch.object(desk, "_mac_proc_pidpath", side_effect=["/app", "/app", ""]), \
             mock.patch("subprocess.run", return_value=SimpleNamespace(stdout="22 /other\n")) as run:
            self.assertEqual(desk._mac_pid_commands([11]), {11: "/app"})
            run.assert_not_called()
            self.assertEqual(desk._mac_pid_commands([11, 22]), {11: "/app", 22: "/other"})
            self.assertEqual(run.call_args.args[0], ["/bin/ps", "-p", "22", "-o", "pid=,command="])

    async def test_silent_poll_reads_the_pause_once_across_workers(self):
        import desk

        mac = desk._Mac()
        mac.media_key_enabled = False
        with mock.patch.dict(os.environ, ROOK_DISABLE_MEDIA="0"), \
             mock.patch.object(mac, "_mac_scriptable_player_outputting", return_value=False) as active, \
             mock.patch("subprocess.run") as run:
            self.assertEqual(mac._mac_players(0.5), {})
            run.assert_not_called()
            active.return_value = True
            run.return_value = SimpleNamespace(returncode=0, stdout='{"com.spotify.client":{"state":"playing","volume":80}}')
            bus = mac.mpris_list()[0]["bus"]
            active.return_value = False
            run.return_value.stdout = '{"com.spotify.client":{"state":"paused","volume":80}}'

            def poll():
                listed = mac.mpris_list()
                self.assertEqual(listed[0]["bus"], bus)
                return mac.mpris_properties(bus, "org.mpris.MediaPlayer2.Player")

            self.assertEqual((await asyncio.to_thread(poll))["PlaybackStatus"], "Paused")
            self.assertEqual(mac.mpris_list(), [])
            self.assertEqual(run.call_count, 2)
            self.assertEqual(mac.mpris_properties(bus, "org.mpris.MediaPlayer2.Player")["PlaybackStatus"], "Paused")
            self.assertTrue(mac.sink_inputs(include_fixed=False)[0]["corked"])


class M4ACacheTests(unittest.IsolatedAsyncioTestCase):
    async def test_handle_speech_caches_m4a_transcode_across_ios_range_requests(self):
        import server
        import speech

        with tempfile.TemporaryDirectory() as td:
            clip = Path(td) / "clip.ogg"
            content_type, error = speech.encode_render(bytes(4800), 24000, clip, threading.Event(), fmt="ogg")
            self.assertIsNone(error)
            data = clip.read_bytes()
            session = SimpleNamespace(speech=lambda dev, sid: (content_type, data))
            srv = server.Server(session, server.DeviceStore(Path(td) / "devices.db"), port=0)
            device = server.Device(id="dev-1", name="iPhone", created_at=0.0, last_seen=0.0)
            srv._send_bytes = mock.AsyncMock()
            with mock.patch.object(server, "_transcode_bytes_to_m4a", wraps=server._transcode_bytes_to_m4a) as transcode:
                for headers in ({"range": ["bytes=0-1"]}, {"range": ["bytes=2-"]}, {}):
                    request = server._Request("GET", "/speech/clip-1", "format=m4a", "127.0.0.1:47326",
                                              headers, None, bytearray(), time.monotonic())
                    await srv._handle_speech(request, device, "clip-1", None)
            transcode.assert_called_once_with(data)
            first, rest, full = [call.args for call in srv._send_bytes.await_args_list]
            self.assertEqual([args[1] for args in (first, rest, full)], [206, 206, 200])
            self.assertEqual({args[3] for args in (first, rest, full)}, {"audio/mp4"})
            self.assertEqual(len(first[2]), 2)
            self.assertEqual(first[2] + rest[2], full[2])


if __name__ == "__main__":
    unittest.main()
