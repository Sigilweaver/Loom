import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import clsx from "clsx";
import { Check, ChevronDown, KeyRound, LogOut, MonitorSmartphone, Palette, UserCog } from "lucide-react";
import { useThemeStore, type Theme } from "@state/themeStore";
import { THEMES } from "../../themes/registry";
import { ROLE_LABELS } from "./navigation";
import { ThemeSwatch } from "./ThemeSwatch";
import type { AuthUser } from "@state/authStore";

const swatchItemClass =
  "relative flex cursor-pointer flex-col gap-1 rounded-md border border-transparent p-1.5 text-left outline-none data-[highlighted]:border-line-strong data-[highlighted]:bg-surface-hover data-[state=checked]:border-brand-500";

const itemClass =
  "flex cursor-pointer items-center gap-2 rounded-md px-3 py-2 text-sm text-ink-muted outline-none data-[highlighted]:bg-surface-hover data-[highlighted]:text-ink data-[disabled]:opacity-50";

interface UserMenuProps {
  user: AuthUser | null;
  collapsed?: boolean;
  signingOut: boolean;
  onEditProfile: () => void;
  onShowSessions: () => void;
  onShowApiTokens: () => void;
  onShowAppearance: () => void;
  onSignOut: () => void;
}

/** Account menu at the foot of the sidebar: theme swatches, appearance, profile, sessions, API tokens and sign out. */
export function UserMenu({
  user,
  collapsed = false,
  signingOut,
  onEditProfile,
  onShowSessions,
  onShowApiTokens,
  onShowAppearance,
  onSignOut,
}: UserMenuProps) {
  const { theme, accent, setTheme } = useThemeStore();
  const name = user?.username ?? "Unknown";
  const role = user?.role ? ROLE_LABELS[user.role] : "";

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={`Account menu for ${name}`}
          title={collapsed ? name : undefined}
          className={clsx(
            "group flex w-full items-center gap-3 rounded-lg p-2 text-left transition-colors hover:bg-surface-hover",
            collapsed && "justify-center"
          )}
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-sm font-medium text-accent-ink">
            {name.charAt(0).toUpperCase()}
          </span>
          {!collapsed && (
            <>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-ink">{name}</span>
                <span className="block truncate text-xs text-ink-subtle">{role}</span>
              </span>
              <ChevronDown className="h-4 w-4 shrink-0 text-ink-faint group-data-[state=open]:rotate-180" />
            </>
          )}
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          side="top"
          align="start"
          sideOffset={8}
          className="z-[70] w-72 rounded-lg border border-line bg-surface-raised p-1 shadow-lg"
        >
          <DropdownMenu.Label className="px-3 pt-2 pb-1 text-xs font-medium text-ink-subtle">
            Theme
          </DropdownMenu.Label>
          <DropdownMenu.RadioGroup
            value={theme}
            onValueChange={(value) => setTheme(value as Theme)}
            className="grid grid-cols-3 gap-1 px-1 pb-1"
          >
            {THEMES.map((option) => (
              <DropdownMenu.RadioItem
                key={option.id}
                value={option.id}
                className={swatchItemClass}
                aria-label={option.label}
                title={option.description}
                // Keep the menu open so themes can be compared one after another.
                onSelect={(event) => event.preventDefault()}
              >
                <ThemeSwatch theme={option} accent={option.id === theme ? accent : null} />
                <span className="flex items-center gap-1 text-[11px] leading-tight text-ink-muted">
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                  <DropdownMenu.ItemIndicator>
                    <Check className="h-3 w-3 text-accent-ink" />
                  </DropdownMenu.ItemIndicator>
                </span>
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
          <DropdownMenu.Item className={itemClass} onSelect={onShowAppearance}>
            <Palette className="h-4 w-4" />
            Appearance and accent...
          </DropdownMenu.Item>
          <DropdownMenu.Separator className="my-1 h-px bg-line" />
          <DropdownMenu.Item className={itemClass} onSelect={onEditProfile}>
            <UserCog className="h-4 w-4" />
            Edit profile
          </DropdownMenu.Item>
          <DropdownMenu.Item className={itemClass} onSelect={onShowSessions}>
            <MonitorSmartphone className="h-4 w-4" />
            Your sessions
          </DropdownMenu.Item>
          <DropdownMenu.Item className={itemClass} onSelect={onShowApiTokens}>
            <KeyRound className="h-4 w-4" />
            API tokens
          </DropdownMenu.Item>
          <DropdownMenu.Item className={itemClass} disabled={signingOut} onSelect={onSignOut}>
            <LogOut className="h-4 w-4" />
            {signingOut ? "Signing out..." : "Sign out"}
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
