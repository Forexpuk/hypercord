# RC9 emoji, reaction and GIF pickers

- Complete lazy Unicode Emoji 15.1 catalog with virtual rows, whole-index search, exact selection replacement and keyboard navigation. Preserve existing message-scoped reaction contract, including 32-byte limit (3,678 compatible reactions).
- Match RC9 anchored composer pickers and mobile sheets, center reactions, retain real GIF and local upload actions and cancel stale search requests.
- Ship Unicode data under its own accompanying licence. No dependency or server change.
- Verification: TypeScript, 689 Vitest tests, 57 Node security tests, production build/licence export, Firefox 226 client-flow checks, Chromium 15 dialog comparisons, focused resize and scope regression, people/Studio checks. Negative nonvirtualized mutation fails. Live backend and native acceptance remain open. See [integration ledger](../docs/PLAN-DESIGN-SYSTEM-RC9.md).
