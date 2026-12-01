import { useState } from "react";
import {
  Button,
  ErrorNotice,
  Field,
  Input,
  Segmented,
  SegmentedItem,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components";
import { choiceOf } from "@/lib/choice";
import { refusalText } from "@/lib/refusal";
import type { UiError } from "@/rpc/errors";

export type SecretScope = "org" | "project" | "service";
const SCOPE_TYPES: ReadonlyArray<SecretScope> = ["org", "project", "service"];
export type SecretInput = {
  readonly scopeType: SecretScope;
  // Set only for the service scope: the service the secret belongs to (D-4).
  readonly serviceId?: string;
  readonly name: string;
  readonly value: string;
};
export type ServiceChoice = { readonly id: string; readonly label: string };

// Create a secret, or a new version of one (`fixed`: its name, scope and service). The value field is masked and emptied
// as soon as it is sent: it lives in this component's state only, never in storage, the URL or a log (FR-045, SC-003).
export function SecretForm({
  pending,
  fixed,
  services = [],
  error,
  onSubmit,
}: {
  pending: boolean;
  fixed?:
    | {
        readonly name: string;
        readonly scopeType: SecretScope;
        readonly serviceId?: string | undefined;
      }
    | undefined;
  services?: ReadonlyArray<ServiceChoice>;
  error?: UiError | undefined;
  onSubmit: (input: SecretInput) => void;
}) {
  const [scopeType, setScopeType] = useState<SecretScope>(fixed?.scopeType ?? "project");
  const [serviceId, setServiceId] = useState<string>(fixed?.serviceId ?? services[0]?.id ?? "");
  const [name, setName] = useState(fixed?.name ?? "");
  const [value, setValue] = useState("");
  const onField = (field: string) => (error?.field === field ? refusalText(error) : undefined);
  const notice = error && error.field === undefined ? error : undefined;
  const needsService = scopeType === "service";
  const serviceMissing = needsService && serviceId === "";
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        const input: SecretInput = {
          scopeType,
          ...(needsService ? { serviceId } : {}),
          name: name.trim(),
          value,
        };
        setValue("");
        onSubmit(input);
      }}
    >
      {fixed === undefined && (
        <Field id="secret-scope" label="Scope">
          <Segmented
            aria-label="Scope"
            value={scopeType}
            onValueChange={(v) => {
              const next = choiceOf(SCOPE_TYPES, v);
              if (next !== undefined) setScopeType(next);
            }}
          >
            <SegmentedItem value="project">Project</SegmentedItem>
            <SegmentedItem value="org">Organization</SegmentedItem>
            {services.length > 0 && <SegmentedItem value="service">Service</SegmentedItem>}
          </Segmented>
        </Field>
      )}
      {needsService && fixed === undefined && (
        <Field id="secret-service" label="Service" hint="Only this service reads the secret.">
          <Select value={serviceId} onValueChange={setServiceId}>
            <SelectTrigger id="secret-service" aria-label="Service">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {services.map((service) => (
                <SelectItem key={service.id} value={service.id}>
                  {service.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
      )}
      <Field
        id="secret-name"
        label="Name"
        error={onField("name")}
        hint={
          fixed === undefined
            ? "Uppercase letters, digits and underscores, such as DATABASE_URL."
            : undefined
        }
      >
        <Input
          id="secret-name"
          value={name}
          readOnly={fixed !== undefined}
          onChange={(e) => setName(e.target.value)}
          aria-invalid={onField("name") ? true : undefined}
          className="font-mono"
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      <Field
        id="secret-value"
        label="Value"
        error={onField("value")}
        hint="Shown once, when you save it. Never again."
      >
        <Input
          id="secret-value"
          type="password"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          aria-invalid={onField("value") ? true : undefined}
          autoComplete="new-password"
          spellCheck={false}
        />
      </Field>
      {notice && <ErrorNotice error={notice} />}
      <div className="flex justify-end">
        <Button
          type="submit"
          tone="primary"
          size="sm"
          disabled={pending || name.trim() === "" || value === "" || serviceMissing}
        >
          {pending ? "Saving…" : "Save secret"}
        </Button>
      </div>
    </form>
  );
}
