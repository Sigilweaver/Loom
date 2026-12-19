/** A schedule's own failure webhook: settings, a test and recent deliveries. */

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Bell, Trash2 } from "lucide-react";
import { deleteScheduleWebhook, getWebhook, type ScheduleResponse } from "@api";
import { Button, Modal, useConfirm, useToast } from "@components/ui";
import {
  DeliveryLog,
  WebhookForm,
  webhookKey,
} from "@components/webhooks/WebhookSettings";

export function ScheduleWebhookDialog({
  schedule,
  onClose,
}: {
  schedule: ScheduleResponse;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const scope = { kind: "schedule", scheduleId: schedule.id } as const;
  const key = webhookKey(scope);
  const settings = useQuery({
    queryKey: key,
    queryFn: () => getWebhook(scope),
  });

  const remove = useMutation({
    mutationFn: () => deleteScheduleWebhook(schedule.id),
    onSuccess: async () => {
      toast.success("Webhook removed.");
      await queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (err) => toast.error(err, "Failed to remove the webhook"),
  });

  const handleRemove = async () => {
    const ok = await confirm({
      title: "Remove this webhook?",
      message:
        "Failed runs of this schedule will no longer be sent to it. Its delivery log is kept.",
      confirmLabel: "Remove webhook",
      tone: "danger",
    });
    if (ok) remove.mutate();
  };

  const name = schedule.workflow_name ?? "this schedule";
  return (
    <Modal
      open
      onClose={onClose}
      size="lg"
      icon={<Bell className="h-5 w-5" />}
      title="Failure webhook"
      description={`Send a webhook when a run of ${name} from this schedule fails.`}
      footer={
        <>
          {settings.data?.url && settings.data.can_manage && (
            <Button
              variant="ghost"
              icon={<Trash2 className="h-4 w-4" />}
              loading={remove.isPending}
              onClick={() => void handleRemove()}
              className="mr-auto"
            >
              Remove webhook
            </Button>
          )}
          <Button onClick={onClose}>Close</Button>
        </>
      }
    >
      <div className="space-y-6">
        <WebhookForm scope={scope} />
        <section aria-labelledby="schedule-deliveries">
          <h3
            id="schedule-deliveries"
            className="mb-2 text-sm font-semibold text-ink"
          >
            Recent deliveries
          </h3>
          <DeliveryLog scope={scope} />
        </section>
      </div>
    </Modal>
  );
}
