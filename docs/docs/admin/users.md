---
sidebar_position: 7
title: User Management
---

# User Management

Manage accounts from **Admin > Users**. You need the Owner or Admin role.

## Create a user

Click **Create User** and fill in:

- **Username**: 3 to 255 characters, unique.
- **Password**: 8 to 128 characters.
- **Role**: see [Roles and Permissions](./roles.md). New accounts default to User.

Hub has no self-service sign-up. After the first account, only an Owner or Admin can create accounts.

## Edit a user

Click the edit icon to change the username, password or role. Owners and Admins can disable, sign out and delete the accounts they can edit.

Renaming a user keeps everything they own: workflows, schedules and executions belong to the account, not to its name, and show the new name.

:::warning Role changes
Changing a User to an Admin or Auditor removes their access to the user area (workflows, schedules and executions they created). The data stays in Hub, but they can no longer open it. Consider giving the person a second account instead.
:::

Admins can manage Auditors and Users. Only the Owner can manage Admins.

## Locked accounts

After too many wrong passwords in a row, Hub locks an account for a while (15 minutes by default; see [Hub configuration](./hub-configuration.md#account-lockout)). The list shows a **Locked** badge. Click the unlock icon to let the user sign in again at once. Setting a new password for the user also unlocks the account.

## Disable a user

Click the disable icon and confirm. A disabled account:

- Is signed out on every device, and cannot sign in. Hub answers a sign-in as it would a wrong password.
- Keeps its workflows, schedules, executions and group memberships.
- Runs nothing. Its schedules skip their runs and stay switched on, so they start again when the account is enabled. Queued runs fail with a message that the user is disabled, and Servers refuse its tokens.

Click the enable icon to let the account sign in again. Disabling is the safer choice when someone leaves for a while, or when you are not yet sure whether to delete an account.

## Sign a user out everywhere

Click the sign-out icon to end every session of that account, for example after a lost laptop. The account stays active, and the user can sign in again. A password change by an Admin, or by the user, also signs them out everywhere.

## Delete a user

Click the delete icon and confirm. When a user is deleted:

- Their sessions end and their group memberships are removed.
- Their workflows, schedules and executions stay in the database, without an owner. Owner, Admin and Auditor accounts can still see them.
- Their schedules are switched off, because scheduled runs execute as the schedule's owner.
- A new account that reuses the name gets none of it.

You cannot delete the Owner or your own account.

## The Owner account

The first account registered on a fresh Hub is the Owner. It cannot be deleted and its role cannot change. Its password can be changed by the Owner from the profile menu.

Register the Owner account right after the first start, before other people can reach Hub.

## Your own account

Every user can change their own username and password from the profile menu in the web app. It asks for the current password.

Changing your password signs you out on every other device.

**Your sessions**, in the same menu, lists the places where you are signed in: the browser and system, the address it signed in from, and when it was last used. Your current one is marked **This device**. You can sign out any of the others one at a time, or all of them at once with **Sign out other sessions**. If you see one you don't recognise, sign it out and change your password.

There is no password reset by email. If someone forgets a password, an Owner or Admin sets a new one.
