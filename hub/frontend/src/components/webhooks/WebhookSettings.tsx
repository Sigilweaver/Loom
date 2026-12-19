/**
 * Settings form and delivery log for a failure webhook, used for the
 * Hub-wide webhook (admin Notifications page) and for a schedule's own.
 */

import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, Send } from "lucide-react";
import {
  getWebhook,
  listWebhookDeliveries,
  saveWebhook,
  testWebhook,
  type WebhookDelivery,
  type WebhookScope,
  type WebhookSettings,
} from "@api";
import { errorMessage } from "@utils/errors";
import { formatDateTime, formatRelativeTime } from "@utils/format";
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  TBody,
  THead,
  Table,
  Td,
  Th,
  Tr,
  useToast,
  type Tone,
} from "@components/ui";

export const MIN_SECRET_LENGTH = 16;

export function webhookKey(scope: WebhookScope): readonly string[] {
  return scope.kind === "global"
    ? ["webhooks", "global"]
    : ["webhooks", "schedule", scope.scheduleId];
}

/** A random signing secret (32 bytes, hex). */
export function generateSecret(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Problems with the form that the Hub would refuse anyway, checked before sending. */
export function formProblem(
  enabled: boolean,
  url: string,
  secret: string,
): string | null {
  if (enabled && !url.trim())
    return "Enter a webhook URL before turning the webhook on.";
  if (url.trim() && !/^https?:\/\//i.test(url.trim())) {
    return "The webhook URL must start with https:// or http://.";
  }
  if (secret && secret.length < MIN_SECRET_LENGTH) {
    return `The signing secret must be at least ${MIN_SECRET_LENGTH} characters.`;
  }
  return null;
}

const STATUS_TONE: Record<WebhookDelivery["status"], Tone> = {
  delivered: "success",
  failed: "danger",
  blocked: "warning",
};

const STATUS_LABEL: Record<WebhookDelivery["status"], string> = {
  delivered: "Delivered",
  failed: "Failed",
  blocked: "Blocked",
};

/** One line about a delivery's outcome, e.g. "Delivered (HTTP 204)". */
export function deliveryOutcome(delivery: WebhookDelivery): string {
  const label = STATUS_LABEL[delivery.status];
  return delivery.http_status
    ? `${label} (HTTP ${delivery.http_status})`
    : label;
}

interface WebhookFormProps {
  scope: WebhookScope;
  /** Called after a save, e.g. to refresh a list that shows whether a webhook is on. */
  onSaved?: (settings: WebhookSettings) => void;
}

export function WebhookForm({ scope, onSaved }: WebhookFormProps) {
  const settings = useQuery({
    queryKey: webhookKey(scope),
    queryFn: () => getWebhook(scope),
  });

  if (settings.isPending)
    return <LoadingState label="Loading webhook settings..." />;
  if (settings.isError) {
    return (
      <ErrorState
        title="Could not load the webhook settings"
        message={errorMessage(settings.error)}
        onRetry={() => void settings.refetch()}
      />
    );
  }
  // A new key after each save starts the fields again from the saved values.
  return (
    <WebhookFields
      key={`${settings.data.updated_at ?? "new"}-${settings.data.has_secret}`}
      scope={scope}
      current={settings.data}
      onSaved={onSaved}
    />
  );
}

function WebhookFields({
  scope,
  current,
  onSaved,
}: WebhookFormProps & { current: WebhookSettings }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const key = webhookKey(scope);

  const [enabled, setEnabled] = useState(current.enabled);
  const [url, setUrl] = useState(current.url ?? "");
  const [secret, setSecret] = useState("");
  const [showSecret, setShowSecret] = useState(false);
  const [clearSecret, setClearSecret] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<WebhookDelivery | null>(null);

  const refreshDeliveries = () =>
    queryClient.invalidateQueries({ queryKey: [...key, "deliveries"] });

  const save = useMutation({
    mutationFn: () =>
      saveWebhook(scope, {
        enabled,
        url: url.trim() || null,
        secret: secret || null,
        clear_secret: clearSecret && !secret,
      }),
    onSuccess: (saved) => {
      toast.success("Webhook settings saved.");
      onSaved?.(saved);
      queryClient.setQueryData(key, saved);
    },
  });

  const test = useMutation({
    mutationFn: () => testWebhook(scope),
    onSuccess: (result) => {
      setTestResult(result);
      void refreshDeliveries();
    },
  });

  const readOnly = !current.can_manage;
  const dirty =
    enabled !== current.enabled ||
    url.trim() !== (current.url ?? "") ||
    secret !== "" ||
    clearSecret;

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const found = formProblem(enabled, url, secret);
    setProblem(found);
    if (found) return;
    save.reset();
    save.mutate();
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="space-y-4"
      aria-label="Webhook settings"
    >
      {readOnly && (
        <Alert tone="info">
          Only the person who manages this webhook can change it.
        </Alert>
      )}
      <Checkbox
        label="Send a webhook when a run fails"
        hint="Off by default. Nothing is sent until this is on and saved."
        checked={enabled}
        disabled={readOnly}
        onChange={(event) => setEnabled(event.target.checked)}
      />
      <Field
        label="Webhook URL"
        hint="Must be a public https:// or http:// address. Redirects are not followed."
      >
        <Input
          type="url"
          inputMode="url"
          placeholder="https://hooks.example.com/loom"
          value={url}
          disabled={readOnly}
          autoComplete="off"
          onChange={(event) => setUrl(event.target.value)}
        />
      </Field>
      {!readOnly && (
        <Field
          label="Signing secret (optional)"
          hint={
            showSecret && secret
              ? "Copy this secret now. It is not shown again after saving."
              : current.has_secret
                ? "A secret is set. Leave this empty to keep it."
                : `Requests are signed with HMAC-SHA256 in X-Loom-Signature. At least ${MIN_SECRET_LENGTH} characters.`
          }
        >
          <Input
            type={showSecret ? "text" : "password"}
            value={secret}
            autoComplete="new-password"
            placeholder={
              current.has_secret ? "Keep the current secret" : "No secret"
            }
            onChange={(event) => {
              setSecret(event.target.value);
              setShowSecret(false);
            }}
          />
        </Field>
      )}
      {!readOnly && (
        <div className="flex flex-wrap items-center gap-3">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            icon={<KeyRound className="h-4 w-4" />}
            onClick={() => {
              setSecret(generateSecret());
              setShowSecret(true);
              setClearSecret(false);
            }}
          >
            Generate a secret
          </Button>
          {current.has_secret && (
            <Checkbox
              label="Remove the current secret"
              checked={clearSecret && !secret}
              disabled={secret !== ""}
              onChange={(event) => setClearSecret(event.target.checked)}
            />
          )}
        </div>
      )}
      {readOnly && current.has_secret && (
        <p className="text-sm text-ink-muted">
          Requests are signed with a secret.
        </p>
      )}

      {problem && <Alert tone="danger">{problem}</Alert>}
      {save.isError && (
        <Alert tone="danger" title="The webhook was not saved">
          {errorMessage(save.error)}
        </Alert>
      )}
      {test.isError && (
        <Alert tone="danger" title="The test could not be sent">
          {errorMessage(test.error)}
        </Alert>
      )}
      {testResult && (
        <Alert
          tone={testResult.status === "delivered" ? "success" : "danger"}
          title={`Test: ${deliveryOutcome(testResult)}`}
          onDismiss={() => setTestResult(null)}
        >
          {testResult.error ?? `Sent to ${testResult.target}.`}
        </Alert>
      )}

      {!readOnly && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="submit"
            variant="primary"
            loading={save.isPending}
            disabled={!dirty}
          >
            Save
          </Button>
          <Button
            type="button"
            icon={<Send className="h-4 w-4" />}
            loading={test.isPending}
            disabled={!current.url}
            onClick={() => {
              setTestResult(null);
              test.mutate();
            }}
          >
            Send test
          </Button>
          {current.url && dirty && (
            <span className="text-xs text-ink-subtle">
              The test goes to the saved URL.
            </span>
          )}
        </div>
      )}
    </form>
  );
}

