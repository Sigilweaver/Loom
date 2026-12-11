import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Copy, KeyRound } from "lucide-react";
import { createApiToken, listApiTokens, revokeApiToken, type ApiToken, type CreatedApiToken } from "@api";
import { errorMessage } from "@utils/errors";
import { formatDateTime, formatRelativeTime, formatTimeUntil } from "@utils/format";
import {
  Alert,
  Badge,
  Button,
  ErrorState,
  Field,
  Input,
  ListRow,
  LoadingState,
  Modal,
  Select,
  useToast,
} from "@components/ui";

interface ApiTokensDialogProps {
  onClose: () => void;
}

const LIFETIMES = [
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
  { days: 365, label: "1 year" },
];

function usage(token: ApiToken): string {
  const used = token.last_used_at ? `Used ${formatRelativeTime(token.last_used_at)}` : "Never used";
  return `${used} · Expires ${formatTimeUntil(token.expires_at)}`;
}

/** The signed-in user's personal API tokens: create, copy once, revoke. */
export function ApiTokensDialog({ onClose }: ApiTokensDialogProps) {
  const toast = useToast();
  const [tokens, setTokens] = useState<ApiToken[] | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"read" | "write">("read");
  const [days, setDays] = useState(90);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedApiToken | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      setTokens(await listApiTokens());
    } catch (err) {
      setLoadError(err);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault();
    setCreateError(null);
    setCreating(true);
    try {
      const token = await createApiToken({ name: name.trim(), scope, expires_in_days: days });
      setCreated(token);
      setName("");
      setTokens((list) => [token, ...(list ?? [])]);
    } catch (err) {
      setCreateError(errorMessage(err, "Could not create the token"));
    } finally {
      setCreating(false);
    }
  };

  const copyCreated = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.token);
      toast.success("Token copied.");
    } catch (err) {
      toast.error(err, "Could not copy the token");
    }
  };

  const handleRevoke = async (token: ApiToken) => {
    setRevoking(token.id);
    try {
      await revokeApiToken(token.id);
      setTokens((list) => list?.filter((t) => t.id !== token.id) ?? null);
      if (created?.id === token.id) setCreated(null);
      toast.success(`Revoked "${token.name}".`);
    } catch (err) {
      toast.error(err, "Could not revoke the token");
    } finally {
      setRevoking(null);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title="API tokens"
      description="Tokens let scripts use Hub as you, with your role. They can't change your password or manage your sessions or tokens."
      icon={<KeyRound className="h-5 w-5" />}
      size="lg"
      dismissable={!creating}
      footer={<Button onClick={onClose}>Close</Button>}
    >
      <div className="space-y-4">
        {created && (
          <Alert tone="success" title={`Created "${created.name}"`}>
            <p className="mb-2">Copy this token now. Hub keeps only a hash, so you won't see it again.</p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-surface-sunken px-2 py-1 font-mono text-xs" data-testid="new-token">
                {created.token}
              </code>
              <Button size="sm" icon={<Copy className="h-4 w-4" />} onClick={copyCreated}>
                Copy
              </Button>
            </div>
          </Alert>
        )}

        <form onSubmit={handleCreate} className="grid gap-3 sm:grid-cols-[1fr_auto_auto_auto] sm:items-end">
          <Field label="Name" hint="What the token is for">
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} required />
          </Field>
          <Field label="Access">
            <Select value={scope} onChange={(e) => setScope(e.target.value === "write" ? "write" : "read")}>
              <option value="read">Read only</option>
              <option value="write">Read and write</option>
            </Select>
          </Field>
          <Field label="Expires after">
            <Select value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {LIFETIMES.map((l) => (
                <option key={l.days} value={l.days}>
                  {l.label}
                </option>
              ))}
            </Select>
          </Field>
          <Button type="submit" variant="primary" loading={creating} disabled={!name.trim()}>
            Create token
          </Button>
        </form>
        {createError && <Alert>{createError}</Alert>}

        {loadError ? (
          <ErrorState message="Could not load your API tokens." onRetry={load} />
        ) : tokens === null ? (
          <LoadingState label="Loading API tokens..." />
        ) : tokens.length === 0 ? (
          <p className="text-sm text-ink-subtle">You have no API tokens.</p>
        ) : (
          <ul className="space-y-2" aria-label="API tokens">
            {tokens.map((token) => (
              <li key={token.id}>
                <ListRow
                  icon={KeyRound}
                  iconTone={token.scope === "write" ? "warning" : "info"}
                  title={
                    <span className="flex items-center gap-2">
                      {token.name}
                      <Badge tone={token.scope === "write" ? "warning" : "info"}>
                        {token.scope === "write" ? "Read and write" : "Read only"}
                      </Badge>
                    </span>
                  }
                  subtitle={
                    <span title={`Created ${formatDateTime(token.created_at)}, expires ${formatDateTime(token.expires_at)}`}>
                      <code className="font-mono">{token.prefix}...</code> · {usage(token)}
                    </span>
                  }
                  action={
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={`Revoke ${token.name}`}
                      loading={revoking === token.id}
                      disabled={revoking !== null && revoking !== token.id}
                      onClick={() => handleRevoke(token)}
                    >
                      Revoke
                    </Button>
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  );
}
