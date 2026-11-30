import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { MembersView, type MembersViewProps } from "@/features/settings/members-view";
import { renderInRouter } from "./router";

afterEach(cleanup);

const member = (
  userId: string,
  role: "owner" | "admin" | "deployer" | "viewer" | "secret-reader",
) => ({
  id: `m-${userId}`,
  userId,
  scopeType: "org" as const,
  scopeId: "org-1",
  role,
});

const base = (over: Partial<MembersViewProps> = {}): MembersViewProps => ({
  members: [member("u-gustavo", "owner"), member("u-ana", "admin")],
  me: "u-gustavo",
  canManage: true,
  onSetRole: async () => {},
  onRemove: async () => {},
  onFind: async () => ({ id: "u-9", name: "Bruno Tavares", email: "bruno@btb.dev" }),
  onAdd: async () => {},
  ...over,
});

const refused = (tag: string, cause: string, fix: string) =>
  Object.assign(new Error(tag), { _tag: tag, cause, fix });

test("owners see every organization member, with their own row marked @002-web @FR-029", async () => {
  await renderInRouter(<MembersView {...base()} />);
  expect(screen.getByText("Organization · 2")).toBeTruthy();
  expect(screen.getByText("u-ana")).toBeTruthy();
  expect(screen.getByText("you")).toBeTruthy();
});

test("a member who is not an owner sees the role controls disabled, with the role they need @002-web @FR-042 @FR-016", async () => {
  await renderInRouter(<MembersView {...base({ canManage: false })} />);
  const remove = screen.getAllByRole("button", { name: "Remove" })[0] as HTMLButtonElement;
  expect(remove.disabled).toBe(true);
  expect(screen.getAllByText("Needs owner").length).toBeGreaterThan(0);
});

test("the panel refuses to remove the last owner, and the screen shows the fix @002-web @FR-029", async () => {
  await renderInRouter(
    <MembersView
      {...base({
        members: [member("u-gustavo", "owner")],
        onRemove: async () => {
          throw refused(
            "LastOwner",
            "Gustavo Lima is the last owner.",
            "Make someone else an owner first, then change this role.",
          );
        },
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove member" }));
  await waitFor(() => expect(screen.getByText(/is the last owner/)).toBeTruthy());
  expect(screen.getByText(/Make someone else an owner first/)).toBeTruthy();
});

test("finding a person by email shows who it is before any role is set @002-web @FR-029", async () => {
  await renderInRouter(<MembersView {...base()} />);
  fireEvent.click(screen.getByRole("button", { name: "Add member" }));
  fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "bruno@btb.dev" } });
  fireEvent.click(screen.getByRole("button", { name: "Find" }));
  await waitFor(() => expect(screen.getByText("Bruno Tavares")).toBeTruthy());
  expect(screen.getByRole("button", { name: "Add to organization" })).toBeTruthy();
});

test("an email that is not an address is refused on its field, without a search @002-web @FR-011", async () => {
  let searched = false;
  await renderInRouter(
    <MembersView
      {...base({
        onFind: async () => {
          searched = true;
          return { id: "x", name: "x", email: "x@x.dev" };
        },
      })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Add member" }));
  fireEvent.change(await screen.findByLabelText("Email"), { target: { value: "bruno at btb" } });
  fireEvent.click(screen.getByRole("button", { name: "Find" }));
  expect(screen.getByText("Enter an email address, like name@example.com.")).toBeTruthy();
  expect(searched).toBe(false);
});

// FR-029: the screen picks whose members are listed, the organization's or a project's.
test("the members screen shows the scope picker above the list @002-web @FR-029", async () => {
  await renderInRouter(
    <MembersView {...base({ scopePicker: <span>Members of: Project · checkout</span> })} />,
  );
  expect(screen.getByText("Members of: Project · checkout")).toBeTruthy();
});

test("S17 each member shows the name, email and initials avatar instead of the id @002-web @FR-029", async () => {
  await renderInRouter(
    <MembersView
      {...base({
        members: [
          { ...member("u-gustavo", "owner"), name: "Gustavo Lima", email: "gustavo@btb.dev" },
          { ...member("u-ana", "admin"), name: "Ana Souza", email: "ana@btb.dev" },
        ],
      })}
    />,
  );
  expect(screen.getByText("Gustavo Lima")).toBeTruthy();
  expect(screen.getByText("gustavo@btb.dev · you")).toBeTruthy();
  expect(screen.getByText("ana@btb.dev")).toBeTruthy();
  expect(screen.getByText("AS")).toBeTruthy();
  expect(screen.queryByText("u-ana")).toBeNull();
});
