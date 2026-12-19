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

Hub has no self-service sign-up with a password. After the first account, only an Owner or Admin can create password accounts. With [single sign-on](./hub-configuration.md#single-sign-on-oidc) on, a provider user's first sign-in can make their account, unless `OIDC_ALLOW_SIGNUP` is `false`.

## Single sign-on accounts

Accounts that sign in with single sign-on show an **SSO** badge. They have no Hub password until an Owner or Admin sets one under **Edit**, which also lets that person sign in with a password. Hub matches the provider account by its subject, not by name, so renaming a Hub account does not break its single sign-on. If a role claim is set in `OIDC_ROLE_CLAIM`, the provider sets the role at each sign-in, and a role you change here lasts only until then.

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
- Loses its API tokens. Enabling the account later does not bring them back.
- Keeps its workflows, schedules, executions and group memberships.
- Runs nothing. Its schedules skip their runs and stay switched on, so they start again when the account is enabled. Queued runs fail with a message that the user is disabled, and Servers refuse its tokens.

Click the enable icon to let the account sign in again. Disabling is the safer choice when someone leaves for a while, or when you are not yet sure whether to delete an account.

## Sign a user out everywhere

Click the sign-out icon to end every session of that account and revoke its API tokens, for example after a lost laptop. The account stays active, and the user can sign in again. A password change by an Admin, or by the user, also signs them out everywhere, but keeps their API tokens.

## Delete a user

Click the delete icon and confirm. When a user is deleted:

- Their sessions end, their API tokens are deleted and their group memberships are removed.
- Their workflows, schedules and executions stay in the database, without an owner. Owner, Admin and Auditor accounts can still see them.
- Their schedules are switched off, because scheduled runs execute as the schedule's owner.
- A new account that reuses the name gets none of it.

You cannot delete the Owner or your own account.

## The Owner account

The first account registered on a fresh Hub is the Owner. Registering it needs the setup token that Hub prints in its log; see [Deployment](./deployment.md#6-create-the-owner-account). It cannot be deleted and its role cannot change. Its password can be changed by the Owner from the profile menu.

Register the Owner account right after the first start, before other people can reach Hub.

If the Owner forgets their password, or is the only one who could unlock an account and is locked out, nobody in the web app can help. Whoever runs the Hub container can, with the [administration commands](./deployment.md#administration-commands):

```bash
docker compose run --rm hub reset-password <username>   # prints a new password
docker compose run --rm hub unlock <username>
```

## Your own account

Every user can change their own username and password from the profile menu in the web app. It asks for the current password.

Changing your password signs you out on every other device.

**Your sessions**, in the same menu, lists the places where you are signed in: the browser and system, the address it signed in from, and when it was last used. Your current one is marked **This device**. You can sign out any of the others one at a time, or all of them at once with **Sign out other sessions**. If you see one you don't recognise, sign it out and change your password.

There is no password reset by email. If someone forgets a password, an Owner or Admin sets a new one. For the Owner, see [The Owner account](#the-owner-account).

## API tokens

Scripts and other tools can use Hub with a personal API token instead of a password. Open **API tokens** in the account menu, give the token a name, and choose:

- **Access:** **Read only** tokens can only read (`GET` requests). **Read and write** tokens can do anything you can do in Hub.
- **Expires after:** 30 days, 90 days or a year. Every token expires.

Hub shows the token once, right after you create it, and keeps only a hash. Send it as `Authorization: Bearer <token>`. A token acts as you, with your current role, so a role change applies to it at once.

A token cannot change your password or manage your sessions or tokens. Those need a password sign-in, so a leaked token cannot lock you out or make itself permanent. Revoke a token you no longer use, or any you think has leaked; it stops working at once. Changing your password keeps your tokens. An Admin who disables your account or signs you out everywhere also revokes your tokens.
