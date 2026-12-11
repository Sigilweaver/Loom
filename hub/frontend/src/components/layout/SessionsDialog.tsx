import { useCallback, useEffect, useState } from "react";
import { LogOut, MonitorSmartphone } from "lucide-react";
import { listOwnSessions, revokeOtherSessions, revokeOwnSession, type OwnSession } from "@api";
import { describeUserAgent, formatDateTime, formatRelativeTime } from "@utils/format";
import { Badge, Button, ErrorState, ListRow, LoadingState, Modal, useToast } from "@components/ui";

interface SessionsDialogProps {
  onClose: () => void;
}

function lastActive(session: OwnSession): string {
  const seen = session.last_used_at ?? session.created_at;
  return `Active ${formatRelativeTime(seen)}`;
}

/** The signed-in user's own sessions, with a way to end the ones on other devices. */
export function SessionsDialog({ onClose }: SessionsDialogProps) {
  const toast = useToast();
  const [sessions, setSessions] = useState<OwnSession[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setSessions(await listOwnSessions());
    } catch (err) {
      setLoadError(err);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const others = sessions?.filter((s) => !s.current) ?? [];

  const endOne = async (session: OwnSession) => {
    setBusy(session.id);
    try {
      await revokeOwnSession(session.id);
      setSessions((list) => list?.filter((s) => s.id !== session.id) ?? null);
      toast.success(`Signed out ${describeUserAgent(session.user_agent)}.`);
    } catch (err) {
      toast.error(err, "Could not end that session");
    } finally {
      setBusy(null);
    }
  };

  const endOthers = async () => {
    setBusy("others");
    try {
      await revokeOtherSessions();
      setSessions((list) => list?.filter((s) => s.current) ?? null);
      toast.success("Signed out your other sessions.");
    } catch (err) {
      toast.error(err, "Could not end your other sessions");
    } finally {
      setBusy(null);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="Your sessions"
      description="Places where you are signed in to Hub. End any you don't recognise, then change your password."
      icon={<MonitorSmartphone className="h-5 w-5" />}
      dismissable={busy === null}
      footer={
        <>
          <Button onClick={onClose} disabled={busy !== null}>
            Close
          </Button>
          <Button
            variant="danger"
            icon={<LogOut className="h-4 w-4" />}
            loading={busy === "others"}
            disabled={others.length === 0 || (busy !== null && busy !== "others")}
            onClick={endOthers}
          >
            Sign out other sessions
          </Button>
        </>
      }
    >
      {loadError ? (
        <ErrorState message="Could not load your sessions." onRetry={load} />
      ) : sessions === null ? (
        <LoadingState label="Loading sessions..." />
      ) : (
        <ul className="space-y-2" aria-label="Sessions">
          {sessions.map((session) => {
            const label = describeUserAgent(session.user_agent);
            return (
              <li key={session.id}>
                <ListRow
                  icon={MonitorSmartphone}
                  iconTone={session.current ? "success" : "neutral"}
                  title={
                    <span className="flex items-center gap-2">
                      {label}
                      {session.current && <Badge tone="success">This device</Badge>}
                    </span>
                  }
                  subtitle={
                    <span title={`Signed in ${formatDateTime(session.created_at)}`}>
                      {lastActive(session)}
                      {session.ip_address ? ` from ${session.ip_address}` : ""}
                    </span>
                  }
                  action={
                    !session.current && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Sign out ${label}`}
                        loading={busy === session.id}
                        disabled={busy !== null && busy !== session.id}
                        onClick={() => endOne(session)}
                      >
                        Sign out
                      </Button>
                    )
                  }
                />
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
}
