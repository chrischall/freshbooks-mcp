import { defineFleetConfig } from '@chrischall/mcp-utils/test/vitest';

// The fleet preset also excludes `.claude/**` (agent worktrees), so a root
// `vitest run` never collects a worktree copy's tests.
export default defineFleetConfig({
  test: { coverage: { provider: 'v8', reporter: ['text', 'html'] } },
});
