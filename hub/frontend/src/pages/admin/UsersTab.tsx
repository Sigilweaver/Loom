/**
 * Users: create, edit and remove Hub accounts.
 */

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Ban,
  CircleCheck,
  KeySquare,
  Lock,
  LockOpen,
  LogOut,
  Pencil,
  Search,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import {
  deleteUser,
  listUsers,
  revokeUserSessions,
  setUserDisabled,
  unlockUser,
  type AdminUser,
} from "@api";
import { formatDateTime } from "@utils/format";
import { useAuthStore, type UserRole } from "@state/authStore";
import { errorMessage } from "@utils/errors";
import { RoleBadge } from "@components/RoleBadge";
import { useClientPage } from "@hooks/useClientPage";
import {
  Badge,
  Button,
  EmptyState,
  ErrorState,
  IconButton,
  Input,
  LoadingState,
  Page,
  Pagination,
  PageHeader,
  TBody,
  THead,
  Table,
  Td,
  Th,
  Tr,
  useConfirm,
  useToast,
} from "@components/ui";
import { UserDialog } from "./users/UserDialog";

const PAGE_SIZE = 50;

/** Owners manage everyone but themselves; admins manage auditors and users. */
export function canManageRole(
  actor: UserRole | undefined,
  target: UserRole,
): boolean {
  if (actor === "owner") return target !== "owner";
  if (actor === "admin") return target === "user" || target === "auditor";
  return false;
}

