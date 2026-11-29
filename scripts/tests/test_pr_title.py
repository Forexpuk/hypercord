import unittest

from scripts.check_pr_title import validate_title


class PullRequestTitleTests(unittest.TestCase):
    def test_accepts_release_triggering_conventional_titles(self):
        for title in (
            'feat(chat): add searchable message history',
            'fix(voice): reject invalid session negotiation',
            'fix(security): prevent token replay',
            'fix(deps): update Firebase runtime',
            'perf(transport): reduce packet allocations',
            'revert: restore previous connection behavior',
        ):
            with self.subTest(title=title):
                validate_title(title)

    def test_accepts_explicit_no_release_maintenance_titles(self):
        for title in (
            '[no-release] docs: update release procedure',
            '[no-release] test(server): cover concurrent session cleanup',
            '[no-release] build(deps): bump Gradle wrapper',
            '[no-release] chore(main): update repository metadata',
            '[no-release] ci(release): maintain release workflow',
            '[no-release] refactor(server): simplify test helpers',
            '[no-release] style(web): normalize formatting',
        ):
            with self.subTest(title=title):
                validate_title(title)

    def test_release_please_generated_title_is_only_allowed_in_release_manager(self):
        with self.assertRaises(ValueError):
            validate_title('chore(main): release 1.2.0')
        validate_title('chore(main): release 1.2.0', allow_release_title=True)

    def test_breaking_title_requires_matching_commit_override(self):
        title = 'feat(api)!: replace the session protocol'
        with self.assertRaisesRegex(ValueError, 'BEGIN_COMMIT_OVERRIDE'):
            validate_title(title)
        validate_title(
            title,
            'Release impact\n\nBEGIN_COMMIT_OVERRIDE\n'
            'feat(api)!: replace the session protocol\n'
            'END_COMMIT_OVERRIDE',
        )

    def test_breaking_maintenance_type_can_trigger_major_release(self):
        title = 'refactor(api)!: remove deprecated session endpoint'
        body = (
            'BEGIN_COMMIT_OVERRIDE\n'
            'refactor(api)!: remove deprecated session endpoint\n'
            'END_COMMIT_OVERRIDE'
        )
        validate_title(title, body)

    def test_breaking_change_footer_must_be_inside_commit_override(self):
        title = 'feat(api): replace the session protocol'
        body = 'BREAKING CHANGE: clients must upgrade.'
        with self.assertRaisesRegex(ValueError, 'BEGIN_COMMIT_OVERRIDE'):
            validate_title(title, body)
        validate_title(
            title,
            'BEGIN_COMMIT_OVERRIDE\n'
            'feat(api): replace the session protocol\n\n'
            'BREAKING CHANGE: clients must upgrade.\n'
            'END_COMMIT_OVERRIDE',
        )

    def test_no_release_override_cannot_smuggle_a_releasable_commit(self):
        with self.assertRaisesRegex(ValueError, 'maintenance types'):
            validate_title('[no-release] fix(auth): suppress a security fix')
        with self.assertRaisesRegex(ValueError, 'must not include a commit override or breaking change'):
            validate_title(
                '[no-release] docs: update guide',
                'BEGIN_COMMIT_OVERRIDE\nfeat(api): add endpoint\nEND_COMMIT_OVERRIDE',
            )
        with self.assertRaisesRegex(ValueError, 'must not include a commit override or breaking change'):
            validate_title('[no-release] chore(api)!: suppress breaking change')

    def test_rejects_maintenance_titles_without_no_release_marker(self):
        for title in (
            'docs: update release procedure',
            'test(server): cover concurrent session cleanup',
            'build(deps): bump Android build tooling',
            'chore(main): update repository metadata',
            'ci(release): maintain release workflow',
            'refactor(server): simplify test helpers',
            'style(web): normalize formatting',
        ):
            with self.subTest(title=title), self.assertRaisesRegex(ValueError, 'no-release'):
                validate_title(title)

    def test_rejects_non_conventional_titles(self):
        for title in (
            '',
            'Fix: repair voice calls',
            'feature: add search',
            'feat(chat) add search',
            'feat: ',
            'feat(): add search',
            'feat(chat):',
            'feat(chat): add search\nwith newline',
            ' feat(chat): add search',
            'feat(chat): add search ',
            'unknown(scope): add feature',
            '[no-release] unknown(scope): skip this',
            '[no-release] feat(api): add endpoint',
            '[no-release] fix(auth): suppress a security fix',
            '[no-release] perf(server): suppress a performance fix',
            '[no-release] revert: suppress a revert',
            '[no-release] feat(api)!: suppress a breaking change',
        ):
            with self.subTest(title=title), self.assertRaises(ValueError):
                validate_title(title)


if __name__ == '__main__':
    unittest.main()
