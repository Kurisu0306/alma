"""Exercise the installation transaction in a throwaway directory."""
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import deploy


class DeployTest(unittest.TestCase):
    def test_retire_and_rollback(self):
        for failure in ("none", "tests", "manifest"):
            with self.subTest(failure=failure), tempfile.TemporaryDirectory() as folder:
                dest = Path(folder)
                for sub in ("dist", "old", "tests"):
                    (dest / sub).mkdir()
                link = dest / "dist/web"
                link.symlink_to("../old")
                retired = ["picker-plan.cjs", "tests/workspace-picker.test.cjs"]
                unmanaged = dest / "workspace-picker.cjs"
                unmanaged.write_text("private")
                files = retired + ["web.cjs"]
                for name in files:
                    (dest / name).write_text("old")
                manifest = dest / ".web-release.json"
                manifest.write_text(json.dumps(dict(revision="old", sha256={
                    name: deploy.digest(dest / name) for name in files
                })))

                def run(args, cwd, check):
                    if args[0] == "go":
                        args[-1].mkdir()
                        (args[-1] / "index.html").write_text("site")
                    if failure == "tests" and cwd == dest:
                        raise RuntimeError("installed tests")

                def clean(rev):
                    if failure == "manifest" and link.resolve() != dest / "old":
                        raise RuntimeError("manifest")

                def git(*args):
                    return "web.cjs" if args[0] == "ls-files" else "new"

                with patch.object(deploy, "git", git), patch.object(deploy, "check_clean", clean), \
                        patch.object(deploy.sp, "run", run):
                    if failure == "none":
                        deploy.install(dest)
                    else:
                        with self.assertRaisesRegex(RuntimeError, failure):
                            deploy.install(dest)
                self.assertEqual(unmanaged.read_text(), "private")
                self.assertEqual(deploy.verify(dest)["revision"], "new" if failure == "none" else "old")
                self.assertEqual(link.resolve() == dest / "old", failure != "none")
                for name in retired:
                    self.assertEqual((dest / name).exists(), failure != "none")
                    if failure == "none":
                        self.assertEqual(len(list((dest / "backup").glob("*/" + name))), 1)


if __name__ == "__main__":
    unittest.main()
