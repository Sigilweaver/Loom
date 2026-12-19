---
sidebar_position: 9
title: Using Hub
---

# Using Hub

Hub is the optional team platform. This page explains what you do with it as a Studio user. Administrators should read the [Administrator Guide](../../admin/index.md).

:::note Open beta
Hub is in open beta. See [Hub Open Beta](../../admin/hub-beta.md) for the current limitations.
:::

## What you use Hub for

| You want to...                                 | Where                                   |
| ---------------------------------------------- | --------------------------------------- |
| Query a database without knowing its password  | Studio, with a Hub connection           |
| Run workflows on a shared Server               | Studio in Hub mode, or the Hub web app  |
| Keep workflows in one shared place             | Studio (Open from Hub, Save to Hub), or the Hub web app |
| Run a workflow on a schedule                   | The Hub web app                         |
| See what ran and whether it worked             | The Hub web app                         |

Studio connects to Hub for connections, for running workflows, and to open and save workflows stored on the Hub. Organizing, scheduling and browsing the history of workflows happens in the Hub web app.

## Connect Studio to Hub

1. Open the **Settings** tab and expand **Execution**.
2. Set **Execution Mode** to **Hub**.
3. Enter the **Hub URL** your administrator gave you.
4. Click **Login to Hub** and sign in with your Hub username and password, or with an API token (below).
5. Optionally turn on **Remember login** to stay signed in after Studio restarts.

The status box shows **Connected as** your username when it works. If Studio cannot reach the Hub (you are offline, or the Hub is down), the status box says so and keeps your sign-in for when the Hub is back; only a sign-in the Hub turns down is forgotten.

A sign-in belongs to the Hub that issued it. Changing the **Hub URL** signs you out (and forgets a remembered sign-in), so sign in again to the new Hub.

### Sign in with an API token

If you sign in to the Hub web app with single sign-on, you have no Hub password. Use a personal API token instead:

1. In the Hub web app, open your account menu at the foot of the sidebar and choose **API tokens**.
2. Create a token. Give it **write** access if you want to save and run workflows from Studio; a read-only token can only open workflows and list connections. Copy it: the Hub shows it once.
3. In Studio's **Login to Hub** dialog, choose **API token**, paste the token and click **Login**.

The token acts as you until it expires or you revoke it in the Hub web app. **Logout** in Studio only makes Studio forget it; revoke it in the Hub web app to stop it working.

### Remember login

With **Remember login** off, Studio keeps your sign-in only until it closes. With it on, the desktop app keeps the sign-in (session or API token) in the system keychain (Keychain on macOS, Credential Manager on Windows, Secret Service on Linux), together with the Hub it is for; after a restart Studio uses it only for that Hub. Where there is no keychain, such as the web build or a Linux desktop without a keyring service, it is saved with Studio's settings instead. If the keychain refuses to store it, Studio says so once and saves it with the settings. Turning **Remember login** off forgets the saved sign-in at once; you stay signed in until Studio closes.

## Open and save Hub workflows

In Hub mode, the header has a **Hub** menu:

| Command               | What it does |
| --------------------- | ------------ |
| **Open from Hub...**  | Lists the workflows you can open (your own; auditors and administrators see everyone's), with owner and last change. Type to filter by name, owner, folder or tag, then click one. It opens at its newest revision in a new tab, replacing an empty, never-saved tab with no assistant chat (such as the Untitled tab Studio starts with). If it is already open, Studio switches to that tab. |
| **Save to Hub**       | Saves the tab as a new revision of the Hub workflow it came from. For a tab that is not on the Hub yet, this works like **Save to Hub as**. |
| **Save to Hub as...** | Uploads the tab as a new Hub workflow, with a name, folder and optional note. The tab takes the new name once the upload works. From then on the tab saves to that workflow. |

A tab opened from or saved to the Hub shows a cloud icon, and the header shows **Hub** with the revision number. For such a tab, `Ctrl+S` saves the next revision to the Hub instead of writing a file. **Save As** to a file switches the tab back to saving to that file.

Some saves need a decision:

- **Someone saved a newer revision.** Before saving, Studio checks whether the workflow changed on the Hub since you opened it. If it did, it says who saved which revision and asks before saving. **Save over it** makes your version the latest; the other stays in the workflow's version history. **Cancel** saves nothing; use **Save to Hub as** to keep your version as a separate workflow.
- **The workflow belongs to someone else.** Only the person who uploaded a workflow can save new revisions of it. Use **Save to Hub as** to save your own copy.
- **Your sign-in expired.** Studio asks you to sign in again and then carries on, whether you were opening, listing or saving.

You can keep editing while a save is under way. Changes you make in the meantime are not part of that revision, so the tab stays marked as unsaved until you save again.

Folders, tags, version history and restoring old versions are in the Hub web app.

## What changes in Hub mode

- **Hub connections** appear under **Settings > Connections** and in the connection list of database Read tools, marked `[Hub]`. You can use them but not see their credentials.
- **Previews and runs** go through Hub. For each request, Studio asks Hub for a short-lived token, sends the request to a Server that Hub picked, and the Server asks Hub for the credentials it needs. You never handle the credentials.
- **File browsing** with the **Remote** button shows only the folders your administrator granted you.
- Your **local connections** still work.

Hub mode needs a Server that Hub can reach and that is online. If Hub reports that no healthy server is available, ask your administrator.

## The Hub web app

Open your Hub URL in a browser and sign in. Users see four pages.

| Page            | What it does                                                                                |
| --------------- | ------------------------------------------------------------------------------------------- |
| **Home**        | Your recent workflows and executions.                                                       |
| **Workflows**   | Upload `.swwf` files, organize them in folders with tags, download them, and click **Run Now**. Open **Version history** on a workflow to list its versions (including those saved from Studio), see a diff, download one or restore it. |
| **Executions**  | History of your runs. Filter by status, cancel a queued or running execution, and read the error of a failed one. Status updates live. |
| **Schedules**   | Run a workflow every few minutes, hourly, daily, weekly or monthly. You can also enter a cron expression. |

To put a workflow on the Hub, use **Save to Hub as** in Studio, or upload the `.swwf` file on the **Workflows** page.

Administrators and auditors use a separate admin area of the same app. See [Roles and Permissions](../../admin/roles.md).

:::note Who a run belongs to
A run started with **Run Now** runs as you. A scheduled run runs as the person who created the schedule. Each uses that person's own connection and file grants.
:::

## If Hub is unavailable

- Local work is not affected. You can still open, edit and save workflows as files. Tabs opened from the Hub can be saved to a file with **Save As**.
- In Hub mode, previews and runs stop until Hub is back. Switch **Execution Mode** to **Bundled** or **External** to keep working against a Server without Hub.
- Hub connections are unavailable until you reconnect.

## More help

- Ask your administrator for your Hub URL and login.
- [Managing Connections](./connections.md)
- [Administrator Guide](../../admin/index.md)
