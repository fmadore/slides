"""Tracked files are replaced whole, stay readable, and roll back together."""
import os
import tempfile
import unittest
from pathlib import Path

from slideslib.files import atomic_write, restore, snapshot


class Files(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)

    @unittest.skipIf(os.name == "nt", "POSIX file modes")
    def test_a_written_file_keeps_its_mode_and_a_new_one_is_readable(self):
        old, new = self.root / "old.sh", self.root / "sub" / "new.html"
        old.write_text("old")
        old.chmod(0o755)
        atomic_write(old, "é")
        atomic_write(new, b"new")
        self.assertEqual(old.read_bytes(), "é".encode())
        self.assertEqual([path.stat().st_mode & 0o777 for path in (old, new)], [0o755, 0o644])
        self.assertEqual(os.listdir(self.root / "sub"), ["new.html"])

    def test_a_snapshot_restores_changed_deleted_and_created_files(self):
        changed, deleted, created = (self.root / name for name in "abc")
        changed.write_text("a")
        deleted.write_text("b")
        before = snapshot((changed, deleted, created))
        changed.write_text("x")
        deleted.unlink()
        created.write_text("c")
        restore(before)
        self.assertEqual((changed.read_text(), deleted.read_text(), created.exists()), ("a", "b", False))


if __name__ == "__main__":
    unittest.main()
