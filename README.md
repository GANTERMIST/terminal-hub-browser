# Terminal Hub Browser Extension

Private repository owned by GANTERMIST. Source for the Chromium extension and its local Native Messaging companion used on AR and AL13.

## Update

Open the extension popup and select **Обновить**. The local companion checks the private main branch using Git Credential Manager. If a newer manifest version is available, review the version and commit shown in the popup and select the installation button. The previous extension directory is backed up and the extension reloads.

Updates replace only the extension directory. Native companion and wire protocol changes, and changes to manifest behavior or permissions, require a separate reviewed installation. Keep access credentials in the local Git credential manager; do not put tokens in source or configuration. Increment the manifest version for every release.

The initial installation of the update-capable companion requires reloading the unpacked extension once on each device. If a private repository cannot be accessed, authorize Git locally with the GANTERMIST account; never share credentials in chat.

See AGENTS.md for browser workflow instructions.
