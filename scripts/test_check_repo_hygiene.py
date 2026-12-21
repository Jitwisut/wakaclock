import importlib.util
import unittest
from pathlib import Path

SPEC = importlib.util.spec_from_file_location(
    "check_repo_hygiene", Path(__file__).with_name("check-repo-hygiene.py")
)
hygiene = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(hygiene)


class FindProblems(unittest.TestCase):
    def test_accepts_normal_and_reviewed_files(self):
        files = [
            ("backend/api/src/main.rs", 10_000),
            ("frontend/app/public/media/atoaxis-tour.mp4", 3_700_000),
            ("backend/api/src/handlers/v2.rs", 100),
            ("frontend/app/components/marketing/marketing-copy.ts", 100),
        ]
        self.assertEqual(hygiene.find_problems(files), [])

    def test_rejects_each_broken_rule(self):
        for path, size in [
            ("a/video.mp4", 5_000_001),
            ("a/new-image.png", 1_000_001),
            ("a/broker.db", 1),
            ("a/release.tar.gz", 1),
            ("a/page_old.tsx", 1),
            ("a/page_backup.tsx", 1),
            ("a/config.toml.bak", 1),
            ("a/page copy 2.tsx", 1),
        ]:
            with self.subTest(path=path):
                self.assertEqual(len(hygiene.find_problems([(path, size)])), 1)


if __name__ == "__main__":
    unittest.main()
