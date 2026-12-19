---
sidebar_position: 8
title: Settings
---

# Settings

Open the **Settings** tab in the left pane. Its sections collapse and expand. Studio saves changes as you make them.

## General

| Setting         | Meaning                                                    |
| --------------- | ---------------------------------------------------------- |
| **Author Name** | The default author written into new workflows.             |

## Execution

Choose where workflows run. See [Execution modes](../concepts.md#execution-modes).

| Setting                       | Modes             | Meaning                                                           |
| ----------------------------- | ----------------- | ----------------------------------------------------------------- |
| **Execution Mode**            | All               | Bundled, External or Hub. The Full desktop app starts in Bundled. The Client app and the web build have no bundled Server, so they start in External and do not offer Bundled. |
| **Server URL**                | External          | Where Studio finds the Server. Default `http://localhost:25811`. Changes apply at once; no restart. In Bundled mode Studio uses the Server it started and does not show this field, unless **Auto-start bundled server** is off. |
| **Auto-start bundled server** | Bundled           | Start the bundled Server when the app launches. Desktop Full builds only. Takes effect the next time Studio starts. |
| **Preview Rows**              | Bundled, External | Rows shown in data previews. Default 100.                         |
| **Status**, **Test**          | Bundled, External | Whether the Server answers: **Connected**, **Can't reach** (nothing answered at the address) or **Can't use** (something answered but refused, for example because the Server needs a session token). Studio checks when you open the section and after you change the URL. **Test** checks again. |
| **Hub URL**                   | Hub               | Your Hub's address, for example `https://hub.example.com`. Changing it signs you out, so a sign-in is only ever sent to the Hub that issued it. |
| **Remember login**            | Hub               | Stay signed in after Studio restarts. The desktop app keeps the sign-in in the system keychain; see [Using Hub](./hub.md#remember-login). |
| **Login to Hub** / **Logout** | Hub               | Sign in with your Hub username and password, or with an API token from the Hub web app. |

### Connecting to a Server

When Studio starts in External mode and nothing answers at the Server URL, it asks for the address of your Server. The Full app asks too when it is in Bundled mode with **Auto-start bundled server** off and nothing answers; turn auto-start back on and restart Studio to use the bundled Server again. Type it, click **Test** to check it, then **Save**. **Not now** closes the prompt; previews then fail until a Server answers, and their errors name the address Studio tried. Fix the address here in **Settings > Execution**, or switch to Hub. In Hub mode, Hub chooses the Server: if it can't be reached, ask your Hub administrator.

## Connections

Shows your Hub connections (in Hub mode, when logged in) and your local connections. **Add Connection** creates a local one. See [Managing Connections](./connections.md).

## Appearance

| Setting                        | Meaning                                                            |
| ------------------------------ | ------------------------------------------------------------------ |
| **Theme**                      | 27 built-in themes: Sigilweaver (Signature, Dark, Light), High Contrast, and popular families such as GitHub, One, Nord, Gruvbox, Catppuccin, Tokyo Night, Solarized and Rose Pine. Families offer a dark and a light variant. |
| **Snap to grid**               | Snap tools to a 20 px grid.                                        |
| **Show minimap**               | Show the overview map. Choose its corner with **Minimap Position**. |
| **Show blocking indicators**   | Show the warning triangle on blocking tools.                       |
| **Show settings summaries**    | Show a one-line summary of each tool's settings under it. Default on, or off if you had comments hidden before summaries existed. Also a button in the canvas controls. See [Canvas](./canvas.md#settings-summaries). |
| **Edge Style**                 | Wire shape: Bezier (curved), Straight, Step (sharp corners) or Smooth Step. |

## Behavior

| Setting                   | Meaning                                                            |
| ------------------------- | ------------------------------------------------------------------ |
| **Auto-connect on drop**  | Wire a new tool to the nearest compatible tool when you drop it. Default on. |
| **Auto-connect radius**   | How far, in canvas pixels, Studio searches for a tool to connect (100 to 600, default 300). |

## Comments

| Setting                       | Meaning                                                      |
| ----------------------------- | ------------------------------------------------------------ |
| **Show comments on canvas**   | Show the comments you wrote under each tool.                 |
| **Text Alignment**            | Left, center or right.                                       |
| **Max Width**, **Max Height** | Size limits for the comment label.                           |

## Auto Layout

Controls the **Auto Layout** command on the canvas.

| Setting                                | Meaning                                                    |
| -------------------------------------- | ---------------------------------------------------------- |
| **Alignment**                          | Upstream keeps chains straight, Downstream aligns tools with their outputs, Balanced centers them. |
| **Horizontal Spacing**, **Vertical Spacing** | Gaps between columns and rows, in pixels.            |
| **Grid Snap**                          | Snap laid-out tools to a grid. 0 turns it off.             |

## AI

Two independent switches. **Built-in Studio AI** turns on the in-app assistant and picks a model provider: see [AI Assistant](./ai-assistant.md). **External agent access (MCP)** lets an agent you run yourself work on the open workflow: see [External Agents](./external-agents.md).

## About

Version information and links.

## Where settings are stored

The desktop app keeps settings in its own storage. The web build keeps them in the browser's local storage. Your Hub sign-in is kept after Studio closes only if you turn on **Remember login**: in the system keychain in the desktop app, or with the settings where there is no keychain (the web build, or a Linux desktop without a keyring service).
