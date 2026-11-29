import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import {
  AppShell,
  Badge,
  Button,
  Callout,
  Checkbox,
  FlowShell,
  Input,
  Meter,
  meterTone,
  NAV,
  OptionCard,
  ProjectRow,
  RadioGroup,
  Segmented,
  SegmentedItem,
  StatTile,
  Status,
  Switch,
  Tabs,
  TabsList,
  TabsTrigger,
  WizardSteps,
} from "@/components";
import { routes } from "@/lib/routes";
import { cn } from "@/lib/utils";
import { renderInRouter } from "./router";

afterEach(cleanup);

test("navigation is Dashboard, Projects, Servers, Monitors (soon), Activity, with Settings below @002-web @FR-034", async () => {
  await renderInRouter(
    <AppShell current="servers" title="Servers">
      <p>body</p>
    </AppShell>,
    "/servers",
  );
  const main = screen.getByRole("navigation", { name: "Main" });
  const labels = [...main.querySelectorAll("a")].map((a) => a.textContent);
  expect(labels).toEqual(["Dashboard", "Projects", "Servers", "Monitorssoon", "Activity"]);
  expect(NAV.find((n) => n.key === "monitors")?.soon).toBe(true);
  expect(screen.getByRole("link", { name: "Servers" }).getAttribute("aria-current")).toBe("page");
  expect(main.querySelectorAll('[aria-current="page"]')).toHaveLength(1);
  expect(screen.getByRole("navigation", { name: "Settings" }).textContent).toBe("Settings");
});

test("cn keeps a Doop font size and a text colour together", () => {
  expect(cn("text-small text-text-muted")).toBe("text-small text-text-muted");
});

test("Button renders each tone and is a real button", () => {
  render(
    <>
      <Button tone="primary">Deploy</Button>
      <Button tone="danger">Delete</Button>
      <Button disabled>Off</Button>
    </>,
  );
  expect(screen.getByRole("button", { name: "Deploy" }).getAttribute("type")).toBe("button");
  expect(screen.getByRole("button", { name: "Delete" }).className).toContain("text-danger");
  expect(screen.getByRole("button", { name: "Off" }).hasAttribute("disabled")).toBe(true);
});

test("Badge (Chip) is neutral unless warning or danger", () => {
  render(<Badge>project</Badge>);
  expect(screen.getByText("project").className).toContain("bg-fill-faint");
});

test("Status always shows the word", () => {
  render(<Status tone="danger">Down</Status>);
  expect(screen.getByText("Down").className).toContain("text-danger");
});

test("Meter colour comes from the threshold, never the metric", () => {
  expect([meterTone(10), meterTone(60), meterTone(79), meterTone(80)]).toEqual([
    "neutral",
    "warning",
    "warning",
    "danger",
  ]);
  render(<Meter label="Disk" value="78%" percent={78} />);
  expect(screen.getByRole("progressbar", { name: "Disk" })).toBeTruthy();
});

test("Tabs mark a pending tab with the dot", () => {
  render(
    <Tabs defaultValue="a">
      <TabsList>
        <TabsTrigger value="a">Source</TabsTrigger>
        <TabsTrigger value="b" pending>
          Networking
        </TabsTrigger>
      </TabsList>
    </Tabs>,
  );
  expect(screen.getByRole("tab", { name: "Networking" }).hasAttribute("data-pending")).toBe(true);
  expect(screen.getByRole("tab", { name: "Source" }).hasAttribute("data-pending")).toBe(false);
});

function SegmentedDemo() {
  const [v, setV] = useState("auto");
  return (
    <Segmented value={v} onValueChange={setV} aria-label="Replicas">
      <SegmentedItem value="manual">Manual</SegmentedItem>
      <SegmentedItem value="auto">Automatic</SegmentedItem>
    </Segmented>
  );
}

test("Segmented always keeps a choice", () => {
  render(<SegmentedDemo />);
  const auto = screen.getByRole("radio", { name: "Automatic" });
  fireEvent.click(auto);
  expect(auto.getAttribute("data-state")).toBe("on");
  fireEvent.click(screen.getByRole("radio", { name: "Manual" }));
  expect(screen.getByRole("radio", { name: "Manual" }).getAttribute("data-state")).toBe("on");
});

test("OptionCard is a radio with title and hint", () => {
  render(
    <RadioGroup defaultValue="m">
      <OptionCard value="s" title="Small" hint="0.25 vCPU" />
      <OptionCard value="m" title="Medium" />
    </RadioGroup>,
  );
  expect(screen.getByRole("radio", { name: /Medium/ }).getAttribute("data-state")).toBe("checked");
  expect(screen.getByText("0.25 vCPU")).toBeTruthy();
});

test("Input, Checkbox and Switch render as form controls", () => {
  render(
    <>
      <Input aria-label="Name" aria-invalid />
      <Checkbox aria-label="api" defaultChecked />
      <Switch aria-label="Backups" />
    </>,
  );
  expect(screen.getByRole("textbox", { name: "Name" })).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "api" }).getAttribute("data-state")).toBe("checked");
  expect(screen.getByRole("switch", { name: "Backups" })).toBeTruthy();
});

test("StatTile colours the value only for danger", () => {
  render(<StatTile label="Alerts" value="3" tone="danger" />);
  expect(screen.getByText("3").className).toContain("text-danger");
});

test("Callout danger is announced as an alert", () => {
  render(<Callout tone="danger">Could not move services off</Callout>);
  expect(screen.getByRole("alert").textContent).toContain("Could not move services off");
});

test("ProjectRow shows state as dot and word, no role", () => {
  render(
    <ProjectRow
      initials="BC"
      name="billing-core"
      envs="production"
      summary="4 services"
      state="degraded"
      issue="1 failing"
    />,
  );
  expect(screen.getByText("1 failing")).toBeTruthy();
});

test("FlowShell has back, crumbs, steps and marks the current step", async () => {
  await renderInRouter(
    <FlowShell
      title="New project"
      back={routes.projects}
      steps={<WizardSteps steps={["Source", "Configure", "Deploy"]} at={1} />}
    >
      <p>body</p>
    </FlowShell>,
  );
  expect(screen.getByRole("link", { name: "Back" }).getAttribute("href")).toBe("/projects");
  expect(
    screen.getByText("Configure").closest("[aria-current]")?.getAttribute("aria-current"),
  ).toBe("step");
});
