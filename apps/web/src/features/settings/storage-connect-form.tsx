import { useState } from "react";
import { Button, Callout, ErrorNotice, Field, Input, Switch } from "@/components";
import { refusalText } from "@/lib/refusal";
import type { UiError } from "@/rpc/errors";

export type StorageFormInput = {
  readonly name: string;
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly prefix: string;
  readonly credentialSecretName: string;
  readonly objectLock: boolean;
};

const FIELDS = [
  { key: "name", label: "Name", hint: "How this bucket is named in Scalia, such as backups-prod." },
  {
    key: "endpoint",
    label: "Endpoint",
    hint: "The S3-compatible address, such as https://s3.sa-east-1.amazonaws.com.",
  },
  { key: "bucket", label: "Bucket" },
  { key: "region", label: "Region", hint: "The bucket's region, such as sa-east-1." },
  {
    key: "prefix",
    label: "Path in the bucket",
    hint: "Four lowercase segments, organization/project/environment/resource, such as acme/shop/prod/db. Backups go under this path.",
  },
  {
    key: "credentialSecretName",
    label: "Credential secret",
    hint: 'The name of an organization secret whose value is {"accessKeyId": "…", "secretAccessKey": "…"}. Create it under Secrets first.',
  },
] as const;

// Connect a bucket (FR-026). Object Lock is on by default; turning it off shows what that means before saving.
export function StorageConnectForm({
  pending,
  error,
  onSubmit,
}: {
  pending: boolean;
  error?: UiError | undefined;
  onSubmit: (input: StorageFormInput) => void;
}) {
  const [values, setValues] = useState<Record<(typeof FIELDS)[number]["key"], string>>({
    name: "",
    endpoint: "",
    bucket: "",
    region: "",
    prefix: "",
    credentialSecretName: "",
  });
  const [objectLock, setObjectLock] = useState(true);
  const fieldError = (key: string) => (error?.field === key ? refusalText(error) : undefined);
  // A refusal on a field this form has goes under it; any other (no field, or one such as "storage") above the button.
  const notice = error && !FIELDS.some((f) => f.key === error.field) ? error : undefined;
  const required = FIELDS.every((f) => values[f.key].trim() !== "");
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          name: values.name.trim(),
          endpoint: values.endpoint.trim(),
          bucket: values.bucket.trim(),
          region: values.region.trim(),
          prefix: values.prefix.trim(),
          credentialSecretName: values.credentialSecretName.trim(),
          objectLock,
        });
      }}
    >
      {FIELDS.map((f) => (
        <Field
          key={f.key}
          id={`storage-${f.key}`}
          label={f.label}
          hint={"hint" in f ? f.hint : undefined}
          error={fieldError(f.key)}
        >
          <Input
            id={`storage-${f.key}`}
            value={values[f.key]}
            onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
            aria-invalid={fieldError(f.key) ? true : undefined}
            autoComplete="off"
            spellCheck={false}
          />
        </Field>
      ))}
      <div className="flex items-center justify-between gap-4 rounded-field border border-border px-3.5 py-3">
        <div className="flex flex-col">
          <label htmlFor="storage-object-lock" className="text-small font-medium text-text-2">
            Object Lock
          </label>
          <span className="text-[12px] text-text-muted">
            Keeps each backup from being deleted before its expiry.
          </span>
        </div>
        <Switch
          id="storage-object-lock"
          aria-label="Object Lock"
          checked={objectLock}
          onCheckedChange={setObjectLock}
        />
      </div>
      {!objectLock && (
        <Callout tone="warning">
          Object Lock is off: anyone holding this key can delete your backups. Turn on Object Lock
          on the bucket to protect them.
        </Callout>
      )}
      {notice && <ErrorNotice error={notice} />}
      <div className="flex justify-end">
        <Button type="submit" tone="primary" size="sm" disabled={pending || !required}>
          {pending ? "Connecting…" : "Connect bucket"}
        </Button>
      </div>
    </form>
  );
}