export function UsersTab() {
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const toast = useToast();
  const currentUser = useAuthStore((state) => state.user);

  // undefined: dialog closed, null: creating, otherwise the user being edited
  const [editing, setEditing] = useState<AdminUser | null | undefined>(
    undefined,
  );
  const [search, setSearch] = useState("");

  const users = useQuery({
    queryKey: ["admin", "users"],
    queryFn: () => listUsers(),
  });
  const reload = () =>
    queryClient.invalidateQueries({ queryKey: ["admin", "users"] });

  const canCreate =
    currentUser?.role === "owner" || currentUser?.role === "admin";

  const handleDelete = async (user: AdminUser) => {
    const ok = await confirm({
      title: "Delete user?",
      message: `"${user.username}" will no longer be able to sign in. This cannot be undone.`,
      confirmLabel: "Delete user",
      tone: "danger",
    });
    if (!ok) return;
    try {
      await deleteUser(user.id);
      toast.success(`Deleted "${user.username}".`);
      await reload();
    } catch (err) {
      toast.error(err, "Failed to delete user");
    }
  };

  const handleToggleDisabled = async (user: AdminUser) => {
    const disabling = !user.disabled_at;
    if (disabling) {
      const ok = await confirm({
        title: "Disable user?",
        message: `"${user.username}" will be signed out and unable to sign in, and their schedules will skip their runs. Their workflows and schedules are kept, and you can enable the account again.`,
        confirmLabel: "Disable user",
        tone: "danger",
      });
      if (!ok) return;
    }
    try {
      await setUserDisabled(user.id, disabling);
      toast.success(
        disabling
          ? `Disabled "${user.username}".`
          : `Enabled "${user.username}".`,
      );
      await reload();
    } catch (err) {
      toast.error(
        err,
        disabling ? "Failed to disable user" : "Failed to enable user",
      );
    }
  };

  const handleUnlock = async (user: AdminUser) => {
    try {
      await unlockUser(user.id);
      toast.success(`Unlocked "${user.username}".`);
      await reload();
    } catch (err) {
      toast.error(err, "Failed to unlock user");
    }
  };

  const handleSignOut = async (user: AdminUser) => {
    const ok = await confirm({
      title: "Sign out everywhere?",
      message: `"${user.username}" will be signed out on every device. They can sign in again.`,
      confirmLabel: "Sign out",
    });
    if (!ok) return;
    try {
      await revokeUserSessions(user.id);
      toast.success(`Signed out "${user.username}" everywhere.`);
    } catch (err) {
      toast.error(err, "Failed to sign out user");
    }
  };

  const allRows = users.data?.users ?? [];
  const query = search.trim().toLowerCase();
  const matching = query
    ? allRows.filter((u) => u.username.toLowerCase().includes(query))
    : allRows;
  const {
    page,
    setPage,
    pageItems: rows,
  } = useClientPage(matching, PAGE_SIZE, query);

  return (
    <Page>
      <PageHeader
        title="Users"
        description={
          users.data
            ? `${users.data.total} ${users.data.total === 1 ? "account" : "accounts"} on this Hub.`
            : "Accounts on this Hub."
        }
        actions={
          canCreate && (
            <Button
              variant="primary"
              icon={<UserPlus className="h-4 w-4" />}
              onClick={() => setEditing(null)}
            >
              Create user
            </Button>
          )
        }
      />

      {users.isPending ? (
        <LoadingState label="Loading users..." />
      ) : users.isError ? (
        <ErrorState
          title="Could not load users"
          message={errorMessage(users.error)}
          onRetry={() => void users.refetch()}
        />
      ) : (
        <>
          {allRows.length > PAGE_SIZE / 2 && (
            <div className="relative mb-4 w-full sm:max-w-sm">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ink-faint"
                aria-hidden="true"
              />
              <Input
                type="search"
                aria-label="Search users"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by username..."
                className="pl-9"
              />
            </div>
          )}
          {rows.length === 0 ? (
            <EmptyState
              icon={Users}
              title="No users found"
              description={query ? "Try a different search." : undefined}
              className="rounded-xl border border-line bg-surface-raised"
            />
          ) : (
            <Table>
              <THead>
                <tr>
                  <Th>User</Th>
                  <Th>Role</Th>
                  <Th className="hidden sm:table-cell">Created</Th>
                  <Th className="text-right">
                    <span className="sr-only">Actions</span>
                  </Th>
                </tr>
              </THead>
              <TBody>
                {rows.map((user) => {
                  const isYou = user.id === currentUser?.id;
                  const manageable =
                    canManageRole(currentUser?.role, user.role as UserRole) &&
                    !isYou;
                  return (
                    <Tr key={user.id}>
                      <Td>
                        <div className="flex items-center gap-3">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-sm font-medium text-accent-ink">
                            {user.username.charAt(0).toUpperCase()}
                          </span>
                          <span className="font-medium text-ink">
                            {user.username}
                            {isYou && (
                              <span className="ml-2 text-xs font-normal text-ink-subtle">
                                (you)
                              </span>
                            )}
                          </span>
                          {user.disabled_at && (
                            <Badge
                              tone="warning"
                              icon={<Ban className="h-3 w-3" />}
                            >
                              Disabled
                            </Badge>
                          )}
                          {user.locked_until && (
                            <Badge
                              tone="warning"
                              icon={<Lock className="h-3 w-3" />}
                              title={`Too many wrong passwords. Locked until ${formatDateTime(user.locked_until)}.`}
                            >
                              Locked
                            </Badge>
                          )}
                          {user.sso_linked && (
                            <Badge
                              tone="neutral"
                              icon={<KeySquare className="h-3 w-3" />}
                              title="Signs in with single sign-on"
                            >
                              SSO
                            </Badge>
                          )}
                        </div>
                      </Td>
                      <Td>
                        <RoleBadge role={user.role} />
                      </Td>
                      <Td className="hidden whitespace-nowrap sm:table-cell">
                        {new Date(user.created_at).toLocaleDateString()}
                      </Td>
                      <Td className="text-right whitespace-nowrap">
                        {manageable && (
                          <>
                            <IconButton
                              label={`Edit ${user.username}`}
                              onClick={() => setEditing(user)}
                            >
                              <Pencil className="h-4 w-4" />
                            </IconButton>
                            {user.locked_until && (
                              <IconButton
                                label={`Unlock ${user.username}`}
                                onClick={() => void handleUnlock(user)}
                              >
                                <LockOpen className="h-4 w-4" />
                              </IconButton>
                            )}
                            {!user.disabled_at && (
                              <IconButton
                                label={`Sign out ${user.username} everywhere`}
                                onClick={() => void handleSignOut(user)}
                              >
                                <LogOut className="h-4 w-4" />
                              </IconButton>
                            )}
                            <IconButton
                              label={
                                user.disabled_at
                                  ? `Enable ${user.username}`
                                  : `Disable ${user.username}`
                              }
                              onClick={() => void handleToggleDisabled(user)}
                            >
                              {user.disabled_at ? (
                                <CircleCheck className="h-4 w-4" />
                              ) : (
                                <Ban className="h-4 w-4" />
                              )}
                            </IconButton>
                            <IconButton
                              label={`Delete ${user.username}`}
                              tone="danger"
                              onClick={() => void handleDelete(user)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </IconButton>
                          </>
                        )}
                      </Td>
                    </Tr>
                  );
                })}
              </TBody>
            </Table>
          )}
          <Pagination
            page={page}
            pageSize={PAGE_SIZE}
            total={matching.length}
            onPageChange={setPage}
            noun="users"
          />
        </>
      )}

      {editing !== undefined && currentUser && (
        <UserDialog
          user={editing}
          currentRole={currentUser.role}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            toast.success(editing ? "User updated." : "User created.");
            void reload();
          }}
        />
      )}
    </Page>
  );
}
