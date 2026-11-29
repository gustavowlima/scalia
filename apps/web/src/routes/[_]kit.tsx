import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import {
  AppShell,
  Avatar,
  Badge,
  Button,
  Callout,
  Disclosure,
  Drawer,
  DrawerContent,
  DrawerTrigger,
  GroupLabel,
  ListRow,
  Meter,
  OptionCard,
  ProjectRow,
  RadioGroup,
  RowGroup,
  Segmented,
  SegmentedItem,
  SettingRow,
  StatTile,
  Status,
  Tabs,
  TabsList,
  TabsTrigger,
} from "@/components";

// Component kit, laid out like the Doop Dashboard frame (9xI28jo4cm) to check fidelity. Not a product screen.
function Kit() {
  const [size, setSize] = useState("medium");
  const [mode, setMode] = useState("auto");
  return (
    <AppShell
      current="dashboard"
      title="Dashboard"
      width="wide"
      actions={<Button tone="primary">New project</Button>}
    >
      <div className="grid grid-cols-4 gap-2.5">
        <StatTile label="Services" value="16" hint="in 4 projects" />
        <StatTile label="Healthy" value="12" hint="2 stopped, 1 deploying" />
        <StatTile label="Alerts" value="3" hint="1 down, 2 warnings" tone="danger" />
        <StatTile label="Servers" value="5 of 6" hint="1 without contact" />
      </div>
      <GroupLabel
        end={
          <Button tone="ghost" size="xs">
            All projects
          </Button>
        }
      >
        Recent projects
      </GroupLabel>
      <RowGroup>
        <ProjectRow
          initials="CK"
          name="checkout"
          envs="production · staging"
          summary="7 services · 6 healthy · checkout-api deploying release 42"
          state="deploying"
        />
        <ProjectRow
          initials="BC"
          name="billing-core"
          envs="production · staging"
          summary="4 services · 3 healthy · receipts failing since 13:58"
          state="degraded"
          issue="1 failing"
        />
        <ProjectRow
          initials="CP"
          name="customer-portal"
          envs="production"
          summary="3 services · all healthy · last deploy 3 days ago"
          state="healthy"
        />
        <ProjectRow
          initials="DS"
          name="data-sync"
          envs="staging"
          summary="2 services · none running yet"
          state="idle"
        />
      </RowGroup>
      <div className="grid grid-cols-2 gap-2.5">
        <div className="flex flex-col gap-2.5">
          <GroupLabel
            end={
              <Button tone="ghost" size="xs">
                Monitors
              </Button>
            }
          >
            Alerts · 3
          </GroupLabel>
          <RowGroup>
            <ListRow
              title="receipts is down"
              desc="billing-core / production · since 13:58"
              trailing={<Status tone="danger">Down</Status>}
            />
            <ListRow
              title="vm-app-04 not answering"
              desc="Servers · 3 min ago"
              trailing={<Status tone="danger">No contact</Status>}
            />
            <ListRow
              title="Certificate not renewing"
              desc="api.checkout.com.br · 21 days left"
              trailing={<Status tone="warning">Warning</Status>}
            />
          </RowGroup>
        </div>
        <div className="flex flex-col gap-2.5">
          <GroupLabel
            end={
              <Button tone="ghost" size="xs">
                Activity
              </Button>
            }
          >
            Recent deploys
          </GroupLabel>
          <RowGroup>
            <ListRow
              lead={<Avatar initials="GL" size={22} />}
              title="checkout-api · release 42"
              desc="checkout / production · 4 min ago"
              trailing={<Status tone="primary">Deploying</Status>}
            />
            <ListRow
              lead={<Avatar initials="BT" size={22} />}
              title="receipts · release 10"
              desc="billing-core / production · 32 min ago"
              trailing={<Status tone="danger">Rolled back</Status>}
            />
            <ListRow
              lead={<Avatar initials="AR" size={22} />}
              title="checkout-web · release 118"
              desc="checkout / production · 2 h ago"
              trailing={<Status tone="success">Live</Status>}
            />
          </RowGroup>
        </div>
      </div>

      <GroupLabel>Primitives</GroupLabel>
      <div className="flex flex-wrap items-center gap-2">
        <Button tone="primary">Deploy</Button>
        <Button>Secondary</Button>
        <Button tone="ghost">Ghost</Button>
        <Button tone="link">Confirm</Button>
        <Button tone="danger">Delete</Button>
        <Button disabled>Disabled</Button>
        <Badge>project</Badge>
        <Badge tone="warning">agent update</Badge>
        <Badge tone="danger">blocked</Badge>
      </div>
      <Tabs defaultValue="scale">
        <TabsList>
          <TabsTrigger value="source">Source</TabsTrigger>
          <TabsTrigger value="networking" pending>
            Networking
          </TabsTrigger>
          <TabsTrigger value="scale">Scale</TabsTrigger>
        </TabsList>
      </Tabs>
      <Segmented value={mode} onValueChange={setMode}>
        <SegmentedItem value="manual">Manual</SegmentedItem>
        <SegmentedItem value="auto">Automatic</SegmentedItem>
      </Segmented>
      <Meter label="Disk · 31 of 40 GB" value="78%" percent={78} />
      <SettingRow
        title="Size of each replica"
        hint="CPU and memory reserved for every copy of api."
      >
        <RadioGroup value={size} onValueChange={setSize} className="grid-cols-2">
          <OptionCard value="small" title="Small" hint="0.25 vCPU · 256 MiB" />
          <OptionCard value="medium" title="Medium" hint="0.5 vCPU · 512 MiB" />
        </RadioGroup>
      </SettingRow>
      <Callout tone="warning">nightly-report needs a schedule before you can deploy.</Callout>
      <Disclosure title="Advanced" hint="Compression, extra copy in another region">
        <span className="text-small text-text-muted">Nothing here yet.</span>
      </Disclosure>
      <Drawer>
        <div>
          <DrawerTrigger asChild>
            <Button>Open drawer</Button>
          </DrawerTrigger>
        </div>
        <DrawerContent
          title="api"
          sub="Web service · fraud-score"
          footer={
            <>
              <Button tone="ghost">Cancel</Button>
              <Button tone="primary">Save</Button>
            </>
          }
        >
          <SettingRow title="Replicas" hint="Automatic adds copies under load.">
            <Segmented value={mode} onValueChange={setMode}>
              <SegmentedItem value="manual">Manual</SegmentedItem>
              <SegmentedItem value="auto">Automatic</SegmentedItem>
            </Segmented>
          </SettingRow>
        </DrawerContent>
      </Drawer>
    </AppShell>
  );
}

export const Route = createFileRoute("/_kit")({ component: Kit });
