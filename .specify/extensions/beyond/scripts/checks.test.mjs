import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkCoverage,
  checkSpec,
  checkTests,
  checkTokens,
  parseDiff,
  tagsAbove,
  withoutApproved,
} from "./checks.mjs";

const spec = `## Requirements

### Functional Requirements

- **FR-001**: When the user submits, the system MUST show the order list.
- **FR-002**: The list MUST load fast.

### Key Entities

## Business Rules

\`\`\`mermaid
flowchart TD
  a{ok?} --> b[FR-001] --> c[FR-009]
\`\`\``;

test("checkSpec flags vague FRs and Mermaid refs to unknown FRs", () => {
  const failures = checkSpec(spec, "specs/P-1");
  assert.equal(failures.length, 2); // approval is only reported once the content is clean
  assert.match(failures[0], /FR-002 .*"fast"/);
  assert.match(failures[1], /FR-009/);
});

test("checkSpec flags missing FRs and open clarifications", () => {
  assert.equal(checkSpec("# Spec\n[NEEDS CLARIFICATION: x]", "specs/P-1").length, 2);
});

test("checkCoverage needs the feature id and the FR on the same test title", () => {
  const tests = [
    'test("lists orders @P-1 @FR-001", () => {});',
    'test("other feature @P-2 @FR-002", () => {});',
  ];
  assert.deepEqual(checkCoverage(spec, "P-1", tests), ['FR-002 has no test tagged "@P-1 @FR-002"']);
});

const diff = `diff --git a/tests/e2e/P-1/login.spec.ts b/tests/e2e/P-1/login.spec.ts
--- a/tests/e2e/P-1/login.spec.ts
+++ b/tests/e2e/P-1/login.spec.ts
@@ -3 +3 @@
-  await expect(page).toHaveURL('/home');
+  test.fixme();
diff --git a/src/Button.tsx b/src/Button.tsx
--- a/src/Button.tsx
+++ b/src/Button.tsx
@@ -1 +1,3 @@
+const a = { color: "#3B82F6" };
+const b = { color: "var(--primary, #fff)" };
+  --brand: #fff;`;

test("parseDiff keeps header lines out of the hunks", () => {
  const [spec, button] = parseDiff(diff);
  assert.equal(spec.file, "tests/e2e/P-1/login.spec.ts");
  assert.equal(spec.removed.length, 1);
  assert.equal(button.added.length, 3);
});

test("checkTests flags skip marks and assertion changes", () => {
  assert.equal(checkTests(parseDiff(diff)).length, 2);
});

test("checkTests allows assertion changes only when the active feature's spec changed", () => {
  const files = [...parseDiff(diff), { file: "specs/P-1/spec.md", added: [], removed: [] }];
  assert.equal(checkTests(files, "specs/P-1/spec.md").length, 1);
  assert.equal(checkTests(files, "specs/P-2/spec.md").length, 2);
});

test("checkTests ignores assertions that were moved, not changed", () => {
  const moved = [
    {
      file: "tests/orders.test.ts",
      added: ["    expect(total).toBe(10);"],
      removed: ["  expect(total).toBe(10);"],
    },
  ];
  assert.deepEqual(checkTests(moved), []);
});

