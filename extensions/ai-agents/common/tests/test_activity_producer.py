import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('producer', Path(__file__).parents[1] / 'activity-producer.py')
producer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(producer)

def primary_files(files):
    files = list(files)
    contexts = [p for p in files if json.loads(p.read_text()).get('kind') == 'session_context']
    for file in contexts:
        record = json.loads(file.read_text())
        assert set(record['metadata']) == {'context_version', 'native_session', 'repository', 'branch', 'commit_sha', 'reason', 'binding'}
    return [p for p in files if json.loads(p.read_text()).get('kind') != 'session_context']

class ProducerTests(unittest.TestCase):
    def profile(self):
        return {'schema_version': 1, 'adapter_id': 'cline', 'execution_surface': 'ide', 'scope_id': 'a' * 64, 'cli_path': '/missing/fixture-cli'}
    def raw(self):
        return {'hookName': 'PostToolUse', 'taskId': 'fixture-task', 'workspaceRoots': ['/fixture-project'], 'postToolUse': {'success': False, 'parameters': 'SENSITIVE', 'result': 'SENSITIVE'}, 'prompt': 'SENSITIVE'}
    def test_missing_cli_retains_only_metadata_before_handoff(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root)
            self.assertEqual(producer.run(self.profile(), self.raw(), home), 'handoff_pending')
            files = primary_files((home / '.wakaclock/native-producer-spool').rglob('*.json'))
            self.assertEqual(len(files), 1)
            content = files[0].read_text()
            self.assertNotIn('SENSITIVE', content)
            record = json.loads(content)
            self.assertNotIn('timestamp', record['metadata'])
            self.assertTrue(record['observed_at'])
    def test_pause_creates_no_event_and_does_not_replay_time(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root); state = home / '.wakaclock'; state.mkdir()
            (state / 'runtime-desired.json').write_text(json.dumps({'schema_version': 1, 'desired': {'capture': False}}))
            self.assertEqual(producer.run(self.profile(), self.raw(), home), 'paused_by_user')
            self.assertFalse((state / 'native-producer-spool').exists())
    def test_failed_disk_commit_never_calls_cli(self):
        with tempfile.TemporaryDirectory() as root, patch.object(producer, 'durable_file', side_effect=OSError('disk full')), patch.object(producer.subprocess, 'run') as invoke:
            with self.assertRaises(OSError): producer.run(self.profile(), self.raw(), Path(root))
            self.assertTrue(all(call.args[0][0] == "git" for call in invoke.call_args_list))
    def test_neutral_or_false_ack_cannot_remove_spool(self):
        for acknowledgement in ({'cancel': False}, {'acknowledgement': {'durable': True, 'status': 'accepted'}}):
            with tempfile.TemporaryDirectory() as root, patch.object(producer.subprocess, 'run') as invoke:
                invoke.return_value.returncode = 0; invoke.return_value.stdout = json.dumps(acknowledgement).encode()
                producer.run(self.profile(), self.raw(), Path(root))
                self.assertEqual(len(primary_files(Path(root).rglob('*.json'))), 1)
    def test_antigravity_metadata_strips_tool_arguments_error_and_transcript(self):
        metadata = producer.sanitize('antigravity', {'hook_event_name': 'PostToolUse', 'conversationId': 'fixture', 'workspacePaths': ['/fixture'], 'stepIdx': 2, 'toolCall': {'args': 'SENSITIVE'}, 'error': 'SENSITIVE', 'transcriptPath': 'SENSITIVE'})
        self.assertTrue(metadata['failed']); self.assertEqual(metadata['stepIdx'], 2)
        self.assertNotIn('SENSITIVE', json.dumps(metadata))
    def test_empty_antigravity_workspace_preserves_private_marker_without_retry(self):
        profile = {**self.profile(), 'adapter_id': 'antigravity'}
        for event in ('PostToolUse', 'PostInvocation', 'Stop'):
            with tempfile.TemporaryDirectory() as root, patch.object(producer.subprocess, 'run') as invoke:
                raw = {'hook_event_name': event, 'workspacePaths': [], 'conversationId': 'fixture',
                       'prompt': 'PRIVATE', 'toolCall': {'args': 'PRIVATE'}}
                self.assertEqual(producer.run(profile, raw, Path(root)), 'workspace_unresolved')
                invoke.assert_not_called()
                state = Path(root) / '.wakaclock'
                files = list((state / 'native-producer-unresolved' / profile['scope_id']).glob('*.json'))
                self.assertEqual(len(files), 1)
                self.assertNotIn('PRIVATE', files[0].read_text())
                record = json.loads(files[0].read_text())
                self.assertEqual(record['observation_id'], files[0].stem)
                self.assertEqual(record['metadata']['workspacePaths'], [])
                self.assertEqual(primary_files((state / 'native-producer-spool').rglob('*.json')), [])

    def test_missing_workspace_does_not_block_an_independently_proven_file_change(self):
        profile = {**self.profile(), 'adapter_id': 'antigravity'}
        raw = {'hook_event_name': 'PostToolUse', 'workspacePaths': [], 'conversationId': 'fixture',
               'cwd': '/workspace/project', 'stepIdx': 9,
               'toolCall': {'name': 'write_file', 'args': {'Path': '/workspace/project/file.rs',
                            'Content': 'line one\nline two', 'Overwrite': False}}}
        with tempfile.TemporaryDirectory() as root:
            self.assertEqual(producer.run(profile, raw, Path(root)), 'workspace_unresolved')
            files = primary_files((Path(root) / '.wakaclock/native-producer-spool').rglob('*.json'))
            self.assertEqual(len(files), 1)
            record = json.loads(files[0].read_text())
            self.assertEqual(record['kind'], 'file_mutation')
            self.assertEqual(record['metadata']['lines_added'], 2)

    def test_cline_milliseconds_preserve_exact_observation_time(self):
        metadata = producer.sanitize('cline', {**self.raw(), 'timestamp': '1791313293123'})
        self.assertEqual(metadata['timestamp'], '2026-10-06T19:01:33.123000Z')
        self.assertNotIn('SENSITIVE', json.dumps(metadata))
    def test_symlink_cannot_redirect_spool(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root); (home / '.wakaclock').symlink_to(home)
            with self.assertRaisesRegex(ValueError, 'symlink'): producer.retain(self.profile(), self.raw(), home)
    def test_antigravity_post_tool_use_emits_file_mutation_with_exact_id_and_counts(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root)
            profile = {'schema_version': 1, 'adapter_id': 'antigravity', 'execution_surface': 'ide', 'scope_id': 'b' * 64, 'cli_path': '/missing/fixture-cli'}
            raw = {
                'hook_event_name': 'PostToolUse',
                'conversationId': 'conv-123',
                'workspacePaths': ['/workspace/wakaclock'],
                'stepIdx': 42,
                'modelName': 'gemini-2.5-pro',
                'toolCall': {
                    'id': 'call_1',
                    'name': 'edit_file',
                    'args': {
                        'Path': '"/workspace/wakaclock/src/lib.rs"',
                        'Target': '"SENSITIVE_OLD\\nline2"',
                        'Replacement': '"SENSITIVE_NEW\\nline2\\nline3"',
                    },
                },
            }
            producer.run(profile, raw, home)
            files = primary_files((home / '.wakaclock/native-producer-spool').rglob('*.json'))
            self.assertEqual(len(files), 2)
            records = [json.loads(p.read_text()) for p in files]
            fm = next(r for r in records if r.get('kind') == 'file_mutation')
            self.assertNotIn('SENSITIVE', json.dumps(fm))
            self.assertEqual(fm['schema_version'], 2)
            self.assertEqual(fm['adapter_id'], 'antigravity')
            meta = fm['metadata']
            self.assertEqual(meta['entity'], '/workspace/wakaclock/src/lib.rs')
            self.assertEqual(meta['project_root'], '/workspace/wakaclock')
            self.assertEqual(meta['change_kind'], 'modify')
            self.assertEqual(meta['tool'], 'edit_file')
            self.assertEqual(meta['tool_event_id'], 'conv-123:42')
            self.assertEqual(meta['lines_added'], 3)
            self.assertEqual(meta['lines_deleted'], 2)
            self.assertEqual(meta['source'], 'agent_hook')
            self.assertEqual(meta['transport'], 'native_plugin')
            self.assertEqual(meta['producer_surface'], 'ide')
            self.assertEqual(meta['model'], 'gemini-2.5-pro')
            self.assertTrue(meta['event_id'].startswith('antigravity-hook-v1:'))
            # Verify canonical payload_hash matches Rust serde_json::to_vec(&Value)
            import hashlib
            canonical = json.dumps(meta, sort_keys=True, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()
            self.assertEqual(fm['payload_hash'], hashlib.sha256(canonical).hexdigest())
    def test_antigravity_skips_read_file_artifacts_failed_and_scratch_file_mutations(self):
        profile = {'schema_version': 1, 'adapter_id': 'antigravity', 'execution_surface': 'ide', 'scope_id': 'b' * 64, 'cli_path': '/missing/fixture-cli'}
        base = {'hook_event_name': 'PostToolUse', 'conversationId': 'conv-1', 'workspacePaths': ['/workspace/wakaclock'], 'stepIdx': 9}
        cases = [
            {**base, 'toolCall': {'name': 'read_file', 'args': {'Path': '/workspace/wakaclock/src/lib.rs'}}},
            {**base, 'error': 'failed', 'toolCall': {'name': 'write_file', 'args': {'Path': '/workspace/wakaclock/a.rs', 'Content': 'x'}}},
            {**base, 'toolCall': {'name': 'write_file', 'args': {'Path': '/Users/me/.gemini/antigravity/brain/conv-1/walkthrough.md', 'Content': 'x'}}},
            {**base, 'toolCall': {'name': 'write_file', 'args': {'Path': '/Users/me/.gemini/antigravity-ide/brain/conv-1/plan.md', 'Content': 'x'}}},
            {**base, 'toolCall': {'name': 'write_file', 'args': {'Path': '/tmp/scratch-outside.rs', 'Content': 'x'}}},
            {**base, 'toolCall': {'name': 'write_file', 'args': {'Path': '/workspace/wakaclock/empty.rs', 'Content': ''}}},
        ]
        for raw in cases:
            self.assertIsNone(producer.build_antigravity_file_mutation(profile, raw, '2026-12-08T18:00:00Z'))
    def test_antigravity_write_file_create_and_replace_file_content(self):
        profile = {'schema_version': 1, 'adapter_id': 'antigravity', 'execution_surface': 'ide', 'scope_id': 'b' * 64, 'cli_path': '/missing/fixture-cli'}
        created = producer.build_antigravity_file_mutation(
            profile,
            {
                'hook_event_name': 'PostToolUse',
                'conversationId': 'conv-2',
                'workspacePaths': ['/workspace/a', '/workspace/b'],
                'stepIdx': 11,
                'modelName': 'auto',
                'toolCall': {'name': 'write_file', 'args': {'Path': '/workspace/b/new.ts', 'Content': 'a\nb\n', 'Overwrite': False}},
            },
            '2026-12-08T18:00:00Z',
        )
        self.assertEqual(created['change_kind'], 'create')
        self.assertEqual(created['project_root'], '/workspace/b')
        self.assertEqual(created['lines_added'], 2)
        self.assertEqual(created['lines_deleted'], 0)
        self.assertNotIn('model', created)
        replaced = producer.build_antigravity_file_mutation(
            profile,
            {
                'hook_event_name': 'PostToolUse',
                'conversationId': 'conv-2',
                'workspacePaths': ['/workspace/b'],
                'stepIdx': 12,
                'toolCall': {'name': 'replace_file_content', 'args': {'TargetFile': '/workspace/b/new.ts', 'TargetContent': 'a', 'ReplacementContent': 'a\nb\nc'}},
            },
            '2026-12-08T18:00:01Z',
        )
        self.assertEqual(replaced['change_kind'], 'modify')
        self.assertEqual(replaced['lines_added'], 3)
        self.assertEqual(replaced['lines_deleted'], 1)

if __name__ == '__main__': unittest.main()
