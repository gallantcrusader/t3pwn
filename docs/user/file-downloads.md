# File downloads

Agents often link files in their replies: a build, a report, an archive. You can save any linked file from the host to the device you are using. A device that connects from somewhere else asks first, and someone on another connected device approves.

## Download a file

- **Web and desktop**: Choose **Download** from a file link's menu or the file browser, or **Save file** in a file preview.
- **Mobile**: Choose **Save or share** from a file link's menu or from an open file. A file the app cannot preview shows **Save or share** as its main button.

Any file type can be saved. A device paired without `filesystem:read` is not offered downloads. A file whose name starts or ends with a space cannot be saved from any device, the host included, and is reported as missing; open it in the app instead.

These never ask, whatever the setting:

- Saving or sharing an image or a video.
- Opening a file to look at it in the app.
- Files attached to a thread (your uploads and files an agent attaches), downloads in the [built-in browser](./browser.md), and [guest link](./guest-links.md) attachments.

## Approve a download

While a request waits, the device that asked shows that it is waiting for approval, with a **Cancel** action. Every other device connected to that environment with full access shows a prompt with the file name, size, full path, the environment, and the device that asked. Choose **Approve** or **Deny**. The first answer wins and the prompt closes everywhere else. On web and desktop, closing the prompt denies the request, and closing the waiting notice cancels it.

- **T3 Code on the host needs no approval**: The desktop app on the host machine downloads without asking. So does a browser on that machine opened from the link the server prints when it starts. These are usually where you approve.
- **A device cannot approve its own request**: Someone on a different device has to answer.
- **Keep the app open on both sides**: A request lasts 5 minutes. It ends early if the app that asked closes or loses its connection, which on a phone includes switching to another app. It is not retried by itself, so ask again. The phone stays awake while it waits. There is no push notification for a request, so the approving device needs T3 Code open. Web and desktop also show a system notification when the window is not focused, if you have notifications turned on.
- **The device name is what that device calls itself**: The prompt shows it in quotes. Go by the file, the path, and whether you expect the request, not by the name.
- **What an approval releases**: A link to that one file, good for up to an hour. The link works from any device that has it. Asking for the same file again from the same device within the hour does not prompt. The approval is for the file, not for what it held when you approved. If the file is rewritten within the hour, the link can serve the new contents, and asking again may not prompt.

## Turn approval off

**Ask before downloads** is on by default and is set per environment.

- **Web and desktop**: **Settings → Sharing & access**.
- **Mobile**: **Settings → Environments**, select the environment, then **Downloads**.

Any device with full access can turn it off, including the one that is waiting. Turning it off releases requests that are already waiting. [Managed policy](./managed-policy.md) can lock the setting.

Turn it off when nothing else can answer. The usual cases are a desktop app connected to a host over SSH, and a phone connected to a server that has no app open on the host.

## What approval does not do

Approval is a confirmation and a log entry. It is not a limit on what a connected device can read. A device with file access can still open the same file in the app, read it in a terminal, or ask an agent for it. The host's server log records each request that waited and how it ended, and each change to the setting. To keep a device away from files, pair it with [narrower access](./remote-access.md#manage-or-revoke-access) or revoke it.

## Older versions

- An older app connected to an updated host saves files without asking, and leaves no log entry. Update the app on each device.
- An updated app connected to an older host downloads as before. The setting does not appear for that host.