test("checkTokens flags raw values, not tokens or token definitions", () => {
  const failures = checkTokens(parseDiff(diff));
  assert.equal(failures.length, 1);
  assert.match(failures[0], /#3B82F6/);
});

test("checkTests recognizes skips and assertion changes in other ecosystems", () => {
  const files = [
    {
      file: "tests/test_orders.py",
      added: ["@pytest.mark.skip(reason='flaky')"],
      removed: ["    assert total == 10"],
    },
    {
      file: "internal/orders/orders_test.go",
      added: ['\tt.Skip("later")'],
      removed: ['\t\tt.Errorf("got %d", got)'],
    },
    {
      file: "src/test/java/OrdersTest.java",
      added: ["  @Disabled"],
      removed: ["    assertEquals(10, total);"],
    },
    {
      file: "src/orders.py",
      added: ["# pytest.skip( in a comment of a non-test file"],
      removed: ["assert x"],
    },
  ];
  assert.equal(checkTests(files).length, 6);
});

test("checkCoverage accepts the tags in a comment above a test", () => {
  const spec =
    "### Functional Requirements\n\n- **FR-001**: When asked, the API MUST list orders.\n";
  const tests = [
    "# @P-9 @FR-001\ndef test_lists_orders(client):\n    assert client.get('/orders').status_code == 200\n",
  ];
  assert.deepEqual(checkCoverage(spec, "P-9", tests), []);
});

const cleanSpec = `**Status**: Draft

### Functional Requirements

- **FR-001**: When asked, the API MUST list orders.

### Measurable Outcomes

- **SC-001**: The list endpoint responds in under 300 ms at p95.
- **SC-002**: Support tickets about orders drop by 30% (post-release).
`;

test("checkSpec requires an approval once the content is clean", () => {
  assert.match(checkSpec(cleanSpec, "specs/P-3")[0], /not approved/);
  const approved = cleanSpec.replace("**Status**: Draft", "**Status**: Approved");
  assert.deepEqual(checkSpec(approved, "specs/P-3"), []);
});

test("checkCoverage includes testable success criteria and skips post-release ones", () => {
  const tests = ['it("lists orders @P-3 @FR-001", () => {});'];
  assert.deepEqual(checkCoverage(cleanSpec, "P-3", tests), [
    'SC-001 has no test tagged "@P-3 @SC-001"',
  ]);
});

test("checkCoverage accepts the tracker id or the folder name, not a longer id", () => {
  const spec =
    "### Functional Requirements\n\n- **FR-001**: When asked, the API MUST list orders.\n";
  assert.deepEqual(checkCoverage(spec, "PROJ-7-orders", ['it("lists @PROJ-7 @FR-001")']), []);
  assert.deepEqual(
    checkCoverage(spec, "PROJ-7-orders", ['it("lists @PROJ-7-orders @FR-001")']),
    [],
  );
  assert.equal(checkCoverage(spec, "PROJ-7-orders", ['it("lists @PROJ-70 @FR-001")']).length, 1);
  assert.equal(checkCoverage(spec, "003-orders", ['it("lists @003 @FR-001")']).length, 1);
});

test("withoutApproved silences exactly the approved failure", () => {
  const failures = [
    "tests/a.test.js: assertion changed without a change to the active spec (needs developer approval) → expect(x).toBe(1);",
    "tests/a.test.js: assertion changed without a change to the active spec (needs developer approval) → expect(y).toBe(2);",
    "specs/P-1/spec.md: not approved",
  ];
  const overrides =
    "2026-10-22 | assertion changed | tests/a.test.js | expect(x).toBe(1); | data changed, approved\n";
  assert.deepEqual(withoutApproved(failures, overrides), failures.slice(1));
});

test("checkTests flags changed visual baselines, not new ones", () => {
  const diff = `diff --git a/tests/e2e/orders.spec.ts-snapshots/list-chromium.png b/tests/e2e/orders.spec.ts-snapshots/list-chromium.png
index 1..2 100644
Binary files a/tests/e2e/orders.spec.ts-snapshots/list-chromium.png and b/tests/e2e/orders.spec.ts-snapshots/list-chromium.png differ
diff --git a/tests/e2e/orders.spec.ts-snapshots/empty-chromium.png b/tests/e2e/orders.spec.ts-snapshots/empty-chromium.png
new file mode 100644
index 0..3
Binary files /dev/null and b/tests/e2e/orders.spec.ts-snapshots/empty-chromium.png differ`;
  const failures = checkTests(parseDiff(diff));
  assert.equal(failures.length, 1);
  assert.match(failures[0], /list-chromium\.png: visual baseline changed/);
});

test("checkTests ties an assertion change to the spec of the feature its test is tagged with", () => {
  const before = [
    'import { expect, test } from "@playwright/test";',
    'test("home says all clear @018-home @FR-005", async () => {',
    '  await expect(page.getByText("All clear")).toBeVisible();',
    "});",
  ].join("\n");
  const changed = parseDiff(`diff --git a/tests/home.spec.ts b/tests/home.spec.ts
--- a/tests/home.spec.ts
+++ b/tests/home.spec.ts
@@ -3 +3 @@
-  await expect(page.getByText("All clear")).toBeVisible();
+  await expect(page.getByRole("heading")).toHaveCount(0);`);
  const oldText = () => before;
  const withSpec = (dir) => [...changed, { file: `specs/${dir}/spec.md`, added: [], removed: [] }];
  // Another feature's spec (here the active one) does not unlock it.
  assert.equal(checkTests(withSpec("039-tab-bar"), "specs/039-tab-bar/spec.md", oldText).length, 1);
  assert.deepEqual(checkTests(withSpec("018-home"), "specs/039-tab-bar/spec.md", oldText), []);
});

test("tagsAbove finds the nearest feature tags and ignores scoped packages and requirement ids", () => {
  const text =
    'import a from "@axe-core/playwright";\ntest("x @P-1 @FR-001", () => {\n  expect(1);';
  assert.deepEqual(tagsAbove(text, 3), ["P-1"]);
  assert.deepEqual(tagsAbove(text, 1), []);
});
