/**
 * Notifications: the Hub-wide webhook sent when any run fails, and the
 * recent delivery log of every webhook (Hub-wide and per schedule).
 */

import { useHasMinRole } from "@state/authStore";
import { Alert, Card, CardHeader, Page, PageHeader } from "@components/ui";
import { DeliveryLog, WebhookForm } from "@components/webhooks/WebhookSettings";

const GLOBAL = { kind: "global" } as const;

export function NotificationsTab() {
  const canManage = useHasMinRole("admin");

  return (
    <Page>
      <PageHeader
        title="Notifications"
        description="Send a webhook when a workflow run fails. Schedule owners can also add a webhook for their own schedules."
      />
      {!canManage ? (
        <Alert tone="info">
          Only admins and owners can view and change notification webhooks.
        </Alert>
      ) : (
        <div className="grid gap-6">
          <Card padding="none">
            <CardHeader title="Failed run webhook" />
            <div className="p-5">
              <WebhookForm scope={GLOBAL} />
              <p className="mt-4 text-xs text-ink-subtle">
                Each request is a JSON POST with headers X-Loom-Event,
                X-Loom-Delivery and X-Loom-Timestamp. With a secret,
                X-Loom-Signature is sha256= followed by the hex HMAC-SHA256 of
                the timestamp, a dot and the body.
              </p>
            </div>
          </Card>
          <section aria-labelledby="deliveries-heading">
            <h2
              id="deliveries-heading"
              className="mb-3 text-base font-semibold text-ink"
            >
              Recent deliveries
            </h2>
            <DeliveryLog scope={GLOBAL} showScope />
          </section>
        </div>
      )}
    </Page>
  );
}
