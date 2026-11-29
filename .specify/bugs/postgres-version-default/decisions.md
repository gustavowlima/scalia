# Decisions: postgres-version-default

- 2026-11-29: fix approved under the developer's standing instruction to proceed autonomously ("Siga nas proximas tasks para fechad 100%").
- Expectation change: version 16 and 17 were accepted before; they are now refused, because no image runs them. The fixtures that
  created databases with "16" or "17" now use "18" (test data, not the assertion under test). The test "versions outside the
  proposed list and the custom class are refused" uses 18 with the custom class, so it still checks the class rule.