export function DeliveryLog({
  scope,
  showScope = false,
}: {
  scope: WebhookScope;
  showScope?: boolean;
}) {
  const deliveries = useQuery({
    queryKey: [...webhookKey(scope), "deliveries"],
    queryFn: () => listWebhookDeliveries(scope),
    refetchInterval: 30_000,
  });

  if (deliveries.isPending)
    return <LoadingState label="Loading deliveries..." />;
  if (deliveries.isError) {
    return (
      <ErrorState
        title="Could not load recent deliveries"
        message={errorMessage(deliveries.error)}
        onRetry={() => void deliveries.refetch()}
      />
    );
  }
  const rows = deliveries.data.deliveries;
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={Send}
        title="No deliveries yet"
        description="Failed runs and tests sent to this webhook appear here."
      />
    );
  }
  return (
    <Table aria-label="Recent deliveries">
      <THead>
        <tr>
          <Th>When</Th>
          <Th>Event</Th>
          {showScope && <Th className="hidden md:table-cell">Webhook</Th>}
          <Th>Result</Th>
          <Th className="hidden sm:table-cell">Attempts</Th>
        </tr>
      </THead>
      <TBody>
        {rows.map((delivery) => (
          <Tr key={delivery.id}>
            <Td className="whitespace-nowrap">
              <span title={formatDateTime(delivery.created_at)}>
                {formatRelativeTime(delivery.created_at)}
              </span>
            </Td>
            <Td>
              <div className="text-ink">
                {delivery.event === "webhook.test" ? "Test" : "Run failed"}
              </div>
              <div className="text-xs break-all text-ink-subtle">
                {delivery.target}
              </div>
            </Td>
            {showScope && (
              <Td className="hidden md:table-cell">
                {delivery.scope === "global" ? "Hub-wide" : "Schedule"}
              </Td>
            )}
            <Td>
              <Badge tone={STATUS_TONE[delivery.status]}>
                {deliveryOutcome(delivery)}
              </Badge>
              {delivery.error && (
                <div className="mt-1 text-xs text-ink-subtle">
                  {delivery.error}
                </div>
              )}
            </Td>
            <Td className="hidden sm:table-cell">{delivery.attempts}</Td>
          </Tr>
        ))}
      </TBody>
    </Table>
  );
}
